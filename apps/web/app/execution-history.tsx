'use client';
import { coingeckoConditionFormat, coingeckoSignalLabel } from '../../../packages/core/src/index.ts';
import type { ExecutionHistoryItem } from '../../server/src/execution-history.ts';
import { AssetIcon } from './asset-icon';
import type { PerpetualMarket } from './market-discovery';
import { perpetualCategory } from './market-discovery-model';
import { thresholdInput, usdInput } from './inputs';
import { FillBenchmark } from './research';

export function ExecutionHistory({ executions, labels, assets = [] }: {assets?:PerpetualMarket[];executions:ExecutionHistoryItem[];labels:Map<string,string>}) {
  return <div className="execution-list">{executions.map(item=><article key={item.id} className="execution-record">
    <header><div>{item.market && <AssetIcon symbol={item.market.symbol} imageUrl={assets.find(asset => asset.symbol === item.market?.symbol)?.imageUrl} category={perpetualCategory(assets.find(asset => asset.symbol === item.market?.symbol) ?? { symbol: item.market.symbol })} />}<span className="eyebrow">{item.mode === 'simulation' ? 'NATIVE SIMULATION' : 'PHOENIX'} · {item.market?.symbol ?? 'Market unverified'}</span><h3>{item.ruleId.startsWith('exit')?'Exit':item.ruleId === 'add'?'Add':item.ruleId === 'trim'?'Trim':'Entry'} <span className="outline-badge">{item.status.replaceAll('_',' ')}</span></h3></div><time dateTime={new Date(item.createdAt).toISOString()}>{new Date(item.createdAt).toLocaleString()}</time></header>
    {item.trigger ? <div className="trade-reason"><strong>{item.trigger.latched?'Continuing the authorized reduce-only exit':`Triggered when ${item.trigger.group.operator === 'AND'?'all':'any'} conditions passed`}</strong>{item.trigger.group.conditions.map((condition,index)=>{
      const result=item.trigger?.result.conditions[index];
      const format=(value:string)=>condition.kind==='coingecko' ? `${thresholdInput(value,coingeckoConditionFormat(condition.key).decimals)} ${coingeckoConditionFormat(condition.key).unit}` : condition.kind==='mark' && condition.measure==='level' ? `$${thresholdInput(value,6)}` : `${thresholdInput(value,2)}${condition.measure==='relative_change'?'%':condition.kind==='index'?' pts':condition.measure==='change'?' pp':'%'}`;
      return <p key={index}><span>{labels.get(condition.key) ?? (condition.kind === 'coingecko' ? coingeckoSignalLabel(condition.key) : condition.kind === 'mark' ? condition.key : condition.kind === 'index' ? 'Index unavailable' : 'Market unavailable')}</span><b>{result?.value ? format(result.value):'Unknown'}</b><span>{condition.operator === 'gte'?'≥':'≤'} {format(condition.threshold)}{condition.windowMs?` over ${condition.windowMs/60000} min`:''}</span><small>{result?.truth==='true'?'Met':result?.truth==='false'?'Not met':'Unknown'}</small></p>;
    })}</div>:<p className="fine-print">Trigger evidence is unavailable for this historical attempt.</p>}
    {item.fills.length ? <div className="fill-list">{item.fills.map(fill=>{
      const market=item.market;
      let price:string|null=null;
      if(market){let micros=BigInt(fill.priceTicks)*BigInt(market.tickSize);micros=market.baseLotsDecimals>=0?micros*10n**BigInt(market.baseLotsDecimals):micros/10n**BigInt(-market.baseLotsDecimals);price=usdInput(micros.toString());}
      return <p key={fill.eventIndex}><strong>{market ? decimalLots(fill.baseLots,market.baseLotsDecimals):`${fill.baseLots} lots`} {market?.symbol}</strong><span>filled{price?` at $${price}`:` · ${fill.priceTicks} ticks`}</span></p>;
    })}{item.fillsLimited && <p>Additional fills omitted. Inspect the stored transaction record.</p>}</div>:<p className="fine-print">{item.expiryEvidence ? 'Expired before execution. Position unchanged.' : ['PREPARED','SUBMITTED','UNCERTAIN','RECONCILING'].includes(item.status)?'Awaiting verified outcome. This account remains locked against replacement orders.':'No confirmed fill.'}</p>}
    {item.explorerUrl && item.fills.length > 0 && <FillBenchmark attemptId={item.id} />}
    <footer><details><summary>Transaction details</summary><p>{item.expiryEvidence ? `Finalized absence verified through slot ${item.expiryEvidence.slot}` : item.evidence ? `${item.evidence.source === 'local-native-simulation' ? 'Native VM receipt' : 'Finalized Solana receipt'} · slot ${item.evidence.transactionSlot}` : 'Receipt unverified'}</p><code>{item.transactionId}</code>{item.explorerUrl && <a href={item.explorerUrl} target="_blank" rel="noreferrer">View verified transaction ↗</a>}</details></footer>
  </article>)}</div>;
}
export function decimalLots(value:string,decimals:number):string {
  const amount=BigInt(value), magnitude=amount<0n?-amount:amount;
  if(decimals<=0)return (amount*10n**BigInt(-decimals)).toString();
  const digits=magnitude.toString().padStart(decimals+1,'0');
  return `${amount<0n?'-':''}${digits.slice(0,-decimals)}.${digits.slice(-decimals).replace(/0+$/,'') || '0'}`;
}
