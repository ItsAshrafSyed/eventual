import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { address, blockhash, getCompiledTransactionMessageDecoder, getTransactionDecoder } from '@solana/kit';
import { PHOENIX_PROGRAM_ADDRESS, PHOENIX_LOG_AUTHORITY_ADDRESS, PHOENIX_GLOBAL_CONFIGURATION_ADDRESS, Side, OrderFlags, getPlaceMarketOrderDecoder } from '@ellipsis-labs/rise';
import type { ResolvedPlaceOrderContext } from '@ellipsis-labs/rise';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { buildProtectedPhoenixOrder, validateSignedPhoenixOrder } from './phoenix-orders.ts';
import type { ExecutionPolicy } from '../../../packages/core/src/index.ts';

const require = createRequire(import.meta.url);
const pubkey = z.string().transform(value => address(value));
const fixture = z.object({
  actors: z.array(z.object({ pubkey, traderAccount: pubkey })),
  addresses: z.object({ perpAssetMap: pubkey, globalTraderIndex: z.array(pubkey).nonempty(), activeTraderBuffer: z.array(pubkey).nonempty() }),
  markets: z.array(z.object({ symbol: z.string(), orderbook: pubkey, spline: pubkey })),
}).parse(JSON.parse(readFileSync(require.resolve('@ellipsis-labs/rise/test-fixtures/default-localnet.json'), 'utf8')));
const owner = fixture.actors[0];
const delegate = fixture.actors[1];
const btc = fixture.markets.find(market => market.symbol === 'BTC');
if (!owner || !delegate || !btc) throw new Error('Official fixture incomplete');
// SDK brands describe fixture roles only; every address above is validated, not live-verified.
const context = {
  exchange: { phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS, logAuthorityAddress: PHOENIX_LOG_AUTHORITY_ADDRESS, globalConfigurationAddress: PHOENIX_GLOBAL_CONFIGURATION_ADDRESS, ...fixture.addresses },
  market: { marketAddress: btc.orderbook, splineCollection: btc.spline },
  trader: { authority: owner.pubkey, positionAuthority: delegate.pubkey, traderAccount: owner.traderAccount },
} as ResolvedPlaceOrderContext;
const now = 1_800_000_000_000;
const policy: ExecutionPolicy = {
  market: 'BTC', direction: 'long', totalNotionalUsdMicros: '2000000000', perOrderNotionalUsdMicros: '1000000000',
  maxLeverageBps: 20000, marginUsdMicros: '1000000000', slippageBps: 50,
  minEntryPriceUsdMicros: '90000000000', maxEntryPriceUsdMicros: '110000000000', expiresAt: now + 60000, minTradeIntervalMs: 5000, exitsAfterExpiry: true,
};
const input = {
  context, market: { symbol: 'BTC', tickSize: '1', baseLotsDecimals: 4 }, policy,
  mark: { key: 'BTC', source: 'phoenix', value: '100000000000', providerAt: null, receivedAt: now, valid: true },
  now, action: 'entry', notionalUsdMicros: '1000000000', actualPositionLots: '0',
} satisfies Parameters<typeof buildProtectedPhoenixOrder>[0];

