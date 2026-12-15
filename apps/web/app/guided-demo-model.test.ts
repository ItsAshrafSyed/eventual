import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { backtestThesis } from '../../../packages/core/src/research.ts';
import { guidedStrategy } from './guided-demo-model.ts';
import type { DemoEvidence } from './guided-demo-model.ts';

const evidence = JSON.parse(readFileSync(new URL('../public/demo-evidence.json', import.meta.url), 'utf8')) as DemoEvidence;
describe('recorded historical guided demo', () => {
  it('preserves independently verified losing results and actual reaction samples', () => {
    const replay = backtestThesis(evidence.backtest.input, evidence.backtest.dataset);
    expect(replay).toEqual(evidence.backtest.result);
    expect(replay.netReturnBps).toBe(-16);
    expect(evidence.reactions.assets[0]?.horizons.map(h => h.sampleSize)).toEqual([18, 17, 8]);
    expect(evidence.sourceHash).toMatch(/^[a-f0-9]{64}$/);
    expect(createHash('sha256').update(JSON.stringify(evidence.backtest.dataset)).digest('hex')).toBe(evidence.backtest.datasetHash);
  });
  for (const mode of ['standalone', 'index', 'combined'] as const) for (const intelligence of ['none', 'volume_change', 'volatility', 'relative_performance'] as const) {
    it(`replays ${mode}, intelligence ${intelligence}, without changing recorded observations`, () => {
      const before = JSON.stringify(evidence);
      const { input, dataset } = guidedStrategy(evidence, mode, intelligence);
      const result = backtestThesis(input, dataset);
      expect(result.status).toBe('complete');
      expect(result.evaluatedCycles).toBeGreaterThan(24);
      expect(input.definition.entry.conditions.length).toBeLessThanOrEqual(3);
      expect(JSON.stringify(evidence)).toBe(before);
      expect(input.definition.indexVersions.length).toBe(mode === 'index' ? 1 : 0);
      expect(result.timeline.filter(e => e.action === 'entry')).toHaveLength(1);
    });
  }
});
