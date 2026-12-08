import {
  address, appendTransactionMessageInstructions, compileTransaction, createKeyPairFromPrivateKeyBytes,
  createTransactionMessage, getAddressFromPublicKey, getBase64EncodedWireTransaction, getTransactionDecoder,
  getTransactionEncoder, getCompiledTransactionMessageDecoder, getSignatureFromTransaction, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
  signTransaction, signature, isSolanaError,
} from '@solana/kit';
import type { Blockhash, createSolanaRpcFromTransport } from '@solana/kit';
import { getPhoenixLogAuthorityAddress, getPhoenixSplineCollectionAddress, PHOENIX_PROGRAM_ADDRESS } from '@ellipsis-labs/rise';
import type { ResolvedPlaceOrderContext } from '@ellipsis-labs/rise';
import { z } from 'zod';
import { checkExecution, isFresh, isIncrease, transition } from '../../../packages/core/src/index.ts';
import type { AccountReservation, Authorization, RuleAction } from '../../../packages/core/src/index.ts';
import { AttemptJournal, attemptRowSchema, receiptEvidenceSchema } from './attempts.ts';
import type { TransactionExpiryProof } from './attempt-expiry.ts';
import { assertOwnerExecutionAllowed, executionPolicy } from './execution-auth.ts';
import { ruleEvaluations, selectRule } from './execution-rules.ts';
import { decodeFinalizedOrder, nativeMarketSchema } from './phoenix-events.ts';
import type { NativeMarket } from './phoenix-events.ts';
import { buildProtectedPhoenixOrder } from './phoenix-orders.ts';
import { decryptDelegate, hash, validDelegateMasterKey } from './security.ts';
import { createMainnetProgramVerifier } from './mainnet-programs.ts';
import type { Store } from './store.ts';

export type ExecutionEvidence = {
  delegateFeeLamports?: string;
  account: string; owner: string; delegate: string; parentAccount: string;
  slot: bigint; receivedAt: number; configurationVerified: boolean;
  market: NativeMarket; context: ResolvedPlaceOrderContext;
  nativeMark: { kind: 'available'; priceTicks: string; slot: bigint; receivedAt: number } | { kind: 'unavailable'; reason: string };
  actualPositionLots: string; unsupportedExposure: boolean; unsupportedCollateral: boolean;
  margin: { kind: 'available'; slot: bigint; receivedAt: number; effectiveCollateralQuoteLots: string; healthy: boolean } | { kind: 'unavailable'; reason: string };
};
export type NativeExecutionPort = {
  scope: 'read-only' | 'mainnet' | 'local-native-simulation';
  inspect(reservation: AccountReservation, market: string): Promise<ExecutionEvidence>;
  latestBlockhash(): Promise<{ blockhash: Blockhash; lastValidBlockHeight: bigint; contextSlot?: bigint }>;
  simulateExact(bytes: Uint8Array, minSlot: bigint): Promise<{ slot: bigint; accepted: boolean }>;
  sendExact(bytes: Uint8Array, beforeSend?: () => void, maxRetries?: 0n | 2n): Promise<string>;
  finalizedTransaction(transactionId: string): Promise<unknown>;
  expiredTransaction?(input: { transactionId: string; blockhash: string; lastValidBlockHeight: bigint; anchors: bigint[] }): Promise<TransactionExpiryProof | null>;
};

