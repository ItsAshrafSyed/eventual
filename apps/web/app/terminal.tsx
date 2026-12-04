"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usdMicros, leverageBps as parseLeverageBps } from "./inputs";
import { PolicyReview } from "./policy-review";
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
  status: string;
  probabilityBps: string | null;
  valid: boolean;
  receivedAt: number | null;
  providerAt: number | null;
  reason?: string;
};
type Check = { id: string; label: string; status: string; detail: string };
type Status = {
  executionEnabled: false;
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
    signal: AbortSignal.timeout(15000),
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
        <select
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
        <div className="condition-row" key={i}>
          <div className="condition-count">{i + 1}</div>
          <div className="condition-fields">
            <div className="form-grid">
              <label>
                Signal
                <select
                  value={condition.kind}
                  onChange={(e) =>
                    update(i, {
                      kind: e.target.value as Condition["kind"],
                      key: "",
                      measure: "level",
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
                <select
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
                        {m.title}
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
                <select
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
                <select
                  value={condition.operator}
                  onChange={(e) =>
                    update(i, { operator: e.target.value as "gte" | "lte" })
                  }
                >
                  <option value="gte">At least ≥</option>
                  <option value="lte">At most ≤</option>
                </select>
              </label>
              <label>
                Threshold (
                {condition.kind === "mark" && condition.measure === "level"
                  ? "USD micros"
                  : "bps"}
                )
                <input
                  inputMode="numeric"
                  value={condition.threshold}
                  onChange={(e) => update(i, { threshold: e.target.value })}
                />
              </label>
            </div>
            {condition.measure !== "level" && (
              <label>
                Window
                <select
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
              {status.conditions[i]?.reason ??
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
              onClick={() =>
                onChange({
                  ...group,
                  conditions: group.conditions.filter((_, n) => i !== n),
                })
              }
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
          onClick={() =>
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
            })
          }
        >
          + Add condition
        </button>
      )}
    </fieldset>
  );
}
function ObservationChart({ observations }: { observations: Observation[] }) {
  const [selected, setSelected] = useState<number | null>(null);
  const ordered = [...observations].sort((a, b) => a.receivedAt - b.receivedAt);
  const data = ordered.filter((o) => o.valid);
  if (data.length < 2)
    return (
      <Empty title="A chart needs observations" icon="Markets">
        <p>
          Real observations will appear here once the collector has enough data.
          No synthetic series is shown.
        </p>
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
          {new Date(active.receivedAt).toLocaleTimeString()} local receipt ·{" "}
          {active.providerAt
            ? "provider timestamp available"
            : "provider timestamp unavailable"}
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
      <details>
        <summary>Accessible observation table</summary>
        <div className="table-scroll">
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
        </div>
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
  const [history, setHistory] = useState<History[]>([]);
  const [owner, setOwner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<
    "thesis" | "index" | "wallet" | "policy" | null
  >(null);
  const [wallets, setWallets] = useState<readonly Wallet[]>([]);
  const [query, setQuery] = useState("");
  const [selectedMarket, setSelectedMarket] = useState<Market | null>(null);
  const [observations, setObservations] = useState<Observation[]>([]);
  const [policyThesis, setPolicyThesis] = useState<SavedThesis | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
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
  const [name, setName] = useState("");
  const [market, setMarket] = useState("");
  const [direction, setDirection] = useState<"long" | "short">("long");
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
      setPhoenixMarkets(phoenix.value.markets);
    if (s.status === "fulfilled") {
      setStatus(s.value);
      setFeedError(null);
    } else
      setFeedError(
        "The API is unavailable. Start the Eventual server and retry.",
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
      ]);
      const [t, i, h] = privateResults;
      if (t.status === "fulfilled") setTheses(t.value.theses);
      if (i.status === "fulfilled") setIndexes(i.value.indexes);
      if (h.status === "fulfilled") setHistory(h.value.history);
    } else {
      setTheses([]);
      setIndexes([]);
      setHistory([]);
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
          [...entry.conditions, ...exit.conditions]
            .map((c) => c.key)
            .filter(Boolean),
        ),
      ];
      const results = await Promise.allSettled(
        keys.map(async (key): Promise<[string, Observation[]]> => {
          const params = new URLSearchParams({ key });
          const windows = [
            ...new Set(
              [...entry.conditions, ...exit.conditions]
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
  }, [modal, entry, exit]);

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
      setModal(null);
      setNotice(
        "Wallet authenticated. Drafts and index versions are now saved to your workspace.",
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
          [...entry.conditions, ...exit.conditions]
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
        indexVersions,
        collateralUsdMicros,
        leverageBps,
        notionalUsdMicros: (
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
        "Draft saved. Arming remains blocked by integration validation.",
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
      setMarkets(result.markets);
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
          <div className="trust-mini">
            <Icon name="shield" />
            <strong>Your thesis. Your limits.</strong>
            <p>Backend-enforced policies. Delegation requires broader trust.</p>
          </div>
          <button
            className={view === "Integration" ? "nav-item active" : "nav-item"}
            onClick={() => setView("Integration")}
          >
            <Icon name="Integration" />
            Integration status
            <span className="amber-dot" />
          </button>
          <div className="network">
            <span>Solana / Phoenix</span>
            <span className="mono">P0.1</span>
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div className="breadcrumb">
            Workspace <span>/</span> <strong>{view}</strong>
          </div>
          <div className="topbar-actions">
            <span className="phase-badge">PHASE ZERO</span>
            <button
              className="wallet-button"
              onClick={() =>
                owner
                  ? void run(async () => {
                      await request("/auth/logout", {});
                      await refresh();
                      setNotice(
                        "Signed out. No on-chain delegation was changed.",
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
              <div className="eyebrow">PROGRAMMABLE CONVICTION</div>
              <h1>
                {view === "Overview"
                  ? "Trade your thesis."
                  : view === "Index lab"
                    ? "Build a broader signal."
                    : view === "Theses"
                      ? "Your conviction, defined."
                      : view === "Markets"
                        ? "Read the probabilities."
                        : view === "Activity"
                          ? "Every decision, accounted for."
                          : "Verify before execution."}
              </h1>
              <p>
                {view === "Overview"
                  ? "Prediction signals. Precise conditions. A position with a purpose."
                  : view === "Index lab"
                    ? "Combine probabilities into your own 0–100 expectation score."
                    : view === "Theses"
                      ? "Define your entry, protect your exit, and keep the evidence."
                      : view === "Markets"
                        ? "Two-sided Jupiter quotes, normalized into probability."
                        : view === "Activity"
                          ? "Trigger observations, policy decisions, and confirmed fills."
                          : "Source inspection is a starting point. Behavioral verification is the gate."}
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
          <div className="safety-banner">
            <Icon name="shield" size={18} />
            <div>
              <strong>Live execution is locked.</strong>
              <span>
                {" "}
                Native delegation passed local VM tests. Collateral swaps and
                live account reconciliation remain unverified. No funds will
                move.
              </span>
            </div>
            <button onClick={() => setView("Integration")}>View checks</button>
          </div>
          {view === "Overview" && (
            <>
              <div className="summary-strip">
                <div>
                  <span>Open positions</span>
                  <strong>—</strong>
                  <small>Phoenix reconciliation unavailable</small>
                </div>
                <div>
                  <span>Saved theses</span>
                  <strong>
                    {owner ? theses.length.toString().padStart(2, "0") : "—"}
                  </strong>
                  <small>
                    {owner
                      ? "Your authenticated workspace"
                      : "Authenticate to load your workspace"}
                  </small>
                </div>
                <div>
                  <span>Fresh prediction signals</span>
                  <strong>
                    {loading
                      ? "…"
                      : freshMarkets.length.toString().padStart(2, "0")}
                  </strong>
                  <small>
                    {markets.length
                      ? `${markets.length} markets discovered`
                      : "Waiting for Jupiter discovery"}
                  </small>
                </div>
                <div>
                  <span>Delegated authority</span>
                  <strong className="status-word">Not enabled</strong>
                  <small>No trading permission requested</small>
                </div>
              </div>
              <div className="overview-grid">
                <section className="main-panel">
                  <div className="section-heading">
                    <div>
                      <span className="section-kicker">THE THESIS LAYER</span>
                      <h2>A signal becomes a strategy.</h2>
                    </div>
                    <span className="outline-badge">
                      ENTRY → POSITION → EXIT
                    </span>
                  </div>
                  <div className="thesis-flow">
                    <div>
                      <span className="flow-icon violet">01</span>
                      <h3>Define the belief</h3>
                      <p>
                        A probability, a price, or your own prediction index.
                      </p>
                    </div>
                    <span className="flow-line" />
                    <div>
                      <span className="flow-icon lime">02</span>
                      <h3>Set the conditions</h3>
                      <p>Up to three signals. One clear AND or OR group.</p>
                    </div>
                    <span className="flow-line" />
                    <div>
                      <span className="flow-icon coral">03</span>
                      <h3>Bound the execution</h3>
                      <p>An approved entry. A reduce-only exit. No rearming.</p>
                    </div>
                  </div>
                  <div className="first-thesis">
                    <div>
                      <h3>Make your first thesis explicit.</h3>
                      <p>
                        Start with the event you believe in. Define what would
                        change your mind.
                      </p>
                    </div>
                    <button
                      className="secondary-button"
                      onClick={() => open("thesis")}
                    >
                      Open thesis builder
                    </button>
                  </div>
                </section>
                <section className="signal-panel">
                  <span className="section-kicker">SYSTEM OBSERVABILITY</span>
                  <h2>Know what you know.</h2>
                  <div className="feed-row">
                    <span>
                      <i
                        className={
                          freshMarkets.length ? "green-dot" : "amber-dot"
                        }
                      />
                      Jupiter predictions
                    </span>
                    <strong>
                      {loading
                        ? "Checking"
                        : freshMarkets.length
                          ? "Receiving"
                          : "Awaiting data"}
                    </strong>
                  </div>
                  <div className="feed-row">
                    <span>
                      <i
                        className={
                          phoenixMarkets.some(freshPhoenix)
                            ? "green-dot"
                            : "amber-dot"
                        }
                      />
                      Phoenix exchange
                    </span>
                    <strong>
                      {phoenixMarkets.some(freshPhoenix)
                        ? "Receiving marks"
                        : "Awaiting marks"}
                    </strong>
                  </div>
                  <div className="feed-row">
                    <span>Rule evaluation</span>
                    <strong>Execution locked</strong>
                  </div>
                  <p className="feed-note">
                    Unknown data never becomes a true condition. Phoenix
                    freshness ≤10s. Predictions ≤20s.
                  </p>
                  <button
                    className="text-button"
                    onClick={() => setView("Integration")}
                  >
                    Inspect integration evidence
                  </button>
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
                  markets={markets.slice(0, 5)}
                  loading={loading}
                  error={feedError}
                  onSelect={(m) => {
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
                        <span className="mono muted">{t.id.slice(0, 8)}</span>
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
                                    : (markets.find((m) => m.marketId === c.key)
                                        ?.title ?? c.key)}
                                <br />
                                <em>
                                  {c.measure === "level"
                                    ? "Level"
                                    : `${c.measure === "relative_change" ? "Relative change" : "Point change"} / ${(c.windowMs ?? 0) / 60000} min`}{" "}
                                  {c.operator === "gte" ? "≥" : "≤"}{" "}
                                  {c.threshold}{" "}
                                  {c.kind === "mark" && c.measure === "level"
                                    ? "USD micros"
                                    : "bps"}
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
                      <p className="fine-print">
                        Last evaluation: {age(t.evaluatedAt)}. No isolated
                        account or delegation has been created.
                      </p>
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
                        <button
                          className="text-button"
                          onClick={() => setView("Integration")}
                        >
                          Execution gate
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
                    Two to four unique active markets. Weights total exactly
                    10,000 bps. Invert a constituent when your thesis takes the
                    other side.
                  </p>
                  <span className="fine-print">
                    An expectation score, never an asset-return probability. Any
                    invalid constituent suspends the entire index.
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
                            {markets.find((m) => m.marketId === c.marketId)
                              ?.title ?? c.marketId}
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
                    <h2>The price side of your thesis.</h2>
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
                    Phoenix metadata is loading or unavailable. No sample prices
                    are shown.
                  </p>
                )}
                <p className="fine-print">
                  {phoenixMarkets.length} markets in Phoenix metadata. Mark
                  streams subscribe to watched assets. Provider time is
                  unavailable; freshness uses local receipt.
                </p>
              </section>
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
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search events, outcomes, or a topic"
                    maxLength={120}
                  />
                  <button
                    className="secondary-button"
                    disabled={busy || !query.trim()}
                  >
                    Search Jupiter
                  </button>
                </div>
              </form>
              <MarketTable
                markets={markets}
                loading={loading}
                error={feedError}
                onSelect={(m) => {
                  setObservations([]);
                  setSelectedMarket(m);
                }}
              />
              {selectedMarket && (
                <section className="chart-panel">
                  <div className="section-heading">
                    <div>
                      <span className="section-kicker">
                        RECORDED OBSERVATIONS
                      </span>
                      <h2>{selectedMarket.title}</h2>
                    </div>
                    <span className="outline-badge">
                      {selectedMarket.status.toUpperCase()}
                    </span>
                  </div>
                  <ObservationChart observations={observations} />
                </section>
              )}
            </section>
          )}
          {view === "Activity" && (
            <section className="workspace-section">
              <div className="section-heading">
                <h2>Audit trail</h2>
                <span className="outline-badge">ACTUAL EVENTS ONLY</span>
              </div>
              {history.length ? (
                <div className="audit-list">
                  {history.map((item, i) => (
                    <div key={item.id ?? i}>
                      <Icon name="Activity" />
                      <div>
                        <strong>
                          {item.kind ??
                            item.event ??
                            item.type ??
                            "Audit event"}
                        </strong>
                        <p>
                          {typeof item.detail === "string"
                            ? item.detail
                            : JSON.stringify(item.detail ?? {})}
                        </p>
                      </div>
                      <time>
                        {item.createdAt || item.created_at || item.at
                          ? new Date(
                              item.createdAt ?? item.created_at ?? item.at!,
                            ).toLocaleString()
                          : "Time unavailable"}
                      </time>
                    </div>
                  ))}
                </div>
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
                      ? "No confirmed trades, fills, or trading statistics are available. Draft and policy events appear here as you work."
                      : "Authenticate your wallet to read your audit history."}
                  </p>
                </Empty>
              )}
            </section>
          )}
          {view === "Integration" && (
            <>
              <section className="workspace-section">
                <div className="section-heading">
                  <h2>Phase Zero verification</h2>
                  <span className="outline-badge amber-text">
                    EXECUTION BLOCKED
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
                        <p>{c.detail}</p>
                      </div>
                      <span className="mono muted">
                        {c.status.toUpperCase()}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
              <section className="trust-section">
                <Icon name="shield" size={28} />
                <div>
                  <h2>A clear trust boundary.</h2>
                  <p>
                    Execution policies are enforced by this backend. Native
                    Phoenix delegation may allow actions beyond your signed
                    policy. This system is not trustless or cryptographically
                    policy-bounded.
                  </p>
                  <p>
                    Revoking delegation stops delegated execution and can leave
                    an open position unmanaged. Policy expiry behavior must be
                    explicitly approved. No owner key or recovery phrase is
                    required.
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
                    Uses an ephemeral synthetic probability. It never enters the
                    live collector, creates a fill, or submits a transaction.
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
                    <input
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
          <footer className="page-footer">
            <span>
              EVENTUAL <span className="footer-separator">/</span> Trade your
              thesis, not just the price.
            </span>
            <span>Backend-enforced policies · Live execution disabled</span>
          </footer>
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
              {modal === "policy"
                ? "OWNER AUTHORIZATION"
                : modal === "wallet"
                  ? "YOUR WORKSPACE"
                  : modal === "index"
                    ? "CUSTOM PREDICTION INDEX"
                    : "THE THESIS BUILDER"}
            </span>
            <h2 id="dialog-title">
              {modal === "policy"
                ? "Your explicit execution limits."
                : modal === "wallet"
                  ? "Connect with conviction."
                  : modal === "index"
                    ? "Compose your signal."
                    : "What do you believe?"}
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
            key={policyThesis.id}
            thesis={policyThesis}
            owner={owner}
            request={request}
            onSaved={() => {
              setNotice(
                "Off-chain policy recorded. Live execution remains disabled.",
              );
              void refresh();
            }}
          />
        )}
        {modal === "wallet" && (
          <div className="wallet-content">
            <p>
              Connect a Solana wallet and sign an expiring authentication
              message. No transaction, funds, or trading permission is
              requested.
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
                <input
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
                  <select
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
                  <select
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
                Markets come from Phoenix metadata. Saving a draft does not
                initialize an account, delegate, or trade.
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
              <fieldset className="sizing">
                <legend>Position sizing</legend>
                <div className="form-grid">
                  <label>
                    Collateral · USD
                    <input
                      value={collateral}
                      onChange={(e) => setCollateral(e.target.value)}
                      inputMode="decimal"
                      placeholder="0.00"
                      required
                    />
                  </label>
                  <label>
                    Leverage · ×
                    <input
                      value={leverage}
                      onChange={(e) => setLeverage(e.target.value)}
                      inputMode="decimal"
                      required
                    />
                  </label>
                </div>
                <div className="notional">
                  <span>Position notional</span>
                  <strong>
                    {Number(collateral) > 0 && Number(leverage) > 0
                      ? `$${(Number(collateral) * Number(leverage)).toLocaleString(undefined, { maximumFractionDigits: 2 })}`
                      : "—"}
                  </strong>
                </div>
                <p className="fine-print">
                  Collateral is the margin assigned. Notional is your total
                  market exposure.
                </p>
              </fieldset>
              <div className="builder-warning">
                <Icon name="shield" />
                <p>
                  Owner policy approval, a dedicated isolated account, and
                  native delegation are required before arming. All three are
                  gated by integration validation.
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
                <input
                  value={indexName}
                  onChange={(e) => setIndexName(e.target.value)}
                  placeholder="Name the expectation you’re tracking"
                  maxLength={80}
                  required
                  autoFocus
                />
              </label>
              <p>
                Choose 2–4 active markets. Every constituent must have a valid,
                fresh quote.
              </p>
              {constituents.map((c, i) => (
                <fieldset className="index-constituent" key={i}>
                  <legend>Constituent {i + 1}</legend>
                  <label>
                    Prediction market
                    <select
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
                            {m.title}
                          </option>
                        ))}
                    </select>
                  </label>
                  <div className="form-grid">
                    <label>
                      Weight · bps
                      <input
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
                      <input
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
                      Invert · 10,000 − probability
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
              <p className="fine-print">
                Integer arithmetic rounds the final score down. Saved versions
                are immutable. Editing requires a new version; armed references
                stay frozen.
              </p>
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
}: {
  markets: Market[];
  loading: boolean;
  error: string | null;
  onSelect: (m: Market) => void;
}) {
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
            {markets.map((m) => {
              const fresh =
                m.valid &&
                m.receivedAt !== null &&
                Date.now() - m.receivedAt <= 20000;
              return (
                <tr key={m.marketId}>
                  <td>
                    <button className="market-name" onClick={() => onSelect(m)}>
                      {m.title}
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
                    <span className={fresh ? "quote-tag valid" : "quote-tag"}>
                      {fresh
                        ? "Valid midpoint"
                        : m.status !== "open"
                          ? m.status
                          : "Unknown"}
                    </span>
                    {!fresh && m.reason && (
                      <span className="market-id">{m.reason}</span>
                    )}
                  </td>
                  <td className="muted mono">{age(m.receivedAt)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {markets.length === 0 && (
        <Empty
          title={
            loading
              ? "Connecting to the signal desk…"
              : "Waiting for verified market data"
          }
          icon="Markets"
        >
          <p>
            {loading
              ? "Checking the API and shared Jupiter collector."
              : "No quotes have been received. Discovery and current probabilities will appear when the runtime can reach Jupiter."}
          </p>
          <span className="fine-print">
            No sample prices, fabricated timestamps, or fallback provider.
          </span>
        </Empty>
      )}
    </>
  );
}
