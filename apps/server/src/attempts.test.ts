import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { base58 } from '@scure/base';
import { address, getCompiledTransactionMessageDecoder, getSignatureFromTransaction, getTransactionDecoder } from '@solana/kit';
import { PHOENIX_PROGRAM_ADDRESS, getPlaceMarketOrderDecoder, Side } from '@ellipsis-labs/rise';
import { z } from 'zod';
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from './store.ts';
import { selectRule } from './execution-rules.ts';
import { AttemptJournal } from './attempts.ts';
import { policyAuthorization } from './security.ts';
import { derivePhoenixThesisAccounts } from './phoenix-thesis-accounts.ts';
import type { Authorization, ThesisDefinition } from '../../../packages/core/src/index.ts';

const now = 1_800_000_000_000;
const publicAddress = z.string().transform(value => address(value));
const records = z.object({ records: z.array(z.object({ label: z.string(), signedTransactionBase64: z.string(), before: z.object({ childBaseLots: z.string().optional() }).passthrough(), instruction: z.object({ accounts: z.array(z.object({ address: publicAddress, role: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]) })), dataBase64: z.string() }) })) }).parse(JSON.parse(readFileSync(new URL('../../../probes/fixtures/phoenix-capabilities.json', import.meta.url), 'utf8'))).records;
const stores: Store[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true });
});
const thesisDefinition: ThesisDefinition = {
  name: 'Local VM recovery test', market: 'BTC', direction: 'long', collateralUsdMicros: '2000000000', notionalUsdMicros: '2000000000', leverageBps: 10000, indexVersions: [],
  entry: { operator: 'AND', conditions: [{ kind: 'mark', key: 'BTC', measure: 'level', operator: 'gte', threshold: '1' }] },
  exit: { operator: 'AND', conditions: [{ kind: 'mark', key: 'BTC', measure: 'level', operator: 'lte', threshold: '1' }] },
};

function setup(path = ':memory:', mode: Store['mode'] = 'simulation') {
  const store = new Store({ path, mode }); stores.push(store);
  // Public upstream localnet seed. This never derives or accesses a user's owner key.
  const seed = createHash('sha256').update('rise-sdk-localnet-v1-taker-0000').digest();
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
  const owner = base58.encode(createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32));
  const record = records.find(record => record.label === 'delegate-entry');
  if (!record) throw new Error('Local fixture missing');
  const child = record.instruction.accounts[4]?.address;
  const bytes = Buffer.from(record.signedTransactionBase64, 'base64');
  const compiled = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(bytes).messageBytes);
  const delegate = compiled.staticAccounts[0];
  if (!child || !delegate) throw new Error('Local fixture identity missing');
  const draft = store.saveThesis({ owner, definition: thesisDefinition, now });
  store.db.prepare('INSERT INTO accounts(thesis_id,owner,account,delegate_public_key) VALUES (?,?,?,?)').run(draft.id, owner, child, delegate);
  const document: Authorization = {
    version: 1, owner, account: child, thesisId: draft.id, policyVersion: 1, thesis: thesisDefinition, nonce: 'local-test-policy-nonce', expiresAt: now + 60000,
    policy: { market: 'BTC', direction: 'long', totalNotionalUsdMicros: '2000000000', perOrderNotionalUsdMicros: '2000000000', maxLeverageBps: 10000, marginUsdMicros: '2000000000', slippageBps: 100, minEntryPriceUsdMicros: '99000000000', maxEntryPriceUsdMicros: '101000000000', expiresAt: now + 60000, minTradeIntervalMs: 0, exitsAfterExpiry: true },
  };
  function authorize(value: Authorization) {
    const authorized = policyAuthorization(value);
    store.db.prepare('INSERT OR REPLACE INTO policies(thesis_id,version,document,hash,signature,created_at) VALUES (?,?,?,?,?,?)').run(draft.id, value.policyVersion, JSON.stringify(value), authorized.hash, sign(null, Buffer.from(authorized.message), key).toString('base64'), now);
  }
  authorize(document);
  store.db.prepare("UPDATE theses SET state='ARMED' WHERE id=?").run(draft.id);
  const journal = new AttemptJournal(store);
  function prepare(label = 'delegate-entry', at = now, expectedPosition?: string) {
    const item = records.find(record => record.label === label);
    if (!item || item.before.childBaseLots === undefined) throw new Error('Local fixture missing');
    const signedBytes = Buffer.from(item.signedTransactionBase64, 'base64');
    const message = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(signedBytes).messageBytes);
    const instruction = { programAddress: PHOENIX_PROGRAM_ADDRESS, accounts: item.instruction.accounts, data: Buffer.from(item.instruction.dataBase64, 'base64') };
    const packet = getPlaceMarketOrderDecoder().decode(instruction.data);
    return journal.prepare({ mode, thesisId: draft.id, policyVersion: 1, action: label.includes('entry') ? 'entry' : 'exit', expectedPositionLots: expectedPosition ?? item.before.childBaseLots,
      order: { instruction, signedBaseLots: (packet.side === Side.Bid ? packet.numBaseLots : -packet.numBaseLots).toString() },
      signedBytes, blockhash: message.lifetimeToken ?? '', lastValidBlockHeight: '100', observations: [], now: at });
  }
  return { store, owner, draft, journal, child, prepare, bytes, document, delegate, authorize };
}

