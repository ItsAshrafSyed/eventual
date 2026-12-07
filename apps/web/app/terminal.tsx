"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usdMicros, thresholdInput, thresholdValue, leverageBps as parseLeverageBps } from "./inputs";
import { PolicyReview } from "./policy-review";
import { decimalLots, ExecutionHistory } from "./execution-history";
import type { ExecutionHistoryItem } from "../../server/src/execution-history.ts";
import { demoWalletName, registerLocalDemoWallet } from "./local-wallet";
import { OwnerOperations } from "./owner-operations";
import { marketLabel } from "./market-label";
import { ThresholdField } from "./threshold-field";
import { AccountInspection } from "./account-inspection";
import { activitySummary } from "./activity";
import { getWallets } from "@wallet-standard/app";
import type { SolanaSignMessageFeature } from "@solana/wallet-standard-features";
import {
  evaluateGroup,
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
} from "../../../packages/core/src/index.ts";

type View =
  | "Overview"
  | "Theses"
  | "Index lab"
  | "Markets"
  | "Activity"
  | "Integration";
type Market = {
  marketId: string;
  title: string;
  eventTitle?: string | null;
  status: string;
  probabilityBps: string | null;
  valid: boolean;
  receivedAt: number | null;
  providerAt: number | null;
  reason?: string;
};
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
  conditions: { truth: string; reason?: string }[];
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
    "Index lab": (
      <>
        <path d="M8 3v5L3 18a2 2 0 0 0 2 3h14a2 2 0 0 0 2-3L16 8V3M6 3h12M7 14h10" />
        <path d="M9 17h.01M14 18h.01" />
      </>
    ),
    Markets: (
      <>
        <path d="M3 19V5m0 14h18M6 14l4-5 4 3 6-8" />
      </>
    ),
    Activity: (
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
      {paths[name] ?? paths.Activity}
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
}: {
  label: string;
  group: ConditionGroup;
  onChange: (group: ConditionGroup) => void;
  markets: Market[];
  indexes: SavedIndex[];
  phoenixMarkets: PhoenixMarket[];
  history: Map<string, Observation[]>;
  now: number;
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
      <div className="condition-heading">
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
      </div>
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
                  <option value="mark">Phoenix mark price</option>
                  <option value="index">Prediction index</option>
                </select>
              </label>
              <label>
                {condition.kind === "mark"
                  ? "Verified Phoenix market"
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
            <div className="condition-values">
              <label>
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
            <p
              className={
                status.conditions[i]?.truth === "true"
                  ? "condition-unknown lime-text"
                  : "condition-unknown"
              }
            >
              {status.conditions[i]?.truth.toUpperCase() ?? "UNKNOWN"} ·{" "}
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
function ObservationChart({ observations }: { observations: Observation[] }) {
  const [selected, setSelected] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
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
          {new Date(active.receivedAt).toLocaleTimeString()} · Local receipt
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
      <details onToggle={event => setShowTable(event.currentTarget.open)}>
        <summary>Observation data</summary>
        {showTable && <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Local receipt</th>
                <th>
                  Value ({first.source === "phoenix" ? "USD micros" : "bps"})
                </th>
                <th>Provider time</th>
              </tr>
            </thead>
            <tbody>
              {data.map((o, i) => (
                <tr key={i}>
                  <td>{new Date(o.receivedAt).toISOString()}</td>
                  <td>{o.value}</td>
                  <td>
                    {o.providerAt
                      ? new Date(o.providerAt).toISOString()
                      : "Unavailable"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>}
      </details>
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
  const [now, setNow] = useState(Date.now());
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
    "thesis" | "index" | "wallet" | "policy" | "owner-operations" | null
  >(null);
  const [wallets, setWallets] = useState<readonly Wallet[]>([]);
  const [query, setQuery] = useState("");
  const [searchIds, setSearchIds] = useState<string[] | null>(null);
  const [selectedMarket, setSelectedMarket] = useState<Market | null>(null);
  const [observations, setObservations] = useState<Observation[]>([]);
  const [policyThesis, setPolicyThesis] = useState<SavedThesis | null>(null);
  const [example, setExample] = useState<{ready:boolean;name:string;description:string;reason:string|null}|null>(null);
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
  const [simulationValue, setSimulationValue] = useState("6500");
  const [simulationResult, setSimulationResult] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const publicResults = await Promise.allSettled([
      request<Status>("/status"),
      request<{ markets: Market[]; error: string | null }>("/markets"),
      request<{ owner: string | null }>("/auth/session"),
      request<{ markets: PhoenixMarket[] }>("/phoenix/markets"),
    ]);
    const [s, m, session, phoenix] = publicResults;
    if (phoenix.status === "fulfilled")
      { setPhoenixMarkets(phoenix.value.markets);
        const initial = phoenix.value.markets.find((market) => market.symbol === "SOL") ?? phoenix.value.markets[0];
        if (initial) setSelectedMarket(current => current ?? { marketId: initial.symbol, title: `${initial.symbol} · Phoenix mark price`, status: initial.marketStatus, probabilityBps: null, valid: initial.valid, receivedAt: initial.receivedAt, providerAt: null });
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
    const timer = setInterval(() => setNow(Date.now()), 2000);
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

  useEffect(()=>{if(!status)return;let cancelled=false;void request<{ready:boolean;name:string;description:string;reason:string|null}>("/example").then(result=>{if(!cancelled)setExample(result);}).catch(()=>{if(!cancelled)setExample({ready:false,name:"BTC downside hedge",description:"Combine a three-market downside index with Bitcoin price confirmation.",reason:"Example data is unavailable. Refresh market feeds."});});return()=>{cancelled=true;};},[Boolean(status),status?.localNativeSimulation]);
  function open(kind: typeof modal) {
    setError(null);
    if (kind === "index") {
      setEditingIndex(null);
      setIndexName("");
      setConstituents([
        { marketId: "", weightBps: 5000, inverted: false },
        { marketId: "", weightBps: 5000, inverted: false },
      ]);
    }
    setModal(kind);
  }
  async function run(action: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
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
      setModal(null);
      setNotice(
        "Wallet connected.",
      );
      await refresh();
    });
  }
  async function saveThesis() {
    await run(async () => {
      if (!owner)
        throw new Error("Authenticate your wallet before saving a thesis.");
      const collateralUsdMicros = usdMicros(collateral);
      const leverageBps = parseLeverageBps(leverage);
      const indexVersions = [
        ...new Set(
          [...entry.conditions, ...exit.conditions, ...(addEnabled?add.conditions:[]), ...(trimEnabled?trim.conditions:[])]
            .filter((c) => c.kind === "index")
            .map((c) => c.key),
        ),
      ];
      const result = thesisSchema.safeParse({
        name,
        market,
        direction,
        entry,
        exit,
        ...(addEnabled?{add:{group:add,notionalUsdMicros:usdMicros(addAmount)}}:{}),
        ...(trimEnabled?{trim:{group:trim,bps:Number(thresholdValue(trimPercent,2,false))}}:{}),
        indexVersions,
        collateralUsdMicros,
        leverageBps,
        notionalUsdMicros: entryNotional ? usdMicros(entryNotional) : (
          (BigInt(collateralUsdMicros) * BigInt(leverageBps)) /
          10000n
        ).toString(),
      });
      if (!result.success)
        throw new Error(result.error.issues.map((x) => x.message).join(". "));
      await request("/theses", result.data);
      setModal(null);
      setView("Theses");
      setNotice(
        "Draft saved. Review policy next.",
      );
      await refresh();
    });
  }
  async function saveIndex() {
    await run(async () => {
      if (!owner)
        throw new Error("Authenticate your wallet before saving an index.");
      const result = indexSchema.safeParse({ name: indexName, constituents });
      if (!result.success)
        throw new Error(result.error.issues.map((x) => x.message).join(". "));
      await request("/indexes", {
        definition: result.data,
        ...(editingIndex ? { indexId: editingIndex } : {}),
      });
      setEditingIndex(null);
      setModal(null);
      setView("Index lab");
      setNotice("Immutable index version saved.");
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
  const freshMarkets = markets.filter(
    (m) => m.valid && m.receivedAt && now - m.receivedAt <= 20000,
  );
  const nav: View[] = [
    "Overview",
    "Theses",
    "Index lab",
    "Markets",
    "Activity",
  ];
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
        <div className="workspace-label">PERSONAL WORKSPACE</div>
        <nav aria-label="Main navigation">
          {nav.map((item) => (
            <button
              key={item}
              className={view === item ? "nav-item active" : "nav-item"}
              onClick={() => setView(item)}
              aria-current={view === item ? "page" : undefined}
            >
              <Icon name={item} />
              {item}
              {item === "Theses" && theses.length > 0 && (
                <span className="count">{theses.length}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <button
            className={view === "Integration" ? "nav-item active" : "nav-item"}
            onClick={() => setView("Integration")}
          >
            <Icon name="Integration" />
            System status
            <span className="amber-dot" />
          </button>
          <div className="network">
            <span>Solana / Phoenix</span>

          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div className="breadcrumb">
            Workspace <span>/</span> <strong>{view}</strong>
          </div>
          <div className="topbar-actions">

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
                  ? "Trade your thesis."
                  : view === "Index lab"
                    ? "Index lab."
                    : view === "Theses"
                      ? "Your theses."
                      : view === "Markets"
                        ? "Markets."
                        : view === "Activity"
                          ? "Activity."
                          : "System status."}
              </h1>
              <p>
                {view === "Overview"
                  ? "Prediction signals. Autonomous execution."
                  : view === "Index lab"
                    ? "Weighted prediction signals. A 0–100 expectation score."
                    : view === "Theses"
                      ? "One entry. A reduce-only exit."
                      : view === "Markets"
                        ? "Phoenix perpetuals · Jupiter predictions"
                        : view === "Activity"
                          ? "Triggers, policies and execution history."
                          : "Connection health and execution readiness."}
              </p>
            </div>
            <button
              className="primary-button"
              onClick={() => open(view === "Index lab" ? "index" : "thesis")}
            >
              <Icon name="plus" size={17} />
              {view === "Index lab" ? "Create index" : "Create thesis"}
            </button>
          </div>
          {status?.localNativeSimulation && <div className="simulation-banner" role="status"><strong>{status.hostedNativeSimulation ? 'NATIVE SIMULATION' : 'LOCAL SIMULATION'}</strong><span>Test USDC · controlled signals · native fills</span>{status.hostedNativeSimulation && <><span>Resets after 15 min without actions or on restart</span><button className="text-button" disabled={busy} onClick={()=>void run(async()=>{await request('/demo/reset',{});window.location.reload();})}>Reset demo</button></>}</div>}
          {(view === "Overview" || view === "Theses" && theses.length === 0) && <section className="journey-strip"><div><span className="eyebrow">PREDICTIONS → THESIS → POSITION</span><h2>{example?.name ?? "Trade the event behind the move."}</h2><p>{example?.description ?? "Combine prediction odds and Phoenix prices. Authorize once, then let your thesis execute."}</p><ol><li>Build a thesis</li><li>Approve limits</li><li>Fund USDC & delegate</li><li>Arm & observe</li></ol></div><button className="primary-button" disabled={busy || Boolean(owner && !example?.ready)} onClick={()=>{if(!owner){open("wallet");return;}void run(async()=>{const result=await request<{thesis:SavedThesis}>("/example",{});await refresh();setPolicyThesis(result.thesis);setView("Theses");open("policy");});}}>{owner?"Use example thesis":"Connect to start"}</button>{owner && example?.reason && <small>{example.reason}</small>}</section>}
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
          {feedError && view !== "Markets" && view !== "Overview" && (
            <div className="feed-error" role="status">
              {feedError}
            </div>
          )}
          {error && !modal && (
            <div className="error-banner" role="alert">
              {error}
            </div>
          )}
          {!status?.localNativeSimulation && <div className="safety-banner">
            <Icon name="shield" size={18} />
            <div>
              <strong>{status?.localNativeSimulation ? "Local native execution only." : "Live execution disabled."}</strong>
              <span>{status?.localNativeSimulation ? " Test USDC, no mainnet funds." : " Drafts and signals only."}</span>
            </div>
            <button onClick={() => setView("Integration")}>View checks</button>
          </div>}
          {view === "Overview" && (
            <>
              <div className="overview-grid">
                <section className="main-panel">
                  <div className="section-heading">
                    <div>
                      <span className="section-kicker">{status?.localNativeSimulation ? "SIMULATION OBSERVATIONS" : "LIVE OBSERVATIONS"}</span>
                      <h2>{selectedMarket ? marketLabel(selectedMarket) : "Phoenix marks"}</h2>
                    </div>
                    <span className="outline-badge">READ ONLY</span>
                  </div>
                  <div className="price-ticker compact-ticker">
                    {phoenixMarkets.filter(m => ["SOL", "BTC", "ETH"].includes(m.symbol)).map(m => (
                      <button key={m.symbol} aria-pressed={selectedMarket?.marketId === m.symbol} onClick={() => {
                        setObservations([]);
                        setSelectedMarket({ marketId: m.symbol, title: `${m.symbol} · Phoenix mark price`, status: m.marketStatus, probabilityBps: null, valid: m.valid, receivedAt: m.receivedAt, providerAt: null });
                      }}>
                        <span>{m.symbol}<small>PERP</small></span>
                        <strong>{m.markPriceUsdMicros ? `$${units(m.markPriceUsdMicros, 1000000)}` : "—"}</strong>
                        <span className={freshPhoenix(m) ? "lime-text" : "amber-text"}>{freshPhoenix(m) ? "Fresh" : "Stale"} · {age(m.receivedAt)}</span>
                      </button>
                    ))}
                  </div>
                  <ObservationChart key={selectedMarket?.marketId} observations={observations} />
                </section>
                <section className="signal-panel">
                  <span className="section-kicker">WORKSPACE STATUS</span>
                  <h2>Signals & theses</h2>
                  <div className="feed-row"><span>Jupiter predictions</span><strong>{freshMarkets.length ? `${freshMarkets.length} fresh` : loading ? "Connecting" : "Awaiting data"}</strong></div>
                  <div className="feed-row"><span>Phoenix marks</span><strong>{phoenixMarkets.some(freshPhoenix) ? "Connected" : "Awaiting data"}</strong></div>
                  <div className="feed-row"><span>Saved theses</span><strong>{owner ? theses.length : "Wallet required"}</strong></div>
                  <p className="feed-note">Freshness · Phoenix 10s / predictions 20s</p>
                  <button className="text-button" onClick={() => setView("Integration")}>System status →</button>
                </section>
              </div>
              <section className="market-section">
                <div className="section-heading">
                  <div>
                    <span className="section-kicker">THE SIGNAL DESK</span>
                    <h2>Prediction markets</h2>
                  </div>
                  <button
                    className="text-button"
                    onClick={() => setView("Markets")}
                  >
                    Explore markets
                  </button>
                </div>
                <MarketTable
                  markets={[...freshMarkets, ...markets.filter(m => !freshMarkets.includes(m))].slice(0, 5)}
                  loading={loading}
                  error={feedError}
                  onSelect={(m) => {
                    setObservations([]);
                    setSelectedMarket(m);
                    setView("Markets");
                  }}
                />
              </section>
            </>
          )}
          {view === "Theses" && (
            <section className="workspace-section">
              <div className="section-heading">
                <h2>
                  Thesis workspace{" "}
                  <span className="muted">{theses.length}</span>
                </h2>
                <span className="outline-badge">ENTRY FIRES ONCE</span>
              </div>
              {!owner ? (
                <Empty title="Your workspace starts with your wallet">
                  <p>
                    Sign a domain-bound message to access your saved theses.
                    Authentication does not grant trading permission.
                  </p>
                  <button
                    className="secondary-button"
                    onClick={() => open("wallet")}
                  >
                    Authenticate wallet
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
                  {theses.map((t) => (
                    <article className="saved-thesis" key={t.id}>
                      <div className="saved-thesis-top">
                        <span className="outline-badge">{t.state}</span>

                      </div>
                      <h3>{t.definition.name}</h3>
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
                            {rule.label} · {rule.group.operator} ·{" "}
                            {freshEvaluation(t)
                              ? (rule.status?.truth.toUpperCase() ?? "UNKNOWN")
                              : "UNKNOWN"}
                          </span>
                          {rule.group.conditions.map((c, i) => (
                            <p key={i}>
                              <span>
                                {c.kind === "mark"
                                  ? c.key
                                  : c.kind === "index"
                                    ? (indexes.find(
                                        (x) => x.versionId === c.key,
                                      )?.definition.name ?? c.key)
                                    : marketLabel(markets.find((m) => m.marketId === c.key) ?? { title: c.key })}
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
                              <small>
                                {freshEvaluation(t)
                                  ? (rule.status?.conditions[i]?.truth ??
                                    "Unknown")
                                  : "Unknown"}
                              </small>
                            </p>
                          ))}
                        </div>
                      ))}
                      <p className="position-quantity">Position <strong>{executions.find(item=>item.thesisId===t.id)?.market ? decimalLots(t.actualPositionLots ?? "0",executions.find(item=>item.thesisId===t.id)?.market?.baseLotsDecimals ?? 0) : t.actualPositionLots ?? "0"} {executions.find(item=>item.thesisId===t.id)?.market || t.actualPositionLots === "0" ? t.definition.market : "lots"}</strong></p>{t.nativePosition && <p className="fine-print">Position checked {age(t.nativePosition.receivedAt)}{now-t.nativePosition.receivedAt>10000?" · STALE":""}</p>}
                      <p className="fine-print">
                        Conditions updated {age(t.evaluatedAt)}.
                      </p>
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
                        <button className="secondary-button" onClick={() => { setPolicyThesis(t); open("owner-operations"); }}>USDC & owner setup</button>
                        {status?.localNativeSimulation && ["DRAFT","PAUSED"].includes(t.state) && <button className="primary-button" disabled={busy} onClick={()=>void run(async()=>{await request(`/theses/${t.id}/arm`,{});await refresh();})}>Arm simulation</button>}
                        <button
                          className="text-button"
                          onClick={() => setView("Integration")}
                        >
                          Execution status
                        </button>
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
          {view === "Index lab" && (
            <section className="workspace-section">
              <div className="index-intro">
                <div className="index-mark">Σ</div>
                <div>
                  <h2>Your perspective, weighted.</h2>
                  <p>
                    Combine 2–4 markets into one weighted signal.
                  </p>
                  <span className="fine-print">
                    0–100 expectation score. Invalid constituents suspend the index.
                  </span>
                </div>
              </div>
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
                            {c.inverted ? "1 − " : ""}
                            {marketLabel(markets.find((m) => m.marketId === c.marketId) ?? { title: c.marketId })}
                          </span>
                          <strong>{c.weightBps / 100}%</strong>
                        </div>
                      ))}
                      <p className="fine-print">
                        {freshIndex(x)
                          ? "All constituents have fresh valid observations."
                          : x.value.valid
                            ? "The latest index observation is stale."
                            : (x.value.reason ??
                              "Suspended until every constituent has a fresh valid observation.")}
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
                  icon="Index lab"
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
          {view === "Markets" && (
            <section className="workspace-section">
              <section className="phoenix-desk">
                <div className="section-heading">
                  <div>
                    <span className="section-kicker">PHOENIX PERPETUALS</span>
                    <h2>Perpetuals</h2>
                  </div>
                  <span className="outline-badge">READ-ONLY FEEDS</span>
                </div>
                <div className="price-ticker">
                  {phoenixMarkets
                    .filter((m) => ["SOL", "BTC", "ETH"].includes(m.symbol))
                    .map((m) => (
                      <button
                        key={m.symbol}
                        onClick={() => {
                          setObservations([]);
                          setSelectedMarket({
                            marketId: m.symbol,
                            title: `${m.symbol} · Phoenix mark price`,
                            status: m.marketStatus,
                            probabilityBps: null,
                            valid: m.valid,
                            receivedAt: m.receivedAt,
                            providerAt: null,
                          });
                        }}
                      >
                        <span>
                          {m.symbol}
                          <small>PERP</small>
                        </span>
                        <strong>
                          {m.markPriceUsdMicros
                            ? `$${units(m.markPriceUsdMicros, 1000000)}`
                            : "—"}
                        </strong>
                        <span
                          className={
                            freshPhoenix(m) ? "lime-text" : "amber-text"
                          }
                        >
                          {freshPhoenix(m) ? "Fresh mark" : "Unknown"} ·{" "}
                          {age(m.receivedAt)}
                        </span>
                      </button>
                    ))}
                </div>
                {!phoenixMarkets.length && (
                  <p className="fine-print">
                    Phoenix market data is unavailable.
                  </p>
                )}
                <p className="fine-print">
                  {phoenixMarkets.length} markets · Local receipt time
                </p>
              </section>
              {selectedMarket && (
                <section className="chart-panel">
                  <div className="section-heading">
                    <div>
                      <span className="section-kicker">
                        RECORDED OBSERVATIONS
                      </span>
                      <h2>{marketLabel(selectedMarket)}</h2>
                    </div>
                    <span className="outline-badge">
                      READ ONLY
                    </span>
                  </div>
                  <ObservationChart key={selectedMarket.marketId} observations={observations} />
                </section>
              )}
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
                    {busy ? "Searching…" : "Search Jupiter"}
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
                onSelect={(m) => {
                  setObservations([]);
                  setSelectedMarket(m);
                }}
              />

            </section>
          )}
          {view === "Activity" && (
            <section className="workspace-section">
              <div className="section-heading">
                <h2>Execution history</h2>
                <span className="outline-badge">ACTUAL EVENTS ONLY</span>
              </div>
              <ExecutionHistory executions={executions} labels={new Map([...markets.map(item=>[item.marketId,marketLabel(item)] satisfies [string,string]),...indexes.map(item=>[item.versionId,item.definition.name] satisfies [string,string])])} />
              {history.length ? (
                <details><summary>Account and policy activity</summary><div className="audit-list">
                  {history.map((item, i) => {
                    const summary = activitySummary(item.kind ?? item.event ?? item.type ?? 'Activity recorded', item.detail);
                    return (
                    <div key={item.id ?? i}>
                      <Icon name="Activity" />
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
                      ? "A clean execution record"
                      : "Your activity is private"
                  }
                  icon="Activity"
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
                    {status?.localNativeSimulation ? "SIMULATION" : "MAINNET DISABLED"}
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
              <section className="trust-section">
                <Icon name="shield" size={28} />
                <div>
                  <h2>A clear trust boundary.</h2>
                  <p>
                    Limits are enforced by Eventual. Phoenix grants broader native authority.
                  </p>
                  <p>
                    Revocation stops execution and may leave an open position unmanaged.
                  </p>
                </div>
              </section>
              <section className="simulation-panel">
                <div>
                  <span className="section-kicker">
                    ISOLATED CONDITION SANDBOX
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
          modal === "wallet" ? "builder-dialog wallet-dialog" : "builder-dialog"
        }
        onCancel={() => setModal(null)}
        onClick={(e) => {
          if (e.target === e.currentTarget) setModal(null);
        }}
      >
        <div className="dialog-header">
          <div>
            <span className="section-kicker">
              {(modal === "policy" || modal === "owner-operations")
                ? "OWNER AUTHORIZATION"
                : modal === "wallet"
                  ? "YOUR WORKSPACE"
                  : modal === "index"
                    ? "CUSTOM PREDICTION INDEX"
                    : "THE THESIS BUILDER"}
            </span>
            <h2 id="dialog-title">
              {modal === "owner-operations" ? "USDC & owner setup" : modal === "policy"
                ? "Execution policy"
                : modal === "wallet"
                  ? "Connect wallet"
                  : modal === "index"
                    ? "Create index"
                    : "Create thesis"}
            </h2>
          </div>
          <button
            className="icon-button"
            onClick={() => setModal(null)}
            aria-label="Close dialog"
          >
            <Icon name="close" />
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
              .filter((w) => "solana:signMessage" in w.features)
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
        {modal === "thesis" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveThesis();
            }}
          >
            <div className="builder-body">
              <label>
                Thesis name
                <input name="thesis-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="What would make you take a position?"
                  maxLength={100}
                  required
                  autoFocus
                />
              </label>
              <div className="form-grid">
                <label>
                  Phoenix market
                  <select name="thesis-market"
                    value={market}
                    onChange={(e) => setMarket(e.target.value)}
                    required
                  >
                    <option value="">Select a Phoenix market</option>
                    {phoenixMarkets.map((m) => (
                      <option value={m.symbol} key={m.symbol}>
                        {m.symbol} · {m.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Direction
                  <select name="thesis-direction"
                    value={direction}
                    onChange={(e) =>
                      setDirection(e.target.value as "long" | "short")
                    }
                  >
                    <option value="long">Long</option>
                    <option value="short">Short</option>
                  </select>
                </label>
              </div>
              <p className="fine-print">
                Drafts do not move funds.
              </p>
              <ConditionEditor
                label="Entry condition"
                group={entry}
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
                onChange={setExit}
                markets={markets}
                indexes={indexes}
                phoenixMarkets={phoenixMarkets}
                history={conditionHistory}
                now={now}
              />
              <details className="adjustment-builder"><summary>Add & trim rules · optional</summary><label><input name="add-enabled" type="checkbox" checked={addEnabled} onChange={e=>setAddEnabled(e.target.checked)}/> Add exposure once</label>{addEnabled && <><label>Add notional · USD<input name="add-notional" inputMode="decimal" value={addAmount} onChange={e=>setAddAmount(e.target.value)}/></label><ConditionEditor label="Add condition" group={add} onChange={setAdd} markets={markets} indexes={indexes} phoenixMarkets={phoenixMarkets} history={conditionHistory} now={now}/></>}<label><input name="trim-enabled" type="checkbox" checked={trimEnabled} onChange={e=>setTrimEnabled(e.target.checked)}/> Trim position once · reduce-only</label>{trimEnabled && <><label>Position to trim · %<input name="trim-percent" inputMode="decimal" value={trimPercent} onChange={e=>setTrimPercent(e.target.value)}/></label><ConditionEditor label="Trim condition" group={trim} onChange={setTrim} markets={markets} indexes={indexes} phoenixMarkets={phoenixMarkets} history={conditionHistory} now={now}/></>}</details>
              <fieldset className="sizing">
                <legend>Position sizing</legend>
                <div className="form-grid">
                  <label>
                    Collateral · USD
                    <input name="collateral"
                      value={collateral}
                      onChange={(e) => setCollateral(e.target.value)}
                      inputMode="decimal"
                      placeholder="0.00"
                      required
                    />
                  </label>
                  <label>
                    Leverage · ×
                    <input name="leverage"
                      value={leverage}
                      onChange={(e) => setLeverage(e.target.value)}
                      inputMode="decimal"
                      required
                    />
                  </label>
                </div>
                <label>Entry notional · USD<input name="entry-notional" inputMode="decimal" value={entryNotional} placeholder="Defaults to collateral × leverage" onChange={event=>setEntryNotional(event.target.value)} /></label>
                <div className="notional">
                  <span>Position notional</span>
                  <strong>
                    {Number(collateral) > 0 && Number(leverage) > 0
                      ? `$${(entryNotional ? Number(entryNotional) : Number(collateral) * Number(leverage)).toLocaleString(undefined, { maximumFractionDigits: 2 })}`
                      : "—"}
                  </strong>
                </div>
                <p className="fine-print">
                  Notional is exposure. Collateral secures it.
                </p>
              </fieldset>
              <div className="builder-warning">
                <Icon name="shield" />
                <p>
                  Review and authorize the saved draft before arming.
                </p>
              </div>
            </div>
            <div className="dialog-footer">
              <span>Inactive draft · No funds moved</span>
              <button className="primary-button" disabled={busy}>
                {busy ? "Saving…" : "Save thesis draft"}
              </button>
            </div>
          </form>
        )}
        {modal === "index" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveIndex();
            }}
          >
            <div className="builder-body">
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
                  <legend>Constituent {i + 1}</legend>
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
                          (m) =>
                            m.status === "open" &&
                            m.valid &&
                            m.receivedAt &&
                            now - m.receivedAt <= 20000,
                        )
                        .map((m) => (
                          <option key={m.marketId} value={m.marketId}>
                            {marketLabel(m)}
                          </option>
                        ))}
                    </select>
                  </label>
                  <div className="form-grid">
                    <label>
                      Weight · bps
                      <input name="constituent-weight"
                        required
                        type="number"
                        min={1}
                        max={10000}
                        step={1}
                        value={c.weightBps || ""}
                        onChange={(e) =>
                          setConstituents((cs) =>
                            cs.map((x, n) =>
                              n === i
                                ? { ...x, weightBps: Number(e.target.value) }
                                : x,
                            ),
                          )
                        }
                      />
                    </label>
                    <label className="checkbox-label">
                      <input name="constituent-inverted"
                        type="checkbox"
                        checked={c.inverted}
                        onChange={(e) =>
                          setConstituents((cs) =>
                            cs.map((x, n) =>
                              n === i
                                ? { ...x, inverted: e.target.checked }
                                : x,
                            ),
                          )
                        }
                      />
                      Use NO probability
                    </label>
                  </div>
                  {constituents.length > 2 && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() =>
                        setConstituents((cs) => cs.filter((_, n) => n !== i))
                      }
                    >
                      Remove constituent
                    </button>
                  )}
                </fieldset>
              ))}
              <div className="index-total">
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
                  {constituents
                    .reduce((sum, c) => sum + c.weightBps, 0)
                    .toLocaleString()}{" "}
                  / 10,000 bps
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
            <div className="dialog-footer">
              <span>Expectation score · 0–100</span>
              <button
                className="primary-button"
                disabled={busy || markets.length === 0}
              >
                {busy ? "Saving…" : "Save index version"}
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
  const pages = Math.max(1, Math.ceil(markets.length / 20));
  const currentPage = Math.min(page, pages - 1);
  const visible = paginate ? markets.slice(currentPage * 20, (currentPage + 1) * 20) : markets;
  return (
    <>
      {error && (
        <div className="feed-error" role="status">
          <span className="amber-dot" />
          {error}
        </div>
      )}
      <div className="table-scroll">
        <table className="market-table">
          <thead>
            <tr>
              <th>Prediction market</th>
              <th>YES probability</th>
              <th>Quote quality</th>
              <th>Last receipt</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((m) => {
              const fresh =
                m.valid &&
                m.receivedAt !== null &&
                Date.now() - m.receivedAt <= 20000;
              return (
                <tr key={m.marketId}>
                  <td>
                    <button className="market-name" onClick={() => onSelect(m)}>
                      {marketLabel(m)}
                    </button>
                    <span className="market-id">{m.marketId}</span>
                  </td>
                  <td>
                    <strong className="probability">
                      {units(m.probabilityBps)}
                      {m.probabilityBps !== null ? "%" : ""}
                    </strong>
                  </td>
                  <td>
                    <span title={m.reason} className={fresh ? "quote-tag valid" : "quote-tag"}>
                      {fresh
                        ? "Fresh"
                        : m.status !== "open"
                          ? m.status
                          : m.valid ? "Stale" : "Unknown"}
                    </span>
                    {!fresh && m.reason && <span className="sr-only">{m.reason}</span>}
                  </td>
                  <td className="muted mono">{age(m.receivedAt)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {paginate && markets.length > 20 && (
        <div className="table-pagination" aria-label="Market pages">
          <span>{currentPage * 20 + 1}–{Math.min((currentPage + 1) * 20, markets.length)} of {markets.length}</span>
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
