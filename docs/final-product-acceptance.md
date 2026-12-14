# Final local product acceptance

This pass refines the existing prediction-first product. It adds no execution services and changes no signed policies, delegation permissions, live order logic or database schema. Nothing is pushed or deployed.

## Changes

- Historical asset comparisons and reverse discovery share a 1h / 4h / 24h selector. The default maximizes the number of assets with sufficient samples, preferring longer horizons on ties. Rankings use absolute median return, retain the signed result and sample count, and place unsupported results last. Supporting observations and chart markers follow the selected horizon.
- Research outcome choices show UTC closing date and Active or Historical status. A provider ID disambiguates choices whose displayed title, date and status still collide. Selection values remain exact Jupiter outcome IDs. Closed outcomes remain research-only; historical coverage does not establish live eligibility.
- Historical requests deduplicate in flight. Polymarket cooldowns honor full Retry-After values, including long deadlines, and retain cached reads. Research checks CoinGecko's existing shared cooldown before queuing reference reads. API retry metadata becomes an explicit browser countdown. No automatic retry loop or provider fallback is added.
- Discovery event and outcome order stays stable as live quotes update. Missing or stale current quotes stay unavailable, with receipt information in the tooltip. Templates use active outcomes, prefer fresh quotes and nearer closing dates, and explicitly distinguish waiting signals from unavailable examples.
- Backtest returns, drawdown, win rate, completed trades and holding period precede the equity chart. Coverage dates, per-signal evaluable intervals and unknown monitoring frequency have a separate section. Blocked actions retain exact reasons and trigger observations. Slippage-adjusted reference fills must also satisfy entry bounds. Simulated lifetime remains independent of live authorization.
- Disconnected Execution History includes a direct Connect wallet action. Authentication itself still moves no funds.
- Public market metadata uses negotiated gzip without dropping outcomes or resolution details. API keep-alive is 60 seconds rather than matching the five-second browser polling boundary. An unavailable session check retains the last verified workspace with a connection warning; a successful unauthenticated response still clears private state. Every private request remains server-authenticated.

## Verification

Final checks passed on December 14, 2026: `pnpm typecheck`, `pnpm test` (557 tests across 43 files), `pnpm lint`, `API_ORIGIN= API_PORT=8790 pnpm build` and `git diff --check`.

Production Chrome covered desktop and 390×741 mobile discovery, all six template prefills, exact four-hour research rules, explicit position direction, nested selector Escape/back behavior, wallet-free weighted index creation, local index retention across navigation, disconnected History and its wallet action, provider/trust guidance, and the complete illustrative entry/add/stale-block/trim/exit lifecycle. Desktop autoplay also finished flat with completed entry conditions. No new horizontal overflow was observed in the reviewed journeys.

The actual active `POLY-7704666` BTC outcome had eleven 1h samples, nine 4h samples and three 24h samples per available reference asset. The browser defaulted to 4h, showed signed rankings, and withheld 24h aggregates. Independent arithmetic checks recalculated 115 sample returns from entry/exit reference prices, checked non-overlap and recomputed displayed medians. Reverse discovery exposed supported 24h comparisons and correctly changed rankings and counts at 4h. Charts and downloaded evidence use real timestamps, not invented receipt times.

Research-to-builder replay preserved the exact BTC outcome and four-hour momentum rules. The final browser replay showed one hypothetical entry and reduce-only exit, a blocked out-of-bounds attempt, summary metrics before equity, explicit coverage, and five unknown evaluations out of 507 monitoring cycles. This particular illustrative strategy lost money in its reference simulation; no favorable result was fabricated. Live authorization lifetime remained separate.

`node probes/research-api.mts` verified an unfunded generated identity, single-use challenge rejection, an immutable three-market index, an unsigned strategy and real-history replay without modifying the saved definition or state. Execution, account reservation and owner submission stayed disabled. The probe creates only local read-only-runtime drafts, not transactions or policy signatures.

Wire verification preserved all 4,130 discovered outcomes: 13,638,349 decoded bytes became 229,808 gzip bytes through both the API and production proxy. This is one snapshot's payload measurement, not a production capacity benchmark. Collector caches, request deduplication, two concurrent research requests, bounded historical caches, provider pacing and backoff remain shared. Discovery does not promise fresh quotes for every outcome under a fixed provider budget.

Browser QA observed intermittent proxy resets before the transport changes. A five-second polling baseline and the final run each completed 64 reads without failures; the final frontend log contained no proxy reset. The keep-alive boundary is a qualified diagnosis, not proven by the failure-free baseline. Longer-duration and multi-user production reliability remain unestablished. Independent source review accepted the fixes and found no remaining P1/P2 issue in the reviewed scope. Provider cooldown behavior and cross-panel retry suppression were verified with deterministic fixtures rather than deliberately exhausting upstream limits.

## Local review

Use http://localhost:3001. The read-only API uses port 8790 and `data/eventual-intelligence-preview.sqlite`. It constructs no execution worker, owner operations or account provisioner. Existing provider credentials stay server-side in the ignored environment file.

## Limits

Historical analytics require exact provider matching, supported CoinGecko mappings and sufficient non-overlapping observations. A reference-price backtest is not a historical Phoenix execution or liquidation model. Related discovery remains a bounded exploratory cohort and does not establish causation. Browser-only drafts last for the open workspace session. Real-wallet funding, delegation and trading are outside this read-only acceptance pass.
