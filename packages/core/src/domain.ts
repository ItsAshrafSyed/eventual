import { z } from 'zod';
import { base58 } from '@scure/base';
import { coingeckoFreshnessMs, parseCoinGeckoSignal } from './coingecko.ts';

const integer = z.string().regex(/^-?(0|[1-9]\d*)$/).max(40);
const unsigned = z.string().regex(/^(0|[1-9]\d*)$/).max(40);
const positive = unsigned.refine((value) => value !== '0', 'Must be positive');
const timestamp = z.number().int().nonnegative().safe();
const id = z.string().trim().min(1).max(150);

export const observationSchema = z.object({
  source: z.enum(['phoenix', 'jupiter', 'index', 'coingecko']),
  key: id,
  value: integer,
  providerAt: timestamp.nullable(),
  receivedAt: timestamp,
  valid: z.boolean(),
  reason: z.string().max(300).optional(),
}).strict().superRefine((observation, ctx) => {
  if (ctx.issues.length > 0) return;
  if (observation.source !== 'coingecko' && !unsigned.safeParse(observation.value).success) ctx.addIssue({ code: 'custom', message: 'Negative values are only valid for CoinGecko derived signals' });
  const metric = observation.source === 'coingecko' ? parseCoinGeckoSignal(observation.key)?.metric : null;
  if ((metric === 'liquidity' || metric === 'volatility') && BigInt(observation.value) < 0n) ctx.addIssue({ code: 'custom', message: 'Liquidity and volatility cannot be negative' });
  if (observation.source === 'coingecko' && (!parseCoinGeckoSignal(observation.key) || observation.valid && observation.providerAt === null && parseCoinGeckoSignal(observation.key)?.metric !== 'liquidity')) ctx.addIssue({ code: 'custom', message: 'CoinGecko observations require a canonical signal key and provider timestamp' });
});
export type Observation = z.infer<typeof observationSchema>;
export const freshnessMs = { phoenix: 10_000, jupiter: 20_000, index: 20_000, coingecko: coingeckoFreshnessMs } satisfies Record<Observation['source'], number>;
export type ValueResult = { valid: true; value: string; providerAt: number | null; receivedAt: number } | { valid: false; reason: string };
export type Truth = 'true' | 'false' | 'unknown';
export type ConditionResult = { truth: Truth; value?: string; reason?: string };

export function isFresh(observation: Observation, now: number): boolean {
  const ageLimit = freshnessMs[observation.source];
  return observation.valid && observation.receivedAt <= now && now - observation.receivedAt <= ageLimit
    && (observation.providerAt === null || (observation.providerAt <= now && now - observation.providerAt <= ageLimit));
}

const predictionQuoteSchema = z.object({
  bidMicroUsd: z.number().int().safe().min(0).max(1_000_000),
  askMicroUsd: z.number().int().safe().min(0).max(1_000_000),
  status: z.string(),
  resolved: z.boolean(),
  providerAt: timestamp.nullable(),
  receivedAt: timestamp,
  now: timestamp,
  maxSpreadBps: z.number().int().min(0).max(10_000).default(500),
}).strict();

export function normalizePrediction(input: z.input<typeof predictionQuoteSchema>): ValueResult {
  const parsed = predictionQuoteSchema.safeParse(input);
  if (!parsed.success) return { valid: false, reason: 'Invalid two-sided quote' };
  const quote = parsed.data;
  if (quote.status !== 'open' || quote.resolved) return { valid: false, reason: 'Market is closed or resolved' };
  if (quote.bidMicroUsd > quote.askMicroUsd) return { valid: false, reason: 'Crossed quote' };
  if (BigInt(quote.askMicroUsd) - BigInt(quote.bidMicroUsd) > BigInt(quote.maxSpreadBps) * 100n) {
    return { valid: false, reason: 'Spread exceeds limit' };
  }
  const value = ((BigInt(quote.bidMicroUsd) + BigInt(quote.askMicroUsd)) / 200n).toString();
  const observation: Observation = { source: 'jupiter', key: 'quote', value, providerAt: quote.providerAt, receivedAt: quote.receivedAt, valid: true };
  if (!isFresh(observation, quote.now)) return { valid: false, reason: 'Stale quote or future timestamp' };
  return { valid: true, value, providerAt: quote.providerAt, receivedAt: quote.receivedAt };
}

