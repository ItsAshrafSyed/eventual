import {z} from 'zod';
import {writeFile} from 'node:fs/promises';
const records=[];
for(const id of ['POLY-73040','POLY-73078','POLY-89502']){
 const response=await fetch(`https://api.jup.ag/prediction/v1/events/${id}`,{headers:process.env.JUPITER_API_KEY?{'x-api-key':process.env.JUPITER_API_KEY}:{},signal:AbortSignal.timeout(15000)});
 const body=z.object({metadata:z.object({title:z.string()}),markets:z.array(z.object({marketId:z.string(),title:z.string(),status:z.string(),pricing:z.unknown(),closeTime:z.number()}))}).passthrough().parse(await response.json());
 records.push({eventId:id,status:response.status,receivedAt:Date.now(),body});
 await new Promise(resolve=>setTimeout(resolve,2200));
}
await writeFile('probes/fixtures/judge-example-markets.json',JSON.stringify({checkedAt:new Date().toISOString(),quoteProviderTimestamp:null,records},null,2)+'\n');
process.stdout.write(JSON.stringify(records.map(r=>({eventId:r.eventId,status:r.status,title:r.body.metadata?.title,markets:r.body.markets?.map(m=>({id:m.marketId,title:m.title,status:m.status,pricing:m.pricing,closeTime:m.closeTime}))})))+'\n');
