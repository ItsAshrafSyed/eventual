# Server reference

One Hono process owns the API, collectors, worker and SQLite connection. Production execution ports are read-only. The separate local native demo binds the same services to simulation storage and native VM transaction ports.

## HTTP boundaries

All writes require an exact `Origin` match with `APP_ORIGIN`. Private endpoints require a domain-bound wallet session. Bodies are limited to 64KB and responses prohibit caching. Owner data, index history, signed policies, operations and execution history are scoped to the authenticated owner. Keys, encrypted credentials and signed transaction bytes are never included in history responses.

| Endpoint | Behavior |
| --- | --- |
| `GET /api/status` | Mode, collectors, configuration and explicit local-native execution status |
| `POST /api/auth/challenge`, `/verify` | Expiring single-use wallet message challenge and session |
| `GET /api/auth/session`, `POST /api/auth/logout` | Current owner and session termination |
| `GET /api/markets`, `/api/phoenix/markets` | Cached discovery, quotes, marks and freshness |
| `POST /api/search` | Jupiter discovery through the shared scheduler |
| `GET /api/observations` | Recorded history. Index history is private. |
| `GET /api/example` | Real-market example readiness. Public read. |
| `POST /api/example` | Authenticated atomic creation of the weighted index and draft |
| `GET`, `POST /api/indexes` | Private immutable index versions |
| `GET`, `POST /api/theses` | Drafts, live condition truth, native position receipt metadata and last block reason |
| `POST /api/theses/:id/arm` | Mainnet rejects. Bound local-native simulation may arm after verification. |
| `POST /api/theses/:id/pause`, `/cancel` | Validated lifecycle transition |
| `GET`, `POST /api/theses/:id/account` | Public identity reservation, encrypted per-thesis delegate retained server-side |
| `POST /api/theses/:id/policy-review`, `/policy-authorize` | Canonical format-3 review and single-use signature authorization |
| `GET`, `POST /api/theses/:id/owner-operations` | Owner-operation history and unsigned native plan/simulation |
| `POST /api/theses/:id/owner-operations/:operationId/sign` | Mainnet rejects. Local-native route validates and persists exact signed bytes before VM execution. |
| `POST /api/theses/:id/owner-operations/:operationId/confirm` | Authoritative outcome reconciliation |
| `POST /api/phoenix/account-inspection` | Authenticated native account, position and margin evidence |
| `GET /api/executions`, `/api/history` | Actual attempts, trigger explanations, verified fills and audit history |
| `POST /api/demo/fund-wallet`, `/api/demo/fire` | Authenticated local-native controls only. Production rejects. |

## Data and scheduling

One shared Jupiter scheduler allows only read-only provider paths. It caches discovery, deduplicates requests, honors retry/reset headers and backs off. Its default interval is 2.2 seconds. It does not switch providers. Search detail fan-out is bounded. Positions and armed theses take priority over discovery and drafts.

The two-second evaluation loop does not overlap itself. It rebuilds subscriptions, maintains referenced immutable indexes and evaluates cached observations. Phoenix streams reconnect and invalidate stale data. Conditions never infer true from missing or invalid observations.

The native reader obtains parent/child positions and registered arenas in one finalized bank. Hawkeye portfolio and per-asset margin views retain separate slots and receipt times. Unsupported collateral, membership or risk state fails closed. Optional HTTP trader state is provider-reported and never substitutes for native execution receipts.

## Persistence

`Store` applies numbered migrations transactionally, enables WAL and foreign keys, and uses private file permissions. Native monitor receipt time uses `accounts.verified_at`; its exact bank uses `last_position_slot`. This records position observation, not permanent delegation approval.

Rule claims, attempts, fills, owner operations and audit records survive process restart. Signed uncertain transactions stay locked. Each database permanently binds live or simulation mode. Run one API process per database. The master key is a separate secret, not a database value.

See the [execution reference](execution.md), [trust model](trust-model.md) and [integration evidence](integration-validation.md).
