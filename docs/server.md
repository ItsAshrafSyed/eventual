# Server reference

The server runs one Hono process with SQLite, the Jupiter and Phoenix collectors, and a two-second observation loop. Transaction submission is absent. An environment flag cannot enable trading.

The non-overlapping loop computes index observations and evaluates entry and exit conditions for active theses. It persists the latest evaluation and its actual local evaluation time. Exits remain unknown before an actual entry fill. API reads also evaluate current cached observations so known closures and stale data cannot inherit an older true result. Evaluations do not claim a rule or change a thesis state while execution is blocked.

## State ownership

`Store` owns persistent state. SQLite uses WAL, foreign keys, immediate write transactions, a five-second busy timeout, and numbered migrations. The database file is restricted to its owner. Existing data is preserved when migrations run.

The alternative considered was a separate collector and worker service. One process keeps the request budget and durable claims in one place and avoids coordination infrastructure.

`JupiterScheduler` owns the shared outbound request budget, queue, in-flight deduplication, discovery cache, priority, and backoff. It allows only read-only Jupiter paths. It never changes providers. `JupiterCollector` owns subscription deduplication and records normalized observations. The scheduler retains the original receipt time when it serves a cached response.

The keyless budget is one request every 2.2 seconds by default. The interval cannot be less than two seconds until a higher budget is verified. HTTP `Retry-After` and rate-limit reset headers can delay requests. Errors use bounded exponential backoff. At most 100 prediction markets are subscribed. The first three active discovery markets form a small watchlist. Five-second quote targets depend on subscription count and the available budget.

The worker rebuilds subscriptions each cycle and excludes completed, cancelled, and expired theses. It subscribes the latest index versions and frozen versions referenced by active theses. Index constituents inherit their thesis priority. New position subscriptions evict lower-priority subscriptions at capacity. Position and armed-thesis subscriptions receive higher priority. Queue aging cannot overtake a higher priority class.

Interactive search and its event-detail lookups have priority 2, above passive watchlists and drafts, below armed theses (5) and positions (10). Background discovery remains priority -1. The browser allows up to 60 seconds for shared-budget search. Search requests use the documented `query` and `limit` parameters. When search omits markets, the collector retrieves details for the first three events through the same scheduler. Search can therefore return partial discovery. Failed or malformed event details return an explicit partial-results error while retaining valid matched markets. Discovery and search results accumulate in the market cache.

## HTTP interface

All responses prohibit caching. Every write requires an exact `Origin` match with `APP_ORIGIN`. Private endpoints require a wallet session. JSON bodies are limited to 64 KB. Invalid request bodies receive HTTP 400.

| Endpoint | Input or result |
| --- | --- |
| `GET /api/status` | Integration gates, collector status, `rpcConfigured`, `accountReservationConfigured`, and `executionEnabled: false` |
| `GET /api/markets` | Cached market metadata, normalized quotes, freshness, and collector errors |
| `POST /api/phoenix/account-inspection` | Authenticated `{account, delegate?}`. Atomic finalized native configuration, positions and quote collateral, plus an optional separate HTTP estimate. No transaction or mapping change. |
| `GET /api/phoenix/markets` | Phoenix metadata and marks for subscribed symbols |
| `POST /api/search` | `{query}`. Uses the common request budget. |
| `GET /api/observations?key=...` | Up to 1,000 stored observations in receipt order. Index observations require their owner's session. |
| `POST /api/auth/challenge` | `{owner}`. Returns a domain-bound message, challenge ID, and five-minute expiry. |
| `POST /api/auth/verify` | `{challengeId, signature}`. Signature is base64. Sets the session cookie. |
| `GET /api/auth/session` | `{owner}` or `{owner: null}` |
| `POST /api/auth/logout` | Deletes the current session |
| `GET /api/indexes` | All immutable versions for the authenticated owner and current computed values |
| `POST /api/indexes` | `{definition, indexId?}`. Editing creates a new version. Constituents require fresh active quotes. |
| `GET /api/theses` | Owner's saved theses and current entry/exit truth values |
| `POST /api/theses` | A shared `thesisSchema` document. Creates a draft. |
| `POST /api/theses/:id/arm` | Always HTTP 503 while integration verification is incomplete |
| `POST /api/theses/:id/pause` | Applies a permitted state transition |
| `POST /api/theses/:id/cancel` | Applies a permitted state transition, with no open or uncertain position |
| `GET /api/theses/:id/account` | The owner's public reservation, or null. No credential material. |
| `POST /api/theses/:id/account` | `{}`. Reserves an unused parent/child namespace and encrypted delegate. No on-chain setup. |
| `POST /api/theses/:id/policy-review` | `{policy}`. Reserves the pair idempotently. Returns public account scope, canonical document, SHA-256 hash, and exact message. |
| `POST /api/theses/:id/policy-authorize` | `{reviewId, signature}`. Records one signed immutable policy version. |
| `GET /api/history` | Owner's audit events, newest first |

