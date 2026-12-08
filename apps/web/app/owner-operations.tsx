"use client";

import { useCallback, useEffect, useState } from "react";
import { getWallets } from "@wallet-standard/app";
import type { SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import { approveLocalDemoTransaction, demoWalletName } from "./local-wallet";
import type { OwnerBalances, PublicOwnerOperation } from "../../server/src/owner-operations";
import type { AccountReservation } from "../../../packages/core/src/index.ts";
import { thresholdInput, usdInput, usdMicros } from "./inputs";

const labels = {
  "initialize-funding": "Create funding account",
  "deposit-usdc": "Deposit USDC",
  "initialize-thesis": "Fund & enable trading",
  "withdraw-usdc": "Withdraw USDC",
  "fund-delegate": "Fund network fees",
  "revoke": "Revoke trading access",
};
type Kind = keyof typeof labels;
type WithdrawalSource = "funding" | "thesis-parent" | "thesis-child";
type BalanceState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; balances: OwnerBalances };
const reviewLabels = {
  "initialize-funding": "Review account setup",
  "deposit-usdc": "Review deposit",
  "initialize-thesis": "Review trading access",
  "withdraw-usdc": "Review withdrawal",
  "fund-delegate": "Review fee funding",
  "revoke": "Review revocation",
} satisfies Record<Kind, string>;
const unresolved = (operation: PublicOwnerOperation) => ["PREPARED", "SIGNED_REVIEW_ONLY", "UNCERTAIN"].includes(operation.status);
const statusLabels = {
  PREPARED: "Awaiting wallet approval",
  SIGNED_REVIEW_ONLY: "Signed · awaiting confirmation",
  UNCERTAIN: "Confirmation pending",
  CONFIRMED: "Confirmed",
  FAILED: "Failed",
  EXPIRED: "Expired · no confirmed transfer",
} satisfies Record<PublicOwnerOperation["status"], string>;
export function ownerActivity<T extends Pick<PublicOwnerOperation, "status">>(operations: readonly T[]) {
  return { current: operations.filter(operation => operation.status !== "EXPIRED") };
}
export function canFundOwnerAccount(account: Pick<AccountReservation, "pdaIndex">, localNativeSimulation: boolean) {
  return account.pdaIndex === 0 || localNativeSimulation;
}
export function hasOpenEntry(thesis: { entryFilled?: boolean; actualPositionLots?: string }) {
  return thesis.entryFilled === true && BigInt(thesis.actualPositionLots ?? "0") !== 0n;
}
export function legacyOwnerActionAllowed(operation: Kind, legacyRiskReduction: boolean) {
  return operation === "withdraw-usdc" || operation === "revoke" || operation === "fund-delegate" && legacyRiskReduction;
}
export function OwnerExecutionStatus({ backendPaused, operations }: { backendPaused: boolean; operations: readonly Pick<PublicOwnerOperation, "request" | "status">[] }) {
  if (!backendPaused) return null;
  const revoked = operations.find(operation => operation.request.operation === "revoke")?.status === "CONFIRMED";
  return <div className="builder-warning" role="status"><strong>BACKEND EXECUTION PAUSED</strong><p>{revoked ? "Trading access revoked. Withdrawals remain owner-controlled." : "Native revocation is pending until confirmed. Open positions may be unmanaged."}</p></div>;
}
export function OwnerAccountScope({ account }: { account: AccountReservation }) {
  return <details className="owner-access-details"><summary>Accounts & permissions</summary><dl className="policy-scope">
    <div><dt>Owner funding account</dt><dd>{account.fundingAccount}</dd></div>
    {account.pdaIndex !== 0 && <div><dt>Thesis parent</dt><dd>{account.parentAccount}</dd></div>}
    <div><dt>Isolated trading account</dt><dd>{account.account}</dd></div>
    <div><dt>Separate backend delegate</dt><dd>{account.delegatePublicKey}</dd></div>
  </dl><p className="fine-print">{account.pdaIndex === 0
    ? "Delegation applies only to this isolated trading account. Your funding account and withdrawals remain owner-controlled. Native permissions allow moving its collateral to your other Phoenix accounts. Eventual enforces the narrower trading policy. Revocation pauses execution immediately and clears this account’s delegate only after confirmation."
    : "USDC only. Native delegation includes both accounts, parent capacity of 32 positions, and broader collateral transfer powers. Eventual only permits delegated order signing. Dual revocation pauses backend execution immediately; native authorities are not cleared until confirmed."}</p></details>;
}
export function OwnerBalanceSummary({ state, source, now, refresh }: { state: BalanceState; source: WithdrawalSource; now: number; refresh: () => void }) {
  const balances = state.kind === "ready" ? state.balances : null;
  const stale = balances !== null && (now - balances.receivedAt >= 20_000 || now < balances.receivedAt);
  const collateral = balances ? source === "funding" ? balances.funding : source === "thesis-parent" ? balances.parent : balances.child : null;
  const flat = balances && (source === "funding" ? balances.fundingFlat : balances.pairFlat);
  const estimate = !balances || stale || collateral === null || !flat ? null : BigInt(collateral) > BigInt(balances.withdrawalFeeAtoms) ? (BigInt(collateral) - BigInt(balances.withdrawalFeeAtoms)).toString() : "0";
  return <section className="owner-balances" aria-label="USDC balances" aria-busy={state.kind === "loading"}>
    <div className="owner-balance-heading"><span>{state.kind === "loading" ? "Loading balances…" : state.kind === "error" ? "Balances unavailable" : stale ? "Balances need refresh" : "Current balances"}</span><button type="button" className="text-button" aria-label="Refresh balances" disabled={state.kind === "loading"} onClick={refresh}>{state.kind === "loading" ? <span className="owner-spinner" aria-hidden="true" /> : "Refresh"}</button></div>
    {balances ? <><dl>
      <div><dt>Account collateral</dt><dd>{collateral === null ? "Not created" : `${thresholdInput(collateral, 6)} USDC`}</dd></div>
      <div><dt>Wallet balance</dt><dd>{usdInput(balances.walletUsdcAtoms)} USDC</dd></div>
      <div><dt>Protocol fee</dt><dd>{usdInput(balances.withdrawalFeeAtoms)} USDC</dd></div>
      <div><dt>After fee · estimate</dt><dd>{stale ? "Refresh to calculate" : collateral === null ? "Not available" : !flat ? "Review required" : `${usdInput(estimate ?? "0")} USDC`}</dd></div>
    </dl><p className="fine-print">{stale ? "These balances may have changed. " : ""}Final withdrawal eligibility and liquidity are checked at review.</p></> : <p className="fine-print" role="status">{state.kind === "error" ? "Refresh to check your account. No balance is assumed." : "Reading your account and wallet from Phoenix."}</p>}
  </section>;
}
export function watchOwnerConfirmation<T extends Pick<PublicOwnerOperation, "status">>({ check, onResult, onFinish }: { check: (signal: AbortSignal) => Promise<T>; onResult: (operation: T) => void; onFinish: (result: "settled" | "pending") => void }) {
  const controller = new AbortController();
  let next: ReturnType<typeof setTimeout> | undefined;
  const stop = () => { controller.abort(); clearTimeout(next); clearTimeout(deadline); };
  const finish = (result: "settled" | "pending") => { stop(); onFinish(result); };
  const deadline = setTimeout(() => finish("pending"), 30_000);
  async function tick() {
    try {
      const operation = await check(controller.signal);
      if (controller.signal.aborted) return;
      onResult(operation);
      if (operation.status !== "SIGNED_REVIEW_ONLY" && operation.status !== "UNCERTAIN") { finish("settled"); return; }
    } catch { /* A failed status read never changes the transaction or permits another send. */ }
    if (!controller.signal.aborted) next = setTimeout(() => void tick(), 2_000);
  }
  void tick();
  return stop;
}
export function OwnerOperations({ thesisId, request, collateralUsdcAtoms, localNativeSimulation = false, legacyRiskReduction = false }: { thesisId: string; collateralUsdcAtoms?:string; localNativeSimulation?: boolean; legacyRiskReduction?: boolean; request: <T>(path: string, body?: unknown, signal?: AbortSignal) => Promise<T> }) {
  const [operations, setOperations] = useState<PublicOwnerOperation[]>([]);
  const [backendPaused, setBackendPaused] = useState(false);
  const [account, setAccount] = useState<AccountReservation | null>(null);
  const [kind, setKind] = useState<Kind>("initialize-funding");
  const [source, setSource] = useState<WithdrawalSource>("thesis-child");
  const [balanceState, setBalanceState] = useState<BalanceState>({ kind: "loading" });
  const [balanceRevision, setBalanceRevision] = useState(0);
  const [balanceNow, setBalanceNow] = useState(Date.now);
  const [amount, setAmount] = useState(collateralUsdcAtoms ? usdInput(collateralUsdcAtoms) : "");
  const [feeSol, setFeeSol] = useState("0.001");
  const [phase, setPhase] = useState<"idle" | "preparing" | "wallet" | "confirming">("idle");
  const [pollState, setPollState] = useState<"idle" | "checking" | "pending">("idle");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const path = `/theses/${thesisId}/owner-operations`;
  const busy = phase !== "idle";
  const pending = operations.find(unresolved);
  const legacyLive = account !== null && !canFundOwnerAccount(account, localNativeSimulation);
  const fundingBlocked = legacyLive && !legacyOwnerActionAllowed(kind, legacyRiskReduction);
  const watchId = pending && (pending.status === "SIGNED_REVIEW_ONLY" || pending.status === "UNCERTAIN") ? pending.id : null;
  const phaseLabel = phase === "preparing" ? "Preparing transaction…" : phase === "wallet" ? "Waiting for wallet approval…" : "Checking confirmation…";
  const applyOperation = useCallback((operation: PublicOwnerOperation) => {
    setOperations(previous => [operation, ...previous.filter(item => item.id !== operation.id)]);
    if(operation.status === "CONFIRMED") {setBalanceState({ kind: "loading" });setBalanceRevision(previous => previous + 1);if(operation.request.operation === "initialize-funding")setKind("deposit-usdc");if(operation.request.operation === "deposit-usdc")setKind("initialize-thesis");if(operation.request.operation === "initialize-thesis" && !localNativeSimulation)setKind("fund-delegate");}
  }, [localNativeSimulation]);
  useEffect(() => {
    const controller = new AbortController();
    setBalanceState({ kind: "loading" });
    void request<{ balances: OwnerBalances }>(`/theses/${thesisId}/owner-balances`, undefined, controller.signal).then(({ balances }) => {
      if (!controller.signal.aborted) { setBalanceNow(Date.now()); setBalanceState({ kind: "ready", balances }); }
    }).catch(() => { if (!controller.signal.aborted) setBalanceState({ kind: "error" }); });
    return () => controller.abort();
  }, [request, thesisId, balanceRevision]);
  useEffect(() => {
    if (balanceState.kind !== "ready") return;
    const expiry = setTimeout(() => setBalanceNow(Date.now()), Math.max(0, balanceState.balances.receivedAt + 20_000 - Date.now()));
    return () => clearTimeout(expiry);
  }, [balanceState]);
  useEffect(() => {
    if (pending) return;
    if (legacyLive) setKind(previous => legacyOwnerActionAllowed(previous, legacyRiskReduction) ? previous : "withdraw-usdc");
    else if (balanceState.kind === "ready" && balanceState.balances.funding !== null) setKind(previous => previous === "initialize-funding" ? "deposit-usdc" : previous);
  }, [balanceState, legacyLive, legacyRiskReduction, pending]);
  useEffect(() => {
    let active = true;
    void Promise.all([request<{ account: AccountReservation | null }>(`/theses/${thesisId}/account`), request<{ operations: PublicOwnerOperation[]; backendPaused: boolean }>(path)]).then(([mapping, history]) => {
      if (active) { setAccount(mapping.account); setOperations(history.operations); setBackendPaused(history.backendPaused); }
    }).catch((failure: unknown) => { if (active) setError(failure instanceof Error ? failure.message : "Could not load owner operations."); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [path, request, thesisId]);
  useEffect(() => {
    if (!pending) return;
    setKind(pending.request.operation);
    if ("amountUsdcAtoms" in pending.request) setAmount(usdInput(pending.request.amountUsdcAtoms));
    if (pending.request.operation === "withdraw-usdc") setSource(pending.request.source);
    if (pending.request.operation === "fund-delegate") setFeeSol(formatSol(pending.request.amountLamports));
  }, [pending?.id]);
  useEffect(() => {
    if (!watchId) { setPollState("idle"); return; }
    setPollState("checking");
    return watchOwnerConfirmation({
      check: async signal => (await request<{ operation: PublicOwnerOperation }>(`${path}/${watchId}/confirm`, {}, signal)).operation,
      onResult: applyOperation,
      onFinish: result => setPollState(result === "pending" ? "pending" : "idle"),
    });
  }, [watchId, path, request, applyOperation]);
  async function run(action: () => Promise<{ operation: PublicOwnerOperation }>, start: "preparing" | "wallet" | "confirming" = "confirming") {
    setError(null); setPhase(start);
    try {
      const { operation } = await action();
      applyOperation(operation);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Owner operation failed."); }
    finally {
      try { const history = await request<{ operations: PublicOwnerOperation[]; backendPaused: boolean }>(path); setOperations(history.operations); setBackendPaused(history.backendPaused); }
      catch { /* Preserve the last known state when the read fails. */ }
      setPhase("idle");
    }
  }
  async function signOwner(operation: PublicOwnerOperation) {
    if (legacyLive && !legacyOwnerActionAllowed(operation.request.operation, legacyRiskReduction)) throw new Error("Create a new thesis to use the supported Phoenix account layout.");
    if (!operation.signingEnabled || !operation.unsignedTransaction || !account || (operation.cluster === "solana:localnet") !== localNativeSimulation) throw new Error("Wallet signing is unavailable for this network.");
    const wallet = getWallets().get().find(wallet => wallet.chains.includes(operation.cluster) && (localNativeSimulation ? wallet.name === demoWalletName : wallet.name !== demoWalletName && wallet.accounts.some(item => item.address === account.owner)));
    if(wallet && !wallet.accounts.length){const connect=wallet.features["standard:connect"];if(connect && typeof connect === "object" && "connect" in connect && typeof connect.connect === "function")await connect.connect();}
    const owner = wallet?.accounts.find(walletAccount => walletAccount.address === account.owner);
    const feature = wallet?.features["solana:signTransaction"];
    if (!owner || !feature || typeof feature !== "object" || !("signTransaction" in feature) || typeof feature.signTransaction !== "function") throw new Error("Reconnect the authenticated owner wallet.");
    if (localNativeSimulation) approveLocalDemoTransaction(operation);
    const signer = feature as SolanaSignTransactionFeature["solana:signTransaction"];
    if (!owner.chains.includes(operation.cluster) || !owner.features.includes("solana:signTransaction") || !signer.supportedTransactionVersions.includes(0)) throw new Error("This wallet account does not support the required network and transaction version.");
    const transaction = Uint8Array.from(atob(operation.unsignedTransaction), value => value.charCodeAt(0));
    const result = (await signer.signTransaction({ account: owner, transaction, chain: operation.cluster }))[0];
    if (!result) throw new Error("Wallet returned no signed transaction.");
    setPhase("confirming");
    await request(`${path}/${operation.id}/sign`, { signedTransaction: btoa(String.fromCharCode(...result.signedTransaction)) });
    return request<{ operation: PublicOwnerOperation }>(`${path}/${operation.id}/confirm`, {});
  }
  const requiresAmount = kind === "deposit-usdc" || kind === "initialize-thesis" || kind === "withdraw-usdc";
  const activity = ownerActivity(operations);
  function operationRecord(operation: PublicOwnerOperation) {
    const checking = operation.id === watchId && pollState === "checking";
    return <details className="owner-record" key={operation.id} open={unresolved(operation)} data-status={operation.status}>
      <summary><span>{labels[operation.request.operation]}</span><span className="owner-status">{checking ? "Checking confirmation" : statusLabels[operation.status]}</span></summary>
      {operation.status === "PREPARED" && <p className="fine-print">Approve promptly in your wallet. Transactions expire if left unsigned.</p>}
      <div className="owner-transfer-summary">
        {"amountUsdcAtoms" in operation.request && <strong>{usdInput(operation.request.amountUsdcAtoms)} USDC</strong>}
        {"amountLamports" in operation.request && <strong>{formatSol(operation.request.amountLamports)} SOL</strong>}
        {operation.request.operation === "withdraw-usdc" && <span>From {operation.request.source === "funding" ? "owner funding account" : operation.request.source === "thesis-parent" ? "thesis parent" : "thesis account"}</span>}
        <span>Estimated network fee {formatSol(operation.feeLamports)} SOL · account rent extra</span>
        {operation.withdrawalQuote && <span>Protocol fee {usdInput(operation.withdrawalQuote.feeUsdcAtoms)} USDC · total debit {usdInput(operation.withdrawalQuote.grossCollateralAtoms)} USDC</span>}
      </div>
      {checking && <p className="owner-processing" role="status"><span className="owner-spinner" aria-hidden="true" />Checking confirmation…</p>}
      {operation.id === watchId && pollState === "pending" && <p className="fine-print" role="status">Confirmation is still pending. Do not send this transaction again. Check its status below.</p>}
      {unresolved(operation) && <div className="button-row owner-record-actions">
        {operation.signingEnabled && operation.status === "PREPARED" && <button className="primary-button" disabled={busy || legacyLive && !legacyOwnerActionAllowed(operation.request.operation, legacyRiskReduction)} onClick={() => void run(() => signOwner(operation), "wallet")}>{localNativeSimulation ? "Sign & run simulation" : "Approve in wallet"}</button>}
        <button className="secondary-button" disabled={busy || pollState === "checking"} onClick={() => void run(() => request(`${path}/${operation.id}/confirm`, {}))}>Check status</button>
      </div>}
      <details className="owner-transaction-details"><summary>Transaction details</summary><dl className="policy-scope">
        {"amountUsdcAtoms" in operation.request && <div><dt>Amount</dt><dd>{usdInput(operation.request.amountUsdcAtoms)} USDC</dd></div>}
        {operation.request.operation === "withdraw-usdc" && <div><dt>Withdrawal source</dt><dd>{operation.request.source}</dd></div>}
        {operation.withdrawalQuote && <><div><dt>Net owner-wallet credit</dt><dd>{usdInput(operation.withdrawalQuote.netUsdcAtoms)} USDC</dd></div><div><dt>Reviewed native withdrawal fee</dt><dd>{usdInput(operation.withdrawalQuote.feeUsdcAtoms)} USDC</dd></div><div><dt>Gross collateral debit</dt><dd>{usdInput(operation.withdrawalQuote.grossCollateralAtoms)} USDC</dd></div></>}
        <div><dt>Network</dt><dd>{operation.cluster === "solana:localnet" ? "Native simulator · test USDC" : "Solana mainnet"}</dd></div>
        <div><dt>Estimated transaction fee</dt><dd>{formatSol(operation.feeLamports)} SOL · excludes account rent</dd></div>
        <div><dt>Wallet USDC before</dt><dd>{usdInput(operation.before.usdcAtoms)} USDC</dd></div>
        <div><dt>Funding collateral before</dt><dd>{operation.before.funding === null ? "Not registered" : usdInput(operation.before.funding) + " USDC collateral"}</dd></div>
        <div><dt>Finalized account slot</dt><dd>{operation.before.slot}</dd></div>
        {"amountLamports" in operation.request && <div><dt>Network fee funding</dt><dd>{formatSol(operation.request.amountLamports)} SOL</dd></div>}
        {operation.transactionId && <div><dt>Transaction</dt><dd>{operation.cluster === "solana:mainnet" ? <a href={`https://solscan.io/tx/${operation.transactionId}`} target="_blank" rel="noreferrer">View transaction ↗</a> : operation.transactionId}</dd></div>}
      </dl></details>
    </details>;
  }
  return <div className="builder-body owner-setup">
    {localNativeSimulation ? <div className="builder-warning"><strong>NATIVE SIMULATION</strong><p>Test USDC. Transactions run only in an isolated Phoenix VM.</p></div> : <p className="fine-print">Solana mainnet · wallet approval required for each funding or authority change.</p>}
    <OwnerExecutionStatus backendPaused={backendPaused} operations={operations} />
    {error && <div className="error-banner" role="alert">{error}</div>}
    {busy && <p className="owner-processing" role="status"><span className="owner-spinner" aria-hidden="true" />{phaseLabel}</p>}
    {account ? <>
      {legacyLive && <p className="fine-print amber-text">Create a new thesis for new collateral and activation. Recovery actions and transaction history remain available here.</p>}
      {!pending && <nav className="owner-steps" aria-label="Funding steps">
        <button type="button" aria-current={kind === "deposit-usdc" ? "step" : undefined} disabled={busy || legacyLive} onClick={() => setKind("deposit-usdc")}><span>1</span>Deposit USDC</button>
        <button type="button" aria-current={kind === "initialize-thesis" ? "step" : undefined} disabled={busy || legacyLive} onClick={() => setKind("initialize-thesis")}><span>2</span>Enable trading</button>
        <button type="button" aria-current={kind === "fund-delegate" ? "step" : undefined} disabled={busy || legacyLive && !legacyRiskReduction} onClick={() => setKind("fund-delegate")}><span>3</span>Fund fees</button>
      </nav>}
      <OwnerAccountScope account={account} />
      {(!pending || kind === "revoke") && <form className="owner-action-form" onSubmit={event => { event.preventDefault(); if (fundingBlocked) return; void run(async () => request(path, requiresAmount ? { operation: kind, amountUsdcAtoms: usdMicros(amount), ...(kind === "withdraw-usdc" ? { source } : {}) } : kind === "fund-delegate" ? { operation: kind, amountLamports: solLamports(feeSol) } : { operation: kind }), "preparing"); }}>
        <div className="owner-action-heading"><h3>{labels[kind]}</h3>
          {kind === "initialize-funding" && <p>Needed once. Already have a Phoenix funding account? Start with Deposit USDC.</p>}
          {kind === "deposit-usdc" && <p>USDC stays in your owner-controlled funding account until assigned to a thesis.</p>}
          {kind === "initialize-thesis" && <p>Assign USDC to this thesis and approve revocable trading access.</p>}
          {kind === "fund-delegate" && <p>SOL pays order transaction fees. It is separate from your USDC collateral.</p>}
          {kind === "withdraw-usdc" && <p>Withdraw to your connected owner wallet. Review the protocol fee before signing.</p>}
          {kind === "revoke" && <p>Pauses execution immediately. Native access is revoked only after confirmation.</p>}
        </div>
        {kind === "withdraw-usdc" && <label>Withdraw from<select name="withdraw-source" value={source} onChange={event => { const value = event.target.value; if (value === "funding" || value === "thesis-parent" || value === "thesis-child") setSource(value); }}><option value="thesis-child">Isolated trading account</option>{account.pdaIndex !== 0 && <option value="thesis-parent">Thesis parent</option>}<option value="funding">Owner funding account</option></select></label>}
        {kind === "withdraw-usdc" && <OwnerBalanceSummary state={balanceState} source={source} now={balanceNow} refresh={() => setBalanceRevision(previous => previous + 1)} />}
        {requiresAmount && <label>{kind === "withdraw-usdc" ? "Amount to receive · USDC" : "Amount · USDC"}<input name="usdc-amount" inputMode="decimal" required value={amount} placeholder="0.00" onChange={event => setAmount(event.target.value)} /></label>}
        {kind === "fund-delegate" && <label>Network fees · SOL<input name="delegate-sol" inputMode="decimal" required value={feeSol} onChange={event => setFeeSol(event.target.value)} /></label>}
        <button className="primary-button" disabled={busy || fundingBlocked || Boolean(pending && kind !== "revoke")}>{busy ? <><span className="owner-spinner" aria-hidden="true" />{phaseLabel}</> : reviewLabels[kind]}</button>
      </form>}
      {pending && <p className="fine-print" role="status">{pending.status === "PREPARED" ? "Your transaction is ready below. Review it in your wallet before it expires." : "Resolve the current transaction before preparing another. Do not send it again."}</p>}
      <details className="owner-tools" open={Boolean(pending) || kind === "initialize-funding" || kind === "withdraw-usdc" || kind === "revoke"}><summary>Account controls</summary><div className="button-row">
        {!pending && <button type="button" className="secondary-button" disabled={busy || legacyLive} onClick={() => setKind("initialize-funding")}>Create funding account</button>}
        {!pending && <button type="button" className="secondary-button" disabled={busy} onClick={() => setKind("withdraw-usdc")}>Withdraw USDC</button>}
        <button type="button" className="secondary-button" disabled={busy} onClick={() => setKind("revoke")}>Revoke access</button>
      </div></details>
    </> : loading ? <p className="owner-processing" role="status"><span className="owner-spinner" aria-hidden="true" />Loading account…</p> : !error && <p>Review and sign the off-chain execution policy to reserve a trading account first.</p>}
    {activity.current.filter(unresolved).map(operationRecord)}
    {activity.current.some(operation => !unresolved(operation)) && <details className="owner-past-activity"><summary>Previous transactions</summary>{activity.current.filter(operation => !unresolved(operation)).map(operationRecord)}</details>}
    {operations.some(operation => operation.status === "CONFIRMED" && operation.request.operation === (localNativeSimulation ? "initialize-thesis" : "fund-delegate")) && <p className="fine-print">When setup is confirmed, close this panel to activate your thesis.</p>}
  </div>;
}

function solLamports(value: string) {
  if (!/^\d+(\.\d{1,9})?$/.test(value)) throw new Error("SOL needs at most nine decimal places.");
  const [whole = "0", fraction = ""] = value.split(".");
  return (BigInt(whole) * 1_000_000_000n + BigInt(fraction.padEnd(9, "0"))).toString();
}

function formatSol(lamports: string) {
  const value = BigInt(lamports);
  const fraction = (value % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return `${value / 1_000_000_000n}${fraction ? `.${fraction}` : ""}`;
}
