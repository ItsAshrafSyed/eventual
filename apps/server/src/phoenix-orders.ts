import { createPublicKey, verify } from 'node:crypto';
import {
  appendTransactionMessageInstructions, compileTransaction, createTransactionMessage,
  getAddressEncoder, getSignatureFromTransaction, getTransactionDecoder, isSignerRole,
  pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';
import type { Address, Blockhash, Instruction } from '@solana/kit';
import {
  buildMarketOrderPacketFromMarketParams, buildPlaceMarketOrderIxResolved,
  OrderFlags, Side, quoteLots, PHOENIX_PROGRAM_ADDRESS, getPlaceMarketOrderDecoder,
} from '@ellipsis-labs/rise';
import type { ResolvedPlaceOrderContext } from '@ellipsis-labs/rise';
import { z } from 'zod';
import { isFresh, isIncrease, observationSchema, policySchema } from '../../../packages/core/src/index.ts';
import type { ExecutionPolicy, Observation } from '../../../packages/core/src/index.ts';

const unsigned = z.string().regex(/^(0|[1-9]\d{0,38})$/);
const positive = unsigned.refine(value => BigInt(value) > 0n, 'Must be positive');
const integer = z.string().regex(/^-?(0|[1-9]\d{0,38})$/);
const u64Max = (1n << 64n) - 1n;
const abs = (value: bigint) => value < 0n ? -value : value;
const ceil = (value: bigint, divisor: bigint) => (value + divisor - 1n) / divisor;
function decimal(value: bigint, places: number): string {
  if (places <= 0) return (value * 10n ** BigInt(-places)).toString();
  const padded = value.toString().padStart(places + 1, '0');
  return `${padded.slice(0, -places)}.${padded.slice(-places)}`;
}

type OrderRequest = {
  context: ResolvedPlaceOrderContext;
  market: { symbol: string; tickSize: string; baseLotsDecimals: number };
  policy: ExecutionPolicy;
  mark: Observation;
  now: number;
} & ({ action: 'entry' | 'add'; notionalUsdMicros: string; actualPositionLots: string }
  | { action: 'exit'; actualPositionLots: string }
  | { action: 'trim'; actualPositionLots: string; bps: number });

/** Construction only. Ownership, delegation, margin, policy signature and conditions must be revalidated before signing. */
export function buildProtectedPhoenixOrder(input: OrderRequest) {
  const policy = policySchema.parse(input.policy);
  const market = z.object({ symbol: z.string().min(1), tickSize: positive, baseLotsDecimals: z.number().int().min(-12).max(18) }).parse(input.market);
  const mark = observationSchema.parse(input.mark);
  const now = z.number().int().nonnegative().safe().parse(input.now);
  if (market.symbol !== policy.market || mark.key !== market.symbol || mark.source !== 'phoenix' || !isFresh(mark, now)) throw new Error('Fresh Phoenix mark for the policy market required');
  const price = BigInt(positive.parse(mark.value));
  const position = BigInt(integer.parse(input.actualPositionLots));
  const direction = policy.direction === 'long' ? 1n : -1n;
  if (!input.context.trader.positionAuthority || input.context.trader.positionAuthority === input.context.trader.authority) throw new Error('Separate delegate required');
  if (input.action === 'entry' && position !== 0n) throw new Error('Entry requires a flat account');
  if (input.action !== 'entry' && (position === 0n || position * direction < 0n)) throw new Error('Exit requires an actual position in the authorized direction');
  if (now >= policy.expiresAt && (isIncrease(input.action) || !policy.exitsAfterExpiry)) throw new Error('Policy expired');
  if (isIncrease(input.action) && (price < BigInt(policy.minEntryPriceUsdMicros) || price > BigInt(policy.maxEntryPriceUsdMicros))) throw new Error('Entry mark outside policy bounds');
  const buy = isIncrease(input.action) ? direction > 0n : position < 0n;
  let limit = buy ? price * BigInt(10000 + policy.slippageBps) / 10000n : ceil(price * BigInt(10000 - policy.slippageBps), 10000n);
  if (isIncrease(input.action)) limit = buy
    ? (limit < BigInt(policy.maxEntryPriceUsdMicros) ? limit : BigInt(policy.maxEntryPriceUsdMicros))
    : (limit > BigInt(policy.minEntryPriceUsdMicros) ? limit : BigInt(policy.minEntryPriceUsdMicros));
  if (limit <= 0n) throw new Error('Price protection must be positive');
  let budget: bigint | null = null;
  let lots = abs(position);
  if (input.action === 'entry' || input.action === 'add') {
    budget = BigInt(positive.parse(input.notionalUsdMicros));
    if (budget > BigInt(policy.perOrderNotionalUsdMicros) || budget > BigInt(policy.totalNotionalUsdMicros)) throw new Error('Requested notional exceeds policy');
    const sizingPrice = limit > price ? limit : price;
    lots = market.baseLotsDecimals >= 0
      ? budget * 10n ** BigInt(market.baseLotsDecimals) / sizingPrice
      : budget / (sizingPrice * 10n ** BigInt(-market.baseLotsDecimals));
  }
  if (input.action === 'trim') lots = lots * BigInt(z.number().int().min(1).max(9999).parse(input.bps)) / 10000n;
  if (lots <= 0n || lots > u64Max || (budget !== null && budget > u64Max)) throw new Error('Order quantity is outside SDK lot range');
  const packet = buildMarketOrderPacketFromMarketParams({
    side: buy ? Side.Bid : Side.Ask,
    baseUnits: decimal(lots, market.baseLotsDecimals), priceLimitUsd: decimal(limit, 6),
    minBaseUnitsToFill: '0', minQuoteLotsToFill: quoteLots(0n),
    numQuoteLots: budget === null ? null : quoteLots(budget),
    orderFlags: isIncrease(input.action) ? OrderFlags.None : OrderFlags.ReduceOnly,
  }, market);
  if (packet.numBaseLots !== lots || packet.priceInTicks === null || packet.priceInTicks <= 0n || packet.priceInTicks > u64Max) throw new Error('SDK conversion differs from permitted lots or price');
  const instruction = buildPlaceMarketOrderIxResolved({ ...input.context, orderPacket: packet });
  const signers = instruction.accounts.filter(account => isSignerRole(account.role));
  if (signers.length !== 1 || signers[0]?.address !== input.context.trader.positionAuthority) throw new Error('Order requires an unexpected signer');
  return { instruction, packet, signedBaseLots: (buy ? lots : -lots).toString(), priceLimitUsdMicros: limit.toString() };
}

export function validateSignedPhoenixOrder(input: {
  bytes: Uint8Array; instruction: Instruction; delegate: Address;
  blockhash: Blockhash;
}) {
  if (input.bytes.length > 1232) throw new Error('Invalid transaction size');
  if (input.instruction.programAddress !== PHOENIX_PROGRAM_ADDRESS || !input.instruction.data) throw new Error('Phoenix order instruction required');
  const order = getPlaceMarketOrderDecoder().decode(input.instruction.data);
  if (order.priceInTicks === null || order.priceInTicks <= 0n || order.numBaseLots <= 0n) throw new Error('Price-bounded order required');
  const transaction = getTransactionDecoder().decode(input.bytes);
  const expected = compileTransaction(pipe(
    createTransactionMessage({ version: 0 }),
    message => setTransactionMessageFeePayer(input.delegate, message),
    // Solana serializes the blockhash, not its RPC expiry height. This does not verify expiry.
    message => setTransactionMessageLifetimeUsingBlockhash({ blockhash: input.blockhash, lastValidBlockHeight: 0n }, message),
    message => appendTransactionMessageInstructions([input.instruction], message),
  ));
  if (!Buffer.from(expected.messageBytes).equals(Buffer.from(transaction.messageBytes))) throw new Error('Signed transaction differs from approved order');
  const signers = Object.keys(transaction.signatures);
  const signature = transaction.signatures[input.delegate];
  if (signers.length !== 1 || signers[0] !== input.delegate || !signature) throw new Error('Only the delegate may sign');
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(getAddressEncoder().encode(input.delegate))]), format: 'der', type: 'spki' });
  if (!verify(null, Buffer.from(transaction.messageBytes), publicKey, Buffer.from(signature))) throw new Error('Invalid delegate signature');
  return { transactionId: getSignatureFromTransaction(transaction), blockhash: input.blockhash };
}
