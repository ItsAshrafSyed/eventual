## Wallet-free judging walkthrough

1. Open Eventual and select **Try interactive demo**. The dedicated demo view says **Illustrative simulation**.
2. Select **Play demo**. Watch the weighted index reach entry conditions, the illustrative short open, the index fall, and the reduce-only exit complete.
3. Read **Why each action happened** for exact simulated trigger values and outcomes.
4. Reset and enable **Include add & trim**, or use **Test stale signals** to stop progression until signals are restored.
5. Select **Customize this thesis** to enter the real builder. The index can be created inline using the actual three prediction markets. Choose your own collateral and limits before wallet approval.

This public illustration uses the shared integer index and condition evaluator. It does not run a blockchain VM, create native transactions, or prove live execution. Existing drafts are preserved when you return from the demo.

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

1. Select **Try interactive demo**, expand **Run native Phoenix simulation**, then **Connect demo wallet** and **Eventual demo wallet**. The browser signs an expiring authentication challenge. The native VM funds that disposable public key with 5,000 test USDC once.
2. Select **Start native demo**. The example creates a BTC short with a three-market 50/30/20 downside index, 2,000 test USDC collateral and $300 notional in isolated simulation storage. Its entry requires index score at least 30, $40k probability at least 45% and BTC mark at most $101,000. Its exit responds when the index falls to 20 or BTC reaches $110,000. All signal values and execution are labelled as simulation.
3. Expand **Thesis summary** and review the actual conditions and limits. Sign the immutable policy. Margin, notional and maximum leverage remain separate. This off-chain signature does not grant native authority.
4. In the same Review step, prepare and sign **Register funding account**. Repeat for **Deposit USDC to funding account**, then **Create, fund & delegate pair**. Each operation must say **CONFIRMED**. The browser signs the owner-only setup; the backend stores its exact bytes before the local VM executes it.
5. Close the dialog. Select **Activate thesis**, then **Disconnect signer**. No owner signature is available to the trading worker.
6. Select **Fire Now · entry signal**. This changes only controlled simulation observations. It does not bypass conditions, policy, margin, delegation or transaction checks. Wait for **POSITION_OPEN**.
7. Open **Theses → History**. Show the index score, probability and price that caused entry, actual filled quantity and price, and the expandable native receipt. No public explorer link is shown for a local transaction.
8. Select **Fire Now · exit signal**. The index falls below the authorized exit threshold. Observe the confirmed reduce-only close and **COMPLETED**, with zero position lots. Repeating the entry signal cannot rearm that thesis.

The demonstrated BTC oracle in the pinned native fixture is $100,000. It is not a current live-market price. Prediction metadata is real; demo probabilities are controlled. Execution and fills come from the actual native programs, not fabricated receipt objects.

## Build your own thesis

Choose **Create Thesis**. Position selects any eligible Phoenix perpetual by name or symbol. Conditions combines prediction probabilities, indexes and mark prices; momentum and add/trim are advanced options. You can discover markets or create a percentage-weighted YES/NO index and return to the same draft. Limits separates USDC collateral, leverage and exposure from policy expiry, price protection and execution caps. Review saves one backend draft, shows the human-readable thesis and obtains the canonical signed policy before funding and explicit activation. Back navigation preserves unsaved fields; after a backend draft is saved, the Review step uses that stored definition.

**Explore** groups prediction outcomes by their provider event and offers contextual signal selection. Its Perpetuals tab includes all supplied market metadata. A missing price remains unknown; no value is borrowed from another asset.

## Risk and recovery checks

**Test stale data** records a newest invalid observation. Conditions become unknown. The worker cannot treat that as permission to enter. The native smoke test also proves database restart recovery, actual blockhash expiry, pending signed transaction preservation and native revocation. The four-action probe demonstrates add and trim separately without making the first journey longer.

Owner withdrawals and dual revocation use the same reviewed owner-operation flow. Reconnect the disposable signer before an owner action. Revocation immediately pauses backend execution; native authority clears only after confirmation. It does not close an open position. Queued withdrawals remain unsupported. The current native withdrawal fee can change between review and execution.

## Real-data view

Stop the demo and run `pnpm dev` with the server environment configured. The same builders use actual current Jupiter quotes and Phoenix streams. Freshness and unavailable data remain visible. With RPC and the delegate encryption key configured, mainnet owner operations can be reviewed, simulated, signed and submitted through the connected wallet. Fund the dedicated signer with SOL for network fees separately from USDC collateral, then activate the signed thesis. Every actual order requires native authority, fresh data, margin, policy and price protection. The owner will conduct the live test; implementation testing has submitted no mainnet transactions.

## Evidence

- [Browser native journey fixture](../probes/fixtures/judge-browser-demo.json)
- [Local browser follow-up, including revocation](../probes/fixtures/judge-browser-followup.json)
- [Four-action native proof](../probes/fixtures/phoenix-autonomous-vm.json)
- [Proof provenance](../probes/fixtures/phoenix-autonomous-vm-provenance.json)
- [USDC operations and fee proof](../probes/fixtures/phoenix-owner-usdc-vm.json)
- [Integration validation](integration-validation.md)
