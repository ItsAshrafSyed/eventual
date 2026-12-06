import { setTimeout as delay } from 'node:timers/promises';
import { createPhoenixClient } from '@ellipsis-labs/rise';
import type { PhoenixClient } from '@ellipsis-labs/rise';
import { z } from 'zod';
import { isFresh } from '../../../packages/core/src/index.ts';
import type { Store } from './store.ts';
import { fetchPhoenixTraderState, projectPhoenixTraderState } from './phoenix-trader-state.ts';

const metadataSchema = z.object({ symbol: z.string(), name: z.string(), marketStatus: z.string(), assetId: z.number(), marketPubkey: z.string(), tickSize: z.number(), baseLotsDecimals: z.number(), isolatedOnly: z.boolean(), maxLeverage: z.number(), metadataReceivedAt: z.number() }).strict();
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

export class PhoenixCollector {
  readonly state: { status: 'connecting' | 'connected' | 'recovering' | 'error' | 'stopped'; lastSuccessAt: number | null; metadataReceivedAt: number | null; error: string | null } = { status: 'connecting', lastSuccessAt: null, metadataReceivedAt: null, error: null };
  private readonly client: PhoenixClient;
  private readonly markets = new Map<string, PhoenixMarket>();
  private readonly desired = new Set<string>(['SOL', 'BTC', 'ETH']);
  private readonly streams = new Map<string, AbortController>();
  private readonly positions = new Map<string, { slot: bigint; slotIndex: number }>();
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
      const observation = this.store.observations(market.symbol, 1).at(-1);
      const fresh = observation?.source === 'phoenix' && isFresh(observation, now);
      return { ...market, markPriceUsdMicros: observation?.valid ? observation.value : null, receivedAt: observation?.receivedAt ?? null, providerAt: observation?.providerAt ?? null, valid: Boolean(fresh), reason: fresh ? null : observation?.reason ?? 'Mark price is missing or stale' };
    });
  }
  setSubscriptions(subscriptions: ReadonlyMap<string, number>) {
    const requested = new Map([['SOL', 0], ['BTC', 0], ['ETH', 0]]);
    for (const [symbol, priority] of subscriptions) if (/^[A-Za-z0-9._-]{1,30}$/.test(symbol)) requested.set(symbol, priority);
    this.desired.clear();
    for (const [symbol] of [...requested].sort((a, b) => b[1] - a[1]).slice(0, 32)) this.desired.add(symbol);
    for (const [symbol, controller] of this.streams) if (!this.desired.has(symbol)) { controller.abort(); this.streams.delete(symbol); }
    if (this.started) this.ensureStreams();
  }
  async start() {
    if (this.started) return;
    this.started = true;
    await this.refreshMetadata();
  }
  private async refreshMetadata() {
    if (this.stopSignal.signal.aborted) return;
    try {
      const markets = await this.client.api.exchange().getMarkets();
      if (this.stopSignal.signal.aborted) return;
      const receivedAt = Date.now();
      this.store.transaction(() => {
        for (const market of markets) {
          const compact = metadataSchema.parse({ symbol: market.symbol, name: market.metadata?.name ?? market.displayName ?? market.symbol, marketStatus: market.marketStatus, assetId: market.assetId, marketPubkey: market.marketPubkey, tickSize: market.tickSize, baseLotsDecimals: market.baseLotsDecimals, isolatedOnly: market.isolatedOnly, maxLeverage: Math.max(1, ...market.leverageTiers.map(tier => tier.maxLeverage)), metadataReceivedAt: receivedAt });
          this.markets.set(compact.symbol, compact);
          this.store.db.prepare('INSERT INTO phoenix_markets(symbol,metadata,received_at) VALUES (?,?,?) ON CONFLICT(symbol) DO UPDATE SET metadata=excluded.metadata,received_at=excluded.received_at').run(compact.symbol, JSON.stringify(compact), receivedAt);
        }
      });
      this.state.metadataReceivedAt = receivedAt;
      this.ensureStreams();
    } catch {
      this.state.status = 'error'; this.state.error = 'Phoenix metadata is unavailable';
    }
    if (!this.stopSignal.signal.aborted) { this.timer = setTimeout(() => { void this.refreshMetadata(); }, 60000); this.timer.unref(); }
  }
  private ensureStreams() {
    for (const symbol of this.desired) {
      if (this.streams.has(symbol) || !this.markets.has(symbol) || this.stopSignal.signal.aborted) continue;
      const controller = new AbortController(); this.streams.set(symbol, controller);
      void this.runMarkStream(symbol, controller.signal);
    }
  }
  private async runMarkStream(symbol: string, signal: AbortSignal) {
    const port = this.client.streams?.markPrice.bind(this.client.streams);
    if (!port) { this.state.status = 'error'; this.state.error = 'Phoenix mark stream is unavailable'; return; }
    while (!signal.aborted) {
      try {
        for await (const update of port(symbol, signal)) {
          if (signal.aborted) return;
          const previous = this.positions.get(symbol);
          if (previous && (update.slot < previous.slot || update.slot === previous.slot && update.slotIndex <= previous.slotIndex)) continue;
          this.positions.set(symbol, { slot: update.slot, slotIndex: update.slotIndex });
          const receivedAt = Date.now();
          const value = update.symbol === symbol ? decimalPriceToMicros(update.markPrice) : null;
          this.store.addObservation({ source: 'phoenix', key: symbol, value: value ?? '0', providerAt: null, receivedAt, valid: value !== null, ...(value === null ? { reason: 'Invalid Phoenix mark price' } : {}) });
          this.state.status = 'connected'; this.state.lastSuccessAt = receivedAt; this.state.error = null;
        }
      } catch {
        if (signal.aborted) return;
      }
      if (!signal.aborted) {
        this.state.status = 'recovering'; this.state.error = 'Phoenix mark stream disconnected';
        this.store.addObservation({ source: 'phoenix', key: symbol, value: '0', providerAt: null, receivedAt: Date.now(), valid: false, reason: 'Phoenix mark stream disconnected' });
        try { await delay(2000, undefined, { signal }); } catch { return; }
      }
    }
  }
  stop() {
    this.stopSignal.abort(); if (this.timer) clearTimeout(this.timer);
    for (const controller of this.streams.values()) controller.abort();
    this.client.dispose(); this.state.status = 'stopped';
  }
}
