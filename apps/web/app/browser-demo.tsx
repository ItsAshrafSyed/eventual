'use client';

import { useEffect, useReducer, useState } from 'react';
import { browserDemoReducer, createBrowserDemo, demoSignals, evaluateBrowserDemo, nextDemoAction } from './browser-demo-model';
import type { Truth } from '../../../packages/core/src/index.ts';
import './browser-demo.css';

function truthLabel(truth: Truth) {
  return truth === 'true' ? 'Met' : truth === 'false' ? 'Waiting' : 'Blocked';
}

export function BrowserDemo({ onCustomize }: { onCustomize: () => void }) {
  const [state, dispatch] = useReducer(browserDemoReducer, undefined, createBrowserDemo);
  const [playing, setPlaying] = useState(false);
  const current = evaluateBrowserDemo(state);
  const completed = state.stage === 'completed';
  const running = playing && !completed && !state.stale;
  const exitActive = current.quantityMicroBtc > 0 || completed;
  const dollars = (micros: string) => (Number(micros) / 1_000_000).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => dispatch({ type: 'next' }), 3000);
    return () => clearInterval(timer);
  }, [running]);

  function play() {
    if (completed) dispatch({ type: 'reset' });
    setPlaying(!running || completed);
  }

  return <section className="browser-demo" aria-label="Interactive thesis simulation">
    <div className="bd-disclosure"><span className="bd-sim-dot" /> Illustrative simulation <span>· Synthetic prices and fills. No orders sent.</span></div>
    <div className="bd-title"><div><p className="bd-eyebrow">PREDICTION → THESIS → POSITION</p><h3>BTC downside hedge</h3><p>Short BTC when prediction odds and price agree.</p></div><span className={`bd-state ${state.stale ? 'bd-state-blocked' : ''}`} role="status">{state.stale ? 'Blocked · stale signals' : current.label}</span></div>

    <div className="bd-controls">
      <button className="primary-button" onClick={play} disabled={state.stale}>{completed ? 'Replay demo' : running ? 'Pause demo' : 'Play demo · 20 sec'}</button>
      <button className="secondary-button" onClick={() => { setPlaying(false); dispatch({ type: 'next' }); }} disabled={completed || state.stale}>{nextDemoAction(state)} <span aria-hidden="true">→</span></button>
      <button className="text-button" onClick={() => { setPlaying(false); dispatch({ type: 'reset' }); }}>Reset</button>
    </div>

    <div className="bd-signal-panel">
      <div className="bd-score"><span>Downside index</span><strong>{current.index.valid ? (Number(current.index.value) / 100).toFixed(1) : '—'}<small>/ 100</small></strong><span>50 / 30 / 20 weighted score</span><div className="bd-score-track" aria-hidden="true"><span style={{ width: current.index.valid ? `${Number(current.index.value) / 100}%` : '0%' }} /></div></div>
      <div className="bd-signals">{demoSignals.map((signal, i) => <div className="bd-signal" key={signal.marketId}><span>{signal.label}<small>YES · {signal.weightBps / 100}% weight</small></span><span><strong>{state.stale ? '—' : `${(current.probabilities[i] ?? 0) / 100}%`}</strong><small>{state.stale ? 'Stale' : `${((current.probabilities[i] ?? 0) * signal.weightBps / 1_000_000).toFixed(1)} points`}</small></span></div>)}</div>
    </div>

    <div className="bd-rules">
      <div><h4>Enter short <span>ALL CONDITIONS</span></h4>{[
        'Downside index at least 30',
        'BTC below $40k odds at least 45%',
        'BTC price at most $100,000',
      ].map((label, i) => <div className="bd-rule" key={label}><span>{label}</span><span className={`bd-truth bd-truth-${current.entry.conditions[i]?.truth ?? 'unknown'}`}>{truthLabel(current.entry.conditions[i]?.truth ?? 'unknown')}</span></div>)}</div>
      <div><h4>Exit <span>REDUCE ONLY</span></h4><div className="bd-rule"><span>Downside index at most 20</span><span className={`bd-truth bd-truth-${exitActive ? current.exit.truth : 'inactive'}`}>{exitActive ? truthLabel(current.exit.truth) : 'After entry'}</span></div><div className="bd-position"><span>Illustrative position</span><strong>{current.quantityMicroBtc > 0 ? `Short ${current.quantityMicroBtc / 1_000_000} BTC` : 'Flat'}</strong><small>BTC {state.stale ? 'price unavailable' : dollars(current.priceMicros)}</small></div></div>
    </div>

    <div className="bd-options"><label><input name="demo-resizing" type="checkbox" checked={state.resizing} disabled={state.stage !== 'monitoring'} onChange={() => dispatch({ type: 'toggle-resizing' })} /> Include add & trim</label><button className="text-button" disabled={completed} onClick={() => dispatch({ type: state.stale ? 'refresh' : 'stale' })}>{state.stale ? 'Restore signals' : 'Test stale signals'}</button></div>
    {state.stale && <p className="bd-warning" role="alert">Signals are stale. Execution is paused until fresh observations return.</p>}

    <div className="bd-history"><h4>Why each action happened <span>SIMULATED HISTORY</span></h4><ol>{state.history.map((event, i) => <li key={`${i}-${event.title}`} className={`bd-event bd-event-${event.kind}`}><span className="bd-event-number" aria-hidden="true">{i + 1}</span><div><strong>{event.title}</strong><p>{event.detail}</p></div></li>)}</ol></div>
    <div className="bd-footer"><details><summary>About this simulation</summary><p>This browser example runs Eventual’s integer index and condition engine with illustrative observations. Orders and fills are illustrative, with no wallet, balance, transaction or blockchain simulation. The native Phoenix test environment is separate from this demo and live trading.</p></details><button className="text-button" onClick={onCustomize}>Customize this thesis <span aria-hidden="true">→</span></button></div>
  </section>;
}
