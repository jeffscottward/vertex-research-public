"use client";

import {
  type ApiClient,
  type BacktestRunSummary,
  createApiClient,
  type ForwardDriftAlert,
  type ForwardDriftCheckOutput,
  type ForwardDriftCreateInput,
  type ForwardDriftMonitor,
  type ForwardDriftMonitorSummary,
  type ForwardDriftRecordInput,
  type PaperForwardTickResult,
} from "@darkfactory/api";
import {
  Button,
  Input,
  KpiCard,
  KpiRow,
  Panel,
  StatusBadge,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableScroll,
} from "@darkfactory/ui";
import { Activity, AlertTriangle, Plus, ShieldCheck, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  isOperatorAccessDenied,
  OperatorAccessRequired,
} from "./agent-ops-client.tsx";
import { describeMarketDataFailure } from "./market-data-client.ts";
import { describeRun } from "./portfolio-combos-workspace.tsx";
import { DarkSelect } from "./wave4-controls.tsx";

// Forward drift: pin a finished backtest run as the baseline, record paper equity points and closed
// paper trades, and read five drift checks with warn/alert levels. Open alerts form the in-app
// inbox at the top of the page. Paper data only; nothing here places or changes orders.

export interface ForwardDriftGateway {
  readonly acknowledge: (id: string) => Promise<ForwardDriftAlert>;
  readonly create: (
    input: ForwardDriftCreateInput
  ) => Promise<ForwardDriftMonitor>;
  readonly get: (id: string) => Promise<ForwardDriftMonitor>;
  readonly list: () => Promise<
    Readonly<{
      monitors: readonly ForwardDriftMonitorSummary[];
      openAlerts: readonly ForwardDriftAlert[];
    }>
  >;
  readonly paperSet: (
    id: string,
    running: boolean
  ) => Promise<ForwardDriftMonitor>;
  readonly paperTick: (id: string) => Promise<PaperForwardTickResult | null>;
  readonly record: (
    input: ForwardDriftRecordInput
  ) => Promise<
    Readonly<{ monitor: ForwardDriftMonitor; raised: ForwardDriftAlert[] }>
  >;
  readonly runs: () => Promise<readonly BacktestRunSummary[]>;
}

export const createForwardDriftGateway = (
  client: ApiClient
): ForwardDriftGateway => ({
  acknowledge: (id) => client.backtestRuns.drift.acknowledge({ id }),
  create: (input) => client.backtestRuns.drift.create(input),
  get: (id) => client.backtestRuns.drift.get({ id }),
  list: () => client.backtestRuns.drift.list({}),
  paperSet: (id, running) =>
    client.backtestRuns.drift.paperSet({ id, running }),
  paperTick: async (id) =>
    (await client.backtestRuns.drift.paperTick({ id })).results[0] ?? null,
  record: (input) => client.backtestRuns.drift.record(input),
  runs: async () => (await client.backtestRuns.list({ limit: 100 })).runs,
});

/** Builds the API client on each call, so server rendering never reads `window`. */
export const createBrowserForwardDriftGateway = (): ForwardDriftGateway => {
  const current = () =>
    createForwardDriftGateway(
      createApiClient({ baseUrl: window.location.origin })
    );
  return {
    acknowledge: (id) => current().acknowledge(id),
    create: (input) => current().create(input),
    get: (id) => current().get(id),
    list: () => current().list(),
    paperSet: (id, running) => current().paperSet(id, running),
    paperTick: (id) => current().paperTick(id),
    record: (input) => current().record(input),
    runs: () => current().runs(),
  };
};

type Level = ForwardDriftCheckOutput["level"];

const LEVEL_STATUS: Readonly<
  Record<Level, "neutral" | "success" | "warning" | "destructive">
> = {
  alert: "destructive",
  insufficient: "neutral",
  ok: "success",
  warn: "warning",
};

const LEVEL_TEXT: Readonly<Record<Level, string>> = {
  alert: "Alert",
  insufficient: "Not enough data",
  ok: "OK",
  warn: "Warning",
};

const LevelBadge = ({ level }: Readonly<{ level: Level }>) => (
  <StatusBadge status={LEVEL_STATUS[level]}>{LEVEL_TEXT[level]}</StatusBadge>
);

/** Value text in the unit of the check; without a value, the cause the caller gives. */
export const formatCheckValue = (
  key: ForwardDriftCheckOutput["key"],
  value: number | null,
  whenMissing: string
): string => {
  if (value === null) return whenMissing;
  if (key === "drawdown" || key === "winRate")
    return `${(value * 100).toFixed(2)}%`;
  if (key === "losingStreak") return `${value}`;
  return value.toFixed(2);
};