## Phoenix read-only adapter

`PhoenixCollector` uses the installed `@ellipsis-labs/rise` 0.12.1 client. Metadata comes from `client.api.exchange().getMarkets()`. Mark observations come from `client.streams.markPrice(symbol, signal)`. The adapter starts SOL, BTC, and ETH subscriptions and rebuilds subscriptions from saved theses, with a maximum of 32 streams. Position subscriptions take priority at the limit. Old and duplicate stream positions are ignored. Disconnects append invalid observations and retry after two seconds. Freshness still rejects a silent feed after ten seconds.

The SDK mark stream provides slot and slot index but no provider timestamp. Stored mark observations therefore use `providerAt: null` and a separate actual local receipt time. Decimal prices are converted from the SDK's decimal representation to integer USD micros with downward rounding. This conversion does not establish exchange lot sizing or instruction price protection.

The API smoke run at `2026-12-04T02:14:32.498Z` retrieved 115 markets and fresh SOL, BTC, and ETH marks. It reported `executionEnabled: false`. This was read-only network access. It did not create an account, sign an order, or verify delegate execution. Automatic reconnect recovery has not been demonstrated against a forced live disconnection.

Known prediction-market close times are checked before condition evaluation and API reads. Crossing a close time appends an invalid observation immediately, even if the last quote remains within the normal freshness window.

## Phoenix account configuration

`PhoenixAccountReader` reads finalized base64 account data through the configured Solana RPC. It checks the runtime response envelope, Phoenix program owner, non-executable status, bounded decoder layout, embedded owner/account, and derived PDA using Rise 0.12.1. The expected owner always comes from the authenticated session.

The result reports the fixed thesis-child layout, restriction flags, known preference bits, and expected separate delegate. A supported child also requires its derived parent to match the owner, PDA index, 32-position layout, restrictions, and delegate. Omitting the delegate cannot produce `configurationVerified: true`. These are configuration checks, not proof of current positions, margin, liquidation isolation, or execution readiness. Cold trader fields alone are insufficient for those claims.

The endpoint uses `snapshot`, which discovers configuration and arena counts, then reads configuration, every registered GTI/ATB arena, the perp map, and mapped accounts in one finalized `getMultipleAccounts` response. One ten-second deadline covers discovery and final load. More than 100 keys, changed discovery, malformed layouts, noncanonical numeric tokens and regressing slots fail closed. Responses are bounded to 32 MiB. `inspect` remains available for configuration-only callers. `plannedDelegationScope` describes required setup scope, not active permission.

`snapshot.child` and `snapshot.parent` contain effective exact native positions and quote collateral. Hot membership must agree between the trader and global index; hot positions come from the active buffer. Cold positions come from the trader only. Unknown extensions fail closed. No source copies are merged. `snapshot.readAccounts` lists the complete atomic read; `snapshot.exchange` includes only active overflow arenas for instruction builders. Both use verified native u16 arena seeds, rather than the pinned SDK helper's u8 encoding.

Margin is available only for flat quote-only accounts without positions, orders, splines, conditions, spot collateral or locks. Other margin is explicitly unavailable. Hawkeye native margin probes are separate verification tools and are not called by this endpoint.

The endpoint requires the configured origin and wallet session. Simulation databases reject it. Requests share one in-flight read and a two-second minimum interval. Provider failures return a generic error without the RPC URL or API key. The tracked-fixture read-only probe is `node --env-file=.env probes/phoenix-account-read.mts`, restricted to the documented public SDK fixture owner/account, with explicit `PHOENIX_INSPECT_OWNER`, `PHOENIX_INSPECT_ACCOUNT`, and optional `PHOENIX_INSPECT_DELEGATE` public keys.

The optional trader snapshot uses the same SDK client's public `fetch` transport and the official `/v1/trader/state/{authority}?traderPdaIndex=...` endpoint. It has a three-second deadline and cancels responses exceeding 1 MiB while reading. The RPC identity check must succeed before this read. Account indices come from the verified RPC header. Failure preserves the configuration result and returns `traderState: null`.

Snapshot quantities stay exact native integer strings. Displayed margin uses decimal strings, never the SDK's floating `value`. Missing positions stay `null`, rather than an empty array. The raw boundary matters because Rise's high-level schema defaults omitted positions to `[]`. Missing or errored margin remains unavailable. A provider slot is not finalized RPC evidence, and no provider timestamp is inferred. Configuration and snapshot freshness expire independently after ten seconds. This read is not consumed by an executor.

