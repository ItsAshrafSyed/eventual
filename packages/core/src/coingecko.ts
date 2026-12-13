import { z } from 'zod';

export const coingeckoFreshnessMs = 300_000;
export const coingeckoMetrics = {
  volume_change: { label: 'Trading volume change', unit: '%', decimals: 2, description: 'Change in rolling 24-hour trading volume over the selected window.' },
  volatility: { label: 'Historical price volatility', unit: '%', decimals: 2, description: 'Non-annualized population standard deviation of hourly simple price returns.' },
  relative_performance: { label: 'Relative performance', unit: 'pp', decimals: 2, description: 'Asset return minus the comparison asset return over the same window.' },
  market_cap_change: { label: 'Market capitalization change', unit: '%', decimals: 2, description: 'Change in market capitalization over the selected window.' },
  liquidity: { label: 'Solana token liquidity', unit: 'USD', decimals: 6, description: 'Reported total reserve for this exact Solana token. Not exchange collateral or guaranteed executable depth.' },
} as const;
export const coingeckoMetricSchema = z.enum(['volume_change', 'volatility', 'relative_performance', 'market_cap_change', 'liquidity']);
export type CoinGeckoMetric = z.infer<typeof coingeckoMetricSchema>;
export const referenceAssetSchema = z.string().regex(/^(coin|rwa)\.[a-z0-9][a-z0-9-]{0,79}$|^solana\.[1-9A-HJ-NP-Za-km-z]{32,44}$/);
export const coingeckoWindowSchema = z.enum(['24h', '7d']);
export type CoinGeckoWindow = z.infer<typeof coingeckoWindowSchema>;
export function coingeckoWindowMs(window: CoinGeckoWindow): number { return window === '24h' ? 86_400_000 : 604_800_000; }
const signalSchema = z.object({ metric: coingeckoMetricSchema, asset: referenceAssetSchema, window: coingeckoWindowSchema, reference: referenceAssetSchema.optional() }).strict().superRefine((signal, ctx) => {
  if (ctx.issues.length > 0) return;
  if (signal.metric === 'relative_performance') {
    if (!signal.reference || signal.reference === signal.asset || signal.reference.startsWith('solana.')) ctx.addIssue({ code: 'custom', message: 'Choose a distinct mapped comparison asset' });
  } else if (signal.reference !== undefined) ctx.addIssue({ code: 'custom', message: 'Only relative performance has a comparison asset' });
  if ((signal.metric === 'liquidity') !== signal.asset.startsWith('solana.')) ctx.addIssue({ code: 'custom', message: 'Liquidity requires an exact Solana token; historical signals require a coin or RWA' });
  if (signal.metric === 'liquidity' && signal.window !== '24h') ctx.addIssue({ code: 'custom', message: 'Liquidity is a current level' });
});
export type CoinGeckoSignal = z.infer<typeof signalSchema>;
export function coingeckoSignalKey(input: CoinGeckoSignal): string {
  const signal = signalSchema.parse(input);
  const key = `cg:v1:${signal.metric}:${signal.asset}:${signal.window}${signal.reference ? `:${signal.reference}` : ''}`;
  if (key.length > 150) throw new Error('Signal identifier exceeds the supported key length');
  return key;
}
export function parseCoinGeckoSignal(key: string): CoinGeckoSignal | null {
  const parts = key.split(':');
  if (parts.length < 5 || parts.length > 6 || parts[0] !== 'cg' || parts[1] !== 'v1') return null;
  const parsed = signalSchema.safeParse({ metric: parts[2], asset: parts[3], window: parts[4], ...(parts[5] !== undefined ? { reference: parts[5] } : {}) });
  return parsed.success && key.length <= 150 && coingeckoSignalKey(parsed.data) === key ? parsed.data : null;
}
export function coingeckoSignalLabel(key: string): string {
  const signal = parseCoinGeckoSignal(key);
  if (!signal) return 'CoinGecko signal';
  const id = (asset: string) => asset.slice(asset.indexOf('.') + 1).replaceAll('-', ' ');
  return `${id(signal.asset)} · ${coingeckoMetrics[signal.metric].label}${signal.metric === 'liquidity' ? '' : ` · ${signal.window}`}${signal.reference ? ` vs ${id(signal.reference)}` : ''}`;
}
export function coingeckoConditionFormat(key: string): { decimals: 2 | 6; unit: string; signed: boolean } {
  const signal = parseCoinGeckoSignal(key);
  return { decimals: signal?.metric === 'liquidity' ? 6 : 2, unit: signal ? coingeckoMetrics[signal.metric].unit : '%', signed: signal?.metric !== 'liquidity' && signal?.metric !== 'volatility' };
}

