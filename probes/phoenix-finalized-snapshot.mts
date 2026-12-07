import { writeFile } from 'node:fs/promises';
import { PhoenixAccountReader, resolveSolanaRpcUrl } from '../apps/server/src/phoenix-account.ts';

const rpc = resolveSolanaRpcUrl(process.env);
if (!rpc) throw new Error('Configure a Solana RPC before this read-only probe');
try {
  const result = await new PhoenixAccountReader(rpc).snapshot({ owner: '83qdTjJ4rxfBSTzGsVvCqCCE6VNdYQmdjnJLdBYLTRw6', account: 'JBUARfdh3GNpFxnMxKsxonK8Ge8796j6DD47JZfAUr5e', delegate: 'FDbsTgp2ikh9rUGkb1hr492djsaXRLMPSZFf1jifZBCG' });
  const output = { checkedAt: new Date().toISOString(), evidence: 'LIVE_READ_ONLY_NATIVE_FINALIZED_SNAPSHOT', sdk: '@ellipsis-labs/rise@0.12.1', rpc: '[configured RPC, redacted]', transactionsSubmitted: 0, result };
  await writeFile('probes/fixtures/phoenix-finalized-snapshot.json', JSON.stringify(output, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ evidence: output.evidence, source: result.snapshot.child.source, slot: result.slot, executionEnabled: false }) + '\n');
} catch {
  process.stderr.write('Read-only finalized snapshot failed; RPC URL and provider errors redacted.\n');
  process.exitCode = 1;
}
