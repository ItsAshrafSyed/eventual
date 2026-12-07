import { describe, expect, it } from "vitest";
import { equalWeights, exposureMicros, groupPredictions, initialPolicyInputs, parsePolicyInputs, percentWeight, predictionIsActive, predictionIsFresh, thesisPriority, validateBuilderStep } from "./builder-model";
import type { ThesisDefinition } from "../../../packages/core/src/index.ts";

const definition: ThesisDefinition = { name: "Event confirmation", market: "HYPE", direction: "long", collateralUsdMicros: "100000000", notionalUsdMicros: "200000000", leverageBps: 20000, indexVersions: [], entry: { operator: "AND", conditions: [{ kind: "probability", key: "real-market", measure: "level", operator: "gte", threshold: "6500" }] }, exit: { operator: "OR", conditions: [{ kind: "mark", key: "HYPE", measure: "level", operator: "lte", threshold: "20000000" }] } };
describe("guided builder limits", () => {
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
      { marketId: "four", eventId: null, eventTitle: "Election", title: "Unknown parent" },
    ]);
    expect(groups.map(group => group.markets.map(market => market.marketId))).toEqual([["one", "three"], ["two"], ["four"]]);
  });
  it("prioritizes actual unmanaged positions above drafts and monitoring", () => {
    expect(thesisPriority({ state: "PAUSED", actualPositionLots: "-1" })).toBeLessThan(thesisPriority({ state: "ARMED", actualPositionLots: "0" }));
    expect(thesisPriority({ state: "RECONCILING", actualPositionLots: "0" })).toBeLessThan(thesisPriority({ state: "DRAFT", actualPositionLots: "0" }));
  });
});
