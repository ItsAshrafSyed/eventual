# Prediction-first local refinement

This pass keeps Phase 1 and Phase 2 in the existing client workspace. No live execution, signed-policy, delegation or reconciliation service was rewritten. Nothing was pushed or deployed.

## Product changes

- Explore is the landing page. Templates and My Theses complete the primary navigation.
- Prediction events lead discovery. For traders filters financial categories and verified asset relationships. All categories and historical events remain accessible.
- Event details contain outcome selection, live quote status, configurable reaction analysis, synchronized historical charts, sampled-event markers, asset comparisons and downloadable evidence.
- Research by asset provides searchable access to every supplied Phoenix market and the existing reverse research engine.
- Explore retains its filters and page while an event is open. Builder selection uses separate search state. Nested dialogs restore scroll position.
- Research preserves the exact outcome, measure, sign, threshold and time window. The builder displays four hours as four hours and requires a direction choice.
- Templates retain standalone probabilities, weighted indexes and price combinations. CoinGecko relative performance, volume and volatility and optional add/trim demonstrate the existing condition engine. Annual crypto baskets exclude weekly events. Unavailable public examples remain disabled rather than substituting an unrelated outcome.
- Index drafts can be saved in browser memory before authentication. Local level previews use actual constituent quotes. They do not manufacture momentum history. Before authorization, exact definitions become immutable server versions and every reference is rebound before the policy is constructed.
- Historical lookback and hypothetical replay lifetime are separate controls. The explicit 30-day replay default does not extend a live policy. Fees, slippage, funding, exposure caps, price bounds and post-expiry exit behavior remain visible and enforced by the reference simulation.
- How it works describes prediction discovery, CoinGecko research, construction, validation, authorization and monitoring. Provider and trust boundaries remain explicit.

## Local runtime

```sh
node --env-file=.env scripts/intelligence-preview.mts
API_ORIGIN= API_PORT=8790 pnpm build
API_ORIGIN= API_PORT=8790 pnpm --filter @eventual/web start --hostname 127.0.0.1 --port 3001
```

The preview uses `data/eventual-intelligence-preview.sqlite`. It constructs no execution worker, owner operation service or account provisioner. `http://localhost:3001` is the browser origin. API and frontend run in related Rex splits.

## Validation

Final checks passed: `pnpm typecheck`, `pnpm test` (544 tests across 40 files), `pnpm lint`, the production build above and `git diff --check`. Added regression cases cover exact/custom windows, duplicate outcome identities, annual basket selection, hypothetical lifetime isolation, replay preflight and conservative local index evaluation.

The safe authenticated API probe uses a new unfunded Ed25519 identity. It verifies single-use challenge rejection, an immutable three-market index, an unsigned draft, real-history backtesting and an unchanged strategy/state afterward. Execution and owner submissions remain disabled. See [recorded API evidence](../probes/fixtures/coingecko-phase2-api.json).

Production Chrome verified BTC downside research, asset selection, synchronized chart cursors, explicit direction, exact four-hour conditions, nested selection and editable limits. A seven-day hypothetical lifetime produced an explained zero-trade result. A 30-day lifetime produced a blocked out-of-bounds entry, then one hypothetical entry and reduce-only exit. The 30-minute live expiry remained unchanged. The result used real historical odds and CoinGecko reference prices, not Phoenix fills.

Production Chrome also verified the wallet-free three-market index flow, live level evaluation, optional weighted-index replay, local index retention across navigation, disconnected Strategies and History states, onboarding, and the complete illustrative entry/add/trim/exit demo with stale blocking. The 390×741 review found and corrected a scrubber overflow. All six template prefills were checked on desktop; mobile covered the index builder, nested selectors, review, backtest, navigation and demo.

The final review found two integration issues that unit checks had not exposed. Anonymous index refresh called a protected POST. Anonymous drafts now use public observation watches and cached snapshots; the POST remains protected. Cold reverse research exceeded Next's default 30-second proxy timeout. The installed Next types and proxy implementation support the configured 180-second timeout, matching the research client. API response decoding now preserves validation messages and hides raw proxy/parser errors. The read-only preview now uses the same existing subscription cleanup as production, so expired anonymous watches no longer retain priority indefinitely. A regression check confirms that discovery continues after a watch expires while dedicated event polling stops. Independent review found no remaining P1/P2 issues in these fixes. A cold Bitcoin reverse-discovery request then completed through the built frontend, displayed its bounded cohort and sample statistics, opened the matching reaction evidence and prefilled a BTC thesis with neither direction preselected. Unsupported QQQ history correctly stayed unavailable while its Phoenix market remained selectable. CoinGecko line and candle charts also rendered with their actual timestamps and volume attribution.

## Limits

Historical research remains subject to exact outcome matching and provider coverage. Missing data stays unknown. Closed outcomes cannot become a newly activated strategy. Backtests are reference-price approximations with assumed costs. Reverse discovery is the existing bounded cohort, not an exhaustive correlation search. Browser index drafts currently last for the open workspace session. Actual wallet funding, delegation and real-money execution were not exercised in this read-only pass.

Final local handoff leaves the production frontend on port 3001 and the read-only API on port 8790. Chrome is on the default Explore page with test dialogs closed. No push, deployment, policy signature or new blockchain transaction occurred.
