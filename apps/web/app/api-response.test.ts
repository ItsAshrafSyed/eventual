import { expect, it } from 'vitest';
import { ApiResponseError, confirmedSessionOwner, readApiResponse } from './api-response';

it('preserves API validation errors and successful responses', async () => {
  expect(await readApiResponse(Response.json({ valid: false, reason: 'Stale' }))).toEqual({ valid: false, reason: 'Stale' });
  await expect(readApiResponse(Response.json({ error: 'Policy expired' }, { status: 409 }))).rejects.toThrow('Policy expired');
});
it('distinguishes an unavailable session check from a confirmed sign-out', () => {
  expect(confirmedSessionOwner({ status: 'rejected', reason: new Error('Proxy reset') })).toBeUndefined();
  expect(confirmedSessionOwner({ status: 'fulfilled', value: { owner: null } })).toBeNull();
  expect(confirmedSessionOwner({ status: 'fulfilled', value: { owner: 'verified-wallet' } })).toBe('verified-wallet');
});
it('exposes Retry-After deadlines without leaking provider response bodies', async () => {
  const before = Date.now();
  try { await readApiResponse(Response.json({ error: 'Provider rate limit' }, { status: 503, headers: { 'retry-after': '45' } })); throw new Error('Expected failure'); }
  catch (error) { expect(error).toBeInstanceOf(ApiResponseError); if (error instanceof ApiResponseError) { expect(error.retryAt).toBeGreaterThanOrEqual(before + 45000); expect(error.message).toBe('Provider rate limit'); } }
});
it('reports proxy failures without exposing HTML or parser internals', async () => {
  await expect(readApiResponse(new Response('Internal Server Error', { status: 500 }))).rejects.toThrow('Service unavailable. Try again shortly.');
  await expect(readApiResponse(Response.json({}, { status: 502 }))).rejects.toThrow('Request failed (502)');
});
