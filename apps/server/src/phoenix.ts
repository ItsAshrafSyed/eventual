import { setTimeout as delay } from 'node:timers/promises';
import { createPhoenixClient } from '@ellipsis-labs/rise';
import type { MarketStatsV2Update, PhoenixClient } from '@ellipsis-labs/rise';
import { z } from 'zod';
import { freshnessMs, isFresh } from '../../../packages/core/src/index.ts';
import type { Store } from './store.ts';
import type { Observation } from '../../../packages/core/src/index.ts';
import { fetchPhoenixTraderState, projectPhoenixTraderState } from './phoenix-trader-state.ts';

const metadataSchema = z.object({ symbol: z.string(), name: z.string(), marketStatus: z.string(), assetId: z.number(), marketPubkey: z.string(), tickSize: z.number(), baseLotsDecimals: z.number(), isolatedOnly: z.boolean(), maxLeverage: z.number(), metadataReceivedAt: z.number(), category: z.string().nullable().optional(), imageUrl: z.url().nullable().optional() }).strict();
export type PhoenixMarket = z.infer<typeof metadataSchema>;

// SDK mark prices arrive as numbers. Convert their decimal representation without multiplying floats.
export function decimalPriceToMicros(price: number): string | null {
  if (!Number.isFinite(price) || price <= 0) return null;
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(price));
  if (!match?.[1]) return null;
  const fraction = match[2] ?? '';
  const shift = 6 + Number(match[3] ?? 0) - fraction.length;
  const digits = BigInt(match[1] + fraction);
  if (Math.abs(shift) > 100) return null;
  const micros = shift >= 0 ? digits * 10n ** BigInt(shift) : digits / 10n ** BigInt(-shift);
  return micros > 0n && micros.toString().length <= 40 ? micros.toString() : null;
}

// A repeated aggregate heartbeat is not a new mark observation. Warm up until an actual mark slot advances.
export class PhoenixMarkTracker {
  private batchSlot = -1n;
  private batchIndex = -1;
  private lastReceivedAt = 0;
  private readonly slots = new Map<string, bigint>();
  accept(update: MarketStatsV2Update, receivedAt: number): Observation[] {
    if (update.slot === undefined || update.slot < this.batchSlot || update.slot === this.batchSlot && (update.slotIndex ?? 0) <= this.batchIndex) return [];
    if (receivedAt - this.lastReceivedAt > freshnessMs.phoenix) this.slots.clear();
    this.lastReceivedAt = receivedAt;
    this.batchSlot = update.slot; this.batchIndex = update.slotIndex ?? 0;
    const observations: Observation[] = [];
    for (const { symbol, stats } of update.stats) {
      const slot = stats.markPriceSlot;
      if (slot === undefined || slot > update.slot || slot < 0n) continue;
      const previous = this.slots.get(symbol);
      if (previous !== undefined && slot <= previous) continue;
      this.slots.set(symbol, slot);
      if (previous === undefined) continue;
      const providerAt = Number(stats.timestamp);
      const value = decimalPriceToMicros(stats.markPrice);
      const observation: Observation = { source: 'phoenix', key: symbol, value: value ?? '0', providerAt: Number.isSafeInteger(providerAt) ? providerAt : null, receivedAt, valid: value !== null && Number.isSafeInteger(providerAt) };
      if (!isFresh(observation, receivedAt)) observations.push({ ...observation, valid: false, reason: 'Phoenix mark price or provider timestamp is invalid or stale' });
      else observations.push(observation);
    }
    return observations;
  }
}

