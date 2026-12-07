import assert from 'node:assert/strict';
import { PhoenixAccountReader, resolveSolanaRpcUrl } from '../apps/server/src/phoenix-account.ts';

try {
  const url = resolveSolanaRpcUrl(process.env);
  assert(url, 'Configure a Solana RPC');
  const owner = '83qdTjJ4rxfBSTzGsVvCqCCE6VNdYQmdjnJLdBYLTRw6';
  const account = 'JBUARfdh3GNpFxnMxKsxonK8Ge8796j6DD47JZfAUr5e';
  const { snapshot } = await new PhoenixAccountReader(url).snapshot({ owner, account });
  assert(snapshot.child.nativeMargin.kind === 'available');
  assert(BigInt(snapshot.child.nativeMargin.slot) >= BigInt(snapshot.slot));
  console.log(JSON.stringify({ evidence: 'LIVE_READ_ONLY_PRODUCTION_MARGIN', transactionsSubmitted: 0, positionSlot: snapshot.slot, positionReceivedAt: snapshot.receivedAt, account, quoteCollateralLots: snapshot.child.quoteCollateralLots, canonicalTokenMintKey: snapshot.canonicalTokenMintKey, nativeMargin: snapshot.child.nativeMargin, note: 'Separate finalized bank observations; not order affordability.' }, null, 2));
} catch {
  console.error('Production read-only margin probe failed; RPC endpoint and raw errors redacted.');
  process.exitCode = 1;
}
