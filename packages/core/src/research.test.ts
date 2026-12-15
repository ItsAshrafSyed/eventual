import { describe, expect, it } from 'vitest';
import { asOf, backtestRequestSchema, backtestThesis, historicalCondition, historicalGroup, historicalIndex, reactionAnalysis, reactionRules, recommendedReplayWindow, replayDefinitionIssues, validateSeries } from './research.ts';
import type { HistoricalSeries, ResearchDataset } from './research.ts';
const hour = 3600000, start = 1700000000000;
const series = (key: string, values: number[], source: HistoricalSeries['source'] = 'polymarket'): HistoricalSeries => ({ key, label: key, source, points: values.map((value, i) => [start + i * hour, String(value)]), intervalMs: hour, provenance: ['Deterministic fixture; not provider data'] });
const probability = series('p', Array.from({ length: 80 }, (_, i) => i % 8 < 4 ? 3000 : 7000));
const prices = series('BTC', Array.from({ length: 80 }, (_, i) => (100 + i) * 1000000), 'coingecko');
const dataset: ResearchDataset = { series: [probability, prices], histories: {}, startAt: start, endAt: start + 79 * hour, issues: [] };
const condition = { kind: 'probability' as const, key: 'p', measure: 'level' as const, operator: 'gte' as const, threshold: '6000' };
const base = () => backtestRequestSchema.parse({ definition: { name: 'Fixture', market: 'BTC', direction: 'long', entry: { operator: 'AND', conditions: [condition] }, exit: { operator: 'AND', conditions: [{ ...condition, operator: 'lte', threshold: '4000' }] }, indexVersions: [], collateralUsdMicros: '100000000', notionalUsdMicros: '100000000', leverageBps: 20000 }, feeBps: 0, slippageBps: 0, fundingBpsPer8h: 0 });
describe('read-only historical research', () => {
  it('recommends overlap from evaluability, retains interior gaps and ignores returns', () => {
    const definition = base().definition;
    const subset = { ...probability, points: probability.points.slice(5, 75).filter((_, i) => i < 30 || i > 33) };
    const input = { ...dataset, series: [subset, prices] };
    const overlap = recommendedReplayWindow(definition, input)!;
    expect(overlap.startAt).toBe(start + 5 * hour);
    expect(overlap.endAt).toBe(start + 75 * hour);
    expect(overlap.evaluableCycles).toBeLessThan((overlap.endAt - overlap.startAt) / hour + 1);
    expect(recommendedReplayWindow(definition, { ...input, series: [subset, { ...prices, points: prices.points.map(([at]) => [at, '1']) }] })).toEqual(overlap);
    expect(recommendedReplayWindow(definition, { ...dataset, series: [prices] })).toBeNull();
    expect(dataset.startAt).toBe(start);
  });
  it('prefills the analyzed condition type and window rather than replacing it with a generic level', () => {
    const up = reactionRules({ mode: 'change_up', thresholdBps: 500, changeWindowHours: 4 }, 'probability', 'p');
    expect(up.entry.conditions[0]).toEqual({ kind: 'probability', key: 'p', measure: 'change', operator: 'gte', threshold: '500', windowMs: 4 * hour });
    expect(up.exit.conditions[0]?.threshold).toBe('-500');
    const down = reactionRules({ mode: 'cross_down', thresholdBps: 9500, changeWindowHours: 4 }, 'index', 'i');
    expect(down.entry.conditions[0]?.operator).toBe('lte'); expect(down.exit.conditions[0]?.threshold).toBe('10000');
    expect(down.entry.conditions[0]?.windowMs).toBeUndefined();
  });
  it('does not expose future observations and expires gapped observations', () => {
    expect(asOf(probability, start - 1)).toBeNull();
    expect(asOf(probability, start + hour / 2)?.[1]).toBe('3000');
    expect(asOf({ ...probability, points: probability.points.slice(0, 1) }, start + 2 * hour)).toBeNull();
    expect(() => validateSeries({ ...prices, points: [prices.points[1]!, prices.points[0]!] })).toThrow();
    expect(() => validateSeries({ ...prices, points: [[start, '0']] })).toThrow();
    expect(() => validateSeries({ ...probability, rawOdds: [{ observedAt: start, availableAt: start, resolutionMs: hour, price: 0.3 }] })).toThrow();
    expect(historicalCondition({ ...condition, kind: 'mark' }, dataset, start + 4 * hour).truth).toBe('unknown');
  });
  it('calculates immutable weighted YES/NO indexes with integer floor and rejects stale constituent substitution', () => {
    const other = series('q', [2000, 8000]);
    const index = historicalIndex('i', { name: 'Index', constituents: [{ marketId: 'p', weightBps: 3333, inverted: false }, { marketId: 'q', weightBps: 6667, inverted: true }] }, [probability, other], start, dataset.endAt);
    expect(index.points.map(p => p[1])).toEqual(['6333', '2333']);
    expect(historicalIndex('i', { name: 'Index', constituents: [{ marketId: 'p', weightBps: 5000, inverted: false }, { marketId: 'missing', weightBps: 5000, inverted: false }] }, [probability], start, dataset.endAt).points).toEqual([]);
  });
  it('preserves AND/OR unknown semantics and refuses momentum below historical resolution', () => {
    const missing = { ...condition, key: 'missing' };
    expect(historicalGroup({ operator: 'OR', conditions: [condition, missing] }, dataset, start + 4 * hour).truth).toBe('true');
    expect(historicalGroup({ operator: 'AND', conditions: [condition, missing] }, dataset, start + 4 * hour).truth).toBe('unknown');
    expect(historicalCondition({ ...condition, measure: 'change', windowMs: hour }, dataset, start + 4 * hour).truth).toBe('unknown');
    expect(historicalCondition({ ...condition, measure: 'change', windowMs: 2 * hour, threshold: '4000' }, dataset, start + 4 * hour).truth).toBe('true');
    const lowPrice = { ...dataset, histories: { 'coin.fixture': { prices: [[start, '1']] as [number, string][], volumes: [], marketCaps: [] } } };
    expect(historicalCondition({ kind: 'coingecko', key: 'cg:v1:volatility:coin.fixture:24h', measure: 'level', operator: 'gte', threshold: '0' }, lowPrice, start).reason).toContain('precision');
  });
  it('aligns reaction entry after the trigger and never double-counts overlapping windows', () => {
    const result = reactionAnalysis(probability, prices, { thresholdBps: 5000, mode: 'cross_up', changeWindowHours: 4, startAt: start, endAt: dataset.endAt });
    const one = result.samples.filter(p => p.horizonHours === 1), day = result.samples.filter(p => p.horizonHours === 24);
    expect(one[0]?.entryAt).toBe(start + 5 * hour);
    expect(one[0]?.returnBps).toBe(95); // Independent reference: floor((106/105 - 1) * 10000).
    expect(result.horizons[0]?.sampleSize).toBe(10);
    expect(day.every((p, i) => i === 0 || p.signalAt >= day[i - 1]!.exitAt)).toBe(true);
    expect(result.horizons[2]?.medianReturnBps).toBeNull();
  });
  it('suppresses unsupported horizons and detects changes as episodes rather than every persistent level', () => {
    const coarse = { ...probability, intervalMs: 3 * hour };
    expect(reactionAnalysis(coarse, prices, { thresholdBps: 5000, mode: 'cross_up', changeWindowHours: 4, startAt: start, endAt: dataset.endAt }).horizons[0]?.reason).toContain('coarse');
    const result = reactionAnalysis(probability, prices, { thresholdBps: 3000, mode: 'change_up', changeWindowHours: 4, startAt: start, endAt: dataset.endAt });
    expect(result.triggerCount).toBe(10);
  });
  it('fills on the next observation, uses one activation, reports open equity and never mutates the strategy', () => {
    const input = base(), saved = JSON.stringify(input), result = backtestThesis(input, dataset);
    expect(result.status).toBe('complete');
    expect(result.timeline.map(e => e.action)).toEqual(['entry', 'exit']);
    expect(result.timeline[0]?.triggerAt).toBe(start + 4 * hour);
    expect(result.timeline[0]?.at).toBe(start + 5 * hour);
    expect(result.closedTrades).toBe(1);
    expect(result.netReturnBps).toBe(380); // 100 USDC entered at 105, exited at 109, integer units floor.
    expect(result.winRateBps).toBe(10000);
    expect(result.evaluatedCycles).toBe(9);
    expect(result.unknownCycles).toBe(0);
    expect(result.coverage).toEqual([{ key: 'p', availableCycles: 80, totalCycles: 80 }, { key: 'p', availableCycles: 80, totalCycles: 80 }]);
    expect(JSON.stringify(input)).toBe(saved);
  });
  it('prioritizes reduce-only exit over add and supports one add and trim', () => {
    const input = base(); input.definition.add = { group: { operator: 'AND', conditions: [{ ...condition, threshold: '1' }] }, notionalUsdMicros: '10000000' };
    input.definition.trim = { group: { operator: 'AND', conditions: [{ ...condition, threshold: '1' }] }, bps: 5000 };
    const result = backtestThesis(input, dataset);
    expect(result.timeline.map(e => e.action)).toEqual(['entry', 'trim', 'add', 'exit']);
    expect(result.timeline.at(-1)?.positionQuantity).toBe('0');
    const same = { ...input, definition: { ...input.definition, exit: input.definition.entry } };
    expect(backtestThesis(same, dataset).timeline.map(e => e.action)).toEqual(['entry', 'exit']);
  });
  it('counts unknown fallback add evaluations while a trim rule is unmet', () => {
    const input = base();
    input.definition.exit.conditions[0]!.threshold = '0';
    input.definition.trim = { group: { operator: 'AND', conditions: [{ ...condition, threshold: '10000' }] }, bps: 5000 };
    input.definition.add = { group: { operator: 'AND', conditions: [{ ...condition, key: 'q', threshold: '10000' }] }, notionalUsdMicros: '1000000' };
    const result = backtestThesis(input, { ...dataset, series: [...dataset.series, series('q', Array(40).fill(3000))] });
    expect(result.status).toBe('complete'); expect(result.openPosition).toBe(true);
    expect(result.unknownCycles).toBeGreaterThan(0); expect(result.unknownCycles).toBeLessThan(result.evaluatedCycles);
  });
  it('applies adverse slippage, fees and funding; blocks unavailable liquidity instead of ignoring it', () => {
    const free = backtestThesis(base(), dataset), costly = backtestThesis({ ...base(), feeBps: 5, slippageBps: 10, fundingBpsPer8h: 1 }, dataset);
    expect(costly.netReturnBps!).toBeLessThan(free.netReturnBps!);
    expect(BigInt(costly.totalFeesMicros)).toBeGreaterThan(0n);
    expect(BigInt(costly.totalFundingMicros)).toBeGreaterThan(0n);
    const input = base(); input.definition.entry.conditions = [{ kind: 'coingecko', key: 'cg:v1:liquidity:solana.So11111111111111111111111111111111111111112:24h', measure: 'level', operator: 'gte', threshold: '100' }];
    expect(backtestThesis(input, dataset).status).toBe('unavailable');
  });
  it('does not let a later observation alter an earlier action', () => {
    const result = backtestThesis(base(), dataset);
    const changed = { ...dataset, series: [probability, { ...prices, points: prices.points.map(p => p[0] > start + 20 * hour ? [p[0], '1'] as [number, string] : p) }] };
    expect(backtestThesis(base(), changed).timeline).toEqual(result.timeline);
  });
  it('honors policy expiry, order caps and risk reduction independently of increase frequency', () => {
    const input = base();
    input.policy = { market: 'BTC', direction: 'long', totalNotionalUsdMicros: '200000000', perOrderNotionalUsdMicros: '100000000', maxLeverageBps: 20000, marginUsdMicros: '100000000', slippageBps: 20, minEntryPriceUsdMicros: '1', maxEntryPriceUsdMicros: '1000000000', expiresAt: dataset.endAt + 6 * hour, minTradeIntervalMs: 100 * hour, exitsAfterExpiry: true };
    expect(backtestThesis(input, dataset).timeline.map(e => e.action)).toEqual(['entry', 'exit']);
    const noExit = { ...input, policy: { ...input.policy, exitsAfterExpiry: false } };
    const stopped = backtestThesis(noExit, dataset);
    expect(stopped.closedTrades).toBe(0); expect(stopped.openPosition).toBe(true);
    const capped = { ...input, policy: { ...input.policy, perOrderNotionalUsdMicros: '1000000' } };
    expect(backtestThesis(capped, dataset).timeline.every(e => e.kind === 'blocked')).toBe(true);
    expect(backtestThesis({ ...input, policy: { ...input.policy, expiresAt: dataset.endAt + 1000 } }, dataset).status).toBe('unavailable');
  });
  it('matches an independently hand-calculated long/short ledger and drawdown', () => {
    const path = series('BTC', Array.from({ length: 80 }, (_, i) => (i === 6 ? 90 : i === 7 ? 120 : i >= 8 ? 110 : 100) * 1000000), 'coingecko');
    const data = { ...dataset, series: [probability, path] };
    const long = backtestThesis(base(), data);
    expect(long.netReturnBps).toBe(1000); expect(long.maxDrawdownBps).toBe(1000); expect(long.averageHoldingMs).toBe(4 * hour);
    const input = base(); input.definition.direction = 'short';
    const short = backtestThesis(input, data);
    expect(short.netReturnBps).toBe(-1000); expect(short.maxDrawdownBps).toBe(2727); expect(short.winRateBps).toBe(0);
  });
  it('blocks a slippage-adjusted fill crossing the entry price bounds', () => {
    const input = base();
    input.policy = { market: 'BTC', direction: 'long', totalNotionalUsdMicros: '200000000', perOrderNotionalUsdMicros: '100000000', maxLeverageBps: 20000, marginUsdMicros: '100000000', slippageBps: 20, minEntryPriceUsdMicros: '100000000', maxEntryPriceUsdMicros: '105000000', expiresAt: dataset.endAt + 30 * 86400000, minTradeIntervalMs: 0, exitsAfterExpiry: true };
    const result = backtestThesis({ ...input, slippageBps: 10 }, dataset);
    expect(result.timeline[0]?.reason).toBe('Slippage-adjusted reference fill outside policy price bounds');
    expect(result.timeline.some(event => event.kind === 'simulated')).toBe(false);
    expect(result.netReturnBps).toBe(0);
  });
});

