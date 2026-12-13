"use client";

import { useState } from "react";
import { groupPredictions, predictionIsActive, predictionIsFresh } from "./builder-model";
import { AssetIcon } from "./asset-icon";
import { MarketIntelligence, predictionReferenceAsset } from "./coingecko-market";
import { marketLabel } from "./market-label";
import eventImages from "./event-images.json";
import { perpetualCategory, predictionCategory, sortPerpetuals } from "./market-discovery-model";

const cachedEventImages: Readonly<Record<string, string>> = eventImages;

export type PerpetualMarket = {
  symbol: string; name: string; marketStatus: string; maxLeverage: number;
  markPriceUsdMicros: string | null; receivedAt: number | null; valid: boolean;
  reason: string | null; category?: string | null; imageUrl?: string | null;
};
export type PredictionMarket = {
  marketId: string; title: string; eventTitle?: string | null; eventId?: string | null;
  category?: string | null; eventImageUrl?: string | null; resolutionDetails?: string | null; closeTime?: number | null;
  status: string; probabilityBps: string | null; valid: boolean; receivedAt: number | null;
  providerAt: number | null; reason?: string | null;
};
export function priceLabel(market: PerpetualMarket, now: number): string {
  return market.valid && market.receivedAt !== null && market.receivedAt <= now && now - market.receivedAt <= 10000 && market.markPriceUsdMicros !== null
    ? `$${(Number(market.markPriceUsdMicros) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 6 })}` : "—";
}

export function PerpetualBrowser({ markets, selected, onSelect, selecting = false }: { markets: PerpetualMarket[]; selected?: string; onSelect: (symbol: string) => void; selecting?: boolean }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const now = Date.now();
  const visible = sortPerpetuals(markets, now).filter(market => (!selecting || market.marketStatus === "active") && (category === "All" || perpetualCategory(market) === category) && `${market.symbol} ${market.name}`.toLowerCase().includes(query.toLowerCase().trim()));
  return <div className={selecting ? "perpetual-browser selecting" : "perpetual-browser"}>
    <input name="perpetual-search" type="search" aria-label="Search perpetual markets" placeholder="Search name or ticker" value={query} onChange={event => setQuery(event.target.value)} />
    <div className="category-tabs" aria-label="Perpetual categories">{["All", "Crypto", "Equities", "Commodities", "Forex"].map(value => <button type="button" key={value} aria-pressed={category === value} onClick={() => setCategory(value)}>{value}</button>)}</div>
    <div className="perpetual-rows" role={selecting ? "radiogroup" : undefined} aria-label="Perpetual markets">
      {!selecting && <div className="perpetual-row row-head"><span>Market</span><span>Mark price</span><span>Max leverage</span><span>Availability</span><span /></div>}
      {visible.map(market => {
        const price = priceLabel(market, now);
        const content = <><span className="asset-name"><AssetIcon symbol={market.symbol} category={perpetualCategory(market)} imageUrl={market.imageUrl} /><span><strong>{market.symbol}</strong><small>{market.name}</small></span></span><span className="row-price">{price}<small className={price === "—" ? "amber-text" : "lime-text"}>{price === "—" ? "Awaiting fresh quote" : "Fresh"}</small></span><span className="row-leverage">{market.maxLeverage}×</span><span className="market-availability">{market.marketStatus}</span></>;
        return selecting ? <label className={`perpetual-row ${selected === market.symbol ? "selected" : ""}`} key={market.symbol}><input type="radio" name="perpetual-selection" value={market.symbol} checked={selected === market.symbol} onChange={() => onSelect(market.symbol)} />{content}</label> : <div className="perpetual-market-group" key={market.symbol}><div className="perpetual-row">{content}<button type="button" className="text-button" disabled={market.marketStatus !== "active"} onClick={() => onSelect(market.symbol)}>Create thesis <span aria-hidden="true">↗</span></button></div><MarketIntelligence symbol={market.symbol} markMicros={market.markPriceUsdMicros} markFresh={price !== "—"} /></div>;
      })}
      {!visible.length && <p className="discovery-empty">{markets.length ? "No markets match. Try another category or ticker." : "Connecting to Phoenix market data…"}</p>}
    </div>
    <p className="discovery-attribution">{visible.length} markets · Prices from Phoenix · Missing or stale quotes cannot trigger trades.</p>
  </div>;
}

