"use client";

import { useState } from "react";
import { ZodError } from "zod";
import { usdMicros, usdInput, leverageBps } from "./inputs";
import { getWallets } from "@wallet-standard/app";
import type { SolanaSignMessageFeature } from "@solana/wallet-standard-features";
import { policySchema } from "../../../packages/core/src/index.ts";
import type {
  AccountReservation,
  Authorization,
  ThesisDefinition,
} from "../../../packages/core/src/index.ts";

type Review = {
  document: Authorization;
  reviewId: string;
  hash: string;
  message: string;
  reviewExpiresAt: number;
  warning: string;
  account: AccountReservation;
};
function micros(value: FormDataEntryValue | null): string {
  if (typeof value !== "string" || !/^\d+(\.\d{1,6})?$/.test(value))
    throw new Error("USD amounts need at most six decimal places.");
  const [whole = "0", fraction = ""] = value.split(".");
  return usdMicros(`${whole}.${fraction || "0"}`);
}
export function PolicyReview({
  thesis,
  owner,
  request,
  onSaved,
  markPriceUsdMicros,
}: {
  thesis: { id: string; definition: ThesisDefinition };
  owner: string;
  request: <T>(path: string, body?: unknown) => Promise<T>;
  onSaved: () => void;
  markPriceUsdMicros?:string;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  async function prepare(form: HTMLFormElement) {
    setError(null);
    setBusy(true);
    try {
      const data = new FormData(form);
      const policy = policySchema.parse({
        market: thesis.definition.market,
        direction: thesis.definition.direction,
        totalNotionalUsdMicros: micros(data.get("total")),
        perOrderNotionalUsdMicros: micros(data.get("perOrder")),
        maxLeverageBps: leverageBps(String(data.get("leverage"))),
        marginUsdMicros: micros(data.get("margin")),
        slippageBps: Number(data.get("slippage")),
        minEntryPriceUsdMicros: micros(data.get("minimum")),
        maxEntryPriceUsdMicros: micros(data.get("maximum")),
        expiresAt: new Date(String(data.get("expiry"))).getTime(),
        minTradeIntervalMs: Number(data.get("frequency")) * 1000,
        exitsAfterExpiry: data.get("exitsAfterExpiry") === "on",
      });
      setReview(
        await request<Review>(`/theses/${thesis.id}/policy-review`, {
          policy,
        }),
      );
    } catch (failure) {
      setError(
        failure instanceof ZodError
          ? failure.issues.map((issue) => issue.message).join(". ")
          : failure instanceof Error
            ? failure.message
            : "Policy review failed.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function sign() {
    if (!review) return;
    setError(null);
    setBusy(true);
    try {
      if (review.reviewExpiresAt <= Date.now())
        throw new Error("This review expired. Prepare a fresh review.");
      const wallet = getWallets()
        .get()
        .find(
          (wallet) =>
            wallet.accounts.some((account) => account.address === owner) &&
            "solana:signMessage" in wallet.features,
        );
      const account = wallet?.accounts.find(
        (account) => account.address === owner,
      );
      const feature = wallet?.features["solana:signMessage"];
      if (
        !account ||
        !feature ||
        typeof feature !== "object" ||
        !("signMessage" in feature) ||
        typeof feature.signMessage !== "function"
      )
        throw new Error(
          "Reconnect the authenticated owner wallet before signing.",
        );
      const signer = feature as SolanaSignMessageFeature["solana:signMessage"];
      const result = await signer.signMessage({
        account,
        message: new TextEncoder().encode(review.message),
      });
      const signature = result[0]?.signature;
      if (!signature) throw new Error("Wallet returned no signature.");
      await request(`/theses/${thesis.id}/policy-authorize`, {
        reviewId: review.reviewId,
        signature: btoa(String.fromCharCode(...signature)),
      });
      setSaved(true);
      onSaved();
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Authorization failed.",
      );
    } finally {
      setBusy(false);
    }
  }
  if (saved)
    return (
      <div className="builder-body">
        <h3>Off-chain policy recorded</h3>
        <p>
          Account pair reserved. On-chain setup is still required. Live execution
          remains disabled.
        </p>
      </div>
    );
  return (
    <div className="policy-review">
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      {review && (
        <div className="builder-body">
          <span className="outline-badge amber-text">
            RESERVED · SETUP REQUIRED
          </span>
          <dl className="policy-scope policy-summary">
            <div><dt>Market</dt><dd>{review.document.policy.direction.toUpperCase()} {review.document.policy.market}</dd></div>
            <div><dt>Total / order cap</dt><dd>${usdInput(review.document.policy.totalNotionalUsdMicros)} / ${usdInput(review.document.policy.perOrderNotionalUsdMicros)}</dd></div>
            <div><dt>Margin / max leverage</dt><dd>${usdInput(review.document.policy.marginUsdMicros)} / {review.document.policy.maxLeverageBps/10000}×</dd></div>
            <div><dt>Entry bounds</dt><dd>${usdInput(review.document.policy.minEntryPriceUsdMicros)}–${usdInput(review.document.policy.maxEntryPriceUsdMicros)}</dd></div>
            <div><dt>Slippage / interval</dt><dd>{review.document.policy.slippageBps} bps / {review.document.policy.minTradeIntervalMs/1000}s</dd></div>
            <div><dt>Expires</dt><dd>{new Date(review.document.expiresAt).toLocaleString()}</dd></div>
            <div><dt>Exits after expiry</dt><dd>{review.document.policy.exitsAfterExpiry?'Continue while delegated':'Stop'}</dd></div>
          </dl>
          <details><summary>Account pair & delegate</summary><dl className="policy-scope">
            <div>
              <dt>Trading child</dt>
              <dd>{review.account.account}</dd>
            </div>
            <div>
              <dt>Parent · 32-position capacity</dt>
              <dd>{review.account.parentAccount}</dd>
            </div>
            <div>
              <dt>Delegate</dt>
              <dd>{review.account.delegatePublicKey}</dd>
            </div>
          </dl>
          </details><p className="fine-print">Off-chain approval. Native setup follows separately.</p>
          <p className="fine-print">
            Native delegation permits parent trading and collateral transfers between your accounts. Eventual enforces the narrower policy.
          </p>
          <div className="policy-hash">
            <span>Canonical SHA-256</span>
            <code>{review.hash}</code>
          </div>
          <details><summary>Full signed policy</summary><pre
            className="policy-document"
            tabIndex={0}
            aria-label="Full signed policy"
          >
            {review.message}
          </pre></details>
          <div className="button-row">
            <button
              className="primary-button"
              disabled={busy}
              onClick={() => void sign()}
            >
              {busy ? "Waiting for wallet…" : "Sign immutable policy"}
            </button>
            <button
              className="text-button"
              disabled={busy}
              onClick={() => setReview(null)}
            >
              Edit policy
            </button>
          </div>
        </div>
      )}
        <form
          hidden={review !== null}
          onSubmit={(event) => {
            event.preventDefault();
            void prepare(event.currentTarget);
          }}
        >
          <div className="builder-body">
            <p>
              Set execution limits for <strong>{thesis.definition.name}</strong>.
            </p>
            <div className="form-grid">
              <label>
                Total notional cap · USD
                <input
                  name="total"
                  inputMode="decimal"
                  required
                  defaultValue={usdInput((BigInt(thesis.definition.notionalUsdMicros) + BigInt(thesis.definition.add?.notionalUsdMicros ?? "0")).toString())}
                />
              </label>
              <label>
                Per-order notional cap · USD
                <input
                  name="perOrder"
                  inputMode="decimal"
                  required
                  defaultValue={usdInput(thesis.definition.notionalUsdMicros)}
                />
              </label>
              <label>
                Maximum leverage · ×
                <input
                  name="leverage"
                  type="number"
                  min={1}
                  max={100}
                  step="0.01"
                  required
                  defaultValue={thesis.definition.leverageBps / 10000}
                />
              </label>
              <label>
                Assigned margin · USD
                <input
                  name="margin"
                  inputMode="decimal"
                  required
                  defaultValue={usdInput(thesis.definition.collateralUsdMicros)}
                />
              </label>
              <label>
                Slippage limit · bps
                <input
                  name="slippage"
                  type="number"
                  min={0}
                  max={10000}
                  required
                  defaultValue={50}
                />
              </label>
              <label>
                Minimum trade interval · seconds
                <input
                  name="frequency"
                  type="number"
                  min={0}
                  step={1}
                  required
                  defaultValue={60}
                />
              </label>
              <label>
                Minimum entry price · USD
                <input
                  name="minimum"
                  inputMode="decimal"
                  required
                  placeholder="Explicit lower bound"
                  defaultValue={markPriceUsdMicros ? usdInput((BigInt(markPriceUsdMicros)*95n/100n).toString()):undefined}
                />
              </label>
              <label>
                Maximum entry price · USD
                <input
                  name="maximum"
                  inputMode="decimal"
                  required
                  placeholder="Explicit upper bound"
                  defaultValue={markPriceUsdMicros ? usdInput((BigInt(markPriceUsdMicros)*105n/100n).toString()):undefined}
                />
              </label>
            </div>
            <label>
              Policy expiry · local time
              <input name="expiry" type="datetime-local" required defaultValue={new Date(Date.now()+30*60000-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16)} />
            </label>
            <label className="checkbox-label">
              <input name="exitsAfterExpiry" type="checkbox" />
              Allow previously authorized reduce-only exits after policy expiry
              while delegated
            </label>
            <p className="fine-print">
              Unchecked stops exits at expiry. Revocation can leave positions unmanaged.
              Risk reduction is exempt from entry caps and frequency limits.
            </p>
            <div className="builder-warning">
              <p>
                Backend-enforced policy. Native delegation grants broader authority.
              </p>
            </div>
          </div>
          <div className="dialog-footer">
            <span>No on-chain permission granted</span>
            <button className="primary-button" disabled={busy}>
              {busy ? "Preparing…" : "Review canonical policy"}
            </button>
          </div>
        </form>
    </div>
  );
}
