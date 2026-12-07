import { expect, it } from 'vitest';
import { activitySummary } from './activity.ts';

it('shows useful names and versions without internal identifiers', () => {
  expect(activitySummary('THESIS_DRAFT_CREATED', { name: 'BTC hedge' })).toEqual({ title: 'Thesis draft saved', detail: 'BTC hedge' });
  expect(activitySummary('INDEX_VERSION_CREATED', { id: 'internal', version: 2 })).toEqual({ title: 'Index version saved', detail: 'Version 2' });
  expect(activitySummary('WALLET_AUTHENTICATED', { challengeId: 'internal' })).toEqual({ title: 'Wallet signed in', detail: null });
});

it('retains the reason a policy or execution was blocked', () => {
  expect(activitySummary('EXECUTION_BLOCKED', { reason: 'Prediction quote is stale' }).detail).toBe('Prediction quote is stale');
});

it('handles unknown historical events without dumping raw payloads', () => {
  expect(activitySummary('THESIS_PAUSED', { previous: 'ARMED', secret: 'never render arbitrary payloads' })).toEqual({ title: 'Thesis paused', detail: null });
  expect(activitySummary('THESIS_PAUSED', null).detail).toBeNull();
});
