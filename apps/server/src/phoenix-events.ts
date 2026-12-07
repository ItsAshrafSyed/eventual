import { solanaTransactionErrorSchema, validateTransactionError } from './solana-errors.ts';
import { createHash } from 'node:crypto';
import { base58 } from '@scure/base';
import { getCompiledTransactionMessageDecoder, getSignatureFromTransaction, getTransactionDecoder } from '@solana/kit';
import { DISCRIMINANTS, getPlaceMarketOrderDecoder, getPlaceMarketOrderEncoder, PHOENIX_PROGRAM_ADDRESS, Side } from '@ellipsis-labs/rise';
import { z } from 'zod';

export const nativeMarketSchema = z.object({ symbol: z.string().min(1).max(16), assetId: z.number().int().nonnegative().max(0xffffffff), tickSize: z.string().regex(/^[1-9]\d{0,9}$/).refine(value => BigInt(value) <= 0xffffffffn), baseLotsDecimals: z.number().int().min(-12).max(18) }).strict();
export type NativeMarket = z.infer<typeof nativeMarketSchema>;
const LOG = 0xaacfd109f2d6e68dn;
const LENGTHS = 0x479947b5cb8607f7n;
const MAX_EVENTS = 10000;
function requireEvidence(condition: unknown, message = 'Invalid native Phoenix event'): asserts condition { if (!condition) throw new Error(message); }
const pubkey = (b: Buffer, offset: number) => base58.encode(b.subarray(offset, offset + 32));
const symbol = (b: Buffer, offset: number) => {
  const bytes = b.subarray(offset, offset + 16);
  const end = bytes.indexOf(0);
  const value = new TextDecoder('utf8', { fatal: true }).decode(bytes.subarray(0, end < 0 ? 16 : end));
  requireEvidence(value.length > 0 && Buffer.from(value).length === (end < 0 ? 16 : end) && (end < 0 || bytes.subarray(end).every(byte => byte === 0)));
  return value;
};
const side = (value: number | undefined) => {
  requireEvidence(value === 0 || value === 1);
  return value === 0 ? 'bid' : 'ask';
};
function option(b: Buffer, offset: number, size: number) {
  const tag = b[offset];
  requireEvidence(tag === 0 || tag === 1);
  return offset + 1 + tag * size;
}

type NativeEvent = { kind: 'slot'; slot: bigint }
  | { kind: 'header'; market: NativeMarket; signer: string; account: string; quoteDecimals: number }
  | { kind: 'packet'; account: string; packet: Buffer }
  | { kind: 'fill'; maker: string; makerSide: 'bid' | 'ask'; base: bigint; quote: bigint; ticks: bigint }
  | { kind: 'summary'; account: string; takerSide: 'bid' | 'ask'; base: bigint; quote: bigint; position: bigint }
  | { kind: 'other'; tag: number };

// Borsh layouts from pinned rise-public 84e95e5 rust/events/src/market_events and rust/math/src/quantities/types.rs.
function decodeEvent(b: Buffer): NativeEvent {
  const tag = b.readUInt8(0);
  const exact = (length: number) => requireEvidence(b.length === length, 'Malformed Phoenix event length');
  switch (tag) {
    case 0: exact(17); return { kind: 'slot', slot: b.readBigUInt64LE(9) };
    case 1: exact(107); return { kind: 'header', market: nativeMarketSchema.parse({ symbol: symbol(b, 17), assetId: b.readUInt32LE(33), tickSize: b.readUInt32LE(37).toString(), baseLotsDecimals: b.readInt8(41) }), quoteDecimals: b.readUInt8(42), signer: pubkey(b, 43), account: pubkey(b, 75) };
    case 3:
    case 5: exact(tag === 3 ? 110 : 102); return { kind: 'fill', makerSide: side(b[9]), ticks: b.readBigUInt64LE(10), base: b.readBigUInt64LE(18), quote: b.readBigUInt64LE(26), maker: pubkey(b, tag === 3 ? 42 : 34) };
    case 6: exact(106); return { kind: 'summary', account: pubkey(b, 1), takerSide: side(b[49]), base: b.readBigUInt64LE(50), quote: b.readBigUInt64LE(58), position: b.readBigInt64LE(74) };
    case 8: exact(option(b, option(b, 29, 8), 8) + 16); symbol(b, 1); break;
    case 29: {
      const symbolOffset = option(b, 1, 32); symbol(b, symbolOffset);
      let offset = symbolOffset + 20;
      for (let i = 0; i < 6; i++) offset = option(b, offset, 8);
      offset += 8;
      offset = option(b, option(b, option(b, offset, 8), 8), 16);
      exact(offset + 16); break;
    }
    case 44: {
      requireEvidence(b.length > 41 && b[1] === 2, 'Unsupported logged order packet');
      const packet = b.subarray(1, b.length - 40);
      const prefix = DISCRIMINANTS.PLACE_MARKET_ORDER;
      requireEvidence(prefix?.length === 8);
      const encoded = Buffer.concat([Buffer.from(prefix), packet]);
      const decoded = getPlaceMarketOrderDecoder().decode(encoded);
      requireEvidence(Buffer.from(getPlaceMarketOrderEncoder().encode(decoded)).equals(encoded), 'Invalid order packet bytes');
      return { kind: 'packet', account: pubkey(b, b.length - 40), packet };
    }
    case 4: exact(70); side(b[29]); break; // OrderRejected
    case 7: exact(42); requireEvidence(b[41] !== undefined && b[41] <= 10); break; // OrderModified
    case 9: exact(83); break; // TraderRegistered
    case 10: exact(153); break; // TraderCollateralTransferred
    case 11: case 12: exact(37); break; // TraderActivated/Deactivated
    case 18: exact(77); symbol(b, 33); break; // TraderFundingSettled
    case 37: exact(101); symbol(b, 37); break; // PnL
    case 47: exact(129); break; // TraderDelegated
    case 66: exact(35); side(b[25]); requireEvidence(b[34] === 0); break; // OrderResidualDiscarded
    case 71: exact(option(b, 33, 8) + 17); break; // AdditionalFeeAccrued
    case 73: exact(65); break; // LockedDepositChanged
    case 75: exact(73); break; // TraderPreferenceBitsUpdated
    default: throw new Error(`Unsupported Phoenix event tag ${tag}`);
  }
  return { kind: 'other', tag };
}

