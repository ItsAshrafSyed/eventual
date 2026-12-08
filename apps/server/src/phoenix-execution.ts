import { address } from '@solana/kit';
import { phoenixAuthoritySchema, derivePhoenixThesisAccounts } from './phoenix-thesis-accounts.ts';
import { createMainnetExecutionPort } from './execution-worker.ts';
import type { NativeExecutionPort } from './execution-worker.ts';
import { createVerifiedSolanaRpc, requireNativeExposureEvidence } from './phoenix-account.ts';
import type { PhoenixAccountReader } from './phoenix-account.ts';
import type { PhoenixOwnerReader } from './phoenix-owner-reader.ts';

export function productionExecutionPort(reader: PhoenixAccountReader, ownerReader: PhoenixOwnerReader, rpcUrl: string, enabled = false, verifyPrograms?: () => Promise<void>): NativeExecutionPort {
  const rpc = createVerifiedSolanaRpc(rpcUrl);
  const assets = new Map<string, number>();
  const port = createMainnetExecutionPort(rpc, async (reservation, symbol) => {
    const identity = { owner: reservation.owner, account: reservation.account, delegate: reservation.delegatePublicKey };
    const knownAsset = assets.get(symbol);
    let observation = await reader.snapshot({ ...identity, ...(knownAsset === undefined ? {} : { assetId: knownAsset }) });
    const pair = await derivePhoenixThesisAccounts({owner: reservation.owner,pdaIndex: reservation.pdaIndex,childIndex: reservation.childIndex});
    const discovered = observation.snapshot.markets.find(item => item.symbol === symbol);
    if (!discovered) throw new Error('Unknown native Phoenix market');
    if (!assets.has(symbol)) {
      assets.set(symbol, discovered.assetId);
      observation = await reader.snapshot({ ...identity, assetId: discovered.assetId });
    }
    const { snapshot } = observation;
    const market = snapshot.markets.find(item => item.assetId === discovered.assetId && item.symbol === symbol);
    if (!market || !snapshot.parent || snapshot.parent.account !== reservation.parentAccount) throw new Error('Native account or market identity changed');
    const position = snapshot.child.positions.find(item => item.assetId === market.assetId);
    const asset = snapshot.child.nativeAssetMargins.find(item => item.assetId === market.assetId);
    const margin = snapshot.child.nativeMargin;
    let verifiedMargin = false;
    try {
      const ownerContext = await ownerReader.ownerOperationContext({ owner: reservation.owner, pdaIndex: reservation.pdaIndex, childIndex: reservation.childIndex, delegatePublicKey: reservation.delegatePublicKey });
      requireNativeExposureEvidence({ observation, assetId: market.assetId, symbol, verifiedCanonicalTokenMintKey: ownerContext.exchange.canonicalMint, now: Date.now() });
      verifiedMargin = true;
    } catch { /* Reductions do not depend on available margin; increases fail the explicit margin gate. */ }
    const hasOrders = (state: typeof snapshot.child) => state.positions.some(item => item.restingOrders && (item.restingOrders.askOrdersHead !== null || item.restingOrders.bidOrdersHead !== null)) || Boolean(state.numMarketsWithSplines || state.occupiedConditionalOrderIndices.length);
    return {
      delegateFeeLamports: (await rpc.getBalance(address(reservation.delegatePublicKey), { commitment: 'finalized', minContextSlot: BigInt(snapshot.slot) }).send({ abortSignal: AbortSignal.timeout(10000) })).value.toString(),
      account: observation.account, owner: observation.owner, delegate: observation.positionAuthority, parentAccount: reservation.parentAccount,
      slot: BigInt(snapshot.slot), receivedAt: snapshot.receivedAt, configurationVerified: observation.configurationVerified,
      market: { symbol, assetId: market.assetId, tickSize: market.tickSize, baseLotsDecimals: market.baseLotsDecimals },
      context: { exchange: snapshot.exchange, market: { marketAddress: market.marketAccount, splineCollection: market.splineCollection }, trader: { authority: phoenixAuthoritySchema.parse(reservation.owner), traderAccount: pair.childAccount, positionAuthority: phoenixAuthoritySchema.parse(observation.positionAuthority) } },
      actualPositionLots: position?.baseLots ?? '0',
      unsupportedExposure: snapshot.parent.positions.length > 0 || snapshot.child.positions.some(item => item.assetId !== market.assetId) || [snapshot.child, snapshot.parent].some(hasOrders),
      unsupportedCollateral: [snapshot.child, snapshot.parent].some(state => state.spotCollaterals.length > 0 || state.lockedDeposit !== null),
      nativeMark: asset?.kind === 'available' && asset.totals.baseLots === (position?.baseLots ?? '0') ? { kind: 'available', priceTicks: asset.totals.markPriceTicks, slot: BigInt(asset.slot), receivedAt: asset.receivedAt } : { kind: 'unavailable', reason: 'Native mark and position evidence unavailable' },
      margin: verifiedMargin && margin.kind === 'available' ? { kind: 'available', slot: BigInt(margin.slot), receivedAt: margin.receivedAt, effectiveCollateralQuoteLots: margin.totals.effectiveCollateralQuoteLots, healthy: true } : { kind: 'unavailable', reason: 'Native USDC margin verification failed' },
    };
  }, enabled, verifyPrograms);
  return { ...port, expiredTransaction: async input => {
    if ((await ownerReader.ownerFinalizedBlock()).blockHeight <= input.lastValidBlockHeight) return null;
    for (const anchorSlot of [...new Set(input.anchors)]) {
      const lowerBoundSlot = await ownerReader.ownerBlockhashSlot({ anchorSlot, blockhash: input.blockhash, lastValidBlockHeight: input.lastValidBlockHeight });
      if (lowerBoundSlot === null) continue;
      const proof = await ownerReader.ownerExpiredTransaction({ lowerBoundSlot, blockhash: input.blockhash, lastValidBlockHeight: input.lastValidBlockHeight, transactionId: input.transactionId });
      return proof ? { ...proof, lowerBoundSlot } : null;
    }
    return null;
  } };
}
