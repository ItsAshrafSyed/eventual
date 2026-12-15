# Eventual

**Trade on what happens next.**

A price alert knows where Bitcoin trades. It does not know *why* you want exposure. Eventual combines Jupiter prediction odds, weighted prediction indexes and Phoenix perpetual prices into an authorized trading thesis. Entry fires once. Confirmed fills activate a reduce-only exit. The worker continues after the wallet disconnects.

**CoinGecko Long Tail extension · local Phase 2:** Research historical prediction reactions, compare related assets and backtest a thesis before authorization using verified CoinGecko reference history. [Phase 2 capabilities, evidence and limits](docs/coingecko-phase2.md) are separate from the original submission and its mainnet execution evidence below.

## Try Eventual

Choose **Try interactive demo** on Explore, Templates or How it works. The wallet-free guided tour connects historical research, editable strategy examples, reference-price backtesting and illustrative automation in about 70 seconds. Historical charts and replay use dated, verified observations with downloadable provenance. The final execution stage uses separate synthetic signals and fills, including add, trim, stale-data blocking and a reduce-only close. No demo activity reaches a wallet, collector or execution API. [Demo evidence and reliability details](docs/guided-demo.md).

## CoinGecko Phase 1 · local only

The Long Tail extension adds verified CoinGecko spot/tokenized reference data to Explore and related prediction events, historical price/volume and candle charts, and five new condition signals: trading-volume change, historical volatility, relative performance, market-cap change and exact-token Solana liquidity. Phoenix remains authoritative for perpetual prices and execution; Jupiter remains authoritative for predictions. The original submission and mainnet evidence below are unchanged.

Use the dedicated preview to test without constructing any transaction services:

```sh
# API, with server-only keys in ignored .env.
node --env-file=.env scripts/intelligence-preview.mts
# Frontend, in a second terminal.
API_ORIGIN= API_PORT=8790 pnpm --filter @eventual/web dev --port 3001
```

Open **http://localhost:3001**. The preview has its own SQLite database and cannot fund, delegate or trade. The integration has 69 explicit verified reference mappings; unsupported, stale or unrepresentable prices stay unavailable. All five new signals were verified against actual read-only provider observations. Their execution under funded mainnet policies has not been tested. No Phase 1 production deployment or Phase 2 backtesting is included.

[Coverage, arithmetic, plan access and limitations](docs/coingecko-phase1.md) · [Read-only evidence](probes/fixtures/coingecko-phase1-runtime.json)

## Verify native execution locally

Node 26.9.0 and pnpm 12.5.1 were used for verification. Dependencies are pinned in the lockfile.

```sh
pnpm install --frozen-lockfile
pnpm demo:prepare
pnpm demo
```

Open **http://localhost:3000** and select **Try interactive demo**. Expand **Run native Phoenix simulation** and connect the **Eventual demo wallet** to start the BTC downside example, or use **Create Thesis** to walk through Position, Conditions, Limits and Review. Sign the policy, register the funding account, deposit test USDC and create the delegated account pair. Activate the simulation, disconnect the signer and use the controlled entry and exit signals. **My Theses → Execution History** explains each trigger and shows actual native fills.

The demo runs the actual Phoenix, Ember and Hawkeye programs in LiteSVM. Its USDC and prediction signals are simulated. Its transaction identities have no public-chain explorer links. The browser creates a disposable signing key; Eventual never receives that private key. Keep the tab open through the journey. A reload creates a new disposable wallet. Each demo server launch creates a separate temporary database and native VM.

Preparation verifies pinned source and binary hashes. Missing binaries require a configured `HELIUS_API_KEY` or `SOLANA_RPC_URL` for read-only downloads. [Demo walkthrough](docs/demo.md) · [Integration evidence](docs/integration-validation.md)

## What makes it different

- Combine an event probability, a weighted prediction index score and an asset price in one thesis.
- Freeze the index and signed policy that caused each trade. Show the actual trigger values beside its fills.
- Separate owner wallet setup from autonomous delegate execution. Every exit is reduce-only.
- Treat stale data as unknown and uncertain transactions as unresolved. Neither creates permission to trade again.

The included **BTC downside hedge** uses real Jupiter markets for Bitcoin touching $40k, $35k and $30k in 2026, weighted 50/30/20. A short entry requires the risk score, the $40k market and the Phoenix BTC mark to agree. The live-data template requires fresh active quotes. The local demo deliberately controls those signals and labels them as simulation.

Explore is the default prediction-first discovery page. Templates contains customizable examples and the interactive demo. My Theses contains Strategies, Prediction Indexes and Execution History. All eligible Phoenix markets remain searchable in asset research and thesis creation. Index weights use percentages while policies and indexes retain exact integer arithmetic internally. Explore uses compact, categorized perpetual rows with cached official asset logos and parent prediction events with expandable outcomes. The same discovery controls serve the builders. The public interactive demo is an illustrative browser simulation; native program execution remains available through the isolated local demo.

## Run with real market data

```sh
cp .env.example .env
pnpm dev
```

Set `JUPITER_API_KEY`, and optionally `HELIUS_API_KEY` or an explicit `SOLANA_RPC_URL`. Set `DELEGATE_MASTER_KEY` to 32 random bytes encoded as base64 for encrypted account reservations. Keep keys server-side. Never supply an owner private key or recovery phrase.

