"use client";

import { useRef, useState } from "react";
import { groupPredictions, predictionIsActive, predictionIsFresh } from "./builder-model";
import { SearchableSelect } from "./searchable-select";
import { AssetIcon } from "./asset-icon";
import { MarketIntelligence, predictionReferenceAsset } from "./coingecko-market";
import { ReactionResearch, RelatedPredictions } from './research';
import type { ResearchSelection } from './research';
import { marketLabel, researchOutcomeLabel } from "./market-label";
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

export function PerpetualBrowser({ markets, selected, onSelect, selecting = false, onResearch }: { markets: PerpetualMarket[]; selected?: string; onSelect: (symbol: string) => void; selecting?: boolean; onResearch?: (selection: ResearchSelection) => void }) {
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
        return selecting ? <label className={`perpetual-row ${selected === market.symbol ? "selected" : ""}`} key={market.symbol}><input type="radio" name="perpetual-selection" value={market.symbol} checked={selected === market.symbol} onChange={() => onSelect(market.symbol)} />{content}</label> : <div className="perpetual-market-group" key={market.symbol}><div className="perpetual-row">{content}<button type="button" className="text-button" disabled={market.marketStatus !== "active"} onClick={() => onSelect(market.symbol)}>Create thesis <span aria-hidden="true">↗</span></button></div><MarketIntelligence symbol={market.symbol} markMicros={market.markPriceUsdMicros} markFresh={price !== "—"} />{onResearch && <details className="perpetual-research"><summary>Prediction research</summary><RelatedPredictions symbol={market.symbol} onCreate={onResearch} /></details>}</div>;
      })}
      {!visible.length && <p className="discovery-empty">{markets.length ? "No markets match. Try another category or ticker." : "Connecting to Phoenix market data…"}</p>}
    </div>
    <p className="discovery-attribution">{visible.length} markets · Prices from Phoenix · Missing or stale quotes cannot trigger trades.</p>
  </div>;
}

export function AssetResearch({ markets, onSelect, onResearch }: { markets: PerpetualMarket[]; onSelect: (symbol: string) => void; onResearch: (selection: ResearchSelection) => void }) {
  const [symbol, setSymbol] = useState('BTC');
  const now = Date.now(), selected = markets.find(m => m.symbol === symbol), price = selected ? priceLabel(selected, now) : '—';
  return <div className="asset-research-browser"><SearchableSelect label="Research asset" value={symbol} onChange={setSymbol} options={sortPerpetuals(markets, now).map(m => ({ value: m.symbol, label: `${m.symbol} · ${m.name}`, detail: `${perpetualCategory(m)} · ${priceLabel(m, now)} · ${m.marketStatus}`, category: perpetualCategory(m), symbol: m.symbol, imageUrl: m.imageUrl }))} />
    {selected && <><div className="asset-research-summary"><AssetIcon symbol={symbol} category={perpetualCategory(selected)} imageUrl={selected.imageUrl} /><strong>{symbol}</strong><span>Phoenix mark {price} · up to {selected.maxLeverage}×</span><button type="button" className="text-button" disabled={selected.marketStatus !== 'active'} onClick={() => onSelect(symbol)}>Create thesis ↗</button></div><MarketIntelligence key={symbol} symbol={symbol} markMicros={selected.markPriceUsdMicros} markFresh={price !== '—'} /><RelatedPredictions key={`research-${symbol}`} symbol={symbol} onCreate={onResearch} /></>}
  </div>;
}

