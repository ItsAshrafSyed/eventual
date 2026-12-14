import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { base58 } from '@scure/base';
import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authorizationSchema, evaluateGroup } from '../../../packages/core/src/index.ts';
import type { Authorization, ThesisDefinition } from '../../../packages/core/src/index.ts';
import { conditionHistory, createApp, evaluateThesis } from './app.ts';
import { JupiterCollector, JupiterScheduler } from './jupiter.ts';
import { authenticate, decryptDelegate, encryptDelegate, issueChallenge, policyAuthorization, sessionOwner, validDelegateMasterKey } from './security.ts';
import { Store } from './store.ts';
import { AccountProvisioner } from './account-provisioner.ts';
import { PhoenixAccountReader } from './phoenix-account.ts';
import { derivePhoenixThesisAccounts } from './phoenix-thesis-accounts.ts';
import { decimalPriceToMicros, PhoenixCollector } from './phoenix.ts';

const stores: Store[] = [];
const schedulers: JupiterScheduler[] = [];
const directories: string[] = [];
const origin = 'http://localhost:3000';
const now = 1_800_000_000_000;

it('reports the bounded mainnet test without implying every market or live adjustment was verified', async () => {
  const { app } = fixture();
  const response = await app.request('/api/status');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ executionEnabled: false, checks: expect.arrayContaining([
    expect.objectContaining({ id: 'fills', status: 'ready', detail: expect.stringContaining('controlled native simulation') }),
    expect.objectContaining({ id: 'live-verification', label: 'Bounded mainnet SOL test', status: 'ready', detail: expect.stringContaining('does not verify live add/trim') }),
  ]) });
});

it('compresses public market metadata without dropping outcomes, resolution rules or freshness fields', async () => {
  const { app } = fixture();
  const plain = await app.request('/api/markets');
  const encoded = await app.request('/api/markets', { headers: { 'accept-encoding': 'gzip' } });
  expect(encoded.headers.get('content-encoding')).toBe('gzip');
  expect(encoded.headers.get('vary')).toContain('Accept-Encoding');
  expect(encoded.headers.get('cache-control')).toBe('no-store');
  const body = await new Response(encoded.body!.pipeThrough(new DecompressionStream('gzip'))).json();
  expect(body).toEqual(await plain.json());
  expect((await app.request('/api/auth/session', { headers: { 'accept-encoding': 'gzip' } })).headers.get('content-encoding')).toBeNull();
});

it('refreshes selected prediction quotes outside the watchlist through one shared, deduplicated rate budget', async () => {
  vi.useFakeTimers(); vi.setSystemTime(now);
  const received = new Map<string, number>();
  const ids = ['POLY-FOUR', 'POLY-FIVE', 'POLY-SIX', 'POLY-SEVEN'];
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/events')) return Response.json({ data: [{ metadata: { title: 'Prediction quotes' }, markets: ['WATCH1', 'WATCH2', 'WATCH3', ...ids].map(id => market(id)) }] });
    const id = path.split('/').at(-1) ?? '';
    received.set(id, Date.now());
    return Response.json(market(id));
  });
  const db = store();
  const collector = new JupiterCollector({ store: db, scheduler: scheduler({ fetcher }) });
  const discovery = collector.discover();
  await vi.advanceTimersByTimeAsync(0); await discovery;
  await vi.advanceTimersByTimeAsync(60000);
  fetcher.mockClear();
  const first = collector.refreshQuotes(ids), duplicate = collector.refreshQuotes(ids);
  await vi.advanceTimersByTimeAsync(7000);
  const result = await first;
  expect(result.error).toBeNull();
  expect(result.markets.map(quote => quote.marketId).sort()).toEqual([...ids].sort());
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect((await duplicate).markets).toEqual(result.markets);
  for (const quote of result.markets) {
    expect(quote.valid).toBe(true);
    expect(quote.receivedAt).toBe(received.get(quote.marketId));
    expect(quote.providerAt).toBeNull();
  }
  const times = [...received.values()];
  expect(times.every((at, i) => i === 0 || at - (times[i - 1] ?? at) >= 2200)).toBe(true);
});

it('requires authentication and bounded known market identities for quote refresh', async () => {
  const { app, headers } = fixture();
  const post = (marketIds: string[], authenticated = true) => app.request('/api/predictions/refresh', { method: 'POST', headers: authenticated ? headers : { origin }, body: JSON.stringify({ marketIds }) });
  expect((await post(['POLY-UNKNOWN'], false)).status).toBe(401);
  expect((await post(['POLY-A', 'POLY-A'])).status).toBe(400);
  expect((await post(['a', 'b', 'c', 'd', 'e'])).status).toBe(400);
  expect((await post(['POLY-UNKNOWN'])).status).toBe(409);
});

it('preserves provider event identities and categories through quote refresh and restart without grouping equal titles', async () => {
  vi.useFakeTimers(); vi.setSystemTime(now);
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/events')) return Response.json({ data: [
      { eventId: 'EVENT-A', category: 'crypto', metadata: { title: 'Same event title', imageUrl: 'https://polymarket-upload.s3.us-east-2.amazonaws.com/BTC+fullsize.png' }, markets: [{ ...market('POLY-A'), rulesPrimary: 'Resolves YES at the closing price.' }] },
      { eventId: 'EVENT-B', category: 'economics', metadata: { title: 'Same event title', imageUrl: 'https://secret@images.example/logo.png' }, markets: [market('POLY-B')] },
      { eventId: {}, category: [], markets: [market('POLY-C')] },
    ] });
    return Response.json(market(path.split('/').at(-1) ?? ''));
  });
  const db = store(), budget = scheduler({ fetcher });
  const collector = new JupiterCollector({ store: db, scheduler: budget });
  const discovery = collector.discover(); await vi.advanceTimersByTimeAsync(0); await discovery;
  const refreshed = collector.refreshQuotes(['POLY-A', 'POLY-B']);
  await vi.advanceTimersByTimeAsync(5000); await refreshed;
  const restored = new JupiterCollector({ store: db, scheduler: budget });
  expect(restored.snapshot()).toEqual(expect.arrayContaining([
    expect.objectContaining({ marketId: 'POLY-A', eventId: 'EVENT-A', category: 'crypto', eventTitle: 'Same event title', eventImageUrl: 'https://polymarket-upload.s3.us-east-2.amazonaws.com/BTC+fullsize.png', resolutionDetails: 'Resolves YES at the closing price.' }),
    expect.objectContaining({ marketId: 'POLY-B', eventId: 'EVENT-B', category: 'economics', eventTitle: 'Same event title', eventImageUrl: null }),
    expect.objectContaining({ marketId: 'POLY-C', eventId: null, category: null }),
  ]));
});

it('cached event discovery cannot replace a newer refreshed quote with an older observation', async () => {
  vi.useFakeTimers(); vi.setSystemTime(now);
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => {
    if (new URL(String(input)).pathname.endsWith('/events')) return Response.json({ data: [{ eventId: 'EVENT-A', category: 'crypto', metadata: { title: 'Example event' }, markets: [market('POLY-A')] }] });
    return Response.json(market('POLY-A', { pricing: { buyYesPriceUsd: 750000, sellYesPriceUsd: 740000 } }));
  });
  const collector = new JupiterCollector({ store: store(), scheduler: scheduler({ fetcher }) });
  const discovery = collector.discover(); await vi.advanceTimersByTimeAsync(0); await discovery;
  await vi.advanceTimersByTimeAsync(2200);
  const refresh = collector.refreshQuotes(['POLY-A']); await vi.advanceTimersByTimeAsync(0); await refresh;
  expect(collector.snapshot()[0]).toMatchObject({ probabilityBps: '7450', valid: true, receivedAt: now + 2200 });
  await collector.discover();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(collector.snapshot()[0]).toMatchObject({ probabilityBps: '7450', valid: true, receivedAt: now + 2200, eventId: 'EVENT-A', category: 'crypto' });
});

