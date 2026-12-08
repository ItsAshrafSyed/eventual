"use client";

import { useCallback, useEffect, useState } from "react";
import { ZodError } from "zod";
import { usdMicros, usdInput, leverageBps, thresholdInput, thresholdValue } from "./inputs";
import { PolicyFields } from "./policy-fields";
import { initialPolicyInputs } from "./builder-model";
import type { ExecutionPolicy } from "../../../packages/core/src/index.ts";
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
  initialPolicy,
}: {
  thesis: { id: string; definition: ThesisDefinition };
  owner: string;
  request: <T>(path: string, body?: unknown) => Promise<T>;
  onSaved: (policy: ExecutionPolicy) => void;
  markPriceUsdMicros?:string;
  initialPolicy?: ExecutionPolicy;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [policyInput, setPolicyInput] = useState(() => initialPolicy ? {
    total: usdInput(initialPolicy.totalNotionalUsdMicros), perOrder: usdInput(initialPolicy.perOrderNotionalUsdMicros),
    leverage: String(initialPolicy.maxLeverageBps / 10000), margin: usdInput(initialPolicy.marginUsdMicros),
    minimum: usdInput(initialPolicy.minEntryPriceUsdMicros), maximum: usdInput(initialPolicy.maxEntryPriceUsdMicros),
    slippage: thresholdInput(String(initialPolicy.slippageBps), 2), frequency: String(initialPolicy.minTradeIntervalMs / 1000),
    expiry: new Date(initialPolicy.expiresAt - new Date().getTimezoneOffset() * 60000).toISOString().slice(0,16), exitsAfterExpiry: initialPolicy.exitsAfterExpiry,
  } : {
    ...initialPolicyInputs(), total: usdInput((BigInt(thesis.definition.notionalUsdMicros) + BigInt(thesis.definition.add?.notionalUsdMicros ?? "0")).toString()),
    perOrder: usdInput([BigInt(thesis.definition.notionalUsdMicros), BigInt(thesis.definition.add?.notionalUsdMicros ?? "0")].reduce((a,b) => a > b ? a : b).toString()),
    leverage: String(thesis.definition.leverageBps / 10000), margin: usdInput(thesis.definition.collateralUsdMicros),
    minimum: markPriceUsdMicros ? usdInput((BigInt(markPriceUsdMicros) * 95n / 100n).toString()) : "",
    maximum: markPriceUsdMicros ? usdInput((BigInt(markPriceUsdMicros) * 105n / 100n).toString()) : "",
  });
  const [initial] = useState(initialPolicy);
  const preparePolicy = useCallback(async (policy: ExecutionPolicy) => {
    setError(null); setBusy(true);
    try { setReview(await request<Review>(`/theses/${thesis.id}/policy-review`, { policy })); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Policy review failed."); }
    finally { setBusy(false); }
  }, [request, thesis.id]);
  useEffect(() => { if (initial) void preparePolicy(initial); }, [initial, preparePolicy]);
  async function prepare(form: HTMLFormElement) {
    try {
      const data = new FormData(form);
      const slippage = thresholdValue(String(data.get("slippage")), 2, false);
      if (slippage === null) throw new Error("Slippage needs at most two decimal places.");
      await preparePolicy(policySchema.parse({
        market: thesis.definition.market, direction: thesis.definition.direction,
        totalNotionalUsdMicros: micros(data.get("total")), perOrderNotionalUsdMicros: micros(data.get("perOrder")),
        maxLeverageBps: leverageBps(String(data.get("leverage"))), marginUsdMicros: micros(data.get("margin")),
        slippageBps: Number(slippage), minEntryPriceUsdMicros: micros(data.get("minimum")), maxEntryPriceUsdMicros: micros(data.get("maximum")),
        expiresAt: new Date(String(data.get("expiry"))).getTime(), minTradeIntervalMs: Number(data.get("frequency")) * 1000,
        exitsAfterExpiry: data.get("exitsAfterExpiry") === "on",
      }));
    } catch (failure) { setError(failure instanceof ZodError ? failure.issues.map(issue => issue.message).join(". ") : failure instanceof Error ? failure.message : "Policy review failed."); }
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
      onSaved(review.document.policy);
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
          Your limits are authorized. Fund the trading account and delegate before activating the thesis.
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
      {initial && !review && <div className="builder-body"><p>{busy ? "Preparing your signed policy…" : "The policy could not be prepared."}</p>{!busy && <button className="secondary-button" onClick={() => void preparePolicy(initial)}>Retry policy review</button>}</div>}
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
            <div><dt>Slippage / interval</dt><dd>{thresholdInput(String(review.document.policy.slippageBps), 2)}% / {review.document.policy.minTradeIntervalMs/1000}s</dd></div>
            <div><dt>Expires</dt><dd>{new Date(review.document.expiresAt).toLocaleString()}</dd></div>
            <div><dt>Exits after expiry</dt><dd>{review.document.policy.exitsAfterExpiry?'Continue while delegated':'Stop'}</dd></div>
          </dl>
          <details><summary>{review.account.pdaIndex === 0 ? "Trading account & delegate" : "Account pair & delegate"}</summary><dl className="policy-scope">
            <div>
              <dt>Isolated trading account</dt>
              <dd>{review.account.account}</dd>
            </div>
            <div>
              <dt>{review.account.pdaIndex === 0 ? "Owner-controlled funding account" : "Parent · 32-position capacity"}</dt>
              <dd>{review.account.parentAccount}</dd>
            </div>
            <div>
              <dt>Delegate</dt>
              <dd>{review.account.delegatePublicKey}</dd>
            </div>
          </dl>
          </details><p className="fine-print">Off-chain approval. Native setup follows separately.</p>
          <p className="fine-print">
            {review.account.pdaIndex === 0
              ? "Only the isolated account is delegated; funding and withdrawals stay owner-controlled. Native permissions allow collateral transfers to your other accounts. Eventual’s execution limits are backend-enforced."
              : "Native delegation permits parent trading and collateral transfers between your accounts. Eventual enforces the narrower policy."}
          </p>
          <details className="policy-verification"><summary>Policy verification</summary><div className="policy-hash">
            <span>Canonical SHA-256</span>
            <code>{review.hash}</code>
          </div>
          <details><summary>Full signed policy</summary><pre
            className="policy-document"
            tabIndex={0}
            aria-label="Full signed policy"
          >
            {review.message}
          </pre></details></details>
          <div className="button-row">
            <button
              className="primary-button"
              disabled={busy}
              onClick={() => void sign()}
            >
              {busy ? "Waiting for wallet…" : "Sign immutable policy"}
            </button>
            {initial ? <button className="text-button" disabled={busy} onClick={() => void preparePolicy(initial)}>Refresh review</button> : <button className="text-button" disabled={busy} onClick={() => setReview(null)}>Edit limits</button>}
          </div>
        </div>
      )}
        <form noValidate
          hidden={review !== null || initial !== undefined}
          onSubmit={(event) => {
            event.preventDefault();
            void prepare(event.currentTarget);
          }}
        >
          <div className="builder-body">
            <PolicyFields values={policyInput} onChange={setPolicyInput} />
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
