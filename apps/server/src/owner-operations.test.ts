import { generateKeyPairSync, sign } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { address, blockhash, compileTransaction, decompileTransactionMessage, getCompiledTransactionMessageDecoder, getTransactionDecoder, getTransactionEncoder, getTransactionMessageComputeUnitLimit, getTransactionMessageComputeUnitPrice, setTransactionMessageComputeUnitPrice } from '@solana/kit';
import { PHOENIX_PROGRAM_ADDRESS, PHOENIX_LOG_AUTHORITY_ADDRESS, PHOENIX_GLOBAL_CONFIGURATION_ADDRESS, getAssociatedTokenAccountAddress } from '@ellipsis-labs/rise';
import { base58 } from '@scure/base';
import { expect, it } from 'vitest';
import { Store } from './store.ts';
import { AccountProvisioner } from './account-provisioner.ts';
import { OwnerOperations } from './owner-operations.ts';
import type { OwnerOperationReader } from './owner-operations.ts';
import { hash, policyAuthorization } from './security.ts';
import { derivePhoenixThesisAccounts, phoenixAuthoritySchema } from './phoenix-thesis-accounts.ts';
import { ownerOperationRequestSchema } from './phoenix-usdc-plan.ts';
import { createApp } from './app.ts';
import { JupiterCollector, JupiterScheduler } from './jupiter.ts';
import type { OwnerOperationContext } from './phoenix-usdc-plan.ts';
import { authorizationSchema } from '../../../packages/core/src/index.ts';
import type { ThesisDefinition } from '../../../packages/core/src/index.ts';

const require = createRequire(import.meta.url);
const sdk = JSON.parse(readFileSync(require.resolve('@ellipsis-labs/rise/test-fixtures/default-localnet.json'), 'utf8'));
const now = 1800000000000;
const thesis: ThesisDefinition = { name: 'Owner setup', market: 'SOL', direction: 'long', collateralUsdMicros: '100', notionalUsdMicros: '100', leverageBps: 10000, indexVersions: [], entry: { operator: 'AND', conditions: [{ kind: 'mark', key: 'SOL', measure: 'level', operator: 'gte', threshold: '1' }] }, exit: { operator: 'AND', conditions: [{ kind: 'mark', key: 'SOL', measure: 'level', operator: 'lte', threshold: '1' }] } };

