import { afterEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ownerActivity, OwnerOperations, watchOwnerConfirmation } from './owner-operations.tsx';

afterEach(() => vi.useRealTimers());

it('shows loading instead of a missing-policy instruction before account lookup completes', () => {
  const markup = renderToStaticMarkup(createElement(OwnerOperations, { thesisId: 'loading-account', request: () => Promise.reject(new Error('Effects do not run during server rendering')) }));
  expect(markup).toContain('Loading account');
  expect(markup).not.toContain('reserve an account pair first');
});

it('keeps every unresolved transaction visible while collapsing only expired attempts', () => {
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
  expect(activity.expired.map(attempt => attempt.id)).toEqual(['expired']);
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
