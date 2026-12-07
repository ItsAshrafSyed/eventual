import { afterEach, expect, it, vi } from 'vitest';
import { startHostedDemo } from './hosted-demo-entry.ts';

afterEach(() => vi.unstubAllEnvs());

it.each(['SOLANA_RPC_URL', 'HELIUS_API_KEY', 'JUPITER_API_KEY', 'DELEGATE_MASTER_KEY', 'DATABASE_PATH', 'SIMULATION_DATABASE_PATH'])('rejects inherited production configuration: %s', async key => {
  vi.stubEnv(key, 'must-not-reach-a-native-demo');
  const factory = vi.fn(async () => { throw new Error('Native factory must not start'); });
  await expect(startHostedDemo(factory)).rejects.toThrow('must not inherit production configuration');
  expect(factory).not.toHaveBeenCalled();
});
