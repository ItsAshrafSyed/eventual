import { z } from 'zod';
import { allConditions, indexSchema, policySchema, thesisSchema } from './domain.ts';
import type { Condition, ConditionGroup, IndexDefinition, ThesisDefinition, Truth } from './domain.ts';
import { deriveCoinGeckoMetric, floorRatio, parseCoinGeckoSignal, referenceHistorySchema } from './coingecko.ts';

const time = z.number().int().nonnegative().safe();
export const historicalSeriesSchema = z.object({
  key: z.string().min(1).max(150), label: z.string(), source: z.enum(['polymarket', 'coingecko', 'index']),
  points: z.array(z.tuple([time, z.string().regex(/^(0|[1-9]\d*)$/).max(40)])).max(10000),
  intervalMs: z.number().int().positive().safe(), provenance: z.array(z.string()).max(20),
  rawOdds: z.array(z.object({ observedAt: time, availableAt: time, resolutionMs: z.number().int().nonnegative().safe(), price: z.number().finite().min(0).max(1) }).strict()).max(10000).optional(),
}).strict();
export type HistoricalSeries = z.infer<typeof historicalSeriesSchema>;
export const researchSignalSchema = z.object({ marketId: z.string().regex(/^[A-Za-z0-9_-]{1,150}$/).optional(), index: indexSchema.optional() }).strict().refine(value => Boolean(value.marketId) !== Boolean(value.index), 'Choose one prediction or index');
export const reactionRequestSchema = z.object({ signal: researchSignalSchema, symbol: z.string().min(1).max(30).optional(), days: z.union([z.literal(7), z.literal(30)]).default(30), thresholdBps: z.number().int().min(1).max(9999).default(5000), mode: z.enum(['cross_up', 'cross_down', 'change_up', 'change_down']).default('change_up'), changeWindowHours: z.number().int().min(1).max(168).default(4) }).strict();
export const backtestRequestSchema = z.object({ definition: thesisSchema, policy: policySchema.optional(), useAvailablePeriod: z.boolean().optional(), simulationLifetimeMs: z.number().int().min(60_000).max(30 * 86400000).optional(), indexes: z.array(z.object({ versionId: z.string().min(1).max(150), definition: indexSchema }).strict()).max(6).default([]), days: z.union([z.literal(7), z.literal(30)]).default(30), feeBps: z.number().int().min(0).max(100).default(5), slippageBps: z.number().int().min(0).max(500).default(10), fundingBpsPer8h: z.number().int().min(0).max(100).default(1) }).strict();
export type BacktestRequest = z.infer<typeof backtestRequestSchema>;
export function reactionRules(input: Pick<z.infer<typeof reactionRequestSchema>, 'mode' | 'thresholdBps' | 'changeWindowHours'>, kind: 'probability' | 'index', key: string): { entry: ConditionGroup; exit: ConditionGroup } {
  const up = input.mode.endsWith('up'), changing = input.mode.startsWith('change');
  const entry: Condition = { kind, key, measure: changing ? 'change' : 'level', operator: up ? 'gte' : 'lte', threshold: String(changing && !up ? -input.thresholdBps : input.thresholdBps), ...(changing ? { windowMs: input.changeWindowHours * 3600000 } : {}) };
  const exit: Condition = { ...entry, operator: up ? 'lte' : 'gte', threshold: changing ? String(up ? -input.thresholdBps : input.thresholdBps) : String(Math.max(0, Math.min(10000, input.thresholdBps + (up ? -1000 : 1000)))) };
  return { entry: { operator: 'AND', conditions: [entry] }, exit: { operator: 'AND', conditions: [exit] } };
}
export type ResearchDataset = { series: HistoricalSeries[]; histories: Record<string, z.infer<typeof referenceHistorySchema>>; startAt: number; endAt: number; issues: string[] };