type CheckSides = Pick<
  ForwardDriftCheckOutput,
  "baseline" | "forward" | "key" | "ratio" | "sample"
>;

const NO_BASELINE = "no baseline";

/** What `sample` counts for each check: trades, equity points or returns. */
const SAMPLE_NOUN: Readonly<Record<ForwardDriftCheckOutput["key"], string>> = {
  drawdown: "forward equity points",
  losingStreak: "forward trades",
  profitFactor: "forward trades",
  sharpe: "forward returns",
  winRate: "forward trades",
};

/**
 * Why a check has no forward value: no samples at all, a profit factor without a losing trade
 * (gross loss 0, so no factor), or a value the server did not compute (see Detail).
 */
export const missingForwardText = (
  check: Pick<CheckSides, "key" | "sample">
): string => {
  if (check.sample === 0) return `no ${SAMPLE_NOUN[check.key]} yet`;
  if (check.key === "profitFactor") return "no losing trade in the window";
  return "forward value not computed";
};

/** The ratio forward / baseline, or which side is missing. The Detail column gives the reason. */
export const formatCheckRatio = (check: CheckSides): string => {
  if (check.ratio !== null) return check.ratio.toFixed(2);
  const missing = [
    check.baseline === null ? NO_BASELINE : null,
    check.forward === null ? missingForwardText(check) : null,
  ].filter((side) => side !== null);
  return `not computable: ${missing.length === 0 ? "see Detail" : missing.join(", ")}`;
};

const EPOCH_MS = /^\d+$/u;
const ISO_TIME =
  /^(\d{4})-(\d{2})-(\d{2})(T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?(Z|[+-]\d{2}:\d{2})?$/u;

/**
 * Epoch milliseconds, or an ISO date or date-time; no zone means UTC. NaN otherwise, including a
 * day that the month does not have (Date.parse would roll 2026-02-30 over to March).
 */
const parseTime = (stamp: string): number => {
  if (EPOCH_MS.test(stamp)) return Number(stamp);
  const match = ISO_TIME.exec(stamp);
  if (match === null) return Number.NaN;
  const [, year, month, day, clock = "T00:00", zone = "Z"] = match;
  const calendar = new Date(
    Date.UTC(Number(year), Number(month) - 1, Number(day))
  );
  if (
    calendar.getUTCMonth() !== Number(month) - 1 ||
    calendar.getUTCDate() !== Number(day)
  )
    return Number.NaN;
  return Date.parse(`${year}-${month}-${day}${clock}${zone}`);
};

export type ParsedRows = Readonly<
  | { ok: true; rows: { t: number; value: number }[] }
  | { ok: false; message: string }
>;

/**
 * Parses "time, value" lines. Time is epoch milliseconds or an ISO date or date-time (UTC when no
 * zone is given); value is a number. Empty lines are skipped. The first bad line stops the parse.
 */
export const parseRows = (text: string, valueName: string): ParsedRows => {
  const rows: { t: number; value: number }[] = [];
  const lines = text.split(/\r?\n/u);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (line === "") continue;
    const [time, value, ...extra] = line.split(/[\s,;]+/u);
    const t = parseTime(String(time));
    const parsed = Number(value);
    if (
      extra.length > 0 ||
      value === undefined ||
      !Number.isFinite(t) ||
      !Number.isFinite(parsed)
    )
      return {
        message: `Line ${index + 1}: expected "time, ${valueName}"`,
        ok: false,
      };
    rows.push({ t, value: parsed });
  }
  return { ok: true, rows };
};

const CHART_WIDTH = 960;
const CHART_HEIGHT = 220;

/**
 * SVG paths of the baseline and forward equity, each as a ratio of its first value, on one value
 * scale. Each series uses its own time axis (index spread over the width), so their shapes compare.
 */
export const comparePaths = (
  baseline: readonly Readonly<{ equity: number }>[],
  forward: readonly Readonly<{ equity: number }>[],
  width: number,
  height: number
): Readonly<{ baseline: string; forward: string }> => {
  const ratios = (series: readonly Readonly<{ equity: number }>[]) => {
    const first = series[0]?.equity ?? 1;
    return series.map((point) => point.equity / first);
  };
  const base = ratios(baseline);
  const ahead = ratios(forward);
  const all = [...base, ...ahead];
  const low = Math.min(...all, 1);
  const range = Math.max(1e-9, Math.max(...all, 1) - low);
  const path = (values: readonly number[]) =>
    values
      .map(
        (value, index) =>
          `${index === 0 ? "M" : "L"}${((index / Math.max(1, values.length - 1)) * width).toFixed(1)},${(height - ((value - low) / range) * height).toFixed(1)}`
      )
      .join(" ");
  return { baseline: path(base), forward: path(ahead) };
};

