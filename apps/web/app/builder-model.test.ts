import { describe, expect, it } from "vitest";
import { bindTemplateIndex, conditionWindows, localIndexPreview, equalWeights, exposureMicros, groupPredictions, initialPolicyInputs, parsePolicyInputs, percentWeight, predictionIsActive, predictionIsFresh, thesisPriority, validateBuilderStep } from "./builder-model";
import { evaluateGroup } from "../../../packages/core/src/index.ts";
import type { Observation, ThesisDefinition } from "../../../packages/core/src/index.ts";

const definition: ThesisDefinition = { name: "Event confirmation", market: "HYPE", direction: "long", collateralUsdMicros: "100000000", notionalUsdMicros: "200000000", leverageBps: 20000, indexVersions: [], entry: { operator: "AND", conditions: [{ kind: "probability", key: "real-market", measure: "level", operator: "gte", threshold: "6500" }] }, exit: { operator: "OR", conditions: [{ kind: "mark", key: "HYPE", measure: "level", operator: "lte", threshold: "20000000" }] } };
describe("guided builder limits", () => {
  it('binds a newly reviewed template index in entry, add, trim and exit without replacing saved versions', () => {
    for (const action of ['entry', 'add', 'trim', 'exit']) {
      const group = { operator: 'AND' as const, conditions: [{ kind: 'index' as const, key: '', measure: 'level' as const, operator: 'gte' as const, threshold: '1000' }, { kind: 'index' as const, key: 'saved-version', measure: 'level' as const, operator: 'lte' as const, threshold: '500' }] };
      expect(bindTemplateIndex(group, 'reviewed-version').conditions.map(c => c.key), action).toEqual(['reviewed-version', 'saved-version']);
      expect(group.conditions[0]?.key).toBe('');
    }
  });
  it("uses all supplied eligible markets and rejects missing sources before review", () => {
    expect(() => validateBuilderStep(0, { name: definition.name, market: "HYPE", eligibleMarkets: ["SOL", "HYPE"], entry: definition.entry, exit: definition.exit }, 1)).not.toThrow();
    expect(() => validateBuilderStep(0, { name: "", market: "HYPE", eligibleMarkets: ["HYPE"], entry: definition.entry, exit: definition.exit }, 1)).toThrow("Name");
    expect(() => validateBuilderStep(1, { name: definition.name, market: "HYPE", eligibleMarkets: ["HYPE"], entry: { operator: "AND", conditions: [{ ...definition.entry.conditions[0]!, key: "" }] }, exit: definition.exit }, 1)).toThrow();
  });
  it("binds displayed limits to the real execution policy and enforces expiry and capacity", () => {
    const input = { ...initialPolicyInputs(), total: "250", perOrder: "200", margin: "100", leverage: "2", minimum: "10", maximum: "50", slippage: "0.25", frequency: "30", expiry: "2030-01-01T00:00" };
    expect(parsePolicyInputs(input, definition, 1)).toMatchObject({ market: "HYPE", slippageBps: 25, minTradeIntervalMs: 30000, totalNotionalUsdMicros: "250000000", perOrderNotionalUsdMicros: "200000000", marginUsdMicros: "100000000" });
    expect(() => parsePolicyInputs({ ...input, perOrder: "199" }, definition, 1)).toThrow("entry notional");
    expect(() => parsePolicyInputs({ ...input, expiry: "2000-01-01T00:00" }, definition, Date.now())).toThrow("future");
    expect(() => parsePolicyInputs({ ...input, frequency: "0.0001" }, definition, 1)).toThrow();
    expect(exposureMicros("9007199254740993", "1.13", "")).toBe("10178135157857322090000");
  });
});
describe("percentage index weights", () => {
  it("preserves fractional percentages and allocates equal weights without losing a basis point", () => {
    expect(percentWeight("33.34")).toBe(3334);
    expect(percentWeight("0.01")).toBe(1);
    expect(() => percentWeight("33.333")).toThrow();
    const markets = ["one", "two", "three"].map(marketId => ({ marketId, inverted: false, weightBps: 1 }));
    expect(equalWeights(markets).map(item => item.weightBps)).toEqual([3334, 3333, 3333]);
    expect(equalWeights(markets).reduce((total, item) => total + item.weightBps, 0)).toBe(10000);
  });
});
describe("real observation presentation", () => {
  it("expires known closed markets even before the next provider poll", () => {
    const quote = { status: "open", valid: true, probabilityBps: "6500", receivedAt: 9000, closeTime: 10 };
    expect(predictionIsFresh(quote, 9999)).toBe(true);
    expect(predictionIsActive(quote, 10000)).toBe(false);
    expect(predictionIsFresh(quote, 10000)).toBe(false);
    expect(predictionIsFresh({ ...quote, closeTime: null, receivedAt: 10001 }, 10000)).toBe(false);
    expect(predictionIsFresh({ ...quote, closeTime: null, receivedAt: 1 }, 20002)).toBe(false);
  });
  it("groups by provider event identity and never combines similarly named unknown parents", () => {
    const groups = groupPredictions([
      { marketId: "one", eventId: "event-a", eventTitle: "Election", title: "June" },
      { marketId: "two", eventId: "event-b", eventTitle: "Election", title: "November" },
      { marketId: "three", eventId: "event-a", eventTitle: "Election", title: "July" },
      { marketId: "one", eventId: "event-a", eventTitle: "Election", title: "June" },
      { marketId: "four", eventId: null, eventTitle: "Election", title: "Unknown parent" },
    ]);
    expect(groups.map(group => group.markets.map(market => market.marketId))).toEqual([["one", "three"], ["two"], ["four"]]);
  });
  it("prioritizes actual unmanaged positions above drafts and monitoring", () => {
    expect(thesisPriority({ state: "PAUSED", actualPositionLots: "-1" })).toBeLessThan(thesisPriority({ state: "ARMED", actualPositionLots: "0" }));
    expect(thesisPriority({ state: "RECONCILING", actualPositionLots: "0" })).toBeLessThan(thesisPriority({ state: "DRAFT", actualPositionLots: "0" }));
  });
});

