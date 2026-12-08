import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { address, appendTransactionMessageInstructions, blockhash, compileTransaction, createKeyPairFromPrivateKeyBytes, createTransactionMessage, getAddressEncoder, getAddressFromPublicKey, getSignatureFromTransaction, getTransactionEncoder, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, signTransaction } from '@solana/kit';
import { z } from 'zod';
import { createMainnetExecutionPort } from './execution-worker.ts';
import { createVerifiedSolanaRpc } from './phoenix-account.ts';
import { createMainnetProgramVerifier, lighthouseProgram, verifiedPrograms } from './mainnet-programs.ts';

afterEach(() => {vi.unstubAllGlobals();vi.restoreAllMocks();});

it.each([{ maxRetries: 0n }, { maxRetries: 2n }] satisfies { maxRetries: 0n | 2n }[])('submits exact signed bytes with bounded RPC retries $maxRetries only after mainnet and program verification', async ({ maxRetries }) => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const acknowledged = vi.spyOn(console, 'info').mockImplementation(() => {});
  const key = await createKeyPairFromPrivateKeyBytes(Buffer.alloc(32,34));
  const owner = await getAddressFromPublicKey(key.publicKey);
  const tx = await signTransaction([key],compileTransaction(pipe(createTransactionMessage({version:0}),m=>setTransactionMessageFeePayer(owner,m),m=>setTransactionMessageLifetimeUsingBlockhash({blockhash:blockhash(owner),lastValidBlockHeight:100n},m),m=>appendTransactionMessageInstructions([],m))));
  const bytes = Uint8Array.from(getTransactionEncoder().encode(tx));
  const identity = getSignatureFromTransaction(tx);
  let mainnet = true;
  const calls: unknown[] = [];
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async(_url,options)=>{
    const payload=z.object({id:z.string(),method:z.string(),params:z.array(z.unknown()).optional()}).parse(JSON.parse(String(options?.body)));
    calls.push(payload);
    return Response.json({jsonrpc:'2.0',id:payload.id,result:payload.method==='getGenesisHash'?(mainnet?'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d':'wrong-cluster'):identity});
  });
  vi.stubGlobal('fetch',fetcher);
  const rpc=createVerifiedSolanaRpc('https://rpc.example');
  const verify=vi.fn(async()=>{});
  const port=createMainnetExecutionPort(rpc,async()=>{throw new Error('No inspect');},true,verify);
  expect(await (maxRetries === 0n ? port.sendExact(bytes) : port.sendExact(bytes, undefined, maxRetries))).toBe(identity);
  expect(acknowledged).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ event: 'mainnet_submission_acknowledged' }));
  expect(verify).toHaveBeenCalledOnce();
  expect(calls[1]).toMatchObject({method:'sendTransaction',params:[Buffer.from(bytes).toString('base64'),{encoding:'base64',skipPreflight:false,maxRetries:Number(maxRetries)}]});
  mainnet=false;
  await expect(port.sendExact(bytes)).rejects.toThrow('not Solana mainnet');
  expect(calls).toHaveLength(3);
  mainnet=true;verify.mockRejectedValueOnce(new Error('Program upgraded'));
  await expect(port.sendExact(bytes)).rejects.toThrow('Program upgraded');
  expect(calls).toHaveLength(4);
  await expect(port.sendExact(bytes,()=>{throw new Error('Owner paused');})).rejects.toThrow('Owner paused');
  expect(calls).toHaveLength(5);
  expect(warning.mock.calls.map(([message]) => JSON.parse(String(message)).stage)).toEqual(['verify_mainnet', 'verify_programs', 'before_send']);
  expect(acknowledged).toHaveBeenCalledTimes(1);
});