const time = (value: Date): string =>
  value.toISOString().replace("T", " ").slice(0, 16);

const AlertList = ({
  alerts,
  labels,
  onAcknowledge,
  busy,
}: Readonly<{
  alerts: readonly ForwardDriftAlert[];
  labels: Readonly<Record<string, string>>;
  onAcknowledge?: (id: string) => void;
  busy: boolean;
}>) =>
  alerts.length === 0 ? (
    <p className="text-muted-foreground text-sm">No open drift alerts.</p>
  ) : (
    <ul className="grid grid-cols-1 gap-2">
      {alerts.map((alert) => (
        <li
          className="flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm"
          key={alert.id}
        >
          <LevelBadge level={alert.level} />
          <span className="wrap-anywhere min-w-0 font-medium">
            {labels[alert.monitorId] ?? "Monitor"}
          </span>
          <span className="min-w-0 flex-1 break-words">{alert.message}</span>
          <span className="text-muted-foreground tabular-nums">
            {time(alert.createdAt)}
          </span>
          {onAcknowledge === undefined || alert.acknowledgedAt !== null ? (
            <span className="text-muted-foreground">
              {alert.acknowledgedAt === null ? "Open" : "Acknowledged"}
            </span>
          ) : (
            <Button
              disabled={busy}
              onClick={() => onAcknowledge(alert.id)}
              size="sm"
              type="button"
              variant="outline"
            >
              Acknowledge
            </Button>
          )}
        </li>
      ))}
    </ul>
  );

