import { resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { z } from 'zod';
import { allConditions, computeIndex } from '../../../packages/core/src/index.ts';
import type { Observation } from '../../../packages/core/src/index.ts';
import { CoinGeckoClient, CoinGeckoCollector } from './coingecko.ts';
import { ResearchService } from './research.ts';
import { createApp, evaluateThesis } from './app.ts';
import { Store } from './store.ts';
import { JupiterCollector, JupiterScheduler } from './jupiter.ts';
import { PhoenixCollector } from './phoenix.ts';
import { PhoenixOwnerReader } from './phoenix-owner-reader.ts';
import { ExecutionWorker } from './execution-worker.ts';
import { productionExecutionPort } from './phoenix-execution.ts';
import { OwnerOperations } from './owner-operations.ts';
import { AccountProvisioner } from './account-provisioner.ts';
import { createMainnetProgramVerifier } from './mainnet-programs.ts';
import { createVerifiedSolanaRpc } from './phoenix-account.ts';
import { validDelegateMasterKey } from './security.ts';
import { PhoenixAccountReader, resolveSolanaRpcUrl } from './phoenix-account.ts';

const env = z.object({
  API_PORT: z.coerce.number().int().min(1024).max(65535).default(8787),
  API_HOST: z.enum(['127.0.0.1', '0.0.0.0']).default('127.0.0.1'),
  APP_ORIGIN: z.string().url().refine(value => new URL(value).origin === value, 'APP_ORIGIN must be an origin without a path or trailing slash').default('http://localhost:3000'),
  DATABASE_PATH: z.string().default('./data/eventual.sqlite'),
  SIMULATION_DATABASE_PATH: z.string().default('./data/eventual-simulation.sqlite'),
  JUPITER_REQUEST_INTERVAL_MS: z.coerce.number().int().min(2000).default(2200),
  JUPITER_API_KEY: z.string().optional(),
  COINGECKO_API_KEY: z.string().optional(),
  COINGECKO_REQUEST_INTERVAL_MS: z.coerce.number().int().min(250).default(600),
  SOLANA_RPC_URL: z.string().optional(),
  HELIUS_API_KEY: z.string().optional(),
  DELEGATE_MASTER_KEY: z.string().optional(),
  PHOENIX_API_URL: z.string().url().default('https://perp-api.phoenix.trade'),
}).parse(process.env);
if (resolve(env.DATABASE_PATH) === resolve(env.SIMULATION_DATABASE_PATH)) throw new Error('Live and simulation database paths must differ');
const store = new Store({ path: env.DATABASE_PATH });
const recovered = store.recover();
store.pruneObservations();
const scheduler = new JupiterScheduler({ intervalMs: env.JUPITER_REQUEST_INTERVAL_MS, ...(env.JUPITER_API_KEY ? { apiKey: env.JUPITER_API_KEY } : {}) });
const collector = new JupiterCollector({ store, scheduler });
const phoenix = new PhoenixCollector(store, env.PHOENIX_API_URL);
const coingecko = new CoinGeckoCollector({ store, client: new CoinGeckoClient({ ...(env.COINGECKO_API_KEY ? { apiKey: env.COINGECKO_API_KEY } : {}), intervalMs: env.COINGECKO_REQUEST_INTERVAL_MS }) });
const rpcUrl = resolveSolanaRpcUrl(env);
const accountReader = rpcUrl ? new PhoenixAccountReader(rpcUrl) : null;
const accountProvisioner = accountReader && env.DELEGATE_MASTER_KEY && validDelegateMasterKey(env.DELEGATE_MASTER_KEY) ? new AccountProvisioner({ store, reader: accountReader, masterKey: env.DELEGATE_MASTER_KEY }) : null;
const ownerReader = rpcUrl ? new PhoenixOwnerReader(rpcUrl) : null;
const executionEnabled = Boolean(accountProvisioner);
const verifyPrograms = rpcUrl ? createMainnetProgramVerifier(createVerifiedSolanaRpc(rpcUrl)) : undefined;
const port = rpcUrl && accountReader && ownerReader ? productionExecutionPort(accountReader, ownerReader, rpcUrl, executionEnabled, verifyPrograms) : null;
const execution = port ? new ExecutionWorker(store, port, env.DELEGATE_MASTER_KEY) : null;
const ownerOperations = ownerReader ? new OwnerOperations(store, ownerReader, Date.now, accountProvisioner ?? undefined, executionEnabled && port && verifyPrograms ? { kind: 'mainnet', send: (bytes, beforeSend) => port.sendExact(bytes, beforeSend, 2n), verify: verifyPrograms } : undefined) : null;
const research = new ResearchService(scheduler, coingecko, () => collector.snapshot(), Date.now, undefined, rpcUrl ? async slot => { const result = await createVerifiedSolanaRpc(rpcUrl).getBlockTime(BigInt(slot)).send(); return result === null ? null : Number(result) * 1000; } : undefined);
const app = createApp({ store, collector, phoenix, coingecko, research, ...(accountReader ? { accountReader } : {}), ...(accountProvisioner ? { accountProvisioner } : {}), ...(ownerOperations ? { ownerOperations } : {}), ...(execution ? { execution } : {}), origin: env.APP_ORIGIN });
const server = serve({ fetch: app.fetch, hostname: env.API_HOST, port: env.API_PORT, serverOptions: { keepAliveTimeout: 60000 } });
let evaluating = false;
let lastMaintenance = Date.now();
const timer = setInterval(async () => {
  if (evaluating) return;
  evaluating = true;
  try {
    const owners = z.array(z.object({ owner: z.string() })).parse(store.db.prepare('SELECT DISTINCT owner FROM theses UNION SELECT DISTINCT owner FROM indexes').all());
    const now = Date.now();
    if (now - lastMaintenance >= 30000) {
      const deleted = store.pruneObservations(now);
      lastMaintenance = now;
      if (deleted) process.stdout.write(JSON.stringify({ event: 'observations_pruned', deleted }) + '\n');
    }
    collector.expireClosed(now);
    collector.resetSubscriptions();
    coingecko.setMarkets(phoenix.snapshot());
    const markSubscriptions = new Map<string, number>();
    for (const { owner } of owners) {
      const indexPriorities = new Map<string, number>();
      for (const thesis of store.listTheses(owner).filter(item => !['CANCELLED', 'COMPLETED', 'EXPIRED'].includes(item.state))) {
        const priority = ['POSITION_OPEN', 'ENTRY_PENDING', 'ADJUST_PENDING', 'EXIT_PENDING', 'RECONCILING'].includes(thesis.state) ? 10 : thesis.state === 'ARMED' ? 5 : 1;
        for (const condition of allConditions(thesis.definition)) {
          if (condition.kind === 'probability') collector.subscribe(condition.key, priority);
          if (condition.kind === 'mark') markSubscriptions.set(condition.key, Math.max(priority, markSubscriptions.get(condition.key) ?? 0));
          if (condition.kind === 'index') indexPriorities.set(condition.key, Math.max(priority, indexPriorities.get(condition.key) ?? 0));
        }
        markSubscriptions.set(thesis.definition.market, Math.max(priority, markSubscriptions.get(thesis.definition.market) ?? 0));
      }
      const indexes = store.listIndexes(owner);
      const latestVersions = new Map<string, number>();
      for (const index of indexes) latestVersions.set(index.id, Math.max(index.version, latestVersions.get(index.id) ?? 0));
      for (const index of indexes.filter(item => item.version === latestVersions.get(item.id) || indexPriorities.has(item.versionId))) {
        const observations = new Map(index.definition.constituents.flatMap(item => {
          collector.subscribe(item.marketId, indexPriorities.get(index.versionId) ?? 1);
          const observation = store.observations(item.marketId, 1).at(-1);
          return observation ? [[item.marketId, observation] satisfies [string, Observation]] : [];
        }));
        const result = computeIndex({ definition: index.definition, observations, now });
        const previous = store.observations(index.versionId, 1).at(-1);
        if (result.valid && (previous?.receivedAt !== result.receivedAt || previous.value !== result.value || !previous.valid)) store.addObservation({ source: 'index', key: index.versionId, value: result.value, providerAt: result.providerAt, receivedAt: result.receivedAt, valid: true });
        if (!result.valid && previous?.valid) store.addObservation({ source: 'index', key: index.versionId, value: '0', providerAt: null, receivedAt: now, valid: false, reason: result.reason });
      }
      for (const thesis of store.listTheses(owner).filter(item => !['CANCELLED', 'COMPLETED', 'EXPIRED'].includes(item.state))) {
        evaluateThesis(store, thesis, now);
        if (execution && ['ARMED', 'PAUSED', 'BLOCKED', 'REQUIRES_ATTENTION', 'ENTRY_PENDING', 'ADJUST_PENDING', 'EXIT_PENDING', 'RECONCILING', 'POSITION_OPEN'].includes(thesis.state)) await execution.tick(thesis.id);
      }
    }
    phoenix.setSubscriptions(markSubscriptions);
    coingecko.setSubscriptions(owners.flatMap(({ owner }) => store.listTheses(owner)));
    void coingecko.tick();
    void collector.tick(now);
    void research.prewarm();
  } finally { evaluating = false; }
}, 2000);
void collector.tick();
void phoenix.start();
process.stdout.write(JSON.stringify({ event: 'server_started', port: env.API_PORT, executionEnabled, recoveredAttempts: recovered }) + '\n');
let stopping = false;
const stop = () => { if (stopping) return; stopping = true; clearInterval(timer); collector.stop(); phoenix.stop(); coingecko.stop(); server.close(() => { store.close(); }); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
