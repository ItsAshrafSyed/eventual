import { AccountRole, address, isSignerRole } from '@solana/kit';
import { buildDepositIxsResolved, buildWithdrawIxsResolved, EMBER_PROGRAM_ADDRESS, PHOENIX_PROGRAM_ADDRESS, SPL_ATA_PROGRAM_ADDRESS, SPL_TOKEN_PROGRAM_ADDRESS } from '@ellipsis-labs/rise';
import type { BuildDepositIxsResolvedInput, BuildWithdrawIxsResolvedInput } from '@ellipsis-labs/rise';
import { z } from 'zod';
import type { AccountReservation } from '../../../packages/core/src/index.ts';
import { derivePhoenixThesisAccounts } from './phoenix-thesis-accounts.ts';
import { buildPhoenixOwnerPlan } from './phoenix-owner-plan.ts';

const atoms = z.string().regex(/^[1-9]\d{0,19}$/, { abort: true }).refine(value => BigInt(value) <= 0xffffffffffffffffn);
export const ownerOperationRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('initialize-funding') }),
  z.strictObject({ operation: z.literal('deposit-usdc'), amountUsdcAtoms: atoms }),
  z.strictObject({ operation: z.literal('initialize-thesis'), amountUsdcAtoms: atoms }),
  z.strictObject({ operation: z.literal('withdraw-usdc'), amountUsdcAtoms: atoms, source: z.enum(['funding','thesis-child','thesis-parent']).default('thesis-child') }),
  z.strictObject({ operation: z.literal('revoke') }),
  z.strictObject({ operation: z.literal('fund-delegate'), amountLamports: atoms }),
]);
export type OwnerOperationRequest = z.infer<typeof ownerOperationRequestSchema>;
export const ownerReviewStateSchema = z.object({ slot: z.string(), funding: z.string().nullable(), child: z.string().nullable(), parent: z.string().nullable(),
  childAuthority: z.string().nullable(), parentAuthority: z.string().nullable(), usdcAtoms: z.string(), receiptAtoms: z.string(), configuredPair: z.boolean(),
  fundingActivated: z.boolean().optional(), fundingOwnerOnly: z.boolean(), fundingFlat: z.boolean(), pairFlat: z.boolean(), withdrawalCapacity: z.string(), withdrawalFeeAtoms: z.string(), queuedWithdrawalAtoms: z.string(), withdrawalRemainingBudgetAtoms: z.string(), fundingWithdrawalReady: z.boolean(), childWithdrawalReady: z.boolean(), parentWithdrawalReady: z.boolean(), delegateLamports: z.string().nullable().default(null), delegateBalanceSlot: z.string().nullable().default(null), delegateSystemAccount: z.boolean().default(false) });
export type OwnerReviewState = z.infer<typeof ownerReviewStateSchema>;
export type OwnerOperationContext = { state: OwnerReviewState; exchange: BuildWithdrawIxsResolvedInput['exchange']; traderTokens: Pick<BuildDepositIxsResolvedInput['trader'], 'usdcTokenAccount' | 'phoenixTokenAccount'> };

export function withdrawalQuote(netUsdcAtoms: string, feeUsdcAtoms: string) {
  return { netUsdcAtoms, feeUsdcAtoms, grossCollateralAtoms: (BigInt(netUsdcAtoms) + BigInt(feeUsdcAtoms)).toString() };
}

