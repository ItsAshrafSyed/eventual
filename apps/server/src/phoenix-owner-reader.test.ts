import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { base58 } from '@scure/base';
import { gunzipSync } from 'node:zlib';
import { address, getAddressEncoder } from '@solana/kit';
import { ACCOUNT_DISCRIMINANTS, decodeGlobalConfiguration, getAssociatedTokenAccountAddress, getTokenAccountEncoder, PHOENIX_PROGRAM_ADDRESS, SPL_TOKEN_PROGRAM_ADDRESS, TokenAccountState, USDC_MINT_ADDRESS } from '@ellipsis-labs/rise';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { PhoenixOwnerReader } from './phoenix-owner-reader.ts';
import { phoenixAuthoritySchema } from './phoenix-thesis-accounts.ts';
import * as snapshot from './phoenix-snapshot.ts';

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn(async () => {}) }));
let monotonic = 0;
let fixtureId = 0;
beforeEach(() => {
  monotonic = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => monotonic);
  vi.mocked(wait).mockImplementation(async (delay, _value, options) => { options?.signal?.throwIfAborted(); monotonic += delay ?? 0; });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.mocked(wait).mockReset().mockImplementation(async () => {}); });

function expiryHistory(variant = 'complete') {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const hash = (index: number) => { const bytes = Buffer.alloc(32); bytes.writeUInt32LE(index + 2); return base58.encode(bytes); };
  const target = base58.encode(Buffer.alloc(64, 7));
  const slots = Array.from({ length: variant === 'insufficient' ? 151 : 153 }, (_, index) => 1000 + index);
  if (variant === 'missing-slot') slots.splice(1, 1);
  const calls: { method: string; params: unknown[] | undefined }[] = [];
  const blockStarts: number[] = [];
  let inFlight = 0;
  let peakInFlight = 0;
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
    const request = z.object({ id: z.string(), method: z.string(), params: z.array(z.unknown()).optional() }).parse(JSON.parse(String(options?.body)));
    calls.push({ method: request.method, params: request.params });
    if (request.method === 'getBlock' && variant === 'rpc-error') return Response.json({ jsonrpc: '2.0', id: request.id, error: { code: -32004, message: `https://secret.example/?api-key=private ${target}`, data: { credential: 'do-not-log' } } });
    if (request.method === 'getBlock' && variant === 'throw-error') throw new Error(`https://secret.example/?api-key=private ${target}`);
    if (variant === 'timeout' && request.method === 'getBlock') return new Promise<Response>((_resolve, reject) => { options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }); });
    if (request.method === 'getBlock') {
      blockStarts.push(performance.now());
      inFlight++; peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 0));
      inFlight--;
    }
    let result: unknown;
    if (request.method === 'getGenesisHash') result = variant === 'wrong-genesis' ? 'wrong-network' : '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
    else if (request.method === 'getBlocksWithLimit') result = slots;
    else {
      const slot = z.number().int().parse(request.params?.[0]);
      const index = slot - 1000;
      result = variant === 'missing-block' && index === 1 ? null : { blockHeight: 100 + index + (variant === 'height-gap' && index === 1 ? 1 : 0), blockhash: hash(index), parentSlot: slot - 1, previousBlockhash: variant === 'hash-gap' && index === 1 ? hash(99) : hash(index - 1), signatures: variant === 'found' && index === 1 ? [target] : variant === 'invalid-signature' && index === 1 ? ['invalid'] : [] };
    }
    return Response.json({ jsonrpc: '2.0', id: request.id, result });
  });
  vi.stubGlobal('fetch', fetcher);
  return { reader: new PhoenixOwnerReader(`https://rpc.example/expiry-${fixtureId++}`), hash, input: { lowerBoundSlot: 1000n, lastValidBlockHeight: variant === 'wrong-expiry' ? 249n : 250n, blockhash: variant === 'missing-blockhash' ? hash(999) : hash(0), transactionId: target }, calls, blockStarts, maximumConcurrent: () => peakInFlight, warning };
}

it.each([0, 58])('locates an exact lease block from a finalized anchor %s blocks earlier', async distance => {
  const t = expiryHistory();
  expect(await t.reader.ownerBlockhashSlot({ anchorSlot: 1000n, blockhash: t.hash(distance), lastValidBlockHeight: BigInt(250 + distance) })).toBe(BigInt(1000 + distance));
  for (const call of t.calls.filter(call => call.method === 'getBlock')) expect(call.params?.[1]).toMatchObject({ transactionDetails: 'none', rewards: false, maxSupportedTransactionVersion: 0 });
});

