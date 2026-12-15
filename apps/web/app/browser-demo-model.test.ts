import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { browserDemoReducer, createBrowserDemo, demoLimits, evaluateBrowserDemo } from './browser-demo-model.ts';

const next = (state: ReturnType<typeof createBrowserDemo>) => browserDemoReducer(state, { type: 'next' });

describe('wallet-free illustrative demo', () => {
  it('evaluates the weighted signals using the shared engine and enters only after all conditions pass', () => {
    let state = createBrowserDemo();
    expect(evaluateBrowserDemo(state).index).toMatchObject({ valid: true, value: '2800' });
    expect(evaluateBrowserDemo(state).entry.truth).toBe('false');
    expect(evaluateBrowserDemo(state).quantityMicroBtc).toBe(0);
    state = next(state);
    expect(state.stage).toBe('entry_pending');
    expect(evaluateBrowserDemo(state).index).toMatchObject({ valid: true, value: '3800' });
    expect(evaluateBrowserDemo(state).entry.truth).toBe('true');
    expect(evaluateBrowserDemo(state).quantityMicroBtc).toBe(0);
    state = next(state);
    expect(state.stage).toBe('position_open');
    expect(evaluateBrowserDemo(state).quantityMicroBtc).toBe(6000);
  });

  it('completes entry and reduce-only exit with one entry and no automatic rearming', () => {
    let state = createBrowserDemo();
    for (let i = 0; i < 4; i++) state = next(state);
    expect(state.stage).toBe('completed');
    expect(evaluateBrowserDemo(state).quantityMicroBtc).toBe(0);
    expect(state.history.map(event => event.title)).toEqual(['Monitoring', 'Entry conditions met', 'Simulated entry filled', 'Exit condition met', 'Simulated exit filled']);
    expect(next(state)).toBe(state);
    expect(browserDemoReducer(state, { type: 'reset' })).toEqual(createBrowserDemo());
  });

  it('keeps filled entry completed when its original thresholds stop passing or signals become stale', () => {
    let state = createBrowserDemo();
    expect(evaluateBrowserDemo(state).entryCompleted).toBe(false);
    state = next(state);
    expect(evaluateBrowserDemo(state).entryCompleted).toBe(false);
    state = next(state);
    expect(evaluateBrowserDemo(state).entryCompleted).toBe(true);
    state = next(state);
    expect(evaluateBrowserDemo(state).entry.truth).toBe('false');
    expect(evaluateBrowserDemo(state).entryCompleted).toBe(true);
    state = browserDemoReducer(state, { type: 'stale' });
    expect(evaluateBrowserDemo(state).entry.truth).toBe('unknown');
    expect(evaluateBrowserDemo(state).entryCompleted).toBe(true);
    state = browserDemoReducer(state, { type: 'refresh' });
    state = next(state);
    expect(state.stage).toBe('completed');
    expect(evaluateBrowserDemo(state).entryCompleted).toBe(true);
    expect(evaluateBrowserDemo(browserDemoReducer(state, { type: 'reset' })).entryCompleted).toBe(false);
  });

  it('includes optional bounded add and reduce-only trim, then prioritizes exit', () => {
    let state = browserDemoReducer(createBrowserDemo(), { type: 'toggle-resizing' });
    for (let i = 0; i < 3; i++) state = next(state);
    expect(state.stage).toBe('added');
    expect(evaluateBrowserDemo(state).quantityMicroBtc).toBe(8000);
    expect(browserDemoReducer(state, { type: 'toggle-resizing' })).toBe(state);
    state = next(state);
    expect(state.stage).toBe('trimmed');
    expect(evaluateBrowserDemo(state).quantityMicroBtc).toBe(6000);
    state = next(state);
    expect(state.stage).toBe('exit_pending');
    expect(evaluateBrowserDemo(state).exit.truth).toBe('true');
    state = next(state);
    expect(state.stage).toBe('completed');
    expect(evaluateBrowserDemo(state).quantityMicroBtc).toBe(0);
    expect(state.history.filter(event => event.kind === 'fill')).toHaveLength(3);
  });

  it.each([0, 1, 2, 3, 4, 5])('blocks stale observations at lifecycle step %i and resumes without losing the position', step => {
    let state = browserDemoReducer(createBrowserDemo(), { type: 'toggle-resizing' });
    for (let i = 0; i < step; i++) state = next(state);
    const position = evaluateBrowserDemo(state).quantityMicroBtc;
    state = browserDemoReducer(state, { type: 'stale' });
    const evaluation = evaluateBrowserDemo(state);
    expect(evaluation.index.valid).toBe(false);
    expect(evaluation.entry.truth).toBe('unknown');
    expect(evaluation.exit.truth).toBe('unknown');
    expect(evaluation.quantityMicroBtc).toBe(position);
    expect(next(state)).toBe(state);
    const resumed = browserDemoReducer(state, { type: 'refresh' });
    expect(next(resumed).stage).not.toBe(state.stage);
  });

  it('keeps contemporary synthetic prices and every position within the displayed USDC exposure authorization', () => {
    let state = browserDemoReducer(createBrowserDemo(), { type: 'toggle-resizing' });
    expect(BigInt(demoLimits.collateralUsdMicros) * BigInt(demoLimits.maxLeverageBps) / 10000n).toBe(BigInt(demoLimits.maxExposureUsdMicros));
    let previousQuantity = 0;
    for (let i = 0; i <= 6; i++) {
      const current = evaluateBrowserDemo(state);
      expect(BigInt(current.priceMicros)).toBeGreaterThanOrEqual(46000000000n);
      expect(BigInt(current.priceMicros)).toBeLessThanOrEqual(47000000000n);
      const exposure = BigInt(current.quantityMicroBtc) * BigInt(current.priceMicros) / 1_000_000n;
      expect(exposure).toBeLessThanOrEqual(BigInt(demoLimits.maxExposureUsdMicros));
      if (current.quantityMicroBtc > previousQuantity) {
        const orderExposure = BigInt(current.quantityMicroBtc - previousQuantity) * BigInt(current.priceMicros) / 1_000_000n;
        expect(orderExposure).toBeLessThanOrEqual(BigInt(demoLimits.perOrderUsdMicros));
      }
      previousQuantity = current.quantityMicroBtc;
      if (state.stage === 'added') expect(current.add.truth).toBe('true');
      if (state.stage === 'trimmed') expect(current.trim.truth).toBe('true');
      state = next(state);
    }
    expect(state.stage).toBe('completed');
  });

  it('explains stale blocking and recovery without duplicating repeated controls', () => {
    const paused = browserDemoReducer(createBrowserDemo(), { type: 'stale' });
    expect(paused.history.at(-1)?.title).toBe('Execution paused');
    expect(browserDemoReducer(paused, { type: 'stale' })).toBe(paused);
    const recovered = browserDemoReducer(paused, { type: 'refresh' });
    expect(recovered.history.at(-1)?.title).toBe('Fresh signals restored');
    expect(browserDemoReducer(recovered, { type: 'refresh' })).toBe(recovered);
  });

  it('keeps illustrative execution isolated from APIs, credentials and live persistence', () => {
    for (const file of ['./browser-demo-model.ts', './browser-demo.tsx']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source).not.toMatch(/\bfetch\s*\(|\/api\/|localStorage|sessionStorage|@ellipsis|@solana|signTransaction|sendTransaction|DELEGATE_MASTER_KEY|process\.env/);
    }
  });
});
