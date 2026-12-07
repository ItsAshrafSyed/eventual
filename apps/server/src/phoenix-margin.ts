import { AccountRole, getBase64EncodedWireTransaction, getTransactionDecoder } from '@solana/kit';
import type { Blockhash } from '@solana/kit';
import {
  buildHawkeyeViewMarginIx, buildHawkeyeViewMarginForAssetIx, decodeHawkeyeReturnData,
  encodeHawkeyeSimulationTransaction, HAWKEYE_DISCRIMINANTS, HAWKEYE_PROGRAM_ADDRESS,
  HAWKEYE_RETURN_VERSION, HAWKEYE_SIMULATION_FEE_PAYER,
} from '@ellipsis-labs/rise';
import type { HawkeyeTraderViewAccounts, HawkeyeIx, HawkeyeMarginReturn, HawkeyeAssetReturn } from '@ellipsis-labs/rise';
import { z } from 'zod';

type SerializedQuantities<T> = { [K in keyof T]: T[K] extends bigint ? string : T[K] };
export type NativePortfolioTotals = SerializedQuantities<HawkeyeMarginReturn>;
export type NativeAssetTotals = SerializedQuantities<HawkeyeAssetReturn>;
export type NativeMarginUnavailable = {
  kind: 'unavailable'; account: string; reason: string;
};
type NativeMarginAvailable<T> = {
  kind: 'available'; account: string; program: typeof HAWKEYE_PROGRAM_ADDRESS;
  commitment: 'finalized'; slot: string; receivedAt: number; totals: T;
};
export type NativeMargin = NativeMarginAvailable<NativePortfolioTotals> | NativeMarginUnavailable;
export type NativeAssetMargin = (NativeMarginAvailable<NativeAssetTotals> | NativeMarginUnavailable) & { assetId: number; symbol: string };

const u64 = z.bigint().nonnegative().max(0xffffffffffffffffn);
export const nativeMarginBlockhashSchema = z.object({ context: z.object({ slot: u64 }), value: z.object({ blockhash: z.string(), lastValidBlockHeight: u64 }) });
const returnSchema = z.object({
  context: z.object({ slot: u64 }),
  value: z.object({ err: z.literal(null), returnData: z.object({
    programId: z.literal(HAWKEYE_PROGRAM_ADDRESS),
    data: z.tuple([z.string().min(1).max(172), z.literal('base64')]),
  }) }),
});

export function verifyNativeMarginInstruction(instruction: HawkeyeIx, accounts: HawkeyeTraderViewAccounts, assetId?: number) {
  const expected: string[] = [accounts.phoenixProgramAddress, accounts.globalConfigurationAddress, ...accounts.globalTraderIndex, ...accounts.activeTraderBuffer, accounts.perpAssetMap, accounts.traderAccount];
  const data = Buffer.alloc(assetId === undefined ? 8 : 16);
  const discriminant = HAWKEYE_DISCRIMINANTS[assetId === undefined ? 'VIEW_MARGIN' : 'VIEW_MARGIN_FOR_ASSET'];
  if (!discriminant) throw new Error('Missing Hawkeye view discriminant');
  data.set(discriminant);
  if (assetId !== undefined) data.writeUInt32LE(assetId, 8);
  if (instruction.programAddress !== HAWKEYE_PROGRAM_ADDRESS || !data.equals(Buffer.from(instruction.data))
    || new Set(expected).size !== expected.length || expected.includes(HAWKEYE_SIMULATION_FEE_PAYER)
    || instruction.accounts.length !== expected.length
    || instruction.accounts.some((account, index) => account.address !== expected[index] || account.role !== AccountRole.READONLY)) {
    throw new Error('Hawkeye view instruction is not the expected read-only account scope');
  }
}

export function nativeMarginWire(accounts: HawkeyeTraderViewAccounts, lifetime: { blockhash: Blockhash; lastValidBlockHeight: bigint }, assetId?: number) {
  const instruction = assetId === undefined
    ? buildHawkeyeViewMarginIx(accounts)
    : buildHawkeyeViewMarginForAssetIx({ ...accounts, assetId });
  verifyNativeMarginInstruction(instruction, accounts, assetId);
  const wire = encodeHawkeyeSimulationTransaction({ instruction, ...lifetime });
  const bytes = Buffer.from(wire, 'base64');
  if (bytes.length > 1232 || bytes.toString('base64') !== wire) throw new Error('Invalid Hawkeye simulation transaction');
  const transaction = getTransactionDecoder().decode(bytes);
  if (Object.values(transaction.signatures).some(signature => signature !== null)) throw new Error('Hawkeye simulation must be unsigned');
  return getBase64EncodedWireTransaction(transaction);
}

