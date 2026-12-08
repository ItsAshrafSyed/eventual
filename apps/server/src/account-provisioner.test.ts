import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { base58 } from '@scure/base';
import { createKeyPairFromPrivateKeyBytes, getAddressFromPublicKey } from '@solana/kit';
import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ThesisDefinition } from '../../../packages/core/src/index.ts';
import { AccountProvisioner } from './account-provisioner.ts';
import { PhoenixAccountReader } from './phoenix-account.ts';
import { derivePhoenixThesisAccounts } from './phoenix-thesis-accounts.ts';
import { decryptDelegate } from './security.ts';
import { Store } from './store.ts';

const now = 1800000000000;
const thesis: ThesisDefinition = {
  name: 'Reservation tests', market: 'SOL', direction: 'long', collateralUsdMicros: '100', notionalUsdMicros: '100', leverageBps: 10000, indexVersions: [],
  entry: { operator: 'AND', conditions: [{ kind: 'mark', key: 'SOL', measure: 'level', operator: 'gte', threshold: '1' }] },
  exit: { operator: 'AND', conditions: [{ kind: 'mark', key: 'SOL', measure: 'level', operator: 'lte', threshold: '1' }] },
};
const stores: Store[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
  vi.unstubAllGlobals();
});
const accountCount = (store: Store) => store.db.prepare('SELECT count(*) AS count FROM accounts').get();
const credential = (store: Store, thesisId: string) => z.object({ ciphertext: z.string() }).parse(store.db.prepare('SELECT ciphertext FROM credentials WHERE thesis_id=?').get(thesisId)).ciphertext;
function fixture({ path = ':memory:', mode = 'live' }: { path?: string; mode?: Store['mode'] } = {}) {
  const store = new Store({ path, mode }); stores.push(store);
  const owner = base58.encode(randomBytes(32));
  const draft = store.saveThesis({ owner, definition: thesis, now });
  const masterKey = randomBytes(32).toString('base64');
  const reader = new PhoenixAccountReader('https://rpc.example/');
  vi.spyOn(reader, 'findUnusedChild').mockImplementation(async (owner, excluded) => { const legacy = await reader.findUnusedNamespace(owner, excluded); return { ...await derivePhoenixThesisAccounts({ owner, pdaIndex: 0, childIndex: legacy.pdaIndex }), availabilitySlot: legacy.availabilitySlot, receivedAt: legacy.receivedAt }; });
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
    const request = z.object({ id: z.string(), params: z.tuple([z.array(z.string()), z.unknown()]) }).parse(JSON.parse(String(init?.body)));
    return Response.json({ jsonrpc: '2.0', id: request.id, result: { context: { slot: 123 }, value: request.params[0].map(() => null) } });
  });
  vi.stubGlobal('fetch', fetcher);
  const provisioner = new AccountProvisioner({ store, reader, masterKey });
  return { store, owner, draft, masterKey, reader, fetcher, provisioner, input: { owner, thesisId: draft.id, now } };
}

