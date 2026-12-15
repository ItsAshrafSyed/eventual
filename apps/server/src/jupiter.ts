import { z } from 'zod';
import { isFresh, normalizePrediction } from '../../../packages/core/src/index.ts';
import type { Store } from './store.ts';
import { bitcoinExample } from './example.ts';

function publicImageUrl(value: unknown): string | null {
  const parsed = z.url().max(2000).safeParse(value);
  if (!parsed.success) return null;
  const url = new URL(parsed.data);
  return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
}

type FetchResult = { ok: true; body: unknown; receivedAt: number } | { ok: false; error: string; status: number | null };
type Job = { path: string; ttl: number; priority: number; createdAt: number; resolve: (value: FetchResult) => void; promise: Promise<FetchResult> };
export class JupiterScheduler {
  private readonly queue = new Map<string, Job>();
  private readonly cache = new Map<string, { result: FetchResult; expiresAt: number }>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  private stopped = false;
  private failures = 0;
  private controller: AbortController | undefined;
  private readonly intervalMs: number;
  private readonly apiKey: string | undefined;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  readonly state: { status: 'idle' | 'connecting' | 'connected' | 'backoff' | 'error'; nextRequestAt: number; lastSuccessAt: number | null; error: string | null } = { status: 'idle', nextRequestAt: 0, lastSuccessAt: null, error: null };
  constructor({ intervalMs = 2200, apiKey, fetcher = fetch, now = Date.now }: { intervalMs?: number; apiKey?: string; fetcher?: typeof fetch; now?: () => number } = {}) {
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 2000) throw new Error('Jupiter interval must be at least 2000ms until a higher budget is verified');
    this.intervalMs = intervalMs; this.apiKey = apiKey; this.fetcher = fetcher; this.now = now;
  }
  request({ path, ttl = 5000, priority = 0 }: { path: string; ttl?: number; priority?: number }): Promise<FetchResult> {
    if (this.stopped) return Promise.resolve({ ok: false, error: 'Collector stopped', status: null });
    if (!/^\/(?:events(?:\/search)?\?[^#]*|events\/[A-Za-z0-9_-]+|markets\/[A-Za-z0-9_-]+|orderbook\/[A-Za-z0-9_-]+|trading-status)$/.test(path)) throw new Error('Unsupported read-only Jupiter path');
    const cached = this.cache.get(path);
    if (cached && cached.expiresAt > this.now() && (!cached.result.ok || this.now() - cached.result.receivedAt < ttl)) return Promise.resolve(cached.result);
    const queued = this.queue.get(path);
    if (queued) { queued.priority = Math.max(queued.priority, priority); return queued.promise; }
    if (this.queue.size >= 200) return Promise.resolve({ ok: false, error: 'Market data request budget exhausted', status: null });
    let resolveResult: (value: FetchResult) => void = () => {};
    const promise = new Promise<FetchResult>(resolve => { resolveResult = resolve; });
    this.queue.set(path, { path, ttl, priority, resolve: resolveResult, promise, createdAt: this.now() });
    this.schedule();
    return promise;
  }
  private schedule() {
    if (this.running || this.timer || this.stopped || this.queue.size === 0) return;
    const wait = Math.max(0, this.state.nextRequestAt - this.now());
    this.timer = setTimeout(() => { this.timer = undefined; void this.pump(); }, wait);
    this.timer.unref();
  }
  private async pump() {
    if (this.running || this.stopped) return;
    const score = (job: Job) => job.priority * 100 + Math.min(50, Math.floor((this.now() - job.createdAt) / 10_000));
    const job = [...this.queue.values()].sort((a, b) => score(b) - score(a) || a.createdAt - b.createdAt)[0];
    if (!job) return;
    this.running = true;
    this.state.status = 'connecting';
    this.state.nextRequestAt = this.now() + this.intervalMs;
    let result: FetchResult;
    try {
      this.controller = new AbortController();
      const response = await this.fetcher(`https://api.jup.ag/prediction/v1${job.path}`, {
        headers: this.apiKey ? { 'x-api-key': this.apiKey } : {}, signal: AbortSignal.any([AbortSignal.timeout(12_000), this.controller.signal]),
      });
      if (!response.ok) {
        this.failures += 1;
        const retry = response.headers.get('retry-after');
        const retryMs = retry === null ? 0 : /^\d+(\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Math.max(0, Date.parse(retry) - this.now());
        const backoff = Math.min(120_000, this.intervalMs * 2 ** Math.min(this.failures, 6)) + Math.floor(Math.random() * 400);
        this.state.nextRequestAt = this.now() + Math.max(Number.isFinite(retryMs) ? retryMs : 0, backoff);
        this.state.status = response.status === 429 ? 'backoff' : 'error';
        this.state.error = `Jupiter returned HTTP ${response.status}`;
        result = { ok: false, error: this.state.error, status: response.status };
      } else {
        const body: unknown = await response.json();
        const receivedAt = this.now();
        this.failures = 0;
        this.state.status = 'connected'; this.state.lastSuccessAt = receivedAt; this.state.error = null;
        const remaining = Number(response.headers.get('x-ratelimit-remaining'));
        const reset = Number(response.headers.get('x-ratelimit-reset'));
        if (response.headers.has('x-ratelimit-remaining') && remaining === 0 && Number.isFinite(reset) && reset > 0) {
          this.state.nextRequestAt = Math.max(this.state.nextRequestAt, reset > 1_000_000_000 ? reset * 1000 : receivedAt + reset * 1000);
        }
        result = { ok: true, body, receivedAt };
      }
    } catch {
      this.failures += 1;
      this.state.nextRequestAt = this.now() + Math.min(120_000, this.intervalMs * 2 ** Math.min(this.failures, 6));
      this.state.status = 'error'; this.state.error = 'Jupiter is unreachable from this runtime';
      result = { ok: false, error: this.state.error, status: null };
    }
    this.cache.set(job.path, { result, expiresAt: this.now() + (result.ok ? job.ttl : this.intervalMs) });
    if (this.cache.size > 300) { const oldest = this.cache.keys().next().value; if (oldest) this.cache.delete(oldest); }
    this.queue.delete(job.path);
    job.resolve(result);
    this.controller = undefined;
    this.running = false;
    this.schedule();
  }
  stop() {
    this.stopped = true;
    this.controller?.abort();
    if (this.timer) clearTimeout(this.timer);
    for (const job of this.queue.values()) job.resolve({ ok: false, error: 'Collector stopped', status: null });
    this.queue.clear();
  }
}

const marketSchema = z.object({
  marketId: z.string().min(1).max(150), title: z.string().min(1).max(1000), status: z.string(),
  result: z.unknown().optional(), resolveAt: z.unknown().optional(), rulesPrimary: z.string().max(100000).nullable().optional(), closeTime: z.number().nullable().optional(),
  pricing: z.object({ buyYesPriceUsd: z.number().nullable().optional(), sellYesPriceUsd: z.number().nullable().optional() }).optional(),
});
export type Market = { marketId: string; title: string; eventTitle: string | null; eventId?: string | null; category?: string | null; eventImageUrl?: string | null; resolutionDetails?: string | null; status: string; closeTime: number | null; probabilityBps: string | null; receivedAt: number; providerAt: null; valid: boolean; reason: string | null };
const searchAliases: Readonly<Record<string, string>> = { btc: 'bitcoin', eth: 'ethereum', sol: 'solana' };

export class JupiterCollector {
  readonly scheduler: JupiterScheduler;
  private readonly store: Store;
  private readonly markets = new Map<string, Market>();
  private readonly subscriptions = new Map<string, { priority: number; lastRequestedAt: number }>();
  private previousSubscriptions = new Map<string, { priority: number; lastRequestedAt: number }>();
  private readonly leases = new Map<string, number>();
  private readonly recordedAt = new Map<string, number>();
  private discovering = false;
  private lastDiscoveryAt = 0;
  private active = false;
  private stopped = false;
  private readonly now: () => number;
  constructor({ store, scheduler, now = Date.now }: { store: Store; scheduler: JupiterScheduler; now?: () => number }) {
    if (store.mode !== 'live') throw new Error('Live collectors require a live database');
    this.store = store; this.scheduler = scheduler; this.now = now;
    const persisted = z.object({ marketId: z.string(), title: z.string(), eventTitle: z.string().nullable().default(null), eventId: z.string().nullable().default(null), category: z.string().nullable().default(null), eventImageUrl: z.string().nullable().default(null), resolutionDetails: z.string().nullable().default(null), status: z.string(), closeTime: z.number().nullable().default(null), probabilityBps: z.string().nullable(), receivedAt: z.number(), providerAt: z.null(), valid: z.boolean(), reason: z.string().nullable() });
    for (const raw of store.db.prepare('SELECT metadata FROM markets').all()) {
      const row = z.object({ metadata: z.string() }).parse(raw);
      const market = persisted.parse(JSON.parse(row.metadata));
      this.markets.set(market.marketId, market);
      const observation = store.observations(market.marketId, 1).at(-1);
      if (observation) this.recordedAt.set(market.marketId, observation.receivedAt);
    }
  }
  snapshot(): Market[] {
    this.expireClosed(this.now());
    return [...this.markets.values()].map(market => ({ ...market, valid: isFresh({ source: 'jupiter', key: market.marketId, value: market.probabilityBps ?? '0', providerAt: market.providerAt, receivedAt: market.receivedAt, valid: market.valid }, this.now()) }));
  }
  watch(marketId: string, now = this.now()) {
    const market = this.markets.get(marketId);
    if (!market) return;
    this.leases.set(marketId, now + 60_000);
    this.subscribe(marketId, 1);
  }
  private record(market: Market) {
    const recordedAt = this.recordedAt.get(market.marketId) ?? -1;
    if (recordedAt > market.receivedAt || recordedAt === market.receivedAt && (market.valid || !this.store.observations(market.marketId, 1).at(-1)?.valid)) return;
    this.store.addObservation({ source: 'jupiter', key: market.marketId, value: market.probabilityBps ?? '0', providerAt: market.providerAt, receivedAt: market.receivedAt, valid: market.valid, ...(market.reason ? { reason: market.reason } : {}) });
    this.recordedAt.set(market.marketId, market.receivedAt);
  }
  async refreshQuotes(marketIds: string[]) {
    const ids = z.array(z.string().regex(/^[A-Za-z0-9_-]{1,150}$/)).min(1).max(4).refine(items => new Set(items).size === items.length).parse(marketIds);
    if (ids.some(id => !this.markets.has(id))) throw new Error('Discover each prediction market before refreshing it');
    for (const id of ids) this.watch(id);
    const results = await Promise.all(ids.map(async id => {
      const result = await this.scheduler.request({ path: `/markets/${encodeURIComponent(id)}`, ttl: 5000, priority: 1 });
      if (!this.stopped) {
        if (result.ok) this.acceptMarket(result.body, result.receivedAt, { expectedMarketId: id });
        else this.invalidateMarket(id, this.now(), result.error);
      }
      return result;
    }));
    return { markets: this.snapshot().filter(market => ids.includes(market.marketId)), error: results.find(result => !result.ok)?.error ?? null };
  }
  expireClosed(now: number) {
    for (const market of this.markets.values()) if (market.closeTime !== null && market.closeTime * 1000 <= now && market.valid) this.invalidateMarket(market.marketId, now, 'Market close time has passed');
  }
  resetSubscriptions() {
    this.previousSubscriptions = new Map(this.subscriptions);
    this.subscriptions.clear();
    for (const [marketId, expiresAt] of this.leases) {
      if (expiresAt > this.now()) this.subscribe(marketId, 1);
      else this.leases.delete(marketId);
    }
  }
  subscribe(marketId: string, priority: number) {
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(marketId)) return;
    if (!this.subscriptions.has(marketId) && this.subscriptions.size >= 100) {
      const lowest = [...this.subscriptions.entries()].sort((a, b) => a[1].priority - b[1].priority)[0];
      if (!lowest || lowest[1].priority >= priority) return;
      this.subscriptions.delete(lowest[0]);
    }
    const existing = this.subscriptions.get(marketId);
    this.subscriptions.set(marketId, { priority: Math.max(priority, existing?.priority ?? 0), lastRequestedAt: existing?.lastRequestedAt ?? this.previousSubscriptions.get(marketId)?.lastRequestedAt ?? 0 });
    const market = this.markets.get(marketId);
    if (market) this.record(market);
  }
  async discover(query?: string) {
    const priority = query ? 2 : 0;
    const path = query ? `/events/search?query=${encodeURIComponent(query)}&limit=12` : '/events?filter=trending&includeMarkets=true&start=0&end=12';
    const result = await this.scheduler.request({ path, ttl: query ? 60_000 : 10_000, priority });
    if (this.stopped) return { markets: [], error: 'Collector stopped' };
    const accepted = result.ok ? this.acceptEvents(result.body, result.receivedAt, query) : null;
    const discoveredIds = new Set(accepted ?? []);
    let detailError: string | null = null;
    if (accepted !== null && query && result.ok) {
      const payload = z.object({ data: z.array(z.object({ eventId: z.string().regex(/^[A-Za-z0-9_-]+$/), markets: z.array(z.unknown()).optional() })) }).safeParse(result.body);
      if (payload.success) {
        // Search omits markets. Limit detail fan-out to protect the shared budget.
        const details = await Promise.all(payload.data.data.filter(event => !event.markets?.length).slice(0, 3).map(event => this.scheduler.request({ path: `/events/${event.eventId}`, ttl: 60_000, priority })));
        if (!this.stopped) for (const detail of details) {
          if (!detail.ok || !z.object({ markets: z.array(z.unknown()) }).safeParse(detail.body).success) {
            detailError = 'Some search results are unavailable. Try again shortly.';
            continue;
          }
          for (const id of this.acceptEvents({ data: [detail.body] }, detail.receivedAt, query) ?? []) discoveredIds.add(id);
        }
      }
    }
    return { markets: query ? this.snapshot().filter(market => discoveredIds.has(market.marketId)) : this.snapshot(), error: accepted !== null ? detailError : result.ok ? 'Jupiter discovery returned an unsupported response' : result.error };
  }
  async discoverEvent(eventId: string) {
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(eventId)) throw new Error('Invalid event identity');
    const result = await this.scheduler.request({path:`/events/${eventId}`,ttl:5000,priority:2});
    const accepted = result.ok && !this.stopped ? this.acceptEvent(result.body, result.receivedAt, eventId) : null;
    return { markets: this.snapshot(), error: result.ok ? accepted === null ? 'Jupiter returned an invalid event response' : null : result.error };
  }
  private acceptEvents(body: unknown, receivedAt: number, query?: string) {
    const payload = z.union([z.object({ data: z.array(z.unknown()) }), z.array(z.unknown())]).safeParse(body);
    if (!payload.success) return null;
    const events = Array.isArray(payload.data) ? payload.data : payload.data.data;
    const terms = query?.normalize('NFKC').toLocaleLowerCase('en-US').match(/[\p{L}\p{N}]+/gu) ?? [];
    const acceptedIds: string[] = [];
    for (const raw of events) {
      const event = z.object({ eventId: z.unknown().optional(), category: z.unknown().optional(), metadata: z.unknown().optional(), markets: z.array(z.unknown()).optional() }).safeParse(raw);
      if (!event.success) continue;
      const metadata = z.object({ title: z.string().trim().min(1).max(1000), imageUrl: z.unknown().optional() }).safeParse(event.data.metadata);
      const eventId = z.string().regex(/^[A-Za-z0-9_-]{1,150}$/).safeParse(event.data.eventId);
      const category = z.string().trim().min(1).max(80).safeParse(event.data.category);
      for (const market of event.data.markets ?? []) {
        if (query) {
          const title = z.object({ title: z.string() }).safeParse(market);
          const text = `${metadata.success ? metadata.data.title : ''} ${title.success ? title.data.title : ''}`.normalize('NFKC').toLocaleLowerCase('en-US');
          // Jupiter can return unrelated fallback events for a query with no matches.
          if (!terms.length || !terms.every(term => text.includes(term) || Boolean(searchAliases[term] && text.includes(searchAliases[term])))) continue;
        }
        const id = this.acceptMarket(market, receivedAt, { ...(metadata.success ? { eventTitle: metadata.data.title } : {}), ...(eventId.success ? { eventId: eventId.data } : {}), ...(category.success ? { category: category.data } : {}), ...(metadata.success && publicImageUrl(metadata.data.imageUrl) ? { eventImageUrl: publicImageUrl(metadata.data.imageUrl) } : {}) });
        if (id) acceptedIds.push(id);
      }
    }
    return acceptedIds;
  }
  private acceptEvent(body: unknown, receivedAt: number, eventId: string) {
    const event = z.object({ eventId: z.literal(eventId), markets: z.array(z.unknown()) }).safeParse(body);
    return event.success ? this.acceptEvents({ data: [body] }, receivedAt) : null;
  }
  private acceptMarket(raw: unknown, receivedAt: number, context: { expectedMarketId?: string; eventTitle?: string; eventId?: string; category?: string; eventImageUrl?: string | null } = {}) {
    if (this.stopped) return null;
    const parsed = marketSchema.safeParse(raw);
    if (!parsed.success || context.expectedMarketId && parsed.data.marketId !== context.expectedMarketId) {
      if (context.expectedMarketId) this.invalidateMarket(context.expectedMarketId, receivedAt, 'Jupiter returned an invalid market response');
      return null;
    }
    const market = parsed.data;
    const previous = this.markets.get(market.marketId);
    if (previous && receivedAt < previous.receivedAt) {
      if ((!previous.eventTitle && context.eventTitle) || (!previous.eventId && context.eventId) || (!previous.category && context.category) || (!previous.eventImageUrl && context.eventImageUrl)) {
        const enriched = { ...previous, eventTitle: previous.eventTitle ?? context.eventTitle ?? null, eventId: previous.eventId ?? context.eventId ?? null, category: previous.category ?? context.category ?? null, eventImageUrl: previous.eventImageUrl ?? context.eventImageUrl ?? null };
        this.markets.set(market.marketId, enriched);
        this.store.db.prepare('UPDATE markets SET metadata=? WHERE market_id=?').run(JSON.stringify(enriched), market.marketId);
      }
      return market.marketId;
    }
    const closedByTime = market.closeTime !== undefined && market.closeTime !== null && market.closeTime * 1000 <= receivedAt;
    const result = normalizePrediction({
      bidMicroUsd: market.pricing?.sellYesPriceUsd ?? -1, askMicroUsd: market.pricing?.buyYesPriceUsd ?? -1,
      status: closedByTime ? 'closed' : market.status,
      resolved: market.result !== null && market.result !== undefined || market.resolveAt !== null && market.resolveAt !== undefined,
      providerAt: null, receivedAt, now: this.now(),
    });
    const quote: Market = { marketId: market.marketId, title: market.title, eventTitle: context.eventTitle ?? this.markets.get(market.marketId)?.eventTitle ?? null, eventId: context.eventId ?? this.markets.get(market.marketId)?.eventId ?? null, category: context.category ?? this.markets.get(market.marketId)?.category ?? null, eventImageUrl: context.eventImageUrl ?? previous?.eventImageUrl ?? null, resolutionDetails: market.rulesPrimary ?? previous?.resolutionDetails ?? null, status: market.status, closeTime: market.closeTime ?? null, probabilityBps: result.valid ? result.value : null, providerAt: null, receivedAt, valid: result.valid, reason: result.valid ? null : result.reason };
    this.markets.set(market.marketId, quote);
    this.store.db.prepare('INSERT INTO markets(market_id,metadata,received_at) VALUES (?,?,?) ON CONFLICT(market_id) DO UPDATE SET metadata=excluded.metadata,received_at=excluded.received_at').run(market.marketId, JSON.stringify(quote), receivedAt);
    if (!quote.valid && (previous?.valid !== false || previous.reason !== quote.reason) || !previous || (this.subscriptions.get(market.marketId)?.priority ?? 0) > 0 || receivedAt - (this.recordedAt.get(market.marketId) ?? 0) >= 60_000) this.record(quote);
    return market.marketId;
  }
  private invalidateMarket(marketId: string, receivedAt: number, reason: string) {
    if (this.stopped) return;
    const previous = this.markets.get(marketId);
    if (previous && receivedAt < previous.receivedAt) return;
    if (previous) {
      const invalid = { ...previous, receivedAt, probabilityBps: null, valid: false, reason };
      this.markets.set(marketId, invalid);
      this.record(invalid);
    }
  }
  async tick(now = Date.now()) {
    if (this.active || this.stopped) return;
    this.expireClosed(now);
    this.active = true;
    try {
      // Two background event groups stay below wallet views and armed/open theses.
      for (const item of bitcoinExample.constituents) { const market = this.markets.get(item.marketId); if (market && now - market.receivedAt >= 15000) this.subscribe(item.marketId, 0); }
      const macro = [...this.markets.values()].find(market => market.status === 'open' && market.closeTime !== null && market.closeTime * 1000 > now && /Fed (Decision|rate)|interest rate/i.test(market.eventTitle ?? ''));
      if (macro && now - macro.receivedAt >= 15000) this.subscribe(macro.marketId, 0);
      if (!this.discovering && now - this.lastDiscoveryAt >= 10_000) {
        this.discovering = true; this.lastDiscoveryAt = now;
        void this.discover().catch(() => { this.scheduler.state.error = 'Jupiter discovery could not be stored'; }).finally(() => { this.discovering = false; });
      }
      const groups = new Map<string, { eventId: string | null; ids: string[]; priority: number; lastRequestedAt: number }>();
      for (const [marketId, subscription] of this.subscriptions) {
        const market = this.markets.get(marketId);
        if (market && (market.status !== 'open' || market.closeTime !== null && market.closeTime * 1000 <= now)) continue;
        if (now - subscription.lastRequestedAt < 5000) continue;
        const eventId = market?.eventId ?? null;
        const path = eventId ? `/events/${eventId}` : `/markets/${marketId}`;
        const group = groups.get(path);
        if (group) { group.ids.push(marketId); group.priority = Math.max(group.priority, subscription.priority); group.lastRequestedAt = Math.min(group.lastRequestedAt, subscription.lastRequestedAt); }
        else groups.set(path, { eventId, ids: [marketId], ...subscription });
      }
      for (const [path, group] of [...groups].sort((a, b) => b[1].priority - a[1].priority || a[1].lastRequestedAt - b[1].lastRequestedAt).slice(0, 5)) {
        for (const id of group.ids) { const subscription = this.subscriptions.get(id); if (subscription) subscription.lastRequestedAt = now; }
        void this.scheduler.request({ path, ttl: 5000, priority: group.priority }).then(result => {
          if (!result.ok) { for (const id of group.ids) this.invalidateMarket(id, this.now(), result.error); return; }
          if (!group.eventId) { const id = group.ids[0]; if (id) this.acceptMarket(result.body, result.receivedAt, { expectedMarketId: id }); return; }
          const accepted = new Set(this.acceptEvent(result.body, result.receivedAt, group.eventId) ?? []);
          for (const id of group.ids) if (!accepted.has(id)) this.invalidateMarket(id, result.receivedAt, 'Jupiter returned an invalid or incomplete event response');
        }).catch(() => { this.scheduler.state.error = 'Jupiter observation could not be stored'; });
      }
    } finally { this.active = false; }
  }
  stop() { this.stopped = true; this.scheduler.stop(); }
}
