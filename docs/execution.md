# Execution reference

`ExecutionWorker` connects cached conditions, immutable format-3 policies, native account evidence, protected order construction and durable receipts. Mainnet arming and submission use the same verified execution pipeline when RPC and a valid delegate encryption key are configured. The local native runtime demonstrates the complete execution path.

## Owner setup

`AccountProvisioner` reserves an unused namespace from 1 through 100 and encrypts a separate delegate. The funding account is the owner's PDA0/subaccount0. Each thesis gets a new parent at subaccount0 and child at subaccount1 in its reserved namespace. Setup registers and configures both, synchronizes the child and transfers the approved collateral. Both accounts require native delegation and revocation.

`OwnerOperations` accepts a discriminated request for registration, USDC deposit, paired setup, immediate USDC withdrawal, separate delegate SOL fee funding or dual revocation. It derives addresses server-side, prepares owner-only instructions, simulates them and stores the reviewed bytes. A wallet-returned signature must match the exact message and authenticated owner. Confirmations require actual receipts and expected native effects. Prepared, signed and uncertain owner operations retain durable locks. Mainnet submission claims the signed operation as uncertain before network I/O. Repeated requests and restarts reconcile it without resubmitting. Wallet-approved SOL funding is separate from USDC collateral and confirms the exact finalized delegate balance increase. Arming requires sufficient delegate fee balance.

Revocation pauses backend use before native planning. It remains available despite uncertain trade outcomes or configuration drift. It does not delete uncertainty records or claim that authority already cleared. An old prepared grant cannot bypass the pause.

USDC withdrawals use the verified fee-bearing native instruction. Review distinguishes net wallet credit, fee and gross collateral debit. The fee is dynamic at execution and has no serialized maximum. Queued withdrawals are unsupported.

## Rule cycle

1. Acquire the account lock and reconcile any outstanding signed attempt.
2. Inspect actual native identity, delegation, position and account configuration even when no condition fires.
3. Require attention for external changes, reversals or unexplained flattening. Record exposure without inventing fills.
4. Select the authorized rule. Exit takes priority over trim and exposure increases.
5. Validate the signed policy, fresh observations, current conditions and account scope.
6. For increases, verify native USDC margin and conservatively value projected lots using native, collector and protected limit prices.
7. Build an SDK IOC market order with a price limit. Reductions carry native ReduceOnly.
8. Recheck authority, sign only with the delegate and simulate the exact signed bytes.
9. Reinspect state and revalidate the same instruction before atomically claiming the rule and persisting bytes, identity and blockhash validity.
10. Submit the exact persisted bytes through the mode-bound port. Mainnet verifies genesis and pinned deployed programs, runs RPC preflight and disables RPC resubmission retries. A returned signature is not confirmation.
11. Reconcile finalized transaction metadata, actual fills and subsequent native position evidence.

Entry, add and trim are one-shot rules. Exits activate only after a confirmed entry fill. Partial entry accepts the fill without chasing the remainder. Partial exit permits at most three reconciled reduction attempts with proven progress, or requires attention. Completed theses cannot rearm.

## Receipts and recovery

`phoenix-events.ts` decodes native CPI logs, checks their ancestry and matches account, signer, market, side, aggregate quantities and event ordinals against the exact persisted transaction. Position evidence must be at or after the transaction slot. Unknown error metadata and impossible instruction indices leave the attempt unresolved.

The journal uses exposure class in `action` and exact signed rule identity in `rule_id`. Its durable identity is thesis + policy version + rule. Unique account and transaction constraints reject duplicate claims. A lost acknowledgement does not authorize another transaction. Expiry of signed bytes alone cannot prove non-inclusion.

The local VM's explicit validity lease rotates the actual native blockhash before reporting expiry. Unsigned unchanged reviews can expire safely. Signed unknown outcomes retain their bytes and locks. Native monitoring records account receipt time and slot separately from transaction receipt evidence.

## Evidence

Run `node probes/run-phoenix-autonomous-vm.mjs`, `node probes/run-phoenix-owner-usdc-vm.mjs` and `pnpm demo:verify`. The [integration report](integration-validation.md) lists exact results and limitations. These commands submit only inside LiteSVM. Public-chain execution has not been verified.
