import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hash } from './security.ts';
import { z } from 'zod';
import { accountReservationSchema, allConditions, freshnessMs, indexSchema, isFresh, observationSchema, stateSchema, thesisSchema, transition } from '../../../packages/core/src/index.ts';
import type { AccountReservation, Authorization, IndexDefinition, Observation, ThesisDefinition } from '../../../packages/core/src/index.ts';

const thesisRow = z.object({ id: z.string(), owner: z.string(), definition: z.string(), state: stateSchema, actual_position_lots: z.string(), entry_filled: z.number(), created_at: z.number(), updated_at: z.number() });
const indexRow = z.object({ id: z.string(), version: z.number(), owner: z.string(), definition: z.string(), created_at: z.number() });
const observationRow = z.object({ id: z.number(), key: z.string(), source: z.enum(['phoenix', 'jupiter', 'index', 'coingecko']), value: z.string(), provider_at: z.number().nullable(), received_at: z.number(), valid: z.number(), reason: z.string().nullable() });
function decodeObservation(raw: unknown) {
  const row = observationRow.parse(raw);
  return { id: row.id, observation: observationSchema.parse({ key: row.key, source: row.source, value: row.value, providerAt: row.provider_at, receivedAt: row.received_at, valid: row.valid === 1, ...(row.reason ? { reason: row.reason } : {}) }) };
}
export const storedThesisSchema = z.object({ id: z.string(), owner: z.string(), definition: thesisSchema, state: stateSchema, actualPositionLots: z.string(), entryFilled: z.boolean(), createdAt: z.number(), updatedAt: z.number(), nativePosition: z.object({slot:z.string(),receivedAt:z.number()}).nullable().optional() });
export type StoredThesis = z.infer<typeof storedThesisSchema>;
export type StoredIndex = { id: string; version: number; versionId: string; owner: string; definition: IndexDefinition; createdAt: number };

