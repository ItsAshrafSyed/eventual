import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ownerActivity, OwnerOperations } from './owner-operations.tsx';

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
