import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import {
  accountReservationSchema, authorizationSchema, checkExecution, chooseRule, computeIndex, conditionGroupSchema,
  conditionSchema, evaluateCondition, evaluateGroup, indexSchema, isFresh, normalizePrediction, policySchema,
  thesisSchema, transition,
} from './domain.ts';
import type { Condition, ExecutionCheck, ExecutionPolicy, Observation } from './domain.ts';

const now = 100_000;
const observation = (key: string, value: string, receivedAt = now, extra: Partial<Observation> = {}): Observation => ({
  source: 'jupiter', key, value, providerAt: null, receivedAt, valid: true, ...extra,
});
const condition: Condition = { kind: 'probability', key: 'a', measure: 'level', operator: 'gte', threshold: '6000' };
const definition = indexSchema.parse({ name: 'Conviction', constituents: [{ marketId: 'a', weightBps: 6000, inverted: false }, { marketId: 'b', weightBps: 4000, inverted: true }] });
const policy: ExecutionPolicy = {
  market: 'SOL', direction: 'long', totalNotionalUsdMicros: '200000000', perOrderNotionalUsdMicros: '100000000',
  maxLeverageBps: 20000, marginUsdMicros: '100000000', slippageBps: 50, minEntryPriceUsdMicros: '100000000',
  maxEntryPriceUsdMicros: '200000000', expiresAt: now + 1000, minTradeIntervalMs: 5000, exitsAfterExpiry: true,
};
const execution = (extra: Partial<ExecutionCheck> = {}): ExecutionCheck => ({
  policy, action: 'entry', market: 'SOL', direction: 'long', now, ownerMatches: true, accountMatches: true,
  delegated: true, revoked: false, fresh: true, conditionsSatisfied: true, priceUsdMicros: '150000000',
  proposedNotionalUsdMicros: '100000000', actualPositionLots: '0', proposedBaseLots: '10',
  currentNotionalUsdMicros: '0', availableMarginUsdMicros: '100000000', lastTradeAt: null, ...extra,
});

describe('prediction quotes and freshness', () => {
  const quote = { bidMicroUsd: 649950, askMicroUsd: 650149, status: 'open', resolved: false, providerAt: null, receivedAt: now, now };
  it('uses two-sided midpoint and floors to integer basis points', () => {
    expect(normalizePrediction(quote)).toEqual({ valid: true, value: '6500', providerAt: null, receivedAt: now });
  });
  it.each([
    { bidMicroUsd: -1 }, { askMicroUsd: 1_000_001 }, { bidMicroUsd: 650150 }, { bidMicroUsd: 500000 },
    { status: 'closed' }, { status: 'resolved' }, { resolved: true }, { receivedAt: now - 20001 },
    { providerAt: now - 20001 }, { receivedAt: now + 1 }, { providerAt: now + 1 },
  ])('rejects invalid quote %o', (invalid) => expect(normalizePrediction({ ...quote, ...invalid }).valid).toBe(false));
  it('does not relabel old provider data with a fresh receipt timestamp', () => {
    expect(isFresh(observation('a', '6500', now, { providerAt: now - 20001 }), now)).toBe(false);
    expect(isFresh(observation('SOL', '150000000', now - 10001, { source: 'phoenix' }), now)).toBe(false);
    expect(isFresh(observation('a', '6500', now - 20000), now)).toBe(true);
  });
});

describe('deterministic prediction indexes', () => {
  it('does not accept an observation for a different market under a constituent key', () => {
    expect(computeIndex({ definition, observations: new Map([['a', observation('other', '6500')], ['b', observation('b', '4500')]]), now }).valid).toBe(false);
  });
  it('weights inverted expectations using integer arithmetic', () => {
    expect(computeIndex({ definition, observations: new Map([['a', observation('a', '6501')], ['b', observation('b', '4500')]]), now })).toEqual({
      valid: true, value: '6100', providerAt: null, receivedAt: now,
    });
  });
  it('retains oldest receipt and source time without fabricating missing provider time', () => {
    expect(computeIndex({ definition, observations: new Map([
      ['a', observation('a', '6500', now - 1000, { providerAt: now - 2000 })],
      ['b', observation('b', '4500', now, { providerAt: now - 500 })],
    ]), now })).toMatchObject({ valid: true, receivedAt: now - 1000, providerAt: now - 2000 });
  });
  it.each([undefined, observation('b', '4500', now - 20001), observation('b', '4500', now, { valid: false }), observation('b', '10001')])('suspends instead of redistributing a bad constituent', (bad) => {
    const observations = new Map([['a', observation('a', '6500')]]);
    if (bad) observations.set('b', bad);
    expect(computeIndex({ definition, observations, now }).valid).toBe(false);
  });
  it('rejects duplicate markets, zero weights, and a non-exact total', () => {
    expect(indexSchema.safeParse({ ...definition, constituents: [{ marketId: 'a', weightBps: 5000, inverted: false }, { marketId: 'a', weightBps: 5000, inverted: true }] }).success).toBe(false);
    expect(indexSchema.safeParse({ ...definition, constituents: [{ marketId: 'a', weightBps: 0, inverted: false }, { marketId: 'b', weightBps: 10000, inverted: true }] }).success).toBe(false);
    expect(indexSchema.safeParse({ ...definition, constituents: definition.constituents.map((item) => ({ ...item, weightBps: 4999 })) }).success).toBe(false);
  });
});

