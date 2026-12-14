import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PredictionMarket, PerpetualMarket } from "./market-discovery";
import { thesisTemplates } from "./thesis-templates-model";
import { ThesisTemplates } from "./thesis-templates";

const now = 1796734700000;
const prediction = (marketId: string, title: string, eventTitle: string, probabilityBps: string): PredictionMarket => ({ marketId, title, eventTitle, status: "open", closeTime: now / 1000 + 3600, valid: true, probabilityBps, receivedAt: now, providerAt: null });
const signals = [prediction("btc1", "↓ 40,000", "What price will Bitcoin hit in 2026?", "6501"), prediction("btc2", "↓ 35,000", "What price will Bitcoin hit in 2026?", "4500"), prediction("btc3", "↓ 30,000", "What price will Bitcoin hit in 2026?", "2000"), prediction("btc-up", "↑ 100,000", "What price will Bitcoin hit in 2026?", "5000"), prediction("eth-up", "↑ 3,000", "What price will Ethereum hit in 2026?", "7000"), prediction("cut", "25 bps decrease", "Fed Decision in December?", "5000"), prediction("hike", "25 bps increase", "Fed Decision in December?", "5000")];
const assets: PerpetualMarket[] = ["BTC", "ETH", "SPY", "GOLD", "EURUSD"].map(symbol => ({ symbol, name: symbol, marketStatus: "active", maxLeverage: 20, valid: true, markPriceUsdMicros: "100000000", receivedAt: now, reason: null }));
const render = (markets = signals, loading = false, perpetuals = assets) => renderToStaticMarkup(createElement(ThesisTemplates, { templates: thesisTemplates(markets, perpetuals, now), assets: perpetuals, now, loading, onCustomize: () => {} }));

describe("featured thesis presentation", () => {
  it("names the distinct Bitcoin basket and shows exact live weighted scores with labeled weights", () => {
    const markup = render();
    expect(markup).toContain("BTC Downside Basket");
    expect(markup).not.toContain("BTC Downside Hedge");
    expect(markup).toContain("Prediction index score");
    expect(markup.match(/<article /g)).toHaveLength(6);
    expect(markup).toContain("<strong>50<small> / 100</small></strong>");
    expect(markup).toContain("<strong>58<small> / 100</small></strong>");
    expect(markup).toContain("/ 100");
    expect(markup).toContain("50% weight");
    expect(markup).toContain("Customizable examples · not trading recommendations");
  });

  it("never substitutes a partial score when one constituent is stale or closed", () => {
    for (const changed of [{ receivedAt: now - 20001 }, { receivedAt: now + 1 }, { valid: false }, { probabilityBps: null }, { status: "closed" }]) {
      const markup = render(signals.map(signal => signal.marketId === "eth-up" ? { ...signal, ...changed } : signal));
      const cryptoCard = markup.split("Crypto Sentiment")[1]?.split("</article>")[0];
      expect(cryptoCard).toContain("Waiting for fresh signals");
      expect(cryptoCard).toContain("—");
      expect(cryptoCard).not.toContain("58<small>");
    }
  });

  it("shows neutral skeletons during initial loading and a connection message after unavailable data", () => {
    const loading = render([], true, []);
    expect(loading).toContain('aria-busy="true"');
    expect(loading).toContain("Loading featured theses");
    expect(loading).not.toContain("eligible Phoenix");
    expect(loading).not.toContain("Customize thesis");
    expect(render([], false, [])).toContain("Market data is unavailable");
  });

  it("shows prediction and price thresholds with explicit AND entry and OR exit", () => {
    const markup = render();
    const macroCard = markup.split("Macro Risk Hedge")[1]?.split("</article>")[0];
    expect(macroCard).toContain("25 bps increase");
    expect(macroCard).toContain("at least 55 %");
    expect(macroCard).toContain("GOLD price: at least 100 USD");
    expect(macroCard).toContain(">AND</span>");
    const confirmation = markup.split("Market Confirmation")[1]?.split("</article>")[0];
    expect(confirmation).toContain("Trading volume change · 24h: at least 10 %");
    expect(confirmation).toContain("Historical price volatility · 24h: at most 3 %");
    expect(confirmation).toContain(">OR</span>");
    expect(confirmation).toContain("ETH price: at most 99 USD");
  });

  it("does not invent a zero price while a composite reference quote is missing", () => {
    const markup = render(signals, false, assets.map(asset => ({ ...asset, receivedAt: now - 10001 })));
    expect(markup).toContain("GOLD price: waiting for a fresh reference price");
    expect(markup).not.toContain("price: at least 0 USD");
  });
});
