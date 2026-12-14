import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { Store } from '../apps/server/src/store.ts';
import { CoinGeckoClient, CoinGeckoCollector, coinGeckoMappings } from '../apps/server/src/coingecko.ts';
import { JupiterScheduler } from '../apps/server/src/jupiter.ts';
import { ResearchService } from '../apps/server/src/research.ts';

// Read-only providers and in-memory storage; no wallet or execution services.
const keepAlive = setInterval(() => {}, 1000), store = new Store({ path: ':memory:' });
const scheduler = new JupiterScheduler({ ...(process.env.JUPITER_API_KEY ? { apiKey: process.env.JUPITER_API_KEY } : {}) });
const coingecko = new CoinGeckoCollector({ store, client: new CoinGeckoClient({ ...(process.env.COINGECKO_API_KEY ? { apiKey: process.env.COINGECKO_API_KEY } : {}) }) });
coingecko.setMarkets(coinGeckoMappings.map(m => ({ symbol: m.symbol, name: m.phoenixName, assetId: m.assetId, marketPubkey: m.marketPubkey })));
const research = new ResearchService(scheduler, coingecko, () => []);
try {
  const reactions = await research.reactions({ signal: { marketId: 'POLY-1339768' }, symbol: 'BTC', days: 30, mode: 'change_up', thresholdBps: 500, changeWindowHours: 4 });
  const index = { name: 'Bitcoin downside · historical audit', constituents: [{ marketId: 'POLY-1339768', weightBps: 5000, inverted: false }, { marketId: 'POLY-701503', weightBps: 3000, inverted: false }, { marketId: 'POLY-1339769', weightBps: 2000, inverted: false }] };
  const weighted = await research.reactions({ signal: { index }, symbol: 'BTC', days: 30, mode: 'change_up', thresholdBps: 100, changeWindowHours: 4 });
  const definition = { name: 'Read-only matched history audit', market: 'BTC', direction: 'short', entry: { operator: 'AND', conditions: [{ kind: 'probability', key: 'POLY-1339768', measure: 'level', operator: 'gte', threshold: '1000' }] }, exit: { operator: 'AND', conditions: [{ kind: 'probability', key: 'POLY-1339768', measure: 'level', operator: 'lte', threshold: '500' }] }, indexVersions: [], collateralUsdMicros: '1000000000', notionalUsdMicros: '100000000', leverageBps: 20000 };
  const backtest = await research.backtest({ definition, days: 30 });
  assert.equal(backtest.result.status, 'complete');
  for (const asset of reactions.assets) for (const row of asset.samples) {
    assert.ok(row.entryAt > row.signalAt);
    const independent = Math.floor((Number(row.exitPrice) / Number(row.entryPrice) - 1) * 10000);
    assert.ok(Math.abs(independent - row.returnBps) <= 1, 'Independent floating-point return check disagrees');
  }
  let cash = Number(backtest.input.definition.collateralUsdMicros) / 1e6, quantity = 0, basis = 0, lastAt: number | null = null;
  const fillEvents = backtest.result.timeline.filter(e => e.kind === 'simulated');
  for (const event of fillEvents) {
    const units = Number(event.quantity) / 1e12, price = Number(event.priceUsdMicros) / 1e6;
    if (event.action === 'entry' || event.action === 'add') { quantity += units; basis += units * price; }
    else { const fraction = units / quantity; cash += (backtest.input.definition.direction === 'long' ? 1 : -1) * (units * price - basis * fraction); basis *= 1 - fraction; quantity -= units; }
    lastAt = event.at;
  }
  cash -= Number(backtest.result.totalFeesMicros) / 1e6 + Number(backtest.result.totalFundingMicros) / 1e6;
  if (backtest.result.closedTrades) assert.ok(Math.abs(cash * 1e6 - Number(backtest.result.equity.find(p => p[0] === lastAt)?.[1])) <= 5, 'Independent decimal ledger disagrees');
  assert.ok(reactions.signal.points.length > 100); assert.ok(weighted.signal.points.length > 100);
  const evidence = { verifiedAt: new Date().toISOString(), checkpoint: 'a3949ec1c56aa0a4b8950ce9f1aa46b0676898a4', endpoint: 'https://data-api.polymarket.com/v2/prices-history', retiredEndpoint: 'https://clob.polymarket.com/prices-history returned HTTP 410 on December 13', reactions, weighted, backtest };
  if (process.argv.includes('--record')) writeFileSync(new URL('./fixtures/coingecko-phase2-research.json', import.meta.url), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify({ signalObservations: reactions.signal.points.length, indexObservations: weighted.signal.points.length, assets: reactions.assets.map(a => ({ symbol: a.symbol, observations: a.series.points.length, horizons: a.horizons })), backtest: { status: backtest.result.status, actions: backtest.result.timeline.map(e => e.action), netReturnBps: backtest.result.netReturnBps }, independentReturnChecks: reactions.assets.reduce((n, a) => n + a.samples.length, 0) }, null, 2));
} finally { clearInterval(keepAlive); scheduler.stop(); coingecko.stop(); store.close(); }
