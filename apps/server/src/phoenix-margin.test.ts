import { readFileSync } from 'node:fs';
import { getTransactionDecoder, blockhash, address, AccountRole } from '@solana/kit';
import { buildHawkeyeViewMarginIx, buildHawkeyeViewMarginForAssetIx, HAWKEYE_PROGRAM_ADDRESS, PHOENIX_PROGRAM_ADDRESS } from '@ellipsis-labs/rise';
import type { HawkeyeTraderViewAccounts } from '@ellipsis-labs/rise';
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { decodeNativeAsset, decodeNativePortfolio, nativeMarginWire, verifyNativeMarginInstruction } from './phoenix-margin.ts';

const row = z.object({ returnData: z.string(), decoded: z.record(z.string(), z.unknown()), instruction: z.object({ accounts: z.array(z.object({ address: z.string(), role: z.number() })), programAddress: z.string(), dataBase64: z.string() }) });
const fixture = z.object({ account: z.string(), assetId: z.number(), before: row, after: row, asset: row }).parse(JSON.parse(readFileSync(new URL('../../../probes/fixtures/phoenix-hawkeye-vm.json', import.meta.url), 'utf8')));
const live = z.object({ account: z.string(), returnData: z.object({ programId: z.literal(HAWKEYE_PROGRAM_ADDRESS), data: z.tuple([z.string(), z.literal('base64')]) }), margin: z.record(z.string(), z.unknown()) }).parse(JSON.parse(readFileSync(new URL('../../../probes/fixtures/phoenix-hawkeye-margin.json', import.meta.url), 'utf8')));
const minimum = 101n;
const receivedAt = 1800000000000;
const reply = (encoded: string, slot = minimum, programId = HAWKEYE_PROGRAM_ADDRESS) => ({ context: { slot }, value: { err: null, returnData: { programId, data: [encoded, 'base64'] } } });
function portfolio(encoded: string) {
  return decodeNativePortfolio({ response: reply(encoded), minimum, receivedAt, account: fixture.account });
}
const asset = (encoded: string, assetId = fixture.assetId) => decodeNativeAsset({ response: reply(encoded), minimum, receivedAt, account: fixture.account, assetId, symbol: 'BTC' });
const mutate = (encoded: string, change: (bytes: Buffer) => void) => {
  const bytes = Buffer.from(encoded, 'base64');
  change(bytes);
  return bytes.toString('base64');
};

describe('Hawkeye deployed program return data', () => {
  it('preserves exact quantities from the actual flat and nonflat VM margins, with separate context', () => {
    for (const evidence of [fixture.before, fixture.after]) {
      const result = portfolio(evidence.returnData);
      expect(result).toEqual({ kind: 'available', account: fixture.account, program: HAWKEYE_PROGRAM_ADDRESS, commitment: 'finalized', slot: '101', receivedAt, totals: evidence.decoded });
    }
    expect(portfolio(fixture.after.returnData).totals.initialMarginQuoteLots).toBe('50000000');
    expect(portfolio(fixture.after.returnData).totals.unrealizedPnlQuoteLots).toBe('-5000000');
    expect(decodeNativePortfolio({ response: { context: { slot: minimum }, value: { err: null, returnData: live.returnData } }, minimum, receivedAt, account: live.account }).totals).toEqual(live.margin);
  });
  it('binds the actual VM asset row, mark and native position to the requested asset', () => {
    expect(asset(fixture.asset.returnData).totals).toEqual(fixture.asset.decoded);
    expect(asset(fixture.asset.returnData).totals.baseLots).toBe('100');
    expect(asset(fixture.asset.returnData).totals.markPriceTicks).toBe('100000');
    expect(() => asset(fixture.asset.returnData, fixture.assetId + 1)).toThrow('bound');
    expect(() => asset(fixture.before.returnData)).toThrow();
    expect(() => portfolio(fixture.asset.returnData)).toThrow();
  });
  it('preserves signed and unsigned 64 bit quantities without float conversion', () => {
    const result = portfolio(mutate(fixture.after.returnData, bytes => {
      bytes.writeBigInt64LE(-(1n << 63n), 16);
      bytes.writeBigUInt64LE((1n << 64n) - 1n, 40);
    }));
    expect(result.totals.collateralQuoteLots).toBe('-9223372036854775808');
    expect(result.totals.withdrawableCollateralQuoteLots).toBe('18446744073709551615');
    expect(() => JSON.stringify(result)).not.toThrow();
  });
  it.each([0, 8, 12, 13, 14])('rejects a corrupted unsupported portfolio tag at offset %s', offset => {
    expect(() => portfolio(mutate(fixture.after.returnData, bytes => { bytes[offset] = 255; }))).toThrow();
  });
  it.each([0, 12, 14, 16, 17])('rejects a corrupted unsupported asset tag at offset %s', offset => {
    expect(() => asset(mutate(fixture.asset.returnData, bytes => { bytes[offset] = 255; }))).toThrow();
  });
  it('rejects wrong program, malformed payload, old/overflow slot and simulation failure', () => {
    const encoded = fixture.after.returnData;
    const parse = (response: unknown) => decodeNativePortfolio({ response, minimum, receivedAt, account: fixture.account });
    for (const result of [
      reply(encoded, minimum, PHOENIX_PROGRAM_ADDRESS),
      reply(encoded, minimum - 1n),
      reply(encoded, 1n << 64n),
      reply(encoded.slice(0, -4)),
      reply(Buffer.concat([Buffer.from(encoded, 'base64'), Buffer.alloc(1)]).toString('base64')),
      reply(encoded.replace(/==$/, 'AA')),
      { ...reply(encoded), value: { ...reply(encoded).value, err: 'AccountNotFound' } },
    ]) expect(() => parse(result)).toThrow();
    expect(parse(reply(encoded, (1n << 64n) - 1n)).slot).toBe('18446744073709551615');
  });
});