export function validateSeries(input: HistoricalSeries): HistoricalSeries {
  const series = historicalSeriesSchema.parse(input);
  if (series.points.some((point, i) => i > 0 && point[0] <= (series.points[i - 1]?.[0] ?? -1))) throw new Error('Historical timestamps must be unique and increasing');
  if (series.source !== 'coingecko' && series.points.some(point => BigInt(point[1]) > 10000n)) throw new Error('Historical probability is outside 0–100%');
  if (series.source === 'coingecko' && series.points.some(point => BigInt(point[1]) <= 0n)) throw new Error('Historical reference prices must be positive');
  if (series.rawOdds?.some(point => point.availableAt !== point.observedAt + point.resolutionMs)) throw new Error('Historical bucket availability does not match its observation window');
  return series;
}
export function asOf(series: HistoricalSeries | undefined, at: number): [number, string] | null {
  if (!series) return null;
  let lo = 0, hi = series.points.length - 1;
  while (lo <= hi) { const mid = (lo + hi) >>> 1; if ((series.points[mid]?.[0] ?? Infinity) <= at) lo = mid + 1; else hi = mid - 1; }
  const point = series.points[hi];
  return point && at - point[0] <= series.intervalMs * 1.1 ? point : null;
}
export function historicalIndex(key: string, definition: IndexDefinition, inputs: HistoricalSeries[], startAt: number, endAt: number): HistoricalSeries {
  indexSchema.parse(definition);
  const chosen = definition.constituents.map(item => inputs.find(series => series.key === item.marketId && series.source === 'polymarket'));
  const intervalMs = Math.max(1, ...chosen.map(series => series?.intervalMs ?? 3600000));
  const times = [...new Set(chosen.flatMap(series => series?.points.map(point => point[0]) ?? []))].filter(at => at >= startAt && at <= endAt).sort((a, b) => a - b);
  return { key, label: definition.name, source: 'index', intervalMs, provenance: chosen.flatMap(series => series?.provenance ?? []), points: times.flatMap(at => {
    const values = chosen.map(series => asOf(series, at));
    if (values.some(value => !value || value[0] !== at)) return [];
    const sum = definition.constituents.reduce((total, item, i) => total + (item.inverted ? 10000n - BigInt(values[i]?.[1] ?? '0') : BigInt(values[i]?.[1] ?? '0')) * BigInt(item.weightBps), 0n);
    return [[at, (sum / 10000n).toString()] satisfies [number, string]];
  }) };
}
function completeWindow(series: HistoricalSeries, start: number, end: number): boolean {
  const first = asOf(series, start), last = asOf(series, end);
  if (!first || !last) return false;
  const points = series.points.filter(point => point[0] >= first[0] && point[0] <= last[0]);
  return points.every((point, i) => i === 0 || point[0] - (points[i - 1]?.[0] ?? 0) <= series.intervalMs * 1.1);
}
export function historicalCondition(condition: Condition, dataset: ResearchDataset, at: number): { truth: Truth; value?: string; reason?: string } {
  let value: bigint;
  if (condition.kind === 'coingecko') {
    const signal = parseCoinGeckoSignal(condition.key);
    if (!signal || signal.metric === 'liquidity') return { truth: 'unknown', reason: 'Historical token reserves are unavailable' };
    const history = dataset.histories[signal.asset];
    if (!history) return { truth: 'unknown', reason: 'Missing reference history' };
    const truncate = (input: typeof history) => ({ prices: input.prices.filter(p => p[0] <= at), marketCaps: input.marketCaps.filter(p => p[0] <= at), volumes: input.volumes.filter(p => p[0] <= at) });
    const comparison = signal.reference ? dataset.histories[signal.reference] : undefined;
    if ((signal.metric === 'volatility' || signal.metric === 'relative_performance') && [history, comparison].some(series => series?.prices.some(point => point[0] <= at && BigInt(point[1]) < 10000n))) return { truth: 'unknown', reason: 'Historical price precision is insufficient for basis-point research' };
    const result = deriveCoinGeckoMetric({ signal, history: truncate(history), ...(comparison ? { comparison: truncate(comparison) } : {}), now: at });
    if (!result.valid) return { truth: 'unknown', reason: result.reason };
    value = BigInt(result.value);
  } else {
    const source = condition.kind === 'mark' ? 'coingecko' : condition.kind === 'probability' ? 'polymarket' : 'index';
    const series = dataset.series.find(item => item.key === condition.key && item.source === source), current = asOf(series, at);
    if (!series || !current) return { truth: 'unknown', reason: 'Missing or gapped historical observation' };
    value = BigInt(current[1]);
    if (condition.kind === 'mark' && value <= 0n) return { truth: 'unknown', reason: 'Invalid reference price' };
    if (condition.measure !== 'level') {
      const window = condition.windowMs ?? 0, start = at - window;
      if (window < series.intervalMs * 2 || !completeWindow(series, start, at)) return { truth: 'unknown', reason: 'Momentum requires at least two historical intervals and full coverage' };
      const baseline = asOf(series, start);
      if (!baseline) return { truth: 'unknown' };
      const change = value - BigInt(baseline[1]);
      if (condition.measure === 'relative_change' && BigInt(baseline[1]) === 0n) return { truth: 'unknown' };
      value = condition.measure === 'relative_change' ? floorRatio(change * 10000n, BigInt(baseline[1])) : change;
    }
  }
  return { truth: (condition.operator === 'gte' ? value >= BigInt(condition.threshold) : value <= BigInt(condition.threshold)) ? 'true' : 'false', value: value.toString() };
}
export function historicalGroup(group: ConditionGroup, dataset: ResearchDataset, at: number) {
  const conditions = group.conditions.map(condition => historicalCondition(condition, dataset, at));
  const decisive = group.operator === 'AND' ? 'false' : 'true';
  const truth: Truth = conditions.some(item => item.truth === decisive) ? decisive : conditions.some(item => item.truth === 'unknown') ? 'unknown' : group.operator === 'AND' ? 'true' : 'false';
  return { truth, conditions };
}
function median(values: number[]) { const sorted = [...values].sort((a, b) => a - b), i = Math.floor(sorted.length / 2); return sorted.length ? sorted.length % 2 ? sorted[i] ?? 0 : ((sorted[i - 1] ?? 0) + (sorted[i] ?? 0)) / 2 : null; }
export function reactionAnalysis(signal: HistoricalSeries, asset: HistoricalSeries, options: { thresholdBps: number; mode: 'cross_up' | 'cross_down' | 'change_up' | 'change_down'; changeWindowHours: number; startAt: number; endAt: number }) {
  const samples: { signalAt: number; probabilityBps: string; previousBps: string; entryAt: number; exitAt: number; horizonHours: number; returnBps: number; entryPrice: string; exitPrice: string }[] = [];
  const candidates: { at: number; value: string; previous: string }[] = [];
  let previousChangeMet = false;
  for (let i = 1; i < signal.points.length; i++) {
    const p = signal.points[i], prev = signal.points[i - 1];
    if (!p || !prev || p[0] < options.startAt || p[0] > options.endAt) continue;
    if (p[0] - prev[0] > signal.intervalMs * 1.1) { previousChangeMet = false; continue; }
    const threshold = BigInt(options.thresholdBps), current = BigInt(p[1]), before = BigInt(prev[1]);
    let met = false;
    if (options.mode.startsWith('cross')) met = options.mode === 'cross_up' ? before < threshold && current >= threshold : before > threshold && current <= threshold;
    else {
      const start = p[0] - options.changeWindowHours * 3600000, baseline = asOf(signal, start);
      const covered = options.changeWindowHours * 3600000 >= signal.intervalMs * 2 && completeWindow(signal, start, p[0]);
      const condition = covered && baseline !== null && (options.mode === 'change_up' ? current - BigInt(baseline[1]) >= threshold : BigInt(baseline[1]) - current >= threshold);
      met = condition && !previousChangeMet; previousChangeMet = condition;
    }
    if (met) candidates.push({ at: p[0], value: p[1], previous: prev[1] });
  }
  const horizons = [1, 4, 24].map(hours => {
    let lastEnd = -1;
    if (asset.intervalMs > hours * 3600000 || signal.intervalMs > hours * 3600000) return { hours, sampleSize: 0, medianReturnBps: null, positiveFrequencyBps: null, volatilityBps: null, reason: 'Historical granularity is too coarse' };
    for (const trigger of candidates) {
      if (trigger.at < lastEnd) continue;
      const entry = asset.points.find(point => point[0] > trigger.at), target = entry ? entry[0] + hours * 3600000 : Infinity;
      const exit = asset.points.find(point => point[0] >= target);
      if (!entry || !exit || entry[0] - trigger.at > asset.intervalMs * 1.1 || exit[0] - target > asset.intervalMs * 0.5 || exit[0] > options.endAt || !completeWindow(asset, entry[0], exit[0]) || BigInt(entry[1]) <= 0n) continue;
      const result = Number(floorRatio((BigInt(exit[1]) - BigInt(entry[1])) * 10000n, BigInt(entry[1])));
      samples.push({ signalAt: trigger.at, probabilityBps: trigger.value, previousBps: trigger.previous, entryAt: entry[0], exitAt: exit[0], horizonHours: hours, returnBps: result, entryPrice: entry[1], exitPrice: exit[1] }); lastEnd = exit[0];
    }
    const values = samples.filter(row => row.horizonHours === hours).map(row => row.returnBps), enough = values.length >= 5;
    const mean = values.reduce((sum, value) => sum + value, 0) / (values.length || 1);
    return { hours, sampleSize: values.length, medianReturnBps: enough ? median(values) : null, positiveFrequencyBps: enough ? Math.floor(values.filter(value => value > 0).length * 10000 / values.length) : null, volatilityBps: enough ? Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length) : null, reason: enough ? null : 'At least 5 non-overlapping samples required' };
  });
  return { horizons, samples, triggerCount: candidates.length };
}

