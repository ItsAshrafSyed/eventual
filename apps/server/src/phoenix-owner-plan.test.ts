import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { address, getAddressEncoder, getProgramDerivedAddress, isSignerRole } from '@solana/kit';
import {
  getDelegateTraderDecoder, getRegisterTraderInstructionDecoder, getSyncParentToChildDecoder,
  getTransferCollateralDecoder,
  PHOENIX_GLOBAL_CONFIGURATION_ADDRESS, PHOENIX_LOG_AUTHORITY_ADDRESS, PHOENIX_PROGRAM_ADDRESS,
  TRADER_PREFERENCE_DISABLE_COLLATERAL_SWEEP,
} from '@ellipsis-labs/rise';
import type { ResolvedTransferCollateralIxInput } from '@ellipsis-labs/rise';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { buildPhoenixOwnerPlan } from './phoenix-owner-plan.ts';
import type { PhoenixOwnerRequest } from './phoenix-owner-plan.ts';
import { derivePhoenixThesisAccounts } from './phoenix-thesis-accounts.ts';

const require = createRequire(import.meta.url);
const pubkey = z.string().transform(value => address(value));
const fixture = z.object({
  actors: z.array(z.object({ name: z.string(), pubkey, traderAccount: pubkey })),
  addresses: z.object({ perpAssetMap: pubkey, globalTraderIndex: z.array(pubkey).nonempty(), activeTraderBuffer: z.array(pubkey).nonempty() }),
}).parse(JSON.parse(readFileSync(require.resolve('@ellipsis-labs/rise/test-fixtures/default-localnet.json'), 'utf8')));
const actor = fixture.actors.find(value => value.name === 'taker0');
const delegateActor = fixture.actors.find(value => value.name === 'taker1');
if (!actor || !delegateActor) throw new Error('Official fixture actors missing');
const owner = actor.pubkey;
const delegate = delegateActor.pubkey;
const exchange = {
  phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS, logAuthorityAddress: PHOENIX_LOG_AUTHORITY_ADDRESS,
  globalConfigurationAddress: PHOENIX_GLOBAL_CONFIGURATION_ADDRESS, ...fixture.addresses,
} as ResolvedTransferCollateralIxInput['exchange'];
const thesis = {
  operation: 'initialize-thesis', owner, pdaIndex: 1, childIndex: 1, delegate, collateralQuoteLots: '9007199254740993',
} satisfies PhoenixOwnerRequest;
const plan = (request: unknown) => buildPhoenixOwnerPlan({ exchange, request });

async function expectedTrader(pdaIndex: number, index: number) {
  const [derived] = await getProgramDerivedAddress({ programAddress: PHOENIX_PROGRAM_ADDRESS,
    seeds: ['trader', getAddressEncoder().encode(owner), new Uint8Array([pdaIndex]), new Uint8Array([index])] });
  return derived;
}

function signers(instruction: Awaited<ReturnType<typeof plan>>['instructions'][number]) {
  expect(instruction.programAddress).toBe(PHOENIX_PROGRAM_ADDRESS);
  return instruction.accounts.filter(account => isSignerRole(account.role)).map(account => account.address);
}

