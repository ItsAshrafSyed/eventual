"use client";

import { useEffect, useState } from "react";
import type { PhoenixAccountSnapshot } from "../../server/src/phoenix-account";
import type { projectPhoenixTraderState } from "../../server/src/phoenix-trader-state";
import { freshnessMs } from "../../../packages/core/src/index";
import { thresholdInput } from "./inputs";

type Inspection = PhoenixAccountSnapshot & {
  traderState: ReturnType<typeof projectPhoenixTraderState> | null;
};
export function AccountInspection({ authenticated, configured, inspect }: {
  authenticated: boolean;
  configured: boolean;
  inspect: (input: { account: string; delegate?: string }) => Promise<Inspection>;
}) {
  const [account, setAccount] = useState("");
  const [delegate, setDelegate] = useState("");
  const [result, setResult] = useState<Inspection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!result) return;
    const timer = setInterval(() => setNow(Date.now()), 2000);
    return () => clearInterval(timer);
  }, [result]);
  const snapshot = result?.snapshot;
  const accounts = snapshot ? [snapshot.child, ...(snapshot.parent ? [snapshot.parent] : [])] : [];
  const configurationFresh = result && now >= result.receivedAt && now - result.receivedAt <= freshnessMs.phoenix;
  const labels: Record<keyof Inspection['checks'], string> = {
    identity: "Owner & PDA",
    dedicatedConfiguration: "Thesis child layout",
    collateralSweepDisabled: "Sweep restriction flag",
    delegateSwapDisabled: "Swap restriction flag",
    preferencesKnown: "Known preferences",
    delegateMatches: "Expected delegate",
    parentConfiguration: result?.pdaIndex === 0 ? "Funding account configuration" : "Parent configuration",
    parentDelegateMatches: result?.pdaIndex === 0 ? "Funding account owner control" : "Parent delegate",
  };
  return (
    <section className="account-inspection workspace-section">
      <div className="section-heading">
        <h2>Account checks</h2>

      </div>
      <form onSubmit={async event => {
        event.preventDefault(); setBusy(true); setError(null); setResult(null);
        try { const checked = await inspect({ account: account.trim(), ...(delegate.trim() ? { delegate: delegate.trim() } : {}) }); setNow(Date.now()); setResult(checked); }
        catch (error) { setError(error instanceof Error ? error.message : "Account check failed."); }
        finally { setBusy(false); }
      }}>
        <div className="form-grid">
          <label>Account address<input name="account-address" value={account} disabled={busy} maxLength={44} spellCheck={false} autoComplete="off" onChange={event => { setAccount(event.target.value); setResult(null); }} required /></label>
          <label>Expected delegate · optional<input name="expected-delegate" value={delegate} disabled={busy} maxLength={44} spellCheck={false} autoComplete="off" onChange={event => { setDelegate(event.target.value); setResult(null); }} /></label>
        </div>
        <div className="inspection-actions">
          <p className="fine-print">{!authenticated ? "Authenticate your wallet to inspect an account you own." : !configured ? "Account verification is not configured." : "Finalized positions and collateral. Read only."}</p>
          <button className="secondary-button" disabled={!authenticated || !configured || !account.trim() || busy}>{busy ? "Checking…" : "Inspect account"}</button>
        </div>
      </form>
      {error && <p role="alert" className="error-banner">{error}</p>}
      {result && <div aria-live="polite">
        <div className="inspection-checks">{Object.entries(result.checks).map(([key, value]) => <div key={key}><span>{labels[key as keyof Inspection['checks']]}</span><strong className={configurationFresh && value === true ? "lime-text" : "amber-text"}>{!configurationFresh ? "Stale · refresh" : value === null ? "Not checked" : value ? "Verified" : "Blocked"}</strong></div>)}</div>
        {result.parentAccount && <details className="delegation-scope"><summary>{result.pdaIndex === 0 ? "Delegation scope · isolated account" : "Required setup scope · two accounts"}</summary><dl><dt>{result.pdaIndex === 0 ? "Owner-controlled funding account" : "Parent"}</dt><dd>{result.parentAccount}</dd><dt>Isolated trading account</dt><dd>{result.account}</dd></dl><p className="fine-print">{result.pdaIndex === 0 ? "Only this isolated account is delegated. Revocation clears its delegate without changing the owner-controlled funding account." : "When delegated, the signer can also trade the 32-position parent. Revocation must clear both accounts."}</p></details>}
        <p className="fine-print">Finalized slot {result.slot} · {new Date(result.receivedAt).toLocaleTimeString()}</p>
        {snapshot && <div className="trader-snapshot">
          <div className="section-heading"><h3>Account state</h3><span className="outline-badge">{configurationFresh ? "FINALIZED" : "STALE · REFRESH"}</span></div>
          {accounts.map((native, index) => <div key={native.account} className="native-account-state">
            <div className="section-heading"><h4>{index === 0 ? "Trading account" : result.pdaIndex === 0 ? "Funding account" : "Parent account"}</h4></div>
            <div className="inspection-checks">
              <div><span>Quote collateral</span><strong>${thresholdInput(native.quoteCollateralLots, 6)}</strong></div>
              <div><span>Initial margin</span><strong>{native.nativeMargin.kind === "available" ? `$${thresholdInput(native.nativeMargin.totals.initialMarginQuoteLots, 6)}` : "Unavailable"}</strong></div>
              <div><span>Effective collateral</span><strong>{native.nativeMargin.kind === "available" ? `$${thresholdInput(native.nativeMargin.totals.effectiveCollateralQuoteLots, 6)}` : "Unavailable"}</strong></div>
            </div>
            {native.positions.length ? <div className="table-scroll"><table><caption className="sr-only">Finalized {index === 0 ? "trading account" : "parent"} positions in native Phoenix lots</caption><thead><tr><th>Market</th><th>Signed base lots</th></tr></thead><tbody>{native.positions.map(position => <tr key={position.assetId}><td>{position.symbol}</td><td>{position.baseLots}</td></tr>)}</tbody></table></div> : <p className="fine-print">No perp positions.</p>}
            {(native.spotCollaterals.length > 0 || native.lockedDeposit) && <p className="fine-print amber-text">Additional collateral or locks present. Margin verification required.</p>}
            {native.nativeMargin.kind === "available" && <p className="fine-print">Margin view · finalized slot {native.nativeMargin.slot} · {now >= native.nativeMargin.receivedAt && now - native.nativeMargin.receivedAt <= freshnessMs.phoenix ? "Fresh" : "Stale · refresh"}</p>}
          </div>)}
          <p className="fine-print">One finalized snapshot{snapshot.parent ? " for both accounts" : ""}. Refresh to update. Quote collateral is not available trading margin.</p>
        </div>}
      </div>}
    </section>
  );
}
