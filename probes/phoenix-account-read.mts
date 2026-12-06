import { writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { PhoenixAccountReader, resolveSolanaRpcUrl } from '../apps/server/src/phoenix-account.ts';

const env = z.object({
  SOLANA_RPC_URL: z.string().optional(), HELIUS_API_KEY: z.string().optional(),
  PHOENIX_INSPECT_OWNER: z.literal('83qdTjJ4rxfBSTzGsVvCqCCE6VNdYQmdjnJLdBYLTRw6'),
  PHOENIX_INSPECT_ACCOUNT: z.literal('JBUARfdh3GNpFxnMxKsxonK8Ge8796j6DD47JZfAUr5e'), PHOENIX_INSPECT_DELEGATE: z.string().optional(),
}).parse(process.env);
const url = resolveSolanaRpcUrl(env);
if (!url) throw new Error('Configure a Solana RPC before this read-only probe');
try {
  const result = await new PhoenixAccountReader(url).inspect({ owner: env.PHOENIX_INSPECT_OWNER, account: env.PHOENIX_INSPECT_ACCOUNT, ...(env.PHOENIX_INSPECT_DELEGATE ? { delegate: env.PHOENIX_INSPECT_DELEGATE } : {}) });
  const output = { checkedAt: new Date().toISOString(), evidence: 'LIVE_READ_ONLY_ACCOUNT_CONFIGURATION', sdk: '@ellipsis-labs/rise@0.12.1', rpc: '[configured RPC, redacted]', transactionsSubmitted: 0, result };
  await writeFile('probes/fixtures/phoenix-account-read.json', JSON.stringify(output, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ evidence: output.evidence, identityVerified: result.checks.identity, configurationVerified: result.configurationVerified, executionEnabled: false }) + '\n');
} catch {
  process.stderr.write('Read-only account verification failed; RPC URL and provider errors redacted.\n');
  process.exitCode = 1;
}
