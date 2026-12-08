import { validateTransactionError } from './solana-errors.ts';
import { createPublicKey, randomUUID, verify } from 'node:crypto';
import { address, appendTransactionMessageInstructions, compileTransaction, createTransactionMessage, getCompiledTransactionMessageDecoder, getAddressEncoder, getSignatureFromTransaction, getTransactionDecoder, getTransactionEncoder, pipe, setTransactionMessageComputeUnitLimit, setTransactionMessageComputeUnitPrice, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash } from '@solana/kit';
import { z } from 'zod';
import { authorizationSchema } from '../../../packages/core/src/index.ts';
import { buildOwnerOperation, ownerOperationRequestSchema, ownerReviewStateSchema, withdrawalQuote } from './phoenix-usdc-plan.ts';
import type { OwnerOperationRequest, OwnerReviewState } from './phoenix-usdc-plan.ts';
import { policyAuthorization, verifyOwnerSignature } from './security.ts';
import type { AccountProvisioner } from './account-provisioner.ts';
import type { PhoenixOwnerReader } from './phoenix-owner-reader.ts';
import type { Store } from './store.ts';
import { ownerWalletMessageMatches } from './owner-wallet-message.ts';

const statuses = z.enum(['PREPARED', 'SIGNED_REVIEW_ONLY', 'UNCERTAIN', 'CONFIRMED', 'FAILED', 'EXPIRED']);
const unresolved = ['PREPARED', 'SIGNED_REVIEW_ONLY', 'UNCERTAIN'];
export const ownerSignedSchema = z.strictObject({ signedTransaction: z.string().max(1644).regex(/^[A-Za-z0-9+/]+={0,2}$/) });
const rowSchema = z.object({ id: z.string(), thesis_id: z.string(), owner: z.string(), status: statuses, request: z.string(), before_state: z.string(), unsigned_transaction: z.string(), last_valid_block_height: z.string(), blockhash: z.string(), fee_lamports: z.string(), signed_bytes: z.instanceof(Uint8Array).nullable(), transaction_id: z.string().nullable(), created_at: z.number(), updated_at: z.number() });
type Row = z.infer<typeof rowSchema>;
type Identity = { owner: string; thesisId: string };
type OperationIdentity = Identity & { id: string };
export type OwnerOperationReader = Pick<PhoenixOwnerReader, 'ownerOperationContext' | 'ownerBlockhash' | 'ownerSimulate' | 'ownerReceipt' | 'ownerFinalizedBlock' | 'ownerExpiredTransaction'>;
const expiryProofSchema = z.object({ slot: z.bigint().nonnegative(), blockHeight: z.bigint().nonnegative(), blockCount: z.number().int().min(1).max(256), evidenceHash: z.string().regex(/^[a-f0-9]{64}$/) });