export function PredictionBrowser({ markets, onSelect, loading = false }: { markets: PredictionMarket[]; onSelect: (market: PredictionMarket) => void; loading?: boolean }) {
  const [category, setCategory] = useState("All");
  const [includeClosed, setIncludeClosed] = useState(false);
  const [sort, setSort] = useState("relevant");
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const now = Date.now();
  const groups = groupPredictions(markets.filter(market => (includeClosed || predictionIsActive(market, now)) && (category === "All" || predictionCategory(market) === category)));
  groups.sort((a, b) => sort === "name" ? a.title.localeCompare(b.title) : sort === "closing" ? Math.min(...a.markets.map(market => market.closeTime ?? Infinity)) - Math.min(...b.markets.map(market => market.closeTime ?? Infinity)) : Number(b.markets.some(market => predictionIsFresh(market, now))) - Number(a.markets.some(market => predictionIsFresh(market, now))));
  const pages = Math.max(1, Math.ceil(groups.length / 6));
  const current = Math.min(page, pages - 1);
  return <div className="prediction-browser">
    <div className="category-tabs" aria-label="Prediction categories">{["All", "Crypto", "Macro", "Politics", "Sports", "Culture", "Other"].map(value => <button type="button" key={value} aria-pressed={category === value} onClick={() => { setCategory(value); setPage(0); }}>{value}</button>)}</div>
    <div className="discovery-tools"><label>Sort<select name="prediction-sort" aria-label="Sort prediction events" value={sort} onChange={event => { setSort(event.target.value); setPage(0); }}><option value="relevant">Live signals first</option><option value="closing">Closing soon</option><option value="name">A–Z</option></select></label><label className="checkbox-label"><input name="include-closed" type="checkbox" checked={includeClosed} onChange={event => { setIncludeClosed(event.target.checked); setPage(0); }} />Include closed</label></div>
    <div className="event-grid">{groups.slice(current * 6, current * 6 + 6).map(group => {
      const open = expanded.has(group.key);
      const outcomes = [...group.markets].sort((a, b) => Number(predictionIsFresh(b, now)) - Number(predictionIsFresh(a, now)));
      const first = outcomes[0];
      return <article className="event-card" key={group.key}><header><EventImage src={first?.eventImageUrl} title={group.title} /><div><span className="eyebrow">{first ? predictionCategory(first) : "Other"}</span><h3>{group.title}</h3><small>{group.markets.length} outcomes</small></div></header>{first && predictionReferenceAsset(first) && <MarketIntelligence compact asset={predictionReferenceAsset(first) ?? undefined} />}<div className="event-outcomes">{(open ? outcomes : outcomes.slice(0, 3)).map(market => {
        const fresh = predictionIsFresh(market, now), active = predictionIsActive(market, now);
        return <div className="event-outcome" key={market.marketId}><div><strong>{market.title === group.title ? "YES" : market.title}</strong><small>{market.closeTime ? `${active ? "Closes" : "Closed"} ${new Date(market.closeTime * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}` : "Closing time unavailable"}</small></div><span className="outcome-quote"><b>{fresh ? `${(Number(market.probabilityBps) / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}%` : "—"}</b><small className={fresh ? "lime-text" : "amber-text"} title={market.reason ?? undefined}>{fresh ? "Fresh · YES" : active ? "Stale / unknown" : market.status === "open" ? "Closed" : market.status}</small></span><button type="button" className="signal-button" aria-label={`Use ${marketLabel(market)} as signal`} disabled={!active} onClick={() => onSelect(market)}>Use signal <span aria-hidden="true">↗</span></button>{market.resolutionDetails && <details className="resolution-details"><summary>Resolution details</summary><p>{market.resolutionDetails}</p></details>}</div>;
      })}</div>{outcomes.length > 3 && <button className="text-button expand-outcomes" type="button" aria-expanded={open} onClick={() => setExpanded(current => { const next = new Set(current); if (open) next.delete(group.key); else next.add(group.key); return next; })}>{open ? "Show fewer" : `View all ${outcomes.length} outcomes`} <span aria-hidden="true">{open ? "−" : "+"}</span></button>}</article>;
    })}</div>
    {!groups.length && <p className="discovery-empty">{loading ? "Discovering prediction events…" : "No matching events. Search a topic above or change your filters."}</p>}
    {pages > 1 && <nav className="table-pagination" aria-label="Prediction event pages"><span>{current + 1} / {pages} · {groups.length} events</span><div><button type="button" className="secondary-button" disabled={current === 0} onClick={() => setPage(current - 1)}>Previous</button><button type="button" className="secondary-button" disabled={current === pages - 1} onClick={() => setPage(current + 1)}>Next</button></div></nav>}
    <p className="discovery-attribution">Probabilities from Jupiter · Unknown quotes stay unavailable until refreshed.</p>
  </div>;
}

function EventImage({ src, title }: { src?: string | null; title: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = src?.startsWith("https://") ? cachedEventImages[src] ?? src : null;
  return <span className="event-image event-image-fallback" aria-hidden="true"><span>{title.trim().slice(0, 1) || "?"}</span>{url && failedUrl !== url && <img src={url} alt="" width={48} height={48} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedUrl(url)} />}</span>;
}
