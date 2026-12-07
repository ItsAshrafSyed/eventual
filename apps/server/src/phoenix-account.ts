import { address, createSolanaRpcFromTransport } from '@solana/kit';
import type { RpcTransport } from '@solana/kit';
import { decodeTrader, getPhoenixTraderSubaccountAddress, PHOENIX_PROGRAM_ADDRESS, getPhoenixGlobalConfigurationAddress, decodeGlobalConfiguration, decodeGlobalTraderIndex, decodeActiveTraderBuffer } from '@ellipsis-labs/rise';
import type { HawkeyeBaseAccounts, GlobalTraderIndexArenaAddress, ActiveTraderBufferArenaAddress } from '@ellipsis-labs/rise';
import { z } from 'zod';
import { ownerSchema } from './security.ts';
import { derivePhoenixThesisAccounts } from './phoenix-thesis-accounts.ts';
import { arenaAddresses, arenaCount, effectiveTraderSnapshot, marketSymbols } from './phoenix-snapshot.ts';

export const accountInspectionSchema = z.object({ account: ownerSchema, delegate: ownerSchema.optional() }).strict();
type InspectionIdentity = z.infer<typeof accountInspectionSchema> & { owner: string };
const base64Data = (maximum: number) => z.string().min(1).max(maximum).refine(data => data.length % 4 === 0 && !/[^A-Za-z0-9+/=]/.test(data) && /^[A-Za-z0-9+/]*={0,2}$/.test(data));
const rpcNativeAccountSchema = z.object({
  owner: ownerSchema, executable: z.literal(false),
  data: z.tuple([base64Data(87384), z.literal('base64')]),
});
const rpcGlobalAccountSchema = rpcNativeAccountSchema.extend({ data: z.tuple([base64Data(13_981_016), z.literal('base64')]) });
const rpcContextSchema = z.object({ slot: z.bigint().nonnegative().max(0xffffffffffffffffn) });
const rpcAccountSchema = z.object({ context: rpcContextSchema, value: rpcNativeAccountSchema.nullable() });
const rpcPairSchema = z.object({ context: rpcContextSchema, value: z.tuple([rpcNativeAccountSchema.nullable(), rpcNativeAccountSchema.nullable()]) });
const rpcSnapshotSchema = z.object({ context: rpcContextSchema, value: z.array(rpcGlobalAccountSchema.nullable()).max(100) });
const MAX_RPC_RESPONSE_BYTES = 32 * 1024 * 1024;
async function boundedRpcBody(response: Response, signal?: AbortSignal) {
  if (!response.ok || !response.body) throw new Error('Solana RPC response failed');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > MAX_RPC_RESPONSE_BYTES) throw new Error('Solana RPC response exceeds limit');
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  // RPC integers can exceed Number.MAX_SAFE_INTEGER.
  return JSON.parse(Buffer.concat(chunks).toString('utf8'), (_key, value: unknown, context?: { source?: string }) => {
    if (typeof value !== 'number') return value;
    if (!context?.source || !/^-?(0|[1-9]\d*)$/.test(context.source) || context.source.length > 21) throw new Error('Invalid Solana RPC integer');
    return BigInt(context.source);
  }) as unknown;
}
type NativeAccount = { bytes: Uint8Array; programOwner: string; executable: boolean };
function nativeAccount(value: z.infer<typeof rpcNativeAccountSchema>): NativeAccount {
  return { bytes: Buffer.from(value.data[0], 'base64'), programOwner: value.owner, executable: value.executable };
}
function phoenixBytes(input: NativeAccount) {
  if (input.programOwner !== PHOENIX_PROGRAM_ADDRESS || input.executable !== false) throw new Error('Account is not a Phoenix trader or global account');
  return Buffer.isBuffer(input.bytes) ? input.bytes : Buffer.from(input.bytes);
}
function decodeNativeTrader(input: NativeAccount) {
  const bytes = phoenixBytes(input);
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
      const body = JSON.stringify(request.payload, (_key, value: unknown) => {
        if (typeof value !== 'bigint') return value;
        const number = Number(value);
        if (!Number.isSafeInteger(number)) throw new Error('Invalid Solana RPC request integer');
        return number;
      });
      const response = await boundedRpcBody(await fetch(validated, { method: 'POST', headers: { 'content-type': 'application/json' }, body, redirect: 'error', ...(request.signal ? { signal: request.signal } : {}) }), request.signal);
      if (envelopeSchema.parse(response).id !== expected.id) throw new Error('Invalid Solana RPC response');
      return response as TResponse;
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
  async snapshot(input: InspectionIdentity) {
    const expected = accountInspectionSchema.parse({ account: input.account, ...(input.delegate ? { delegate: input.delegate } : {}) });
    const abortSignal = AbortSignal.timeout(10000);
    const configKey = await getPhoenixGlobalConfigurationAddress(PHOENIX_PROGRAM_ADDRESS);
    const [gtiKey] = await arenaAddresses('global_trader_index', 1);
    const [atbKey] = await arenaAddresses('active_trader_buffer', 1);
    if (!gtiKey || !atbKey) throw new Error('Could not derive arena headers');
    const read = async (keys: string[], minimum?: bigint) => {
      if (keys.length > 100 || new Set(keys).size !== keys.length) throw new Error('Invalid atomic snapshot account count');
      abortSignal.throwIfAborted();
      const result = rpcSnapshotSchema.parse(await this.rpc.getMultipleAccounts(keys.map(address), {
        encoding: 'base64', commitment: 'finalized', ...(minimum === undefined ? {} : { minContextSlot: minimum }),
      }).send({ abortSignal }).catch(() => { throw new Error('Solana RPC snapshot read failed'); }));
      abortSignal.throwIfAborted();
      if (result.value.length !== keys.length || (minimum !== undefined && result.context.slot < minimum)) throw new Error('Invalid snapshot context');
      const accounts = result.value.map(value => {
        if (!value) throw new Error('Missing Phoenix snapshot account');
        return nativeAccount(value);
      });
      return { slot: result.context.slot, receivedAt: Date.now(), accounts: new Map(keys.map((key, index) => [key, accounts[index]])) };
    };
    const required = (accounts: Awaited<ReturnType<typeof read>>['accounts'], key: string) => {
      const account = accounts.get(key);
      if (!account) throw new Error('Missing Phoenix snapshot account');
      return account;
    };
    const discovery = await read([configKey, gtiKey, atbKey, expected.account]);
    const configuration = (accounts: typeof discovery.accounts) => {
      const config = decodeGlobalConfiguration(phoenixBytes(required(accounts, configKey)));
      if (config.accountKey !== configKey || config.globalTraderIndexHeaderKey !== gtiKey || config.activeTraderBufferHeaderKey !== atbKey) throw new Error('Invalid Phoenix global configuration identity');
      if (config.quoteDecimals !== 6) throw new Error('Unsupported Phoenix quote lot precision');
      return config;
    };
    const discovered = configuration(discovery.accounts);
    const gtiCount = arenaCount(phoenixBytes(required(discovery.accounts, gtiKey)), 'GLOBAL_TRADER_INDEX_HEADER');
    const atbCount = arenaCount(phoenixBytes(required(discovery.accounts, atbKey)), 'ACTIVE_TRADER_BUFFER_HEADER');
    const initial = await inspectPhoenixAccount({ ...input, ...required(discovery.accounts, expected.account), slot: discovery.slot, receivedAt: discovery.receivedAt });
    if (2 + gtiCount + atbCount + (initial.parentAccount ? 2 : 1) > 100) throw new Error('Too many accounts for an atomic snapshot');
    const [gtiKeys, atbKeys] = await Promise.all([arenaAddresses('global_trader_index', gtiCount), arenaAddresses('active_trader_buffer', atbCount)]);
    const readAccounts = [configKey, discovered.perpAssetMapKey, ...gtiKeys, ...atbKeys, expected.account, ...(initial.parentAccount ? [initial.parentAccount] : [])];
    const final = await read(readAccounts, discovery.slot);
    const config = configuration(final.accounts);
    if (config.perpAssetMapKey !== discovered.perpAssetMapKey || arenaCount(phoenixBytes(required(final.accounts, gtiKey)), 'GLOBAL_TRADER_INDEX_HEADER') !== gtiCount || arenaCount(phoenixBytes(required(final.accounts, atbKey)), 'ACTIVE_TRADER_BUFFER_HEADER') !== atbCount) throw new Error('Phoenix snapshot discovery changed');
    const child = required(final.accounts, expected.account);
    const parent = initial.parentAccount ? required(final.accounts, initial.parentAccount) : null;
    const inspection = await inspectPhoenixAccount({ ...input, ...child, ...(parent ? { parent } : {}), slot: final.slot, receivedAt: final.receivedAt });
    if (inspection.parentAccount !== initial.parentAccount) throw new Error('Phoenix snapshot identity changed');
    const gti = decodeGlobalTraderIndex(gtiKeys.map(key => phoenixBytes(required(final.accounts, key))));
    const atb = decodeActiveTraderBuffer(atbKeys.map(key => phoenixBytes(required(final.accounts, key))));
    const nodes = new Set(gti.entries.map(item => item.nodeIndex));
    if (atb.entries.some(item => item.id.traderId === null || !nodes.has(item.id.traderId))) throw new Error('Active position has no global trader node');
    const symbols = marketSymbols(phoenixBytes(required(final.accounts, config.perpAssetMapKey)));
    const effective = (account: NativeAccount) => effectiveTraderSnapshot({ trader: decodeNativeTrader(account), bytes: phoenixBytes(account), gti, atb, symbols });
    // Hawkeye instructions take the active arena prefix; the atomic snapshot above reads every registered arena.
    const exchange: HawkeyeBaseAccounts = { phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS, globalConfigurationAddress: configKey, perpAssetMap: config.perpAssetMapKey, globalTraderIndex: [config.globalTraderIndexHeaderKey, ...gtiKeys.slice(1, gti.header.numActiveArenas) as GlobalTraderIndexArenaAddress[]], activeTraderBuffer: [config.activeTraderBufferHeaderKey, ...atbKeys.slice(1, atb.header.numActiveArenas) as ActiveTraderBufferArenaAddress[]] };
    const snapshot = { source: 'native-finalized' as const, commitment: inspection.commitment, slot: inspection.slot, receivedAt: inspection.receivedAt, quoteDecimals: config.quoteDecimals, exchange, readAccounts, child: effective(child), parent: parent ? effective(parent) : null };
    abortSignal.throwIfAborted();
    return { ...inspection, snapshot };
  }
}

export type PhoenixAccountSnapshot = Awaited<ReturnType<PhoenixAccountReader['snapshot']>>;
