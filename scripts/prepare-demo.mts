import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {z} from 'zod';
import {resolveSolanaRpcUrl} from '../apps/server/src/phoenix-account.ts';

const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const evidenceSchema=z.object({programId:z.string(),programDataAddress:z.string(),bytes:z.number().int().positive(),sha256:z.string().regex(/^[0-9a-f]{64}$/)});
async function cached(path:string,sha256:string){try{const bytes=await readFile(path);if(digest(bytes)!==sha256)throw new Error(`Cached demo artifact hash differs: ${path}`);return true;}catch(error){if(error instanceof Error && 'code' in error && error.code==='ENOENT')return false;throw error;}}
async function save(path:string,bytes:Uint8Array,sha256:string){if(digest(bytes)!==sha256)throw new Error('Downloaded artifact differs from pinned evidence; revalidate integrations before updating it.');const temporary=`${path}.${process.pid}.tmp`;await writeFile(temporary,bytes,{mode:0o600});await rename(temporary,path);}
const archive='/tmp/eventual-rise-probe-source.tar.gz',archiveSha='76606d47327a01302de7157ca15457d5e72649200d98a664eefb2376bfce6426';
if(!await cached(archive,archiveSha)){
 const response=await fetch('https://codeload.github.com/Ellipsis-Labs/rise-public/tar.gz/84e95e5946aae60d4911ec509d43c1c27d5d3a62',{signal:AbortSignal.timeout(30000)});
 if(!response.ok)throw new Error('Pinned official Rise source download failed');
 const bytes=new Uint8Array(await response.arrayBuffer());if(bytes.length>16000000)throw new Error('Unexpected source archive size');await save(archive,bytes,archiveSha);
}
const programs=z.object({results:z.array(evidenceSchema.extend({name:z.string()}))}).parse(JSON.parse(await readFile('probes/fixtures/phoenix-programs.json','utf8'))).results;
const hawkeye=evidenceSchema.parse(JSON.parse(await readFile('probes/fixtures/phoenix-hawkeye-program.json','utf8')));
const artifacts=[...programs.map(item=>({...item,name:item.name})),{...hawkeye,name:'phoenix_hawkeye'}];
await mkdir('/tmp/eventual-phoenix-programs',{recursive:true,mode:0o700});
const rpcUrl=resolveSolanaRpcUrl(process.env);
async function rpc(method:string,params:unknown[]){if(!rpcUrl)throw new Error('Configure HELIUS_API_KEY or SOLANA_RPC_URL to fetch pinned native binaries.');const response=await fetch(rpcUrl,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(30000)}).catch(()=>{throw new Error('Read-only artifact RPC request failed; endpoint redacted');});if(!response.ok)throw new Error('Read-only artifact RPC returned an error');return z.object({result:z.unknown()}).parse(await response.json()).result;}
let genesisVerified=false;
for(const artifact of artifacts){
 const path=`/tmp/eventual-phoenix-programs/${artifact.name}.so`;
 if(await cached(path,artifact.sha256))continue;
 if(!genesisVerified){if(await rpc('getGenesisHash',[])!=='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d')throw new Error('Mainnet read-only RPC required for pinned artifacts');genesisVerified=true;}
 const account=z.object({value:z.object({owner:z.literal('BPFLoaderUpgradeab1e11111111111111111111111'),executable:z.literal(false),data:z.tuple([z.string().max(14000000),z.literal('base64')])})}).parse(await rpc('getAccountInfo',[artifact.programDataAddress,{encoding:'base64',commitment:'finalized'}]));
 const bytes=Buffer.from(account.value.data[0],'base64');if(bytes.readUInt32LE()!==3 || bytes.length!==artifact.bytes+45)throw new Error('Pinned program loader layout changed');await save(path,bytes.subarray(45),artifact.sha256);
}
process.stdout.write(JSON.stringify({event:'native_demo_artifacts_verified',programs:artifacts.length,externalTransactionsSubmitted:0})+'\n');
