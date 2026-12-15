# Guided product demo

This local polish pass composes existing research charts, the core historical replay engine, backtest metrics and the browser execution illustration. Explore, Templates and How it works all link to the same four-stage tour. Navigation, authorization and execution architecture are unchanged.

## Evidence and replay

- Research uses the exact outcome `POLY-1339768`, Bitcoin below $40,000 in 2026, and the existing verified three-market downside basket. Recorded on December 13, 2026. All normalized observations remain in the downloadable artifact.
- Standalone reactions have 18, 17 and 8 independent samples for 1h, 4h and 24h. Signed medians are −0.35%, −0.17% and +0.415%. These are associations, not causal or predictive claims.
- The original standalone replay is retained as evidence, including its loss: −0.16% net return, 1.35% drawdown and one completed trade. The guided build stage adds explicit optional resizing; its current replay is recalculated with those rules and can differ from the original baseline.
- Volume, volatility and BTC-versus-ETH filters are optional. ETH comparison history was separately captured read-only on December 14. Both capture dates and file hashes are disclosed. No odds, prices or results are synthesized in the historical stages.
- The final automation stage is a separate illustrative BTC hedge with synthetic signals and fills. It defaults to add/trim, pauses briefly on a stale signal during playback, and ends flat. Native simulation and mainnet fills are not claimed by this browser tour.

Regenerate and verify the static evidence without provider access:

```sh
node scripts/prepare-guided-demo.mts
node scripts/prepare-guided-demo.mts --check
```

The script recalculates historical reactions and the baseline backtest with the shared engine, checks outcomes against the original evidence, and writes `apps/web/public/demo-evidence.json`. The source fixtures remain separate from live observations. Refreshing the ETH supplement explicitly uses `node --env-file=.env probes/guided-demo-reference.mts`; it performs no wallet or RPC actions.

## Coverage and provider recovery

Backtesting offers an explicit available-overlap recommendation alongside full 7/30-day lookbacks. Bounds derive only from joint historical evaluability, including momentum and CoinGecko warmup. At least 24 evaluable reference intervals are required. Interior gaps remain unknown. No window is selected by profitability, and no signed policy is modified.

The shared Jupiter scheduler keeps featured Bitcoin and active Fed event quotes warm only after 15 seconds without a refresh. This avoids duplicating fresh discovery results. Background priority is below wallet views and armed/open theses. Existing retry headers, request pacing, quote validation and execution freshness are unchanged.

Historical prewarm is bounded to one canonical BTC outcome at most every ten minutes, uses existing provider caches and low-priority Jupiter metadata requests, and respects longer provider cooldowns. Research can reuse a successfully normalized reference series for up to one minute during a temporary cooldown. This cache never enters the execution observation store or changes timestamps.

## Safety and local review

Use `scripts/intelligence-preview.mts` with a production frontend on port 3001 and API port 8790. That API constructs no execution, account provisioning or owner transaction services. This pass does not push, deploy, sign policies, authorize delegation or submit transactions.

Acceptance on December 14, 2026: 575 tests across 44 files passed, together with type checking, lint, production build and reproducible evidence verification. A fresh read-only API replay with the recommended overlap returned 719 jointly evaluable reference intervals, entry and exit, −0.16% estimated net return and zero unknown monitoring cycles. This is reference-price simulation, not live execution.

Chrome review covered desktop and 390px mobile research, reaction horizons, reverse lookup, strategy variants, recorded filter replay, all four tour stages, automatic transitions, replay and completed flat execution. Weighted customization was exercised through wallet-free index saving; entry, add, trim and exit all retained the new immutable version. Mobile layout fixes keep the stage navigation visible and constrain add/trim checkbox sizing. An independent code review found and verified fixes for index attachment, pause/resume and exported dataset hashing.