function readReturn(response: unknown, minimum: bigint, assetId?: number) {
  const result = returnSchema.parse(response);
  if (result.context.slot < minimum) throw new Error('Hawkeye simulation context went backwards');
  const encoded = result.value.returnData.data[0];
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length !== (assetId === undefined ? 112 : 128) || bytes.toString('base64') !== encoded) throw new Error('Invalid Hawkeye return payload');
  const decoded = decodeHawkeyeReturnData(bytes);
  if ((decoded.kind !== 'view_margin' && decoded.kind !== 'view_margin_for_asset')
    || decoded.version !== HAWKEYE_RETURN_VERSION || decoded.version !== 1
    || decoded.riskState.label === 'unknown' || decoded.riskTier.label === 'unknown'
    || (bytes[14] !== 0 && bytes[14] !== 1)) throw new Error('Unsupported Hawkeye margin return');
  return { decoded, slot: result.context.slot.toString() };
}

function projectPortfolio(value: HawkeyeMarginReturn): NativePortfolioTotals {
  return {
    ...value, collateralQuoteLots: value.collateralQuoteLots.toString(), effectiveCollateralQuoteLots: value.effectiveCollateralQuoteLots.toString(),
    freeCollateralQuoteLots: value.freeCollateralQuoteLots.toString(), withdrawableCollateralQuoteLots: value.withdrawableCollateralQuoteLots.toString(),
    initialMarginQuoteLots: value.initialMarginQuoteLots.toString(), maintenanceMarginQuoteLots: value.maintenanceMarginQuoteLots.toString(),
    cancelMarginQuoteLots: value.cancelMarginQuoteLots.toString(), backstopMarginQuoteLots: value.backstopMarginQuoteLots.toString(),
    highRiskMarginQuoteLots: value.highRiskMarginQuoteLots.toString(), unrealizedPnlQuoteLots: value.unrealizedPnlQuoteLots.toString(),
    discountedUnrealizedPnlQuoteLots: value.discountedUnrealizedPnlQuoteLots.toString(), unsettledFundingQuoteLots: value.unsettledFundingQuoteLots.toString(),
  };
}
function projectAsset(value: HawkeyeAssetReturn): NativeAssetTotals {
  return {
    ...value, baseLots: value.baseLots.toString(), virtualQuoteLots: value.virtualQuoteLots.toString(),
    markPriceTicks: value.markPriceTicks.toString(), entryPriceQuoteLotsPerBaseLot: value.entryPriceQuoteLotsPerBaseLot.toString(),
    positionValueQuoteLots: value.positionValueQuoteLots.toString(), unrealizedPnlQuoteLots: value.unrealizedPnlQuoteLots.toString(),
    discountedUnrealizedPnlQuoteLots: value.discountedUnrealizedPnlQuoteLots.toString(), unsettledFundingQuoteLots: value.unsettledFundingQuoteLots.toString(),
    initialMarginQuoteLots: value.initialMarginQuoteLots.toString(), maintenanceMarginQuoteLots: value.maintenanceMarginQuoteLots.toString(),
    cancelMarginQuoteLots: value.cancelMarginQuoteLots.toString(), backstopMarginQuoteLots: value.backstopMarginQuoteLots.toString(),
    highRiskMarginQuoteLots: value.highRiskMarginQuoteLots.toString(),
  };
}

export function decodeNativePortfolio({ response, minimum, account, receivedAt }: { response: unknown; minimum: bigint; account: string; receivedAt: number }): NativeMarginAvailable<NativePortfolioTotals> {
  const { decoded, slot } = readReturn(response, minimum);
  if (decoded.kind !== 'view_margin') throw new Error('Expected Hawkeye portfolio margin');
  return { kind: 'available', account, program: HAWKEYE_PROGRAM_ADDRESS, commitment: 'finalized', slot, receivedAt, totals: projectPortfolio(decoded) };
}
export function decodeNativeAsset({ response, minimum, account, receivedAt, assetId, symbol }: { response: unknown; minimum: bigint; account: string; receivedAt: number; assetId: number; symbol: string }): NativeMarginAvailable<NativeAssetTotals> & { assetId: number; symbol: string } {
  const { decoded, slot } = readReturn(response, minimum, assetId);
  if (decoded.kind !== 'view_margin_for_asset' || decoded.assetId !== assetId) throw new Error('Expected bound Hawkeye asset margin');
  return { kind: 'available', account, program: HAWKEYE_PROGRAM_ADDRESS, commitment: 'finalized', slot, receivedAt, assetId, symbol, totals: projectAsset(decoded) };
}