export async function buildOwnerOperation({ account, request, context, marginCap }: { account: AccountReservation; request: OwnerOperationRequest; context: OwnerOperationContext; marginCap: string | null }) {
  const { state, exchange, traderTokens } = context;
  const pair = await derivePhoenixThesisAccounts({ owner: account.owner, pdaIndex: account.pdaIndex, childIndex: account.childIndex });
  const { owner, pdaIndex, childIndex, fundingAccount, childAccount, parentAccount } = pair;
  if (pair.childAccount !== account.account || pair.parentAccount !== account.parentAccount || pair.fundingAccount !== account.fundingAccount || String(exchange.usdcMint) === exchange.canonicalMint) throw new Error('Unsupported owner scope or USDC configuration');
  const amount = 'amountUsdcAtoms' in request ? BigInt(request.amountUsdcAtoms) : 0n;
  if (request.operation !== 'revoke' && request.operation !== 'withdraw-usdc' && request.operation !== 'fund-delegate' && (!marginCap || amount > BigInt(marginCap))) throw new Error('A current signed policy with sufficient assigned margin is required');
  switch (request.operation) {
    case 'fund-delegate': {
      if (!state.delegateSystemAccount || state.delegateLamports === null) throw new Error('Delegate must be a verified System account');
      const data = Buffer.alloc(12); data.writeUInt32LE(2); data.writeBigUInt64LE(BigInt(request.amountLamports), 4);
      return [{ programAddress: address('11111111111111111111111111111111'), accounts: [{ address: owner, role: AccountRole.WRITABLE_SIGNER }, { address: address(account.delegatePublicKey), role: AccountRole.WRITABLE }], data }];
    }
    case 'initialize-funding': {
      if (state.funding !== null) throw new Error('Funding account already exists');
      return (await buildPhoenixOwnerPlan({ exchange, request: { operation: 'initialize-parent', owner, pdaIndex: 0 } })).instructions;
    }
    case 'initialize-thesis': {
      if (state.child !== null || (pdaIndex === 0 ? state.fundingActivated !== true : state.parent !== null) || !state.fundingOwnerOnly || !state.fundingFlat || state.funding === null || BigInt(state.funding) < amount) throw new Error('A fresh account pair and sufficient owner-only funding collateral are required');
      return (await buildPhoenixOwnerPlan({ exchange, request: { operation: 'initialize-thesis', owner, pdaIndex, childIndex, delegate: account.delegatePublicKey, collateralQuoteLots: request.amountUsdcAtoms } })).instructions;
    }
    case 'revoke': {
      if (state.child === null || (pdaIndex !== 0 && state.parent === null)) throw new Error('Both mapped native accounts must exist for dual revocation');
      return (await buildPhoenixOwnerPlan({ exchange, request: { operation: 'revoke', owner, pdaIndex, childIndex } })).instructions;
    }
    case 'deposit-usdc': {
      if (!state.fundingOwnerOnly || !state.fundingFlat || state.funding === null || BigInt(state.usdcAtoms) < amount || BigInt(state.funding) + amount > BigInt(marginCap ?? 0)) throw new Error('Insufficient wallet balance or signed margin capacity; funding account must be owner-only and flat');
      if ((pdaIndex !== 0 && state.parent !== null) || state.child !== null || (pdaIndex === 0 && state.fundingActivated !== true)) throw new Error('Initial funding is supported only before thesis creation');
      return checked(buildDepositIxsResolved({ exchange, trader: { authority: owner, traderAccount: fundingAccount, ...traderTokens }, amount }).instructions, owner);
    }
    case 'withdraw-usdc': {
      // Existing receipt tokens must never cover a queued or incomplete withdrawal.
      const funding = request.source === 'funding';
      const parent = request.source === 'thesis-parent';
      const balance = funding ? state.funding : parent ? state.parent : state.child;
      const gross = BigInt(withdrawalQuote(request.amountUsdcAtoms, state.withdrawalFeeAtoms).grossCollateralAtoms);
      const ready = funding ? state.fundingWithdrawalReady : parent ? state.parentWithdrawalReady : state.childWithdrawalReady;
      if (!(funding ? state.fundingOwnerOnly && state.fundingFlat : state.configuredPair && state.pairFlat) || !ready || balance === null || BigInt(balance) < gross || BigInt(state.receiptAtoms) !== 0n || BigInt(state.withdrawalCapacity) < amount) throw new Error('Withdrawal requires flat quote-only collateral, elapsed deposit cooldown, an empty receipt ATA and immediate liquidity including the configured fee');
      const flow = buildWithdrawIxsResolved({ exchange, trader: { authority: owner, traderAccount: funding ? fundingAccount : parent ? parentAccount : childAccount, ...traderTokens }, amount });
      // Rise 0.12.1 exposes only legacy WithdrawFunds; the pinned native metadata and BPF confirm the fee variant shares its account/data layout.
      const feeInstruction = { ...flow.named.withdrawFunds, data: Buffer.concat([Buffer.from([202, 94, 94, 42, 155, 227, 88, 97]), Buffer.from(flow.named.withdrawFunds.data).subarray(8)]) };
      return checked(flow.instructions.map(ix => ix === flow.named.withdrawFunds ? feeInstruction : ix), owner);
    }
  }
}
function checked(instructions: ReturnType<typeof buildDepositIxsResolved>['instructions'], owner: string) {
  for (const ix of instructions) {
    if (![PHOENIX_PROGRAM_ADDRESS, EMBER_PROGRAM_ADDRESS, SPL_ATA_PROGRAM_ADDRESS, SPL_TOKEN_PROGRAM_ADDRESS].some(program => program === ix.programAddress) || ix.accounts.some(item => isSignerRole(item.role) && item.address !== owner)) throw new Error('Unexpected owner flow program or signer');
  }
  return instructions;
}