it.each(['http429', 'blockhash', 'native', 'malformed'])('logs only safe submission diagnostics for %s', async failure => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const acknowledged = vi.spyOn(console, 'info').mockImplementation(() => {});
  const key = await createKeyPairFromPrivateKeyBytes(Buffer.alloc(32, 35));
  const owner = await getAddressFromPublicKey(key.publicKey);
  const tx = await signTransaction([key], compileTransaction(pipe(createTransactionMessage({ version: 0 }), message => setTransactionMessageFeePayer(owner, message), message => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash(owner), lastValidBlockHeight: 100n }, message), message => appendTransactionMessageInstructions([{ programAddress: address('11111111111111111111111111111111'), accounts: [], data: new Uint8Array([1]) }], message))));
  const bytes = Uint8Array.from(getTransactionEncoder().encode(tx));
  const identity = getSignatureFromTransaction(tx);
  const methods: string[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
    const request = z.object({ id: z.string(), method: z.string() }).parse(JSON.parse(String(options?.body)));
    methods.push(request.method);
    if (request.method === 'getGenesisHash') return Response.json({ jsonrpc: '2.0', id: request.id, result: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' });
    if (failure === 'http429') return new Response('private provider response body', { status: 429 });
    const err = failure === 'native' ? { InstructionError: [0, { Custom: 6001 }] } : failure === 'malformed' ? { provider: 'private credential' } : 'BlockhashNotFound';
    return Response.json({ jsonrpc: '2.0', id: request.id, error: { code: -32002, message: `https://secret.example/?api-key=private ${identity}`, data: { err, logs: ['private provider logs'], sensitive: owner } } });
  }));
  const port = createMainnetExecutionPort(createVerifiedSolanaRpc('https://rpc.example/?api-key=private'), async () => { throw new Error('Unused inspect'); }, true, async () => {});
  await expect(port.sendExact(bytes)).rejects.toThrow();
  expect(acknowledged).not.toHaveBeenCalled();
  expect(methods).toEqual(['getGenesisHash', 'sendTransaction']);
  const logs = warning.mock.calls.map(([message]) => JSON.parse(String(message)));
  if (failure === 'http429') expect(logs).toEqual([{ event: 'solana_submission_failed', stage: 'rpc_send', reason: 'http_error', httpStatus: 429 }]);
  else if (failure === 'malformed') expect(logs).toEqual([expect.objectContaining({ event: 'solana_submission_failed', stage: 'rpc_send' })]);
  else expect(logs).toEqual([
    { event: 'solana_rpc_preflight_rejected', errorCode: -32002, transactionError: failure === 'native' ? { InstructionError: [0, { Custom: '6001' }] } : 'BlockhashNotFound' },
    { event: 'solana_submission_failed', stage: 'rpc_send', reason: 'rpc_error', errorCode: -32002 },
  ]);
  const text = JSON.stringify(logs);
  for (const secret of [owner, identity, 'private', 'provider', 'rpc.example', 'secret.example', 'api-key', 'https']) expect(text).not.toContain(secret);
});

it.each(['pointer','deployment','hash'] as const)('blocks a changed native program %s before enabling execution',async mutation=>{
  const values=verifiedPrograms.flatMap(pin=>{
    const program=Buffer.alloc(36);program.writeUInt32LE(2);Buffer.from(getAddressEncoder().encode(address(pin.data))).copy(program,4);
    const data=Buffer.alloc(45+pin.bytes);data.writeUInt32LE(3);data.writeBigUInt64LE(pin.slot,4);
    if(pin===verifiedPrograms[0]){if(mutation==='pointer')program[4]=(program[4]??0)^1;if(mutation==='deployment')data.writeBigUInt64LE(pin.slot+1n,4);}
    return [{owner:'BPFLoaderUpgradeab1e11111111111111111111111',executable:true,data:[program.toString('base64'),'base64']},{owner:'BPFLoaderUpgradeab1e11111111111111111111111',executable:false,data:[data.toString('base64'),'base64']}];
  });
  vi.stubGlobal('fetch',vi.fn<typeof fetch>().mockImplementation(async(_url,options)=>{const {id}=z.object({id:z.string()}).parse(JSON.parse(String(options?.body)));return Response.json({jsonrpc:'2.0',id,result:{context:{slot:500000000},value:values}});}));
  await expect(createMainnetProgramVerifier(createVerifiedSolanaRpc('https://rpc.example'))()).rejects.toThrow(mutation==='hash'?'does not match verified artifacts':'changed');
});

it.each([false, true])('requires Lighthouse immutability during full and cached program verification (cached=%s)', async cached => {
  const originalHashes = verifiedPrograms.map(pin => pin.hash);
  let reads = 0;
  let mutable = !cached;
  const values = verifiedPrograms.flatMap(pin => {
    const program = Buffer.alloc(36); program.writeUInt32LE(2); Buffer.from(getAddressEncoder().encode(address(pin.data))).copy(program, 4);
    const data = Buffer.alloc(45 + pin.bytes); data.writeUInt32LE(3); data.writeBigUInt64LE(pin.slot, 4);
    Reflect.set(pin, 'hash', createHash('sha256').update(data.subarray(45)).digest('hex'));
    return [
      { owner: 'BPFLoaderUpgradeab1e11111111111111111111111', executable: true, bytes: program },
      { owner: 'BPFLoaderUpgradeab1e11111111111111111111111', executable: false, bytes: data },
    ];
  });
  try {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
      const { id } = z.object({ id: z.string() }).parse(JSON.parse(String(options?.body)));
      const value = values.map((account, index) => {
        const bytes = Buffer.from(reads ? account.bytes.subarray(0, 45) : account.bytes);
        if (mutable && index === verifiedPrograms.findIndex(pin => pin.program === lighthouseProgram) * 2 + 1) bytes[12] = 1;
        return { owner: account.owner, executable: account.executable, data: [bytes.toString('base64'), 'base64'] };
      });
      reads++;
      return Response.json({ jsonrpc: '2.0', id, result: { context: { slot: 500000000 }, value } });
    }));
    const verify = createMainnetProgramVerifier(createVerifiedSolanaRpc('https://rpc.example'));
    if (cached) { await verify(); mutable = true; }
    await expect(verify()).rejects.toThrow('must remain immutable');
    expect(reads).toBe(cached ? 2 : 1);
  } finally {
    verifiedPrograms.forEach((pin, index) => Reflect.set(pin, 'hash', originalHashes[index]));
  }
});
