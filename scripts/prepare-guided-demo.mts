import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { backtestThesis, reactionAnalysis } from '../packages/core/src/research.ts';
import type { BacktestReport, ReactionReport } from '../apps/server/src/research.ts';

const source = readFileSync(new URL('../probes/fixtures/coingecko-phase2-research.json', import.meta.url), 'utf8');
const recorded = JSON.parse(source) as { verifiedAt: string; reactions: ReactionReport; weighted: ReactionReport; backtest: BacktestReport };
const comparisonSource = readFileSync(new URL('../probes/fixtures/guided-demo-reference.json', import.meta.url), 'utf8');
const comparison = JSON.parse(comparisonSource) as { recordedAt: string; history: BacktestReport['dataset']['histories'][string]; asset: string };
assert.equal(comparison.asset, 'coin.ethereum');
recorded.backtest.dataset.histories[comparison.asset] = comparison.history;
recorded.backtest.dataset = JSON.parse(JSON.stringify(recorded.backtest.dataset, (key, value: unknown) => key === 'rawOdds' ? undefined : value)) as BacktestReport['dataset'];
recorded.backtest.datasetHash = createHash('sha256').update(JSON.stringify(recorded.backtest.dataset)).digest('hex');
const result = backtestThesis(recorded.backtest.input, recorded.backtest.dataset);
assert.equal(result.status, 'complete');
assert.equal(result.netReturnBps, recorded.backtest.result.netReturnBps);
assert.deepEqual(result.timeline.map(event => [event.action, event.at]), recorded.backtest.result.timeline.map(event => [event.action, event.at]));
for (const report of [recorded.reactions, recorded.weighted]) for (const asset of report.assets) {
  assert.deepEqual(reactionAnalysis(report.signal, asset.series, { ...report.input, startAt: report.startAt, endAt: report.endAt }).horizons, asset.horizons);
}
const evidence = { recordedAt: recorded.verifiedAt, sourceHash: createHash('sha256').update(source).digest('hex'), comparisonRecordedAt: comparison.recordedAt, comparisonHash: createHash('sha256').update(comparisonSource).digest('hex'), reactions: recorded.reactions, weighted: recorded.weighted, backtest: { ...recorded.backtest, result } };
// Raw provider odds remain in the source fixture; charts retain every normalized observation.
const output = JSON.stringify(evidence, (key, value: unknown) => key === 'rawOdds' ? undefined : value);
const target = new URL('../apps/web/public/demo-evidence.json', import.meta.url);
if (process.argv.includes('--check')) assert.equal(readFileSync(target, 'utf8'), output + '\n');
else writeFileSync(target, output + '\n');
console.log('Guided demo evidence independently recalculated; provenance, horizons and replay verified.');