export class PhoenixCollector {
  readonly state: { status: 'connecting' | 'connected' | 'recovering' | 'error' | 'stopped'; lastSuccessAt: number | null; metadataReceivedAt: number | null; error: string | null } = { status: 'connecting', lastSuccessAt: null, metadataReceivedAt: null, error: null };
  private readonly client: PhoenixClient;
  private readonly markets = new Map<string, PhoenixMarket>();
  private readonly quotes = new Map<string, Observation>();
  private readonly previewUntil = new Map<string, number>();
  private readonly desired = new Set<string>(['SOL', 'BTC', 'ETH']);
  private readonly stopSignal = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private started = false;
  private readonly store: Store;
  async readTraderState(input: { owner: string; pdaIndex: number; subaccountIndex: number }) {
    const response = await fetchPhoenixTraderState(this.client.api, input.owner, input.pdaIndex);
    return projectPhoenixTraderState({ ...input, response, receivedAt: Date.now() });
  }
  constructor(store: Store, apiUrl = 'https://perp-api.phoenix.trade') {
    if (store.mode !== 'live') throw new Error('Live collectors require a live database');
    this.store = store;
    const parsed = new URL(apiUrl);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('Phoenix API must use an HTTPS URL without credentials');
    this.client = createPhoenixClient({ apiUrl, auth: false, timeout: 12000, rateLimitRetry: false, exchangeMetadata: { stream: false, rpc: { enabled: false } } });
    for (const raw of store.db.prepare('SELECT metadata FROM phoenix_markets').all()) {
      const row = z.object({ metadata: z.string() }).parse(raw);
      const metadata = metadataSchema.parse(JSON.parse(row.metadata));
      this.markets.set(metadata.symbol, metadata);
    }
  }
  snapshot(now = Date.now()) {
    return [...this.markets.values()].map(market => {
      const observation = this.quotes.get(market.symbol) ?? this.store.observations(market.symbol, 1).at(-1);
      const fresh = market.marketStatus === 'active' && observation?.source === 'phoenix' && isFresh(observation, now);
      return { ...market, markPriceUsdMicros: observation?.valid ? observation.value : null, receivedAt: observation?.receivedAt ?? null, providerAt: observation?.providerAt ?? null, valid: Boolean(fresh), reason: fresh ? null : observation?.reason ?? 'Mark price is missing or stale' };
    });
  }
  watch(symbol: string, now = Date.now()) {
    if (!this.markets.has(symbol)) return;
    this.previewUntil.set(symbol, now + 60_000);
    const observation = this.quotes.get(symbol);
    const persisted = this.store.observations(symbol, 1).at(-1);
    if (observation && (!persisted || observation.receivedAt > persisted.receivedAt)) this.store.addObservation(observation);
  }
  setSubscriptions(subscriptions: ReadonlyMap<string, number>) {
    this.desired.clear();
    for (const symbol of ['SOL', 'BTC', 'ETH', ...subscriptions.keys()]) this.desired.add(symbol);
  }
  async start() {
    if (this.started) return;
    this.started = true;
    await this.refreshMetadata();
    void this.runMarkStream(this.stopSignal.signal);
  }
  private async refreshMetadata() {
    if (this.stopSignal.signal.aborted) return;
    try {
      const markets = await this.client.api.exchange().getMarkets();
      if (this.stopSignal.signal.aborted) return;
      const receivedAt = Date.now();
      this.store.transaction(() => {
        for (const market of markets) {
          const compact = metadataSchema.parse({ symbol: market.symbol, name: market.metadata?.name ?? market.displayName ?? market.symbol, marketStatus: market.marketStatus, assetId: market.assetId, marketPubkey: market.marketPubkey, tickSize: market.tickSize, baseLotsDecimals: market.baseLotsDecimals, isolatedOnly: market.isolatedOnly, maxLeverage: Math.max(1, ...market.leverageTiers.map(tier => tier.maxLeverage)), metadataReceivedAt: receivedAt, category: market.metadata?.assetClass ?? null, imageUrl: market.metadata?.logoUri ?? null });
          this.markets.set(compact.symbol, compact);
          this.store.db.prepare('INSERT INTO phoenix_markets(symbol,metadata,received_at) VALUES (?,?,?) ON CONFLICT(symbol) DO UPDATE SET metadata=excluded.metadata,received_at=excluded.received_at').run(compact.symbol, JSON.stringify(compact), receivedAt);
        }
      });
      this.state.metadataReceivedAt = receivedAt;
    } catch {
      this.state.status = 'error'; this.state.error = 'Phoenix metadata is unavailable';
    }
    if (!this.stopSignal.signal.aborted) { this.timer = setTimeout(() => { void this.refreshMetadata(); }, 60000); this.timer.unref(); }
  }
  private async runMarkStream(signal: AbortSignal) {
    const port = this.client.streams?.marketStatsV2.bind(this.client.streams);
    if (!port) { this.state.status = 'error'; this.state.error = 'Phoenix aggregate mark stream is unavailable'; return; }
    while (!signal.aborted) {
      const tracker = new PhoenixMarkTracker();
      try {
        for await (const update of port(undefined, signal)) {
          if (signal.aborted) return;
          const receivedAt = Date.now();
          this.store.transaction(() => {
            for (const observation of tracker.accept(update, receivedAt)) {
              if (this.markets.get(observation.key)?.marketStatus !== 'active') continue;
              this.quotes.set(observation.key, observation);
              if (this.desired.has(observation.key) || (this.previewUntil.get(observation.key) ?? 0) >= receivedAt) this.store.addObservation(observation);
            }
          });
          this.state.status = 'connected'; this.state.lastSuccessAt = receivedAt; this.state.error = null;
        }
      } catch {
        if (signal.aborted) return;
      }
      if (!signal.aborted) {
        this.state.status = 'recovering'; this.state.error = 'Phoenix mark stream disconnected';
        this.store.transaction(() => {
          for (const symbol of this.markets.keys()) {
            const observation: Observation = { source: 'phoenix', key: symbol, value: '0', providerAt: null, receivedAt: Date.now(), valid: false, reason: 'Phoenix mark stream disconnected' };
            this.quotes.set(symbol, observation);
            if (this.desired.has(symbol) || (this.previewUntil.get(symbol) ?? 0) >= observation.receivedAt) this.store.addObservation(observation);
          }
        });
        try { await delay(2000, undefined, { signal }); } catch { return; }
      }
    }
  }
  stop() {
    this.stopSignal.abort(); if (this.timer) clearTimeout(this.timer);
    this.client.dispose(); this.state.status = 'stopped';
  }
}
