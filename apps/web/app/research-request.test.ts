import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
it('shares identical in-flight research and permits a fresh explicit rerun', async () => {
  let finish: ((response: Response) => void) | undefined;
  const fetcher = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal('fetch', fetcher);
  const { researchRequest } = await import('./research-request');
  const first = researchRequest('reactions', { marketId: 'POLY-1' }), second = researchRequest('reactions', { marketId: 'POLY-1' });
  finish?.(Response.json({ valid: true }));
  expect(await first).toEqual(await second); expect(fetcher).toHaveBeenCalledTimes(1);
  const third = researchRequest('reactions', { marketId: 'POLY-1' }); finish?.(Response.json({ valid: true })); await third;
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it('blocks requests across research panels during a provider cooldown', async () => {
  const fetcher = vi.fn(async () => Response.json({ error: 'Rate limited' }, { status: 503, headers: { 'retry-after': '60' } }));
  vi.stubGlobal('fetch', fetcher);
  const { researchRequest } = await import('./research-request');
  await expect(researchRequest('reactions', {})).rejects.toThrow('Rate limited');
  await expect(researchRequest('backtest', {})).rejects.toThrow('cooling down');
  expect(fetcher).toHaveBeenCalledTimes(1);
});