it.each(['height-gap','missing-block','rpc-error','throw-error','wrong hash','anchor newer','incomplete list'] as const)('rejects an unverified lease block with %s', async variant => {
  const t = expiryHistory(variant === 'incomplete list' ? 'insufficient' : variant);
  const distance = variant === 'incomplete list' ? 200 : variant === 'anchor newer' ? -1 : 1;
  expect(await t.reader.ownerBlockhashSlot({ anchorSlot: 1000n, blockhash: t.hash(variant === 'wrong hash' ? 99 : distance), lastValidBlockHeight: BigInt(250 + distance) })).toBeNull();
});

it('combines the shared RPC budget with bounded two-block recovery batches', async () => {
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.mocked(wait).mockImplementation(async delay => { clock += delay ?? 0; });
  const { reader, input, blockStarts, maximumConcurrent } = expiryHistory();
  expect(await reader.ownerExpiredTransaction(input)).not.toBeNull();
  expect(blockStarts.slice(0, 2)).toEqual([400, 600]);
  expect(blockStarts.every((start, index) => index === 0 || start - (blockStarts[index - 1] ?? 0) >= 200)).toBe(true);
  expect(blockStarts.at(-1)).toBeGreaterThanOrEqual(75 * 500);
  expect(maximumConcurrent()).toBe(2);
  expect(vi.mocked(wait).mock.calls.every(([, , options]) => options?.signal instanceof AbortSignal)).toBe(true);
});

it('aborts pacing without starting another block batch', async () => {
  const controller = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
  const { reader, input, calls, warning } = expiryHistory();
  vi.mocked(wait).mockImplementation(async (delay, _value, options) => {
    if (calls.filter(call => call.method === 'getBlock').length >= 2) controller.abort();
    options?.signal?.throwIfAborted(); monotonic += delay ?? 0;
  });
  expect(await reader.ownerExpiredTransaction(input)).toBeNull();
  expect(calls.filter(call => call.method === 'getBlock')).toHaveLength(2);
  expect(vi.mocked(wait).mock.calls[0]?.[2]?.signal).toBe(controller.signal);
  expect(JSON.parse(String(warning.mock.calls[0]?.[0]))).toMatchObject({ reason: 'deadline', blocksRead: 2 });
});

it('proves expired signature absence only over a complete finalized chain through the first post-expiry block', async () => {
  const { reader, input, calls, maximumConcurrent } = expiryHistory();
  expect(await reader.ownerExpiredTransaction(input)).toEqual({ slot: 1151n, blockHeight: 251n, blockCount: 152, evidenceHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(calls.filter(call => call.method === 'getBlock')).toHaveLength(152);
  expect(maximumConcurrent()).toBe(2);
  expect(calls.find(call => call.method === 'getBlocksWithLimit')?.params).toEqual([1000, 256]);
  for (const call of calls.filter(call => call.method === 'getBlock')) expect(call.params?.[1]).toMatchObject({ transactionDetails: 'signatures', rewards: false, maxSupportedTransactionVersion: 0 });
});

it.each(['found', 'missing-slot', 'height-gap', 'hash-gap', 'missing-block', 'missing-blockhash', 'insufficient', 'wrong-genesis', 'invalid-signature', 'wrong-expiry'])('does not prove expiry with %s history', async variant => {
  const { reader, input } = expiryHistory(variant);
  expect(await reader.ownerExpiredTransaction(input)).toBeNull();
});

it.each([
  ['wrong-genesis', 'genesis', 'wrong_genesis'],
  ['height-gap', 'blocks', 'chain_gap'],
  ['missing-block', 'blocks', 'invalid_response'],
  ['found', 'blocks', 'signature_found'],
  ['wrong-expiry', 'blocks', 'expiry_mismatch'],
  ['throw-error', 'blocks', 'transport_or_runtime_error'],
])('logs only safe proof diagnostics for %s', async (variant, stage, reason) => {
  const { reader, input, warning } = expiryHistory(variant);
  expect(await reader.ownerExpiredTransaction(input)).toBeNull();
  expect(warning).toHaveBeenCalledTimes(1);
  const logged = JSON.parse(String(warning.mock.calls[0]?.[0]));
  expect(logged).toEqual({ event: 'owner_expiry_inconclusive', stage, reason, blocksRead: expect.any(Number) });
  const text = JSON.stringify(warning.mock.calls);
  for (const secret of [input.transactionId, input.blockhash, 'secret.example', 'rpc.example', 'api-key', 'private', 'do-not-log']) expect(text).not.toContain(secret);
});

it('logs an allowlisted RPC error code without provider messages or context', async () => {
  const { reader, input, warning } = expiryHistory('rpc-error');
  expect(await reader.ownerExpiredTransaction(input)).toBeNull();
  expect(warning).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ event: 'owner_expiry_inconclusive', stage: 'blocks', reason: 'rpc_error', blocksRead: 0, errorCode: -32004 }));
});

