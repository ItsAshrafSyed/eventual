export class ApiResponseError extends Error {
  readonly retryAt: number | null;
  constructor(message: string, retryAt: number | null = null) { super(message); this.retryAt = retryAt; }
}
export function confirmedSessionOwner(result: PromiseSettledResult<{ owner: string | null }>): string | null | undefined {
  return result.status === 'fulfilled' ? result.value.owner : undefined;
}
export async function readApiResponse(response: Response): Promise<unknown> {
  const body: unknown = await response.json().catch(() => {
    throw new Error('Service unavailable. Try again shortly.');
  });
  if (!response.ok) {
    const header = response.headers.get('retry-after');
    const retryAt = header ? Number.isFinite(Number(header)) ? Date.now() + Number(header) * 1000 : Date.parse(header) : null;
    throw new ApiResponseError(body && typeof body === 'object' && 'error' in body && typeof body.error === 'string' ? body.error : `Request failed (${response.status}). Try again shortly.`, retryAt !== null && Number.isFinite(retryAt) ? retryAt : null);
  }
  return body;
}