it('an older cached malformed response cannot invalidate a newer event quote', async () => {
  vi.useFakeTimers(); vi.setSystemTime(now);
  const event = (fresh = false) => ({ eventId: 'EVENT-A', metadata: { title: 'Example event' }, markets: [market('POLY-A', fresh ? { pricing: { buyYesPriceUsd: 750000, sellYesPriceUsd: 740000 } } : {})] });
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    return Response.json(path.endsWith('/events') ? { data: [event()] } : path.endsWith('/events/EVENT-A') ? event(true) : { malformed: true });
  });
  const collector = new JupiterCollector({ store: store(), scheduler: scheduler({ fetcher }) });
  const discovery = collector.discover(); await vi.advanceTimersByTimeAsync(0); await discovery;
  const malformed = collector.refreshQuotes(['POLY-A']); await vi.advanceTimersByTimeAsync(2200); await malformed;
  expect(collector.snapshot()[0]?.valid).toBe(false);
  const fresh = collector.discoverEvent('EVENT-A'); await vi.advanceTimersByTimeAsync(2200); await fresh;
  expect(collector.snapshot()[0]).toMatchObject({ probabilityBps: '7450', valid: true, receivedAt: now + 4400 });
  await collector.refreshQuotes(['POLY-A']);
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(collector.snapshot()[0]).toMatchObject({ probabilityBps: '7450', valid: true, receivedAt: now + 4400 });
});
function wallet() {
  const keys = generateKeyPairSync('ed25519');
  const owner = base58.encode(keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32));
  return { owner, signature: (message: string) => sign(null, Buffer.from(message), keys.privateKey).toString('base64') };
}
function store(path = ':memory:', mode: 'live' | 'simulation' = 'live') { const value = new Store({ path, mode }); stores.push(value); return value; }
function scheduler(options: ConstructorParameters<typeof JupiterScheduler>[0] = {}) { const value = new JupiterScheduler(options); schedulers.push(value); return value; }
const thesis: ThesisDefinition = {
  name: 'Test thesis', market: 'SOL-PERP', direction: 'long',
  collateralUsdMicros: '100000000', notionalUsdMicros: '200000000', leverageBps: 20000,
  indexVersions: [],
  entry: { operator: 'AND', conditions: [{ kind: 'probability', key: 'POLY-A', measure: 'level', operator: 'gte', threshold: '6000' }] },
  exit: { operator: 'OR', conditions: [{ kind: 'probability', key: 'POLY-A', measure: 'level', operator: 'lte', threshold: '5000' }] },
};
function fixture() {
  const db = store();
  const signer = wallet();
  const issued = issueChallenge({ store: db, owner: signer.owner, origin, now });
  const session = authenticate({ store: db, challengeId: issued.challengeId, signature: signer.signature(issued.message), origin, now });
  const collector = new JupiterCollector({ store: db, scheduler: scheduler(), now: () => now });
  const app = createApp({ store: db, collector, origin, now: () => now });
  const headers = { origin, cookie: `eventual_session=${session.token}`, 'content-type': 'application/json' };
  return { db, signer, app, headers, collector };
}
function market(marketId = 'POLY-A', extras: Record<string, unknown> = {}) {
  return { marketId, title: marketId, status: 'open', result: null, resolveAt: null, closeTime: now / 1000 + 3600, pricing: { buyYesPriceUsd: 650000, sellYesPriceUsd: 640000 }, ...extras };
}
afterEach(() => {
  for (const value of schedulers.splice(0)) value.stop();
  for (const value of stores.splice(0)) { try { value.close(); } catch { /* Already closed in restart tests. */ } }
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('wallet authentication and authorization', () => {
  it('never enables mainnet signing through the owner-operation HTTP endpoint', async () => {
    const { app, headers } = fixture();
    const url = '/api/theses/not-a-thesis/owner-operations/not-an-operation/sign';
    expect((await app.request(url, { method: 'POST', headers: { origin }, body: '{}' })).status).toBe(401);
    expect((await app.request(url, { method: 'POST', headers, body: '{}' })).status).toBe(503);
  });
  it('reads trader state only after owner-bound RPC inspection and keeps partial failures explicit', async () => {
    const { db, collector, headers, signer } = fixture();
    const phoenix = new PhoenixCollector(db);
    const read = vi.spyOn(phoenix, 'readTraderState').mockRejectedValue(new Error('private-provider-detail'));
    const configuration = { account: signer.owner, owner: signer.owner, positionAuthority: signer.owner, pdaIndex: 7, subaccountIndex: 2,
      slot: '123', receivedAt: now, commitment: 'finalized' as const, executionEnabled: false as const, configurationVerified: false,
      snapshot: { source: 'native-finalized', slot: '123' },
      checks: { identity: true, dedicatedConfiguration: true, collateralSweepDisabled: true, delegateSwapDisabled: true, preferencesKnown: true, delegateMatches: null } };
    const inspect = vi.fn().mockResolvedValue(configuration);
    const app = createApp({ store: db, collector, phoenix, origin, now: () => now, accountReader: { snapshot: inspect } });
    const body = JSON.stringify({ account: signer.owner });
    try {
      expect((await app.request('/api/phoenix/account-inspection', { method: 'POST', headers: { origin }, body })).status).toBe(401);
      expect(read).not.toHaveBeenCalled();
      const result = await app.request('/api/phoenix/account-inspection', { method: 'POST', headers, body });
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({ ...configuration, traderState: null });
      expect(inspect).toHaveBeenCalledExactlyOnceWith({ owner: signer.owner, account: signer.owner });
      expect(read).toHaveBeenCalledExactlyOnceWith({ owner: signer.owner, pdaIndex: 7, subaccountIndex: 2 });
      expect((await app.request('/api/phoenix/account-inspection', { method: 'POST', headers, body })).status).toBe(429);
    } finally { phoenix.stop(); }
    const deniedRead = vi.fn().mockRejectedValue(new Error('Invalid RPC identity'));
    const blocked = createApp({ store: db, collector, phoenix, origin, now: () => now, accountReader: { snapshot: deniedRead } });
    expect((await blocked.request('/api/phoenix/account-inspection', { method: 'POST', headers, body })).status).toBe(422);
    expect(read).toHaveBeenCalledTimes(1);
  });
  it('keeps account inspection private and reports an unconfigured RPC without reading it', async () => {
    const { app, headers, signer } = fixture();
    const body = JSON.stringify({ account: signer.owner });
    expect((await app.request('/api/phoenix/account-inspection', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body })).status).toBe(401);
    expect((await app.request('/api/phoenix/account-inspection', { method: 'POST', headers, body })).status).toBe(503);
  });
  it('binds account inspection to the authenticated wallet, rate-limits it and hides transport errors', async () => {
    const { db, collector, headers, signer } = fixture();
    const inspect = vi.fn().mockRejectedValue(new Error('Transport error with private-transport-token'));
    const app = createApp({ store: db, collector, origin, now: () => now, accountReader: { snapshot: inspect } });
    const body = JSON.stringify({ account: signer.owner });
    const response = await app.request('/api/phoenix/account-inspection', { method: 'POST', headers, body });
    expect(response.status).toBe(422);
    expect(await response.text()).not.toContain('private-transport-token');
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ owner: signer.owner, account: signer.owner });
    expect((await app.request('/api/phoenix/account-inspection', { method: 'POST', headers, body })).status).toBe(429);
    expect((await app.request('/api/phoenix/account-inspection', { method: 'POST', headers, body: JSON.stringify({ account: signer.owner, owner: wallet().owner }) })).status).toBe(400);
  });
  it('verifies a real Ed25519 signature and consumes a challenge once', () => {
    const db = store(); const signer = wallet();
    const challenge = issueChallenge({ store: db, owner: signer.owner, origin, now });
    expect(challenge.message).toContain(`URI: ${origin}`);
    const signature = signer.signature(challenge.message);
    const session = authenticate({ store: db, ...challenge, signature, origin, now });
    expect(sessionOwner({ store: db, token: session.token, now })).toBe(signer.owner);
    expect(sessionOwner({ store: db, token: session.token, now: session.expiresAt })).toBeNull();
    expect(() => authenticate({ store: db, ...challenge, signature, origin, now })).toThrow('Invalid or expired challenge');
    expect(db.db.prepare('SELECT token_hash FROM sessions').get()).not.toEqual({ token_hash: session.token });
  });
  it('rejects expired, altered, cross-origin and other-owner signatures without consuming a valid challenge', () => {
    const db = store(); const signer = wallet();
    const challenge = issueChallenge({ store: db, owner: signer.owner, origin, now });
    const signature = signer.signature(challenge.message);
    for (const input of [
      { signature, origin, now: challenge.expiresAt },
      { signature: signer.signature(`${challenge.message}!`), origin, now },
      { signature, origin: 'https://other.example', now },
      { signature: wallet().signature(challenge.message), origin, now },
    ]) expect(() => authenticate({ store: db, challengeId: challenge.challengeId, ...input })).toThrow();
    expect(authenticate({ store: db, challengeId: challenge.challengeId, signature, origin, now }).owner).toBe(signer.owner);
  });
  it('rate limits repeated challenges for the same owner', () => {
    const db = store(); const owner = wallet().owner;
    for (let index = 0; index < 10; index += 1) issueChallenge({ store: db, owner, origin, now });
    expect(() => issueChallenge({ store: db, owner, origin, now })).toThrow('rate limit');
    expect(() => issueChallenge({ store: db, owner, origin, now: now + 60001 })).not.toThrow();
  });
  it('encrypts delegate material and rejects tampering or an account mismatch', () => {
    const masterKey = randomBytes(32).toString('base64'); const secret = randomBytes(64);
    const identity = { owner: wallet().owner, thesisId: 'thesis', account: wallet().owner };
    const encrypted = encryptDelegate({ secret, masterKey, ...identity });
    expect(encrypted).not.toContain(secret.toString('base64'));
    expect(decryptDelegate({ encrypted, masterKey, ...identity })).toEqual(secret);
    expect(() => decryptDelegate({ encrypted, masterKey, ...identity, account: wallet().owner })).toThrow();
    const tampered: { ciphertext: string } = JSON.parse(encrypted);
    tampered.ciphertext = Buffer.alloc(64).toString('base64');
    expect(() => decryptDelegate({ encrypted: JSON.stringify(tampered), masterKey, ...identity })).toThrow();
    expect(() => decryptDelegate({ encrypted, masterKey: randomBytes(32).toString('base64'), ...identity })).toThrow();
  });
  it('decrypts a legacy ciphertext with equivalent valid padded, unpadded, and URL-safe master keys', () => {
    const bytes = Buffer.alloc(32, 255);
    const padded = bytes.toString('base64');
    const url = bytes.toString('base64url');
    const secret = randomBytes(32);
    const identity = { owner: wallet().owner, thesisId: 'legacy-thesis', account: wallet().owner };
    const encrypted = encryptDelegate({ secret, masterKey: padded, ...identity });
    for (const masterKey of [padded, padded.slice(0, -1), url, url + '=']) {
      expect(validDelegateMasterKey(masterKey)).toBe(true);
      expect(decryptDelegate({ encrypted, masterKey, ...identity })).toEqual(secret);
    }
    for (const malformed of [padded + '!', padded + '\n', url + '==', padded.replace('/', '-'), 'A'.repeat(42), 'A'.repeat(44), padded.slice(0, -2) + '/=', randomBytes(33).toString('base64')]) {
      expect(validDelegateMasterKey(malformed)).toBe(false);
      expect(() => decryptDelegate({ encrypted, masterKey: malformed, ...identity })).toThrow();
    }
  });
  it('hashes canonical immutable policy contents and binds all authority fields', () => {
    const document: Authorization = { version: 1, owner: wallet().owner, account: wallet().owner, thesisId: 'thesis', policyVersion: 1, thesis,
      policy: { market: thesis.market, direction: thesis.direction, totalNotionalUsdMicros: '200000000', perOrderNotionalUsdMicros: '200000000', maxLeverageBps: 20000, marginUsdMicros: '100000000', slippageBps: 50, minEntryPriceUsdMicros: '1', maxEntryPriceUsdMicros: '1000000000', expiresAt: now + 3600000, minTradeIntervalMs: 10000, exitsAfterExpiry: true }, nonce: '1234567890123456', expiresAt: now + 300000 };
    const golden = policyAuthorization({ ...document, owner: 'historical-owner', account: 'historical-account' });
    expect(golden.hash).toBe('a6948352080bc7bd07a335197abe724d73213b83fe9188399fa01987b77869fc');
    expect(golden.message).toBe(`Eventual execution policy v1\nSHA-256: a6948352080bc7bd07a335197abe724d73213b83fe9188399fa01987b77869fc\n\n${golden.canonicalDocument}\n\nBackend-enforced policy. Phoenix delegation may permit actions beyond this policy. Exits after expiry: continue while delegated.`);
    const original = policyAuthorization(document);
    expect(policyAuthorization({ ...document, policy: { ...document.policy } }).hash).toBe(original.hash);
    for (const changed of [{ ...document, owner: wallet().owner }, { ...document, account: wallet().owner }, { ...document, nonce: '6543210987654321' }, { ...document, expiresAt: now + 200000 }, { ...document, policyVersion: 2 }, { ...document, thesis: { ...thesis, name: 'Changed thesis' } }, { ...document, policy: { ...document.policy, slippageBps: 51 } }]) expect(policyAuthorization(changed).hash).not.toBe(original.hash);
    expect(original.message).toContain('Exits after expiry: continue while delegated');
  });
  it('binds every paired authority in v2 and rejects colliding or malformed roles', async () => {
    const signer = wallet();
    const pair = await derivePhoenixThesisAccounts({ owner: signer.owner, pdaIndex: 1 });
    const paired = authorizationSchema.parse({ version: 2, owner: signer.owner, account: pair.childAccount, thesisId: 'thesis', policyVersion: 1, thesis, nonce: '1234567890123456', expiresAt: now + 300000,
      nativeScope: { kind: 'phoenix-thesis-pair', parentAccount: pair.parentAccount, fundingAccount: pair.fundingAccount, pdaIndex: 1, childIndex: 1, delegatePublicKey: wallet().owner },
      policy: { market: thesis.market, direction: thesis.direction, totalNotionalUsdMicros: '200000000', perOrderNotionalUsdMicros: '200000000', maxLeverageBps: 20000, marginUsdMicros: '100000000', slippageBps: 50, minEntryPriceUsdMicros: '1', maxEntryPriceUsdMicros: '1000000000', expiresAt: now + 3600000, minTradeIntervalMs: 10000, exitsAfterExpiry: true } });
    if (paired.version !== 2) throw new Error('Invalid paired fixture');
    const original = policyAuthorization(paired);
    expect(original.message).toContain('child exposure is not the full native authority');
    for (const changed of [
      { ...paired, owner: wallet().owner }, { ...paired, account: wallet().owner }, { ...paired, thesisId: 'changed' },
      { ...paired, nonce: '6543210987654321' }, { ...paired, expiresAt: now + 200000 }, { ...paired, policyVersion: 2 },
      ...(['parentAccount', 'fundingAccount', 'delegatePublicKey'] as const).map(key => ({ ...paired, nativeScope: { ...paired.nativeScope, [key]: wallet().owner } })),
      { ...paired, nativeScope: { ...paired.nativeScope, pdaIndex: 2 } },
    ]) expect(policyAuthorization(changed).hash).not.toBe(original.hash);
    for (const changed of [
      { ...paired, nativeScope: { ...paired.nativeScope, delegatePublicKey: paired.owner } },
      { ...paired, nativeScope: { ...paired.nativeScope, parentAccount: paired.account } },
      { ...paired, nativeScope: { ...paired.nativeScope, fundingAccount: paired.nativeScope.parentAccount } },
      { ...paired, nativeScope: { ...paired.nativeScope, pdaIndex: 0 } },
      { ...paired, nativeScope: { ...paired.nativeScope, pdaIndex: 101 } },
      { ...paired, nativeScope: { ...paired.nativeScope, childIndex: 2 } },
      { ...paired, nativeScope: { ...paired.nativeScope, parentAccount: 'invalid' } },
    ]) expect(authorizationSchema.safeParse(changed).success).toBe(false);
  });
});

