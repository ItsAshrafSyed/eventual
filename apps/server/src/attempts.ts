import { createHash, randomUUID } from 'node:crypto';
import { address, blockhash, decompileTransactionMessage, getCompiledTransactionMessageDecoder, getSignatureFromTransaction, getTransactionDecoder } from '@solana/kit';
import { z } from 'zod';
import { getPlaceMarketOrderDecoder, OrderFlags, Side } from '@ellipsis-labs/rise';
import { isIncrease, observationSchema, transition } from '../../../packages/core/src/index.ts';
import type { Observation, RuleAction } from '../../../packages/core/src/index.ts';
import { hash } from './security.ts';
import { assertOwnerExecutionAllowed, executionPolicy } from './execution-auth.ts';
import { MAX_EXIT_ATTEMPTS, selectRule, triggerEvaluationSchema } from './execution-rules.ts';
import type { TriggerEvaluation } from './execution-rules.ts';
import { nativeMarketSchema } from './phoenix-events.ts';
import type { NativeMarket } from './phoenix-events.ts';
import { validateSignedPhoenixOrder } from './phoenix-orders.ts';
import type { buildProtectedPhoenixOrder } from './phoenix-orders.ts';
import type { Store } from './store.ts';
import { expiryEvidenceSchema } from './attempt-expiry.ts';
import type { TransactionExpiryProof } from './attempt-expiry.ts';

