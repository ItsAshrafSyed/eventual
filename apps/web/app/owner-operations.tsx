"use client";

import { useEffect, useState } from "react";
import { getWallets } from "@wallet-standard/app";
import type { SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import { approveLocalDemoTransaction, demoWalletName } from "./local-wallet";
import type { PublicOwnerOperation } from "../../server/src/owner-operations";
import type { AccountReservation } from "../../../packages/core/src/index.ts";
import { usdInput, usdMicros } from "./inputs";

const labels = {
  "initialize-funding": "Create funding account",
  "deposit-usdc": "Deposit USDC",
  "initialize-thesis": "Fund & enable trading",
  "withdraw-usdc": "Withdraw USDC",
  "fund-delegate": "Fund network fees",
  "revoke": "Revoke trading access",
};
type Kind = keyof typeof labels;
const unresolved = (operation: PublicOwnerOperation) => ["PREPARED", "SIGNED_REVIEW_ONLY", "UNCERTAIN"].includes(operation.status);
const statusLabels = {
  PREPARED: "Awaiting wallet approval",
  SIGNED_REVIEW_ONLY: "Signed · awaiting confirmation",
  UNCERTAIN: "Checking outcome",
  CONFIRMED: "Confirmed",
  FAILED: "Failed",
  EXPIRED: "Expired · no confirmed transfer",
} satisfies Record<PublicOwnerOperation["status"], string>;
export function ownerActivity<T extends Pick<PublicOwnerOperation, "status">>(operations: readonly T[]) {
  return { current: operations.filter(operation => operation.status !== "EXPIRED"), expired: operations.filter(operation => operation.status === "EXPIRED") };
}
export function OwnerOperations({ thesisId, request, collateralUsdcAtoms, localNativeSimulation = false }: { thesisId: string; collateralUsdcAtoms?:string; localNativeSimulation?: boolean; request: <T>(path: string, body?: unknown) => Promise<T> }) {
  const [operations, setOperations] = useState<PublicOwnerOperation[]>([]);
  const [backendPaused, setBackendPaused] = useState(false);
  const [account, setAccount] = useState<AccountReservation | null>(null);
  const [kind, setKind] = useState<Kind>("initialize-funding");
  const [source, setSource] = useState<"funding" | "thesis-parent" | "thesis-child">("thesis-child");
  const [amount, setAmount] = useState(collateralUsdcAtoms ? usdInput(collateralUsdcAtoms) : "");
  const [feeSol, setFeeSol] = useState("0.001");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const path = `/theses/${thesisId}/owner-operations`;
  useEffect(() => {
    let active = true;
    void Promise.all([request<{ account: AccountReservation | null }>(`/theses/${thesisId}/account`), request<{ operations: PublicOwnerOperation[]; backendPaused: boolean }>(path)]).then(([mapping, history]) => {
      if (active) { setAccount(mapping.account); setOperations(history.operations); setBackendPaused(history.backendPaused); }
    }).catch((failure: unknown) => { if (active) setError(failure instanceof Error ? failure.message : "Could not load owner operations."); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [path, request, thesisId]);
  async function run(action: () => Promise<{ operation: PublicOwnerOperation }>) {
    setError(null); setBusy(true);
    try {
      const { operation } = await action();
      setOperations(previous => [operation, ...previous.filter(item => item.id !== operation.id)]);
      if(operation.status === "CONFIRMED") {if(operation.request.operation === "initialize-funding")setKind("deposit-usdc");if(operation.request.operation === "deposit-usdc")setKind("initialize-thesis");if(operation.request.operation === "initialize-thesis" && !localNativeSimulation)setKind("fund-delegate");}
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Owner operation failed."); }
    finally {
      try { const history = await request<{ operations: PublicOwnerOperation[]; backendPaused: boolean }>(path); setOperations(history.operations); setBackendPaused(history.backendPaused); }
      catch { /* Preserve the last known state when the read fails. */ }
      setBusy(false);
    }
  }
  async function signOwner(operation: PublicOwnerOperation) {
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
    await request(`${path}/${operation.id}/sign`, { signedTransaction: btoa(String.fromCharCode(...result.signedTransaction)) });
    return request<{ operation: PublicOwnerOperation }>(`${path}/${operation.id}/confirm`, {});
  }
  const requiresAmount = kind === "deposit-usdc" || kind === "initialize-thesis" || kind === "withdraw-usdc";
  const pending = operations.find(unresolved);
  const activity = ownerActivity(operations);
  function operationRecord(operation: PublicOwnerOperation) {
    return <details className="owner-record" key={operation.id} open={unresolved(operation)} data-status={operation.status}>
      <summary><span>{labels[operation.request.operation]}</span><span className="owner-status">{statusLabels[operation.status]}</span></summary>
      {operation.status === "PREPARED" && <p className="fine-print">Approve promptly in your wallet. Transactions expire if left unsigned.</p>}
      {operation.status === "EXPIRED" && <p className="fine-print">This attempt has expired. Prepare a fresh transaction before requesting another signature.</p>}
      <div className="owner-transfer-summary">
        {"amountUsdcAtoms" in operation.request && <strong>{usdInput(operation.request.amountUsdcAtoms)} USDC</strong>}
        {"amountLamports" in operation.request && <strong>{formatSol(operation.request.amountLamports)} SOL</strong>}
        <span>Estimated network fee {formatSol(operation.feeLamports)} SOL · account rent extra</span>
        {operation.withdrawalQuote && <span>Protocol fee {usdInput(operation.withdrawalQuote.feeUsdcAtoms)} USDC · total debit {usdInput(operation.withdrawalQuote.grossCollateralAtoms)} USDC</span>}
      </div>
      {unresolved(operation) && <div className="button-row owner-record-actions">
        {operation.signingEnabled && operation.status === "PREPARED" && <button className="primary-button" disabled={busy} onClick={() => void run(() => signOwner(operation))}>{localNativeSimulation ? "Sign & run simulation" : "Review in wallet"}</button>}
        <button className="secondary-button" disabled={busy} onClick={() => void run(() => request(`${path}/${operation.id}/confirm`, {}))}>Check confirmation</button>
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
    {backendPaused && <div className="builder-warning" role="status"><strong>BACKEND EXECUTION PAUSED</strong><p>Native revocation is pending until confirmed. Open positions may be unmanaged.</p></div>}
    {error && <div className="error-banner" role="alert">{error}</div>}
    {account ? <>
      <nav className="owner-steps" aria-label="Funding steps">
        <button type="button" aria-current={kind === "deposit-usdc" ? "step" : undefined} disabled={busy} onClick={() => setKind("deposit-usdc")}><span>1</span>Deposit USDC</button>
        <button type="button" aria-current={kind === "initialize-thesis" ? "step" : undefined} disabled={busy} onClick={() => setKind("initialize-thesis")}><span>2</span>Enable trading</button>
        <button type="button" aria-current={kind === "fund-delegate" ? "step" : undefined} disabled={busy} onClick={() => setKind("fund-delegate")}><span>3</span>Fund fees</button>
      </nav>
      <details className="owner-access-details"><summary>Accounts & permissions</summary><dl className="policy-scope">
        <div><dt>Owner funding account</dt><dd>{account.fundingAccount}</dd></div>
        <div><dt>Thesis parent</dt><dd>{account.parentAccount}</dd></div>
        <div><dt>Thesis child</dt><dd>{account.account}</dd></div>
        <div><dt>Separate backend delegate</dt><dd>{account.delegatePublicKey}</dd></div>
      </dl>
      <p className="fine-print">USDC only. Phoenix records quote collateral via its internal receipt mint. Native delegation includes both accounts, parent capacity of 32 positions, and broader collateral transfer powers. Eventual only permits delegated order signing. Dual revocation pauses backend execution immediately; native authorities are not cleared until confirmed.</p></details>
      <form className="owner-action-form" onSubmit={event => { event.preventDefault(); void run(async () => request(path, requiresAmount ? { operation: kind, amountUsdcAtoms: usdMicros(amount), ...(kind === "withdraw-usdc" ? { source } : {}) } : kind === "fund-delegate" ? { operation: kind, amountLamports: solLamports(feeSol) } : { operation: kind })); }}>
        <div className="owner-action-heading"><h3>{labels[kind]}</h3>
          {kind === "initialize-funding" && <p>Needed once. Already have a Phoenix funding account? Start with Deposit USDC.</p>}
          {kind === "deposit-usdc" && <p>USDC stays in your owner-controlled funding account until assigned to a thesis.</p>}
          {kind === "initialize-thesis" && <p>Assign USDC to this thesis and approve revocable trading access.</p>}
          {kind === "fund-delegate" && <p>SOL pays order transaction fees. It is separate from your USDC collateral.</p>}
          {kind === "withdraw-usdc" && <p>Withdraw to your connected owner wallet. Review the protocol fee before signing.</p>}
          {kind === "revoke" && <p>Pauses execution immediately. Native access is revoked only after confirmation.</p>}
        </div>
        {kind === "withdraw-usdc" && <label>Withdraw from<select name="withdraw-source" value={source} onChange={event => { const value = event.target.value; if (value === "funding" || value === "thesis-parent" || value === "thesis-child") setSource(value); }}><option value="thesis-child">Thesis child</option><option value="thesis-parent">Thesis parent</option><option value="funding">Owner funding account</option></select></label>}
        {requiresAmount && <label>{kind === "withdraw-usdc" ? "Amount to receive · USDC" : "Amount · USDC"}<input name="usdc-amount" inputMode="decimal" required value={amount} placeholder="0.00" onChange={event => setAmount(event.target.value)} /></label>}
        {kind === "fund-delegate" && <label>Network fees · SOL<input name="delegate-sol" inputMode="decimal" required value={feeSol} onChange={event => setFeeSol(event.target.value)} /></label>}
        <button className="primary-button" disabled={busy || Boolean(pending && kind !== "revoke")}>{busy ? "Checking confirmation…" : "Preview transaction"}</button>
      </form>
      {pending && <p className="fine-print" role="status">{pending.status === "PREPARED" ? "Your transaction is ready below. Review it in your wallet before it expires." : "Resolve the current transaction before preparing another. Do not send it again."}</p>}
      <details className="owner-tools" open={kind === "initialize-funding" || kind === "withdraw-usdc" || kind === "revoke"}><summary>Account controls</summary><div className="button-row">
        <button type="button" className="secondary-button" disabled={busy} onClick={() => setKind("initialize-funding")}>Create funding account</button>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => setKind("withdraw-usdc")}>Withdraw USDC</button>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => setKind("revoke")}>Revoke access</button>
      </div></details>
    </> : loading ? <p role="status">Loading account…</p> : !error && <p>Review and sign the off-chain execution policy to reserve an account pair first.</p>}
    {activity.current.map(operationRecord)}
    {activity.expired.length > 0 && <details className="owner-past-activity"><summary>Expired attempts · {activity.expired.length}</summary>{activity.expired.map(operationRecord)}</details>}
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