export const indexSchema = z.object({
  name: z.string().trim().min(1).max(80),
  constituents: z.array(z.object({ marketId: id, weightBps: z.number().int().positive().max(10_000), inverted: z.boolean() }).strict()).min(2).max(4),
}).strict().superRefine((index, ctx) => {
  if (new Set(index.constituents.map((item) => item.marketId)).size !== index.constituents.length) {
    ctx.addIssue({ code: 'custom', message: 'Markets must be unique', path: ['constituents'] });
  }
  if (index.constituents.reduce((sum, item) => sum + item.weightBps, 0) !== 10_000) {
    ctx.addIssue({ code: 'custom', message: 'Weights must total exactly 10,000 bps', path: ['constituents'] });
  }
});
export type IndexDefinition = z.infer<typeof indexSchema>;

export function computeIndex({ definition, observations, now }: { definition: IndexDefinition; observations: ReadonlyMap<string, Observation>; now: number }): ValueResult {
  const parsed = indexSchema.safeParse(definition);
  if (!parsed.success) return { valid: false, reason: 'Invalid index definition' };
  let weighted = 0n;
  let receivedAt = now;
  let providerAt: number | null = now;
  for (const constituent of parsed.data.constituents) {
    const observation = observations.get(constituent.marketId);
    if (!observation || observation.source !== 'jupiter' || observation.key !== constituent.marketId || !isFresh(observation, now)) {
      return { valid: false, reason: `${constituent.marketId}: missing, invalid, or stale` };
    }
    const probability = BigInt(observation.value);
    if (probability < 0n || probability > 10_000n) return { valid: false, reason: `${constituent.marketId}: probability out of range` };
    weighted += (constituent.inverted ? 10_000n - probability : probability) * BigInt(constituent.weightBps);
    receivedAt = Math.min(receivedAt, observation.receivedAt);
    providerAt = providerAt === null || observation.providerAt === null ? null : Math.min(providerAt, observation.providerAt);
  }
  return { valid: true, value: (weighted / 10_000n).toString(), providerAt, receivedAt };
}

export const conditionSchema = z.object({
  kind: z.enum(['probability', 'mark', 'index', 'coingecko']),
  key: id,
  measure: z.enum(['level', 'change', 'relative_change']),
  operator: z.enum(['gte', 'lte']),
  threshold: integer,
  windowMs: z.number().int().positive().safe().optional(),
}).strict().superRefine((condition, ctx) => {
  if (ctx.issues.length > 0) return;
  if (condition.kind === 'coingecko') {
    const signal = parseCoinGeckoSignal(condition.key);
    if (!signal || condition.measure !== 'level' || condition.windowMs !== undefined) ctx.addIssue({ code: 'custom', message: 'CoinGecko conditions require a canonical signal and level comparison' });
    if (signal && (signal.metric === 'liquidity' || signal.metric === 'volatility') && BigInt(condition.threshold) < 0n) ctx.addIssue({ code: 'custom', message: 'Liquidity and volatility thresholds cannot be negative' });
    return;
  }
  if (condition.measure === 'level' && condition.windowMs !== undefined) ctx.addIssue({ code: 'custom', message: 'Level conditions have no window' });
  if (condition.measure !== 'level' && condition.windowMs === undefined) ctx.addIssue({ code: 'custom', message: 'Momentum requires a window' });
  if ((condition.kind === 'mark' && condition.measure === 'change') || (condition.kind !== 'mark' && condition.measure === 'relative_change')) {
    ctx.addIssue({ code: 'custom', message: 'Use relative change for mark prices and absolute change for probability or index' });
  }
  const value = BigInt(condition.threshold);
  if (condition.measure === 'level' && (value < 0n || (condition.kind !== 'mark' && value > 10_000n))) {
    ctx.addIssue({ code: 'custom', message: 'Level threshold is out of range' });
  }
  if (condition.kind === 'mark' && condition.measure === 'level' && value === 0n) ctx.addIssue({ code: 'custom', message: 'Price must be positive' });
});
export type Condition = z.infer<typeof conditionSchema>;
export const conditionGroupSchema = z.object({ operator: z.enum(['AND', 'OR']), conditions: z.array(conditionSchema).min(1).max(3) }).strict();
export type ConditionGroup = z.infer<typeof conditionGroupSchema>;

