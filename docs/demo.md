# Demo walkthrough

Start the application with the [setup commands](../README.md). Open http://localhost:3000. The walkthrough uses public market reads and inactive drafts. It never creates a live Phoenix account or submits an order.

1. Open **Overview**. Inspect the execution lock, live source indicators, saved-thesis count, and prediction table. Unknown position values stay blank because account reconciliation is unavailable.
2. Open **Markets**. Inspect SOL, BTC, and ETH marks from Phoenix. Select an asset or a prediction row to load its recorded observations. A chart appears after at least two valid observations. Gaps remain disconnected. Expand the observation table to inspect exact values and receipt times. Provider time remains unavailable when the source does not supply it.
3. Search Jupiter for a topic. Search and event-detail requests share the global rate budget, so a request can wait behind position-priority subscriptions. Closed, invalid, or stale quotes cannot make conditions true.
4. Select **Connect wallet**. Use a Wallet Standard Solana wallet to sign the domain-bound login challenge. No transaction is requested. Without a compatible wallet, the dialog explains the missing capability.
5. Open **Index lab**, then **Create index**. Choose two to four distinct fresh markets. Use positive integer weights totaling 10,000 bps and optional inversion. Save an immutable version. **Edit as a new version** preserves the previous version and any thesis references. An invalid constituent suspends the entire expectation score.
6. Select **Create thesis**. Choose a Phoenix market, direction, collateral, leverage, and independent entry/exit groups. Each group supports one AND/OR and at most three conditions. Inspect live true/false/unknown condition status. Momentum requires actual historical coverage. Save the inactive draft.
7. Open **Theses**. Inspect both entry and reduce-only exit rules, their sources and windows, collateral, and notional. Select **Review policy** to specify an account public key, bounds, expiry, frequency, and exit-after-expiry behavior. Review the full canonical message before signing. This records an off-chain policy and does not grant native delegation or enable trading.
8. Open **Activity** for actual draft, authentication, index, and policy audit events. No synthetic fills, balances, transaction links, or trading performance are presented.
9. Open **Integration status**. Compare live read-only metadata against local-only capability results and unresolved execution gates. The condition sandbox evaluates an ephemeral synthetic probability without changing live storage.
10. Sign out. The web session ends. The app explicitly states that signing out does not revoke any on-chain authority.

Account initialization, funding, native delegation, arming, autonomous entry/exit, live positions, live revocation, and live execution history are unavailable in this build. Their integration gate is documented in [integration-validation.md](integration-validation.md).
