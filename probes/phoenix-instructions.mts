import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { address, isSignerRole } from '@solana/kit';
import { z } from 'zod';
import {
  PHOENIX_PROGRAM_ADDRESS, PHOENIX_LOG_AUTHORITY_ADDRESS, PHOENIX_GLOBAL_CONFIGURATION_ADDRESS,
  OrderFlags, Side, buildDelegateTraderIxResolved, buildRegisterTraderIxResolved,
  buildMarketOrderPacketFromMarketParams, buildPlaceMarketOrderIxResolved,
  buildTransferCollateralIxResolved, buildTransferCollateralChildToParentIxResolved,
  getPhoenixTraderSubaccountAddress, getPlaceMarketOrderDecoder, getRegisterTraderInstructionDecoder,
  type Authority, type ResolvedPlaceOrderContext,
} from '@ellipsis-labs/rise';

// Public deterministic upstream fixture identities only. No keys or transactions are signed.
const require = createRequire(import.meta.url);
const manifest = z.object({ version: z.string() }).parse(require('@ellipsis-labs/rise/package.json'));
assert.equal(manifest.version, '0.12.1');
const fixturePath = require.resolve('@ellipsis-labs/rise/test-fixtures/default-localnet.json');
const fixtureBytes = await readFile(fixturePath);
const pubkey = z.string().transform(value => address(value));
const fixture = z.object({
  actors: z.array(z.object({ name: z.string(), pubkey, traderAccount: pubkey })),
  addresses: z.object({ perpAssetMap: pubkey, globalTraderIndex: z.array(pubkey).nonempty(), activeTraderBuffer: z.array(pubkey).nonempty() }),
  markets: z.array(z.object({ symbol: z.string(), orderbook: pubkey, spline: pubkey, baseLotDecimals: z.number().int(), tickSizeInQuoteLotsPerBaseLot: z.number().int() })),
}).parse(JSON.parse(fixtureBytes.toString()));
const owner = fixture.actors.find(actor => actor.name === 'taker0');
const delegate = fixture.actors.find(actor => actor.name === 'taker1');
const market = fixture.markets.find(market => market.symbol === 'BTC');
assert(owner && delegate && market);
assert.notEqual(owner.pubkey, delegate.pubkey);
// SDK role brands annotate the validated public fixture. They do not attest live account ownership.
const ownerAuthority = owner.pubkey as Authority;
const child = await getPhoenixTraderSubaccountAddress({ authority: ownerAuthority, traderPdaIndex: 0, subaccountIndex: 1, phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS });
const exchange = { phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS, logAuthorityAddress: PHOENIX_LOG_AUTHORITY_ADDRESS,
  globalConfigurationAddress: PHOENIX_GLOBAL_CONFIGURATION_ADDRESS };
const registration = buildRegisterTraderIxResolved({ exchange,
  trader: { payer: ownerAuthority, authority: ownerAuthority, traderAccount: child },
  maxPositions: 1n, traderPdaIndex: 0, traderSubaccountIndex: 1, disableCollateralSweep: true });
const registrationData = getRegisterTraderInstructionDecoder().decode(registration.data);
assert.equal(registrationData.traderPreferenceBits, 1);
assert.equal(registrationData.subaccountIndex, 1);
const delegation = buildDelegateTraderIxResolved({ exchange, trader: { authority: ownerAuthority, traderAccount: child }, newPositionAuthority: delegate.pubkey });
const revocationCandidate = buildDelegateTraderIxResolved({ exchange, trader: { authority: ownerAuthority, traderAccount: child }, newPositionAuthority: owner.pubkey });
const context = {
  exchange: { ...exchange, ...fixture.addresses },
  market: { marketAddress: market.orderbook, splineCollection: market.spline },
  trader: { authority: owner.pubkey, positionAuthority: delegate.pubkey, traderAccount: child },
} as ResolvedPlaceOrderContext;
const marketParams = { tickSize: market.tickSizeInQuoteLotsPerBaseLot, baseLotsDecimals: market.baseLotDecimals };
const entryPacket = buildMarketOrderPacketFromMarketParams({ side: Side.Bid, baseUnits: '0.01', minBaseUnitsToFill: '0', priceLimitUsd: '101000' }, marketParams);
const entry = buildPlaceMarketOrderIxResolved({ ...context, orderPacket: entryPacket });
const reductionPacket = buildMarketOrderPacketFromMarketParams({ side: Side.Ask, baseUnits: '0.005', minBaseUnitsToFill: '0', priceLimitUsd: '99000', orderFlags: OrderFlags.ReduceOnly }, marketParams);
const reduction = buildPlaceMarketOrderIxResolved({ ...context, orderPacket: reductionPacket });
const close = buildPlaceMarketOrderIxResolved({ ...context, orderPacket: { ...reductionPacket, numBaseLots: entryPacket.numBaseLots } });
const transfer = buildTransferCollateralIxResolved({ exchange: context.exchange,
  trader: { authority: ownerAuthority, positionAuthority: delegate.pubkey as Authority, srcTraderAccount: owner.traderAccount as ResolvedPlaceOrderContext['trader']['traderAccount'], dstTraderAccount: child }, amount: 1n });