function floorDivide(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  return numerator < 0n && numerator % denominator !== 0n ? quotient - 1n : quotient;
}

export function evaluateCondition({ condition, history, now }: { condition: Condition; history: readonly Observation[]; now: number }): ConditionResult {
  const observations = [...history].sort((a, b) => a.receivedAt - b.receivedAt);
  const current = observations.at(-1);
  const expectedSource = condition.kind === 'mark' ? 'phoenix' : condition.kind === 'probability' ? 'jupiter' : condition.kind === 'coingecko' ? 'coingecko' : 'index';
  if (!current || current.source !== expectedSource || current.key !== condition.key || !isFresh(current, now)) {
    return { truth: 'unknown', reason: 'Missing, invalid, or stale observation' };
  }
  let value = BigInt(current.value);
  if (condition.kind !== 'mark' && condition.kind !== 'coingecko' && value > 10_000n) return { truth: 'unknown', reason: 'Value out of range' };
  if (condition.kind === 'mark' && value <= 0n) return { truth: 'unknown', reason: 'Invalid mark price' };
  if (condition.measure !== 'level') {
    if (condition.windowMs === undefined) return { truth: 'unknown', reason: 'Momentum window is missing' };
    const start = now - condition.windowMs;
    const baselineIndex = observations.findLastIndex((observation) => observation.receivedAt <= start);
    const baseline = observations[baselineIndex];
    if (!baseline || start - baseline.receivedAt > freshnessMs[expectedSource]) return { truth: 'unknown', reason: 'Insufficient historical coverage' };
    const window = observations.slice(baselineIndex);
    for (let index = 0; index < window.length; index += 1) {
      const observation = window[index];
      const previous = window[index - 1];
      if (!observation || observation.source !== expectedSource || observation.key !== condition.key || !isFresh(observation, observation.receivedAt)
        || (condition.kind !== 'mark' && BigInt(observation.value) > 10_000n)
        || (condition.kind === 'mark' && BigInt(observation.value) <= 0n)
        || (previous && observation.receivedAt - previous.receivedAt > freshnessMs[expectedSource])) {
        return { truth: 'unknown', reason: 'Historical coverage has an invalid observation or gap' };
      }
    }
    const change = value - BigInt(baseline.value);
    if (condition.measure === 'relative_change') {
      if (BigInt(baseline.value) <= 0n) return { truth: 'unknown', reason: 'Invalid historical mark price' };
      value = floorDivide(change * 10_000n, BigInt(baseline.value));
    } else value = change;
  }
  const threshold = BigInt(condition.threshold);
  return { truth: (condition.operator === 'gte' ? value >= threshold : value <= threshold) ? 'true' : 'false', value: value.toString() };
}

export function evaluateGroup({ group, history, now }: { group: ConditionGroup; history: ReadonlyMap<string, readonly Observation[]>; now: number }): { truth: Truth; conditions: ConditionResult[] } {
  if (!conditionGroupSchema.safeParse(group).success) return { truth: 'unknown', conditions: [{ truth: 'unknown', reason: 'Invalid condition group' }] };
  const conditions = group.conditions.map((condition) => evaluateCondition({ condition, history: history.get(condition.key) ?? [], now }));
  const decisive = group.operator === 'AND' ? 'false' : 'true';
  const truth = conditions.some((condition) => condition.truth === decisive) ? decisive
    : conditions.some((condition) => condition.truth === 'unknown') ? 'unknown' : group.operator === 'AND' ? 'true' : 'false';
  return { truth, conditions };
}