describe('condition truth and momentum', () => {
  it.each([
    ['AND', '7000', 'unknown'], ['AND', '5000', 'false'], ['OR', '7000', 'true'], ['OR', '5000', 'unknown'],
  ] as const)('%s handles a valid %s and missing observation as %s', (operator, value, expected) => {
    const group = conditionGroupSchema.parse({ operator, conditions: [condition, { ...condition, key: 'missing' }] });
    expect(evaluateGroup({ group, history: new Map([['a', [observation('a', value)]]]), now }).truth).toBe(expected);
  });
  it('treats absolute thresholds as persistent levels rather than crossings', () => {
    expect(evaluateCondition({ condition, history: [observation('a', '7000', now - 5000), observation('a', '7000')], now }).truth).toBe('true');
  });
  it('rejects nesting and more than three conditions', () => {
    expect(conditionGroupSchema.safeParse({ operator: 'OR', conditions: [{ operator: 'AND', conditions: [condition] }] }).success).toBe(false);
    expect(conditionGroupSchema.safeParse({ operator: 'AND', conditions: Array(4).fill(condition) }).success).toBe(false);
  });
  it('needs history covering the entire window and rejects gaps or invalid intermediate data', () => {
    const momentum: Condition = { ...condition, measure: 'change', threshold: '500', windowMs: 60000 };
    const history = [40000, 55000, 70000, 85000, 100000].map((receivedAt, index) => observation('a', String(6000 + index * 200), receivedAt));
    expect(evaluateCondition({ condition: momentum, history, now })).toEqual({ truth: 'true', value: '800' });
    expect(evaluateCondition({ condition: momentum, history: history.slice(1), now }).truth).toBe('unknown');
    expect(evaluateCondition({ condition: momentum, history: history.filter((item) => item.receivedAt !== 70000), now }).truth).toBe('unknown');
    expect(evaluateCondition({ condition: momentum, history: history.map((item, index) => index === 2 ? { ...item, valid: false } : item), now }).truth).toBe('unknown');
  });
  it('uses decimal-safe relative price change and floors negative fractions explicitly', () => {
    const priceCondition: Condition = { kind: 'mark', key: 'SOL', measure: 'relative_change', operator: 'lte', threshold: '-3334', windowMs: 10000 };
    const baseline = observation('SOL', '3000000', now - 10000, { source: 'phoenix' });
    const current = observation('SOL', '2000000', now, { source: 'phoenix' });
    const history = [baseline, current];
    expect(evaluateCondition({ condition: priceCondition, history, now })).toEqual({ truth: 'true', value: '-3334' });
    expect(evaluateCondition({ condition: priceCondition, history: [{ ...baseline, value: '0' }, current], now }).truth).toBe('unknown');
  });
  it('rejects an invalid intermediate mark even with a valid baseline and current price', () => {
    const priceCondition: Condition = { kind: 'mark', key: 'SOL', measure: 'relative_change', operator: 'gte', threshold: '1000', windowMs: 20000 };
    const history = [observation('SOL', '100', now - 20000, { source: 'phoenix' }), observation('SOL', '0', now - 10000, { source: 'phoenix' }), observation('SOL', '150', now, { source: 'phoenix' })];
    expect(evaluateCondition({ condition: priceCondition, history, now }).truth).toBe('unknown');
  });
  it('does not use stale data, wrong sources, or future observations', () => {
    for (const item of [observation('a', '7000', now - 20001), observation('a', '7000', now + 1), observation('a', '7000', now, { source: 'phoenix' })]) {
      expect(evaluateCondition({ condition, history: [item], now }).truth).toBe('unknown');
    }
  });
});

