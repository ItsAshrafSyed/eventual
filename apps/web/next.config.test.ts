import { expect, it } from 'vitest';
import config from './next.config.ts';

it('allows paced historical research to finish within the client timeout', () => {
  expect(config.experimental?.proxyTimeout).toBe(180000);
});

it('proxies to the configured API port and rejects invalid ports', async () => {
  const previous = process.env.API_PORT;
  try {
    process.env.API_PORT = '18788';
    expect(await config.rewrites?.()).toEqual([{ source: '/api/:path*', destination: 'http://127.0.0.1:18788/api/:path*' }]);
    process.env.API_PORT = 'bad';
    await expect(config.rewrites?.()).rejects.toThrow('API_PORT');
  } finally {
    if (previous === undefined) delete process.env.API_PORT;
    else process.env.API_PORT = previous;
  }
});
