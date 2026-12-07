"use client";

import { useEffect, useState } from "react";
import { getWallets } from "@wallet-standard/app";
import type { SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import { approveLocalDemoTransaction } from "./local-wallet";
import type { PublicOwnerOperation } from "../../server/src/owner-operations";
import type { AccountReservation } from "../../../packages/core/src/index.ts";
import { usdInput, usdMicros } from "./inputs";

const labels = {
  "initialize-funding": "Register funding account",
  "deposit-usdc": "Deposit USDC to funding account",
  "initialize-thesis": "Create, fund & delegate pair",
  "withdraw-usdc": "Withdraw USDC to owner wallet",
  "revoke": "Pause execution & review dual revocation",
};
type Kind = keyof typeof labels;
const unresolved = (operation: PublicOwnerOperation) => ["PREPARED", "SIGNED_REVIEW_ONLY", "UNCERTAIN"].includes(operation.status);
export function OwnerOperations({ thesisId, request, collateralUsdcAtoms, localNativeSimulation = false }: { thesisId: string; collateralUsdcAtoms?:string; localNativeSimulation?: boolean; request: <T>(path: string, body?: unknown) => Promise<T> }) {
  const [operations, setOperations] = useState<PublicOwnerOperation[]>([]);
  const [backendPaused, setBackendPaused] = useState(false);
  const [account, setAccount] = useState<AccountReservation | null>(null);
  const [kind, setKind] = useState<Kind>("initialize-funding");
  const [source, setSource] = useState<"funding" | "thesis-parent" | "thesis-child">("thesis-child");
  const [amount, setAmount] = useState(collateralUsdcAtoms ? usdInput(collateralUsdcAtoms) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = `/theses/${thesisId}/owner-operations`;
  useEffect(() => {
    let active = true;
    void Promise.all([request<{ account: AccountReservation | null }>(`/theses/${thesisId}/account`), request<{ operations: PublicOwnerOperation[]; backendPaused: boolean }>(path)]).then(([mapping, history]) => {
      if (active) { setAccount(mapping.account); setOperations(history.operations); setBackendPaused(history.backendPaused); }
    }).catch((failure: unknown) => { if (active) setError(failure instanceof Error ? failure.message : "Could not load owner operations."); });
    return () => { active = false; };
  }, [path, request, thesisId]);
  async function run(action: () => Promise<{ operation: PublicOwnerOperation }>) {
    setError(null); setBusy(true);
    try {
      const { operation } = await action();
      setOperations(previous => [operation, ...previous.filter(item => item.id !== operation.id)]);
      if(operation.status === "CONFIRMED") {if(operation.request.operation === "initialize-funding")setKind("deposit-usdc");if(operation.request.operation === "deposit-usdc")setKind("initialize-thesis");}
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Owner operation failed."); }
    finally {
      try { const history = await request<{ operations: PublicOwnerOperation[]; backendPaused: boolean }>(path); setOperations(history.operations); setBackendPaused(history.backendPaused); }
      catch { /* Preserve the last known state when the read fails. */ }
      setBusy(false);
    }
  }
  async function signLocal(operation: PublicOwnerOperation) {
    if (!localNativeSimulation || operation.cluster !== "solana:localnet" || !operation.signingEnabled || !operation.unsignedTransaction || !account) throw new Error("Local native signing is unavailable.");
    const wallet = getWallets().get().find(wallet => wallet.name === "Eventual local native wallet" && wallet.chains.includes("solana:localnet") && wallet.name === "Eventual local native wallet");
    if(wallet && !wallet.accounts.length){const connect=wallet.features["standard:connect"];if(connect && typeof connect === "object" && "connect" in connect && typeof connect.connect === "function")await connect.connect();}
    const owner = wallet?.accounts.find(walletAccount => walletAccount.address === account.owner);
    const feature = wallet?.features["solana:signTransaction"];
    if (!owner || !feature || typeof feature !== "object" || !("signTransaction" in feature) || typeof feature.signTransaction !== "function") throw new Error("Reconnect the disposable authenticated local wallet.");
    approveLocalDemoTransaction(operation);
    const signer = feature as SolanaSignTransactionFeature["solana:signTransaction"];
    const transaction = Uint8Array.from(atob(operation.unsignedTransaction), value => value.charCodeAt(0));
    const result = (await signer.signTransaction({ account: owner, transaction, chain: "solana:localnet" }))[0];
    if (!result) throw new Error("Local wallet returned no signed transaction.");
    await request(`${path}/${operation.id}/sign`, { signedTransaction: btoa(String.fromCharCode(...result.signedTransaction)) });
    return request<{ operation: PublicOwnerOperation }>(`${path}/${operation.id}/confirm`, {});
  }
  const requiresAmount = kind === "deposit-usdc" || kind === "initialize-thesis" || kind === "withdraw-usdc";
  const pending = operations.find(unresolved);
  return <div className="builder-body">
    {localNativeSimulation ? <div className="builder-warning"><strong>LOCAL NATIVE SIMULATION</strong><p>Test USDC. Transactions execute only in the local Phoenix VM.</p></div> : <div className="builder-warning"><strong>MAINNET ACTIVATION BLOCKED</strong><p>Review and simulation only. Mainnet signing is disabled.</p></div>}
    {backendPaused && <div className="builder-warning" role="status"><strong>BACKEND EXECUTION PAUSED</strong><p>Native revocation is pending until confirmed. Open positions may be unmanaged.</p></div>}
    {error && <div className="error-banner" role="alert">{error}</div>}
    {account ? <>
      <details><summary>Account identities & native permissions</summary><dl className="policy-scope">
        <div><dt>Owner funding account</dt><dd>{account.fundingAccount}</dd></div>
        <div><dt>Thesis parent</dt><dd>{account.parentAccount}</dd></div>
        <div><dt>Thesis child</dt><dd>{account.account}</dd></div>
        <div><dt>Separate backend delegate</dt><dd>{account.delegatePublicKey}</dd></div>
      </dl>
      <p className="fine-print">USDC only. Phoenix records quote collateral via its internal receipt mint. Native delegation includes both accounts, parent capacity of 32 positions, and broader collateral transfer powers. Eventual only permits delegated order signing. Dual revocation pauses backend execution immediately; native authorities are not cleared until confirmed.</p></details>
      <form onSubmit={event => { event.preventDefault(); void run(async () => request(path, requiresAmount ? { operation: kind, amountUsdcAtoms: usdMicros(amount), ...(kind === "withdraw-usdc" ? { source } : {}) } : { operation: kind })); }}>
        <label>Owner action<select name="owner-action" value={kind} disabled={busy} onChange={event => { const value = event.target.value; if (Object.keys(labels).includes(value)) setKind(value as Kind); }}>
          {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        {kind === "withdraw-usdc" && <label>Withdraw from<select name="withdraw-source" value={source} onChange={event => { const value = event.target.value; if (value === "funding" || value === "thesis-parent" || value === "thesis-child") setSource(value); }}><option value="thesis-child">Thesis child</option><option value="thesis-parent">Thesis parent</option><option value="funding">Owner funding account</option></select></label>}
        {requiresAmount && <label>{kind === "withdraw-usdc" ? "Amount to receive · USDC" : "Amount · USDC"}<input name="usdc-amount" inputMode="decimal" required value={amount} placeholder="0.00" onChange={event => setAmount(event.target.value)} /></label>}
        <button className="primary-button" disabled={busy || Boolean(pending && kind !== "revoke")}>{busy ? "Checking finalized state…" : "Prepare & simulate"}</button>
      </form>
      {pending && <p className="fine-print">Pending outcome. Additional actions remain locked.</p>}
    </> : <p>Review and sign the off-chain execution policy to reserve an account pair first.</p>}
    {operations.map(operation => <details className="owner-record" key={operation.id} open={unresolved(operation)}>
      <summary>{labels[operation.request.operation]} · {operation.cluster === "solana:localnet" && operation.status === "SIGNED_REVIEW_ONLY" ? "SIGNED · AWAITING RECEIPT" : operation.status.replaceAll("_", " ")}</summary>
      <dl className="policy-scope">
        {"amountUsdcAtoms" in operation.request && <div><dt>Amount</dt><dd>{usdInput(operation.request.amountUsdcAtoms)} USDC</dd></div>}
        {operation.request.operation === "withdraw-usdc" && <div><dt>Withdrawal source</dt><dd>{operation.request.source}</dd></div>}
        {operation.withdrawalQuote && <><div><dt>Net owner-wallet credit</dt><dd>{usdInput(operation.withdrawalQuote.netUsdcAtoms)} USDC</dd></div><div><dt>Reviewed native withdrawal fee</dt><dd>{usdInput(operation.withdrawalQuote.feeUsdcAtoms)} USDC</dd></div><div><dt>Gross collateral debit</dt><dd>{usdInput(operation.withdrawalQuote.grossCollateralAtoms)} USDC</dd></div></>}
        <div><dt>Network</dt><dd>{operation.cluster === "solana:localnet" ? "Local native simulator · fixture USDC" : "Solana mainnet · no submission"}</dd></div>
        <div><dt>Estimated transaction fee</dt><dd>{operation.feeLamports} lamports (excludes account rent)</dd></div>
        <div><dt>Wallet USDC before</dt><dd>{usdInput(operation.before.usdcAtoms)} USDC</dd></div>
        <div><dt>Funding collateral before</dt><dd>{operation.before.funding === null ? "Not registered" : usdInput(operation.before.funding) + " quote collateral"}</dd></div>
        <div><dt>Finalized account slot</dt><dd>{operation.before.slot}</dd></div>
        {operation.transactionId && <div><dt>Transaction ID</dt><dd>{operation.transactionId}</dd></div>}
      </dl>
      {localNativeSimulation && operation.cluster === "solana:localnet" && operation.signingEnabled && operation.status === "PREPARED" && <button className="primary-button" disabled={busy} onClick={() => void run(() => signLocal(operation))}>Sign & execute locally</button>}
      {unresolved(operation) && <button className="secondary-button" disabled={busy} onClick={() => void run(() => request(`${path}/${operation.id}/confirm`, {}))}>Check finalized outcome</button>}
    </details>)}
  </div>;
}
