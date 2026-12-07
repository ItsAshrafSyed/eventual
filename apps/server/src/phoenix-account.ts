import { address, createDefaultRpcTransport, createSolanaRpcFromTransport } from '@solana/kit';
import type { RpcTransport } from '@solana/kit';
import { decodeTrader, getPhoenixTraderSubaccountAddress, PHOENIX_PROGRAM_ADDRESS } from '@ellipsis-labs/rise';
import { z } from 'zod';
import { ownerSchema } from './security.ts';
import { derivePhoenixThesisAccounts } from './phoenix-thesis-accounts.ts';

export const accountInspectionSchema = z.object({ account: ownerSchema, delegate: ownerSchema.optional() }).strict();
type InspectionIdentity = z.infer<typeof accountInspectionSchema> & { owner: string };
const rpcNativeAccountSchema = z.object({
  owner: ownerSchema, executable: z.literal(false),
  data: z.tuple([z.string().min(1).max(87384).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/), z.literal('base64')]),
});
const rpcContextSchema = z.object({ slot: z.bigint().nonnegative() });
const rpcAccountSchema = z.object({ context: rpcContextSchema, value: rpcNativeAccountSchema.nullable() });
const rpcPairSchema = z.object({ context: rpcContextSchema, value: z.tuple([rpcNativeAccountSchema.nullable(), rpcNativeAccountSchema.nullable()]) });
type NativeAccount = { bytes: Uint8Array; programOwner: string; executable: boolean };
function nativeAccount(value: z.infer<typeof rpcNativeAccountSchema>): NativeAccount {
  return { bytes: Buffer.from(value.data[0], 'base64'), programOwner: value.owner, executable: value.executable };
}
function decodeNativeTrader(input: NativeAccount) {
  if (input.programOwner !== PHOENIX_PROGRAM_ADDRESS || input.executable !== false) throw new Error('Account is not a Phoenix trader');
  const bytes = Buffer.from(input.bytes);
  if (bytes.length < 240 || bytes.length > 65536) throw new Error('Invalid trader account size');
  // Rise 0.12.1 has a 224-byte header, a 16-byte map prefix, and 40-byte entries.
  const length = bytes.readBigUInt64LE(224);
  const capacity = bytes.readBigUInt64LE(232);
  if (length > capacity || capacity > BigInt(Math.floor((bytes.length - 240) / 40))) throw new Error('Invalid trader entry map');
  return decodeTrader(bytes);
}

