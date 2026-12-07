# Owner setup instruction plans

Goal: build deterministic owner-only Phoenix setup and revocation plans from verified Rise 0.12.1 builders, then execute those exact plans in local LiteSVM. No wallet key, live signature, RPC submitter, or API route is added.

Option A adds setup callbacks, transaction signing and submission to the terminal. This would depend on unresolved account-specific fills, swap capabilities, finality and money authorization.

Option B adds one pure instruction planner with three discriminated requests: initialize-parent, initialize-thesis, revoke. Choose B. Existing verified parent funding is a precondition for thesis setup; no wallet deposit or automatic top-up is included. This unit does not allocate a thesis account mapping or claim that setup occurred.

Input combines a validated request (owner, PDA index; a nonzero child index, separate delegate and positive integer quote lots for thesis setup) with the SDK's actual resolved exchange accounts. Output contains the derived parent/child account, operation, owner signer, and ordered instructions. All top-level instructions target Phoenix. The owner is the sole required signer of each complete setup/revoke transaction; the standalone sync instruction is permissionless in the tested native program. Parent registration requests maxPositions 32, the observed protocol minimum. The dedicated thesis child requests one. Thesis setup orders register -> sync parent -> restore both disabled preferences -> transfer owner collateral -> delegate. Revocation only rotates the child authority back to the owner and does not enable sweep or transfer funds.

The planner must be imported into the existing pinned-source local VM experiment so proof uses the implementation, rather than a second handwritten equivalent. The test signs only with public local fixture keys. Verify exact pre/post collateral, header preferences, delegate identity, owner-only required signers, atomic failure with insufficient parent funds, and rejected delegate orders after revocation.

## Throughput checkpoint

- Blocking first steps. Save the reviewed UI/account unit; inspect exact SDK types and local harness before coding.
- Independent workstreams. One writer owns the new module/tests in /tmp/eventual-owner-setup. Root owns the VM probe integration and evidence docs in the confirmed workspace.
- Shared mutable state. No shared file writes. Merge the two new module files only after the writer finishes. VM runs are serialized and never load live credentials.
- Smallest safe decomposition. One planner and one local probe. No service, database migration, endpoint, dependency, or wallet UI is needed before local evidence.

Accepted deviation during local VM verification: the parent register instruction requesting maxPositions 1 produced an actual cross-account header with maxPositions 32. The pinned Rust CLI also enforces 32–128 for parent registration. Root changed the parent request and unit assertion to 32 and kept the thesis child at 1. This is a protocol capacity observation, not proof of parent isolation.

Accepted verification finding: after setup, a transaction signed only by a non-owner successfully called sync, restored child position authority to the parent owner, and copied the enabled parent sweep preference into the child. Root added this experiment and kept live execution disabled. Owner repair and delegation are demonstrated only as explicit local owner-signed instructions. The planner never claims permanent preference or authority isolation.
