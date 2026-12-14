import type { Condition, ConditionGroup, IndexDefinition } from "../../../packages/core/src/index.ts";
import { coingeckoSignalKey } from "../../../packages/core/src/index.ts";
import { predictionIsActive, predictionIsFresh } from "./builder-model";
import type { PerpetualMarket, PredictionMarket } from "./market-discovery";

export type ThesisTemplate = {
  id: string; name: string; description: string; conditionType: string;
  symbol: string; direction: "long" | "short";
  signals: PredictionMarket[]; index: IndexDefinition | null;
  entry: ConditionGroup; exit: ConditionGroup; add?: { group: ConditionGroup; notionalUsdMicros: string }; trim?: { group: ConditionGroup; bps: number }; unavailable: string | null;
};
const level = (kind: Condition["kind"], key: string, operator: Condition["operator"], threshold: string): Condition => ({ kind, key, measure: "level", operator, threshold });
const group = (conditions: Condition[], operator: ConditionGroup["operator"] = "AND"): ConditionGroup => ({ operator, conditions });

export function thesisTemplates(markets: PredictionMarket[], perpetuals: PerpetualMarket[], now: number): ThesisTemplate[] {
  const active = [...markets].filter(market => predictionIsActive(market, now)).sort((a, b) => Number(predictionIsFresh(b, now)) - Number(predictionIsFresh(a, now)) || (a.closeTime ?? Infinity) - (b.closeTime ?? Infinity) || a.marketId.localeCompare(b.marketId));
  const target = (market: PredictionMarket) => Number(market.title.replace(/[^0-9.]/g, ""));
  const bitcoin = active.filter(market => /^What price will Bitcoin hit in 2026\?$/i.test(market.eventTitle ?? "") && /^↓/.test(market.title)).sort((a, b) => target(b) - target(a));
  const bullish = [active.filter(market => /^What price will Bitcoin hit in 2026\?$/i.test(market.eventTitle ?? "") && /^↑/.test(market.title)).sort((a, b) => target(a) - target(b))[0], active.filter(market => /^What price will Ethereum hit in 2026\?$/i.test(market.eventTitle ?? "") && /^↑/.test(market.title)).sort((a, b) => target(a) - target(b))[0]].filter(market => market !== undefined);
  const cut = active.find(market => /fed decision/i.test(market.eventTitle ?? "") && /^25 bps decrease$/i.test(market.title));
  const hike = active.find(market => /fed decision/i.test(market.eventTitle ?? "") && /^25 bps increase$/i.test(market.title));
  const btc = bitcoin.slice(0, 3);
  const downIndex: IndexDefinition = { name: "Bitcoin downside", constituents: btc.map((market, index) => ({ marketId: market.marketId, weightBps: index === 0 ? 5000 : index === 1 ? 3000 : 2000, inverted: false })) };
  const cryptoIndex: IndexDefinition = { name: "Crypto sentiment", constituents: bullish.map((market, index) => ({ marketId: market.marketId, weightBps: index === 0 ? 6000 : 4000, inverted: false })) };
  const mark = (symbol: string) => {
    const market = perpetuals.find(item => item.symbol === symbol);
    return market?.valid && market.receivedAt !== null && market.receivedAt <= now && now - market.receivedAt <= 10000 ? market.markPriceUsdMicros : null;
  };
  const first = btc[0];
  const intelligence = (metric: 'volume_change' | 'volatility' | 'relative_performance', operator: 'gte' | 'lte', threshold: string): Condition => level('coingecko', coingeckoSignalKey({ metric, asset: 'coin.ethereum', window: '24h', ...(metric === 'relative_performance' ? { reference: 'coin.bitcoin' } : {}) }), operator, threshold);
  const templates: ThesisTemplate[] = [
    { id: "btc-downside", name: "BTC Downside Basket", description: "Short Bitcoin when a weighted downside index rises; exit when risk fades.", conditionType: "Weighted index", symbol: "BTC", direction: "short", signals: btc, index: downIndex, entry: group([level("index", "", "gte", "3500")]), exit: group([level("index", "", "lte", "2000")]), unavailable: btc.length < 3 ? "Three active Bitcoin downside markets are needed." : null },
    { id: "fed-decision", name: "Fed Rate Decision", description: "Express a rate-cut view through an equity perpetual using one prediction.", conditionType: "Standalone probability", symbol: "SPY", direction: "long", signals: cut ? [cut] : [], index: null, entry: group([level("probability", cut?.marketId ?? "", "gte", "6500")]), exit: group([level("probability", cut?.marketId ?? "", "lte", "4500")]), unavailable: cut ? null : "No active 25 bps Fed rate-cut market is available." },
    { id: "crypto-sentiment", name: "Crypto Sentiment", description: "Combine crypto upside odds with ETH outperforming Bitcoin.", conditionType: "Index + relative performance", symbol: "ETH", direction: "long", signals: bullish, index: cryptoIndex, entry: group([level("index", "", "gte", "6000"), intelligence("relative_performance", "gte", "100")]), exit: group([level("index", "", "lte", "4000")]), unavailable: bullish.length < 2 ? "Active Bitcoin and Ethereum upside markets are needed." : null },
    { id: "macro-risk", name: "Macro Risk Hedge", description: "Pair rising rate-hike odds with Gold holding above its reference price.", conditionType: "Probability + price · AND", symbol: "GOLD", direction: "long", signals: hike ? [hike] : [], index: null, entry: group([level("probability", hike?.marketId ?? "", "gte", "5500"), level("mark", "GOLD", "gte", mark("GOLD") ?? "")]), exit: group([level("probability", hike?.marketId ?? "", "lte", "3000")]), unavailable: !hike ? "No active 25 bps Fed rate-hike market is available." : !mark("GOLD") ? "Waiting for a fresh Gold reference price." : null },
    { id: "probability-momentum", name: "Probability Momentum", description: "Enter on a 4-hour rise in downside odds, then add and trim once as conviction changes.", conditionType: "Momentum + position management", symbol: "BTC", direction: "short", signals: first ? [first] : [], index: null, entry: group([{ ...level("probability", first?.marketId ?? "", "gte", "500"), measure: "change", windowMs: 14400000 }]), exit: group([{ ...level("probability", first?.marketId ?? "", "lte", "-300"), measure: "change", windowMs: 14400000 }]), add: { group: group([level("probability", first?.marketId ?? "", "gte", "7500")]), notionalUsdMicros: "10000000" }, trim: { group: group([level("probability", first?.marketId ?? "", "lte", "5500")]), bps: 5000 }, unavailable: first ? null : "No active Bitcoin downside market is available." },
    { id: "market-confirmation", name: "Market Confirmation", description: "Combine rate-cut odds, expanding ETH volume and controlled volatility; exit if odds or price weakens.", conditionType: "Volume + volatility · AND / OR", symbol: "ETH", direction: "long", signals: cut ? [cut] : [], index: null, entry: group([level("probability", cut?.marketId ?? "", "gte", "6500"), intelligence("volume_change", "gte", "1000"), intelligence("volatility", "lte", "300")]), exit: group([level("probability", cut?.marketId ?? "", "lte", "4000"), level("mark", "ETH", "lte", mark("ETH") ? (BigInt(mark("ETH") ?? "0") * 99n / 100n).toString() : "")], "OR"), unavailable: !cut ? "No active 25 bps Fed rate-cut market is available." : !mark("ETH") ? "Waiting for a fresh ETH reference price." : null },
  ];
  return templates.map(template => ({ ...template, unavailable: perpetuals.some(market => market.symbol === template.symbol && market.marketStatus === "active") ? template.unavailable : `${template.symbol} is not currently an eligible Phoenix market.` }));
}
