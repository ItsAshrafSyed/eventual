# Execution continuation design

The next unit is verified when actual Rise 0.12.1 instruction decoders show nonzero side-rounded price limits, conservative lot quantities, sole delegate authority, and reduce-only exits; compiled-message tampering fails; SQLite preserves exact signed transactions across reopen and refuses replacement of uncertain attempts.

Option A adds callbacks for building, signing, submitting and retrying directly to the 2-second worker. This couples unresolved integration assumptions to live data and could accidentally enable execution.

Option B keeps two internal modules. phoenix-orders.ts owns decimal-safe sizing, the SDK IOC instruction and compiled-transaction validation. attempts.ts owns durable attempts and evidence-based terminal outcomes. Neither module owns a scheduler or submitter. The existing API remains execution-disabled. Choose B so this step has runnable checks without enabling unverified integrations.

Data crosses these boundaries as parsed integer strings and actual SDK ResolvedPlaceOrderContext. Address brands are not verification of live account identity. Final transaction validation compares the actual compiled accounts, roles, bytes, fee payer and blockhash with the approved instruction. No address lookup tables or extra instructions are accepted by this initial implementation.

Attempt persistence binds thesis, policy version, rule, account and signed transaction. Rule claim and attempt insert occur in one SQLite transaction. Submitted and uncertain outcomes keep their identity. Confirmed fills remain reconciling until account state is read at or after the transaction's slot. Partial entry fills are not chased. Partial exits require attention until bounded continuation is implemented.

Accepted deviation after independent review: the implementation accepts internally supplied finalized success or failure receipts, but never infers absence or expiry. A signed transaction binds its blockhash, not the RPC expiry height. There is no trusted RPC adapter yet. Missing statuses and expired uncertain attempts therefore remain unresolved. This narrower rule avoids releasing an attempt from unverifiable expiry metadata.

Remaining gates are account identity/delegation/preferences verification, collateral-swap behavior, fill ingestion, margin/fee verification, owner setup UI, browser QA and explicit real-money authorization. This unit cannot arm or send a transaction.