/** Strictly parse paired lengths and log batches from one direct Phoenix instruction. */
export function decodeNativePhoenixEvents(instructions: readonly Uint8Array[]) {
  requireEvidence(instructions.length > 0 && instructions.length % 2 === 0 && instructions.length <= MAX_EVENTS);
  const events: { ordinal: number; event: NativeEvent }[] = [];
  for (let i = 0; i < instructions.length; i += 2) {
    const lengths = Buffer.from(instructions[i] ?? []), log = Buffer.from(instructions[i + 1] ?? []);
    requireEvidence(lengths.length >= 16 && log.length >= 16 && lengths.readBigUInt64LE() === LENGTHS && log.readBigUInt64LE() === LOG, 'Unexpected Phoenix log CPI');
    const batch = i / 2, count = lengths.readUInt32LE(12);
    requireEvidence(lengths.readUInt32LE(8) === batch && log.readUInt32LE(8) === batch && count > 0 && count === log.readUInt32LE(12) && count + events.length <= MAX_EVENTS && lengths.length === 16 + count * 2, 'Invalid Phoenix log batch');
    let offset = 16;
    for (let j = 0; j < count; j++) {
      const size = lengths.readUInt16LE(16 + j * 2);
      requireEvidence(size > 0 && offset + size <= log.length, 'Truncated Phoenix log');
      events.push({ ordinal: events.length, event: decodeEvent(log.subarray(offset, offset + size)) });
      offset += size;
    }
    requireEvidence(offset === log.length, 'Unexpected trailing Phoenix event bytes');
  }
  return events;
}

const uint = z.union([z.bigint().nonnegative(), z.number().int().nonnegative().safe()]).transform(BigInt);
const index = uint.refine(value => value <= 255n).transform(Number);
const innerInstructionsSchema = z.array(z.object({ index, instructions: z.array(z.object({ programIdIndex: index, stackHeight: index, accounts: z.array(index), data: z.string().min(1).max(20000) })).max(MAX_EVENTS) })).max(1);
const rpcTransaction = z.object({
  slot: uint,
  transaction: z.tuple([z.string().max(1644), z.literal('base64')]),
  version: z.union([z.literal(0), z.literal(0n)]),
  meta: z.object({ err: solanaTransactionErrorSchema, innerInstructions: z.unknown().optional(), loadedAddresses: z.object({ writable: z.array(z.string()).length(0), readonly: z.array(z.string()).length(0) }).optional() }),
});

