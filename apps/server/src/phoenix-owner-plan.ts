import { isSignerRole } from '@solana/kit';
import {
  buildDelegateTraderIxResolved, buildRegisterTraderIxResolved, buildSyncParentToChildIxResolved,
  buildTransferCollateralIxResolved, buildUpdateTraderPreferenceBitsIx, TraderPreferenceToggleTarget, getPhoenixTraderSubaccountAddress, PHOENIX_PROGRAM_ADDRESS,
} from '@ellipsis-labs/rise';
import type { Authority, InstructionsWithAccountsAndData, ResolvedTransferCollateralIxInput } from '@ellipsis-labs/rise';
import { z } from 'zod';
import { derivePhoenixThesisAccounts, phoenixAuthoritySchema } from './phoenix-thesis-accounts.ts';

const thesisIdentity = { owner: phoenixAuthoritySchema, pdaIndex: z.number().int().min(0).max(100), childIndex: z.number().int().min(1).max(100) };
const positiveQuoteLots = z.string().regex(/^[1-9]\d{0,19}$/, { abort: true }).refine(value => value === BigInt(value).toString() && BigInt(value) <= (1n << 64n) - 1n, 'Quote lots must be canonical and fit in u64');

export const phoenixOwnerRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('initialize-parent'), owner: phoenixAuthoritySchema, pdaIndex: z.literal(0) }),
  z.strictObject({ operation: z.literal('initialize-thesis'), ...thesisIdentity, delegate: phoenixAuthoritySchema, collateralQuoteLots: positiveQuoteLots }),
  z.strictObject({ operation: z.literal('revoke'), ...thesisIdentity }),
]).refine(request => request.operation !== 'initialize-thesis' || request.owner !== request.delegate, { message: 'Separate delegate required', path: ['delegate'] });
export type PhoenixOwnerRequest = z.input<typeof phoenixOwnerRequestSchema>;

function ownerOnly(owner: Authority, instructions: readonly InstructionsWithAccountsAndData[]) {
  for (const instruction of instructions) {
    if (instruction.programAddress !== PHOENIX_PROGRAM_ADDRESS || instruction.accounts.some(account => isSignerRole(account.role) && account.address !== owner)) {
      throw new Error('Owner-only Phoenix instructions required');
    }
  }
  return instructions;
}

/** Construction only. Live ownership, account availability and sufficient collateral are not verified. */
export async function buildPhoenixOwnerPlan(input: { exchange: ResolvedTransferCollateralIxInput['exchange']; request: unknown }) {
  const request = phoenixOwnerRequestSchema.parse(input.request);
  const exchange = input.exchange;
  if (exchange.phoenixProgramAddress !== PHOENIX_PROGRAM_ADDRESS) throw new Error('Unsupported Phoenix program');
  const { owner, pdaIndex, operation } = request;
  if (operation === 'initialize-parent') {
    const parentAccount = await getPhoenixTraderSubaccountAddress({ authority: owner, traderPdaIndex: pdaIndex, subaccountIndex: 0, phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS });
    return { owner, pdaIndex, parentAccount, operation, instructions: ownerOnly(owner, [
      buildRegisterTraderIxResolved({ exchange, trader: { payer: owner, authority: owner, traderAccount: parentAccount }, maxPositions: 32n, traderPdaIndex: pdaIndex, traderSubaccountIndex: 0 }),
    ]) };
  }
  const thesis = await derivePhoenixThesisAccounts({ owner, pdaIndex, childIndex: request.childIndex });
  const { fundingAccount, parentAccount, childAccount, childIndex } = thesis;
  const parent = { authority: owner, traderAccount: parentAccount };
  const child = { authority: owner, traderAccount: childAccount };
  if (operation === 'revoke') {
    return { ...thesis, operation, positionAuthority: owner, instructions: ownerOnly(owner, [
      ...(pdaIndex === 0 ? [] : [buildDelegateTraderIxResolved({ exchange, trader: parent, newPositionAuthority: owner })]),
      buildDelegateTraderIxResolved({ exchange, trader: child, newPositionAuthority: owner }),
    ]) };
  }
  if (pdaIndex === 0) return { ...thesis, operation, positionAuthority: request.delegate, collateralQuoteLots: request.collateralQuoteLots, instructions: ownerOnly(owner, [
    buildRegisterTraderIxResolved({ exchange, trader: { ...child, payer: owner }, maxPositions: 1n, traderPdaIndex: 0, traderSubaccountIndex: childIndex, disableCollateralSweep: true }),
    buildSyncParentToChildIxResolved({ exchange, trader: { authority: owner, parentTraderAccount: parentAccount, childTraderAccount: childAccount } }),
    buildUpdateTraderPreferenceBitsIx({ traderWallet: owner, traderAccount: childAccount, toggles: [{ target: TraderPreferenceToggleTarget.CollateralSweep, set: false }, { target: TraderPreferenceToggleTarget.PositionAuthoritySwap, set: false }] }),
    buildTransferCollateralIxResolved({ exchange, trader: { authority: owner, srcTraderAccount: parentAccount, dstTraderAccount: childAccount }, amount: BigInt(request.collateralQuoteLots) }),
    buildDelegateTraderIxResolved({ exchange, trader: child, newPositionAuthority: request.delegate }),
  ]) };
  return { ...thesis, operation, positionAuthority: request.delegate, collateralQuoteLots: request.collateralQuoteLots, instructions: ownerOnly(owner, [
    buildRegisterTraderIxResolved({ exchange, trader: { ...parent, payer: owner }, maxPositions: 32n, traderPdaIndex: pdaIndex, traderSubaccountIndex: 0, disableCollateralSweep: true }),
    buildDelegateTraderIxResolved({ exchange, trader: parent, newPositionAuthority: request.delegate }),
    buildRegisterTraderIxResolved({ exchange, trader: { ...child, payer: owner }, maxPositions: 1n, traderPdaIndex: pdaIndex, traderSubaccountIndex: childIndex, disableCollateralSweep: true }),
    buildSyncParentToChildIxResolved({ exchange, trader: { authority: owner, parentTraderAccount: parentAccount, childTraderAccount: childAccount } }),
    buildTransferCollateralIxResolved({ exchange, trader: { authority: owner, srcTraderAccount: fundingAccount, dstTraderAccount: childAccount }, amount: BigInt(request.collateralQuoteLots) }),
  ]) };
}
