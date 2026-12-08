import { AssetIcon } from "./asset-icon";
import { predictionIsFresh } from "./builder-model";
import { marketLabel } from "./market-label";
import { perpetualCategory } from "./market-discovery-model";
import type { PerpetualMarket } from "./market-discovery";
import type { ThesisTemplate } from "./thesis-templates-model";

export function ThesisTemplates({ templates, assets, now, onCustomize }: { templates: ThesisTemplate[]; assets: PerpetualMarket[]; now: number; onCustomize: (template: ThesisTemplate) => void }) {
  return <section className="thesis-templates" aria-labelledby="templates-title">
    <div className="section-heading"><h2 id="templates-title">Featured theses</h2></div>
    <div className="template-grid">{templates.map(template => {
      const asset = assets.find(item => item.symbol === template.symbol);
      return <article className="template-card" key={template.id}>
        <div className="template-heading"><AssetIcon symbol={template.symbol} category={asset ? perpetualCategory(asset) : undefined} imageUrl={asset?.imageUrl} /><div><h3>{template.name}</h3><span>{template.direction === "long" ? "Long" : "Short"} {template.symbol} <span aria-hidden="true">·</span> {template.conditionType}</span></div></div>
        <p>{template.description}</p>
        <ul className="template-signals">{template.signals.map(signal => <li key={signal.marketId}><span title={marketLabel(signal)}>{marketLabel(signal)}</span><strong>{template.index ? `${(template.index.constituents.find(item => item.marketId === signal.marketId)?.weightBps ?? 0) / 100}% weight` : predictionIsFresh(signal, now) ? `${Number(signal.probabilityBps) / 100}%` : "Quote unavailable"}</strong></li>)}</ul>
        <div className="template-footer">{template.unavailable ? <small>{template.unavailable}</small> : <small>{template.signals.every(signal => predictionIsFresh(signal, now)) ? "Active signals" : "Active markets · quotes may be stale"}{template.id === "probability-momentum" ? " · history required" : ""}</small>}<button type="button" className="text-button" disabled={Boolean(template.unavailable)} onClick={() => onCustomize(template)}>Customize thesis <span aria-hidden="true">↗</span></button></div>
      </article>;
    })}</div>
  </section>;
}