export const policySchema = z.object({
  market: id,
  direction: z.enum(['long', 'short']),
  totalNotionalUsdMicros: positive,
  perOrderNotionalUsdMicros: positive,
  maxLeverageBps: z.number().int().min(10_000).max(1_000_000),
  marginUsdMicros: positive,
  slippageBps: z.number().int().min(0).max(10_000),
  minEntryPriceUsdMicros: positive,
  maxEntryPriceUsdMicros: positive,
  expiresAt: timestamp,
  minTradeIntervalMs: z.number().int().nonnegative().safe(),
  exitsAfterExpiry: z.boolean(),
}).strict().superRefine((policy, ctx) => {
  if (ctx.issues.length > 0) return;
  if (BigInt(policy.perOrderNotionalUsdMicros) > BigInt(policy.totalNotionalUsdMicros)) ctx.addIssue({ code: 'custom', message: 'Per-order limit exceeds total notional' });
  if (BigInt(policy.minEntryPriceUsdMicros) > BigInt(policy.maxEntryPriceUsdMicros)) ctx.addIssue({ code: 'custom', message: 'Entry price bounds are reversed' });
});
export type ExecutionPolicy = z.infer<typeof policySchema>;

const thesisFields = z.object({
  name: z.string().trim().min(1).max(100),
  market: id,
  direction: z.enum(['long', 'short']),
  entry: conditionGroupSchema,
  exit: conditionGroupSchema,
  indexVersions: z.array(id).max(6),
  collateralUsdMicros: positive,
  notionalUsdMicros: positive,
  leverageBps: z.number().int().min(10_000).max(1_000_000),
}).strict();
const validateThesis = (thesis: z.infer<typeof thesisFields>, ctx: z.RefinementCtx) => {
  if (ctx.issues.length > 0) return;
  if (new Set(thesis.indexVersions).size !== thesis.indexVersions.length) ctx.addIssue({ code: 'custom', message: 'Index versions must be unique' });
  if (BigInt(thesis.notionalUsdMicros) * 10_000n > BigInt(thesis.collateralUsdMicros) * BigInt(thesis.leverageBps)) {
    ctx.addIssue({ code: 'custom', message: 'Notional exceeds collateral times leverage' });
  }
};
export const legacyThesisSchema = thesisFields.superRefine(validateThesis);
export const thesisSchema = thesisFields.extend({
  add: z.object({ group: conditionGroupSchema, notionalUsdMicros: positive }).strict().optional(),
  trim: z.object({ group: conditionGroupSchema, bps: z.number().int().min(1).max(9999) }).strict().optional(),
}).superRefine(validateThesis);
export type ThesisDefinition = z.infer<typeof thesisSchema>;
export type RuleAction = 'entry' | 'add' | 'trim' | 'exit';
export function allConditions(thesis: ThesisDefinition): Condition[] {
  return [...thesis.entry.conditions, ...thesis.exit.conditions, ...(thesis.add?.group.conditions ?? []), ...(thesis.trim?.group.conditions ?? [])];
}
export function isIncrease(action: RuleAction): boolean { return action === 'entry' || action === 'add'; }

const solanaAddress = z.string().min(32).max(44).refine(value => { try { return base58.decode(value).length === 32; } catch { return false; } }, 'Invalid Solana address');
const pairedScope = {
  parentAccount: solanaAddress, fundingAccount: solanaAddress, pdaIndex: z.number().int().min(1).max(100),
  childIndex: z.literal(1), delegatePublicKey: solanaAddress,
};
const legacyAccountReservationSchema = z.object({
  owner: solanaAddress, thesisId: id, account: solanaAddress, ...pairedScope,
  reservedAt: timestamp, availabilitySlot: unsigned, setupStatus: z.literal('reserved'), executionEnabled: z.literal(false),
}).strict().refine(value => new Set([value.owner, value.account, value.parentAccount, value.fundingAccount, value.delegatePublicKey]).size === 5, 'Account roles must be distinct');
const isolatedScope = { parentAccount: solanaAddress, fundingAccount: solanaAddress, pdaIndex: z.literal(0), childIndex: z.number().int().min(1).max(100), delegatePublicKey: solanaAddress };
const isolatedAccountReservationSchema = z.object({ owner: solanaAddress, thesisId: id, account: solanaAddress, ...isolatedScope,
  reservedAt: timestamp, availabilitySlot: unsigned, setupStatus: z.literal('reserved'), executionEnabled: z.literal(false),
}).strict().refine(value => value.parentAccount === value.fundingAccount && new Set([value.owner, value.account, value.parentAccount, value.delegatePublicKey]).size === 4, 'Isolated child requires an owner-controlled shared parent');
export const accountReservationSchema = z.union([legacyAccountReservationSchema, isolatedAccountReservationSchema]);
export type AccountReservation = z.infer<typeof accountReservationSchema>;