export function resolveSolanaRpcUrl(env: { SOLANA_RPC_URL?: string | undefined; HELIUS_API_KEY?: string | undefined }): string | null {
  const explicit = env.SOLANA_RPC_URL?.trim();
  if (explicit) {
    let url: URL;
    try { url = new URL(explicit); } catch { throw new Error('SOLANA_RPC_URL must be an HTTPS URL'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('SOLANA_RPC_URL must be an HTTPS URL without user credentials or a fragment');
    return url.href;
  }
  const key = env.HELIUS_API_KEY?.trim();
  return key ? `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(key)}` : null;
}

/** Verifies finalized account configuration only. Cold trader fields do not establish current positions, margin or isolation. */
export async function inspectPhoenixAccount(input: InspectionIdentity & NativeAccount & {
  slot: bigint; receivedAt: number; parent?: NativeAccount | null;
}) {
  const expected = accountInspectionSchema.parse({ account: input.account, ...(input.delegate ? { delegate: input.delegate } : {}) });
  const owner = ownerSchema.parse(input.owner);
  if (typeof input.slot !== 'bigint' || input.slot < 0n || !Number.isSafeInteger(input.receivedAt) || input.receivedAt < 0) throw new Error('Invalid account observation time');
  const trader = decodeNativeTrader(input);
  if (trader.authority !== owner || trader.key !== expected.account) throw new Error('Account owner or embedded identity does not match');
  if (trader.traderPdaIndex < 0 || trader.traderPdaIndex > 255 || trader.traderSubaccountIndex < 0 || trader.traderSubaccountIndex > 100) throw new Error('Unsupported trader account indices');
  const pair = trader.traderPdaIndex > 0 && trader.traderSubaccountIndex === 1
    ? await derivePhoenixThesisAccounts({ owner, pdaIndex: trader.traderPdaIndex }) : null;
  const derived = pair?.childAccount ?? await getPhoenixTraderSubaccountAddress({ authority: trader.authority, traderPdaIndex: trader.traderPdaIndex, subaccountIndex: trader.traderSubaccountIndex, phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS });
  if (derived !== expected.account) throw new Error('Account does not match its derived Phoenix address');
  const parent = input.parent ? decodeNativeTrader(input.parent) : null;
  if (parent && (!pair || parent.key !== pair.parentAccount || parent.authority !== owner || parent.traderPdaIndex !== pair.pdaIndex || parent.traderSubaccountIndex !== 0)) throw new Error('Parent account owner or derived identity does not match');
  const checks = {
    identity: true,
    dedicatedConfiguration: Boolean(pair) && trader.maxPositions === 1,
    collateralSweepDisabled: trader.disableCollateralSweep,
    delegateSwapDisabled: trader.disablePositionAuthoritySwap,
    preferencesKnown: !trader.traderPreferenceFlags.hasReservedBits,
    delegateMatches: expected.delegate ? trader.positionAuthority === expected.delegate && trader.positionAuthority !== owner : null,
    parentConfiguration: parent ? parent.maxPositions === 32 && parent.disableCollateralSweep && parent.disablePositionAuthoritySwap && !parent.traderPreferenceFlags.hasReservedBits : input.parent === null ? false : null,
    parentDelegateMatches: parent && expected.delegate ? parent.positionAuthority === expected.delegate && parent.positionAuthority !== owner : input.parent === null ? false : null,
  };
  return {
    account: expected.account, owner, positionAuthority: trader.positionAuthority,
    parentAccount: pair?.parentAccount ?? null, parentPositionAuthority: parent?.positionAuthority ?? null,
    fundingAccount: pair?.fundingAccount ?? null, plannedDelegationScope: pair ? 'parent-and-child' as const : null,
    pdaIndex: trader.traderPdaIndex, subaccountIndex: trader.traderSubaccountIndex,
    slot: input.slot.toString(), receivedAt: input.receivedAt, commitment: 'finalized' as const,
    checks, configurationVerified: Object.values(checks).every(value => value === true),
    executionEnabled: false as const,
  };
}

export class PhoenixAccountReader {
  private readonly rpc: ReturnType<typeof createSolanaRpcFromTransport>;
  constructor(url: string) {
    const validated = resolveSolanaRpcUrl({ SOLANA_RPC_URL: url });
    if (!validated) throw new Error('Solana RPC is not configured');
    const envelopeSchema = z.object({ jsonrpc: z.literal('2.0'), id: z.string() });
    const transport: RpcTransport = async <TResponse>(request: Parameters<RpcTransport>[0]) => {
      const expected = envelopeSchema.parse(request.payload);
      // A fresh transport prevents Kit from coalescing requests with distinct IDs.
      const response = await createDefaultRpcTransport({ url: validated })<TResponse>(request);
      if (envelopeSchema.parse(response).id !== expected.id) throw new Error('Invalid Solana RPC response');
      return response;
    };
    this.rpc = createSolanaRpcFromTransport(transport);
  }
  async findUnusedNamespace(owner: string, excludedIndices: ReadonlySet<number>) {
    const abortSignal = AbortSignal.timeout(10000);
    const candidates = await Promise.all(Array.from({ length: 100 }, (_, index) => index + 1)
      .filter(index => !excludedIndices.has(index)).map(pdaIndex => derivePhoenixThesisAccounts({ owner, pdaIndex })));
    let previousSlot: bigint | undefined;
    for (let offset = 0; offset < candidates.length; offset += 50) {
      abortSignal.throwIfAborted();
      const batch = candidates.slice(offset, offset + 50);
      const keys = batch.flatMap(candidate => [candidate.parentAccount, candidate.childAccount]);
      const response = z.object({ context: rpcContextSchema, value: z.array(z.union([z.null(), z.object({})])) }).parse(
        await this.rpc.getMultipleAccounts(keys.map(address), {
          encoding: 'base64', commitment: 'finalized', dataSlice: { offset: 0, length: 0 },
          ...(previousSlot === undefined ? {} : { minContextSlot: previousSlot }),
        }).send({ abortSignal }).catch(() => { throw new Error('Solana RPC namespace read failed'); }));
      abortSignal.throwIfAborted();
      const receivedAt = Date.now();
      if (response.value.length !== keys.length || (previousSlot !== undefined && response.context.slot < previousSlot)) throw new Error('Invalid namespace observation');
      previousSlot = response.context.slot;
      const index = batch.findIndex((_candidate, index) => response.value[index * 2] === null && response.value[index * 2 + 1] === null);
      const available = batch[index];
      if (available) return { ...available, availabilitySlot: previousSlot.toString(), receivedAt };
    }
    throw new Error('No unused Phoenix account namespace');
  }
  async inspect(input: InspectionIdentity) {
    const expected = accountInspectionSchema.parse({ account: input.account, ...(input.delegate ? { delegate: input.delegate } : {}) });
    const abortSignal = AbortSignal.timeout(10000);
    const response = rpcAccountSchema.parse(await this.rpc.getAccountInfo(address(expected.account), { encoding: 'base64', commitment: 'finalized' }).send({ abortSignal }).catch(() => { throw new Error('Solana RPC account read failed'); }));
    if (!response.value) throw new Error('Phoenix account does not exist');
    const first = await inspectPhoenixAccount({ ...input, ...nativeAccount(response.value), slot: response.context.slot, receivedAt: Date.now() });
    if (!first.parentAccount) return first;
    const pair = rpcPairSchema.parse(await this.rpc.getMultipleAccounts([address(first.parentAccount), address(expected.account)], {
      encoding: 'base64', commitment: 'finalized', minContextSlot: response.context.slot,
    }).send({ abortSignal }).catch(() => { throw new Error('Solana RPC paired account read failed'); }));
    if (pair.context.slot < response.context.slot) throw new Error('Paired account observation went backwards');
    const [parent, child] = pair.value;
    if (!child) throw new Error('Phoenix child account no longer exists');
    return inspectPhoenixAccount({ ...input, ...nativeAccount(child), parent: parent ? nativeAccount(parent) : null, slot: pair.context.slot, receivedAt: Date.now() });
  }
}
