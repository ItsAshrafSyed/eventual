import { address, createSolanaRpc } from '@solana/kit';
import { decodeTrader, getPhoenixTraderSubaccountAddress, PHOENIX_PROGRAM_ADDRESS } from '@ellipsis-labs/rise';
import { z } from 'zod';
import { ownerSchema } from './security.ts';

export const accountInspectionSchema = z.object({ account: ownerSchema, delegate: ownerSchema.optional() }).strict();
type InspectionIdentity = z.infer<typeof accountInspectionSchema> & { owner: string };
const rpcAccountSchema = z.object({
  context: z.object({ slot: z.bigint().nonnegative() }),
  value: z.object({
    owner: ownerSchema,
    executable: z.literal(false),
    data: z.tuple([z.string().min(1).max(87384).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/), z.literal('base64')]),
  }).nullable(),
});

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
export async function inspectPhoenixAccount(input: InspectionIdentity & {
  bytes: Uint8Array;
  programOwner: string; executable: boolean; slot: bigint; receivedAt: number;
}) {
  const expected = accountInspectionSchema.parse({ account: input.account, ...(input.delegate ? { delegate: input.delegate } : {}) });
  const owner = ownerSchema.parse(input.owner);
  if (input.programOwner !== PHOENIX_PROGRAM_ADDRESS || input.executable !== false) throw new Error('Account is not a Phoenix trader');
  if (typeof input.slot !== 'bigint' || input.slot < 0n || !Number.isSafeInteger(input.receivedAt) || input.receivedAt < 0) throw new Error('Invalid account observation time');
  const bytes = Buffer.from(input.bytes);
  if (bytes.length < 240 || bytes.length > 65536) throw new Error('Invalid trader account size');
  // Rise 0.12.1 has a 224-byte header, a 16-byte map prefix, and 40-byte entries.
  const length = bytes.readBigUInt64LE(224);
  const capacity = bytes.readBigUInt64LE(232);
  if (length > capacity || capacity > BigInt(Math.floor((bytes.length - 240) / 40))) throw new Error('Invalid trader entry map');
  const trader = decodeTrader(bytes);
  if (trader.authority !== owner || trader.key !== expected.account) throw new Error('Account owner or embedded identity does not match');
  if (trader.traderPdaIndex < 0 || trader.traderPdaIndex > 255 || trader.traderSubaccountIndex < 0 || trader.traderSubaccountIndex > 100) throw new Error('Unsupported trader account indices');
  const derived = await getPhoenixTraderSubaccountAddress({ authority: trader.authority, traderPdaIndex: trader.traderPdaIndex, subaccountIndex: trader.traderSubaccountIndex, phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS });
  if (derived !== expected.account) throw new Error('Account does not match its derived Phoenix address');
  const checks = {
    identity: true,
    dedicatedConfiguration: trader.traderSubaccountIndex > 0 && trader.maxPositions === 1,
    collateralSweepDisabled: trader.disableCollateralSweep,
    delegateSwapDisabled: trader.disablePositionAuthoritySwap,
    preferencesKnown: !trader.traderPreferenceFlags.hasReservedBits,
    delegateMatches: expected.delegate ? trader.positionAuthority === expected.delegate && trader.positionAuthority !== owner : null,
  };
  return {
    account: expected.account, owner, positionAuthority: trader.positionAuthority,
    pdaIndex: trader.traderPdaIndex, subaccountIndex: trader.traderSubaccountIndex,
    slot: input.slot.toString(), receivedAt: input.receivedAt, commitment: 'finalized' as const,
    checks, configurationVerified: Object.values(checks).every(value => value === true),
    executionEnabled: false as const,
  };
}

export class PhoenixAccountReader {
  private readonly rpc: ReturnType<typeof createSolanaRpc>;
  constructor(url: string) {
    const validated = resolveSolanaRpcUrl({ SOLANA_RPC_URL: url });
    if (!validated) throw new Error('Solana RPC is not configured');
    this.rpc = createSolanaRpc(validated);
  }
  async inspect(input: InspectionIdentity) {
    const expected = accountInspectionSchema.parse({ account: input.account, ...(input.delegate ? { delegate: input.delegate } : {}) });
    const response = rpcAccountSchema.parse(await this.rpc.getAccountInfo(address(expected.account), { encoding: 'base64', commitment: 'finalized' }).send({ abortSignal: AbortSignal.timeout(10000) }).catch(() => { throw new Error('Solana RPC account read failed'); }));
    if (!response.value) throw new Error('Phoenix account does not exist');
    const bytes = Buffer.from(response.value.data[0], 'base64');
    return inspectPhoenixAccount({ ...input, bytes, programOwner: response.value.owner, executable: response.value.executable, slot: response.context.slot, receivedAt: Date.now() });
  }
}
