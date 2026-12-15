import { serve } from '@hono/node-server';
import { z } from 'zod';
import { Store } from '../apps/server/src/store.ts';
import { createApp } from '../apps/server/src/app.ts';
import { CoinGeckoClient, CoinGeckoCollector } from '../apps/server/src/coingecko.ts';
import { JupiterCollector, JupiterScheduler } from '../apps/server/src/jupiter.ts';
import { PhoenixCollector } from '../apps/server/src/phoenix.ts';
import { ResearchService } from '../apps/server/src/research.ts';

// This entry point never constructs execution, owner-operation or account-provisioning services.
const env = z.object({ COINGECKO_API_KEY: z.string().optional(), JUPITER_API_KEY: z.string().optional(), READONLY_API_PORT: z.coerce.number().int().min(1024).max(65535).default(8790), READONLY_APP_ORIGIN: z.string().url().default('http://localhost:3001') }).parse(process.env);
const store = new Store({ path: './data/eventual-intelligence-preview.sqlite' });
const collector = new JupiterCollector({ store, scheduler: new JupiterScheduler({ ...(env.JUPITER_API_KEY ? { apiKey: env.JUPITER_API_KEY } : {}) }) });
const phoenix = new PhoenixCollector(store);
const coingecko = new CoinGeckoCollector({ store, client: new CoinGeckoClient({ ...(env.COINGECKO_API_KEY ? { apiKey: env.COINGECKO_API_KEY } : {}) }) });
const research = new ResearchService(collector.scheduler, coingecko, () => collector.snapshot());
const app = createApp({ store, collector, phoenix, coingecko, research, origin: env.READONLY_APP_ORIGIN });
const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: env.READONLY_API_PORT, serverOptions: { keepAliveTimeout: 60000 } });
let active = false;
const timer = setInterval(async () => {
  if (active) return; active = true;
  try { collector.resetSubscriptions(); coingecko.setMarkets(phoenix.snapshot());
    const owners = z.array(z.object({ owner: z.string() })).parse(store.db.prepare('SELECT DISTINCT owner FROM theses').all());
    coingecko.setSubscriptions(owners.flatMap(({ owner }) => store.listTheses(owner)));
    await Promise.all([collector.tick(), coingecko.tick()]); void research.prewarm(); }
  finally { active = false; }
}, 2000);
void phoenix.start();
process.stdout.write(JSON.stringify({ event: 'intelligence_preview_started', port: env.READONLY_API_PORT, executionEnabled: false, ownerSubmissionEnabled: false, database: 'data/eventual-intelligence-preview.sqlite' }) + '\n');
let stopping = false;
function stop() { if (stopping) return; stopping = true; clearInterval(timer); collector.stop(); phoenix.stop(); coingecko.stop(); server.close(() => store.close()); }
process.on('SIGINT', stop); process.on('SIGTERM', stop);