describe('paired reservation and encrypted server key', () => {
  it('atomically reserves a pair from synthetic finalized observations, stores only encrypted seed, and returns the same verified identity after restart', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'eventual-reserve-')); directories.push(directory);
    const path = join(directory, 'live.sqlite');
    const f = fixture({ path });
    const result = await f.provisioner.reserve(f.input);
    const derived = await derivePhoenixThesisAccounts({ owner: f.owner, pdaIndex: 0, childIndex: 1 });
    expect(result).toMatchObject({ owner: f.owner, thesisId: f.draft.id, account: derived.childAccount, parentAccount: derived.parentAccount, fundingAccount: derived.fundingAccount, childIndex: 1, pdaIndex: 0, availabilitySlot: '123', setupStatus: 'reserved', executionEnabled: false });
    expect(result.reservedAt).toBeGreaterThan(0);
    const encrypted = credential(f.store, f.draft.id);
    const seed = decryptDelegate({ encrypted, masterKey: f.masterKey, ...result });
    expect(seed.length).toBe(32);
    expect(encrypted).not.toContain(seed.toString('base64'));
    expect(await getAddressFromPublicKey((await createKeyPairFromPrivateKeyBytes(seed)).publicKey)).toBe(result.delegatePublicKey);
    expect(JSON.stringify(result)).not.toContain(encrypted);
    expect(JSON.stringify(f.store.history(f.owner))).not.toContain(seed.toString('base64'));
    expect(JSON.stringify(f.store.history(f.owner))).not.toContain(f.masterKey);
    expect(f.store.history(f.owner).filter(row => row.kind === 'ACCOUNT_RESERVED')).toHaveLength(1);
    seed.fill(0);
    f.store.close(); stores.splice(stores.indexOf(f.store), 1);
    const reopened = new Store({ path }); stores.push(reopened);
    expect(await new AccountProvisioner({ store: reopened, masterKey: f.masterKey, reader: f.reader }).reserve(f.input)).toEqual(result);
    expect(credential(reopened, f.draft.id)).toBe(encrypted);
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    expect(await new AccountProvisioner({ store: reopened, masterKey: f.masterKey, reader: f.reader }).reserve({ ...f.input, thesisId: reopened.saveThesis({ owner: f.owner, definition: thesis, now }).id })).toMatchObject({ pdaIndex: 0, childIndex: 2, fundingAccount: result.fundingAccount });
  });
  it('rejects wrong master, missing ciphertext, altered delegate or stored pair, without key rotation', async () => {
    const f = fixture();
    const result = await f.provisioner.reserve(f.input);
    const encrypted = credential(f.store, f.draft.id);
    await expect(new AccountProvisioner({ store: f.store, reader: f.reader, masterKey: randomBytes(32).toString('base64') }).reserve(f.input)).rejects.toThrow();
    f.store.db.prepare('UPDATE accounts SET delegate_public_key=? WHERE thesis_id=?').run(base58.encode(randomBytes(32)), f.draft.id);
    await expect(f.provisioner.reserve(f.input)).rejects.toThrow('delegate identity mismatch');
    f.store.db.prepare('UPDATE accounts SET delegate_public_key=?, parent_account=?, funding_account=? WHERE thesis_id=?').run(result.delegatePublicKey, result.delegatePublicKey, result.delegatePublicKey, f.draft.id);
    await expect(f.provisioner.reserve(f.input)).rejects.toThrow();
    f.store.db.prepare('UPDATE accounts SET parent_account=?,funding_account=? WHERE thesis_id=?').run(result.parentAccount, result.fundingAccount, f.draft.id);
    f.store.db.prepare('UPDATE credentials SET ciphertext=? WHERE thesis_id=?').run('{}', f.draft.id);
    await expect(f.provisioner.reserve(f.input)).rejects.toThrow();
    f.store.db.prepare('DELETE FROM credentials WHERE thesis_id=?').run(f.draft.id);
    await expect(f.provisioner.reserve(f.input)).rejects.toThrow();
    expect(f.store.getAccountReservation(f.input)).toEqual(result);
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    expect(accountCount(f.store)).toEqual({ count: 1 });
    expect(encrypted).not.toBe('{}');
  });
  it('rejects simulation, bad master, legacy mappings, other-owner claims and ineligible state before RPC', async () => {
    const simulated = fixture({ mode: 'simulation' });
    await expect(simulated.provisioner.reserve(simulated.input)).rejects.toThrow('simulation');
    expect(simulated.fetcher).not.toHaveBeenCalled();
    const f = fixture();
    for (const masterKey of ['', 'bad', randomBytes(31).toString('base64'), f.masterKey + '!']) expect(() => new AccountProvisioner({ store: f.store, reader: f.reader, masterKey })).toThrow();
    await expect(f.provisioner.reserve({ ...f.input, owner: randomBytes(32).toString('hex') })).rejects.toThrow('not eligible');
    for (const values of ["state='ARMED'", "state='DRAFT', actual_position_lots='2'", "actual_position_lots='0', entry_filled=1", "state='PAUSED', entry_filled=1", "state='EXPIRED', entry_filled=0"]) {
      f.store.db.exec(`UPDATE theses SET ${values}`);
      await expect(f.provisioner.reserve(f.input)).rejects.toThrow('not eligible');
    }
    f.store.db.exec("UPDATE theses SET state='DRAFT', entry_filled=0");
    f.store.db.prepare('INSERT INTO attempts(id,thesis_id,account,policy_version,rule_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').run('unresolved', f.draft.id, 'legacy', 1, 'entry', 'UNCERTAIN', now, now);
    await expect(f.provisioner.reserve(f.input)).rejects.toThrow('not eligible');
    f.store.db.exec("UPDATE attempts SET status='FAILED'");
    const legacyAccount = (await derivePhoenixThesisAccounts({ owner: f.owner, pdaIndex: 0, childIndex: 1 })).childAccount;
    f.store.db.prepare('INSERT INTO accounts(thesis_id,owner,account,delegate_public_key) VALUES (?,?,?,?)').run(f.draft.id, f.owner, legacyAccount, base58.encode(randomBytes(32)));
    f.store.db.prepare('INSERT INTO credentials(thesis_id,ciphertext) VALUES (?,?)').run(f.draft.id, 'legacy-encrypted');
    await expect(f.provisioner.reserve(f.input)).rejects.toThrow('Legacy');
    expect(credential(f.store, f.draft.id)).toBe('legacy-encrypted');
    expect(f.fetcher).not.toHaveBeenCalled();
    const another = f.store.saveThesis({ owner: f.owner, definition: thesis, now });
    expect(await f.provisioner.reserve({ ...f.input, thesisId: another.id })).toMatchObject({ pdaIndex: 0, childIndex: 2 });
  });
  it('rolls back mapping, credential and audit together and releases the in-flight guard', async () => {
    const f = fixture();
    f.store.db.exec("CREATE TRIGGER deny_audit BEFORE INSERT ON audit WHEN new.kind='ACCOUNT_RESERVED' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END");
    await expect(f.provisioner.reserve(f.input)).rejects.toThrow();
    expect(accountCount(f.store)).toEqual({ count: 0 });
    expect(f.store.db.prepare('SELECT * FROM credentials').all()).toEqual([]);
    expect(f.store.history(f.owner).some(row => row.kind === 'ACCOUNT_RESERVED')).toBe(false);
    f.store.db.exec('DROP TRIGGER deny_audit');
    const pending = f.provisioner.reserve(f.input);
    await expect(f.provisioner.reserve(f.input)).rejects.toThrow('in progress');
    expect(await pending).toMatchObject({ pdaIndex: 0, childIndex: 1 });
    expect(accountCount(f.store)).toEqual({ count: 1 });
  });
  it('rechecks eligibility and DB uniqueness after asynchronous RPC and never auto-retries', async () => {
    const f = fixture();
    const original = f.fetcher.getMockImplementation();
    if (!original) throw new Error('synthetic fixture missing');
    f.fetcher.mockImplementationOnce(async (...args) => {
      f.store.db.exec("UPDATE theses SET state='CANCELLED'");
      return original(...args);
    });
    await expect(f.provisioner.reserve(f.input)).rejects.toThrow('not eligible');
    expect(accountCount(f.store)).toEqual({ count: 0 });
    f.store.db.exec("UPDATE theses SET state='DRAFT'");
    const another = f.store.saveThesis({ owner: f.owner, definition: thesis, now });
    const concurrent = new AccountProvisioner({ store: f.store, reader: f.reader, masterKey: f.masterKey });
    const results = await Promise.allSettled([f.provisioner.reserve(f.input), concurrent.reserve({ ...f.input, thesisId: another.id })]);
    expect(results.filter(row => row.status === 'fulfilled')).toHaveLength(1);
    expect(accountCount(f.store)).toEqual({ count: 1 });
    expect(f.store.db.prepare('SELECT * FROM credentials').all()).toHaveLength(1);
    expect(f.fetcher).toHaveBeenCalledTimes(3);
  });
});