describe('protected Phoenix IOC construction', () => {
  it('sizes at the adverse bid boundary and writes a hard quote cap in the real SDK instruction', () => {
    const result = buildProtectedPhoenixOrder(input);
    const decoded = getPlaceMarketOrderDecoder().decode(result.instruction.data);
    expect(decoded.side).toBe(Side.Bid);
    expect(decoded.numBaseLots).toBe(99n);
    expect(decoded.priceInTicks).toBe(10050000n);
    expect(decoded.numQuoteLots).toBe(1000000000n);
    expect(decoded.minBaseLotsToFill).toBe(0n);
    expect(decoded.orderFlags & OrderFlags.ReduceOnly).toBe(0);
  });
  it('clamps entry price to policy bounds and rounds bids down and asks up', () => {
    const coarse = { ...input.market, tickSize: '7' };
    const long = buildProtectedPhoenixOrder({ ...input, market: coarse, policy: { ...policy, maxEntryPriceUsdMicros: '100100000000' } });
    expect((long.packet.priceInTicks ?? 0n) * 7n * 10000n).toBeLessThanOrEqual(100100000000n);
    const short = buildProtectedPhoenixOrder({ ...input, market: coarse, policy: { ...policy, direction: 'short', minEntryPriceUsdMicros: '99900000000' } });
    expect(short.packet.side).toBe(Side.Ask);
    expect((short.packet.priceInTicks ?? 0n) * 7n * 10000n).toBeGreaterThanOrEqual(99900000000n);
  });
  it('reduces actual lots in either direction without applying entry caps or trade frequency', () => {
    for (const direction of ['long', 'short'] as const) {
      const result = buildProtectedPhoenixOrder({ ...input, action: 'exit', actualPositionLots: direction === 'long' ? '123456' : '-123456', policy: { ...policy, direction, perOrderNotionalUsdMicros: '1', totalNotionalUsdMicros: '1' }, now: policy.expiresAt + 1, mark: { ...input.mark, receivedAt: policy.expiresAt + 1 } });
      expect(result.packet.numBaseLots).toBe(123456n);
      expect(result.packet.numQuoteLots).toBeNull();
      expect(result.packet.orderFlags & OrderFlags.ReduceOnly).toBe(OrderFlags.ReduceOnly);
      expect(result.packet.side).toBe(direction === 'long' ? Side.Ask : Side.Bid);
    }
  });
  it('uses the signed adjustment amount and floors a trim without reversal', () => {
    const add = buildProtectedPhoenixOrder({ ...input, action: 'add', actualPositionLots: '100' });
    expect(add.signedBaseLots).toBe('99');
    expect(add.packet.numQuoteLots).toBe(1000000000n);
    expect(add.packet.orderFlags).toBe(OrderFlags.None);
    const trim = buildProtectedPhoenixOrder({ ...input, action: 'trim', actualPositionLots: '101', bps: 5000 });
    expect(trim.signedBaseLots).toBe('-50');
    expect(trim.packet.orderFlags & OrderFlags.ReduceOnly).toBe(OrderFlags.ReduceOnly);
    expect(() => buildProtectedPhoenixOrder({ ...input, action: 'trim', actualPositionLots: '1', bps: 5000 })).toThrow('quantity');
    expect(() => buildProtectedPhoenixOrder({ ...input, action: 'add', actualPositionLots: '0' })).toThrow('actual position');
  });
  it('handles negative base lot decimals and large exact integer amounts', () => {
    const large = '9007199254740993';
    const result = buildProtectedPhoenixOrder({ ...input, market: { ...input.market, baseLotsDecimals: -1 }, notionalUsdMicros: large, policy: { ...policy, slippageBps: 0, totalNotionalUsdMicros: large, perOrderNotionalUsdMicros: large } });
    expect(result.packet.numBaseLots).toBe(9007n);
    expect(result.signedBaseLots).toBe('9007');
    expect(result.packet.numQuoteLots).toBe(9007199254740993n);
  });
  it('rejects stale or wrong data, zero lots, expired policy, reversals and owner-signed order contexts', () => {
    expect(() => buildProtectedPhoenixOrder({ ...input, now: now + 10001 })).toThrow('Fresh Phoenix');
    expect(() => buildProtectedPhoenixOrder({ ...input, mark: { ...input.mark, source: 'jupiter' } })).toThrow('Fresh Phoenix');
    expect(() => buildProtectedPhoenixOrder({ ...input, notionalUsdMicros: '1' })).toThrow('quantity');
    expect(() => buildProtectedPhoenixOrder({ ...input, notionalUsdMicros: '1000000001' })).toThrow('notional');
    expect(() => buildProtectedPhoenixOrder({ ...input, policy: { ...policy, expiresAt: now } })).toThrow('expired');
    expect(() => buildProtectedPhoenixOrder({ ...input, action: 'exit', actualPositionLots: '-1' })).toThrow('authorized direction');
    expect(() => buildProtectedPhoenixOrder({ ...input, action: 'exit', actualPositionLots: '0' })).toThrow('actual position');
    expect(() => buildProtectedPhoenixOrder({ ...input, context: { ...context, trader: { ...context.trader, positionAuthority: context.trader.authority } } })).toThrow('Separate delegate');
  });
});

const records = z.object({ records: z.array(z.object({ label: z.string(), signature: z.string(), signedTransactionBase64: z.string(), instruction: z.object({ accounts: z.array(z.object({ address: pubkey, role: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]) })), dataBase64: z.string() }) })) }).parse(JSON.parse(readFileSync(new URL('../../../probes/fixtures/phoenix-capabilities.json', import.meta.url), 'utf8'))).records;

describe('compiled transaction validation against the approved instruction', () => {
  it('verifies actual historical local-VM delegate signatures and rejects tampering', () => {
    for (const label of ['delegate-entry', 'delegate-reduce-only-reduction', 'delegate-reduce-only-close']) {
      const record = records.find(record => record.label === label);
      if (!record) throw new Error('VM fixture missing');
      const bytes = Buffer.from(record.signedTransactionBase64, 'base64');
      const transaction = getTransactionDecoder().decode(bytes);
      const compiled = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
      const delegate = compiled.staticAccounts[0];
      if (!delegate || !compiled.lifetimeToken) throw new Error('Fixture lifetime missing');
      const validation = { bytes, instruction: { programAddress: PHOENIX_PROGRAM_ADDRESS, accounts: record.instruction.accounts, data: Buffer.from(record.instruction.dataBase64, 'base64') }, delegate, blockhash: blockhash(compiled.lifetimeToken) };
      expect(validateSignedPhoenixOrder(validation).transactionId).toBe(record.signature);
      expect(validateSignedPhoenixOrder(validation)).not.toHaveProperty('lastValidBlockHeight');
      const corrupted = Buffer.from(bytes); corrupted[1] = (corrupted[1] ?? 0) ^ 1;
      expect(() => validateSignedPhoenixOrder({ ...validation, bytes: corrupted })).toThrow('signature');
      expect(() => validateSignedPhoenixOrder({ ...validation, instruction: { ...validation.instruction, data: new Uint8Array([0]) } })).toThrow();
      expect(() => validateSignedPhoenixOrder({ ...validation, delegate: context.trader.authority })).toThrow('differs');
    }
  });
});