describe('Hawkeye read-only transaction', () => {
  // SDK fixture records the exact native account order and role values from local program execution.
  const addr = z.string().transform(value => address(value));
  const keys = z.tuple([addr, addr, addr, addr, addr, addr]).parse(fixture.after.instruction.accounts.map(meta => meta.address));
  const accounts: HawkeyeTraderViewAccounts = { phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS, globalConfigurationAddress: keys[1] as HawkeyeTraderViewAccounts['globalConfigurationAddress'], globalTraderIndex: [keys[2] as HawkeyeTraderViewAccounts['globalTraderIndex'][0]], activeTraderBuffer: [keys[3] as HawkeyeTraderViewAccounts['activeTraderBuffer'][0]], perpAssetMap: keys[4] as HawkeyeTraderViewAccounts['perpAssetMap'], traderAccount: keys[5] as HawkeyeTraderViewAccounts['traderAccount'] };
  const lifetime = { blockhash: blockhash('11111111111111111111111111111111'), lastValidBlockHeight: 1000n };
  it('matches the verified instruction and emits unsigned wire data for both views', () => {
    for (const [instruction, raw, assetId] of [
      [buildHawkeyeViewMarginIx(accounts), fixture.after.instruction, undefined],
      [buildHawkeyeViewMarginForAssetIx({ ...accounts, assetId: fixture.assetId }), fixture.asset.instruction, fixture.assetId],
    ] as const) {
      expect(instruction.accounts).toEqual(raw.accounts);
      expect(instruction.programAddress).toBe(raw.programAddress);
      expect(Buffer.from(instruction.data).toString('base64')).toBe(raw.dataBase64);
      expect(() => verifyNativeMarginInstruction(instruction, accounts, assetId)).not.toThrow();
      const wire = nativeMarginWire(accounts, lifetime, assetId);
      const tx = getTransactionDecoder().decode(Buffer.from(wire, 'base64'));
      expect(Object.values(tx.signatures)).toEqual([null]);
    }
  });
  it('rejects writable/signer metas, foreign program, wrong account and argument bytes', () => {
    const instruction = buildHawkeyeViewMarginIx(accounts);
    for (const altered of [
      { ...instruction, accounts: instruction.accounts.map(meta => ({ ...meta, role: AccountRole.WRITABLE })) },
      { ...instruction, accounts: instruction.accounts.map(meta => ({ ...meta, role: AccountRole.READONLY_SIGNER })) },
      { ...instruction, programAddress: PHOENIX_PROGRAM_ADDRESS },
      { ...instruction, accounts: instruction.accounts.slice().reverse() },
      { ...instruction, data: new Uint8Array(8) },
    ]) expect(() => verifyNativeMarginInstruction(altered, accounts)).toThrow('read-only');
  });
});