type Rpc = Pick<ReturnType<typeof createSolanaRpcFromTransport>, 'getTransaction' | 'getLatestBlockhash' | 'simulateTransaction' | 'getGenesisHash' | 'sendTransaction' | 'getMultipleAccounts'>;
export function createMainnetExecutionPort(rpc: Rpc, inspect: NativeExecutionPort['inspect'], enabled = false, verifyPrograms = createMainnetProgramVerifier(rpc)): NativeExecutionPort {
  const verifyMainnet = async () => { if (await rpc.getGenesisHash().send({ abortSignal: AbortSignal.timeout(10000) }) !== '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d') throw new Error('RPC is not Solana mainnet'); };
  return {
    scope: enabled ? 'mainnet' : 'read-only', async inspect(reservation, market) { await verifyMainnet(); if (enabled) await verifyPrograms(); return inspect(reservation, market); },
    latestBlockhash: async () => { const result = await rpc.getLatestBlockhash({ commitment: 'finalized' }).send({ abortSignal: AbortSignal.timeout(10000) }); return { ...result.value, contextSlot: result.context.slot }; },
    simulateExact: async (bytes, minSlot) => {
      const result = await rpc.simulateTransaction(getBase64EncodedWireTransaction(getTransactionDecoder().decode(bytes)), { encoding: 'base64', commitment: 'finalized', sigVerify: true, replaceRecentBlockhash: false, minContextSlot: minSlot }).send({ abortSignal: AbortSignal.timeout(10000) });
      return { slot: result.context.slot, accepted: result.value.err === null };
    },
    async sendExact(bytes, beforeSend, maxRetries: 0n | 2n = 0n) {
      if (!enabled) throw new Error('Mainnet execution is disabled');
      let stage = 'verify_mainnet';
      try {
        await verifyMainnet(); stage = 'verify_programs'; await verifyPrograms();
        stage = 'before_send'; beforeSend?.();
        stage = 'rpc_send';
        const transactionId = await rpc.sendTransaction(getBase64EncodedWireTransaction(getTransactionDecoder().decode(bytes)), { encoding: 'base64', skipPreflight: false, preflightCommitment: 'finalized', maxRetries }).send({ abortSignal: AbortSignal.timeout(20000) });
        console.info(JSON.stringify({ event: 'mainnet_submission_acknowledged' }));
        return transactionId;
      } catch (error) {
        const code = isSolanaError(error) && [-32600, -32601, -32602, -32603, -32001, -32002, -32004, -32005, -32007, -32009, -32011, -32014, -32016, -32021].includes(error.context.__code) ? error.context.__code : null;
        const http = z.object({ kind: z.literal('solana-rpc-http'), status: z.number().int().min(100).max(599) }).safeParse(error instanceof Error ? error.cause : null);
        const reason = http.success ? 'http_error' : code !== null ? 'rpc_error' : error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name) ? 'timeout' : 'guard_or_transport_error';
        console.warn(JSON.stringify({ event: 'solana_submission_failed', stage, reason, ...(code === null ? {} : { errorCode: code }), ...(http.success ? { httpStatus: http.data.status } : {}) }));
        throw error;
      }
    },
    finalizedTransaction: async transactionId => { await verifyMainnet(); return rpc.getTransaction(signature(transactionId), { commitment: 'finalized', encoding: 'base64', maxSupportedTransactionVersion: 0 }).send({ abortSignal: AbortSignal.timeout(10000) }); },
  };
}

const abs = (value: bigint) => value < 0n ? -value : value;
const ceil = (value: bigint, divisor: bigint) => (value + divisor - 1n) / divisor;
const exactInteger = z.string().regex(/^-?(0|[1-9]\d{0,38})$/);
const unsignedSlot = z.string().regex(/^(0|[1-9]\d{0,19})$/);
const fresh = (at: number, now: number) => Number.isSafeInteger(at) && at >= 0 && at <= now && now - at <= 10_000;
const unresolved = "status IN ('PREPARED','SUBMITTED','UNCERTAIN','RECONCILING')";
const monitoredStates = ['ARMED','POSITION_OPEN','PAUSED','BLOCKED','REQUIRES_ATTENTION'];
const nativeCheckRow = z.object({ verified_at: z.number().int().nonnegative().safe().nullable(), last_position_slot: z.string().regex(/^(0|[1-9]\d{0,19})$/).nullable(), owner_execution_paused: z.union([z.literal(0),z.literal(1)]) });

function assertIdentity(evidence: ExecutionEvidence, reservation: AccountReservation, market: string) {
  if (evidence.account !== reservation.account || evidence.owner !== reservation.owner || evidence.parentAccount !== reservation.parentAccount || evidence.market.symbol !== market || evidence.slot < 0n || evidence.slot > 0xffffffffffffffffn) throw new Error('Native position identity differs from reservation');
  exactInteger.parse(evidence.actualPositionLots);
  nativeMarketSchema.parse(evidence.market);
}
async function assertTradingEvidence(evidence: ExecutionEvidence, reservation: AccountReservation, market: string, now: number) {
  assertIdentity(evidence, reservation, market);
  const context = evidence.context;
  if (!evidence.configurationVerified || evidence.delegate !== reservation.delegatePublicKey || context.trader.authority !== reservation.owner || context.trader.positionAuthority !== reservation.delegatePublicKey || context.trader.traderAccount !== reservation.account || context.exchange.phoenixProgramAddress !== PHOENIX_PROGRAM_ADDRESS) throw new Error('Native delegation or configuration not verified');
  if (context.exchange.logAuthorityAddress !== await getPhoenixLogAuthorityAddress(PHOENIX_PROGRAM_ADDRESS) || context.market.splineCollection !== await getPhoenixSplineCollectionAddress(context.market.marketAddress, PHOENIX_PROGRAM_ADDRESS)) throw new Error('Native order context identity mismatch');
  if (!fresh(evidence.receivedAt, now)) throw new Error('Native position snapshot is stale');
  if (evidence.unsupportedExposure) throw new Error('Parent or child has unsupported exposure or resting orders');
}