describe('durable attempt journal with local VM transactions', () => {
  it('refuses history-only v1 authorizations in live storage before persistence', () => {
    const f = setup(':memory:', 'live');
    expect(() => f.prepare()).toThrow('Historical policy');
    expect(f.store.db.prepare('SELECT * FROM attempts').all()).toEqual([]);
    expect(f.store.db.prepare('SELECT * FROM rule_claims').all()).toEqual([]);
  });
  it('rejects v2 scope mismatch in live storage before storing an order or a claim', async () => {
    const f = setup(':memory:', 'live');
    const pair = await derivePhoenixThesisAccounts({ owner: f.owner, pdaIndex: 1 });
    f.store.db.prepare('UPDATE accounts SET account=?,parent_account=?,funding_account=?,pda_index=?,child_index=?,reserved_at=?,availability_slot=? WHERE thesis_id=?').run(pair.childAccount, pair.parentAccount, pair.fundingAccount, 1, 1, now, '123', f.draft.id);
    const valid: Authorization = { ...f.document, version: 2, account: pair.childAccount, nativeScope: { kind: 'phoenix-thesis-pair', parentAccount: pair.parentAccount, fundingAccount: pair.fundingAccount, pdaIndex: 1, childIndex: 1, delegatePublicKey: f.delegate } };
    const alternate = await derivePhoenixThesisAccounts({ owner: f.owner, pdaIndex: 2 });
    for (const modified of [
      { ...valid, account: alternate.childAccount },
      { ...valid, nativeScope: { ...valid.nativeScope, parentAccount: alternate.parentAccount } },
      { ...valid, nativeScope: { ...valid.nativeScope, fundingAccount: alternate.parentAccount } },
      { ...valid, nativeScope: { ...valid.nativeScope, pdaIndex: 2 } },
      { ...valid, nativeScope: { ...valid.nativeScope, delegatePublicKey: alternate.childAccount } },
    ]) {
      f.authorize(modified);
      expect(() => f.prepare()).toThrow('Policy native scope differs');
    }
    f.authorize(valid);
    expect(() => f.prepare()).toThrow('Order account differs from mapping');
    expect(f.store.db.prepare('SELECT * FROM attempts').all()).toEqual([]);
    expect(f.store.db.prepare('SELECT * FROM rule_claims').all()).toEqual([]);
  });
  it('atomically persists signed bytes, identity and rule claim before submission', () => {
    const f = setup();
    const result = f.prepare();
    const row = z.object({ signed_bytes: z.instanceof(Uint8Array), transaction_id: z.string(), status: z.string() }).parse(f.store.db.prepare('SELECT * FROM attempts WHERE id=?').get(result.id));
    expect(Buffer.from(row.signed_bytes)).toEqual(f.bytes);
    expect(row.transaction_id).toBe(result.transactionId);
    expect(row.status).toBe('PREPARED');
    expect(f.store.listTheses(f.owner)[0]?.state).toBe('ENTRY_PENDING');
    expect(f.store.db.prepare('SELECT * FROM rule_claims').all()).toHaveLength(1);
    expect(() => f.prepare()).toThrow();
    expect(f.store.db.prepare('SELECT * FROM attempts').all()).toHaveLength(1);
  });
  it('preserves uncertainty across reopen and refuses replacement or expiry-based resolution', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eventual-journal-')); directories.push(dir);
    const path = join(dir, 'simulation.sqlite');
    const f = setup(path);
    const attempt = f.prepare();
    f.journal.recordSubmission({ id: attempt.id, outcome: 'uncertain', now: now + 1 });
    f.store.close();
    stores.splice(stores.indexOf(f.store), 1);
    const reopened = new Store({ path, mode: 'simulation' }); stores.push(reopened);
    expect(reopened.recover(now + 999999)).toBe(1);
    expect(reopened.listTheses(f.owner)[0]?.state).toBe('RECONCILING');
    const row = z.object({ signed_bytes: z.instanceof(Uint8Array), transaction_id: z.string(), status: z.string() }).parse(reopened.db.prepare('SELECT * FROM attempts WHERE id=?').get(attempt.id));
    expect(Buffer.from(row.signed_bytes)).toEqual(f.bytes);
    expect(row.status).toBe('RECONCILING');
    expect(row.transaction_id).toBe(attempt.transactionId);
    expect(() => new AttemptJournal(reopened).recordSubmission({ id: attempt.id, outcome: 'accepted', now: now + 1000000 })).toThrow('cannot replace');
    expect(() => new Store({ path, mode: 'live' })).toThrow('mode mismatch');
  });
  it('accepts a filled entry once and leaves a smaller reduction for attention', () => {
    const f = setup();
    const entry = f.prepare();
    const receipt = { kind: 'finalized-success', transactionId: entry.transactionId, slot: '10', account: { account: f.child, slot: '10', positionLots: '100' }, fills: [{ eventIndex: 0, signedBaseLots: '100', priceTicks: '100500' }] } as const;
    const finalized = { ...receipt, fills: [...receipt.fills] };
    expect(f.journal.reconcile({ id: entry.id, mode: 'simulation', receipt: finalized, now: now + 1 })).toMatchObject({ state: 'POSITION_OPEN' });
    expect(f.journal.reconcile({ id: entry.id, mode: 'simulation', receipt: finalized, now: now + 2 })).toMatchObject({ status: 'CONFIRMED' });
    expect(f.store.db.prepare('SELECT * FROM fills').all()).toHaveLength(1);
    expect(() => f.prepare()).toThrow();
    const exit = f.prepare('delegate-reduce-only-reduction');
    expect(f.journal.reconcile({ id: exit.id, mode: 'simulation', receipt: { kind: 'finalized-success', transactionId: exit.transactionId, slot: '11', account: { account: f.child, slot: '11', positionLots: '60' }, fills: [{ eventIndex: 0, signedBaseLots: '-40', priceTicks: '99500' }] }, now: now + 3 })).toMatchObject({ state: 'REQUIRES_ATTENTION' });
    expect(f.store.listTheses(f.owner)[0]?.actualPositionLots).toBe('60');
    expect(f.store.db.prepare('SELECT * FROM rule_claims').all()).toHaveLength(2);
  });
  it('accepts an actual partial entry and permanently consumes its entry rule', () => {
    const f = setup(); const entry = f.prepare('delegate-long-entry-quote-cap');
    expect(f.journal.reconcile({ id: entry.id, mode: 'simulation', receipt: { kind: 'finalized-success', transactionId: entry.transactionId, slot: '10', account: { account: f.child, slot: '10', positionLots: '2' }, fills: [{ eventIndex: 0, signedBaseLots: '2', priceTicks: '100500' }] }, now })).toMatchObject({ state: 'POSITION_OPEN' });
    expect(f.store.listTheses(f.owner)[0]?.actualPositionLots).toBe('2');
    expect(() => f.prepare('delegate-long-entry-quote-cap')).toThrow();
    expect(f.store.db.prepare('SELECT * FROM attempts').all()).toHaveLength(1);
  });
  it('distinguishes a partially filled full exit from a confirmed complete exit', () => {
    for (const filled of [40, 100]) {
      const f = setup(); const entry = f.prepare();
      f.journal.reconcile({ id: entry.id, mode: 'simulation', receipt: { kind: 'finalized-success', transactionId: entry.transactionId, slot: '10', account: { account: f.child, slot: '10', positionLots: '100' }, fills: [{ eventIndex: 0, signedBaseLots: '100', priceTicks: '100500' }] }, now });
      const exit = f.prepare('delegate-close-capped-long', now, '100');
      expect(f.journal.reconcile({ id: exit.id, mode: 'simulation', receipt: { kind: 'finalized-success', transactionId: exit.transactionId, slot: '11', account: { account: f.child, slot: '11', positionLots: String(100 - filled) }, fills: [{ eventIndex: 0, signedBaseLots: String(-filled), priceTicks: '99500' }] }, now })).toMatchObject({ state: filled === 100 ? 'COMPLETED' : 'REQUIRES_ATTENTION' });
    }
  });
  it('continues a verified partially filled exit exactly twice, then stops for attention', () => {
    const f = setup(); const entry = f.prepare();
    f.journal.reconcile({ id: entry.id, mode:'simulation', receipt:{kind:'finalized-success',transactionId:entry.transactionId,slot:'10',account:{account:f.child,slot:'10',positionLots:'100'},fills:[{eventIndex:0,signedBaseLots:'100',priceTicks:'100500'}]}, now });
    const market = {symbol:'BTC',assetId:0,tickSize:'100',baseLotsDecimals:4};
    const steps = [{ruleId:'exit',label:'delegate-close-capped-long',before:'100',after:'60',fill:'-40'},{ruleId:'exit:2',label:'delegate-reduce-only-close',before:'60',after:'40',fill:'-20'},{ruleId:'exit:3',label:'delegate-reduce-only-reduction',before:'40',after:'30',fill:'-10'}];
    for (const [i,step] of steps.entries()) {
      const item = records.find(record=>record.label===step.label); if(!item) throw new Error('Missing transaction fixture');
      const signedBytes = Buffer.from(item.signedTransactionBase64,'base64');
      const tx = getTransactionDecoder().decode(signedBytes), message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
      const id=`continuation-${i}`, transactionId=getSignatureFromTransaction(tx), slot=(11+i).toString();
      f.store.claimRule({thesisId:f.draft.id,policyVersion:1,ruleId:step.ruleId,now});
      // Exercise reconciliation with the stored shape of a new native attempt and controlled partial receipt, not a chain proof.
      f.store.db.prepare('INSERT INTO attempts(id,thesis_id,account,policy_version,rule_id,status,signed_bytes,transaction_id,blockhash,last_valid_block_height,created_at,updated_at,action,expected_position_lots,proposed_base_lots,native_market) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,f.draft.id,f.child,1,step.ruleId,'SUBMITTED',signedBytes,transactionId,message.lifetimeToken,'100',now,now,'exit',step.before,`-${step.before}`,JSON.stringify(market));
      f.store.db.prepare("UPDATE theses SET state='EXIT_PENDING' WHERE id=?").run(f.draft.id);
      const result=f.journal.reconcile({id,mode:'simulation',receipt:{kind:'finalized-success',transactionId,slot,account:{account:f.child,slot,positionLots:step.after},fills:[{eventIndex:4,signedBaseLots:step.fill,priceTicks:'99500'}]},evidence:{...market,source:'local-native-simulation',genesisHash:null,account:f.child,transactionSlot:slot,snapshotSlot:slot,eventCount:9,fillCount:1,messageDigest:createHash('sha256').update(Buffer.from(tx.messageBytes)).digest('hex')},now});
      expect(result.state).toBe(i===2?'REQUIRES_ATTENTION':'POSITION_OPEN');
      const thesis=f.store.listTheses(f.owner)[0]; if(!thesis) throw new Error('Missing thesis');
      const continuation=selectRule(f.store,thesis,1,now);
      if(i<2) expect(continuation).toMatchObject({ action:'exit',ruleId:`exit:${i+2}`,triggerEvaluation:{latched:true} });
      else expect(continuation).toBeNull();
    }
    expect(f.store.db.prepare('SELECT count(*) AS count FROM attempts').get()).toMatchObject({count:4});
  });
  it('rejects a superseded policy before claiming its rule', () => {
    const f = setup();
    f.store.db.exec("INSERT INTO policies(thesis_id,version,document,hash,signature,created_at) SELECT thesis_id,2,document,'test-new-version',signature,created_at FROM policies");
    expect(() => f.prepare()).toThrow('superseded');
    expect(f.store.db.prepare('SELECT * FROM rule_claims').all()).toHaveLength(0);
  });
  it('rejects wrong identities, old account reads, duplicate fills and simulation mixing without clearing the attempt', () => {
    const f = setup(); const entry = f.prepare();
    const receipt = { kind: 'finalized-success', transactionId: entry.transactionId, slot: '10', account: { account: f.child, slot: '10', positionLots: '100' }, fills: [{ eventIndex: 0, signedBaseLots: '100', priceTicks: '100500' }] } as const;
    const finalized = { ...receipt, fills: [...receipt.fills] };
    expect(() => f.journal.reconcile({ id: entry.id, mode: 'live', receipt: finalized, now })).toThrow('mode mismatch');
    expect(() => f.journal.reconcile({ id: entry.id, mode: 'simulation', receipt: { ...finalized, transactionId: 'wrong' }, now })).toThrow('identity');
    expect(() => f.journal.reconcile({ id: entry.id, mode: 'simulation', receipt: { ...finalized, account: { ...receipt.account, slot: '9' } }, now })).toThrow('predates');
    expect(() => f.journal.reconcile({ id: entry.id, mode: 'simulation', receipt: { ...finalized, fills: [...receipt.fills, ...receipt.fills] }, now })).toThrow('Duplicate');
    expect(f.store.listTheses(f.owner)[0]?.state).toBe('ENTRY_PENDING');
    expect(f.store.db.prepare('SELECT * FROM fills').all()).toHaveLength(0);
  });
  it('flags external position changes and finalized failures without inventing fills', () => {
    for (const fail of [false, true]) {
      const f = setup(); const entry = f.prepare();
      const base = { transactionId: entry.transactionId, slot: '10', account: { account: f.child, slot: '10', positionLots: '-20' } };
      const receipt = fail ? { ...base, kind: 'finalized-failure' as const, error: 'IncorrectAuthority' } : { ...base, kind: 'finalized-success' as const, fills: [{ eventIndex: 0, signedBaseLots: '100', priceTicks: '100500' }] };
      expect(f.journal.reconcile({ id: entry.id, mode: 'simulation', receipt, now })).toMatchObject({ state: 'REQUIRES_ATTENTION' });
      expect(f.store.db.prepare('SELECT * FROM fills').all()).toHaveLength(fail ? 0 : 1);
      expect(f.store.listTheses(f.owner)[0]?.actualPositionLots).toBe('-20');
    }
  });
  it('rolls back a rule claim and pending state if persistence fails', () => {
    const f = setup();
    f.store.db.exec("CREATE TRIGGER fail_attempt BEFORE INSERT ON attempts BEGIN SELECT RAISE(ABORT,'test disk failure'); END;");
    expect(() => f.prepare()).toThrow('test disk failure');
    expect(f.store.db.prepare('SELECT * FROM rule_claims').all()).toHaveLength(0);
    expect(f.store.listTheses(f.owner)[0]?.state).toBe('ARMED');
    f.store.db.exec('DROP TRIGGER fail_attempt');
    expect(f.prepare().status).toBe('PREPARED');
  });
});
