import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { allConditions } from '../../../packages/core/src/index.ts';
import { backtestRequestSchema, backtestThesis, historicalIndex, reactionAnalysis, reactionRequestSchema, recommendedReplayWindow, validateSeries } from '../../../packages/core/src/research.ts';
import type { HistoricalSeries, ResearchDataset } from '../../../packages/core/src/research.ts';
import { floorRatio, parseCoinGeckoSignal } from '../../../packages/core/src/coingecko.ts';
import type { ReferenceHistory } from '../../../packages/core/src/coingecko.ts';
import { fixedDecimal } from './coingecko.ts';
import type { CoinGeckoCollector } from './coingecko.ts';
import type { JupiterScheduler, Market } from './jupiter.ts';

const numericId = z.string().regex(/^\d{1,100}$/);
const jupiterIdentity = z.object({ provider: z.literal('polymarket'), marketId: z.string(), eventId: z.string(), title: z.string(), conditionId: z.string().regex(/^0x[a-fA-F0-9]{64}$/), clobTokenIds: z.array(numericId).length(2), outcomes: z.array(z.string()).length(2), closeTime: z.number().positive(), rulesPrimary: z.string().min(1), status: z.string(), openTime: z.number().positive(), resolveAt: z.union([z.number(), z.string()]).nullable() });
const gammaIdentity = z.object({ id: numericId, conditionId: z.string(), clobTokenIds: z.string(), outcomes: z.string(), description: z.string(), endDate: z.string(), events: z.array(z.object({ id: z.string() })).optional() });
const historyPage = z.object({ data: z.array(z.object({ timestamp: z.number().int().positive().safe(), price: z.number().finite().min(0).max(1), resolution_seconds: z.number().int().min(0).max(86400) })).max(10000), pagination: z.object({ has_more: z.boolean(), next_cursor: z.string().max(4000).nullable() }) });
export function matchPredictionIdentity(jupiter: unknown, gamma: unknown, marketId: string, parentEvent: unknown) {
  const j = jupiterIdentity.parse(jupiter), g = gammaIdentity.parse(gamma);
  const event = z.object({ id: numericId, markets: z.array(z.object({ id: numericId, conditionId: z.string() })).max(1000) }).parse(parentEvent);
  const tokens = z.array(numericId).length(2).parse(JSON.parse(g.clobTokenIds));
  const outcomes = z.array(z.string()).length(2).parse(JSON.parse(g.outcomes));
  if (j.marketId !== marketId || marketId !== `POLY-${g.id}` || j.conditionId !== g.conditionId || JSON.stringify(tokens) !== JSON.stringify(j.clobTokenIds) || JSON.stringify(outcomes) !== JSON.stringify(j.outcomes) || outcomes[0] !== 'Yes' || outcomes[1] !== 'No' || j.rulesPrimary.trim() !== g.description.trim() || j.closeTime * 1000 !== Date.parse(g.endDate) || j.eventId !== `POLY-${event.id}` || !event.markets.some(m => m.id === g.id && m.conditionId === g.conditionId)) throw new Error('Prediction identity, parent event, YES/NO ordering, rules or resolution date do not match');
  return j;
}
function digest(value: unknown) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
export class HistoricalProviderUnavailable extends Error {
  readonly retryAt: number;
  constructor(message: string, retryAt: number) { super(message); this.retryAt = retryAt; }
}
export class HistoricalPredictionClient {
  private cache = new Map<string, { expires: number; body: unknown }>();
  private pending = new Map<string, Promise<unknown>>();
  private chain = Promise.resolve();
  private nextAt = 0;
  private blockedUntil = 0;
  private failures = 0;
  constructor(privateOptions: { fetcher?: typeof fetch; now?: () => number } = {}) { this.fetcher = privateOptions.fetcher ?? fetch; this.now = privateOptions.now ?? Date.now; }
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  request(url: string): Promise<unknown> {
    const target = new URL(url);
    if (!((target.origin === 'https://gamma-api.polymarket.com' && /^\/(markets|events)\/\d+$/.test(target.pathname)) || (target.origin === 'https://data-api.polymarket.com' && target.pathname === '/v2/prices-history'))) return Promise.reject(new Error('Unsupported historical provider URL'));
    const cached = this.cache.get(url); if (cached && cached.expires > this.now()) return Promise.resolve(cached.body);
    const pending = this.pending.get(url); if (pending) return pending;
    if (this.now() < this.blockedUntil) return Promise.reject(new HistoricalProviderUnavailable('Historical prediction provider is cooling down. Cached data remains available.', this.blockedUntil));
    if (this.pending.size >= 40) return Promise.reject(new Error('Historical request budget reached'));
    const job = this.chain.then(async () => {
      if (this.now() < this.blockedUntil) throw new HistoricalProviderUnavailable('Historical prediction provider is cooling down. Try again after the countdown.', this.blockedUntil);
      const wait = this.nextAt - this.now(); if (wait > 0) await delay(wait);
      this.nextAt = this.now() + 500;
      let response: Response;
      try { response = await this.fetcher(url, { signal: AbortSignal.timeout(15000) }); }
      catch { this.blockedUntil = this.now() + Math.min(300000, 5000 * 2 ** Math.min(this.failures++, 6)); throw new HistoricalProviderUnavailable('Historical prediction data is temporarily unreachable. Try again later.', this.blockedUntil); }
      if (!response.ok) {
        if (response.status !== 429 && response.status < 500) throw new Error(`Historical prediction endpoint unavailable (HTTP ${response.status}). Check provider coverage or access.`);
        const header = response.headers.get('retry-after'), seconds = header ? Number(header) : 0;
        const retry = header && !Number.isFinite(seconds) ? Date.parse(header) - this.now() : seconds * 1000;
        this.blockedUntil = this.now() + Math.max(Math.min(300000, 5000 * 2 ** Math.min(this.failures++, 6)), Number.isFinite(retry) ? retry : 0);
        throw new HistoricalProviderUnavailable(response.status === 429 ? 'Historical prediction provider rate limit reached. Please wait before retrying.' : `Historical prediction provider temporarily unavailable (HTTP ${response.status}).`, this.blockedUntil);
      }
      const body: unknown = await response.json();
      this.failures = 0;
      this.cache.set(url, { body, expires: this.now() + 600000 });
      if (this.cache.size > 160) { const first = this.cache.keys().next().value; if (first) this.cache.delete(first); }
      return body;
    }).finally(() => this.pending.delete(url));
    this.chain = job.then(() => undefined, () => undefined); this.pending.set(url, job); return job;
  }
}
export class ResearchService {
  private readonly predictions: HistoricalPredictionClient;
  private readonly scheduler: Pick<JupiterScheduler, 'request'>;
  private readonly coingecko: Pick<CoinGeckoCollector, 'chart' | 'snapshot'>;
  private readonly markets: () => Market[];
  private readonly now: () => number;
  private readonly blockTime: ((slot: string) => Promise<number | null>) | undefined;
  private readonly eligibility = new Map<string, { closeAt: number; active: boolean }>();
  private readonly assetCache = new Map<string, { expires: number; result: { series: HistoricalSeries; history: ReferenceHistory; asset: string } }>();
  private warming = false;
  private nextWarmAt = 0;
  constructor(scheduler: Pick<JupiterScheduler, 'request'>, coingecko: Pick<CoinGeckoCollector, 'chart' | 'snapshot'>, markets: () => Market[], now: () => number = Date.now, predictions?: HistoricalPredictionClient, blockTime?: (slot: string) => Promise<number | null>) { this.scheduler = scheduler; this.coingecko = coingecko; this.markets = markets; this.now = now; this.predictions = predictions ?? new HistoricalPredictionClient(); this.blockTime = blockTime; }
  async benchmark(symbol: string, slot: string, fillPriceUsdMicros: string) {
    const unavailable = (reason: string) => ({ available: false as const, reason });
    if (!this.blockTime) return unavailable('Verified chain execution time is unavailable in this read-only runtime. Receipt time is not substituted.');
    const at = await this.blockTime(slot).catch(() => null);
    if (at === null || !Number.isSafeInteger(at) || at > this.now() || at < this.now() - 30 * 86400000) return unavailable('Verified block time is missing or outside the 30-day reference window');
    const { series } = await this.asset(symbol, 30), point = series.points.findLast(p => p[0] <= at);
    if (!point || at - point[0] > series.intervalMs * 1.1 || BigInt(point[1]) <= 0n) return unavailable('No sufficiently close prior CoinGecko reference observation');
    return { available: true as const, chainAt: at, referenceAt: point[0], referencePriceUsdMicros: point[1], actualFillPriceUsdMicros: fillPriceUsdMicros, differenceBps: Number(floorRatio((BigInt(fillPriceUsdMicros) - BigInt(point[1])) * 10000n, BigInt(point[1]))), provenance: series.provenance, label: 'Confirmed Phoenix fill versus prior CoinGecko spot/tokenized reference. This is basis context, not a native order-book slippage measurement.' };
  }
  async prediction(marketId: string, days: 7 | 30): Promise<HistoricalSeries> {
    if (!/^POLY-\d+$/.test(marketId)) throw new Error('Historical odds are supported only for exactly verified Polymarket outcomes');
    const response = await this.scheduler.request({ path: `/markets/${marketId}`, ttl: 600000, priority: -1 });
    if (!response.ok) throw new Error(response.error);
    const gamma = await this.predictions.request(`https://gamma-api.polymarket.com/markets/${marketId.slice(5)}`);
    const identityCandidate = jupiterIdentity.parse(response.body);
    if (!/^POLY-\d+$/.test(identityCandidate.eventId)) throw new Error('Unsupported historical parent event');
    const parent = await this.predictions.request(`https://gamma-api.polymarket.com/events/${identityCandidate.eventId.slice(5)}`);
    const identity = matchPredictionIdentity(response.body, gamma, marketId, parent), token = identity.clobTokenIds[0];
    const resolvedAt = identity.resolveAt === null ? null : typeof identity.resolveAt === 'number' ? identity.resolveAt * 1000 : Date.parse(identity.resolveAt);
    if (resolvedAt !== null && !Number.isSafeInteger(resolvedAt)) throw new Error('Invalid historical resolution time');
    const start = this.now() - days * 86400000, end = Math.min(this.now(), identity.closeTime * 1000, resolvedAt ?? Infinity);
    this.eligibility.set(marketId, { closeAt: identity.closeTime * 1000, active: identity.status === 'open' && resolvedAt === null });
    if (this.eligibility.size > 160) { const first = this.eligibility.keys().next().value; if (first) this.eligibility.delete(first); }
    const points: [number, string][] = [], rawOdds: NonNullable<HistoricalSeries['rawOdds']> = [], resolutions: number[] = [], provenance = [`Jupiter market ${marketId}; event ${identity.eventId}`, `Polymarket condition ${identity.conditionId}; YES token ${token}`, `Metadata SHA-256 ${digest({ jupiter: response.body, gamma, parent })}`];
    let cursor: string | null = null;
    for (let page = 0; page < 4; page++) {
      const query = new URLSearchParams({ token_id: token ?? '', interval: days === 7 ? '1w' : '1m', bucket_seconds: '1800', ...(cursor ? { cursor } : {}) });
      const raw = await this.predictions.request(`https://data-api.polymarket.com/v2/prices-history?${query}`), parsed = historyPage.parse(raw);
      provenance.push(`History page ${page + 1} SHA-256 ${digest(raw)}`);
      for (const row of parsed.data) {
        // Aggregates become available at the END of their observation bucket, never its start.
        const availableAt = (row.timestamp + row.resolution_seconds) * 1000;
        if (availableAt < start || availableAt > end || row.timestamp * 1000 < identity.openTime * 1000 || identity.status !== 'open' && row.resolution_seconds === 0) continue;
        const value = fixedDecimal(row.price, 4); if (value === null) throw new Error('Unrepresentable historical probability');
        rawOdds.push({ observedAt: row.timestamp * 1000, availableAt, resolutionMs: row.resolution_seconds * 1000, price: row.price });
        points.push([availableAt, value]); if (row.resolution_seconds > 0) resolutions.push(row.resolution_seconds * 1000);
      }
      if (!parsed.pagination.has_more) break;
      if (!parsed.pagination.next_cursor || parsed.pagination.next_cursor === cursor || page === 3) throw new Error('Historical pagination could not be completed');
      cursor = parsed.pagination.next_cursor;
    }
    const sorted = points.sort((a, b) => a[0] - b[0]);
    if (sorted.some((point, i) => i > 0 && point[0] === sorted[i - 1]?.[0] && point[1] !== sorted[i - 1]?.[1])) throw new Error('Conflicting historical observations share an availability timestamp');
    const unique = sorted.filter((point, i) => i === 0 || point[0] !== sorted[i - 1]?.[0]);
    if (unique.length < 2) throw new Error('No sufficient matched historical odds for this outcome');
    return validateSeries({ key: marketId, label: identity.title, source: 'polymarket', points: unique, intervalMs: Math.max(1800000, ...resolutions), provenance, rawOdds });
  }
  private mapping(symbol: string) { return this.coingecko.snapshot().mappings.find(mapping => mapping.symbol === symbol); }
  async asset(symbol: string, days: 7 | 30, requirePricePrecision = true) {
    const cacheKey = `${symbol}:${days}:${requirePricePrecision}`, cached = this.assetCache.get(cacheKey);
    if (cached && cached.expires > this.now()) return cached.result;
    const mapping = this.mapping(symbol); if (!mapping) throw new Error(`${symbol}: verified CoinGecko mapping unavailable`);
    const provider = this.coingecko.snapshot().state;
    if (provider.status === 'backoff' && provider.nextRequestAt > this.now()) throw new HistoricalProviderUnavailable('CoinGecko historical data is cooling down. Please wait before retrying.', provider.nextRequestAt);
    const chart = await this.coingecko.chart(mapping.asset, days === 7 ? '7d' : '30d', false, true);
    if (chart.history.prices.length < 2) {
      const state = this.coingecko.snapshot().state;
      if (state.status === 'backoff' && state.nextRequestAt > this.now()) throw new HistoricalProviderUnavailable('CoinGecko historical data rate limit reached. Please wait before retrying.', state.nextRequestAt);
      throw new Error(`${symbol}: ${chart.reason ?? 'CoinGecko history unavailable'}`);
    }
    if (requirePricePrecision && chart.history.prices.some(point => BigInt(point[1]) < 10000n)) throw new Error(`${symbol}: historical reference precision is insufficient for basis-point price research`);
    const gaps = chart.history.prices.slice(1).map((point, i) => point[0] - (chart.history.prices[i]?.[0] ?? point[0])).sort((a, b) => a - b), interval = gaps[Math.floor(gaps.length / 2)] ?? 3600000;
    const points: [number, string][] = chart.history.prices.map(point => [point[0], (BigInt(point[1]) * BigInt(mapping.unitMultiplier)).toString()]);
    const series = validateSeries({ key: symbol, label: `${mapping.name} · ${mapping.kind} reference`, source: 'coingecko', points, intervalMs: interval, provenance: [`CoinGecko ${mapping.asset}; ${mapping.kind}; multiplier ${mapping.unitMultiplier}`, `Received ${new Date(chart.receivedAt).toISOString()}; history SHA-256 ${digest(chart.history)}`] });
    const result = { series, history: chart.history, asset: mapping.asset };
    this.assetCache.set(cacheKey, { expires: this.now() + 60000, result });
    if (this.assetCache.size > 80) this.assetCache.delete(this.assetCache.keys().next().value!);
    return result;
  }
  async prewarm() {
    if (this.warming || this.now() < this.nextWarmAt || !this.mapping('BTC') || this.coingecko.snapshot().state.status !== 'connected') return;
    const market = this.markets().find(item => item.marketId === 'POLY-1339768' && item.status === 'open' && item.closeTime !== null && item.closeTime * 1000 > this.now());
    if (!market) return;
    this.warming = true; this.nextWarmAt = this.now() + 600000;
    try { await this.reactions({ signal: { marketId: market.marketId }, symbol: 'BTC', days: 30, mode: 'change_up', thresholdBps: 500, changeWindowHours: 4 }); }
    catch (error) { if (error instanceof HistoricalProviderUnavailable) this.nextWarmAt = Math.max(this.nextWarmAt, error.retryAt); }
    finally { this.warming = false; }
  }
  async reactions(raw: unknown) {
    const input = reactionRequestSchema.parse(raw), endAt = this.now(), startAt = endAt - input.days * 86400000;
    if (input.symbol && !this.mapping(input.symbol)) throw new Error(`${input.symbol}: verified CoinGecko reference coverage is unavailable`);
    const sources = await Promise.all((input.signal.index?.constituents.map(item => item.marketId) ?? [input.signal.marketId ?? '']).map(id => this.prediction(id, input.days)));
    const signal = input.signal.index ? historicalIndex('research-index', input.signal.index, sources, startAt, endAt) : sources[0];
    if (!signal) throw new Error('Prediction history unavailable');
    const candidates = input.symbol ? [input.symbol] : ['BTC', 'ETH', 'SOL', 'GOLD', 'SPY', 'QQQ'].filter(symbol => this.mapping(symbol));
    const assets = [], issues: string[] = [];
    for (const symbol of candidates) {
      try { const { series } = await this.asset(symbol, input.days); assets.push({ symbol, series, ...reactionAnalysis(signal, series, { ...input, startAt, endAt }) }); }
      catch (error) { if (error instanceof HistoricalProviderUnavailable) throw error; issues.push(error instanceof Error ? error.message : 'Asset history unavailable'); }
    }
    assets.sort((a, b) => Math.abs(b.horizons.find(row => row.hours === 24)?.medianReturnBps ?? 0) - Math.abs(a.horizons.find(row => row.hours === 24)?.medianReturnBps ?? 0));
    const actionable = sources.every(source => { const state = this.eligibility.get(source.key); return state?.active && state.closeAt > this.now(); });
    return { kind: 'historical-association' as const, startAt, endAt, signal, inputs: input.signal.index ? sources : [], assets, issues, input, actionable, disclaimer: 'Historical association, not causation. Exploratory comparisons are not corrected for multiple testing. Odds are provider reference prices, not executable two-sided quotes. CoinGecko spot/tokenized returns are not Phoenix fills. At least 5 non-overlapping samples per horizon.' };
  }
  async related(symbol: string, days: 7 | 30) {
    if (!this.mapping(symbol)) return { results: [], issues: [`${symbol}: verified CoinGecko reference coverage is unavailable`], candidateCount: 0, scope: 'Historical asset research requires a verified CoinGecko mapping.' };
    const candidates = this.markets().filter(market => /^POLY-\d+$/.test(market.marketId) && market.eventId && ['POLY-89502', 'POLY-89519', 'POLY-89525'].includes(market.eventId)).sort((a, b) => a.marketId.localeCompare(b.marketId)).slice(0, 6);
    const results = [], issues: string[] = [];
    for (const market of candidates) {
      try { const result = await this.reactions({ signal: { marketId: market.marketId }, symbol, days, thresholdBps: 500, mode: 'change_up', changeWindowHours: 4 }); results.push({ marketId: market.marketId, label: `${market.eventTitle ?? ''} · ${market.title}`, result }); }
      catch (error) { if (error instanceof HistoricalProviderUnavailable) throw error; issues.push(`${market.title}: ${error instanceof Error ? error.message : 'History unavailable'}`); }
    }
    results.sort((a, b) => Math.abs(b.result.assets[0]?.horizons.find(h => h.hours === 24)?.medianReturnBps ?? 0) - Math.abs(a.result.assets[0]?.horizons.find(h => h.hours === 24)?.medianReturnBps ?? 0));
    return { results, issues, candidateCount: candidates.length, scope: 'Exploratory sample of up to 6 discovered BTC/ETH/SOL 2026 outcomes; +5pp over 4h. Not an exhaustive association search.' };
  }
  async backtest(raw: unknown) {
    const input = backtestRequestSchema.parse(raw), endAt = this.now(), startAt = endAt - input.days * 86400000;
    const dataset: ResearchDataset = { series: [], histories: {}, startAt, endAt, issues: [] };
    const conditions = allConditions(input.definition), probabilityIds = new Set(conditions.filter(c => c.kind === 'probability').map(c => c.key));
    for (const key of conditions.filter(c => c.kind === 'index').map(c => c.key)) {
      const index = input.indexes.find(item => item.versionId === key);
      if (!index) dataset.issues.push(`Immutable index version ${key} must be supplied`);
      else for (const item of index.definition.constituents) probabilityIds.add(item.marketId);
    }
    for (const id of probabilityIds) {
      try { dataset.series.push(await this.prediction(id, input.days)); } catch (error) { if (error instanceof HistoricalProviderUnavailable) throw error; dataset.issues.push(error instanceof Error ? error.message : 'Prediction history unavailable'); }
    }
    for (const index of input.indexes) dataset.series.push(historicalIndex(index.versionId, index.definition, dataset.series, startAt, endAt));
    const symbols = new Set([input.definition.market, ...conditions.filter(c => c.kind === 'mark').map(c => c.key)]);
    for (const symbol of symbols) {
      try { const asset = await this.asset(symbol, input.days); dataset.series.push(asset.series); dataset.histories[asset.asset] = asset.history; }
      catch (error) { if (error instanceof HistoricalProviderUnavailable) throw error; dataset.issues.push(error instanceof Error ? error.message : 'Reference history unavailable'); }
    }
    for (const condition of conditions.filter(c => c.kind === 'coingecko')) {
      const signal = parseCoinGeckoSignal(condition.key); if (!signal || signal.metric === 'liquidity') continue;
      for (const id of [signal.asset, signal.reference].filter((id): id is string => Boolean(id))) {
        if (dataset.histories[id]) continue;
        const mapping = this.coingecko.snapshot().mappings.find(item => item.asset === id);
        if (!mapping) { dataset.issues.push(`Unmapped historical reference ${id}`); continue; }
        try { dataset.histories[id] = (await this.asset(mapping.symbol, input.days, false)).history; } catch (error) { if (error instanceof HistoricalProviderUnavailable) throw error; dataset.issues.push(`Historical reference unavailable: ${id}`); }
      }
    }
    if (input.policy && (input.policy.market !== input.definition.market || input.policy.direction !== input.definition.direction)) throw new Error('Policy market or direction differs from the strategy');
    const recommendedPeriod = recommendedReplayWindow(input.definition, dataset);
    if (input.useAvailablePeriod && recommendedPeriod) { dataset.startAt = recommendedPeriod.startAt; dataset.endAt = recommendedPeriod.endAt; }
    return { kind: 'reference-price-backtest' as const, input, requestedPeriod: { startAt, endAt }, recommendedPeriod, dataset, datasetHash: digest(dataset), result: backtestThesis(input, dataset), disclaimer: 'Read-only approximation using CoinGecko spot/tokenized reference prices, not historical Phoenix execution. Single activation; no automatic rearming. Orders fill at the next available reference observation with assumed adverse slippage. Constant funding is a conservative cost assumption. No historical native margin, order book, liquidation or fill guarantee. Replay uses the explicitly selected hypothetical lifetime, or the remaining policy lifetime when no override is supplied. It never changes signed policies.' };
  }
}
export type ReactionReport = Awaited<ReturnType<ResearchService['reactions']>>;
export type BacktestReport = Awaited<ReturnType<ResearchService['backtest']>>;
