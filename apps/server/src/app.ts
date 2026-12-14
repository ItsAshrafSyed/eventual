import { randomBytes, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { z } from 'zod';
import { accountInspectionSchema, PhoenixActivationRequiredError } from './phoenix-account.ts';
import type { PhoenixAccountReader } from './phoenix-account.ts';
import { ownerSignedSchema } from './owner-operations.ts';
import { bitcoinExample, exampleReadiness } from './example.ts';
import type { ExecutionWorker } from './execution-worker.ts';
import { ownerOperationRequestSchema } from './phoenix-usdc-plan.ts';
import type { OwnerOperations } from './owner-operations.ts';
import type { AccountProvisioner } from './account-provisioner.ts';
import { allConditions, authorizationSchema, computeIndex, indexSchema, isFresh, policySchema, thesisSchema } from '../../../packages/core/src/index.ts';
import type { Observation } from '../../../packages/core/src/index.ts';
import { authenticate, hash, issueChallenge, ownerSchema, policyAuthorization, sessionOwner, verifyOwnerSignature } from './security.ts';
import type { JupiterCollector, JupiterScheduler } from './jupiter.ts';
import type { CoinGeckoCollector } from './coingecko.ts';
import type { PhoenixCollector } from './phoenix.ts';
import type { Store, StoredThesis } from './store.ts';
import { executionHistory } from './execution-history.ts';
import { ruleEvaluations } from './execution-rules.ts';
import type { ResearchService } from './research.ts';
import { HistoricalProviderUnavailable } from './research.ts';

export const integrationChecks = [
  { id: 'metadata', label: 'Phoenix metadata and supported markets', status: 'ready', detail: 'Read-only metadata probe passed with @ellipsis-labs/rise 0.12.1. This does not verify trading.' },
  { id: 'delegation', label: 'Native delegation · isolated child', status: 'ready', detail: 'Owner-signed isolated-child setup and delegate-only SOL entry were finalized on mainnet. Controlled native tests verify cross-owner restrictions and disabled swaps. Same-owner collateral transfers remain native delegate permissions.' },
  { id: 'exits', label: 'Reduce-only exits and revocation', status: 'ready', detail: 'A mainnet SOL close carried native ReduceOnly and used only the delegate. Owner revocation finalized; a subsequent unsigned mainnet simulation rejected delegate authority. Partial reductions and flat-position protection were verified in the native VM.' },
  { id: 'fills', label: 'Fills and recovery', status: 'ready', detail: 'Mainnet SOL entry and exit fills were decoded from exact finalized transactions. Restart recovery resolved one dropped exit using complete finalized absence evidence before a bounded continuation. Add and trim remain verified in controlled native simulation.' },
  { id: 'live-verification', label: 'Bounded mainnet SOL test', status: 'ready', detail: 'The owner-approved 0.70 USDC / $0.65 notional test completed funding, isolated delegation, entry, reduce-only close, dropped-exit recovery, revocation and full USDC collateral withdrawal. This does not verify live add/trim, every market or sustained production reliability.' },
] satisfies { id: string; label: string; status: 'blocked' | 'ready' | 'unverified'; detail: string }[];

export { conditionHistory } from './execution-rules.ts';

export function evaluateThesis(store: Store, thesis: StoredThesis, now: number) {
  const { entryStatus, exitStatus, addStatus, trimStatus } = ruleEvaluations(store, thesis, now);
  const evaluation = { entryStatus, exitStatus, addStatus, trimStatus, evaluatedAt: now };
  store.db.prepare('INSERT INTO rule_evaluations(thesis_id,detail,evaluated_at) VALUES (?,?,?) ON CONFLICT(thesis_id) DO UPDATE SET detail=excluded.detail,evaluated_at=excluded.evaluated_at').run(thesis.id, JSON.stringify(evaluation), now);
  return evaluation;
}

export type LocalNativeControls = {scope?:'hosted-browser-session';worker:ExecutionWorker;fundWallet(owner:string):Promise<void>;fundDelegate(delegate:string):Promise<void>;sendOwnerSigned(bytes:Uint8Array,identity:{owner:string;thesisId:string;id:string}):Promise<string>;fire(phase:'entry'|'exit'|'stale'):Promise<void>;advanceWithdrawalCooldown():Promise<void>};

export function createApp({ store, collector, phoenix, coingecko, research, accountReader, accountProvisioner, ownerOperations, localNative, execution, origin, now = Date.now }: { store: Store; collector: Pick<JupiterCollector,'snapshot'|'discover'|'discoverEvent'|'expireClosed'|'subscribe'|'refreshQuotes'> & Partial<Pick<JupiterCollector,'watch'>> & {scheduler:Pick<JupiterScheduler,'state'>}; coingecko?: CoinGeckoCollector; research?: ResearchService; phoenix?: Pick<PhoenixCollector,'snapshot'|'state'|'readTraderState'> & Partial<Pick<PhoenixCollector,'watch'>>; localNative?:LocalNativeControls; execution?: ExecutionWorker; accountReader?: Pick<PhoenixAccountReader, 'snapshot'>; accountProvisioner?: AccountProvisioner; ownerOperations?: OwnerOperations; origin: string; now?: () => number }) {
  if (coingecko && store.mode !== 'live') throw new Error('Live CoinGecko data cannot enter simulation storage');
  if (localNative && (store.mode !== 'simulation' || (!['localhost','127.0.0.1'].includes(new URL(origin).hostname) && !(localNative.scope === 'hosted-browser-session' && new URL(origin).protocol === 'https:' && new URL(origin).origin === origin)))) throw new Error('Native demo requires simulation storage and a loopback or isolated hosted origin');
  const localSimulation = Boolean(localNative && store.mode === 'simulation');
  if (execution && store.mode !== 'live') throw new Error('Production execution requires live storage');
  const executionWorker = localNative?.worker ?? execution;
  const executionEnabled = executionWorker?.executionEnabled === true;
  const accountMode = store.mode === 'live' || localSimulation;
  const app = new Hono<{ Variables: { owner: string } }>();
  let accountReadPending = false;
  let nextAccountReadAt = 0;
  const secure = new URL(origin).protocol === 'https:';
  app.use('*', bodyLimit({ maxSize: 64 * 1024, onError: c => c.json({ error: 'Request body exceeds 64KB' }, 413) }));
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store'); c.header('X-Content-Type-Options', 'nosniff');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && c.req.header('origin') !== origin) return c.json({ error: 'Origin does not match this application' }, 403);
    const owner = sessionOwner({ store, token: getCookie(c, 'eventual_session'), now: now() });
    const publicPath = c.req.path.startsWith('/api/auth/') || ['/api/status', '/api/markets', '/api/phoenix/markets', '/api/observations', '/api/search', '/api/research/reactions', '/api/research/backtest', '/api/research/related'].includes(c.req.path) || c.req.method === 'GET' && ['/api/example', '/api/coingecko/markets', '/api/coingecko/chart'].includes(c.req.path);
    if (!publicPath && !owner) return c.json({ error: 'Authenticate your wallet first' }, 401);
    if (owner) c.set('owner', owner);
    await next();
  });
  app.onError((error, c) => {
    if (error instanceof HistoricalProviderUnavailable) { c.header('Retry-After', String(Math.max(1, Math.ceil((error.retryAt - now()) / 1000)))); return c.json({ error: error.message, retryAt: error.retryAt }, 503); }
    if (error instanceof z.ZodError) return c.json({ error: 'Invalid request', issues: error.issues.map(item => ({ path: item.path.join('.'), message: item.message })) }, 400);
    if (error instanceof SyntaxError) return c.json({ error: 'Request body must be valid JSON' }, 400);
    return c.json({ error: 'The request could not be completed. Check recorded outcomes before retrying.' }, 500);
  });
  app.get('/api/status', c => c.json({ mode: store.mode, localNativeSimulation:localSimulation, executionEnabled, rpcConfigured: Boolean(accountReader), ownerOperationsConfigured: accountMode && Boolean(ownerOperations), ownerSubmissionEnabled: localSimulation || ownerOperations?.submissionEnabled === true, accountReservationConfigured: accountMode && Boolean(accountProvisioner), checks: integrationChecks, collectors: { jupiter: collector.scheduler.state, phoenix: phoenix?.state ?? { status: 'blocked', lastSuccessAt: null } }, trustModel: 'Policies are backend-enforced. Phoenix delegation may permit additional actions.' }));
  app.post('/api/phoenix/account-inspection', async c => {
    const body = accountInspectionSchema.parse(await c.req.json());
    if (!accountMode) return c.json({ error: 'Live account reads are unavailable in simulation.' }, 409);
    if (!accountReader) return c.json({ error: 'Configure HELIUS_API_KEY or SOLANA_RPC_URL on the server.' }, 503);
    if (accountReadPending || now() < nextAccountReadAt) return c.json({ error: 'Account check in progress. Try again shortly.' }, 429);
    accountReadPending = true; nextAccountReadAt = now() + 2000;
    try {
      const configuration = await accountReader.snapshot({ owner: c.get('owner'), ...body });
      const traderState = phoenix ? await phoenix.readTraderState({ owner: c.get('owner'), pdaIndex: configuration.pdaIndex, subaccountIndex: configuration.subaccountIndex }).catch(() => null) : null;
      return c.json({ ...configuration, traderState });
    }
    catch { return c.json({ error: 'Account verification failed. Check the account, ownership and RPC connection.' }, 422); }
    finally { accountReadPending = false; }
  });
  app.get('/api/phoenix/markets', c => c.json({ markets: phoenix?.snapshot(now()) ?? [], error: phoenix?.state.error ?? (phoenix ? null : 'Phoenix collector is unavailable') }));
  app.get('/api/coingecko/markets', c => c.json(coingecko?.snapshot() ?? { markets: [], derivatives: [], mappings: [], tokenMappings: [], state: { status: 'disabled', error: 'CoinGecko is not configured' } }));
  let researchPending = 0;
  app.use('/api/research/*', async (c, next) => {
    if (!research || store.mode !== 'live') return c.json({ error: 'Historical research is unavailable in this runtime' }, 503);
    if (researchPending >= 2) { c.header('Retry-After', '5'); return c.json({ error: 'Research is busy. Try again shortly.', retryAt: now() + 5000 }, 429); }
    researchPending++;
    try { await next(); } finally { researchPending--; }
  });
  app.post('/api/research/reactions', async c => {
    try { return c.json(await research!.reactions(await c.req.json())); }
    catch (error) { if (error instanceof z.ZodError || error instanceof SyntaxError || error instanceof HistoricalProviderUnavailable) throw error; return c.json({ error: error instanceof Error ? error.message : 'Historical coverage unavailable' }, 422); }
  });
  app.post('/api/research/backtest', async c => {
    try { return c.json(await research!.backtest(await c.req.json())); }
    catch (error) { if (error instanceof z.ZodError || error instanceof SyntaxError || error instanceof HistoricalProviderUnavailable) throw error; return c.json({ error: error instanceof Error ? error.message : 'Backtest coverage unavailable' }, 422); }
  });
  app.get('/api/research/related', async c => {
    const input = z.object({ symbol: z.string().min(1).max(30), days: z.enum(['7', '30']).default('30') }).strict().parse(c.req.query());
    return c.json(await research!.related(input.symbol, input.days === '7' ? 7 : 30));
  });
  app.get('/api/research/benchmark', async c => {
    const input = z.object({ attemptId: z.string().max(150) }).strict().parse(c.req.query());
    const item = executionHistory(store, c.get('owner')).find(item => item.id === input.attemptId);
    if (!item?.market || !item.explorerUrl || item.evidence?.source !== 'solana-rpc-finalized' || !item.fills.length) return c.json({ available: false, reason: 'A verified finalized mainnet fill owned by this wallet is required' });
    let units = 0n, ticks = 0n;
    for (const fill of item.fills) { const quantity = BigInt(fill.baseLots) < 0n ? -BigInt(fill.baseLots) : BigInt(fill.baseLots); units += quantity; ticks += quantity * BigInt(fill.priceTicks); }
    if (!units) return c.json({ available: false, reason: 'No confirmed fill quantity' });
    const price = item.market.baseLotsDecimals >= 0 ? ticks * BigInt(item.market.tickSize) * 10n ** BigInt(item.market.baseLotsDecimals) / units : ticks * BigInt(item.market.tickSize) / (units * 10n ** BigInt(-item.market.baseLotsDecimals));
    return c.json(await research!.benchmark(item.market.symbol, item.evidence.transactionSlot, price.toString()));
  });
  app.get('/api/coingecko/chart', async c => {
    const input = z.object({ asset: z.string().regex(/^(coin|rwa)\.[a-z0-9][a-z0-9-]{0,79}$|^solana\.[1-9A-HJ-NP-Za-km-z]{32,44}$/), timeframe: z.enum(['1d', '7d', '30d']).default('7d'), candles: z.enum(['true', 'false']).default('false') }).strict().parse(c.req.query());
    if (!coingecko) return c.json({ error: 'CoinGecko is not configured' }, 503);
    return c.json(await coingecko.chart(input.asset, input.timeframe, input.candles === 'true'));
  });
  app.post('/api/auth/challenge', async c => {
    const body = z.object({ owner: ownerSchema }).strict().parse(await c.req.json());
    try { return c.json(issueChallenge({ store, owner: body.owner, origin, now: now() })); }
    catch { return c.json({ error: 'Challenge rate limit reached. Try again later.' }, 429); }
  });
  app.post('/api/auth/verify', async c => {
    const body = z.object({ challengeId: z.string().uuid(), signature: z.string().max(100) }).strict().parse(await c.req.json());
    try {
      const authenticated = authenticate({ store, ...body, origin, now: now() });
      setCookie(c, 'eventual_session', authenticated.token, { httpOnly: true, secure, sameSite: 'Strict', path: '/', maxAge: 12 * 60 * 60 });
      return c.json({ owner: authenticated.owner, expiresAt: authenticated.expiresAt });
    } catch { return c.json({ error: 'Signature rejected. Challenge is invalid, expired, or already used.' }, 401); }
  });
  app.get('/api/auth/session', c => c.json({ owner: sessionOwner({ store, token: getCookie(c, 'eventual_session'), now: now() }) }));
  app.post('/api/auth/logout', c => {
    const token = getCookie(c, 'eventual_session');
    if (token) store.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(token));
    deleteCookie(c, 'eventual_session', { path: '/', secure, sameSite: 'Strict' });
    return c.json({ owner: null });
  });
  const markets = () => ({ markets: collector.snapshot(), error: collector.scheduler.state.error });
  app.get('/api/markets', compress({ encoding: 'gzip' }), c => c.json(markets()));
  app.post('/api/predictions/refresh', async c => {
    const { marketIds } = z.strictObject({ marketIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,150}$/)).min(1).max(4).refine(ids => new Set(ids).size === ids.length) }).parse(await c.req.json());
    try { return c.json(await collector.refreshQuotes(marketIds)); }
    catch { return c.json({ error: 'Could not refresh these markets. Discover each market first and retry.' }, 409); }
  });
  app.post('/api/search', async c => {
    const { query } = z.object({ query: z.string().trim().min(2).max(100) }).strict().parse(await c.req.json());
    const result = await collector.discover(query);
    const matched = new Set(result.markets.map(market => market.marketId));
    return c.json({ markets: markets().markets.filter(market => matched.has(market.marketId)), error: result.error });
  });
  app.get('/api/observations', c => {
    const key = z.string().min(1).max(150).parse(c.req.query('key'));
    collector.expireClosed(now());
    const indexOwner = z.object({ owner: z.string() }).optional().parse(store.db.prepare("SELECT owner FROM indexes WHERE id || ':' || version = ?").get(key));
    if (indexOwner && indexOwner.owner !== sessionOwner({ store, token: getCookie(c, 'eventual_session'), now: now() })) return c.json({ error: 'Index observations are private' }, 403);
    if (!indexOwner && store.observations(key, 1).some(observation => observation.source === 'index')) return c.json({ error: 'Index observations are private' }, 403);
    phoenix?.watch?.(key, now());
    collector.watch?.(key, now());
    coingecko?.watch(key);
    const windowsMs = z.array(z.coerce.number().int().min(1).max(86400000)).min(1).max(6).optional().parse(c.req.queries('windowMs'));
    if (windowsMs) return c.json(store.windowHistory({ key, windowsMs, now: now() }));
    return c.json({ observations: store.observations(key) });
  });
  app.get('/api/indexes', c => {
    collector.expireClosed(now());
    const indexes = store.listIndexes(c.get('owner')).map(index => {
      const observations = new Map(index.definition.constituents.flatMap(item => {
        const observation = store.observations(item.marketId, 1).at(-1);
        return observation ? [[item.marketId, observation] satisfies [string, Observation]] : [];
      }));
      return { ...index, value: computeIndex({ definition: index.definition, observations, now: now() }) };
    });
    return c.json({ indexes });
  });
  app.post('/api/indexes', async c => {
    const body = z.object({ definition: indexSchema, indexId: z.string().uuid().optional() }).strict().parse(await c.req.json());
    const available = new Map(collector.snapshot().map(market => [market.marketId, market]));
    if (body.definition.constituents.some(item => {
      const observation = store.observations(item.marketId, 1).at(-1);
      return !available.get(item.marketId)?.valid || available.get(item.marketId)?.status !== 'open' || !observation || !isFresh(observation, now());
    })) return c.json({ error: 'Every constituent must have a verified active market quote. Refresh market data first.' }, 409);
    try {
      const index = store.saveIndex({ owner: c.get('owner'), definition: body.definition, ...(body.indexId ? { indexId: body.indexId } : {}), now: now() });
      for (const item of index.definition.constituents) collector.subscribe(item.marketId, 1);
      return c.json({ index }, 201);
    } catch { return c.json({ error: 'Index could not be saved. The previous version remains unchanged.' }, 409); }
  });
  app.get('/api/theses', c => { collector.expireClosed(now()); return c.json({ theses: store.listTheses(c.get('owner')).map(thesis => {
    const block=z.object({detail:z.string(),created_at:z.number()}).optional().parse(store.db.prepare("SELECT detail,created_at FROM audit WHERE thesis_id=? AND owner=? AND kind='EXECUTION_BLOCKED' ORDER BY id DESC LIMIT 1").get(thesis.id,thesis.owner));
    const reason=block?z.object({reason:z.string().max(300)}).safeParse(JSON.parse(block.detail)):null;
    return { ...thesis, ...evaluateThesis(store, thesis, now()), lastBlock:block && reason?.success?{reason:reason.data.reason,at:block.created_at}:null };
  }) }); });
  app.post('/api/theses', async c => {
    const definition = thesisSchema.parse(await c.req.json());
    if (allConditions(definition).some(condition => condition.kind === 'coingecko' && !coingecko?.supportsKey(condition.key))) return c.json({ error: 'Choose a verified CoinGecko reference asset before saving this thesis.' }, 422);
    try {
      const thesis = store.saveThesis({ owner: c.get('owner'), definition, now: now() });
      for (const condition of allConditions(definition)) if (condition.kind === 'probability') collector.subscribe(condition.key, 2);
      return c.json({ thesis }, 201);
    } catch { return c.json({ error: 'Thesis references an unavailable index version' }, 409); }
  });
  app.post('/api/theses/:id/arm', async c => {
    if (!store.listTheses(c.get('owner')).some(thesis => thesis.id === c.req.param('id'))) return c.json({ error: 'Thesis not found' }, 404);
    if (!executionEnabled || !executionWorker) {
      store.audit({ owner: c.get('owner'), thesisId: c.req.param('id'), kind: 'ARM_BLOCKED', detail: { reason: 'Execution is unavailable' }, now: now() });
      return c.json({ error: 'Execution is unavailable. Configure the server RPC and delegate encryption key.' }, 503);
    }
    try { await executionWorker.arm(c.req.param('id')); return c.json({ armed: true, mode: store.mode }); }
    catch (error) { return c.json({ error: error instanceof Error ? error.message : 'Native arming failed' }, 409); }
  });
  for (const [action, to] of [['pause', 'PAUSED'], ['cancel', 'CANCELLED']] satisfies (readonly [string, 'PAUSED' | 'CANCELLED'])[]) {
    app.post(`/api/theses/:id/${action}`, c => {
      try { return c.json({ thesis: store.changeState({ owner: c.get('owner'), id: c.req.param('id'), to, now: now() }) }); }
      catch { return c.json({ error: 'This thesis cannot make that transition. An open or uncertain position requires reconciliation.' }, 409); }
    });
  }
  app.get('/api/theses/:id/account', c => {
    const identity = { owner: c.get('owner'), thesisId: c.req.param('id') };
    if (!store.listTheses(identity.owner).some(thesis => thesis.id === identity.thesisId)) return c.json({ error: 'Thesis not found' }, 404);
    return c.json({ account: store.getAccountReservation(identity), executionEnabled });
  });
  app.post('/api/theses/:id/account', async c => {
    z.object({}).strict().parse(await c.req.json());
    const identity = { owner: c.get('owner'), thesisId: c.req.param('id') };
    if (!store.listTheses(identity.owner).some(thesis => thesis.id === identity.thesisId)) return c.json({ error: 'Thesis not found' }, 404);
    if (!accountMode) return c.json({ error: 'Live account reservation is unavailable in simulation.' }, 409);
    if (!accountProvisioner) return c.json({ error: 'Server account reservation is not configured.' }, 503);
    try { const account = await accountProvisioner.reserve({ ...identity, now: now() }); if(localNative) await localNative.fundDelegate(account.delegatePublicKey); return c.json({ account, executionEnabled }); }
    catch (error) { return c.json({ error: error instanceof PhoenixActivationRequiredError ? error.message : 'Account reservation failed. Check eligibility and server configuration. No transaction was submitted.' }, 409); }
  });
  app.get('/api/theses/:id/owner-operations', c => {
    const identity = { owner: c.get('owner'), thesisId: c.req.param('id') };
    if (!store.listTheses(identity.owner).some(thesis => thesis.id === identity.thesisId)) return c.json({ error: 'Thesis not found' }, 404);
    if (!ownerOperations || !accountMode) return c.json({ error: 'Owner operations are not configured.' }, 503);
    return c.json({ operations: ownerOperations.list(identity), backendPaused: ownerOperations.backendPaused(identity), submissionEnabled: localSimulation || ownerOperations.submissionEnabled });
  });
  app.get('/api/theses/:id/owner-balances', async c => {
    c.header('Cache-Control', 'private, no-store');
    const identity = { owner: c.get('owner'), thesisId: c.req.param('id') };
    if (!store.listTheses(identity.owner).some(thesis => thesis.id === identity.thesisId)) return c.json({ error: 'Thesis not found' }, 404);
    if (!ownerOperations || !accountMode) return c.json({ error: 'Owner balances are not configured.' }, 503);
    try { return c.json({ balances: await ownerOperations.balances(identity) }); }
    catch { return c.json({ error: 'Could not refresh balances. Check the account and RPC connection.' }, 503); }
  });
  app.post('/api/theses/:id/owner-operations', async c => {
    const identity = { owner: c.get('owner'), thesisId: c.req.param('id') };
    const request = ownerOperationRequestSchema.parse(await c.req.json());
    if (!ownerOperations || !accountMode) return c.json({ error: 'Owner operations are not configured.' }, 503);
    if(localNative && request.operation === 'withdraw-usdc') await localNative.advanceWithdrawalCooldown();
    try { return c.json({ operation: await ownerOperations.prepare({ ...identity, request }) }); }
    catch { return c.json({ error: 'Owner operation could not be prepared. Verify signed policy, account state, wallet balance, deposit cooldown, immediate withdrawal liquidity, protocol fees, unresolved operations and network simulation. Queued withdrawals are not supported. No transaction was submitted.' }, 409); }
  });
  app.post('/api/theses/:id/owner-operations/:operationId/sign', async c => {
    if (!ownerOperations || (!localNative && !ownerOperations.submissionEnabled)) return c.json({ error: 'Owner signing and submission are unavailable.' }, 503);
    const body=ownerSignedSchema.parse(await c.req.json());
    const identity={owner:c.get('owner'),thesisId:c.req.param('id'),id:c.req.param('operationId')};
    try {
      const operation=ownerOperations.sign({...identity,...body});
      if(operation.status==='CONFIRMED') return c.json({operation});
      return c.json({ operation: await ownerOperations.submit(identity, localNative ? bytes => localNative.sendOwnerSigned(bytes, identity) : undefined) });
    } catch (error) {
      const unsigned = store.db.prepare("SELECT 1 FROM owner_operations WHERE id=? AND owner=? AND thesis_id=? AND status='PREPARED' AND signed_bytes IS NULL AND transaction_id IS NULL").get(identity.id,identity.owner,identity.thesisId);
      if (unsigned) {
        const safeReasons = ['Invalid signed transaction bytes', 'Signed transaction differs from prepared message', 'Exactly the authenticated owner must sign', 'Invalid owner signature', 'Owner operation is no longer prepared', 'Native delegation setup is paused', 'A current signed policy is required'];
        const reason = error instanceof Error && safeReasons.includes(error.message) ? error.message : 'Wallet approval could not be accepted';
        return c.json({ error: `${reason}. No transaction was submitted.` },409);
      }
      store.db.prepare("UPDATE owner_operations SET status='UNCERTAIN',updated_at=? WHERE id=? AND owner=? AND thesis_id=? AND status='SIGNED_REVIEW_ONLY'").run(now(),identity.id,identity.owner,identity.thesisId);
      return c.json({error:'Transaction outcome is unresolved. Check the recorded operation before continuing.'},409);
    }
  });
  app.post('/api/theses/:id/owner-operations/:operationId/confirm', async c => {
    z.strictObject({}).parse(await c.req.json());
    if (!ownerOperations || !accountMode) return c.json({ error: 'Owner operations are not configured.' }, 503);
    try { return c.json({ operation: await ownerOperations.confirm({ owner: c.get('owner'), thesisId: c.req.param('id'), id: c.req.param('operationId') }) }); }
    catch { return c.json({ error: 'Finalized outcome could not be established. The operation remains locked.' }, 409); }
  });
  app.post('/api/theses/:id/policy-review', async c => {
    const thesis = store.listTheses(c.get('owner')).find(item => item.id === c.req.param('id'));
    if (!thesis) return c.json({ error: 'Thesis not found' }, 404);
    if (!['DRAFT', 'PAUSED'].includes(thesis.state)) return c.json({ error: 'Pause the thesis before changing its policy' }, 409);
    const body = z.object({ policy: policySchema }).strict().parse(await c.req.json());
    z.literal(thesis.definition.market).parse(body.policy.market);
    z.literal(thesis.definition.direction).parse(body.policy.direction);
    const fields = { owner: c.get('owner'), thesisId: thesis.id, thesis: thesis.definition, policy: body.policy, nonce: randomBytes(24).toString('hex'), expiresAt: body.policy.expiresAt };
    if (fields.expiresAt <= now()) return c.json({ error: 'Policy has already expired' }, 400);
    if (!accountMode) return c.json({ error: 'Live account reservation is unavailable in simulation.' }, 409);
    if (!accountProvisioner) return c.json({ error: 'Server account reservation is not configured.' }, 503);
    let account;
    try { account = await accountProvisioner.reserve({ owner: fields.owner, thesisId: thesis.id, now: now() }); }
    catch (error) { return c.json({ error: error instanceof PhoenixActivationRequiredError ? error.message : 'Account reservation failed. Check eligibility and server configuration. No transaction was submitted.' }, 409); }
    if (!localSimulation && account.pdaIndex !== 0) return c.json({ error: 'This draft uses an unsupported mainnet account layout. Create a new thesis. Existing withdrawals and revocation remain available.' }, 409);
    if(localNative) await localNative.fundDelegate(account.delegatePublicKey);
    return store.transaction(() => {
      const current = store.listTheses(fields.owner).find(item => item.id === thesis.id);
      if (!current || !['DRAFT', 'PAUSED'].includes(current.state) || current.actualPositionLots !== '0' || current.entryFilled || JSON.stringify(current.definition) !== JSON.stringify(fields.thesis)) return c.json({ error: 'Thesis changed. Request a fresh review.' }, 409);
      if (fields.expiresAt <= now()) return c.json({ error: 'Policy has already expired' }, 400);
      const latest = z.object({ version: z.number().nullable() }).parse(store.db.prepare('SELECT max(version) AS version FROM policies WHERE thesis_id=?').get(thesis.id));
      const nativeScope = { kind: account.pdaIndex === 0 ? 'phoenix-isolated-child' : 'phoenix-thesis-pair', parentAccount: account.parentAccount, fundingAccount: account.fundingAccount, pdaIndex: account.pdaIndex, childIndex: account.childIndex, delegatePublicKey: account.delegatePublicKey };
      const document = authorizationSchema.parse({ ...fields, version: account.pdaIndex === 0 ? 4 : 3, account: account.account, nativeScope, policyVersion: (latest.version ?? 0) + 1 });
      if (!store.matchesAccountScope(document)) return c.json({ error: 'Account reservation changed. Request a fresh review.' }, 409);
      const review = policyAuthorization(document);
      const reviewId = randomUUID();
      const reviewExpiresAt = Math.min(document.expiresAt, now() + 5 * 60_000);
      store.db.prepare('INSERT INTO policy_reviews(id,thesis_id,owner,document,hash,message,nonce,expires_at) VALUES (?,?,?,?,?,?,?,?)').run(reviewId, thesis.id, fields.owner, review.canonicalDocument, review.hash, review.message, document.nonce, reviewExpiresAt);
      return c.json({ reviewId, reviewExpiresAt, hash: review.hash, message: review.message, document: review.document, account, warning: 'Accounts are reserved only. Signing does not initialize, fund or delegate accounts, or enable trading.' });
    });
  });
  app.post('/api/theses/:id/policy-authorize', async c => {
    const owner = c.get('owner');
    const thesisId = c.req.param('id');
    const body = z.object({ reviewId: z.string().uuid(), signature: z.string().max(100) }).strict().parse(await c.req.json());
    if (!accountMode || !accountProvisioner) return c.json({ error: 'Server account reservation is unavailable.' }, 503);
    try {
      const validated = await accountProvisioner.validateExisting({ owner, thesisId }).catch(() => null);
      return store.transaction(() => {
        const thesis = store.listTheses(owner).find(item => item.id === thesisId);
        if (!thesis) return c.json({ error: 'Thesis not found' }, 404);
        if (!['DRAFT', 'PAUSED'].includes(thesis.state) || thesis.actualPositionLots !== '0' || thesis.entryFilled ||
          store.db.prepare("SELECT id FROM attempts WHERE thesis_id=? AND status IN ('PREPARED','SUBMITTED','UNCERTAIN','RECONCILING')").get(thesisId)) return c.json({ error: 'Thesis is not eligible for authorization.' }, 409);
        const row = z.object({ id: z.string(), thesis_id: z.string(), owner: z.string(), document: z.string(), hash: z.string(), message: z.string(), nonce: z.string(), expires_at: z.number(), used_at: z.number().nullable() }).optional().parse(store.db.prepare('SELECT * FROM policy_reviews WHERE id=? AND owner=? AND thesis_id=?').get(body.reviewId, owner, thesisId));
        const at = now();
        if (!row || row.used_at !== null || row.expires_at <= at) return c.json({ error: 'Policy authorization rejected' }, 401);
        const document = authorizationSchema.parse(JSON.parse(row.document));
        const review = policyAuthorization(document);
        if (document.version === 1 || document.owner !== owner || document.thesisId !== thesisId || document.nonce !== row.nonce || document.expiresAt <= at
          || JSON.stringify(document.thesis) !== JSON.stringify(thesis.definition) || !store.matchesAccountScope(document)
          || row.document !== review.canonicalDocument || row.hash !== review.hash || row.message !== review.message ||
          !verifyOwnerSignature({ owner, message: review.message, signature: body.signature })) return c.json({ error: 'Policy authorization rejected' }, 401);
        const latest = z.object({ version: z.number().nullable() }).parse(store.db.prepare('SELECT max(version) AS version FROM policies WHERE thesis_id=?').get(thesisId));
        if (document.policyVersion !== (latest.version ?? 0) + 1) return c.json({ error: 'Policy version changed. Request a fresh review.' }, 409);
        if (!validated || !store.matchesValidatedReservation(validated)) return c.json({ error: 'Policy authorization rejected. Request a fresh review.' }, 409);
        if (store.db.prepare('UPDATE policy_reviews SET used_at=? WHERE id=? AND used_at IS NULL').run(at, row.id).changes !== 1) throw new Error('Review already used');
        store.db.prepare('INSERT INTO policies(thesis_id,version,document,hash,signature,created_at) VALUES (?,?,?,?,?,?)').run(thesisId, document.policyVersion, row.document, row.hash, body.signature, at);
        store.audit({ owner, thesisId, kind: 'POLICY_AUTHORIZED', detail: { version: document.policyVersion, hash: row.hash, executionEnabled: false }, now: at });
        return c.json({ hash: row.hash, policyVersion: document.policyVersion, executionEnabled: false });
      });
    } catch { return c.json({ error: 'Policy authorization rejected. Request a fresh review.' }, 409); }
  });
  app.get('/api/executions', c => c.json({ executions: executionHistory(store,c.get('owner')) }));
  app.post('/api/demo/fund-wallet',async c=>{
    z.strictObject({}).parse(await c.req.json());
    if(!localNative)return c.json({error:'Local native simulation only'},404);
    await localNative.fundWallet(c.get('owner'));return c.json({mode:'simulation',testUsdc:'5000'});
  });
  app.post('/api/demo/fire',async c=>{
    if(!localNative)return c.json({error:'Fire Now is available only in local native simulation'},404);
    const {phase}=z.strictObject({phase:z.enum(['entry','exit','stale'])}).parse(await c.req.json());
    await localNative.fire(phase);return c.json({mode:'simulation',phase,conditionsRevalidated:true});
  });
  app.get('/api/example',async c=>{
    await collector.discoverEvent(bitcoinExample.eventId);
    for(const item of bitcoinExample.constituents)collector.subscribe(item.marketId,2);
    return c.json(exampleReadiness(store,collector.snapshot(),now()));
  });
  app.post('/api/example',async c=>{
    z.strictObject({}).parse(await c.req.json());
    const example=exampleReadiness(store,collector.snapshot(),now());
    if(!example.ready || !example.mark)return c.json({error:example.reason},409);
    const mark=BigInt(example.mark.value);
    return store.transaction(()=>{
      const index=store.saveIndex({owner:c.get('owner'),definition:{name:bitcoinExample.indexName,constituents:bitcoinExample.constituents},now:now()});
      const definition=thesisSchema.parse({name:bitcoinExample.name,market:'BTC',direction:'short',collateralUsdMicros:'2000000000',notionalUsdMicros:'300000000',leverageBps:10000,indexVersions:[index.versionId],entry:{operator:'AND',conditions:[{kind:'index',key:index.versionId,measure:'level',operator:'gte',threshold:'3000'},{kind:'probability',key:'POLY-1339768',measure:'level',operator:'gte',threshold:'4500'},{kind:'mark',key:'BTC',measure:'level',operator:'lte',threshold:(mark*101n/100n).toString()}]},exit:{operator:'OR',conditions:[{kind:'index',key:index.versionId,measure:'level',operator:'lte',threshold:'2000'},{kind:'mark',key:'BTC',measure:'level',operator:'gte',threshold:(mark*110n/100n).toString()}]}});
      return c.json({index,thesis:store.saveThesis({owner:c.get('owner'),definition,now:now()})},201);
    });
  });
  app.get('/api/history', c => c.json({ history: store.history(c.get('owner')) }));
  app.notFound(c => c.json({ error: 'Not found' }, 404));
  return app;
}
