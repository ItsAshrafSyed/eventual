import { isAddress } from '@solana/kit';
import { getPhoenixTraderSubaccountAddress, PHOENIX_PROGRAM_ADDRESS } from '@ellipsis-labs/rise';
import type { Authority } from '@ellipsis-labs/rise';
import { z } from 'zod';

export const phoenixAuthoritySchema = z.string().refine(isAddress, 'Invalid Solana address').transform(value => value as Authority);
export const phoenixThesisIdentitySchema = z.strictObject({ owner: phoenixAuthoritySchema, pdaIndex: z.number().int().min(1).max(100) });

export async function derivePhoenixThesisAccounts(input: { owner: string; pdaIndex: number }) {
  const { owner, pdaIndex } = phoenixThesisIdentitySchema.parse(input);
  const childIndex = 1 as const;
  const deriveTrader = (traderPdaIndex: number, subaccountIndex: number) => getPhoenixTraderSubaccountAddress({ authority: owner, traderPdaIndex, subaccountIndex, phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS });
  const [fundingAccount, parentAccount, childAccount] = await Promise.all([deriveTrader(0, 0), deriveTrader(pdaIndex, 0), deriveTrader(pdaIndex, childIndex)]);
  return { owner, pdaIndex, childIndex, fundingAccount, parentAccount, childAccount };
}