const sweep = buildTransferCollateralChildToParentIxResolved({ exchange: context.exchange,
  trader: { authority: ownerAuthority, positionAuthority: delegate.pubkey as Authority, childTraderAccount: child, parentTraderAccount: owner.traderAccount as ResolvedPlaceOrderContext['trader']['traderAccount'] } });
const orders = [entry, reduction, close];
for (const instruction of orders) {
  const decoded = getPlaceMarketOrderDecoder().decode(instruction.data);
  assert(decoded.priceInTicks !== null && decoded.priceInTicks > 0n);
  assert.equal(decoded.minBaseLotsToFill, 0n);
  const signers = instruction.accounts.filter(account => isSignerRole(account.role)).map(account => account.address);
  assert.deepEqual(signers, [delegate.pubkey]);
}
for (const instruction of [reduction, close]) assert.equal(getPlaceMarketOrderDecoder().decode(instruction.data).orderFlags & OrderFlags.ReduceOnly, OrderFlags.ReduceOnly);
for (const instruction of [registration, delegation, revocationCandidate]) assert(instruction.accounts.some(account => account.address === owner.pubkey && isSignerRole(account.role)));
assert.deepEqual(transfer.accounts.filter(account => isSignerRole(account.role)).map(account => account.address), [delegate.pubkey]);
assert.deepEqual(sweep.accounts.filter(account => isSignerRole(account.role)), []);
const instructions = { registration, delegation, entry, reduction, close, transfer, sweep, revocationCandidate };
const result = { probe: 'phoenix-local-instruction-construction', checkedAt: new Date().toISOString(), runtime: process.version, sdkVersion: manifest.version,
  fixtureSha256: createHash('sha256').update(fixtureBytes).digest('hex'), evidenceLevel: 'LOCAL_INSTRUCTION_ASSERTIONS_ONLY',
  simulation: 'NOT_RUN_BY_THIS_PROBE; see phoenix-capabilities.json for separate local VM evidence', delegation: 'NOT_VERIFIED_BY_THIS_PROBE', isolation: 'NOT_VERIFIED_BY_THIS_PROBE', transactionsSigned: 0, transactionsSubmitted: 0,
  owner: owner.pubkey, delegate: delegate.pubkey, child,
  registrationData, entryPacket, reductionPacket,
  instructions: Object.fromEntries(Object.entries(instructions).map(([name, instruction]) => [name, {
    programAddress: instruction.programAddress, requiredSigners: instruction.accounts.filter(account => isSignerRole(account.role)).map(account => account.address),
    accounts: instruction.accounts, dataBase64: Buffer.from(instruction.data).toString('base64'),
  }])),
};
const output = JSON.stringify(result, (_, value: unknown) => typeof value === 'bigint' ? value.toString() : value, 2) + '\n';
await writeFile('probes/fixtures/phoenix-instructions.json', output);
console.log(JSON.stringify({ evidenceLevel: result.evidenceLevel, sdkVersion: manifest.version, assertions: 'passed', simulation: result.simulation, transactionsSigned: 0, transactionsSubmitted: 0 }));
