import { describe, expect, it, vi } from 'vitest';
import { HistoricalPredictionClient, HistoricalProviderUnavailable, ResearchService, matchPredictionIdentity } from './research.ts';
import { createApp } from './app.ts';
import { Store } from './store.ts';
import { JupiterCollector, JupiterScheduler } from './jupiter.ts';
const token = '123456789', no = '987654321', condition = `0x${'1'.repeat(64)}`;
const jupiter = { provider: 'polymarket', marketId: 'POLY-42', eventId: 'POLY-9', title: 'YES outcome', conditionId: condition, clobTokenIds: [token, no], outcomes: ['Yes', 'No'], closeTime: 1800000000, rulesPrimary: 'Exact resolution rules.', status: 'open', openTime: 1700000000, resolveAt: null };
const gamma = { id: '42', conditionId: condition, clobTokenIds: JSON.stringify([token, no]), outcomes: '["Yes","No"]', description: jupiter.rulesPrimary, endDate: new Date(jupiter.closeTime * 1000).toISOString(), events: [{ id: '9' }] };
const parent = { id: '9', markets: [{ id: '42', conditionId: condition }] };
describe('historical provider integrity', () => {
  it('bounds shared historical prewarming and respects a longer provider cooldown', async () => {
    let now = 1790000000000;
    const service = new ResearchService({ request: async () => { throw new Error('not used'); } }, { chart: async () => { throw new Error('not used'); }, snapshot: () => ({ markets: [], derivatives: [], mappings: [{ symbol: 'BTC', asset: 'coin.bitcoin', name: 'Bitcoin', unitMultiplier: 1, kind: 'spot' as const }], tokenMappings: [], state: { status: 'connected', error: null, lastSuccessAt: now, nextRequestAt: now } }) }, () => [{ marketId: 'POLY-1339768', title: 'BTC', eventTitle: 'Bitcoin', status: 'open', closeTime: (now + 86400000) / 1000, probabilityBps: null, receivedAt: now, providerAt: null, valid: false, reason: null }], () => now);
    const warm = vi.spyOn(service, 'reactions').mockRejectedValue(new HistoricalProviderUnavailable('cooldown', now + 1200000));
    await Promise.all([service.prewarm(), service.prewarm()]); expect(warm).toHaveBeenCalledTimes(1);
    now += 600001; await service.prewarm(); expect(warm).toHaveBeenCalledTimes(1);
    now += 600000; await service.prewarm(); expect(warm).toHaveBeenCalledTimes(2);
    expect(warm.mock.calls[0]?.[0]).toMatchObject({ symbol: 'BTC', signal: { marketId: 'POLY-1339768' } });
  });
  it('serves still-valid historical cache during cooldown and rejects it after expiry', async () => {
    let now = 1790000000000, backoff = false, calls = 0;
    const service = new ResearchService({ request: async () => { throw new Error('not used'); } }, {
      chart: async () => { calls++; return { asset: 'coin.bitcoin', timeframe: '30d' as const, history: { prices: [[now - 3600000, '100000000'], [now, '110000000']] as [number, string][], marketCaps: [], volumes: [] }, candles: [], candleSource: 'unavailable' as const, volumeKind: 'rolling24h' as const, receivedAt: now, providerAt: now, valid: true, reason: null }; },
      snapshot: () => ({ markets: [], derivatives: [], mappings: [{ symbol: 'BTC', asset: 'coin.bitcoin', name: 'Bitcoin', unitMultiplier: 1, kind: 'spot' as const }], tokenMappings: [], state: { status: backoff ? 'backoff' as const : 'connected' as const, error: null, lastSuccessAt: now, nextRequestAt: now + 120000 } }),
    }, () => [], () => now);
    const original = await service.asset('BTC', 30); backoff = true; now += 1000;
    expect(await service.asset('BTC', 30)).toBe(original); expect(calls).toBe(1);
    now += 60000;
    await expect(service.asset('BTC', 30)).rejects.toBeInstanceOf(HistoricalProviderUnavailable); expect(calls).toBe(1);
  });
  it('surfaces a shared CoinGecko cooldown before enqueuing more reference reads', async () => {
    const now = 1790000000000; let calls = 0;
    const research = new ResearchService({ request: async () => { throw new Error('not used'); } }, { chart: async () => { calls++; throw new Error('must not queue'); }, snapshot: () => ({ markets: [], derivatives: [], mappings: [{ symbol: 'BTC', asset: 'coin.bitcoin', name: 'Bitcoin', unitMultiplier: 1, kind: 'spot' as const }], tokenMappings: [], state: { status: 'backoff', error: 'CoinGecko returned HTTP 429', lastSuccessAt: null, nextRequestAt: now + 45000 } }) }, () => [], () => now);
    await expect(research.asset('BTC', 30)).rejects.toMatchObject({ retryAt: now + 45000 });
    expect(calls).toBe(0);
  });
  it('returns actionable retry metadata from the public research boundary', async () => {
    const now = 1790000000000, store = new Store({ path: ':memory:' }), scheduler = new JupiterScheduler({ fetcher: async () => { throw new Error('No network in this test'); } });
    try {
      const collector = new JupiterCollector({ store, scheduler });
      const service = new ResearchService({ request: async () => { throw new HistoricalProviderUnavailable('Historical provider cooling down', now + 60000); } }, { chart: async () => { throw new Error('not used'); }, snapshot: () => ({ markets: [], derivatives: [], mappings: [], tokenMappings: [], state: { status: 'disabled', error: null, lastSuccessAt: null, nextRequestAt: 0 } }) }, () => [], () => now);
      const app = createApp({ store, collector, research: service, origin: 'http://localhost:3001', now: () => now });
      const response = await app.request('/api/research/reactions', { method: 'POST', headers: { origin: 'http://localhost:3001', 'content-type': 'application/json' }, body: JSON.stringify({ signal: { marketId: 'POLY-42' } }) });
      expect(response.status).toBe(503); expect(response.headers.get('retry-after')).toBe('60');
      expect(await response.json()).toEqual({ error: 'Historical provider cooling down', retryAt: now + 60000 });
      const backtest = await app.request('/api/research/backtest', { method: 'POST', headers: { origin: 'http://localhost:3001', 'content-type': 'application/json' }, body: JSON.stringify({ definition: { name: 'Cooldown fixture', market: 'BTC', direction: 'long', entry: { operator: 'AND', conditions: [{ kind: 'probability', key: 'POLY-42', measure: 'level', operator: 'gte', threshold: '6000' }] }, exit: { operator: 'AND', conditions: [{ kind: 'probability', key: 'POLY-42', measure: 'level', operator: 'lte', threshold: '4000' }] }, indexVersions: [], collateralUsdMicros: '100000000', notionalUsdMicros: '100000000', leverageBps: 20000 } }) });
      expect(backtest.status).toBe(503); expect(backtest.headers.get('retry-after')).toBe('60');
    } finally { scheduler.stop(); store.close(); }
  });
  it('honors long Retry-After immediately, shares backoff and serves cached reads during cooldown', async () => {
    let now = 1790000000000, calls = 0;
    const client = new HistoricalPredictionClient({ now: () => now, fetcher: async () => ++calls === 1 ? Response.json(gamma) : new Response(null, { status: 429, headers: { 'retry-after': '600' } }) });
    await client.request('https://gamma-api.polymarket.com/markets/42'); now += 1000;
    try { await client.request('https://gamma-api.polymarket.com/events/9'); throw new Error('Expected failure'); }
    catch (error) { expect(error).toBeInstanceOf(HistoricalProviderUnavailable); if (error instanceof HistoricalProviderUnavailable) expect(error.retryAt).toBe(now + 600000); }
    await expect(client.request('https://gamma-api.polymarket.com/markets/43')).rejects.toThrow('cooling down');
    expect(await client.request('https://gamma-api.polymarket.com/markets/42')).toEqual(gamma);
    expect(calls).toBe(2);
  });
  it('does not spend prediction request budget on an unsupported asset', async () => {
    let calls = 0;
    const service = new ResearchService({ request: async () => { calls++; return { ok: false, status: null, error: 'not used' }; } }, { chart: async () => { throw new Error('not used'); }, snapshot: () => ({ markets: [], derivatives: [], mappings: [], tokenMappings: [], state: { status: 'disabled', error: null, lastSuccessAt: null, nextRequestAt: 0 } }) }, () => []);
    expect((await service.related('EURUSD', 30)).results).toEqual([]);
    await expect(service.reactions({ signal: { marketId: 'POLY-42' }, symbol: 'EURUSD' })).rejects.toThrow('coverage is unavailable');
    expect(calls).toBe(0);
  });
  it('requires exact condition, ordered tokens, event, resolution text and closing date', () => {
    expect(matchPredictionIdentity(jupiter, gamma, 'POLY-42', parent).marketId).toBe('POLY-42');
    for (const patch of [{ conditionId: `0x${'2'.repeat(64)}` }, { clobTokenIds: JSON.stringify([no, token]) }, { description: 'Different rules' }, { endDate: '2027-01-01' }]) expect(() => matchPredictionIdentity(jupiter, { ...gamma, ...patch }, 'POLY-42', parent)).toThrow();
    expect(() => matchPredictionIdentity(jupiter, gamma, 'POLY-42', { ...parent, id: '10' })).toThrow();
    expect(() => matchPredictionIdentity({ ...jupiter, provider: 'kalshi' }, gamma, 'POLY-42', parent)).toThrow();
  });
  it('deduplicates cached reads and rejects arbitrary URLs', async () => {
    let calls = 0;
    const client = new HistoricalPredictionClient({ fetcher: async () => { calls++; return Response.json(gamma); } });
    const url = 'https://gamma-api.polymarket.com/markets/42';
    const [a, b] = await Promise.all([client.request(url), client.request(url)]);
    expect(a).toEqual(b); expect(calls).toBe(1);
    await client.request(url); expect(calls).toBe(1);
    await expect(client.request('https://example.com/private')).rejects.toThrow('Unsupported');
    await expect(client.request('https://data-api.polymarket.com/v2/trades')).rejects.toThrow('Unsupported');
    const failing = new HistoricalPredictionClient({ fetcher: async () => { throw new Error('Sensitive runtime details'); } });
    await expect(failing.request(url)).rejects.toThrow('Historical prediction data is temporarily unreachable');
  });
  it('uses bucket END availability, drops future buckets and completes pagination', async () => {
    const now = 1790000000000, fetcher: typeof fetch = async url => {
      if (String(url).includes('/events/')) return Response.json(parent);
      if (String(url).includes('gamma-api')) return Response.json(gamma);
      return Response.json({ data: [{ timestamp: now / 1000 - 7200, price: 0.31, resolution_seconds: 1800 }, { timestamp: now / 1000 - 3600, price: 0.41, resolution_seconds: 1800 }, { timestamp: now / 1000 - 100, price: 0.8, resolution_seconds: 1800 }], pagination: { has_more: false, next_cursor: null } });
    };
    const provider = new HistoricalPredictionClient({ fetcher });
    const service = new ResearchService({ request: async () => ({ ok: true, body: jupiter, receivedAt: now }) }, { chart: async () => { throw new Error('not called'); }, snapshot: () => ({ markets: [], derivatives: [], mappings: [], tokenMappings: [], state: { status: 'disabled', error: null, lastSuccessAt: null, nextRequestAt: 0 } }) }, () => [], () => now, provider);
    const series = await service.prediction('POLY-42', 7);
    expect(series.points).toEqual([[now - 5400000, '3100'], [now - 1800000, '4100']]);
    expect(series.provenance.join(' ')).toContain('SHA-256');
  });
  it('benchmarks only against a prior reference sample and verified chain time', async () => {
    const now = 1790000000000, at = now - 3600000;
    const reference = { chart: async () => ({ asset: 'coin.bitcoin', timeframe: '30d' as const, history: { prices: [[at - 3600000, '100000000'], [at, '110000000'], [at + 3600000, '200000000']] as [number, string][], marketCaps: [], volumes: [] }, candles: [], candleSource: 'unavailable' as const, volumeKind: 'rolling24h' as const, receivedAt: now, providerAt: now, valid: true, reason: null }), snapshot: () => ({ markets: [], derivatives: [], mappings: [{ symbol: 'BTC', asset: 'coin.bitcoin', name: 'Bitcoin', unitMultiplier: 1, kind: 'spot' as const }], tokenMappings: [], state: { status: 'connected' as const, error: null, lastSuccessAt: now, nextRequestAt: now } }) };
    const scheduler = { request: async () => ({ ok: false as const, status: null, error: 'not used' }) };
    const research = new ResearchService(scheduler, reference, () => [], () => now, undefined, async () => at + 1000);
    const result = await research.benchmark('BTC', '123', '111100000');
    expect(result.available).toBe(true);
    if (result.available) { expect(result.referenceAt).toBe(at); expect(result.referencePriceUsdMicros).toBe('110000000'); expect(result.differenceBps).toBe(100); }
    const negative = await research.benchmark('BTC', '123', '109990000');
    if (negative.available) expect(negative.differenceBps).toBe(-1);
    expect((await new ResearchService(scheduler, reference, () => [], () => now).benchmark('BTC', '123', '111100000')).available).toBe(false);
    expect((await new ResearchService(scheduler, reference, () => [], () => now, undefined, async () => null).benchmark('BTC', '123', '111100000')).available).toBe(false);
  });
});