const authorizationFields = {
  owner: id, account: id, thesisId: id,
  policyVersion: z.number().int().positive(), thesis: legacyThesisSchema, policy: policySchema,
  nonce: z.string().min(16).max(150), expiresAt: timestamp,
};
const nativeScopeSchema = z.object({ kind: z.literal('phoenix-thesis-pair'), ...pairedScope }).strict();
export const authorizationSchema = z.discriminatedUnion('version', [
  z.object({ version: z.literal(1), ...authorizationFields }).strict(),
  z.object({ version: z.literal(2), ...authorizationFields, owner: solanaAddress, account: solanaAddress, nativeScope: nativeScopeSchema }).strict(),
  z.object({ version: z.literal(3), ...authorizationFields, thesis: thesisSchema, owner: solanaAddress, account: solanaAddress, nativeScope: nativeScopeSchema }).strict(),
  z.object({ version: z.literal(4), ...authorizationFields, thesis: thesisSchema, owner: solanaAddress, account: solanaAddress, nativeScope: z.object({ kind: z.literal('phoenix-isolated-child'), ...isolatedScope }).strict() }).strict(),
]).superRefine((authorization, ctx) => {
  if (ctx.issues.length > 0) return;
  if (authorization.version !== 1 && authorization.version !== 4 && new Set([authorization.owner, authorization.account, authorization.nativeScope.parentAccount, authorization.nativeScope.fundingAccount, authorization.nativeScope.delegatePublicKey]).size !== 5) {
    ctx.addIssue({ code: 'custom', message: 'Account roles must be distinct' });
  }
  if (authorization.version === 4 && (authorization.nativeScope.parentAccount !== authorization.nativeScope.fundingAccount || new Set([authorization.owner, authorization.account, authorization.nativeScope.parentAccount, authorization.nativeScope.delegatePublicKey]).size !== 4)) ctx.addIssue({ code: 'custom', message: 'Isolated child requires an owner-controlled shared parent' });
  if (authorization.thesis.market !== authorization.policy.market || authorization.thesis.direction !== authorization.policy.direction) {
    ctx.addIssue({ code: 'custom', message: 'Thesis and policy market or direction differ' });
  }
  if (BigInt(authorization.thesis.notionalUsdMicros) > BigInt(authorization.policy.totalNotionalUsdMicros)
    || BigInt(authorization.thesis.collateralUsdMicros) > BigInt(authorization.policy.marginUsdMicros)
    || authorization.thesis.leverageBps > authorization.policy.maxLeverageBps) {
    ctx.addIssue({ code: 'custom', message: 'Thesis exceeds policy limits' });
  }
  if (authorization.version === 3 || authorization.version === 4) {
    const entry = BigInt(authorization.thesis.notionalUsdMicros), add = BigInt(authorization.thesis.add?.notionalUsdMicros ?? '0');
    if (entry > BigInt(authorization.policy.perOrderNotionalUsdMicros) || add > BigInt(authorization.policy.perOrderNotionalUsdMicros) || entry + add > BigInt(authorization.policy.totalNotionalUsdMicros)) ctx.addIssue({ code: 'custom', message: 'Rule notionals exceed policy limits' });
  }
  if (authorization.expiresAt > authorization.policy.expiresAt) ctx.addIssue({ code: 'custom', message: 'Authorization expiry exceeds policy expiry' });
});
export type Authorization = z.infer<typeof authorizationSchema>;