const unsigned = z.string().regex(/^(0|[1-9]\d{0,38})$/);
const integer = z.string().regex(/^-?(0|[1-9]\d{0,38})$/);
const timestamp = z.number().int().nonnegative().safe();
const status = z.enum(['PREPARED', 'SUBMITTED', 'UNCERTAIN', 'RECONCILING', 'CONFIRMED', 'FAILED', 'EXPIRED']);
const rowSchema = z.object({
  id: z.string(), thesis_id: z.string(), account: z.string(), policy_version: z.number(), rule_id: z.string(), status,
  action: z.enum(['entry', 'exit']), expected_position_lots: integer, proposed_base_lots: integer,
  signed_bytes: z.instanceof(Uint8Array), transaction_id: z.string(), blockhash: z.string(), last_valid_block_height: unsigned,
  receipt: z.string().nullable(), native_market: z.string().nullable(), receipt_evidence: z.string().nullable(),
  blockhash_context_slot: unsigned.nullable(), expiry_evidence: z.string().nullable(),
});
const accountEvidence = z.object({ account: z.string(), slot: unsigned, positionLots: integer });
const fillSchema = z.object({ eventIndex: z.number().int().nonnegative(), signedBaseLots: integer.refine(value => BigInt(value) !== 0n), priceTicks: unsigned.refine(value => BigInt(value) > 0n) }).strict();
const receiptSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('finalized-success'), transactionId: z.string(), slot: unsigned, account: accountEvidence, fills: z.array(fillSchema).max(10000) }).strict(),
  z.object({ kind: z.literal('finalized-failure'), transactionId: z.string(), slot: unsigned, account: accountEvidence, error: z.string().min(1).max(2000) }).strict(),
]);
export type AttemptReceipt = z.infer<typeof receiptSchema>;
export const receiptEvidenceSchema = z.object({ source: z.enum(['solana-rpc-finalized','local-native-simulation']), genesisHash: z.string().nullable(), transactionSlot: unsigned, snapshotSlot: unsigned, account: z.string(), ...nativeMarketSchema.shape, eventCount: z.number().int().nonnegative().max(10000), fillCount: z.number().int().nonnegative().max(10000), messageDigest: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export type ReceiptEvidence = z.infer<typeof receiptEvidenceSchema>;
export const attemptRowSchema = rowSchema;


/** Internal persistence boundary. No signing, RPC, submission, expiry inference or retry is implemented here. */
export class AttemptJournal {
  private readonly store: Store;
  constructor(store: Store) { this.store = store; }

  prepare(input: {
    mode: Store['mode']; thesisId: string; policyVersion: number;
    action: RuleAction; expectedPositionLots: string; ruleId?: string; nativeMarket?: NativeMarket; credentialFingerprint?: string; triggerEvaluation?: TriggerEvaluation;
    order: Pick<ReturnType<typeof buildProtectedPhoenixOrder>, 'instruction' | 'signedBaseLots'>; signedBytes: Uint8Array;
    blockhash: string; lastValidBlockHeight: string; blockhashContextSlot?: string; observations: Observation[]; now: number;
  }) {
    if (input.mode !== this.store.mode) throw new Error('Attempt mode mismatch');
    const now = timestamp.parse(input.now);
    const expectedPosition = integer.parse(input.expectedPositionLots);
    const proposed = integer.parse(input.order.signedBaseLots);
    const height = unsigned.refine(value => BigInt(value) > 0n).parse(input.lastValidBlockHeight);
    const observations = z.array(observationSchema).max(12).parse(input.observations);
    return this.store.transaction(() => {
      const { mapping, thesis, document } = executionPolicy(this.store, input.thesisId, input.policyVersion);
      if (document.policyVersion !== input.policyVersion) throw new Error('Policy version superseded');
      if (thesis.actualPositionLots !== expectedPosition) throw new Error('Thesis position changed; reconcile first');
      const ruleId = input.ruleId ?? input.action;
      let nativeMarket: NativeMarket | undefined;
      let triggerEvaluation: TriggerEvaluation | undefined;
      if ((document.version === 3 || document.version === 4)) {
        assertOwnerExecutionAllowed(this.store, thesis.id, mapping.owner);
        const credential = z.object({ ciphertext: z.string() }).parse(this.store.db.prepare('SELECT ciphertext FROM credentials WHERE thesis_id=?').get(thesis.id));
        if (input.credentialFingerprint !== hash(credential.ciphertext)) throw new Error('Delegate credential changed');
        const selected = selectRule(this.store, thesis, input.policyVersion, now);
        if (!selected || selected.action !== input.action || selected.ruleId !== ruleId || JSON.stringify(selected.observations) !== JSON.stringify(observations)) throw new Error('Rule or observations changed before claim');
        triggerEvaluation = triggerEvaluationSchema.parse(input.triggerEvaluation);
        if (JSON.stringify(triggerEvaluation) !== JSON.stringify(selected.triggerEvaluation)) throw new Error('Trigger evaluation changed before claim');
        nativeMarket = nativeMarketSchema.parse(input.nativeMarket);
        if (nativeMarket.symbol !== document.policy.market) throw new Error('Native market differs from policy');
      } else if (ruleId !== input.action || (input.action !== 'entry' && input.action !== 'exit')) throw new Error('Historical policy has no adjustment rules');
      if (isIncrease(input.action) && now >= document.expiresAt) throw new Error('Entry authorization expired');
      if (!isIncrease(input.action) && now >= document.expiresAt && !document.policy.exitsAfterExpiry) throw new Error('Exit authorization expired');
      if (input.action === 'entry' ? thesis.state !== 'ARMED' : thesis.state !== 'POSITION_OPEN') throw new Error('Thesis is not eligible for this rule');
      const nextState = transition({ from: thesis.state, to: input.action === 'entry' ? 'ENTRY_PENDING' : input.action === 'exit' ? 'EXIT_PENDING' : 'ADJUST_PENDING', actualPositionLots: expectedPosition, entryFilled: thesis.entryFilled });
      const position = BigInt(expectedPosition);
      const quantity = BigInt(proposed);
      const side = document.policy.direction === 'long' ? 1n : -1n;
      if (quantity === 0n || (isIncrease(input.action) ? quantity * side <= 0n || (input.action === 'add' && position * side <= 0n) : position * side <= 0n || quantity * side >= 0n || (position + quantity) * side < 0n)) throw new Error('Order quantity opposes the authorized action');
      if (input.order.instruction.accounts[4]?.address !== mapping.account || input.order.instruction.accounts[3]?.address !== mapping.delegate_public_key) throw new Error('Order account differs from mapping');
      const identity = validateSignedPhoenixOrder({ bytes: input.signedBytes, instruction: input.order.instruction, delegate: address(mapping.delegate_public_key), blockhash: blockhash(input.blockhash) });
      const packet = getPlaceMarketOrderDecoder().decode(input.order.instruction.data);
      if ((packet.side === Side.Bid ? packet.numBaseLots : -packet.numBaseLots) !== quantity || (!isIncrease(input.action) && (packet.orderFlags & OrderFlags.ReduceOnly) !== OrderFlags.ReduceOnly)) throw new Error('Serialized order differs from permitted action');
      if ((document.version === 3 || document.version === 4) && isIncrease(input.action)) {
        const budget = input.action === 'entry' ? document.thesis.notionalUsdMicros : document.thesis.add?.notionalUsdMicros;
        if (!budget || packet.numQuoteLots !== BigInt(budget) || packet.orderFlags !== OrderFlags.None) throw new Error('Increase differs from signed rule notional');
      }
      if ((document.version === 3 || document.version === 4) && !isIncrease(input.action)) {
        const expected = input.action === 'trim' ? (position < 0n ? -position : position) * BigInt(document.thesis.trim?.bps ?? 0) / 10000n : (position < 0n ? -position : position);
        if ((quantity < 0n ? -quantity : quantity) !== expected) throw new Error('Reduction quantity differs from signed rule');
      }
      if (this.store.db.prepare("SELECT id FROM attempts WHERE account=? AND status IN ('PREPARED','SUBMITTED','UNCERTAIN','RECONCILING')").get(mapping.account)) throw new Error('Unresolved attempt must be reconciled');
      if (!this.store.claimRule({ thesisId: thesis.id, policyVersion: input.policyVersion, ruleId, now })) throw new Error('Rule already claimed');
      const id = randomUUID();
      this.store.db.prepare('INSERT INTO attempts(id,thesis_id,account,policy_version,rule_id,status,signed_bytes,transaction_id,blockhash,last_valid_block_height,created_at,updated_at,action,expected_position_lots,proposed_base_lots,trigger_observations,native_market,trigger_evaluation) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, thesis.id, mapping.account, input.policyVersion, ruleId, 'PREPARED', input.signedBytes, identity.transactionId, identity.blockhash, height, now, now, isIncrease(input.action) ? 'entry' : 'exit', expectedPosition, proposed, JSON.stringify(observations), nativeMarket ? JSON.stringify(nativeMarket) : null, triggerEvaluation ? JSON.stringify(triggerEvaluation) : null);
      if (input.blockhashContextSlot !== undefined) this.store.db.prepare('UPDATE attempts SET blockhash_context_slot=? WHERE id=?').run(unsigned.parse(input.blockhashContextSlot), id);
      this.store.db.prepare('UPDATE theses SET state=?,updated_at=? WHERE id=?').run(nextState, now, thesis.id);
      this.store.audit({ owner: mapping.owner, thesisId: thesis.id, kind: 'ORDER_PREPARED', detail: { attemptId: id, transactionId: identity.transactionId, action: input.action, mode: this.store.mode }, now });
      return { id, transactionId: identity.transactionId, status: 'PREPARED' as const };
    });
  }

  expire(input: { attempt: z.infer<typeof rowSchema>; proof: TransactionExpiryProof; account: { account: string; slot: string; positionLots: string }; credentialFingerprint: string; now: number }) {
    timestamp.parse(input.now);
    return this.store.transaction(() => {
      const attempt = rowSchema.parse(this.store.db.prepare('SELECT * FROM attempts WHERE id=?').get(input.attempt.id));
      if (attempt.status === 'EXPIRED') {
        const recorded = expiryEvidenceSchema.parse(JSON.parse(attempt.expiry_evidence ?? 'null'));
        if (recorded.transactionId !== input.attempt.transaction_id || recorded.evidenceHash !== input.proof.evidenceHash) throw new Error('Conflicting expiry evidence');
        return { status: 'EXPIRED' as const };
      }
      if (!['PREPARED','SUBMITTED','UNCERTAIN','RECONCILING'].includes(attempt.status) || JSON.stringify(attempt) !== JSON.stringify(input.attempt) || attempt.receipt || !attempt.native_market) throw new Error('Attempt changed during expiry recovery');
      const { mapping, thesis } = executionPolicy(this.store, attempt.thesis_id, attempt.policy_version);
      assertOwnerExecutionAllowed(this.store, thesis.id, mapping.owner);
      const credential = z.object({ ciphertext: z.string() }).parse(this.store.db.prepare('SELECT ciphertext FROM credentials WHERE thesis_id=?').get(thesis.id));
      if (hash(credential.ciphertext) !== input.credentialFingerprint || mapping.account !== attempt.account || input.account.account !== attempt.account || thesis.actualPositionLots !== attempt.expected_position_lots || input.account.positionLots !== attempt.expected_position_lots) throw new Error('Expiry account or credential changed');
      const transaction = getTransactionDecoder().decode(attempt.signed_bytes);
      const message = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
      if (message.version !== 0 || message.lifetimeToken !== attempt.blockhash) throw new Error('Attempt lease differs from signed message');
      const instruction = decompileTransactionMessage(message).instructions[0];
      if (!instruction || !instruction.data || instruction.accounts?.[3]?.address !== mapping.delegate_public_key || instruction.accounts?.[4]?.address !== mapping.account) throw new Error('Attempt scope differs from mapping');
      const identity = validateSignedPhoenixOrder({ bytes: attempt.signed_bytes, instruction, delegate: address(mapping.delegate_public_key), blockhash: blockhash(attempt.blockhash) });
      if (identity.transactionId !== attempt.transaction_id || getSignatureFromTransaction(transaction) !== attempt.transaction_id) throw new Error('Attempt transaction identity changed');
      const packet = getPlaceMarketOrderDecoder().decode(instruction.data);
      if ((packet.side === Side.Bid ? packet.numBaseLots : -packet.numBaseLots).toString() !== attempt.proposed_base_lots || (attempt.action === 'exit' && (packet.orderFlags & OrderFlags.ReduceOnly) !== OrderFlags.ReduceOnly)) throw new Error('Attempt quantity or reduce-only restriction changed');
      const market = nativeMarketSchema.parse(JSON.parse(attempt.native_market));
      const evidence = expiryEvidenceSchema.parse({ ...market, source: 'solana-rpc-finalized-absence', genesisHash: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d', transactionId: attempt.transaction_id, account: attempt.account, blockhash: attempt.blockhash, lastValidBlockHeight: attempt.last_valid_block_height, lowerBoundSlot: input.proof.lowerBoundSlot.toString(), slot: input.proof.slot.toString(), blockHeight: input.proof.blockHeight.toString(), blockCount: input.proof.blockCount, evidenceHash: input.proof.evidenceHash, messageDigest: createHash('sha256').update(Buffer.from(transaction.messageBytes)).digest('hex'), snapshotSlot: input.account.slot, positionLots: input.account.positionLots });
      if (BigInt(evidence.blockHeight) <= BigInt(attempt.last_valid_block_height) || BigInt(evidence.slot) < BigInt(evidence.lowerBoundSlot) || BigInt(evidence.snapshotSlot) < BigInt(evidence.slot)) throw new Error('Expiry proof or post-position predates finalized expiry');
      const exit = attempt.rule_id === 'exit' || /^exit:[23]$/.test(attempt.rule_id);
      const number = attempt.rule_id === 'exit' ? 1 : Number(attempt.rule_id.split(':')[1]);
      const state = exit && thesis.entryFilled && thesis.actualPositionLots !== '0' && number < MAX_EXIT_ATTEMPTS ? 'POSITION_OPEN' : 'REQUIRES_ATTENTION';
      this.store.db.prepare("UPDATE attempts SET status='EXPIRED',expiry_evidence=?,updated_at=? WHERE id=?").run(JSON.stringify(evidence), input.now, attempt.id);
      this.store.db.prepare('UPDATE theses SET state=?,updated_at=? WHERE id=?').run(state, input.now, thesis.id);
      this.store.audit({ owner: mapping.owner, thesisId: thesis.id, kind: 'ORDER_EXPIRED', detail: { attemptId: attempt.id, transactionId: attempt.transaction_id, state, evidence }, now: input.now });
      return { status: 'EXPIRED' as const, state };
    });
  }

  recordSubmission({ id, outcome, now }: { id: string; outcome: 'accepted' | 'uncertain'; now: number }) {
    timestamp.parse(now);
    return this.store.transaction(() => {
      const attempt = rowSchema.parse(this.store.db.prepare('SELECT * FROM attempts WHERE id=?').get(id));
      const next = outcome === 'accepted' ? 'SUBMITTED' : 'UNCERTAIN';
      if (attempt.status === next) return;
      if (attempt.status !== 'PREPARED' && attempt.status !== 'SUBMITTED') throw new Error('Submission outcome cannot replace an unresolved or terminal outcome');
      this.store.db.prepare('UPDATE attempts SET status=?,updated_at=? WHERE id=?').run(next, now, id);
      if (next === 'UNCERTAIN') this.store.db.prepare("UPDATE theses SET state='RECONCILING',updated_at=? WHERE id=?").run(now, attempt.thesis_id);
    });
  }

  reconcile({ id, mode, receipt: raw, evidence: rawEvidence, now }: { id: string; mode: Store['mode']; receipt: AttemptReceipt; evidence?: ReceiptEvidence; now: number }) {
    if (mode !== this.store.mode) throw new Error('Receipt mode mismatch');
    timestamp.parse(now);
    const receipt = receiptSchema.parse(raw);
    const evidence = rawEvidence ? receiptEvidenceSchema.parse(rawEvidence) : null;
    if (this.store.mode === 'live' && !evidence) throw new Error('Verified RPC receipt evidence required');
    return this.store.transaction(() => {
      const attempt = rowSchema.parse(this.store.db.prepare('SELECT * FROM attempts WHERE id=?').get(id));
      if (attempt.status === 'EXPIRED') throw new Error('Finalized expiry conflicts with a transaction receipt');
      if (receipt.transactionId !== attempt.transaction_id || receipt.account.account !== attempt.account) throw new Error('Receipt identity mismatch');
      if (BigInt(receipt.account.slot) < BigInt(receipt.slot)) throw new Error('Account snapshot predates transaction');
      if (evidence && (evidence.source !== (mode === 'live' ? 'solana-rpc-finalized' : 'local-native-simulation') || evidence.genesisHash !== (mode === 'live' ? '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' : null) || evidence.eventCount < evidence.fillCount || evidence.account !== receipt.account.account || evidence.transactionSlot !== receipt.slot || evidence.snapshotSlot !== receipt.account.slot || evidence.fillCount !== (receipt.kind === 'finalized-success' ? receipt.fills.length : 0))) throw new Error('Receipt provenance mismatch');
      const persisted = evidence ? getTransactionDecoder().decode(attempt.signed_bytes) : null;
      if (evidence && (!persisted || getSignatureFromTransaction(persisted) !== attempt.transaction_id || createHash('sha256').update(Buffer.from(persisted.messageBytes)).digest('hex') !== evidence.messageDigest || (receipt.kind === 'finalized-success' && receipt.fills.some(fill => fill.eventIndex >= evidence.eventCount)) || (receipt.kind === 'finalized-failure' && evidence.eventCount !== 0))) throw new Error('Receipt message or event evidence mismatch');
      if (attempt.native_market && (!evidence || JSON.stringify(nativeMarketSchema.parse({ symbol: evidence.symbol, assetId: evidence.assetId, tickSize: evidence.tickSize, baseLotsDecimals: evidence.baseLotsDecimals })) !== attempt.native_market)) throw new Error('Native market evidence required');
      if (attempt.receipt !== null) {
        if (attempt.receipt !== JSON.stringify(receipt) || attempt.receipt_evidence !== (evidence ? JSON.stringify(evidence) : null)) throw new Error('Conflicting receipt requires manual reconciliation');
        return { status: attempt.status };
      }
      const owner = z.object({ owner: z.string() }).parse(this.store.db.prepare('SELECT owner FROM theses WHERE id=?').get(attempt.thesis_id)).owner;
      const thesis = this.store.listTheses(owner).find(thesis => thesis.id === attempt.thesis_id);
      if (!thesis) throw new Error('Thesis missing');
      let state: 'POSITION_OPEN' | 'COMPLETED' | 'REQUIRES_ATTENTION' = 'REQUIRES_ATTENTION';
      let entryFilled = thesis.entryFilled;
      if (receipt.kind === 'finalized-success') {
        const indexes = new Set(receipt.fills.map(fill => fill.eventIndex));
        if (indexes.size !== receipt.fills.length) throw new Error('Duplicate fill identity');
        const proposed = BigInt(attempt.proposed_base_lots);
        let total = 0n;
        for (const fill of receipt.fills) {
          const quantity = BigInt(fill.signedBaseLots);
          if (quantity * proposed <= 0n) throw new Error('Fill direction differs from order');
          total += quantity;
        }
        const magnitude = (value: bigint) => value < 0n ? -value : value;
        if (magnitude(total) > magnitude(proposed)) throw new Error('Fills exceed permitted quantity');
        const actual = BigInt(receipt.account.positionLots);
        const matches = BigInt(attempt.expected_position_lots) + total === actual;
        if (attempt.rule_id === 'entry') {
          entryFilled ||= total !== 0n;
          if (matches && total !== 0n) state = 'POSITION_OPEN';
        } else if (attempt.rule_id === 'add' || attempt.rule_id === 'trim') {
          if (matches && actual !== 0n && entryFilled) state = 'POSITION_OPEN';
        } else if (matches && actual === 0n && entryFilled) state = 'COMPLETED';
        else if (matches && actual !== 0n && entryFilled && total !== 0n && attempt.native_market && magnitude(actual) < magnitude(BigInt(attempt.expected_position_lots)) && (attempt.rule_id === 'exit' ? 1 : Number(attempt.rule_id.split(':')[1])) < MAX_EXIT_ATTEMPTS) state = 'POSITION_OPEN';

        for (const fill of receipt.fills) this.store.db.prepare('INSERT INTO fills(id,attempt_id,transaction_id,event_index,base_lots,price_ticks,confirmed_at) VALUES (?,?,?,?,?,?,?)').run(`${receipt.transactionId}:${fill.eventIndex}`, id, receipt.transactionId, fill.eventIndex, fill.signedBaseLots, fill.priceTicks, now);
      }
      this.store.db.prepare('UPDATE attempts SET status=?,receipt=?,receipt_evidence=?,updated_at=? WHERE id=?').run(receipt.kind === 'finalized-success' ? 'CONFIRMED' : 'FAILED', JSON.stringify(receipt), evidence ? JSON.stringify(evidence) : null, now, id);
      this.store.db.prepare('UPDATE theses SET state=?,actual_position_lots=?,entry_filled=?,updated_at=? WHERE id=?').run(state, receipt.account.positionLots, entryFilled ? 1 : 0, now, attempt.thesis_id);
      this.store.audit({ owner, thesisId: attempt.thesis_id, kind: 'ORDER_RECONCILED', detail: { attemptId: id, transactionId: receipt.transactionId, state, mode, receipt, evidence }, now });
      return { status: receipt.kind === 'finalized-success' ? 'CONFIRMED' : 'FAILED', state };
    });
  }
}
