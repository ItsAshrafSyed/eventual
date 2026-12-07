import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {base58} from '@scure/base';
import {z} from 'zod';
import {DatabaseSync} from 'node:sqlite';
const directory=await mkdtemp(join(tmpdir(),'eventual-production-restart-'));
const database=join(directory,'eventual.sqlite');
const origin='http://localhost:3000',url='http://127.0.0.1:8788';
function launch(){return spawn(process.execPath,['apps/server/src/main.ts'],{stdio:'ignore',env:{PATH:process.env.PATH,HOME:process.env.HOME,API_PORT:'8788',APP_ORIGIN:origin,DATABASE_PATH:database,SIMULATION_DATABASE_PATH:join(directory,'simulation.sqlite')}});}
async function request(path:string,body?:unknown,cookie?:string){return fetch(url+path,{method:body===undefined?'GET':'POST',headers:{origin,...(body===undefined?{}:{'content-type':'application/json'}),...(cookie?{cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(3000)});}
async function ready(child:ReturnType<typeof launch>){for(let i=0;i<60;i++){if(child.exitCode!==null)throw new Error('Production API exited before readiness');try{const response=await request('/api/status');if(response.ok){assert.equal(z.object({executionEnabled:z.boolean()}).parse(await response.json()).executionEnabled,false);return;}}catch(error){if(!(error instanceof TypeError))throw error;}await new Promise(resolve=>setTimeout(resolve,100));}throw new Error('Production API readiness timed out');}
async function stop(child:ReturnType<typeof launch>){if(child.exitCode!==null)return;await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('API did not shut down cleanly'));},10000);child.once('exit',()=>{clearTimeout(timer);resolve();});child.kill('SIGTERM');});}
let child=launch();
try{
 await ready(child);
 const key=generateKeyPairSync('ed25519'),owner=base58.encode(key.publicKey.export({format:'der',type:'spki'}).subarray(-32));
 const challenge=z.object({challengeId:z.string(),message:z.string()}).parse(await(await request('/api/auth/challenge',{owner})).json());
 const verify=await request('/api/auth/verify',{challengeId:challenge.challengeId,signature:sign(null,Buffer.from(challenge.message),key.privateKey).toString('base64')});assert.equal(verify.status,200);
 const cookie=verify.headers.getSetCookie().find(value=>value.startsWith('eventual_session='))?.split(';')[0];assert(cookie);
 const definition={name:'Persistent production startup proof',market:'BTC',direction:'long',collateralUsdMicros:'1000000',notionalUsdMicros:'1000000',leverageBps:10000,indexVersions:[],entry:{operator:'AND',conditions:[{kind:'mark',key:'BTC',measure:'level',operator:'gte',threshold:'1'}]},exit:{operator:'OR',conditions:[{kind:'mark',key:'BTC',measure:'level',operator:'lte',threshold:'1'}]}};
 const saved=await request('/api/theses',definition,cookie);assert.equal(saved.status,201);const thesis=z.object({thesis:z.object({id:z.string()})}).parse(await saved.json());
 await stop(child);child=launch();await ready(child);
 const records=z.object({theses:z.array(z.object({id:z.string(),state:z.string()}))}).parse(await(await request('/api/theses',undefined,cookie)).json());assert(records.theses.some(item=>item.id===thesis.thesis.id&&item.state==='DRAFT'));
 assert.equal((await request('/api/auth/verify',{challengeId:challenge.challengeId,signature:sign(null,Buffer.from(challenge.message),key.privateKey).toString('base64')})).status,401);
 assert.equal((await request(`/api/theses/${thesis.thesis.id}/arm`,{},cookie)).status,503);
 const db=new DatabaseSync(database,{readOnly:true});const migrations=db.prepare('SELECT count(*) AS count FROM schema_migrations').get()?.count;const journal=db.prepare('PRAGMA journal_mode').get()?.journal_mode;assert.equal(journal,'wal');assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok');db.close();
 const output={checkedAt:new Date().toISOString(),verification:'LOCAL_PRODUCTION_PROCESS_RESTART',runtime:process.version,completed:true,migrations,journalMode:journal,persistedAuthenticatedSession:true,persistedDraft:true,singleUseChallengeReplayRejected:true,mainnetArmRejected:true,databaseIntegrity:'ok',externalTransactionsSubmitted:0,providerAvailability:'Not asserted by this persistence probe',hostedDeploymentVerified:false};
 await writeFile('probes/fixtures/production-restart.json',JSON.stringify(output,null,2)+'\n');process.stdout.write(JSON.stringify(output)+'\n');
}finally{await stop(child);}
