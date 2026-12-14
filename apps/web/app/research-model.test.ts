import { expect, it } from 'vitest';
import { defaultReactionHorizon, rankReactions, signedPercent } from './research-model';

it('defaults to the horizon with most supported comparisons, preferring longer horizons on ties', () => {
  const rows = [{ horizons: [{ hours: 24, medianReturnBps: null, sampleSize: 2 }, { hours: 4, medianReturnBps: 20, sampleSize: 8 }, { hours: 1, medianReturnBps: -10, sampleSize: 10 }] }];
  expect(defaultReactionHorizon(rows)).toBe(4);
  expect(defaultReactionHorizon([])).toBe(24);
  expect(defaultReactionHorizon([{ horizons: [{ hours: 1, medianReturnBps: 0, sampleSize: 5 }] }])).toBe(1);
});
it('ranks supported absolute medians without losing direction or promoting missing results', () => {
  const rows = [null, 30, -80, 0].map((medianReturnBps, i) => ({ id: i, horizons: [{ hours: 4, medianReturnBps, sampleSize: 5 }] }));
  expect(rankReactions(rows, 4).map(row => row.id)).toEqual([2, 1, 3, 0]);
  expect(rows[0]?.id).toBe(0);
  expect(signedPercent(-80)).toBe('-0.8%'); expect(signedPercent(30)).toBe('+0.3%'); expect(signedPercent(null)).toBe('—');
});
