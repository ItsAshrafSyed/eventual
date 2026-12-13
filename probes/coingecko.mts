import { writeFileSync } from 'node:fs';
import { createPhoenixClient } from '@ellipsis-labs/rise';
import { z } from 'zod';
import { Store } from '../apps/server/src/store.ts';
import { CoinGeckoClient, CoinGeckoCollector } from '../apps/server/src/coingecko.ts';
import { coingeckoSignalKey } from '../packages/core/src/index.ts';

const key = z.string().min(1).parse(process.env.COINGECKO_API_KEY);
const store = new Store({ path: ':memory:' });
const client = new CoinGeckoClient({ apiKey: key });
const collector = new CoinGeckoCollector({ store, client });
try {
  const phoenix = createPhoenixClient({ apiUrl: 'https://perp-api.phoenix.trade', auth: false, timeout: 12000, rateLimitRetry: false, exchangeMetadata: { stream: false, rpc: { enabled: false } } });
  const native = await phoenix.api.exchange().getMarkets();
  collector.setMarkets(native.map(market => ({ symbol: market.symbol, name: market.metadata?.name ?? market.displayName ?? market.symbol, assetId: market.assetId, marketPubkey: market.marketPubkey })));
  const capabilities = await client.request('/key', 60000);
  const plan = capabilities.ok ? z.object({ plan: z.string(), rate_limit_request_per_minute: z.number(), monthly_call_credit: z.number() }).parse(capabilities.body) : { error: capabilities.error };
  await collector.refreshMarkets();
  const signals = [
    { metric: 'volume_change', asset: 'coin.bitcoin', window: '24h' },
    { metric: 'volatility', asset: 'coin.bitcoin', window: '24h' },
    { metric: 'relative_performance', asset: 'coin.bitcoin', reference: 'coin.ethereum', window: '24h' },
    { metric: 'market_cap_change', asset: 'coin.bitcoin', window: '24h' },
    { metric: 'liquidity', asset: 'solana.So11111111111111111111111111111111111111112', window: '24h' },
  ] as const;
  const observations = [];
  for (const signal of signals) observations.push(await collector.signal(coingeckoSignalKey(signal)));
  const chart = await collector.chart('coin.bitcoin', '7d', true);
  const token = await collector.chart('solana.So11111111111111111111111111111111111111112', '7d', true);
  const snapshot = collector.snapshot();
  const report = {
    checkedAt: new Date().toISOString(), runtime: process.version, mode: 'read-only provider verification', transactionsSubmitted: 0,
    keyCapabilities: plan, phoenixMarkets: native.length, verifiedMappings: snapshot.mappings.length,
    marketCoverage: { returned: snapshot.markets.length, fresh: snapshot.markets.filter(market => market.valid).length, unavailable: snapshot.markets.filter(market => !market.valid).map(({ asset, reason }) => ({ asset, reason })) },
    observations, history: { asset: chart.asset, points: chart.history.prices.length, providerAt: chart.providerAt, receivedAt: chart.receivedAt, candles: chart.candles.length, valid: chart.valid, reason: chart.reason },
    solanaOHLCV: { points: token.candles.length, providerAt: token.providerAt, receivedAt: token.receivedAt, valid: token.valid, reason: token.reason },
    historicalEvidence: store.db.prepare("SELECT detail,created_at AS calculatedAt FROM audit WHERE kind='MARKET_SIGNAL_OBSERVED'").all().map(row => ({ calculatedAt: row.calculatedAt, ...z.record(z.string(), z.unknown()).parse(JSON.parse(z.string().parse(row.detail))) })),
  };
  if (process.argv.includes('--record')) writeFileSync(new URL('./fixtures/coingecko-phase1-runtime.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (observations.some(observation => !observation?.valid)) process.exitCode = 2;
} finally { collector.stop(); store.close(); }
