import { expect, it } from 'vitest';
import { freshnessMs } from '../../../packages/core/src/index.ts';
import { Store } from './store.ts';

const day = 86400000;
const now = 10 * day;
const margin = Math.max(...Object.values(freshnessMs));
const group = { operator: 'AND', conditions: [{ kind: 'probability', key: 'p', measure: 'change', operator: 'gte', threshold: '100', windowMs: 2 * day }] };
const definition = { name: 'Retained momentum', market: 'BTC', direction: 'long', collateralUsdMicros: '100', notionalUsdMicros: '100', leverageBps: 10000, indexVersions: [], entry: group, exit: group };
function add(store: Store, key: string, at: number, valid = true) {
  store.addObservation({ key, source: 'jupiter', value: '5000', providerAt: at, receivedAt: at, valid });
}

it('retains recent invalid samples, the newest pre-cutoff baseline per key and all non-observation records', () => {
  const store = new Store({ path: ':memory:' });
  try {
    const cutoff = now - day - margin;
    for (const key of ['a', 'b']) { add(store, key, cutoff - 2); add(store, key, cutoff - 1); add(store, key, cutoff, false); add(store, key, now); }
    store.audit({ owner: 'owner', kind: 'unchanged', detail: { price: '5000' }, now });
    const history = store.history('owner');
    expect(store.pruneObservations(now)).toBe(2);
    for (const key of ['a', 'b']) expect(store.observations(key).map(row => [row.receivedAt, row.valid])).toEqual([[cutoff - 1, true], [cutoff, false], [now, true]]);
    expect(store.history('owner')).toEqual(history);
    expect(store.pruneObservations(now)).toBe(0);
  } finally { store.close(); }
});

it.each(['theses', 'policies'])('protects longer momentum windows in saved %s', table => {
  const store = new Store({ path: ':memory:' });
  try {
    store.db.prepare('INSERT INTO theses(id,owner,definition,state,created_at,updated_at) VALUES (?,?,?,?,?,?)').run('t', 'owner', JSON.stringify(table === 'theses' ? definition : { ...definition, entry: { ...group, conditions: [{ ...group.conditions[0], windowMs: day }] } }), 'DRAFT', now, now);
    if (table === 'policies') store.db.prepare('INSERT INTO policies(thesis_id,version,document,hash,created_at) VALUES (?,?,?,?,?)').run('t', 1, JSON.stringify({ thesis: definition }), 'hash', now);
    const cutoff = now - 2 * day - margin;
    for (const at of [cutoff - 2, cutoff - 1, cutoff, now - day - margin - 1, now]) add(store, 'p', at);
    expect(store.pruneObservations(now)).toBe(1);
    expect(store.observations('p').map(row => row.receivedAt)).toEqual([cutoff - 1, cutoff, now - day - margin - 1, now]);
    expect(store.db.prepare(`SELECT count(*) AS count FROM ${table}`).get()?.count).toBe(1);
  } finally { store.close(); }
});

it('bounds each pass and drains the backlog without removing the last stale sample', () => {
  const store = new Store({ path: ':memory:' });
  try {
    store.transaction(() => { for (let i = 0; i < 6002; i++) add(store, 'p', i); });
    expect(store.pruneObservations(now)).toBe(5000);
    expect(store.pruneObservations(now)).toBe(1001);
    expect(store.observations('p').map(row => row.receivedAt)).toEqual([6001]);
    expect(() => store.transaction(() => store.pruneObservations(now))).toThrow('own transaction');
  } finally { store.close(); }
});