const sampleSchema = z.tuple([z.number().int().nonnegative().safe(), z.string().regex(/^(0|[1-9]\d*)$/).max(40)]);
export const referenceHistorySchema = z.object({ prices: z.array(sampleSchema).max(10000), marketCaps: z.array(sampleSchema).max(10000), volumes: z.array(sampleSchema).max(10000) }).strict();
export type ReferenceHistory = z.infer<typeof referenceHistorySchema>;
export function floorRatio(numerator: bigint, denominator: bigint): bigint {
  const result = numerator / denominator;
  return numerator < 0n && numerator % denominator !== 0n ? result - 1n : result;
}
function sqrt(value: bigint): bigint {
  if (value < 2n) return value;
  let x = value, y = (x + 1n) / 2n;
  while (y < x) { x = y; y = (x + value / x) / 2n; }
  return x;
}
function covered(series: ReferenceHistory['prices'], start: number, end: number, allowZero = false): ReferenceHistory['prices'] | null {
  if (series.length < 2 || series.some((item, i) => item[0] > end || (i > 0 && item[0] <= (series[i - 1]?.[0] ?? -1)))) return null;
  const baselineIndex = series.findLastIndex(item => item[0] <= start);
  const baseline = series[baselineIndex];
  if (!baseline || start !== baseline[0]) return null;
  const values = series.slice(baselineIndex);
  if (BigInt(baseline[1]) <= 0n || values.some(point => allowZero ? BigInt(point[1]) < 0n : BigInt(point[1]) <= 0n)) return null;
  if (end !== values.at(-1)?.[0] || values.some((point, i) => i > 0 && point[0] - (values[i - 1]?.[0] ?? 0) > 3_900_000)) return null;
  return values;
}
export function deriveCoinGeckoMetric(input: { signal: CoinGeckoSignal; history: ReferenceHistory; comparison?: ReferenceHistory; now: number }): { valid: true; value: string; startAt: number; endAt: number } | { valid: false; reason: string } {
  const { signal, history, comparison, now } = input;
  if (signal.metric === 'liquidity') return { valid: false, reason: 'Liquidity requires a current exact-token reserve observation' };
  const series = signal.metric === 'volume_change' ? history.volumes : signal.metric === 'market_cap_change' ? history.marketCaps : history.prices;
  const latest = series.at(-1)?.[0];
  if (latest === undefined || latest > now || now - latest > 7_200_000) return { valid: false, reason: 'Historical series is stale or future-dated' };
  const end = latest, start = end - coingeckoWindowMs(signal.window);
  const values = covered(series, start, end, signal.metric === 'volume_change' || signal.metric === 'market_cap_change');
  const first = values?.[0], last = values?.at(-1);
  if (!values || !first || !last) return { valid: false, reason: 'Insufficient, invalid or gapped historical coverage' };
  let result: bigint;
  if (signal.metric === 'volatility') {
    // Use one real sample per hour. Do not interpolate candles or invent intermediate observations.
    const hourly = values.filter((point, i) => i === 0 || Math.floor(point[0] / 3_600_000) > Math.floor((values[i - 1]?.[0] ?? point[0]) / 3_600_000));
    const returns = hourly.slice(1).map((point, i) => floorRatio((BigInt(point[1]) - BigInt(hourly[i]?.[1] ?? '0')) * 1_000_000n, BigInt(hourly[i]?.[1] ?? '1')));
    if (returns.length < Math.floor(coingeckoWindowMs(signal.window) / 3_600_000) - 1) return { valid: false, reason: 'Insufficient hourly returns for volatility' };
    const count = BigInt(returns.length), sum = returns.reduce((total, value) => total + value, 0n);
    const variance = returns.reduce((total, value) => total + (value * count - sum) ** 2n, 0n) / (count ** 3n);
    result = sqrt(variance) / 100n;
  } else {
    result = floorRatio((BigInt(last[1]) - BigInt(first[1])) * 10_000n, BigInt(first[1]));
    if (signal.metric === 'relative_performance') {
      const other = comparison && covered(comparison.prices, start, end), a = other?.[0], b = other?.at(-1);
      if (!a || !b || a[0] !== first[0] || b[0] !== last[0]) return { valid: false, reason: 'Comparison history must cover matching timestamps' };
      result = floorRatio(((BigInt(last[1]) - BigInt(first[1])) * BigInt(a[1]) - (BigInt(b[1]) - BigInt(a[1])) * BigInt(first[1])) * 10000n, BigInt(first[1]) * BigInt(a[1]));
    }
  }
  return { valid: true, value: result.toString(), startAt: first[0], endAt: last[0] };
}

