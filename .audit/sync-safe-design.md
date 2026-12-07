# Sync-compatible thesis accounts

Goal: neutralize permissionless parent sync for Eventual-managed thesis accounts, without changing Phoenix or adding a custom on-chain program.

Option A watches a shared parent and pauses after drift. It detects the problem but cannot prevent public sync changing child authority or sweep flags. Option B reserves one fresh PDA namespace per thesis, with parent subaccount0 and child subaccount1 carrying the same thesis delegate and both restriction flags. Choose B after the local prototype proved canonical public sync preserves the child, cross-PDA parent sync fails (16411), and revoking both accounts prevents public sync from regranting the delegate.

The throwaway experiment is /tmp/eventual-rise-source/ts/tests/eventual-sync-candidate.test.ts and /tmp/eventual-sync-candidate.json. It is an observation instrument, not production evidence. Production plans must be imported into the retained native VM suite and independently reviewed before this gate is called resolved.

## Contract

- Each thesis reserves pdaIndex1..100, parent subaccount0, and fixed child subaccount1. The owner's pdaIndex0/subaccount0 is the funding source. A separate parent namespace must not be shared by Eventual theses. Fresh account creation is mandatory; there is no silent reuse or mutation of a pre-existing parent.
- initialize-parent provisions the base funding account at PDA0. initialize-thesis atomically registers its fresh parent32 and child1, sets both restriction flags on parent/child, assigns the same separate delegate to both, syncs, and transfers exact quote lots from the base funding account to the child. The exact minimal order is chosen from verified native builders. No arbitrary caller-supplied account address or instruction is accepted.
- revoke atomically rotates parent and child position authority to owner. Public sync afterward cannot restore the old delegate. Do not automatically repair authority or preferences without fresh owner action.
- A shared derivation helper owns the strict request identity and account topology. The planner and account inspector use it. Both parent and child must be verified in one finalized RPC view before configurationVerified can be true. A ten-second total RPC deadline covers initial discovery and paired read.
- Native delegation now includes a dedicated parent with cross-account capacity32. Owner review must disclose both accounts and the broader native authority. Off-chain policy binding/account mappings must cover the pair before live use. A full executor must reconcile parent and namespace exposure, not only the child.
- This fix does not disable the protocol's public sync instruction, prove collateral-swap rejection, constrain a compromised backend cryptographically, or prevent owner-directed state changes. At most100 fresh namespaces are available per owner. Reuse of completed namespaces requires a separately verified cleanup flow; this planner does not reuse occupied accounts. Both accounts cost rent. No real-money transactions are authorized.

## Throughput checkpoint

- Blocking first steps. Test sync-preserving layout, foreign-parent rejection, owner funding across namespaces and paired revocation in the actual local native program.
- Independent workstreams. Planner/shared derivation and unit tests have one writer in an isolated worktree. Root owns paired RPC inspection, UI labels, native VM integration and evidence docs.
- Shared mutable state. Planner files are copied only after the writer finishes; native VM runs are serialized. No shared-parent state is changed at runtime by this work.
- Smallest safe decomposition. One account derivation helper, the existing planner, and the existing account reader. No new service, provider or on-chain program.

Accepted native boundary correction: SDK u8 encoding is not the usable PDA range. Direct native registration succeeded at99 and100 and rejected101,254 and255 with TraderPdaIndexOutOfRange16395. The production helper and planner now reject indices above100. Root also verified duplicate creation rejects with AccountAlreadyInitialized before funding, and a sibling child used as a parent rejects with TraderParentNotCrossMargin16412.