describe('hypothetical replay lifetime', () => {
  it('replays with an explicit lifetime without extending or mutating the signed policy', () => {
    const input = base();
    input.policy = { market: 'BTC', direction: 'long', totalNotionalUsdMicros: '200000000', perOrderNotionalUsdMicros: '100000000', maxLeverageBps: 20000, marginUsdMicros: '100000000', slippageBps: 20, minEntryPriceUsdMicros: '1', maxEntryPriceUsdMicros: '1000000000', expiresAt: dataset.endAt + 30 * 60000, minTradeIntervalMs: 0, exitsAfterExpiry: true };
    const before = JSON.stringify(input.policy);
    expect(backtestThesis(input, dataset).status).toBe('unavailable');
    const result = backtestThesis({ ...input, simulationLifetimeMs: 7 * 86400000 }, dataset);
    expect(result.status).toBe('complete');
    expect(result.timeline.map(e => e.action)).toEqual(['entry', 'exit']);
    expect(JSON.stringify(input.policy)).toBe(before);
    expect(backtestThesis({ ...input, simulationLifetimeMs: 60000 }, dataset).status).toBe('unavailable');
    expect(backtestRequestSchema.safeParse({ ...input, simulationLifetimeMs: 31 * 86400000 }).success).toBe(false);
  });
});

describe('replay preflight', () => {
  it('rejects unsupported liquidity and coarse momentum before provider loading without changing live definitions', () => {
    const input = base(); input.definition.entry.conditions[0] = { ...condition, measure: 'change', windowMs: 1800000 };
    const before = JSON.stringify(input.definition);
    expect(replayDefinitionIssues(input.definition)[0]).toContain('at least one hour');
    expect(JSON.stringify(input.definition)).toBe(before);
    input.definition.entry.conditions[0] = { ...condition, measure: 'change', windowMs: 14400000 };
    expect(replayDefinitionIssues(input.definition)).toEqual([]);
    input.definition.entry.conditions[0] = { kind: 'coingecko', key: 'cg:v1:liquidity:solana.So11111111111111111111111111111111111111112:24h', measure: 'level', operator: 'gte', threshold: '1' };
    expect(replayDefinitionIssues(input.definition)[0]).toContain('reserves');
  });
});
