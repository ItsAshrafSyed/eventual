# Verification status

This is an implemented Phase Zero and independent application foundation. It is not a completed live P0 trading system.

## Automated application checks

On December 7, 2026, Node 26.9.0 and pnpm 12.5.1 passed these commands:

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

The current application suite has 218 tests in 12 files across core domain logic, real SQLite/Hono behavior, form inputs, startup, protected Phoenix instructions, reservations, durable attempts and native snapshots. Coverage includes deterministic indexes, freshness, unknown AND/OR semantics, momentum coverage, malformed numbers, challenge replay/domain/expiry, signed policy binding, encryption integrity, immutable versions, projected exposure, expiry/revocation checks, exit priority, lifecycle guards, durable claims, unresolved-attempt uniqueness, restart marking, subscription budgets, closed quotes and simulation isolation. Earlier checkpoint counts below are historical.

The disconnected execution components additionally test actual SDK price/quantity fields, historical local-VM Ed25519 signatures, transaction tampering, atomic insert failure, uncertain restart recovery, superseded policies, receipt identity and slot checks, duplicate fills, partial entries, partial exits, complete closes, and external position changes. These receipts are synthetic simulation inputs. They do not establish live RPC provenance. See [execution components](execution.md).

These are domain/storage tests, not evidence of a working live order executor. Partial-fill and reduce-only behavior are additionally exercised by the local native VM probe. No live retry, finality, partial-fill continuation, or external-position reconciliation loop exists.

The production build compiles and renders the homepage. Local HTTP checks confirmed public status and market endpoints, private-route rejection without authentication, real Jupiter observations, 115 Phoenix metadata entries, and real SOL/BTC/ETH marks. Graceful shutdown was tested after correcting duplicate-signal handling.

## Phase Zero probes

The root agent independently reran `pnpm probe:phoenix:capabilities` with the explicitly configured dumped public binaries. The pinned-source LiteSVM test passed. The official Rust event decoder completed with upstream deprecation warnings and no decoder failures. The resulting fixtures contain 27 local experiment records and 87 decoded protocol events. Both short and long quote-capped entries partially filled below the gross quote cap and were then closed reduce-only. These local results are not imported by application collectors.

The owner planner and shared address helper have seven SDK-decoder/address tests for derivation, signer roles, ordered restrictions/funding/delegation, exact u64 quantities, revocation, and rejected inputs. Its separate native VM test executes the actual planner, checks failed-setup rollback and exact native error causes, compares collateral across revocation, proves a subsequent delegate rejection, and demonstrates non-owner sync changing the child delegate/preferences. These are local results.

The [integration report](integration-validation.md) records exact SDK versions, program hashes, commands, signer checks, public live reads, and limits. No external transaction was submitted. Public fill signatures belong to other traders.

## Independent code review

A separate reviewer found and verified fixes for malformed subscription crashes, private index-history exposure, known-close freshness, subscription starvation, fractional leverage parsing, stale Phoenix labels, saved exit-rule visibility, process exit-status propagation, and bounded history retrieval. Core fixes include safe malformed-number validation, source identity, invalid historical marks, and no-rearm entry guards. A second-model audit confirmed that the documented live execution gate matches the code.

The account/snapshot continuation received independent code and trail review. Findings fixed include stale configuration badges, private-fixture publication risk, sequential request deadlines, SDK defaults for omitted positions, response-size buffering, watchlist search starvation, and malformed HTTP200 detail handling. The review requested `gpt-6.1-terra`; the reviewer could not attest its runtime model identity, so cross-family diversity is unproven for this continuation. The root agent ran the checks and network/browser probes; the reviewer did not rerun them.

The owner-plan continuation received independent code and trail review. The native failure causes, quote collateral across revocation, parent capacity, and unrelated sync signer were checked explicitly. Code review ran five unit tests and root TypeScript checking; the root agent ran the full suite and VM pipeline. Reviewers requested `gpt-6.2-astra` and `gpt-6.1-terra`, but their runtime identities remain unattested. No verified cross-family claim is made.

The decision trail is [decisions.tsv](decisions.tsv). Its first three timestamps were reconstructed estimates. A later audit row explicitly supersedes them. They are not measurement evidence. The cross-model auditor inspected files and fixtures but did not have the full conversation transcript or independently rerun the network probes.

## Browser verification

Native Chrome access became available after the earlier cmux onboarding failures. Desktop and mobile (390 × 741) visual checks exercised the overview, recorded charts, thesis and index dialogs, and wallet discovery. A clipped mobile dialog was fixed and inspected again. Keyboard checks covered condition addition/removal and Escape dismissal. Removing a condition preserved the remaining row's decimal threshold. A later desktop pass verified market pagination, matched Bitcoin search results after correcting passive-watchlist starvation, and disabled account inspection without authentication. Wallet discovery detected an installed compatible wallet; no wallet signature or transaction was requested during these checks.

