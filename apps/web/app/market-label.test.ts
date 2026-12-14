import { expect, it } from 'vitest';
import { researchOutcomeLabel } from './market-label';

it('distinguishes same-named historical and active outcomes, retaining exact identity on ambiguous dates', () => {
  const markets = [{ marketId: 'POLY-1', title: 'No change', closeTime: 1700000000, status: 'closed' }, { marketId: 'POLY-2', title: 'No change', closeTime: 1800000000, status: 'open' }];
  expect(researchOutcomeLabel(markets[0]!, markets, 1750000000000)).toContain('Historical · research only');
  expect(researchOutcomeLabel(markets[1]!, markets, 1750000000000)).toContain('Active');
  const sameDate = [...markets, { ...markets[1]!, marketId: 'POLY-3' }];
  expect(researchOutcomeLabel(sameDate[1]!, sameDate, 1750000000000)).toContain('POLY-2');
  expect(researchOutcomeLabel(sameDate[2]!, sameDate, 1750000000000)).toContain('POLY-3');
  const otherHour = [...markets, { ...markets[1]!, closeTime: markets[1]!.closeTime + 60, marketId: 'POLY-4' }];
  expect(researchOutcomeLabel(otherHour[1]!, otherHour, 1750000000000)).toContain('POLY-2');
  const historicalStatuses = [{ ...markets[0]!, status: 'resolved' }, { ...markets[0]!, marketId: 'POLY-5', status: 'closed' }];
  expect(researchOutcomeLabel(historicalStatuses[0]!, historicalStatuses, 1750000000000)).toContain('POLY-1');
});
