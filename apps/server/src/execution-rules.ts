import { allConditions, chooseRule, computeIndex, conditionGroupSchema, evaluateGroup } from '../../../packages/core/src/index.ts';
import type { Observation, RuleAction } from '../../../packages/core/src/index.ts';
import { z } from 'zod';
import type { Store, StoredThesis } from './store.ts';
import { expiryEvidenceSchema } from './attempt-expiry.ts';
import { nativeMarketSchema } from './phoenix-events.ts';

export function conditionHistory(store: Store, thesis: StoredThesis, now: number): Map<string, Observation[]> {
  const history = new Map<string, Observation[]>();
  const windowsByKey = new Map<string, Set<number>>();
  const limited = new Set<string>();
  for (const condition of allConditions(thesis.definition)) {
    const windows = windowsByKey.get(condition.key) ?? new Set<number>();
    if (condition.windowMs !== undefined) windows.add(condition.windowMs);
    windowsByKey.set(condition.key, windows);
  }
  for (const [key, windows] of windowsByKey) {
    if (!windows.size) { history.set(key, store.observations(key, 1)); continue; }
    const result = store.windowHistory({ key, windowsMs: [...windows], now });
    history.set(key, result.observations);
    if (result.coverage === 'limited') limited.add(key);
  }
  for (const index of store.listIndexes(thesis.owner).filter(item => thesis.definition.indexVersions.includes(item.versionId))) {
    if (limited.has(index.versionId)) continue;
    const constituents = new Map(index.definition.constituents.flatMap(item => {
      const observation = store.observations(item.marketId, 1).at(-1);
      return observation ? [[item.marketId, observation] satisfies [string, Observation]] : [];
    }));
    const result = computeIndex({ definition: index.definition, observations: constituents, now });
    const values = history.get(index.versionId) ?? [];
    // Invalid constituents explicitly override any older valid index level.
    history.set(index.versionId, [...values, { source: 'index', key: index.versionId, value: result.valid ? result.value : '0', providerAt: result.valid ? result.providerAt : null, receivedAt: result.valid ? result.receivedAt : now, valid: result.valid, ...(!result.valid ? { reason: result.reason } : {}) }]);
  }
  return history;
}

export function ruleEvaluations(store: Store, thesis: StoredThesis, now: number) {
  const history = conditionHistory(store, thesis, now);
  const evaluate = (group: Parameters<typeof evaluateGroup>[0]['group']) => evaluateGroup({ group, history, now });
  const inactive = { truth: 'unknown' as const, conditions: [], reason: 'Rule activates after actual entry fill' };
  return { history, entryStatus: evaluate(thesis.definition.entry), exitStatus: thesis.entryFilled ? evaluate(thesis.definition.exit) : inactive,
    addStatus: thesis.definition.add && thesis.entryFilled ? evaluate(thesis.definition.add.group) : inactive,
    trimStatus: thesis.definition.trim && thesis.entryFilled ? evaluate(thesis.definition.trim.group) : inactive };
}