function publicOperation(row: Row, localNativeSimulation: boolean, submissionEnabled = false) {
  const request = ownerOperationRequestSchema.parse(JSON.parse(row.request));
  const before = ownerReviewStateSchema.parse(JSON.parse(row.before_state));
  return { id: row.id, status: row.status, request, before, withdrawalQuote: request.operation === 'withdraw-usdc' ? withdrawalQuote(request.amountUsdcAtoms, before.withdrawalFeeAtoms) : null,
    feeLamports: row.fee_lamports, blockhash: row.blockhash, lastValidBlockHeight: row.last_valid_block_height, transactionId: row.transaction_id,
    unsignedTransaction: row.status === 'PREPARED' ? row.unsigned_transaction : null, createdAt: row.created_at, updatedAt: row.updated_at,
    cluster: localNativeSimulation ? 'solana:localnet' as const : 'solana:mainnet' as const, signingEnabled: localNativeSimulation || submissionEnabled, submissionEnabled, warning: localNativeSimulation ? 'Disposable local native simulation only. No mainnet transaction or real funds.' : submissionEnabled ? 'Solana mainnet. Signing authorizes the reviewed transaction.' : 'Review only. Submission is unavailable.' };
}
export type PublicOwnerOperation = ReturnType<typeof publicOperation>;
function publicBalances(state: OwnerReviewState, receivedAt: number) {
  return { slot: state.slot, receivedAt, funding: state.funding, parent: state.parent, child: state.child, walletUsdcAtoms: state.usdcAtoms, withdrawalFeeAtoms: state.withdrawalFeeAtoms, fundingFlat: state.fundingFlat, pairFlat: state.pairFlat };
}
export type OwnerBalances = ReturnType<typeof publicBalances>;
export function validateSignedOwnerTransaction(input: { unsignedTransaction: string; signedTransaction: string; owner: string }) {
  const signed = Buffer.from(input.signedTransaction, 'base64');
  if (!signed.length || signed.length > 1232 || signed.toString('base64') !== input.signedTransaction) throw new Error('Invalid signed transaction bytes');
  const expected = getTransactionDecoder().decode(Buffer.from(input.unsignedTransaction, 'base64'));
  const tx = getTransactionDecoder().decode(signed);
  if (!Buffer.from(getTransactionEncoder().encode(tx)).equals(signed) || !ownerWalletMessageMatches(expected.messageBytes, tx.messageBytes)) throw new Error('Signed transaction differs from prepared message');
  const owner = address(input.owner);
  const signature = tx.signatures[owner];
  if (Object.keys(tx.signatures).length !== 1 || !signature) throw new Error('Exactly the authenticated owner must sign');
  const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(getAddressEncoder().encode(owner))]), format: 'der', type: 'spki' });
  if (!verify(null, Buffer.from(tx.messageBytes), key, Buffer.from(signature))) throw new Error('Invalid owner signature');
  return { signed, transactionId: getSignatureFromTransaction(tx) };
}

function effectMatches(request: OwnerOperationRequest, before: OwnerReviewState, after: OwnerReviewState, owner: string, delegate: string, isolated: boolean) {
  const amount = 'amountUsdcAtoms' in request ? BigInt(request.amountUsdcAtoms) : 0n;
  switch (request.operation) {
    case 'initialize-funding': return after.funding === '0' && after.fundingOwnerOnly && after.fundingFlat;
    case 'deposit-usdc': return before.funding !== null && after.funding !== null && BigInt(after.funding) - BigInt(before.funding) === amount && BigInt(before.usdcAtoms) - BigInt(after.usdcAtoms) === amount && before.receiptAtoms === after.receiptAtoms;
    case 'initialize-thesis': return after.configuredPair && after.pairFlat && (isolated ? after.parent === after.funding && after.parentAuthority === owner : after.parent === '0' && after.parentAuthority === delegate) && after.child === request.amountUsdcAtoms && after.childAuthority === delegate && before.funding !== null && after.funding !== null && BigInt(before.funding) - BigInt(after.funding) === amount;
    case 'withdraw-usdc': {
      const field = request.source === 'funding' ? 'funding' : request.source === 'thesis-parent' ? 'parent' : 'child';
      const previous = before[field], current = after[field];
      return previous !== null && current !== null && BigInt(previous) - BigInt(current) === amount + BigInt(before.withdrawalFeeAtoms) && BigInt(after.usdcAtoms) - BigInt(before.usdcAtoms) === amount && after.receiptAtoms === '0';
    }
    case 'fund-delegate': return before.delegateLamports !== null && after.delegateLamports !== null && after.delegateSystemAccount && BigInt(after.delegateLamports) - BigInt(before.delegateLamports) === BigInt(request.amountLamports);
    case 'revoke': return after.childAuthority === owner && (isolated ? after.parentAuthority === before.parentAuthority : after.parentAuthority === owner);
  }
}

function unchangedOwnerState(request: OwnerOperationRequest, before: OwnerReviewState, after: OwnerReviewState) {
  // Shared liquidity, cooldowns and unrelated delegate fee balances can change without this operation.
  return JSON.stringify(ownerReviewStateSchema.parse({ ...before, ...(after.fundingActivated === undefined ? {} : { fundingActivated: after.fundingActivated }), slot: after.slot, delegateBalanceSlot: after.delegateBalanceSlot, ...(request.operation === 'fund-delegate' ? {} : { delegateLamports: after.delegateLamports, delegateSystemAccount: after.delegateSystemAccount }), withdrawalCapacity: after.withdrawalCapacity, withdrawalFeeAtoms: after.withdrawalFeeAtoms, queuedWithdrawalAtoms: after.queuedWithdrawalAtoms, withdrawalRemainingBudgetAtoms: after.withdrawalRemainingBudgetAtoms, fundingWithdrawalReady: after.fundingWithdrawalReady, childWithdrawalReady: after.childWithdrawalReady, parentWithdrawalReady: after.parentWithdrawalReady })) === JSON.stringify(ownerReviewStateSchema.parse(after));
}

