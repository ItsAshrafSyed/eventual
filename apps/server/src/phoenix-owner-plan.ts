import { isAddress, isSignerRole } from '@solana/kit';
import {
  buildDelegateTraderIxResolved, buildRegisterTraderIxResolved, buildSyncParentToChildIxResolved,
  buildTransferCollateralIxResolved, buildUpdateTraderPreferenceBitsIx, getPhoenixTraderSubaccountAddress,
  PHOENIX_PROGRAM_ADDRESS, phoenixInstructionAddresses, TraderPreferenceToggleTarget,
} from '@ellipsis-labs/rise';
import type { Authority, InstructionsWithAccountsAndData, ResolvedTransferCollateralIxInput } from '@ellipsis-labs/rise';
import { z } from 'zod';

const authority = z.string().refine(isAddress, 'Invalid Solana address').transform(value => value as Authority);
const identity = { owner: authority, pdaIndex: z.number().int().min(0).max(255) };
const childIndex = z.number().int().min(1).max(100);
const positiveQuoteLots = z.string().regex(/^[1-9]\d{0,19}$/, { abort: true }).refine(value => value === BigInt(value).toString() && BigInt(value) <= (1n << 64n) - 1n, 'Quote lots must be canonical and fit in u64');

export const phoenixOwnerRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('initialize-parent'), ...identity }),
  z.strictObject({ operation: z.literal('initialize-thesis'), ...identity, childIndex, delegate: authority, collateralQuoteLots: positiveQuoteLots }),
  z.strictObject({ operation: z.literal('revoke'), ...identity, childIndex }),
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
  const deriveTrader = (subaccountIndex: number) => getPhoenixTraderSubaccountAddress({ authority: owner, traderPdaIndex: pdaIndex, subaccountIndex, phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS });
  const parentAccount = await deriveTrader(0);
  const parent = { owner, pdaIndex, parentAccount };
  if (operation === 'initialize-parent') {
    return { ...parent, operation, instructions: ownerOnly(owner, [
      buildRegisterTraderIxResolved({ exchange, trader: { payer: owner, authority: owner, traderAccount: parentAccount }, maxPositions: 32n, traderPdaIndex: pdaIndex, traderSubaccountIndex: 0 }),
    ]) };
  }
  const childAccount = await deriveTrader(request.childIndex);
  const child = { ...parent, childIndex: request.childIndex, childAccount };
  const trader = { authority: owner, traderAccount: childAccount };
  if (operation === 'revoke') {
    return { ...child, operation, positionAuthority: owner, instructions: ownerOnly(owner, [
      buildDelegateTraderIxResolved({ exchange, trader, newPositionAuthority: owner }),
    ]) };
  }
  return { ...child, operation, positionAuthority: request.delegate, collateralQuoteLots: request.collateralQuoteLots, instructions: ownerOnly(owner, [
    buildRegisterTraderIxResolved({ exchange, trader: { ...trader, payer: owner }, maxPositions: 1n, traderPdaIndex: pdaIndex, traderSubaccountIndex: request.childIndex, disableCollateralSweep: true }),
    buildSyncParentToChildIxResolved({ exchange, trader: { authority: owner, parentTraderAccount: parentAccount, childTraderAccount: childAccount } }),
    // Parent sync can change preferences. Restore both restrictions before funding and delegation.
    buildUpdateTraderPreferenceBitsIx({ ...phoenixInstructionAddresses(exchange), traderWallet: owner, traderAccount: childAccount,
      toggles: [{ target: TraderPreferenceToggleTarget.CollateralSweep, set: false }, { target: TraderPreferenceToggleTarget.PositionAuthoritySwap, set: false }] }),
    buildTransferCollateralIxResolved({ exchange, trader: { authority: owner, srcTraderAccount: parentAccount, dstTraderAccount: childAccount }, amount: BigInt(request.collateralQuoteLots) }),
    buildDelegateTraderIxResolved({ exchange, trader, newPositionAuthority: request.delegate }),
  ]) };
}
