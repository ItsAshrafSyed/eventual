import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { createPhoenixClient, TraderStateSnapshotResponseSchema } from '@ellipsis-labs/rise';
import { z } from 'zod';
import { fetchPhoenixTraderState, projectPhoenixTraderState } from '../apps/server/src/phoenix-trader-state.ts';

const env = z.object({
  PHOENIX_API_URL: z.url().default('https://perp-api.phoenix.trade'),
  PHOENIX_INSPECT_OWNER: z.literal('83qdTjJ4rxfBSTzGsVvCqCCE6VNdYQmdjnJLdBYLTRw6').default('83qdTjJ4rxfBSTzGsVvCqCCE6VNdYQmdjnJLdBYLTRw6'),
  PHOENIX_INSPECT_PDA_INDEX: z.coerce.number().int().min(0).max(255).default(0),
}).parse(process.env);
const apiUrl = new URL(env.PHOENIX_API_URL);
assert(apiUrl.protocol === 'https:' && !apiUrl.username && !apiUrl.password && !apiUrl.search && !apiUrl.hash);
const client = createPhoenixClient({ apiUrl: apiUrl.href, auth: false, timeout: 10000,
  rateLimitRetry: false, exchangeMetadata: { stream: false, rpc: { enabled: false } } });
try {
  const raw = await fetchPhoenixTraderState(client.api, env.PHOENIX_INSPECT_OWNER, env.PHOENIX_INSPECT_PDA_INDEX);
  const result = TraderStateSnapshotResponseSchema.parse(raw);
  assert.equal(result.authority, env.PHOENIX_INSPECT_OWNER);
  assert.equal(result.traderPdaIndex, env.PHOENIX_INSPECT_PDA_INDEX);
  assert(Number.isSafeInteger(result.slot) && result.slot > 0);
  assert(Number.isSafeInteger(result.slotIndex) && result.slotIndex >= 0);
  const receivedAt = Date.now();
  const subaccounts = result.snapshot.subaccounts.map(account => projectPhoenixTraderState({
    response: raw, owner: env.PHOENIX_INSPECT_OWNER, pdaIndex: env.PHOENIX_INSPECT_PDA_INDEX,
    subaccountIndex: account.subaccountIndex, receivedAt,
  }));
  let stream: { evidence: string; slot?: string; subaccounts?: number } = { evidence: 'NOT_VERIFIED' };
  try {
    assert(client.streams);
    for await (const update of client.streams.traderState(env.PHOENIX_INSPECT_OWNER, env.PHOENIX_INSPECT_PDA_INDEX, AbortSignal.timeout(15000))) {
      assert.equal(update.authority, env.PHOENIX_INSPECT_OWNER);
      assert.equal(update.traderPdaIndex, env.PHOENIX_INSPECT_PDA_INDEX);
      assert.equal(update.messageType, 'snapshot');
      assert(update.slot > 0n);
      assert.equal(new Set(update.subaccounts.map(account => account.subaccountIndex)).size, update.subaccounts.length);
      for (const account of update.subaccounts) {
        assert(Number.isSafeInteger(account.subaccountIndex) && account.subaccountIndex >= 0 && account.subaccountIndex <= 100);
        assert(/^-?\d+$/.test(account.collateral));
        for (const position of account.positions) {
          assert(/^-?\d+$/.test(position.basePositionLots));
          assert(/^\d+$/.test(position.entryPriceTicks));
        }
      }
      stream = { evidence: 'LIVE_READ_ONLY_STREAM_BASELINE', slot: update.slot.toString(), subaccounts: update.subaccounts.length };
      break;
    }
  } catch { stream = { evidence: 'NOT_VERIFIED' }; }
  const output = { checkedAt: new Date().toISOString(), evidence: 'LIVE_READ_ONLY_TRADER_SNAPSHOT', sdk: '@ellipsis-labs/rise@0.12.1',
    authority: result.authority, traderPdaIndex: result.traderPdaIndex, slot: result.slot, slotIndex: result.slotIndex,
    providerAt: null, transactionsSubmitted: 0, subaccounts, stream,
    wireSnapshot: { authority: result.authority, traderPdaIndex: result.traderPdaIndex, slot: result.slot, slotIndex: result.slotIndex,
      snapshot: { subaccounts: subaccounts.map(account => ({ subaccountIndex: account.subaccountIndex, sequence: account.sequence,
        collateral: account.collateralQuoteLots, ...(account.positions ? { positions: account.positions } : {}),
        ...(account.margin ? { margin: account.margin } : {}),
      })) } },
    scope: 'Existing public account. Provider snapshot and first stream baseline only; no finalized position proof, Eventual execution or stream recovery.' };
  await writeFile('probes/fixtures/phoenix-trader-state.json', JSON.stringify(output, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ evidence: output.evidence, subaccounts: subaccounts.length, positions: subaccounts.some(account => account.positions === null) ? null : subaccounts.reduce((sum, account) => sum + (account.positions?.length ?? 0), 0), stream: stream.evidence, transactionsSubmitted: 0 }) + '\n');
} catch (error) {
  const fields = error instanceof z.ZodError ? error.issues.map(issue => issue.path.join('.')).join(', ') : 'transport or assertion';
  process.stderr.write(`Read-only trader snapshot failed: ${fields}. Provider values redacted.\n`);
  process.exitCode = 1;
} finally { client.dispose(); }
