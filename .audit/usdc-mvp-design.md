# USDC-only MVP continuation

Start at a185fb8. The user's December7 scope decision removes collateral swaps and token conversion from the product. Owner wallets fund and withdraw USDC. Delegates sign only validated Phoenix order instructions. Native authority may remain broader than that backend allowlist; removing controls from the UI is not a native restriction.

Finish wallet setup, production native margin, execution and receipts, history, authenticated UI/demo and deployment in that order. Keep real-money submission disabled absent verified authority and explicit wallet/amount/scope approval. A missing swap fixture must not block independent implementation. Preserve earlier native swap evidence as an unresolved capability observation rather than an application-feature blocker.

## Wallet operations

Reuse the existing owner planner, account reservation, strict RPC reader, Wallet Standard and SQLite. Choose an owner-operation service with a discriminated request (`initialize-funding`, `deposit-usdc`, `initialize-thesis`, `withdraw-usdc`, `revoke`) over caller-provided instruction arrays. The server determines owner from authentication and thesis account scope from reservation. Amounts are exact USDC atoms and bounded by signed policy where funds enter the thesis. Inspect the actual SDK Ember deposit/redemption path: its protocol accounting receipt is not a user-selectable asset swap. Do not assert USDC semantics without verifying configured mint and token account identity.

Prepare price-independent owner instructions with reviewed account identities, exact amount, cluster, fee payer and required owner signer. Use Wallet Standard signTransaction, validate the returned message/signature exactly and persist signed bytes/identity/blockhash validity before any permitted submission. Durable owner operations have separate storage from trade attempts because their signers and lifecycle differ. Setup and revoke both parent and child; refresh/reconcile actual native state after confirmation. Never infer success from a signature or wallet response. Unknown submission remains locked, and revocation stops worker actions before owner confirmation without claiming native authority is already cleared.

No mainnet submission route is enabled by this work. A local controlled native environment can execute explicit disposable test operations; mainnet prepare/simulation and transaction review are safe independent work. Live activation remains a separate explicit approval gate. Unsupported SDK funding or withdrawal behavior must fail visibly rather than substitute a swap.

## Margin

Reuse the verified Hawkeye builder/decoder and strict reader transport. Add a native-margin discriminated result containing its own finalized simulation slot, actual receipt time, account, program, exact native quantities and risk state. Validate return program, version, size, readonly instruction metas and minimum context. Keep its slot separate from the atomic position snapshot; the view alone never proves affordability. Exact signed-order simulation enforces native margin; Eventual separately checks projected notional, custom leverage, fee reserve and signed policy. Non-USDC collateral, locks or unsupported risk state block exposure increases.

## Execution and receipts

Reuse protected IOC orders, signed-message validation, durable claims/attempt journal, condition evaluation and actual snapshots. One account lock spans async revalidation through durable preparation. All reductions carry reduce-only and outrank increases. Entry fires once; add/trim need immutable signed rule identities and bounded quantities. Persist bytes before submission; never replace uncertainty without authoritative outcome. A controlled test uses actual native program execution, not mocked fills, and keeps synthetic observations in simulation storage.

Use official event structures and actual transaction metadata for fills, including account/asset/signer binding, stable event ordinal and signed-message identity. Finalized positions must follow or match the transaction slot. Native margin and positions are separate evidence. Partial entry is accepted without chasing; partial exit remains unresolved with bounded reduction or attention. Preserve historical policy hash bytes when extending add/trim documents.

## Ownership and checks

One wallet writer owns server owner-operation module, migration, route wiring and wallet UI in its isolated worktree. One margin writer owns reader margin methods/tests only, with root integrating UI after both release. Receipt investigation is read-only until an exact contract is agreed. Root owns scope docs, integration, native proof runs and review. Do not run fixture-consuming suites concurrently with producers. Every milestone ends in relevant checks and independent review; keep continuing afterward.

## Accepted implementation and verification

Root accepted a trusted local-native runtime injection for simulation Store only, enabling the actual browser wallet journey without mainnet signing. The runner loads pinned official SDK aliases and native programs in one API process. Mainnet ports remain read-only. Format3 adds signed one-shot add/trim rules without changing historical policy hash bytes. Native Hawkeye exposure valuation, strict receipt error shapes, owner emergency pause and contextual expiry were corrected after independent review.

Root accepted the native fee-bearing WithdrawFundsWithFee metadata variant after actual BPF verification showed the SDK legacy helper omitted the configured fee. The net amount is signed; the fee is not a cryptographic maximum. This remains a mainnet limitation. Native authority beyond the off-chain policy is disclosed.

The user chose to keep the demo local and requested removal of the sidebar backend-limits alert. Consent retains trust disclosure. Native position monitoring continues without a firing rule and while paused. External changes require attention without invented fills. Native receipt metadata and journal reconciliation commit together. Root and an independent reviewer verified the rollback regression.

Apple Git began rejecting even read-only status because Xcode license acceptance is pending. No license was accepted and no Git state was rewritten. Code, tests and documents remain in the confirmed workspace.
