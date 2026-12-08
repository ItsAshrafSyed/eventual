import { afterEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { canFundOwnerAccount, hasOpenEntry, legacyOwnerActionAllowed, OwnerAccountScope, OwnerBalanceSummary, ownerActivity, OwnerExecutionStatus, OwnerOperations, watchOwnerConfirmation } from './owner-operations.tsx';
import type { OwnerBalances } from '../../server/src/owner-operations.ts';
import type { AccountReservation } from '../../../packages/core/src/index.ts';

afterEach(() => vi.useRealTimers());

it('shows confirmed revocation without claiming native access is still pending', () => {
  const markup = renderToStaticMarkup(createElement(OwnerExecutionStatus, { backendPaused: true, operations: [{ request: { operation: 'revoke' }, status: 'CONFIRMED' }] }));
  expect(markup).toContain('Trading access revoked. Withdrawals remain owner-controlled.');
  expect(markup).not.toContain('pending');
  expect(markup).not.toContain('unmanaged');
});

it('keeps a newer pending revocation visible ahead of an older confirmed one', () => {
  const markup = renderToStaticMarkup(createElement(OwnerExecutionStatus, { backendPaused: true, operations: [{ request: { operation: 'revoke' }, status: 'PREPARED' }, { request: { operation: 'revoke' }, status: 'CONFIRMED' }] }));
  expect(markup).toContain('Native revocation is pending until confirmed');
  expect(markup).toContain('Open positions may be unmanaged');
  expect(markup).not.toContain('Trading access revoked');
});

it('hides the execution-pause notice when execution is not paused', () => {
  expect(renderToStaticMarkup(createElement(OwnerExecutionStatus, { backendPaused: false, operations: [] }))).toBe('');
});

it('keeps legacy mainnet accounts recovery-only without blocking native simulation or isolated funding', () => {
  expect(canFundOwnerAccount({ pdaIndex: 0 }, false)).toBe(true);
  expect(canFundOwnerAccount({ pdaIndex: 1 }, false)).toBe(false);
  expect(canFundOwnerAccount({ pdaIndex: 100 }, false)).toBe(false);
  expect(canFundOwnerAccount({ pdaIndex: 1 }, true)).toBe(true);
});

it('preserves legacy gas funding for confirmed open positions without allowing new collateral or grants', () => {
  expect(hasOpenEntry({ entryFilled: true, actualPositionLots: '-1' })).toBe(true);
  expect(hasOpenEntry({ entryFilled: true, actualPositionLots: '1' })).toBe(true);
  expect(hasOpenEntry({ entryFilled: true, actualPositionLots: '0' })).toBe(false);
  expect(hasOpenEntry({ entryFilled: false, actualPositionLots: '1' })).toBe(false);
  expect(hasOpenEntry({})).toBe(false);
  expect(legacyOwnerActionAllowed('fund-delegate', true)).toBe(true);
  expect(legacyOwnerActionAllowed('fund-delegate', false)).toBe(false);
  for (const operation of ['deposit-usdc', 'initialize-thesis', 'initialize-funding'] as const) expect(legacyOwnerActionAllowed(operation, true)).toBe(false);
  for (const operation of ['withdraw-usdc', 'revoke'] as const) expect(legacyOwnerActionAllowed(operation, false)).toBe(true);
});

it('describes child-only delegation without duplicating the owner-controlled funding account', () => {
  const account = { owner: 'owner', thesisId: 'test', account: 'isolated-account', parentAccount: 'funding-account', fundingAccount: 'funding-account', pdaIndex: 0, childIndex: 1, delegatePublicKey: 'delegate', reservedAt: 1, availabilitySlot: '1', setupStatus: 'reserved', executionEnabled: false } satisfies AccountReservation;
  const isolated = renderToStaticMarkup(createElement(OwnerAccountScope, { account }));
  expect(isolated.match(/funding-account/g)).toHaveLength(1);
  expect(isolated).toContain('Delegation applies only to this isolated trading account');
  expect(isolated).toContain('withdrawals remain owner-controlled');
  expect(isolated).not.toContain('32 positions');
  expect(isolated).not.toContain('Dual revocation');
  const legacy = renderToStaticMarkup(createElement(OwnerAccountScope, { account: { ...account, pdaIndex: 1, parentAccount: 'parent-account' } }));
  expect(legacy).toContain('Thesis parent');
  expect(legacy).toContain('32 positions');
  expect(legacy).toContain('Dual revocation');
});

const balances: OwnerBalances = { slot: '123', receivedAt: 100000, funding: '1200000', parent: '0', child: null, walletUsdcAtoms: '53745', withdrawalFeeAtoms: '500000', fundingFlat: true, pairFlat: true };
function balanceMarkup(input: Partial<Parameters<typeof OwnerBalanceSummary>[0]> = {}) {
  return renderToStaticMarkup(createElement(OwnerBalanceSummary, { state: { kind: 'ready', balances }, source: 'funding', now: 100000, refresh: () => {}, ...input }));
}

it('shows actual selected collateral, wallet balance and fee-adjusted receipt with integer precision', () => {
  const markup = balanceMarkup();
  expect(markup).toContain('1.2 USDC');
  expect(markup).toContain('0.053745 USDC');
  expect(markup).toContain('0.5 USDC');
  expect(markup).toContain('0.7 USDC');
  expect(markup).toContain('Final withdrawal eligibility and liquidity are checked at review');
  expect(balanceMarkup({ state: { kind: 'ready', balances: { ...balances, funding: '9007199254740993000001', withdrawalFeeAtoms: '1' } } })).toContain('9007199254740993 USDC');
});

it('distinguishes missing, zero, fee-insufficient and non-flat accounts without inventing cash availability', () => {
  expect(balanceMarkup({ source: 'thesis-child' })).toContain('Not created');
  const zero = balanceMarkup({ source: 'thesis-parent' });
  expect(zero).toContain('0 USDC');
  expect(zero).not.toContain('Not created');
  const small = balanceMarkup({ state: { kind: 'ready', balances: { ...balances, funding: '1' } } });
  expect(small).toContain('0.000001 USDC');
  expect(small).toContain('0 USDC');
  const nonFlat = balanceMarkup({ state: { kind: 'ready', balances: { ...balances, funding: '-1500001', fundingFlat: false } } });
  expect(nonFlat).toContain('-1.500001 USDC');
  expect(nonFlat).toContain('Review required');
  expect(nonFlat).not.toContain('0.7 USDC');
});

it('labels stale balances and suppresses their estimate while loading and errors never appear as zero', () => {
  const stale = balanceMarkup({ now: 120000 });
  expect(stale).toContain('Balances need refresh');
  expect(stale).toContain('Refresh to calculate');
  expect(stale).not.toContain('0.7 USDC');
  for (const state of [{ kind: 'loading' }, { kind: 'error' }] as const) {
    const markup = balanceMarkup({ state });
    expect(markup).not.toContain('0 USDC');
    expect(markup).not.toContain('0.7 USDC');
  }
  expect(balanceMarkup({ state: { kind: 'error' } })).toContain('Balances unavailable');
});

it('shows loading instead of a missing-policy instruction before account lookup completes', () => {
  const markup = renderToStaticMarkup(createElement(OwnerOperations, { thesisId: 'loading-account', request: () => Promise.reject(new Error('Effects do not run during server rendering')) }));
  expect(markup).toContain('Loading account');
  expect(markup).not.toContain('reserve an account pair first');
});

it('keeps unresolved and settled transactions visible while hiding expired attempts', () => {
  const attempts = [
    { id: 'unsigned', status: 'PREPARED' },
    { id: 'signed', status: 'SIGNED_REVIEW_ONLY' },
    { id: 'uncertain', status: 'UNCERTAIN' },
    { id: 'confirmed', status: 'CONFIRMED' },
    { id: 'expired', status: 'EXPIRED' },
    { id: 'failed', status: 'FAILED' },
  ] as const;
  const activity = ownerActivity(attempts);
  expect(activity.current.map(attempt => attempt.id)).toEqual(['unsigned', 'signed', 'uncertain', 'confirmed', 'failed']);
  expect(attempts).toHaveLength(6);
});

it('checks signed outcomes sequentially and stops when confirmation settles', async () => {
  vi.useFakeTimers();
  let complete: (operation: { status: 'UNCERTAIN' }) => void = () => { throw new Error('No status request'); };
  const check = vi.fn().mockImplementationOnce(() => new Promise(resolve => { complete = resolve; })).mockResolvedValueOnce({ status: 'CONFIRMED' });
  const onResult = vi.fn();
  const onFinish = vi.fn();
  watchOwnerConfirmation({ check, onResult, onFinish });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(check).toHaveBeenCalledTimes(1);
  complete({ status: 'UNCERTAIN' });
  await vi.advanceTimersByTimeAsync(1_999);
  expect(check).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(check).toHaveBeenCalledTimes(2);
  expect(onResult.mock.calls.map(([operation]) => operation.status)).toEqual(['UNCERTAIN', 'CONFIRMED']);
  expect(onFinish).toHaveBeenCalledExactlyOnceWith('settled');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(check).toHaveBeenCalledTimes(2);
});

it('ends automatic checks at 30 seconds and aborts a hung read without accepting late results', async () => {
  vi.useFakeTimers();
  let complete: (operation: { status: 'CONFIRMED' }) => void = () => { throw new Error('No status request'); };
  const check = vi.fn((signal: AbortSignal) => { expect(signal.aborted).toBe(false); return new Promise<{ status: 'CONFIRMED' }>(resolve => { complete = resolve; }); });
  const onResult = vi.fn();
  const onFinish = vi.fn();
  watchOwnerConfirmation({ check, onResult, onFinish });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(check.mock.calls[0]?.[0].aborted).toBe(true);
  expect(onFinish).toHaveBeenCalledExactlyOnceWith('pending');
  complete({ status: 'CONFIRMED' });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(onResult).not.toHaveBeenCalled();
  expect(check).toHaveBeenCalledTimes(1);
});

it('cancels status reads on unmount without reporting a result or starting another request', async () => {
  vi.useFakeTimers();
  let complete: (operation: { status: 'UNCERTAIN' }) => void = () => { throw new Error('No status request'); };
  const check = vi.fn((signal: AbortSignal) => { expect(signal.aborted).toBe(false); return new Promise<{ status: 'UNCERTAIN' }>(resolve => { complete = resolve; }); });
  const onResult = vi.fn();
  const onFinish = vi.fn();
  const cancel = watchOwnerConfirmation({ check, onResult, onFinish });
  cancel();
  expect(check.mock.calls[0]?.[0].aborted).toBe(true);
  complete({ status: 'UNCERTAIN' });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(check).toHaveBeenCalledTimes(1);
  expect(onResult).not.toHaveBeenCalled();
  expect(onFinish).not.toHaveBeenCalled();
});