export const stateSchema = z.enum(['DRAFT', 'ARMED', 'ENTRY_PENDING', 'POSITION_OPEN', 'ADJUST_PENDING', 'EXIT_PENDING', 'COMPLETED', 'PAUSED', 'BLOCKED', 'CANCELLED', 'EXPIRED', 'RECONCILING', 'REQUIRES_ATTENTION']);
export type ThesisState = z.infer<typeof stateSchema>;
const transitions: Record<ThesisState, readonly ThesisState[]> = {
  DRAFT: ['ARMED', 'BLOCKED', 'CANCELLED', 'EXPIRED'],
  ARMED: ['REQUIRES_ATTENTION', 'ENTRY_PENDING', 'PAUSED', 'BLOCKED', 'CANCELLED', 'EXPIRED', 'RECONCILING'],
  ENTRY_PENDING: ['POSITION_OPEN', 'BLOCKED', 'RECONCILING', 'REQUIRES_ATTENTION'],
  POSITION_OPEN: ['ADJUST_PENDING', 'EXIT_PENDING', 'PAUSED', 'BLOCKED', 'RECONCILING', 'REQUIRES_ATTENTION'],
  ADJUST_PENDING: ['POSITION_OPEN', 'RECONCILING', 'REQUIRES_ATTENTION'],
  EXIT_PENDING: ['POSITION_OPEN', 'COMPLETED', 'RECONCILING', 'REQUIRES_ATTENTION'],
  PAUSED: ['ARMED', 'POSITION_OPEN', 'BLOCKED', 'CANCELLED', 'EXPIRED', 'RECONCILING', 'REQUIRES_ATTENTION'],
  BLOCKED: ['ARMED', 'POSITION_OPEN', 'PAUSED', 'CANCELLED', 'EXPIRED', 'RECONCILING', 'REQUIRES_ATTENTION'],
  RECONCILING: ['POSITION_OPEN', 'COMPLETED', 'BLOCKED', 'REQUIRES_ATTENTION'],
  REQUIRES_ATTENTION: ['RECONCILING', 'PAUSED'],
  COMPLETED: [], CANCELLED: [], EXPIRED: [],
};

export function transition({ from, to, actualPositionLots = '0', entryFilled = false, entryClaimed = false }: { from: ThesisState; to: ThesisState; actualPositionLots?: string; entryFilled?: boolean; entryClaimed?: boolean }): ThesisState {
  if (!transitions[from].includes(to)) throw new Error(`Invalid transition ${from} → ${to}`);
  const position = BigInt(integer.parse(actualPositionLots));
  if (to === 'ENTRY_PENDING' && (position !== 0n || entryFilled)) throw new Error('Entry requires a flat account with no prior entry fill');
  if ((to === 'POSITION_OPEN' || to === 'EXIT_PENDING' || to === 'ADJUST_PENDING') && (!entryFilled || position === 0n)) throw new Error('Actual entry fill and open position required');
  if ((to === 'ARMED' || to === 'CANCELLED' || to === 'EXPIRED') && (position !== 0n || entryFilled)) throw new Error('Open or previously filled thesis cannot rearm, cancel, or expire');
  if (to === 'ARMED' && entryClaimed) throw new Error('Entry already claimed; no rearming');
  if (to === 'COMPLETED' && (!entryFilled || position !== 0n)) throw new Error('Completion requires confirmed flat position after entry');
  return to;
}

export function chooseRule({ state, entry, exit, add = 'unknown', trim = 'unknown', actualPositionLots, entryFilled, entryClaimed = false, addClaimed = false, trimClaimed = false }: { state: ThesisState; entry: Truth; exit: Truth; add?: Truth; trim?: Truth; actualPositionLots: string; entryFilled: boolean; entryClaimed?: boolean; addClaimed?: boolean; trimClaimed?: boolean }): RuleAction | null {
  const position = BigInt(integer.parse(actualPositionLots));
  if (state === 'POSITION_OPEN' && entryFilled && position !== 0n) {
    if (exit === 'true') return 'exit';
    if (trim === 'true' && !trimClaimed) return 'trim';
    if (exit === 'false' && add === 'true' && !addClaimed && (trim === 'false' || trimClaimed)) return 'add';
  }
  if (state === 'ARMED' && !entryFilled && !entryClaimed && position === 0n && entry === 'true') return 'entry';
  return null;
}

