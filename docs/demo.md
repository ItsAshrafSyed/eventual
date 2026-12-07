# Judge walkthrough

## The problem

An asset price is the result of many possible futures. Traders often want exposure only when their view of those futures is supported by prediction markets. Eventual turns that view into explicit conditions and an authorized execution policy.

## Start

```sh
pnpm demo:prepare
pnpm demo
```

Open http://localhost:3000. Stop any other Eventual process using ports 3000 or 8787 first. The page must show **LOCAL SIMULATION**. No user funds or mainnet signer are needed. Do not reload the tab during the walkthrough; its disposable owner key stays in browser memory.

## Show one thesis

1. Select **Connect to start**, then **Eventual demo wallet**. The browser signs a domain-bound, expiring authentication challenge. The native VM funds that disposable public key with 5,000 test USDC once.
2. Select **Use example thesis**. Eventual creates a versioned index with real Jupiter market identities for Bitcoin touching $40k, $35k and $30k in 2026. Weights are 50%, 30% and 20%. The thesis shorts BTC when its index score is at least 30, the $40k probability is at least 45%, and the native Phoenix price is below the displayed limit.
3. Review the suggested policy limits. The example assigns 2,000 test USDC of margin to a $300 entry. Margin, notional and maximum leverage remain separate. Review the canonical policy, then select **Sign immutable policy**. This signature does not grant native authority.
4. In **USDC & owner setup**, prepare and sign **Register funding account**. Repeat for **Deposit USDC to funding account**, then **Create, fund & delegate pair**. Each operation must say **CONFIRMED**. The browser signs the owner-only setup; the backend stores its exact bytes before the local VM executes it.
5. Close the dialog. Select **Arm simulation**, then **Disconnect signer**. No owner signature is available to the trading worker.
6. Select **Fire Now · entry signal**. This changes only controlled simulation observations. It does not bypass conditions, policy, margin, delegation or transaction checks. Wait for **POSITION_OPEN**.
7. Open **Activity**. Show the index score, probability and price that caused entry, actual filled quantity and price, and the native receipt. No public explorer link is shown for a local transaction.
8. Select **Fire Now · exit signal**. The index falls below the authorized exit threshold. Observe the confirmed reduce-only close and **COMPLETED**, with zero position lots. Repeating the entry signal cannot rearm that thesis.

The demonstrated BTC oracle in the pinned native fixture is $100,000. It is not a current live-market price. Prediction metadata is real; demo probabilities are controlled. Execution and fills come from the actual native programs, not fabricated receipt objects.

## Risk and recovery checks

**Test stale data** records a newest invalid observation. Conditions become unknown. The worker cannot treat that as permission to enter. The native smoke test also proves database restart recovery, actual blockhash expiry, pending signed transaction preservation and native revocation. The four-action probe demonstrates add and trim separately without making the first journey longer.

Owner withdrawals and dual revocation use the same reviewed owner-operation flow. Reconnect the disposable signer before an owner action. Revocation immediately pauses backend execution; native authority clears only after confirmation. It does not close an open position. Queued withdrawals remain unsupported. The current native withdrawal fee can change between review and execution.

## Real-data view

Stop the demo and run `pnpm dev` with the server environment configured. The same builders use actual current Jupiter quotes and Phoenix streams. Freshness and unavailable data remain visible. Mainnet account operations can be prepared and simulated, but signing, arming and submission remain disabled. Real-money testing requires separately verified authority restrictions and explicit wallet, amount and scope approval.

## Evidence

- [Browser native journey fixture](../probes/fixtures/judge-browser-demo.json)
- [Local browser follow-up, including revocation](../probes/fixtures/judge-browser-followup.json)
- [Four-action native proof](../probes/fixtures/phoenix-autonomous-vm.json)
- [Proof provenance](../probes/fixtures/phoenix-autonomous-vm-provenance.json)
- [USDC operations and fee proof](../probes/fixtures/phoenix-owner-usdc-vm.json)
- [Integration validation](integration-validation.md)