describe('owner-only Phoenix instruction plans', () => {
  it('derives the 32-position base funding account without funding or delegation', async () => {
    const result = await plan({ operation: 'initialize-parent', owner, pdaIndex: 0 });
    expect(result.operation).toBe('initialize-parent');
    expect(result.owner).toBe(owner);
    expect(result.parentAccount).toBe(actor.traderAccount);
    expect(result.parentAccount).toBe(await expectedTrader(0, 0));
    expect(result).not.toHaveProperty('childAccount');
    expect(result.instructions).toHaveLength(1);
    const [register] = result.instructions;
    if (!register) throw new Error('Missing registration');
    expect(getRegisterTraderInstructionDecoder().decode(register.data)).toEqual({ maxPositions: 32n, traderPreferenceBits: 0, traderPdaIndex: 0, subaccountIndex: 0 });
    expect(register.accounts.map(account => account.address).slice(3, 6)).toEqual([owner, owner, result.parentAccount]);
    expect(signers(register)).toEqual([owner]);
  });

  it('registers and delegates a fresh restricted parent, registers and syncs its child, then funds the child from the base account', async () => {
    const result = await plan(thesis);
    if (result.operation !== 'initialize-thesis') throw new Error('Unexpected plan');
    expect(result.fundingAccount).toBe(actor.traderAccount);
    expect(result.parentAccount).toBe(await expectedTrader(1, 0));
    expect(result.childAccount).toBe(await expectedTrader(1, 1));
    expect(result.childIndex).toBe(1);
    expect(new Set([result.fundingAccount, result.parentAccount, result.childAccount]).size).toBe(3);
    expect(result.positionAuthority).toBe(delegate);
    expect(result.collateralQuoteLots).toBe(thesis.collateralQuoteLots);
    expect(result.instructions).toHaveLength(5);
    const [registerParent, delegation, registerChild, sync, transfer] = result.instructions;
    if (!registerParent || !delegation || !registerChild || !sync || !transfer) throw new Error('Missing setup instruction');
    expect(getRegisterTraderInstructionDecoder().decode(registerParent.data)).toEqual({ maxPositions: 32n, traderPreferenceBits: TRADER_PREFERENCE_DISABLE_COLLATERAL_SWEEP, traderPdaIndex: 1, subaccountIndex: 0 });
    expect(registerParent.accounts.map(account => account.address).slice(3, 6)).toEqual([owner, owner, result.parentAccount]);
    expect(getDelegateTraderDecoder().decode(delegation.data)).toBeUndefined();
    expect(delegation.accounts.map(account => account.address).slice(3, 6)).toEqual([owner, result.parentAccount, delegate]);
    expect(getRegisterTraderInstructionDecoder().decode(registerChild.data)).toEqual({ maxPositions: 1n, traderPreferenceBits: TRADER_PREFERENCE_DISABLE_COLLATERAL_SWEEP, traderPdaIndex: 1, subaccountIndex: 1 });
    expect(registerChild.accounts.map(account => account.address).slice(3, 6)).toEqual([owner, owner, result.childAccount]);
    expect(getSyncParentToChildDecoder().decode(sync.data)).toBeUndefined();
    expect(sync.accounts.map(account => account.address).slice(3, 6)).toEqual([owner, result.parentAccount, result.childAccount]);
    expect(getTransferCollateralDecoder().decode(transfer.data)).toBe(9007199254740993n);
    expect(transfer.accounts.map(account => account.address).slice(3, 6)).toEqual([owner, result.fundingAccount, result.childAccount]);
    expect(result.instructions.map(signers)).toEqual([[owner], [owner], [owner], [], [owner]]);
  });

  it('accepts the last namespace and the full unsigned 64-bit funding amount exactly', async () => {
    const result = await plan({ ...thesis, pdaIndex: 100, collateralQuoteLots: '18446744073709551615' });
    if (result.operation !== 'initialize-thesis') throw new Error('Unexpected plan');
    expect(result.parentAccount).toBe(await expectedTrader(100, 0));
    expect(result.childAccount).toBe(await expectedTrader(100, 1));
    expect(result.fundingAccount).toBe(await expectedTrader(0, 0));
    const transfer = result.instructions[4];
    if (!transfer) throw new Error('Missing funding instruction');
    expect(getTransferCollateralDecoder().decode(transfer.data)).toBe(18446744073709551615n);
  });

  it('revokes by restoring both parent and child position authority to the owner, without moving funds', async () => {
    const result = await plan({ operation: 'revoke', owner, pdaIndex: 1, childIndex: 1 });
    if (result.operation !== 'revoke') throw new Error('Unexpected plan');
    expect(result.parentAccount).toBe(await expectedTrader(1, 0));
    expect(result.childAccount).toBe(await expectedTrader(1, 1));
    expect(result.positionAuthority).toBe(owner);
    expect(result).not.toHaveProperty('collateralQuoteLots');
    expect(result.instructions).toHaveLength(2);
    const [revokeParent, revokeChild] = result.instructions;
    if (!revokeParent || !revokeChild) throw new Error('Missing revoke instruction');
    expect(getDelegateTraderDecoder().decode(revokeParent.data)).toBeUndefined();
    expect(getDelegateTraderDecoder().decode(revokeChild.data)).toBeUndefined();
    expect(revokeParent.accounts.map(account => account.address).slice(3, 6)).toEqual([owner, result.parentAccount, owner]);
    expect(revokeChild.accounts.map(account => account.address).slice(3, 6)).toEqual([owner, result.childAccount, owner]);
    expect(result.instructions.map(signers)).toEqual([[owner], [owner]]);
  });

  it('rejects malformed and overriding requests before creating a plan', async () => {
    for (const invalid of [
      null, { ...thesis, operation: 'withdraw' }, { ...thesis, owner: 'invalid' }, { ...thesis, delegate: '0' },
      { ...thesis, pdaIndex: -1 }, { ...thesis, pdaIndex: 0 }, { ...thesis, pdaIndex: 101 }, { ...thesis, pdaIndex: 255 }, { ...thesis, pdaIndex: 256 }, { ...thesis, pdaIndex: 1.5 },
      { ...thesis, childIndex: 0 }, { ...thesis, childIndex: 2 }, { ...thesis, childIndex: '1' },
      { ...thesis, delegate: owner }, { ...thesis, parentAccount: owner }, { ...thesis, childAccount: owner }, { ...thesis, fundingAccount: owner },
      { ...thesis, phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS }, { ...thesis, permissionAddress: owner },
      { operation: 'revoke', owner, pdaIndex: 0, childIndex: 1 }, { operation: 'revoke', owner, pdaIndex: 1, childIndex: 2 },
      { operation: 'revoke', owner, pdaIndex: 256, childIndex: 1 }, { operation: 'revoke', owner, pdaIndex: 1, childIndex: 1, delegate },
      { operation: 'initialize-parent', owner, pdaIndex: 1 }, { operation: 'initialize-parent', owner, pdaIndex: 255 },
      { operation: 'initialize-parent', owner, pdaIndex: 0, collateralQuoteLots: '1' },
    ]) await expect(plan(invalid)).rejects.toThrow();
    for (const amount of [0, 1n, 1, '', '0', '-1', '+1', '01', '1.0', '1e5', ' 1', '1\n', '18446744073709551616', 'a']) {
      await expect(plan({ ...thesis, collateralQuoteLots: amount })).rejects.toThrow();
    }
    const wrongExchange = { ...exchange, phoenixProgramAddress: address(owner) as typeof PHOENIX_PROGRAM_ADDRESS };
    await expect(buildPhoenixOwnerPlan({ exchange: wrongExchange, request: thesis })).rejects.toThrow('Unsupported Phoenix program');
  });
});

