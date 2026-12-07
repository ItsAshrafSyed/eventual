import { randomBytes, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { z } from 'zod';
import { accountInspectionSchema } from './phoenix-account.ts';
import type { PhoenixAccountReader } from './phoenix-account.ts';
import type { AccountProvisioner } from './account-provisioner.ts';
import { authorizationSchema, computeIndex, evaluateGroup, indexSchema, isFresh, policySchema, thesisSchema } from '../../../packages/core/src/index.ts';
import type { Observation } from '../../../packages/core/src/index.ts';
import { authenticate, hash, issueChallenge, ownerSchema, policyAuthorization, sessionOwner, verifyOwnerSignature } from './security.ts';
import type { JupiterCollector } from './jupiter.ts';
import type { PhoenixCollector } from './phoenix.ts';
import type { Store, StoredThesis } from './store.ts';

export const integrationChecks = [
  { id: 'metadata', label: 'Phoenix metadata and supported markets', status: 'ready', detail: 'Read-only metadata probe passed with @ellipsis-labs/rise 0.12.1. This does not verify trading.' },
  { id: 'delegation', label: 'Native delegation · local LiteSVM', status: 'ready', detail: 'Delegate entry and child-margin separation passed locally. Delegates can move child collateral to the parent. The paired layout resists public sync in local tests; both accounts require delegation. Live setup and swaps are unverified.' },
  { id: 'exits', label: 'Reduce-only exits and revocation · local LiteSVM', status: 'ready', detail: 'Delegated reduction, close, flat-position protection and post-revocation rejection passed locally. No live Eventual transaction was submitted.' },
  { id: 'fills', label: 'Actual fills and reconciliation', status: 'blocked', detail: 'Actual local fills and public live fills were decoded. Live Eventual account identity, fills, finality and execution reconciliation remain unverified.' },
] satisfies { id: string; label: string; status: 'blocked' | 'ready'; detail: string }[];

export function conditionHistory(store: Store, thesis: StoredThesis, now: number): Map<string, Observation[]> {
  const history = new Map<string, Observation[]>();
  const windowsByKey = new Map<string, Set<number>>();
  const limited = new Set<string>();
  for (const condition of [...thesis.definition.entry.conditions, ...thesis.definition.exit.conditions]) {
    const windows = windowsByKey.get(condition.key) ?? new Set<number>();
    if (condition.windowMs !== undefined) windows.add(condition.windowMs);
    windowsByKey.set(condition.key, windows);
  }
  for (const [key, windows] of windowsByKey) {
    if (!windows.size) { history.set(key, store.observations(key, 1)); continue; }
    const result = store.windowHistory({ key, windowsMs: [...windows], now });
    history.set(key, result.observations);
    if (result.coverage === 'limited') limited.add(key);
  }
  for (const index of store.listIndexes(thesis.owner).filter(item => thesis.definition.indexVersions.includes(item.versionId))) {
    if (limited.has(index.versionId)) continue;
    const constituents = new Map(index.definition.constituents.flatMap(item => {
      const observation = store.observations(item.marketId, 1).at(-1);
      return observation ? [[item.marketId, observation] satisfies [string, Observation]] : [];
    }));
    const result = computeIndex({ definition: index.definition, observations: constituents, now });
    const values = history.get(index.versionId) ?? [];
    // Invalid constituents explicitly override any older valid index level.
    history.set(index.versionId, [...values, { source: 'index', key: index.versionId, value: result.valid ? result.value : '0', providerAt: result.valid ? result.providerAt : null, receivedAt: result.valid ? result.receivedAt : now, valid: result.valid, ...(!result.valid ? { reason: result.reason } : {}) }]);
  }
  return history;
}

export function evaluateThesis(store: Store, thesis: StoredThesis, now: number) {
  const history = conditionHistory(store, thesis, now);
  const entryStatus = evaluateGroup({ group: thesis.definition.entry, history, now });
  const exitStatus = thesis.entryFilled ? evaluateGroup({ group: thesis.definition.exit, history, now }) : { truth: 'unknown', conditions: [], reason: 'Exit activates after an actual entry fill' } satisfies ReturnType<typeof evaluateGroup> & { reason: string };
  const evaluation = { entryStatus, exitStatus, evaluatedAt: now };
  store.db.prepare('INSERT INTO rule_evaluations(thesis_id,detail,evaluated_at) VALUES (?,?,?) ON CONFLICT(thesis_id) DO UPDATE SET detail=excluded.detail,evaluated_at=excluded.evaluated_at').run(thesis.id, JSON.stringify(evaluation), now);
  return evaluation;
}

export function createApp({ store, collector, phoenix, accountReader, accountProvisioner, origin, now = Date.now }: { store: Store; collector: JupiterCollector; phoenix?: PhoenixCollector; accountReader?: Pick<PhoenixAccountReader, 'snapshot'>; accountProvisioner?: AccountProvisioner; origin: string; now?: () => number }) {
  const app = new Hono<{ Variables: { owner: string } }>();
  let accountReadPending = false;
  let nextAccountReadAt = 0;
  const secure = new URL(origin).protocol === 'https:';
  app.use('*', bodyLimit({ maxSize: 64 * 1024, onError: c => c.json({ error: 'Request body exceeds 64KB' }, 413) }));
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store'); c.header('X-Content-Type-Options', 'nosniff');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && c.req.header('origin') !== origin) return c.json({ error: 'Origin does not match this application' }, 403);
    const owner = sessionOwner({ store, token: getCookie(c, 'eventual_session'), now: now() });
    const publicPath = c.req.path.startsWith('/api/auth/') || ['/api/status', '/api/markets', '/api/phoenix/markets', '/api/observations', '/api/search'].includes(c.req.path);
    if (!publicPath && !owner) return c.json({ error: 'Authenticate your wallet first' }, 401);
    if (owner) c.set('owner', owner);
    await next();
  });
  app.onError((error, c) => {
    if (error instanceof z.ZodError) return c.json({ error: 'Invalid request', issues: error.issues.map(item => ({ path: item.path.join('.'), message: item.message })) }, 400);
    if (error instanceof SyntaxError) return c.json({ error: 'Request body must be valid JSON' }, 400);
    return c.json({ error: 'The request could not be completed. No transaction was submitted.' }, 500);
  });
  app.get('/api/status', c => c.json({ mode: store.mode, executionEnabled: false, rpcConfigured: Boolean(accountReader), accountReservationConfigured: store.mode === 'live' && Boolean(accountProvisioner), checks: integrationChecks, collectors: { jupiter: collector.scheduler.state, phoenix: phoenix?.state ?? { status: 'blocked', lastSuccessAt: null } }, trustModel: 'Policies are backend-enforced. Phoenix delegation may permit additional actions. No transaction submission is implemented.' }));
  app.post('/api/phoenix/account-inspection', async c => {
    const body = accountInspectionSchema.parse(await c.req.json());
    if (store.mode !== 'live') return c.json({ error: 'Live account reads are unavailable in simulation.' }, 409);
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
  const markets = () => ({ markets: collector.snapshot().map(market => {
    const observation = store.observations(market.marketId, 1).at(-1);
    return { ...market, valid: observation ? isFresh(observation, now()) : false, reason: observation && !isFresh(observation, now()) ? 'Observation is stale or invalid' : market.reason };
  }), error: collector.scheduler.state.error });
  app.get('/api/markets', c => c.json(markets()));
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
    const windowsMs = z.array(z.coerce.number().int().min(1).max(3600000)).min(1).max(6).optional().parse(c.req.queries('windowMs'));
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
    return { ...thesis, ...evaluateThesis(store, thesis, now()) };
  }) }); });
  app.post('/api/theses', async c => {
    const definition = thesisSchema.parse(await c.req.json());
    try {
      const thesis = store.saveThesis({ owner: c.get('owner'), definition, now: now() });
      for (const condition of [...definition.entry.conditions, ...definition.exit.conditions]) if (condition.kind === 'probability') collector.subscribe(condition.key, 2);
      return c.json({ thesis }, 201);
    } catch { return c.json({ error: 'Thesis references an unavailable index version' }, 409); }
  });
  app.post('/api/theses/:id/arm', c => {
    if (!store.listTheses(c.get('owner')).some(thesis => thesis.id === c.req.param('id'))) return c.json({ error: 'Thesis not found' }, 404);
    store.audit({ owner: c.get('owner'), thesisId: c.req.param('id'), kind: 'ARM_BLOCKED', detail: { checks: integrationChecks.map(check => check.id) }, now: now() });
    return c.json({ error: 'Live arming is disabled until Phoenix delegation, isolation, reduce-only exits, revocation and fill reconciliation are demonstrated.', checks: integrationChecks }, 503);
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
    return c.json({ account: store.getAccountReservation(identity), executionEnabled: false });
  });
  app.post('/api/theses/:id/account', async c => {
    z.object({}).strict().parse(await c.req.json());
    const identity = { owner: c.get('owner'), thesisId: c.req.param('id') };
    if (!store.listTheses(identity.owner).some(thesis => thesis.id === identity.thesisId)) return c.json({ error: 'Thesis not found' }, 404);
    if (store.mode !== 'live') return c.json({ error: 'Live account reservation is unavailable in simulation.' }, 409);
    if (!accountProvisioner) return c.json({ error: 'Server account reservation is not configured.' }, 503);
    try { return c.json({ account: await accountProvisioner.reserve({ ...identity, now: now() }), executionEnabled: false }); }
    catch { return c.json({ error: 'Account reservation failed. Check eligibility and server configuration. No transaction was submitted.' }, 409); }
  });
  app.post('/api/theses/:id/policy-review', async c => {
    const thesis = store.listTheses(c.get('owner')).find(item => item.id === c.req.param('id'));
    if (!thesis) return c.json({ error: 'Thesis not found' }, 404);
    if (!['DRAFT', 'PAUSED'].includes(thesis.state)) return c.json({ error: 'Pause the thesis before changing its policy' }, 409);
    const body = z.object({ policy: policySchema }).strict().parse(await c.req.json());
    const fields = { owner: c.get('owner'), thesisId: thesis.id, thesis: thesis.definition, policy: body.policy, nonce: randomBytes(24).toString('hex'), expiresAt: body.policy.expiresAt };
    authorizationSchema.parse({ ...fields, version: 1, account: fields.owner, policyVersion: 1 });
    if (fields.expiresAt <= now()) return c.json({ error: 'Policy has already expired' }, 400);
    if (store.mode !== 'live') return c.json({ error: 'Live account reservation is unavailable in simulation.' }, 409);
    if (!accountProvisioner) return c.json({ error: 'Server account reservation is not configured.' }, 503);
    let account;
    try { account = await accountProvisioner.reserve({ owner: fields.owner, thesisId: thesis.id, now: now() }); }
    catch { return c.json({ error: 'Account reservation failed. Check eligibility and server configuration. No transaction was submitted.' }, 409); }
    return store.transaction(() => {
      const current = store.listTheses(fields.owner).find(item => item.id === thesis.id);
      if (!current || !['DRAFT', 'PAUSED'].includes(current.state) || current.actualPositionLots !== '0' || current.entryFilled || JSON.stringify(current.definition) !== JSON.stringify(fields.thesis)) return c.json({ error: 'Thesis changed. Request a fresh review.' }, 409);
      if (fields.expiresAt <= now()) return c.json({ error: 'Policy has already expired' }, 400);
      const latest = z.object({ version: z.number().nullable() }).parse(store.db.prepare('SELECT max(version) AS version FROM policies WHERE thesis_id=?').get(thesis.id));
      const nativeScope = { kind: 'phoenix-thesis-pair', parentAccount: account.parentAccount, fundingAccount: account.fundingAccount, pdaIndex: account.pdaIndex, childIndex: account.childIndex, delegatePublicKey: account.delegatePublicKey };
      const document = authorizationSchema.parse({ ...fields, version: 2, account: account.account, nativeScope, policyVersion: (latest.version ?? 0) + 1 });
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
    if (store.mode !== 'live' || !accountProvisioner) return c.json({ error: 'Server account reservation is unavailable.' }, 503);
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
        if (document.version !== 2 || document.owner !== owner || document.thesisId !== thesisId || document.nonce !== row.nonce || document.expiresAt <= at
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
  app.get('/api/history', c => c.json({ history: store.history(c.get('owner')) }));
  app.notFound(c => c.json({ error: 'Not found' }, 404));
  return app;
}
