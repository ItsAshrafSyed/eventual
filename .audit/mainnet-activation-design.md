# Mainnet activation

Reuse the native execution port, worker, signed policies and owner-operation journal. A separate mainnet service would duplicate security and reconciliation; it is rejected.

The port adds an explicit mainnet scope. RPC identity and the pinned native program artifacts are checked before submission. A configured master key enables the worker; authenticated immutable policy approval, native delegation and fresh verified account evidence remain required before arming or trading.

Owner transactions follow prepare/simulate, wallet sign, exact-message validation, durable storage, transactional submission claim and finalized reconciliation. An uncertain operation is never resubmitted. Simulation controls remain confined to the isolated local port. Delegate SOL funding is a separate owner-reviewed transfer and never collateral.

- [x] Trace affected subsystem and design boundary.
- [x] Blocking first steps: preserve signed documents and native validation.
- [x] Independent workstreams: n/a, one coupled execution contract.
- [x] Shared mutable state: worker account locks and SQLite transactional claims.
- [x] Smallest safe decomposition: one writer in an isolated checkout.
- [x] Implement transport, owner funding/submission, UI and callers.
- [x] Run focused and full checks plus native demo.
- [x] Independent review passed. Parent owns final visual QA, commit and push.

No blockchain transactions, live funding, arming, hosting changes or deployments are authorized to this implementation worker.

The final preflight and durable journal claim run synchronously in the transport callback after asynchronous program verification and immediately before RPC send. Both native simulation adapters implement the same callback. This preserves one validation path and prevents a pause or stale observation during verification from being submitted. Independent review identified this verification window and the earlier final-slot upper-bound bug; both have regression tests.
