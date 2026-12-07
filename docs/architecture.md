# Architecture

One Node process owns the Hono API, SQLite connection, collectors and non-overlapping evaluation loop. Next.js serves the terminal and proxies `/api` to Hono. A persistent directory holds SQLite and its WAL files. There is no external queue or worker fleet.

## State ownership

`packages/core` owns validation, integer arithmetic, conditions, indexes, policy limits and lifecycle transitions. Observations preserve provider timestamps separately from local receipt times. Missing provider timestamps remain null.

`apps/server` owns wallet authentication, immutable persisted documents, account reservations, owner operations, scheduling, execution and receipts. SQLite constraints own account uniqueness, rule claims and unresolved attempt locks. Nested commands use savepoints under an immediate outer transaction.

`JupiterScheduler` owns one shared rate budget, deduplication, discovery cache and backoff. Collectors store real observations. Frozen index versions referenced by armed theses remain subscribed. Positions and armed theses take priority.

`ExecutionWorker` owns account-level concurrency and reconciliation. A native port supplies verified account observations, exact simulations and finalized transaction metadata. The production port is read-only and rejects submission. The local native port executes actual pinned programs in LiteSVM.

`apps/web` owns builder state and displays API observations, native positions, policy reviews and execution history. Wallet signatures authenticate the owner and approve immutable policies. Mainnet transaction signing is disabled. Disposable simulation owner keys stay in browser memory; backend delegate keys never enter browser bundles.

## Simulation boundary

The local demo replaces the production API process, not its individual guards. It uses a separate mode-bound SQLite database and master key, a local-only Wallet Standard wallet and an actual native VM. The runner does not load `.env` or forward provider keys. Synthetic prediction observations enter only the simulation store. Fire Now changes observations and cannot bypass rule checks.

## Native evidence

Finalized position reads include the mapped parent, child, configuration, perp map and registered GTI/ATB arenas in one bank. Native Hawkeye portfolio and asset views have separate slots. Exact order simulation is required in addition to margin evidence. Fill reconciliation binds signed bytes and native events to the account and market.

The [trust model](trust-model.md) describes broader native authority, fee limits and the disabled mainnet boundary. The [integration report](integration-validation.md) distinguishes inspection, native simulation and live read-only verification.
