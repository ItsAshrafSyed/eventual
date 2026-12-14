import { describe, expect, it } from "vitest";
import { conditionGroupSchema, indexSchema } from "../../../packages/core/src/index.ts";
import type { PredictionMarket, PerpetualMarket } from "./market-discovery";
import { thesisTemplates } from "./thesis-templates-model";
const now = 1796734700000;
const prediction = (marketId: string, title: string, eventTitle: string): PredictionMarket => ({ marketId, title, eventTitle, status: "open", closeTime: now / 1000 + 3600, valid: true, probabilityBps: "5000", receivedAt: now, providerAt: null });
const markets = [prediction("btc1", "↓ 40,000", "What price will Bitcoin hit in 2026?"), prediction("btc2", "↓ 35,000", "What price will Bitcoin hit in 2026?"), prediction("btc3", "↓ 30,000", "What price will Bitcoin hit in 2026?"), prediction("btc-up", "↑ 100,000", "What price will Bitcoin hit in 2026?"), prediction("eth-up", "↑ 3,000", "What price will Ethereum hit in 2026?"), prediction("cut", "25 bps decrease", "Fed Decision in December?"), prediction("hike", "25 bps increase", "Fed Decision in December?")];
const assets: PerpetualMarket[] = ["BTC", "ETH", "SPY", "GOLD", "EURUSD"].map(symbol => ({ symbol, name: symbol, marketStatus: "active", maxLeverage: 20, valid: true, markPriceUsdMicros: "100000000", receivedAt: now, reason: null }));
describe("curated thesis templates", () => {
  it("creates six editable examples with valid conditions and deterministic integer indexes", () => {
    const templates = thesisTemplates(markets, assets, now);
    expect(templates).toHaveLength(6);
    for (const template of templates) {
      expect(template.unavailable).toBeNull();
      const bind = (key: string) => key || "saved-index-version";
      for (const group of [template.entry, template.exit]) expect(conditionGroupSchema.safeParse({ ...group, conditions: group.conditions.map(condition => ({ ...condition, key: bind(condition.key) })) }).success).toBe(true);
      if (template.index) expect(indexSchema.safeParse(template.index).success).toBe(true);
    }
    expect(templates.find(template => template.id === "probability-momentum")?.entry.conditions[0]).toMatchObject({ measure: "change", threshold: "500", windowMs: 14400000 });
    expect(templates.find(template => template.id === "market-confirmation")?.exit.operator).toBe("OR");
    expect(templates.find(template => template.id === "market-confirmation")?.entry.conditions.filter(c => c.kind === 'coingecko')).toHaveLength(2);
    expect(templates.find(template => template.id === "crypto-sentiment")?.entry.conditions.some(c => c.kind === 'coingecko' && c.key.includes('relative_performance'))).toBe(true);
    expect(templates.find(template => template.id === "probability-momentum")?.trim?.bps).toBe(5000);
  });
  it("does not substitute unrelated outcomes or expired markets", () => {
    const unrelated = prediction("politics", "25 bps decrease", "French Presidential Election");
    const templates = thesisTemplates([...markets.map(market => ({ ...market, closeTime: now / 1000 })), unrelated], assets, now);
    expect(templates.every(template => template.unavailable !== null)).toBe(true);
    expect(templates.every(template => template.signals.length === 0)).toBe(true);
  });
  it("keeps active stale predictions editable without inventing quotes and requires fresh price references", () => {
    const templates = thesisTemplates(markets.map(market => ({ ...market, valid: false, probabilityBps: null })), assets.map(asset => ({ ...asset, receivedAt: now - 10001 })), now);
    expect(templates.find(template => template.id === "fed-decision")?.unavailable).toBeNull();
    expect(templates.find(template => template.id === "macro-risk")?.unavailable).toContain("fresh");
    expect(templates.find(template => template.id === "btc-downside")?.signals.every(signal => signal.probabilityBps === null)).toBe(true);
  });
  it("does not select unavailable perpetual assets", () => {
    expect(thesisTemplates(markets, [], now).every(template => template.unavailable?.includes("eligible Phoenix"))).toBe(true);
  });
});

it('keeps curated annual baskets separate from similarly named weekly events', () => {
  const weekly = prediction('weekly', '↓ 46,000', 'What price will Bitcoin hit December 7-13?');
  const templates = thesisTemplates([weekly, ...markets], assets, now);
  expect(templates.find(t => t.id === 'btc-downside')?.signals.map(m => m.marketId)).toEqual(['btc1', 'btc2', 'btc3']);
  expect(templates.find(t => t.id === 'probability-momentum')?.signals[0]?.marketId).toBe('btc1');
});
