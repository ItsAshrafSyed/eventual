import { describe, expect, it } from 'vitest';
import { coingeckoConditionFormat, coingeckoSignalKey, deriveCoinGeckoMetric, parseCoinGeckoSignal } from './coingecko.ts';
import type { CoinGeckoSignal, ReferenceHistory } from './coingecko.ts';
import { conditionSchema, evaluateGroup, isFresh, observationSchema } from './domain.ts';
import type { Observation } from './domain.ts';
const now = 1_800_000_000_000, hour = 3600000, end = now - 1800000;
function history(values: number[]): ReferenceHistory {
  const series: [number, string][] = values.map((value, i) => [end - (values.length - 1 - i) * hour, String(value * 1000000)]);
  return { prices: series, marketCaps: series, volumes: series };
}
const fixed = (value: number) => Array.from({ length: 25 }, () => value);
const volume: CoinGeckoSignal = { metric: 'volume_change', asset: 'coin.bitcoin', window: '24h' };
const key = coingeckoSignalKey(volume);
const observation = (value: string, patch: Partial<Observation> = {}): Observation => ({ source: 'coingecko', key, value, providerAt: now - 1000, receivedAt: now, valid: true, ...patch });
describe('CoinGecko deterministic signals', () => {
  it('binds metric, ID, window and comparison in canonical keys', () => {
    expect(parseCoinGeckoSignal(key)).toEqual(volume);
    expect(parseCoinGeckoSignal(key + ':unexpected')).toBeNull();
    expect(parseCoinGeckoSignal('cg:v1:liquidity:coin.solana:24h')).toBeNull();
    expect(parseCoinGeckoSignal('cg:v1:volume_change:solana.So11111111111111111111111111111111111111112:24h')).toBeNull();
    expect(parseCoinGeckoSignal('cg:v2:volume_change:coin.bitcoin:24h')).toBeNull();
    expect(parseCoinGeckoSignal('cg:v1:relative_performance:coin.bitcoin:24h:coin.bitcoin')).toBeNull();
    const relative = { ...volume, metric: 'relative_performance' as const, reference: 'coin.ethereum' };
    expect(coingeckoSignalKey(relative)).not.toBe(coingeckoSignalKey({ ...relative, reference: 'coin.solana' }));
  });
  it('computes rolling volume and market-cap percentage changes with floor rounding', () => {
    const values = fixed(3); values[24] = 2;
    expect(deriveCoinGeckoMetric({ signal: volume, history: history(values), now })).toEqual({ valid: true, value: '-3334', startAt: end - 24 * hour, endAt: end });
    expect(deriveCoinGeckoMetric({ signal: { ...volume, metric: 'market_cap_change' }, history: history(values), now })).toMatchObject({ valid: true, value: '-3334' });
  });
  it('computes return difference against matching comparison times', () => {
    const values = fixed(100), other = fixed(100); values[24] = 120; other[24] = 110;
    expect(deriveCoinGeckoMetric({ signal: { ...volume, metric: 'relative_performance', reference: 'coin.ethereum' }, history: history(values), comparison: history(other), now })).toMatchObject({ valid: true, value: '1000' });
    const mismatched = history(other); mismatched.prices[24] = [end - 1, '110000000'];
    expect(deriveCoinGeckoMetric({ signal: { ...volume, metric: 'relative_performance', reference: 'coin.ethereum' }, history: history(values), comparison: mismatched, now }).valid).toBe(false);
  });
  it('rounds relative return differences once after exact cross multiplication', () => {
    const a = fixed(1000000), b = fixed(1000000); a[24] = 1000010; b[24] = 999990;
    expect(deriveCoinGeckoMetric({ signal: { ...volume, metric: 'relative_performance', reference: 'coin.ethereum' }, history: history(a), comparison: history(b), now })).toMatchObject({ valid: true, value: '0' });
    expect(deriveCoinGeckoMetric({ signal: { ...volume, metric: 'relative_performance', reference: 'coin.ethereum' }, history: history(b), comparison: history(a), now })).toMatchObject({ valid: true, value: '-1' });
  });
  it('accepts zero current rolling volume and rejects a zero baseline', () => {
    const values = fixed(100); values[24] = 0;
    expect(deriveCoinGeckoMetric({ signal: volume, history: history(values), now })).toMatchObject({ valid: true, value: '-10000' });
    values[0] = 0; expect(deriveCoinGeckoMetric({ signal: volume, history: history(values), now }).valid).toBe(false);
  });
  it('calculates population volatility using integer simple hourly returns', () => {
    expect(deriveCoinGeckoMetric({ signal: { ...volume, metric: 'volatility' }, history: history(fixed(100)), now })).toMatchObject({ valid: true, value: '0' });
    const values = fixed(100); values[24] = 110;
    // One +10% return and 23 zero returns. Floor(sqrt(23/576)*1000) = 199 bps.
    expect(deriveCoinGeckoMetric({ signal: { ...volume, metric: 'volatility' }, history: history(values), now })).toMatchObject({ valid: true, value: '199' });
  });
  it('rejects missing coverage, gaps, zeros, future and old series', () => {
    const full = history(fixed(100));
    for (const data of [history(fixed(100).slice(1)), { ...full, prices: full.prices.filter((_, i) => i !== 12) }, history(fixed(0))]) {
      expect(deriveCoinGeckoMetric({ signal: { ...volume, metric: 'volatility' }, history: data, now }).valid).toBe(false);
    }
    expect(deriveCoinGeckoMetric({ signal: volume, history: full, now: end - 1 }).valid).toBe(false);
    expect(deriveCoinGeckoMetric({ signal: volume, history: full, now: end + 7200001 }).valid).toBe(false);
  });
  it('keeps historical metrics distinct from prediction points and requires fresh observations', () => {
    const condition = conditionSchema.parse({ kind: 'coingecko', key, measure: 'level', operator: 'gte', threshold: '-4000' });
    expect(evaluateGroup({ group: { operator: 'AND', conditions: [condition] }, history: new Map([[key, [observation('-3334')]]]), now }).truth).toBe('true');
    expect(evaluateGroup({ group: { operator: 'AND', conditions: [condition] }, history: new Map([[key, [observation('-3334', { providerAt: now - 300001 })]]]), now }).truth).toBe('unknown');
    expect(evaluateGroup({ group: { operator: 'AND', conditions: [condition] }, history: new Map([[key, [observation('-3334', { source: 'phoenix' })]]]), now }).truth).toBe('unknown');
    expect(conditionSchema.safeParse({ ...condition, key: key.replace('24h', '1h') }).success).toBe(false);
    expect(conditionSchema.safeParse({ ...condition, measure: 'change', windowMs: hour }).success).toBe(false);
    expect(observationSchema.safeParse(observation('-2', { source: 'jupiter' })).success).toBe(false);
    expect(observationSchema.safeParse(observation('-0', { source: 'jupiter' })).success).toBe(false);
    expect(observationSchema.safeParse(observation('-1', { key: 'cg:v1:volatility:coin.bitcoin:24h' })).success).toBe(false);
    expect(observationSchema.safeParse(observation('invalid')).success).toBe(false);
    expect(isFresh(observation('1', { providerAt: now + 1 }), now)).toBe(false);
  });
  it('preserves AND/OR unknown semantics and exact-token liquidity units', () => {
    const a = conditionSchema.parse({ kind: 'coingecko', key, measure: 'level', operator: 'gte', threshold: '10' });
    const b = conditionSchema.parse({ kind: 'mark', key: 'SOL', measure: 'level', operator: 'gte', threshold: '1000000' });
    const input = { history: new Map([[key, [observation('20')]]]), now };
    expect(evaluateGroup({ ...input, group: { operator: 'OR', conditions: [a, b] } }).truth).toBe('true');
    expect(evaluateGroup({ ...input, group: { operator: 'AND', conditions: [a, b] } }).truth).toBe('unknown');
    expect(coingeckoConditionFormat('cg:v1:liquidity:solana.So11111111111111111111111111111111111111112:24h')).toEqual({ decimals: 6, unit: 'USD', signed: false });
  });
});
