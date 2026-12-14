import type { NextConfig } from 'next';

// Next runs from apps/web; the API reads the workspace's root environment file.
try { process.loadEnvFile(new URL('../../.env', import.meta.url)); }
catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }

const config: NextConfig = {
  poweredByHeader: false,
  experimental: { proxyTimeout: 180000 },
  async rewrites() {
    if (process.env.API_ORIGIN) {
      const origin = new URL(process.env.API_ORIGIN);
      if (origin.protocol !== 'https:' || origin.origin !== process.env.API_ORIGIN) throw new Error('API_ORIGIN must be an HTTPS origin without credentials, path or trailing slash');
      return [{ source: '/api/:path*', destination: `${origin.origin}/api/:path*` }];
    }
    if (process.env.VERCEL) throw new Error('Set API_ORIGIN to the Railway HTTPS origin before deploying');
    const port = Number(process.env.API_PORT ?? '8787');
    if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error('API_PORT must be an integer between 1024 and 65535');
    return [{ source: '/api/:path*', destination: `http://127.0.0.1:${port}/api/:path*` }];
  },
};
export default config;