it('bounds incomplete historical evidence by one 45-second deadline', async () => {
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
  const { reader, input, calls } = expiryHistory('timeout');
  const proof = reader.ownerExpiredTransaction(input);
  await vi.waitFor(() => expect(calls.some(call => call.method === 'getBlock')).toBe(true));
  controller.abort();
  expect(await proof).toBeNull();
  expect(timeout).toHaveBeenCalledExactlyOnceWith(45000);
});

it('simulates token transfers with advisory decimal balances while preserving exact RPC integers', async () => {
  const requests: string[] = [];
  let slot = '18446744073709551615';
  let fee = '9007199254740993';
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
    const request = z.object({ id: z.string(), method: z.string() }).parse(JSON.parse(String(options?.body)));
    requests.push(request.method);
    const value = request.method === 'getFeeForMessage' ? fee : `{"err":null,"preTokenBalances":[{"uiTokenAmount":{"amount":"1253745","decimals":6,"uiAmount":1.253745,"uiAmountString":"1.253745"}}],"postTokenBalances":[{"uiTokenAmount":{"amount":"53745","decimals":6,"uiAmount":0.053745,"uiAmountString":"0.053745"}},{"uiTokenAmount":{"amount":"0","decimals":6,"uiAmount":0.0,"uiAmountString":"0"}}]}`;
    return new Response(`{"jsonrpc":"2.0","id":${JSON.stringify(request.id)},"result":{"context":{"slot":${slot}},"value":${value}}}`);
  }));
  const reader = new PhoenixOwnerReader('https://rpc.example');
  const input = { transaction: 'AA==', message: 'AA==', minContextSlot: 100n };
  expect(await reader.ownerSimulate(input)).toBe('9007199254740993');
  expect(requests).toEqual(['simulateTransaction', 'getFeeForMessage']);
  for (const invalidSlot of ['100.0', '100e0', '-0']) {
    slot = invalidSlot;
    await expect(reader.ownerSimulate(input)).rejects.toThrow('Invalid Solana RPC integer');
  }
  slot = '18446744073709551615';
  fee = '5000.5';
  await expect(reader.ownerSimulate(input)).rejects.toThrow('Invalid Solana RPC integer');
});

