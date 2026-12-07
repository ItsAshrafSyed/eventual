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

1. Select **Connect wallet**, then **Eventual demo wallet**. The browser signs an expiring authentication challenge. The native VM funds that disposable public key with 5,000 test USDC once.
2. In **Indexes**, create a three-market index using the displayed real Bitcoin downside markets ($40k, $35k and $30k), with weights 50%, 30% and 20%. In **Theses**, create a BTC short with 2,000 test USDC collateral and $300 notional. Combine an index score at least 30, the $40k probability at least 45% and a BTC mark at most $101,000. Set an exit when that index falls to 20 or less. The local entry and exit controls supply matching controlled signals. The example endpoint remains available for scripted demonstrations, without a preset button in the UI.
3. Review and sign the immutable policy. Use $300 per-order notional, $400 total notional and price bounds $99,000–$101,000 for this controlled demonstration. Margin, notional and maximum leverage remain separate. This off-chain signature does not grant native authority.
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

Stop the demo and run `pnpm dev` with the server environment configured. The same builders use actual current Jupiter quotes and Phoenix streams. Freshness and unavailable data remain visible. With RPC and the delegate encryption key configured, mainnet owner operations can be reviewed, simulated, signed and submitted through the connected wallet. Fund the dedicated signer with SOL for network fees separately from USDC collateral, then arm the signed thesis. Every actual order requires native authority, fresh data, margin, policy and price protection. The owner will conduct the live test; implementation testing has submitted no mainnet transactions.

## Evidence

- [Browser native journey fixture](../probes/fixtures/judge-browser-demo.json)
- [Local browser follow-up, including revocation](../probes/fixtures/judge-browser-followup.json)
- [Four-action native proof](../probes/fixtures/phoenix-autonomous-vm.json)
- [Proof provenance](../probes/fixtures/phoenix-autonomous-vm-provenance.json)
- [USDC operations and fee proof](../probes/fixtures/phoenix-owner-usdc-vm.json)
- [Integration validation](integration-validation.md)