**Mainnet execution requires RPC, the delegate encryption key and an activated Phoenix account.** New wallets must first complete Phoenix onboarding at [phoenix.trade](https://phoenix.trade). Authenticate your wallet, sign an immutable policy, deposit USDC, create a dedicated isolated trading account and fund its separate signer with SOL for network fees. Each setup transaction needs wallet approval. Activate the thesis to authorize autonomous execution within the signed policy. The worker verifies native authority, fresh data, margin, limits and price protection before each order. Missing configuration keeps execution unavailable.

The native programs are pinned to independently checked artifacts. An upgrade blocks execution until revalidated. The bounded owner-approved SOL test verified USDC funding, isolated-child setup, delegate-only entry and reduce-only close, finalized fills, dropped-exit restart recovery, owner revocation and withdrawal of all remaining USDC collateral. A subsequent unsigned mainnet simulation rejected the revoked delegate. This does not establish live add/trim, every market or sustained production reliability. [Exact transaction evidence](docs/integration-validation.md)

## Architecture and trust

Next.js and Tailwind serve the terminal. One Hono process owns collectors, condition evaluation, account services and the execution worker. SQLite uses WAL, foreign keys, migrations and durable transaction claims. One shared Jupiter scheduler deduplicates requests, caches discovery and backs off. Phoenix SDK streams supply marks; finalized native account reads and Hawkeye views supply position and margin evidence. No Redis, queue or custom on-chain program is required.

Policies are **backend-enforced**, not trustless. New theses delegate only an isolated child under activated portfolio 0; the funding account remains owner-controlled. Native permissions still allow collateral transfers to other accounts belonging to that owner. Delegate-only direct withdrawals reject in controlled native tests. Phoenix's permissionless parent sync can reset child delegation and preferences; Eventual stops on that drift and requires owner intervention. Older paired accounts retain their withdrawal, revocation and authorized risk-reduction paths. Withdrawal fees are read at execution, so a reviewed fee is not an on-chain maximum. [Trust model](docs/trust-model.md)

## Verified capabilities

| Evidence | Result |
| --- | --- |
| Authenticated desktop browser journey · native VM | Policy, owner-signed test-USDC funding, native delegation, disconnected-wallet autonomous entry and exit, flat completion and explained history |
| Native four-action probe | Entry, add, trim and exit with actual delegate-only fills |
| Native recovery probes | Lost acknowledgement, database reopen, duplicate prevention, stale data, revocation and uncertainty locks |
| Read-only mainnet probes | Phoenix metadata, native positions, Hawkeye margin, USDC configuration and Jupiter discovery, quotes and books |
| Bounded owner-approved mainnet test | USDC deposit/withdrawal, isolated-child setup, fee funding, 0.01 SOL delegate-only entry and reduce-only close, finalized fills, dropped-exit restart recovery and owner revocation verified; post-revocation rejection checked by unsigned simulation |

## Checks and production startup

For separate hosted services, follow [Deploy to Railway and Vercel](docs/deployment.md). The root Dockerfile runs only the API. Vercel uses `apps/web` and a server-side `API_ORIGIN` proxy.

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm demo:verify
node probes/production-restart.mts
pnpm start
```

Stop the local demo before production startup on the same ports. Production serves the built frontend and a single API process. Set `API_PORT` before building and keep it unchanged at startup. Set `APP_ORIGIN` to the exact browser origin. Use a persistent directory for `DATABASE_PATH`, including its WAL files, and keep the master key outside SQLite. Run one API replica. Back up SQLite with its backup facility, or stop the process before copying its database and sidecars. The local demo remains intentionally disposable; it is not the persistent production database.
## CoinGecko Long Tail · Phase 2 (local)

Historical research is integrated into the existing product: Explore event details compare historical odds with CoinGecko asset reactions, Research by asset offers reverse prediction discovery, Templates exposes historical evidence, and the four-step builder offers an optional **Backtest thesis** before authorization. Saved strategies can also be replayed, while confirmed fills remain separate and have an owner-scoped CoinGecko reference comparison where verified chain time is available.

The shared engine supports standalone probabilities, weighted YES/NO indexes, compatible momentum and CoinGecko signals, AND/OR, entry/add/trim/reduce-only exit, reference equity, costs, drawdown and explained hypothetical trades. Exact outcome matching, bucket-end availability, non-overlapping reaction samples, minimum coverage, gap handling and next-observation fills prevent silent history substitution or look-ahead. Unsupported historical liquidity and insufficient-resolution conditions are explicitly unavailable.

This extends the previous submission and checkpointed Phase 1 (`a3949ec`). It does not change live execution permissions, signed policies or funding. All backtests are labelled **reference-price simulations**, not historical Phoenix executions. No Phase 2 changes are deployed. See [methodology, commands, verified evidence and limits](docs/coingecko-phase2.md).

The local prediction-first refinement adds synchronized research charts, exact research condition prefilling, explicit direction selection, wallet-free index drafts and a separate hypothetical replay lifetime. Index definitions are materialized unchanged before policy review. Local index previews evaluate levels from real constituent quotes and do not manufacture momentum history. Read [local refinement validation](docs/prediction-first-refinement.md).

The [final local acceptance pass](docs/final-product-acceptance.md) adds coverage-aware reaction horizons, exact outcome labels, provider retry countdowns, clearer replay coverage and compressed discovery responses. It records desktop/mobile validation and the remaining provider and simulation limits. These changes have not been pushed or deployed.
