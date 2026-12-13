'use client';
import { createContext, useContext, useEffect, useState } from 'react';
import { z } from 'zod';
import { coingeckoChartSchema, coingeckoDerivativeSchema, coingeckoMarketFresh, coingeckoMarketSchema, coingeckoSignalKey, coingeckoMetrics, coingeckoMetricSchema, coingeckoSignalLabel, coingeckoWindowSchema, floorRatio, parseCoinGeckoSignal } from '../../../packages/core/src/index.ts';
import type { CoinGeckoChart, CoinGeckoMetric, CoinGeckoWindow, Condition } from '../../../packages/core/src/index.ts';
import { thresholdInput } from './inputs';
import { SearchableSelect } from './searchable-select';

const responseSchema = z.object({ markets: z.array(coingeckoMarketSchema), derivatives: z.array(coingeckoDerivativeSchema), mappings: z.array(z.object({ asset: z.string(), symbol: z.string(), name: z.string(), unitMultiplier: z.number().int().positive(), kind: z.string() })), tokenMappings: z.array(z.object({ asset: z.string(), symbol: z.string(), name: z.string() })), state: z.object({ status: z.string(), error: z.string().nullable().optional() }) });
type Intelligence = z.infer<typeof responseSchema> & { loading: boolean; error: string | null };
const initial: Intelligence = { markets: [], derivatives: [], mappings: [], tokenMappings: [], state: { status: 'idle' }, loading: true, error: null };
const Context = createContext<Intelligence>(initial);
export function CoinGeckoProvider({ children }: { children: React.ReactNode }) {
  const [data, setData] = useState(initial);
  useEffect(() => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const response = await fetch('/api/coingecko/markets', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]) });
        if (!response.ok) throw new Error('Reference data is temporarily unavailable');
        const parsed = responseSchema.parse(await response.json());
        const warming = parsed.state.status === 'idle' && parsed.markets.length === 0;
        if (!controller.signal.aborted) setData({ ...parsed, loading: warming, error: parsed.state.error ?? null });
        if (warming && !controller.signal.aborted) { timer = setTimeout(() => void load(), 2000); return; }
      } catch { if (!controller.signal.aborted) setData(previous => ({ ...previous, loading: false, error: 'CoinGecko reference data is unavailable' })); }
      if (!controller.signal.aborted) timer = setTimeout(() => void load(), 60_000);
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);
  return <Context value={data}>{children}</Context>;
}
export function referenceUsd(value: string | null, compact = false) {
  return value === null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: compact ? 'compact' : 'standard', maximumFractionDigits: compact ? 2 : 6 }).format(Number(value) / 1e6);
}
export function referenceChange(value: string | null) { return value === null ? '—' : `${BigInt(value) > 0n ? '+' : ''}${thresholdInput(value, 2)}%`; }
export function ReferenceSparkline({ values }: { values: number[] }) {
  if (values.length < 2) return <span className="reference-no-chart">No chart</span>;
  const visible = values.filter((_, i) => i % Math.max(1, Math.floor(values.length / 56)) === 0 || i === values.length - 1);
  const min = Math.min(...visible), span = Math.max(...visible) - min || 1;
  return <svg className="reference-sparkline" viewBox="0 0 108 30" role="img" aria-label="CoinGecko seven-day reference price trend"><polyline fill="none" stroke="currentColor" strokeWidth="1.5" points={visible.map((value, i) => `${i / (visible.length - 1) * 108},${27 - (value - min) / span * 24}`).join(' ')} /></svg>;
}
export function MarketIntelligence({ symbol, asset: explicitAsset, markMicros, markFresh = false, compact = false }: { symbol?: string; asset?: string; markMicros?: string | null; markFresh?: boolean; compact?: boolean }) {
  const data = useContext(Context), [open, setOpen] = useState(false), [tokenChart, setTokenChart] = useState(false);
  const mapping = data.mappings.find(item => explicitAsset ? item.asset === explicitAsset : item.symbol === symbol);
  const market = data.markets.find(item => item.asset === mapping?.asset), fresh = market && coingeckoMarketFresh(market, Date.now());
  const token = data.tokenMappings.find(item => item.symbol === symbol);
  if (data.loading) return <div className="reference-loading" role="status" aria-label="Loading CoinGecko reference data"><span /><span /><span /></div>;
  if (!mapping) return compact ? null : <p className="reference-unavailable">CoinGecko reference coverage unavailable</p>;
  const comparison = fresh && market.priceUsdMicros && markFresh && markMicros && BigInt(market.priceUsdMicros) > 0n ? floorRatio((BigInt(markMicros) - BigInt(market.priceUsdMicros) * BigInt(mapping.unitMultiplier)) * 10000n, BigInt(market.priceUsdMicros) * BigInt(mapping.unitMultiplier)).toString() : null;
  return <div className={`market-intelligence ${compact ? 'compact' : ''}`}>
    <div className="reference-metrics"><span className="reference-price"><small>{mapping.kind === 'tokenized' ? 'Tokenized reference' : 'Spot reference'}</small><strong>{fresh ? referenceUsd(market.priceUsdMicros) : '—'}</strong>{!fresh && <small className="amber-text">{market?.reason ?? 'Awaiting reference quote'}</small>}</span><span><small>24h</small><b className={fresh && (market.change24hBps?.startsWith('-') ?? false) ? 'negative' : 'positive'}>{fresh ? referenceChange(market.change24hBps) : '—'}</b></span><span><small>7d</small><b className={fresh && (market.change7dBps?.startsWith('-') ?? false) ? 'negative' : 'positive'}>{fresh ? referenceChange(market.change7dBps) : '—'}</b></span>{!compact && <><span><small>{mapping.kind === 'tokenized' ? 'Tokenized cap' : 'Market cap'}</small><b>{fresh ? referenceUsd(market.marketCapUsdMicros, true) : '—'}</b></span></> }<span><small>24h volume</small><b>{fresh ? referenceUsd(market.volume24hUsdMicros, true) : '—'}</b></span>{fresh && <ReferenceSparkline values={market.sparkline} />}<button type="button" className="text-button" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} ${mapping.name} reference chart`} onClick={() => setOpen(!open)}>{open ? 'Close chart' : 'Chart'} <span aria-hidden="true">{open ? '−' : '+'}</span></button></div>
    {comparison !== null && <small className="reference-basis">Phoenix vs reference {referenceChange(comparison)}{mapping.unitMultiplier !== 1 ? ` · Phoenix contract = ${mapping.unitMultiplier.toLocaleString()} underlying tokens` : ''}</small>}
    {open && <div className="reference-expanded">{token && <div className="category-tabs" aria-label="Reference chart source"><button type="button" aria-pressed={!tokenChart} onClick={() => setTokenChart(false)}>Spot reference</button><button type="button" aria-pressed={tokenChart} onClick={() => setTokenChart(true)}>Solana token OHLCV</button></div>}<ReferenceChart asset={tokenChart && token ? token.asset : mapping.asset} name={mapping.name} tokenized={mapping.kind === 'tokenized'} />{data.derivatives.filter(item => item.asset === mapping.asset).slice(0, 3).length > 0 && <details className="reference-derivatives"><summary>Other perpetual venues</summary><p>CoinGecko context. These are not Phoenix funding rates or open interest.</p>{data.derivatives.filter(item => item.asset === mapping.asset).slice(0, 3).map((item, i) => <div key={i}><strong>{item.venue}</strong><span>Funding {item.fundingRate === null ? '—' : `${item.fundingRate.toLocaleString(undefined, { maximumFractionDigits: 6 })}%`}</span><span>Open interest {item.openInterestUsd === null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact' }).format(item.openInterestUsd)}</span></div>)}</details>}</div>}
    <small className="reference-attribution"><a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko ↗</a>{market?.providerAt ? ` · Updated ${new Date(market.providerAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}{compact ? ' · Asset context, not a prediction' : ' · Reference data, not execution prices'}</small>
  </div>;
}

