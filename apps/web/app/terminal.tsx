"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ZodError } from "zod";
import { usdMicros, usdInput, thresholdInput, thresholdValue, leverageBps as parseLeverageBps } from "./inputs";
import { PolicyReview } from "./policy-review";
import { decimalLots, ExecutionHistory } from "./execution-history";
import type { ExecutionHistoryItem } from "../../server/src/execution-history.ts";
import { demoWalletName, registerLocalDemoWallet } from "./local-wallet";
import { OwnerOperations } from "./owner-operations";
import { marketLabel } from "./market-label";
import { ThresholdField } from "./threshold-field";
import { AccountInspection } from "./account-inspection";
import { PolicyFields } from "./policy-fields";
import { builderSteps, conditionSummary, equalWeights, exposureMicros, initialPolicyInputs, groupPredictions, parsePolicyInputs, percentWeight, predictionIsActive, predictionIsFresh, thesisStatus, thesisPriority, validateBuilderStep } from "./builder-model";
import type { BuilderStep, PolicyInputs } from "./builder-model";
import { activitySummary } from "./activity";
import { getWallets } from "@wallet-standard/app";
import type { SolanaSignMessageFeature } from "@solana/wallet-standard-features";
import {
  evaluateGroup,
  computeIndex,
  freshnessMs,
  indexSchema,
  thesisSchema,
} from "../../../packages/core/src/index.ts";
import type {
  Condition,
  ConditionGroup,
  IndexDefinition,
  Observation,
  ThesisDefinition,
  ExecutionPolicy,
} from "../../../packages/core/src/index.ts";

type View =
  | "Overview"
  | "Theses"
  | "Indexes"
  | "History"
  | "Explore"
  | "Integration";
type ConditionTarget = { group: "entry" | "exit" | "add" | "trim"; index: number };
type MarketTarget = { kind: "condition"; condition: ConditionTarget } | { kind: "constituent"; index: number };
type Market = {
  marketId: string;
  title: string;
  eventTitle?: string | null;
  eventId?: string | null;
  category?: string | null;
  closeTime?: number | null;
  status: string;
  probabilityBps: string | null;
  valid: boolean;
  receivedAt: number | null;
  providerAt: number | null;
  reason?: string;
};
type ExamplePreview = { name: string; description: string; indexName: string; constituents: IndexDefinition["constituents"]; ready: boolean; markets: Market[]; mark: Observation | null; reason: string | null };
type WizardProgress = { kind: "editing" } | { kind: "policy"; thesis: SavedThesis; policy: ExecutionPolicy } | { kind: "funding"; thesis: SavedThesis; policy: ExecutionPolicy };
type Check = { id: string; label: string; status: string; detail: string };
type Status = {
  executionEnabled: boolean;
  localNativeSimulation?: boolean;
  hostedNativeSimulation?: boolean;
  mode?: "live" | "simulation";
  rpcConfigured: boolean;
  checks: Check[];
  collectors: {
    jupiter: {
      status: string;
      error?: string | null;
      lastSuccessAt?: number | null;
    };
    phoenix: { status: string };
  };
};
type TruthStatus = {
  truth: "true" | "false" | "unknown";
  conditions: { truth: string; reason?: string; value?: string }[];
};
type SavedThesis = {
  id: string;
  state: string;
  definition: ThesisDefinition;
  entryStatus?: TruthStatus;
  exitStatus?: TruthStatus;
  addStatus?: TruthStatus;
  trimStatus?: TruthStatus;
  actualPositionLots?: string;
  nativePosition?:{slot:string;receivedAt:number}|null;
  lastBlock?:{reason:string;at:number}|null;
  updatedAt?: number;
  createdAt?: number;
  evaluatedAt?: number;
};
type PhoenixMarket = {
  symbol: string;
  name: string;
  marketStatus: string;
  maxLeverage: number;
  markPriceUsdMicros: string | null;
  receivedAt: number | null;
  valid: boolean;
  reason: string | null;
};
type SavedIndex = {
  id: string;
  versionId: string;
  version: number;
  definition: IndexDefinition;
  value: {
    valid: boolean;
    value?: string;
    reason?: string;
    receivedAt?: number;
  };
};
type History = {
  id: string;
  kind?: string;
  type?: string;
  event?: string;
  detail?: unknown;
  createdAt?: number;
  created_at?: number;
  at?: number;
};
type Wallet = ReturnType<ReturnType<typeof getWallets>["get"]>[number];

async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    credentials: "same-origin",
    signal: AbortSignal.timeout(path === "/search" ? 60000 : 15000),
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const result: unknown = await response.json();
  if (!response.ok)
    throw new Error(
      result &&
      typeof result === "object" &&
      "error" in result &&
      typeof result.error === "string"
        ? result.error
        : `Request failed (${response.status})`,
    );
  return result as T;
}
function errorMessage(failure: unknown): string {
  return failure instanceof ZodError ? failure.issues.map(issue => issue.message).join(". ") : failure instanceof Error ? failure.message : "The request could not be completed.";
}
function units(value: string | null, divisor = 100): string {
  return value === null
    ? "—"
    : (Number(value) / divisor).toLocaleString(undefined, {
        maximumFractionDigits: 2,
      });
}
function age(at: number | null | undefined): string {
  if (!at) return "No observations";
  const seconds = Math.max(0, Math.floor((Date.now() - at) / 1000));
  return seconds < 60 ? `${seconds}s ago` : `${Math.floor(seconds / 60)}m ago`;
}

