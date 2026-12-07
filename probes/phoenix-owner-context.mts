import { writeFile } from 'node:fs/promises';
import { resolveSolanaRpcUrl } from '../apps/server/src/phoenix-account.ts';
import { PhoenixOwnerReader } from '../apps/server/src/phoenix-owner-reader.ts';

// Same fixed public SDK trader as phoenix-finalized-snapshot; not an Eventual or user-owned fixture.
const owner = '83qdTjJ4rxfBSTzGsVvCqCCE6VNdYQmdjnJLdBYLTRw6';
const delegatePublicKey = 'FDbsTgp2ikh9rUGkb1hr492djsaXRLMPSZFf1jifZBCG';
const rpc = resolveSolanaRpcUrl(process.env);
if (!rpc) throw new Error('Configure a Solana RPC before this read-only probe');
try {
  const result = await new PhoenixOwnerReader(rpc).ownerOperationContext({ owner, pdaIndex: 1, delegatePublicKey });
  const output = { checkedAt: new Date().toISOString(), evidence: 'MAINNET_FINALIZED_READ_ONLY_OWNER_CONTEXT', rpc: '[configured RPC, redacted]', transactionsSubmitted: 0, owner, pdaIndex: 1, result };
  await writeFile('probes/fixtures/phoenix-owner-mainnet-context.json', JSON.stringify(output, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ evidence: output.evidence, slot: result.state.slot, usdcMint: result.exchange.usdcMint, canonicalMint: result.exchange.canonicalMint, withdrawalCapacity: result.state.withdrawalCapacity, withdrawalFeeAtoms: result.state.withdrawalFeeAtoms, queuedWithdrawalAtoms: result.state.queuedWithdrawalAtoms, withdrawalRemainingBudgetAtoms: result.state.withdrawalRemainingBudgetAtoms }) + '\n');
} catch {
  process.stderr.write('Read-only owner context failed; RPC URL and provider errors redacted.\n');
  process.exitCode = 1;
}