const nullableAmount = z.string().regex(/^(0|[1-9]\d*)$/).max(40).nullable();
const nullableChange = z.string().regex(/^-?(0|[1-9]\d*)$/).max(40).nullable();
export const coingeckoMarketSchema = z.object({
  asset: referenceAssetSchema, name: z.string(), symbol: z.string(), phoenixSymbol: z.string().nullable(), kind: z.enum(['spot', 'tokenized', 'onchain']),
  imageUrl: z.string().nullable(), priceUsdMicros: nullableAmount, marketCapUsdMicros: nullableAmount, volume24hUsdMicros: nullableAmount,
  change24hBps: nullableChange, change7dBps: nullableChange, sparkline: z.array(z.number().finite().positive()).max(2000),
  providerAt: z.number().int().nonnegative().safe().nullable(), receivedAt: z.number().int().nonnegative().safe(), valid: z.boolean(), reason: z.string().nullable(),
}).strict();
export type CoinGeckoMarket = z.infer<typeof coingeckoMarketSchema>;
export const coingeckoDerivativeSchema = z.object({ venue: z.string(), symbol: z.string(), asset: referenceAssetSchema, fundingRate: z.number().finite().nullable(), openInterestUsd: z.number().finite().nonnegative().nullable(), providerAt: z.number().int().nonnegative().safe().nullable(), receivedAt: z.number().int().nonnegative().safe() }).strict();
export type CoinGeckoDerivative = z.infer<typeof coingeckoDerivativeSchema>;
export const coingeckoChartSchema = z.object({ asset: referenceAssetSchema, timeframe: z.enum(['1d', '7d', '30d']), history: referenceHistorySchema, candles: z.array(z.tuple([z.number().int().nonnegative().safe(), z.string(), z.string(), z.string(), z.string(), z.string().nullable()])).max(2000), candleSource: z.enum(['coin-ohlc', 'solana-token-ohlcv', 'unavailable']), volumeKind: z.enum(['rolling24h', 'candle']), receivedAt: z.number().int().nonnegative().safe(), providerAt: z.number().int().nonnegative().safe().nullable(), valid: z.boolean(), reason: z.string().nullable() }).strict();
export type CoinGeckoChart = z.infer<typeof coingeckoChartSchema>;
export function coingeckoMarketFresh(market: CoinGeckoMarket, now: number): boolean {
  return market.valid && market.receivedAt <= now && now - market.receivedAt <= coingeckoFreshnessMs && (market.providerAt === null ? market.kind === 'onchain' : market.providerAt <= now && now - market.providerAt <= coingeckoFreshnessMs);
}