describe('policy limits and lifecycle', () => {
  it('returns schema validation failures for malformed integer strings instead of throwing', () => {
    expect(conditionSchema.safeParse({ ...condition, threshold: 'oops' }).success).toBe(false);
    expect(policySchema.safeParse({ ...policy, totalNotionalUsdMicros: 'oops' }).success).toBe(false);
    expect(policySchema.safeParse({ ...policy, minEntryPriceUsdMicros: 'oops' }).success).toBe(false);
    expect(thesisSchema.safeParse({ name: 'SOL thesis', market: 'SOL', direction: 'long', entry: { operator: 'AND', conditions: [condition] }, exit: { operator: 'AND', conditions: [condition] }, indexVersions: [], collateralUsdMicros: 'oops', notionalUsdMicros: '100', leverageBps: 10000 }).success).toBe(false);
  });
  it.each([{ actualPositionLots: 'oops' }, { proposedBaseLots: 'oops' }, { proposedNotionalUsdMicros: 'oops' }, { priceUsdMicros: 'oops' }, { now: Number.NaN }, { lastTradeAt: Number.NaN }])('rejects malformed execution inputs without throwing %o', (input) => {
    expect(checkExecution(execution(input)).allowed).toBe(false);
  });
  it('approves an entry only inside all limits', () => expect(checkExecution(execution())).toEqual({ allowed: true }));
  it.each([
    { currentNotionalUsdMicros: '150000000' }, { proposedNotionalUsdMicros: '100000001' }, { availableMarginUsdMicros: '49999999' },
    { priceUsdMicros: '200000001' }, { priceUsdMicros: '99999999' }, { now: policy.expiresAt }, { revoked: true },
    { delegated: false }, { ownerMatches: false }, { accountMatches: false }, { fresh: false }, { conditionsSatisfied: false },
    { direction: 'short' }, { market: 'BTC' }, { proposedBaseLots: '-10' }, { actualPositionLots: '-10' }, { lastTradeAt: now - 1000 },
  ] satisfies Partial<ExecutionCheck>[])('blocks unsafe entry %o', (invalid) => expect(checkExecution(execution(invalid)).allowed).toBe(false));
  it('does not count collateral beyond the authorized margin toward leverage', () => {
    expect(checkExecution(execution({ policy: { ...policy, marginUsdMicros: '10000000' }, availableMarginUsdMicros: '1000000000' })).allowed).toBe(false);
  });
  it('allows authorized reduce-only exits after expiry despite entry caps, frequency and entry price bounds', () => {
    expect(checkExecution(execution({ action: 'exit', actualPositionLots: '10', proposedBaseLots: '-10', now: policy.expiresAt,
      currentNotionalUsdMicros: '1000000000', proposedNotionalUsdMicros: '1000000000', availableMarginUsdMicros: '0', lastTradeAt: now,
      priceUsdMicros: '1',
    }))).toEqual({ allowed: true });
    expect(checkExecution(execution({ action: 'exit', actualPositionLots: '10', proposedBaseLots: '-5', now: policy.expiresAt, policy: { ...policy, exitsAfterExpiry: false } })).allowed).toBe(false);
  });
  it.each([{ actualPositionLots: '10', proposedBaseLots: '-11' }, { actualPositionLots: '10', proposedBaseLots: '1' }, { actualPositionLots: '0', proposedBaseLots: '-1' }, { actualPositionLots: '-10', proposedBaseLots: '11' }, { actualPositionLots: '-10', proposedBaseLots: '-1' }])('rejects exit reversal or exposure increase %o', (position) => {
    expect(checkExecution(execution({ ...position, action: 'exit' })).allowed).toBe(false);
  });
  it('requires authority even for reduction', () => expect(checkExecution(execution({ action: 'exit', actualPositionLots: '10', proposedBaseLots: '-5', revoked: true })).allowed).toBe(false));
  it('requires actual entry fill before activating exit and confirmed flat before completing', () => {
    expect(() => transition({ from: 'ENTRY_PENDING', to: 'POSITION_OPEN', actualPositionLots: '10' })).toThrow();
    expect(transition({ from: 'ENTRY_PENDING', to: 'POSITION_OPEN', actualPositionLots: '3', entryFilled: true })).toBe('POSITION_OPEN');
    expect(() => transition({ from: 'EXIT_PENDING', to: 'COMPLETED', actualPositionLots: '1', entryFilled: true })).toThrow();
    expect(transition({ from: 'EXIT_PENDING', to: 'COMPLETED', actualPositionLots: '0', entryFilled: true })).toBe('COMPLETED');
  });
  it('cannot start entry after the account gained an external position or previously filled', () => {
    expect(() => transition({ from: 'ARMED', to: 'ENTRY_PENDING', actualPositionLots: '1' })).toThrow();
    expect(() => transition({ from: 'ARMED', to: 'ENTRY_PENDING', entryFilled: true })).toThrow();
  });
  it('never rearms after a fill or claim and never cancels an unmanaged open position', () => {
    expect(() => transition({ from: 'COMPLETED', to: 'ARMED' })).toThrow();
    expect(() => transition({ from: 'PAUSED', to: 'ARMED', entryFilled: true })).toThrow();
    expect(() => transition({ from: 'BLOCKED', to: 'ARMED', entryClaimed: true })).toThrow();
    expect(() => transition({ from: 'PAUSED', to: 'CANCELLED', actualPositionLots: '1' })).toThrow();
  });
  it('gives exits priority and cannot chase a partial entry or bypass a pending reconciliation', () => {
    expect(chooseRule({ state: 'POSITION_OPEN', entry: 'true', exit: 'true', actualPositionLots: '3', entryFilled: true })).toBe('exit');
    expect(chooseRule({ state: 'ARMED', entry: 'true', exit: 'true', actualPositionLots: '0', entryFilled: false })).toBe('entry');
    expect(chooseRule({ state: 'ARMED', entry: 'unknown', exit: 'true', actualPositionLots: '0', entryFilled: false })).toBe(null);
    expect(chooseRule({ state: 'ARMED', entry: 'true', exit: 'false', actualPositionLots: '0', entryFilled: false, entryClaimed: true })).toBe(null);
    expect(chooseRule({ state: 'RECONCILING', entry: 'true', exit: 'true', actualPositionLots: '3', entryFilled: true })).toBe(null);
  });
  it('validates signed document consistency before hashing', () => {
    const thesis = thesisSchema.parse({ name: 'SOL thesis', market: 'SOL', direction: 'long', entry: { operator: 'AND', conditions: [condition] },
      exit: { operator: 'OR', conditions: [{ ...condition, operator: 'lte', threshold: '5000' }] }, indexVersions: [], collateralUsdMicros: '100000000', notionalUsdMicros: '100000000', leverageBps: 10000 });
    const authorization = { version: 1, owner: 'owner', account: 'account', thesisId: 'thesis', policyVersion: 1, thesis, policy, nonce: 'abcdefghijklmnop', expiresAt: policy.expiresAt };
    expect(authorizationSchema.safeParse(authorization).success).toBe(true);
    expect(authorizationSchema.safeParse({ ...authorization, policy: { ...policy, market: 'BTC' } }).success).toBe(false);
    expect(authorizationSchema.safeParse({ ...authorization, expiresAt: policy.expiresAt + 1 }).success).toBe(false);
    expect(policySchema.safeParse({ ...policy, perOrderNotionalUsdMicros: '300000000' }).success).toBe(false);
    const [owner, account, parentAccount, fundingAccount, delegatePublicKey] = [1, 2, 3, 4, 5].map(value => base58.encode(new Uint8Array(32).fill(value)));
    const scope = { parentAccount, fundingAccount, delegatePublicKey, pdaIndex: 1, childIndex: 1 };
    const paired = { ...authorization, version: 2, owner, account, nativeScope: { kind: 'phoenix-thesis-pair', ...scope } };
    expect(authorizationSchema.safeParse(paired).success).toBe(true);
    expect(authorizationSchema.safeParse({ ...paired, version: 1 }).success).toBe(false);
    expect(authorizationSchema.safeParse({ ...paired, nativeScope: undefined }).success).toBe(false);
    const reservation = { owner, account, ...scope, thesisId: 'thesis', reservedAt: now, availabilitySlot: '18446744073709551615', setupStatus: 'reserved', executionEnabled: false };
    expect(accountReservationSchema.safeParse(reservation).success).toBe(true);
    expect(accountReservationSchema.safeParse({ ...reservation, setupStatus: 'initialized' }).success).toBe(false);
    expect(accountReservationSchema.safeParse({ ...reservation, delegatePublicKey: owner }).success).toBe(false);
  });
});