const ChecksTable = ({
  checks,
}: Readonly<{ checks: readonly ForwardDriftCheckOutput[] }>) => (
  // `relative` keeps the sr-only "Status:" labels of the level badges inside the scroll box.
  <div className="relative overflow-x-auto">
    <Table
      className="w-full text-left text-sm"
      containerClassName="overflow-visible"
    >
      <TableCaption className="sr-only">Drift checks</TableCaption>
      <TableHeader>
        <TableRow className="border-b">
          {[
            "Check",
            "Baseline",
            "Paper",
            "Ratio",
            "Warn at",
            "Alert at",
            "Level",
            "Detail",
          ].map((heading) => (
            <TableHead
              className="px-2 py-2 font-medium text-muted-foreground"
              key={heading}
              scope="col"
            >
              {heading}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {checks.map((check) => (
          <TableRow
            className="border-b [&>td]:align-top [&>th]:align-top"
            key={check.key}
          >
            <TableHead
              className="h-auto whitespace-normal px-2 py-2 font-medium"
              scope="row"
            >
              {check.label}
            </TableHead>
            <TableCell className="whitespace-normal px-2 py-2 tabular-nums">
              {formatCheckValue(check.key, check.baseline, NO_BASELINE)}
            </TableCell>
            <TableCell className="whitespace-normal px-2 py-2 tabular-nums">
              {formatCheckValue(
                check.key,
                check.forward,
                missingForwardText(check)
              )}
            </TableCell>
            <TableCell className="whitespace-normal px-2 py-2 tabular-nums">
              {formatCheckRatio(check)}
            </TableCell>
            <TableCell className="whitespace-normal px-2 py-2 tabular-nums">
              {check.warnAt}
            </TableCell>
            <TableCell className="whitespace-normal px-2 py-2 tabular-nums">
              {check.alertAt}
            </TableCell>
            <TableCell className="whitespace-normal px-2 py-2">
              <LevelBadge level={check.level} />
            </TableCell>
            <TableCell className="whitespace-normal px-2 py-2 text-muted-foreground">
              {check.reason} ({check.sample}/{check.minSample} samples)
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  </div>
);

const RecordForm = ({
  monitor,
  onRecorded,
  gateway,
}: Readonly<{
  monitor: ForwardDriftMonitor;
  onRecorded: (
    result: Readonly<{
      monitor: ForwardDriftMonitor;
      raised: ForwardDriftAlert[];
    }>
  ) => void;
  gateway: ForwardDriftGateway;
}>) => {
  const pointsId = useId();
  const tradesId = useId();
  const [points, setPoints] = useState("");
  const [trades, setTrades] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = useCallback(async () => {
    const parsedPoints = parseRows(points, "equity");
    const parsedTrades = parseRows(trades, "pnl");
    if (!parsedPoints.ok) return setFailure(parsedPoints.message);
    if (!parsedTrades.ok) return setFailure(parsedTrades.message);
    setBusy(true);
    setFailure(null);
    try {
      onRecorded(
        await gateway.record({
          id: monitor.id,
          points: parsedPoints.rows.map((row) => ({
            equity: row.value,
            t: row.t,
          })),
          source: "paper",
          trades: parsedTrades.rows.map((row) => ({
            pnl: row.value,
            t: row.t,
          })),
        })
      );
      setPoints("");
      setTrades("");
    } catch (error) {
      setFailure(describeMarketDataFailure(error).message);
    } finally {
      setBusy(false);
    }
  }, [gateway, monitor.id, onRecorded, points, trades]);

  return (
    <section
      aria-label="Record paper results"
      className="grid grid-cols-1 gap-3"
    >
      <h3 className="font-semibold">Record paper results</h3>
      <p className="text-muted-foreground text-sm">
        One line per value: time (ISO date or epoch milliseconds), then the
        value. New lines must be later than the stored ones. Paper data only.
      </p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="grid min-w-0 grid-cols-1 gap-1">
          <label className="font-medium text-sm" htmlFor={pointsId}>
            Paper equity points (time, equity)
          </label>
          <textarea
            className="min-h-32 rounded-md border bg-background p-3 font-mono text-sm"
            id={pointsId}
            onChange={(event) => setPoints(event.target.value)}
            placeholder={"2026-10-01, 10000\n2026-10-02, 10120"}
            value={points}
          />
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-1">
          <label className="font-medium text-sm" htmlFor={tradesId}>
            Closed paper trades (time, pnl)
          </label>
          <textarea
            className="min-h-32 rounded-md border bg-background p-3 font-mono text-sm"
            id={tradesId}
            onChange={(event) => setTrades(event.target.value)}
            placeholder={"2026-10-02, 120\n2026-10-03, -45"}
            value={trades}
          />
        </div>
      </div>
      <div>
        <Button
          disabled={busy || (points.trim() === "" && trades.trim() === "")}
          onClick={() => {
            void submit();
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          Record and check drift
        </Button>
      </div>
      {failure === null ? null : (
        <p className="text-destructive text-sm" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
};

const formatDriftTimestamp = (ms: number | null): string =>
  ms === null ? "No shift" : new Date(ms).toISOString().slice(0, 10);

const formatDriftPercent = (value: number | null): string =>
  value === null ? "No shift" : `${(value * 100).toFixed(2)}%`;

const StatisticalDriftPanel = ({
  diagnostics,
}: Readonly<{ diagnostics: ForwardDriftMonitor["diagnostics"] }>) => {
  const {
    adwin,
    adwinReason,
    distribution,
    distributionReason,
    pageHinkley,
    pageHinkleyReason,
  } = diagnostics;

  return (
    <section
      aria-label="Statistical distribution drift and online change-point diagnostics"
      className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-card p-3"
      data-statistical-drift
    >
      <div className="space-y-1">
        <h3 className="font-semibold text-sm">
          Statistical drift &amp; online change-point diagnostics
        </h3>
        <p className="text-muted-foreground text-xs">
          Advisory research diagnostics comparing baseline and paper return
          distributions (KS, PSI, Wasserstein-1) and scanning paper returns
          causally for regime shifts (Page-Hinkley, ADWIN). Paper data only.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div
          className="space-y-1 rounded-md border border-border/70 p-2.5 text-xs"
          data-distribution-drift
        >
          <p className="font-medium text-foreground">
            Distribution drift (KS · PSI · W1)
          </p>
          {distribution === null ? (
            <p className="text-muted-foreground">{distributionReason}</p>
          ) : (
            <dl className="grid grid-cols-2 gap-x-2 gap-y-1 font-mono">
              <dt className="text-muted-foreground">Status</dt>
              <dd className="text-right font-semibold uppercase">
                {distribution.level}
              </dd>
              <dt className="text-muted-foreground">KS D (p)</dt>
              <dd className="text-right">
                {distribution.ksStatistic.toFixed(3)} (
                {distribution.ksPValue < 0.001
                  ? "<0.001"
                  : distribution.ksPValue.toFixed(3)}
                )
              </dd>
              <dt className="text-muted-foreground">
                PSI ({distribution.psiBins} bins)
              </dt>
              <dd className="text-right">
                {distribution.psi.toFixed(3)} ({distribution.psiBand})
              </dd>
              <dt className="text-muted-foreground">Wasserstein-1</dt>
              <dd className="text-right">
                {formatDriftPercent(distribution.wasserstein)}
                {distribution.normalizedWasserstein === null
                  ? ""
                  : ` (${distribution.normalizedWasserstein.toFixed(2)}σ)`}
              </dd>
            </dl>
          )}
        </div>
        <div
          className="space-y-1 rounded-md border border-border/70 p-2.5 text-xs"
          data-page-hinkley-drift
        >
          <p className="font-medium text-foreground">
            Page-Hinkley stream test
          </p>
          {pageHinkley === null ? (
            <p className="text-muted-foreground">{pageHinkleyReason}</p>
          ) : (
            <dl className="grid grid-cols-2 gap-x-2 gap-y-1 font-mono">
              <dt className="text-muted-foreground">Shift</dt>
              <dd className="text-right font-semibold uppercase">
                {pageHinkley.detected ? pageHinkley.direction : "none"}
              </dd>
              <dt className="text-muted-foreground">Down / Up score</dt>
              <dd className="text-right">
                {pageHinkley.maxDownwardScore.toFixed(2)} /{" "}
                {pageHinkley.maxUpwardScore.toFixed(2)}
              </dd>
              <dt className="text-muted-foreground">Threshold</dt>
              <dd className="text-right">{pageHinkley.threshold.toFixed(1)}</dd>
              <dt className="text-muted-foreground">Detected at</dt>
              <dd className="text-right">
                {formatDriftTimestamp(pageHinkley.changeAt)}
              </dd>
            </dl>
          )}
        </div>
        <div
          className="space-y-1 rounded-md border border-border/70 p-2.5 text-xs"
          data-adwin-drift
        >
          <p className="font-medium text-foreground">ADWIN adaptive window</p>
          {adwin === null ? (
            <p className="text-muted-foreground">{adwinReason}</p>
          ) : (
            <dl className="grid grid-cols-2 gap-x-2 gap-y-1 font-mono">
              <dt className="text-muted-foreground">Mean shift</dt>
              <dd className="text-right font-semibold uppercase">
                {adwin.detected ? "detected" : "none"}
              </dd>
              <dt className="text-muted-foreground">Prior / Recent</dt>
              <dd className="text-right">
                {formatDriftPercent(adwin.priorMean)} /{" "}
                {formatDriftPercent(adwin.recentMean)}
              </dd>
              <dt className="text-muted-foreground">Delta / Bound</dt>
              <dd className="text-right">
                {formatDriftPercent(adwin.meanDelta)} /{" "}
                {formatDriftPercent(adwin.bound)}
              </dd>
              <dt className="text-muted-foreground">Split date</dt>
              <dd className="text-right">
                {formatDriftTimestamp(adwin.changeAt)}
              </dd>
            </dl>
          )}
        </div>
      </div>
    </section>
  );
};

/** One-line summary of a paper tick for the status line. */
const describeTick = (result: PaperForwardTickResult | null): string =>
  result === null
    ? "The tick found no monitor"
    : `Tick: ${result.newPoints} points, ${result.newTrades} trades, ${result.raised} new alerts${result.note === null ? "" : `. ${result.note}`}`;

const PaperRunner = ({
  monitor,
  gateway,
  onChanged,
}: Readonly<{
  monitor: ForwardDriftMonitor;
  gateway: ForwardDriftGateway;
  onChanged: (monitor: ForwardDriftMonitor) => void;
}>) => {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const running = monitor.paper.status === "running";

  const run = useCallback(
    async (work: () => Promise<ForwardDriftMonitor>) => {
      setBusy(true);
      setFailure(null);
      try {
        onChanged(await work());
      } catch (error) {
        setFailure(describeMarketDataFailure(error).message);
      } finally {
        setBusy(false);
      }
    },
    [onChanged]
  );

  return (
    <section
      aria-label="Paper forward runner"
      className="grid grid-cols-1 gap-3"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="font-semibold">Paper forward runner</h3>
        <StatusBadge status={running ? "success" : "neutral"}>
          {running ? "Running" : "Stopped"}
        </StatusBadge>
      </div>
      <p className="text-muted-foreground text-sm">
        Runs the baseline strategy on new stored bars after the backtest end
        date, with simulated fills and the run's cost settings. Paper only: no
        broker connection and no orders. The scheduler ticks every running
        runner.
      </p>
      <p className="text-sm">
        Last tick:{" "}
        {monitor.paper.tickedAt === null
          ? "never"
          : time(monitor.paper.tickedAt)}
        {monitor.paper.note === null ? "" : ` (${monitor.paper.note})`}
      </p>
      <div className="flex flex-wrap gap-3">
        <Button
          disabled={busy}
          onClick={() => {
            setMessage(null);
            void run(() => gateway.paperSet(monitor.id, !running));
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          {running ? "Stop paper runner" : "Start paper runner"}
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            void run(async () => {
              setMessage(describeTick(await gateway.paperTick(monitor.id)));
              return gateway.get(monitor.id);
            });
          }}
          size="sm"
          type="button"
          variant="secondary"
        >
          Run one tick now
        </Button>
      </div>
      {message === null ? null : (
        <p className="text-sm" role="status">
          {message}
        </p>
      )}
      {failure === null ? null : (
        <p className="text-destructive text-sm" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
};

const DriftPanel = ({
  monitor,
  gateway,
  onRecorded,
  raised,
}: Readonly<{
  monitor: ForwardDriftMonitor;
  gateway: ForwardDriftGateway;
  onRecorded: (
    result: Readonly<{
      monitor: ForwardDriftMonitor;
      raised: ForwardDriftAlert[];
    }>
  ) => void;
  raised: readonly ForwardDriftAlert[];
}>) => {
  const paths = comparePaths(
    monitor.baseline.equity,
    monitor.points,
    CHART_WIDTH,
    CHART_HEIGHT
  );
  return (
    <section aria-label="Drift panel" className="grid grid-cols-1 gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="wrap-anywhere min-w-0 font-semibold text-lg">
          {monitor.label}
        </h2>
        <LevelBadge level={monitor.level} />
      </div>
      <p className="wrap-anywhere text-muted-foreground text-sm">
        Baseline: {monitor.baseline.label} ({monitor.baseline.engineVersion}
        {monitor.strategyRevision === null
          ? ", no strategy revision"
          : `, revision ${monitor.strategyRevision.slice(0, 12)}`}
        ). Paper: {monitor.pointCount} points, {monitor.tradeCount} trades.
      </p>
      {raised.length === 0 ? null : (
        <p className="text-sm" role="status">
          New alerts from this recording: {raised.length}
        </p>
      )}
      <ChecksTable checks={monitor.checks} />
      <figure className="grid grid-cols-1 gap-2">
        <svg
          aria-label="Baseline and paper equity, each from its own start"
          className="h-auto w-full rounded-md border bg-background"
          role="img"
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        >
          <path
            d={paths.baseline}
            fill="none"
            stroke="var(--muted-foreground)"
            strokeDasharray="6 4"
            strokeWidth={1.25}
          />
          <path
            d={paths.forward}
            fill="none"
            stroke="var(--vx-gold)"
            strokeWidth={2}
          />
        </svg>
        <figcaption className="text-muted-foreground text-xs">
          Dashed: backtest baseline. Solid: paper. Both start at 1.
        </figcaption>
      </figure>
      <StatisticalDriftPanel diagnostics={monitor.diagnostics} />
      <PaperRunner
        gateway={gateway}
        key={`paper-${monitor.id}`}
        monitor={monitor}
        onChanged={(next) => onRecorded({ monitor: next, raised: [] })}
      />
      <RecordForm
        gateway={gateway}
        key={monitor.id}
        monitor={monitor}
        onRecorded={onRecorded}
      />
      <section aria-label="Monitor alerts" className="grid grid-cols-1 gap-2">
        <h3 className="font-semibold">Alerts for this monitor</h3>
        <AlertList
          alerts={monitor.alerts}
          busy={false}
          labels={{ [monitor.id]: monitor.label }}
        />
      </section>
    </section>
  );
};

const SPARK_PATHS: Readonly<Record<Level, { d: string; stroke: string }>> = {
  alert: {
    d: "M2 6 L18 10 L36 16 L54 20 L70 22",
    stroke: "var(--destructive)",
  },
  insufficient: {
    d: "M2 13 L70 13",
    stroke: "var(--muted-foreground)",
  },
  ok: { d: "M2 18 L18 14 L36 15 L54 9 L70 6", stroke: "var(--success)" },
  warn: { d: "M2 10 L18 12 L36 15 L54 14 L70 17", stroke: "var(--warning)" },
};

const DriftSparkline = ({ level }: Readonly<{ level: Level }>) => {
  const spark = SPARK_PATHS[level];
  return (
    <svg aria-hidden="true" className="h-6 w-18 shrink-0" viewBox="0 0 72 24">
      <path
        d={spark.d}
        fill="none"
        stroke={spark.stroke}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
      />
    </svg>
  );
};

const NewMonitorForm = ({
  busy,
  first,
  onCreate,
  runs,
}: Readonly<{
  busy: boolean;
  first: BacktestRunSummary;
  onCreate: (input: ForwardDriftCreateInput) => void;
  runs: readonly BacktestRunSummary[];
}>) => {
  const [baselineId, setBaselineId] = useState(first.id);
  const [label, setLabel] = useState("");
  const baselineLabelId = useId();
  const baselineFieldId = useId();
  const labelFieldId = useId();
  const baseline = runs.find((run) => run.id === baselineId) ?? first;
  const runOptions = runs.map((run) => ({
    label: describeRun(run),
    value: run.id,
  }));
  return (
    <div className="grid gap-4 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] sm:items-end">
      <div className="grid min-w-0 grid-cols-1 gap-1.5">
        <span className="font-medium text-sm" id={baselineLabelId}>
          Baseline backtest run
        </span>
        <DarkSelect
          ariaLabelledBy={baselineLabelId}
          id={baselineFieldId}
          onChange={setBaselineId}
          options={runOptions}
          value={baseline.id}
        />
      </div>
      <div className="grid min-w-0 grid-cols-1 gap-1.5">
        <label className="font-medium text-sm" htmlFor={labelFieldId}>
          Monitor name
        </label>
        <Input
          className="min-h-11"
          id={labelFieldId}
          maxLength={120}
          onChange={(event) => setLabel(event.target.value)}
          placeholder="e.g. SPY VRP Paper Monitor"
          value={label}
        />
      </div>
      <Button
        disabled={busy || label.trim() === ""}
        onClick={() => {
          onCreate({
            baselineRunId: baseline.id,
            expectedRevision: baseline.strategyRevision,
            label: label.trim(),
          });
          setLabel("");
        }}
        type="button"
      >
        Create monitor
      </Button>
    </div>
  );
};

type LoadState =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "forbidden" }>
  | Readonly<{ type: "error"; message: string }>
  | Readonly<{
      type: "ready";
      runs: readonly BacktestRunSummary[];
      monitors: readonly ForwardDriftMonitorSummary[];
      openAlerts: readonly ForwardDriftAlert[];
    }>;

export const ForwardDriftWorkspace = ({
  gateway,
}: Readonly<{ gateway?: ForwardDriftGateway }>) => {
  const api = useMemo(
    () => gateway ?? createBrowserForwardDriftGateway(),
    [gateway]
  );
  const [state, setState] = useState<LoadState>({ type: "loading" });
  const [selected, setSelected] = useState<ForwardDriftMonitor | null>(null);
  const [raised, setRaised] = useState<readonly ForwardDriftAlert[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  const reload = useCallback(async () => {
    try {
      const [runs, listed] = await Promise.all([api.runs(), api.list()]);
      setState({
        monitors: listed.monitors,
        openAlerts: listed.openAlerts,
        runs: runs.filter((run) => run.status === "succeeded"),
        type: "ready",
      });
    } catch (error) {
      setState(
        isOperatorAccessDenied(error)
          ? { type: "forbidden" }
          : { message: describeMarketDataFailure(error).message, type: "error" }
      );
    }
  }, [api]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const act = useCallback(
    async (work: () => Promise<void>) => {
      setBusy(true);
      setFailure(null);
      try {
        await work();
        await reload();
      } catch (error) {
        setFailure(describeMarketDataFailure(error).message);
      } finally {
        setBusy(false);
      }
    },
    [reload]
  );

  // A recording can finish after the operator opened another monitor; keep that monitor shown.
  const shownId = useRef<string | null>(null);
  useEffect(() => {
    shownId.current = selected?.id ?? null;
  }, [selected]);

  const onRecorded = useCallback(
    (
      result: Readonly<{
        monitor: ForwardDriftMonitor;
        raised: ForwardDriftAlert[];
      }>
    ) => {
      if (shownId.current === result.monitor.id) {
        setSelected(result.monitor);
        setRaised(result.raised);
      }
      void reload();
    },
    [reload]
  );

  if (state.type === "loading")
    return (
      <p className="text-sm" role="status">
        Loading drift monitors
      </p>
    );
  if (state.type === "forbidden")
    return <OperatorAccessRequired feature="instant-backtest" />;
  if (state.type === "error")
    return (
      <p className="text-destructive text-sm" role="alert">
        {state.message}
      </p>
    );

  const labels = Object.fromEntries(
    state.monitors.map((monitor) => [monitor.id, monitor.label])
  );
  const runningCount = state.monitors.filter(
    (monitor) => monitor.paper.status === "running"
  ).length;
  const withinBandCount = state.monitors.filter(
    (monitor) => monitor.level === "ok"
  ).length;

  return (
    // One column of minmax(0, 1fr): a long run name or a wide table cannot widen the page.
    <div className="grid grid-cols-1 gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground text-sm">
          Paper data only. An alert compares paper results with the backtest
          that is the baseline; it does not change, stop or place anything.
        </p>
        <Button
          aria-expanded={createOpen}
          onClick={() => setCreateOpen((open) => !open)}
          size="sm"
          type="button"
        >
          {createOpen ? (
            <X aria-hidden="true" className="size-4" />
          ) : (
            <Plus aria-hidden="true" className="size-4" />
          )}
          <span>{createOpen ? "Close drawer" : "New drift monitor"}</span>
        </Button>
      </div>

      <KpiRow label="Forward drift summary">
        <KpiCard
          hint={`${runningCount} paper runner${runningCount === 1 ? "" : "s"} active`}
          icon={<Activity />}
          label="Active monitors"
          value={state.monitors.length}
        />
        <KpiCard
          hint="Read-only alerts comparing paper vs baseline"
          icon={<AlertTriangle />}
          label="Open drift alerts"
          value={state.openAlerts.length}
        />
        <KpiCard
          hint="Monitors passing all drift checks"
          icon={<ShieldCheck />}
          label="Within band"
          value={withinBandCount}
        />
      </KpiRow>

      {createOpen ? (
        <Panel
          data-drift-create-drawer=""
          description="Pin a finished backtest run as the baseline for a new paper drift monitor."
          headingId="forward-drift-new-monitor"
          title="New monitor"
        >
          <section aria-label="New monitor" className="grid grid-cols-1 gap-3">
            {state.runs[0] === undefined ? (
              <p className="text-muted-foreground text-sm">
                No finished backtest runs. Run a backtest on the Backtest runs
                page first.
              </p>
            ) : (
              <NewMonitorForm
                busy={busy}
                first={state.runs[0]}
                onCreate={(input) => {
                  shownId.current = null;
                  void act(async () => {
                    const created = await api.create(input);
                    setRaised([]);
                    setSelected(created);
                    setCreateOpen(false);
                  });
                }}
                runs={state.runs}
              />
            )}
          </section>
        </Panel>
      ) : null}

      {failure === null ? null : (
        <p className="text-destructive text-sm" role="alert">
          {failure}
        </p>
      )}

      <Panel
        flush
        headingId="forward-drift-monitors"
        title={`Monitors (${state.monitors.length})`}
      >
        <section aria-label="Monitors">
          {state.monitors.length === 0 ? (
            <p className="p-4 text-muted-foreground text-sm">
              No drift monitors yet. Create one from a finished backtest run.
            </p>
          ) : (
            <TableScroll label="Forward drift monitors" minWidth="42rem">
              <Table data-click-private="">
                <TableCaption className="sr-only">
                  Forward drift monitors
                </TableCaption>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">Monitor</TableHead>
                    <TableHead scope="col">Drift spark</TableHead>
                    <TableHead scope="col">Paper runner</TableHead>
                    <TableHead numeric scope="col">
                      Samples
                    </TableHead>
                    <TableHead scope="col">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {state.monitors.map((monitor) => (
                    <TableRow
                      className={
                        selected?.id === monitor.id
                          ? "bg-primary/10"
                          : undefined
                      }
                      key={monitor.id}
                    >
                      <TableHead
                        className="h-auto whitespace-normal font-medium"
                        scope="row"
                      >
                        <button
                          aria-current={
                            selected?.id === monitor.id ? "true" : undefined
                          }
                          className="wrap-anywhere inline-flex min-h-11 max-w-full cursor-pointer items-center text-left font-medium text-foreground underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                          disabled={busy}
                          onClick={() => {
                            // A recording for the old monitor that ends now must not change this panel.
                            shownId.current = monitor.id;
                            void act(async () => {
                              const next = await api.get(monitor.id);
                              setRaised([]);
                              setSelected(next);
                            });
                          }}
                          type="button"
                        >
                          {monitor.label}
                        </button>
                      </TableHead>
                      <TableCell>
                        <DriftSparkline level={monitor.level} />
                      </TableCell>
                      <TableCell>
                        <StatusBadge
                          status={
                            monitor.paper.status === "running"
                              ? "success"
                              : "neutral"
                          }
                        >
                          {monitor.paper.status === "running"
                            ? "Running"
                            : "Stopped"}
                        </StatusBadge>
                      </TableCell>
                      <TableCell className="tabular-nums" numeric>
                        {monitor.pointCount} points, {monitor.tradeCount} trades
                        {monitor.paper.status === "running"
                          ? ", paper runner on"
                          : ""}
                      </TableCell>
                      <TableCell>
                        <LevelBadge level={monitor.level} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableScroll>
          )}
        </section>
      </Panel>

      <section
        aria-label="Open drift alerts"
        className="grid grid-cols-1 gap-3"
      >
        <h2 className="font-semibold text-lg">
          Open drift alerts ({state.openAlerts.length})
        </h2>
        <AlertList
          alerts={state.openAlerts}
          busy={busy}
          labels={labels}
          onAcknowledge={(id) => {
            void act(async () => {
              await api.acknowledge(id);
              if (selected !== null) setSelected(await api.get(selected.id));
            });
          }}
        />
      </section>

      {selected === null ? null : (
        <Panel headingId="forward-drift-selected" title="Selected monitor">
          <DriftPanel
            gateway={api}
            monitor={selected}
            onRecorded={onRecorded}
            raised={raised}
          />
        </Panel>
      )}
    </div>
  );
};
