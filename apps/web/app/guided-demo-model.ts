import type { BacktestReport, ReactionReport } from '../../server/src/research.ts';
import { historicalIndex } from '../../../packages/core/src/research.ts';
import type { ThesisDefinition } from '../../../packages/core/src/index.ts';
import { coingeckoSignalKey } from '../../../packages/core/src/index.ts';

export type DemoEvidence = { recordedAt: string; sourceHash: string; comparisonRecordedAt: string; comparisonHash: string; reactions: ReactionReport; weighted: ReactionReport; backtest: BacktestReport };
export type DemoStrategy = 'standalone' | 'index' | 'combined';
export type DemoIntelligence = 'none' | 'volume_change' | 'volatility' | 'relative_performance';
export function guidedStrategy(evidence: DemoEvidence, mode: DemoStrategy, intelligence: DemoIntelligence) {
  const index = evidence.weighted.input.signal.index!;
  const key = mode === 'index' ? 'demo-research-index' : evidence.reactions.signal.key;
  const kind = mode === 'index' ? 'index' as const : 'probability' as const;
  const definition: ThesisDefinition = { ...evidence.backtest.input.definition,
    name: mode === 'index' ? 'Bitcoin downside basket' : 'Bitcoin downside thesis',
    entry: { operator: 'AND', conditions: [{ kind, key, measure: 'level', operator: 'gte', threshold: '1000' }, ...(mode === 'combined' ? [{ kind: 'mark' as const, key: 'BTC', measure: 'level' as const, operator: 'lte' as const, threshold: '80000000000' }] : [])] },
    exit: { operator: 'AND', conditions: [{ kind, key, measure: 'level', operator: 'lte', threshold: '500' }] },
    indexVersions: mode === 'index' ? [key] : [],
    add: { group: { operator: 'AND', conditions: [{ kind, key, measure: 'level', operator: 'gte', threshold: '2000' }] }, notionalUsdMicros: '50000000' },
    trim: { group: { operator: 'AND', conditions: [{ kind, key, measure: 'level', operator: 'lte', threshold: '1500' }] }, bps: 2500 },
  };
  if (intelligence !== 'none') definition.entry.conditions.push({ kind: 'coingecko', key: coingeckoSignalKey({ metric: intelligence, asset: 'coin.bitcoin', window: '24h', ...(intelligence === 'relative_performance' ? { reference: 'coin.ethereum' } : {}) }), measure: 'level', operator: intelligence === 'volatility' ? 'lte' : 'gte', threshold: intelligence === 'volatility' ? '300' : '0' });
  const series = [...evidence.backtest.dataset.series];
  if (mode === 'index') series.push(historicalIndex(key, index, evidence.weighted.inputs, evidence.backtest.dataset.startAt, evidence.backtest.dataset.endAt));
  return { input: { ...evidence.backtest.input, definition, indexes: mode === 'index' ? [{ versionId: key, definition: index }] : [], simulationLifetimeMs: 30 * 86400000 }, dataset: { ...evidence.backtest.dataset, series } };
}