export function replayDefinitionIssues(definition: ThesisDefinition): string[] {
  return allConditions(definition).flatMap(condition => condition.kind === 'coingecko' && parseCoinGeckoSignal(condition.key)?.metric === 'liquidity'
    ? ['Historical token reserves are unavailable; liquidity conditions cannot be backtested']
    : (condition.kind === 'probability' || condition.kind === 'index') && condition.measure !== 'level' && (condition.windowMs ?? 0) < 3_600_000
      ? ['Prediction momentum needs at least one hour at the verified 30-minute odds resolution. Keep shorter rules for live monitoring or edit them explicitly for research.'] : []);
}

export function recommendedReplayWindow(definition: ThesisDefinition, dataset: ResearchDataset) {
  const price = dataset.series.find(series => series.source === 'coingecko' && series.key === definition.market);
  const ticks = price?.points.filter(point => point[0] >= dataset.startAt && point[0] <= dataset.endAt) ?? [];
  const conditions = allConditions(definition);
  const available = ticks.filter(point => conditions.every(condition => historicalCondition(condition, dataset, point[0]).truth !== 'unknown'));
  if (available.length < 24) return null;
  return { startAt: available[0]![0], endAt: available.at(-1)![0], evaluableCycles: available.length, totalCycles: ticks.length };
}