describe('dedicated Phoenix thesis addresses', () => {
  it('derives unique parent and child pairs per namespace with one shared base funding account', async () => {
    const first = await derivePhoenixThesisAccounts({ owner, pdaIndex: 1 });
    const second = await derivePhoenixThesisAccounts({ owner, pdaIndex: 2 });
    expect(first).toEqual({ owner, pdaIndex: 1, childIndex: 1, fundingAccount: await expectedTrader(0, 0), parentAccount: await expectedTrader(1, 0), childAccount: await expectedTrader(1, 1) });
    expect(second).toEqual({ owner, pdaIndex: 2, childIndex: 1, fundingAccount: first.fundingAccount, parentAccount: await expectedTrader(2, 0), childAccount: await expectedTrader(2, 1) });
    expect(new Set([first.fundingAccount, first.parentAccount, first.childAccount, second.parentAccount, second.childAccount]).size).toBe(5);
  });

  it('validates the owner and namespace independently of the planner', async () => {
    for (const pdaIndex of [0, -1, 101, 255, 256, 1.5, NaN, Infinity]) await expect(derivePhoenixThesisAccounts({ owner, pdaIndex })).rejects.toThrow();
    await expect(derivePhoenixThesisAccounts({ owner: 'invalid', pdaIndex: 1 })).rejects.toThrow();
    const overriding = { owner, pdaIndex: 1, childAccount: owner };
    await expect(derivePhoenixThesisAccounts(overriding)).rejects.toThrow();
  });
});
