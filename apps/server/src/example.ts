import { isFresh } from '../../../packages/core/src/index.ts';
import type { Store } from './store.ts';
import type { Market } from './jupiter.ts';

export const bitcoinExample = {name:'BTC downside hedge',description:'Short BTC when prediction odds and price confirm downside risk.',indexName:'Bitcoin downside · 2026',eventId:'POLY-89502',constituents:[{marketId:'POLY-1339768',weightBps:5000,inverted:false},{marketId:'POLY-701503',weightBps:3000,inverted:false},{marketId:'POLY-1339769',weightBps:2000,inverted:false}]};
export function exampleReadiness(store:Store,markets:Market[],now:number){
  const selected=bitcoinExample.constituents.map(item=>markets.find(market=>market.marketId===item.marketId));
  const mark=store.observations('BTC',1).at(-1);
  const ready=selected.every(item=>{const observation=item?store.observations(item.marketId,1).at(-1):undefined;return Boolean(item?.valid && item.status==='open' && observation && isFresh(observation,now));}) && Boolean(mark && isFresh(mark,now));
  return {...bitcoinExample,ready,markets:selected.filter(item=>item!==undefined),mark:mark && isFresh(mark,now)?mark:null,reason:ready?null:'Waiting for three active two-sided prediction quotes and a fresh Phoenix BTC mark.'};
}
