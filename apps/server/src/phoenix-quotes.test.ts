import type { MarketStatsV2Update } from '@ellipsis-labs/rise';
import { describe, expect, it } from 'vitest';
import { isFresh } from '../../../packages/core/src/index.ts';
import { PhoenixMarkTracker } from './phoenix.ts';

const now = 1_800_000_000_000;
function batch(slot: bigint, markPriceSlot: bigint | undefined, timestamp = now, price = 123.456789): MarketStatsV2Update {
  return { slot, stats: [{ symbol: 'XRP', stats: { timestamp: BigInt(timestamp), markPrice: price, openInterest: 0, oraclePrice: price, prevDayMarkPrice: price, dayVolumeUsd: 0, dayVolumeBase: 0, currentFundingRate: 0, eightHourFundingRate: 0, annualizedFundingRate: 0, ...(markPriceSlot === undefined ? {} : { markPriceSlot }) } }] };
}
describe('aggregate Phoenix mark freshness', () => {
  it('warms up, retains provider time, and cannot renew a frozen mark with fresh heartbeat timestamps', () => {
    const tracker = new PhoenixMarkTracker();
    expect(tracker.accept(batch(100n, 97n), now)).toEqual([]);
    const [quote] = tracker.accept(batch(104n, 101n), now + 1000);
    expect(quote).toEqual({ source: 'phoenix', key: 'XRP', value: '123456789', providerAt: now, receivedAt: now + 1000, valid: true });
    expect(tracker.accept(batch(110n, 101n, now + 2000), now + 2000)).toEqual([]);
    expect(tracker.accept(batch(109n, 108n, now + 2000), now + 2000)).toEqual([]);
    expect(quote && isFresh(quote, now + 10001)).toBe(false);
    expect(tracker.accept(batch(200n, 199n, now + 20000), now + 20000)).toEqual([]);
    expect(tracker.accept(batch(204n, 201n, now + 21000), now + 21000)[0]).toMatchObject({ valid: true, receivedAt: now + 21000 });
  });
  it('rejects unprovable mark slots, stale and future provider timestamps and invalid prices', () => {
    const tracker = new PhoenixMarkTracker();
    expect(tracker.accept(batch(100n, undefined), now)).toEqual([]);
    expect(tracker.accept(batch(101n, 102n), now)).toEqual([]);
    expect(tracker.accept(batch(102n, 100n), now)).toEqual([]);
    expect(tracker.accept(batch(103n, 101n, now - 10001), now)[0]).toMatchObject({ valid: false });
    expect(tracker.accept(batch(104n, 102n, now + 1), now)[0]).toMatchObject({ valid: false });
    expect(tracker.accept(batch(105n, 103n, now, -1), now)[0]).toMatchObject({ valid: false });
    expect(new PhoenixMarkTracker().accept(batch(200n, 190n), now + 20000)).toEqual([]);
  });
});