Authenticated saves, signed wallet/policy flows, and the authenticated account-inspection form have not been exercised end to end in the browser. No screenshot files are committed. These observations do not establish complete accessibility or browser coverage.

The added account tests use serialized account bytes from the actual local VM, including revocation and preference changes. They cover owner/PDA identity, layout bounds, malformed RPC envelopes, API authentication, throttling, credential-error redaction, raw trader-state presence, exact native quantities, duplicate identities, partial snapshot failure, and response-size cancellation. Search tests preserve parent event context across quote refresh and restart, and reject unrelated cached markets in search results. Exact threshold parsing covers decimal probabilities and prices.

## Unavailable dependent functionality

Live account setup, production nonflat margin, collateral swap capability verification, sustained stream recovery, continuous account-position/trader streams and gap recovery, native delegation and revocation UI, signed-transaction persistence within an executor, submission authorization, real order submission, confirmation/fill reconciliation, bounded partial-exit continuation, and live execution history remain blocked or unimplemented. Read-only finalized native position inspection is now implemented. No environment switch enables trading. See [trust-model.md](trust-model.md).

## Sync safeguard continuation

The revised production planner passes the native fixed-layout suite with 17 local transactions and six state/summary records. The original capability suite still has 27 records and 87 officially decoded events. Root application tests cover paired finalized RPC reads, parent identity and delegate mismatches, missing evidence, non-regressing slots, and rejection of the legacy shared-parent layout. Native limits and occupied-namespace failures are retained in the probe, rather than inferred from TypeScript types.

The prior temporary test failure came from running fixture-consuming tests before the producer had replaced an incomplete failed-run fixture. The native run and application suite were rerun sequentially. Account fixture loaders now require `completed: true`. Authenticated account-result browser QA remains outstanding; new authority and snapshot-coverage text is compiled but not claimed as browser-verified.

## Paired reservation checkpoint

The final root run passed `pnpm test` with 182 tests in 11 files, `pnpm typecheck`, `pnpm lint`, and `pnpm build`. Reservation tests use real SQLite and crypto with explicitly synthetic RPC responses. They cover occupied namespaces, malformed JSON-RPC versions/IDs, concurrent duplicate calls, rollback, key recovery, legacy master encodings, missing/tampered/replaced credentials, v1 signature compatibility, v2 role binding, policy consumption, and simulation rejection. Credential failure leaves reviews unconsumed and does not create a replacement key.

The retained read-only reservation probe at `2026-12-07T02:33:22.815Z` used the configured RPC, a generated owner, and disposable local storage. It found absent accounts at finalized slot 478419207, signed format2 policy revision1 locally, rejected replay, and reopened the same encrypted delegate. This is not native setup or a user-wallet browser result. See [integration validation](integration-validation.md#off-chain-reservation-and-paired-policy-binding).

Chrome visual inspection covered the production public terminal at desktop size and a 390×741 responsive viewport. Fresh provider data, builder layout, an added reduce-only exit condition, focus outlines, and Escape dismissal were observed. The new private policy screen is typechecked and built but still needs authenticated browser verification. No owner-wallet signing or transaction flow was exercised. Both local task services were stopped afterward.

## Native snapshot and margin continuation

The final root run passed all 218 application tests, type checking, linting and production build. The paired quote-authority VM probe passed 19 transactions with six expected failures. The native snapshot VM producer passed and retained cold/hot bytes with matching independent effective state. The downloaded official Hawkeye binary passed a separate nonflat native VM test. Root reran each native producer sequentially before consuming its fixtures.

The finalized public snapshot probe passed at slot478431113. The read-only native margin simulation passed at slot478432815, after its position snapshot at slot478432814. This public account was flat; nonflat native margin was tested locally. No external transaction was signed or submitted. See the [integration report](integration-validation.md#finalized-native-account-snapshots).

Independent review found and checked fixes for rounded numeric tokens, missing native map bounds, inactive arenas leaking into instruction metas, and revoked-parent labeling. Margin-probe review found a valid u64 compatibility issue and destructive fixture initialization. Both were fixed. A planted missing-artifact run failed as expected while preserving both retained margin fixtures byte-for-byte. Tests and native return decoding are evidence of their stated behavior, not autonomous readiness.

Final independent code and scoped trail review found no remaining blocking findings in these units. It checked tool records and artifacts without rerunning network requests. The reviewer was requested as `gpt-6.2-astra`; its runtime identity and cross-family diversity are unverified. This review does not clear the remaining MVP execution gates.

Chrome checks at desktop size and 390×741 covered the unauthenticated account gate and responsive layout. The condition sandbox returned true at 6,500 bps, false at 5,000 bps, and a range error at 10,001. It explicitly created no order. This is condition evaluation only, not the requested execution Fire Now feature. Authenticated native-result rendering and wallet/policy signing remain unverified in the browser. No new chart or authenticated-flow completion is claimed.

The configured Jupiter, RPC and encryption secrets had zero matches in reviewable files and generated frontend assets. The ignored `.env` retained mode0600. No new environment input was required.
