# Eventual architecture

One Node process owns the Hono API, SQLite connection, collectors, and non-overlapping evaluation loop. Next.js serves the terminal and proxies `/api` to Hono. A single persistent volume holds SQLite in WAL mode. No external queues or worker fleet.

## Data ownership

`packages/core` owns pure validation, integer arithmetic, condition evaluation, policy limits, and lifecycle transitions. Observations retain provider time separately from receipt time. Missing provider timestamps remain null. Synthetic data is confined to simulation and never inserted into live observations.

`apps/server` owns authentication, immutable persisted documents, collector scheduling, and audit history. Account and attempt uniqueness belong in SQLite constraints. Live execution is disabled because the local native capability suite does not establish live account identity, collateral swap restrictions, finality, or account-specific execution reconciliation. See integration-validation.md for the bounded local results.

`apps/web` owns local builder state and displays API data. Wallet signatures authenticate the owner; connection alone does not authenticate. No provider keys or delegates enter browser bundles.

## Alternatives considered

A shared full-stack Next.js server would use fewer entry points, but collector lifecycle would depend on request/server framework behavior. The selected Next.js plus one Hono process directly follows the requested runtime and gives scheduled work one owner. Deployment needs two processes, only one of which owns background work and storage.

A separate simulation service is unnecessary. Simulation uses a separate database and explicit mode identity with no transaction submission implementation. Tests prove mode boundaries.

## Integration gate

Source inspection is not behavioral verification. No configuration flag enables live execution. Implementing a submitter requires verified program fixtures, delegated entry and reduce-only exit demonstrations, prohibited-action tests, revocation tests, and explicit owner authorization for wallet, amounts, and scope.