it('distinguishes rejected wallet bytes from a durable owner submission with an uncertain outcome', async () => {
  const f = await fixture();
  const scheduler = new JupiterScheduler();
  try {
    const origin = 'https://eventual.example';
    const token = 'owner-operation-test-session';
    f.db.db.prepare('INSERT INTO sessions(token_hash,owner,expires_at) VALUES (?,?,?)').run(hash(token), f.identity.owner, now + 10000);
    let sends = 0;
    const service = new OwnerOperations(f.db, f.reader, () => now, undefined, { kind: 'mainnet', verify: async () => {}, send: async () => { sends++; throw new Error('Provider https://secret.example/?api-key=private timed out'); } });
    const app = createApp({ store: f.db, collector: new JupiterCollector({ store: f.db, scheduler }), ownerOperations: service, origin, now: () => now });
    const operation = await service.prepare({ ...f.identity, request: { operation: 'initialize-funding' } });
    const post = (signedTransaction: string) => app.request(`/api/theses/${f.identity.thesisId}/owner-operations/${operation.id}/sign`, { method: 'POST', headers: { origin, cookie: `eventual_session=${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ signedTransaction }) });
    expect(await (await post('AA==')).json()).toEqual({ error: 'Wallet approval could not be accepted. No transaction was submitted.' });
    const rejected = await post(f.signed(operation.unsignedTransaction!, false, true));
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toEqual({ error: 'Signed transaction differs from prepared message. No transaction was submitted.' });
    expect(f.db.db.prepare('SELECT status,signed_bytes,transaction_id FROM owner_operations WHERE id=?').get(operation.id)).toMatchObject({ status: 'PREPARED', signed_bytes: null, transaction_id: null });
    expect(sends).toBe(0);
    const uncertain = await post(f.signed(operation.unsignedTransaction!));
    expect(uncertain.status).toBe(409);
    expect(await uncertain.json()).toEqual({ error: 'Transaction outcome is unresolved. Check the recorded operation before continuing.' });
    expect(service.list(f.identity)[0]?.status).toBe('UNCERTAIN');
    expect(sends).toBe(1);
  } finally { scheduler.stop(); f.db.close(); }
});
async function fixture(mode: Store['mode'] = 'live', isolated = false) {
  const db = new Store({ path: ':memory:', mode });
  const keys = generateKeyPairSync('ed25519');
  const owner = address(base58.encode(keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
  const delegate = phoenixAuthoritySchema.parse(sdk.actors[0].pubkey);
  const { id: thesisId } = db.saveThesis({ owner, definition: thesis, now });
  const pair = await derivePhoenixThesisAccounts({ owner, pdaIndex: isolated ? 0 : 1, childIndex: 1 });
  db.db.prepare('INSERT INTO accounts(thesis_id,owner,account,delegate_public_key,parent_account,funding_account,pda_index,child_index,reserved_at,availability_slot) VALUES (?,?,?,?,?,?,?,?,?,?)').run(thesisId, owner, pair.childAccount, delegate, pair.parentAccount, pair.fundingAccount, pair.pdaIndex, 1, now, '10');
  const doc = policyAuthorization(authorizationSchema.parse({ version: isolated ? 4 : 2, owner, thesisId, account: pair.childAccount, nativeScope: { kind: isolated ? 'phoenix-isolated-child' : 'phoenix-thesis-pair', parentAccount: pair.parentAccount, fundingAccount: pair.fundingAccount, pdaIndex: pair.pdaIndex, childIndex: 1, delegatePublicKey: delegate }, policyVersion: 1, thesis, nonce: '1234567890123456', expiresAt: now + 10000, policy: { market: 'SOL', direction: 'long', marginUsdMicros: '100', totalNotionalUsdMicros: '100', perOrderNotionalUsdMicros: '100', maxLeverageBps: 10000, slippageBps: 10, minEntryPriceUsdMicros: '1', maxEntryPriceUsdMicros: '100', expiresAt: now + 10000, minTradeIntervalMs: 0, exitsAfterExpiry: false } }));
  db.db.prepare('INSERT INTO policies(thesis_id,version,document,hash,signature,created_at) VALUES (?,?,?,?,?,?)').run(thesisId, 1, doc.canonicalDocument, doc.hash, sign(null, Buffer.from(doc.message), keys.privateKey).toString('base64'), now);
  const exchange: OwnerOperationContext['exchange'] = { ...sdk.addresses, phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS, logAuthorityAddress: PHOENIX_LOG_AUTHORITY_ADDRESS, globalConfigurationAddress: PHOENIX_GLOBAL_CONFIGURATION_ADDRESS, usdcMint: sdk.mints[0].pubkey, canonicalMint: sdk.mints[1].pubkey };
  const state: OwnerOperationContext['state'] = { delegateLamports: '0', delegateBalanceSlot: '10', delegateSystemAccount: true, slot: '10', funding: null, parent: null, child: null, childAuthority: null, parentAuthority: null, usdcAtoms: '1000', receiptAtoms: '0', configuredPair: false, fundingOwnerOnly: false, fundingFlat: false, pairFlat: false, withdrawalCapacity: '1000', withdrawalFeeAtoms: '0', queuedWithdrawalAtoms: '0', withdrawalRemainingBudgetAtoms: '1000', fundingWithdrawalReady: false, childWithdrawalReady: false, parentWithdrawalReady: false };
  const context: OwnerOperationContext = { state, exchange, traderTokens: { usdcTokenAccount: await getAssociatedTokenAccountAddress(owner, exchange.usdcMint), phoenixTokenAccount: await getAssociatedTokenAccountAddress(owner, exchange.canonicalMint) } };
  let receipt: Awaited<ReturnType<OwnerOperationReader['ownerReceipt']>> = null;
  let height = 100n;
  let expirySlot = 10n;
  const reader: OwnerOperationReader = { ownerExpiredTransaction: async () => null, ownerOperationContext: async () => context, ownerBlockhash: async () => ({ slot: BigInt(state.slot), blockhash: blockhash(owner), lastValidBlockHeight: 120n }), ownerSimulate: async () => '5000', ownerReceipt: async () => receipt, ownerFinalizedBlock: async () => ({ slot: expirySlot, blockHeight: height }) };
  const service = new OwnerOperations(db, reader, () => now, undefined, mode === 'simulation' ? { kind: 'local-native-simulation' } : undefined);
  const identity = { owner, thesisId };
  const prepare = (request: unknown) => service.prepare({ ...identity, request: ownerOperationRequestSchema.parse(request) });
  const signed = (unsigned: string, wrongKey = false, mutate = false) => {
    const tx = getTransactionDecoder().decode(Buffer.from(unsigned, 'base64'));
    const message = Buffer.from(tx.messageBytes);
    if (mutate) message[message.length - 1] = (message.at(-1) ?? 0) ^ 1;
    const signature = sign(null, message, wrongKey ? generateKeyPairSync('ed25519').privateKey : keys.privateKey);
    return Buffer.concat([Buffer.from([1]), signature, message]).toString('base64');
  };
  return { db, service, reader, context, identity, prepare, signed, setReceipt: (value: typeof receipt) => { receipt = value; }, setHeight: (value: bigint) => { height = value; }, setExpirySlot: (value: bigint) => { expirySlot = value; } };
}

it('reads current balances privately for the authenticated owner without requiring an active policy or preparing an operation', async () => {
  const f = await fixture();
  const scheduler = new JupiterScheduler();
  try {
    const origin = 'https://eventual.example';
    const token = 'balance-owner-session';
    const otherToken = 'balance-other-session';
    f.db.db.prepare('INSERT INTO sessions(token_hash,owner,expires_at) VALUES (?,?,?)').run(hash(token), f.identity.owner, now + 10000);
    f.db.db.prepare('INSERT INTO sessions(token_hash,owner,expires_at) VALUES (?,?,?)').run(hash(otherToken), phoenixAuthoritySchema.parse(sdk.actors[0].pubkey), now + 10000);
    f.db.db.prepare('DELETE FROM policies WHERE thesis_id=?').run(f.identity.thesisId);
    f.db.db.prepare("UPDATE theses SET state='CANCELLED' WHERE id=?").run(f.identity.thesisId);
    Object.assign(f.context.state, { funding: '1200000', parent: '0', child: null, usdcAtoms: '53745', withdrawalFeeAtoms: '500000', fundingFlat: true });
    let reads = 0;
    f.reader.ownerOperationContext = async input => {
      expect(input).toMatchObject(f.db.getAccountReservation(f.identity)!);
      reads++;
      return f.context;
    };
    const app = createApp({ store: f.db, collector: new JupiterCollector({ store: f.db, scheduler }), ownerOperations: f.service, origin, now: () => now });
    const path = `/api/theses/${f.identity.thesisId}/owner-balances`;
    expect((await app.request(path)).status).toBe(401);
    expect((await app.request(path, { headers: { cookie: `eventual_session=${otherToken}` } })).status).toBe(404);
    expect(reads).toBe(0);
    const response = await app.request(path, { headers: { cookie: `eventual_session=${token}` } });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ balances: { slot: '10', receivedAt: now, funding: '1200000', parent: '0', child: null, walletUsdcAtoms: '53745', withdrawalFeeAtoms: '500000', fundingFlat: true, pairFlat: false } });
    expect(reads).toBe(1);
    expect(f.service.list(f.identity)).toEqual([]);
    f.context.state.funding = '0'; f.context.state.usdcAtoms = '753745';
    expect(await (await app.request(path, { headers: { cookie: `eventual_session=${token}` } })).json()).toMatchObject({ balances: { funding: '0', walletUsdcAtoms: '753745' } });
    f.reader.ownerOperationContext = async () => { throw new Error('https://secret.example/?api-key=private'); };
    const failed = await app.request(path, { headers: { cookie: `eventual_session=${token}` } });
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({ error: 'Could not refresh balances. Check the account and RPC connection.' });
  } finally { scheduler.stop(); f.db.close(); }
});

it('coalesces simultaneous balance reads and preserves signed collateral and missing accounts', async () => {
  const f = await fixture();
  try {
    let complete: (context: OwnerOperationContext) => void = () => { throw new Error('Balance read did not start'); };
    let reads = 0;
    f.reader.ownerOperationContext = () => { reads++; return new Promise(resolve => { complete = resolve; }); };
    const first = f.service.balances(f.identity);
    const second = f.service.balances(f.identity);
    Object.assign(f.context.state, { funding: '-1500001', parent: null, child: '0' });
    complete(f.context);
    expect(await first).toMatchObject({ funding: '-1500001', parent: null, child: '0' });
    expect(await second).toEqual(await first);
    expect(reads).toBe(1);
    expect(f.service.list(f.identity)).toEqual([]);
  } finally { f.db.close(); }
});

it('simulates and preserves an explicit zero priority fee while rejecting a wallet-changed fee', async () => {
  const f = await fixture();
  try {
    const simulated: string[] = [];
    f.reader.ownerSimulate = async input => { simulated.push(input.transaction); return '5000'; };
    const operation = await f.prepare({ operation: 'initialize-funding' });
    const unsigned = operation.unsignedTransaction!;
    const message = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(Buffer.from(unsigned, 'base64')).messageBytes));
    if (message.version !== 0) throw new Error('Expected a v0 owner transaction');
    expect(getTransactionMessageComputeUnitPrice(message)).toBe(0n);
    expect(getTransactionMessageComputeUnitLimit(message)).toBeUndefined();
    expect(simulated).toEqual([unsigned]);
    expect(Buffer.from(unsigned, 'base64').length).toBeLessThanOrEqual(1232);
    const changed = compileTransaction(setTransactionMessageComputeUnitPrice(1n, message));
    const changedSigned = f.signed(Buffer.from(getTransactionEncoder().encode(changed)).toString('base64'));
    const identity = { ...f.identity, id: operation.id };
    expect(() => f.service.sign({ ...identity, signedTransaction: changedSigned })).toThrow('differs from prepared');
    const signedTransaction = f.signed(unsigned);
    expect(f.service.sign({ ...identity, signedTransaction }).status).toBe('SIGNED_REVIEW_ONLY');
    expect(f.db.db.prepare('SELECT signed_bytes FROM owner_operations WHERE id=?').get(operation.id)?.signed_bytes).toEqual(Uint8Array.from(Buffer.from(signedTransaction, 'base64')));
  } finally { f.db.close(); }
});

it('reviews a capped mainnet-owner priority fee in the exact simulated bytes and rejects wallet fee changes', async () => {
  const f = await fixture();
  try {
    const simulated: string[] = [];
    f.reader.ownerSimulate = async input => { simulated.push(input.transaction); return '9200'; };
    const service = new OwnerOperations(f.db, f.reader, () => now, undefined, { kind: 'mainnet', verify: async () => {}, send: async () => { throw new Error('No submission in this test'); } });
    const operation = await service.prepare({ ...f.identity, request: { operation: 'initialize-funding' } });
    const unsigned = operation.unsignedTransaction!;
    const message = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(Buffer.from(unsigned, 'base64')).messageBytes));
    if (message.version !== 0) throw new Error('Expected a v0 owner transaction');
    expect(getTransactionMessageComputeUnitLimit(message)).toBe(1_400_000);
    expect(getTransactionMessageComputeUnitPrice(message)).toBe(3000n);
    expect(operation.feeLamports).toBe('9200');
    expect(simulated).toEqual([unsigned]);
    expect(Buffer.from(unsigned, 'base64').length).toBeLessThanOrEqual(1232);
    const changed = compileTransaction(setTransactionMessageComputeUnitPrice(3001n, message));
    const identity = { ...f.identity, id: operation.id };
    expect(() => service.sign({ ...identity, signedTransaction: f.signed(Buffer.from(getTransactionEncoder().encode(changed)).toString('base64')) })).toThrow('differs from prepared');
    const signedTransaction = f.signed(unsigned);
    expect(service.sign({ ...identity, signedTransaction }).status).toBe('SIGNED_REVIEW_ONLY');
    expect(f.db.db.prepare('SELECT signed_bytes FROM owner_operations WHERE id=?').get(operation.id)?.signed_bytes).toEqual(Uint8Array.from(Buffer.from(signedTransaction, 'base64')));
  } finally { f.db.close(); }
});

it('rejects zero and excessive funding, wrong wallets and message tampering; persists exact signed bytes and resolves only matching finalized effects', async () => {
  const f = await fixture();
  try {
    expect(() => ownerOperationRequestSchema.parse({ operation: 'deposit-usdc', amountUsdcAtoms: '0' })).toThrow();
    await expect(f.prepare({ operation: 'deposit-usdc', amountUsdcAtoms: '101' })).rejects.toThrow();
    const prepared = await f.prepare({ operation: 'initialize-funding' });
    expect(prepared.status).toBe('PREPARED'); expect(prepared.submissionEnabled).toBe(false); expect(prepared.signingEnabled).toBe(false); expect(prepared.cluster).toBe('solana:mainnet');
    const unsigned = prepared.unsignedTransaction!;
    const identity = { ...f.identity, id: prepared.id };
    expect(() => f.service.sign({ ...identity, signedTransaction: f.signed(unsigned, true) })).toThrow('Invalid owner signature');
    expect(() => f.service.sign({ ...identity, signedTransaction: f.signed(unsigned, false, true) })).toThrow('differs');
    expect(() => f.service.sign({ ...identity, owner: base58.encode(Buffer.alloc(32)), signedTransaction: f.signed(unsigned) })).toThrow();
    const signedTransaction = f.signed(unsigned);
    const saved = f.service.sign({ ...identity, signedTransaction });
    expect(saved.status).toBe('SIGNED_REVIEW_ONLY');
    expect(saved.unsignedTransaction).toBeNull();
    expect(f.service.sign({ ...identity, signedTransaction })).toEqual(saved);
    const row = f.db.db.prepare('SELECT signed_bytes FROM owner_operations WHERE id=?').get(prepared.id);
    expect(Buffer.from(row?.signed_bytes as Uint8Array)).toEqual(Buffer.from(signedTransaction, 'base64'));
    expect(Buffer.from(getTransactionEncoder().encode(getTransactionDecoder().decode(Buffer.from(signedTransaction, 'base64'))))).toEqual(Buffer.from(signedTransaction, 'base64'));
    await expect(f.prepare({ operation: 'initialize-funding' })).rejects.toThrow('unresolved');
    f.setHeight(121n);
    expect((await f.service.confirm(identity)).status).toBe('UNCERTAIN');
    f.setReceipt({ slot: 11n, transaction: [signedTransaction, 'base64'], meta: { err: null } });
    expect((await f.service.confirm(identity)).status).toBe('UNCERTAIN');
    Object.assign(f.context.state, { slot: '11', funding: '0', fundingOwnerOnly: true, fundingFlat: true });
    expect((await f.service.confirm(identity)).status).toBe('CONFIRMED');
    expect(() => f.service.sign({ ...identity, signedTransaction })).toThrow();
    expect((await f.prepare({ operation: 'deposit-usdc', amountUsdcAtoms: '100' })).status).toBe('PREPARED');
  } finally { f.db.close(); }
});

it('revocation bypasses unresolved trade and owner actions while preserving their uncertainty and recovering drift', async () => {
  const f = await fixture();
  try {
    const prepared = await f.prepare({ operation: 'initialize-funding' });
    await expect(f.prepare({ operation: 'revoke' })).rejects.toThrow('Both mapped native accounts');
    expect(f.service.backendPaused(f.identity)).toBe(true);
    const signedTransaction = f.signed(prepared.unsignedTransaction!);
    f.service.sign({ ...f.identity, id: prepared.id, signedTransaction });
    f.setHeight(121n);
    expect((await f.service.confirm({ ...f.identity, id: prepared.id })).status).toBe('UNCERTAIN');
    const account = f.db.getAccountReservation(f.identity)!;
    f.db.db.prepare("INSERT INTO attempts(id,thesis_id,account,policy_version,rule_id,status,created_at,updated_at) VALUES (?,?,?,?,?,'UNCERTAIN',?,?)").run('pending-trade', f.identity.thesisId, account.account, 1, 'entry', now, now);
    Object.assign(f.context.state, { slot: '11', funding: '0', child: '100', parent: '0', configuredPair: false, childAuthority: account.delegatePublicKey, parentAuthority: account.delegatePublicKey });
    const revoke = await f.prepare({ operation: 'revoke' });
    expect(revoke.status).toBe('PREPARED');
    const signed = f.signed(revoke.unsignedTransaction!);
    f.service.sign({ ...f.identity, id: revoke.id, signedTransaction: signed });
    f.setReceipt({ slot: 12n, transaction: [signed, 'base64'], meta: { err: null } });
    Object.assign(f.context.state, { slot: '12', childAuthority: f.identity.owner, parentAuthority: f.identity.owner });
    expect((await f.service.confirm({ ...f.identity, id: revoke.id })).status).toBe('CONFIRMED');
    expect(f.db.db.prepare('SELECT status FROM owner_operations WHERE id=?').get(prepared.id)).toEqual({ status: 'UNCERTAIN' });
    expect(f.db.db.prepare('SELECT status FROM attempts WHERE id=?').get('pending-trade')).toEqual({ status: 'UNCERTAIN' });
  } finally { f.db.close(); }
});

it('unsigned expiry never unlocks from an account observation older than the finalized expiry evidence', async () => {
  const f = await fixture();
  try {
    Object.assign(f.context.state, { slot: '100' });
    const prepared = await f.prepare({ operation: 'initialize-funding' });
    f.setHeight(121n); f.setExpirySlot(101n);
    Object.assign(f.context.state, { slot: '99' });
    const identity = { ...f.identity, id: prepared.id };
    expect((await f.service.confirm(identity)).status).toBe('PREPARED');
    await expect(f.prepare({ operation: 'initialize-funding' })).rejects.toThrow('unresolved');
    Object.assign(f.context.state, { slot: '101', delegateBalanceSlot: '101' });
    expect((await f.service.confirm(identity)).status).toBe('EXPIRED');
  } finally { f.db.close(); }
});

it('coalesces signed expiry recovery after restart and retains the signed journal and proof', async () => {
  const f = await fixture();
  try {
    const prepared = await f.prepare({ operation: 'initialize-funding' });
    const identity = { ...f.identity, id: prepared.id };
    const signedTransaction = f.signed(prepared.unsignedTransaction!);
    const signed = f.service.sign({ ...identity, signedTransaction });
    f.setHeight(121n); f.setExpirySlot(20n);
    Object.assign(f.context.state, { slot: '21', delegateBalanceSlot: '21', fundingActivated: true });
    let scans = 0;
    let start: (() => void) | undefined;
    let release: (() => void) | undefined;
    const started = new Promise<void>(resolve => { start = resolve; });
    const waiting = new Promise<void>(resolve => { release = resolve; });
    f.reader.ownerExpiredTransaction = async input => {
      scans++;
      expect(input).toEqual({ lowerBoundSlot: 10n, lastValidBlockHeight: 120n, blockhash: f.identity.owner, transactionId: signed.transactionId });
      start?.(); await waiting;
      return { slot: 21n, blockHeight: 121n, blockCount: 12, evidenceHash: 'a'.repeat(64) };
    };
    const restarted = new OwnerOperations(f.db, f.reader, () => now);
    const first = restarted.confirm(identity);
    const duplicate = restarted.confirm({ id: prepared.id, thesisId: f.identity.thesisId, owner: f.identity.owner });
    expect(first).toBe(duplicate);
    await started;
    await expect(f.prepare({ operation: 'initialize-funding' })).rejects.toThrow('unresolved');
    release?.();
    expect((await first).status).toBe('EXPIRED');
    expect(scans).toBe(1);
    expect(f.db.db.prepare('SELECT signed_bytes,transaction_id FROM owner_operations WHERE id=?').get(prepared.id)).toMatchObject({ signed_bytes: Uint8Array.from(Buffer.from(signedTransaction, 'base64')), transaction_id: signed.transactionId });
    const audit = f.db.db.prepare("SELECT detail FROM audit WHERE kind='OWNER_OPERATION_EXPIRED'").get();
    expect(JSON.parse(String(audit?.detail))).toMatchObject({ expiryProof: { slot: '21', blockHeight: '121', blockCount: 12, evidenceHash: 'a'.repeat(64), lastValidBlockHeight: '120' } });
    expect((await new OwnerOperations(f.db, f.reader, () => now).confirm(identity)).status).toBe('EXPIRED');
    expect(scans).toBe(1);
    expect((await f.prepare({ operation: 'initialize-funding' })).status).toBe('PREPARED');
  } finally { f.db.close(); }
});

it.each(['no-proof', 'stale-state', 'changed-balance', 'changed-flags', 'short-proof', 'row-race', 'account-race', 'wrong-blockhash', 'wrong-signature'])('keeps signed expiry locked for %s', async variant => {
  const f = await fixture();
  try {
    const prepared = await f.prepare({ operation: 'initialize-funding' });
    const identity = { ...f.identity, id: prepared.id };
    f.service.sign({ ...identity, signedTransaction: f.signed(prepared.unsignedTransaction!) });
    f.setHeight(121n); f.setExpirySlot(20n);
    Object.assign(f.context.state, { slot: variant === 'stale-state' ? '20' : '21', delegateBalanceSlot: '21' });
    if (variant === 'changed-balance') f.context.state.usdcAtoms = '999';
    if (variant === 'changed-flags') f.context.state.fundingOwnerOnly = true;
    if (variant === 'wrong-blockhash') f.db.db.prepare('UPDATE owner_operations SET blockhash=? WHERE id=?').run(sdk.actors[0].pubkey, prepared.id);
    if (variant === 'wrong-signature') f.db.db.prepare('UPDATE owner_operations SET transaction_id=? WHERE id=?').run(base58.encode(Buffer.alloc(64, 2)), prepared.id);
    f.reader.ownerExpiredTransaction = async () => {
      if (variant === 'no-proof') return null;
      if (variant === 'row-race') f.db.db.prepare('UPDATE owner_operations SET last_valid_block_height=? WHERE id=?').run('119', prepared.id);
      if (variant === 'account-race') f.db.db.prepare('UPDATE accounts SET delegate_public_key=? WHERE thesis_id=?').run(base58.encode(Buffer.alloc(32, 19)), f.identity.thesisId);
      return { slot: 21n, blockHeight: variant === 'short-proof' ? 120n : 121n, blockCount: 12, evidenceHash: 'a'.repeat(64) };
    };
    if (variant === 'wrong-blockhash' || variant === 'wrong-signature') await expect(f.service.confirm(identity)).rejects.toThrow('identity changed');
    else expect((await f.service.confirm(identity)).status).not.toBe('EXPIRED');
    expect(f.db.db.prepare('SELECT status FROM owner_operations WHERE id=?').get(prepared.id)?.status).not.toBe('EXPIRED');
    await expect(f.prepare({ operation: 'initialize-funding' })).rejects.toThrow('unresolved');
  } finally { f.db.close(); }
});

it('withdrawal review and finalized reconciliation bind net credit and fee-inclusive gross debit', async () => {
  const f = await fixture();
  try {
    const account = f.db.getAccountReservation(f.identity)!;
    Object.assign(f.context.state, { funding: '0', parent: '0', child: '100', childAuthority: account.delegatePublicKey, parentAuthority: account.delegatePublicKey, configuredPair: true, pairFlat: true, childWithdrawalReady: true, withdrawalFeeAtoms: '2' });
    await expect(f.prepare({ operation: 'withdraw-usdc', amountUsdcAtoms: '99' })).rejects.toThrow('including the configured fee');
    const prepared = await f.prepare({ operation: 'withdraw-usdc', amountUsdcAtoms: '50' });
    expect(prepared.withdrawalQuote).toEqual({ netUsdcAtoms: '50', feeUsdcAtoms: '2', grossCollateralAtoms: '52' });
    const signed = f.signed(prepared.unsignedTransaction!);
    const identity = { ...f.identity, id: prepared.id };
    f.service.sign({ ...identity, signedTransaction: signed });
    f.setReceipt({ slot: 11n, transaction: [signed, 'base64'], meta: { err: null } });
    Object.assign(f.context.state, { slot: '11', child: '50', usdcAtoms: '1050' });
    expect((await f.service.confirm(identity)).status).toBe('UNCERTAIN');
    Object.assign(f.context.state, { child: '48' });
    expect((await f.service.confirm(identity)).status).toBe('CONFIRMED');
  } finally { f.db.close(); }
});


it('only the explicitly bound simulation owner service exposes local signing and persists the authenticated owner bytes', async () => {
  const f = await fixture('simulation');
  const live = await fixture();
  try {
    expect(() => new OwnerOperations(live.db, live.reader, () => now, undefined, { kind: 'local-native-simulation' })).toThrow('require simulation storage');
    const unbound = new OwnerOperations(f.db, f.reader, () => now);
    expect(() => unbound.list(f.identity)).toThrow('unavailable in simulation storage');
    await expect(unbound.prepare({ ...f.identity, request: { operation: 'initialize-funding' } })).rejects.toThrow('unavailable in simulation storage');
    const prepared = await f.prepare({ operation: 'initialize-funding' });
    expect(prepared).toMatchObject({ cluster: 'solana:localnet', signingEnabled: true, submissionEnabled: false, status: 'PREPARED' });
    const signedTransaction = f.signed(prepared.unsignedTransaction!);
    const input = { ...f.identity, id: prepared.id, signedTransaction };
    expect(() => unbound.sign(input)).toThrow('unavailable in simulation storage');
    const saved = f.service.sign(input);
    expect(saved).toMatchObject({ cluster: 'solana:localnet', signingEnabled: true, status: 'SIGNED_REVIEW_ONLY' });
    const row = f.db.db.prepare('SELECT signed_bytes FROM owner_operations WHERE id=?').get(prepared.id);
    expect(Buffer.from(row?.signed_bytes as Uint8Array)).toEqual(Buffer.from(signedTransaction, 'base64'));
  } finally { f.db.close(); live.db.close(); }
});

it('simulation account reservation remains prohibited except for an explicitly bound isolated native provisioner', async () => {
  const db = new Store({ path: ':memory:', mode: 'simulation' });
  const live = new Store({ path: ':memory:' });
  try {
    const owner = base58.encode(generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32));
    const { id: thesisId } = db.saveThesis({ owner, definition: thesis, now });
    const pair = await derivePhoenixThesisAccounts({ owner, pdaIndex: 1 });
    const reader = { findUnusedNamespace: async () => ({ ...pair, availabilitySlot: '10', receivedAt: now }) };
    const masterKey = Buffer.alloc(32, 21).toString('base64');
    expect(() => new AccountProvisioner({ store: live, reader, masterKey, localNativeSimulation: true })).toThrow('requires simulation storage');
    const unbound = new AccountProvisioner({ store: db, reader, masterKey });
    await expect(unbound.reserve({ owner, thesisId, now })).rejects.toThrow('unavailable in simulation');
    const bound = new AccountProvisioner({ store: db, reader, masterKey, localNativeSimulation: true });
    const mapping = await bound.reserve({ owner, thesisId, now });
    expect(mapping.account).toBe(pair.childAccount);
    expect((await bound.validateExisting({ owner, thesisId })).account).toEqual(mapping);
  } finally { db.close(); live.close(); }
});

it('rejects an old native delegation grant after emergency backend pause',async()=>{
 const f=await fixture();try{
  Object.assign(f.context.state,{funding:'100',fundingOwnerOnly:true,fundingFlat:true});
  const account=f.db.getAccountReservation(f.identity);if(!account)throw new Error('Missing account');
  f.db.db.prepare('INSERT INTO credentials(thesis_id,ciphertext) VALUES(?,?)').run(f.identity.thesisId,'fixture');
  const service=new OwnerOperations(f.db,f.reader,()=>now,{validateExisting:async()=>({account,credentialFingerprint:hash('fixture')})});
  const prepared=await service.prepare({...f.identity,request:{operation:'initialize-thesis',amountUsdcAtoms:'100'}});
  await expect(f.prepare({operation:'revoke'})).rejects.toThrow('Both mapped');
  expect(()=>service.sign({...f.identity,id:prepared.id,signedTransaction:f.signed(prepared.unsignedTransaction!)})).toThrow('paused');
  expect(f.service.list(f.identity)[0]?.status).toBe('PREPARED');
 }finally{f.db.close();}
});

it('claims mainnet owner submission once before I/O and never resends an uncertain operation after restart', async () => {
  const f = await fixture();
  try {
    let sends = 0;
    let release: (() => void) | undefined;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const mode = { kind: 'mainnet' as const, verify: async () => {}, send: async (bytes: Uint8Array) => {
      sends++;
      expect(f.db.db.prepare('SELECT status,signed_bytes FROM owner_operations').get()).toMatchObject({status:'UNCERTAIN',signed_bytes:bytes});
      await pending;
      throw new Error('Submission timed out');
    } };
    const service = new OwnerOperations(f.db, f.reader, () => now, undefined, mode);
    const prepared = await service.prepare({...f.identity,request:{operation:'initialize-funding'}});
    expect(prepared).toMatchObject({ signingEnabled:true,submissionEnabled:true,cluster:'solana:mainnet' });
    const identity = {...f.identity,id:prepared.id};
    service.sign({...identity,signedTransaction:f.signed(prepared.unsignedTransaction!)});
    const first = service.submit(identity);
    expect((await service.submit(identity)).status).toBe('UNCERTAIN');
    expect(sends).toBe(1);
    release?.();
    await expect(first).rejects.toThrow('timed out');
    const restarted = new OwnerOperations(f.db, f.reader, () => now, undefined, mode);
    expect((await restarted.submit(identity)).status).toBe('UNCERTAIN');
    expect(sends).toBe(1);
    expect(() => restarted.sign({...identity,signedTransaction:f.signed(prepared.unsignedTransaction!)})).toThrow('no longer prepared');
  } finally {f.db.close();}
});

it('funds only the reserved System delegate and confirms its exact finalized SOL credit', async () => {
  const f = await fixture();
  try {
    Object.assign(f.context.state,{delegateLamports:'20',delegateBalanceSlot:'10',delegateSystemAccount:false});
    await expect(f.prepare({operation:'fund-delegate',amountLamports:'1000000'})).rejects.toThrow('verified System');
    Object.assign(f.context.state,{delegateSystemAccount:true});
    const prepared = await f.prepare({operation:'fund-delegate',amountLamports:'1000000'});
    const transaction = f.signed(prepared.unsignedTransaction!);
    const identity = {...f.identity,id:prepared.id};
    f.service.sign({...identity,signedTransaction:transaction});
    f.setReceipt({slot:11n,transaction:[transaction,'base64'],meta:{err:null}});
    Object.assign(f.context.state,{slot:'11',delegateLamports:'1000019',delegateBalanceSlot:'11'});
    expect((await f.service.confirm(identity)).status).toBe('UNCERTAIN');
    Object.assign(f.context.state,{delegateLamports:'1000020',delegateBalanceSlot:'10'});
    expect((await f.service.confirm(identity)).status).toBe('UNCERTAIN');
    Object.assign(f.context.state,{delegateBalanceSlot:'11'});
    expect((await f.service.confirm(identity)).status).toBe('CONFIRMED');
  } finally {f.db.close();}
});

it('pauses delegated execution immediately even when program verification prevents native revocation preparation', async () => {
  const f = await fixture();
  try {
    const service = new OwnerOperations(f.db, f.reader, () => now, undefined, {kind:'mainnet',send:async()=>{throw new Error('Must not send');},verify:async()=>{throw new Error('Native program changed');}});
    await expect(service.prepare({...f.identity,request:{operation:'revoke'}})).rejects.toThrow('Native program changed');
    expect(service.backendPaused(f.identity)).toBe(true);
    expect(f.db.db.prepare('SELECT count(*) AS count FROM owner_operations').get()).toEqual({count:0});
  } finally {f.db.close();}
});

it('rejects native delegation when the owner pauses during transport verification', async () => {
  const f=await fixture('live',true);
  try {
    Object.assign(f.context.state,{funding:'100',parent:'100',fundingActivated:true,fundingOwnerOnly:true,fundingFlat:true});
    const account=f.db.getAccountReservation(f.identity);if(!account)throw new Error('Missing account');
    f.db.db.prepare('INSERT INTO credentials(thesis_id,ciphertext) VALUES(?,?)').run(f.identity.thesisId,'fixture');
    let broadcasts=0;
    const service=new OwnerOperations(f.db,f.reader,()=>now,{validateExisting:async()=>({account,credentialFingerprint:hash('fixture')})},{kind:'mainnet',verify:async()=>{},send:async(_bytes,beforeSend)=>{
      await Promise.resolve();
      f.db.db.prepare('UPDATE accounts SET owner_execution_paused=1 WHERE thesis_id=?').run(f.identity.thesisId);
      beforeSend?.();broadcasts++;throw new Error('Unexpected broadcast');
    }});
    const prepared=await service.prepare({...f.identity,request:{operation:'initialize-thesis',amountUsdcAtoms:'100'}});
    const identity={...f.identity,id:prepared.id};
    service.sign({...identity,signedTransaction:f.signed(prepared.unsignedTransaction!)});
    await expect(service.submit(identity)).rejects.toThrow('paused');
    expect(broadcasts).toBe(0);
    expect(service.list(f.identity)[0]?.status).toBe('UNCERTAIN');
  } finally {f.db.close();}
});


it('expires a historical unsigned review without treating newly observed delegate fee fields as account effects', async () => {
  const f=await fixture();
  try {
    const prepared=await f.prepare({operation:'initialize-funding'});
    const row=f.db.db.prepare('SELECT before_state FROM owner_operations WHERE id=?').get(prepared.id);
    const before=JSON.parse(String(row?.before_state));delete before.delegateLamports;delete before.delegateBalanceSlot;delete before.delegateSystemAccount;
    f.db.db.prepare('UPDATE owner_operations SET before_state=? WHERE id=?').run(JSON.stringify(before),prepared.id);
    f.setHeight(121n);f.setExpirySlot(101n);
    Object.assign(f.context.state,{slot:'101',delegateBalanceSlot:'102',delegateLamports:'1000000',delegateSystemAccount:true,fundingActivated:true});
    expect((await f.service.confirm({...f.identity,id:prepared.id})).status).toBe('EXPIRED');
  }finally{f.db.close();}
});

it('confirms child-only revocation without changing a drifted parent authority', async () => {
  const f = await fixture('live', true);
  try {
    const account = f.db.getAccountReservation(f.identity)!;
    const drifted = phoenixAuthoritySchema.parse(sdk.actors[1].pubkey);
    Object.assign(f.context.state, { funding: '100', parent: '100', child: '0', parentAuthority: drifted, childAuthority: account.delegatePublicKey });
    const prepared = await f.prepare({ operation: 'revoke' });
    const signed = f.signed(prepared.unsignedTransaction!);
    const identity = { ...f.identity, id: prepared.id };
    f.service.sign({ ...identity, signedTransaction: signed });
    f.setReceipt({ slot: 11n, transaction: [signed, 'base64'], meta: { err: null } });
    Object.assign(f.context.state, { slot: '11', childAuthority: f.identity.owner });
    expect((await f.service.confirm(identity)).status).toBe('CONFIRMED');
    expect(f.context.state.parentAuthority).toBe(drifted);
  } finally { f.db.close(); }
});

it('rejects new live funding into legacy layouts while retaining risk-reduction fee funding', async () => {
  const f = await fixture();
  try {
    const service = new OwnerOperations(f.db, f.reader, () => now, undefined, { kind: 'mainnet', verify: async () => {}, send: async () => { throw new Error('No external send'); } });
    for (const operation of ['deposit-usdc', 'initialize-thesis', 'fund-delegate'] as const) {
      await expect(service.prepare({ ...f.identity, request: operation === 'fund-delegate' ? { operation, amountLamports: '10000' } : { operation, amountUsdcAtoms: '100' } })).rejects.toThrow('new thesis');
    }
    expect(service.list(f.identity)).toEqual([]);
    f.db.db.prepare("UPDATE theses SET state='POSITION_OPEN',actual_position_lots='10',entry_filled=1 WHERE id=?").run(f.identity.thesisId);
    expect((await service.prepare({ ...f.identity, request: { operation: 'fund-delegate', amountLamports: '10000' } })).status).toBe('PREPARED');
  } finally { f.db.close(); }
});

it.each(['deposit-usdc', 'initialize-thesis'] as const)('rejects cached pre-upgrade legacy %s approvals at signing and submission', async operation => {
  const f = await fixture();
  try {
    Object.assign(f.context.state, { funding: operation === 'deposit-usdc' ? '0' : '100', fundingOwnerOnly: true, fundingFlat: true });
    const account = f.db.getAccountReservation(f.identity)!;
    f.db.db.prepare('INSERT INTO credentials VALUES(?,?)').run(f.identity.thesisId, 'fixture');
    const previous = new OwnerOperations(f.db, f.reader, () => now, { validateExisting: async () => ({ account, credentialFingerprint: hash('fixture') }) });
    const prepared = await previous.prepare({ ...f.identity, request: { operation, amountUsdcAtoms: '100' } });
    const identity = { ...f.identity, id: prepared.id };
    const signedTransaction = f.signed(prepared.unsignedTransaction!);
    let sends = 0;
    const current = new OwnerOperations(f.db, f.reader, () => now, undefined, { kind: 'mainnet', verify: async () => {}, send: async () => { sends++; throw new Error('No external send'); } });
    expect(() => current.sign({ ...identity, signedTransaction })).toThrow('new thesis');
    previous.sign({ ...identity, signedTransaction });
    await expect(current.submit(identity)).rejects.toThrow('new thesis');
    expect(current.list(f.identity)[0]?.status).toBe('SIGNED_REVIEW_ONLY');
    expect(sends).toBe(0);
  } finally { f.db.close(); }
});
