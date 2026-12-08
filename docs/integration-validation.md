# Integration validation

Phase Zero began on December 4, 2026 with source inspection and local LiteSVM validation. On December 8, the explicitly owner-approved mainnet SOL test completed USDC funding, isolated-child delegation, delegate-only entry, reduce-only close, dropped-exit restart recovery, owner revocation and withdrawal of all USDC collateral. The final independent snapshot verified zero mapped collateral and 0.258015 wallet USDC. [Sanitized mainnet evidence](../probes/fixtures/mainnet-sol-round-trip.json) records transaction identities, slots, amounts and remaining limitations.

No owner secret was requested. The mainnet test used the connected owner's approvals and a separate encrypted delegate. Local VM signing instead uses deterministic SDK fixture identities; its signatures and fills remain simulation data without public transaction links. Post-revocation mainnet rejection was checked by unsigned simulation, not another broadcast order. Live add/trim, other markets and sustained production reliability remain unverified. Historical checkpoints below retain the failures and evidence that led to the final result.

## December 7 quote coverage and submission-status correction

`node probes/phoenix-quote-coverage.mts` used Node 26.9.0 and the pinned `@ellipsis-labs/rise` 0.12.1 from this Mac. It acquired fresh marks for **115 of 115 active Phoenix markets**, without an RPC client, wallet or transaction submission. The exact public metadata and observations are in `probes/fixtures/phoenix-quote-coverage.json`. This proves read-only coverage from the local runtime; the deployed runtime must be checked after deployment.

The missing prices were an Eventual subscription limit, not absent Phoenix data. `PhoenixCollector` subscribed by default only to SOL, BTC and ETH and capped additional per-symbol streams. It now uses one supported `client.streams.marketStatsV2(undefined, signal)` all-market subscription. The installed SDK's `src/ws/adapters/market-stats-v2/ports.d.ts`, `wire.d.ts`, `adapter.ts` and `src/ws/adapters/market-stats/normalize.ts` are shipped in `dist/index.d.ts` and `dist/index.js`. The normalizer converts provider seconds to milliseconds; the application preserves that provider timestamp separately from local receipt.

Freshness remains ten seconds. A first snapshot establishes a mark-slot baseline and cannot immediately authorize execution. A later advancing `markPriceSlot` is required. Duplicate/reordered batches and repeated mark slots cannot renew freshness, even when heartbeat timestamps advance. A reconnect starts a new baseline. No slot-to-wall-clock timestamp is fabricated. Missing slot evidence leaves a mark unavailable.

Discovery quotes stay in memory. Default charts, all thesis-requested markets and markets read through `/api/observations` are persisted as actual observations. Draft previews receive a sixty-second recording lease, refreshed by their existing history polling. This avoids writing all 115 discovery feeds continuously. Momentum still requires actual sufficient historical coverage; a new selection has no invented history.

`node scripts/cache-market-assets.mts` cached 115 official logos from the actual metadata `logoUri` fields. It accepts only `https://phoenixcdn.trade/logos/`, rejects redirects, bounds each asset to 256KB and uses four concurrent downloads. The static manifest is `apps/web/app/asset-images.json`; logos are under `apps/web/public/assets/markets/`. Metadata `assetClass` is retained as `category`. Jupiter's actual event `metadata.imageUrl` and market `rulesPrimary` are retained as `eventImageUrl` and `resolutionDetails`, including across quote refresh and restart. Event image URLs require HTTPS without embedded credentials.

At this December 7 checkpoint, the status check was corrected to report verified local fills/recovery separately from an unverified funded mainnet journey. The outstanding verification was an explicitly authorized wallet/amount/scope test. The December 8 mainnet evidence below supersedes that earlier status; it does not turn local add/trim results into mainnet verification or weaken any execution gate.

