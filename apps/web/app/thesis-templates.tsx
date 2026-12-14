import { computeIndex, coingeckoSignalLabel } from "../../../packages/core/src/index.ts";
import type { Observation } from "../../../packages/core/src/index.ts";
import { AssetIcon } from "./asset-icon";
import { conditionSummary, predictionIsFresh } from "./builder-model";
import { thresholdInput } from "./inputs";
import { marketLabel } from "./market-label";
import { perpetualCategory } from "./market-discovery-model";
import type { PerpetualMarket } from "./market-discovery";
import type { ThesisTemplate } from "./thesis-templates-model";
import { ReactionResearch } from './research';

export function ThesisTemplates({ templates, assets, now, loading = false, onCustomize }: { templates: ThesisTemplate[]; assets: PerpetualMarket[]; now: number; loading?: boolean; onCustomize: (template: ThesisTemplate) => void }) {
  return <section className="thesis-templates" aria-labelledby="templates-title" aria-busy={loading}>
    <div className="section-heading"><h2 id="templates-title">Featured theses</h2><span className="template-disclaimer">Customizable examples · not trading recommendations</span></div>
    {loading ? <div className="template-grid" role="status" aria-label="Loading featured theses">{templates.map(template => <div className="template-card template-skeleton" key={template.id}><span /><span /><span /></div>)}</div> : !assets.length ? <p className="fine-print" role="status">Market data is unavailable. Featured theses will return when the connection recovers.</p> : <div className="template-grid">{templates.map(template => {
      const asset = assets.find(item => item.symbol === template.symbol);
      const observations = new Map<string, Observation>();
      for (const signal of template.signals) {
        if (signal.probabilityBps !== null && signal.receivedAt !== null) observations.set(signal.marketId, { source: "jupiter", key: signal.marketId, value: signal.probabilityBps, receivedAt: signal.receivedAt, providerAt: signal.providerAt, valid: predictionIsFresh(signal, now) });
      }
      const score = template.index ? computeIndex({ definition: template.index, observations, now }) : null;
      const composite = template.entry.conditions.length > 1 || template.exit.conditions.length > 1;
      return <article className="template-card" key={template.id}>
        <div className="template-heading"><AssetIcon symbol={template.symbol} category={asset ? perpetualCategory(asset) : undefined} imageUrl={asset?.imageUrl} /><div><h3>{template.name}</h3><span>{template.direction === "long" ? "Long" : "Short"} {template.symbol} <span aria-hidden="true">·</span> {template.conditionType}</span></div></div>
        <p>{template.description}</p>
        {score && <div className="template-index-score"><span>Prediction index score</span><strong>{score.valid ? thresholdInput(score.value, 2) : "—"}<small> / 100</small></strong><small>{score.valid ? "Weighted from live signals" : "Waiting for fresh signals"}</small></div>}
        <ul className="template-signals">{template.signals.map(signal => <li key={signal.marketId}><span title={marketLabel(signal)}>{marketLabel(signal)}</span><strong>{template.index ? `${(template.index.constituents.find(item => item.marketId === signal.marketId)?.weightBps ?? 0) / 100}% weight` : predictionIsFresh(signal, now) ? `${Number(signal.probabilityBps) / 100}%` : "Quote unavailable"}</strong></li>)}</ul>
        {composite && <div className="template-rules">{[{ label: "Entry", group: template.entry }, { label: "Exit · reduce-only", group: template.exit }].map(({ label, group }) => <div key={label}><strong>{label}</strong><ul>{group.conditions.map((condition, index) => {
          const prediction = template.signals.find(signal => signal.marketId === condition.key);
          const source = condition.kind === "coingecko" ? coingeckoSignalLabel(condition.key) : condition.kind === "index" ? template.index?.name ?? "Prediction index" : condition.kind === "mark" ? `${condition.key} price` : prediction ? marketLabel(prediction) : "Prediction";
          return <li key={`${condition.kind}-${index}`}>{index > 0 && <span className="template-logic">{group.operator}</span>}<span>{condition.threshold ? conditionSummary(condition, source) : `${source}: waiting for a fresh reference price`}</span></li>;
        })}</ul></div>)}</div>}
        {(template.add || template.trim) && <p className="fine-print">Optional add & trim rules prefilled. Set amounts and exposure limits before authorization.</p>}
        {template.signals.length > 0 && <ReactionResearch compact signal={template.index ? { index: template.index } : { marketId: template.signals[0]!.marketId }} symbol={template.symbol} />}
        <div className="template-footer">{template.unavailable ? <small className="amber-text">Unavailable · {template.unavailable}</small> : <small>{template.signals.every(signal => predictionIsFresh(signal, now)) ? "Fresh signals" : "Waiting for fresh signals · execution blocked"}{template.id === "probability-momentum" ? " · history required" : ""}</small>}<button type="button" className="text-button" disabled={Boolean(template.unavailable)} onClick={() => onCustomize(template)}>Customize thesis <span aria-hidden="true">↗</span></button></div>
      </article>;
    })}</div>}
  </section>;
}
