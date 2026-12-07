# Execution components

Live execution remains disabled. The protected-order and attempt modules have no production callers, signing implementation, submission endpoint, or worker integration. A separate read-only RPC adapter checks finalized account configuration. An optional Phoenix HTTP snapshot reports provider positions/margin with explicit missing-data coverage. Neither adapter supplies finalized execution receipts or enables execution.

## Owner setup and revocation plans

`apps/server/src/phoenix-owner-plan.ts` builds unsigned Phoenix instructions for parent initialization, thesis-child setup, and owner revocation. These plans are internal and have no API route, wallet signer, or submitter.

Parent registration requests capacity 32, the minimum observed in the pinned native program. A thesis child requests capacity one. Child setup orders registration, parent sync, restriction flags, parent-to-child quote transfer, and delegation in one owner-signed transaction. The planner derives accounts from owner/PDA/subaccount indices and rejects alternate programs, child index zero, a delegate equal to the owner, and invalid or overflowing quote amounts. It uses the SDK's resolved account types and instruction encoders. The parent must already hold sufficient quote collateral. External wallet deposits are not included.

The exact planner is imported into the pinned-source LiteSVM probe. The tested five-instruction setup serializes to 572 bytes, with the owner as its sole transaction signer. An insufficient-collateral transfer at instruction 3 rolls back child creation and preserves parent quote collateral. Revocation changes position authority back to the owner while preserving the child's open position and child/parent quote balances. A subsequent delegate order fails with `IncorrectAuthority`. An owner-signed reduce-only order then closes the local test position.

The standalone parent-sync instruction is permissionless in this tested program, although the complete setup transaction requires the owner. A sync signed by an unrelated wallet after setup reset the child delegate to the parent owner and enabled sweeping from the parent's preference. Restriction flags and authority are observations, not permanent guarantees. A future executor must stop on authority/configuration drift and require fresh owner action rather than silently restoring delegation. Collateral swaps and broader isolation remain unverified.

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
