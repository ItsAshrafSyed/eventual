import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { base58 } from '@scure/base';
import { writeFileSync } from 'node:fs';

// A new unfunded test identity, discarded after sign-in. No policy signature or chain transaction.
const origin = 'http://localhost:3001', base = 'http://127.0.0.1:8790/api';
let cookie = '';
async function call(path: string, body?: unknown) {
  const response = await fetch(base + path, { headers: { origin, ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }), signal: AbortSignal.timeout(180000) });
  return { response, body: await response.json() };
}
const status = await call('/status');
assert.equal(status.body.executionEnabled, false); assert.equal(status.body.ownerSubmissionEnabled, false); assert.equal(status.body.accountReservationConfigured, false);
assert.equal((await call('/research/benchmark?attemptId=nonexistent')).response.status, 401);
const { publicKey, privateKey } = generateKeyPairSync('ed25519'), owner = base58.encode(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32));
const challenge = await call('/auth/challenge', { owner }); assert.equal(challenge.response.status, 200);
const signature = sign(null, Buffer.from(challenge.body.message), privateKey).toString('base64');
const verified = await call('/auth/verify', { challengeId: challenge.body.challengeId, signature }); assert.equal(verified.response.status, 200);
cookie = verified.response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
assert.ok(cookie); assert.equal((await call('/auth/verify', { challengeId: challenge.body.challengeId, signature })).response.status, 401);
const definition = { name: 'Local Phase 2 API QA · Bitcoin downside', constituents: [{ marketId: 'POLY-1339768', weightBps: 5000, inverted: false }, { marketId: 'POLY-701503', weightBps: 3000, inverted: false }, { marketId: 'POLY-1339769', weightBps: 2000, inverted: false }] };
const refreshed = await call('/predictions/refresh', { marketIds: definition.constituents.map(item => item.marketId) }); assert.equal(refreshed.response.status, 200);
const saved = await call('/indexes', { definition }); assert.equal(saved.response.status, 201, JSON.stringify(saved.body));
const version = saved.body.index.versionId;
const strategy = { name: 'Local Phase 2 API QA · unsigned', market: 'BTC', direction: 'short', entry: { operator: 'AND', conditions: [{ kind: 'index', key: version, measure: 'level', operator: 'gte', threshold: '1000' }] }, exit: { operator: 'AND', conditions: [{ kind: 'index', key: version, measure: 'level', operator: 'lte', threshold: '500' }] }, indexVersions: [version], collateralUsdMicros: '1000000000', notionalUsdMicros: '100000000', leverageBps: 20000 };
const stored = await call('/theses', strategy); assert.equal(stored.response.status, 201, JSON.stringify(stored.body));
const before = await call('/theses');
const backtest = await call('/research/backtest', { definition: strategy, indexes: [{ versionId: version, definition }], days: 30 });
assert.equal(backtest.response.status, 200, JSON.stringify(backtest.body)); assert.equal(backtest.body.result.status, 'complete');
const after = await call('/theses');
assert.deepEqual(after.body.theses.map((t: { definition: unknown; state: string }) => ({ definition: t.definition, state: t.state })), before.body.theses.map((t: { definition: unknown; state: string }) => ({ definition: t.definition, state: t.state })));
assert.equal((await call('/research/benchmark?attemptId=nonexistent')).body.available, false);
const evidence = { verifiedAt: new Date().toISOString(), testIdentity: 'Generated, unfunded Ed25519 test identity; no owner credentials used', authenticated: true, replayRejected: true, immutableThreeMarketIndexSaved: true, unsignedThesisSaved: true, backtest: { status: backtest.body.result.status, actions: backtest.body.result.timeline.map((e: { action: string }) => e.action), datasetHash: backtest.body.datasetHash }, strategyUnchanged: true, executionEnabled: false, ownerSubmissionEnabled: false, realMoneyTransactions: 0 };
if (process.argv.includes('--record')) writeFileSync(new URL('./fixtures/coingecko-phase2-api.json', import.meta.url), JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify(evidence, null, 2));
