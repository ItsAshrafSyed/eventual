import { afterEach, expect, it, vi } from 'vitest';
import { address, appendTransactionMessageInstructions, blockhash, compileTransaction, createKeyPairFromPrivateKeyBytes, createTransactionMessage, getAddressEncoder, getAddressFromPublicKey, getSignatureFromTransaction, getTransactionEncoder, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, signTransaction } from '@solana/kit';
import { z } from 'zod';
import { createMainnetExecutionPort } from './execution-worker.ts';
import { createVerifiedSolanaRpc } from './phoenix-account.ts';
import { createMainnetProgramVerifier, verifiedPrograms } from './mainnet-programs.ts';

afterEach(() => {vi.unstubAllGlobals();vi.restoreAllMocks();});

it('submits exact signed bytes with preflight and no RPC retries only after mainnet and program verification', async () => {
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
  expect(await port.sendExact(bytes)).toBe(identity);
  expect(verify).toHaveBeenCalledOnce();
  expect(calls[1]).toMatchObject({method:'sendTransaction',params:[Buffer.from(bytes).toString('base64'),{encoding:'base64',skipPreflight:false,maxRetries:0}]});
  mainnet=false;
  await expect(port.sendExact(bytes)).rejects.toThrow('not Solana mainnet');
  expect(calls).toHaveLength(3);
  mainnet=true;verify.mockRejectedValueOnce(new Error('Program upgraded'));
  await expect(port.sendExact(bytes)).rejects.toThrow('Program upgraded');
  expect(calls).toHaveLength(4);
  await expect(port.sendExact(bytes,()=>{throw new Error('Owner paused');})).rejects.toThrow('Owner paused');
  expect(calls).toHaveLength(5);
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
