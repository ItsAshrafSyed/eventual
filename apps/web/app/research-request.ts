import { ApiResponseError, readApiResponse } from './api-response';

const pending = new Map<string, Promise<unknown>>();
let retryAt = 0;
export async function researchRequest<T>(path: string, body?: unknown): Promise<T> {
  const serialized = body === undefined ? undefined : JSON.stringify(body), key = `${path}:${serialized ?? ''}`;
  const existing = pending.get(key); if (existing) return existing as Promise<T>;
  if (Date.now() < retryAt) throw new ApiResponseError('Historical provider is cooling down. Please wait before retrying.', retryAt);
  const job = (async () => {
    try {
      return await readApiResponse(await fetch(`/api/research/${path}`, { ...(serialized === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: serialized }), signal: AbortSignal.timeout(180000) }));
    } catch (error) {
      if (error instanceof ApiResponseError && error.retryAt) retryAt = Math.max(retryAt, error.retryAt);
      throw error;
    } finally { pending.delete(key); }
  })();
  pending.set(key, job); return job as Promise<T>;
}