describe('persistent state and recovery', () => {
  it('evaluates hour momentum beyond the latest1000 high-frequency samples with exact per-window baselines', () => {
    const db = store();
    const definition: ThesisDefinition = { ...thesis, entry: { operator: 'AND', conditions: [
      { kind: 'mark', key: 'SOL', measure: 'relative_change', windowMs: 3600000, operator: 'gte', threshold: '300' },
      { kind: 'mark', key: 'SOL', measure: 'relative_change', windowMs: 123456, operator: 'gte', threshold: '11' },
    ] } };
    const saved = db.saveThesis({ owner: wallet().owner, definition, now });
    db.transaction(() => {
      for (let sample = 0; sample <= 36000; sample += 1) db.addObservation({ source: 'phoenix', key: 'SOL', value: (100000000n + BigInt(sample) * 100n).toString(), receivedAt: now - 3600000 + sample * 100, providerAt: null, valid: true });
    });
    const history = conditionHistory(db, saved, now);
    expect(evaluateGroup({ group: definition.entry, history, now })).toMatchObject({ truth: 'true', conditions: [{ value: '360' }, { value: '11' }] });
    expect(history.get('SOL')?.length).toBeLessThan(2000);
    expect(history.get('SOL')?.some(observation => observation.receivedAt === now - 123500)).toBe(true);
  });
  it.each(['invalid', 'stale-provider', 'source-change', 'zero-mark', 'gap'])('keeps %s evidence during history compaction', variant => {
    const db = store();
    db.transaction(() => {
      for (let sample = 0; sample <= 6000; sample += 1) {
        if (variant === 'gap' && sample > 3000 && sample <= 4100) continue;
        const receivedAt = now - 60000 + sample * 10;
        db.addObservation({ source: sample === 3001 && variant === 'source-change' ? 'jupiter' : 'phoenix', key: 'SOL', value: sample === 3001 && variant === 'zero-mark' ? '0' : (100000000n + BigInt(sample) * 100n).toString(), receivedAt, providerAt: sample === 3001 && variant === 'stale-provider' ? receivedAt - 10001 : null, valid: !(sample === 3001 && variant === 'invalid') });
      }
    });
    const result = db.windowHistory({ key: 'SOL', windowsMs: [60000], now });
    expect(result.coverage).toBe('complete');
    expect(evaluateGroup({ group: { operator: 'AND', conditions: [{ kind: 'mark', key: 'SOL', measure: 'relative_change', windowMs: 60000, operator: 'gte', threshold: '50' }] }, history: new Map([['SOL', result.observations]]), now }).truth).toBe('unknown');
  });
  it('keeps resource-limited momentum unknown instead of evaluating a truncated suffix', () => {
    const db = store();
    db.transaction(() => {
      for (let sample = 0; sample <= 50001; sample += 1) db.addObservation({ source: 'phoenix', key: 'SOL', value: '100000000', receivedAt: now - 50001 + sample, providerAt: null, valid: true });
    });
    expect(db.windowHistory({ key: 'SOL', windowsMs: [60000], now })).toMatchObject({ coverage: 'limited', observations: [] });
    const definition: ThesisDefinition = { ...thesis, entry: { operator: 'AND', conditions: [{ kind: 'mark', key: 'SOL', measure: 'relative_change', windowMs: 60000, operator: 'gte', threshold: '0' }] } };
    const saved = db.saveThesis({ owner: wallet().owner, definition, now });
    expect(evaluateGroup({ group: definition.entry, history: conditionHistory(db, saved, now), now }).truth).toBe('unknown');
  });
  it('migrates an existing database without discarding data and rejects legacy origin-less challenges', () => {
    const directory = mkdtempSync(join(tmpdir(), 'eventual-migration-')); directories.push(directory);
    const path = join(directory, 'live.sqlite'); const legacy = new DatabaseSync(path); const signer = wallet();
    legacy.exec(readFileSync(new URL('../migrations/001-initial.sql', import.meta.url), 'utf8'));
    legacy.prepare('INSERT INTO schema_migrations VALUES (1,?)').run(now);
    legacy.prepare('INSERT INTO challenges(id,owner,message,expires_at) VALUES (?,?,?,?)').run('old-challenge', signer.owner, 'old message', now + 300000);
    legacy.prepare('INSERT INTO theses(id,owner,definition,state,created_at,updated_at) VALUES (?,?,?,?,?,?)').run('legacy-thesis', signer.owner, JSON.stringify(thesis), 'DRAFT', now, now);
    legacy.prepare('INSERT INTO accounts(thesis_id,owner,account,delegate_public_key) VALUES (?,?,?,?)').run('legacy-thesis', signer.owner, 'old-account', 'old-delegate');
    legacy.prepare('INSERT INTO credentials(thesis_id,ciphertext) VALUES (?,?)').run('legacy-thesis', 'legacy-ciphertext');
    legacy.prepare('INSERT INTO policies(thesis_id,version,document,hash,signature,created_at) VALUES (?,?,?,?,?,?)').run('legacy-thesis', 1, 'legacy-document', 'legacy-hash', 'legacy-signature', now);
    legacy.prepare('INSERT INTO attempts(id,thesis_id,account,policy_version,rule_id,status,signed_bytes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').run('old-attempt', 'legacy-thesis', 'old-account', 1, 'entry', 'FAILED', Buffer.from('legacy-bytes'), now, now);
    legacy.close(); const migrated = store(path);
    expect(migrated.db.prepare('SELECT owner,origin FROM challenges').get()).toMatchObject({ owner: signer.owner, origin: null });
    expect(() => authenticate({ store: migrated, challengeId: 'old-challenge', signature: signer.signature('old message'), origin, now })).toThrow();
    expect(migrated.db.prepare('SELECT count(*) AS count FROM schema_migrations').get()).toMatchObject({ count: readdirSync(new URL('../migrations/', import.meta.url)).filter(file => /^\d{3}-.+\.sql$/.test(file)).length });
    expect(migrated.db.prepare('SELECT account,delegate_public_key,parent_account,pda_index FROM accounts').get()).toMatchObject({ account: 'old-account', delegate_public_key: 'old-delegate', parent_account: null, pda_index: null });
    expect(migrated.db.prepare('SELECT ciphertext FROM credentials').get()).toMatchObject({ ciphertext: 'legacy-ciphertext' });
    expect(migrated.db.prepare('SELECT document,hash,signature FROM policies').get()).toMatchObject({ document: 'legacy-document', hash: 'legacy-hash', signature: 'legacy-signature' });
    expect(migrated.db.prepare('SELECT action,receipt,signed_bytes FROM attempts').get()).toMatchObject({ action: null, receipt: null, signed_bytes: new Uint8Array(Buffer.from('legacy-bytes')) });
    expect(migrated.getAccountReservation({ owner: signer.owner, thesisId: 'legacy-thesis' })).toBeNull();
    migrated.close(); expect(() => store(path)).not.toThrow();
  });
  it('freezes index versions and enforces ownership of references', () => {
    const db = store(); const owner = wallet().owner;
    const definition = { name: 'Expectation', constituents: [{ marketId: 'A', weightBps: 5000, inverted: false }, { marketId: 'B', weightBps: 5000, inverted: true }] };
    const first = db.saveIndex({ owner, definition, now });
    const second = db.saveIndex({ owner, indexId: first.id, definition: { ...definition, name: 'Changed' }, now: now + 1 });
    expect(first.version).toBe(1); expect(second.version).toBe(2);
    expect(db.listIndexes(owner).find(index => index.versionId === first.versionId)?.definition.name).toBe('Expectation');
    expect(() => db.saveIndex({ owner: wallet().owner, indexId: first.id, definition })).toThrow('not found');
    expect(() => db.saveThesis({ owner, definition: { ...thesis, indexVersions: ['missing:1'] } })).toThrow();
    expect(() => db.saveThesis({ owner, definition: { ...thesis, entry: { operator: 'AND', conditions: [{ kind: 'index', key: first.versionId, measure: 'level', operator: 'gte', threshold: '6000' }] } } })).toThrow('frozen');
  });
  it('persists claims and uncertain transaction identity across restart without replacing bytes', () => {
    const directory = mkdtempSync(join(tmpdir(), 'eventual-test-')); directories.push(directory);
    const path = join(directory, 'live.sqlite'); const db = store(path); const owner = wallet().owner;
    const draft = db.saveThesis({ owner, definition: thesis, now });
    expect(db.claimRule({ thesisId: draft.id, policyVersion: 1, ruleId: 'entry', now })).toBe(true);
    expect(db.claimRule({ thesisId: draft.id, policyVersion: 1, ruleId: 'entry', now })).toBe(false);
    db.db.prepare('INSERT INTO attempts(id,thesis_id,account,policy_version,rule_id,status,signed_bytes,transaction_id,blockhash,last_valid_block_height,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run('attempt', draft.id, 'isolated-account', 1, 'entry', 'UNCERTAIN', Buffer.from('synthetic-test-bytes'), 'synthetic-test-id', 'test-blockhash', '100', now, now);
    expect(() => db.changeState({ owner, id: draft.id, to: 'CANCELLED' })).toThrow('reconciliation');
    db.close(); const reopened = store(path);
    expect(reopened.recover(now + 1)).toBe(1);
    expect(reopened.recover(now + 2)).toBe(0);
    expect(reopened.listTheses(owner)[0]?.state).toBe('RECONCILING');
    expect(reopened.claimRule({ thesisId: draft.id, policyVersion: 1, ruleId: 'entry' })).toBe(false);
    expect(reopened.db.prepare('SELECT transaction_id,blockhash,last_valid_block_height FROM attempts').get()).toMatchObject({ transaction_id: 'synthetic-test-id', blockhash: 'test-blockhash', last_valid_block_height: '100' });
    expect(() => reopened.db.prepare('INSERT INTO attempts(id,thesis_id,account,policy_version,rule_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').run('replacement', draft.id, 'isolated-account', 1, 'entry', 'PREPARED', now, now)).toThrow();
  });
  it('refuses live collector use of simulation storage and refuses reopening one mode as the other', () => {
    const simulated = store(':memory:', 'simulation');
    expect(() => new JupiterCollector({ store: simulated, scheduler: scheduler() })).toThrow('live database');
    const directory = mkdtempSync(join(tmpdir(), 'eventual-mode-')); directories.push(directory);
    const path = join(directory, 'simulation.sqlite'); const db = store(path, 'simulation'); db.close();
    expect(() => new Store({ path, mode: 'live' })).toThrow('mode mismatch');
  });
  it('records current level conditions while keeping exits inactive before an actual fill', () => {
    const db = store(); const saved = db.saveThesis({ owner: wallet().owner, definition: thesis, now });
    db.addObservation({ source: 'jupiter', key: 'POLY-A', value: '6500', providerAt: null, receivedAt: now, valid: true });
    expect(evaluateThesis(db, saved, now)).toMatchObject({ entryStatus: { truth: 'true' }, exitStatus: { truth: 'unknown' }, evaluatedAt: now });
    expect(evaluateThesis(db, saved, now + 20001)).toMatchObject({ entryStatus: { truth: 'unknown' } });
    expect(db.db.prepare('SELECT count(*) AS count FROM rule_evaluations').get()).toMatchObject({ count: 1 });
    expect(db.db.prepare('SELECT evaluated_at FROM rule_evaluations').get()).toMatchObject({ evaluated_at: now + 20001 });
    expect(db.listTheses(saved.owner)[0]?.state).toBe('DRAFT');
  });
});

describe('HTTP boundaries', () => {
  it('keeps index observations owner-private while public provider observations stay public', async () => {
    const { app, db, signer, headers } = fixture();
    const index = db.saveIndex({ owner: signer.owner, definition: { name: 'Private', constituents: [{ marketId: 'A', weightBps: 5000, inverted: false }, { marketId: 'B', weightBps: 5000, inverted: false }] }, now });
    db.addObservation({ source: 'index', key: index.versionId, value: '8000', providerAt: null, receivedAt: now, valid: true });
    db.addObservation({ source: 'jupiter', key: 'A', value: '8000', providerAt: null, receivedAt: now, valid: true });
    expect((await app.request(`/api/observations?key=${index.versionId}`)).status).toBe(403);
    expect((await app.request(`/api/observations?key=${index.versionId}`, { headers })).status).toBe(200);
    expect((await app.request('/api/observations?key=A')).status).toBe(200);
  });
  it('serves exact repeated history windows and rejects requests above the bounded API limits', async () => {
    const { app, db } = fixture();
    for (let sample = 0; sample <= 3600; sample += 1) db.addObservation({ source: 'phoenix', key: 'SOL', value: '100000000', receivedAt: now - 3600000 + sample * 1000, providerAt: null, valid: true });
    const response = await app.request('/api/observations?key=SOL&windowMs=3600000&windowMs=123456');
    expect(response.status).toBe(200);
    const body: { observations: { receivedAt: number }[]; coverage: string } = await response.json();
    expect(body.coverage).toBe('complete');
    expect(body.observations.some(observation => observation.receivedAt === now - 124000)).toBe(true);
    expect(body.observations.some(observation => observation.receivedAt === now - 3600000)).toBe(true);
    expect((await app.request('/api/observations?key=SOL&windowMs=14400000')).status).toBe(200);
    expect((await app.request('/api/observations?key=SOL&windowMs=86400001')).status).toBe(400);
    expect((await app.request(`/api/observations?key=SOL&${Array(7).fill('windowMs=60000').join('&')}`)).status).toBe(400);
  });
  it('requires an origin and session for writes and never exposes an execution bypass', async () => {
    const { app, headers } = fixture();
    expect((await app.request('/api/theses')).status).toBe(401);
    expect((await app.request('/api/theses', { method: 'POST', headers: { ...headers, origin: 'https://attacker.example' }, body: JSON.stringify(thesis) })).status).toBe(403);
    expect((await app.request('/api/theses', { method: 'POST', headers, body: '{' })).status).toBe(400);
    expect((await app.request('/api/fire-now', { method: 'POST', headers, body: '{}' })).status).toBe(404);
    const response = await app.request('/api/status');
    expect(await response.json()).toMatchObject({ mode: 'live', executionEnabled: false });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
  it('creates a draft and blocks arming without changing state', async () => {
    const { app, db, signer, headers } = fixture();
    expect((await app.request('/api/theses', { method: 'POST', headers, body: JSON.stringify(thesis) })).status).toBe(201);
    const saved = db.listTheses(signer.owner)[0]; expect(saved).toBeDefined();
    const response = await app.request(`/api/theses/${saved?.id}/arm`, { method: 'POST', headers, body: '{}' });
    expect(response.status).toBe(503);
    expect(db.listTheses(signer.owner)[0]?.state).toBe('DRAFT');
    expect(db.history(signer.owner)[0]?.kind).toBe('ARM_BLOCKED');
  });
  it('rejects stale index constituents even if metadata says valid', async () => {
    const { app, db, headers, collector } = fixture();
    const old = now - 20001;
    for (const key of ['A', 'B']) db.addObservation({ source: 'jupiter', key, value: '5000', providerAt: null, receivedAt: old, valid: true });
    vi.spyOn(collector, 'snapshot').mockReturnValue(['A', 'B'].map(marketId => ({ marketId, title: marketId, eventTitle: null, status: 'open', closeTime: null, probabilityBps: '5000', providerAt: null, receivedAt: old, valid: true, reason: null })));
    const response = await app.request('/api/indexes', { method: 'POST', headers, body: JSON.stringify({ definition: { name: 'Stale', constituents: [{ marketId: 'A', weightBps: 5000, inverted: false }, { marketId: 'B', weightBps: 5000, inverted: false }] } }) });
    expect(response.status).toBe(409);
  });
  function reservationFixture() {
    const { db, signer, headers, collector, app: unconfiguredApp } = fixture();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const request = z.object({ id: z.string(), params: z.tuple([z.array(z.string()), z.unknown()]) }).parse(JSON.parse(String(init?.body)));
      return Response.json({ jsonrpc: '2.0', id: request.id, result: { context: { slot: 100 }, value: request.params[0].map(() => null) } });
    });
    vi.stubGlobal('fetch', fetcher);
    const reader = new PhoenixAccountReader('https://rpc.example/');
    vi.spyOn(reader, 'findUnusedChild').mockImplementation(async (owner, excluded) => { const legacy = await reader.findUnusedNamespace(owner, excluded); return { ...await derivePhoenixThesisAccounts({ owner, pdaIndex: 0, childIndex: legacy.pdaIndex }), availabilitySlot: legacy.availabilitySlot, receivedAt: legacy.receivedAt }; });
    const masterKey = randomBytes(32).toString('base64');
    const accountProvisioner = new AccountProvisioner({ store: db, reader, masterKey });
    let at = now;
    const app = createApp({ store: db, collector, accountProvisioner, origin, now: () => at });
    return { app, unconfiguredApp, db, signer, headers, fetcher, collector, reader, masterKey, accountProvisioner, setTime: (time: number) => { at = time; } };
  }
  const body = { policy: { market: thesis.market, direction: thesis.direction, totalNotionalUsdMicros: '200000000', perOrderNotionalUsdMicros: '200000000', maxLeverageBps: 20000, marginUsdMicros: '100000000', slippageBps: 50, minEntryPriceUsdMicros: '1', maxEntryPriceUsdMicros: '1000000000', expiresAt: now + 3600000, minTradeIntervalMs: 10000, exitsAfterExpiry: false } };
  it('authorizes immutable policy once from a synthetic finalized reservation and requires a fresh review after cancellation', async () => {
    const { app, db, signer, headers } = reservationFixture();
    const saved = db.saveThesis({ owner: signer.owner, definition: thesis, now });
    const review = await app.request(`/api/theses/${saved.id}/policy-review`, { method: 'POST', headers, body: JSON.stringify(body) });
    expect(review.status).toBe(200);
    const result = z.object({ reviewId: z.string(), message: z.string(), document: z.object({ version: z.literal(4) }), account: z.object({ parentAccount: z.string(), account: z.string(), delegatePublicKey: z.string(), setupStatus: z.literal('reserved'), executionEnabled: z.literal(false) }) }).parse(await review.json());
    expect(result.message).toContain('shared parent remains owner-controlled');
    expect(result.account.parentAccount).toBe((await derivePhoenixThesisAccounts({ owner: signer.owner, pdaIndex: 0, childIndex: 1 })).parentAccount);
    const authorization = JSON.stringify({ reviewId: result.reviewId, signature: signer.signature(result.message) });
    const authorize = () => app.request(`/api/theses/${saved.id}/policy-authorize`, { method: 'POST', headers, body: authorization });
    db.db.prepare("UPDATE theses SET state='BLOCKED' WHERE id=?").run(saved.id);
    expect((await app.request(`/api/theses/${saved.id}/policy-review`, { method: 'POST', headers, body: JSON.stringify(body) })).status).toBe(409);
    expect((await authorize()).status).toBe(409);
    db.changeState({ owner: signer.owner, id: saved.id, to: 'PAUSED', now });
    expect((await authorize()).status).toBe(200);
    expect((await authorize()).status).toBe(401);
    db.changeState({ owner: signer.owner, id: saved.id, to: 'CANCELLED', now });
    expect((await authorize()).status).toBe(409);
    expect(db.db.prepare('SELECT count(*) AS count FROM policies').get()).toMatchObject({ count: 1 });
  });
  it.each(['wrong-master', 'missing', 'tampered', 'changed-during-validation'] as const)('does not consume an outstanding review when delegate credentials are %s', async failure => {
    const { app, db, signer, headers, fetcher, collector, reader, masterKey, accountProvisioner } = reservationFixture();
    const saved = db.saveThesis({ owner: signer.owner, definition: thesis, now });
    const reviewPath = `/api/theses/${saved.id}/policy-review`;
    const reviewResponse = await app.request(reviewPath, { method: 'POST', headers, body: JSON.stringify(body) });
    expect(reviewResponse.status).toBe(200);
    const review = z.object({ reviewId: z.string(), message: z.string() }).parse(await reviewResponse.json());
    const encrypted = z.object({ ciphertext: z.string() }).parse(db.db.prepare('SELECT ciphertext FROM credentials WHERE thesis_id=?').get(saved.id)).ciphertext;
    const account = db.getAccountReservation({ owner: signer.owner, thesisId: saved.id });
    if (!account) throw new Error('Missing reservation');
    let authorizeApp = app;
    if (failure === 'wrong-master') {
      const restarted = new AccountProvisioner({ store: db, reader, masterKey: randomBytes(32).toString('base64') });
      authorizeApp = createApp({ store: db, collector, accountProvisioner: restarted, origin, now: () => now });
    } else if (failure === 'missing') {
      db.db.prepare('DELETE FROM credentials WHERE thesis_id=?').run(saved.id);
    } else if (failure === 'tampered') {
      db.db.prepare('UPDATE credentials SET ciphertext=? WHERE thesis_id=?').run('{}', saved.id);
    } else {
      const seed = decryptDelegate({ encrypted, masterKey, ...account });
      const replacement = encryptDelegate({ secret: seed, masterKey, ...account });
      seed.fill(0);
      const validate = accountProvisioner.validateExisting.bind(accountProvisioner);
      vi.spyOn(accountProvisioner, 'validateExisting').mockImplementationOnce(input => {
        const validated = validate(input);
        db.db.prepare('UPDATE credentials SET ciphertext=? WHERE thesis_id=?').run(replacement, saved.id);
        return validated;
      });
    }
    const authorize = (target: typeof app) => target.request(`/api/theses/${saved.id}/policy-authorize`, { method: 'POST', headers, body: JSON.stringify({ reviewId: review.reviewId, signature: signer.signature(review.message) }) });
    expect((await authorize(authorizeApp)).status).toBe(409);
    expect(db.db.prepare('SELECT used_at FROM policy_reviews WHERE id=?').get(review.reviewId)).toMatchObject({ used_at: null });
    expect(db.db.prepare('SELECT count(*) AS count FROM policies').get()).toMatchObject({ count: 0 });
    expect(db.history(signer.owner).some(row => row.kind === 'POLICY_AUTHORIZED')).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(db.getAccountReservation(account)).toEqual(account);
    db.db.prepare('INSERT INTO credentials (thesis_id,ciphertext) VALUES (?,?) ON CONFLICT(thesis_id) DO UPDATE SET ciphertext=excluded.ciphertext').run(saved.id, encrypted);
    expect((await authorize(app)).status).toBe(200);
    expect((await authorize(app)).status).toBe(401);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('keeps reservation private and rejects overrides and invalid policy before RPC', async () => {
    const { app, unconfiguredApp, db, signer, headers, fetcher } = reservationFixture();
    const saved = db.saveThesis({ owner: signer.owner, definition: thesis, now });
    const path = `/api/theses/${saved.id}/account`;
    const reviewPath = `/api/theses/${saved.id}/policy-review`;
    const post = (path: string, payload: unknown, customHeaders = headers) => app.request(path, { method: 'POST', headers: customHeaders, body: JSON.stringify(payload) });
    expect((await app.request(path)).status).toBe(401);
    expect((await app.request(path, { headers })).status).toBe(200);
    expect(await (await app.request(path, { headers })).json()).toMatchObject({ account: null, executionEnabled: false });
    expect((await post(path, {}, { ...headers, origin: 'https://attacker.example' })).status).toBe(403);
    expect((await post(path, { owner: signer.owner })).status).toBe(400);
    expect((await post(reviewPath, { ...body, account: signer.owner })).status).toBe(400);
    expect((await post(reviewPath, { policy: { ...body.policy, market: 'BTC' } })).status).toBe(400);
    expect((await post(reviewPath, { policy: { ...body.policy, expiresAt: now } })).status).toBe(400);
    expect((await unconfiguredApp.request(path, { method: 'POST', headers, body: '{}' })).status).toBe(503);
    expect((await unconfiguredApp.request(reviewPath, { method: 'POST', headers, body: JSON.stringify(body) })).status).toBe(503);
    expect(await (await unconfiguredApp.request('/api/status')).json()).toMatchObject({ accountReservationConfigured: false });
    expect(await (await app.request('/api/status')).json()).toMatchObject({ accountReservationConfigured: true });
    expect(fetcher).not.toHaveBeenCalled();
    const other = wallet();
    const challenge = issueChallenge({ store: db, owner: other.owner, origin, now });
    const { token } = authenticate({ store: db, ...challenge, signature: other.signature(challenge.message), origin, now });
    const otherHeaders = { ...headers, cookie: `eventual_session=${token}` };
    expect((await app.request(path, { headers: otherHeaders })).status).toBe(404);
    expect((await post(path, {}, otherHeaders)).status).toBe(404);
    const response = await post(path, {});
    expect(response.status).toBe(200);
    const reservation = await response.json();
    expect(reservation).toMatchObject({ account: { setupStatus: 'reserved', executionEnabled: false } });
    expect(await (await post(path, {})).json()).toEqual(reservation);
    expect(await (await app.request(path, { headers })).json()).toEqual(reservation);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(reservation)).not.toContain('ciphertext');
  });
  it('rejects expired, altered, superseded, other-owner and noncanonical reviews without consumption', async () => {
    const { app, db, signer, headers, setTime } = reservationFixture();
    const saved = db.saveThesis({ owner: signer.owner, definition: thesis, now });
    const reviewPath = `/api/theses/${saved.id}/policy-review`;
    const authorizePath = `/api/theses/${saved.id}/policy-authorize`;
    const post = (path: string, payload: unknown) => app.request(path, { method: 'POST', headers, body: JSON.stringify(payload) });
    const reviewSchema = z.object({ reviewId: z.string(), message: z.string(), hash: z.string(), reviewExpiresAt: z.number(), document: authorizationSchema });
    const review = reviewSchema.parse(await (await post(reviewPath, body)).json());
    const authorize = (signature = signer.signature(review.message)) => post(authorizePath, { reviewId: review.reviewId, signature });
    expect((await authorize(wallet().signature(review.message))).status).toBe(401);
    setTime(review.reviewExpiresAt);
    expect((await authorize()).status).toBe(401);
    setTime(now);
    const row = z.object({ document: z.string(), nonce: z.string(), message: z.string(), hash: z.string() }).parse(db.db.prepare('SELECT document,nonce,message,hash FROM policy_reviews WHERE id=?').get(review.reviewId));
    for (const column of ['document', 'nonce', 'message', 'hash'] as const) {
      db.db.prepare(`UPDATE policy_reviews SET ${column}=? WHERE id=?`).run(row[column] + ' ', review.reviewId);
      expect((await authorize()).status).toBe(401);
      db.db.prepare(`UPDATE policy_reviews SET ${column}=? WHERE id=?`).run(row[column], review.reviewId);
    }
    const mapping = db.getAccountReservation({ owner: signer.owner, thesisId: saved.id });
    if (!mapping) throw new Error('Missing paired reservation');
    db.db.prepare('UPDATE accounts SET delegate_public_key=? WHERE thesis_id=?').run(wallet().owner, saved.id);
    expect((await authorize()).status).toBe(401);
    db.db.prepare('UPDATE accounts SET delegate_public_key=? WHERE thesis_id=?').run(mapping.delegatePublicKey, saved.id);
    db.db.prepare('UPDATE theses SET definition=? WHERE id=?').run(JSON.stringify({ ...thesis, name: 'Changed' }), saved.id);
    expect((await authorize()).status).toBe(401);
    db.db.prepare('UPDATE theses SET definition=? WHERE id=?').run(JSON.stringify(thesis), saved.id);
    expect(db.db.prepare('SELECT used_at FROM policy_reviews WHERE id=?').get(review.reviewId)).toMatchObject({ used_at: null });
    const competing = reviewSchema.parse(await (await post(reviewPath, body)).json());
    expect((await post(authorizePath, { reviewId: competing.reviewId, signature: signer.signature(competing.message) })).status).toBe(200);
    expect((await authorize()).status).toBe(409);
    expect(db.db.prepare('SELECT used_at FROM policy_reviews WHERE id=?').get(review.reviewId)).toMatchObject({ used_at: null });
  });
});

describe('shared Jupiter request budget', () => {
  it('refreshes broad event pricing without a permanent first-three watchlist or excess request rate', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const events = [
      { eventId: 'EVENT-BTC', category: 'crypto', metadata: { title: 'Bitcoin outlook' }, markets: [market('BTC-A'), market('BTC-B'), market('BTC-C')] },
      { eventId: 'EVENT-FED', category: 'economics', metadata: { title: 'Fed decision' }, markets: [market('FED-A'), market('FED-B')] },
    ];
    const requests: number[] = [];
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => { requests.push(Date.now()); return Response.json({ data: events }); });
    const db = store(), collector = new JupiterCollector({ store: db, scheduler: scheduler({ fetcher }) });
    for (let elapsed = 0; elapsed <= 30000; elapsed += 2000) {
      collector.resetSubscriptions(); await collector.tick(Date.now());
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(fetcher.mock.calls.every(([input]) => new URL(String(input)).pathname.endsWith('/events'))).toBe(true);
    expect(requests).toHaveLength(4);
    expect(requests.every((at, i) => i === 0 || at - (requests[i - 1] ?? at) >= 2200)).toBe(true);
    expect(collector.snapshot()).toHaveLength(5);
    expect(collector.snapshot().every(market => market.valid && Date.now() - market.receivedAt <= 20000)).toBe(true);
    expect(collector.snapshot().find(market => market.marketId === 'FED-A')?.receivedAt).toBe(now + 30000);
    expect(db.observations('FED-A')).toHaveLength(1);
    const app = createApp({ store: db, collector, origin, now: Date.now });
    const listed = await app.request('/api/markets');
    expect(await listed.json()).toMatchObject({ markets: expect.arrayContaining([expect.objectContaining({ marketId: 'FED-A', valid: true, receivedAt: now + 30000 })]) });
    const observed = await app.request('/api/observations?key=FED-A&windowMs=60000');
    expect(await observed.json()).toMatchObject({ observations: expect.arrayContaining([expect.objectContaining({ receivedAt: now + 30000 })]) });
    expect(db.observations('FED-A')).toHaveLength(2);
    await app.request('/api/observations?key=FED-A');
    expect(db.observations('FED-A')).toHaveLength(2);
    collector.resetSubscriptions();
    await vi.advanceTimersByTimeAsync(21000);
    expect(collector.snapshot().every(market => !market.valid)).toBe(true);
  });

  it('persists invalid discovery quotes before throttled history can remain valid through subscription or restart', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const directory = mkdtempSync(join(tmpdir(), 'eventual-invalid-quote-')); directories.push(directory);
    const path = join(directory, 'live.sqlite'), db = store(path);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ data: [{ eventId: 'EVENT-FED', markets: [market('FED-A', Date.now() === now ? {} : { pricing: { sellYesPriceUsd: 700000, buyYesPriceUsd: 600000 } })] }] }));
    const collector = new JupiterCollector({ store: db, scheduler: scheduler({ fetcher }) });
    const initial = collector.discover(); await vi.advanceTimersByTimeAsync(0); await initial;
    expect(db.observations('FED-A').at(-1)?.valid).toBe(true);
    await vi.advanceTimersByTimeAsync(10000); await collector.tick(Date.now()); await vi.advanceTimersByTimeAsync(0);
    collector.subscribe('FED-A', 5);
    expect(db.observations('FED-A').at(-1)).toMatchObject({ valid: false, receivedAt: now + 10000 });
    const group = { operator: 'AND', conditions: [{ kind: 'probability', key: 'FED-A', measure: 'level', operator: 'gte', threshold: '0' }] } satisfies Parameters<typeof evaluateGroup>[0]['group'];
    expect(evaluateGroup({ group, history: new Map([['FED-A', db.observations('FED-A')]]), now: Date.now() }).truth).toBe('unknown');
    const reopened = store(path), restored = new JupiterCollector({ store: reopened, scheduler: scheduler() });
    expect(restored.snapshot()[0]?.valid).toBe(false);
    expect(evaluateGroup({ group, history: new Map([['FED-A', reopened.observations('FED-A')]]), now: Date.now() }).truth).toBe('unknown');
  });

  it('samples repeated unchanged invalid discovery once per minute while retaining current receipt metadata', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = store();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ data: [{ markets: [market('CLOSED-A', { status: 'closed' })] }] }));
    const collector = new JupiterCollector({ store: db, scheduler: scheduler({ fetcher }) });
    const initial = collector.discover(); await vi.advanceTimersByTimeAsync(0); await initial;
    for (let elapsed = 10000; elapsed <= 50000; elapsed += 10000) {
      await vi.advanceTimersByTimeAsync(10000); await collector.tick(Date.now()); await vi.advanceTimersByTimeAsync(0);
      expect(db.observations('CLOSED-A')).toHaveLength(1);
      expect(collector.snapshot()[0]).toMatchObject({ valid: false, receivedAt: now + elapsed });
    }
    await vi.advanceTimersByTimeAsync(10000); await collector.tick(Date.now()); await vi.advanceTimersByTimeAsync(0);
    expect(db.observations('CLOSED-A')).toHaveLength(2);
    expect(db.observations('CLOSED-A').at(-1)).toMatchObject({ valid: false, receivedAt: now + 60000 });
  });

  it('records the latest valid cached quote before a new subscription evaluates its conditions', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = store();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ data: [{ markets: [market('FED-A', Date.now() === now ? {} : { pricing: { sellYesPriceUsd: 400000, buyYesPriceUsd: 410000 } })] }] }));
    const collector = new JupiterCollector({ store: db, scheduler: scheduler({ fetcher }) });
    const initial = collector.discover(); await vi.advanceTimersByTimeAsync(0); await initial;
    await vi.advanceTimersByTimeAsync(10000); await collector.tick(Date.now()); await vi.advanceTimersByTimeAsync(0);
    expect(db.observations('FED-A').at(-1)?.value).toBe('6450');
    collector.subscribe('FED-A', 5);
    expect(db.observations('FED-A').at(-1)).toMatchObject({ value: '4050', valid: true, receivedAt: now + 10000 });
    const group = { operator: 'AND', conditions: [{ kind: 'probability', key: 'FED-A', measure: 'level', operator: 'gte', threshold: '6000' }] } satisfies Parameters<typeof evaluateGroup>[0]['group'];
    expect(evaluateGroup({ group, history: new Map([['FED-A', db.observations('FED-A')]]), now: Date.now() }).truth).toBe('false');
    collector.subscribe('FED-A', 10);
    expect(db.observations('FED-A')).toHaveLength(2);
  });

  it('an invalid response at the same receipt time supersedes a persisted valid quote', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = store(), budget = scheduler({ fetcher: vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ data: [{ markets: [market('FED-A')] }] })) });
    const collector = new JupiterCollector({ store: db, scheduler: budget });
    const initial = collector.discover(); await vi.advanceTimersByTimeAsync(0); await initial;
    vi.spyOn(budget, 'request').mockResolvedValueOnce({ ok: true, body: {}, receivedAt: now });
    await collector.refreshQuotes(['FED-A']);
    expect(db.observations('FED-A')).toHaveLength(2);
    expect(db.observations('FED-A').at(-1)).toMatchObject({ valid: false, receivedAt: now });
    collector.watch('FED-A');
    expect(db.observations('FED-A')).toHaveLength(2);
  });

  it('coalesces watched event outcomes at the highest priority and keeps leased drafts recording actual quotes', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const event = { eventId: 'EVENT-BTC', metadata: { title: 'Bitcoin outlook' }, markets: [market('BTC-A'), market('BTC-B'), market('BTC-C')] };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => Response.json(new URL(String(input)).pathname.endsWith('/events') ? { data: [event] } : event));
    const db = store(), collector = new JupiterCollector({ store: db, scheduler: scheduler({ fetcher }) });
    const discovery = collector.discover(); await vi.advanceTimersByTimeAsync(0); await discovery;
    collector.watch('BTC-C'); collector.resetSubscriptions();
    collector.subscribe('BTC-A', 5); collector.subscribe('BTC-B', 10);
    await vi.advanceTimersByTimeAsync(6000); await collector.tick(Date.now()); await vi.advanceTimersByTimeAsync(0);
    expect(fetcher.mock.calls.map(([input]) => new URL(String(input)).pathname)).toEqual(['/prediction/v1/events', '/prediction/v1/events/EVENT-BTC']);
    expect(collector.snapshot().every(market => market.receivedAt === now + 6000)).toBe(true);
    expect(db.observations('BTC-C')).toHaveLength(2);
    collector.resetSubscriptions();
    await vi.advanceTimersByTimeAsync(2000); await collector.tick(Date.now()); await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60000);
    collector.resetSubscriptions(); fetcher.mockClear();
    await collector.tick(Date.now()); await vi.advanceTimersByTimeAsync(5000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls.every(([input]) => !new URL(String(input)).pathname.endsWith('/events/EVENT-BTC'))).toBe(true);
  });

  it.each(['mismatched event', 'omitted outcome'])('blocks a watched outcome after an %s response', async failure => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const event = { eventId: 'EVENT-FED', metadata: { title: 'Fed decision' }, markets: [market('FED-A'), market('FED-B')] };
    const broken = failure === 'mismatched event' ? { ...event, eventId: 'OTHER-EVENT' } : { ...event, markets: [market('FED-B')] };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => Response.json(new URL(String(input)).pathname.endsWith('/events') ? { data: [event] } : broken));
    const db = store(), collector = new JupiterCollector({ store: db, scheduler: scheduler({ fetcher }) });
    const discovery = collector.discover(); await vi.advanceTimersByTimeAsync(0); await discovery;
    collector.subscribe('FED-A', 10);
    await vi.advanceTimersByTimeAsync(6000); await collector.tick(Date.now()); await vi.advanceTimersByTimeAsync(0);
    expect(collector.snapshot().find(market => market.marketId === 'FED-A')).toMatchObject({ valid: false, probabilityBps: null });
    expect(db.observations('FED-A').at(-1)).toMatchObject({ valid: false, reason: 'Jupiter returned an invalid or incomplete event response' });
    expect(db.observations('FED-B')).toHaveLength(1);
  });

  it('a short quote TTL caps an older discovery cache without changing its receipt timestamp', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ eventId: 'EVENT-FED', markets: [] }));
    const budget = scheduler({ fetcher });
    const detail = budget.request({ path: '/events/EVENT-FED', ttl: 60000 }); await vi.advanceTimersByTimeAsync(0);
    expect(await detail).toMatchObject({ receivedAt: now });
    await vi.advanceTimersByTimeAsync(6000);
    const quote = budget.request({ path: '/events/EVENT-FED', ttl: 5000 }); await vi.advanceTimersByTimeAsync(0);
    expect(await quote).toMatchObject({ receivedAt: now + 6000 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([['BTC', 'Bitcoin'], ['ETH', 'Ethereum'], ['SOL', 'Solana']])('finds %s when the provider uses the full asset name', async (query, asset) => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ metadata: { title: `What price will ${asset} hit in 2026?` }, markets: [market('POLY-MATCH')] }] }));
    const collector = new JupiterCollector({ store: store(), scheduler: scheduler({ fetcher }) });
    const search = collector.discover(query); await vi.advanceTimersByTimeAsync(0);
    expect((await search).markets.map(item => item.marketId)).toEqual(['POLY-MATCH']);
  });
  it('rejects unrelated provider fallback results without polluting market discovery', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ metadata: { title: 'A football final' }, markets: [market('POLY-UNRELATED')] }] }));
    const collector = new JupiterCollector({ store: store(), scheduler: scheduler({ fetcher }) });
    const search = collector.discover('no-such-bitcoin-event'); await vi.advanceTimersByTimeAsync(0);
    expect(await search).toEqual({ markets: [], error: null });
    expect(collector.snapshot()).toEqual([]);
  });
  it.each([503, 200])('reports partial search failures without hiding valid matched markets (detail HTTP %s)', async status => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => String(input).includes('/events/search')
      ? Response.json({ data: [{ eventId: 'EVENT-GOOD', metadata: { title: 'Bitcoin outlook' }, markets: [market('POLY-GOOD')] }, { eventId: 'EVENT-UNAVAILABLE', markets: [] }] })
      : Response.json({}, { status }));
    const collector = new JupiterCollector({ store: store(), scheduler: scheduler({ fetcher }) });
    const search = collector.discover('bitcoin'); await vi.advanceTimersByTimeAsync(2200);
    expect(await search).toMatchObject({ markets: [{ marketId: 'POLY-GOOD' }], error: 'Some search results are unavailable. Try again shortly.' });
  });
  it('lets interactive search and details pass the watchlist while preserving armed and position priority', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => {
      const url = String(input);
      if (url.includes('/events/search')) return Response.json({ data: [{ eventId: 'EVENT-SEARCH', markets: [] }] });
      if (url.endsWith('/events/EVENT-SEARCH')) return Response.json({ metadata: { title: 'Bitcoin outlook' }, markets: [market('POLY-SEARCH')] });
      return Response.json(market());
    });
    const budget = scheduler({ fetcher });
    const collector = new JupiterCollector({ store: store(), scheduler: budget });
    const watch = budget.request({ path: '/markets/WATCH', priority: 0 });
    const armed = budget.request({ path: '/markets/ARMED', priority: 5 });
    const position = budget.request({ path: '/markets/POSITION', priority: 10 });
    const search = collector.discover('bitcoin');
    await vi.advanceTimersByTimeAsync(9000);
    await Promise.all([watch, armed, position]);
    expect((await search).markets.map(item => item.marketId)).toEqual(['POLY-SEARCH']);
    expect(fetcher.mock.calls.map(call => new URL(String(call[0])).pathname)).toEqual([
      '/prediction/v1/markets/POSITION', '/prediction/v1/markets/ARMED', '/prediction/v1/events/search',
      '/prediction/v1/events/EVENT-SEARCH', '/prediction/v1/markets/WATCH',
    ]);
  });
  it('retains valid markets when optional event metadata is malformed', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const metadata = [null, { title: null }, { title: '' }, { title: 'x'.repeat(1001) }];
    const db = store();
    const collector = new JupiterCollector({ store: db, scheduler: scheduler({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: metadata.map((value, index) => ({ metadata: value, markets: [market(`POLY-${index}`)] })) })) }) });
    const discovery = collector.discover(); await vi.advanceTimersByTimeAsync(0); const result = await discovery;
    expect(result.error).toBeNull();
    expect(result.markets).toHaveLength(4);
    expect(result.markets.every(market => market.valid && market.eventTitle === null)).toBe(true);
  });
  it('returns matching provider markets without unrelated cached markets', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => {
      const url = String(input);
      if (url.includes('/events/search')) return Response.json({ data: [{ eventId: 'EVENT-B', markets: [] }] });
      if (url.includes('/events/EVENT-B')) return Response.json({ metadata: { title: 'Monetary policy' }, markets: [market('POLY-B', { title: 'Rate cut' })] });
      return Response.json({ data: [{ markets: [market('POLY-A')] }] });
    });
    const db = store();
    const collector = new JupiterCollector({ store: db, scheduler: scheduler({ fetcher }) });
    const initial = collector.discover(); await vi.advanceTimersByTimeAsync(0); await initial;
    const search = collector.discover('monetary'); await vi.advanceTimersByTimeAsync(7000);
    expect((await search).markets.map(market => market.marketId)).toEqual(['POLY-B']);
    expect(collector.snapshot().map(market => market.marketId)).toEqual(['POLY-A', 'POLY-B']);
    const app = createApp({ store: db, collector, origin, now: () => Date.now() });
    const response = await app.request('/api/search', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ query: 'monetary' }) });
    expect(response.status).toBe(200);
    const payload = z.object({ markets: z.array(z.object({ marketId: z.string() })) }).parse(await response.json());
    expect(payload.markets.map(market => market.marketId)).toEqual(['POLY-B']);
  });
  it('preserves the parent event across quote refresh and database reopen', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const directory = mkdtempSync(join(tmpdir(), 'eventual-event-context-')); directories.push(directory);
    const path = join(directory, 'live.sqlite'); const db = store(path);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => Response.json(String(input).includes('/markets/')
      ? market('POLY-A', { title: 'Same outcome' })
      : { data: [{ metadata: { title: 'Event with an explicit deadline' }, markets: [market('POLY-A', { title: 'Same outcome' })] }] }));
    const collector = new JupiterCollector({ store: db, scheduler: scheduler({ fetcher }) });
    const discovery = collector.discover(); await vi.advanceTimersByTimeAsync(0); await discovery;
    expect(collector.snapshot()[0]?.eventTitle).toBe('Event with an explicit deadline');
    collector.subscribe('POLY-A', 1);
    await collector.tick(now + 5001); await vi.advanceTimersByTimeAsync(7000);
    expect(fetcher.mock.calls.some(([input]) => String(input).includes('/markets/POLY-A'))).toBe(true);
    expect(collector.snapshot()[0]).toMatchObject({ eventTitle: 'Event with an explicit deadline', title: 'Same outcome' });
    const restored = new JupiterCollector({ store: store(path), scheduler: scheduler() });
    expect(restored.snapshot()[0]?.eventTitle).toBe('Event with an explicit deadline');
  });
  it('makes a known market close unknown before the normal freshness limit', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = store();
    const collector = new JupiterCollector({ store: db, scheduler: scheduler({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ markets: [market('POLY-A', { closeTime: now / 1000 + 1 })] }] })) }) });
    const discovery = collector.discover(); await vi.advanceTimersByTimeAsync(0); await discovery;
    expect(collector.snapshot()[0]?.valid).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(collector.snapshot()[0]).toMatchObject({ valid: false, reason: 'Market close time has passed' });
    expect(evaluateGroup({ group: thesis.entry, history: new Map([['POLY-A', db.observations('POLY-A')]]), now: Date.now() }).truth).toBe('unknown');
  });
  it('evicts a lower-priority subscription when a new position exceeds the capacity', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(market('NEW-POSITION')));
    const collector = new JupiterCollector({ store: store(), scheduler: scheduler({ fetcher }) });
    for (let index = 0; index < 100; index += 1) collector.subscribe(`old-${index}`, 0);
    collector.subscribe('NEW-POSITION', 10);
    await collector.tick(now); await vi.advanceTimersByTimeAsync(0);
    expect(fetcher.mock.calls[0]?.[0]).toBe('https://api.jup.ag/prediction/v1/markets/NEW-POSITION');
    collector.resetSubscriptions();
    collector.subscribe('NEW-ARMED', 5);
    await collector.tick(now + 5000); await vi.advanceTimersByTimeAsync(2200);
    expect(fetcher.mock.calls[1]?.[0]).toBe('https://api.jup.ag/prediction/v1/markets/NEW-ARMED');
  });
  it('keeps unsupported condition keys unknown without crashing the collector', async () => {
    const db = store(); const collector = new JupiterCollector({ store: db, scheduler: scheduler() });
    collector.subscribe('invalid/key', 1);
    await expect(collector.tick(5000)).resolves.toBeUndefined();
    expect(db.observations('invalid/key')).toEqual([]);
  });
  it('schedules position-priority jobs before discovery jobs under the same budget', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(market()));
    const budget = scheduler({ fetcher });
    const discovery = budget.request({ path: '/events?filter=trending', priority: -1 });
    vi.setSystemTime(now + 3600000);
    const position = budget.request({ path: '/markets/POLY-A', priority: 10 });
    await vi.advanceTimersByTimeAsync(0); await position;
    expect(fetcher.mock.calls[0]?.[0]).toBe('https://api.jup.ag/prediction/v1/markets/POLY-A');
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2200); await discovery;
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('deduplicates simultaneous requests and caches discovery', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [] }));
    const budget = scheduler({ fetcher });
    const first = budget.request({ path: '/events?filter=trending' });
    const duplicate = budget.request({ path: '/events?filter=trending', priority: 10 });
    expect(first).toBe(duplicate);
    await vi.advanceTimersByTimeAsync(0); expect((await first).ok).toBe(true);
    await budget.request({ path: '/events?filter=trending' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(() => budget.request({ path: '//attacker.example' })).toThrow('Unsupported');
  });
  it('honors Retry-After and shares backoff across unrelated markets', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('', { status: 429, headers: { 'retry-after': '30' } })).mockResolvedValue(Response.json(market()));
    const budget = scheduler({ fetcher });
    const first = budget.request({ path: '/markets/A' });
    await vi.advanceTimersByTimeAsync(0);
    expect((await first).ok).toBe(false); expect(budget.state.status).toBe('backoff');
    const second = budget.request({ path: '/markets/B' });
    await vi.advanceTimersByTimeAsync(29999); expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect((await second).ok).toBe(true); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('collects actual quote fields, rejects crossed/resolved data and invalidates a malformed refresh', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ data: [{ markets: [market(), market('POLY-CROSSED', { pricing: { sellYesPriceUsd: 700000, buyYesPriceUsd: 600000 } }), market('POLY-RESOLVED', { result: 'yes' }), market('POLY-CLOSED', { closeTime: now / 1000 - 1 })] }] })).mockResolvedValue(Response.json({ unsupported: true }));
    const db = store(); const budget = scheduler({ fetcher }); const collector = new JupiterCollector({ store: db, scheduler: budget });
    const discovery = collector.discover(); await vi.advanceTimersByTimeAsync(0); await discovery;
    expect(db.observations('POLY-A')[0]).toMatchObject({ value: '6450', valid: true, providerAt: null, receivedAt: now });
    expect(db.observations('POLY-CROSSED')[0]?.valid).toBe(false);
    expect(db.observations('POLY-RESOLVED')[0]?.valid).toBe(false);
    expect(db.observations('POLY-CLOSED')[0]?.valid).toBe(false);
    collector.subscribe('POLY-A', 1);
    await collector.tick(now + 5000); await vi.advanceTimersByTimeAsync(2200);
    expect(db.observations('POLY-A').at(-1)).toMatchObject({ valid: false, reason: 'Jupiter returned an invalid market response' });
  });
});

describe('Phoenix decimal normalization', () => {
  it('floors decimal SDK prices conservatively without float multiplication', () => {
    expect(decimalPriceToMicros(68.6)).toBe('68600000');
    expect(decimalPriceToMicros(0.000001)).toBe('1');
    expect(decimalPriceToMicros(1.23456789)).toBe('1234567');
    expect(decimalPriceToMicros(1e20)).toBe('100000000000000000000000000');
    for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1e-7]) expect(decimalPriceToMicros(invalid)).toBeNull();
  });
});
