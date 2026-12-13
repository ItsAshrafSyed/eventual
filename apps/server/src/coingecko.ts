import { setTimeout as delay } from 'node:timers/promises';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { allConditions, coingeckoFreshnessMs, coingeckoMarketFresh, coingeckoSignalKey, deriveCoinGeckoMetric, parseCoinGeckoSignal, referenceHistorySchema } from '../../../packages/core/src/index.ts';
import type { CoinGeckoChart, CoinGeckoDerivative, CoinGeckoMarket, CoinGeckoSignal, Observation, ReferenceHistory } from '../../../packages/core/src/index.ts';
import type { Store } from './store.ts';

const mappingSchema = z.object({ symbol: z.string(), assetId: z.number().int(), marketPubkey: z.string(), phoenixName: z.string(), asset: z.string(), expectedName: z.string(), referenceKind: z.enum(['spot', 'tokenized']), unitMultiplier: z.number().int().positive() }).strict();
export const coinGeckoMappings = z.array(mappingSchema).parse(JSON.parse(readFileSync(new URL('./coingecko-mappings.json', import.meta.url), 'utf8')));
const tokenMappings = [{ symbol: 'SOL', name: 'Wrapped SOL', asset: 'solana.So11111111111111111111111111111111111111112', address: 'So11111111111111111111111111111111111111112', coinId: 'wrapped-solana' }] as const;
export type PhoenixIdentity = { symbol: string; name: string; assetId: number; marketPubkey: string };
export function matchingCoinGeckoMapping(market: PhoenixIdentity) { return coinGeckoMappings.find(item => item.symbol === market.symbol && item.assetId === market.assetId && item.marketPubkey === market.marketPubkey && item.phoenixName === market.name); }

