import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoinGeckoClient, CoinGeckoCollector, coinGeckoMappings, fixedDecimal, matchingCoinGeckoMapping } from './coingecko.ts';
import { coingeckoSignalKey, evaluateGroup } from '../../../packages/core/src/index.ts';
import { Store } from './store.ts';
import { createApp } from './app.ts';
import { hash, policyAuthorization } from './security.ts';
import { conditionHistory, selectRule } from './execution-rules.ts';
const now = 1_800_000_000_000, hour = 3600000;
const bitcoin = coinGeckoMappings.find(item => item.asset === 'coin.bitcoin');
if (!bitcoin) throw new Error('Bitcoin fixture mapping is missing');
const identity = { symbol: bitcoin.symbol, name: bitcoin.phoenixName, assetId: bitcoin.assetId, marketPubkey: bitcoin.marketPubkey };
function market(price = 100) { return { id: 'bitcoin', name: 'Bitcoin', symbol: 'btc', image: 'https://coin-images.coingecko.com/coins/images/1/large/bitcoin.png', current_price: price, market_cap: 2000000, total_volume: 100000, price_change_percentage_24h: -1, price_change_percentage_7d_in_currency: 5, last_updated: new Date(now - 1000).toISOString(), sparkline_in_7d: { price: [90, 95, 100] } }; }
const history = { prices: Array.from({ length: 50 }, (_, i) => [now - 1800000 - (49 - i) * hour, 100 + i]), market_caps: Array.from({ length: 50 }, (_, i) => [now - 1800000 - (49 - i) * hour, 1000000 + i * 1000]), total_volumes: Array.from({ length: 50 }, (_, i) => [now - 1800000 - (49 - i) * hour, 1000 + i * 10]) };
const resources: { stop?: () => void; close?: () => void }[] = [];
afterEach(() => { for (const item of resources.splice(0)) { item.stop?.(); item.close?.(); } vi.useRealTimers(); });
function setup(fetcher: typeof fetch) {
  const store = new Store({ path: ':memory:' }), client = new CoinGeckoClient({ apiKey: 'test-only', intervalMs: 250, fetcher, now: () => now });
  const collector = new CoinGeckoCollector({ store, client, now: () => now });
  collector.setMarkets([identity]); resources.push(client, store); return { store, client, collector };
}
describe('shared CoinGecko data boundary', () => {
  it('converts decimal notation with integer precision and never emits non-finite amounts', () => {
    expect(fixedDecimal('0.0000009')).toBe('0');
    expect(fixedDecimal('1.2e4')).toBe('12000000000');
    expect(fixedDecimal('-1.234', 2)).toBe('-123');
    expect(fixedDecimal(Infinity)).toBeNull();
    expect(fixedDecimal('not-a-number')).toBeNull();
    expect(fixedDecimal('15656154059.43391479421250963064876926979267919136325208132907626875055088516423897134675676589511185402714115348910257493129150644')).toBe('15656154059433914');
    expect(fixedDecimal('1e101')).toBeNull();
  });
  it('matches verified native market identity, never ticker alone', () => {
    expect(matchingCoinGeckoMapping(identity)?.asset).toBe('coin.bitcoin');
    expect(matchingCoinGeckoMapping({ ...identity, assetId: 999 })).toBeUndefined();
    expect(matchingCoinGeckoMapping({ ...identity, marketPubkey: 'wrong' })).toBeUndefined();
    expect(matchingCoinGeckoMapping({ ...identity, name: 'Different Bitcoin' })).toBeUndefined();
    expect(coinGeckoMappings.find(item => item.symbol === 'kSHIB')?.unitMultiplier).toBe(1000);
  });
  it('deduplicates concurrent requests, shares cache and keeps credentials in headers', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify([market()])));
    const { client } = setup(fetcher);
    const [a, b] = await Promise.all([client.request('/coins/markets?vs_currency=usd&ids=bitcoin'), client.request('/coins/markets?vs_currency=usd&ids=bitcoin')]);
    expect(a).toEqual(b); expect(fetcher).toHaveBeenCalledTimes(1);
    await client.request('/coins/markets?vs_currency=usd&ids=bitcoin'); expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]?.[0])).not.toContain('test-only');
    expect(fetcher.mock.calls[0]?.[1]?.headers).toEqual({ 'x-cg-pro-api-key': 'test-only' });
    expect(() => client.request('https://evil.test')).toThrow('Unsupported read-only');
  });
  it('honors Retry-After for the whole shared scheduler without uncontrolled retries', async () => {
    const clock = now;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'retry-after': '30' } })).mockResolvedValueOnce(new Response('[]'));
    const client = new CoinGeckoClient({ apiKey: 'test-only', intervalMs: 250, fetcher, now: () => clock }); resources.push(client);
    expect((await client.request('/derivatives')).ok).toBe(false);
    expect(client.state.nextRequestAt).toBe(now + 30000);
    const second = client.request('/coins/markets?vs_currency=usd&ids=bitcoin');
    await Promise.resolve(); expect(fetcher).toHaveBeenCalledTimes(1);
    client.stop(); expect((await second).ok).toBe(false); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('does not fall back to public APIs without a configured key', async () => {
    const fetcher = vi.fn<typeof fetch>(); const client = new CoinGeckoClient({ fetcher }); resources.push(client);
    expect((await client.request('/derivatives')).ok).toBe(false); expect(fetcher).not.toHaveBeenCalled();
  });
  it('accepts real fields, checks CoinGecko identity and exposes stale references as unavailable', async () => {
    const { collector } = setup(vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify([market()]))));
    await collector.refreshMarkets(); const result = collector.snapshot();
    expect(result.markets[0]).toMatchObject({ asset: 'coin.bitcoin', priceUsdMicros: '100000000', change24hBps: '-100', change7dBps: '500', valid: true, providerAt: now - 1000 });
    const bad = setup(vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify([{ ...market(), name: 'A fake Bitcoin' }]))));
    await bad.collector.refreshMarkets(); expect(bad.collector.snapshot().markets).toHaveLength(0);
    const stale = setup(vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify([{ ...market(), last_updated: new Date(now - 300001).toISOString() }]))));
    await stale.collector.refreshMarkets(); expect(stale.collector.snapshot().markets[0]?.valid).toBe(false);
  });
  it('derives and persists signed observations and real historical provenance into existing rule evaluation', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => new Response(JSON.stringify(String(url).includes('/market_chart/') ? history : [market()])));
    const { collector, store, client } = setup(fetcher); await collector.refreshMarkets();
    client.state.nextRequestAt = 0;
    const key = coingeckoSignalKey({ metric: 'volume_change', asset: 'coin.bitcoin', window: '24h' });
    const a = await collector.signal(key); expect(a?.valid).toBe(true); expect(a?.providerAt).toBe(now - 1000);
    expect(store.db.prepare("SELECT detail FROM audit WHERE kind='MARKET_SIGNAL_OBSERVED'").get()?.detail).toContain('historyEndAt');
    const group = { operator: 'AND' as const, conditions: [{ kind: 'coingecko' as const, key, measure: 'level' as const, operator: 'gte' as const, threshold: '0' }] };
    const thesis = store.saveThesis({ owner: 'fixture-owner', definition: { name: 'Volume rule', market: 'SOL', direction: 'long', collateralUsdMicros: '1000000', notionalUsdMicros: '1000000', leverageBps: 10000, indexVersions: [], entry: group, exit: group }, now });
    const before = hash(JSON.stringify(thesis.definition));
    const observations = conditionHistory(store, thesis, now);
    expect(evaluateGroup({ group, history: observations, now }).truth).toBe('true');
    expect(store.observations(key)).toHaveLength(1);
    await collector.signal(key); expect(store.observations(key)).toHaveLength(1);
    expect(hash(JSON.stringify(store.listTheses('fixture-owner')[0]?.definition))).toBe(before);
    store.db.prepare("UPDATE theses SET state='ARMED' WHERE id=?").run(thesis.id);
    expect(selectRule(store, { ...thesis, state: 'ARMED' }, 1, now)?.action).toBe('entry');
    expect(selectRule(store, { ...thesis, state: 'POSITION_OPEN', entryFilled: true, actualPositionLots: '1' }, 1, now)?.action).toBe('exit');
    expect(collector.watch(key)).toBe(true);
    expect(collector.watch('cg:v1:volume_change:coin.unmapped:24h')).toBe(false);
  });

  it('includes matching baseline coverage for both sides of relative performance', async () => {
    const ethereum = coinGeckoMappings.find(item => item.asset === 'coin.ethereum'); if (!ethereum) throw new Error('ETH mapping missing');
    const comparison = { ...history, prices: history.prices.map(([at, value]) => [at, 100 + ((value ?? 100) - 100) / 2]) };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => new Response(JSON.stringify(String(url).includes('/bitcoin/market_chart') ? history : String(url).includes('/ethereum/market_chart') ? comparison : [market(), { ...market(), id: 'ethereum', name: 'Ethereum', symbol: 'eth' }])));
    const { collector, client } = setup(fetcher);
    collector.setMarkets([identity, { symbol: ethereum.symbol, name: ethereum.phoenixName, assetId: ethereum.assetId, marketPubkey: ethereum.marketPubkey }]);
    await collector.refreshMarkets(); client.state.nextRequestAt = 0;
    const result = await collector.signal(coingeckoSignalKey({ metric: 'relative_performance', asset: 'coin.bitcoin', reference: 'coin.ethereum', window: '24h' }));
    expect(result).toMatchObject({ valid: true, value: '853' });
  });
  it('signs the exact metric, historical window and comparison asset', () => {
    const entry = { operator: 'AND' as const, conditions: [{ kind: 'coingecko' as const, key: coingeckoSignalKey({ metric: 'relative_performance', asset: 'coin.bitcoin', reference: 'coin.ethereum', window: '24h' }), measure: 'level' as const, operator: 'gte' as const, threshold: '100' }] };
    const thesis = { name: 'Reference comparison', market: 'SOL', direction: 'long' as const, collateralUsdMicros: '1000000', notionalUsdMicros: '1000000', leverageBps: 10000, indexVersions: [], entry, exit: entry };
    const document = { version: 1 as const, owner: 'fixture-owner', account: 'fixture-account', thesisId: 'fixture-thesis', policyVersion: 1, thesis, policy: { market: 'SOL', direction: 'long' as const, totalNotionalUsdMicros: '1000000', perOrderNotionalUsdMicros: '1000000', maxLeverageBps: 10000, marginUsdMicros: '1000000', slippageBps: 50, minEntryPriceUsdMicros: '1000000', maxEntryPriceUsdMicros: '100000000', expiresAt: now + 600000, minTradeIntervalMs: 60000, exitsAfterExpiry: true }, nonce: 'fixture-nonce-123456', expiresAt: now + 600000 };
    const original = policyAuthorization(document).hash;
    for (const replacement of ['cg:v1:relative_performance:coin.bitcoin:7d:coin.ethereum', 'cg:v1:relative_performance:coin.bitcoin:24h:coin.solana', 'cg:v1:volume_change:coin.bitcoin:24h']) {
      expect(policyAuthorization({ ...document, thesis: { ...thesis, entry: { ...entry, conditions: [{ kind: 'coingecko', key: replacement, measure: 'level', operator: 'gte', threshold: '100' }] } } }).hash).not.toBe(original);
    }
  });
  it('invalidates stored CoinGecko observations on restart until current inputs are verified', async () => {
    const { collector, store, client } = setup(vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify([market()]))));
    await collector.refreshMarkets();
    const key = 'cg:v1:volume_change:coin.bitcoin:24h';
    store.addObservation({ source: 'coingecko', key, value: '100', providerAt: now, receivedAt: now, valid: true });
    new CoinGeckoCollector({ store, client, now: () => now + 1 });
    expect(store.observations(key, 1).at(-1)).toMatchObject({ valid: false, reason: 'Refreshing CoinGecko observations after startup' });
  });

  it('invalidates known-missing and null-priced inputs before another signal calculation', async () => {
    let clock = now, body: unknown = [market()];
    const store = new Store({ path: ':memory:' });
    const client = new CoinGeckoClient({ apiKey: 'test-only', intervalMs: 250, fetcher: vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(body))), now: () => clock });
    const collector = new CoinGeckoCollector({ store, client, now: () => clock }); resources.push(store, client);
    collector.setMarkets([identity]); await collector.refreshMarkets();
    const key = 'cg:v1:volume_change:coin.bitcoin:24h';
    store.addObservation({ source: 'coingecko', key, value: '100', providerAt: now, receivedAt: now, valid: true });
    expect(collector.snapshot().markets[0]?.valid).toBe(true);
    clock += 60001; body = []; await collector.refreshMarkets();
    expect(collector.snapshot().markets[0]?.valid).toBe(false); expect(store.observations(key, 1).at(-1)?.valid).toBe(false);
    clock += 60001; body = [market()]; await collector.refreshMarkets();
    store.addObservation({ source: 'coingecko', key, value: '100', providerAt: clock, receivedAt: clock, valid: true });
    clock += 60001; body = [{ ...market(), current_price: null }]; await collector.refreshMarkets();
    expect(store.observations(key, 1).at(-1)?.valid).toBe(false);
  });
  it('shows sub-micro USD references as unavailable instead of a fresh zero price', async () => {
    const { collector } = setup(vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify([market(0.00000001)]))));
    await collector.refreshMarkets(); expect(collector.snapshot().markets[0]).toMatchObject({ priceUsdMicros: null, valid: false, reason: expect.stringContaining('precision') });
  });
  it('keeps live data out of simulation storage and leaves financial endpoints disabled in read-only preview', async () => {
    const simulation = new Store({ path: ':memory:', mode: 'simulation' }); resources.push(simulation);
    const client = new CoinGeckoClient(); resources.push(client);
    expect(() => new CoinGeckoCollector({ store: simulation, client })).toThrow('requires live storage');
    const { store, collector } = setup(vi.fn<typeof fetch>());
    const jupiter = { snapshot: () => [], discover: async () => ({ markets: [], error: null }), discoverEvent: async () => ({ markets: [], error: null }), expireClosed: () => {}, subscribe: () => {}, refreshQuotes: async () => ({ markets: [], error: null }), scheduler: { state: { status: 'idle' as const, nextRequestAt: 0, lastSuccessAt: null, error: null } } };
    const app = createApp({ store, coingecko: collector, collector: jupiter, origin: 'http://localhost:3001' });
    const response = await app.request('/api/status');
    expect(await response.json()).toMatchObject({ executionEnabled: false, ownerSubmissionEnabled: false, accountReservationConfigured: false });
    expect((await app.request('/api/coingecko/markets')).status).toBe(200);
    expect((await app.request('/api/coingecko/chart?asset=bad&timeframe=7d')).status).toBe(400);
  });
});