export type FinalizedOrder = { slot: bigint; transactionId: string; eventCount: number; messageDigest: string } & ({ kind: 'success'; fills: { eventIndex: number; signedBaseLots: string; priceTicks: string }[] } | { kind: 'failure'; error: string });
/** Only accepts the finalized RPC result for the exact signed one-instruction journal transaction. */
export function decodeFinalizedOrder(input: { raw: unknown; signedBytes: Uint8Array; transactionId: string; account: string; delegate: string; market: NativeMarket; expectedPositionLots: string }): FinalizedOrder | null {
  if (input.raw === null) return null;
  const tx = rpcTransaction.parse(input.raw);
  requireEvidence(Buffer.from(input.signedBytes).toString('base64') === tx.transaction[0], 'Finalized transaction differs from persisted bytes');
  const signed = getTransactionDecoder().decode(input.signedBytes);
  requireEvidence(getSignatureFromTransaction(signed) === input.transactionId, 'Finalized transaction signature mismatch');
  const message = getCompiledTransactionMessageDecoder().decode(signed.messageBytes);
  requireEvidence(message.version === 0, 'Unsupported finalized transaction version');
  const instruction = message.instructions[0];
  requireEvidence( !message.addressTableLookups?.length && message.instructions.length === 1 && message.header.numSignerAccounts === 1 && message.staticAccounts[0] === input.delegate && instruction?.data && message.staticAccounts[instruction.programAddressIndex] === PHOENIX_PROGRAM_ADDRESS, 'Unsupported finalized transaction message');
  const indices = instruction.accountIndices;
  requireEvidence(indices && message.staticAccounts[indices[3] ?? -1] === input.delegate && message.staticAccounts[indices[4] ?? -1] === input.account, 'Finalized order account mismatch');
  const packet = getPlaceMarketOrderDecoder().decode(instruction.data);
  const identity = { slot: tx.slot, transactionId: input.transactionId, messageDigest: createHash('sha256').update(Buffer.from(signed.messageBytes)).digest('hex') };
  validateTransactionError(tx.meta.err,message.instructions.length);
  if (tx.meta.err !== null) return { ...identity, eventCount: 0, kind: 'failure', error: JSON.stringify(tx.meta.err, (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value).slice(0, 2000) };
  const group = innerInstructionsSchema.parse(tx.meta.innerInstructions ?? [])[0];
  requireEvidence(group?.index === 0, 'Missing native Phoenix order logs');
  const logAuthorityIndex = indices[1];
  const logData = group.instructions.map(ix => {
    requireEvidence(ix.stackHeight === 2 && message.staticAccounts[ix.programIdIndex] === PHOENIX_PROGRAM_ADDRESS && ix.accounts.length === 1 && ix.accounts[0] === logAuthorityIndex, 'Unsupported Phoenix CPI ancestry');
    return base58.decode(ix.data);
  });
  const events = decodeNativePhoenixEvents(logData);
  const market = nativeMarketSchema.parse(input.market);
  const fills: Extract<FinalizedOrder, {kind: 'success'}>['fills'] = [];
  let slotSeen = false, headerSeen = false, packetSeen = false, summarySeen = false;
  let base = 0n, quote = 0n;
  const orderSide = packet.side === Side.Bid ? 'bid' : 'ask';
  for (const { ordinal, event } of events) {
    if (event.kind === 'slot') {
      requireEvidence(!slotSeen && ordinal === 0 && event.slot === tx.slot, 'Phoenix event slot mismatch'); slotSeen = true;
    } else if (event.kind === 'header') {
      requireEvidence(slotSeen && !headerSeen && event.account === input.account && event.signer === input.delegate && event.quoteDecimals === 6 && JSON.stringify(event.market) === JSON.stringify(market), 'Phoenix event header mismatch'); headerSeen = true;
    } else if (event.kind === 'packet') {
      requireEvidence(headerSeen && !packetSeen && event.account === input.account && event.packet.equals(Buffer.from(instruction.data).subarray(8)), 'Phoenix event order packet mismatch'); packetSeen = true;
    } else if (event.kind === 'fill') {
      requireEvidence(packetSeen && !summarySeen && event.maker !== input.account && event.makerSide !== orderSide && event.base > 0n && event.ticks > 0n && event.quote === event.base * event.ticks * BigInt(market.tickSize) && packet.priceInTicks !== null && (orderSide === 'bid' ? event.ticks <= packet.priceInTicks : event.ticks >= packet.priceInTicks), 'Invalid native fill');
      base += event.base; quote += event.quote;
      fills.push({ eventIndex: ordinal, signedBaseLots: (orderSide === 'bid' ? event.base : -event.base).toString(), priceTicks: event.ticks.toString() });
    } else if (event.kind === 'summary') {
      requireEvidence(packetSeen && !summarySeen && event.account === input.account && event.takerSide === orderSide && event.base === base && event.quote === quote && event.position === BigInt(input.expectedPositionLots) + (orderSide === 'bid' ? base : -base), 'Native TradeSummary differs from fills'); summarySeen = true;
    } else if (event.kind === 'other') {
      requireEvidence(![9,10,47,75].includes(event.tag), 'Unsupported native state change in order transaction');
    }
  }
  requireEvidence(slotSeen && headerSeen && packetSeen && (base === 0n || summarySeen) && base <= packet.numBaseLots && (packet.numQuoteLots === null || quote <= packet.numQuoteLots), 'Incomplete or excessive native fills');
  return { ...identity, eventCount: events.length, kind: 'success', fills };
}
