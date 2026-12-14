# CoinGecko Phase 2 · historical research and strategy validation

Phase 1 is preserved in local commit `a3949ec1c56aa0a4b8950ce9f1aa46b0676898a4`. Phase 2 is a local addition to the existing Explore, Templates and My Theses journey. No Thesis Lab tab, new database schema, execution service or dependency was added. No real-money transactions are part of this phase.

## Historical sources verified December 13, 2026

Jupiter's documented `/history` is account activity, not historical probabilities. Jupiter market metadata supplies provider, parent event, condition ID, ordered CLOB outcome tokens, resolution rules and closing time. A historical outcome is accepted only when those fields match Polymarket Gamma market metadata and the exact market is a member of the independently fetched Gamma parent event. Names and ticker heuristics are not identity proofs. Only binary `[Yes, No]` outcomes are supported.

The old `https://clob.polymarket.com/prices-history` actually returned **HTTP 410** with a migration notice. Phase 2 uses the official public **`https://data-api.polymarket.com/v2/prices-history`**, verified against its actual OpenAPI schema. Requests specify the exact YES token, 7-day or one-month interval and 1,800-second buckets. Pagination must complete; partial pages do not masquerade as complete history. Each point carries `timestamp`, `price` and `resolution_seconds`. Closed-market settlement ticks are excluded, and history ends at the earlier of close or resolution time.

CoinGecko remains the primary historical asset source. The Phase 1 shared client, explicit Phoenix mappings, coin range history and tokenized RWA history are reused. Unsupported Phoenix mappings remain unavailable. This is reference history, not Phoenix historical executable prices, order books or funding.

Phase 1's micro-USD representation also sets a research precision limit: price-return analysis and price-based replays require historical provider prices of at least $0.01 before any Phoenix unit multiplier, bounding per-price quantization error to approximately one basis point. Lower-priced references are unavailable for price research; they are not shown as flat or zero-return histories. Volume/capitalization signals can still use their own representable histories. This does not remove Phoenix market discovery or alter Phase 1 execution.

