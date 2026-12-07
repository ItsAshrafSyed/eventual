"use client";

import type { PolicyInputs } from "./builder-model";

export function PolicyFields({ values, onChange }: { values: PolicyInputs; onChange: (values: PolicyInputs) => void }) {
  const update = <Key extends keyof PolicyInputs>(key: Key, value: PolicyInputs[Key]) => onChange({ ...values, [key]: value });
  return <>
    <label>Expires at<input name="expiry" type="datetime-local" required value={values.expiry} onChange={event => update("expiry", event.target.value)} /></label>
    <div className="form-grid">
      <label>Price protection · minimum USD<input name="minimum" inputMode="decimal" required placeholder="Lower entry bound" value={values.minimum} onChange={event => update("minimum", event.target.value)} /></label>
      <label>Maximum USD<input name="maximum" inputMode="decimal" required placeholder="Upper entry bound" value={values.maximum} onChange={event => update("maximum", event.target.value)} /></label>
    </div>
    <details className="advanced-options">
      <summary>Execution limits</summary>
      <div className="form-grid">
        <label>Total exposure cap · USD<input name="total" inputMode="decimal" required value={values.total} onChange={event => update("total", event.target.value)} /></label>
        <label>Per-order cap · USD<input name="perOrder" inputMode="decimal" required value={values.perOrder} onChange={event => update("perOrder", event.target.value)} /></label>
        <label>Maximum leverage · ×<input name="leverage" inputMode="decimal" required value={values.leverage} onChange={event => update("leverage", event.target.value)} /></label>
        <label>Margin allowance · USDC<input name="margin" inputMode="decimal" required value={values.margin} onChange={event => update("margin", event.target.value)} /></label>
        <label>Slippage · %<input name="slippage" inputMode="decimal" required value={values.slippage} onChange={event => update("slippage", event.target.value)} /></label>
        <label>Minimum interval · seconds<input name="frequency" type="number" min={0} step={1} required value={values.frequency} onChange={event => update("frequency", event.target.value)} /></label>
      </div>
    </details>
    <label className="checkbox-label"><input name="exitsAfterExpiry" type="checkbox" checked={values.exitsAfterExpiry} onChange={event => update("exitsAfterExpiry", event.target.checked)} />Continue authorized reduce-only exits after expiry while delegated</label>
    <p className="fine-print">Otherwise exits stop at expiry. Revoking delegation can leave a position unmanaged.</p>
  </>;
}
