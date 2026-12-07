import type { PerpetualMarket, PredictionMarket } from "./market-discovery";

export function perpetualCategory(market: Pick<PerpetualMarket, "category" | "symbol">): string {
  const value = market.category?.toLowerCase() ?? "";
  if (/equity|stock|equities/.test(value)) return "Equities";
  if (/commodity|commodities/.test(value) || /^(GOLD|SILVER|COPPER|WTIOIL|BRENTOIL|NATGAS)$/.test(market.symbol)) return "Commodities";
  if (/forex|fx/.test(value) || /^(EURUSD|GBPUSD|USDJPY|AUDUSD|USDCAD|USDCHF|NZDUSD)$/.test(market.symbol)) return "Forex";
  return "Crypto";
}
export function predictionCategory(market: Pick<PredictionMarket, "category" | "title" | "eventTitle">): string {
  const source = market.category?.toLowerCase().trim();
  const categories: Readonly<Record<string, string>> = { crypto: "Crypto", macro: "Macro", economics: "Macro", economy: "Macro", finance: "Macro", financials: "Macro", politics: "Politics", sports: "Sports", culture: "Culture", entertainment: "Culture", other: "Other" };
  if (source && categories[source]) return categories[source];
  const value = `${market.category ?? ""} ${market.eventTitle ?? ""} ${market.title}`.toLowerCase();
  if (/crypto|bitcoin|ethereum|solana|satoshi|\bbtc\b|\beth\b|token/.test(value)) return "Crypto";
  if (/macro|econom|finance|\bfed\b|inflation|gdp|interest rate|recession|treasury/.test(value)) return "Macro";
  if (/sport|football|basketball|soccer|\bnba\b|\bnfl\b|\bfifa\b|\bucl\b|world cup|super bowl/.test(value)) return "Sports";
  if (/politic|election|president|trump|senate|russia|ukraine|military|government|congress/.test(value)) return "Politics";
  if (/culture|entertainment|movie|music|gta|oscar|album|celebrity|gaming/.test(value)) return "Culture";
  return "Other";
}
export function sortPerpetuals<T extends Pick<PerpetualMarket, "symbol" | "valid" | "receivedAt">>(markets: T[], now: number): T[] {
  const popular = ["BTC", "ETH", "SOL", "HYPE", "XRP", "DOGE", "AAPL", "NVDA", "GOLD", "EURUSD"];
  const rank = (market: T) => { const index = popular.indexOf(market.symbol); return index < 0 ? 100 : index; };
  const fresh = (market: T) => market.valid && market.receivedAt !== null && market.receivedAt <= now && now - market.receivedAt <= 10000;
  return [...markets].sort((a, b) => Number(fresh(b)) - Number(fresh(a)) || rank(a) - rank(b) || a.symbol.localeCompare(b.symbol));
}