export function projectedNativeExposure(input: { market: Pick<NativeMarket, 'tickSize' | 'baseLotsDecimals'>; nativeMarkTicks: string; collectorPriceUsdMicros: string; limitPriceUsdMicros: string; positionLots: string; proposedLots: string }) {
  const positive = exactInteger.refine(value => BigInt(value) > 0n);
  const perLot = (price: string) => {
    const value = BigInt(positive.parse(price));
    return input.market.baseLotsDecimals >= 0 ? ceil(value, 10n ** BigInt(input.market.baseLotsDecimals)) : value * 10n ** BigInt(-input.market.baseLotsDecimals);
  };
  const native = BigInt(positive.parse(input.nativeMarkTicks)) * BigInt(positive.parse(input.market.tickSize));
  const price = [native, perLot(input.collectorPriceUsdMicros), perLot(input.limitPriceUsdMicros)].reduce((a,b) => a > b ? a : b);
  return { current: abs(BigInt(exactInteger.parse(input.positionLots))) * price, proposed: abs(BigInt(exactInteger.parse(input.proposedLots))) * price };
}

function ruleRequest(document: Extract<Authorization, {version: 3 | 4}>, action: RuleAction, position: string) {
  if (action === 'entry') return { action, actualPositionLots: position, notionalUsdMicros: document.thesis.notionalUsdMicros };
  if (action === 'add' && document.thesis.add) return { action, actualPositionLots: position, notionalUsdMicros: document.thesis.add.notionalUsdMicros };
  if (action === 'trim' && document.thesis.trim) return { action, actualPositionLots: position, bps: document.thesis.trim.bps };
  if (action === 'exit') return { action, actualPositionLots: position };
  throw new Error('Unsigned adjustment rule');
}

export class ExecutionWorker {
  private readonly pending = new Set<string>();
  private readonly journal: AttemptJournal;
  private readonly store: Store;
  private readonly port: NativeExecutionPort;
  private readonly masterKey: string | undefined;
  private readonly now: () => number;
  constructor(store: Store, port: NativeExecutionPort, masterKey?: string, now = Date.now) {
    this.store = store; this.port = port; this.masterKey = masterKey; this.now = now;
    if (port.scope !== 'read-only' && (!masterKey || !validDelegateMasterKey(masterKey))) throw new Error('Invalid delegate master key');
    if ((store.mode === 'simulation') !== (port.scope === 'local-native-simulation')) throw new Error('Execution port mode mismatch');
    this.journal = new AttemptJournal(store);
  }

  get executionEnabled() { return this.port.scope !== 'read-only'; }

  private blocked(owner: string, thesisId: string, reason: string) {
    const previous = z.object({ detail: z.string() }).optional().parse(this.store.db.prepare("SELECT detail FROM audit WHERE thesis_id=? AND kind='EXECUTION_BLOCKED' ORDER BY id DESC LIMIT 1").get(thesisId));
    const detail = { reason };
    if (previous?.detail !== JSON.stringify(detail)) this.store.audit({ owner, thesisId, kind: 'EXECUTION_BLOCKED', detail, now: this.now() });
    return { kind: 'blocked' as const, reason };
  }

  private nativeCheck(reservation: AccountReservation, evidence: ExecutionEvidence) {
    if (!fresh(evidence.receivedAt, this.now())) throw new Error('Native position snapshot is stale');
    if (JSON.stringify(this.store.getAccountReservation(reservation)) !== JSON.stringify(reservation)) throw new Error('Account reservation changed during native check');
    const row = nativeCheckRow.parse(this.store.db.prepare('SELECT verified_at,last_position_slot,owner_execution_paused FROM accounts WHERE thesis_id=? AND owner=? AND account=?').get(reservation.thesisId, reservation.owner, reservation.account));
    if (row.last_position_slot !== null && evidence.slot < BigInt(row.last_position_slot) || row.verified_at !== null && evidence.receivedAt < row.verified_at) throw new Error('Native position observation went backwards');
    return row;
  }

  private recordNativeCheck(reservation: AccountReservation, evidence: ExecutionEvidence) {
    const prior = this.nativeCheck(reservation, evidence);
    this.store.db.prepare('UPDATE accounts SET verified_at=?,last_position_slot=? WHERE thesis_id=? AND owner=? AND account=?').run(evidence.receivedAt, evidence.slot.toString(), reservation.thesisId, reservation.owner, reservation.account);
    return prior;
  }

