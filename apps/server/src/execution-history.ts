import { base58 } from '@scure/base';
import { z } from 'zod';
import { receiptEvidenceSchema } from './attempts.ts';
import { nativeMarketSchema } from './phoenix-events.ts';
import { triggerEvaluationSchema } from './execution-rules.ts';
import type { Store } from './store.ts';
import { expiryEvidenceSchema } from './attempt-expiry.ts';

const rowSchema = z.object({ id:z.string(),thesis_id:z.string(),account:z.string(),rule_id:z.string(),status:z.string(),transaction_id:z.string(),expected_position_lots:z.string(),proposed_base_lots:z.string(),native_market:z.string().nullable(),receipt_evidence:z.string().nullable(),expiry_evidence:z.string().nullable(),trigger_evaluation:z.string().nullable(),created_at:z.number(),updated_at:z.number() });
const fillSchema = z.object({event_index:z.number(),base_lots:z.string(),price_ticks:z.string(),confirmed_at:z.number()});
function parseStored<T>(value: string | null, schema: z.ZodType<T>): T | null {
  if (!value) return null;
  try { const parsed = schema.safeParse(JSON.parse(value)); return parsed.success ? parsed.data : null; } catch {return null;}
}
export function executionHistory(store: Store, owner: string) {
  const rows = store.db.prepare('SELECT a.id,a.thesis_id,a.account,a.rule_id,a.status,a.transaction_id,a.expected_position_lots,a.proposed_base_lots,a.native_market,a.receipt_evidence,a.expiry_evidence,a.trigger_evaluation,a.created_at,a.updated_at FROM attempts a JOIN theses t ON t.id=a.thesis_id WHERE t.owner=? ORDER BY a.created_at DESC,a.id DESC LIMIT 100').all(owner).map(raw => rowSchema.parse(raw));
  return rows.map(row => {
    const evidence = parseStored(row.receipt_evidence, receiptEvidenceSchema);
    const expiry = row.status === 'EXPIRED' ? parseStored(row.expiry_evidence, expiryEvidenceSchema) : null;
    const market = parseStored(row.native_market,nativeMarketSchema);
    const trigger = parseStored(row.trigger_evaluation,triggerEvaluationSchema);
    const fills = store.db.prepare('SELECT event_index,base_lots,price_ticks,confirmed_at FROM fills WHERE attempt_id=? AND transaction_id=? ORDER BY event_index LIMIT 2001').all(row.id,row.transaction_id).map(raw=>fillSchema.parse(raw));
    let validSignature = false;
    try {validSignature = base58.decode(row.transaction_id).length === 64;} catch { /* Unverified identities never get public chain links. */ }
    const verified = evidence?.account === row.account && evidence.fillCount === fills.length && fills.length <= 2000;
    const explorerUrl = store.mode === 'live' && verified && validSignature && evidence.source === 'solana-rpc-finalized' && evidence.genesisHash === '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' ? `https://explorer.solana.com/tx/${row.transaction_id}` : null;
    return {id:row.id,thesisId:row.thesis_id,account:row.account,ruleId:row.rule_id,status:row.status,transactionId:row.transaction_id,expectedPositionLots:row.expected_position_lots,proposedBaseLots:row.proposed_base_lots,market,trigger,evidence:verified?evidence:null,expiryEvidence:expiry?.account===row.account && expiry.transactionId===row.transaction_id ? expiry:null,mode:store.mode,explorerUrl,createdAt:row.created_at,updatedAt:row.updated_at,fills:fills.slice(0,2000).map(fill=>({eventIndex:fill.event_index,baseLots:fill.base_lots,priceTicks:fill.price_ticks,confirmedAt:fill.confirmed_at})),fillsLimited:fills.length>2000};
  });
}
export type ExecutionHistoryItem = ReturnType<typeof executionHistory>[number];
