import { describe, expect, it } from "vitest";
import { perpetualCategory, predictionCategory, sortPerpetuals } from "./market-discovery-model";

describe("market discovery", () => {
  it("uses source asset classes and distinguishes commodities and currency pairs", () => {
    expect(perpetualCategory({ symbol: "NVDA", category: "equity" })).toBe("Equities");
    expect(perpetualCategory({ symbol: "GOLD" })).toBe("Commodities");
    expect(perpetualCategory({ symbol: "USDJPY" })).toBe("Forex");
    expect(perpetualCategory({ symbol: "SOL", category: "crypto" })).toBe("Crypto");
  });
  it("orders current quotes first without mutating or removing unavailable markets", () => {
    const markets = [{ symbol: "BTC", valid: true, receivedAt: 0 }, { symbol: "SOL", valid: true, receivedAt: 20000 }, { symbol: "XRP", valid: false, receivedAt: 20000 }, { symbol: "ETH", valid: true, receivedAt: 20000 }, { symbol: "FUTURE", valid: true, receivedAt: 40000 }];
    expect(sortPerpetuals(markets, 21000).map(market => market.symbol)).toEqual(["ETH", "SOL", "BTC", "XRP", "FUTURE"]);
    expect(markets[0]?.symbol).toBe("BTC");
  });
  it("categorizes event context while keeping unfamiliar events accessible", () => {
    expect(predictionCategory({ category: "politics", title: "Yes", eventTitle: "Will Trump create a Bitcoin reserve?" })).toBe("Politics");
    expect(predictionCategory({ title: "No change", eventTitle: "Fed decision?" })).toBe("Macro");
    expect(predictionCategory({ title: "December 31", eventTitle: "Will Satoshi move Bitcoin?" })).toBe("Crypto");
    expect(predictionCategory({ title: "Something unfamiliar" })).toBe("Other");
  });
});
