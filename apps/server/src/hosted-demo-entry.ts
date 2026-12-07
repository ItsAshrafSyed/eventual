import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { z } from 'zod';
import { createHostedDemo } from './hosted-demo.ts';
import { createLocalDemo } from './local-demo.ts';
import type { LocalRuntime } from './local-demo.ts';
import type { Store } from './store.ts';

export async function startHostedDemo(factory: (store: Store) => Promise<LocalRuntime>) {
  for (const key of ['SOLANA_RPC_URL', 'HELIUS_API_KEY', 'JUPITER_API_KEY', 'DELEGATE_MASTER_KEY', 'DATABASE_PATH', 'SIMULATION_DATABASE_PATH']) {
    if (process.env[key]) throw new Error('Hosted native simulation must not inherit production configuration');
  }
  const env = z.object({
    APP_ORIGIN: z.string().url(),
    API_PORT: z.coerce.number().int().min(1024).max(65535).default(8787),
    EVENTUAL_LOCAL_DEMO_RUNTIME: z.string().includes('eventual-local-demo-rise-'),
    EVENTUAL_DEMO_MAX_SESSIONS: z.coerce.number().int().min(1).max(2).default(1),
  }).parse(process.env);
  const hosted = createHostedDemo({ origin: env.APP_ORIGIN, maxSessions: env.EVENTUAL_DEMO_MAX_SESSIONS, create: async () => {
    const directory = await mkdtemp(join(env.EVENTUAL_LOCAL_DEMO_RUNTIME, 'browser-'));
    try {
      const demo = await createLocalDemo(factory, { path: join(directory, 'simulation.sqlite'), origin: env.APP_ORIGIN, hosted: true });
      return { fetch: (request: Request) => demo.app.fetch(request), close: async () => { await demo.close(); await rm(directory, { recursive: true, force: true }); } };
    } catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
  } });
  const server = serve({ fetch: hosted.app.fetch, hostname: '0.0.0.0', port: env.API_PORT });
  await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  process.stdout.write(JSON.stringify({ event: 'hosted_native_demo_started', port: env.API_PORT, mode: 'simulation', maxSessions: env.EVENTUAL_DEMO_MAX_SESSIONS, externalTransactionsSubmitted: 0 }) + '\n');
  await new Promise<void>(resolve => {
    let stopping = false;
    const stop = () => { if (stopping) return; stopping = true; server.close(() => { void hosted.close().then(resolve); }); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
  });
}
