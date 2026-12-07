import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { JupiterCollector, JupiterScheduler } from '../apps/server/src/jupiter.ts';
import { Store } from '../apps/server/src/store.ts';

// Public read-only requests, one shared keyless budget, memory-only storage, no wallet or execution adapter.
const store = new Store({ path: ':memory:' });
const scheduler = new JupiterScheduler();
const collector = new JupiterCollector({ store, scheduler });
const keepAlive = setInterval(() => {}, 1000);
try {
  const first = await collector.discover();
  assert.equal(first.error, null);
  const macro = first.markets.find(market => market.valid && ['economics', 'finance'].includes(market.category ?? ''));
  assert(macro?.eventId, 'Trending discovery must contain an actionable macro event for this coverage probe');
  const firstReceipt = macro.receivedAt;
  const deadline = Date.now() + 24_000;
  while (Date.now() < deadline) {
    collector.resetSubscriptions();
    collector.subscribe(macro.marketId, 5);
    await collector.tick();
    await delay(2000);
  }
  const markets = collector.snapshot();
  const fresh = markets.filter(market => market.valid);
  const refreshedMacro = markets.find(market => market.marketId === macro.marketId);
  assert(refreshedMacro?.valid && refreshedMacro.receivedAt > firstReceipt, 'Watched macro quotes must refresh from actual event responses');
  assert(fresh.some(market => market.category === 'crypto') && fresh.length > 3, 'Broad discovery must refresh beyond the first three markets');
  const observations = store.observations(macro.marketId);
  assert(observations.length > 1 && observations.every(observation => observation.providerAt === null));
  const output = { checkedAt: new Date().toISOString(), runtime: process.version, verification: 'LIVE_READ_ONLY', transactionsSubmitted: 0,
    sources: ['/events?filter=trending&includeMarkets=true&start=0&end=12', `/events/${macro.eventId}`],
    requestIntervalMs: 2200, freshnessMs: 20000, providerTimestamps: 'Not supplied by Jupiter; retained as null.',
    marketsDiscovered: markets.length, freshMarkets: fresh.length, macroMarket: refreshedMacro,
    macroObservations: observations, markets };
  await writeFile('probes/fixtures/jupiter-quote-coverage.json', JSON.stringify(output, null, 2) + '\n');
  console.log(JSON.stringify({ marketsDiscovered: markets.length, freshMarkets: fresh.length, macroEvent: macro.eventTitle, macroObservations: observations.length }));
} finally { clearInterval(keepAlive); collector.stop(); store.close(); }
