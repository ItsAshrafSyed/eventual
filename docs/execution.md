# Execution components

Live execution remains disabled. The protected-order and attempt modules have no production callers, signing implementation, submission endpoint, or worker integration. A read-only RPC adapter now returns atomic finalized native positions and quote collateral for both thesis accounts. The optional HTTP snapshot remains provider-reported. Neither supplies execution receipts or enables execution.

## Owner setup and revocation plans

`apps/server/src/phoenix-owner-plan.ts` builds unsigned setup and revocation instructions. These plans remain internal, with no setup API route, wallet signer, or submitter.

Each thesis uses a fresh PDA namespace from 1 through 100. Its parent is subaccount 0 with 32-position capacity. Its trading child is subaccount 1 with one-position capacity. Setup registers the restricted parent, delegates it, registers the restricted child, synchronizes the child from that parent, and transfers exact quote lots from the owner's base funding account at PDA0/subaccount0. The parent and child have the same thesis delegate and both restriction flags set. No existing shared parent is modified.

The exact production plan passes the native LiteSVM experiment. Public canonical sync preserves child authority and flags. Sync from the base funding parent or another thesis namespace fails with `TraderPdaIndexMismatch`. A same-namespace sibling used as parent fails with `TraderParentNotCrossMargin`. Repeating setup fails at registration with `AccountAlreadyInitialized` before funding. Insufficient funding rolls back creation of both accounts.

Revocation atomically returns both parent and child authority to the owner. Public sync afterward cannot restore the old delegate. The test preserves open position size and quote collateral across revocation, rejects a later old-delegate order, and closes with an explicitly owner-signed reduce-only order.

The delegate also controls the 32-position parent. Owner review and signed policy binding must cover both accounts before live use. Account inspection now covers the mapped parent and child; continuous namespace reconciliation remains unfinished. No policy is cryptographically bounded by these native grants.

Only 100 fresh namespaces are available per owner in the tested program. SDK u8 encoding does not establish a usable limit of 255. Reusing an occupied namespace requires a separately verified cleanup flow and is not implemented. Parent and child require rent. The finalized snapshot establishes observed positions and quote collateral, but not exclusive allocation or complete isolation. Nonflat margin and account-specific execution receipts remain outside the application adapter.

## Protected orders

`apps/server/src/phoenix-orders.ts` constructs Phoenix IOC instructions using Rise 0.12.1. It accepts a resolved SDK context, immutable policy, fresh Phoenix mark, and actual position. This context is not proof of account ownership or delegation.

Entry quantities use integer arithmetic and the adverse price boundary. Bids round down and asks round up through the SDK. Entries carry a gross quote cap. Exits use the actual position quantity, an opposing side, and the explicit reduce-only flag. Entry notional and frequency limits do not restrict exits. Expired policies permit exits only when the signed policy explicitly allows them.

The local VM demonstrates that both sides respect a 25-USDC gross quote cap with partial fills. Fees are separate. This does not establish sufficient margin or a fee reserve for live orders. Short entries can fill above the mark, so their gross notional protection also depends on the instruction's quote cap.

`validateSignedPhoenixOrder` compares the serialized transaction message with the approved instruction, exact accounts, fee payer, and blockhash. It verifies the sole delegate's Ed25519 signature. It accepts only v0 transactions with one inline instruction. Lookup tables, additional instructions, and other transaction versions are unsupported.

Solana signs the blockhash, not `lastValidBlockHeight`. The validator deliberately does not return an expiry height. A future RPC adapter must obtain and retain the matching blockhash response. A supplied height alone cannot prove expiry.

## Durable attempts

`apps/server/src/attempts.ts` verifies the stored owner policy signature, current policy version, immutable thesis binding, account mapping, serialized quantity, and exit reduce-only flag. It inserts signed bytes, transaction identity, blockhash metadata, trigger observations, and the durable rule claim in one SQLite transaction. The same transaction changes the thesis to pending. Database uniqueness prevents two unresolved attempts for an account.

An accepted submission can be recorded as submitted. A timeout is uncertain. On restart, `Store.recover` marks unresolved attempts and their theses reconciling while preserving signed bytes and transaction identity. This module never resubmits or replaces a transaction. An expired blockhash or missing status does not release the attempt.

Reconciliation requires an internally supplied finalized success or failure receipt and a matching account observation at or after its transaction slot. Fills have unique transaction/event identities, matching direction, and bounded aggregate quantity. Repeated identical receipts are idempotent. Conflicting receipts fail closed. Confirmed partial entries open their actual position without chasing the remainder. A partial exit, zero-fill entry, reversal, or unexplained position change requires attention. A confirmed complete exit requires a flat observed account.

Receipt types and mode labels do not prove RPC provenance. There is no live receipt ingestion adapter yet. Test receipts are explicitly synthetic and stored only in simulation databases. The historical signed VM transactions belong to public test identities. Tests never use user keys or submit transactions.

Migration 005 adds evidence fields without discarding existing rows or changing their statuses. Older unresolved attempts without those fields require manual inspection.

## Remaining integration gates

Live wiring still requires independently verified account identity, delegation and preferences, market resolution, account-level locking across the full asynchronous operation, current margin and fee reserves, signed-policy and condition revalidation before signing, delegate credential handling, finalized fill ingestion, and durable RPC blockhash evidence. Bounded exit continuation is not implemented. Dropped or expired uncertain attempts remain locked until their outcome is resolved.

Collateral swaps and broader isolation remain unverified. Desktop/mobile layouts and builders have received partial browser QA. Signed wallet flows, owner setup, delegation, and revocation flows remain unfinished. No environment flag enables live submission. No wallet, amount, or real-money test scope has been authorized.

Run the component checks with:

```sh
pnpm exec vitest run apps/server/src/phoenix-orders.test.ts apps/server/src/attempts.test.ts
pnpm typecheck
pnpm lint
```
