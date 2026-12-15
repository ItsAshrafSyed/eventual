import { computeIndex, coingeckoConditionFormat, coingeckoSignalLabel, conditionGroupSchema, policySchema, thesisSchema } from "../../../packages/core/src/index.ts";
import type { Condition, ConditionGroup, ExecutionPolicy, IndexDefinition, Observation, ThesisDefinition } from "../../../packages/core/src/index.ts";
import { leverageBps, thresholdInput, thresholdValue, usdMicros } from "./inputs";

export const builderSteps = ["Position", "Conditions", "Limits", "Review"] as const;
export type BuilderStep = 0 | 1 | 2 | 3;
export function bindTemplateIndex(group: ConditionGroup, versionId: string): ConditionGroup {
  return { ...group, conditions: group.conditions.map(condition => condition.kind === 'index' && !condition.key ? { ...condition, key: versionId } : condition) };
}
export function conditionWindows(current?: number): { value: number; label: string }[] {
  return [...new Set([60_000, 300_000, 900_000, 1_800_000, 3_600_000, 14_400_000, 86_400_000, ...(current ? [current] : [])])].sort((a, b) => a - b).map(value => ({ value, label: value >= 3_600_000 && value % 3_600_000 === 0 ? `${value / 3_600_000} hour${value === 3_600_000 ? '' : 's'}` : `${value / 60_000} minute${value === 60_000 ? '' : 's'}` }));
}
export function localIndexPreview(key: string, definition: IndexDefinition, observations: ReadonlyMap<string, Observation>, now: number): Observation[] {
  const score = computeIndex({ definition, observations, now });
  return score.valid ? [{ source: 'index', key, value: score.value, receivedAt: score.receivedAt, providerAt: score.providerAt, valid: true }] : [];
}
export type PolicyInputs = {
  total: string; perOrder: string; leverage: string; margin: string; slippage: string;
  minimum: string; maximum: string; expiry: string; frequency: string; exitsAfterExpiry: boolean;
};
export function initialPolicyInputs(): PolicyInputs {
  return { total: "", perOrder: "", leverage: "", margin: "", slippage: "0.5", minimum: "", maximum: "", expiry: new Date(Date.now() + 30 * 60000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16), frequency: "60", exitsAfterExpiry: false };
}
export function exposureMicros(collateral: string, leverage: string, explicit: string): string | null {
  try { return explicit ? usdMicros(explicit) : (BigInt(usdMicros(collateral)) * BigInt(leverageBps(leverage)) / 10000n).toString(); }
  catch { return null; }
}
export function parsePolicyInputs(input: PolicyInputs, thesis: ThesisDefinition, now: number): ExecutionPolicy {
  const slippage = thresholdValue(input.slippage, 2, false);
  if (slippage === null) throw new Error("Slippage needs at most two decimal places.");
  const policy = policySchema.parse({
    market: thesis.market, direction: thesis.direction,
    totalNotionalUsdMicros: usdMicros(input.total), perOrderNotionalUsdMicros: usdMicros(input.perOrder),
    maxLeverageBps: leverageBps(input.leverage), marginUsdMicros: usdMicros(input.margin),
    slippageBps: Number(slippage), minEntryPriceUsdMicros: usdMicros(input.minimum), maxEntryPriceUsdMicros: usdMicros(input.maximum),
    expiresAt: new Date(input.expiry).getTime(), minTradeIntervalMs: Number(input.frequency) * 1000, exitsAfterExpiry: input.exitsAfterExpiry,
  });
  if (policy.expiresAt <= now) throw new Error("Choose an expiry in the future.");
  if (BigInt(policy.perOrderNotionalUsdMicros) < BigInt(thesis.notionalUsdMicros)) throw new Error("The per-order limit must cover the entry notional.");
  if (BigInt(policy.marginUsdMicros) < BigInt(thesis.collateralUsdMicros)) throw new Error("The margin limit must cover the USDC collateral.");
  if (policy.maxLeverageBps < thesis.leverageBps) throw new Error("The maximum leverage must cover the position leverage.");
  return policy;
}
export function validateBuilderStep(step: BuilderStep, input: { name: string; market: string; eligibleMarkets: string[]; entry: ConditionGroup; exit: ConditionGroup; definition?: ThesisDefinition; policy?: PolicyInputs }, now: number) {
  if (step === 0) {
    if (!input.name.trim()) throw new Error("Name your thesis.");
    if (!input.eligibleMarkets.includes(input.market)) throw new Error("Choose an eligible perpetual market.");
  }
  if (step === 1) {
    if ([...input.entry.conditions, ...input.exit.conditions].some(condition => !condition.key)) throw new Error("Choose a source for every entry and exit condition.");
    if ([...input.entry.conditions, ...input.exit.conditions].some(condition => !condition.threshold)) throw new Error("Set a threshold for every entry and exit condition.");
    conditionGroupSchema.parse(input.entry); conditionGroupSchema.parse(input.exit);
  }
  if (step >= 2) {
    const definition = thesisSchema.parse(input.definition);
    if (!input.policy) throw new Error("Set your execution limits.");
    parsePolicyInputs(input.policy, definition, now);
  }
}
export function percentWeight(value: string): number {
  const bps = thresholdValue(value, 2, false);
  if (bps === null || BigInt(bps) > 10000n) throw new Error("Use a percentage between 0 and 100 with at most two decimal places.");
  return Number(bps);
}
export function equalWeights(constituents: IndexDefinition["constituents"]): IndexDefinition["constituents"] {
  if (constituents.length < 2 || constituents.length > 4) throw new Error("An index needs two to four markets.");
  const base = Math.floor(10000 / constituents.length), remainder = 10000 % constituents.length;
  return constituents.map((item, index) => ({ ...item, weightBps: base + (index < remainder ? 1 : 0) }));
}
export function conditionSummary(condition: Condition, label: string) {
  if (condition.kind === "coingecko") { const format = coingeckoConditionFormat(condition.key); return `${coingeckoSignalLabel(condition.key)}: ${condition.operator === "gte" ? "at least" : "at most"} ${thresholdInput(condition.threshold, format.decimals)} ${format.unit}`; }
  const dollars = condition.kind === "mark" && condition.measure === "level";
  const unit = dollars ? "USD" : condition.kind === "index" ? "points" : condition.measure === "change" ? "percentage points" : "%";
  const measure = condition.measure === "level" ? "" : `${condition.kind === "mark" ? "relative change" : "change"} over ${(condition.windowMs ?? 0) / 60000} min `;
  return `${label}: ${measure}${condition.operator === "gte" ? "at least" : "at most"} ${thresholdInput(condition.threshold, dollars ? 6 : 2)} ${unit}`;
}
export function thesisStatus(state: string): string {
  const labels: Record<string, string> = { DRAFT: "Draft", ARMED: "Monitoring", ENTRY_PENDING: "Entering", ADJUST_PENDING: "Adjusting", EXIT_PENDING: "Exiting", POSITION_OPEN: "Position open", COMPLETED: "Completed", BLOCKED: "Blocked", PAUSED: "Paused", CANCELLED: "Cancelled", EXPIRED: "Expired", RECONCILING: "Reconciling", REQUIRES_ATTENTION: "Needs attention" };
  return labels[state] ?? state.replaceAll("_", " ").toLowerCase();
}
export function thesisPriority(thesis: { state: string; actualPositionLots?: string }): number {
  if (BigInt(thesis.actualPositionLots ?? "0") !== 0n) return 0;
  if (["REQUIRES_ATTENTION", "RECONCILING", "ENTRY_PENDING", "ADJUST_PENDING", "EXIT_PENDING"].includes(thesis.state)) return 1;
  if (thesis.state === "ARMED") return 2;
  return thesis.state === "DRAFT" ? 3 : 4;
}
export function groupPredictions<T extends { marketId: string; eventId?: string | null; eventTitle?: string | null; title: string }>(markets: T[]) {
  const groups = new Map<string, { key: string; title: string; markets: T[] }>();
  for (const market of markets) {
    const key = market.eventId ? `event:${market.eventId}` : `market:${market.marketId}`;
    const group = groups.get(key) ?? { key, title: market.eventTitle || market.title, markets: [] };
    if (!group.markets.some(item => item.marketId === market.marketId)) group.markets.push(market);
    groups.set(key, group);
  }
  return [...groups.values()];
}
export function predictionIsActive(market: { status: string; closeTime?: number | null }, now: number): boolean {
  return market.status === "open" && (market.closeTime === undefined || market.closeTime === null || market.closeTime * 1000 > now);
}
export function predictionIsFresh(market: { status: string; closeTime?: number | null; valid: boolean; probabilityBps: string | null; receivedAt: number | null }, now: number): boolean {
  return predictionIsActive(market, now) && market.valid && market.probabilityBps !== null && market.receivedAt !== null && market.receivedAt <= now && now - market.receivedAt <= 20000;
}