export class Store {
  private transactionDepth = 0;
  readonly db: DatabaseSync;
  readonly mode: 'live' | 'simulation';
  constructor({ path, mode = 'live' }: { path: string; mode?: 'live' | 'simulation' }) {
    if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    if (path !== ':memory:') chmodSync(path, 0o600);
    this.mode = mode;
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.db.exec('CREATE TABLE IF NOT EXISTS runtime_identity (mode TEXT PRIMARY KEY)');
    const identity = z.object({ mode: z.enum(['live', 'simulation']) }).optional().parse(this.db.prepare('SELECT mode FROM runtime_identity LIMIT 1').get());
    if (identity && identity.mode !== mode) { this.db.close(); throw new Error('Database mode mismatch'); }
    this.db.prepare('INSERT OR IGNORE INTO runtime_identity(mode) VALUES (?)').run(mode);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
      for (const [version, file] of [[1, '001-initial.sql'], [2, '002-challenge-origin.sql'], [3, '003-phoenix-markets.sql'], [4, '004-rule-evaluations.sql'], [5, '005-attempt-evidence.sql'], [6, '006-paired-accounts.sql'], [7, '007-owner-operations.sql'], [8, '008-execution.sql'], [9, '009-owner-emergency-revocation.sql'], [10, '010-native-position-check.sql'], [11, '011-isolated-child-accounts.sql'], [12, '012-attempt-expiry.sql']] satisfies [number, string][]) {
        if (this.db.prepare('SELECT version FROM schema_migrations WHERE version=?').get(version)) continue;
        this.db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
        this.db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES (?,?)').run(version, Date.now());
      }
      if (this.db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Migration violates foreign keys');
      this.db.exec('PRAGMA defer_foreign_keys = OFF; COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); this.db.close(); throw error; }
  }
  getAccountReservation({ owner, thesisId }: { owner: string; thesisId: string }): AccountReservation | null {
    const raw = this.db.prepare('SELECT owner, thesis_id AS thesisId, account, parent_account AS parentAccount, funding_account AS fundingAccount, pda_index AS pdaIndex, child_index AS childIndex, delegate_public_key AS delegatePublicKey, reserved_at AS reservedAt, availability_slot AS availabilitySlot FROM accounts WHERE owner=? AND thesis_id=?').get(owner, thesisId);
    if (!raw || [raw.parentAccount, raw.fundingAccount, raw.pdaIndex, raw.childIndex, raw.reservedAt, raw.availabilitySlot].every(value => value === null)) return null;
    return accountReservationSchema.parse({ ...raw, setupStatus: 'reserved', executionEnabled: false });
  }
  matchesValidatedReservation({ account, credentialFingerprint }: { account: AccountReservation; credentialFingerprint: string }): boolean {
    const row = z.object({ ciphertext: z.string() }).optional().parse(this.db.prepare('SELECT ciphertext FROM credentials WHERE thesis_id=?').get(account.thesisId));
    return JSON.stringify(this.getAccountReservation(account)) === JSON.stringify(account) && Boolean(row && hash(row.ciphertext) === credentialFingerprint);
  }
  matchesAccountScope(document: Authorization): boolean {
    if (document.version === 1) return false;
    const mapping = this.getAccountReservation(document);
    if (!mapping) return false;
    const scope = document.nativeScope;
    return document.account === mapping.account && scope.parentAccount === mapping.parentAccount && scope.fundingAccount === mapping.fundingAccount
      && scope.pdaIndex === mapping.pdaIndex && scope.childIndex === mapping.childIndex && scope.delegatePublicKey === mapping.delegatePublicKey;
  }
  close() { this.db.close(); }
  transaction<T>(work: () => T): T {
    const nested = this.transactionDepth > 0;
    const savepoint = `nested_${this.transactionDepth}`;
    this.db.exec(nested ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE');
    this.transactionDepth++;
    try { const result = work(); this.db.exec(nested ? `RELEASE ${savepoint}` : 'COMMIT'); return result; }
    catch (error) { this.db.exec(nested ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK'); throw error; }
    finally { this.transactionDepth--; }
  }

  audit({ owner, thesisId = null, kind, detail, now = Date.now() }: { owner: string; thesisId?: string | null; kind: string; detail: unknown; now?: number }) {
    this.db.prepare('INSERT INTO audit(owner,thesis_id,kind,detail,created_at) VALUES (?,?,?,?,?)').run(owner, thesisId, kind, JSON.stringify(detail), now);
  }
  listIndexes(owner: string): StoredIndex[] {
    return this.db.prepare('SELECT * FROM indexes WHERE owner=? ORDER BY created_at DESC').all(owner).map(raw => {
      const row = indexRow.parse(raw);
      return { id: row.id, version: row.version, versionId: `${row.id}:${row.version}`, owner: row.owner, definition: indexSchema.parse(JSON.parse(row.definition)), createdAt: row.created_at };
    });
  }
  saveIndex({ owner, definition, indexId, now = Date.now() }: { owner: string; definition: IndexDefinition; indexId?: string; now?: number }): StoredIndex {
    return this.transaction(() => {
      const existing = indexId ? this.listIndexes(owner).filter(index => index.id === indexId) : [];
      if (indexId && existing.length === 0) throw new Error('Index not found');
      const id = indexId ?? randomUUID();
      const version = Math.max(0, ...existing.map(index => index.version)) + 1;
      const parsed = indexSchema.parse(definition);
      this.db.prepare('INSERT INTO indexes(id,version,owner,definition,created_at) VALUES (?,?,?,?,?)').run(id, version, owner, JSON.stringify(parsed), now);
      this.audit({ owner, kind: 'INDEX_VERSION_CREATED', detail: { id, version }, now });
      return { id, version, versionId: `${id}:${version}`, owner, definition: parsed, createdAt: now };
    });
  }
  listTheses(owner: string): StoredThesis[] {
    return this.db.prepare('SELECT t.*,a.verified_at,a.last_position_slot FROM theses t LEFT JOIN accounts a ON a.thesis_id=t.id WHERE t.owner=? ORDER BY t.created_at DESC').all(owner).map(raw => {
      const row = thesisRow.extend({verified_at:z.number().nullable(),last_position_slot:z.string().nullable()}).parse(raw);
      return { id: row.id, owner: row.owner, definition: thesisSchema.parse(JSON.parse(row.definition)), state: row.state, actualPositionLots: row.actual_position_lots, entryFilled: row.entry_filled === 1, createdAt: row.created_at, updatedAt: row.updated_at, nativePosition:row.verified_at!==null && row.last_position_slot!==null?{slot:row.last_position_slot,receivedAt:row.verified_at}:null };
    });
  }
  saveThesis({ owner, definition, now = Date.now() }: { owner: string; definition: ThesisDefinition; now?: number }): StoredThesis {
    const parsed = thesisSchema.parse(definition);
    const validIndexes = new Set(this.listIndexes(owner).map(index => index.versionId));
    for (const version of parsed.indexVersions) if (!validIndexes.has(version)) throw new Error('Index version not found');
    for (const condition of allConditions(parsed)) {
      if (condition.kind === 'index' && !parsed.indexVersions.includes(condition.key)) throw new Error('Index condition must reference a frozen index version');
    }
    const id = randomUUID();
    this.transaction(() => {
      this.db.prepare('INSERT INTO theses(id,owner,definition,state,created_at,updated_at) VALUES (?,?,?,\'DRAFT\',?,?)').run(id, owner, JSON.stringify(parsed), now, now);
      this.audit({ owner, thesisId: id, kind: 'THESIS_DRAFT_CREATED', detail: { name: parsed.name }, now });
    });
    return { id, owner, definition: parsed, state: 'DRAFT', actualPositionLots: '0', entryFilled: false, createdAt: now, updatedAt: now };
  }
  changeState({ owner, id, to, now = Date.now() }: { owner: string; id: string; to: 'PAUSED' | 'CANCELLED'; now?: number }): StoredThesis {
    return this.transaction(() => {
      const thesis = this.listTheses(owner).find(item => item.id === id);
      if (!thesis) throw new Error('Thesis not found');
      if (this.db.prepare("SELECT id FROM attempts WHERE thesis_id=? AND status IN ('PREPARED','SUBMITTED','UNCERTAIN','RECONCILING') LIMIT 1").get(id)) throw new Error('Outstanding transaction requires reconciliation');
      const state = transition({ from: thesis.state, to, actualPositionLots: thesis.actualPositionLots, entryFilled: thesis.entryFilled });
      this.db.prepare('UPDATE theses SET state=?,updated_at=? WHERE id=? AND owner=?').run(state, now, id, owner);
      this.audit({ owner, thesisId: id, kind: `THESIS_${state}`, detail: { previous: thesis.state }, now });
      return { ...thesis, state, updatedAt: now };
    });
  }
  observations(key: string, limit = 1000): Observation[] {
    return this.db.prepare('SELECT * FROM (SELECT * FROM observations WHERE key=? ORDER BY received_at DESC,id DESC LIMIT ?) ORDER BY received_at,id').all(key, Math.min(1000, Math.max(1, limit))).map(raw => decodeObservation(raw).observation);
  }
  windowHistory(input: { key: string; windowsMs: number[]; now: number }): { observations: Observation[]; coverage: 'complete' | 'limited'; reason?: string } {
    const { key, windowsMs, now } = z.object({ key: z.string().min(1).max(150), windowsMs: z.array(z.number().int().positive().safe()).min(1).max(12), now: z.number().int().nonnegative().safe() }).parse(input);
    const starts = [...new Set(windowsMs.map(window => now - window))];
    const rows = this.db.prepare('SELECT * FROM observations WHERE key=? AND received_at>? ORDER BY received_at,id LIMIT 50001').all(key, Math.min(...starts));
    if (rows.length > 50000) return { observations: [], coverage: 'limited', reason: 'History exceeds the 50,000 observation evaluation budget' };
    const baselines = starts.flatMap(start => {
      const raw = this.db.prepare('SELECT * FROM observations WHERE key=? AND received_at<=? ORDER BY received_at DESC,id DESC LIMIT 1').get(key, start);
      return raw ? [decodeObservation(raw)] : [];
    });
    const records = [...new Map([...rows.map(decodeObservation), ...baselines].map(record => [record.id, record])).values()].sort((a, b) => a.observation.receivedAt - b.observation.receivedAt || a.id - b.id);
    const retained = new Set(baselines.map(record => record.id));
    let previous: typeof records[number] | undefined;
    let previousBucket: string | undefined;
    for (const record of records) {
      const observation = record.observation;
      const bucket = `${observation.source}:${Math.floor(observation.receivedAt / (freshnessMs[observation.source] / 2))}`;
      // Bucket edges preserve gaps. Exact baselines and every invalid sample remain untouched.
      if (bucket !== previousBucket) { retained.add(record.id); if (previous) retained.add(previous.id); }
      if (!isFresh(observation, observation.receivedAt) || (observation.source === 'phoenix' ? BigInt(observation.value) <= 0n : observation.source !== 'coingecko' && BigInt(observation.value) > 10000n)) retained.add(record.id);
      previous = record; previousBucket = bucket;
    }
    if (previous) retained.add(previous.id);
    return { observations: records.filter(record => retained.has(record.id)).map(record => record.observation), coverage: 'complete' };
  }
  addObservation(observation: Observation) {
    const value = observationSchema.parse(observation);
    this.db.prepare('INSERT INTO observations(key,source,value,provider_at,received_at,valid,reason) VALUES (?,?,?,?,?,?,?)').run(value.key, value.source, value.value, value.providerAt, value.receivedAt, value.valid ? 1 : 0, value.reason ?? null);
  }
  pruneObservations(now = Date.now()): number {
    z.number().int().nonnegative().safe().parse(now);
    if (this.transactionDepth) throw new Error('Observation maintenance requires its own transaction');
    let windowMs = 86400000;
    const definitions = this.db.prepare('SELECT definition FROM theses UNION ALL SELECT json_extract(document,\'$.thesis\') AS definition FROM policies').all();
    for (const row of definitions) {
      const definition = thesisSchema.parse(JSON.parse(z.string().parse(row.definition)));
      for (const condition of allConditions(definition)) windowMs = Math.max(windowMs, condition.windowMs ?? 0);
    }
    const cutoff = now - windowMs - Math.max(...Object.values(freshnessMs));
    const keys = this.db.prepare('SELECT DISTINCT key FROM observations').all();
    const baseline = this.db.prepare('SELECT id FROM observations WHERE key=? AND received_at<? ORDER BY received_at DESC,id DESC LIMIT 1');
    const remove = this.db.prepare('DELETE FROM observations WHERE id IN (SELECT id FROM observations WHERE key=? AND received_at<? AND id<>? ORDER BY received_at,id LIMIT ?)');
    let deleted = 0;
    for (const row of keys) {
      const key = z.string().parse(row.key);
      const id = baseline.get(key, cutoff)?.id;
      if (id === undefined) continue;
      deleted += Number(remove.run(key, cutoff, id, 5000 - deleted).changes);
      if (deleted >= 5000) break;
    }
    // Reuse freed pages; a full VACUUM would need another database's worth of disk.
    this.db.exec('PRAGMA wal_checkpoint(PASSIVE)');
    return deleted;
  }
  claimRule({ thesisId, policyVersion, ruleId, now = Date.now() }: { thesisId: string; policyVersion: number; ruleId: string; now?: number }): boolean {
    return this.db.prepare('INSERT OR IGNORE INTO rule_claims(thesis_id,policy_version,rule_id,claimed_at) VALUES (?,?,?,?)').run(thesisId, policyVersion, ruleId, now).changes === 1;
  }
  recover(now = Date.now()): number {
    return this.transaction(() => {
      const pending = this.db.prepare("SELECT DISTINCT thesis_id FROM attempts WHERE status IN ('PREPARED','SUBMITTED','UNCERTAIN','RECONCILING')").all();
      for (const raw of pending) {
        const row = z.object({ thesis_id: z.string() }).parse(raw);
        this.db.prepare("UPDATE theses SET state='RECONCILING',updated_at=? WHERE id=?").run(now, row.thesis_id);
      }
      const result = this.db.prepare("UPDATE attempts SET status='RECONCILING',updated_at=? WHERE status IN ('PREPARED','SUBMITTED','UNCERTAIN')").run(now);
      return Number(result.changes);
    });
  }
  history(owner: string) {
    return this.db.prepare('SELECT id,thesis_id,kind,detail,created_at FROM audit WHERE owner=? ORDER BY id DESC LIMIT 200').all(owner).map(raw => {
      const row = z.object({ id: z.number(), thesis_id: z.string().nullable(), kind: z.string(), detail: z.string(), created_at: z.number() }).parse(raw);
      return { id: row.id, thesisId: row.thesis_id, kind: row.kind, detail: JSON.parse(row.detail) as unknown, createdAt: row.created_at };
    });
  }
}
