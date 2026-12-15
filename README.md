# Eventual

**Trade your thesis, not just price.**

Research how markets react to changing prediction odds, build and backtest your strategy, and let Eventual execute it automatically within your approved limits.

Eventual connects Jupiter prediction markets, CoinGecko market intelligence, and Phoenix perpetuals on Solana. A thesis can act on one prediction, a weighted prediction index, or a combination of probabilities, momentum, and market conditions.

**[Open Eventual](https://eventual.ashrafsyed.dev/)** · [Run locally](#run-locally) · [Architecture and trust](#architecture-and-trust)

## Discover, research, backtest, automate

| Step | What you can do |
| --- | --- |
| Discover | Browse categorized prediction events, compare outcomes, and research signals associated with an asset. |
| Research | Compare historical prediction odds with CoinGecko asset prices. Inspect 1h, 4h, and 24h reactions, signed median returns, sample counts, and supporting observations. |
| Build | Choose a Phoenix perpetual, explicitly select long or short, and configure entry, add, trim, and exit conditions in the four-step thesis builder. |
| Backtest | Optionally replay the thesis against historical observations. Review estimated net return, drawdown, equity, simulated actions, coverage, and cost assumptions before authorization. |
| Automate | Approve a signed policy, fund with USDC, delegate trading permissions, and activate the thesis. Follow condition evaluations, confirmed positions, fills, and transaction history. |

**Explore** is the prediction-first discovery and research page. **Templates** contains customizable strategies and the interactive demo. **My Theses** brings together Strategies, Prediction Indexes, and Execution History. Research, local drafts, prediction indexes, and backtesting are accessible without a wallet.

## Express your trading thesis

- Use standalone prediction probabilities or combine 2–4 markets into a weighted YES/NO index.
- Combine probability, index, and Phoenix mark-price thresholds with momentum over a chosen window.
- Add CoinGecko volume change, historical volatility, relative performance, market-cap change, and supported Solana token-liquidity conditions.
- Combine up to three conditions with AND or OR. Configure optional add and trim rules alongside entry and reduce-only exit.
- Set USDC collateral, leverage, total exposure, per-order limits, slippage, price bounds, expiry, and trade frequency.

Indexes use integer weights totaling 10,000 basis points and immutable versions. Their 0–100 score represents a weighted prediction signal. Armed theses retain the exact index and signed policy versions they reference.

## CoinGecko market intelligence

CoinGecko powers asset context, historical reaction research, strategy signals, reference-price backtesting, and reference comparisons for confirmed fills.

Verified mappings connect eligible Phoenix markets to CoinGecko coin IDs, tokenized asset IDs, or exact Solana token addresses. Asset research includes spot or tokenized reference prices, price performance, capitalization, volume, historical charts, and supported candles. Derivatives context appears where the provider supplies it.

| Provider | Responsibility |
| --- | --- |
| Jupiter | Prediction discovery, outcome metadata, and live probabilities. |
| CoinGecko | Spot and tokenized market intelligence, historical asset observations, market signals, and backtesting references. |
| Phoenix | Authoritative perpetual prices, account state, positions, margin, orders, and fills. |

Research uses exactly matched historical provider outcome identities, preserves timestamps, checks coverage, and separates non-overlapping reaction samples. Backtests use the next available reference observation and explicit fee, slippage, and funding assumptions. Available-overlap recommendations depend on data coverage. Historical association does not establish causation, and reference-price simulations remain distinct from Phoenix executions.

[Research methodology](docs/coingecko-phase2.md) · [CoinGecko mappings and signals](docs/coingecko-phase1.md)

## Try the interactive demo

Choose **Try interactive demo** on Explore, Templates, or How it works. The wallet-free tour covers research, thesis construction, historical backtesting, and automation in about 70 seconds.

The research and backtest stages use dated provider observations with downloadable provenance. The automation stage is a separate illustrative simulation with synthetic signals and fills. Playback demonstrates entry, add, trim, stale-signal blocking, and a reduce-only exit that finishes flat. Replay, reset, manual progression, and thesis customization are available throughout the journey.

[Demo evidence and walkthrough](docs/guided-demo.md)

## Run locally

Use Node.js **26.9.0** and pnpm **12.5.1**. Dependencies are pinned in the committed lockfile.

```sh
pnpm install --frozen-lockfile
cp .env.example .env
```

Configure these variables in the ignored `.env` file:

| Variable | Purpose |
| --- | --- |
| `JUPITER_API_KEY` | Server-side prediction discovery and quotes. |
| `COINGECKO_API_KEY` | CoinGecko Pro market intelligence and historical data. |
| `HELIUS_API_KEY` | Solana RPC access. Use `SOLANA_RPC_URL` to provide an explicit RPC URL instead. |
| `DELEGATE_MASTER_KEY` | A stable base64-encoded 32-byte key for authenticated encryption of delegate credentials. |

Keep provider keys and the delegate master key on the backend. Owner setup uses the connected wallet. Never supply an owner private key or recovery phrase.

Start the application and open **http://localhost:3000**:

```sh
pnpm dev
```

For a read-only research environment, run the isolated API and frontend in separate terminals:

```sh
node --env-file=.env scripts/intelligence-preview.mts
API_ORIGIN= API_PORT=8790 pnpm --filter @eventual/web dev --hostname 127.0.0.1 --port 3001
```

Open **http://localhost:3001**. This environment uses separate storage and constructs no funding, account-provisioning, or transaction-submission services.

## Native execution simulation

```sh
pnpm demo:prepare
pnpm demo
```

Open **http://localhost:3000**, select **Try interactive demo**, and expand **Run native Phoenix simulation**. Connect the disposable Eventual demo wallet to complete policy approval, test-USDC funding, delegation, activation, and autonomous execution.

This mode runs the actual Phoenix, Ember, and Hawkeye programs in LiteSVM. Its funds and signals are simulated. Native fills and transaction identities remain separate from public-chain execution history. Preparation checks pinned source and program hashes and uses the configured RPC for required read-only artifact downloads.

[Native demo guide](docs/demo.md) · [Execution evidence](docs/integration-validation.md)

## Architecture and trust

Next.js and Tailwind render the frontend. One persistent Node.js and Hono process owns the API, shared provider schedulers, collectors, research, condition evaluation, and execution worker. SQLite uses WAL, foreign keys, migrations, durable rule claims, persisted transaction attempts, and reconciliation. Provider requests share caching, deduplication, pacing, and backoff.

Wallet authentication uses domain-bound, expiring, single-use signed challenges. A versioned canonical authorization binds the owner, account, thesis, policy, nonce, and expiry. Delegate keys use authenticated encryption with a master key outside SQLite.

**Signed policy limits are backend-enforced.** Native Phoenix permissions govern account authority and can permit actions beyond the off-chain policy. Eventual uses a dedicated isolated account per thesis, owner-controlled USDC funding and withdrawals, and revocable delegation. The worker checks authority, fresh signals, actual exposure, margin, and price protection before execution. Authority drift stops delegated execution.

The worker continues after the owner disconnects their wallet. Entry fires once. Confirmed entry fills activate exit monitoring. Exits are reduce-only and take priority over exposure increases. Missing or stale observations remain unknown. Uncertain transactions stay unresolved until reconciliation, and completed theses do not automatically rearm. Revocation stops delegated execution; an open position then needs owner management.

Recorded mainnet evidence covers an owner-approved USDC funding and withdrawal journey, isolated-child setup, delegate-only entry, reduce-only close, finalized fills, restart recovery, and owner revocation. Native simulation evidence also covers add and trim, duplicate prevention, stale signals, and uncertain submissions.

[Trust model](docs/trust-model.md) · [Integration and transaction evidence](docs/integration-validation.md)

## Validation and deployment

```sh
pnpm test
pnpm typecheck
pnpm lint
pnpm build
node scripts/prepare-guided-demo.mts --check
```

Tests cover deterministic indexes, condition semantics, freshness, historical alignment, replay calculations, authentication, policy limits, idempotency, partial fills, recovery, and simulation isolation. The production journey includes the complete guided demo through a flat completed position.

Vercel hosts `apps/web`. Railway runs the root API Dockerfile with one replica and persistent storage mounted at `/data`. Set Vercel's `API_ORIGIN` to the Railway HTTPS origin. Configure provider credentials and `DELEGATE_MASTER_KEY` on Railway. Monitor disk usage, manage observation retention, and back up SQLite together with its WAL state.

[Deployment setup](docs/deployment.md) · [Environment variables](.env.example)
