export type ReactionHorizon = 1 | 4 | 24;
type Summary = { hours: number; medianReturnBps: number | null; sampleSize: number };
type Compared = { horizons: Summary[] };

export function defaultReactionHorizon(items: Compared[]): ReactionHorizon {
  return ([24, 4, 1] as const).reduce<ReactionHorizon>((best, hours) =>
    items.filter(item => item.horizons.some(h => h.hours === hours && h.medianReturnBps !== null)).length >
    items.filter(item => item.horizons.some(h => h.hours === best && h.medianReturnBps !== null)).length ? hours : best, 24);
}
export function rankReactions<T extends Compared>(items: T[], hours: ReactionHorizon): T[] {
  return [...items].sort((a, b) => {
    const left = a.horizons.find(h => h.hours === hours), right = b.horizons.find(h => h.hours === hours);
    return Number(right?.medianReturnBps != null) - Number(left?.medianReturnBps != null) ||
      Math.abs(right?.medianReturnBps ?? 0) - Math.abs(left?.medianReturnBps ?? 0) || (right?.sampleSize ?? 0) - (left?.sampleSize ?? 0);
  });
}
export function signedPercent(bps: number | null): string {
  return bps === null ? '—' : `${bps > 0 ? '+' : ''}${(bps / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
}
