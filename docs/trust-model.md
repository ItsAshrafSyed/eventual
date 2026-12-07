# Trust model

Eventual policies are enforced by the backend. They are not cryptographically enforced by Phoenix, and the system is not trustless. A delegate credential can permit actions beyond the immutable signed policy.

## Native authority

The local capability suite demonstrated that a delegate can transfer quote collateral in either direction between the thesis parent and child even when collateral sweep is disabled. Both funded accounts rejected delegate-only quote withdrawals, including controls with the same destination and amount as successful owner withdrawals. Permissionless sweeps become possible when the owner enables them. Parent synchronization copies the parent's authority and preferences into the child. The paired setup therefore configures matching values on both accounts. Collateral swaps remain unverified.

A dedicated child account limits the tested position's collateral source. It is not a blanket proof of custody isolation, liquidation isolation, cross-market isolation, or restricted delegate capabilities. See the [exact evidence](integration-validation.md).

## Owner authorization

Authentication uses a domain-bound, expiring, single-use Ed25519 message. An authenticated session can save drafts and immutable index versions. Authentication does not grant trading authority.

Policy authorization binds a versioned canonical document containing the owner, account, thesis, policy, nonce, and expiry. Version2 also binds the parent, funding account, namespace, and delegate. The signed message shows its SHA-256 hash and full canonical document. Policy edits require a draft or paused thesis and a fresh signature. Historical version1 documents remain readable but cannot authorize a live attempt. Policy approval does not initialize, fund, or delegate an account.

The policy explicitly chooses whether already-authorized reduce-only exits may continue after expiry. If false, expiry stops exits too. Entry notional and frequency limits do not block authorized risk reduction. These rules are validated in pure domain tests; no live executor runs them.

Revocation must stop delegated execution and warn that an open position can remain unmanaged. The local suite proves owner rotation rejects a subsequent delegated order. The application does not offer an on-chain revocation button because live account mappings and delegation have not been verified. Signing out ends the web session and does not revoke Phoenix authority.

## Credentials and storage

Delegate encryption uses AES-256-GCM with owner, thesis, and account as authenticated associated data. A 32-byte master key stays outside SQLite. Ciphertext integrity and context mismatch are tested. A compromised API process that can read the master key can use delegates, so server hardening and credential protection remain part of the trust model.

Account reservation derives the parent and child from the authenticated owner and an unused namespace. A finalized presence check must find both absent. SQLite records the reservation and encrypted delegate atomically. A repeat request returns the same mapping after verifying the encrypted delegate. An off-chain reservation cannot prevent an owner or another application from initializing those addresses later. Native setup and execution must revalidate them. Existing incomplete mappings fail closed rather than replacing a key.

The API stores session hashes instead of plaintext tokens. Session cookies are HttpOnly and SameSite Strict, with Secure enabled for HTTPS. Public API access is limited to market observations, metadata, and status. Index histories and wallet records are owner-scoped. Avoid exposing API ports or database files to the public internet.

Simulation has a separate database mode identity and the live collector refuses simulation storage. The browser sandbox has no persistence or transaction route. Probe fixtures are historical evidence, including local VM fills, and are never imported as live data.

## Current safety boundary

The live application cannot arm or submit an order. An environment variable cannot unlock it. Before an executor is introduced, validate live identity/delegation/preferences, lot conversions, price bounds, current position and margin, required signers, signed-byte persistence, finality, and account-specific fills. Resolve uncertain transactions before any replacement. Authorization for a wallet, amounts, and test scope must be explicit; an environment flag alone is insufficient.

## Account inspection limits

Authenticated account checks bind a finalized RPC trader header to the session owner and derived PDA. Account preferences and delegation are observations at a recorded slot, not permanent approval. The UI marks checks stale after ten seconds.

The native snapshot reads global configuration, every registered global-index and active-buffer arena, the perp map, and the parent and child in one finalized bank. Hot traders use the global index and active buffer; cold traders use their account state. Mismatched membership, malformed data and oversized atomic requests fail closed. Current quote-only margin is calculated only for genuinely flat accounts without other risk state. Nonflat margin remains unverified in the application.

The official Hawkeye native margin program passed a nonflat local VM probe and a public flat-account RPC simulation. It is not connected to the production account endpoint or executor. Its simulation slot is separate from the position snapshot. A successful read-only margin view is not an order affordability check or an execution receipt.

A separate Phoenix HTTP snapshot can report positions and margin. Its slot is provider-reported, its finality is unverified, and missing fields remain unavailable. It never updates thesis positions, account mappings, or reconciliation receipts. These reads cannot unlock live execution.

The tracked account probes accept only the fixed public SDK fixture identity. They cannot accidentally publish another owner's financial snapshot into fixtures.

## Shared-parent sync and the paired safeguard

The owner-plan VM experiment demonstrates permissionless parent-to-child sync after setup. With the tested parent, an unrelated-wallet transaction reset the child delegate to the owner and enabled the child's sweep preference. The child still had one-position capacity. A later owner instruction was required to restore its intended delegate and restriction flag.

An immediate setup check cannot prove permanent delegation or preference isolation. Execution must stop and reconcile when these fields change. Eventual cannot silently regrant authority. Revocation leaves positions open until an authorized signer reduces them. These observations are local to the pinned program binaries, not a live Eventual setup result.

The current setup uses a fresh parent/child namespace with matching delegate and restriction flags. Its retained VM test shows unrelated canonical sync preserves the configuration, foreign parents and sibling substitution are rejected, and clearing both authorities prevents regrant after revocation. Legacy shared-parent accounts are not considered verified by the current inspector.

Delegating the dedicated parent grants additional native authority, including trading its 32-position cross account. Owner consent and immutable policy scope must identify both accounts. Phoenix enforces native authority; Eventual enforces the narrower policy in its backend. The native snapshot covers both mapped accounts. It does not establish exclusive namespace reservation or monitor other subaccounts created outside Eventual.