  /** A position observation is evidence of exposure, not an Eventual trade or fill. */
  private async monitor(reservation: AccountReservation, market: string, evidence: ExecutionEvidence) {
    assertIdentity(evidence, reservation, market);
    if (!fresh(evidence.receivedAt, this.now())) throw new Error('Native position snapshot is stale');
    let tradingBlock: string | null = null;
    try { await assertTradingEvidence(evidence, reservation, market, this.now()); }
    catch (error) { tradingBlock = error instanceof Error ? error.message : 'Native trading evidence unavailable'; }
    return this.store.transaction(() => {
      const { owner, thesisId } = reservation;
      const thesis = this.store.listTheses(owner).find(item => item.id === thesisId);
      if (!thesis || !monitoredStates.includes(thesis.state)) return { kind: 'idle' as const };
      if (this.store.db.prepare(`SELECT id FROM attempts WHERE account=? AND ${unresolved}`).get(reservation.account)) return { kind: 'pending' as const };
      if (thesis.definition.market !== market) throw new Error('Thesis market changed during native check');
      const prior = this.recordNativeCheck(reservation, evidence);
      const actual = BigInt(evidence.actualPositionLots), expected = BigInt(thesis.actualPositionLots);
      if (this.store.mode === 'live' && prior.last_position_slot === evidence.slot.toString() && actual !== expected) throw new Error('Conflicting native positions at the same finalized slot');
      const reversed = actual * (thesis.definition.direction === 'long' ? 1n : -1n) < 0n;
      const unexpected = thesis.state === 'ARMED' && actual !== 0n || thesis.state === 'POSITION_OPEN' && (actual === 0n || !thesis.entryFilled);
      const detail = { previousPositionLots: expected.toString(), actualPositionLots: actual.toString(), slot: evidence.slot.toString(), source: this.store.mode === 'live' ? 'solana-rpc-finalized' : 'local-native-simulation' };
      if (actual !== expected || (thesis.state !== 'REQUIRES_ATTENTION' && (reversed || unexpected))) {
        const reason = reversed ? 'Native position direction reversed outside Eventual; cause unverified'
          : actual === 0n ? 'Native position is flat outside Eventual; close or liquidation unverified'
            : thesis.state === 'ARMED' && !thesis.entryFilled ? 'Native position opened outside Eventual; no confirmed entry'
              : 'Native position quantity changed outside Eventual; cause unverified';
        const state = thesis.state === 'REQUIRES_ATTENTION' ? thesis.state : transition({ from: thesis.state, to: 'REQUIRES_ATTENTION', actualPositionLots: actual.toString(), entryFilled: thesis.entryFilled });
        this.store.db.prepare('UPDATE theses SET actual_position_lots=?,state=?,updated_at=? WHERE id=? AND owner=?').run(actual.toString(), state, this.now(), thesisId, owner);
        this.store.audit({ owner, thesisId, kind: 'NATIVE_POSITION_ATTENTION', detail: { ...detail, reason }, now: this.now() });
        return this.blocked(owner, thesisId, reason);
      }
      const reason = prior.owner_execution_paused ? 'Owner paused execution' : tradingBlock;
      if (reason) {
        const next = thesis.state === 'REQUIRES_ATTENTION' || actual !== 0n || evidence.unsupportedExposure ? 'REQUIRES_ATTENTION' : 'BLOCKED';
        if (thesis.state !== next) {
          const state = transition({ from: thesis.state, to: next, actualPositionLots: actual.toString(), entryFilled: thesis.entryFilled });
          this.store.db.prepare('UPDATE theses SET state=?,updated_at=? WHERE id=? AND owner=?').run(state, this.now(), thesisId, owner);
          this.store.audit({ owner, thesisId, kind: 'NATIVE_AUTHORITY_ATTENTION', detail: { ...detail, reason, ownerPaused: Boolean(prior.owner_execution_paused), configurationVerified: evidence.configurationVerified, expectedDelegate: reservation.delegatePublicKey, observedDelegate: evidence.delegate, unsupportedExposure: evidence.unsupportedExposure }, now: this.now() });
        }
        return this.blocked(owner, thesisId, reason);
      }
      return thesis.state === 'ARMED' || thesis.state === 'POSITION_OPEN' ? { kind: 'ready' as const } : { kind: 'idle' as const };
    });
  }

