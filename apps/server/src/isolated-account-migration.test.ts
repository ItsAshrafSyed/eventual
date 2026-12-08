import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { Store } from './store.ts';

it.each([10, 11])('upgrades a populated v%s database without altering legacy keys, policies, financial journals or foreign keys', version => {
  const directory = mkdtempSync(join(tmpdir(), 'eventual-v10-upgrade-'));
  const path = join(directory, 'live.sqlite');
  const old = new DatabaseSync(path);
  const tables = ['theses', 'accounts', 'credentials', 'policies', 'policy_reviews', 'owner_operations', 'attempts', 'fills', 'audit', 'rule_claims'];
  let store: Store | undefined;
  try {
    old.exec('PRAGMA foreign_keys=ON');
    for (const name of readdirSync(new URL('../migrations/', import.meta.url)).filter(name => Number(name.slice(0, 3)) <= version).sort()) {
      old.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
      old.prepare('INSERT INTO schema_migrations VALUES (?,?)').run(Number(name.slice(0, 3)), 1);
    }
    old.exec("INSERT INTO theses(id,owner,definition,state,created_at,updated_at) VALUES('old','owner','{}','POSITION_OPEN',1,1)");
    old.exec("INSERT INTO accounts(thesis_id,owner,account,delegate_public_key,verified_at,parent_account,funding_account,pda_index,child_index,reserved_at,availability_slot,owner_execution_paused,last_position_slot) VALUES('old','owner','old-child','delegate',2,'old-parent','funding',1,1,1,'123',1,'124')");
    old.exec("INSERT INTO credentials VALUES('old','opaque-encrypted-credential')");
    old.exec("INSERT INTO policies VALUES('old',3,'immutable-policy-bytes','hash','owner-signature',1)");
    old.exec("INSERT INTO policy_reviews VALUES('review','old','owner','unchanged-review','review-hash','message','nonce',99,NULL)");
    old.prepare("INSERT INTO owner_operations(id,thesis_id,owner,operation,status,request,before_state,unsigned_transaction,blockhash,last_valid_block_height,fee_lamports,signed_bytes,transaction_id,created_at,updated_at) VALUES('operation','old','owner','withdraw-usdc','UNCERTAIN','{}','{}','exact-unsigned','hash','234','9200',?,'owner-tx',1,2)").run(Buffer.from([1, 2, 3]));
    old.prepare("INSERT INTO attempts(id,thesis_id,account,policy_version,rule_id,status,signed_bytes,transaction_id,created_at,updated_at) VALUES('attempt','old','old-child',3,'exit','UNCERTAIN',?,'delegate-tx',1,2)").run(Buffer.from([4, 5, 6]));
    old.exec("INSERT INTO fills VALUES('fill','attempt','delegate-tx',0,'-10','100',2)");
    old.exec("INSERT INTO audit(owner,thesis_id,kind,detail,created_at) VALUES('owner','old','UNCHANGED','{}',1)");
    old.exec("INSERT INTO rule_claims VALUES('old',3,'exit',1)");
    const before = Object.fromEntries(tables.map(table => [table, old.prepare(`SELECT * FROM ${table}`).all()]));
    old.close();
    store = new Store({ path });
    for (const table of tables) expect(store.db.prepare(`SELECT * FROM ${table}`).all(), table).toEqual(table === 'attempts' ? before[table]?.map(row => ({ ...row, blockhash_context_slot: null, expiry_evidence: null })) : before[table]);
    expect(store.db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
    expect(store.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(() => store!.db.prepare('INSERT INTO credentials VALUES(?,?)').run('missing', 'orphan')).toThrow('FOREIGN KEY');
    for (const child of [1, 2]) {
      store.db.prepare('INSERT INTO theses(id,owner,definition,state,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(`new-${child}`, 'owner', '{}', 'DRAFT', 1, 1);
      store.db.prepare('INSERT INTO accounts(thesis_id,owner,account,delegate_public_key,parent_account,funding_account,pda_index,child_index,reserved_at,availability_slot) VALUES(?,?,?,?,?,?,0,?,?,?)').run(`new-${child}`, 'owner', `child-${child}`, `new-delegate-${child}`, 'funding', 'funding', child, 1, '125');
    }
    expect(store.db.prepare('SELECT count(*) AS count FROM accounts WHERE pda_index=0').get()).toEqual({ count: 2 });
    expect(() => store!.db.prepare("UPDATE accounts SET child_index=1 WHERE thesis_id='new-2'").run()).toThrow('UNIQUE');
    expect(() => store!.db.prepare("UPDATE accounts SET parent_account='bad' WHERE thesis_id='new-2'").run()).toThrow('CHECK');
    expect(() => store!.db.prepare("UPDATE accounts SET pda_index=1,child_index=2 WHERE thesis_id='new-2'").run()).toThrow('CHECK');
  } finally {
    try { old.close(); } catch { /* The original connection closes before migration. */ }
    store?.close();
    rmSync(directory, { recursive: true });
  }
});

it('rolls back the account rebuild when pre-existing foreign-key corruption is detected', () => {
  const directory = mkdtempSync(join(tmpdir(), 'eventual-v10-corrupt-'));
  const path = join(directory, 'live.sqlite');
  const old = new DatabaseSync(path);
  try {
    for (const name of readdirSync(new URL('../migrations/', import.meta.url)).filter(name => Number(name.slice(0, 3)) <= 10).sort()) {
      old.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
      old.prepare('INSERT INTO schema_migrations VALUES (?,?)').run(Number(name.slice(0, 3)), 1);
    }
    old.exec("PRAGMA foreign_keys=OFF; INSERT INTO credentials VALUES('missing-account','unchanged-orphan')");
    old.close();
    expect(() => new Store({ path })).toThrow('Migration violates foreign keys');
    const reopened = new DatabaseSync(path);
    try {
      expect(reopened.prepare('SELECT max(version) AS version FROM schema_migrations').get()).toEqual({ version: 10 });
      expect(reopened.prepare('SELECT * FROM credentials').all()).toEqual([{ thesis_id: 'missing-account', ciphertext: 'unchanged-orphan' }]);
      expect(reopened.prepare("SELECT name FROM sqlite_master WHERE name='accounts_replacement'").all()).toEqual([]);
    } finally { reopened.close(); }
  } finally {
    try { old.close(); } catch { /* The migration reads through another connection. */ }
    rmSync(directory, { recursive: true });
  }
});