describe('format-3 immutable adjustment rules', () => {
  const [owner, account, parentAccount, fundingAccount, delegatePublicKey] = [1,2,3,4,5].map(value => base58.encode(new Uint8Array(32).fill(value)));
  const group = { operator: 'AND' as const, conditions: [condition] };
  const thesis = { name: 'SOL adjustment thesis', market: 'SOL', direction: 'long' as const, entry: group, exit: group, indexVersions: [], collateralUsdMicros: '100000000', notionalUsdMicros: '100000000', leverageBps: 20000 };
  const paired = { version: 2, owner, account, thesisId: 'thesis', policyVersion: 1, thesis, policy, expiresAt: policy.expiresAt, nonce: 'abcdefghijklmnop', nativeScope: { kind: 'phoenix-thesis-pair', parentAccount, fundingAccount, delegatePublicKey, pdaIndex: 1, childIndex: 1 } };
  const adjusted = { ...thesis, add: { group, notionalUsdMicros: '100000000' }, trim: { group, bps: 5000 } };
  it('parses legacy formats without new optional keys and rejects legacy adjustments', () => {
    const legacy = authorizationSchema.parse(paired);
    expect(legacy.thesis).not.toHaveProperty('add');
    expect(legacy.thesis).not.toHaveProperty('trim');
    expect(authorizationSchema.safeParse({ ...paired, thesis: adjusted }).success).toBe(false);
    const historical: Record<string, unknown> = { ...paired }; delete historical.nativeScope;
    expect(authorizationSchema.safeParse({ ...historical, version: 1, thesis: adjusted }).success).toBe(false);
    expect(authorizationSchema.safeParse({ ...paired, version: 3, thesis: adjusted }).success).toBe(true);
    expect(authorizationSchema.safeParse({ ...paired, version: 3, thesis: { ...adjusted, add: { ...adjusted.add, notionalUsdMicros: '100000001' } } }).success).toBe(false);
    expect(authorizationSchema.safeParse({ ...paired, version: 3, thesis: { ...adjusted, trim: { ...adjusted.trim, bps: 10000 } } }).success).toBe(false);
  });

  it('binds shared-parent child scopes in format 4 and enforces the same adjustment limits', () => {
    const isolated = { ...paired, version: 4, thesis: adjusted, nativeScope: { kind: 'phoenix-isolated-child', parentAccount: fundingAccount, fundingAccount, delegatePublicKey, pdaIndex: 0, childIndex: 2 } };
    expect(authorizationSchema.safeParse(isolated).success).toBe(true);
    expect(authorizationSchema.safeParse({ ...isolated, version: 3 }).success).toBe(false);
    expect(authorizationSchema.safeParse({ ...isolated, account: fundingAccount }).success).toBe(false);
    expect(authorizationSchema.safeParse({ ...isolated, nativeScope: { ...isolated.nativeScope, parentAccount } }).success).toBe(false);
    for (const childIndex of [0, 101, 1.5]) expect(authorizationSchema.safeParse({ ...isolated, nativeScope: { ...isolated.nativeScope, childIndex } }).success).toBe(false);
    expect(authorizationSchema.safeParse({ ...isolated, thesis: { ...adjusted, add: { ...adjusted.add, notionalUsdMicros: '100000001' } } }).success).toBe(false);
    const { kind: _kind, ...scope } = isolated.nativeScope; void _kind;
    expect(accountReservationSchema.safeParse({ owner, account, ...scope, thesisId: 'thesis', reservedAt: now, availabilitySlot: '1', setupStatus: 'reserved', executionEnabled: false }).success).toBe(true);
  });
  it('prioritizes exit then trim then add; only unclaimed adjustments fire', () => {
    const open = { state: 'POSITION_OPEN' as const, actualPositionLots: '100', entryFilled: true, entry: 'true' as const, add: 'true' as const, trim: 'true' as const };
    expect(chooseRule({ ...open, exit: 'true' })).toBe('exit');
    expect(chooseRule({ ...open, exit: 'false' })).toBe('trim');
    expect(chooseRule({ ...open, exit: 'false', trimClaimed: true })).toBe('add');
    expect(chooseRule({ ...open, exit: 'false', trimClaimed: true, addClaimed: true })).toBeNull();
    expect(chooseRule({ ...open, exit: 'unknown', trimClaimed: true })).toBeNull();
  });
  it('requires an open same-direction position and projected caps for an increase', () => {
    expect(checkExecution(execution({ action:'add', actualPositionLots:'10', currentNotionalUsdMicros:'100000000' })).allowed).toBe(true);
    expect(checkExecution(execution({ action:'add', actualPositionLots:'0' })).allowed).toBe(false);
    expect(checkExecution(execution({ action:'add', actualPositionLots:'10', currentNotionalUsdMicros:'100000001' })).allowed).toBe(false);
    expect(checkExecution(execution({ action:'trim', actualPositionLots:'10', proposedBaseLots:'-5' })).allowed).toBe(true);
  });
});