export type ExecutionCheck = {
  policy: ExecutionPolicy; action: RuleAction; market: string; direction: 'long' | 'short'; now: number;
  ownerMatches: boolean; accountMatches: boolean; delegated: boolean; revoked: boolean;
  fresh: boolean; conditionsSatisfied: boolean; priceUsdMicros: string; proposedNotionalUsdMicros: string;
  actualPositionLots: string; proposedBaseLots: string; currentNotionalUsdMicros: string; availableMarginUsdMicros: string;
  lastTradeAt: number | null;
};

const executionQuantitySchema = z.object({ now: timestamp, actualPositionLots: integer, proposedBaseLots: integer });
const entryValuesSchema = z.object({
  priceUsdMicros: positive, proposedNotionalUsdMicros: positive, currentNotionalUsdMicros: unsigned,
  availableMarginUsdMicros: unsigned, lastTradeAt: timestamp.nullable(),
});

export function checkExecution(input: ExecutionCheck): { allowed: true } | { allowed: false; reason: string } {
  const parsed = policySchema.safeParse(input.policy);
  if (!parsed.success) return { allowed: false, reason: 'Invalid policy' };
  const policy = parsed.data;
  if (!input.ownerMatches || !input.accountMatches) return { allowed: false, reason: 'Owner or account identity mismatch' };
  if (!input.delegated || input.revoked) return { allowed: false, reason: 'Delegation revoked or missing' };
  if (input.market !== policy.market || input.direction !== policy.direction) return { allowed: false, reason: 'Market or direction differs from policy' };
  if (!input.fresh || !input.conditionsSatisfied) return { allowed: false, reason: 'Conditions or observations are not valid' };
  const quantities = executionQuantitySchema.safeParse(input);
  if (!quantities.success) return { allowed: false, reason: 'Invalid execution quantity or timestamp' };
  const position = BigInt(quantities.data.actualPositionLots);
  const proposed = BigInt(quantities.data.proposedBaseLots);
  if (proposed === 0n) return { allowed: false, reason: 'Order quantity is zero' };
  const expired = input.now >= policy.expiresAt;
  if (!isIncrease(input.action)) {
    if (expired && !policy.exitsAfterExpiry) return { allowed: false, reason: 'Policy expired; authorized exits do not continue' };
    const projected = position + proposed;
    if (position === 0n || (position > 0n && (proposed > 0n || projected < 0n)) || (position < 0n && (proposed < 0n || projected > 0n))) {
      return { allowed: false, reason: 'Exit must reduce the actual position without reversal' };
    }
    return { allowed: true };
  }
  if (expired) return { allowed: false, reason: 'Policy expired' };
  const side = policy.direction === 'long' ? 1n : -1n;
  if (proposed * side <= 0n || position * side < 0n || (input.action === 'entry' && position !== 0n) || (input.action === 'add' && position === 0n)) return { allowed: false, reason: 'Entry would oppose the authorized direction' };
  const values = entryValuesSchema.safeParse(input);
  if (!values.success) return { allowed: false, reason: 'Invalid entry value or timestamp' };
  const notional = BigInt(values.data.proposedNotionalUsdMicros);
  const current = BigInt(values.data.currentNotionalUsdMicros);
  const margin = BigInt(values.data.availableMarginUsdMicros);
  const authorizedMargin = margin < BigInt(policy.marginUsdMicros) ? margin : BigInt(policy.marginUsdMicros);
  const price = BigInt(values.data.priceUsdMicros);
  if (notional > BigInt(policy.perOrderNotionalUsdMicros) || current + notional > BigInt(policy.totalNotionalUsdMicros)) return { allowed: false, reason: 'Projected exposure exceeds policy notional' };
  if ((current + notional) * 10_000n > authorizedMargin * BigInt(policy.maxLeverageBps) || authorizedMargin === 0n) return { allowed: false, reason: 'Insufficient authorized margin for projected exposure' };
  if (price < BigInt(policy.minEntryPriceUsdMicros) || price > BigInt(policy.maxEntryPriceUsdMicros)) return { allowed: false, reason: 'Entry price is outside policy bounds' };
  if (input.lastTradeAt !== null && input.now - input.lastTradeAt < policy.minTradeIntervalMs) return { allowed: false, reason: 'Trade frequency limit' };
  return { allowed: true };
}
