import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { blockhash, getBase58Decoder } from '@solana/kit';
import { ACCOUNT_DISCRIMINANTS, HAWKEYE_PROGRAM_ADDRESS, HAWKEYE_RETURN_VERSION, PHOENIX_PROGRAM_ADDRESS, buildHawkeyeViewMarginIx, decodeHawkeyeReturnData, encodeHawkeyeSimulationTransaction } from '@ellipsis-labs/rise';
import type { ActiveTraderBufferAddressArray, GlobalTraderIndexAddressArray } from '@ellipsis-labs/rise';
import { z } from 'zod';
import { PhoenixAccountReader, resolveSolanaRpcUrl } from '../apps/server/src/phoenix-account.ts';

const slot = z.number().int().nonnegative().safe();
const encoded = (limit: number) => z.string().min(1).max(limit).refine(value => value.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(value));
const nativeAccount = z.object({ owner: z.string(), executable: z.boolean(), data: z.tuple([encoded(13_981_016), z.literal('base64')]) });
const context = z.object({ slot });
const loader = 'BPFLoaderUpgradeab1e11111111111111111111111';
const directory = '/tmp/eventual-phoenix-programs';
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const jsonify = (value: unknown) => JSON.stringify(value, (_key, v: unknown) => typeof v === 'bigint' ? v.toString() : v, 2) + '\n';
const accountSchema = z.object({ context, value: nativeAccount });
function parseRpcJson(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) => {
    if (typeof value !== 'number') return value;
    assert(context?.source && /^-?(0|[1-9]\d*)$/.test(context.source) && context.source.length <= 21, 'Invalid RPC integer');
    return Number.isSafeInteger(value) ? value : BigInt(context.source);
  });
}
assert.deepEqual(parseRpcJson('{"slot":101,"rentEpoch":18446744073709551615}'), { slot: 101, rentEpoch: 18446744073709551615n });
for (const token of ['101.0', '101e0', '18446744073709551615.1']) assert.throws(() => parseRpcJson(`{"slot":${token}}`));
function decodeBase64(value: string) {
  const bytes = Buffer.from(value, 'base64');
  assert.equal(bytes.toString('base64'), value, 'Invalid base64 payload');
  return bytes;
}
function readProgramPointer(account: z.infer<typeof nativeAccount>) {
  assert(account.executable && account.owner === loader, 'Invalid upgradeable Program account');
  const bytes = decodeBase64(account.data[0]);
  assert(bytes.length === 36 && bytes.readUInt32LE(0) === 2, 'Invalid Program state');
  return getBase58Decoder().decode(bytes.subarray(4));
}
function readElf(account: z.infer<typeof nativeAccount>, contextSlot: number) {
  assert(!account.executable && account.owner === loader, 'Invalid ProgramData owner');
  const bytes = decodeBase64(account.data[0]);
  assert(bytes.length > 109 && bytes.length <= 10_485_760 && bytes.readUInt32LE(0) === 3 && [0, 1].includes(bytes[12] ?? -1), 'Invalid ProgramData state');
  const deployedSlot = bytes.readBigUInt64LE(4);
  assert(deployedSlot <= BigInt(contextSlot), 'Deployment slot exceeds context');
  const binary = bytes.subarray(45);
  assert(binary.subarray(0, 7).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1])) && binary.readUInt16LE(18) === 247, 'Invalid SBF ELF');
  return { binary, deployedSlot };
}
function activePrefix(account: z.infer<typeof nativeAccount>, kind: 'GLOBAL_TRADER_INDEX_HEADER' | 'ACTIVE_TRADER_BUFFER_HEADER', expectedActive: number) {
  assert(account.owner === PHOENIX_PROGRAM_ADDRESS && !account.executable, 'Invalid arena owner');
  const bytes = decodeBase64(account.data[0]);
  const tag = ACCOUNT_DISCRIMINANTS[kind];
  assert(tag);
  assert(bytes.length === 96 && bytes.subarray(0, 8).equals(Buffer.from(tag)), 'Invalid arena header');
  const active = bytes.readUInt16LE(54);
  assert(active > 0 && active <= bytes.readUInt16LE(52) && active === expectedActive, 'Active arena discovery changed');
  return active;
}
const simulation = z.object({ context, value: z.object({ err: z.literal(null), returnData: z.object({ programId: z.literal(HAWKEYE_PROGRAM_ADDRESS), data: z.tuple([encoded(152), z.literal('base64')]) }) }) });
function parseMargin(response: unknown, minimum: number) {
  const result = simulation.parse(response);
  assert(result.context.slot >= minimum, 'Simulation context below requested floor');
  const bytes = decodeBase64(result.value.returnData.data[0]);
  assert.equal(bytes.length, 112, 'Invalid Hawkeye portfolio return size');
  const decoded = decodeHawkeyeReturnData(bytes);
  assert(decoded.kind === 'view_margin' && decoded.version === HAWKEYE_RETURN_VERSION && decoded.riskState.label !== 'unknown' && decoded.riskTier.label !== 'unknown', 'Invalid Hawkeye margin return');
  assert(bytes[14] === 0 || bytes[14] === 1, 'Invalid liquidation bit');
  return { result, decoded };
}
async function run(mode: string) {
  const resolvedUrl = resolveSolanaRpcUrl(process.env);
  assert(resolvedUrl, 'Configure a Solana RPC');
  const url: string = resolvedUrl;
  let nextId = 0;
  async function request(method: 'getAccountInfo' | 'getMultipleAccounts' | 'getLatestBlockhash' | 'simulateTransaction', params: unknown[]) {
    const id = ++nextId;
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(30_000), body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
    assert(response.ok && response.body, 'RPC request failed');
    const stream = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const chunk = await stream.read();
        if (chunk.done) break;
        length += chunk.value.byteLength;
        assert(length <= 16 * 1024 * 1024, 'RPC response too large');
        chunks.push(chunk.value);
      }
    } finally { await stream.cancel(); }
    const parsed = z.object({ jsonrpc: z.literal('2.0'), id: z.literal(id), result: z.unknown(), error: z.never().optional() }).parse(parseRpcJson(Buffer.concat(chunks, length).toString('utf8')));
    return parsed.result;
  }
  if (mode === '--dump') {
    const program = accountSchema.parse(await request('getAccountInfo', [HAWKEYE_PROGRAM_ADDRESS, { encoding: 'base64', commitment: 'finalized' }]));
    const programDataAddress = readProgramPointer(program.value);
    const data = accountSchema.parse(await request('getAccountInfo', [programDataAddress, { encoding: 'base64', commitment: 'finalized', minContextSlot: program.context.slot }]));
    assert(data.context.slot >= program.context.slot);
    const { binary, deployedSlot } = readElf(data.value, data.context.slot);
    await mkdir(directory, { recursive: true });
    await writeFile(`${directory}/phoenix_hawkeye.so`, binary);
    const output = { completed: true, verification: 'LIVE_READ_ONLY_ARTIFACT_FETCH', checkedAt: new Date().toISOString(), sdk: '@ellipsis-labs/rise@0.12.1', rpc: '[configured RPC, redacted]', commitment: 'finalized', transactionsSubmitted: 0, programId: HAWKEYE_PROGRAM_ADDRESS, programDataAddress, programReadSlot: program.context.slot, programDataReadSlot: data.context.slot, deployedSlot, bytes: binary.length, sha256: digest(binary) };
    await writeFile('probes/fixtures/phoenix-hawkeye-program.json', jsonify(output));
    console.log(jsonify(output));
    return;
  }
  assert.equal(mode, '--margin');
  const owner = '83qdTjJ4rxfBSTzGsVvCqCCE6VNdYQmdjnJLdBYLTRw6';
  const account = 'JBUARfdh3GNpFxnMxKsxonK8Ge8796j6DD47JZfAUr5e';
  const { snapshot } = await new PhoenixAccountReader(url).snapshot({ owner, account });
  const { exchange } = snapshot;
  assert.equal(snapshot.child.account, account);
  const positionSlot = slot.parse(Number(snapshot.slot));
  // Atomic state requires all registered arenas; Hawkeye receives only active-prefix arenas.
  const headerAddresses = [exchange.globalTraderIndex[0], exchange.activeTraderBuffer[0]];
  const headerPair = z.object({ context, value: z.tuple([nativeAccount, nativeAccount]) }).parse(await request('getMultipleAccounts', [headerAddresses, { encoding: 'base64', commitment: 'finalized', minContextSlot: positionSlot, dataSlice: { offset: 0, length: 96 } }]));
  assert(headerPair.context.slot >= positionSlot);
  const gtiCount = activePrefix(headerPair.value[0], 'GLOBAL_TRADER_INDEX_HEADER', exchange.globalTraderIndex.length);
  const atbCount = activePrefix(headerPair.value[1], 'ACTIVE_TRADER_BUFFER_HEADER', exchange.activeTraderBuffer.length);
  const instruction = buildHawkeyeViewMarginIx({ ...exchange, globalTraderIndex: exchange.globalTraderIndex.slice(0, gtiCount) as GlobalTraderIndexAddressArray, activeTraderBuffer: exchange.activeTraderBuffer.slice(0, atbCount) as ActiveTraderBufferAddressArray, traderAccount: snapshot.child.account });
  const latest = z.object({ context, value: z.object({ blockhash: z.string(), lastValidBlockHeight: slot }) }).parse(await request('getLatestBlockhash', [{ commitment: 'finalized', minContextSlot: headerPair.context.slot }]));
  assert(latest.context.slot >= headerPair.context.slot);
  const wire = encodeHawkeyeSimulationTransaction({ instruction, blockhash: blockhash(latest.value.blockhash), lastValidBlockHeight: BigInt(latest.value.lastValidBlockHeight) });
  const wireBytes = decodeBase64(wire);
  assert(wireBytes.length <= 1232, 'Hawkeye simulation transaction too large');
  const { result, decoded } = parseMargin(await request('simulateTransaction', [wire, { commitment: 'finalized', encoding: 'base64', minContextSlot: latest.context.slot, replaceRecentBlockhash: true, sigVerify: false }]), latest.context.slot);
  const output = { completed: true, verification: 'LIVE_READ_ONLY_NATIVE_SIMULATION', checkedAt: new Date().toISOString(), sdk: '@ellipsis-labs/rise@0.12.1', rpc: '[configured RPC, redacted]', transactionsSubmitted: 0, commitment: 'finalized', owner, account, positionSlot: snapshot.slot, positionReadAccounts: snapshot.readAccounts, positions: snapshot.child.positions, positionQuoteCollateralLots: snapshot.child.quoteCollateralLots, arenaDiscoverySlot: headerPair.context.slot, blockhashReadSlot: latest.context.slot, simulationSlot: result.context.slot, simulationProgram: instruction.programAddress, simulationAccounts: instruction.accounts, instructionDataBase64: Buffer.from(instruction.data).toString('base64'), unsignedTransactionSha256: digest(wireBytes), returnData: result.value.returnData, margin: decoded, simulationOnly: true, note: 'Position snapshot and read-only simulation are separate finalized-bank observations; successful view is not order affordability or a receipt.' };
  await writeFile('probes/fixtures/phoenix-hawkeye-margin.json', jsonify(output));
  console.log(jsonify(output));
}

try {
  const mode = process.argv[2];
  if (mode === '--dump' || mode === '--margin') await run(mode);
  else throw new Error('Use --dump or --margin');
} catch {
  console.error('Hawkeye read-only probe failed; RPC endpoint and raw errors redacted.');
  process.exitCode = 1;
}