const truth = z.enum(['true','false','unknown']);
export const triggerEvaluationSchema = z.object({ group: conditionGroupSchema, result: z.object({ truth, conditions: z.array(z.object({ truth, value: z.string().optional(), reason: z.string().optional() }).strict()).max(3) }).strict(), evaluatedAt: z.number().int().nonnegative().safe(), latched: z.boolean() }).strict();
export type TriggerEvaluation = z.infer<typeof triggerEvaluationSchema>;
export type SelectedRule = { action: RuleAction; ruleId: string; observations: Observation[]; triggerEvaluation: TriggerEvaluation };
export const MAX_EXIT_ATTEMPTS = 3;
export function selectRule(store: Store, thesis: StoredThesis, version: number, now: number): SelectedRule | null {
  const claimed = (id: string) => Boolean(store.db.prepare('SELECT 1 FROM rule_claims WHERE thesis_id=? AND policy_version=? AND rule_id=?').get(thesis.id, version, id));
  const { history, entryStatus, exitStatus, addStatus, trimStatus } = ruleEvaluations(store, thesis, now);
  const observations = (action: RuleAction) => {
    const group = action === 'entry' || action === 'exit' ? thesis.definition[action] : thesis.definition[action]?.group;
    const keys = new Set([thesis.definition.market, ...(group?.conditions.map(item => item.key) ?? [])]);
    return [...keys].flatMap(key => {
      const observation = (history.get(key) ?? store.observations(key, 1)).at(-1);
      return observation ? [observation] : [];
    });
  };
  const selected = (action: RuleAction, ruleId: string, latched = false): SelectedRule => {
    const group = action === 'entry' || action === 'exit' ? thesis.definition[action] : thesis.definition[action]?.group;
    if (!group) throw new Error('Unsigned rule');
    const evaluation = action === 'entry' ? entryStatus : action === 'exit' ? exitStatus : action === 'add' ? addStatus : trimStatus;
    return { action, ruleId, observations: observations(action), triggerEvaluation: { group, result: { truth: evaluation.truth, conditions: evaluation.conditions }, evaluatedAt: now, latched } };
  };
  if (claimed('exit')) {
    // A continuation belongs to the same exit intent only after proven partial progress.
    if (thesis.state !== 'POSITION_OPEN' || !thesis.entryFilled || thesis.actualPositionLots === '0') return null;
    for (let n = 2; n <= MAX_EXIT_ATTEMPTS; n++) {
      const ruleId = `exit:${n}`;
      if (!claimed(ruleId)) {
        const previous = n === 2 ? 'exit' : `exit:${n-1}`;
        const expired = z.object({ account: z.string(), transaction_id: z.string(), blockhash: z.string(), last_valid_block_height: z.string(), expected_position_lots: z.string(), native_market: z.string(), expiry_evidence: z.string() }).safeParse(store.db.prepare("SELECT account,transaction_id,blockhash,last_valid_block_height,expected_position_lots,native_market,expiry_evidence FROM attempts WHERE thesis_id=? AND policy_version=? AND rule_id=? AND status='EXPIRED'").get(thesis.id, version, previous));
        if (expired.success) {
          const proof = expiryEvidenceSchema.safeParse(JSON.parse(expired.data.expiry_evidence));
          const market = nativeMarketSchema.parse(JSON.parse(expired.data.native_market));
          if (!proof.success || proof.data.account !== expired.data.account || proof.data.transactionId !== expired.data.transaction_id || proof.data.blockhash !== expired.data.blockhash || proof.data.lastValidBlockHeight !== expired.data.last_valid_block_height || proof.data.positionLots !== expired.data.expected_position_lots || proof.data.positionLots !== thesis.actualPositionLots || BigInt(proof.data.blockHeight) <= BigInt(proof.data.lastValidBlockHeight) || BigInt(proof.data.snapshotSlot) < BigInt(proof.data.slot) || JSON.stringify({ symbol: proof.data.symbol, assetId: proof.data.assetId, tickSize: proof.data.tickSize, baseLotsDecimals: proof.data.baseLotsDecimals }) !== JSON.stringify(market)) return null;
          return selected('exit', ruleId, true);
        }
        const prior = z.object({ expected_position_lots: z.string().regex(/^-?\d+$/), receipt: z.string(), receipt_evidence: z.string() }).safeParse(store.db.prepare("SELECT expected_position_lots,receipt,receipt_evidence FROM attempts WHERE thesis_id=? AND policy_version=? AND rule_id=? AND status='CONFIRMED' AND native_market IS NOT NULL").get(thesis.id, version, previous));
        if (!prior.success) return null;
        const receipt = z.object({ kind: z.literal('finalized-success'), account: z.object({ positionLots: z.string().regex(/^-?\d+$/) }), fills: z.array(z.object({ signedBaseLots: z.string().regex(/^-?\d+$/) })).min(1) }).safeParse(JSON.parse(prior.data.receipt));
        if (!receipt.success || receipt.data.account.positionLots !== thesis.actualPositionLots) return null;
        const before = BigInt(prior.data.expected_position_lots), after = BigInt(thesis.actualPositionLots);
        const total = receipt.data.fills.reduce((sum, fill) => sum + BigInt(fill.signedBaseLots), 0n);
        if (before * after <= 0n || before + total !== after || (before > 0n ? total >= 0n : total <= 0n)) return null;
        return selected('exit', ruleId, true);
      }
    }
    return null;
  }
  const action = chooseRule({ state: thesis.state, entry: entryStatus.truth, exit: exitStatus.truth,
    add: thesis.definition.add ? addStatus.truth : 'false', trim: thesis.definition.trim ? trimStatus.truth : 'false',
    actualPositionLots: thesis.actualPositionLots, entryFilled: thesis.entryFilled,
    entryClaimed: claimed('entry'), addClaimed: claimed('add'), trimClaimed: claimed('trim') });
  return action ? selected(action, action) : null;
}
