import { readFileSync } from 'node:fs';
import { base58 } from '@scure/base';
import { getCompiledTransactionMessageDecoder, getTransactionDecoder } from '@solana/kit';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { decodeFinalizedOrder, decodeNativePhoenixEvents } from './phoenix-events.ts';

const records = z.object({ records: z.array(z.object({ label: z.string(), accepted: z.boolean(), signature: z.string(), signedTransactionBase64: z.string(), before: z.object({ childBaseLots: z.string().optional() }), innerInstructions: z.array(z.object({ programId: z.string(), topLevelIndex: z.number(), stackHeight: z.number(), dataBase64: z.string() })) })) }).parse(JSON.parse(readFileSync(new URL('../../../probes/fixtures/phoenix-capabilities.json', import.meta.url), 'utf8'))).records;
const official = z.array(z.object({ label: z.string(), eventOrdinal: z.number(), event: z.record(z.string(), z.unknown()) })).parse(JSON.parse(readFileSync(new URL('../../../probes/fixtures/phoenix-local-events.json', import.meta.url), 'utf8')));
const program = 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih';
const logs = (record: typeof records[number]) => record.innerInstructions.filter(ix => ix.programId === program).map(ix => Buffer.from(ix.dataBase64, 'base64'));
const eventTag = { SlotContext: 0, Header: 1, OrderFilled: 3, TradeSummary: 6, MarketSummary: 8, TraderRegistered: 9, TraderCollateralTransferred: 10, PricesUpdated: 29, PnL: 37, OrderPacket: 44, TraderDelegated: 47, TraderPreferenceBitsUpdated: 75 };
const bytes = z.array(z.string()).length(32).transform(value => base58.encode(Uint8Array.from(value.map(Number))));