export function fixedDecimal(value: number | string, decimals = 6): string | null {
  if (typeof value === 'number' && !Number.isFinite(value) || String(value).length > 500) return null;
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value));
  if (!match?.[2]) return null;
  const fraction = match[3] ?? '', shift = decimals + Number(match[4] ?? 0) - fraction.length;
  if (Math.abs(Number(match[4] ?? 0)) > 100) return null;
  const magnitude = BigInt(match[2] + fraction);
  const amount = shift >= 0 ? magnitude * 10n ** BigInt(shift) : magnitude / 10n ** BigInt(-shift);
  const result = (match[1] === '-' ? -amount : amount).toString();
  return result.length <= 40 ? result : null;
}
function referencePrice(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const amount = fixedDecimal(value); return amount !== null && BigInt(amount) > 0n ? amount : null;
}
const finite = z.number().finite();
const positive = finite.positive();
const amount = finite.nonnegative();
const marketDataSchema = z.object({ current_price: positive.nullable(), market_cap: amount.nullable(), total_volume: amount.nullable(), price_change_percentage_24h: finite.nullable().optional(), price_change_percentage_24h_in_currency: finite.nullable().optional(), price_change_percentage_7d_in_currency: finite.nullable().optional(), last_updated: z.iso.datetime({ offset: true }).nullable() });
const coinMarketSchema = marketDataSchema.extend({ id: z.string(), name: z.string(), symbol: z.string(), image: z.string().nullable(), sparkline_in_7d: z.object({ price: z.array(positive).max(2000) }).optional() });
const rwaMarketSchema = z.object({ id: z.string(), name: z.string(), symbol: z.string(), image: z.string().nullable().optional(), tokenized_market_data: marketDataSchema.nullable() });
const rawSeries = z.array(z.tuple([z.number().int().nonnegative().safe(), amount])).max(10000);
const chartSchema = z.object({ prices: rawSeries, market_caps: rawSeries, total_volumes: rawSeries });
const rwaChartSchema = z.object({ tokenized_prices: rawSeries, tokenized_market_caps: rawSeries, tokenized_total_volumes: rawSeries });
const derivativeSchema = z.object({ market: z.string(), symbol: z.string(), coin_id: z.string().nullable(), rwa_id: z.string().nullable(), funding_rate: finite.nullable(), open_interest: amount.nullable(), last_traded_at: z.number().int().nonnegative().nullable(), contract_type: z.string() });
const tokenSchema = z.object({ data: z.object({ id: z.string(), attributes: z.object({ address: z.string(), name: z.string(), symbol: z.string(), coingecko_coin_id: z.string().nullable(), image_url: z.string().nullable(), total_reserve_in_usd: z.string().max(500).nullable(), price_usd: z.string().max(500).nullable(), market_cap_usd: z.string().max(500).nullable(), volume_usd: z.object({ h24: z.string().max(500) }) }) }) });
export type CoinGeckoResult = { ok: true; body: unknown; receivedAt: number } | { ok: false; error: string; status: number | null };
const safePath = /^\/(?:key|coins\/(?:markets|[a-z0-9-]+\/(?:market_chart\/range|ohlc))|rwas\/(?:markets|[a-z0-9-]+\/market_chart)|derivatives|onchain\/networks\/solana\/tokens\/[1-9A-HJ-NP-Za-km-z]{32,44}(?:\/ohlcv\/hour)?)(?:\?[^#]*)?$/;

export class CoinGeckoClient {
  readonly state: { status: 'disabled' | 'idle' | 'connected' | 'backoff' | 'error' | 'stopped'; error: string | null; lastSuccessAt: number | null; nextRequestAt: number };
  private readonly key: string | undefined;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private readonly intervalMs: number;
  private cache = new Map<string, { result: CoinGeckoResult; expiresAt: number }>();
  private pending = new Map<string, Promise<CoinGeckoResult>>();
  private chain = Promise.resolve();
  private stopped = false;
  private failures = 0;
  private abort = new AbortController();
  constructor({ apiKey, intervalMs = 600, fetcher = fetch, now = Date.now }: { apiKey?: string; intervalMs?: number; fetcher?: typeof fetch; now?: () => number } = {}) {
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 250) throw new Error('CoinGecko request spacing must be at least 250ms');
    this.key = apiKey; this.fetcher = fetcher; this.now = now; this.intervalMs = intervalMs;
    this.state = { status: apiKey ? 'idle' : 'disabled', error: apiKey ? null : 'Configure COINGECKO_API_KEY on the server', lastSuccessAt: null, nextRequestAt: 0 };
  }
  request(path: string, ttl = 60_000): Promise<CoinGeckoResult> {
    if (!safePath.test(path)) throw new Error('Unsupported read-only CoinGecko endpoint');
    if (!this.key || this.stopped) return Promise.resolve({ ok: false, error: this.stopped ? 'CoinGecko stopped' : 'CoinGecko is not configured', status: null });
    const cached = this.cache.get(path);
    if (cached && cached.expiresAt > this.now() && (!cached.result.ok || this.now() - cached.result.receivedAt < ttl)) return Promise.resolve(cached.result);
    const existing = this.pending.get(path);
    if (existing) return existing;
    if (this.pending.size >= 100) return Promise.resolve({ ok: false, error: 'CoinGecko request budget reached', status: null });
    const result = this.chain.then(async (): Promise<CoinGeckoResult> => {
      if (this.stopped) return { ok: false, error: 'CoinGecko stopped', status: null };
      try {
        const wait = Math.max(0, this.state.nextRequestAt - this.now());
        if (wait) await delay(wait, undefined, { signal: this.abort.signal });
        if (this.stopped) return { ok: false, error: 'CoinGecko stopped', status: null };
        this.state.nextRequestAt = this.now() + this.intervalMs;
        const response = await this.fetcher(`https://pro-api.coingecko.com/api/v3${path}`, { headers: { 'x-cg-pro-api-key': this.key ?? '' }, signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(15_000)]) });
        if (!response.ok) {
          const retry = response.headers.get('retry-after');
          const retryMs = retry === null ? 0 : /^\d+(\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - this.now();
          this.failures++;
          this.state.nextRequestAt = this.now() + Math.max(Number.isFinite(retryMs) ? retryMs : 0, Math.min(300_000, 2000 * 2 ** Math.min(this.failures, 7)));
          this.state.status = response.status === 429 ? 'backoff' : 'error';
          this.state.error = `CoinGecko returned HTTP ${response.status}`;
          return { ok: false, error: this.state.error, status: response.status };
        }
        const body: unknown = await response.json(), receivedAt = this.now();
        this.state.status = 'connected'; this.state.lastSuccessAt = receivedAt; this.state.error = null; this.failures = 0;
        return { ok: true, body, receivedAt };
      } catch {
        this.failures++; this.state.status = this.stopped ? 'stopped' : 'error';
        this.state.error = this.stopped ? 'CoinGecko stopped' : 'CoinGecko is unreachable from this runtime';
        this.state.nextRequestAt = this.now() + Math.min(300_000, 2000 * 2 ** Math.min(this.failures, 7));
        return { ok: false, error: this.state.error, status: null };
      }
    }).then(value => {
      this.pending.delete(path);
      this.cache.set(path, { result: value, expiresAt: this.now() + (value.ok ? ttl : 5000) });
      if (this.cache.size > 300) { const oldest = this.cache.keys().next().value; if (oldest) this.cache.delete(oldest); }
      return value;
    });
    this.pending.set(path, result); this.chain = result.then(() => undefined);
    return result;
  }
  stop() { this.stopped = true; this.state.status = 'stopped'; this.abort.abort(); }
}

function imageUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try { const url = new URL(value); return url.protocol === 'https:' && ['coin-images.coingecko.com', 'assets.coingecko.com'].includes(url.hostname) && !url.username && !url.password ? url.href : null; } catch { return null; }
}
function normalizeHistory(body: unknown, rwa: boolean): ReferenceHistory {
  const parsed = rwa ? rwaChartSchema.parse(body) : chartSchema.parse(body);
  const data = 'prices' in parsed ? { prices: parsed.prices, marketCaps: parsed.market_caps, volumes: parsed.total_volumes } : { prices: parsed.tokenized_prices, marketCaps: parsed.tokenized_market_caps, volumes: parsed.tokenized_total_volumes };
  const convert = (series: z.infer<typeof rawSeries>) => series.map(([time, value]): [number, string] => {
    const fixed = fixedDecimal(value); if (fixed === null) throw new Error('Historical amount is out of range'); return [time, fixed];
  });
  return referenceHistorySchema.parse({ prices: convert(data.prices), marketCaps: convert(data.marketCaps), volumes: convert(data.volumes) });
}
export class CoinGeckoCollector {
  readonly client: CoinGeckoClient;
  private readonly store: Store;
  private readonly now: () => number;
  private markets = new Map<string, CoinGeckoMarket>();
  private allowed = new Map<string, z.infer<typeof mappingSchema>>();
  private derivatives: CoinGeckoDerivative[] = [];
  private watches = new Map<string, number>();
  private subscriptions = new Map<string, number>();
  private active = false;
  private signalPending = new Map<string, Promise<Observation | null>>();
  private stopped = false;
  private nextRefresh = 0;
  private nextDerivatives = 0;
  private nextRwaHistory = 0;
  constructor({ store, client, now = Date.now }: { store: Store; client: CoinGeckoClient; now?: () => number }) {
    if (store.mode !== 'live') throw new Error('Live CoinGecko collector requires live storage');
    this.store = store; this.client = client; this.now = now;
    for (const row of store.db.prepare("SELECT DISTINCT key FROM observations WHERE source='coingecko'").all()) {
      const key = z.string().parse(row.key);
      if (parseCoinGeckoSignal(key)) store.addObservation({ source: 'coingecko', key, value: '0', providerAt: null, receivedAt: now(), valid: false, reason: 'Refreshing CoinGecko observations after startup' });
    }
  }
  setMarkets(markets: readonly PhoenixIdentity[]) {
    const previousAssets = [...this.allowed.keys()];
    const previous = previousAssets.sort().join(',');
    this.allowed.clear();
    for (const market of markets) { const mapping = matchingCoinGeckoMapping(market); if (mapping) this.allowed.set(mapping.asset, mapping); }
    for (const asset of previousAssets) if (!this.allowed.has(asset)) this.invalidateAsset(asset, 'Phoenix reference mapping identity changed');
    if (previous !== [...this.allowed.keys()].sort().join(',')) this.nextRefresh = 0;
  }
  snapshot() {
    const now = this.now();
    return { markets: [...this.markets.values()].map(market => ({ ...market, valid: coingeckoMarketFresh(market, now), reason: coingeckoMarketFresh(market, now) ? null : market.reason ?? 'Reference data is stale' })), derivatives: this.derivatives.filter(item => item.providerAt !== null && item.providerAt <= now && now - item.providerAt <= coingeckoFreshnessMs && now - item.receivedAt <= coingeckoFreshnessMs), state: this.client.state, mappings: [...this.allowed.values()].map(({ asset, symbol, expectedName, unitMultiplier, referenceKind }) => ({ asset, symbol, name: expectedName, unitMultiplier, kind: referenceKind })), tokenMappings: tokenMappings.map(({ asset, name, symbol }) => ({ asset, name, symbol })) };
  }
  supports(signal: CoinGeckoSignal) { return signal.metric === 'liquidity' ? tokenMappings.some(item => item.asset === signal.asset) : this.allowed.has(signal.asset) && (!signal.reference || this.allowed.has(signal.reference)); }
  supportsKey(key: string) { const signal = parseCoinGeckoSignal(key); return signal !== null && this.supports(signal); }
  watch(key: string) {
    const signal = parseCoinGeckoSignal(key);
    if (!signal || !this.supports(signal)) return false;
    if (!this.watches.has(key) && this.watches.size >= 64) return false;
    this.watches.set(key, this.now() + 60_000); return true;
  }
  setSubscriptions(theses: readonly { definition: Parameters<typeof allConditions>[0]; state: string }[]) {
    this.subscriptions.clear();
    for (const thesis of theses) {
      if (['COMPLETED', 'CANCELLED', 'EXPIRED'].includes(thesis.state)) continue;
      const priority = ['POSITION_OPEN', 'ENTRY_PENDING', 'ADJUST_PENDING', 'EXIT_PENDING', 'RECONCILING'].includes(thesis.state) ? 10 : thesis.state === 'ARMED' ? 5 : 1;
      for (const condition of allConditions(thesis.definition)) if (condition.kind === 'coingecko') this.subscriptions.set(condition.key, Math.max(priority, this.subscriptions.get(condition.key) ?? 0));
    }
  }
  private invalidateAsset(asset: string, reason: string) {
    const market = this.markets.get(asset); if (market) this.markets.set(asset, { ...market, valid: false, reason });
    for (const row of this.store.db.prepare("SELECT DISTINCT key FROM observations WHERE source='coingecko'").all()) {
      const key = z.string().parse(row.key), signal = parseCoinGeckoSignal(key);
      if (signal && (signal.asset === asset || signal.reference === asset)) {
        const previous = this.store.observations(key, 1).at(-1);
        if (previous?.valid || previous?.reason !== reason) this.store.addObservation({ source: 'coingecko', key, value: '0', providerAt: null, receivedAt: this.now(), valid: false, reason });
      }
    }
  }
  private acceptCoin(raw: z.infer<typeof coinMarketSchema>, receivedAt: number) {
    const asset = `coin.${raw.id}`, mapping = this.allowed.get(asset);
    if (!mapping) return;
    if (raw.name !== mapping.expectedName) { this.invalidateAsset(asset, 'CoinGecko reference identity changed'); return; }
    const price = referencePrice(raw.current_price);
    this.markets.set(asset, { asset, name: raw.name, symbol: mapping.symbol, phoenixSymbol: mapping.symbol, kind: mapping.referenceKind, imageUrl: imageUrl(raw.image), priceUsdMicros: price, marketCapUsdMicros: raw.market_cap === null ? null : fixedDecimal(raw.market_cap), volume24hUsdMicros: raw.total_volume === null ? null : fixedDecimal(raw.total_volume), change24hBps: raw.price_change_percentage_24h_in_currency === null || raw.price_change_percentage_24h_in_currency === undefined ? raw.price_change_percentage_24h === null || raw.price_change_percentage_24h === undefined ? null : fixedDecimal(raw.price_change_percentage_24h, 2) : fixedDecimal(raw.price_change_percentage_24h_in_currency, 2), change7dBps: raw.price_change_percentage_7d_in_currency === null || raw.price_change_percentage_7d_in_currency === undefined ? null : fixedDecimal(raw.price_change_percentage_7d_in_currency, 2), sparkline: raw.sparkline_in_7d?.price ?? [], providerAt: raw.last_updated === null ? null : Date.parse(raw.last_updated), receivedAt, valid: price !== null && raw.last_updated !== null, reason: price === null ? 'Reference price is unavailable or below the supported USD precision' : null });
    const accepted = this.markets.get(asset);
    if (accepted && !coingeckoMarketFresh(accepted, this.now())) this.invalidateAsset(asset, accepted.reason ?? 'Reference quote timestamp is stale or future-dated');
  }
  async refreshMarkets() {
    const received = this.now();
    const ids = [...this.allowed.keys()].filter(key => key.startsWith('coin.')).map(key => key.slice(5));
    if (ids.length) {
      const result = await this.client.request(`/coins/markets?vs_currency=usd&ids=${ids.sort().join(',')}&sparkline=true&price_change_percentage=24h,7d`, 60_000);
      if (result.ok && !this.stopped) {
        const parsed = z.array(coinMarketSchema).safeParse(result.body);
        const accepted = new Set(parsed.success ? parsed.data.filter(raw => this.allowed.get(`coin.${raw.id}`)?.expectedName === raw.name).map(raw => raw.id) : []);
        for (const id of ids) if (!accepted.has(id)) this.invalidateAsset(`coin.${id}`, 'CoinGecko omitted this reference or its identity could not be verified');
        if (parsed.success) for (const raw of parsed.data) this.acceptCoin(raw, result.receivedAt);
      }
    }
    const rwaIds = [...this.allowed.keys()].filter(key => key.startsWith('rwa.')).map(key => key.slice(4));
    if (rwaIds.length) {
      const result = await this.client.request(`/rwas/markets?ids=${rwaIds.sort().join(',')}&include_non_tokenized=true`, 60_000);
      if (result.ok && !this.stopped) {
        const parsed = z.array(rwaMarketSchema).safeParse(result.body);
        const accepted = new Set(parsed.success ? parsed.data.filter(raw => this.allowed.get(`rwa.${raw.id}`)?.expectedName === raw.name).map(raw => raw.id) : []);
        for (const id of rwaIds) if (!accepted.has(id)) this.invalidateAsset(`rwa.${id}`, 'CoinGecko omitted this tokenized reference or its identity could not be verified');
        if (parsed.success) for (const raw of parsed.data) {
          const asset = `rwa.${raw.id}`, mapping = this.allowed.get(asset), data = raw.tokenized_market_data;
          if (!mapping || raw.name !== mapping.expectedName) continue;
          const price = referencePrice(data?.current_price);
          this.markets.set(asset, { asset, name: raw.name, symbol: mapping.symbol, phoenixSymbol: mapping.symbol, kind: 'tokenized', imageUrl: imageUrl(raw.image), priceUsdMicros: price, marketCapUsdMicros: data?.market_cap == null ? null : fixedDecimal(data.market_cap), volume24hUsdMicros: data?.total_volume == null ? null : fixedDecimal(data.total_volume), change24hBps: data?.price_change_percentage_24h == null ? null : fixedDecimal(data.price_change_percentage_24h, 2), change7dBps: this.markets.get(asset)?.change7dBps ?? null, sparkline: this.markets.get(asset)?.sparkline ?? [], providerAt: data?.last_updated ? Date.parse(data.last_updated) : null, receivedAt: result.receivedAt, valid: price !== null && Boolean(data?.last_updated), reason: price === null ? 'Tokenized reference is unavailable or below the supported USD precision' : null });
          const accepted = this.markets.get(asset);
          if (accepted && !coingeckoMarketFresh(accepted, this.now())) this.invalidateAsset(asset, accepted.reason ?? 'Tokenized reference timestamp is stale or future-dated');
        }
      }
    }
    this.nextRefresh = received + 60_000;
  }
  private async refreshDerivatives() {
    const coinIds = [...this.allowed.keys()].filter(key => key.startsWith('coin.')).map(key => key.slice(5)).sort().join(',');
    const rwaIds = [...this.allowed.keys()].filter(key => key.startsWith('rwa.')).map(key => key.slice(4)).sort().join(',');
    if (!coinIds && !rwaIds) return;
    const result = await this.client.request(`/derivatives?coin_ids=${coinIds}&rwa_ids=${rwaIds}&contract_type=perpetual&per_page=250&order=open_interest_desc`, 300_000);
    if (result.ok && !this.stopped) {
      const parsed = z.array(derivativeSchema).safeParse(result.body);
      if (parsed.success) this.derivatives = parsed.data.flatMap(raw => {
        const asset = raw.coin_id ? `coin.${raw.coin_id}` : raw.rwa_id ? `rwa.${raw.rwa_id}` : null;
        return asset && this.allowed.has(asset) && raw.contract_type === 'perpetual' ? [{ asset, venue: raw.market, symbol: raw.symbol, fundingRate: raw.funding_rate, openInterestUsd: raw.open_interest, providerAt: raw.last_traded_at === null ? null : raw.last_traded_at * 1000, receivedAt: result.receivedAt }] : [];
      });
    }
    this.nextDerivatives = this.now() + 300_000;
  }
  async chart(asset: string, timeframe: '1d' | '7d' | '30d', candles = false, includeBaseline = false): Promise<CoinGeckoChart> {
    const empty: CoinGeckoChart = { asset, timeframe, history: { prices: [], marketCaps: [], volumes: [] }, candles: [], candleSource: 'unavailable', volumeKind: 'rolling24h', receivedAt: this.now(), providerAt: null, valid: false, reason: 'CoinGecko reference coverage is unavailable' };
    if (asset.startsWith('solana.')) {
      const token = tokenMappings.find(item => item.asset === asset);
      if (!token) return empty;
      const response = await this.client.request(`/onchain/networks/solana/tokens/${token.address}/ohlcv/hour?aggregate=1&limit=1000&currency=usd&include_empty_intervals=false`, 60_000);
      if (!response.ok) return { ...empty, reason: response.error };
      const parsed = z.object({ data: z.object({ type: z.literal('ohlcv_request_response'), attributes: z.object({ ohlcv_list: z.array(z.tuple([z.number().int().nonnegative().safe(), positive, positive, positive, positive, amount]).refine(row => row[2] >= Math.max(row[1], row[3], row[4]) && row[3] <= Math.min(row[1], row[2], row[4]))).max(1000) }) }), meta: z.object({ base: z.object({ address: z.string(), name: z.string(), coingecko_coin_id: z.string().nullable() }) }) }).safeParse(response.body);
      if (!parsed.success || parsed.data.meta.base.address !== token.address || parsed.data.meta.base.name !== token.name || parsed.data.meta.base.coingecko_coin_id !== token.coinId || parsed.data.data.attributes.ohlcv_list.some(row => row[0] * 1000 > this.now())) return { ...empty, reason: 'Token OHLCV identity, prices or timestamps could not be verified' };
      const days = timeframe === '1d' ? 1 : timeframe === '7d' ? 7 : 30;
      const rows = parsed.data.data.attributes.ohlcv_list.filter(row => row[0] * 1000 <= this.now() && row[0] * 1000 >= this.now() - days * 86_400_000).sort((a, b) => a[0] - b[0]);
      const candles = rows.flatMap(row => {
        const values = row.slice(1).map(value => fixedDecimal(value));
        return values.every(value => value !== null) && values.slice(0, 4).every(value => value !== null && BigInt(value) > 0n) ? [[row[0] * 1000, values[0] ?? '0', values[1] ?? '0', values[2] ?? '0', values[3] ?? '0', values[4] ?? '0'] satisfies CoinGeckoChart['candles'][number]] : [];
      });
      const providerAt = candles.at(-1)?.[0] ?? null;
      return { ...empty, volumeKind: 'candle', candles, candleSource: 'solana-token-ohlcv', history: { prices: candles.map(row => [row[0], row[4]]), marketCaps: [], volumes: candles.flatMap(row => row[5] === null ? [] : [[row[0], row[5]]]) }, receivedAt: response.receivedAt, providerAt, valid: candles.length >= 2 && providerAt !== null && this.now() - providerAt <= 7_200_000, reason: candles.length >= 2 && providerAt !== null && this.now() - providerAt <= 7_200_000 ? null : 'No recent token candles. Empty intervals are not filled.' };
    }
    if (!this.allowed.has(asset)) return empty;
    const id = asset.slice(asset.indexOf('.') + 1), rwa = asset.startsWith('rwa.');
    const days = timeframe === '1d' ? 1 : timeframe === '7d' ? 7 : 30;
    // Stable half-hour boundaries deduplicate identical chart requests across users.
    const end = Math.floor(this.now() / 1_800_000) * 1800 + 1800;
    const path = rwa ? `/rwas/${id}/market_chart?days=${days + 1}` : `/coins/${id}/market_chart/range?vs_currency=usd&from=${end - (days + 1) * 86400}&to=${end}`;
    const result = await this.client.request(path, 60_000);
    if (!result.ok) return { ...empty, reason: result.error };
    try {
      const history = normalizeHistory(result.body, rwa);
      if (history.prices.some(point => BigInt(point[1]) <= 0n)) throw new Error('Invalid historical price');
      const now = this.now();
      for (const key of ['prices', 'marketCaps', 'volumes'] as const) history[key] = history[key].filter(point => point[0] <= now);
      const providerAt = history.prices.at(-1)?.[0] ?? null;
      let normalizedCandles: CoinGeckoChart['candles'] = [], candleSource: CoinGeckoChart['candleSource'] = 'unavailable';
      if (candles && !rwa) {
        const ohlc = await this.client.request(`/coins/${id}/ohlc?vs_currency=usd&days=${days}`, 300_000);
        if (ohlc.ok) {
          const parsed = z.array(z.tuple([z.number().int().nonnegative().safe(), positive, positive, positive, positive]).refine(row => row[2] >= Math.max(row[1], row[3], row[4]) && row[3] <= Math.min(row[1], row[2], row[4]))).max(2000).safeParse(ohlc.body);
          if (parsed.success && parsed.data.every(row => row[0] <= now)) { normalizedCandles = parsed.data.filter(row => row[0] <= now).flatMap(row => { const values = row.slice(1).map(value => fixedDecimal(value)); return values.every(value => value !== null && BigInt(value) > 0n) ? [[row[0], values[0] ?? '0', values[1] ?? '0', values[2] ?? '0', values[3] ?? '0', null] satisfies CoinGeckoChart['candles'][number]] : []; }); candleSource = 'coin-ohlc'; }
        }
      }
      if (!includeBaseline) for (const key of ['prices', 'marketCaps', 'volumes'] as const) history[key] = history[key].filter(point => point[0] >= now - days * 86400000);
      return { asset, timeframe, history, candles: normalizedCandles, candleSource, volumeKind: 'rolling24h', receivedAt: result.receivedAt, providerAt, valid: history.prices.length >= 2 && providerAt !== null && providerAt <= now && now - providerAt <= 7_200_000, reason: history.prices.length >= 2 && providerAt !== null && now - providerAt <= 7_200_000 ? null : 'Historical reference series is missing or stale' };
    } catch { return { ...empty, receivedAt: result.receivedAt, reason: 'CoinGecko returned an invalid historical series' }; }
  }
  private async liquidity(signal: CoinGeckoSignal): Promise<Observation> {
    const mapping = tokenMappings.find(item => item.asset === signal.asset), now = this.now();
    const invalid = (reason: string): Observation => ({ source: 'coingecko', key: coingeckoSignalKey(signal), value: '0', providerAt: null, receivedAt: now, valid: false, reason });
    if (!mapping) return invalid('This Solana token is not mapped');
    const response = await this.client.request(`/onchain/networks/solana/tokens/${mapping.address}`, 60_000);
    if (!response.ok) return invalid(response.error);
    const parsed = tokenSchema.safeParse(response.body);
    if (!parsed.success || parsed.data.data.id !== `solana_${mapping.address}` || parsed.data.data.attributes.address !== mapping.address || parsed.data.data.attributes.coingecko_coin_id !== mapping.coinId || parsed.data.data.attributes.name !== mapping.name) return invalid('Onchain token identity could not be verified');
    const token = parsed.data.data.attributes;
    const value = token.total_reserve_in_usd === null ? null : fixedDecimal(token.total_reserve_in_usd);
    if (value === null || BigInt(value) < 0n) return invalid('Token reserve is unavailable');
    this.markets.set(signal.asset, { asset: signal.asset, name: mapping.name, symbol: mapping.symbol, phoenixSymbol: mapping.symbol, kind: 'onchain', imageUrl: imageUrl(token.image_url), priceUsdMicros: referencePrice(token.price_usd), marketCapUsdMicros: token.market_cap_usd === null ? null : fixedDecimal(token.market_cap_usd), volume24hUsdMicros: fixedDecimal(token.volume_usd.h24), change24hBps: null, change7dBps: null, sparkline: [], providerAt: null, receivedAt: response.receivedAt, valid: true, reason: null });
    return { source: 'coingecko', key: coingeckoSignalKey(signal), value, providerAt: null, receivedAt: response.receivedAt, valid: true };
  }
  signal(key: string): Promise<Observation | null> {
    const pending = this.signalPending.get(key); if (pending) return pending;
    const work = this.calculateSignal(key).finally(() => this.signalPending.delete(key));
    this.signalPending.set(key, work); return work;
  }
  private async calculateSignal(key: string): Promise<Observation | null> {
    const signal = parseCoinGeckoSignal(key);
    if (!signal || this.stopped) return null;
    if (!this.supports(signal)) {
      const invalid: Observation = { source: 'coingecko', key, value: '0', providerAt: null, receivedAt: this.now(), valid: false, reason: 'Reference mapping is unavailable or its native identity changed' };
      this.store.addObservation(invalid); return invalid;
    }
    const now = this.now();
    let observation: Observation;
    if (signal.metric === 'liquidity') observation = await this.liquidity(signal);
    else {
      const asset = this.markets.get(signal.asset), reference = signal.reference ? this.markets.get(signal.reference) : undefined;
      const invalid = (reason: string): Observation => ({ source: 'coingecko', key, value: '0', providerAt: asset?.providerAt ?? null, receivedAt: now, valid: false, reason });
      if (!asset || !coingeckoMarketFresh(asset, now) || signal.reference && (!reference || !coingeckoMarketFresh(reference, now))) observation = invalid('CoinGecko market observations are missing or stale');
      else {
        const chart = await this.chart(signal.asset, signal.window === '24h' ? '1d' : '7d', false, true);
        const comparison = signal.reference ? await this.chart(signal.reference, signal.window === '24h' ? '1d' : '7d', false, true) : undefined;
        const derived = chart.valid && (!comparison || comparison.valid) ? deriveCoinGeckoMetric({ signal, history: chart.history, ...(comparison ? { comparison: comparison.history } : {}), now }) : { valid: false as const, reason: chart.reason ?? comparison?.reason ?? 'Historical data is unavailable' };
        observation = derived.valid ? { source: 'coingecko', key, value: derived.value, providerAt: Math.min(asset.providerAt ?? now, reference?.providerAt ?? now), receivedAt: Math.min(asset.receivedAt, chart.receivedAt, comparison?.receivedAt ?? now, reference?.receivedAt ?? now), valid: true } : invalid(derived.reason);
        if (derived.valid && !this.stopped) {
          const detail = { key, historyStartAt: derived.startAt, historyEndAt: derived.endAt, historyReceivedAt: chart.receivedAt, comparisonHistoryEndAt: comparison?.providerAt ?? null, marketProviderAt: asset.providerAt, comparisonMarketProviderAt: reference?.providerAt ?? null, value: derived.value };
          const previous = this.store.db.prepare("SELECT detail FROM audit WHERE owner='coingecko' AND kind='MARKET_SIGNAL_OBSERVED' AND detail LIKE ? ORDER BY id DESC LIMIT 1").get(`%${key}%`);
          if (previous?.detail !== JSON.stringify(detail)) this.store.audit({ owner: 'coingecko', kind: 'MARKET_SIGNAL_OBSERVED', detail, now: this.now() });
        }
      }
    }
    if (!this.stopped) {
      const previous = this.store.observations(key, 1).at(-1);
      if (!previous || previous.value !== observation.value || previous.receivedAt !== observation.receivedAt || previous.valid !== observation.valid || previous.reason !== observation.reason) this.store.addObservation(observation);
    }
    return observation;
  }
  async tick() {
    if (this.active || this.stopped || this.client.state.status === 'disabled') return;
    this.active = true;
    try {
      if (this.now() >= this.nextRefresh) await this.refreshMarkets();
      const keys = new Map(this.subscriptions);
      for (const [key, until] of this.watches) if (until > this.now()) keys.set(key, Math.max(keys.get(key) ?? 0, 1)); else this.watches.delete(key);
      for (const [key] of [...keys].sort((a, b) => b[1] - a[1])) { if (this.stopped) break; await this.signal(key); }
      if (this.now() >= this.nextDerivatives) await this.refreshDerivatives();
      if (this.now() >= this.nextRwaHistory) {
        this.nextRwaHistory = this.now() + 3_600_000;
        for (const market of this.markets.values()) if (market.asset.startsWith('rwa.') && coingeckoMarketFresh(market, this.now())) {
          const chart = await this.chart(market.asset, '7d', false, true);
          const last = chart.history.prices.at(-1), first = chart.history.prices.findLast(point => last !== undefined && point[0] <= last[0] - 604_800_000);
          if (chart.valid && first && last && BigInt(first[1]) > 0n) {
            const change = ((BigInt(last[1]) - BigInt(first[1])) * 10000n / BigInt(first[1])).toString();
            this.markets.set(market.asset, { ...market, change7dBps: change, sparkline: chart.history.prices.filter(point => point[0] >= last[0] - 604_800_000).map(point => Number(point[1]) / 1e6) });
          }
        }
      }
    } finally { this.active = false; }
  }
  stop() { this.stopped = true; this.client.stop(); }
}