## Authentication and policy signatures

Wallet verification uses Ed25519 against the base58 Solana public key. A challenge binds the configured origin, owner, nonce, issue time, expiry, and challenge ID. The database also binds the origin so another configured origin cannot consume that challenge. Successful verification consumes the challenge and creates a random twelve-hour session. Only the token hash is stored. Cookies are HTTP-only, SameSite Strict, and Secure when `APP_ORIGIN` is HTTPS. Repeated challenges are rate-limited per owner and globally.

Policy signatures bind the complete thesis, owner, account, policy version, policy limits, nonce, and authorization expiry. New version2 documents also bind the reserved parent, funding account, namespace, and delegate. Canonical JSON sorts object keys recursively and uses SHA-256. The authorization expiry is the policy expiry. The separate five-minute review expiry limits how long a signature can be submitted for that review. A policy review and signature do not establish on-chain ownership or delegation and do not enable trading.

Policy edits require a draft or paused thesis and a new review. Authorization rechecks the current thesis, reserved account scope, canonical hash, and exact message. Review consumption and policy insertion happen in one transaction. Concurrent reviews cannot overwrite the same policy version. The signed message explicitly says whether exits continue after policy expiry. Historical version1 signatures retain their original message format but cannot prepare live attempts. No execution occurs in this implementation, including exits.

## Recovery and credentials

Rule claims have a unique `(thesis_id, policy_version, rule_id)` identity. An unresolved attempt has a unique account constraint. Restart recovery marks prepared, submitted, and uncertain attempts as reconciling. It preserves signed bytes, transaction identity, blockhash, and validity height. Recovery does not replace, resubmit, or infer an outcome. An outstanding attempt blocks pause/cancel mutations until reconciliation.

`AccountProvisioner` reserves fresh namespaces 1–100 for flat, unfilled draft or paused theses without unresolved attempts. `PhoenixAccountReader.findUnusedNamespace` checks finalized parent/child presence in batches with a ten-second deadline. Any occupied address excludes that namespace. Existing database reservations are excluded too. There is no cleanup or namespace reuse.

Reservation generates an Ed25519 delegate and encrypts its seed with AES-256-GCM using a fresh nonce and authenticated owner, thesis, and child identity. The account mapping, credential ciphertext, and audit event commit together. Concurrent claims cannot allocate the same stored namespace. Repeat requests verify the encrypted seed derives the recorded public key. Wrong keys or incomplete legacy mappings fail closed. Simulation storage rejects reservation before RPC or key creation.

The master key must decode to 32 bytes and stays outside SQLite. Missing or invalid master configuration disables reservation. Endpoints return public account identities only. They never return seed bytes, ciphertext, or the master key. A reservation remains off-chain until separately authorized owner setup, which this API does not submit.

Each database has a persistent `live` or `simulation` identity. Reopening it in the other mode fails. The live Jupiter collector rejects simulation storage. Live and simulation database paths must differ. There is no live observation-injection or fire-now endpoint.

## Verification limits

Run `pnpm exec vitest run apps/server/src/server.test.ts` and `pnpm exec eslint apps/server`.

Tests use real SQLite, Hono requests, and generated Ed25519 keypairs. Provider tests use explicitly synthetic HTTP fixtures. They cover challenge replay, domain and expiry binding, session expiry, policy hash binding and replay, authenticated encryption, immutable index versions, unknown observations, request backoff, duplicate claims, restart recovery, uncertain transaction identity, and simulation storage isolation.

Phoenix account setup, account ownership, delegation, signed transaction persistence during real execution, fills, partial exits, liquidation, and revocation are not demonstrated by these server tests. The production adapter and order worker remain disabled. See [integration validation](integration-validation.md) for current evidence and blockers.

`API_HOST` defaults to `127.0.0.1`. Set it to `0.0.0.0` only behind your deployment's ingress. `APP_ORIGIN` is the public origin without a trailing slash. Persistent deployment requires a mounted volume for `DATABASE_PATH` and its WAL files.

## Momentum history budget

`GET /api/observations` accepts up to six repeated `windowMs` parameters, each from 1 to 3,600,000. Window responses include `coverage: complete | limited`. Complete means the query was not truncated, not that momentum has sufficient valid coverage. The worker retains exact baselines for each condition window sharing a source, current values, bucket edges, source transitions, and invalid samples. More than 50,000 raw observations returns limited coverage and unknown conditions. Default chart queries return the latest 1,000 observations.
