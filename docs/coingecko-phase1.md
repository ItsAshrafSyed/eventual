# CoinGecko Phase 1 · local development

This extends the previous Eventual hackathon submission. It does not replace its execution architecture or imply new mainnet execution verification. Nothing in this phase was deployed or traded.

## Provider responsibilities

| Provider | Authority |
| --- | --- |
| Phoenix | Perpetual market eligibility, execution mark prices, native positions, margin and fills |
| Jupiter | Prediction discovery, outcome metadata and two-sided probabilities |
| CoinGecko | Spot and tokenized reference intelligence, history, external derivatives context and exact-token Solana data |

CoinGecko values never substitute for Phoenix prices, margin, lot conversions or executable liquidity. The existing USDC funding, signed-policy authorization, native delegation, price protection, reduce-only exits and transaction recovery paths remain in place.

## Official documentation and actual access

Reviewed December 11, 2026. The key's read-only `/key` response identifies the plan as **Other**, not Analyst. Its returned limits are **500 requests/minute and 500,000 monthly credits**. All endpoint access described below was actually probed with that key; no entitlement was inferred from a marketing plan name.

| Endpoint | Actual result and use |
| --- | --- |
| `/coins/list?include_platform=true` | 20,920 identities returned. Joined native Phoenix CoinGecko IDs to explicit names and contract addresses. Audit fixture only; no per-user polling. |
| `/coins/markets` | Batched price, market cap, rolling 24h volume, 24h/7d performance and source sparkline. Actual provider `last_updated` retained. |
| `/coins/{id}/market_chart/range` | Timestamped price, capitalization and rolling 24h volume. Actual BTC ranges returned hourly data; no promised five-minute resolution. |
| `/coins/{id}/ohlc` | BTC 7d returned 42 four-hour OHLC candles. This endpoint has no candle-volume field; none is invented. |
| `/rwas/list` and `/rwas/markets` | RWA IDs, names and **tokenized** aggregates verified. This is not an underlying exchange's equity quote or equity market capitalization. |
| `/rwas/{id}/market_chart` | Actual fields `tokenized_prices`, `tokenized_market_caps`, `tokenized_total_volumes`, with hourly timestamps. |
| `/derivatives` | Explicit coin/RWA identifiers and external venue names, funding rates and USD open interest. Top 250 returned contracts are context, not complete derivatives coverage or Phoenix funding. |
| `/onchain/networks/solana/tokens/{address}` | Exact WSOL address and provider identity verified. Reported token reserve supplies the liquidity condition. Provider timestamp is absent and stays null. |
| `/onchain/networks/solana/tokens/{address}/ohlcv/hour` | WSOL most-liquid-pool OHLCV. Real no-swap gaps preserved. Response base-token identity is checked; this is not an all-Solana aggregated candle series. |