describe("research condition windows", () => {
  it("shows exact four-hour and arbitrary supported windows without substitution", () => {
    expect(conditionWindows(14400000).find(item => item.value === 14400000)?.label).toBe("4 hours");
    expect(conditionWindows(7200000).find(item => item.value === 7200000)?.label).toBe("2 hours");
    expect(conditionWindows(420000).find(item => item.value === 420000)?.label).toBe("7 minutes");
  });
});

describe('local index preview', () => {
  it('evaluates real live levels but never invents momentum history or fresh receipts', () => {
    const now = 100000, definition = { name: 'Draft index', constituents: [{ marketId: 'a', weightBps: 6000, inverted: false }, { marketId: 'b', weightBps: 4000, inverted: true }] };
    const quotes = new Map<string, Observation>([['a', { source: 'jupiter', key: 'a', value: '6000', receivedAt: now - 1000, providerAt: null, valid: true }], ['b', { source: 'jupiter', key: 'b', value: '2000', receivedAt: now - 2000, providerAt: null, valid: true }]]);
    const observations = localIndexPreview('draft:1', definition, quotes, now);
    expect(observations).toEqual([{ source: 'index', key: 'draft:1', value: '6800', receivedAt: now - 2000, providerAt: null, valid: true }]);
    const condition = { kind: 'index' as const, key: 'draft:1', measure: 'level' as const, operator: 'gte' as const, threshold: '6500' };
    expect(evaluateGroup({ group: { operator: 'AND', conditions: [condition] }, history: new Map([['draft:1', observations]]), now }).truth).toBe('true');
    expect(evaluateGroup({ group: { operator: 'AND', conditions: [{ ...condition, measure: 'change', windowMs: 14400000 }] }, history: new Map([['draft:1', observations]]), now }).truth).toBe('unknown');
    expect(localIndexPreview('draft:1', definition, quotes, now + 20001)).toEqual([]);
    quotes.delete('b'); expect(localIndexPreview('draft:1', definition, quotes, now)).toEqual([]);
  });
});
