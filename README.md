# Eventual

**Trade on what happens next.**

A price alert knows where Bitcoin trades. It does not know *why* you want exposure. Eventual combines Jupiter prediction odds, weighted prediction indexes and Phoenix perpetual prices into an authorized trading thesis. Entry fires once. Confirmed fills activate a reduce-only exit. The worker continues after the wallet disconnects.

## Try Eventual

Open [Eventual](https://eventual.ashrafsyed.dev/) and choose **Try interactive demo**. The wallet-free browser illustration plays the full monitoring, entry and reduce-only exit lifecycle. You can pause, replay, include add/trim, test stale signals, and customize the example. Its prices and fills are synthetic and never reach a wallet, collector or execution API.

## Verify native execution locally

Node 26.9.0 and pnpm 12.5.1 were used for verification. Dependencies are pinned in the lockfile.

```sh
pnpm install --frozen-lockfile
pnpm demo:prepare
pnpm demo
```

Open **http://localhost:3000** and select **Try interactive demo**. Expand **Run native Phoenix simulation** and connect the **Eventual demo wallet** to start the BTC downside example, or use **Create Thesis** to walk through Position, Conditions, Limits and Review. Sign the policy, register the funding account, deposit test USDC and create the delegated account pair. Activate the simulation, disconnect the signer and use the controlled entry and exit signals. **Theses → History** explains each trigger and shows actual native fills.

The demo runs the actual Phoenix, Ember and Hawkeye programs in LiteSVM. Its USDC and prediction signals are simulated. Its transaction identities have no public-chain explorer links. The browser creates a disposable signing key; Eventual never receives that private key. Keep the tab open through the journey. A reload creates a new disposable wallet. Each demo server launch creates a separate temporary database and native VM.

Preparation verifies pinned source and binary hashes. Missing binaries require a configured `HELIUS_API_KEY` or `SOLANA_RPC_URL` for read-only downloads. [Demo walkthrough](docs/demo.md) · [Integration evidence](docs/integration-validation.md)

## What makes it different

- Combine an event probability, a weighted prediction index score and an asset price in one thesis.
- Freeze the index and signed policy that caused each trade. Show the actual trigger values beside its fills.
- Separate owner wallet setup from autonomous delegate execution. Every exit is reduce-only.
- Treat stale data as unknown and uncertain transactions as unresolved. Neither creates permission to trade again.

The included **BTC downside hedge** uses real Jupiter markets for Bitcoin touching $40k, $35k and $30k in 2026, weighted 50/30/20. A short entry requires the risk score, the $40k market and the Phoenix BTC mark to agree. The live-data template requires fresh active quotes. The local demo deliberately controls those signals and labels them as simulation.

Overview leads with the thesis and its signals. Theses contains Strategies, Indexes and History; Explore separates all supplied Phoenix perpetuals from prediction events. Index weights use percentages while policies and indexes retain exact integer arithmetic internally. Explore uses compact, categorized perpetual rows with cached official asset logos and parent prediction events with expandable outcomes. The same discovery controls serve the builders. The public interactive demo is an illustrative browser simulation; native program execution remains available through the isolated local demo.

## Run with real market data

```sh
cp .env.example .env
pnpm dev
```

Set `JUPITER_API_KEY`, and optionally `HELIUS_API_KEY` or an explicit `SOLANA_RPC_URL`. Set `DELEGATE_MASTER_KEY` to 32 random bytes encoded as base64 for encrypted account reservations. Keep keys server-side. Never supply an owner private key or recovery phrase.

**Mainnet execution is enabled when RPC and the delegate encryption key are configured.** Authenticate your wallet, build and sign an immutable policy, register the funding account, deposit USDC, create the delegated pair and fund its signer with SOL for network fees. Each setup transaction needs wallet approval. Activate the thesis to authorize autonomous execution within the signed policy. The worker verifies native authority, fresh data, margin, limits and price protection before each order. Missing configuration keeps execution unavailable.

The native programs are pinned to independently checked artifacts. An upgrade blocks execution until revalidated. Local native execution is verified; an Eventual mainnet entry/exit has **not** been tested. The owner will conduct that real-money test. No mainnet transaction was submitted during implementation.

## Architecture and trust

Next.js and Tailwind serve the terminal. One Hono process owns collectors, condition evaluation, account services and the execution worker. SQLite uses WAL, foreign keys, migrations and durable transaction claims. One shared Jupiter scheduler deduplicates requests, caches discovery and backs off. Phoenix SDK streams supply marks; finalized native account reads and Hawkeye views supply position and margin evidence. No Redis, queue or custom on-chain program is required.

Policies are **backend-enforced**, not trustless. Native delegation permits more than Eventual's order allowlist, including collateral transfers between accounts belonging to the same owner. Both accounts require owner approval and revocation. Delegate-only direct withdrawals rejected in controlled native tests. Native swap-disable preferences now reject delegate calls across all four swap instruction families in controlled LiteSVM tests, with owner and enabled-delegate positive controls. These checks apply to the pinned binaries; live Eventual account operations remain unverified. Withdrawal fees are read by the protocol at execution, so a reviewed fee is not an on-chain maximum. [Trust model](docs/trust-model.md)

## Verified capabilities

| Evidence | Result |
| --- | --- |
| Authenticated desktop browser journey | Policy, owner-signed test-USDC funding, native delegation, disconnected-wallet autonomous entry and exit, flat completion and explained history |
| Native four-action probe | Entry, add, trim and exit with actual delegate-only fills |
| Native recovery probes | Lost acknowledgement, database reopen, duplicate prevention, stale data, revocation and uncertainty locks |
| Read-only mainnet probes | Phoenix metadata, native positions, Hawkeye margin, USDC configuration and Jupiter discovery, quotes and books |
| Mainnet Eventual transactions | **Not performed; owner live verification pending** |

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