  /** A signed policy and verified native authority are required in either execution mode. */
  async arm(thesisId: string) {
    if (!this.executionEnabled) throw new Error('Live arming is disabled');
    const { thesis, document } = executionPolicy(this.store, thesisId);
    if ((document.version !== 3 && document.version !== 4) || document.expiresAt <= this.now()) throw new Error('Current unexpired owner authorization required');
    const reservation = this.store.getAccountReservation(document);
    if (!reservation) throw new Error('Missing account reservation');
    if (this.port.scope === 'mainnet' && (reservation.pdaIndex !== 0 || document.version !== 4)) throw new Error('Create a new thesis using supported mainnet isolated accounts');
    if (this.pending.has(reservation.account)) throw new Error('Execution in progress');
    this.pending.add(reservation.account);
    try {
      assertOwnerExecutionAllowed(this.store, thesisId, thesis.owner);
      const evidence = await this.port.inspect(reservation, thesis.definition.market).catch(() => { throw new Error('Native account inspection unavailable'); });
      await assertTradingEvidence(evidence, reservation, thesis.definition.market, this.now());
      if (this.port.scope === 'mainnet' && (!evidence.delegateFeeLamports || BigInt(evidence.delegateFeeLamports) < 10000n)) throw new Error('Fund delegate network fees before arming');
      if (evidence.actualPositionLots !== '0' || evidence.unsupportedCollateral || evidence.margin.kind !== 'available' || !evidence.margin.healthy || evidence.margin.slot < evidence.slot || !fresh(evidence.margin.receivedAt, this.now())) throw new Error('Account is not eligible to arm');
      return this.store.transaction(() => {
        const loaded = executionPolicy(this.store, thesisId, document.policyVersion);
        assertOwnerExecutionAllowed(this.store, thesisId, thesis.owner);
        if (loaded.document.expiresAt <= this.now() || this.store.db.prepare(`SELECT id FROM attempts WHERE account=? AND ${unresolved}`).get(reservation.account)) throw new Error('Cannot arm with expired or unresolved authorization');
        this.recordNativeCheck(reservation, evidence);
        const entryClaimed = Boolean(this.store.db.prepare("SELECT 1 FROM rule_claims WHERE thesis_id=? AND rule_id='entry'").get(thesisId));
        const state = transition({ from: loaded.thesis.state, to: 'ARMED', actualPositionLots: loaded.thesis.actualPositionLots, entryFilled: loaded.thesis.entryFilled, entryClaimed });
        this.store.db.prepare('UPDATE theses SET state=?,updated_at=? WHERE id=?').run(state, this.now(), thesisId);
        this.store.audit({ owner: thesis.owner, thesisId, kind: this.store.mode === 'simulation' ? 'THESIS_ARMED_LOCAL_NATIVE' : 'THESIS_ARMED', detail: { policyVersion: document.policyVersion, account: reservation.account }, now: this.now() });
      });
    } finally { this.pending.delete(reservation.account); }
  }