Official references inspected for this pass are [Phoenix SDK](https://github.com/Ellipsis-Labs/rise-public/tree/master/ts) and [Jupiter Events & Markets](https://developers.jup.ag/docs/prediction/events-and-markets). Source inspection, the read-only probe above and earlier native VM demonstrations are different evidence levels.

## Reproduce

Prerequisites are pnpm `12.5.1`, Node `26.9.0` as tested, a Rust toolchain for local protocol event decoding, and network access. The Rust decoder is a validation tool, not an application service. Cargo `1.98.1` was tested. Dependencies are pinned in `pnpm-lock.yaml` and `probes/phoenix-events.Cargo.lock`.

```sh
pnpm install --frozen-lockfile
node probes/phoenix-source.mts > probes/fixtures/phoenix-runtime.json
node probes/phoenix-instructions.mts
node probes/phoenix-streams.mts
JUPITER_PROBE_EVENT_ID=POLY-1498317 SOLANA_RPC_URL=https://api.mainnet-beta.solana.com node probes/runtime.mts
```

Public mainnet RPC is selected explicitly for these read-only commands. The probes do not fall back to another provider. RPC URLs are omitted from fixtures because a configured URL can contain a credential. An API key is optional for this exploration and stays in the server environment when configured.

```sh
PHOENIX_PROBE_RPC_URL=https://api.mainnet-beta.solana.com node probes/phoenix-program-dump.mts
RISE_SDK_LOCALNET_ETERNAL_SO=/tmp/eventual-phoenix-programs/phoenix_eternal.so \
RISE_SDK_LOCALNET_EMBER_SO=/tmp/eventual-phoenix-programs/phoenix_ember_program.so \
node probes/phoenix-litesvm.mts
RISE_SDK_LOCALNET_ETERNAL_SO=/tmp/eventual-phoenix-programs/phoenix_eternal.so \
RISE_SDK_LOCALNET_EMBER_SO=/tmp/eventual-phoenix-programs/phoenix_ember_program.so \
node probes/run-phoenix-vm.mjs
PHOENIX_PROBE_RPC_URL=https://api.mainnet-beta.solana.com node probes/phoenix-public-transaction.mts
```

The dump only calls `getAccountInfo` for the allowlisted Phoenix and Ember programs and their ProgramData. It validates loader ownership, loader-state tags, executable flags and ELF framing before writing public binaries under `/tmp`. The VM runner downloads exact pinned official source into `/tmp`, verifies its fixture against the installed SDK, runs Eventual's direct native capability experiment, then decodes successful CPI event bytes with the official Rust event crate. It has no RPC client or external transaction submission path. Program upgrades change binary hashes and require a fresh report; they do not inherit these results.

Without configured artifacts the LiteSVM preflight exits nonzero. Without `SOLANA_RPC_URL`, the Jupiter runtime probe still saves its results but exits nonzero with the RPC-version check explicitly blocked. Each network run overwrites generated fixtures with new observation times. These fixtures are historical evidence, never live observations.

## Exact versions and sources

| Component | Version / identity |
| --- | --- |
| Runtime | Node `26.9.0`, Darwin arm64 |
| Package manager | configured pnpm `12.5.1`; initial compatible lock generated with `11.13.1` |
| TypeScript / Vitest | `5.9.3` / `4.1.7` |
| Rise | `@ellipsis-labs/rise@0.12.1` |
| Kit | direct `8.4.0`, Rise's locked transitive `8.6.0` |
| LiteSVM TS/native | `1.4.1` |
| Official source | commit `84e95e5946aae60d4911ec509d43c1c27d5d3a62` |
| Rust event/math crates | `phoenix-rise-events@0.15.0`, `phoenix-rise-math@0.15.0` from the same commit |
| Decoder direct libraries | serde `1.0.228`, serde_json `1.0.145`, base64 `0.22.1`; full resolution in probe Cargo lock |
| Eternal program | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`, deployed slot `476706611`, SHA256 `de072ffb995179fc20629f9eed1537ae43e02521edc0cba3d4c724d2409f4698` |
| Ember program | `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy`, deployed slot `395020704`, SHA256 `cbf33bb02b0f6b30dcc8083e80ee7e3e9565647236b084074fc754aa6753ded0` |

Primary references are the [pinned Rise SDK source](https://github.com/Ellipsis-Labs/rise-public/tree/84e95e5946aae60d4911ec509d43c1c27d5d3a62/ts), [official event-indexing guide](https://github.com/Ellipsis-Labs/rise-public/blob/84e95e5946aae60d4911ec509d43c1c27d5d3a62/rust/docs/event-indexing.md), [Jupiter prediction overview](https://developers.jup.ag/docs/prediction), [events and markets](https://developers.jup.ag/docs/prediction/events-and-markets), and [Jupiter documentation index](https://developers.jup.ag/docs/llms.txt). Directly fetched source, installed types and actual responses supersede stale search snippets.

Installed order, collateral, packet, registration and preference source files were byte-compared with the pinned commit and matched. `phoenix-vm-provenance.json` records exact archive, fixture and binary hashes. The simulator uses the official `ts/tests/test-harness/localnet.ts` and canonical `default-localnet.json`; Eventual's experiment source is `probes/phoenix-capabilities.test.ts.template`.

## Phase Zero evidence matrix

| Required check | Actual result | Evidence level |
| --- | --- | --- |
| 1. Exchange metadata and supported markets | SDK `api.exchange().getSnapshot()` and `.getMarkets()` succeeded. 115 markets returned; SOL asset 0 and BTC asset 1 active in live metadata. Tick size and lot decimals retained per market. | Live read-only |
| 2. Owner trader / child initialization and funding | Canonical owner registration/deposit setup replayed. Dedicated child index 1 registered with maxPositions 1. Owner transferred collateral separately. With only $1 in child, a $1,005 entry failed even though parent was funded; parent balance and child position stayed unchanged. | Local LiteSVM |
| 3. Native delegation | Owner-signed `buildDelegateTraderIxResolved` changed child's `positionAuthority` to a separate local signer. | Local LiteSVM |
| 4. Entry without owner order signature | Direct price-bounded IOC entry executed with delegate as fee payer and sole required signer. Owner was absent from transaction signatures. Position became 100 base lots, equivalent to 0.01 BTC under this fixture. | Local LiteSVM |
| 5. Explicit reduce-only reduction / close | Reduce-only ask filled 40 lots, leaving 60; second reduce-only ask filled 60, leaving 0. A reduce-only ask while flat failed without reversal. | Local LiteSVM |
| 6a. Delegate withdrawal | Direct delegate-signed quote withdrawal against child failed `IncorrectAuthority`. | Local LiteSVM, this instruction only |
| 6b. Delegate collateral transfer | Transfer of 1 quote lot from child to owner's parent succeeded despite disabled sweep and swap preferences. Delegation is broader than Eventual policy. | Local LiteSVM |
| 6c. Sweep / preferences | With bits 3, permissionless sweep failed `MissingRequiredSignature`; an explicitly delegate-signed sweep failed `IncorrectAuthority`; neither moved collateral. Delegate preference edit failed `IncorrectAuthority`. Owner cleared sweep bit, after which a permissionless sweep moved all remaining child quote collateral to parent. | Local LiteSVM |
| 6d. Delegate collateral swap | Both disabled preferences were read from actual simulated state. No valid spot-collateral plus venue swap fixture was exercised. Cannot claim swap acceptance or rejection. | Unverified, critical gap |
| 6e. Account separation | Parent order signed by child delegate failed `IncorrectAuthority`. Parent had no BTC position while child traded. Child-margin failure did not draw from parent. Liquidation/cross-market isolation was not tested. | Local LiteSVM, bounded scope |
| 7. Owner revocation | Owner rotated native position authority back to owner. Delegate order then failed `IncorrectAuthority` while child still had sufficient collateral. A fresh blockhash prevents duplicate-transaction rejection from masquerading as revocation. | Local LiteSVM |
| 8a. Local actual fills and identities | 87 official decoded protocol events, including OrderFilled and TradeSummary. Entry 100 lots at 100500 ticks, reduction 40 at 99500, close 60 at 99500. Both quote-capped entries fill two lots. Exact quote lots, fees, local signatures and pre/post positions retained. | Local LiteSVM |
| 8b. Public actual fills and transaction identity | SDK market-fill history and all-market fill stream returned quantities, prices, timestamps and signatures. A returned signature was independently confirmed by RPC, with no transaction error and Phoenix in its account keys. These are public fills belonging to other traders. | Live read-only |
| 8c. Eventual account reconciliation | No live Eventual account or execution exists. Account-history mapping, live trader-state feed, finality/backfill and crash recovery against real fills were not demonstrated. | Unverified, critical gap |
| 9. Jupiter | Discovery, search, event detail, market detail, orderbook, and trading-status all returned HTTP200 from this process. A previously discovered real event now returned closed markets with yes/no results and an ISO resolveAt. Response shapes validated. No geographical egress country was inferred. | Live read-only |

Fixture BTC is asset 0 with 4 lot decimals. Live metadata BTC is asset 1. The fixture's market configuration is confined to the probe and is never substituted into live trading.

## Important native-authority findings

Registration with `disableCollateralSweep: true` produced preference bits 3. The subsequent `SyncParentToChild` copied the parent's sweep preference and changed child bits to 2. The tested setup therefore restores disabled preferences **after sync**, signs that change with the owner, then reads the header again. Checking registration parameters alone would have missed this.

The verified quote sweep builders are `buildTransferCollateralChildToParentIxResolved` and `buildTransferCollateralChildToParentIx`. The raw builder has no required instruction signer. Backend code must not infer signer requirements from the wrapper's `positionAuthority` field.

The native delegate transferred quote collateral from the tested child to the owner's parent account. A signed off-chain policy does not cryptographically restrict this capability. An operator with delegate keys or a compromised backend can attempt actions outside the thesis policy. Phoenix program checks and Eventual backend checks are separate trust boundaries.

Owner revocation stops the tested delegated order path. It does not remove the public ability to perform an owner-enabled permissionless sweep. Revocation must warn about any unmanaged open position, and account preferences still need inspection.

## Jupiter response contract and budget

The [current overview](https://developers.jup.ag/docs/prediction) permits exploration without a key at 0.5 requests/second and recommends an `x-api-key` for production. Some narrative subpages still list an API key as prerequisite. Runtime keyless GET requests succeeded. This does not establish a guaranteed production entitlement. Each probe used a serial 2,200ms request interval. Actual `x-ratelimit-current`, `x-ratelimit-remaining`, `x-ratelimit-reset`, HTTP Date and Retry-After headers, where supplied, are saved. No deliberate quota exhaustion or HTTP429 response was tested.

The server must budget all users and theses through its one scheduler. At 0.5 RPS, two unique markets already need approximately 4.4 seconds for one polling round, excluding discovery or retries. Larger subscription sets cannot all update every 5 seconds without a larger verified budget. No fallback provider is authorized.

Live market detail is flat, with `pricing.buyYesPriceUsd` as YES ask and `pricing.sellYesPriceUsd` as YES bid. Prices are integer micro USD. The observed 228000 / 227000 quote yields 2275bps using `floor((ask+bid)/200)`. Use only a valid two-sided midpoint, then apply status, range, spread and freshness guards. The response has no quote-source timestamp. `providerAt` stays null; local receipt and HTTP Date are not promoted to a provider quote timestamp.

`GET /events/search?query=bitcoin&limit=1` returned 10 event rows with empty market arrays in the captured response. The documented limit did not constrain this response. Event detail supplied full markets, so discovery/search consumers must cache event detail and spend the shared budget on that lookup rather than assuming nested markets are always populated. Do not assume undocumented search parameters work.

Orderbook has `yes`, `no`, `yes_dollars`, `no_dollars`, all bid arrays. Dollar arrays preserve exact decimal price strings; cent arrays round and can contain zero for positive sub-cent levels. Arrays are ascending and quantities can be fractional. They are not four independent bid/ask sides. No prediction-market order or trade was built.

Closed and resolved semantics are source-inspected and now observed in a real sample. Event `POLY-1498317`, discovered during the initial search, returned two markets with `status: closed`, results `no` and `yes`, `resolveAt: 2026-12-04T02:04:07.329Z`, and zero pricing. This response is retained in `jupiter-additional-event-detail.json`. An earlier diagnostic read of this event still reported `status: open` after `closeTime`, with unusable 0 / 1000000 pricing; only the later resolved response is retained. The collector must reject a known elapsed closeTime independently of status. Cancellation and a full live collector transition through settlement were not exercised.

United States and South Korea IP restrictions are documented by Jupiter. HTTP200 establishes access from this exact runtime, not the country of its egress or accessibility from a later VPS/Railway region. Repeat the probe on the deployed runtime.

## Fixtures and verification

| Artifact | Contents |
| --- | --- |
| `probes/fixtures/phoenix-runtime.json` | SDK-parsed, sanitized exchange identity and all 115 market identities / lot metadata |
| `phoenix-instructions.json` | Local instruction bytes, signer lists, IOC and reduce-only packet assertions; no execution proof on its own |
| `phoenix-programs.json` | Public program identities, deployment/read slots, hashes and sizes |
| `phoenix-litesvm.json` | Native VM initialization and explicit artifact-load checks only |
| `phoenix-vm-provenance.json` | Pinned source archive hash, installed fixture hash, program hashes |
| `phoenix-capabilities.json` | 27 sequential local experiment records, pre/post state, simulated instruction errors, local signed bytes and CPI bytes |
| `phoenix-local-events.json` | 87 official decoded successful local CPI events, exact integer strings |
| `phoenix-streams.json` | Real anonymous mark, orderbook and fills updates, plus public market-fill history |
| `phoenix-public-transaction.json` | Independent read-only confirmed RPC lookup of a returned public fill signature |
| `runtime-network.json`, `jupiter-*.json` | Structured, trimmed real Jupiter responses, receipt times and rate headers; RPC version check |

No credentials, recovery phrases, owner key material or delegate private keys appear in these fixtures. Public provider descriptions, images and bulky risk matrices were omitted. Signed transaction bytes in the capability fixture are from public local simulation identities, not a wallet owned by the user.

Root strict TypeScript checking and probe ESLint passed. The pinned-source capability experiment passed all its assertions, and the official Rust event parser reported no failures or skipped frames. Standalone checking of the upstream harness additionally exposed an existing source typing incompatibility in `attachSdkLocalnetSigners` with the selected Kit types. Runtime execution passed; Eventual production code does not import that harness. Rust reported upstream deprecated ADL warnings. Public stream teardown emitted an SDK connection diagnostic after valid updates; reconnect correctness remains unverified.

## Execution gate

On December 5 the public program bytes were fetched again using an explicitly selected public Solana RPC. Their hashes match the previous run. The restored local VM suite adds long and short IOC orders for 100 base lots with a 25,000,000-quote-lot cap. Both fill two lots. Official decoded trade summaries show 19,900,000 gross quote lots for the short and 20,100,000 for the long, with fees of 6,965 and 7,035 quote lots respectively. Each position is closed reduce-only. `probes/run-phoenix-vm.mjs` asserts the decoded gross quote cap and partial-fill quantities. This is local execution evidence, not live order verification.

The application now contains disconnected [execution components](execution.md) for protected order construction, compiled transaction/signature validation, atomic signed-attempt persistence, and receipt reconciliation. Tests use actual historical local VM transactions and synthetic receipts in simulation storage. No live worker, submitter, or RPC receipt adapter imports these components.

Keep dependent live execution disabled until collateral-swap capabilities, live account identity/delegation/preferences, account-specific fills/reconciliation, signer review, transaction persistence and uncertainty recovery are demonstrated. An environment switch alone is not wallet/amount/test-scope authorization. No authorization to submit real-money transactions has been given.

## December 6 account configuration and UI continuation

The capability probe was rerun after adding serialized public child-account bytes to each state snapshot. It still passed 27 experiments and decoded 87 protocol events. `apps/server/src/phoenix-account.test.ts` consumes those bytes through the production SDK decoder, rather than manufacturing a passing trader header.

`probes/phoenix-account-read.mts` used the configured Helius RPC to read an existing public SDK fixture identity at finalized slot 477917131. `probes/fixtures/phoenix-account-read.json` records the sanitized result at `2026-12-05T20:47:32.925Z` (December 6 IST). Owner, embedded address, PDA, and expected separate position authority matched. The account was cross subaccount 0 with sweep/swap preferences enabled, so dedicated configuration and overall configuration verification correctly failed. This was an existing public account, not an Eventual account or a user-authorized trade. No transaction was submitted.

Reproduce the public read with:

```sh
PHOENIX_INSPECT_OWNER=83qdTjJ4rxfBSTzGsVvCqCCE6VNdYQmdjnJLdBYLTRw6 PHOENIX_INSPECT_ACCOUNT=JBUARfdh3GNpFxnMxKsxonK8Ge8796j6DD47JZfAUr5e PHOENIX_INSPECT_DELEGATE=FDbsTgp2ikh9rUGkb1hr492djsaXRLMPSZFf1jifZBCG node --env-file=.env probes/phoenix-account-read.mts
```

The account reader uses `createSolanaRpc().getAccountInfo` with base64 encoding and finalized commitment, `decodeTrader`, and `getPhoenixTraderSubaccountAddress`. The pinned layout has a 224-byte header, 16-byte map prefix, and 40-byte entries. RPC and decoder bounds are checked before use. Neither cold account fields nor configuration flags prove current exposure, available margin, collateral-swap rejection, or complete isolation. Those execution gates remain unresolved.

Provider keys are configured only in the ignored root `.env`. They are not fixtures or frontend configuration. The Jupiter scheduler budget remains unchanged until the key's actual rate entitlement is verified. Search now retains parent event context and returns only markets belonging to the provider's matching events.

## Trader snapshot validation

`node --env-file=.env probes/phoenix-trader-state.mts` reads only the fixed public SDK fixture owner. The final run at `2026-12-06T01:20:55.700Z` returned HTTP slot `477993959` and an initial anonymous `client.streams.traderState(authority, pdaIndex, signal)` baseline at slot `477993962`. Four subaccounts returned collateral and margin. `probes/fixtures/phoenix-trader-state.json` records sanitized native quantities and source metadata. No transaction was signed or submitted.

The first high-level SDK read appeared to contain four empty position lists. Raw validation showed that the HTTP provider actually omitted all four `positions` fields. Rise 0.12.1's `TraderStateSubaccountSnapshotSchema` defaults those fields to empty arrays. The initial apparent flatness is therefore not evidence that the accounts were flat. The production reader uses `client.api.fetch` on the same official route, validates field presence before normalization, and reports position coverage as unavailable. An explicitly present empty list remains distinct from a missing list.

Only the initial stream baseline was checked. Delta application, sequence-gap recovery, forced reconnects, sustained account freshness, finalized position provenance, and live account-specific fills remain unverified. The SDK emitted a connection diagnostic during teardown after receiving the valid baseline. The probe preserves that limitation rather than treating it as reconnect proof.

The application exposes snapshots only after owner-bound RPC identity verification. Snapshot errors preserve the configuration result. The response is bounded while streaming, and a three-second optional read fits inside the browser's 15-second deadline following the ten-second RPC deadline. No snapshot updates execution state or permits an order. Both tracked account probes restrict inputs to the fixed public fixture identity to avoid publishing private financial data.

Desktop browser QA exposed search starvation behind passive quote polling. Interactive search and its detail lookups now use priority 2, preserving higher armed/position priorities. A fake-clock regression proves the position → armed → search → search detail → watchlist order without raising the provider request budget. Browser search verification is recorded separately in the verification report.

## December 7 owner-plan verification

`apps/server/src/phoenix-owner-plan.ts` is imported directly into `probes/phoenix-owner-plans.test.ts.template`. The runner replaces its import token with the actual workspace module path. The successful combined run at `2026-12-07T01:04:07.613Z` executed the original capability experiment and the owner-plan experiment, then ran the official event decoder. The original fixture still contains 27 records and 87 decoded events. The separate `phoenix-owner-plans.json` contains 10 local transactions and two state records. No decoded-event claim is made for its multi-instruction CPI bytes.

Instruction paths in the pinned SDK are `ts/src/ixs/trader.ts` and `ts/src/core/ixBuilders/{RegisterTrader,SyncParentToChild,UpdateTraderPreferenceBits,TransferCollateral,DelegateTrader}/ix.ts`. Versions and public binary hashes remain those recorded above and in `phoenix-vm-provenance.json`.

Reproduce the complete probe with the previously dumped public binaries:

```sh
RISE_SDK_LOCALNET_ETERNAL_SO=/tmp/eventual-phoenix-programs/phoenix_eternal.so RISE_SDK_LOCALNET_EMBER_SO=/tmp/eventual-phoenix-programs/phoenix_ember_program.so pnpm probe:phoenix:capabilities
```

The runner reuses the pinned archive only after checking SHA256 `76606d47327a01302de7157ca15457d5e72649200d98a664eefb2376bfce6426`, extracts it again, and compares the canonical fixture with the installed SDK. A missing archive requires the original official download. Rust dependencies must be cached for an offline first run. The final run used `CARGO_NET_OFFLINE=true` successfully. Upstream Rust ADL deprecation warnings remain.

Actual owner-plan results:

- A newly registered cross parent has capacity 32. An earlier instruction requesting one also produced 32. The pinned Rust CLI enforces 32–128, so the planner now explicitly requests 32. Child capacity remains one.
- The five-instruction child setup is 572 serialized bytes and has one required signer, the owner. Its child receives exactly 2,000,000,000 quote lots, both disabled preference flags, and the separate delegate. The parent's effective quote collateral decreases by exactly that amount.
- An oversized funding attempt fails at instruction 3 with program error 20484, decoded by the SDK as `MarginInsufficientCollateral`. The failed child account is absent and the parent's effective quote collateral is unchanged. Native transaction atomicity, rather than a simulated success response, establishes this rollback.
- Revocation preserves child and parent quote collateral and the open 100-lot position. The next delegate-only order fails at instruction 0 with `IncorrectAuthority`. An explicit owner-signed reduce-only close succeeds afterward.

### Historical gate PHX-SYNC: shared-parent authority and preference drift

A transaction signed only by a wallet unrelated to both the owner and child delegate successfully ran the setup plan's standalone sync instruction. It copied the parent's enabled sweep preference into the child and restored the parent's owner as the child's position authority. The child remained capacity one and retained the position-authority-swap restriction. Explicit owner instructions restored the flag and delegate before the experiment continued.

This proves that the immediate post-setup flags and delegation are not durable isolation guarantees. The tested parent position authority was the owner; behavior with another parent delegate is unverified. The application must reconcile authority and preferences before execution, stop on changes, and obtain fresh owner action rather than regrant authority automatically. No live account mapping, wallet setup flow, external deposit, automatic repair, or transaction submission was added. The separate collateral-swap and finalized fill-reconciliation gates remain open.

## Sync-preserving layout fix

The current owner planner uses a fresh parent/child namespace per thesis, with matching delegate and restriction flags. Its exact code is imported into the retained VM test. `probes/fixtures/phoenix-sync-safe-plans.json` at `2026-12-07T01:41:13.605Z` contains 17 local transactions and six state/summary records. The older `phoenix-owner-plans.json` remains the historical shared-parent defect proof. No real-money transaction was submitted.

The retained fixed-layout experiment demonstrates:

- A public sync signed only by an unrelated wallet leaves the child delegate and both restriction flags intact.
- A funding-parent or other-thesis parent cannot be substituted. Both fail with 16411 `TraderPdaIndexMismatch`. A sibling child used as parent fails with 16412 `TraderParentNotCrossMargin`.
- Repeated initialization fails at instruction 0 with `AccountAlreadyInitialized`, without a second transfer. Oversized funding fails at instruction 4 with 20484 `MarginInsufficientCollateral`, leaving both new accounts absent and the funding balance unchanged.
- An unrelated thesis delegate cannot order on this child. Owner revocation clears both authorities atomically. Another public sync does not regrant the old delegate; its order fails with `IncorrectAuthority`. Owner reduce-only closure still succeeds.
- Setup succeeds at namespace 100. Direct native registration at 101 fails with 16395 `TraderPdaIndexOutOfRange`. Exploratory local reads also observed 99 accepted and 254/255 rejected. The helper and planner therefore enforce 1–100, rather than the SDK's wider encoding range.

PHX-SYNC is addressed for this tested topology. It does not disable public sync in Phoenix. Owner or delegate actions outside Eventual's policy, protocol upgrades, collateral swaps, and broader isolation remain separate risks or verification gaps. The parent itself is delegated and has cross-account capacity 32. Both grants must be explicit in the owner's native review and immutable policy scope. No fresh namespace allocation, cleanup/reuse, setup UI, live submission, or automatic regrant was added by this fix.

The account inspector rejects the old shared-parent layout for configuration verification. For a supported child, it derives the parent and retrieves parent and child together with finalized commitment, a non-regressing `minContextSlot`, and one ten-second RPC deadline. It checks both embedded identities, owner, PDA indices, flags, and expected delegate. Missing or inconsistent parent evidence cannot pass. These header checks do not prove positions, available margin, or exclusive application reservation.

## Off-chain reservation and paired policy binding

Run `node --env-file=.env probes/phoenix-reservation.mts` with the configured read-only RPC. The probe uses a new disposable signer, its own temporary SQLite database, and a generated temporary encryption master. It does not use the user's wallet, production database, or production delegate credentials. It inserts no observations and submits no transaction.

The retained result in `probes/fixtures/phoenix-reservation.json` is dated `2026-12-07T02:33:22.815Z`. A finalized `getMultipleAccounts` presence read at slot `478419207` found both derived namespace1 accounts absent. The local Hono flow then reserved that pair, encrypted a new delegate, and accepted a generated-owner signature over policy format2, revision1. Replay failed. Reopening SQLite and decrypting the same delegate returned the identical reservation. The temporary database was removed afterward. RPC access is live read-only evidence; signature approval, encryption, and persistence are local evidence. Neither account was initialized, funded, or delegated.

Migration006 adds nullable paired fields and unique namespace constraints while preserving legacy accounts, credentials, policies, and attempts. New reviews bind both accounts, the funding account, namespace, and delegate. Historical format1 hash/message bytes remain compatible, but live attempt preparation rejects that format. The application still has no submitter.

The reader checks raw JSON-RPC version and response ID before Kit transforms the result, then validates slot, batch length, and explicit absence of both accounts. Tests cover malformed envelopes, occupied halves, exhausted namespaces, slot regression, concurrent reservations, insertion rollback, restart, wrong master keys, and simulation refusal. Authorizing an outstanding review requires the existing encrypted delegate to validate again. The consume transaction checks its ciphertext fingerprint to reject a concurrent credential change.

Reservation is a point-in-time read plus an application mapping. It cannot prevent another owner-authorized application from initializing those addresses later. Native setup and execution must recheck them. Cleanup and reuse of the 100 fresh namespaces are not implemented. Wallet setup/funding/delegation UI, collateral-swap capability, finalized positions and account-specific fills, and autonomous execution remain blocked or unfinished.

## Paired quote collateral authority

Run the pinned local VM with `node probes/run-phoenix-vm.mjs --paired-authority` after setting the two program binary paths described above. This mode leaves the historical fixtures intact. The run writes `probes/fixtures/phoenix-paired-authority.json`, including the source, installed fixture, and binary hashes. The retained run at `2026-12-07T03:01:33.078Z` completed 19 transactions with public fixture signers and no external transactions. Each record includes its local signature, instructions, required signer, native logs and before/after state. These signatures are not public-chain transactions.

The test uses the production owner plan and a fresh parent and child in namespace 1. Both accounts have the same distinct delegate and both restriction flags enabled. The test funds each account before checking its withdrawal authority.

- Owner quote withdrawals debit exactly 10,000,000 quote lots and credit the owner's token account by 10,000,000 atoms. Delegate-only withdrawals on both accounts fail with `IncorrectAuthority`, with no changes to either trader or token balance. Negative controls cover the same owner destination and the delegate's own destination.
- The delegate can transfer quote collateral between the paired child and parent in either direction while collateral sweep is disabled. The restriction affects automatic sweeps, not explicit collateral transfers.
- With the child sweep restriction set, the permissionless sweep instruction fails with `MissingRequiredSignature` when its sole signer and fee payer is the delegate or an unrelated wallet. This does not test every explicitly delegate-authorized sweep variant. An owner-signed sweep succeeds under the same restriction. After the owner enables automatic sweep, an unrelated signer can sweep the child.

This establishes quote collateral behavior for the tested paired configuration. It does not establish all custody restrictions or native SOL behavior.

### Collateral swap remains unverified

The local VM's decoded global configuration has `featureSet = 0`, inactive native SOL metadata, zero per-trader and global native SOL balance caps, and no configured SOL oracle. The pinned SDK's separate `ts/tests/mocks/global_config.json` account snapshot also has the native SOL feature disabled and inactive metadata. The official default-localnet fixture initializes no external swap venue. Its separate `ts/tests/mocks/swap-transaction.json` is a response-format mock with placeholder accounts and unsigned transaction bytes, not an executable Jupiter route.

The SDK's `NativeSol/ix.ts` documents that the administrative instructions to configure or activate native SOL collateral are not exposed. The pinned Rust `native_sol.rs` documents the swap preference, but a builder or an invalid swap simulation cannot verify on-chain authority enforcement. A real swap venue and a coherent active native SOL collateral fixture with valid canonical quote mint, funded balances, and oracle are both missing.

The next usable experiment must first complete an owner-signed swap and verify both collateral changes. It must then compare delegate-only swaps with the position-authority swap preference disabled and enabled for each paired account. Neither native SOL withdrawal or transfer authority nor swap authority can be inferred from the quote-collateral controls above. Keep live execution disabled.

## Finalized native account snapshots

The application account endpoint now uses `PhoenixAccountReader.snapshot`. Configuration, all registered GTI/ATB arenas, the perp asset map, and the mapped parent/child are read in one finalized RPC response after discovery. The final bank cannot precede discovery. Both HOT membership checks must agree; hot positions come from GTI/ATB and cold positions come from the trader account. The sources are never merged. Exact quantities and context slots remain integers.

Native arena seeds use a u16 little-endian index, as specified in pinned `rust/accounts/src/pda.rs`. The installed TS helper uses u8. Instruction metas use the active arena prefix; the complete atomic read includes inactive registered arenas. The reader checks raw response IDs, integer tokens, owners, native layout bounds, unsupported entries and count changes. A request exceeding 100 accounts fails rather than splitting its bank context.

Run these probes with Rise0.12.1, Kit8.4.0, Node26.9.0 and Vitest4.1.7:

```sh
RISE_SDK_LOCALNET_ETERNAL_SO=/tmp/eventual-phoenix-programs/phoenix_eternal.so \
RISE_SDK_LOCALNET_EMBER_SO=/tmp/eventual-phoenix-programs/phoenix_ember_program.so \
node probes/run-phoenix-snapshot-vm.mjs
node --env-file=.env probes/phoenix-finalized-snapshot.mts
```

`phoenix-native-snapshot.json` retains real program-produced bytes, independently read effective state, source/binary hashes and a completed guard. The test creates a cold paired account, executes an entry, then posts a resting order to retain hot state. The reader matches the actual 100-base-lot BTC position and collateral. Deliberately emptied stale cold fields do not erase the hot position. Other tests exercise malformed responses, exact u64 slots, unknown extensions, map bounds and inactive arenas.

The retained public read at `2026-12-07T03:15:52.088Z` observed finalized slot478431113. It found the fixed SDK fixture account cold and flat with 18,991,581 quote lots. This is another trader's public account, not an Eventual account. The result correctly fails dedicated configuration checks. `phoenix-finalized-snapshot.json` is historical evidence and never enters collectors.

The frontend shows the native account results and ten-second freshness. Current SDK margin calculation is restricted to genuinely flat, quote-only accounts without other risk state. Nonflat margin remains unverified in this production endpoint. These reads neither update thesis positions nor reconcile fills.

## Official native margin views

The installed SDK exports `buildHawkeyeViewMarginIx`, `buildHawkeyeViewMarginForAssetIx`, `encodeHawkeyeSimulationTransaction` and `decodeHawkeyeReturnData`. The high-level RPC helper discards context and uses confirmed commitment, so the probe makes explicit finalized RPC requests. It validates the native program, return kind/version, 112-byte portfolio data and known risk labels. Positions and the later view retain separate slots.

```sh
node --env-file=.env probes/phoenix-hawkeye.mts --dump
node probes/run-phoenix-hawkeye-vm.mjs
node --env-file=.env probes/phoenix-hawkeye.mts --margin
```

The runner uses the three dumped binaries in `/tmp/eventual-phoenix-programs`, or explicit `RISE_SDK_LOCALNET_ETERNAL_SO`, `RISE_SDK_LOCALNET_EMBER_SO` and `RISE_SDK_LOCALNET_HAWKEYE_SO` paths. It verifies their recorded hashes and the pinned source archive before running. A failed prerequisite preserves retained results; successful results are published after native assertions pass.

The official Hawkeye program is `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj`. Its 798,520-byte binary has SHA-256 `20ce7b3580d8ead7000778c7f1622c9d1e4df0525e68b39bb34ff6822795dd84`, deployed slot466314629. The finalized read-only dump at slot478432808 is recorded in `phoenix-hawkeye-program.json`.

The real binary passes the local nonflat VM test. After an owner-signed fixture entry, the 100-base-lot BTC position has 50,000,000 initial-margin and 33,500,000 maintenance-margin quote lots. The asset view matches the independently read position. Portfolio and asset views agree on margin and unsettled funding. Read-only views leave the position and collateral unchanged. Raw returns and three-program provenance are retained in `phoenix-hawkeye-vm.json` and `phoenix-hawkeye-vm-provenance.json`.

The final public flat-account simulation returned valid native margin at finalized simulation slot478432815, after the native position snapshot at slot478432814. `phoenix-hawkeye-margin.json` retains the unsigned transaction digest, exact read-only instruction accounts and raw return bytes. It required no signature and submitted no transaction.

These demonstrate native margin-view capability. They do not establish order affordability, spot-collateral parity, a fill receipt, production margin wiring or autonomous execution. The collateral-swap gate remains open.

## December 7 continuation · USDC-only autonomous MVP

This section supersedes earlier statements that native margin, owner operations or autonomous execution were disconnected. Earlier experiment results remain historical evidence.

Versions remain pinned at `@ellipsis-labs/rise` 0.12.1, `@solana/kit` 8.4.0, LiteSVM 1.4.1, Node 26.9.0, pnpm 12.5.1, Next.js 16.4.6 and Vitest 4.1.7. Source remains Rise commit `84e95e5946aae60d4911ec509d43c1c27d5d3a62`. The native runners verify archive, SDK fixture and binary hashes before execution. No additional provider or on-chain program was introduced.

### Actual read-only runtime checks

`node --env-file=.env probes/phoenix-production-margin.mts` retrieved a native finalized position snapshot at slot 478444706 and a separate native margin view at 478444708. Margin is not claimed atomic with the position bank or sufficient to authorize an order. The reader now uses native portfolio and per-asset Hawkeye evidence, preserves each slot and blocks unsupported risk states.

`node --env-file=.env probes/phoenix-owner-context.mts` verified the configured USDC/Ember accounting mint and current withdrawal queue. The observed fee was 500,000 USDC atoms. An initially conservative zero-fee-only gate was replaced after the native fee variant was verified. The full mainnet genesis identity is `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`.

`node --env-file=.env probes/judge-example.mts` received HTTP 200 for three Jupiter event details. Event POLY-89502 contains the example's active downside markets POLY-1339768 ($40k), POLY-701503 ($35k) and POLY-1339769 ($30k). The captured quote fixture preserves actual local receipt time and does not invent provider timestamps. The application fetches current data through its existing shared scheduler. Demo copies use market identities with explicitly controlled signals, not stale fixture quotes presented as current.

### Owner instruction paths and actual native proof

Run `node probes/run-phoenix-owner-usdc-vm.mjs`. The retained test uses owner-only SDK initialization, Ember USDC deposit/redeem, paired initialization, collateral transfer, delegation and dual owner revocation. Required owner signers remain separate from delegated order execution. Exact signed bytes are persisted before any local native submission.

The SDK `buildWithdrawIxsResolved` builds the legacy `WithdrawFunds` variant. With a configured queue fee, that legacy native instruction did not charge the fee in the controlled test. The verified fee-bearing native variant is `WithdrawFundsWithFee`, discriminant `[202,94,94,42,155,227,88,97]`, using the published native metadata layout and the SDK-resolved account scope. `apps/server/src/phoenix-usdc-plan.ts` selects that variant explicitly. It does not invent an SDK method.

With a disposable queue fee of 500,000 atoms, a child withdrawal credited the owner 50,000,000 USDC atoms and debited 50,500,000 quote atoms. A parent withdrawal credited 10,000,000 and debited 10,500,000. Exact wallet and native collateral deltas were reconciled. Dual revocation also succeeded after restriction-flag drift while uncertain owner and trade journal records remained intact.

Unsigned expiry requires contextual finalized height and an account observation at or after the expiry bank. Signed outcomes remain uncertain without an authoritative receipt. Arena counts are bounded before PDA derivation. Native grant signing and local submission reject an already-paused account. See `phoenix-owner-usdc-vm.json` and owner-operation tests.

The native fee is read at execution and is not serialized as a maximum. Simulation checks the reviewed fee, queue state and expected wallet credit. A later governance fee change can still change gross debit. Mainnet signing remains disabled. Queued withdrawals remain unsupported.

### Native autonomous execution and receipts

Run `node probes/run-phoenix-autonomous-vm.mjs`. `phoenix-autonomous-vm.json` and its provenance record actual native entry, add, trim and exit with quantities 0 → 29 → 48 → 24 → 0 lots. Orders were signed only by the disposable delegate. Exact price-bounded bytes were simulated and durably persisted before local native submission. Portfolio and asset margin views were native program results.

The event decoder matched all 87 events from the existing official Rust-decoded fixture. It binds raw CPI metadata, event ordinal, market, signer, account, side, quantities, price ticks, transaction bytes and post-transaction position. Unknown RPC failure shapes or impossible instruction indices do not resolve a signed attempt.

Projected policy exposure uses conservative native per-lot marks in addition to collector and protected limit prices. A lower collector mark cannot understate the marked position. Authority and credential fingerprints are rechecked before signing and before signed bytes leave the process.

The probe reopens the simulation database after a lost acknowledgement, preserves the original uncertain transaction, reconciles it once and prevents duplicate rules. It also performs owner-signed out-of-band native trades while conditions are false. Monitoring detects 0 → 10 → 0 external lots, requires attention and creates no Eventual fill. Liquidation or unexplained flattening is not mislabeled as a successful rule exit.

`pnpm demo:verify` runs the reusable local runtime, including actual expired blockhash rejection, abandoned unsigned review expiry, retained signed uncertainty and typed native failure reconciliation. LiteSVM has no production block height; its local validity lease is explicitly simulated and tied to actual native blockhash rotation.

### Authenticated browser and local production validation

The desktop browser completed authentication → three-market example → immutable policy → owner-signed 2,000 test-USDC funding → paired native delegation → arm → signer disconnect → autonomous short entry → reduce-only exit → COMPLETED at zero lots. Activity showed entry at $99,500 and exit at $100,500 for 0.003 BTC each. Trigger values and local transaction identities are captured in `judge-browser-demo.json`. Repeating entry did not rearm. The 390px mobile activity layout was visually inspected. These are controlled native VM results, not public-chain fills.

`node probes/production-restart.mts` verifies the actual production API entrypoint, SQLite WAL, database integrity, persistent sessions and drafts across restart, single-use challenge rejection and disabled mainnet arming. `production-restart.json` contains the actual run result. The built Next.js frontend returned HTTP 200 locally. The user chose local delivery rather than public deployment.

### Outstanding live boundary

No mainnet Eventual account was initialized, funded, delegated or traded. Native collateral-transfer authority is broader than the backend order allowlist. Direct delegate withdrawals rejected in controlled native tests; collateral-swap authority remains unverified. Removing swaps from product scope does not establish a native restriction. Mainnet signing, arming and submission remain disabled pending verified authority restrictions and explicit wallet, amount and test-scope approval. Real-money test authorization has not been provided.


## December 7 hosted configuration and storage verification

The production API runs in Railway US East with the existing approved Helius and Jupiter credentials. A generated master key enables encrypted account reservation. Neither credentials nor SQLite backups are committed. Mainnet arming, signing and submission remain disabled.

A consistent SQLite backup contained 15,210 observations, zero theses and zero account mappings. Its SHA-256 was `dde49973940cad599374544adc444ec7ce00ab38bd4d0a59b80911087da35432`. It was restored to `/data/eventual.sqlite` on a 500 MB Railway volume. The API was replaced twice; the final container retained the migration marker and 24,778 observations. Direct container assertions returned `quick_check=ok`, `journal_mode=wal`, file mode `600`, RPC configured, reservations configured and execution disabled. These checks demonstrate hosted storage across container replacement, not native trading recovery. The healthcheck uses `/api/status` and explicit `PORT=8787`.

The isolated hosted-demo adapter reuses the verified native runtime with separate browser contexts. `node probes/run-local-demo.mjs --hosted-smoke` verified two independent real native VMs, private test USDC and journals, with zero external submissions. The original `--smoke` also passed. Actual localhost HTTP checks verified health, cold initialization, a one-session capacity cap, reset and rejection of an expired session. A slow-body/reset regression is covered. Docker Linux native execution and the public simulation browser journey remain unverified until separately deployed. No simulation observation or credential is shared with the production process.


`node probes/hosted-policy.mts` passed against the actual Vercel production proxy with a disposable test owner. It verified Secure/HttpOnly/Strict cookies, challenge replay rejection, RPC-backed paired account reservation, independently recomputed canonical policy hashing, off-chain authorization, authorization replay rejection and disabled mainnet arming. The draft was cancelled and its session logged out. No blockchain transaction was signed or submitted. This is hosted API evidence, not a browser-wallet test; see `probes/fixtures/hosted-policy.json`.


## December 7 native authority validation completed locally

This section supersedes the earlier unresolved collateral-swap statement. It does not authorize mainnet transactions. No deployment was performed.

Run these commands with the existing pinned artifacts:

```sh
RISE_SDK_LOCALNET_ETERNAL_SO=/tmp/eventual-phoenix-programs/phoenix_eternal.so RISE_SDK_LOCALNET_EMBER_SO=/tmp/eventual-phoenix-programs/phoenix_ember_program.so node probes/run-phoenix-vm.mjs --swap-authority
RISE_SDK_LOCALNET_ETERNAL_SO=/tmp/eventual-phoenix-programs/phoenix_eternal.so RISE_SDK_LOCALNET_EMBER_SO=/tmp/eventual-phoenix-programs/phoenix_ember_program.so node probes/run-phoenix-vm.mjs --paired-authority
```

Versions and source commit remain unchanged. The swap runner verifies the pinned source archive, installed fixture equality and exact Eternal/Ember binary hashes before testing. Results are written only after the asserted test completes; an unsuccessful run does not replace the previous completed swap fixture. `phoenix-swap-authority.json` retains 58 observations, including three explicitly labeled feature-discovery simulations. The remaining records are actual local VM transactions. They include 17 specific `AuthPositionAuthoritySwapDisabled` / `0x1001` rejections and two separately asserted `TraderAccountMapFull` / `0x4016` capacity failures.

Instruction paths use the actual SDK `core/ixBuilders/NativeSol/ix.ts::buildSwapNativeIx`, `Spot/ix.ts::{buildSwapSpotWithUsdcIx,buildSwapSpotWithSolIx,buildSwapSpotWithSpotIx}` and `UpdateTraderPreferenceBits`. All four swap families have owner and enabled-delegate positive controls on parent and isolated-child accounts. Native/quote, SPL/quote and SPL/SOL swaps cover both directions. Successful calls assert exact input/output collateral deltas. Restricted delegate calls require the specific native authorization log and unchanged account state. Required signers are exactly the intended owner or delegate. Owner-only setup remains separate.

Fixture setup explicitly enables native/SPL collateral in the disposable VM and registers two test spot mints. Native metadata uses the published 320-byte SpotCollateralMetadata layout and global offset 776. The SPL feature bit `8` is an observed pinned-program fixture result from bounded one-bit simulations, not a new SDK export or production configuration setting. Asset IDs match native collection/entry indexes. Settlement executes actual SPL Token transfers, delegated pool allowances, wrapped-SOL closure and System Program transfers with test capital. It does not use an AMM, live swap quote or external transaction. Metadata, prices and prefunded settlement capital are synthetic; permission checks, balance changes and failures are native program results.

The isolated child has one map-entry capacity. Full source conversion succeeds. A partial SPL-to-SOL conversion that needs a second balance entry fails with `0x4016` for both owner and enabled delegate. This capacity result is not counted as evidence of an authorization restriction.

The refreshed paired-authority fixture contains 38 observations. Delegates can move collateral within the same owner, including into the owner-only funding account; the funding account cannot be pulled from by that delegate. Transfers to the delegate's own trader account or an unrelated owner's account reject. Delegates cannot change either paired account's swap preference. Both legacy `WithdrawFunds` and the published native `WithdrawFundsWithFee` variant reject delegate withdrawal to owner and delegate destinations, while matching owner withdrawals succeed. The fee-variant discriminant `[202,94,94,42,155,227,88,97]` is already used by Eventual's owner planner and is retained in published native metadata. These tests retain a zero-fee fixture; the existing USDC probe separately verifies a nonzero fee. Sweep preference controls retain their earlier positive and negative checks.

Native authority is therefore broader than an order-only grant. Eventual's signed policy and instruction allowlist are backend controls. The new evidence resolves the untested swap-permission behavior for the pinned programs; it does not establish cryptographic enforcement of thesis budgets or prevent owner-directed account changes. Current program identity/account preferences must be checked again before a scoped live test. No wallet, amount or real-money test approval has been supplied, and all mainnet hard blocks remain intact.


Application validation after these changes passed 301 tests in 24 files, strict TypeScript, ESLint and the production frontend build. Both native authority runners passed separately. An additional standalone static check of the extracted SDK test suite reports a pre-existing `AccountRole`/signer typing error in its `tests/test-harness/localnet.ts:968`; that upstream harness was not changed or suppressed. After resolving source/installed nominal-brand identity in the temporary check configuration, the new swap probe itself has no reported type errors. The application's normal typecheck does not compile the external SDK test harness.


## Mainnet activation implementation · December 7

This section supersedes earlier statements that mainnet arming, wallet signing and submission are disabled. It does not claim live trading verification.

The production worker and owner-operation paths are connected. With a configured RPC and valid delegate master key, users can sign reviewed owner setup/funding/delegation/revocation transactions, authorize an immutable format-3 policy and arm autonomous entry, exit, add and trim rules. Owner transaction bytes and identity are durable before a one-time submission claim. Uncertain transactions are reconciled without replacement or resubmission. SOL network fees are funded through a separately reviewed owner transfer; USDC remains the only collateral.

Mainnet RPC submission uses the installed Kit 8.4.0 `sendTransaction` API, exact signed bytes, preflight and zero RPC retries. Genesis and Phoenix/Ember/Hawkeye program identities are checked. Full artifacts are hashed initially; each subsequent check verifies the native loader pointer and pinned deployment slot. A changed program blocks execution. Program upgrades can still occur between checking and execution; this is an RPC/backend control, not an on-chain policy bound.

An independent read-only program check at `2026-12-07T11:13:25.471Z` matched all three pinned hashes. Phoenix was read at slot 478565678 (deployment 476706611), Ember at 478565683 (deployment 395020704), Hawkeye at 478565685 (deployment 466314629). This retrieved public program data and submitted zero transactions. It establishes current artifact identity only.

The worker now accepts a later finalized account bank after signed simulation when position, market, authority, margin, fresh conditions, policy and the exact signed instruction still pass revalidation. The former upper-slot comparison would otherwise prevent execution on an advancing production chain.

Validation commands are `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build` and `node probes/run-local-demo.mjs --smoke`. Unit coverage exercises mainnet transport parameters and rejection gates, advancing-bank execution, exactly-once owner claims, restart/timeout uncertainty, exact finalized SOL credit and immediate backend revocation pause even when native artifact validation fails. Native end-to-end verification remains local LiteSVM with controlled capital and signals. No owner mainnet account was created, funded, delegated or traded during this change. Mainnet entry/exit and authenticated browser-wallet transactions remain for the owner's live test.

The final local check completed 313 tests in 25 files, strict server/frontend TypeScript, lint, a production Next.js build and the actual native smoke journey including owner SOL funding. No tests submitted public-chain transactions. Browser visual verification is a separate local check.

The cleaned terminal was inspected in local Chrome at desktop width and a 390px mobile viewport. Wallet authentication with the disposable simulation wallet succeeded; builder layout and Escape dismissal worked. Redundant breadcrumbs, workspace labels, preset promotion, raw observation tables and repeated draft warnings were removed. This visual check used isolated simulation storage and submitted no mainnet transactions.

## Final submission quote refresh follow-up, December 7

The deployed baseline refreshed three individual prediction markets repeatedly but refreshed priced discovery only once per minute. With the unchanged 20-second freshness limit, most outcomes became unknown between discovery calls. A direct public Fed-event read returned narrow two-sided quotes, confirming this was a scheduling problem rather than missing macro pricing.

The existing shared scheduler now refreshes priced trending batches every 10 seconds and groups watched outcomes by verified parent event. Open-position and activated-thesis priorities remain higher. The 2,200ms minimum request spacing, provider backoff and retry headers are unchanged. A caller's shorter quote TTL caps cached response age. Actual source timestamps remain null where Jupiter supplies none; local receipt time is retained.

Supported paths are documented in [Jupiter Events & Markets](https://developers.jup.ag/docs/prediction/events-and-markets). `GET /events?filter=trending&includeMarkets=true` and `GET /events/{eventId}` return priced outcomes. No new provider or trading endpoint was introduced.

Run `node probes/jupiter-quote-coverage.mts`. The root rerun returned 240 discovered outcomes, 162 fresh open outcomes and 78 closed/resolved outcomes, with five actual Fed observations. [Sanitized actual response evidence](../probes/fixtures/jupiter-quote-coverage.json) preserves prices, validity and receipt times. The probe is keyless, rate-limited and read-only. It creates no execution adapter.

All cached batch quotes remain current in metadata. Untracked history samples at most once per minute. A new invalid quote or changed invalid reason records immediately; watched and builder-leased markets retain frequent actual history. Subscribing flushes the newest cached quote before index or thesis evaluation. Tests cover valid-to-invalid transitions, same-timestamp invalidation, valid threshold changes before subscription, restart and unchanged closed-quote sampling. No history is deleted or synthetic momentum coverage created.

Capacity remains bounded by the shared request budget. Heavy high-priority subscriptions may delay discovery; delayed quotes become unknown rather than gaining a longer freshness allowance. Non-trending events refresh when selected or used by a thesis/index. Funded mainnet execution is still outside the verified test scope.

## December 8: small mainnet test preparation

Read-only RPC verification passed all three native program pins. The selected owner's funding account already existed, was flat and owner-only, and held zero collateral. No new registration was necessary.

An unsigned 1.20 USDC deposit simulation succeeded in Phoenix, but the shared RPC parser rejected decimal `uiAmount` display fields in the provider's pre/post token balances. The parser now discards these advisory numeric fields as `null`. Exact token amount strings, account bytes and canonical bigint validation remain unchanged. The corrected production reader accepted the same deposit simulation at slot 478833077, with a 746-byte unsigned transaction and a 5,000-lamport fee estimate. No transaction was signed or submitted by these probes.

A separate unsigned pair-setup simulation, excluding collateral transfer, succeeded. It measured 8,371,840 lamports for the 1,520-byte parent and 2,072,640 lamports for the 280-byte child, plus a 5,000-lamport transaction fee. The resulting 10,449,480-lamport debit exceeds the initial 0.01 SOL budget before token-account rent and delegate fee funding. The owner approved a revised 0.015 SOL total budget. The collateral cap remains 1.20 USDC and the entry/exposure cap remains $0.65. The observed native withdrawal fee is 500,000 USDC atoms.

Verification: `pnpm test` passed 352 tests in 29 files; `pnpm typecheck`, `pnpm lint` and `pnpm build` passed. An independent review reran 77 focused tests, including noncanonical slot and fractional-fee rejection. These results establish unsigned mainnet simulation only. A confirmed funded deposit, delegated mainnet trade and close remain unverified.

The deployed preparation path subsequently passed. Three owner-approved wallet attempts were rejected before durable signing and later reconciled as expired. The improved authenticated error response confirmed `Signed transaction differs from prepared message. No transaction was submitted.` Chrome's request inspection showed 18 static accounts in the 746-byte prepared version-0 transaction and 19 in Phantom's returned signed message. [Phantom documents automatic fee-instruction insertion](https://github.com/phantom/docs/blob/master/development-powertools/solana-priority-fees.md) for transactions without explicit compute-budget instructions. The exact-message rejection remains enforced.

Owner transactions now use the installed Kit `setTransactionMessageComputeUnitPrice(0n, message)` before compilation, simulation and persistence. No altered wallet bytes are accepted. An unsigned mainnet deposit with this instruction passed at slot 478839323, with 790 wire bytes and a 5,000-lamport fee. The wallet still held 1,253,745 USDC atoms and the funding account remained at zero. Zero priority pricing can delay inclusion during congestion; uncertain submissions still cannot be replaced. The updated 356-test suite, type checking, lint and production build passed, as did independent review. Actual wallet acceptance and confirmed funding remain pending.

### Confirmed deposit and mainnet portfolio activation blocker

The owner subsequently approved the corrected transaction in Phantom. The backend reconciled the 1.20 USDC deposit as `CONFIRMED`; an independent finalized RPC receipt at slot 478840916 had no error. A later finalized read at slot 478843712 found exactly 1,200,000 collateral atoms in the flat, owner-only funding account. Both reserved thesis accounts remained absent. The public [sanitized evidence](../probes/fixtures/mainnet-small-test.json) includes a transaction-identity hash; the full identity remains in the private owner-operation journal and local ignored runtime evidence. Wallet signatures and transaction bytes are not published in this fixture.

**Mainnet trading is blocked for the current dedicated portfolio layout.** Full unsigned pair setup failed at collateral transfer with native error 16385 (`TraderCapabilityDenied`). The new child inherited capability flags `0x00000006`, which permit limit and market instructions but lack `DepositCollateral`. A control simulation moved funding before delegation and failed with the same capability error. These simulations submitted nothing and created no accounts.

The current [official account documentation](https://docs.phoenix.trade/sdk/accounts.md) states that only portfolio/PDA index 0 can be activated while exchange gating is enabled. Eventual's current paired layout reserves nonzero portfolio indexes. Earlier VM success did not establish production activation eligibility. Reordering instructions cannot fix this restriction. Completing mainnet execution requires either protocol support for activating those portfolios or a reviewed account-layout change using activated index 0 while preserving per-thesis delegation, isolation and revocation guarantees. No such change was made during this test. No delegated entry, exit or mainnet fill has been verified. The deposited USDC remains under the owner's funding account; withdrawal requires separate owner approval and the observed protocol fee.

### Signed withdrawal expiry recovery

The owner approved withdrawal of the full funding collateral. The reviewed transaction debits 1.20 USDC, including the observed 0.50 USDC protocol fee, and credits 0.70 USDC to the owner's wallet. Submission returned no established outcome. The signed transaction stayed `UNCERTAIN`; no replacement was submitted. A finalized read at slot 478866172 still showed 1,200,000 funding atoms, 53,745 wallet USDC atoms and zero receipt tokens. The funding account remained flat and owner-only. No thesis account or delegation existed.

`OwnerOperations.confirm` now resolves an expired signed operation only after validating its stored owner signature, exact message, transaction identity and recent blockhash, then obtaining complete finalized signature history. `PhoenixOwnerReader.ownerExpiredTransaction` requires every parent-slot, previous-hash and block-height link from the pre-operation observation through the first block beyond expiry. It rejects any matching signature, missing block, malformed response or incomplete coverage. The signed blockhash must appear in that chain, and its height plus 150 must equal the stored expiry. This supports the current [Solana maximum processing age](https://solana.com/developers/cookbook/transactions/confirmation); a changed rule fails closed.

Resolution also requires unchanged owner account effects in a finalized observation at or after the proof endpoint. Concurrent confirmations coalesce by authenticated owner, thesis and operation. A transactional journal/reservation recheck precedes `EXPIRED`. Signed bytes and identity remain stored, with a proof digest in audit history. This does not clear uncertain delegated trades or submit a replacement transaction.

Actual read-only verification at `2026-12-08T05:12:31.917Z` covered 153 blocks through slot 478848002 and height 456856783, beyond the recorded expiry height 456856782. The signature was absent. The private proof digest is `ad03b6ea7bfa48cdbbd653fcf8274cf5299998c7bdc2511eadb5581d0642dfbd`. The scan uses at most two concurrent block reads, 256 blocks and one 45-second deadline. Sequential retrieval exceeded the deadline; four concurrent reads encountered HTTP 429. Two concurrent reads completed against the configured RPC without errors. These are RPC-supplied finalized-history checks, not cryptographic non-inclusion proofs. No financial transaction was submitted by these probes. Deployed reconciliation and a fresh owner-approved withdrawal remain separate verification steps.

The deployed US East runtime initially stopped after 26 validated blocks. Server diagnostics record only static stage/reason, block count and allowlisted RPC codes. They never log provider messages, URLs, keys, signatures, addresses or balances. Two concurrent requests alone do not limit requests per second on a faster connection. Batch starts are now paced at least 500ms apart using a monotonic clock and the same abortable deadline. A read-only rerun at `2026-12-08T05:32:44.658Z` completed the identical 153-block proof without RPC errors. No transaction retry or authority change was added.

### Owner withdrawal delivery follow-up

Authenticated production recovery resolved the original signed withdrawal as expired without execution. A later owner approval reached preflight with `BlockhashNotFound` at 11:24:18 IST. Another freshly approved transaction received an RPC acknowledgement at 11:30:13 IST, but had no finalized receipt or historical signature status. Its complete finalized window was reconciled as expired. The funding balance remained 1,200,000 atoms and the wallet held 53,745 USDC atoms. No withdrawal or perpetual fill was confirmed by those attempts. [RPC acceptance does not guarantee confirmation](https://solana.com/developers/docs/rpc/http/sendtransaction).

Mainnet owner-operation preparation now includes an explicit 1,400,000-CU limit and a 3,000-micro-lamport CU price before simulation, exact fee quotation and journal persistence. The priority-fee ceiling is 4,200 lamports. An actual unsigned withdrawal simulation at slot 478886007 passed with 890 wire bytes and an exact quoted total fee of 9,200 lamports. Recent observations for the withdrawal's 12 writable accounts included 150 samples with median 0, 75th percentile 1,021 and maximum 61,000 micro-lamports per CU. This fixed capped fee is a delivery choice, not a guarantee of inclusion. Local native and read-only owner packets retain their existing zero-priority behavior.

Only the owner-operation send callback opts into two RPC-node rebroadcasts of the identical signed transaction. The default and delegated execution remain at zero retries. The [supported RPC retry option](https://solana.com/developers/docs/rpc/http/sendtransaction#maxretries) does not refresh the blockhash, create another transaction identity or bypass preflight. There is no application resend loop. Uncertain attempts remain locked until authoritative reconciliation; a conclusively expired attempt still requires fresh wallet approval.

The confirmed deposit's finalized metadata records a 1,493,440-lamport owner debit, including its 5,000-lamport network fee and token-account rent. The preceding unsuccessful attempts did not execute. This left 13,506,560 lamports of the approved 15,000,000-lamport setup/fee budget before the successful withdrawal. The unsigned probe submitted zero transactions.

### Finalized owner withdrawal through localhost

The owner approved one mainnet withdrawal through `http://localhost:3000` using Phantom. The local server reused the production owner planner, native instruction verification, simulation, signed-byte journal, submission, and finalized reconciliation. An isolated local database and an exact-request allowlist restricted submission to this owner's 700,000-atom withdrawal from the funding account. Trading workers, delegated execution, funding, and authority changes were unavailable.

The authenticated UI reconciled the operation as `CONFIRMED`. A separate configured-RPC read at `2026-12-08T06:55:10.004Z` found a finalized receipt at slot 478897142 with `meta.err = null`. Finalized account state at slot 478898117 showed zero funding collateral, 753,745 wallet USDC atoms, and zero receipt tokens. The wallet previously held 53,745 atoms. The resulting 700,000-atom credit matches the reviewed 1,200,000-atom collateral debit and 500,000-atom protocol fee. Phantom independently displayed approximately 0.75375 USDC. The reviewed network fee was 9,200 lamports; the separate receipt check did not extract the actual fee.

The temporary submission server was stopped after verification. Private transaction evidence remains in ignored local storage. This verifies a real owner withdrawal through the local runtime. It does not establish Railway submission reliability or resolve the nonzero-portfolio activation blocker. No delegated mainnet order, fill, or automatic redeposit occurred.

### Product journey verification · December 8

Code checkpoint `b936f3f` was tested against the existing deployed site using the authenticated owner session. No new mainnet signature, deposit, delegation, order, or withdrawal was requested. Public deployed API reads showed both collectors connected and valid quotes for all 115 eligible Phoenix markets at the time of the check. These observations do not establish uninterrupted coverage.

The actual deployed browser journey passed the illustrative lifecycle with resizing enabled: entry conditions satisfied, entry completed, add completed, trim completed, reduce-only exit completed, and position flat without rearming. Reset and stale-signal blocking passed. This remains browser illustration with synthetic prices and fills, not native execution evidence.

Customization opened the four-step builder with three real Jupiter BTC outcomes and 50/30/20 weights. Saving `E2E BTC downside · 2026` created version 1 and attached it to both entry and exit conditions. Its calculated score and live condition values appeared after quote refresh. Navigating backward preserved the index, prediction condition, mark condition, and sizing. The owner workspace now contains the unsigned `E2E SOL signal test` draft: short SOL, 700,000 atoms collateral, 650,000 micro-USD entry exposure, 1× maximum leverage, prediction/index/BTC-price entry conditions, and index-based reduce-only exit. Policy review showed the account/delegate scope, exposure caps, expiry, price bounds, slippage, and backend-enforced restrictions. The policy was not signed, the thesis was not activated, and no funds moved. History displayed the saved index, draft, and account reservation rather than invented fills.

Native validation commands passed on this checkpoint:

- `pnpm demo:verify`: disposable owner funding, pair setup/delegation, entry and exit with native position reads, revocation, duplicate owner-submission protection, unsigned blockhash expiry, retained signed uncertainty, and paused-grant rejection.
- `node probes/run-phoenix-autonomous-vm.mjs`: weighted three-market index plus prediction/mark conditions, four delegate submissions and four native fills for entry/add/trim/exit. Actual base lots changed 0 → 29 → 48 → 24 → 0. Restart/uncertain-attempt recovery, duplicate rejection, stale rejection, missing-receipt locks, native revocation, backend pause, and external native position-change detection passed. All external transaction submission counts were zero.
- `node probes/run-phoenix-owner-usdc-vm.mjs`: owner USDC workflow and reconciliation passed in LiteSVM. Its refreshed fixture explicitly remains `LOCAL_LITESVM_ONLY`.

Full mainnet end-to-end verification is blocked before funding and delegation. Current [official Phoenix account documentation](https://docs.phoenix.trade/sdk/accounts.md) still specifies activation at portfolio index 0 while exchange gating is enabled. Eventual's reserved nonzero per-thesis account-pair layout is incompatible with that activation restriction. A supported account layout must be designed and independently validated for per-thesis authority, collateral isolation, sync behavior, and revocation before another live trading test. Additional collateral or RPC retry changes cannot establish those permissions. Production nonflat margin, delegated fills, wallet-offline execution, partial-fill recovery, and restart reconciliation remain unverified on mainnet. The earlier real owner deposit and finalized localhost withdrawal remain the only verified financial operations from this test wallet.

### Supported mainnet account layout · December 8

The account-layout blocker above is corrected for activated Phoenix wallets. New reservations use portfolio 0 with a unique isolated child and delegate per thesis. The shared parent/funding account remains owner-controlled. Policy format 4 binds that scope explicitly. Migration 11 preserves legacy accounts, credentials, signed policies, transaction bytes, fills and audit history. Old mainnet increases and new funding through unsupported layouts are rejected at preparation, signing and submission; already-authorized reductions and fee funding for open legacy positions remain available. Legacy signed-policy messages are unchanged.

Owner setup now uses RegisterTrader(child), SyncParentToChild, owner UpdateTraderPreferenceBits, owner TransferCollateral and DelegateTrader(child only). Preferences must be restored after sync because sync overwrites them. Revocation touches only the selected child. New wallets without an activated owner-controlled portfolio 0 must complete Phoenix onboarding first; the provider-cosigned activation flow is not implemented in Eventual. The test wallet's existing parent is already activated, with capacity 128 and capability flags `0x3e`.

`node probes/run-local-demo.mjs --isolated-smoke` passed the actual OwnerOperations and ExecutionWorker path using policy format 4, native funding/setup, delegated entry and exit, finalized positions/fills, revocation and recovery. `node probes/run-phoenix-autonomous-vm.mjs --isolated-child` passed the weighted index, entry/add/trim/exit with four native fills, stale/duplicate prevention, restart and uncertainty recovery. `node probes/run-phoenix-autonomous-vm.mjs --isolated-authority` passed independent child delegates, owner-only funding restrictions, direct-withdrawal rejection and child-specific revocation. All are controlled native VM results with zero external submissions.

The authority proof also demonstrates canonical permissionless sync with the actual owner pubkey and another fee payer. It resets the selected child's authority to the owner and copies the parent's preferences; the old delegate's order then rejects with `IncorrectAuthority`. The earlier wrong-owner sync rejection is labelled accordingly and is not evidence that sync requires an owner signature. Public sync can interrupt automation and requires owner intervention; it cannot regrant the old delegate from an owner-only parent. Runtime checks stop on authority or preference drift. No automatic repair or regrant was added.

A separate unsigned actual-mainnet run at `2026-12-08T08:57:56.311Z`, slot 478932584, used the production PhoenixOwnerReader and buildPhoenixOwnerPlan. It verified all three program pins, owner-only signers, child flags `0x3e`, one-position capacity, disabled child sweep/swap preferences and unchanged parent bytes/lamports. The 532-byte permissions-only packet consumed 39,099 CU; its quoted fee was 9,200 lamports and child rent was 2,072,640 lamports. An independent read confirmed that the child still did not exist. The probe omitted only the exact verified 700,000-atom TransferCollateral instruction because funding was zero. This proves setup permissions, not funded setup or mainnet trading. No signature or transaction was submitted. The current configured deposit cooldown was separately read as zero slots at slot 478929515; fees and readiness are rechecked at preparation.

The merged implementation passed 413 tests, lint, type checking and the production build. Independent review passed 128 focused tests and the native format-4 smoke test. A capability regression first returned `configurationVerified: false` when only an increase/deposit/withdraw permission was removed. The fix keeps full activation checks for increases while preserving readable positions and authorized reductions when market-order permission, ownership, delegation and preferences remain valid. Loss of market-order permission still blocks execution. Funded mainnet orders and their actual outcomes remain the next owner-approved verification step.

### Funded setup and Phantom safety checks · December 8

The owner approved the bounded deployed test for wallet `5b6k98Aj5rkkUwaSN1AQJdDygGu8rVsJQNRwBvRmioCb`: 0.70 USDC collateral, at most $0.65 SOL long exposure, one entry and reduce-only exit, child delegation and revocation, and at most 0.004 SOL of additional setup and fee funding. Add, trim and withdrawal are outside this live test. The test intentionally uses an immediately eligible exit after the first actual fill. It verifies an execution round trip, not strategy performance.

The deployed owner deposit `3dq1Hzjz7MApTaVV4SShQgBoKYh1oGDm6kjGT3iBkaoDHw23SQYMi65EfdcGroLh1dxwJWJ6wrVFAUxW5SswENPm` finalized at slot 478940732 with `meta.err = null`. An independent RPC read at `2026-12-08T09:27:39.445Z` found 700,000 USDC atoms in the owner funding account and 53,745 atoms in the wallet. The two preceding attempts did not execute. The first received `BlockhashNotFound` in production preflight. An RPC acknowledgement for the second did not establish confirmation. Each cleared through the existing expiry reconciliation before replacement approval.

The reserved format-4 thesis uses child `48PBeerZLbf5BFENvRs3eX4gFWd7QyWKuoDvxMCEHDa7`, portfolio 0, child index 1, owner funding/parent `GesQosk9B18gkDYg3K3Uh7Z16kj9yjCqhTi7oC5AnEeq`, and separate delegate `C6rbp52E6425EmgK4rXdK3w7dmxrktUXt7RDxRQ65MDv`. At slot 478941776 the child did not exist, funding was owner-only and flat, and the delegate had no SOL. No mainnet setup, delegation, entry or exit had been confirmed.

The full five-instruction funded setup passed an unsigned mainnet simulation at slot 478942112. This included the previously omitted 700,000-atom collateral transfer. It consumed 58,493 CU with no native error. The probe submitted zero transactions.

Phantom returned augmented setup messages containing the unchanged Phoenix instructions, unchanged blockhash and compute limits, relocated compute-budget instructions, and five Lighthouse `AssertAccountInfoMulti` instructions. Eventual's original byte-equality guard rejected the messages before durable signing or submission. [Phantom documents this augmentation](https://docs.phantom.com/developer-powertools/lighthouse). The actual capture was exported through Chrome's sanitized HAR action. Authentication headers, signatures and complete transaction bytes are not published in this report.

Source inspection used [Lighthouse revision 9590da87](https://github.com/Jac0xb/lighthouse/tree/9590da87a77f0f32091b6e5bf10d257d2f1d236f). Discriminator 6 checks account information. Other instructions in the same program write or close memory accounts, so the program identity alone is insufficient for acceptance. The observed guards assert Phoenix ownership, an absent child's zero lamports, and the owner's final minimum SOL balance, System ownership and empty account data.

An independent finalized program read at slot 478943368 found Lighthouse program `L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95`, ProgramData `CJ5WEjifs4d77pEA9DpewppByFjHcAkNv3YYSuSoDk7c`, deployment slot 294179293 and no upgrade authority. The executable portion is 424,248 bytes, with SHA-256 `a89179ae024ac36aa5fc308251caa84cd0a3390ae66d8523514004a86d5148bb`. Source inspection and this immutable deployed artifact are separate evidence. A source-to-binary reproducible build was not independently proved.

The captured augmented message also passed unsigned mainnet simulation at slot 478944007, consuming 65,405 CU. All signatures were removed and its expired recent blockhash was replaced for simulation. Returned child state had the expected owner, delegate and disabled sweep/swap preferences. The parent remained owner-controlled. This submitted zero transactions and does not demonstrate a live setup or fill. Private reproducible diagnostics are `/private/tmp/eventual-onboarding-research/funded-setup.mjs` and `simulate-wallet-guards.mjs`, run with `node --env-file-if-exists=.env <script>`. The sanitized regression fixture removes signatures.

The compatibility fix keeps byte equality as the normal path. Its fallback requires canonical version-0 messages without lookup tables, the same sole owner signer and blockhash, unchanged original account privileges, and exact native instructions in their original order. It permits only the two unchanged compute-budget instructions at the prefix and parsed, bounded Lighthouse discriminator-6 assertions on existing accounts. Unknown assertion types, operators, programs, targets, extra signers, trailing bytes, changed collateral, delegates, preferences or fees are rejected. The actual signed bytes and signature remain the journal and receipt identities. Mainnet sends retain exact signed preflight and the existing bounded submission behavior.

Verification passed 442 tests across 32 files, type checking, linting, the production build, and the isolated native application smoke test. Independent correctness review passed 69 focused tests, 38 further adversarial rejection cases and six supported assertion cases. The real captured owner signature passed the updated validator with its actual bytes preserved. Updated full-program hash verification and cached header revalidation both passed against mainnet at `2026-12-08T09:42:00.529Z`, including Lighthouse immutability. None of these checks submitted a transaction. A fresh policy signature is required because the original test policy expired during diagnosis. Deployed owner setup, funded orders and their actual outcomes remain separate verification steps.

### Confirmed isolated setup and delegate fee funding

After deployment of `cf9e615`, the owner approved the refreshed policy and Phantom setup request. Transaction `36UfBJqbJWDBKsQ8WxyF2nrseYHPmRHpKFgoFQwt6aT88CjRjEintGWy69RAwNinZ9nws7utaCjXqD7wCUg8XMb` finalized at slot 478947270 with no error. The actual owner debit was 2,081,840 lamports, including the 9,200-lamport transaction fee. An independent read found the child held 700,000 USDC quote lots, its authority was the reserved delegate, its one-position configuration and sweep/swap restrictions passed, and the zero-collateral parent remained owner-controlled. This is actual mainnet setup verification, not a simulation.

The owner also confirmed 1,000,000 lamports of delegate fee funding in transaction `2ZeAZS3RpYGyMuLDExdfADtx7vaSdDje4oGf34wKUdedbJGuSZvWyRx1osF7HNEfPKkkR4uv42ezhaYNnvZjMxDM`, finalized at slot 478949201 with no error. Its actual owner debit was 1,009,200 lamports. Prior fee attempts expired without execution and were reconciled before replacement. At `2026-12-08T09:57:46.880Z`, the child held 700,000 quote lots, the delegate held 1,000,000 lamports, both accounts were flat and correctly configured, and wallet USDC remained 53,745 atoms. Deposit, child setup and fee funding together consumed 3,100,240 lamports of the additional 4,000,000-lamport budget. The funded SOL trading position has not yet opened.

The owner's activation attempt returned `Account is not eligible to arm`. Read-only diagnosis isolated an unavailable SOL asset margin view. Child and parent portfolio views, ownership, delegation, mint binding and collateral checks passed. A separate SOL asset-0 Hawkeye simulation passed, and the full local evidence gate subsequently passed with unchanged risk checks. This did not establish deployed readiness.

Root then ran the actual `productionExecutionPort.inspect` in the existing Railway container with execution disabled in that standalone diagnostic process. A fetch wrapper prohibited `sendTransaction` and logged only method, HTTP status and numeric RPC error code. Two `simulateTransaction` calls returned HTTP 200 with JSON-RPC error `-32016`, minimum context slot not reached. Configuration was valid, position was zero, collateral was supported and the delegate had 1,000,000 lamports. The snapshot was only 8 ms old, ruling out the ten-second freshness limit as the cause. Both market and margin views were unavailable because a serving RPC node had not reached the requested finalized context. No activation, order, signature or submission occurred in these diagnostics.

The repair retries only unsigned Hawkeye view requests rejected with typed RPC error `-32016`. It makes at most three attempts with abortable 400 ms and 800 ms waits inside the existing ten-second snapshot deadline. Each attempt uses the same wire, provider, finalized commitment and minimum context slot. Successful responses still pass the original return-data, slot, account, risk and freshness checks. Other RPC errors, HTTP 429, native simulation errors, malformed data, exhausted attempts and aborts remain unavailable. Transaction submission retries and authority checks are unchanged. The regression failed before the repair with one request instead of the required recovery attempt. All 450 tests then passed; independent review passed 108 focused tests, with type checking and linting also passing. Deployed recovery requires a separate read-only check.

Deployment `d063142` was verified inside the actual Railway container. The production read-only inspection encountered RPC `-32016` once, retried, then returned healthy 700,000-quote-lot margin and a SOL mark of 5,999 ticks. Configuration was verified, position was zero, delegate fee balance was 1,000,000 lamports, snapshot slot was 478953990 and margin/mark slot was 478953991. Receipt age was 938 ms. The diagnostic observed six view calls, including the one retry, and prohibited submissions. This verifies deployed recovery of the reproduced margin-read failure.

The owner then activated the thesis. Monitoring remained flat with no execution attempts visible. A later blockhash read failed. An actual Railway `getLatestBlockhash` through the configured client returned HTTP 429; a subsequent raw request returned HTTP 200 without a Retry-After header. This establishes intermittent request throttling, not a verified exhausted credit allowance. The existing account reader, owner reader, program verifier and execution port share one provider key but previously issued independent bursts. Read pacing must cover those clients without delaying or retrying financial submission. The test policy expired at 15:48 IST during diagnosis and needs fresh owner approval before exposure can increase.

Read starts now share a monotonic 200 ms minimum spacing per validated RPC URL across those clients. Waiting reads recheck after waking and honor cancellation, avoiding simultaneous release after an event-loop stall. `sendTransaction` bypasses this pacing without a new delay or retry. Four transport regressions cover shared clients, separate endpoints, cancellation and submission bypass; three failed before the repair. All 454 tests passed, along with type checking, linting and the production build. Independent review passed 118 focused tests and a five-client delayed-event-loop check. These are transport checks, not evidence of a mainnet trade. A read-only query of production SQLite subsequently confirmed `ARMED`, zero position lots, no entry fill and no order attempts; the signed policy was expired.

Deployment `0c4895b` passed a read-only production inspection followed by a blockhash read in the actual Railway container. The child was flat and correctly configured, native USDC margin was healthy at 700,000 quote lots, the native SOL mark was 5,993 ticks, delegate fees were 1,000,000 lamports and blockhash retrieval succeeded. The snapshot was 2,200 ms old after the combined diagnostic. Five Hawkeye view calls completed without a minimum-context retry. Submission was prohibited in that process.

After the owner renewed the same capped policy and activated the thesis, the autonomous mainnet entry finalized in transaction `55R8NBzvnRkMT9AAcNAEeqxi6AuDAkA9tBcjvDA36pnWosRPfGGqwR7hFB3ZAHgQ8krCfwZzbJzfVEiySKQKNW1g`, slot 478959049. An independent finalized RPC read confirmed `meta.err = null`, a 5,000-lamport fee and exactly one required signer: the separate delegate `C6rbp52E6425EmgK4rXdK3w7dmxrktUXt7RDxRQ65MDv`. A separate read-only invocation of the strict native receipt decoder matched the actual finalized bytes to the durable journal, validated nine Phoenix events and decoded event 4 as one positive base lot at 5,989 price ticks: 0.01 SOL at $59.89, or $0.5989 notional. The UI displayed the real fill and its prediction-index and SOL-price trigger values. No owner order signature was requested.

The authorized reduce-only exit was submitted as `4AXmwk2bB713z7VfsJz8oXLvrerFi8xFPTnTztTw5JhPN7QF6WzG5XfDhYGurpzpuWjmsaPtM53w1tmgcZyJRHoJ` at 16:02:03 IST but did not appear in finalized receipts. Production SQLite retained `EXIT_PENDING`, one position lot and that `SUBMITTED` attempt. Its last valid block height was 456967983; a subsequent finalized height was 456968090. Missing receipt plus expiry alone was not treated as nonexecution. A read-only diagnostic located the exact transaction blockhash at finalized slot 478959088, height 456967833, then reused the existing complete ancestry/signature absence probe. That probe verified 152 finalized blocks through slot 478959239, height 456967984, with no matching transaction. Evidence hash: `7c0589855b13c9a23d4c37bcd6b3881792d5f2e86291584c0222db56fe98224f`. No state was modified and no replacement was sent by this diagnostic. The worker currently returns pending indefinitely for an absent receipt; connecting proven expiry to durable, bounded reduce-only recovery is required before claiming a completed round trip.

The recovery repair adds migration 12 with nullable blockhash-context and expiry-evidence fields. A finalized missing receipt remains unresolved until the exact blockhash/height lookup, complete finalized absence scan and fresh unchanged native account evidence pass. The original signed transaction and rule claim remain durable. The journal records `EXPIRED` without fabricating a receipt or fill. Only an exit can continue through the existing reduce-only pipeline, with at most three total exit attempts. Proven expired entry/add/trim attempts require attention and do not retry. Owner pause, policy, credential, signature, freshness and price protection checks remain enforced. The original regression failed with `pending` instead of `expired`; the repaired suite passed all 485 tests, type checking, linting and the production build. An independent review passed 167 focused tests; the isolated native VM smoke also passed. Populated version-10/11 databases retained their keys, policies, journals and foreign keys on migration to 12. This verifies implementation and controlled tests; production close confirmation remains a separate requirement.

Deployment `673b3f0` completed the actual recovery. A read-only query in the new Railway container at `2026-12-08T11:21:46.093Z` confirmed migration 12, the original entry still `CONFIRMED`, the original exit now `EXPIRED` with 152-block absence evidence through slot 478959239, and exactly one continuation `exit:2` marked `CONFIRMED`. The thesis was `COMPLETED`, actual position lots zero and entry-filled true. This occurred through the ordinary restarted worker; no diagnostic edited the database or injected the previously captured proof.

The close transaction is `4nhuHzNS7UkF1WZ5WDDYB94X4MajzV6RgfhWxMSGi2FsyqPorW3BK6Rir5v9ijssFnxe84XcKhh4vHDa5Rh31bvc`, finalized at slot 478973020. Independent decoding of its finalized bytes matched the durable journal, validated 11 Phoenix events and identified event 7 as negative one base lot at 6,036 ticks: a 0.01 SOL sell at $60.36. The actual instruction's native `ReduceOnly` flag was set, the separate delegate was the sole signer and the network fee was 5,000 lamports. No owner order signature was requested. The continued exit occurred after policy expiry under the owner's explicitly signed `exitsAfterExpiry` authorization; no exposure increase occurred after expiry.

A subsequent independent read-only native inspection at slot 478973719 confirmed zero position lots, valid account configuration, available margin of 704,270 quote lots and a delegate fee balance of 990,000 lamports. The frontend was refreshed and displayed the confirmed close, corrected authorized-continuation wording, explicit expired-without-execution history and verified transaction link. As a pre-revocation positive control, the old entry instruction was simulated with RPC-replaced blockhash and signature checking disabled at slot 478973723; it passed without modifying state. This was an **unsigned mainnet simulation**, not another entry or fill. The diagnostic prohibited `sendTransaction`. Owner native revocation and the matching rejection control remain pending.

The owner subsequently confirmed revocation in transaction `2eDCfuU8u5664fJqqB9ANuJyWR2Qbn22hwpQwf9gHhuBUcU9KF5XnS8qwxgiNywMo15dxx39VVdUWXLSSawHE9W`, finalized at slot 478975844 with `meta.err = null` and a 9,200-lamport fee. Independent native reads at slot 478977143 showed both child and parent authorities equal to the owner, a flat account pair, zero funding collateral and 704,270 quote lots in the child. The same unsigned entry control then rejected at slot 478977144 with `InstructionError: [0, "IncorrectAuthority"]` and Phoenix's `Incorrect authority provided` log. This verifies native rejection after the real revocation; the rejected control was simulated and no additional order was submitted.

The first withdrawal identity, `5Pue2tfNfNaokizWfENPb3sawxKkJKZPcreaXJeB8YfMsUSSz1c2pbLwL2svU4gPMcUJH7ZiYAwsufPskNBpXFGD`, had no finalized receipt and left the account and wallet balances unchanged. The existing owner-operation reconciliation cleared that attempt before another review was permitted. The owner then prepared and signed a fresh withdrawal directly in the deployed interface.

The successful withdrawal is `cFbm69ud1LXM2jLeacHQ5g3XNgqBamfbSMxMsN3c9aEz1TF5j5CGi2cuTnpquoTnsjm7wjD6uygp3HvgAyj4Pqt`, finalized at slot 478979055. At `2026-12-08T11:46:37.086Z`, a separate local read-only RPC probe verified mainnet genesis, `meta.err = null`, exactly one owner signer, a 9,200-lamport network fee and the same actual owner debit. A subsequent native snapshot at slot 478980054 showed child, parent and funding collateral all zero, no receipt tokens, a flat account pair and both authorities still owner-controlled. Wallet USDC was 258,015 atoms, up exactly 204,270 atoms from 53,745. The reviewed 500,000-atom Phoenix fee plus that 204,270-atom wallet credit consumed all 704,270 atoms of child collateral. The refreshed deployed UI also displayed zero collateral and 0.258015 wallet USDC.

All Eventual USDC collateral from this test is withdrawn. The delegate fee account still holds 990,000 lamports (0.00099 SOL); account rent also remains allocated. The current MVP has no fee-refund or account-closure flow. No diagnostic recovered or transferred those SOL balances, decrypted a delegate key, or submitted a transaction. The final read-only probe enforced an RPC method allowlist and submitted zero transactions. Entry/exit, native revocation, withdrawal and dropped-exit restart recovery are mainnet-verified for this one bounded SOL test; add/trim and broader reliability remain controlled-test evidence.

The final UI correction distinguishes confirmed revocation from pending revocation while preserving the backend pause. Its regression reproduced the old false pending warning before the copy fix. All 488 tests, type checking, linting and the production build passed after this correction and the bounded mainnet status update. No execution gate, policy limit, authority or signing behavior changed.
