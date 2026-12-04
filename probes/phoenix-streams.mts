import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { createPhoenixClient } from '@ellipsis-labs/rise';

// Anonymous read-only streams. No RPC fallback, wallet, signing, or submission.
const client = createPhoenixClient({ apiUrl: 'https://perp-api.phoenix.trade', auth: false,
  exchangeMetadata: { stream: false, rpc: { enabled: false } }, timeout: 10_000, rateLimitRetry: false });
assert(client.streams);
const signal = AbortSignal.timeout(20_000);
async function first<T>(name: string, updates: AsyncIterable<T>) {
  try {
    for await (const update of updates) return { name, verification: 'LIVE_READ_ONLY', receivedAt: new Date().toISOString(), update };
    return { name, verification: 'NOT_VERIFIED', reason: 'Stream ended before a valid update' };
  } catch { return { name, verification: 'NOT_VERIFIED', reason: 'Stream failed or timed out before a valid update' }; }
}
try {
  const history = await client.api.trades().getMarketFills('SOL', { limit: 2 });
  const historyReceivedAt = new Date().toISOString();
  assert(history.data.length > 0, 'No actual public fills returned');
  for (const fill of history.data) {
    assert.equal(fill.marketSymbol, 'SOL');
    assert(/^-?\d+(\.\d+)?$/.test(fill.baseQty) && Number(fill.baseQty) !== 0);
    assert(/^\d+(\.\d+)?$/.test(fill.price) && Number(fill.price) > 0);
    assert(fill.transactionSignature.length > 0);
  }
  const results = await Promise.all([
    first('markPrice', client.streams.markPrice('SOL', signal)),
    first('orderbook', client.streams.orderbook('SOL', signal)),
    first('fills', client.streams.fills(undefined, signal)),
  ]);
  const output = { probe: 'phoenix-public-streams', checkedAt: new Date().toISOString(), runtime: process.version,
    symbol: 'SOL', verification: 'PUBLIC_FEEDS_ONLY', transactionsSubmitted: 0,
    timestampNote: 'markPrice supplies slot/slotIndex but no provider timestamp. Receipt time remains separate. No block timestamp was inferred.',
    marketFillsHistory: { verification: 'LIVE_READ_ONLY', receivedAt: historyReceivedAt, ...history,
      scope: 'Public market fills only. These are not Eventual executions and are not reconciled to a thesis account.' }, results };
  assert.equal(output.transactionsSubmitted, 0);
  await writeFile('probes/fixtures/phoenix-streams.json', JSON.stringify(output, (_, value: unknown) => typeof value === 'bigint' ? value.toString() : value, 2) + '\n');
  console.log(JSON.stringify(results.map(({ name, verification }) => ({ name, verification }))));
  if (results.some(result => result.verification !== 'LIVE_READ_ONLY')) process.exitCode = 1;
} finally { client.dispose(); }
