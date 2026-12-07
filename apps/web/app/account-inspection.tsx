"use client";

import { useEffect, useState } from "react";
import type { inspectPhoenixAccount } from "../../server/src/phoenix-account";
import type { projectPhoenixTraderState } from "../../server/src/phoenix-trader-state";
import { freshnessMs } from "../../../packages/core/src/index";

type Inspection = Awaited<ReturnType<typeof inspectPhoenixAccount>> & {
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
  const state = result?.traderState;
  const fresh = state && now >= state.receivedAt && now - state.receivedAt <= freshnessMs.phoenix;
  const configurationFresh = result && now >= result.receivedAt && now - result.receivedAt <= freshnessMs.phoenix;
  const labels: Record<keyof Inspection['checks'], string> = {
    identity: "Owner & PDA",
    dedicatedConfiguration: "Thesis child layout",
    collateralSweepDisabled: "Sweep restriction flag",
    delegateSwapDisabled: "Swap restriction flag",
    preferencesKnown: "Known preferences",
    delegateMatches: "Expected delegate",
    parentConfiguration: "Parent configuration",
    parentDelegateMatches: "Parent delegate",
  };
  return (
    <section className="account-inspection workspace-section">
      <div className="section-heading">
        <h2>Account checks</h2>
        <span className="outline-badge">READ ONLY</span>
      </div>
      <form onSubmit={async event => {
        event.preventDefault(); setBusy(true); setError(null); setResult(null);
        try { const checked = await inspect({ account: account.trim(), ...(delegate.trim() ? { delegate: delegate.trim() } : {}) }); setNow(Date.now()); setResult(checked); }
        catch (error) { setError(error instanceof Error ? error.message : "Account check failed."); }
        finally { setBusy(false); }
      }}>
        <div className="form-grid">
          <label>Account address<input value={account} disabled={busy} maxLength={44} spellCheck={false} autoComplete="off" onChange={event => { setAccount(event.target.value); setResult(null); }} required /></label>
          <label>Expected delegate · optional<input value={delegate} disabled={busy} maxLength={44} spellCheck={false} autoComplete="off" onChange={event => { setDelegate(event.target.value); setResult(null); }} /></label>
        </div>
        <div className="inspection-actions">
          <p className="fine-print">{!authenticated ? "Authenticate your wallet to inspect an account you own." : !configured ? "Add HELIUS_API_KEY to the server environment." : "Configuration and provider snapshot. Read only."}</p>
          <button className="secondary-button" disabled={!authenticated || !configured || !account.trim() || busy}>{busy ? "Checking…" : "Inspect account"}</button>
        </div>
      </form>
      {error && <p role="alert" className="error-banner">{error}</p>}
      {result && <div aria-live="polite">
        <div className="inspection-checks">{Object.entries(result.checks).map(([key, value]) => <div key={key}><span>{labels[key as keyof Inspection['checks']]}</span><strong className={configurationFresh && value === true ? "lime-text" : "amber-text"}>{!configurationFresh ? "Stale · refresh" : value === null ? "Not checked" : value ? "Verified" : "Blocked"}</strong></div>)}</div>
        {result.parentAccount && <details className="delegation-scope"><summary>Required setup scope · two accounts</summary><dl><dt>Parent</dt><dd>{result.parentAccount}</dd><dt>Child</dt><dd>{result.account}</dd></dl><p className="fine-print">The delegate can also trade the 32-position parent. Setup grants both accounts; revocation must clear both.</p></details>}
        <p className="fine-print">Finalized slot {result.slot} · {new Date(result.receivedAt).toLocaleTimeString()} local receipt · Execution disabled</p>
        {state ? <div className="trader-snapshot">
          <div className="section-heading"><h3>Requested account snapshot</h3><span className="outline-badge">{fresh ? "SNAPSHOT" : "STALE · REFRESH"}</span></div>
          <div className="inspection-checks">
            <div><span>Effective collateral</span><strong>{state.margin ? `$${state.margin.effectiveCollateral.ui}` : "Unavailable"}</strong></div>
            <div><span>Initial margin</span><strong>{state.margin ? `$${state.margin.initialMargin.ui}` : "Unavailable"}</strong></div>
          </div>
          {state.positions === null ? <p className="fine-print">Position coverage unavailable.</p> : state.positions.length ? <div className="table-scroll"><table><caption className="sr-only">Provider snapshot positions in native Phoenix lots</caption><thead><tr><th>Market</th><th>Base lots</th><th>Entry ticks</th></tr></thead><tbody>{state.positions.map(position => <tr key={position.symbol}><td>{position.symbol}</td><td>{position.basePositionLots}</td><td>{position.entryPriceTicks}</td></tr>)}</tbody></table></div> : <p className="fine-print">No positions in this snapshot.</p>}
          <p className="fine-print">Phoenix reported slot {state.slot} · {new Date(state.receivedAt).toLocaleTimeString()} local receipt. Requested account only; other accounts are excluded. Finality unverified. Refresh to update.</p>
        </div> : <p className="fine-print">Position and margin snapshot unavailable.</p>}
      </div>}
    </section>
  );
}
