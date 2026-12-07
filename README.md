# Eventual

Eventual is a workspace for building and monitoring Phoenix perpetual trading conditions using Jupiter prediction-market probabilities. Users combine signals into versioned indexes, save private drafts, sign off-chain policies, and explore conditions in a browser sandbox.

The app reads market data and persists condition evaluations. Live arming and trade execution are disabled. See the [integration report](docs/integration-validation.md) for local test results and live read-only checks.

## Run locally

Use Node 24.10 or newer and pnpm 12.5.1. Tested with Node 26.9.0 on macOS arm64. No wallet is needed to browse real market data or use the condition sandbox.

```sh
pnpm install --frozen-lockfile
cp .env.example .env
pnpm dev
```

Open http://localhost:3000. One Hono process owns the API, collectors, worker, and SQLite connection. Next.js serves the frontend and proxies API requests. Development uses polling for Next.js file changes to avoid macOS watcher limits. Restart `pnpm dev` after backend changes.

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm start
```

`pnpm start` serves the production build plus the API. `pnpm start:api` and `pnpm start:web` can be managed independently. Keep only one API process per database. Stop the development server before production startup on the same ports.

## Configuration and persistence

Copy `.env.example` and set `APP_ORIGIN` to the exact browser origin, without a trailing slash. Wallet authentication rejects another origin. Next.js and the API both read this root environment file. Set API_PORT before building and keep it unchanged at startup, because the production proxy is part of the build. A Wallet Standard Solana wallet with message signing is required to save private drafts and indexes. Authentication and policy approval sign messages, never transactions.

Jupiter keys stay in `JUPITER_API_KEY` on the server. Keyless discovery is supported, with one shared scheduler limited to one request every 2.2 seconds. A large watchlist cannot maintain five-second updates within this budget. Unknown or stale signals stay visibly unknown. There is no provider fallback.

Set `PHOENIX_API_URL` for Phoenix public data. Set `HELIUS_API_KEY` for read-only mainnet account checks, or set `SOLANA_RPC_URL` to use an explicit HTTPS RPC instead. Both credentials stay server-side; an explicit RPC takes precedence and there is no automatic fallback. The app does not submit transactions. There is no environment flag that enables trading.

SQLite defaults to `data/eventual.sqlite`. Migrations apply transactionally at startup. WAL, foreign keys, a busy timeout, and restrictive file permissions are enabled. Use one persistent volume on a VPS or Railway and mount its directory, including WAL files. Set `DATABASE_PATH` to that volume. Back up with SQLite's backup facility or stop the API before copying the database and its sidecars. Do not put the database on ephemeral storage.

Bind the API to `127.0.0.1` behind Next.js by default. `API_HOST=0.0.0.0` is available for a private container network. Terminate HTTPS at a reverse proxy, route public traffic to Next.js, and keep the API and storage private. Set `APP_ORIGIN` to the HTTPS origin. The session cookie becomes Secure for HTTPS origins. Run one API replica.

`DELEGATE_MASTER_KEY` must decode to 32 random bytes for account reservation. Store it in a platform secret outside SQLite and back it up separately. Losing it makes existing encrypted delegates unusable. Missing or invalid configuration disables reservation and new policy reviews. Never enter an owner private key or recovery phrase.

Preparing a policy review reserves an unused Phoenix parent/child namespace and generates its encrypted delegate. Both accounts and the delegate are bound into the version2 signed document. Reservation is off-chain and does not initialize, fund, or delegate either account. Each wallet has 100 fresh namespaces; occupied or previously reserved namespaces are skipped. Cleanup and reuse are not implemented.

## What runs

- Phoenix metadata and SDK mark streams with stale detection, invalid-on-disconnect behavior, slot replay checks, and reconnect attempts.
- Jupiter discovery/search, two-sided midpoint validation, shared scheduling, caching, backoff, and observation storage.
- Integer index scores, immutable versions, AND/OR groups, levels and momentum, with unknown semantics and freshness checks.
- Wallet challenges, replay protection, sessions, private drafts, immutable signed policy documents, and audit history.
- Authenticated Phoenix account checks with atomic finalized native positions and quote collateral, including both thesis accounts. Hot and cold state are selected separately. Checks become stale after ten seconds.
- A two-second worker that persists condition evaluations. It never claims or submits an order.
- Durable rule identities, account uniqueness, unresolved-attempt locks, encrypted credential functions, and restart marking for reconciliation. These storage protections are not a functioning live executor.
- A browser-only condition sandbox. Its synthetic observations never enter live SQLite or collectors.

## Execution gate

Local LiteSVM tests demonstrate native delegate entry, reduce-only reduction and close, child-margin separation, and revocation using public deployed program binaries. Unsigned owner setup/revocation plans are also verified in that VM and remain internal. The current setup uses a dedicated parent/child namespace so public sync preserves delegation and restriction flags. Revocation clears both authorities; the parent grant must also be reviewed. These are local VM results. Public fills belong to other traders, not Eventual accounts.

Collateral swap capabilities, account-specific fill reconciliation, submission uncertainty, and sustained reconnect recovery remain unverified. Native positions work through finalized read-only RPC; official native margin views pass local nonflat and public flat-account probes but are not wired into execution. The application has no live submitter. Real-money testing requires explicit owner authorization for the wallet, amounts, and scope.

Read the [trust model](docs/trust-model.md), [server contracts](docs/server.md), [architecture](docs/architecture.md), [verification status](docs/verification.md), and [demo walkthrough](docs/demo.md).
