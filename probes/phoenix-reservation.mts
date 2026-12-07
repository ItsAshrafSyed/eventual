import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { base58 } from '@scure/base';
import { z } from 'zod';
import { accountReservationSchema, authorizationSchema, thesisSchema } from '../packages/core/src/index.ts';
import { AccountProvisioner } from '../apps/server/src/account-provisioner.ts';
import { createApp } from '../apps/server/src/app.ts';
import { JupiterCollector, JupiterScheduler } from '../apps/server/src/jupiter.ts';
import { PhoenixAccountReader, resolveSolanaRpcUrl } from '../apps/server/src/phoenix-account.ts';
import { authenticate, issueChallenge } from '../apps/server/src/security.ts';
import { Store } from '../apps/server/src/store.ts';

const url = resolveSolanaRpcUrl(z.object({ SOLANA_RPC_URL: z.string().optional(), HELIUS_API_KEY: z.string().optional() }).parse(process.env));
if (!url) throw new Error('Configure a Solana RPC for this read-only probe');
const directory = mkdtempSync(join(tmpdir(), 'eventual-reservation-probe-'));
const path = join(directory, 'disposable.sqlite');
const reader = new PhoenixAccountReader(url);
const masterKey = randomBytes(32).toString('base64');
const keys = generateKeyPairSync('ed25519');
const owner = base58.encode(keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32));
const signature = (message: string) => sign(null, Buffer.from(message), keys.privateKey).toString('base64');
const origin = 'http://localhost:3000';
const scheduler = new JupiterScheduler();
let store = new Store({ path });
try {
  const now = Date.now();
  const thesis = store.saveThesis({ owner, definition: thesisSchema.parse({
    name: 'Read-only reservation probe', market: 'SOL', direction: 'long',
    collateralUsdMicros: '1000000', notionalUsdMicros: '1000000', leverageBps: 10000, indexVersions: [],
    entry: { operator: 'AND', conditions: [{ kind: 'mark', key: 'SOL', measure: 'level', operator: 'gte', threshold: '1000000' }] },
    exit: { operator: 'AND', conditions: [{ kind: 'mark', key: 'SOL', measure: 'level', operator: 'lte', threshold: '1000000' }] },
  }), now });
  const challenge = issueChallenge({ store, owner, origin, now });
  const session = authenticate({ store, challengeId: challenge.challengeId, signature: signature(challenge.message), origin, now });
  const accountProvisioner = new AccountProvisioner({ store, reader, masterKey });
  const collector = new JupiterCollector({ store, scheduler });
  const app = createApp({ store, collector, accountProvisioner, origin });
  const headers = { origin, cookie: `eventual_session=${session.token}`, 'content-type': 'application/json' };
  const reviewResponse = await app.request(`/api/theses/${thesis.id}/policy-review`, {
    method: 'POST', headers, body: JSON.stringify({ policy: {
      market: 'SOL', direction: 'long', totalNotionalUsdMicros: '1000000', perOrderNotionalUsdMicros: '1000000',
      maxLeverageBps: 10000, marginUsdMicros: '1000000', slippageBps: 50,
      minEntryPriceUsdMicros: '1000000', maxEntryPriceUsdMicros: '1000000000',
      expiresAt: now + 300000, minTradeIntervalMs: 60000, exitsAfterExpiry: false,
    } }),
  });
  assert.equal(reviewResponse.status, 200);
  const review = z.object({ reviewId: z.string(), hash: z.string(), message: z.string(), document: authorizationSchema, account: accountReservationSchema }).parse(await reviewResponse.json());
  assert.equal(review.document.version, 2);
  assert.equal(review.document.policyVersion, 1);
  assert.equal(review.account.setupStatus, 'reserved');
  const authorize = () => app.request(`/api/theses/${thesis.id}/policy-authorize`, {
    method: 'POST', headers, body: JSON.stringify({ reviewId: review.reviewId, signature: signature(review.message) }),
  });
  assert.equal((await authorize()).status, 200);
  assert.equal((await authorize()).status, 401);
  store.close();
  store = new Store({ path });
  const recovered = await new AccountProvisioner({ store, reader, masterKey }).reserve({ owner, thesisId: thesis.id, now: Date.now() });
  assert.deepEqual(recovered, review.account);
  const output = {
    checkedAt: new Date().toISOString(), evidence: 'LIVE_READ_ONLY_PRESENCE_AND_LOCAL_RESERVATION',
    sdk: '@ellipsis-labs/rise@0.12.1', rpc: '[configured RPC, redacted]',
    ownerKind: 'fresh disposable generated signer; not the user wallet',
    storage: 'isolated temporary live-mode SQLite, deleted after probe',
    observationsInserted: 0, transactionsSubmitted: 0, nativeSetupPerformed: false, executionEnabled: false,
    account: recovered, policyFormat: review.document.version, policyVersion: review.document.policyVersion, policyHash: review.hash,
    localChecks: { ownerSignatureAccepted: true, replayRejected: true, encryptedDelegateSurvivedRestart: true },
  };
  writeFileSync('probes/fixtures/phoenix-reservation.json', JSON.stringify(output, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ evidence: output.evidence, availabilitySlot: recovered.availabilitySlot, executionEnabled: false }) + '\n');
} catch {
  process.stderr.write('Reservation probe failed; RPC URL, provider details and key material redacted.\n');
  process.exitCode = 1;
} finally {
  scheduler.stop();
  if (store.db.isOpen) store.close();
  rmSync(directory, { recursive: true });
}