export class OwnerOperations {
  private readonly pending = new Set<string>();
  private readonly confirming = new Map<string, Promise<PublicOwnerOperation>>();
  private readonly balanceReads = new Map<string, Promise<OwnerBalances>>();
  private readonly store: Store;
  private readonly reader: OwnerOperationReader;
  private readonly now: () => number;
  private readonly provisioner: Pick<AccountProvisioner, 'validateExisting'> | undefined;
  readonly localNativeSimulation: boolean;
  readonly submissionEnabled: boolean;
  private readonly verifyPrograms: (() => Promise<void>) | undefined;
  private readonly submitter: ((bytes: Uint8Array, beforeSend?: () => void) => Promise<string>) | undefined;
  constructor(store: Store, reader: OwnerOperationReader, now = Date.now, provisioner?: Pick<AccountProvisioner, 'validateExisting'>, mode?: { kind: 'local-native-simulation' } | { kind: 'mainnet'; send: (bytes: Uint8Array, beforeSend?: () => void) => Promise<string>; verify: () => Promise<void> }) {
    if (mode?.kind === 'local-native-simulation' && store.mode !== 'simulation') throw new Error('Local native owner operations require simulation storage');
    this.store = store; this.reader = reader; this.now = now; this.provisioner = provisioner;
    if (mode?.kind === 'mainnet' && store.mode !== 'live') throw new Error('Mainnet owner operations require live storage');
    this.localNativeSimulation = mode?.kind === 'local-native-simulation';
    this.submissionEnabled = mode?.kind === 'mainnet';
    this.verifyPrograms = mode?.kind === 'mainnet' ? mode.verify : undefined;
    this.submitter = mode?.kind === 'mainnet' ? mode.send : undefined;
  }
  private verifyMode() {
    if (this.store.mode !== 'live' && !this.localNativeSimulation) throw new Error('Owner operations are unavailable in simulation storage');
  }
  private account(input: Identity) {
    this.verifyMode();
    const account = this.store.getAccountReservation(input);
    if (!account) throw new Error('Reserve the thesis account pair first');
    return account;
  }
  private policyCap(input: Identity) {
    const row = z.object({ document: z.string(), hash: z.string(), signature: z.string() }).parse(this.store.db.prepare('SELECT document,hash,signature FROM policies WHERE thesis_id=? ORDER BY version DESC LIMIT 1').get(input.thesisId));
    const document = authorizationSchema.parse(JSON.parse(row.document));
    const thesis = this.store.listTheses(input.owner).find(item => item.id === input.thesisId);
    const review = policyAuthorization(document);
    if (!thesis || document.version === 1 || document.owner !== input.owner || document.thesisId !== input.thesisId || !this.store.matchesAccountScope(document) || document.expiresAt <= this.now() || JSON.stringify(thesis.definition) !== JSON.stringify(document.thesis) || review.canonicalDocument !== row.document || review.hash !== row.hash || !verifyOwnerSignature({ owner: input.owner, message: review.message, signature: row.signature })) throw new Error('A current signed policy is required');
    return document.policy.marginUsdMicros;
  }
  private row(input: OperationIdentity) {
    return rowSchema.parse(this.store.db.prepare('SELECT * FROM owner_operations WHERE id=? AND owner=? AND thesis_id=?').get(input.id, input.owner, input.thesisId));
  }
  list(input: Identity) {
    this.verifyMode();
    return z.array(rowSchema).parse(this.store.db.prepare('SELECT * FROM owner_operations WHERE owner=? AND thesis_id=? ORDER BY created_at DESC LIMIT 50').all(input.owner, input.thesisId)).map(row => publicOperation(row, this.localNativeSimulation, this.submissionEnabled));
  }
  async balances(input: Identity) {
    const account = this.account(input);
    const key = JSON.stringify([input.owner, input.thesisId]);
    const pending = this.balanceReads.get(key);
    if (pending) return pending;
    const read = this.reader.ownerOperationContext(account).then(context => {
      const state = ownerReviewStateSchema.parse(context.state);
      return publicBalances(state, this.now());
    });
    this.balanceReads.set(key, read);
    try { return await read; }
    finally { this.balanceReads.delete(key); }
  }
  backendPaused(input: Identity) {
    this.verifyMode();
    return Boolean(this.store.db.prepare('SELECT thesis_id FROM accounts WHERE owner=? AND thesis_id=? AND owner_execution_paused=1').get(input.owner, input.thesisId));
  }
  private assertSupportedMainnetOperation(input: Identity, request: OwnerOperationRequest) {
    if (!this.submissionEnabled || !['deposit-usdc', 'initialize-thesis', 'fund-delegate'].includes(request.operation) || this.account(input).pdaIndex === 0) return;
    const thesis = this.store.listTheses(input.owner).find(item => item.id === input.thesisId);
    if (request.operation === 'fund-delegate' && thesis && thesis.actualPositionLots !== '0' && thesis.entryFilled) return;
    throw new Error('Create a new thesis for supported mainnet isolated accounts. Existing funds can still be withdrawn and access revoked.');
  }
  async prepare(input: Identity & { request: OwnerOperationRequest }) {
    const account = this.account(input);
    const request = ownerOperationRequestSchema.parse(input.request);
        const thesis = this.store.listTheses(input.owner).find(item => item.id === input.thesisId);
    if (!thesis || (request.operation !== 'revoke' && request.operation !== 'withdraw-usdc' && request.operation !== 'fund-delegate' && !['DRAFT','PAUSED'].includes(thesis.state))) throw new Error('Thesis is not eligible for owner operation');
    this.assertSupportedMainnetOperation(input, request);
    // Revocation disables backend use even if native planning or signing later fails.
    if (request.operation === 'revoke') this.store.transaction(() => {
      this.store.db.prepare('UPDATE accounts SET owner_execution_paused=1 WHERE owner=? AND thesis_id=?').run(input.owner, input.thesisId);
      this.store.audit({ ...input, kind: 'OWNER_REVOCATION_PAUSED', detail: { nativeRevocationConfirmed: false } });
    });
    await this.verifyPrograms?.();
    const checkAvailable = () => {
      if (request.operation === 'revoke') {
        if (this.store.db.prepare("SELECT id FROM owner_operations WHERE owner=? AND thesis_id=? AND operation='revoke' AND status IN ('PREPARED','SIGNED_REVIEW_ONLY','UNCERTAIN')").get(input.owner, input.thesisId)) throw new Error('An unresolved revocation exists');
        return;
      }
      if (request.operation === 'initialize-thesis' && this.store.db.prepare('SELECT thesis_id FROM accounts WHERE thesis_id=? AND owner_execution_paused=1').get(input.thesisId)) throw new Error('Revocation has paused this account; new delegation is unavailable');
      if (this.store.db.prepare("SELECT id FROM owner_operations WHERE owner=? AND status IN ('PREPARED','SIGNED_REVIEW_ONLY','UNCERTAIN')").get(input.owner)) throw new Error('An unresolved owner operation exists');
      if (this.store.db.prepare("SELECT attempts.id FROM attempts JOIN theses ON theses.id=attempts.thesis_id WHERE theses.owner=? AND attempts.status IN ('PREPARED','SUBMITTED','UNCERTAIN','RECONCILING')").get(input.owner)) throw new Error('A trade result is unresolved');
    };
    const lock = request.operation === 'revoke' ? `revoke:${input.thesisId}` : input.owner;
    if (this.pending.has(lock)) throw new Error('Owner operation already preparing');
    checkAvailable();
    this.pending.add(lock);
    try {
      const cap = request.operation === 'revoke' || request.operation === 'withdraw-usdc' || request.operation === 'fund-delegate' ? null : this.policyCap(input);
      const grant = request.operation === 'initialize-thesis' ? await this.provisioner?.validateExisting(input) : null;
      if (request.operation === 'initialize-thesis' && (!grant || !this.store.matchesValidatedReservation(grant))) throw new Error('Delegate credential could not be validated');
      const context = await this.reader.ownerOperationContext(account);
      const instructions = await buildOwnerOperation({ account, context, request, marginCap: cap });
      const lifetime = await this.reader.ownerBlockhash();
      if (lifetime.slot < BigInt(context.state.slot)) throw new Error('Blockhash observation predates account context');
      const owner = address(input.owner);
      // Explicit pricing prevents wallets from injecting a fee instruction after simulation.
      const transaction = compileTransaction(pipe(createTransactionMessage({ version: 0 }), message => setTransactionMessageFeePayer(owner, message), message => setTransactionMessageLifetimeUsingBlockhash(lifetime, message), message => appendTransactionMessageInstructions(instructions, message), message => setTransactionMessageComputeUnitPrice(this.submissionEnabled ? 3000n : 0n, message), message => this.submissionEnabled ? setTransactionMessageComputeUnitLimit(1_400_000, message) : message));
      const bytes = Buffer.from(getTransactionEncoder().encode(transaction));
      if (bytes.length > 1232 || Object.keys(transaction.signatures).length !== 1 || !(owner in transaction.signatures)) throw new Error('Owner operation cannot fit a single owner-only transaction');
      const unsignedTransaction = bytes.toString('base64');
      const feeLamports = await this.reader.ownerSimulate({ transaction: unsignedTransaction, message: Buffer.from(transaction.messageBytes).toString('base64'), minContextSlot: lifetime.slot, ...(request.operation === 'withdraw-usdc' ? { withdrawal: { queue: context.exchange.withdrawQueue, feeAtoms: context.state.withdrawalFeeAtoms, owner: input.owner, usdcTokenAccount: context.traderTokens.usdcTokenAccount, expectedUsdcAtoms: (BigInt(context.state.usdcAtoms) + BigInt(request.amountUsdcAtoms)).toString() } } : {}) });
      return this.store.transaction(() => {
        checkAvailable();
        if (grant && !this.store.matchesValidatedReservation(grant)) throw new Error('Delegate credential changed');
        if (cap !== null && this.policyCap(input) !== cap) throw new Error('Policy changed during preparation');
        const currentThesis = this.store.listTheses(input.owner).find(item => item.id === input.thesisId);
        if (cap !== null && (!currentThesis || !['DRAFT','PAUSED'].includes(currentThesis.state))) throw new Error('Thesis state changed during preparation');
        if (JSON.stringify(this.account(input)) !== JSON.stringify(account)) throw new Error('Reservation changed');
        const id = randomUUID(); const now = this.now();
        this.store.db.prepare("INSERT INTO owner_operations(id,thesis_id,owner,operation,status,request,before_state,unsigned_transaction,blockhash,last_valid_block_height,fee_lamports,created_at,updated_at) VALUES (?,?,?,?,'PREPARED',?,?,?,?,?,?,?,?)").run(id, input.thesisId, input.owner, request.operation, JSON.stringify(request), JSON.stringify(context.state), unsignedTransaction, lifetime.blockhash, lifetime.lastValidBlockHeight.toString(), feeLamports, now, now);
        this.store.audit({ ...input, kind: 'OWNER_OPERATION_PREPARED', detail: { id, request, feeLamports, submissionEnabled: this.submissionEnabled }, now });
        return publicOperation(this.row({ ...input, id }), this.localNativeSimulation, this.submissionEnabled);
      });
    } finally { this.pending.delete(lock); }
  }
  sign(input: OperationIdentity & { signedTransaction: string }) {
    this.verifyMode();
    const body = ownerSignedSchema.parse({ signedTransaction: input.signedTransaction });
    return this.store.transaction(() => {
      const row = this.row(input);
      const request = ownerOperationRequestSchema.parse(JSON.parse(row.request));
      this.assertSupportedMainnetOperation(input, request);
      if(request.operation === 'initialize-thesis') {if(this.backendPaused(input))throw new Error('Native delegation setup is paused');this.policyCap(input);}
      const validated = validateSignedOwnerTransaction({ ...body, unsignedTransaction: row.unsigned_transaction, owner: input.owner });
      if (row.status === 'SIGNED_REVIEW_ONLY' && row.transaction_id === validated.transactionId) return publicOperation(row, this.localNativeSimulation, this.submissionEnabled);
      if (row.status !== 'PREPARED') throw new Error('Owner operation is no longer prepared');
      const now = this.now();
      this.store.db.prepare("UPDATE owner_operations SET status='SIGNED_REVIEW_ONLY',signed_bytes=?,transaction_id=?,updated_at=? WHERE id=?").run(validated.signed, validated.transactionId, now, row.id);
      this.store.audit({ ...input, kind: 'OWNER_OPERATION_SIGNED_REVIEW_ONLY', detail: { id: row.id, transactionId: validated.transactionId, submissionEnabled: this.submissionEnabled }, now });
      return publicOperation(this.row(input), this.localNativeSimulation, this.submissionEnabled);
    });
  }
  async submit(input: OperationIdentity, localSend?: (bytes: Uint8Array) => Promise<string>) {
    this.verifyMode();
    const send = this.submitter ?? (this.localNativeSimulation ? localSend : undefined);
    if (!send) throw new Error('Owner submission is unavailable');
    const claimed = this.store.transaction(() => {
      const row = this.row(input);
      if (row.status !== 'SIGNED_REVIEW_ONLY') return null;
      if (!row.signed_bytes || !row.transaction_id) throw new Error('Signed owner transaction is missing');
      const request = ownerOperationRequestSchema.parse(JSON.parse(row.request));
      this.assertSupportedMainnetOperation(input, request);
      if (request.operation === 'initialize-thesis') {
        if (this.backendPaused(input)) throw new Error('Native delegation setup is paused');
        this.policyCap(input);
      }
      this.store.db.prepare("UPDATE owner_operations SET status='UNCERTAIN',updated_at=? WHERE id=? AND status='SIGNED_REVIEW_ONLY'").run(this.now(), row.id);
      this.store.audit({ ...input, kind: 'OWNER_OPERATION_SUBMISSION_CLAIMED', detail: { id: row.id, transactionId: row.transaction_id }, now: this.now() });
      return { bytes: row.signed_bytes, transactionId: row.transaction_id };
    });
    if (claimed) {
      const beforeSend = () => {
        const current = this.row(input);
        if (current.status !== 'UNCERTAIN' || current.transaction_id !== claimed.transactionId) throw new Error('Owner operation changed before submission');
        const request = ownerOperationRequestSchema.parse(JSON.parse(current.request));
        this.assertSupportedMainnetOperation(input, request);
        if (request.operation === 'initialize-thesis' && this.backendPaused(input)) throw new Error('Native delegation setup is paused');
        if (!['revoke','withdraw-usdc','fund-delegate'].includes(request.operation)) this.policyCap(input);
      };
      beforeSend();
      const transactionId = await send(claimed.bytes, beforeSend);
      if (transactionId !== claimed.transactionId) throw new Error('Submission identity differs');
    }
    return this.confirm(input);
  }
  confirm(input: OperationIdentity): Promise<PublicOwnerOperation> {
    const key = JSON.stringify([input.owner, input.thesisId, input.id]);
    const pending = this.confirming.get(key);
    if (pending) return pending;
    const confirmation = this.confirmCurrent(input).finally(() => this.confirming.delete(key));
    this.confirming.set(key, confirmation);
    return confirmation;
  }
  private async confirmCurrent(input: OperationIdentity) {
    const account = this.account(input);
    const row = this.row(input);
    if (!unresolved.includes(row.status)) return publicOperation(row, this.localNativeSimulation, this.submissionEnabled);
    const before = ownerReviewStateSchema.parse(JSON.parse(row.before_state));
    const request = ownerOperationRequestSchema.parse(JSON.parse(row.request));
    let status: Row['status'] = row.status;
    let expiryProof: z.infer<typeof expiryProofSchema> | null = null;
    if (row.transaction_id && row.signed_bytes) {
      const receipt = await this.reader.ownerReceipt(row.transaction_id);
      if (receipt) {
        if (!Buffer.from(receipt.transaction[0], 'base64').equals(Buffer.from(row.signed_bytes)) || receipt.slot < BigInt(before.slot)) status = 'UNCERTAIN';
        else {
          const message=getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(row.signed_bytes).messageBytes);
          if(message.version !== 0)throw new Error('Unsupported owner receipt transaction version');
          if(validateTransactionError(receipt.meta.err,message.instructions.length)!==null)status='FAILED';
          else {
            const context = await this.reader.ownerOperationContext(account);
            status = BigInt(context.state.slot) >= receipt.slot && (request.operation !== 'fund-delegate' || context.state.delegateBalanceSlot !== null && BigInt(context.state.delegateBalanceSlot) >= receipt.slot) && effectMatches(request, before, context.state, account.owner, account.delegatePublicKey, account.pdaIndex === 0) ? 'CONFIRMED' : 'UNCERTAIN';
          }
        }
      } else {
        const expiry = await this.reader.ownerFinalizedBlock();
        status = 'UNCERTAIN';
        if (expiry.blockHeight > BigInt(row.last_valid_block_height)) {
          const validated = validateSignedOwnerTransaction({ unsignedTransaction: row.unsigned_transaction, signedTransaction: Buffer.from(row.signed_bytes).toString('base64'), owner: input.owner });
          const message = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(validated.signed).messageBytes);
          if (validated.transactionId !== row.transaction_id || message.version !== 0 || message.lifetimeToken !== row.blockhash) throw new Error('Stored owner transaction identity changed');
          const proof = expiryProofSchema.nullable().parse(await this.reader.ownerExpiredTransaction({ lowerBoundSlot: BigInt(before.slot), lastValidBlockHeight: BigInt(row.last_valid_block_height), blockhash: row.blockhash, transactionId: row.transaction_id }));
          if (proof && proof.slot >= BigInt(before.slot) && proof.blockHeight > BigInt(row.last_valid_block_height)) {
            const requiredSlot = proof.slot > expiry.slot ? proof.slot : expiry.slot;
            const after = (await this.reader.ownerOperationContext(account, requiredSlot)).state;
            if (BigInt(after.slot) >= requiredSlot && unchangedOwnerState(request, before, after)) { status = 'EXPIRED'; expiryProof = proof; }
          }
        }
      }
    } else if (row.status === 'PREPARED') {
      const expiry = await this.reader.ownerFinalizedBlock();
      if (expiry.blockHeight > BigInt(row.last_valid_block_height)) {
        const requiredSlot = expiry.slot > BigInt(before.slot) ? expiry.slot : BigInt(before.slot);
        const after = (await this.reader.ownerOperationContext(account, requiredSlot)).state;
        if (BigInt(after.slot) >= requiredSlot) status = unchangedOwnerState(request, before, after) ? 'EXPIRED' : 'UNCERTAIN';
      }
    }
    return this.store.transaction(() => {
      const current = this.row(input);
      if (current.status !== row.status || current.transaction_id !== row.transaction_id) return publicOperation(current, this.localNativeSimulation, this.submissionEnabled);
      if (expiryProof && (current.unsigned_transaction !== row.unsigned_transaction || current.before_state !== row.before_state || current.blockhash !== row.blockhash || current.last_valid_block_height !== row.last_valid_block_height || !Buffer.from(current.signed_bytes ?? []).equals(Buffer.from(row.signed_bytes ?? [])) || JSON.stringify(this.account(input)) !== JSON.stringify(account))) return publicOperation(current, this.localNativeSimulation, this.submissionEnabled);
      if (status !== row.status) {
        const now = this.now();
        this.store.db.prepare('UPDATE owner_operations SET status=?,updated_at=? WHERE id=?').run(status, now, row.id);
        this.store.audit({ ...input, kind: `OWNER_OPERATION_${status}`, detail: { id: row.id, transactionId: row.transaction_id, ...(expiryProof ? { expiryProof: { slot: expiryProof.slot.toString(), blockHeight: expiryProof.blockHeight.toString(), blockCount: expiryProof.blockCount, evidenceHash: expiryProof.evidenceHash, lowerBoundSlot: before.slot, lastValidBlockHeight: row.last_valid_block_height, blockhash: row.blockhash } } : {}) }, now });
      }
      return publicOperation(this.row(input), this.localNativeSimulation, this.submissionEnabled);
    });
  }
}