it('rejects oversized discovered owner arenas before deriving them or issuing the second account read', async () => {
  const fixture = z.object({ owner: z.string(), delegate: z.string(), addresses: z.object({ globalConfig: z.string(), globalTraderIndex: z.tuple([z.string()]), activeTraderBuffer: z.tuple([z.string()]) }), stages: z.array(z.object({ accounts: z.record(z.string(), z.object({ owner: z.string(), executable: z.boolean(), gzipBase64: z.string() })) })).nonempty() }).parse(JSON.parse(readFileSync(new URL('../../../probes/fixtures/phoenix-native-snapshot.json', import.meta.url), 'utf8')));
  const firstStage = fixture.stages[0]; if (!firstStage) throw new Error('Missing first native stage');
  const accounts = firstStage.accounts;
  const configKey = fixture.addresses.globalConfig;
  const gtiKey = fixture.addresses.globalTraderIndex[0];
  const raw = (key: string) => { const account = accounts[key]; if (!account) throw new Error('Missing native fixture account'); return { account, bytes: gunzipSync(Buffer.from(account.gzipBase64, 'base64')) }; };
  const encode = getAddressEncoder();
  const config = raw(configKey);
  const originalMint = encode.encode(decodeGlobalConfiguration(config.bytes).canonicalTokenMintKey);
  const offset = config.bytes.indexOf(Buffer.from(originalMint));
  expect(offset).toBeGreaterThan(0);
  Buffer.from(encode.encode(address('PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A'))).copy(config.bytes, offset);
  expect(decodeGlobalConfiguration(config.bytes).canonicalTokenMintKey).toBe('PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A');
  const gti = raw(gtiKey); gti.bytes.writeUInt16LE(100, 52);
  const atb = raw(fixture.addresses.activeTraderBuffer[0]);
  const wire = ({ account, bytes }: ReturnType<typeof raw>) => ({ owner: account.owner, executable: account.executable, data: [bytes.toString('base64'), 'base64'] });
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
    const request = z.object({ id: z.string(), method: z.string() }).parse(JSON.parse(String(options?.body)));
    if (request.method === 'getGenesisHash') return Response.json({ jsonrpc: '2.0', id: request.id, result: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' });
    return Response.json({ jsonrpc: '2.0', id: request.id, result: { context: { slot: 100 }, value: [wire(config), wire(gti), wire(atb)] } });
  });
  vi.stubGlobal('fetch', fetcher);
  const derive = vi.spyOn(snapshot, 'arenaAddresses');
  await expect(new PhoenixOwnerReader('https://rpc.example').ownerOperationContext({ owner: fixture.owner, delegatePublicKey: fixture.delegate, pdaIndex: 1 })).rejects.toThrow('Too many owner operation arenas');
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(derive.mock.calls).toEqual([['global_trader_index', 1], ['active_trader_buffer', 1]]);
});


it('strict withdrawal simulation accepts only the observed fee, immediate queue and exact owner USDC credit', async () => {
  const owner = phoenixAuthoritySchema.parse('83qdTjJ4rxfBSTzGsVvCqCCE6VNdYQmdjnJLdBYLTRw6');
  const ata = await getAssociatedTokenAccountAddress(owner, USDC_MINT_ADDRESS);
  const queue = 'E2PdNFupWRyfTersboFbTKroQ7hLvcZtgzNQ81buCDbT';
  let feeAtoms = 500000n;
  let creditAtoms = 10000000n;
  let queuedAtoms = 0n;
  const wire = (owner: string, bytes: ArrayLike<number>) => ({ owner, executable: false, data: [Buffer.from(bytes).toString('base64'), 'base64'], lamports: 1, rentEpoch: 1, space: bytes.length });
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
    const request = z.object({ id: z.string(), method: z.string() }).parse(JSON.parse(String(options?.body)));
    if (request.method === 'getFeeForMessage') return Response.json({ jsonrpc: '2.0', id: request.id, result: { context: { slot: 100 }, value: 5000 } });
    const queueData = Buffer.alloc(120);
    const discriminator = ACCOUNT_DISCRIMINANTS.WITHDRAW_QUEUE_HEADER; if (!discriminator) throw new Error('Missing native queue discriminator');
    Buffer.from(discriminator).copy(queueData);
    queueData.writeBigUInt64LE(queuedAtoms, 56); queueData.writeBigUInt64LE(feeAtoms, 64);
    const usdc = getTokenAccountEncoder().encode({ mint: USDC_MINT_ADDRESS, owner, amount: creditAtoms, delegateOption: 0, delegate: owner, state: TokenAccountState.Initialized, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: owner });
    return Response.json({ jsonrpc: '2.0', id: request.id, result: { context: { slot: 100 }, value: { err: null, accounts: [wire(PHOENIX_PROGRAM_ADDRESS, queueData), wire(SPL_TOKEN_PROGRAM_ADDRESS, usdc)] } } });
  });
  vi.stubGlobal('fetch', fetcher);
  const reader = new PhoenixOwnerReader('https://rpc.example');
  const input = { transaction: 'AA==', message: 'AA==', minContextSlot: 100n, withdrawal: { queue, feeAtoms: '500000', owner, usdcTokenAccount: ata, expectedUsdcAtoms: '10000000' } };
  expect(await reader.ownerSimulate(input)).toBe('5000');
  feeAtoms = 500001n;
  await expect(reader.ownerSimulate(input)).rejects.toThrow('did not match');
  feeAtoms = 500000n; creditAtoms = 9999999n;
  await expect(reader.ownerSimulate(input)).rejects.toThrow('did not match');
  creditAtoms = 10000000n; queuedAtoms = 1n;
  await expect(reader.ownerSimulate(input)).rejects.toThrow('did not match');
});