Sources: [coins markets](https://docs.coingecko.com/reference/coins-markets), [range history](https://docs.coingecko.com/reference/coins-id-market-chart-range), [coin OHLC](https://docs.coingecko.com/reference/coins-id-ohlc), [RWA markets](https://docs.coingecko.com/reference/rwas-markets), [RWA history](https://docs.coingecko.com/reference/rwas-id-market-chart), [derivatives](https://docs.coingecko.com/reference/derivatives-tickers), [token OHLCV](https://docs.coingecko.com/reference/token-ohlcv-token-address), [API key usage](https://docs.coingecko.com/reference/api-usage).

The documentation describes automatic historical granularity and plan-specific overrides. The integration uses returned timestamps instead of assuming an interval or forcing an unverified override. Endpoint access and granularity can change with the account plan.

## Verified mappings and coverage

The checked registry is `apps/server/src/coingecko-mappings.json`. A mapping requires the complete Phoenix identity: symbol, name, numeric asset ID and market public key. Its CoinGecko identifier and distinct expected CoinGecko name are explicit. Symbol matching alone is insufficient. Renamed or unknown native markets remain discoverable through Phoenix but receive no invented reference mapping.

There are 69 verified references in the initial registry, covering crypto and supported tokenized equity/ETF/commodity references. The final runtime probe saw 116 Phoenix markets, so reference coverage is intentionally partial. Gold, silver, Apple, Nvidia, Tesla, SPY and QQQ use audited RWA IDs. Other issuer-specific tokenized references are labelled as tokenized. Forex and unmapped markets retain Phoenix-only access. WTI is not silently equated with an oil ETF.

Known `kSHIB`, `kBONK`, `kPEPE` and `kFLOKI` native units use an explicit 1,000-token multiplier for mark/reference comparison, rather than an unscaled misleading difference. Percent-return signals do not change units into Phoenix order quantities.

Current/reference USD values use six fractional digits. A positive provider price below one micro-USD is unavailable rather than displayed as a fresh zero. Historical metrics reject unrepresentable or invalid prices. This is a stated long-tail precision limitation, not zero-price coverage.

Only three prediction relationships are enabled. Exact Jupiter event IDs **and** expected event titles identify Bitcoin, Ethereum and Solana 2026 hit-price events. Renamed events or other predictions get no automatic relationship. Context is labelled as asset context, not a prediction, causal claim or correlation.

## Conditions and deterministic arithmetic

New conditions use `kind: coingecko`, a level comparison and a versioned canonical key:

```text
cg:v1:<metric>:<coin.ID|rwa.ID|solana.ADDRESS>:<24h|7d>[:<comparison asset>]
```

The key binds the provider asset, metric, lookback and comparison asset into the existing immutable signed thesis. Editing any of those requires a new authorization. Existing authorization serialization and legacy hash fixtures remain unchanged.

| Signal | Definition and integer units |
| --- | --- |
| Trading volume change | Percentage change in **rolling 24h volume**, over 24h or 7d. Basis points, not per-candle trade volume. A positive baseline falling to zero is −100%. |
| Historical volatility | Non-annualized population standard deviation of hourly simple price returns over 24h or 7d. Returns use integer millionths, integer variance and square root, then floor to basis points. |
| Relative performance | Asset return minus comparison return over matching timestamps. Exact cross multiplication followed by one floor to basis points. Displayed in percentage points. |
| Market capitalization change | Percentage change in provider capitalization over 24h or 7d. For RWAs this is tokenized capitalization. Basis points. |
| Solana token liquidity | Provider-reported total reserve in USD for the exact verified WSOL token. Micro-USD level. Not native account collateral, guaranteed depth or withdrawal capacity. |

Derived historical windows end at the latest actual sample, not a fabricated observation at wall-clock now. Exact start/end coverage and gap checks are required. An hourly window endpoint can be up to two hours old; the current market inputs must independently remain fresh within **300 seconds**. Historical start/end, actual receipt times and market provider timestamps are recorded in the existing audit table. The metric observation uses the actual current-market timestamp as its current input timestamp. A chart's historical timestamp is never overwritten with receipt time.

Current CoinGecko observations have a separate 300-second freshness budget. Phoenix remains 10 seconds and prediction/index inputs remain 20 seconds. WSOL reserve data has no provider timestamp, so only its actual receipt age can be checked; this limitation is shown beside the liquidity signal. Missing, invalid, stale, future, zero-baseline or incomplete observations remain unknown. Existing AND/OR semantics apply. Unknown never grants execution permission.

New signals work through the existing entry, add, trim and exit groups and the existing policy/risk evaluation. No active policy is modified. Known invalid provider inputs invalidate stored derived observations immediately; a restart also requires refreshing CoinGecko observations. Network failure may retain an actual cached observation only until its original freshness limit expires.

## Shared data infrastructure

One server-owned client serializes all CoinGecko requests. It deduplicates identical in-flight requests, uses bounded caches/leases, sends keys only in headers, honors Retry-After and backs off. There is no automatic public endpoint or provider fallback.

Default spacing is 600ms, below the verified key's rate budget. Coin/RWA metadata is batched once per minute, external derivatives every five minutes and RWA seven-day context hourly. History requests share stable time-range keys and a one-minute cache. Open-position and armed-thesis subscriptions take priority over draft previews. Backend evaluation remains on the existing non-overlapping loop.

Frontend components share one reference-data request. Initial provider warmup polls locally every two seconds, then every minute. Chart data is fetched when expanded. Source attribution, provider timestamps, unavailable/stale states and reference/execution distinctions remain visible. Price/volume charts have selectable 1d, 7d and 30d timeframes. Candles use their own closing values and timestamps; OHLC volume is never fabricated.

## Run without transaction services

Keep `COINGECKO_API_KEY` and `JUPITER_API_KEY` in ignored `.env`. Do not place them in frontend variables.

```sh
# Terminal 1: separate local SQLite database; no execution or owner services.
node --env-file=.env scripts/intelligence-preview.mts

# Terminal 2: existing frontend, using the read-only local API.
API_ORIGIN= API_PORT=8790 pnpm --filter @eventual/web dev --port 3001
```

Open `http://localhost:3001`. This API does not construct an execution worker, account provisioner or owner-operation service. Its status reports execution, owner submission and account reservation as disabled. It ignores the production database/RPC/encryption configuration and uses `data/eventual-intelligence-preview.sqlite`. Wallet sign-in can save drafts for testing, but this preview cannot fund, delegate, activate or trade. Do not substitute `pnpm dev` for this command when intentionally testing without transaction services.

Reproduce provider verification:

```sh
node --env-file=.env probes/coingecko.mts
# Optional: replace the sanitized local evidence fixture with this run's results.
node --env-file=.env probes/coingecko.mts --record
```

The probe constructs only read-only provider clients and in-memory storage. No account, wallet signing, delegation or transaction submission method is called. It exits nonzero if any of the five signals is unavailable. Availability can change legitimately as provider data ages.

## Evidence and limits

- Local checks passed: 519 tests across 37 files, TypeScript checks, ESLint and the production build. The local frontend/API proxy also passed read-only checks for BTC 1d/7d/30d history, BTC OHLC, gold history and WSOL OHLCV. No transaction services were enabled.
- Chrome desktop and responsive 390×741 browser verification completed December 12 after the Computer Use connection recovered. Verified searchable perpetual discovery, crypto/tokenized/unsupported reference states, prediction asset context, line/volume charts, selectable timeframes, coin candles, stale WSOL candles and unavailable RWA candles. Desktop builder checks exercised all five live signal types through risk limits and review; mobile checks exercised asset search, live evaluation, unknown-before-refresh handling and position/condition preservation between wizard steps. Mobile charts, nested selectors and builder controls fit without observed horizontal overflow. The existing illustrative demo reached entry, reduce-only exit and a flat completed position on mobile. No wallet authorization, funding or live order was performed in this preview.
- A December 12 read-only recheck validated all five signals again. WSOL OHLCV was stale in that later response and correctly returned `valid: false`; the earlier recorded fixture retains its actual timestamps and successful result.
- [Official-ID, endpoint and granularity audit](../probes/fixtures/coingecko-phase1-audit.json).
- [Actual five-signal runtime verification](../probes/fixtures/coingecko-phase1-runtime.json). All five signals valid in that run. BTC 168 historical points and 42 OHLC candles; WSOL 30 real, gapped OHLCV candles. Counts are a snapshot, not permanent coverage guarantees.
- [Verified Jupiter asset-context relationships](../probes/fixtures/coingecko-prediction-relations.json).
- Deterministic core/server tests cover integer math, signed-key binding, full coverage, staleness, future data, unknown semantics, exact market identity, cache deduplication, Retry-After, restart invalidation, zero volume, long reserve decimals and read-only isolation. The existing legacy authorization hash and mainnet recovery fixtures continue to run.

Only WSOL has verified exact-token liquidity/OHLCV support in this phase. Other token addresses are not guessed. Some supported tokenized references remain stale at the provider and correctly stay unavailable. Native Phoenix funding/open interest is not replaced with external venue data. CoinGecko-conditioned trades have **not** been submitted on mainnet. Previous bounded mainnet evidence remains documented separately in [integration validation](integration-validation.md).

At the Phase 1 checkpoint, prediction-reaction history and backtesting were deliberately absent. The subsequent local additions are documented separately in [Phase 2](coingecko-phase2.md). No separate Thesis Lab tab is introduced.