  async tick(thesisId: string) {
    const row = z.object({ owner: z.string() }).optional().parse(this.store.db.prepare('SELECT owner FROM theses WHERE id=?').get(thesisId));
    if (!row) return { kind: 'idle' as const };
    const reservation = this.store.getAccountReservation({ thesisId, owner: row.owner });
    if (!reservation || this.pending.has(reservation.account)) return { kind: 'idle' as const };
    this.pending.add(reservation.account);
    try {
      const raw = this.store.db.prepare(`SELECT * FROM attempts WHERE account=? AND ${unresolved}`).get(reservation.account);
      if (raw) {
        const attempt = attemptRowSchema.parse(raw);
        if (!attempt.native_market) return this.blocked(row.owner, thesisId, 'Legacy attempt has no verified native market evidence');
        const market = nativeMarketSchema.parse(JSON.parse(attempt.native_market));
        const finalized = decodeFinalizedOrder({ raw: await this.port.finalizedTransaction(attempt.transaction_id).catch(() => { throw new Error('Finalized transaction evidence unavailable'); }), signedBytes: attempt.signed_bytes, transactionId: attempt.transaction_id, account: reservation.account, delegate: reservation.delegatePublicKey, market, expectedPositionLots: attempt.expected_position_lots });
        if (!finalized) {
          if (!this.port.expiredTransaction) return { kind: 'pending' as const };
          const transaction = getTransactionDecoder().decode(attempt.signed_bytes);
          const message = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
          if (message.version !== 0 || message.lifetimeToken !== attempt.blockhash || getSignatureFromTransaction(transaction) !== attempt.transaction_id) throw new Error('Attempt lease or identity changed');
          executionPolicy(this.store, thesisId, attempt.policy_version);
          assertOwnerExecutionAllowed(this.store, thesisId, row.owner);
          const credential = z.object({ ciphertext: z.string() }).parse(this.store.db.prepare('SELECT ciphertext FROM credentials WHERE thesis_id=?').get(thesisId));
          const credentialFingerprint = hash(credential.ciphertext);
          const anchors: bigint[] = attempt.blockhash_context_slot === null ? [] : [BigInt(attempt.blockhash_context_slot)];
          const entry = z.object({ receipt: z.string(), receipt_evidence: z.string() }).safeParse(this.store.db.prepare("SELECT receipt,receipt_evidence FROM attempts WHERE thesis_id=? AND policy_version=? AND rule_id='entry' AND status='CONFIRMED'").get(thesisId, attempt.policy_version));
          if (entry.success) {
            const receipt = z.object({ kind: z.literal('finalized-success'), slot: unsignedSlot, account: z.object({ account: z.string() }), fills: z.array(z.unknown()).min(1) }).parse(JSON.parse(entry.data.receipt));
            const evidence = receiptEvidenceSchema.parse(JSON.parse(entry.data.receipt_evidence));
            if (receipt.account.account !== reservation.account || evidence.account !== reservation.account || evidence.transactionSlot !== receipt.slot || evidence.source !== 'solana-rpc-finalized' || evidence.genesisHash !== '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d') throw new Error('Entry anchor provenance differs');
            anchors.push(BigInt(receipt.slot));
          }
          if (!anchors.length) return this.blocked(row.owner, thesisId, 'Expired transaction recovery needs a verified blockhash anchor');
          const proof = await this.port.expiredTransaction({ transactionId: attempt.transaction_id, blockhash: attempt.blockhash, lastValidBlockHeight: BigInt(attempt.last_valid_block_height), anchors });
          if (!proof) return { kind: 'pending' as const };
          const post = await this.port.inspect(reservation, market.symbol);
          await assertTradingEvidence(post, reservation, market.symbol, this.now());
          if (post.slot < proof.slot || post.actualPositionLots !== attempt.expected_position_lots || JSON.stringify(nativeMarketSchema.parse(post.market)) !== JSON.stringify(market)) throw new Error('Expired transaction position changed or predates proof');
          const result = this.store.transaction(() => {
            this.recordNativeCheck(reservation, post);
            return this.journal.expire({ attempt, proof, account: { account: reservation.account, slot: post.slot.toString(), positionLots: post.actualPositionLots }, credentialFingerprint, now: this.now() });
          });
          return { kind: 'expired' as const, ...result };
        }
        const post = await this.port.inspect(reservation, market.symbol).catch(() => { throw new Error('Post-transaction native account inspection unavailable'); });
        assertIdentity(post, reservation, market.symbol);
        if (JSON.stringify(nativeMarketSchema.parse(post.market)) !== JSON.stringify(market) || post.slot < finalized.slot || !fresh(post.receivedAt, this.now())) return this.blocked(row.owner, thesisId, 'Post-transaction native position evidence is stale or mismatched');
        const account = { account: reservation.account, slot: post.slot.toString(), positionLots: post.actualPositionLots };
        const identity = { transactionId: finalized.transactionId, slot: finalized.slot.toString(), account };
        const receipt = finalized.kind === 'success' ? { ...identity, kind: 'finalized-success' as const, fills: finalized.fills } : { ...identity, kind: 'finalized-failure' as const, error: finalized.error };
        const evidence = { ...market, source: this.store.mode === 'live' ? 'solana-rpc-finalized' as const : 'local-native-simulation' as const, genesisHash: this.store.mode === 'live' ? '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' : null, transactionSlot: identity.slot, snapshotSlot: account.slot, account: account.account, eventCount: finalized.eventCount, fillCount: finalized.kind === 'success' ? finalized.fills.length : 0, messageDigest: finalized.messageDigest };
        const result = this.store.transaction(() => {
          this.recordNativeCheck(reservation, post);
          return this.journal.reconcile({ id: attempt.id, mode: this.store.mode, receipt, evidence, now: this.now() });
        });
        return { kind: 'reconciled' as const, ...result };
      }
      const current = this.store.listTheses(row.owner).find(item => item.id === thesisId);
      if (!current || !monitoredStates.includes(current.state)) return { kind: 'idle' as const };
      let evidence = await this.port.inspect(reservation, current.definition.market).catch(() => { throw new Error('Native account inspection unavailable'); });
      const monitored = await this.monitor(reservation, current.definition.market, evidence);
      if (monitored.kind !== 'ready') return monitored;
      if (!this.executionEnabled) return { kind: 'idle' as const };
      const masterKey = this.masterKey;
      if (!masterKey) throw new Error('Delegate master key unavailable');
      const { thesis, document } = executionPolicy(this.store, thesisId);
      if ((document.version !== 3 && document.version !== 4)) throw new Error('Current owner authorization required');
      const evaluations = ruleEvaluations(this.store, thesis, this.now());
      const { entryStatus, exitStatus, addStatus, trimStatus } = evaluations;
      this.store.db.prepare('INSERT INTO rule_evaluations(thesis_id,detail,evaluated_at) VALUES (?,?,?) ON CONFLICT(thesis_id) DO UPDATE SET detail=excluded.detail,evaluated_at=excluded.evaluated_at').run(thesisId, JSON.stringify({ entryStatus, exitStatus, addStatus, trimStatus }), this.now());
      const selected = selectRule(this.store, thesis, document.policyVersion, this.now());
      if (!selected) {
        if (thesis.state === 'ARMED' ? entryStatus.truth === 'unknown' : exitStatus.truth === 'unknown') return this.blocked(row.owner, thesisId, 'Rule observations are stale or unavailable');
        return { kind: 'idle' as const };
      }
      if (this.port.scope === 'mainnet' && document.version !== 4 && isIncrease(selected.action)) throw new Error('Create a new thesis using supported mainnet isolated accounts');
      assertOwnerExecutionAllowed(this.store, thesisId, row.owner);
      if (evidence.actualPositionLots !== thesis.actualPositionLots) throw new Error('Actual position changed during native check');
      const lifetime = await this.port.latestBlockhash().catch(() => { throw new Error('Native blockhash unavailable'); });
      const policy = { ...document.policy, expiresAt: Math.min(document.expiresAt, document.policy.expiresAt), maxLeverageBps: Math.min(document.policy.maxLeverageBps, thesis.definition.leverageBps) };
      const preflight = () => {
        const at = this.now();
        const latest = executionPolicy(this.store, thesisId, document.policyVersion);
        assertOwnerExecutionAllowed(this.store, thesisId, row.owner);
        if (latest.thesis.actualPositionLots !== evidence.actualPositionLots || !fresh(evidence.receivedAt, at) || JSON.stringify(latest.document) !== JSON.stringify(document)) throw new Error('Account or authorization changed during preflight');
        const rule = selectRule(this.store, latest.thesis, document.policyVersion, at);
        if (!rule || rule.ruleId !== selected.ruleId) throw new Error('Rule changed during preflight');
        const mark = this.store.observations(document.policy.market, 1).at(-1);
        if (!mark || !isFresh(mark, at) || mark.source !== 'phoenix') throw new Error('Fresh Phoenix mark required');
        const request = ruleRequest(document, selected.action, evidence.actualPositionLots);
        const order = buildProtectedPhoenixOrder({ ...request, context: evidence.context, market: evidence.market, mark, policy, now: at });
        let available = 0n, currentNotional = 0n, proposedNotional = 0n;
        if (isIncrease(selected.action)) {
          if (evidence.unsupportedCollateral || evidence.margin.kind !== 'available' || !evidence.margin.healthy || evidence.margin.slot < evidence.slot || !fresh(evidence.margin.receivedAt, at)) throw new Error('Healthy fresh native USDC margin required');
          if (evidence.nativeMark.kind !== 'available' || evidence.nativeMark.slot < evidence.slot || !fresh(evidence.nativeMark.receivedAt, at)) throw new Error('Fresh native market mark required');
          const exposure = projectedNativeExposure({ market: evidence.market, nativeMarkTicks: evidence.nativeMark.priceTicks, collectorPriceUsdMicros: mark.value, limitPriceUsdMicros: order.priceLimitUsdMicros, positionLots: evidence.actualPositionLots, proposedLots: order.signedBaseLots });
          currentNotional = exposure.current;
          proposedNotional = exposure.proposed;
          // Reserve an extra 1% of the authorized order quote cap; exact signed simulation also enforces native margin and fees.
          const collateral = BigInt(exactInteger.parse(evidence.margin.effectiveCollateralQuoteLots));
          const cappedCollateral = [collateral, BigInt(policy.marginUsdMicros), BigInt(thesis.definition.collateralUsdMicros)].reduce((a, b) => a < b ? a : b);
          available = cappedCollateral - ceil(BigInt(order.packet.numQuoteLots ?? 0n), 100n);
        }
        const last = z.object({ at: z.number().nullable() }).parse(this.store.db.prepare('SELECT max(created_at) AS at FROM attempts WHERE thesis_id=?').get(thesisId));
        const check = checkExecution({ policy, action: selected.action, market: evidence.market.symbol, direction: thesis.definition.direction, now: at, ownerMatches: true, accountMatches: true, delegated: true, revoked: false, fresh: true, conditionsSatisfied: true, priceUsdMicros: mark.value, proposedNotionalUsdMicros: proposedNotional.toString(), actualPositionLots: evidence.actualPositionLots, proposedBaseLots: order.signedBaseLots, currentNotionalUsdMicros: currentNotional.toString(), availableMarginUsdMicros: (available > 0n ? available : 0n).toString(), lastTradeAt: last.at });
        if (!check.allowed) throw new Error(check.reason);
        return { order, rule, at };
      };
      const initial = preflight();
      const credential = z.object({ ciphertext: z.string() }).parse(this.store.db.prepare('SELECT ciphertext FROM credentials WHERE thesis_id=?').get(thesisId));
      const credentialFingerprint = hash(credential.ciphertext);
      const assertCurrentAuthority = () => {
        assertOwnerExecutionAllowed(this.store, thesisId, row.owner);
        const currentCredential = z.object({ ciphertext: z.string() }).parse(this.store.db.prepare('SELECT ciphertext FROM credentials WHERE thesis_id=?').get(thesisId));
        if (hash(currentCredential.ciphertext) !== credentialFingerprint) throw new Error('Delegate credential changed');
      };
      assertCurrentAuthority();
      const delegate = address(reservation.delegatePublicKey);
      const transaction = compileTransaction(pipe(createTransactionMessage({ version: 0 }), message => setTransactionMessageFeePayer(delegate, message), message => setTransactionMessageLifetimeUsingBlockhash(lifetime, message), message => appendTransactionMessageInstructions([initial.order.instruction], message)));
      const seed = decryptDelegate({ encrypted: credential.ciphertext, masterKey, ...reservation });
      let bytes: Uint8Array;
      try {
        if (seed.length !== 32) throw new Error('Invalid delegate credential');
        const keyPair = await createKeyPairFromPrivateKeyBytes(seed);
        if (await getAddressFromPublicKey(keyPair.publicKey) !== delegate) throw new Error('Delegate credential identity mismatch');
        assertCurrentAuthority();
        bytes = Uint8Array.from(getTransactionEncoder().encode(await signTransaction([keyPair], transaction)));
      } finally { seed.fill(0); }
      assertCurrentAuthority();
      const simulation = await this.port.simulateExact(bytes, evidence.slot).catch(() => { throw new Error('Exact native order simulation unavailable'); });
      if (!simulation.accepted || simulation.slot < evidence.slot) throw new Error('Exact signed order simulation rejected');
      const verified = await this.port.inspect(reservation, thesis.definition.market).catch(() => { throw new Error('Final native account inspection unavailable'); });
      const finalMonitor = await this.monitor(reservation, thesis.definition.market, verified);
      if (finalMonitor.kind !== 'ready') return finalMonitor;
      if (verified.slot < evidence.slot || JSON.stringify(nativeMarketSchema.parse(verified.market)) !== JSON.stringify(nativeMarketSchema.parse(evidence.market)) || verified.actualPositionLots !== evidence.actualPositionLots) throw new Error('Native state changed during exact simulation');
      evidence = verified;
      let prepared: ReturnType<AttemptJournal['prepare']> | undefined;
      try {
        const signature = await this.port.sendExact(bytes, () => {
          assertCurrentAuthority();
          const final = preflight();
          if (!Buffer.from(final.order.instruction.data).equals(Buffer.from(initial.order.instruction.data)) || JSON.stringify(final.order.instruction.accounts) !== JSON.stringify(initial.order.instruction.accounts)) throw new Error('Approved order changed before submission');
          prepared = this.journal.prepare({ mode: this.store.mode, thesisId, policyVersion: document.policyVersion, action: selected.action, ruleId: selected.ruleId, expectedPositionLots: evidence.actualPositionLots, order: final.order, signedBytes: bytes, blockhash: lifetime.blockhash, lastValidBlockHeight: lifetime.lastValidBlockHeight.toString(), ...(lifetime.contextSlot === undefined ? {} : { blockhashContextSlot: lifetime.contextSlot.toString() }), observations: final.rule.observations, triggerEvaluation: final.rule.triggerEvaluation, nativeMarket: evidence.market, credentialFingerprint, now: final.at });
        });
        if (!prepared || signature !== prepared.transactionId) throw new Error('Submission identity mismatch');
        this.journal.recordSubmission({ id: prepared.id, outcome: 'accepted', now: this.now() });
        return { kind: 'submitted' as const, attemptId: prepared.id };
      } catch (error) {
        if (!prepared) throw error;
        this.journal.recordSubmission({ id: prepared.id, outcome: 'uncertain', now: this.now() });
        return { kind: 'pending' as const };
      }
    } catch (error) {
      return this.blocked(row.owner, thesisId, error instanceof Error ? error.message.slice(0, 300) : 'Native execution evidence unavailable');
    } finally { this.pending.delete(reservation.account); }
  }
}
