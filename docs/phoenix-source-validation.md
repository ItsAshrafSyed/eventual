# Phoenix source and capability validation

Eventual's native owner/delegate workflow has been demonstrated in a local LiteSVM using publicly fetched deployed programs. No Eventual account has been initialized or traded on a live cluster. Collateral-swap capability and account-specific live reconciliation remain unverified. Live execution stays disabled.

## Versions and provenance

On December 4, 2026, direct GitHub API inspection established [Rise commit `84e95e5946aae60d4911ec509d43c1c27d5d3a62`](https://github.com/Ellipsis-Labs/rise-public/tree/84e95e5946aae60d4911ec509d43c1c27d5d3a62). Installed `@ellipsis-labs/rise` is `0.12.1`; direct Kit is `8.4.0`, with Rise's locked transitive Kit `8.6.0`; LiteSVM is `1.4.1`. Node is `26.9.0` on macOS arm64. Exact npm resolution is in `pnpm-lock.yaml`. Probe Rust event decoder uses the same commit's `phoenix-rise-events` and `phoenix-rise-math` `0.15.0`, with dependencies in `probes/phoenix-events.Cargo.lock`.

Installed `src/ixs/orders.ts`, `src/ixs/collateral.ts`, `src/orderPackets.ts`, `src/core/ixBuilders/RegisterTrader/ix.ts`, and `src/accounts/Trader/preferences.ts` were byte-compared with that commit. All matched. The runner also asserts the installed localnet fixture equals pinned upstream bytes.

Official Rise does not distribute Eternal/Ember SBF binaries or their implementation source in this repository. The read-only program-dump probe fetched their public mainnet ProgramData, validated upgradeable-loader owners, loader-state tags, and ELF framing, then saved binaries under `/tmp`. Production artifacts successfully executed canonical SDK localnet setup. `probes/fixtures/phoenix-programs.json` records deployment/read slots, sizes and SHA256 hashes. `phoenix-vm-provenance.json` records the source archive and fixture hashes.

## Instruction paths and results

All paths below are relative to the pinned repository's `ts/src/`.

| Requirement | SDK paths | Evidence |
| --- | --- | --- |
| Owner initialization | `core/ixBuilders/RegisterTrader/{types,ix,codec}.ts`, `ixs/trader.ts` | Local VM registered a dedicated child with one maximum position and owner identity |
| Isolated funding | `ixs/collateral.ts`, `core/ixBuilders/TransferCollateral/` | Owner-funded child independently; insufficient child collateral rejected entry despite funded parent |
| Native delegation | `core/ixBuilders/DelegateTrader/`, `ixs/trader.ts` | Local VM owner set separate position authority; account header matched |
| Delegate-only entry | `ixs/orders.ts`, `core/ixBuilders/PlaceMarketOrder/` | Local VM entered 100 base lots; owner absent from transaction signers |
| Reduce-only reduction and close | `orderPackets.ts`, `primitives/OrderPacket/` | Explicit reduce-only orders reduced 100 to 60 to 0; flat reduce-only order rejected without reversal |
| Withdrawal | `ixs/collateral.ts`, `core/ixBuilders/WithdrawFunds/` | Delegate-signed child withdrawal rejected with `IncorrectAuthority` |
| Collateral transfer | `ixs/collateral.ts`, `core/ixBuilders/TransferCollateral/` | Delegate moved one quote lot from child to owner's parent even with sweep disabled |
| Sweep and preferences | `accounts/Trader/preferences.ts`, `core/ixBuilders/UpdateTraderPreferenceBits/`, `core/ixBuilders/TransferCollateralChildToParent/` | Disabled permissionless and explicitly delegate-signed sweeps rejected; owner-enabled permissionless sweep moved child collateral to parent; delegate preference edit rejected |
| Owner revocation | `core/ixBuilders/DelegateTrader/` | Rotating position authority to owner succeeded; subsequent delegate entry rejected `IncorrectAuthority` with collateral still available |
| Fills | `api/trades/{client,types}.ts`, pinned Rust `events` crate | Local CPI events decoded with exact lots, prices and local signatures; separate public live fills retrieved and one signature independently confirmed by RPC |
| Mark, book and fills streams | `ws/adapters/{mark-price,l2-book,fills}/` | Live anonymous typed stream updates observed; reconnect recovery not demonstrated |

## Setup order matters

The deployed program registered the child with preference bits `3`. Bit0 disables permissionless collateral sweep. Bit1 disables position-authority collateral swaps. `SyncParentToChild` then changed the child's preference bits to `2`, copying the parent's sweep preference. Registration alone did not preserve the intended setting through setup.

The validated sequence restores preferences using an owner-signed `UpdateTraderPreferenceBits` after parent capability sync, then reads them back before delegation and execution. The suite asserts both booleans are true. Preference toggle `set: false` disables a capability by setting its bit. `set: true` enables it by clearing its bit.

A child account is not a cryptographically limited delegate policy. The delegate's direct collateral transfer succeeded despite sweep being disabled. Native delegation is broader than the signed off-chain thesis policy. Custody and policy enforcement therefore depend on the backend and delegate-key security.

## Order construction

`buildPlaceMarketOrderIxResolved` uses `positionAuthority ?? authority` as order signer while retaining the owner's trader-account identity. Owner registration, funding, delegation, and revocation remain separate transactions. `PlaceMarketOrderDelegated` with a permission account is another path and was not substituted for native position authority.

The installed market-order packet helper uses side-aware `orderPriceUsdToTicksWithMarketParams`: bids round down and asks round up. An earlier source-only note that it floors both directions was incorrect for the pinned installed version. Minimum base fill defaults to the full requested size. The probe explicitly sets `minBaseUnitsToFill: '0'` and price limits, permitting partial IOC fills while retaining the SDK's minimum quote fill.

`buildPlaceMarketOrderFlow` can fund an isolated child and append a sweep. Its default `skipTransferToParent` is false. The probe uses direct order instructions after separate owner setup, avoiding any assumption that a convenience flow is delegate-only.

The raw child-to-parent quote sweep builder marks its trader-wallet account readonly and nonsigner. Its required-signer list is empty; a separate fee payer signs the transaction. With sweep disabled, the local protocol rejected this permissionless form with `MissingRequiredSignature`. An explicitly delegate-signed form also failed with `IncorrectAuthority` while sweep was disabled. With sweep enabled, the permissionless form moved all remaining child quote collateral to the owner's parent.

## Fills and identity

The local suite retains pre/post account state, exact instruction bytes, signed local transaction bytes, signer identities, simulation outcome, protocol logs and CPI instruction bytes. `decode-phoenix-events.rs` passes the successful direct instruction's logger CPIs through the official Rust `parse_with_errors`, rejects decoding failures and unexpected ancestry, and stores all integers as strings. Local signatures have no explorer links and never enter the application's live database.

Public `api.trades().getMarketFills('SOL', {limit: 2})` returned signed quantities, prices, timestamps and signatures. A returned signature was independently retrieved with `getTransaction`, `commitment: 'confirmed'`, and `maxSupportedTransactionVersion: 1`; RPC reported no transaction error and included Phoenix's program ID. These are other traders' public fills, not Eventual executions.

`getTraderTradesHistory(authority, {pdaIndex, marketSymbol, limit, cursor})` and `getTraderTradeHistoryV2(traderPubkey, request)` exist in installed SDK types. No funded live Eventual account was available for account-specific reconciliation or restart/backfill verification. Nullable provider identities must remain nullable.

## Remaining limits

Collateral swaps need a valid spot-collateral and venue fixture before positive and negative capability claims are possible. The swap-disabled preference was observed, but no swap was executed or rejected with valid preconditions. Liquidation isolation, cross-market risk effects, live trader-state streams, fills-to-thesis reconciliation, live revocation, and live account setup were not demonstrated.

The SDK emitted a `CONNECTION_FAILED` diagnostic during public-stream teardown after valid updates. This probe does not establish reconnect correctness or sustained feed availability. Mark updates contain slot and slotIndex, but no provider timestamp; receipt time is separate, and no timestamp was invented from a slot.

The main [integration report](integration-validation.md) has exact commands, fixture paths, and the complete evidence matrix.