describe('strict native Phoenix CPI decoder', () => {
  it('matches every official Rust-decoded event ordinal and exact fill/header/summary field across actual local transactions', () => {
    let total = 0;
    for (const record of records.filter(record => record.accepted)) {
      const decoded = decodeNativePhoenixEvents(logs(record));
      const reference = official.filter(item => item.label === record.label);
      expect(decoded).toHaveLength(reference.length);
      total += decoded.length;
      for (const { event, ordinal } of decoded) {
        const ref = reference[ordinal];
        if (!ref) throw new Error('Missing official event');
        expect(ref.eventOrdinal).toBe(ordinal);
        if (event.kind === 'slot') expect(event.slot.toString()).toBe(z.object({ slot: z.string() }).parse(ref.event.SlotContext).slot);
        else if (event.kind === 'header') {
          const header = z.object({ asset_id: z.string(), asset_symbol: z.object({ symbol_bytes: z.array(z.string()) }), tick_size: z.string(), base_lot_decimals: z.string(), quote_lot_decimals: z.string(), signer: bytes, trader_account: bytes }).parse(ref.event.Header);
          expect(event).toMatchObject({ market: { assetId: Number(header.asset_id), symbol: Buffer.from(header.asset_symbol.symbol_bytes.map(Number)).toString().replace(/\0+$/, ''), tickSize: header.tick_size, baseLotsDecimals: Number(header.base_lot_decimals) }, signer: header.signer, account: header.trader_account, quoteDecimals: Number(header.quote_lot_decimals) });
        } else if (event.kind === 'fill') {
          const fill = z.object({ side: z.string(), price: z.string(), base_lots_filled: z.string(), quote_lots_filled: z.string(), maker: bytes }).parse(ref.event.OrderFilled);
          expect(event).toMatchObject({ makerSide: fill.side, ticks: BigInt(fill.price), base: BigInt(fill.base_lots_filled), quote: BigInt(fill.quote_lots_filled), maker: fill.maker });
        } else if (event.kind === 'summary') {
          const summary = z.object({ trader: bytes, side: z.string(), base_lots_filled: z.string(), quote_lots_filled: z.string(), base_lot_position: z.string() }).parse(ref.event.TradeSummary);
          expect(event).toMatchObject({ account: summary.trader, takerSide: summary.side, base: BigInt(summary.base_lots_filled), quote: BigInt(summary.quote_lots_filled), position: BigInt(summary.base_lot_position) });
        } else if (event.kind === 'packet') expect(event.account).toBe(z.object({ trader: bytes }).parse(ref.event.OrderPacket).trader);
        else expect(Object.entries(eventTag).find(([,tag]) => tag === event.tag)?.[0]).toBe(Object.keys(ref.event)[0]);
      }
    }
    expect(total).toBe(87);
  });
  it('fails closed on missing, duplicate, corrupt and unknown event batches', () => {
    const record = records.find(item => item.label === 'delegate-entry'); if (!record) throw new Error('Missing fixture');
    const [lengths, log] = logs(record); if (!lengths || !log) throw new Error('Missing logs');
    const unknown = Buffer.from(log); unknown[16] = 255;
    for (const invalid of [[log], [lengths], [lengths,log,lengths,log], [lengths,log.subarray(0,-1)], [lengths, Buffer.concat([log,Buffer.alloc(1)])], [lengths,unknown]]) expect(() => decodeNativePhoenixEvents(invalid)).toThrow();
  });
  it('binds exact signed bytes, scoped header, side, aggregate and transaction success', () => {
    const record = records.find(item => item.label === 'delegate-entry'); if (!record || !record.before.childBaseLots) throw new Error('Missing fixture');
    const signedBytes = Buffer.from(record.signedTransactionBase64, 'base64');
    const message = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(signedBytes).messageBytes);
    if (message.version !== 0) throw new Error('Wrong fixture message');
    const order = message.instructions[0];
    const account = message.staticAccounts[order?.accountIndices?.[4] ?? -1];
    const delegate = message.staticAccounts[0];
    const logAuthority = order?.accountIndices?.[1];
    if (!account || !delegate || logAuthority === undefined) throw new Error('Missing account indices');
    const inner = record.innerInstructions.map(ix => ({ programIdIndex: message.staticAccounts.findIndex(key => key === ix.programId), stackHeight: ix.stackHeight, accounts: [logAuthority], data: base58.encode(Buffer.from(ix.dataBase64,'base64')) }));
    // The old raw fixture stores CPI data and stack paths, not CPI account indices; the new VM proof tests actual CPI metadata.
    const rpc = { slot: 440208000n, version: 0, transaction: [record.signedTransactionBase64,'base64'], meta: { err: null, innerInstructions: [{ index: 0, instructions: inner }] } };
    const input = { raw: rpc, signedBytes, transactionId: record.signature, account, delegate, market: { symbol: 'BTC', assetId: 0, tickSize: '100', baseLotsDecimals: 4 }, expectedPositionLots: record.before.childBaseLots };
    expect(decodeFinalizedOrder(input)).toMatchObject({ kind: 'success', eventCount: 9, fills: [{ eventIndex: 4, signedBaseLots: '100', priceTicks: '100500' }] });
    expect(decodeFinalizedOrder({ ...input, raw: { ...rpc, meta: { ...rpc.meta, err: { InstructionError: [0, {Custom:6000}] } } } })).not.toHaveProperty('fills');
    for (const err of [false,0,[],{}, 'provider temporarily unavailable', {InstructionError:[2,'InvalidArgument']}, {InstructionError: [false, 'Custom']}]) expect(() => decodeFinalizedOrder({...input,raw:{...rpc,meta:{...rpc.meta,err}}})).toThrow();
    expect(decodeFinalizedOrder({ ...input, raw: null })).toBeNull();
    expect(() => decodeFinalizedOrder({ ...input, transactionId: 'wrong' })).toThrow('signature');
    expect(() => decodeFinalizedOrder({ ...input, market: { ...input.market, assetId: 1 } })).toThrow('header');
    expect(() => decodeFinalizedOrder({ ...input, expectedPositionLots: '1' })).toThrow('TradeSummary');
    expect(() => decodeFinalizedOrder({ ...input, raw: { ...rpc, meta: { ...rpc.meta, innerInstructions: null } } })).toThrow('logs');
    expect(() => decodeFinalizedOrder({ ...input, raw: { ...rpc, transaction: ['wrong','base64'] } })).toThrow('persisted bytes');
  });
});
