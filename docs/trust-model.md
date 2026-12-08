# Trust model

Eventual enforces signed policies on its backend. Phoenix does not enforce the off-chain policy hash. A compromised backend with access to delegate keys can exercise broader native authority. Eventual is not trustless or cryptographically policy-bounded.

## Owner and delegate authority

New theses reserve a dedicated one-position isolated child under activated Phoenix portfolio 0. Only that child receives the thesis delegate. Its shared parent is the owner-controlled funding account and is never delegated by this setup. Version-4 owner approval binds the child, parent/funding address, child index, delegate, thesis and policy. Older version-2/3 paired reservations and their signed messages are retained for reconciliation, withdrawals, revocation and authorized reductions. New mainnet exposure through those unsupported nonzero portfolios is blocked.

Controlled child-only native tests prove that a delegate can transfer its own child's collateral into the owner's funding account or another child belonging to that owner. It cannot pull collateral from the owner-only parent or another independently delegated child, trade that other child, change preferences or withdraw directly. Child revocation does not revoke another child's delegate. Earlier controlled swap tests verify disabled preferences across all four swap instruction families, with positive controls. These checks apply to pinned binaries; removing swaps from the interface does not eliminate native permissions.

Parent-to-child sync is permissionless. The child-only proof uses the correct owner pubkey with an unrelated fee payer and demonstrates that public sync resets the child's authority to its owner and copies parent preferences. The former delegate's next order rejects. This can interrupt automation and, while flat, remove the child's sweep restriction. It cannot restore the former delegate because the parent remains owner-controlled. Eventual rechecks native state, stops on drift, and never regrants authority automatically. An open position can then require owner intervention. This is not permanent or universal isolation.

USDC is the only user funding asset. Phoenix uses its internal accounting receipt mint through Ember. That path is verified separately from optional collateral swaps, which Eventual does not expose. Immediate withdrawals require native liquidity and cooldown checks. Queued withdrawals are unsupported.

The native fee-bearing withdrawal instruction signs the net amount and reads the current protocol fee at execution. Review shows net credit, fee and gross debit. The fee is not bounded by an on-chain maximum in that instruction. A fee change after simulation can change the debit. Configured mainnet owner operations require separate connected-wallet review and signatures.

## Authentication and policy

Wallet login uses domain-bound, expiring, single-use signed challenges. Sessions store token hashes. Cookies are HttpOnly and SameSite Strict, with Secure enabled on HTTPS. Owner records and index histories are private.

Format-3/4 policy signatures bind the owner, thesis, frozen index versions, parent/child scope, delegate, nonce, version and expiry. They cover market, direction, notional, leverage, margin, slippage, entry bounds and frequency. Optional add and trim rules are immutable. Historical policy bytes and hashes remain readable without gaining new capabilities.

The worker verifies current ownership, delegation, scope, policy signature, fresh observations, actual position and native margin. It conservatively values projected lots against native and collector prices. It simulates exact price-bounded instructions and accepts only the expected delegate signer. All exits and trims are reduce-only. Entry caps and frequency limits do not prevent authorized risk reduction.

The policy explicitly chooses whether existing reduce-only exits can continue after expiry. If unchecked, expiry stops exits too. Revocation stops backend execution immediately. It clears native authority only after an owner-signed transaction confirms. Open positions can remain unmanaged. Old prepared delegation grants cannot re-enable a paused account. Signing out does not revoke native authority.

## Execution and recovery

Account locks and unique rule identities prevent duplicate triggers. Exact signed transaction bytes, identity and blockhash validity are persisted before permitted submission. Lost acknowledgements and missing receipts keep the original transaction unresolved. Expiry alone cannot prove a signed transaction never landed.

Production expiry recovery requires complete linked finalized RPC block/signature coverage, including the exact transaction blockhash and a block beyond its last valid height. The unchanged native account must also be verified at or after that evidence. The configured RPC remains a trust dependency; the audit digest is not an independent consensus proof. An expired attempt retains its signed bytes and original rule claim and never becomes a fabricated fill. Only reduce-only exit continuation is automatic, within three total attempts. Entry, add and trim require attention after proven expiry.

Owner-wallet validation accepts the original message or a narrowly checked Phantom augmentation. The latter permits unchanged compute-budget instructions at the beginning and supported read-only Lighthouse account assertions. Funding amounts, native instruction order, delegates, account privileges, fee limits, owner and blockhash must remain unchanged. Unknown instructions, assertions and account additions are rejected. Mainnet submission verifies Lighthouse's immutable deployed code along with the Phoenix program pins. RPC preflight evaluates the actual signed augmented transaction, and reconciliation compares its receipt with those persisted actual bytes. This compatibility does not apply to delegated orders or weaken their policy checks.

Only verified finalized receipts update Eventual fills. Receipts bind signed bytes, transaction identity, account, market, event ancestry and post-transaction native position evidence. Unknown provider errors cannot release a lock. Partial entry is accepted without chasing. Partial exit requires bounded reconciled reduce-only continuation or manual attention.

Native account monitoring runs even when no condition fires. External quantity changes, reversals and unexplained flattening require attention. They never fabricate Eventual fills or successful completion. The UI records position receipt time and slot separately from trade receipt time.

## Credentials and persistence

Each thesis delegate is encrypted with AES-256-GCM. Owner, thesis and account identify its authenticated encryption context. The 32-byte master key stays outside SQLite. Losing it makes existing delegates unusable. Owner recovery phrases and private keys are never requested.

SQLite uses WAL, foreign keys, migrations and private file permissions. Run one API process per persistent database. Back up the master key separately from storage. A server that can decrypt delegates is part of the custody trust boundary.

## Simulation and current limits

Live and simulation databases have distinct persisted mode identities. Live collectors reject simulation storage. The local native runtime has no RPC submission client and refuses live storage. It receives no server API keys or production master key. Disposable owner keys stay nonextractable in browser memory.

The public browser illustration uses synthetic signals, prices, positions and fills. It calls no trading API and runs no blockchain VM. In the separate native simulation, prediction signals and USDC are synthetic; Phoenix marks, transactions, margin and fills come from the pinned native VM. Local transaction identities receive no public-chain explorer links. Fire Now changes simulation observations and still passes through ordinary policy and execution checks.

The configured mainnet product supports owner-signed setup and explicitly activated, policy-authorized execution. A bounded owner-approved SOL test verified USDC funding, isolated-child delegation, delegate-only entry and reduce-only close, finalized fills, dropped-exit restart recovery, owner revocation and withdrawal of all remaining USDC collateral. A subsequent unsigned mainnet simulation rejected the revoked delegate. Live add/trim, other markets and sustained production reliability are not established by this test. Native checks, owner setup, a signed policy and activation remain required before trading. Real-money tests require a specific wallet, amounts and scope. Read-only mainnet results and native VM results remain distinguished in the [integration report](integration-validation.md).

USDC withdrawals do not return SOL account rent or unused SOL held by the separate delegate fee account. The current interface has no delegate-fee refund or native-account closure flow. These balances must not be described as withdrawn collateral.