export function backtestThesis(input: BacktestRequest, dataset: ResearchDataset) {
  const request = backtestRequestSchema.parse(input), definition = request.definition, policy = request.policy;
  const price = dataset.series.find(item => item.key === definition.market && item.source === 'coingecko');
  const issues = [...dataset.issues, ...replayDefinitionIssues(definition)];
  for (const condition of allConditions(definition)) {
    if (condition.kind !== 'coingecko') {
      const series = dataset.series.find(item => item.key === condition.key);
      if (!series?.points.length) issues.push(`Historical coverage unavailable: ${condition.key}`);
      else if (condition.measure !== 'level' && (condition.windowMs ?? 0) < series.intervalMs * 2) issues.push(`Momentum window for ${condition.key} is shorter than two available historical intervals`);
    }
  }
  const empty = { status: 'unavailable' as const, issues: [...new Set(issues)], timeline: [] as BacktestEvent[], equity: [] as [number, string][], netReturnBps: null as number | null, maxDrawdownBps: null as number | null, winRateBps: null as number | null, closedTrades: 0, averageHoldingMs: null as number | null, openPosition: false, unknownCycles: 0, evaluatedCycles: 0, coverage: [] as { key: string; availableCycles: number; totalCycles: number }[], totalFeesMicros: '0', totalFundingMicros: '0' };
  if (!price || price.points.length < 24 || issues.length) return { ...empty, issues: empty.issues.length ? empty.issues : ['At least 24 valid reference observations are required'] };
  const ticks = price.points.filter(point => point[0] >= dataset.startAt && point[0] <= dataset.endAt);
  if (ticks.length < 24) return { ...empty, issues: ['At least 24 observations in the selected window are required'] };
  if ((request.simulationLifetimeMs ?? (policy ? policy.expiresAt - dataset.endAt : input.days * 86400000)) < price.intervalMs) return { ...empty, issues: ['The simulated lifetime is shorter than the available reference interval. Choose a longer hypothetical lifetime; your signed policy stays unchanged.'] };
  const coverage = allConditions(definition).map(condition => ({ key: condition.key, availableCycles: ticks.filter(tick => historicalCondition(condition, dataset, tick[0]).truth !== 'unknown').length, totalCycles: ticks.length }));
  if (coverage.some(item => item.availableCycles < 24)) return { ...empty, issues: coverage.filter(item => item.availableCycles < 24).map(item => `${item.key}: only ${item.availableCycles} evaluable intervals; at least 24 required`) };
  const initial = BigInt(definition.collateralUsdMicros), scale = 1000000000000n, direction = definition.direction === 'long' ? 1n : -1n;
  let cash = initial, quantity = 0n, cost = 0n, fees = 0n, funding = 0n, peak = initial, maxDrawdown = 0n, entered = false, added = false, trimmed = false, completed = false, entryAt = 0, closedAt = 0, lastOrderAt = -Infinity, unknownCycles = 0;
  let pending: { action: 'entry' | 'add' | 'trim' | 'exit'; triggerAt: number; evaluations: ReturnType<typeof historicalGroup> } | null = null;
  const timeline: BacktestEvent[] = [], equity: [number, string][] = [];
  const start = ticks[0]?.[0] ?? dataset.startAt;
  let evaluatedCycles = 0;
  const expiry = start + (request.simulationLifetimeMs ?? (policy ? Math.max(0, policy.expiresAt - dataset.endAt) : dataset.endAt - start));
  for (let i = 0; i < ticks.length; i++) {
    const tick = ticks[i]; if (!tick) continue;
    const [at, raw] = tick, mark = BigInt(raw), previous = ticks[i - 1];
    if (mark <= 0n) continue;
    if (quantity > 0n && previous) {
      const charge = quantity * mark * BigInt(at - previous[0]) * BigInt(request.fundingBpsPer8h) / (scale * 28800000n * 10000n);
      cash -= charge; funding += charge;
    }
    if (pending) {
      const { action, triggerAt, evaluations } = pending; pending = null;
      let block: string | null = at - triggerAt > price.intervalMs * 1.1 ? 'Missing reference interval; pending simulated order cancelled' : null;
      const increase = action === 'entry' || action === 'add';
      if (increase && at > expiry) block = 'Simulated trading lifetime elapsed';
      if (!increase && policy && at > expiry && !policy.exitsAfterExpiry) block = 'Policy disables exits after expiry';
      if (increase && policy && (mark < BigInt(policy.minEntryPriceUsdMicros) || mark > BigInt(policy.maxEntryPriceUsdMicros))) block = 'Entry reference price outside policy bounds';
      if (increase && policy && at - lastOrderAt < policy.minTradeIntervalMs) block = 'Minimum trade interval';
      if (policy && request.slippageBps > policy.slippageBps) block = 'Assumed slippage exceeds the policy price-protection limit';
      const fill = mark * (10000n + (increase ? direction : -direction) * BigInt(request.slippageBps)) / 10000n;
      if (increase && policy && (fill < BigInt(policy.minEntryPriceUsdMicros) || fill > BigInt(policy.maxEntryPriceUsdMicros))) block = 'Slippage-adjusted reference fill outside policy price bounds';
      let units = increase ? BigInt(action === 'entry' ? definition.notionalUsdMicros : definition.add?.notionalUsdMicros ?? '0') * scale / fill : action === 'trim' ? quantity * BigInt(definition.trim?.bps ?? 0) / 10000n : quantity;
      if (units === 0n) block = 'Quantity rounds to zero';
      if (increase) {
        const projected = (quantity + units) * fill / scale, order = units * fill / scale;
        const cap = policy ? BigInt(policy.totalNotionalUsdMicros) : initial * BigInt(definition.leverageBps) / 10000n;
        const lev = BigInt(Math.min(definition.leverageBps, policy?.maxLeverageBps ?? definition.leverageBps));
        const balance = cash + direction * (quantity * mark / scale - cost);
        const margin = policy ? BigInt(policy.marginUsdMicros) < balance ? BigInt(policy.marginUsdMicros) : balance : balance;
        if (projected > cap || projected * 10000n > margin * lev || policy && order > BigInt(policy.perOrderNotionalUsdMicros)) block = 'Projected exposure, margin or per-order limit';
      } else if (units > quantity) units = quantity;
      if (block) {
        const prior = timeline.at(-1);
        if (prior?.kind !== 'blocked' || prior.action !== action || prior.reason !== block) timeline.push({ action, at, triggerAt, kind: 'blocked', reason: block, priceUsdMicros: raw, quantity: '0', positionQuantity: quantity.toString(), evaluations });
      }
      else {
        const orderValue = units * fill / scale, fee = (orderValue * BigInt(request.feeBps) + 9999n) / 10000n;
        cash -= fee; fees += fee;
        if (increase) { quantity += units; cost += orderValue; if (action === 'entry') { entered = true; entryAt = at; } else added = true; }
        else { const basis = floorRatio(cost * units, quantity); cash += direction * (orderValue - basis); cost -= basis; quantity -= units; if (action === 'trim') trimmed = true; else { completed = true; closedAt = at; } }
        lastOrderAt = at;
        timeline.push({ action, at, triggerAt, kind: 'simulated', reason: `${action === 'exit' || action === 'trim' ? 'Reduce-only · ' : ''}Configured ${action} conditions passed at the prior observation`, priceUsdMicros: fill.toString(), quantity: units.toString(), positionQuantity: quantity.toString(), evaluations });
      }
    }
    const balance = cash + direction * (quantity * mark / scale - cost);
    if (balance > peak) peak = balance;
    const drawdown = peak > 0n ? floorRatio((peak - balance) * 10000n, peak) : 0n;
    if (drawdown > maxDrawdown) maxDrawdown = drawdown;
    equity.push([at, balance.toString()]);
    if (balance <= 0n) { issues.push('Reference equity exhausted; simulation stopped. Phoenix liquidation is not modeled.'); break; }
    if (completed || i === ticks.length - 1 || policy && at > expiry && (!entered || quantity === 0n)) continue;
    evaluatedCycles++;
    const exit = quantity > 0n ? historicalGroup(definition.exit, dataset, at) : null;
    if (exit?.truth === 'true') pending = { action: 'exit', triggerAt: at, evaluations: exit };
    else {
      const group = !entered ? definition.entry : !trimmed && definition.trim ? definition.trim.group : !added && definition.add ? definition.add.group : null;
      const result = group ? historicalGroup(group, dataset, at) : null;
      let addUnknown = false;
      if (result?.truth === 'true') pending = { action: !entered ? 'entry' : !trimmed && definition.trim ? 'trim' : 'add', triggerAt: at, evaluations: result };
      else if (entered && !added && definition.add) { const add = historicalGroup(definition.add.group, dataset, at); addUnknown = add.truth === 'unknown'; if (add.truth === 'true') pending = { action: 'add', triggerAt: at, evaluations: add }; }
      if (exit?.truth === 'unknown' || result?.truth === 'unknown' || addUnknown) unknownCycles++;
    }
  }
  const last = equity.at(-1), net = BigInt(last?.[1] ?? initial.toString()) - initial;
  if (policy && expiry < (ticks.at(-1)?.[0] ?? expiry)) issues.push(`Exposure increases stopped at simulated expiry (${new Date(expiry).toISOString()}). ${policy.exitsAfterExpiry ? 'Authorized reduce-only exits remained available.' : 'Exits also stopped at expiry.'}`);
  return { ...empty, status: 'complete' as const, issues, timeline, equity, netReturnBps: Number(floorRatio(net * 10000n, initial)), maxDrawdownBps: Number(maxDrawdown), winRateBps: completed ? net > 0n ? 10000 : 0 : null, closedTrades: completed ? 1 : 0, averageHoldingMs: completed ? closedAt - entryAt : null, openPosition: quantity > 0n, unknownCycles, evaluatedCycles, coverage, totalFeesMicros: fees.toString(), totalFundingMicros: funding.toString() };
}
export type BacktestEvent = { action: string; at: number; triggerAt: number; kind: 'blocked' | 'simulated'; reason: string; priceUsdMicros: string; quantity: string; positionQuantity: string; evaluations: ReturnType<typeof historicalGroup> };
