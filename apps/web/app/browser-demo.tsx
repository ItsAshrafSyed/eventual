'use client';

import { useEffect, useReducer, useRef, useState } from 'react';
import { browserDemoReducer, createBrowserDemo, demoLimits, demoSignals, evaluateBrowserDemo, nextDemoAction } from './browser-demo-model';
import type { Truth } from '../../../packages/core/src/index.ts';
import './browser-demo.css';

function truthLabel(truth: Truth) {
  return truth === 'true' ? 'Met' : truth === 'false' ? 'Waiting' : 'Blocked';
}
function dollars(micros: string) {
  return (Number(micros) / 1_000_000).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
}

export function BrowserDemo({ onCustomize, guided = false, autoplay = false, onComplete }: { onCustomize: () => void; guided?: boolean; autoplay?: boolean; onComplete?: () => void }) {
  const [state, dispatch] = useReducer(browserDemoReducer, undefined, () => ({ ...createBrowserDemo(), resizing: guided }));
  const [playing, setPlaying] = useState(autoplay);
  const timeline = useRef<HTMLOListElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const current = evaluateBrowserDemo(state);
  const completed = state.stage === 'completed';
  const running = playing && !completed && !state.stale;
  const exitActive = current.quantityMicroBtc > 0 || completed;
  const added = state.history.some(event => event.title === 'Simulated add filled');
  const trimmed = state.history.some(event => event.title === 'Simulated trim filled');
  const exposureMicros = (BigInt(current.priceMicros) * BigInt(current.quantityMicroBtc) / 1_000_000n).toString();

  useEffect(() => { setPlaying(autoplay); }, [autoplay]);
  useEffect(() => { if (completed) onComplete?.(); }, [completed, onComplete]);
  useEffect(() => {
    if (!guided || !playing || state.stage !== 'added') return;
    dispatch({ type: 'stale' });
    const timer = setTimeout(() => dispatch({ type: 'refresh' }), 3000);
    return () => clearTimeout(timer);
  }, [guided, playing, state.stage]);

  useEffect(() => { title.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => dispatch({ type: 'next' }), 3000);
    return () => clearInterval(timer);
  }, [running]);
  useEffect(() => {
    if (timeline.current) timeline.current.scrollTop = timeline.current.scrollHeight;
  }, [state.history.length]);

  function play() {
    if (completed) { dispatch({ type: 'reset' }); if (guided) dispatch({ type: 'toggle-resizing' }); }
    setPlaying(!running || completed);
  }
  function rule(label: string, truth: Truth | 'inactive' | 'done', inactiveLabel = 'After entry') {
    return <div className={`bd-rule ${truth === 'true' ? 'bd-rule-met' : ''}`} key={label}><span>{label}</span><span className={`bd-truth bd-truth-${truth}`}>{truth === 'done' ? '✓ Completed' : truth === 'inactive' ? inactiveLabel : truthLabel(truth)}</span></div>;
  }

  return <section className="browser-demo" aria-label="Interactive thesis simulation">
    <div className="bd-disclosure"><span className="bd-sim-dot" /> Illustrative simulation <span>· Synthetic prices and fills. No orders sent.{guided ? ' Separate execution scenario; historical replay ends above.' : ''}</span></div>
    <div className="bd-title"><div><p className="bd-eyebrow">PREDICTION → THESIS → POSITION</p><h1 ref={title} tabIndex={-1}>BTC downside hedge</h1><p>Short BTC when prediction odds and price agree.</p></div><button className="secondary-button" onClick={onCustomize}>{guided ? 'Customize researched thesis' : 'Customize this thesis'} <span aria-hidden="true">↗</span></button></div>

    <div className="bd-playback">
      <div className="bd-controls"><button className="primary-button" onClick={play} disabled={state.stale}>{completed ? 'Replay demo' : running ? 'Pause demo' : 'Play demo · 20 sec'}</button><button className="secondary-button" onClick={() => { setPlaying(false); dispatch({ type: 'next' }); }} disabled={completed || state.stale}>{nextDemoAction(state)} <span aria-hidden="true">→</span></button><button className="text-button" onClick={() => { setPlaying(false); dispatch({ type: 'reset' }); if (guided) dispatch({ type: 'toggle-resizing' }); }}>Reset</button></div>
      <span className={`bd-state ${state.stale ? 'bd-state-blocked' : ''}`} role="status">{state.stale ? 'Blocked · stale signals' : current.label}</span>
    </div>

    <div className="bd-layout"><div className="bd-workspace">
      <div className="bd-snapshot">
        <div className="bd-score"><span>Prediction index score</span><strong>{current.index.valid ? (Number(current.index.value) / 100).toFixed(1) : '—'}<small>/ 100</small></strong><div className="bd-score-track" aria-hidden="true"><span style={{ width: current.index.valid ? `${Number(current.index.value) / 100}%` : '0%' }} /></div></div>
        <div className={`bd-position ${current.entryCompleted ? 'bd-position-executed' : ''}`} key={state.stage} aria-live="polite"><span>Illustrative position{current.entryCompleted && <b>{current.label}</b>}</span><strong>{current.quantityMicroBtc > 0 ? `Short ${current.quantityMicroBtc / 1_000_000} BTC` : 'Flat'}</strong><small>{state.stale ? 'Current exposure unavailable' : `${dollars(exposureMicros)} exposure`} · BTC {state.stale ? 'unavailable' : dollars(current.priceMicros)}</small></div>
      </div>
      <div className="bd-signals">{demoSignals.map((signal, i) => <div className="bd-signal" key={signal.marketId}><span>{signal.label}<small>YES · {signal.weightBps / 100}% weight</small></span><span><strong>{state.stale ? '—' : `${(current.probabilities[i] ?? 0) / 100}%`}</strong><small>{state.stale ? 'Stale' : `${((current.probabilities[i] ?? 0) * signal.weightBps / 1_000_000).toFixed(1)} points`}</small></span></div>)}</div>
      <div className="bd-rules">
        <div><h2>Enter short <span>ALL CONDITIONS</span></h2>{[
          'Downside index ≥ 30', 'BTC below $40k odds ≥ 45%', 'BTC price ≤ $46,800',
        ].map((label, i) => rule(label, current.entryCompleted ? 'done' : current.entry.conditions[i]?.truth ?? 'unknown'))}</div>
        <div><h2>Exit <span>REDUCE ONLY</span></h2>{rule('Downside index ≤ 20', completed ? 'done' : exitActive ? current.exit.truth : 'inactive')}
          <h2 className="bd-resize-title">Optional resizing <span>AFTER ENTRY</span></h2>{rule('Add 0.002 BTC when index ≥ 45', added ? 'done' : state.resizing && exitActive ? current.add.truth : 'inactive', state.resizing ? 'After entry' : 'Off')}{rule('Trim 0.002 BTC when index ≤ 36', trimmed ? 'done' : state.resizing && exitActive ? current.trim.truth : 'inactive', state.resizing ? 'After entry' : 'Off')}</div>
      </div>
      <div className="bd-options"><label><input name="demo-resizing" type="checkbox" checked={state.resizing} disabled={state.stage !== 'monitoring'} onChange={() => dispatch({ type: 'toggle-resizing' })} /> Include add & trim</label><button className="text-button" disabled={completed} onClick={() => dispatch({ type: state.stale ? 'refresh' : 'stale' })}>{state.stale ? 'Restore signals' : 'Test stale signals'}</button></div>
      {state.stale && <p className="bd-warning" role="alert">Signals are stale. Execution is paused until fresh observations return.</p>}
    </div>

    <aside className="bd-timeline"><div className="bd-authorized"><span className="bd-eyebrow">ILLUSTRATIVE AUTHORIZATION</span><dl><div><dt>USDC collateral</dt><dd>{dollars(demoLimits.collateralUsdMicros)}</dd></div><div><dt>Exposure limit</dt><dd>{dollars(demoLimits.maxExposureUsdMicros)} · {demoLimits.maxLeverageBps / 10000}× max</dd></div><div><dt>Per-order limit</dt><dd>{dollars(demoLimits.perOrderUsdMicros)}</dd></div></dl><p>Wallet offline. Monitoring and delegated execution are designed to continue after authorization.</p></div>
      <div className="bd-history"><h2>Execution timeline <span>ILLUSTRATIVE</span></h2><ol ref={timeline} aria-live="polite" aria-relevant="additions">{state.history.map((event, i) => <li key={`${i}-${event.title}`} className={`bd-event bd-event-${event.kind}`}><span className="bd-event-number" aria-hidden="true">{i + 1}</span><div><strong>{event.title}</strong><p>{event.detail}</p></div></li>)}</ol></div>
    </aside></div>
    <div className="bd-footer"><details><summary>Simulation & authorization boundaries</summary><p>This demo uses synthetic signals, prices and fills. It does not use your wallet or submit trades. Live trading requires your signed policy, USDC funding and delegation.</p><p>Live policies are enforced by Eventual’s backend. Phoenix delegation permits broader actions, including parent trading and collateral transfers between your accounts. Eventual’s narrower limits are not enforced by an on-chain policy program. Exits are reduce-only; a completed thesis never automatically reactivates.</p></details></div>
  </section>;
}
