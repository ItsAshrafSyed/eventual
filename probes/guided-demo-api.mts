import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { BacktestReport } from '../apps/server/src/research.ts';

const base = 'http://127.0.0.1:8790/api';
const status = await (await fetch(`${base}/status`)).json() as { executionEnabled: boolean; ownerSubmissionEnabled: boolean };
assert.equal(status.executionEnabled, false); assert.equal(status.ownerSubmissionEnabled, false);
const evidence = JSON.parse(readFileSync(new URL('../apps/web/public/demo-evidence.json', import.meta.url), 'utf8')) as { backtest: BacktestReport };
const response = await fetch(`${base}/research/backtest`, { method: 'POST', headers: { origin: 'http://localhost:3001', 'content-type': 'application/json' }, body: JSON.stringify({ ...evidence.backtest.input, simulationLifetimeMs: 30 * 86400000, useAvailablePeriod: true }), signal: AbortSignal.timeout(180000) });
const result = await response.json() as BacktestReport;
assert.equal(response.status, 200, JSON.stringify(result)); assert.equal(result.result.status, 'complete');
assert.ok(result.recommendedPeriod && result.recommendedPeriod.evaluableCycles >= 24);
assert.equal(result.dataset.startAt, result.recommendedPeriod.startAt); assert.equal(result.dataset.endAt, result.recommendedPeriod.endAt);
assert.ok(result.requestedPeriod.startAt <= result.dataset.startAt && result.requestedPeriod.endAt >= result.dataset.endAt);
console.log(JSON.stringify({ verifiedAt: new Date().toISOString(), actualProviderHistory: true, recommendedPeriod: result.recommendedPeriod, actions: result.result.timeline.map(event => event.action), netReturnBps: result.result.netReturnBps, unknownCycles: result.result.unknownCycles, datasetHash: result.datasetHash, executionEnabled: false, transactions: 0 }, null, 2));