export function ReferenceChart({ asset, name, tokenized }: { asset: string; name: string; tokenized: boolean }) {
  const [timeframe, setTimeframe] = useState<'1d' | '7d' | '30d'>('7d'), [mode, setMode] = useState<'price' | 'candles'>('price');
  const [state, setState] = useState<{ loading: boolean; data: CoinGeckoChart | null; error: string | null }>({ loading: true, data: null, error: null });
  const [selected, setSelected] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController(); setState({ loading: true, data: null, error: null }); setSelected(null);
    void (async () => {
      try {
        const params = new URLSearchParams({ asset, timeframe, candles: String(mode === 'candles') });
        const response = await fetch(`/api/coingecko/chart?${params}`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]) });
        if (!response.ok) throw new Error('Historical data is unavailable');
        const data = coingeckoChartSchema.parse(await response.json());
        if (!controller.signal.aborted) setState({ loading: false, data, error: data.reason });
      } catch { if (!controller.signal.aborted) setState({ loading: false, data: null, error: 'Reference chart is unavailable. Try again shortly.' }); }
    })();
    return () => controller.abort();
  }, [asset, timeframe, mode]);
  const chart = state.data, cutoff = Date.now() - (timeframe === '1d' ? 1 : timeframe === '7d' ? 7 : 30) * 86400000;
  const candles = chart?.candles.filter(point => point[0] >= cutoff) ?? [], volumes = chart?.history.volumes.filter(point => point[0] >= cutoff) ?? [];
  const points = mode === 'candles' ? candles.map((row): [number, string] => [row[0], row[4]]) : chart?.history.prices.filter(point => point[0] >= cutoff) ?? [];
  const candleAt = candles.at(-1)?.[0], candleCadence = asset.startsWith('solana.') ? 3600000 : timeframe === '1d' ? 1800000 : 14400000;
  const candlesStale = mode === 'candles' && (candleAt === undefined || candleAt > Date.now() || Date.now() - candleAt > candleCadence * 2);
  const first = points[0]?.[0] ?? 0, last = points.at(-1)?.[0] ?? first + 1;
  const prices = mode === 'candles' ? candles.flatMap(row => [Number(row[2]), Number(row[3])]) : points.map(point => Number(point[1]));
  const min = Math.min(...prices), span = Math.max(...prices) - min || 1, maxVolume = Math.max(1, ...volumes.map(row => Number(row[1])));
  const x = (at: number) => 22 + (at - first) / (last - first || 1) * 716, y = (value: string) => 148 - (Number(value) - min) / span * 120;
  const segments: typeof points[] = [];
  for (const point of points) { const segment = segments.at(-1), previous = segment?.at(-1); if (!segment || previous && point[0] - previous[0] > 7200000) segments.push([point]); else segment.push(point); }
  const focus = selected === null ? points.at(-1) : points[selected];
  return <section className="reference-chart" aria-label={`${name} CoinGecko historical chart`}><header><div><strong>{name}</strong><small>{asset.startsWith('solana.') ? 'Solana · most liquid token pool' : asset.startsWith('rwa.') ? 'Aggregated tokenized reference' : tokenized ? 'Tokenized reference' : 'Spot reference'} · CoinGecko</small></div><div className="chart-controls">{(['1d', '7d', '30d'] as const).map(value => <button type="button" key={value} aria-pressed={timeframe === value} onClick={() => setTimeframe(value)}>{value.toUpperCase()}</button>)}<button type="button" aria-pressed={mode === 'candles'} onClick={() => setMode(mode === 'price' ? 'candles' : 'price')}>{mode === 'price' ? 'Candles' : 'Line'}</button></div></header>
    {state.loading ? <div className="reference-chart-loading" role="status">Loading historical data…</div> : !chart || points.length < 2 ? <div className="reference-chart-loading" role="status">{state.error ?? (mode === 'candles' && chart?.history.prices.length ? 'Candles are unavailable for this reference. Use the line chart.' : 'No historical coverage')}</div> : <><div className="chart-readout"><strong>{focus ? referenceUsd(focus[1]) : '—'}</strong><span>{mode === 'candles' ? 'Candle close · ' : ''}{focus ? new Date(focus[0]).toLocaleString() : ''}</span>{(!chart.valid || candlesStale) && <span className="amber-text">{candlesStale ? 'Candle data is stale' : 'Historical series is stale'}</span>}</div><svg viewBox="0 0 760 216" className="historical-reference-svg" role="img" aria-label={`${mode === 'candles' ? 'Candlestick' : 'Price'} and ${chart.volumeKind === 'candle' ? 'candle' : 'rolling 24-hour'} volume chart`} onPointerMove={event => { const bounds = event.currentTarget.getBoundingClientRect(), at = first + Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) * (last - first); const index = points.findIndex(point => point[0] >= at); setSelected(index < 0 ? points.length - 1 : index); }} onPointerLeave={() => setSelected(null)}>
      {[28, 88, 148].map(value => <line key={value} x1="22" x2="738" y1={value} y2={value} className="chart-gridline" />)}
      {volumes.map(([at, value]) => <rect key={at} x={x(at)} y={204 - Number(value) / maxVolume * 36} width={Math.max(1, 600 / volumes.length)} height={Number(value) / maxVolume * 36} className="chart-volume" />)}
      {mode === 'candles' ? candles.map(row => { const open = y(row[1]), close = y(row[4]), color = BigInt(row[4]) >= BigInt(row[1]) ? 'var(--lime)' : '#e69ba6'; return <g key={row[0]} stroke={color} fill={color}><line x1={x(row[0])} x2={x(row[0])} y1={y(row[2])} y2={y(row[3])} /><rect x={x(row[0]) - Math.max(1, 400 / candles.length) / 2} y={Math.min(open, close)} width={Math.max(1, 400 / candles.length)} height={Math.max(1, Math.abs(close - open))} /></g>; }) : segments.map((segment, i) => <polyline key={i} points={segment.map(([at, value]) => `${x(at)},${y(value)}`).join(' ')} fill="none" stroke="var(--violet)" strokeWidth="2" />)}
      {focus && <line x1={x(focus[0])} x2={x(focus[0])} y1="22" y2="204" className="chart-crosshair" />}
    </svg><div className="chart-axis"><span>{new Date(first).toLocaleDateString()}</span><span>{chart.volumeKind === 'candle' ? 'Candle trading volume' : 'Rolling 24h volume · not per-candle volume'}</span><span>{new Date(last).toLocaleDateString()}</span></div>{asset.startsWith('solana.') && <p className="fine-print">Empty trading intervals remain gaps. Token pool data is separate from Phoenix.</p>}</>}
  </section>;
}