Official contracts: [Jupiter market](https://developers.jup.ag/docs/api-reference/prediction/get-market), [Jupiter history](https://developers.jup.ag/docs/api-reference/prediction/get-history), [Polymarket migration](https://docs.polymarket.com/migrate/data-api-v1-to-v2), [actual public OpenAPI](https://data-api.polymarket.com/v2/openapi.json), [CoinGecko range history](https://docs.coingecko.com/reference/coins-id-market-chart-range), [CoinGecko RWA history](https://docs.coingecko.com/reference/rwas-id-market-chart).

## Data alignment and historical reactions

- Aggregate odds become available at **bucket end** (`timestamp + resolution_seconds`). The point is never available at bucket start. Exact ticks retain their own timestamp.
- Input points must be ordered, unique and valid. Conflicting probabilities at one availability timestamp fail closed. Provider timestamps are preserved; gaps are not filled with synthetic observations.
- Weighted indexes use the existing integer weights, YES/NO inversion and final downward rounding. All constituent observations must have the same availability timestamp. A missing constituent prevents a new index sample; weights are never redistributed.
- A research trigger is a threshold crossing or the start of a qualifying probability-change episode. Persistent change conditions do not generate one reaction sample on every bar.
- Reference reaction entry is the **first actual asset observation strictly after** the trigger. Exit is the first sample at or after 1h, 4h or 24h from that entry, with at most half a reference interval of timing deviation. Missing coverage and coarse horizons are omitted.
- Each horizon independently excludes overlapping trigger-to-exit windows. Horizons themselves are not independent samples. Summaries require at least **five non-overlapping samples per asset/horizon**.
- Statistics are median return, positive directional frequency, population standard deviation of reaction returns, and sample count. Returns use integer micro-USD arithmetic and downward basis-point rounding; reported descriptive dispersion uses JavaScript finite-number arithmetic.
- Asset comparisons rank absolute 24h median response, with insufficient samples shown as unavailable. These are exploratory associations, not causal relationships or statistically corrected discoveries. The UI and evidence explain this.
- Reverse asset discovery reuses exactly the same engine. Its bounded initial cohort is up to six discovered outcomes from the verified BTC/ETH/SOL 2026 event family, using +5pp over 4h. It is not an exhaustive search of all predictions.

## Backtest semantics

Backtesting is optional in Review before authorization and on saved strategy cards. It never edits signed policies, writes simulated fills into execution history, reserves an account, signs, delegates or submits transactions. Builder navigation retains its existing draft state.

The replay supports standalone odds, weighted immutable indexes, probability/index momentum, reference-price level and relative momentum, AND/OR groups, entry, one add, one trim and reduce-only exit. Historical CoinGecko rolling-volume change, volatility, relative performance and capitalization signals use the same deterministic Phase 1 derivations on data truncated at each decision time. **Historical reserve/liquidity conditions are disabled** because no verified historical reserve series is available. Momentum shorter than two historical intervals is disabled. Each condition needs at least 24 evaluable reference intervals; unsupported dependencies disable the replay rather than being silently dropped.

One activation is replayed. Entry fires once, exit takes priority, and there is no automatic rearming. Decisions use only information available at that observation. Full hypothetical orders fill at the **next actual reference observation**, with adverse slippage. Missing intervening reference data cancels the pending hypothetical order. Position and P&L use integer micro-USD and trillionth reference units; these are not Phoenix lots.

Initial equity equals configured USDC collateral. Exposure, leverage and optional policy caps, per-order caps, price bounds, minimum trade interval and expiry are checked. The UI explicitly selects a hypothetical replay lifetime, separate from historical lookback and live authorization expiry. It defaults to 30 days. The read-only `simulationLifetimeMs` override starts at the first reference sample and never modifies a signed policy. API requests without an override retain the remaining policy lifetime at the dataset end. A lifetime shorter than the actual reference interval is explicitly unavailable. Authorized post-expiry exits follow the policy flag. A saved unsigned-definition replay without a supplied policy uses the thesis's notional, collateral and leverage bounds; it does not claim to reproduce a historical signed authorization.

Defaults: 5 bps fee per order, 10 bps adverse slippage per order and a conservative constant 1 bps funding **cost** every eight hours, prorated by exposure and elapsed time. These are editable research assumptions, not a claim about historical Phoenix fees or funding. Reported net return includes costs and unrealized reference P&L when still open. Open positions are not forcibly closed at the end. Equity exhaustion stops the replay with a limitation; native liquidation is not modeled. Win rate and average holding period are unavailable until a trade closes; a single-activation result has at most one completed trade.

Every simulated action records trigger time, fill/reference time, condition values, position quantity and outcome. Blocked risk decisions are distinct from simulated actions. Downloaded evidence contains the complete definition, assumptions, source observations, provenance hashes and dataset SHA-256 for deterministic reproduction. Current CoinGecko history can be revised by its provider; this is not a point-in-time archive of historical revisions.

## Existing execution history

Confirmed Phoenix fills retain their separate verified transaction links and exact quantities/prices. An authenticated, owner-scoped reference comparison requires verified finalized mainnet evidence and fetches the transaction slot's chain block time through the configured RPC. It uses only a sufficiently close **prior** CoinGecko sample. Local receipt time is never substituted. The result is spot/tokenized **basis context**, not native order-book slippage or proof of execution quality. Native simulations and unverified receipts do not get a live benchmark.

The read-only local preview deliberately has no RPC/account services, so it does not expose an authenticated live-fill comparison from its separate database. The standalone read-only benchmark probe rechecked the **previously verified December 8 SOL entry and exit**: mainnet genesis, finalized signature statuses, exact slots, chain block times and prior CoinGecko SOL reference samples. [Actual benchmark evidence](../probes/fixtures/coingecko-phase2-benchmark.json) records that comparison. Fill prices come from the existing verified round-trip fixture; this does not claim a new fill decode or new trade. No new transaction was submitted.

## Run locally and reproduce

Use the existing isolated preview, never the live execution entry point for research QA:

```sh
node --env-file=.env scripts/intelligence-preview.mts
API_ORIGIN= API_PORT=8790 pnpm --filter @eventual/web dev --hostname 127.0.0.1 --port 3001
```

Open `http://localhost:3001`. The API uses `data/eventual-intelligence-preview.sqlite` and constructs no execution worker, account provisioner or owner-operation service. Existing keys remain server-side in ignored `.env`.

```sh
node --env-file=.env probes/research.mts --record
# With the isolated API running, uses a generated unfunded test identity:
node probes/research-api.mts --record
# Read-only check of previously verified fills, using the configured RPC:
node --env-file=.env probes/research-benchmark.mts --record
pnpm test
pnpm typecheck
pnpm lint
pnpm build
```

The probe uses read-only clients and in-memory storage. [Recorded real-data evidence](../probes/fixtures/coingecko-phase2-research.json) distinguishes provider observations from hypothetical trades. The initial run verified 1,439 odds observations, 1,438 three-market index observations, 744 BTC reference observations and 43 complete reaction samples across horizons. Every reaction return was checked with a second floating-point implementation against integer results. Counts and statistics vary with actual windows and source availability.

## Verification status

Desktop Chrome and responsive 390×741 verification covered reaction ranking, asset switching, charts, statistics, scrollable observation evidence, discovery-to-builder prefilling, editable conditions, limits and optional backtesting. The earlier development review identified an incompatible short policy lifetime. The refinement separates hypothetical replay lifetime from live expiry and verifies both zero-trade and completed reference replays without changing the draft policy expiry. Moving between steps preserved its edited thresholds, collateral, notional and expiry. The production-build review is recorded in [local refinement validation](prediction-first-refinement.md).

The [authenticated API verification](../probes/fixtures/coingecko-phase2-api.json) used a freshly generated, unfunded test identity: wallet challenge authentication, signature replay rejection, a saved immutable three-market index, a saved unsigned thesis, weighted-index backtesting and a definition/state comparison proving that research did not modify the strategy. No owner wallet key, policy signature, funding, delegation, activation or new chain order was used.

The real-data probe initially timed out while a second local runtime was collecting with the same Jupiter key. An isolated rerun under one active scheduler passed; this is why standalone probes should not compete with the preview collector. Provider failures remain visible and bounded rather than producing substitute observations.

Remaining limits are explicit: only exactly matched Polymarket history; 7/30-day research windows; partial CoinGecko mapping and RWA history coverage; no historical token reserves; insufficient-resolution momentum disabled; reference execution with assumed costs rather than native historical fills; no causal inference or historical revision archive. The pre-existing verified mainnet execution evidence remains documented separately in `integration-validation.md`.
