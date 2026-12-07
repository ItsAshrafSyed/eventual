import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { serve } from '@hono/node-server';
import { z } from 'zod';
import { computeIndex, isFresh } from '../../../packages/core/src/index.ts';
import type { Observation } from '../../../packages/core/src/index.ts';
import { Store } from './store.ts';
import { AccountProvisioner } from './account-provisioner.ts';
import { OwnerOperations } from './owner-operations.ts';
import type { OwnerOperationReader } from './owner-operations.ts';
import { ExecutionWorker } from './execution-worker.ts';
import type { NativeExecutionPort } from './execution-worker.ts';
import type { PhoenixAccountReader } from './phoenix-account.ts';
import { createApp, evaluateThesis } from './app.ts';
import { bitcoinExample } from './example.ts';
import type { Market } from './jupiter.ts';
import type { PhoenixCollector } from './phoenix.ts';

export type LocalRuntime={marketSnapshot():Promise<{symbol:string;assetId:number;tickSize:string;baseLotsDecimals:number;priceTicks:string;slot:string;receivedAt:number}>;mode:'simulation';port:NativeExecutionPort;ownerReader:OwnerOperationReader;accountReader:Pick<PhoenixAccountReader,'snapshot'>;provisionerReader:Pick<PhoenixAccountReader,'findUnusedNamespace'>;fundWallet(owner:string):Promise<void>;fundDelegate(delegate:string):Promise<void>;sendOwnerSigned(bytes:Uint8Array,identity:{owner:string;thesisId:string;id:string}):Promise<string>;advanceWithdrawalCooldown():Promise<void>};
export async function createLocalDemo(factory:(store:Store)=>Promise<LocalRuntime>, {path,origin,hosted=false}:{path:string;origin:string;hosted?:boolean}){
  if(!path.includes('eventual-local-demo-rise-'))throw new Error('Disposable simulation path required');
  const store=new Store({path,mode:'simulation'});
  try{
  const runtime=await factory(store);
  if(runtime.mode!=='simulation'||runtime.port.scope!=='local-native-simulation')throw new Error('Native local simulation port required');
  const masterKey=randomBytes(32).toString('base64');
  const provisioner=new AccountProvisioner({store,reader:runtime.provisionerReader,masterKey,localNativeSimulation:true});
  const ownerOperations=new OwnerOperations(store,runtime.ownerReader,Date.now,provisioner,{kind:'local-native-simulation'});
  const worker=new ExecutionWorker(store,runtime.port,masterKey);
  const fixture=z.object({records:z.array(z.object({body:z.object({eventId:z.string().optional(),category:z.string().optional(),metadata:z.object({title:z.string()}),markets:z.array(z.object({marketId:z.string(),title:z.string()}))})}))}).parse(JSON.parse(readFileSync(new URL('../../../probes/fixtures/judge-example-markets.json',import.meta.url),'utf8')));
  const event=fixture.records.find(item=>item.body.markets.some(m=>m.marketId===bitcoinExample.constituents[0]?.marketId));
  if(!event)throw new Error('Verified real prediction market metadata fixture missing');
  let phase:'entry'|'exit'|'stale'='exit';
  let currentMarkets:Market[]=[];
  let nativeMark:string|null=null;
  async function observe(){
    const now=Date.now();
    const value=phase==='entry'?'6000':'1000';
    const receivedAt=now;
    currentMarkets=bitcoinExample.constituents.map(item=>{
      const metadata=event?.body.markets.find(m=>m.marketId===item.marketId);
      if(!metadata)throw new Error('Example metadata identity missing');
      store.addObservation({source:'jupiter',key:item.marketId,value,providerAt:null,receivedAt,valid:phase!=='stale',...(phase==='stale'?{reason:'Simulation feed marked stale'}:{})});
      return {marketId:item.marketId,title:metadata.title,eventTitle:event?.body.metadata.title??null,eventId:event?.body.eventId??null,category:event?.body.category??null,status:'open',closeTime:null,probabilityBps:value,receivedAt,providerAt:null,valid:phase!=='stale',reason:'Controlled simulation signal; not a live Jupiter quote'};
    });
    const native=await runtime.marketSnapshot();
    nativeMark=(BigInt(native.priceTicks)*BigInt(native.tickSize)*10n**BigInt(native.baseLotsDecimals)).toString();
    store.addObservation({source:'phoenix',key:'BTC',value:nativeMark,providerAt:null,receivedAt,valid:phase!=='stale',reason:'Local native VM price; not a live Phoenix quote'});
    const owners=z.array(z.object({owner:z.string()})).parse(store.db.prepare('SELECT DISTINCT owner FROM indexes').all());
    for(const {owner}of owners)for(const index of store.listIndexes(owner)){
      const observations=new Map<string,Observation>(index.definition.constituents.flatMap(item=>{const observation=store.observations(item.marketId,1).at(-1);return observation?[[item.marketId,observation]]:[];}));
      const result=computeIndex({definition:index.definition,observations,now});
      store.addObservation({source:'index',key:index.versionId,value:result.valid?result.value:'0',providerAt:null,receivedAt:result.valid?result.receivedAt:now,valid:result.valid,...(!result.valid?{reason:result.reason}:{})});
    }
  }
  await observe();
  const schedulerState={status:'connected' as const,nextRequestAt:0,lastSuccessAt:Date.now(),error:null};
  const collector={scheduler:{state:schedulerState},snapshot:()=>currentMarkets,refreshQuotes:async(marketIds:string[])=>({markets:currentMarkets.filter(market=>marketIds.includes(market.marketId)),error:null}),expireClosed:()=>{},subscribe:()=>{},discover:async()=>({markets:currentMarkets,error:null}),discoverEvent:async()=>({markets:currentMarkets,error:null})};
  const phoenix:Pick<PhoenixCollector,'state'|'snapshot'|'readTraderState'>={state:{status:'connected',lastSuccessAt:Date.now(),metadataReceivedAt:Date.now(),error:null},snapshot:(now=Date.now())=>{const mark=store.observations('BTC',1).at(-1);return [{symbol:'BTC',name:'Bitcoin · local native VM',marketStatus:'active',assetId:0,marketPubkey:'',tickSize:100,baseLotsDecimals:4,isolatedOnly:false,maxLeverage:1,metadataReceivedAt:now,markPriceUsdMicros:mark?.value??null,receivedAt:mark?.receivedAt??null,providerAt:null,valid:Boolean(mark&&isFresh(mark,now)),reason:'LOCAL NATIVE SIMULATION'}];},readTraderState:async()=>{throw new Error('Use native simulation account inspection');}};
  const app=createApp({store,collector,phoenix,accountReader:runtime.accountReader,accountProvisioner:provisioner,ownerOperations,origin,localNative:{...(hosted?{scope:'hosted-browser-session' as const}:{}),worker,fundWallet:runtime.fundWallet,fundDelegate:runtime.fundDelegate,sendOwnerSigned:runtime.sendOwnerSigned,advanceWithdrawalCooldown:runtime.advanceWithdrawalCooldown,fire:async next=>{phase=next;await observe();}}});
  let cycle:Promise<void>|undefined;
  const timer=setInterval(()=>{if(cycle)return;cycle=(async()=>{try{await observe();const owners=z.array(z.object({owner:z.string()})).parse(store.db.prepare('SELECT DISTINCT owner FROM theses').all());for(const {owner}of owners)for(const thesis of store.listTheses(owner)){evaluateThesis(store,thesis,Date.now());if(!['DRAFT','CANCELLED','COMPLETED','EXPIRED'].includes(thesis.state))await worker.tick(thesis.id);}}catch{process.stderr.write('Local native observation cycle failed; orders remain guarded.\n');}finally{cycle=undefined;}})();},2000);
  let closed=false;
  return {app,close:async()=>{if(closed)return;closed=true;clearInterval(timer);await cycle;store.close();}};
  }catch(error){store.close();throw error;}
}
export async function startLocalDemo(factory:(store:Store)=>Promise<LocalRuntime>){
  const path=z.string().min(1).parse(process.env.EVENTUAL_LOCAL_DEMO_DB);
  const demo=await createLocalDemo(factory,{path,origin:process.env.APP_ORIGIN??'http://localhost:3000'});
  const port=z.coerce.number().int().min(1024).max(65535).parse(process.env.API_PORT??8787);
  const server=serve({fetch:demo.app.fetch,hostname:'127.0.0.1',port});
  await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);}).catch(async error=>{await demo.close();throw error;});
  process.stdout.write(JSON.stringify({event:'local_native_demo_started',port,mode:'simulation',database:path,externalTransactionsSubmitted:0})+'\n');
  await new Promise<void>(resolve=>{let stopping=false;const stop=()=>{if(stopping)return;stopping=true;server.close(()=>{void demo.close().then(resolve);});};process.once('SIGINT',stop);process.once('SIGTERM',stop);});
}
