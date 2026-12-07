import { computeIndex, evaluateGroup } from '../../../packages/core/src/index.ts';
import type { ConditionGroup, IndexDefinition, Observation } from '../../../packages/core/src/index.ts';

export const demoSignals = [
  { marketId: 'illustrative-btc-40k', label: 'BTC below $40,000', weightBps: 5000 },
  { marketId: 'illustrative-btc-35k', label: 'BTC below $35,000', weightBps: 3000 },
  { marketId: 'illustrative-btc-30k', label: 'BTC below $30,000', weightBps: 2000 },
];
const definition: IndexDefinition = {
  name: 'BTC downside index',
  constituents: demoSignals.map(signal => ({ marketId: signal.marketId, weightBps: signal.weightBps, inverted: false })),
};
export const demoEntry: ConditionGroup = { operator: 'AND', conditions: [
  { kind: 'index', key: 'illustrative-downside', measure: 'level', operator: 'gte', threshold: '3000' },
  { kind: 'probability', key: 'illustrative-btc-40k', measure: 'level', operator: 'gte', threshold: '4500' },
  { kind: 'mark', key: 'illustrative-BTC', measure: 'level', operator: 'lte', threshold: '100000000000' },
] };
export const demoExit: ConditionGroup = { operator: 'AND', conditions: [
  { kind: 'index', key: 'illustrative-downside', measure: 'level', operator: 'lte', threshold: '2000' },
] };

type Stage = 'monitoring' | 'entry_pending' | 'position_open' | 'added' | 'trimmed' | 'exit_pending' | 'completed';
export type DemoEvent = { title: string; detail: string; kind: 'signal' | 'pending' | 'fill' | 'completed' };
export type BrowserDemoState = {
  stage: Stage;
  resizing: boolean;
  stale: boolean;
  history: DemoEvent[];
};
export type BrowserDemoAction = { type: 'next' } | { type: 'reset' } | { type: 'toggle-resizing' } | { type: 'stale' } | { type: 'refresh' };

const initialEvent: DemoEvent = { title: 'Monitoring', detail: 'Wallet disconnected. Watching the index, prediction odds and BTC price.', kind: 'signal' };
export function createBrowserDemo(): BrowserDemoState {
  return { stage: 'monitoring', resizing: false, stale: false, history: [initialEvent] };
}

const frames: Record<Stage, { probabilities: number[]; priceMicros: string; quantityMicroBtc: number; label: string }> = {
  monitoring: { probabilities: [4000, 2000, 1000], priceMicros: '100500000000', quantityMicroBtc: 0, label: 'Monitoring' },
  entry_pending: { probabilities: [5000, 3000, 2000], priceMicros: '99500000000', quantityMicroBtc: 0, label: 'Entry executing' },
  position_open: { probabilities: [5000, 3000, 2000], priceMicros: '99500000000', quantityMicroBtc: 3000, label: 'Position open' },
  added: { probabilities: [6000, 4000, 3000], priceMicros: '99000000000', quantityMicroBtc: 4000, label: 'Position increased' },
  trimmed: { probabilities: [4700, 2700, 1700], priceMicros: '100000000000', quantityMicroBtc: 3000, label: 'Position reduced' },
  exit_pending: { probabilities: [2000, 1000, 500], priceMicros: '100500000000', quantityMicroBtc: 3000, label: 'Exit executing' },
  completed: { probabilities: [2000, 1000, 500], priceMicros: '100500000000', quantityMicroBtc: 0, label: 'Completed' },
};

export function evaluateBrowserDemo(state: BrowserDemoState) {
  const frame = frames[state.stage];
  // Synthetic observations remain inside this browser-only example and never enter a collector.
  const now = 1_000_000;
  const receivedAt = state.stale ? now - 21_000 : now;
  const observations = new Map<string, Observation>();
  demoSignals.forEach((signal, i) => observations.set(signal.marketId, {
    source: 'jupiter', key: signal.marketId, value: String(frame.probabilities[i] ?? 0), providerAt: null, receivedAt, valid: true,
  }));
  const index = computeIndex({ definition, observations, now });
  if (index.valid) observations.set('illustrative-downside', { source: 'index', key: 'illustrative-downside', ...index });
  observations.set('illustrative-BTC', { source: 'phoenix', key: 'illustrative-BTC', value: frame.priceMicros, providerAt: null, receivedAt, valid: true });
  const history = new Map([...observations].map(([key, observation]) => [key, [observation]]));
  return { ...frame, index, entry: evaluateGroup({ group: demoEntry, history, now }), exit: evaluateGroup({ group: demoExit, history, now }) };
}

const transitions: Record<Exclude<Stage, 'completed'>, { stage: Stage; event: DemoEvent }> = {
  monitoring: { stage: 'entry_pending', event: { title: 'Entry conditions met', detail: 'Index 38 ≥ 30, $40k odds 50% ≥ 45%, BTC $99,500 ≤ $100,000. Entry submitted in this illustration.', kind: 'pending' } },
  entry_pending: { stage: 'position_open', event: { title: 'Simulated entry filled', detail: 'Short 0.003 BTC at $99,500. Exit monitoring begins after the illustrative fill.', kind: 'fill' } },
  position_open: { stage: 'added', event: { title: 'Simulated add filled', detail: 'Index strengthens to 48 ≥ 45. Add 0.001 BTC at $99,000, within the illustrative $400 exposure limit.', kind: 'fill' } },
  added: { stage: 'trimmed', event: { title: 'Simulated trim filled', detail: 'Index softens to 35 ≤ 36. Reduce 0.001 BTC at $100,000. Remaining short 0.003 BTC.', kind: 'fill' } },
  trimmed: { stage: 'exit_pending', event: { title: 'Exit condition met', detail: 'Index falls to 14 ≤ 20. Reduce-only exit takes priority over any increase.', kind: 'pending' } },
  exit_pending: { stage: 'completed', event: { title: 'Simulated exit filled', detail: 'Close the remaining 0.003 BTC at $100,500, reduce-only. Position flat. This thesis will not rearm.', kind: 'completed' } },
};

export function browserDemoReducer(state: BrowserDemoState, action: BrowserDemoAction): BrowserDemoState {
  if (action.type === 'reset') return createBrowserDemo();
  if (action.type === 'toggle-resizing') return state.stage === 'monitoring' ? { ...state, resizing: !state.resizing } : state;
  if (action.type === 'stale') return { ...state, stale: true };
  if (action.type === 'refresh') return { ...state, stale: false };
  if (state.stage === 'completed' || state.stale) return state;
  const next = state.stage === 'position_open' && !state.resizing ? transitions.trimmed : transitions[state.stage];
  const projected = { ...state, stage: next.stage };
  const evaluation = evaluateBrowserDemo(projected);
  if (next.stage === 'entry_pending' && evaluation.entry.truth !== 'true') return state;
  if (next.stage === 'exit_pending' && evaluation.exit.truth !== 'true') return state;
  return { ...projected, history: [...state.history, next.event] };
}

export function nextDemoAction(state: BrowserDemoState): string {
  switch (state.stage) {
    case 'monitoring': return 'Raise downside odds';
    case 'entry_pending': return 'Simulate entry fill';
    case 'position_open': return state.resizing ? 'Strengthen the signal' : 'Lower downside odds';
    case 'added': return 'Soften the signal';
    case 'trimmed': return 'Lower downside odds';
    case 'exit_pending': return 'Simulate exit fill';
    case 'completed': return 'Completed';
  }
}
