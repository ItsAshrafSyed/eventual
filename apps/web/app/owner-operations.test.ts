import { expect, it } from 'vitest';
import { ownerActivity } from './owner-operations.tsx';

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
