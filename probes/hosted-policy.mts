import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { base58 } from '@scure/base';
import { z } from 'zod';
import { authorizationSchema } from '../packages/core/src/index.ts';
import { policyAuthorization } from '../apps/server/src/security.ts';

const origin = 'https://eventual.ashrafsyed.dev';
const key = generateKeyPairSync('ed25519');
const owner = base58.encode(key.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32));
const headers: Record<string, string> = { origin };
async function request(path: string, body?: unknown) {
  return fetch(origin + '/api' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60_000),
  });
}
const status = z.object({ mode: z.literal('live'), executionEnabled: z.literal(false), accountReservationConfigured: z.literal(true), rpcConfigured: z.literal(true) });
status.parse(await (await request('/status')).json());
const challenge = z.object({ challengeId: z.string(), message: z.string() }).parse(await (await request('/auth/challenge', { owner })).json());
const signedChallenge = { challengeId: challenge.challengeId, signature: sign(null, Buffer.from(challenge.message), key.privateKey).toString('base64') };
const authenticated = await request('/auth/verify', signedChallenge);
assert.equal(authenticated.status, 200);
const setCookie = authenticated.headers.getSetCookie().find(value => value.startsWith('eventual_session='));
assert.ok(setCookie);
assert.ok(setCookie.includes('Secure') && setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Strict'));
headers.cookie = setCookie.split(';')[0] ?? '';
assert.equal((await request('/auth/verify', signedChallenge)).status, 401);
const definition = { name: 'Hosted policy verification · no funds', market: 'BTC', direction: 'long', collateralUsdMicros: '1000000', notionalUsdMicros: '1000000', leverageBps: 10000, indexVersions: [], entry: { operator: 'AND', conditions: [{ kind: 'mark', key: 'BTC', measure: 'level', operator: 'gte', threshold: '1' }] }, exit: { operator: 'OR', conditions: [{ kind: 'mark', key: 'BTC', measure: 'level', operator: 'lte', threshold: '1' }] } };
const saved = await request('/theses', definition);
assert.equal(saved.status, 201);
const { thesis } = z.object({ thesis: z.object({ id: z.string() }) }).parse(await saved.json());
const policy = { market: 'BTC', direction: 'long', totalNotionalUsdMicros: '1000000', perOrderNotionalUsdMicros: '1000000', maxLeverageBps: 10000, marginUsdMicros: '1000000', slippageBps: 50, minEntryPriceUsdMicros: '1', maxEntryPriceUsdMicros: '1000000000000', expiresAt: Date.now() + 3600000, minTradeIntervalMs: 10000, exitsAfterExpiry: false };
const reviewResponse = await request(`/theses/${thesis.id}/policy-review`, { policy });
assert.equal(reviewResponse.status, 200, 'Hosted reservation and policy review must succeed');
const review = z.object({ reviewId: z.string(), hash: z.string(), message: z.string(), document: authorizationSchema }).parse(await reviewResponse.json());
const independentlyHashed = policyAuthorization(review.document);
assert.equal(independentlyHashed.hash, review.hash);
assert.equal(independentlyHashed.message, review.message);
assert.equal(review.document.owner, owner);
const approval = { reviewId: review.reviewId, signature: sign(null, Buffer.from(review.message), key.privateKey).toString('base64') };
const authorized = await request(`/theses/${thesis.id}/policy-authorize`, approval);
assert.equal(authorized.status, 200);
z.object({ hash: z.literal(review.hash), executionEnabled: z.literal(false) }).parse(await authorized.json());
assert.equal((await request(`/theses/${thesis.id}/policy-authorize`, approval)).status, 401);
assert.equal((await request(`/theses/${thesis.id}/arm`, {})).status, 503);
assert.equal((await request(`/theses/${thesis.id}/cancel`, {})).status, 200);
assert.equal((await request('/auth/logout', {})).status, 200);
status.parse(await (await request('/status')).json());
const result = { checkedAt: new Date().toISOString(), verification: 'HOSTED_API_OFFCHAIN_POLICY', origin, disposableOwner: owner, thesisId: thesis.id, secureCookieRoundTrip: true, challengeReplayRejected: true, rpcBackedReservation: true, canonicalPolicyVerified: true, offchainAuthorization: true, authorizationReplayRejected: true, mainnetArmRejected: true, draftCancelled: true, externalTransactionsSubmitted: 0, browserInteraction: false };
await writeFile('probes/fixtures/hosted-policy.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