export function CoinGeckoSignalFields({ condition, onChange }: { condition: Condition; onChange: (patch: Partial<Condition>) => void }) {
  const data = useContext(Context), signal = parseCoinGeckoSignal(condition.key);
  const [draft, setDraft] = useState<{ metric: CoinGeckoMetric; asset: string; window: CoinGeckoWindow; reference: string }>({ metric: 'volume_change', asset: '', window: '24h', reference: '' });
  const { metric, asset, window, reference } = signal ? { ...signal, reference: signal.reference ?? '' } : draft;
  const sources = metric === 'liquidity' ? data.tokenMappings : data.mappings;
  function update(input: { metric?: CoinGeckoMetric; asset?: string; window?: CoinGeckoWindow; reference?: string }) {
    const next = { metric, asset, window, reference, ...input };
    setDraft(next);
    try { onChange({ key: coingeckoSignalKey({ metric: next.metric, asset: next.asset, window: next.window, ...(next.metric === 'relative_performance' && next.reference ? { reference: next.reference } : {}) }), measure: 'level', windowMs: undefined }); }
    catch { onChange({ key: '', measure: 'level', windowMs: undefined }); }
  }
  return <div className="coingecko-signal-fields"><label>Market intelligence<select name="coingecko-metric" value={metric} onChange={event => { const value = coingeckoMetricSchema.parse(event.target.value); update({ metric: value, asset: '', reference: '', window: '24h' }); }}>{Object.entries(coingeckoMetrics).map(([value, info]) => <option key={value} value={value}>{info.label}</option>)}</select></label><label>{metric === 'liquidity' ? 'Exact Solana token' : 'Reference asset'}<SearchableSelect label="CoinGecko asset" value={asset} options={sources.map(item => ({ value: item.asset, label: `${item.symbol} · ${item.name}`, detail: item.asset.startsWith('rwa.') ? 'CoinGecko · tokenized reference' : item.asset.startsWith('solana.') ? 'CoinGecko · exact Solana token' : 'CoinGecko reference', symbol: item.symbol, imageUrl: data.markets.find(market => market.asset === item.asset)?.imageUrl }))} onChange={value => update({ asset: value })} /></label>{metric !== 'liquidity' && <label>Historical window<select name="coingecko-window" value={window} onChange={event => update({ window: coingeckoWindowSchema.parse(event.target.value) })}><option value="24h">24 hours</option><option value="7d">7 days</option></select></label>}{metric === 'relative_performance' && <label>Compare with<SearchableSelect label="Comparison asset" value={reference} options={data.mappings.filter(item => item.asset !== asset).map(item => ({ value: item.asset, label: `${item.symbol} · ${item.name}`, symbol: item.symbol }))} onChange={value => update({ reference: value })} /></label>}<p className="fine-print">{coingeckoMetrics[metric].description} {metric === 'liquidity' ? 'Provider timestamp unavailable; freshness uses actual receipt time.' : 'Uses the latest complete historical window and fresh reference data.'}</p>{data.loading ? <p className="fine-print" role="status">Loading verified reference assets…</p> : data.error && <p className="amber-text" role="status">{data.error}</p>}</div>;
}
export { coingeckoSignalLabel };

const predictionReferences = [
  { eventId: 'POLY-89502', title: 'What price will Bitcoin hit in 2026?', asset: 'coin.bitcoin' },
  { eventId: 'POLY-89519', title: 'What price will Ethereum hit in 2026?', asset: 'coin.ethereum' },
  { eventId: 'POLY-89525', title: 'What price will Solana hit in 2026?', asset: 'coin.solana' },
] as const;
export function predictionReferenceAsset(market: { eventId?: string | null; eventTitle?: string | null }): string | null {
  return predictionReferences.find(item => item.eventId === market.eventId && item.title === market.eventTitle)?.asset ?? null;
}
