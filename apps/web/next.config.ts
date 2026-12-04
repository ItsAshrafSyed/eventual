import type { NextConfig } from 'next';

// Next runs from apps/web; the API reads the workspace's root environment file.
try { process.loadEnvFile(new URL('../../.env', import.meta.url)); }
catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }

const config: NextConfig = {
  poweredByHeader: false,
  async rewrites() {
    const port = Number(process.env.API_PORT ?? '8787');
    if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error('API_PORT must be an integer between 1024 and 65535');
    return [{ source: '/api/:path*', destination: `http://127.0.0.1:${port}/api/:path*` }];
  },
};
export default config;
