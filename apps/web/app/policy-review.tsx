"use client";

import { useState } from "react";
import { ZodError } from "zod";
import { usdMicros, usdInput, leverageBps } from "./inputs";
import { getWallets } from "@wallet-standard/app";
import type { SolanaSignMessageFeature } from "@solana/wallet-standard-features";
import { policySchema } from "../../../packages/core/src/index.ts";
import type {
  AccountReservation,
  ThesisDefinition,
} from "../../../packages/core/src/index.ts";

type Review = {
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
}: {
  thesis: { id: string; definition: ThesisDefinition };
  owner: string;
  request: <T>(path: string, body?: unknown) => Promise<T>;
  onSaved: () => void;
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
          <dl className="policy-scope">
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
          <p>{review.warning}</p>
          <p className="fine-print">
            Native delegation covers both accounts, including parent trading.
            Eventual enforces the narrower policy limits on its backend.
          </p>
          <div className="policy-hash">
            <span>Canonical SHA-256</span>
            <code>{review.hash}</code>
          </div>
          <pre
            className="policy-document"
            tabIndex={0}
            aria-label="Full signed policy"
          >
            {review.message}
          </pre>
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
              Set limits for <strong>{thesis.definition.name}</strong>. Review
              reserves a dedicated account pair and encrypted delegate. On-chain
              setup is a separate step.
            </p>
            <div className="form-grid">
              <label>
                Total notional cap · USD
                <input
                  name="total"
                  inputMode="decimal"
                  required
                  defaultValue={usdInput(thesis.definition.notionalUsdMicros)}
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
                />
              </label>
              <label>
                Maximum entry price · USD
                <input
                  name="maximum"
                  inputMode="decimal"
                  required
                  placeholder="Explicit upper bound"
                />
              </label>
            </div>
            <label>
              Policy expiry · local time
              <input name="expiry" type="datetime-local" required />
            </label>
            <label className="checkbox-label">
              <input name="exitsAfterExpiry" type="checkbox" />
              Allow previously authorized reduce-only exits after policy expiry
              while delegated
            </label>
            <p className="fine-print">
              Unchecked means execution stops at expiry, including exits.
              Revocation stops all delegated execution and can leave an open
              position unmanaged. Entry caps and frequency limits do not prevent
              authorized risk reduction.
            </p>
            <div className="builder-warning">
              <p>
                Policies are backend-enforced. Phoenix delegation is broader
                than this signature. Never treat it as cryptographically
                policy-bounded.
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
