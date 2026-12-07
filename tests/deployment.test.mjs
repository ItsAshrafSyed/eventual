import { afterEach, expect, it, vi } from 'vitest';
import config from '../apps/web/next.config.ts';

afterEach(() => vi.unstubAllEnvs());

async function rewrites() {
  if (!config.rewrites) throw new Error('API rewrite is required');
  return config.rewrites();
}

it('proxies the existing API path to the hosted backend', async () => {
  vi.stubEnv('API_ORIGIN', 'https://eventual-api.up.railway.app');
  expect(await rewrites()).toEqual([{ source: '/api/:path*', destination: 'https://eventual-api.up.railway.app/api/:path*' }]);
});

it.each(['http://example.com', 'https://user:pass@example.com', 'https://example.com/api', 'https://example.com/', 'https://example.com?key=secret'])('rejects unsafe or ambiguous API origins: %s', async origin => {
  vi.stubEnv('API_ORIGIN', origin);
  await expect(rewrites()).rejects.toThrow();
});

it('fails a Vercel deployment without a backend instead of using localhost', async () => {
  vi.stubEnv('API_ORIGIN', '');
  vi.stubEnv('VERCEL', '1');
  await expect(rewrites()).rejects.toThrow('Set API_ORIGIN');
});

it('preserves the local API proxy', async () => {
  vi.stubEnv('API_ORIGIN', '');
  vi.stubEnv('VERCEL', '');
  vi.stubEnv('API_PORT', '8787');
  expect(await rewrites()).toEqual([{ source: '/api/:path*', destination: 'http://127.0.0.1:8787/api/:path*' }]);
});
