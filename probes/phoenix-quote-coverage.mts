import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { PhoenixCollector } from '../apps/server/src/phoenix.ts';
import { createApp } from '../apps/server/src/app.ts';
import { JupiterCollector, JupiterScheduler } from '../apps/server/src/jupiter.ts';
import { z } from 'zod';
import { Store } from '../apps/server/src/store.ts';

// Read-only public SDK collector, memory-only database, no RPC/wallet/execution adapter.
const store = new Store({ path: ':memory:' });
const collector = new PhoenixCollector(store);
try {
  await collector.start();
  let markets = collector.snapshot();
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await delay(1000);
    markets = collector.snapshot();
    if (markets.filter(m => m.marketStatus === 'active').every(m => m.valid)) break;
  }
  const unwatched = markets.find(m => m.valid && !['SOL', 'BTC', 'ETH'].includes(m.symbol));
  assert(unwatched);
  assert.equal(store.observations(unwatched.symbol, 1).length, 0, 'Unwatched discovery must not fill SQLite at all-market feed rate');
  const predictions = new JupiterCollector({ store, scheduler: new JupiterScheduler() });
  const app = createApp({ store, collector: predictions, phoenix: collector, origin: 'http://localhost:3000' });
  const response = await app.request(`/api/observations?key=${encodeURIComponent(unwatched.symbol)}`);
  assert.equal(response.status, 200);
  const payload = z.object({ observations: z.array(z.object({ key: z.string(), value: z.string(), valid: z.boolean() })) }).parse(await response.json());
  assert(payload.observations.some(observation => observation.key === unwatched.symbol && observation.value === unwatched.markPriceUsdMicros && observation.valid));
  predictions.stop();
  const watched = store.observations(unwatched.symbol, 1).at(-1);
  assert(watched?.valid && watched.value === unwatched.markPriceUsdMicros, 'Draft previews must preserve an actual cached observation');
  const active = markets.filter(m => m.marketStatus === 'active');
  const output = { checkedAt: new Date().toISOString(), sdk: '@ellipsis-labs/rise@0.12.1', runtime: process.version,
    verification: 'LIVE_READ_ONLY', transactionsSubmitted: 0, stream: 'client.streams.marketStatsV2(undefined, signal)',
    freshnessMs: 10_000, warmup: 'First mark slot only establishes a baseline; an advancing markPriceSlot is required. Repeated heartbeats cannot renew quote freshness.',
    previewPersistence: 'Observed known-market previews acquire a 60-second recording lease. Active thesis subscriptions persist continuously; other discovery quotes remain in memory.',
    timestamp: 'SDK normalized provider timestamp milliseconds retained separately from receipt; no slot-to-wall-time inference.',
    eligibleMarkets: active.length, freshMarkets: active.filter(m => m.valid).length, markets };
  await writeFile('probes/fixtures/phoenix-quote-coverage.json', JSON.stringify(output, null, 2) + '\n');
  console.log(JSON.stringify({ eligibleMarkets: output.eligibleMarkets, freshMarkets: output.freshMarkets, unavailable: active.filter(m => !m.valid).map(m => ({ symbol: m.symbol, reason: m.reason })) }));
  assert(active.length > 3 && active.every(m => m.valid), 'Not all eligible markets acquired fresh verified marks');
} finally { collector.stop(); store.close(); }
