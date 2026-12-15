import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { Store } from '../apps/server/src/store.ts';
import { CoinGeckoClient, CoinGeckoCollector, coinGeckoMappings } from '../apps/server/src/coingecko.ts';
import { ResearchService } from '../apps/server/src/research.ts';

// Read-only reference capture. No RPC, wallet, delegation or execution service.
const store = new Store({ path: ':memory:' });
const coingecko = new CoinGeckoCollector({ store, client: new CoinGeckoClient({ ...(process.env.COINGECKO_API_KEY ? { apiKey: process.env.COINGECKO_API_KEY } : {}) }) });
coingecko.setMarkets(coinGeckoMappings.filter(m => m.symbol === 'ETH').map(m => ({ symbol: m.symbol, name: m.phoenixName, assetId: m.assetId, marketPubkey: m.marketPubkey })));
const research = new ResearchService({ request: async () => { throw new Error('Prediction requests are unnecessary'); } }, coingecko, () => []);
try {
  const reference = await research.asset('ETH', 30);
  assert.equal(reference.asset, 'coin.ethereum'); assert.ok(reference.series.points.length >= 24);
  writeFileSync(new URL('./fixtures/guided-demo-reference.json', import.meta.url), JSON.stringify({ recordedAt: new Date().toISOString(), ...reference }) + '\n');
  console.log(`Captured ${reference.series.points.length} verified ETH reference observations. No transactions.`);
} finally { coingecko.stop(); store.close(); }