function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const paths: Record<string, React.ReactNode> = {
    Overview: (
      <>
        <rect x="3" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" />
        <rect x="14" y="14" width="7" height="7" rx="1" />
      </>
    ),
    Theses: (
      <>
        <path d="M5 4h14v16H5zM8 8h8M8 12h8M8 16h4" />
      </>
    ),
    "Indexes": (
      <>
        <path d="M8 3v5L3 18a2 2 0 0 0 2 3h14a2 2 0 0 0 2-3L16 8V3M6 3h12M7 14h10" />
        <path d="M9 17h.01M14 18h.01" />
      </>
    ),
    Explore: <path d="m21 3-7 18-4-7-7-4 18-7ZM10 14l5-5" />,
    Markets: (
      <>
        <path d="M3 19V5m0 14h18M6 14l4-5 4 3 6-8" />
      </>
    ),
    History: (
      <>
        <path d="M3 12h4l3-8 4 16 3-8h4" />
      </>
    ),
    Integration: (
      <>
        <path d="M9 3v5m6-5v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v4" />
      </>
    ),
    plus: <path d="M12 5v14M5 12h14" />,
    close: <path d="m6 6 12 12M6 18 18 6" />,
    back: <path d="M20 12H4m7-7-7 7 7 7" />,
    shield: (
      <>
        <path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z" />
        <path d="m8 12 3 3 5-6" />
      </>
    ),
    wallet: (
      <>
        <rect x="3" y="6" width="18" height="14" rx="3" />
        <path d="m4 6 13-3v3M16 11h5v5h-5z" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name] ?? paths.History}
    </svg>
  );
}
function Empty({
  title,
  children,
  icon = "Theses",
}: {
  title: string;
  children: React.ReactNode;
  icon?: string;
}) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon name={icon} size={26} />
      </span>
      <h3>{title}</h3>
      <div>{children}</div>
    </div>
  );
}
function ConditionEditor({
  label,
  group,
  onChange,
  markets,
  indexes,
  phoenixMarkets,
  history,
  now,
  onFindMarket,
  onCreateIndex,
}: {
  label: string;
  group: ConditionGroup;
  onChange: (group: ConditionGroup) => void;
  markets: Market[];
  indexes: SavedIndex[];
  phoenixMarkets: PhoenixMarket[];
  history: Map<string, Observation[]>;
  now: number;
  onFindMarket: (index: number) => void;
  onCreateIndex: (index: number) => void;
}) {
  const [rowIds, setRowIds] = useState(() => group.conditions.map(() => crypto.randomUUID()));
  function update(index: number, patch: Partial<Condition>) {
    onChange({
      ...group,
      conditions: group.conditions.map((c, i) =>
        i === index ? { ...c, ...patch } : c,
      ),
    });
  }
  const status = evaluateGroup({ group, history, now });
  return (
    <fieldset className="condition-set">
      <legend>{label}</legend>
      {group.conditions.length > 1 && <div className="condition-heading">
        <span>When these conditions are met</span>
        <select name="condition-logic"
          aria-label={`${label} logic`}
          value={group.operator}
          onChange={(e) =>
            onChange({ ...group, operator: e.target.value as "AND" | "OR" })
          }
        >
          <option>AND</option>
          <option>OR</option>
        </select>
      </div>}
      {group.conditions.map((condition, i) => (
        <div className="condition-row" key={rowIds[i]}>
          <div className="condition-count">{i + 1}</div>
          <div className="condition-fields">
            <div className="form-grid">
              <label>
                Signal
                <select name="condition-signal"
                  value={condition.kind}
                  onChange={(e) =>
                    update(i, {
                      kind: e.target.value as Condition["kind"],
                      key: "",
                      measure: "level",
                      threshold: "",
                      windowMs: undefined,
                    })
                  }
                >
                  <option value="probability">Prediction probability</option>
                  <option value="mark">Mark price</option>
                  <option value="index">Prediction index</option>
                </select>
              </label>
              <label>
                {condition.kind === "mark"
                  ? "Market"
                  : "Source"}
                <select name="condition-source"
                  value={condition.key}
                  onChange={(e) => update(i, { key: e.target.value })}
                >
                  <option value="">Select a source</option>
                  {condition.kind === "mark" &&
                    phoenixMarkets.map((m) => (
                      <option key={m.symbol} value={m.symbol}>
                        {m.symbol} · {m.name}
                      </option>
                    ))}
                  {condition.kind === "probability" &&
                    markets.map((m) => (
                      <option key={m.marketId} value={m.marketId}>
                        {marketLabel(m)}
                      </option>
                    ))}
                  {condition.kind === "index" &&
                    indexes.map((x) => (
                      <option key={x.versionId} value={x.versionId}>
                        {x.definition.name} · v{x.version}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            {condition.kind === "probability" && <button type="button" className="text-button signal-tool" onClick={() => onFindMarket(i)}>Find a prediction market</button>}
            {condition.kind === "index" && <button type="button" className="text-button signal-tool" onClick={() => onCreateIndex(i)}>Create index</button>}
            <div className="condition-values">
              <label>
                Comparison
                <select name="condition-comparison"
                  value={condition.operator}
                  onChange={(e) =>
                    update(i, { operator: e.target.value as "gte" | "lte" })
                  }
                >
                  <option value="gte">At least ≥</option>
                  <option value="lte">At most ≤</option>
                </select>
              </label>
              <ThresholdField key={`${condition.kind}:${condition.measure}`} condition={condition} onChange={threshold => update(i, { threshold })} />
            </div>
            <details className="condition-advanced" open={condition.measure !== "level"}>
              <summary>Momentum / change over time</summary>
              <div className="form-grid">              <label>
                Measure
                <select name="condition-measure"
                  value={condition.measure}
                  onChange={(e) => {
                    const measure = e.target.value as Condition["measure"];
                    const { windowMs: _unused, ...rest } = condition;
                    void _unused;
                    onChange({
                      ...group,
                      conditions: group.conditions.map((c, n) =>
                        n === i
                          ? {
                              ...rest,
                              measure,
                              ...(measure === "level"
                                ? {}
                                : { windowMs: 300_000 }),
                            }
                          : c,
                      ),
                    });
                  }}
                >
                  <option value="level">Level</option>
                  <option
                    value={
                      condition.kind === "mark" ? "relative_change" : "change"
                    }
                  >
                    {condition.kind === "mark"
                      ? "Relative change"
                      : "Point change"}
                  </option>
                </select>
              </label>
            {condition.measure !== "level" && (
              <label>
                Window
                <select name="condition-window"
                  value={condition.windowMs}
                  onChange={(e) =>
                    update(i, { windowMs: Number(e.target.value) })
                  }
                >
                  <option value={60_000}>1 minute</option>
                  <option value={300_000}>5 minutes</option>
                  <option value={900_000}>15 minutes</option>
                  <option value={3_600_000}>1 hour</option>
                </select>
              </label>
            )}
              </div>
            </details>
            <p
              className={
                status.conditions[i]?.truth === "true"
                  ? "condition-unknown lime-text"
                  : "condition-unknown"
              }
            >
              <strong>{status.conditions[i]?.value !== undefined ? `${thresholdInput(status.conditions[i]?.value ?? "", condition.kind === "mark" && condition.measure === "level" ? 6 : 2)}${condition.kind === "mark" && condition.measure === "level" ? " USD" : condition.kind === "index" ? " pts" : condition.measure === "change" ? " pp" : "%"}` : "Unknown"}</strong> · {status.conditions[i]?.truth === "true" ? "Met" : status.conditions[i]?.truth === "false" ? "Not met" : "Unknown"} ·{" "}
              {!condition.key ? "Choose a source" : !condition.threshold ? "Set a threshold" : status.conditions[i]?.reason ??
                (status.conditions[i]?.truth === "true"
                  ? "Condition is satisfied"
                  : status.conditions[i]?.truth === "false"
                    ? "Condition is not satisfied"
                    : "Select a source with fresh observations")}
            </p>
          </div>
          {group.conditions.length > 1 && (
            <button
              className="icon-button"
              aria-label={`Remove ${label.toLowerCase()} condition ${i + 1}`}
              type="button"
              onClick={() => {
                setRowIds(ids => ids.filter((_, n) => i !== n));
                onChange({
                  ...group,
                  conditions: group.conditions.filter((_, n) => i !== n),
                });
              }}
            >
              <Icon name="close" size={16} />
            </button>
          )}
        </div>
      ))}
      {group.conditions.length < 3 && (
        <button
          type="button"
          className="text-button"
          onClick={() => {
            setRowIds(ids => [...ids, crypto.randomUUID()]);
            onChange({
              ...group,
              conditions: [
                ...group.conditions,
                {
                  kind: "probability",
                  key: "",
                  measure: "level",
                  operator: "gte",
                  threshold: "6500",
                },
              ],
            });
          }}
        >
          + Add condition
        </button>
      )}
    </fieldset>
  );
}
function ThesisSummary({ definition, policy, labels }: { definition: ThesisDefinition; policy: ExecutionPolicy; labels: Map<string, string> }) {
  return <div className="thesis-summary">
    <div className="review-position"><span className={definition.direction === "long" ? "lime-text" : "amber-text"}>{definition.direction.toUpperCase()}</span><strong>{definition.market}</strong><span>{definition.name}</span></div>
    {[{ label: "Enter when", group: definition.entry }, { label: "Exit when", group: definition.exit }, ...(definition.add ? [{ label: `Add $${usdInput(definition.add.notionalUsdMicros)} when`, group: definition.add.group }] : []), ...(definition.trim ? [{ label: `Trim ${thresholdInput(String(definition.trim.bps), 2)}% · reduce-only when`, group: definition.trim.group }] : [])].map(rule => <div className="review-rule" key={rule.label}><h4>{rule.label}{rule.group.conditions.length > 1 ? ` ${rule.group.operator === "AND" ? "all" : "any"} conditions pass` : ""}</h4>{rule.group.conditions.map((condition, index) => <p key={index}>{conditionSummary(condition, labels.get(condition.key) ?? (condition.kind === "mark" ? `${condition.key} mark` : condition.kind === "index" ? "Prediction index" : "Prediction market"))}</p>)}</div>)}
    <dl className="review-limits"><div><dt>Collateral</dt><dd>{usdInput(definition.collateralUsdMicros)} USDC</dd></div><div><dt>Entry exposure</dt><dd>${usdInput(definition.notionalUsdMicros)}</dd></div><div><dt>Leverage</dt><dd>{definition.leverageBps / 10000}×</dd></div><div><dt>Total / order cap</dt><dd>${usdInput(policy.totalNotionalUsdMicros)} / ${usdInput(policy.perOrderNotionalUsdMicros)}</dd></div><div><dt>Price bounds</dt><dd>${usdInput(policy.minEntryPriceUsdMicros)}–${usdInput(policy.maxEntryPriceUsdMicros)}</dd></div><div><dt>Expires</dt><dd>{new Date(policy.expiresAt).toLocaleString()}</dd></div></dl>
  </div>;
}
function WeightField({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState(() => thresholdInput(String(value), 2));
  const parsed = thresholdValue(text, 2, false);
  const invalid = text !== "" && (parsed === null || BigInt(parsed) > 10000n);
  useEffect(() => {
    try { if (percentWeight(text) !== value) setText(thresholdInput(String(value), 2)); }
    catch { if (value !== 0) setText(thresholdInput(String(value), 2)); }
  }, [text, value]);
  return <label>Weight · %<input name="prediction-weight" inputMode="decimal" value={text} aria-invalid={invalid} onChange={event => {
    setText(event.target.value);
    try { onChange(percentWeight(event.target.value)); } catch { onChange(0); }
  }} />{invalid && <small className="amber-text">Use up to two decimal places, 0–100%.</small>}</label>;
}
function ObservationChart({ observations }: { observations: Observation[] }) {
  const [selected, setSelected] = useState<number | null>(null);
  const ordered = [...observations].sort((a, b) => a.receivedAt - b.receivedAt);
  const data = ordered.filter((o) => o.valid);
  if (data.length < 2)
    return (
      <Empty title="Collecting observations" icon="Markets">
        <p>Waiting for recorded observations.</p>
      </Empty>
    );
  const first = data[0]!;
  const last = data.at(-1)!;
  const low = Math.min(...data.map((o) => Number(o.value)));
  const high = Math.max(...data.map((o) => Number(o.value)));
  const range = Math.max(high - low, 100);
  const span = Math.max(last.receivedAt - first.receivedAt, 1);
  const points = data.map((o) => [
    40 + ((o.receivedAt - first.receivedAt) / span) * 840,
    190 - ((Number(o.value) - low) / range) * 150,
  ]);
  const active = selected === null ? last : (data[selected] ?? last);
  const segments: number[][][] = [];
  let current: number[][] = [];
  let previous: Observation | undefined;
  for (const observation of ordered) {
    if (
      !observation.valid ||
      (previous &&
        observation.receivedAt - previous.receivedAt >
          freshnessMs[observation.source])
    ) {
      if (current.length) segments.push(current);
      current = [];
    }
    if (observation.valid)
      current.push([
        40 + ((observation.receivedAt - first.receivedAt) / span) * 840,
        190 - ((Number(observation.value) - low) / range) * 150,
      ]);
    previous = observation;
  }
  if (current.length) segments.push(current);
  const divisor = first.source === "phoenix" ? 1_000_000 : 100;
  const valueLabel =
    first.source === "phoenix"
      ? "USD mark price"
      : first.source === "index"
        ? "expectation score"
        : "YES probability";
  return (
    <div className="chart">
      <div className="chart-readout">
        <strong>
          {first.source === "phoenix" ? "$" : ""}
          {units(active.value, divisor)}
          {first.source === "jupiter" ? "%" : ""}
          <small> {valueLabel}</small>
        </strong>
        <span>
          {new Date(active.receivedAt).toLocaleTimeString()}
        </span>
      </div>
      <svg
        viewBox="0 0 920 240"
        role="img"
        aria-label={`Actual observation series, ${data.length} points`}
        onPointerMove={(e) => {
          const ratio =
            (e.clientX - e.currentTarget.getBoundingClientRect().left) /
            e.currentTarget.getBoundingClientRect().width;
          setSelected(
            Math.min(
              data.length - 1,
              Math.max(0, Math.round(ratio * (data.length - 1))),
            ),
          );
        }}
        onPointerLeave={() => setSelected(null)}
      >
        {[40, 90, 140, 190].map((y) => (
          <line
            key={y}
            x1="40"
            x2="880"
            y1={y}
            y2={y}
            stroke="#2a2b31"
            strokeDasharray="3 5"
          />
        ))}
        {segments.map((segment, i) => (
          <polyline
            key={i}
            points={segment.map((p) => p.join(",")).join(" ")}
            fill="none"
            stroke="#b2a0fb"
            strokeWidth="2.5"
          />
        ))}
        {selected !== null && points[selected] && (
          <circle
            cx={points[selected]![0]}
            cy={points[selected]![1]}
            r="5"
            fill="#e0d6ff"
          />
        )}
        <text x="40" y="225" fill="#9a9ba7" fontSize="13">
          {new Date(first.receivedAt).toLocaleTimeString()}
        </text>
        <text x="880" y="225" fill="#9a9ba7" fontSize="13" textAnchor="end">
          {new Date(last.receivedAt).toLocaleTimeString()}
        </text>
      </svg>

    </div>
  );
}

export default function Terminal() {
  const [view, setView] = useState<View>("Overview");
  const [status, setStatus] = useState<Status | null>(null);
  const [markets, setMarkets] = useState<Market[]>([]);
  const [phoenixMarkets, setPhoenixMarkets] = useState<PhoenixMarket[]>([]);
  const [conditionHistory, setConditionHistory] = useState<
    Map<string, Observation[]>
  >(new Map());
  const [, setTick] = useState(0);
  const now = Date.now();
  const [editingIndex, setEditingIndex] = useState<string | null>(null);
  const [theses, setTheses] = useState<SavedThesis[]>([]);
  const [indexes, setIndexes] = useState<SavedIndex[]>([]);
  const [executions, setExecutions] = useState<ExecutionHistoryItem[]>([]);
  const [history, setHistory] = useState<History[]>([]);
  const [owner, setOwner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<
    "thesis" | "index" | "markets" | "demo" | "wallet" | "policy" | "owner-operations" | null
  >(null);
  const [indexCondition, setIndexCondition] = useState<ConditionTarget | null>(null);
  const [marketTarget, setMarketTarget] = useState<MarketTarget | null>(null);
  const [builderStep, setBuilderStep] = useState<BuilderStep>(0);
  const [wizardProgress, setWizardProgress] = useState<WizardProgress>({ kind: "editing" });
  const [policyInputs, setPolicyInputs] = useState<PolicyInputs>(initialPolicyInputs);
  const [marketSearch, setMarketSearch] = useState("");
  const [exploreTab, setExploreTab] = useState<"perpetuals" | "predictions">("predictions");
  const [topic, setTopic] = useState("All");
  const [example, setExample] = useState<ExamplePreview | null>(null);
  const [walletReturn, setWalletReturn] = useState<"thesis" | "demo" | "index" | null>(null);
  const [wallets, setWallets] = useState<readonly Wallet[]>([]);
  const [query, setQuery] = useState("");
  const [searchIds, setSearchIds] = useState<string[] | null>(null);
  const [selectedMarket, setSelectedMarket] = useState<Market | null>(null);
  const [observations, setObservations] = useState<Observation[]>([]);
  const [policyThesis, setPolicyThesis] = useState<SavedThesis | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(null),5000);return()=>clearTimeout(timer);},[notice]);
  const dialog = useRef<HTMLDialogElement>(null);
  const defaultGroup = (): ConditionGroup => ({
    operator: "AND",
    conditions: [
      {
        kind: "probability",
        key: "",
        measure: "level",
        operator: "gte",
        threshold: "6500",
      },
    ],
  });
  const [entry, setEntry] = useState<ConditionGroup>(defaultGroup);
  const [exit, setExit] = useState<ConditionGroup>(() => ({
    operator: "OR",
    conditions: [
      {
        kind: "probability",
        key: "",
        measure: "level",
        operator: "lte",
        threshold: "4500",
      },
    ],
  }));
  const [addEnabled,setAddEnabled]=useState(false);
  const [trimEnabled,setTrimEnabled]=useState(false);
  const [add,setAdd]=useState<ConditionGroup>(defaultGroup);
  const [trim,setTrim]=useState<ConditionGroup>(defaultGroup);
  const [addAmount,setAddAmount]=useState("100");
  const [trimPercent,setTrimPercent]=useState("50");
  const [name, setName] = useState("");
  const [market, setMarket] = useState("");
  const [direction, setDirection] = useState<"long" | "short">("long");
  const [entryNotional,setEntryNotional]=useState("");
  const [collateral, setCollateral] = useState("");
  const [leverage, setLeverage] = useState("2");
  const [indexName, setIndexName] = useState("");
  const [constituents, setConstituents] = useState<
    IndexDefinition["constituents"]
  >([
    { marketId: "", weightBps: 5000, inverted: false },
    { marketId: "", weightBps: 5000, inverted: false },
  ]);
  const [indexQuoteError, setIndexQuoteError] = useState<string | null>(null);
  const [simulationValue, setSimulationValue] = useState("6500");
  const [simulationResult, setSimulationResult] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const publicResults = await Promise.allSettled([
      request<Status>("/status"),
      request<{ markets: Market[]; error: string | null }>("/markets"),
      request<{ owner: string | null }>("/auth/session"),
      request<{ markets: PhoenixMarket[] }>("/phoenix/markets"),
      request<ExamplePreview>("/example"),
    ]);
    const [s, m, session, phoenix, exampleResult] = publicResults;
    if (exampleResult.status === "fulfilled") setExample(exampleResult.value);
    if (phoenix.status === "fulfilled")
      { setPhoenixMarkets(phoenix.value.markets);
        const initial = phoenix.value.markets.find(market => market.valid) ?? phoenix.value.markets[0];
        if (initial) setSelectedMarket(current => current ?? { marketId: initial.symbol, title: `${initial.symbol} · Mark price`, status: initial.marketStatus, probabilityBps: null, valid: initial.valid, receivedAt: initial.receivedAt, providerAt: null });
      }
    if (s.status === "fulfilled") {
      if(s.value.localNativeSimulation) await registerLocalDemoWallet();
      setStatus(s.value);
      setFeedError(null);
    } else
      setFeedError(
        s.reason instanceof Error ? s.reason.message : "Connection unavailable. Retry shortly.",
      );
    if (m.status === "fulfilled") {
      setMarkets(m.value.markets);
      if (m.value.error) setFeedError(m.value.error);
    }
    const currentOwner =
      session.status === "fulfilled" ? session.value.owner : null;
    setOwner(currentOwner);
    if (currentOwner) {
      const privateResults = await Promise.allSettled([
        request<{ theses: SavedThesis[] }>("/theses"),
        request<{ indexes: SavedIndex[] }>("/indexes"),
        request<{ history: History[] }>("/history"),
        request<{ executions: ExecutionHistoryItem[] }>("/executions"),
      ]);
      const [t, i, h, e] = privateResults;
      if (e.status === "fulfilled") setExecutions(e.value.executions);
      if (t.status === "fulfilled") setTheses(t.value.theses);
      if (i.status === "fulfilled") setIndexes(i.value.indexes);
      if (h.status === "fulfilled") setHistory(h.value.history);
    } else {
      setTheses([]);
      setIndexes([]);
      setHistory([]);
      setExecutions([]);
    }
    setLoading(false);
  }, []);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function cycle() {
      await refresh();
      if (!stopped) timer = setTimeout(() => void cycle(), 5000);
    }
    void cycle();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [refresh]);
  useEffect(() => {
    if (modal) dialog.current?.showModal();
    else dialog.current?.close();
  }, [modal]);
  useEffect(() => {
    if (modal === "thesis") dialog.current?.scrollTo({ top: 0 });
  }, [modal, builderStep, wizardProgress.kind]);
  useEffect(() => {
    const registry = getWallets();
    setWallets(registry.get());
    const update = () => setWallets(registry.get());
    const off = registry.on("register", update);
    const off2 = registry.on("unregister", update);
    return () => {
      off();
      off2();
    };
  }, []);
  useEffect(() => {
    if (!selectedMarket) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await request<{ observations: Observation[] }>(
          `/observations?key=${encodeURIComponent(selectedMarket!.marketId)}`,
        );
        if (!stopped) setObservations(result.observations);
      } catch {
        if (!stopped) setObservations([]);
      }
      if (!stopped) timer = setTimeout(() => void load(), 5000);
    }
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [selectedMarket]);

  useEffect(() => {
    const timer = setInterval(() => setTick(value => value + 1), 2000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (modal !== "thesis") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      const keys = [
        ...new Set(
          [...entry.conditions, ...exit.conditions, ...(addEnabled?add.conditions:[]), ...(trimEnabled?trim.conditions:[])]
            .map((c) => c.key)
            .filter(Boolean),
        ),
      ];
      const results = await Promise.allSettled(
        keys.map(async (key): Promise<[string, Observation[]]> => {
          const params = new URLSearchParams({ key });
          const windows = [
            ...new Set(
              [...entry.conditions, ...exit.conditions, ...(addEnabled?add.conditions:[]), ...(trimEnabled?trim.conditions:[])]
                .filter(
                  (condition) =>
                    condition.key === key && condition.windowMs !== undefined,
                )
                .flatMap((condition) =>
                  condition.windowMs === undefined ? [] : [condition.windowMs],
                ),
            ),
          ];
          for (const window of windows)
            params.append("windowMs", String(window));
          const response = await request<{
            observations: Observation[];
            coverage?: string;
          }>(`/observations?${params}`);
          return [
            key,
            response.coverage === "limited" ? [] : response.observations,
          ];
        }),
      );
      if (!stopped) {
        setConditionHistory(
          new Map(
            results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])),
          ),
        );
        timer = setTimeout(() => void load(), 2000);
      }
    }
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [modal, entry, exit, addEnabled, trimEnabled, add, trim]);


  const selectedIndexMarkets = [...new Set(constituents.map(item => item.marketId).filter(Boolean))].join(",");
  const refreshIndexQuotes = useCallback(async () => {
    if (!selectedIndexMarkets) return;
    const response = await request<{ markets: Market[]; error: string | null }>("/predictions/refresh", { marketIds: selectedIndexMarkets.split(",") });
    setMarkets(previous => [...new Map([...previous, ...response.markets].map(item => [item.marketId, item])).values()]);
    setIndexQuoteError(response.error);
  }, [selectedIndexMarkets]);
  useEffect(() => {
    if (modal !== "index" || !owner || !selectedIndexMarkets) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refreshPreview() {
      try { await refreshIndexQuotes(); }
      catch (failure) { if (!stopped) setIndexQuoteError(failure instanceof Error ? failure.message : "Prediction quotes could not be refreshed."); }
      if (!stopped) timer = setTimeout(() => void refreshPreview(), 12000);
    }
    void refreshPreview();
    return () => { stopped = true; clearTimeout(timer); };
  }, [modal, owner, selectedIndexMarkets, refreshIndexQuotes]);
  function open(kind: typeof modal) {
    setError(null);
    if (kind === "thesis" && wizardProgress.kind !== "editing") {
      setWizardProgress({ kind: "editing" }); setBuilderStep(0); setPolicyInputs(initialPolicyInputs());
      setName(""); setMarket(""); setMarketSearch(""); setDirection("long"); setCollateral(""); setEntryNotional(""); setLeverage("2");
      setEntry(defaultGroup()); setExit({ operator: "OR", conditions: [{ kind: "probability", key: "", measure: "level", operator: "lte", threshold: "4500" }] });
      setAddEnabled(false); setTrimEnabled(false);
    }
    if (kind === "index") {
      setIndexCondition(null);
      setEditingIndex(null);
      setIndexQuoteError(null);
      setIndexName("");
      setConstituents([
        { marketId: "", weightBps: 5000, inverted: false },
        { marketId: "", weightBps: 5000, inverted: false },
      ]);
    }
    setModal(kind);
  }
  function closeModal() {
    if (busy && (modal === "thesis" || modal === "index")) return;
    setError(null);
    if (modal === "markets" && marketTarget) {
      setModal(marketTarget.kind === "condition" ? "thesis" : "index");
      setMarketTarget(null);
    } else if (modal === "wallet" && walletReturn) {
      setModal(walletReturn); setWalletReturn(null);
    } else if (modal === "index" && indexCondition) {
      setModal("thesis");
      setIndexCondition(null);
    } else setModal(null);
  }
  function updateSignal(target: ConditionTarget, key: string) {
    const setters = { entry: setEntry, exit: setExit, add: setAdd, trim: setTrim };
    setters[target.group](group => ({ ...group, conditions: group.conditions.map((condition, index) => index === target.index ? { ...condition, key } : condition) }));
  }
  function findMarket(target: MarketTarget) {
    setMarketTarget(target);
    setError(null);
    setQuery("");
    setSearchIds(null);
    setModal("markets");
  }
  function createSignalIndex(target: ConditionTarget) {
    open("index");
    setIndexCondition(target);
  }
  function chooseMarket(prediction: Market) {
    if (!predictionIsActive(prediction, Date.now())) {
      setError("Choose an active prediction market.");
      return;
    }
    if (!marketTarget) return;
    if (marketTarget.kind === "condition") updateSignal(marketTarget.condition, prediction.marketId);
    else setConstituents(items => items.map((item, index) => index === marketTarget.index ? { ...item, marketId: prediction.marketId } : item));
    closeModal();
  }
  async function run(action: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function authenticate(wallet: Wallet) {
    await run(async () => {
      const connect = wallet.features["standard:connect"] as
        | { connect: () => Promise<{ accounts: Wallet["accounts"] }> }
        | undefined;
      const signMessage = wallet.features["solana:signMessage"] as
        | SolanaSignMessageFeature["solana:signMessage"]
        | undefined;
      if (!connect || !signMessage)
        throw new Error("This wallet does not support Solana message signing.");
      const result = await connect.connect();
      const account = result.accounts.find(
        (a) =>
          a.chains.some((c) => c.startsWith("solana:")) &&
          a.features.includes("solana:signMessage"),
      );
      if (!account)
        throw new Error("No Solana account with message signing is available.");
      const challenge = await request<{ challengeId: string; message: string }>(
        "/auth/challenge",
        { owner: account.address },
      );
      const signatures = await signMessage.signMessage({
        account,
        message: new TextEncoder().encode(challenge.message),
      });
      const signature = signatures[0]?.signature;
      if (!signature) throw new Error("Wallet returned no signature.");
      await request("/auth/verify", {
        challengeId: challenge.challengeId,
        signature: btoa(String.fromCharCode(...signature)),
      });
      if(status?.localNativeSimulation) await request("/demo/fund-wallet",{});
      setModal(walletReturn);
      setWalletReturn(null);
      setNotice(
        "Wallet connected.",
      );
      await refresh();
    });
  }
  function thesisDefinition(): ThesisDefinition {
    const collateralUsdMicros = usdMicros(collateral);
    const leverageBps = parseLeverageBps(leverage);
    const groups = [...entry.conditions, ...exit.conditions, ...(addEnabled ? add.conditions : []), ...(trimEnabled ? trim.conditions : [])];
    return thesisSchema.parse({ name, market, direction, entry, exit,
      ...(addEnabled ? { add: { group: add, notionalUsdMicros: usdMicros(addAmount) } } : {}),
      ...(trimEnabled ? { trim: { group: trim, bps: Number(thresholdValue(trimPercent, 2, false)) } } : {}),
      indexVersions: [...new Set(groups.filter(condition => condition.kind === "index").map(condition => condition.key))],
      collateralUsdMicros, leverageBps, notionalUsdMicros: entryNotional ? usdMicros(entryNotional) : (BigInt(collateralUsdMicros) * BigInt(leverageBps) / 10000n).toString(),
    });
  }
  function changeSizing(next: { collateral?: string; leverage?: string; notional?: string }) {
    const nextCollateral = next.collateral ?? collateral, nextLeverage = next.leverage ?? leverage, nextNotional = next.notional ?? entryNotional;
    const previousExposure = exposureMicros(collateral, leverage, entryNotional), nextExposure = exposureMicros(nextCollateral, nextLeverage, nextNotional);
    const previousUsd = previousExposure ? usdInput(previousExposure) : "", nextUsd = nextExposure ? usdInput(nextExposure) : "";
    setPolicyInputs(previous => ({ ...previous,
      margin: !previous.margin || previous.margin === collateral ? nextCollateral : previous.margin,
      leverage: !previous.leverage || previous.leverage === leverage ? nextLeverage : previous.leverage,
      perOrder: !previous.perOrder || previous.perOrder === previousUsd ? nextUsd : previous.perOrder,
      total: !previous.total || previous.total === previousUsd ? nextUsd : previous.total,
    }));
    setCollateral(nextCollateral); setLeverage(nextLeverage); setEntryNotional(nextNotional);
  }
  function selectPosition(symbol: string) {
    setMarket(symbol);
    const metadata = phoenixMarkets.find(item => item.symbol === symbol);
    if (metadata && Number(leverage) > metadata.maxLeverage) changeSizing({ leverage: String(metadata.maxLeverage) });
    setPolicyInputs(previous => ({ ...previous, minimum: "", maximum: "" }));
  }
  function nextBuilderStep() {
    setError(null);
    try {
      validateBuilderStep(builderStep, { name, market, eligibleMarkets: phoenixMarkets.filter(item => item.marketStatus === "active").map(item => item.symbol), entry, exit,
        ...(builderStep >= 2 ? { definition: thesisDefinition(), policy: policyInputs } : {}),
      }, Date.now());
      if (builderStep === 1) {
        const quote = phoenixMarkets.find(item => item.symbol === market);
        const freshPrice = quote?.valid && quote.receivedAt !== null && Date.now() - quote.receivedAt <= 10000 ? quote.markPriceUsdMicros : null;
        setPolicyInputs(previous => ({ ...previous,
          ...(freshPrice ? { minimum: previous.minimum || usdInput((BigInt(freshPrice) * 95n / 100n).toString()), maximum: previous.maximum || usdInput((BigInt(freshPrice) * 105n / 100n).toString()) } : {}),
        }));
      }
      setBuilderStep(builderStep === 0 ? 1 : builderStep === 1 ? 2 : 3);
    } catch (failure) { setError(errorMessage(failure)); }
  }
  async function saveThesis() {
    if (wizardProgress.kind !== "editing") return;
    if (!owner) { setWalletReturn("thesis"); open("wallet"); return; }
    await run(async () => {
      const definition = thesisDefinition();
      const policy = parsePolicyInputs(policyInputs, definition, Date.now());
      const saved = await request<{ thesis: SavedThesis }>("/theses", definition);
      setWizardProgress({ kind: "policy", thesis: saved.thesis, policy });
      await refresh();
    });
  }
  async function startNativeDemo() {
    if (!status?.localNativeSimulation) return;
    if (!owner) { setWalletReturn("demo"); open("wallet"); return; }
    await run(async () => {
      const preview = await request<ExamplePreview>("/example");
      if (!preview.ready || !preview.mark?.valid || Date.now() - preview.mark.receivedAt > 10000) throw new Error("Fresh native simulator observations are required.");
      const saved = await request<{ thesis: SavedThesis }>("/example", {});
      const definition = saved.thesis.definition;
      const quote = preview.mark.value;
      const values = { ...initialPolicyInputs(), total: usdInput(definition.notionalUsdMicros), perOrder: usdInput(definition.notionalUsdMicros), margin: usdInput(definition.collateralUsdMicros), leverage: String(definition.leverageBps / 10000), minimum: usdInput((BigInt(quote) * 95n / 100n).toString()), maximum: usdInput((BigInt(quote) * 105n / 100n).toString()) };
      setName(definition.name); setMarket(definition.market); setDirection(definition.direction); setEntry(definition.entry); setExit(definition.exit);
      setCollateral(usdInput(definition.collateralUsdMicros)); setLeverage(String(definition.leverageBps / 10000)); setEntryNotional(usdInput(definition.notionalUsdMicros)); setAddEnabled(false); setTrimEnabled(false); setPolicyInputs(values);
      setWizardProgress({ kind: "policy", thesis: saved.thesis, policy: parsePolicyInputs(values, definition, Date.now()) });
      setBuilderStep(3); setModal("thesis"); await refresh();
    });
  }
  async function saveIndex() {
    await run(async () => {
      if (!owner) { setWalletReturn("index"); open("wallet"); return; }
      const result = indexSchema.safeParse({ name: indexName, constituents });
      if (!result.success)
        throw new Error(result.error.issues.map((x) => x.message).join(". "));
      await refreshIndexQuotes();
      const saved = await request<{ index: SavedIndex }>("/indexes", {
        definition: result.data,
        ...(editingIndex ? { indexId: editingIndex } : {}),
      });
      setEditingIndex(null);
      if (indexCondition) {
        updateSignal(indexCondition, saved.index.versionId);
        setModal("thesis");
        setIndexCondition(null);
      } else {
        setModal(null);
        setView("Indexes");
      }
      setNotice("Index saved.");
      await refresh();
    });
  }
  async function search() {
    await run(async () => {
      const result = await request<{ markets: Market[]; error: string | null }>(
        "/search",
        { query },
      );
      setMarkets(current => [...new Map([...current, ...result.markets].map(market => [market.marketId, market])).values()]);
      setSearchIds(result.markets.map(market => market.marketId));
      setFeedError(result.error);
    });
  }
  const freshPhoenix = (m: PhoenixMarket) =>
    m.valid && m.receivedAt !== null && now - m.receivedAt <= 10000;
  const freshIndex = (index: SavedIndex) =>
    index.value.valid &&
    index.value.receivedAt !== undefined &&
    now - index.value.receivedAt <= 20000;
  const freshEvaluation = (thesis: SavedThesis) =>
    thesis.evaluatedAt !== undefined && now - thesis.evaluatedAt <= 10000;
  const indexPreview = computeIndex({ definition: { name: indexName || "Preview", constituents }, observations: new Map(markets.filter(item => item.probabilityBps !== null && item.receivedAt !== null).map(item => [item.marketId, { source: "jupiter" as const, key: item.marketId, value: item.probabilityBps ?? "0", receivedAt: item.receivedAt ?? 0, providerAt: item.providerAt, valid: predictionIsFresh(item, Date.now()) }])), now });
  const exampleCard = (<section className="example-thesis">
            <div className="example-copy"><span className="eyebrow">AN EVENT-DRIVEN THESIS</span><h2>{example?.name ?? "BTC downside hedge"}</h2><p>Short BTC only when prediction odds and price confirm downside risk.</p><span className="simulation-label">Simulated execution · {status?.localNativeSimulation ? "controlled signals" : "live signals where available"}</span></div>
            <div className="example-signals">{(example?.constituents ?? []).map(item => { const prediction = markets.find(market => market.marketId === item.marketId) ?? example?.markets.find(market => market.marketId === item.marketId); const fresh = prediction ? predictionIsFresh(prediction, Date.now()) : false; return <div key={item.marketId}><span>{prediction ? marketLabel(prediction) : "Prediction unavailable"}</span><strong>{fresh && prediction ? `${units(prediction.probabilityBps)}%` : "Unknown"}</strong><small>{item.weightBps / 100}% weight</small></div>; })}<div><span>BTC mark</span><strong>{example?.mark && now - example.mark.receivedAt <= 10000 && example.mark.valid ? `$${units(example.mark.value, 1000000)}` : "Unknown"}</strong><small>{status?.localNativeSimulation ? "Native simulator" : "Phoenix"}</small></div></div>
            <button className="text-button" onClick={() => open("demo")}>See how this thesis works →</button>
          </section>);
  let wizardReview: { definition: ThesisDefinition; policy: ExecutionPolicy } | null = null;
  if (modal === "thesis" && builderStep === 3) {
    if (wizardProgress.kind !== "editing") wizardReview = { definition: wizardProgress.thesis.definition, policy: wizardProgress.policy };
    else { try { const definition = thesisDefinition(); wizardReview = { definition, policy: parsePolicyInputs(policyInputs, definition, Date.now()) }; } catch { wizardReview = null; } }
  }
  const nav: View[] = ["Overview", "Theses", "Explore"];
  const inThesisWorkspace = ["Theses", "Indexes", "History"].includes(view);
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <aside className="sidebar">
        <a href="/" className="brand" aria-label="Eventual home">
          <span className="brand-symbol">
            e<span>·</span>
          </span>
          eventual<span className="brand-period">.</span>
        </a>
        <nav aria-label="Main navigation">
          {nav.map((item) => (
            <button
              key={item}
              className={view === item || item === "Theses" && inThesisWorkspace ? "nav-item active" : "nav-item"}
              onClick={() => setView(item)}
              aria-current={view === item || item === "Theses" && inThesisWorkspace ? "page" : undefined}
            >
              <Icon name={item} />
              {item}
              {item === "Theses" && theses.length > 0 && (
                <span className="count">{theses.length}</span>
              )}
            </button>
          ))}
        </nav>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div className="topbar-actions">
            <button className="icon-button" aria-label="Connection status" title="Connection status" onClick={() => setView("Integration")}><Icon name="Integration" /></button>

            <button
              className="wallet-button"
              onClick={() =>
                owner
                  ? void run(async () => {
                      await request("/auth/logout", {});
                      await refresh();
                      setNotice(
                        "Signed out. Delegation is unchanged.",
                      );
                    })
                  : open("wallet")
              }
            >
              <Icon name="wallet" size={17} />
              {owner
                ? `${owner.slice(0, 4)}…${owner.slice(-4)} · Sign out`
                : "Connect wallet"}
            </button>
          </div>
        </header>
        <main id="main">
          <div className="page-heading">
            <div>
              <h1>
                {view === "Overview"
                  ? "Trade your thesis, not just the price."
                  : view === "Indexes"
                    ? "Indexes."
                    : view === "Theses"
                      ? "Your theses."
                      : view === "Explore" ? "Explore markets."
                      : view === "History"
                          ? "Execution history."
                          : "System status."}
              </h1>
              <p>
                {view === "Overview"
                  ? "Turn real-world probabilities into automated perpetual trades."
                  : view === "Indexes"
                    ? "Weighted prediction signals. A 0–100 expectation score."
                    : view === "Theses"
                      ? "Your view. Your limits. Autonomous execution."
                      : view === "Explore" ? "Find the events and markets behind your next thesis."
                      : view === "History"
                          ? "Triggers, policies and execution history."
                          : "Connection health and execution readiness."}
              </p>
            </div>
            <div className="heading-actions"><button
              className="primary-button"
              onClick={() => open(view === "Indexes" ? "index" : "thesis")}
            >
              <Icon name="plus" size={17} />
              {view === "Indexes" ? "Create index" : "Create Thesis"}
            </button>{view === "Overview" && <button className="secondary-button" onClick={() => open("demo")}>Try Demo <span aria-hidden="true">↗</span></button>}</div>
          </div>
          {inThesisWorkspace && <nav className="workspace-tabs" aria-label="Thesis workspace">{(["Theses", "Indexes", "History"] satisfies View[]).map(item => <button key={item} className={view === item ? "active" : ""} aria-current={view === item ? "page" : undefined} onClick={() => setView(item)}>{item === "Theses" ? "Strategies" : item}</button>)}</nav>}
          {status?.localNativeSimulation && <div className="simulation-banner" role="status"><strong>{status.hostedNativeSimulation ? 'NATIVE SIMULATION' : 'LOCAL SIMULATION'}</strong><span>Test USDC · controlled signals · native fills</span>{status.hostedNativeSimulation && <><span>Resets after 15 min without actions or on restart</span><button className="text-button" disabled={busy} onClick={()=>void run(async()=>{await request('/demo/reset',{});window.location.reload();})}>Reset demo</button></>}</div>}
          {(view === "Overview" || view === "Theses" && theses.length === 0) && <p className="journey-steps">Build a thesis <span aria-hidden="true">→</span> Approve limits <span aria-hidden="true">→</span> Fund USDC & delegate <span aria-hidden="true">→</span> Arm</p>}
          {status?.localNativeSimulation && owner && <div className="demo-controls"><strong>Controlled signals</strong><button className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{await request("/demo/fire",{phase:"entry"});await refresh();})}>Fire Now · entry signal</button><button className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{await request("/demo/fire",{phase:"exit"});await refresh();})}>Fire Now · exit signal</button><button className="text-button" onClick={()=>void run(async()=>{await request("/demo/fire",{phase:"stale"});await refresh();})}>Test stale data</button><button className="text-button" onClick={()=>void run(async()=>{for(const wallet of getWallets().get().filter(item=>item.name === demoWalletName)){const feature=wallet.features["standard:disconnect"];if(feature && typeof feature === 'object' && 'disconnect' in feature && typeof feature.disconnect === 'function')await feature.disconnect();}setNotice("Wallet signer disconnected. The authorized server worker continues.");})}>Disconnect signer</button></div>}
          {notice && (
            <div className="notice" role="status">
              <span>{notice}</span>
              <button
                className="icon-button"
                aria-label="Dismiss notification"
                onClick={() => setNotice(null)}
              >
                <Icon name="close" size={16} />
              </button>
            </div>
          )}
          {feedError && view !== "Overview" && (
            <div className="feed-error" role="status">
              {feedError}
            </div>
          )}
          {error && !modal && (
            <div className="error-banner" role="alert">
              {error}
            </div>
          )}
          {status && !status.executionEnabled && !status.localNativeSimulation && <div className="safety-banner">
            <Icon name="shield" size={18} />
            <div>
              <strong>{status?.localNativeSimulation ? "Local native execution only." : "Execution unavailable."}</strong>
              <span>{status?.localNativeSimulation ? " Test USDC, no mainnet funds." : " Server configuration required."}</span>
            </div>
            <button onClick={() => setView("Integration")}>View checks</button>
          </div>}
          {view === "Overview" && (!owner || theses.length === 0) && exampleCard}
          {(view === "Theses" || view === "Overview") && (
            <section className="workspace-section">
              <div className="section-heading">
                <h2>
                  {view === "Overview" ? "Your theses" : "Strategies"}{" "}
                  <span className="muted">{theses.length}</span>
                </h2>
                {view === "Overview" && theses.length > 0 && <button className="text-button" onClick={() => setView("Theses")}>View all</button>}
              </div>
              {!owner ? (
                <Empty title="Build your first thesis">
                  <p>
                    Connect your wallet to save a thesis and authorize execution.
                  </p>
                  <button
                    className="secondary-button"
                    onClick={() => open("wallet")}
                  >
                    Connect wallet
                  </button>
                </Empty>
              ) : theses.length === 0 ? (
                <Empty title="No theses yet">
                  <p>
                    Turn a market view into an explicit entry and exit. Your
                    first draft stays inactive.
                  </p>
                  <button
                    className="secondary-button"
                    onClick={() => open("thesis")}
                  >
                    Create a draft
                  </button>
                </Empty>
              ) : (
                <div className="thesis-list">
                  {(view === "Overview" ? [...theses].sort((a, b) => thesisPriority(a) - thesisPriority(b)).slice(0, 3) : theses).map((t) => (
                    <article className="saved-thesis" key={t.id}>
                      <div className="saved-thesis-top">
                        <span className="outline-badge">{thesisStatus(t.state)}</span>{status?.localNativeSimulation && <span className="simulation-label">Simulation</span>}

                      </div>
                      <h3>{t.definition.name}</h3>
                      {["DRAFT","ARMED","ENTRY_PENDING","POSITION_OPEN","ADJUST_PENDING","EXIT_PENDING","COMPLETED"].includes(t.state) && <div className="thesis-progress" aria-label="Execution progress">{["Draft", "Monitoring", "Position", "Completed"].map((label, index) => { const stage = ["COMPLETED"].includes(t.state) ? 3 : ["POSITION_OPEN","ADJUST_PENDING","EXIT_PENDING"].includes(t.state) ? 2 : ["ARMED","ENTRY_PENDING"].includes(t.state) ? 1 : 0; return <span key={label} className={index <= stage ? "complete" : ""}>{label}</span>; })}</div>}
                      <p>
                        <span
                          className={
                            t.definition.direction === "long"
                              ? "lime-text"
                              : "coral-text"
                          }
                        >
                          {t.definition.direction.toUpperCase()}
                        </span>{" "}
                        {t.definition.market}{" "}
                        <span className="muted">
                          · {t.definition.leverageBps / 10000}× leverage
                        </span>
                      </p>
                      <div className="thesis-money">
                        <div>
                          <span>Collateral</span>
                          <strong>
                            ${units(t.definition.collateralUsdMicros, 1000000)}
                          </strong>
                        </div>
                        <div>
                          <span>Notional</span>
                          <strong>
                            ${units(t.definition.notionalUsdMicros, 1000000)}
                          </strong>
                        </div>
                      </div>
                      {[
                        {
                          label: "ENTRY",
                          group: t.definition.entry,
                          status: t.entryStatus,
                        },
                        {
                          label: "REDUCE-ONLY EXIT",
                          group: t.definition.exit,
                          status: t.exitStatus,
                        },
                      ].map((rule) => (
                        <div className="saved-condition" key={rule.label}>
                          <span>
                            {rule.label}{rule.group.conditions.length > 1 ? ` · ${rule.group.operator === "AND" ? "All conditions" : "Any condition"}` : ""} ·{" "}
                            {freshEvaluation(t)
                              ? rule.status?.truth === "true" ? "Met" : rule.status?.truth === "false" ? "Not met" : "Unknown"
                              : "Unknown"}
                          </span>
                          {rule.group.conditions.map((c, i) => (
                            <p key={i}>
                              <span>
                                {c.kind === "mark"
                                  ? c.key
                                  : c.kind === "index"
                                    ? (indexes.find(
                                        (x) => x.versionId === c.key,
                                      )?.definition.name ?? "Index unavailable")
                                    : marketLabel(markets.find((m) => m.marketId === c.key) ?? { title: "Market unavailable" })}
                                <br />
                                <em>
                                  {c.measure === "level"
                                    ? ""
                                    : `${c.measure === "relative_change" ? "Relative change" : "Point change"} / ${(c.windowMs ?? 0) / 60000} min`}{" "}
                                  {c.operator === "gte" ? "≥" : "≤"}{" "}
                                  {thresholdInput(c.threshold, c.kind === "mark" && c.measure === "level" ? 6 : 2)}{" "}
                                  {c.kind === "mark" && c.measure === "level"
                                    ? "USD"
                                    : c.measure === "relative_change" || c.kind === "probability" && c.measure === "level" ? "%" : "points"}
                                </em>
                              </span>
                              <small className={freshEvaluation(t) && rule.status?.conditions[i]?.truth === "true" ? "lime-text" : "amber-text"}>
                                {freshEvaluation(t)
                                  ? rule.status?.conditions[i]?.truth === "true" ? "Met" : rule.status?.conditions[i]?.truth === "false" ? "Not met" : "Unknown"
                                  : "Unknown"}
                                {freshEvaluation(t) && rule.status?.conditions[i]?.value !== undefined && <b>{thresholdInput(rule.status.conditions[i]?.value ?? "", c.kind === "mark" && c.measure === "level" ? 6 : 2)} {c.kind === "mark" && c.measure === "level" ? "USD" : c.kind === "index" ? "pts" : c.measure === "change" ? "pp" : "%"}</b>}
                              </small>
                            </p>
                          ))}
                        </div>
                      ))}
                      {["ARMED","POSITION_OPEN"].includes(t.state) && <p className="next-trigger">Next · {t.state === "ARMED" ? "Entry conditions" : "Reduce-only exit conditions"}</p>}
                      <p className="position-quantity">Position <strong>{executions.find(item=>item.thesisId===t.id)?.market ? decimalLots(t.actualPositionLots ?? "0",executions.find(item=>item.thesisId===t.id)?.market?.baseLotsDecimals ?? 0) : t.actualPositionLots ?? "0"} {executions.find(item=>item.thesisId===t.id)?.market || t.actualPositionLots === "0" ? t.definition.market : "lots"}</strong></p>{t.nativePosition && <p className="fine-print">Position checked {age(t.nativePosition.receivedAt)}{now-t.nativePosition.receivedAt>10000?" · STALE":""}</p>}
                      <p className="fine-print">
                        Conditions updated {age(t.evaluatedAt)}.
                      </p>
                      {t.state === "PAUSED" && (t.actualPositionLots ?? "0") !== "0" && <p className="fine-print amber-text">Execution is paused. Your open position needs manual management.</p>}
                      {t.lastBlock && !["COMPLETED","CANCELLED"].includes(t.state) && <p className="fine-print amber-text">Last block · {t.lastBlock.reason} · {age(t.lastBlock.at)}</p>}
                      <div className="button-row">
                        <button
                          className="secondary-button"
                          disabled={!["DRAFT", "PAUSED"].includes(t.state)}
                          onClick={() => {
                            setPolicyThesis(t);
                            open("policy");
                          }}
                        >
                          Review policy
                        </button>
                        <button className="secondary-button" onClick={() => { setPolicyThesis(t); open("owner-operations"); }}>Funding & access</button>
                        {status?.executionEnabled && ["DRAFT","PAUSED"].includes(t.state) && (t.actualPositionLots ?? "0") === "0" && <button className="primary-button" disabled={busy} onClick={()=>void run(async()=>{await request(`/theses/${t.id}/arm`,{});await refresh();})}>{status?.localNativeSimulation ? "Arm simulation" : "Arm thesis"}</button>}
                        <button className="text-button" onClick={() => setView("History")}>History</button>
                        {[
                          "ARMED",
                          "BLOCKED",
                          "POSITION_OPEN",
                          "REQUIRES_ATTENTION",
                        ].includes(t.state) && (
                          <button
                            className="text-button"
                            onClick={() =>
                              void run(async () => {
                                await request(`/theses/${t.id}/pause`, {});
                                await refresh();
                              })
                            }
                          >
                            Pause thesis
                          </button>
                        )}
                        {t.state === "DRAFT" && (
                          <button
                            className="text-button"
                            onClick={() =>
                              void run(async () => {
                                await request(`/theses/${t.id}/cancel`, {});
                                await refresh();
                              })
                            }
                          >
                            Cancel draft
                          </button>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}
          {view === "Overview" && owner && theses.length > 0 && exampleCard}
          {view === "Overview" && <details className="price-context"><summary>Market prices</summary>
                  <div className="price-ticker compact-ticker">
                    {phoenixMarkets.filter(item => item.marketStatus === "active").map(m => (
                      <button key={m.symbol} aria-pressed={selectedMarket?.marketId === m.symbol} onClick={() => {
                        setObservations([]);
                        setSelectedMarket({ marketId: m.symbol, title: `${m.symbol} · Mark price`, status: m.marketStatus, probabilityBps: null, valid: m.valid, receivedAt: m.receivedAt, providerAt: null });
                      }}>
                        <span>{m.symbol}<small>PERP</small></span>
                        <strong>{m.markPriceUsdMicros ? `$${units(m.markPriceUsdMicros, 1000000)}` : "—"}</strong>
                        <span className={freshPhoenix(m) ? "lime-text" : "amber-text"}>{freshPhoenix(m) ? "Fresh" : "Stale"} · {age(m.receivedAt)}</span>
                      </button>
                    ))}
                  </div>
                  <ObservationChart key={selectedMarket?.marketId} observations={observations} />
          </details>}
          {view === "Indexes" && (
            <section className="workspace-section">
              {indexes.length ? (
                <div className="thesis-list">
                  {indexes.map((x) => (
                    <article className="saved-thesis" key={x.versionId}>
                      <span className="outline-badge">
                        IMMUTABLE · V{x.version}
                      </span>
                      <h3>{x.definition.name}</h3>
                      <p className="index-score">
                        {freshIndex(x) ? units(x.value.value ?? null) : "—"}
                        <small> / 100 expectation</small>
                      </p>
                      {x.definition.constituents.map((c) => (
                        <div className="feed-row" key={c.marketId}>
                          <span>
                            {c.inverted ? "NO · " : "YES · "}
                            {marketLabel(markets.find((m) => m.marketId === c.marketId) ?? { title: "Market unavailable" })}
                          </span>
                          <strong>{c.weightBps / 100}%</strong>
                        </div>
                      ))}
                      <p className="fine-print">
                        {freshIndex(x)
                          ? "Every prediction market has a fresh quote."
                          : x.value.valid
                            ? "The index needs fresh prediction quotes."
                            : (x.value.reason ??
                              "Suspended until every prediction market has a fresh quote.")}
                      </p>
                      <button
                        className="text-button"
                        onClick={() => {
                          setEditingIndex(x.id);
                          setIndexName(x.definition.name);
                          setConstituents(x.definition.constituents);
                          setError(null);
                          setModal("index");
                        }}
                      >
                        Edit as a new version
                      </button>
                    </article>
                  ))}
                </div>
              ) : (
                <Empty
                  title={
                    owner
                      ? "No indexes created"
                      : "Authenticate to build your index"
                  }
                  icon="Indexes"
                >
                  <p>
                    Build a signal that reflects how you see an event unfolding.
                  </p>
                  <button
                    className="secondary-button"
                    onClick={() => open(owner ? "index" : "wallet")}
                  >
                    {owner ? "Create index" : "Authenticate wallet"}
                  </button>
                </Empty>
              )}
            </section>
          )}
          {view === "Explore" && <section className="explore-workspace">
            <div className="segmented-control" aria-label="Market type"><button className={exploreTab === "perpetuals" ? "active" : ""} onClick={() => { setExploreTab("perpetuals"); setQuery(""); }}>Perpetuals</button><button className={exploreTab === "predictions" ? "active" : ""} onClick={() => { setExploreTab("predictions"); setQuery(""); setSearchIds(null); }}>Prediction markets</button></div>
            {exploreTab === "perpetuals" ? <>
              <label className="explore-search">Find a perpetual<input type="search" placeholder="Search market name or symbol" value={query} onChange={event => setQuery(event.target.value)} /></label>
              <div className="perpetual-grid">{phoenixMarkets.filter(item => `${item.symbol} ${item.name}`.toLowerCase().includes(query.toLowerCase())).map(item => <article className="perpetual-card" key={item.symbol}><header><h3>{item.symbol}</h3><span className={freshPhoenix(item) ? "lime-text" : "muted"}>{freshPhoenix(item) ? "Fresh" : "Price unavailable"}</span></header><p>{item.name}</p><strong>{freshPhoenix(item) && item.markPriceUsdMicros ? `$${units(item.markPriceUsdMicros, 1000000)}` : "—"}</strong><div className="market-meta"><span>Up to {item.maxLeverage}×</span><span>{item.marketStatus}</span></div><button className="secondary-button" disabled={item.marketStatus !== "active"} onClick={() => { open("thesis"); selectPosition(item.symbol); setBuilderStep(0); }}>Create thesis</button></article>)}</div>
              {!phoenixMarkets.length && <p className="fine-print">Perpetual market metadata is unavailable. Refresh when the connection recovers.</p>}
            </> : <>
              <form
                className="search-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void search();
                }}
              >
                <label htmlFor="market-search">Discover a prediction</label>
                <div>
                  <input
                    id="market-search"
                    value={query}
                    disabled={busy}
                    onChange={(e) => { setQuery(e.target.value); if (!e.target.value.trim()) setSearchIds(null); }}
                    placeholder="Search events, outcomes, or a topic"
                    maxLength={100}
                  />
                  <button
                    className="secondary-button"
                    disabled={busy || !query.trim()}
                  >
                    {busy ? "Searching…" : "Search"}
                  </button>
                </div>
              </form>
              <label className="category-filter">Category<select value={topic} onChange={event => setTopic(event.target.value)}>{["All", ...new Set(markets.map(item => item.category || "Uncategorized"))].map(item => <option key={item} value={item}>{item === "All" ? "All categories" : item.charAt(0).toUpperCase() + item.slice(1)}</option>)}</select></label>
              <MarketTable
                key={searchIds?.join(',') ?? 'all'}
                markets={(searchIds ? markets.filter(market => searchIds.includes(market.marketId)) : markets).filter(item => topic === "All" || (item.category || "Uncategorized") === topic)}
                paginate
                loading={loading}
                error={feedError}
                searched={searchIds !== null}
                onSelect={prediction => { open("thesis"); setEntry({ operator: "AND", conditions: [{ kind: "probability", key: prediction.marketId, measure: "level", operator: "gte", threshold: "6500" }] }); setBuilderStep(0); }}
              />            </>}
          </section>}
          {view === "History" && (
            <section className="workspace-section">

              <ExecutionHistory executions={executions} labels={new Map([...markets.map(item=>[item.marketId,marketLabel(item)] satisfies [string,string]),...indexes.map(item=>[item.versionId,item.definition.name] satisfies [string,string])])} />
              {history.length ? (
                <details><summary>Account and policy activity</summary><div className="audit-list">
                  {history.map((item, i) => {
                    const summary = activitySummary(item.kind ?? item.event ?? item.type ?? 'Activity recorded', item.detail);
                    return (
                    <div key={item.id ?? i}>
                      <Icon name="History" />
                      <div>
                        <strong>
                          {summary.title}
                        </strong>
                        {summary.detail && <p>{summary.detail}</p>}
                      </div>
                      <time>
                        {item.createdAt || item.created_at || item.at
                          ? new Date(
                              item.createdAt ?? item.created_at ?? item.at!,
                            ).toLocaleString()
                          : "Time unavailable"}
                      </time>
                    </div>
                  );})}
                </div></details>
              ) : (
                <Empty
                  title={
                    owner
                      ? "No executions yet"
                      : "Connect to view history"
                  }
                  icon="History"
                >
                  <p>
                    {owner
                      ? "Your confirmed trades will appear here."
                      : "Connect your wallet to view activity."}
                  </p>
                </Empty>
              )}
            </section>
          )}
          {view === "Integration" && (
            <>
              <section className="workspace-section">
                <div className="section-heading">
                  <h2>Connections & execution</h2>
                  <span className="outline-badge amber-text">
                    {status?.localNativeSimulation ? "SIMULATION" : status?.executionEnabled ? "MAINNET" : "UNAVAILABLE"}
                  </span>
                </div>
                <div className="checks">
                  {(
                    status?.checks ?? [
                      {
                        id: "api",
                        label: "API connection",
                        status: "blocked",
                        detail: feedError ?? "Checking the local server.",
                      },
                    ]
                  ).map((c) => (
                    <div key={c.id}>
                      <span
                        className={
                          c.status === "ready"
                            ? "check-state ready"
                            : "check-state"
                        }
                      >
                        {c.status === "ready" ? "✓" : "!"}
                      </span>
                      <div>
                        <h3>{c.label}</h3>
                        <details><summary>Details</summary><p>{c.detail}</p></details>
                      </div>
                      <span className="mono muted">
                        {c.status.toUpperCase()}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
              <AccountInspection key={owner ?? "guest"} authenticated={Boolean(owner)} configured={Boolean(status?.rpcConfigured)} inspect={input => request("/phoenix/account-inspection", input)} />

              <section className="simulation-panel">
                <div>
                  <span className="section-kicker">
                    CONDITION TESTER
                  </span>
                  <h2>Inspect a condition.</h2>
                  <p>
                    Test a probability condition without executing a trade.
                  </p>
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (
                      !/^\d+$/.test(simulationValue) ||
                      Number(simulationValue) > 10000
                    ) {
                      setSimulationResult(
                        "Use an integer between 0 and 10,000 bps.",
                      );
                      return;
                    }
                    const now = Date.now();
                    const group: ConditionGroup = {
                      operator: "AND",
                      conditions: [
                        {
                          kind: "probability",
                          key: "simulation:signal",
                          measure: "level",
                          operator: "gte",
                          threshold: "6500",
                        },
                      ],
                    };
                    const observation: Observation = {
                      key: "simulation:signal",
                      source: "jupiter",
                      value: simulationValue,
                      providerAt: null,
                      receivedAt: now,
                      valid: true,
                    };
                    const result = evaluateGroup({
                      group,
                      history: new Map([["simulation:signal", [observation]]]),
                      now,
                    });
                    setSimulationResult(
                      `SIMULATION ONLY · probability ≥ 6,500 bps is ${result.truth.toUpperCase()}. No order created.`,
                    );
                  }}
                >
                  <label>
                    Synthetic probability (bps)
                    <input name="simulation-probability"
                      value={simulationValue}
                      onChange={(e) => setSimulationValue(e.target.value)}
                      inputMode="numeric"
                    />
                  </label>
                  <button className="secondary-button">
                    Evaluate simulation
                  </button>
                </form>
                {simulationResult && (
                  <output role="status">{simulationResult}</output>
                )}
              </section>
            </>
          )}

        </main>
      </div>
      <dialog
        aria-labelledby="dialog-title"
        ref={dialog}
        className={
          modal === "wallet" ? "builder-dialog wallet-dialog" : modal === "thesis" ? "builder-dialog wizard-dialog" : "builder-dialog"
        }
        onCancel={event => { event.preventDefault(); closeModal(); }}
        onClick={(e) => {
          if (e.target === e.currentTarget) closeModal();
        }}
      >
        <div className="dialog-header">
          <div>
            <h2 id="dialog-title">
              {modal === "demo" ? "A thesis in action" : modal === "markets" ? "Find a prediction market" : modal === "owner-operations" ? "USDC & owner setup" : modal === "policy"
                ? "Execution policy"
                : modal === "wallet"
                  ? "Connect wallet"
                  : modal === "index"
                    ? "Create index"
                    : "Create thesis"}
            </h2>
            {modal !== "wallet" && <span className="environment-label">{modal === "demo" ? status?.localNativeSimulation ? "Native simulation" : "Read-only example" : status?.localNativeSimulation ? "Simulation" : status?.mode === "live" ? "Mainnet" : "Connecting"}</span>}
          </div>
          <button
            className="icon-button"
            onClick={closeModal}
            disabled={busy && (modal === "thesis" || modal === "index")}
            aria-label={modal === "markets" || modal === "index" && indexCondition || modal === "wallet" && walletReturn ? "Back to builder" : "Close dialog"}
          >
            <Icon name={modal === "markets" || modal === "index" && indexCondition || modal === "wallet" && walletReturn ? "back" : "close"} />
          </button>
        </div>
        {error && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}
        {modal === "policy" && policyThesis && owner && (
          <PolicyReview
            key={`${owner}:${policyThesis.id}`}
            thesis={policyThesis}
            {...(phoenixMarkets.find(item=>item.symbol===policyThesis.definition.market)?.markPriceUsdMicros ? {markPriceUsdMicros:phoenixMarkets.find(item=>item.symbol===policyThesis.definition.market)?.markPriceUsdMicros ?? undefined}:{})}
            owner={owner}
            request={request}
            onSaved={() => {
              setNotice(
                "Policy signed. Fund and delegate next.",
              );
              void refresh();
              setModal("owner-operations");
            }}
          />
        )}
        {modal === "owner-operations" && policyThesis && owner && <OwnerOperations key={`${owner}:${policyThesis.id}`} thesisId={policyThesis.id} request={request} localNativeSimulation={status?.localNativeSimulation === true} collateralUsdcAtoms={policyThesis.definition.collateralUsdMicros} />}
        {modal === "wallet" && (
          <div className="wallet-content">
            <p>
              Sign in with your Solana wallet. Authentication never moves funds.
            </p>
            {wallets
              .filter(w => "solana:signMessage" in w.features && (!status?.localNativeSimulation || w.name === demoWalletName))
              .map((w) => (
                <button
                  className="wallet-choice"
                  key={w.name}
                  disabled={busy}
                  onClick={() => void authenticate(w)}
                >
                  {w.name}
                  <span>
                    {busy ? "Waiting for wallet…" : "Connect & authenticate"}
                  </span>
                </button>
              ))}
            {wallets.every((w) => !("solana:signMessage" in w.features)) && (
              <div className="wallet-unavailable">
                <Icon name="wallet" size={28} />
                <h3>No compatible wallet detected</h3>
                <p>
                  Open this app in a browser with a Wallet Standard Solana
                  wallet installed, then return here.
                </p>
              </div>
            )}
            <p className="fine-print">
              Eventual never asks for your recovery phrase or owner private key.
            </p>
          </div>
        )}
        {modal === "thesis" && <div className="thesis-wizard">
          <ol className="wizard-steps" aria-label="Thesis setup steps">{builderSteps.map((step, index) => <li key={step} className={builderStep === index ? "active" : builderStep > index ? "complete" : ""} aria-current={builderStep === index ? "step" : undefined}><span>{index + 1}</span>{step}</li>)}</ol>
          <div className="wizard-step-body">
            {builderStep === 0 && <section><div className="step-intro"><h3>What position expresses your view?</h3><p>Choose an eligible Phoenix perpetual and give your thesis a name.</p></div>
              <label>Thesis name<input name="thesis-name" value={name} onChange={event => setName(event.target.value)} placeholder="e.g. Bitcoin downside confirmation" maxLength={100} autoFocus /></label>
              <div className="direction-control" aria-label="Direction"><button type="button" aria-pressed={direction === "long"} className={direction === "long" ? "active long" : ""} onClick={() => setDirection("long")}>Long <span>Price rises</span></button><button type="button" aria-pressed={direction === "short"} className={direction === "short" ? "active short" : ""} onClick={() => setDirection("short")}>Short <span>Price falls</span></button></div>
              <label>Perpetual market<input name="position-market-search" type="search" value={marketSearch} onChange={event => setMarketSearch(event.target.value)} placeholder="Search name or symbol" /></label>
              {market && <p className="selected-market">Selected <strong>{market}</strong></p>}
              <div className="market-choices" role="radiogroup" aria-label="Phoenix perpetual market">{phoenixMarkets.filter(item => item.marketStatus === "active" && `${item.symbol} ${item.name}`.toLowerCase().includes(marketSearch.toLowerCase())).map(item => <label className={market === item.symbol ? "market-choice selected" : "market-choice"} key={item.symbol}><input type="radio" name="thesis-market" value={item.symbol} checked={market === item.symbol} onChange={() => selectPosition(item.symbol)} /><span><strong>{item.symbol}</strong><small>{item.name}</small></span><span className="market-choice-price">{freshPhoenix(item) && item.markPriceUsdMicros ? `$${units(item.markPriceUsdMicros, 1000000)}` : "Awaiting price"}<small>Up to {item.maxLeverage}×</small></span></label>)}</div>
              {!phoenixMarkets.length && <p className="feed-error">Market metadata is unavailable. Reconnect before continuing.</p>}
            </section>}
            {builderStep === 1 && <section><div className="step-intro"><h3>When should your thesis act?</h3><p>Entry opens once. Exit activates only after an actual fill and always reduces exposure.</p></div><div className="wizard-condition-grid">
              <ConditionEditor
                label="Entry condition"
                group={entry}
                onFindMarket={index => findMarket({ kind: "condition", condition: { group: "entry", index } })}
                onCreateIndex={index => createSignalIndex({ group: "entry", index })}
                onChange={setEntry}
                markets={markets}
                indexes={indexes}
                phoenixMarkets={phoenixMarkets}
                history={conditionHistory}
                now={now}
              />
              <ConditionEditor
                label="Exit condition · reduce-only"
                group={exit}
                onFindMarket={index => findMarket({ kind: "condition", condition: { group: "exit", index } })}
                onCreateIndex={index => createSignalIndex({ group: "exit", index })}
                onChange={setExit}
                markets={markets}
                indexes={indexes}
                phoenixMarkets={phoenixMarkets}
                history={conditionHistory}
                now={now}
              />
              </div>
              <details className="advanced-options adjustment-builder"><summary>Add & trim rules · optional</summary><label><input name="add-enabled" type="checkbox" checked={addEnabled} onChange={e=>setAddEnabled(e.target.checked)}/> Add exposure once</label>{addEnabled && <><label>Add notional · USD<input name="add-notional" inputMode="decimal" value={addAmount} onChange={e=>setAddAmount(e.target.value)}/></label><ConditionEditor onFindMarket={index => findMarket({ kind: "condition", condition: { group: "add", index } })} onCreateIndex={index => createSignalIndex({ group: "add", index })} label="Add condition" group={add} onChange={setAdd} markets={markets} indexes={indexes} phoenixMarkets={phoenixMarkets} history={conditionHistory} now={now}/></>}<label><input name="trim-enabled" type="checkbox" checked={trimEnabled} onChange={e=>setTrimEnabled(e.target.checked)}/> Trim position once · reduce-only</label>{trimEnabled && <><label>Position to trim · %<input name="trim-percent" inputMode="decimal" value={trimPercent} onChange={e=>setTrimPercent(e.target.value)}/></label><ConditionEditor onFindMarket={index => findMarket({ kind: "condition", condition: { group: "trim", index } })} onCreateIndex={index => createSignalIndex({ group: "trim", index })} label="Trim condition" group={trim} onChange={setTrim} markets={markets} indexes={indexes} phoenixMarkets={phoenixMarkets} history={conditionHistory} now={now}/></>}</details>
            </section>}
            {builderStep === 2 && <section><div className="step-intro"><h3>Set the boundaries.</h3><p>USDC is collateral. Leverage determines exposure; both remain subject to your signed limits.</p></div>
              <div className="form-grid"><label>Collateral · USDC<input name="collateral" inputMode="decimal" value={collateral} onChange={event => changeSizing({ collateral: event.target.value })} placeholder="0.00" /></label><label>Leverage · ×<input name="leverage" inputMode="decimal" value={leverage} onChange={event => changeSizing({ leverage: event.target.value })} /></label></div>
              <label>Entry notional · USD<input name="entry-notional" inputMode="decimal" value={entryNotional} onChange={event => changeSizing({ notional: event.target.value })} placeholder="Defaults to collateral × leverage" /></label>
              <div className="exposure-preview"><span>Position exposure</span><strong>{exposureMicros(collateral, leverage, entryNotional) ? `$${usdInput(exposureMicros(collateral, leverage, entryNotional) ?? "0")}` : "—"}</strong></div>
              <PolicyFields values={policyInputs} onChange={setPolicyInputs} />
            </section>}
            {builderStep === 3 && <section className="wizard-review">
              <div className="step-intro"><h3>{wizardProgress.kind === "editing" ? "Review your thesis." : wizardProgress.kind === "policy" ? "Authorize your limits." : "Fund, delegate and activate."}</h3><p>{status?.localNativeSimulation ? "Isolated native simulation. Test USDC only." : "Solana mainnet. Review every wallet request before signing."}</p></div>
              {wizardReview && <details className="thesis-review-details" open={wizardProgress.kind === "editing"}><summary>Thesis summary</summary><ThesisSummary definition={wizardReview.definition} policy={wizardReview.policy} labels={new Map([...markets.map(item => [item.marketId, marketLabel(item)] satisfies [string, string]), ...indexes.map(item => [item.versionId, item.definition.name] satisfies [string, string])])} /></details>}
              {wizardProgress.kind === "editing" && !wizardReview && <div className="error-banner" role="alert">Your limits are incomplete or have expired. <button className="text-button" onClick={() => { setError(null); setBuilderStep(2); }}>Review limits</button></div>}
              {wizardProgress.kind === "editing" && <p className="fine-print">Next, save the draft and review the immutable policy. Funding and delegation require separate wallet transactions.</p>}
              {wizardProgress.kind === "policy" && owner && <PolicyReview key={wizardProgress.thesis.id} thesis={wizardProgress.thesis} owner={owner} request={request} initialPolicy={wizardProgress.policy} onSaved={policy => { setWizardProgress({ kind: "funding", thesis: wizardProgress.thesis, policy }); void refresh(); }} />}
              {wizardProgress.kind === "funding" && <><div className="setup-progress"><span className="complete">1 · Policy authorized</span><span>2 · Fund & delegate</span><span>3 · Activate</span></div><OwnerOperations thesisId={wizardProgress.thesis.id} request={request} localNativeSimulation={status?.localNativeSimulation === true} collateralUsdcAtoms={wizardProgress.thesis.definition.collateralUsdMicros} /><div className="activation-action"><p>Activation checks confirmed funding, native delegation, margin and your signed policy.</p><button className="primary-button" disabled={busy || !status?.executionEnabled} onClick={() => void run(async () => { await request(`/theses/${wizardProgress.thesis.id}/arm`, {}); setModal(null); setView("Theses"); setNotice(status?.localNativeSimulation ? "Simulation armed. Waiting for your conditions." : "Thesis armed. Waiting for your conditions."); await refresh(); })}>{status?.localNativeSimulation ? "Arm simulation" : "Activate thesis"}</button></div></>}
            </section>}
          </div>
          <div className="dialog-footer wizard-footer"><span>{wizardProgress.kind === "editing" ? "Draft · no execution authority yet" : "Saved draft · wallet approval required"}</span><div className="button-row">{builderStep > 0 && wizardProgress.kind === "editing" && <button className="secondary-button" disabled={busy} onClick={() => { setError(null); setBuilderStep(builderStep === 3 ? 2 : builderStep === 2 ? 1 : 0); }}>Back</button>}{builderStep < 3 ? <button className="primary-button" disabled={busy} onClick={nextBuilderStep}>Continue</button> : wizardProgress.kind === "editing" ? <button className="primary-button" disabled={busy || !wizardReview} onClick={() => void saveThesis()}>{busy ? "Saving…" : owner ? "Save & review policy" : "Connect wallet to continue"}</button> : <button className="text-button" onClick={() => { setModal(null); setView("Theses"); }}>Finish later</button>}</div></div>
        </div>}
        {modal === "demo" && <div className="builder-body demo-preview"><span className="simulation-label">SIMULATED EXECUTION</span><h3>{example?.name ?? "BTC downside hedge"}</h3><p>Combine a 50 / 30 / 20 weighted downside index, prediction odds and the BTC price. Entry opens once; exit reduces only the confirmed position.</p><ol><li>Index reaches 30 and the $40k outcome reaches 45%.</li><li>BTC also stays within the approved entry price.</li><li>A fall in the index to 20 triggers a reduce-only exit.</li></ol>{example?.reason && <p className="fine-print">{example.reason}</p>}{status?.localNativeSimulation ? <><p>Actual Phoenix transactions run in this isolated native simulator with test USDC.</p><button className="primary-button" disabled={busy || !example?.ready} onClick={() => void startNativeDemo()}>{owner ? "Start native demo" : "Connect demo wallet"}</button></> : <><p>This is a read-only example. No orders, balances or fills are simulated here. Run the native demo locally to observe execution.</p><code>pnpm demo</code><button className="secondary-button" onClick={() => { open("thesis"); setBuilderStep(0); }}>Build my own thesis</button></>}</div>}
        {modal === "markets" && <div className="builder-body">              <form
                className="search-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void search();
                }}
              >
                <label htmlFor="market-search">Discover a prediction</label>
                <div>
                  <input
                    id="market-search"
                    value={query}
                    disabled={busy}
                    onChange={(e) => { setQuery(e.target.value); if (!e.target.value.trim()) setSearchIds(null); }}
                    placeholder="Search events, outcomes, or a topic"
                    maxLength={100}
                  />
                  <button
                    className="secondary-button"
                    disabled={busy || !query.trim()}
                  >
                    {busy ? "Searching…" : "Search"}
                  </button>
                </div>
              </form>
              <MarketTable
                key={searchIds?.join(',') ?? 'all'}
                markets={searchIds ? markets.filter(market => searchIds.includes(market.marketId)) : markets}
                paginate
                loading={loading}
                error={feedError}
                searched={searchIds !== null}
                onSelect={chooseMarket}
              /></div>}
        {modal === "index" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveIndex();
            }}
          >
            <fieldset className="index-builder-fields" disabled={busy}><div className="builder-body">
              <label>
                Index name
                <input name="index-name"
                  value={indexName}
                  onChange={(e) => setIndexName(e.target.value)}
                  placeholder="Name the expectation you’re tracking"
                  maxLength={80}
                  required
                  autoFocus
                />
              </label>
              <p>
                Choose 2–4 active markets with fresh quotes.
              </p>
              {constituents.map((c, i) => (
                <fieldset className="index-constituent" key={i}>
                  <legend>Prediction market {i + 1}</legend>
                  <label>
                    Prediction market
                    <select name="constituent-market"
                      required
                      value={c.marketId}
                      onChange={(e) =>
                        setConstituents((cs) =>
                          cs.map((x, n) =>
                            n === i ? { ...x, marketId: e.target.value } : x,
                          ),
                        )
                      }
                    >
                      <option value="">Select an active market</option>
                      {markets
                        .filter(
                          (m) => predictionIsActive(m, Date.now()) || m.marketId === c.marketId,
                        )
                        .map((m) => (
                          <option key={m.marketId} value={m.marketId}>
                            {marketLabel(m)}
                          </option>
                        ))}
                    </select>
                  </label>
                  <button type="button" className="text-button signal-tool" onClick={() => findMarket({ kind: "constituent", index: i })}>Find a prediction market</button>
                  <div className="form-grid">
                    <WeightField key={`${editingIndex ?? "new"}:${i}`} value={c.weightBps} onChange={weightBps => setConstituents(items => items.map((item, index) => index === i ? { ...item, weightBps } : item))} />
                    <label>Outcome<select name="constituent-outcome" value={c.inverted ? "no" : "yes"} onChange={event => setConstituents(items => items.map((item, index) => index === i ? { ...item, inverted: event.target.value === "no" } : item))}><option value="yes">YES</option><option value="no">NO</option></select></label>
                  </div>
                  {constituents.length > 2 && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() =>
                        setConstituents((cs) => cs.filter((_, n) => n !== i))
                      }
                    >
                      Remove market
                    </button>
                  )}
                </fieldset>
              ))}
              {indexQuoteError && <p className="feed-error" role="status">{indexQuoteError}</p>}
              <div className="index-preview"><span>Expectation score</span><strong>{indexPreview.valid ? `${units(indexPreview.value)} / 100` : "Unavailable"}</strong><p>{indexPreview.valid ? "Weighted from current prediction quotes." : indexPreview.reason}</p></div>
              <div className="index-total"><button type="button" className="text-button" disabled={busy} onClick={() => void run(refreshIndexQuotes)}>Refresh quotes</button><button type="button" className="text-button" onClick={() => setConstituents(equalWeights(constituents))}>Equal weights</button>
                <button
                  className="text-button"
                  type="button"
                  disabled={constituents.length >= 4}
                  onClick={() =>
                    setConstituents((cs) => [
                      ...cs,
                      { marketId: "", weightBps: 1, inverted: false },
                    ])
                  }
                >
                  + Add market
                </button>
                <span
                  className={
                    constituents.reduce((sum, c) => sum + c.weightBps, 0) ===
                    10000
                      ? "lime-text"
                      : "amber-text"
                  }
                >
                  {thresholdInput(String(constituents.reduce((sum, c) => sum + c.weightBps, 0)), 2)} / 100%
                </span>
              </div>
              {markets.length === 0 && (
                <p className="error-banner">
                  Market discovery is unavailable. Index creation needs real
                  active market identities.
                </p>
              )}
              <details className="fine-print"><summary>How the score works</summary><p>The weighted score rounds down. Editing creates a new version; armed theses keep their original version.</p></details>
            </div>
            </fieldset><div className="dialog-footer">
              <span>Expectation score · 0–100</span>
              <button
                className="primary-button"
                disabled={busy || markets.length === 0 || constituents.reduce((total, item) => total + item.weightBps, 0) !== 10000 || new Set(constituents.map(item => item.marketId)).size !== constituents.length || constituents.some(item => !item.marketId || item.weightBps <= 0)}
              >
                {busy ? "Refreshing & saving…" : owner ? "Save index" : "Connect wallet to save"}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </div>
  );
}
function MarketTable({
  markets,
  loading,
  error,
  onSelect,
  paginate = false,
  searched = false,
}: {
  markets: Market[];
  paginate?: boolean;
  searched?: boolean;
  loading: boolean;
  error: string | null;
  onSelect: (m: Market) => void;
}) {
  const [page, setPage] = useState(0);
  const groups = groupPredictions(markets);
  const pages = Math.max(1, Math.ceil(groups.length / 10));
  const currentPage = Math.min(page, pages - 1);
  const visibleGroups = paginate ? groups.slice(currentPage * 10, (currentPage + 1) * 10) : groups;
  return (
    <>
      {error && (
        <div className="feed-error" role="status">
          <span className="amber-dot" />
          {error}
        </div>
      )}
      <div className="prediction-event-list">{visibleGroups.map(group => <article className="prediction-event" key={group.key}><header><h3>{group.title}</h3><span>{group.markets.length} {group.markets.length === 1 ? "outcome" : "outcomes"}</span></header><div className="prediction-outcomes">{group.markets.map(item => { const fresh = predictionIsFresh(item, Date.now()); return <div className="prediction-outcome" key={item.marketId}><div><h4>{item.title === group.title ? "YES / NO" : item.title}</h4>{item.closeTime && <time dateTime={new Date(item.closeTime * 1000).toISOString()}>Closes {new Date(item.closeTime * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}</time>}</div><strong>{fresh ? `${units(item.probabilityBps)}%` : "—"}<small>YES</small></strong><span className={fresh ? "quote-tag valid" : "quote-tag"} title={item.reason}>{fresh ? `Fresh · ${age(item.receivedAt)}` : !predictionIsActive(item, Date.now()) ? item.status === "open" ? "Closed" : item.status : "Stale / unknown"}</span><button className="text-button" disabled={!predictionIsActive(item, Date.now())} onClick={() => onSelect(item)}>Use as signal →</button></div>; })}</div></article>)}</div>
      {paginate && groups.length > 10 && (
        <div className="table-pagination" aria-label="Market pages">
          <span>{currentPage * 10 + 1}–{Math.min((currentPage + 1) * 10, groups.length)} of {groups.length} events</span>
          <div><button className="secondary-button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</button><button className="secondary-button" disabled={currentPage >= pages - 1} onClick={() => setPage(currentPage + 1)}>Next</button></div>
        </div>
      )}
      {markets.length === 0 && (
        <Empty
          title={
            loading
              ? "Connecting to the signal desk…"
              : searched ? "No matching markets" : "Waiting for verified market data"
          }
          icon="Markets"
        >
          <p>{loading ? "Connecting to Jupiter." : searched ? "Try a shorter keyword or clear the search." : "Search for an event or wait for market data."}</p>
        </Empty>
      )}
    </>
  );
}
