import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { browserDemoReducer, createBrowserDemo, evaluateBrowserDemo } from './browser-demo-model.ts';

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
    expect(evaluateBrowserDemo(state).quantityMicroBtc).toBe(3000);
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

  it('includes optional bounded add and reduce-only trim, then prioritizes exit', () => {
    let state = browserDemoReducer(createBrowserDemo(), { type: 'toggle-resizing' });
    for (let i = 0; i < 3; i++) state = next(state);
    expect(state.stage).toBe('added');
    expect(evaluateBrowserDemo(state).quantityMicroBtc).toBe(4000);
    expect(browserDemoReducer(state, { type: 'toggle-resizing' })).toBe(state);
    state = next(state);
    expect(state.stage).toBe('trimmed');
    expect(evaluateBrowserDemo(state).quantityMicroBtc).toBe(3000);
    state = next(state);
    expect(state.stage).toBe('exit_pending');
    expect(evaluateBrowserDemo(state).exit.truth).toBe('true');
    state = next(state);
    expect(state.stage).toBe('completed');
    expect(evaluateBrowserDemo(state).quantityMicroBtc).toBe(0);
    expect(state.history.filter(event => event.kind === 'fill')).toHaveLength(3);
  });

  it.each([0, 1, 2, 3])('blocks stale observations at lifecycle step %i and resumes without losing the position', step => {
    let state = createBrowserDemo();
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

  it('keeps illustrative execution isolated from APIs, credentials and live persistence', () => {
    for (const file of ['./browser-demo-model.ts', './browser-demo.tsx']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source).not.toMatch(/\bfetch\s*\(|\/api\/|localStorage|sessionStorage|@ellipsis|@solana|signTransaction|sendTransaction|DELEGATE_MASTER_KEY|process\.env/);
    }
  });
});