export function PredictionBrowser({ markets, onSelect, loading = false, onResearch }: { markets: PredictionMarket[]; onSelect: (market: PredictionMarket) => void; loading?: boolean; onResearch?: (selection: ResearchSelection) => void }) {
  const [category, setCategory] = useState(onResearch ? "For traders" : "All");
  const [includeClosed, setIncludeClosed] = useState(false), [sort, setSort] = useState("relevant"), [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<PredictionMarket | null>(null);
  const discoveryOrder = useRef(new Map<string, number>());
  const outcomeOrder = useRef(new Map<string, number>());
  const returnAt = useRef(0), returnFocus = useRef<HTMLElement | null>(null), detail = useRef<HTMLElement>(null);
  const now = Date.now();
  const groups = groupPredictions(markets.filter(market => (includeClosed || predictionIsActive(market, now)) && (category === "All" || category === "For traders" ? category === "All" || ["Crypto", "Macro"].includes(predictionCategory(market)) || Boolean(predictionReferenceAsset(market)) : predictionCategory(market) === category)));
  groups.sort((a, b) => sort === "name" ? a.title.localeCompare(b.title) : sort === "closing" ? Math.min(...a.markets.map(market => market.closeTime ?? Infinity)) - Math.min(...b.markets.map(market => market.closeTime ?? Infinity)) : Number(b.markets.some(market => predictionIsFresh(market, now))) - Number(a.markets.some(market => predictionIsFresh(market, now))) || Number(b.markets.some(market => Boolean(predictionReferenceAsset(market)))) - Number(a.markets.some(market => Boolean(predictionReferenceAsset(market)))));
  for (const group of groups) if (!discoveryOrder.current.has(group.key)) discoveryOrder.current.set(group.key, discoveryOrder.current.size);
  if (sort === 'relevant') groups.sort((a, b) => discoveryOrder.current.get(a.key)! - discoveryOrder.current.get(b.key)!);
  const pages = Math.max(1, Math.ceil(groups.length / 6)), current = Math.min(page, pages - 1);
  function inspect(market: PredictionMarket) {
    returnAt.current = window.scrollY; returnFocus.current = document.activeElement as HTMLElement;
    setSelected(market); requestAnimationFrame(() => { detail.current?.focus(); detail.current?.scrollIntoView({ block: 'start' }); });
  }
  function back() { setSelected(null); requestAnimationFrame(() => { returnFocus.current?.focus({ preventScroll: true }); window.scrollTo({ top: returnAt.current, behavior: 'instant' }); }); }
  const outcome = selected ? markets.find(m => m.marketId === selected.marketId) ?? selected : null;
  const eventOutcomes = outcome ? groupPredictions(markets).find(g => g.markets.some(m => m.marketId === outcome.marketId))?.markets ?? [outcome] : [];
  return <div className="prediction-browser">
    <div hidden={Boolean(outcome)}>
    <div className="category-tabs" aria-label="Prediction categories">{[...(onResearch ? ["For traders"] : []), "All", "Crypto", "Macro", "Politics", "Sports", "Culture", "Other"].map(value => <button type="button" key={value} aria-pressed={category === value} onClick={() => { setCategory(value); setPage(0); }}>{value}</button>)}</div>
    <div className="discovery-tools"><label>Sort<select name="prediction-sort" aria-label="Sort prediction events" value={sort} onChange={event => { setSort(event.target.value); setPage(0); }}><option value="relevant">Fresh & relevant</option><option value="closing">Closing soon</option><option value="name">A–Z</option></select></label><label className="checkbox-label"><input name="include-closed" type="checkbox" checked={includeClosed} onChange={event => { setIncludeClosed(event.target.checked); setPage(0); }} />Historical & closed events</label></div>
    <div className="event-grid">{groups.slice(current * 6, current * 6 + 6).map(group => {
      const open = expanded.has(group.key), outcomes = [...group.markets].sort((a, b) => Number(predictionIsFresh(b, now)) - Number(predictionIsFresh(a, now)));
      for (const item of outcomes) if (!outcomeOrder.current.has(item.marketId)) outcomeOrder.current.set(item.marketId, outcomeOrder.current.size);
      outcomes.sort((a, b) => outcomeOrder.current.get(a.marketId)! - outcomeOrder.current.get(b.marketId)!);
      const first = outcomes[0];
      return <article className="event-card" key={group.key}><header><EventImage src={first?.eventImageUrl} title={group.title} /><div><span className="eyebrow">{first ? predictionCategory(first) : "Other"}</span><h3>{group.title}</h3><small>{group.markets.length} {group.markets.length === 1 ? 'outcome' : 'outcomes'}{first && !predictionIsActive(first, now) ? ' · Closed' : ''}</small></div></header><div className="event-outcomes">{(open ? outcomes : outcomes.slice(0, 3)).map(market => {
        const fresh = predictionIsFresh(market, now), active = predictionIsActive(market, now);
        return <div className="event-outcome" key={market.marketId}><div><strong>{market.title === group.title ? "YES" : market.title}</strong><small>{market.closeTime ? `${active ? "Closes" : "Closed"} ${new Date(market.closeTime * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}` : "Closing time unavailable"}</small></div><span className="outcome-quote"><b>{fresh ? `${(Number(market.probabilityBps) / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}%` : "—"}</b><small className={fresh ? "lime-text" : "amber-text"} title={[market.reason, market.receivedAt !== null ? `Last received ${new Date(market.receivedAt).toLocaleTimeString()}` : null].filter(Boolean).join(" · ")}>{fresh ? "YES · live" : active ? "Awaiting fresh quote" : 'Closed'}</small></span>{onResearch ? <button type="button" className="signal-button" aria-label={`Research ${marketLabel(market)}`} onClick={() => inspect(market)}>Research ↗</button> : <button type="button" className="signal-button" disabled={!active} onClick={() => onSelect(market)}>Select signal ↗</button>}</div>;
      })}</div>{outcomes.length > 3 && <button className="text-button expand-outcomes" type="button" aria-expanded={open} onClick={() => setExpanded(current => { const next = new Set(current); if (open) next.delete(group.key); else next.add(group.key); return next; })}>{open ? "Show fewer" : `View all ${outcomes.length} outcomes`} <span aria-hidden="true">{open ? "−" : "+"}</span></button>}{first && predictionReferenceAsset(first) && <div className="event-asset-context"><span>Related asset</span><AssetIcon symbol={predictionReferenceAsset(first) === 'coin.bitcoin' ? 'BTC' : predictionReferenceAsset(first) === 'coin.ethereum' ? 'ETH' : 'SOL'} /><span>{predictionReferenceAsset(first)?.slice(5).replaceAll('-', ' ')}</span></div>}</article>;
    })}</div>
    {!groups.length && <p className="discovery-empty">{loading ? "Discovering prediction events…" : "No matching events. Search a topic above or change your filters."}</p>}
    {pages > 1 && <nav className="table-pagination" aria-label="Prediction event pages"><span>{current + 1} / {pages} · {groups.length} events</span><div><button type="button" className="secondary-button" disabled={current === 0} onClick={() => setPage(current - 1)}>Previous</button><button type="button" className="secondary-button" disabled={current === pages - 1} onClick={() => setPage(current + 1)}>Next</button></div></nav>}
    <p className="discovery-attribution">Live probabilities by Jupiter · Historical coverage is verified when you open research.</p>
    </div>
    {outcome && <section className="prediction-detail" ref={detail} tabIndex={-1} aria-label="Prediction research"><button type="button" className="text-button" onClick={back}>← Back to predictions</button><header className="prediction-detail-heading"><EventImage src={outcome.eventImageUrl} title={outcome.eventTitle ?? outcome.title} /><div><span className="eyebrow">{predictionCategory(outcome)} · {predictionIsActive(outcome, now) ? 'Active event' : 'Closed · research only'}</span><h2>{outcome.eventTitle ?? outcome.title}</h2><p>{outcome.closeTime ? `Closes ${new Date(outcome.closeTime * 1000).toLocaleString()}` : 'Closing time unavailable'}</p></div></header>
      <label className="research-outcome-select">Outcome<select value={outcome.marketId} onChange={e => setSelected(eventOutcomes.find(m => m.marketId === e.target.value) ?? outcome)}>{eventOutcomes.map(m => <option key={m.marketId} value={m.marketId}>{researchOutcomeLabel(m, eventOutcomes, now)}</option>)}</select></label>
      <div className="prediction-current"><strong>{predictionIsFresh(outcome, now) ? `${Number(outcome.probabilityBps) / 100}%` : '—'}</strong><span>Current YES probability · {predictionIsFresh(outcome, now) ? 'Fresh' : predictionIsActive(outcome, now) ? 'Awaiting a fresh quote' : 'Closed'}</span><button type="button" className="secondary-button" disabled={!predictionIsActive(outcome, now)} onClick={() => onSelect(outcome)}>Use signal</button></div>
      {onResearch && <ReactionResearch key={outcome.marketId} expanded signal={{ marketId: outcome.marketId }} onCreate={onResearch} />}
      {predictionReferenceAsset(outcome) && <MarketIntelligence compact asset={predictionReferenceAsset(outcome) ?? undefined} />}
      {outcome.resolutionDetails && <details className="resolution-details"><summary>Resolution & outcome identity</summary><p>{outcome.resolutionDetails}</p><small>Jupiter outcome {outcome.marketId}</small></details>}
    </section>}
  </div>;
}

function EventImage({ src, title }: { src?: string | null; title: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = src?.startsWith("https://") ? cachedEventImages[src] ?? src : null;
  return <span className="event-image event-image-fallback" aria-hidden="true"><span>{title.trim().slice(0, 1) || "?"}</span>{url && failedUrl !== url && <img src={url} alt="" width={48} height={48} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedUrl(url)} />}</span>;
}
