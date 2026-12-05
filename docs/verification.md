# Verification status

This is an implemented Phase Zero and independent application foundation. It is not a completed live P0 trading system.

## Automated application checks

On December 5, 2026, Node 26.9.0 and pnpm 12.5.1 passed these commands:

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

The application suite has 119 tests across core domain logic, the real SQLite/Hono backend, decimal form inputs, process startup failure propagation, configurable API proxy ports, protected Phoenix instructions, and durable attempts. Coverage includes deterministic integer indexes, freshness, unknown AND/OR semantics, momentum coverage over 36,001 samples with exact multiple-window baselines, malformed numeric inputs, owner challenge replay/domain/expiry, policy binding, encryption integrity, immutable versions, projected exposure, expiry/revocation prechecks, exit priority, lifecycle guards, durable claims, unresolved-attempt uniqueness, restart marking, cancelled uncertain attempts, subscription budgets, closed quotes, and simulation storage isolation.

The disconnected execution components additionally test actual SDK price/quantity fields, historical local-VM Ed25519 signatures, transaction tampering, atomic insert failure, uncertain restart recovery, superseded policies, receipt identity and slot checks, duplicate fills, partial entries, partial exits, complete closes, and external position changes. These receipts are synthetic simulation inputs. They do not establish live RPC provenance. See [execution components](execution.md).

These are domain/storage tests, not evidence of a working live order executor. Partial-fill and reduce-only behavior are additionally exercised by the local native VM probe. No live retry, finality, partial-fill continuation, or external-position reconciliation loop exists.

The production build compiles and renders the homepage. Local HTTP checks confirmed public status and market endpoints, private-route rejection without authentication, real Jupiter observations, 115 Phoenix metadata entries, and real SOL/BTC/ETH marks. Graceful shutdown was tested after correcting duplicate-signal handling.

## Phase Zero probes

The root agent independently reran `pnpm probe:phoenix:capabilities` with the explicitly configured dumped public binaries. The pinned-source LiteSVM test passed. The official Rust event decoder completed with upstream deprecation warnings and no decoder failures. The resulting fixtures contain 27 local experiment records and 87 decoded protocol events. Both short and long quote-capped entries partially filled below the gross quote cap and were then closed reduce-only. These local results are not imported by application collectors.

The [integration report](integration-validation.md) records exact SDK versions, program hashes, commands, signer checks, public live reads, and limits. No external transaction was submitted. Public fill signatures belong to other traders.

## Independent code review

A separate reviewer found and verified fixes for malformed subscription crashes, private index-history exposure, known-close freshness, subscription starvation, fractional leverage parsing, stale Phoenix labels, saved exit-rule visibility, process exit-status propagation, and bounded history retrieval. Core fixes include safe malformed-number validation, source identity, invalid historical marks, and no-rearm entry guards. A second-model audit confirmed that the documented live execution gate matches the code.

The decision trail is [decisions.tsv](decisions.tsv). Its first three timestamps were reconstructed estimates. A later audit row explicitly supersedes them. They are not measurement evidence. The cross-model auditor inspected files and fixtures but did not have the full conversation transcript or independently rerun the network probes.

## Browser verification

Desktop/mobile visual QA, keyboard traversal, installed-wallet interaction, and browser error-flow exercises remain unverified. Both the browser host and native Computer Use entry points were attempted. The native tool repeatedly returned `Computer Use onboarding is still in progress. Finish setup in cmux, then retry`, including after the user's retry message. No screenshot or browser-success claim is made.

On December 5 a fresh native Chrome state request did not return before cancellation. This retry did not establish browser access or complete any UI checks.

The UI includes responsive layouts, semantic forms, native modal focus handling, accessible observation tables, visible focus styles, and reduced-motion support. Source inspection and a production build do not prove their visual or interactive quality.

## Unavailable dependent functionality

Live account setup and ownership checks, collateral swap capability verification, sustained stream recovery, live account positions/trader streams, native delegation and revocation UI, signed-transaction persistence within an executor, submission authorization, real order submission, confirmation/fill reconciliation, bounded partial-exit continuation, and live execution history remain blocked or unimplemented. No environment switch enables them. See [trust-model.md](trust-model.md) before extending the system.
