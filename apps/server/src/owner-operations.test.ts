import { generateKeyPairSync, sign } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { address, blockhash, getTransactionDecoder, getTransactionEncoder } from '@solana/kit';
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
import type { OwnerOperationContext } from './phoenix-usdc-plan.ts';
import type { ThesisDefinition } from '../../../packages/core/src/index.ts';

const require = createRequire(import.meta.url);
const sdk = JSON.parse(readFileSync(require.resolve('@ellipsis-labs/rise/test-fixtures/default-localnet.json'), 'utf8'));
const now = 1800000000000;
const thesis: ThesisDefinition = { name: 'Owner setup', market: 'SOL', direction: 'long', collateralUsdMicros: '100', notionalUsdMicros: '100', leverageBps: 10000, indexVersions: [], entry: { operator: 'AND', conditions: [{ kind: 'mark', key: 'SOL', measure: 'level', operator: 'gte', threshold: '1' }] }, exit: { operator: 'AND', conditions: [{ kind: 'mark', key: 'SOL', measure: 'level', operator: 'lte', threshold: '1' }] } };
async function fixture(mode: Store['mode'] = 'live') {
  const db = new Store({ path: ':memory:', mode });
  const keys = generateKeyPairSync('ed25519');
  const owner = address(base58.encode(keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
  const delegate = phoenixAuthoritySchema.parse(sdk.actors[0].pubkey);
  const { id: thesisId } = db.saveThesis({ owner, definition: thesis, now });
  const pair = await derivePhoenixThesisAccounts({ owner, pdaIndex: 1 });
  db.db.prepare('INSERT INTO accounts(thesis_id,owner,account,delegate_public_key,parent_account,funding_account,pda_index,child_index,reserved_at,availability_slot) VALUES (?,?,?,?,?,?,?,?,?,?)').run(thesisId, owner, pair.childAccount, delegate, pair.parentAccount, pair.fundingAccount, 1, 1, now, '10');
  const doc = policyAuthorization({ version: 2, owner, thesisId, account: pair.childAccount, nativeScope: { kind: 'phoenix-thesis-pair', parentAccount: pair.parentAccount, fundingAccount: pair.fundingAccount, pdaIndex: 1, childIndex: 1, delegatePublicKey: delegate }, policyVersion: 1, thesis, nonce: '1234567890123456', expiresAt: now + 10000, policy: { market: 'SOL', direction: 'long', marginUsdMicros: '100', totalNotionalUsdMicros: '100', perOrderNotionalUsdMicros: '100', maxLeverageBps: 10000, slippageBps: 10, minEntryPriceUsdMicros: '1', maxEntryPriceUsdMicros: '100', expiresAt: now + 10000, minTradeIntervalMs: 0, exitsAfterExpiry: false } });
  db.db.prepare('INSERT INTO policies(thesis_id,version,document,hash,signature,created_at) VALUES (?,?,?,?,?,?)').run(thesisId, 1, doc.canonicalDocument, doc.hash, sign(null, Buffer.from(doc.message), keys.privateKey).toString('base64'), now);
  const exchange: OwnerOperationContext['exchange'] = { ...sdk.addresses, phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS, logAuthorityAddress: PHOENIX_LOG_AUTHORITY_ADDRESS, globalConfigurationAddress: PHOENIX_GLOBAL_CONFIGURATION_ADDRESS, usdcMint: sdk.mints[0].pubkey, canonicalMint: sdk.mints[1].pubkey };
  const state: OwnerOperationContext['state'] = { slot: '10', funding: null, parent: null, child: null, childAuthority: null, parentAuthority: null, usdcAtoms: '1000', receiptAtoms: '0', configuredPair: false, fundingOwnerOnly: false, fundingFlat: false, pairFlat: false, withdrawalCapacity: '1000', withdrawalFeeAtoms: '0', queuedWithdrawalAtoms: '0', withdrawalRemainingBudgetAtoms: '1000', fundingWithdrawalReady: false, childWithdrawalReady: false, parentWithdrawalReady: false };
  const context: OwnerOperationContext = { state, exchange, traderTokens: { usdcTokenAccount: await getAssociatedTokenAccountAddress(owner, exchange.usdcMint), phoenixTokenAccount: await getAssociatedTokenAccountAddress(owner, exchange.canonicalMint) } };
  let receipt: Awaited<ReturnType<OwnerOperationReader['ownerReceipt']>> = null;
  let height = 100n;
  let expirySlot = 10n;
  const reader: OwnerOperationReader = { ownerOperationContext: async () => context, ownerBlockhash: async () => ({ slot: BigInt(state.slot), blockhash: blockhash(owner), lastValidBlockHeight: 120n }), ownerSimulate: async () => '5000', ownerReceipt: async () => receipt, ownerFinalizedBlock: async () => ({ slot: expirySlot, blockHeight: height }) };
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
    Object.assign(f.context.state, { slot: '101' });
    expect((await f.service.confirm(identity)).status).toBe('EXPIRED');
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
