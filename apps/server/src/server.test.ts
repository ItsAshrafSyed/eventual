import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { base58 } from '@scure/base';
import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluateGroup } from '../../../packages/core/src/index.ts';
import type { Authorization, ThesisDefinition } from '../../../packages/core/src/index.ts';
import { conditionHistory, createApp, evaluateThesis } from './app.ts';
import { JupiterCollector, JupiterScheduler } from './jupiter.ts';
import { authenticate, decryptDelegate, encryptDelegate, issueChallenge, policyAuthorization, sessionOwner } from './security.ts';
import { Store } from './store.ts';
import { decimalPriceToMicros, PhoenixCollector } from './phoenix.ts';

const stores: Store[] = [];
const schedulers: JupiterScheduler[] = [];
const directories: string[] = [];
const origin = 'http://localhost:3000';
const now = 1_800_000_000_000;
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
});

describe('wallet authentication and authorization', () => {
  it('reads trader state only after owner-bound RPC inspection and keeps partial failures explicit', async () => {
    const { db, collector, headers, signer } = fixture();
    const phoenix = new PhoenixCollector(db);
    const read = vi.spyOn(phoenix, 'readTraderState').mockRejectedValue(new Error('private-provider-detail'));
    const configuration = { account: signer.owner, owner: signer.owner, positionAuthority: signer.owner, pdaIndex: 7, subaccountIndex: 2,
      slot: '123', receivedAt: now, commitment: 'finalized' as const, executionEnabled: false as const, configurationVerified: false,
      checks: { identity: true, dedicatedConfiguration: true, collateralSweepDisabled: true, delegateSwapDisabled: true, preferencesKnown: true, delegateMatches: null } };
    const inspect = vi.fn().mockResolvedValue(configuration);
    const app = createApp({ store: db, collector, phoenix, origin, now: () => now, accountReader: { inspect } });
    const body = JSON.stringify({ account: signer.owner });
    try {
      expect((await app.request('/api/phoenix/account-inspection', { method: 'POST', headers: { origin }, body })).status).toBe(401);
      expect(read).not.toHaveBeenCalled();
      const result = await app.request('/api/phoenix/account-inspection', { method: 'POST', headers, body });
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({ ...configuration, traderState: null });
      expect(read).toHaveBeenCalledExactlyOnceWith({ owner: signer.owner, pdaIndex: 7, subaccountIndex: 2 });
      expect((await app.request('/api/phoenix/account-inspection', { method: 'POST', headers, body })).status).toBe(429);
    } finally { phoenix.stop(); }
    const deniedRead = vi.fn().mockRejectedValue(new Error('Invalid RPC identity'));
    const blocked = createApp({ store: db, collector, phoenix, origin, now: () => now, accountReader: { inspect: deniedRead } });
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
    const app = createApp({ store: db, collector, origin, now: () => now, accountReader: { inspect } });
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
  it('hashes canonical immutable policy contents and binds all authority fields', () => {
    const document: Authorization = { version: 1, owner: wallet().owner, account: wallet().owner, thesisId: 'thesis', policyVersion: 1, thesis,
      policy: { market: thesis.market, direction: thesis.direction, totalNotionalUsdMicros: '200000000', perOrderNotionalUsdMicros: '200000000', maxLeverageBps: 20000, marginUsdMicros: '100000000', slippageBps: 50, minEntryPriceUsdMicros: '1', maxEntryPriceUsdMicros: '1000000000', expiresAt: now + 3600000, minTradeIntervalMs: 10000, exitsAfterExpiry: true }, nonce: '1234567890123456', expiresAt: now + 300000 };
    const original = policyAuthorization(document);
    expect(policyAuthorization({ ...document, policy: { ...document.policy } }).hash).toBe(original.hash);
    for (const changed of [{ ...document, owner: wallet().owner }, { ...document, account: wallet().owner }, { ...document, nonce: '6543210987654321' }, { ...document, expiresAt: now + 200000 }, { ...document, policyVersion: 2 }, { ...document, thesis: { ...thesis, name: 'Changed thesis' } }, { ...document, policy: { ...document.policy, slippageBps: 51 } }]) expect(policyAuthorization(changed).hash).not.toBe(original.hash);
    expect(original.message).toContain('Exits after expiry: continue while delegated');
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
    legacy.close(); const migrated = store(path);
    expect(migrated.db.prepare('SELECT owner,origin FROM challenges').get()).toMatchObject({ owner: signer.owner, origin: null });
    expect(() => authenticate({ store: migrated, challengeId: 'old-challenge', signature: signer.signature('old message'), origin, now })).toThrow();
    expect(migrated.db.prepare('SELECT count(*) AS count FROM schema_migrations').get()).toMatchObject({ count: 5 });
    expect(migrated.db.prepare('SELECT action,receipt FROM attempts').all()).toEqual([]);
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
    expect((await app.request('/api/observations?key=SOL&windowMs=3600001')).status).toBe(400);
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
  it('authorizes immutable policy once and requires a fresh review after cancellation', async () => {
    const { app, db, signer, headers } = fixture();
    const saved = db.saveThesis({ owner: signer.owner, definition: thesis, now });
    const body = { account: wallet().owner, policy: { market: thesis.market, direction: thesis.direction, totalNotionalUsdMicros: '200000000', perOrderNotionalUsdMicros: '200000000', maxLeverageBps: 20000, marginUsdMicros: '100000000', slippageBps: 50, minEntryPriceUsdMicros: '1', maxEntryPriceUsdMicros: '1000000000', expiresAt: now + 3600000, minTradeIntervalMs: 10000, exitsAfterExpiry: false } };
    const review = await app.request(`/api/theses/${saved.id}/policy-review`, { method: 'POST', headers, body: JSON.stringify(body) });
    expect(review.status).toBe(200);
    const result: { reviewId: string; message: string } = await review.json();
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
});

describe('shared Jupiter request budget', () => {
  it.each([503, 200])('reports partial search failures without hiding valid matched markets (detail HTTP %s)', async status => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => String(input).includes('/events/search')
      ? Response.json({ data: [{ eventId: 'EVENT-GOOD', markets: [market('POLY-GOOD')] }, { eventId: 'EVENT-UNAVAILABLE', markets: [] }] })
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
      if (url.endsWith('/events/EVENT-SEARCH')) return Response.json({ markets: [market('POLY-SEARCH')] });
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
  it('returns actual search matches without unrelated cached markets or a literal client-query requirement', async () => {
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
    const search = collector.discover('macro outlook'); await vi.advanceTimersByTimeAsync(7000);
    expect((await search).markets.map(market => market.marketId)).toEqual(['POLY-B']);
    expect(collector.snapshot().map(market => market.marketId)).toEqual(['POLY-A', 'POLY-B']);
    const app = createApp({ store: db, collector, origin, now: () => Date.now() });
    const response = await app.request('/api/search', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ query: 'macro outlook' }) });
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
