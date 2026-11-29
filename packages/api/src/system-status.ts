import type { DeployServiceStatusOutput } from "./contracts/agent-ops.ts";
import type {
  ConnectivityHealthOutput,
  ConnectivityIssue,
} from "./contracts/connectivity.ts";
import type { CapabilityProjection } from "./contracts/dashboard.ts";
import type { EngineStatus, EnginesStatusOutput } from "./contracts/engines.ts";
import type { OpenbbSourceStatus } from "./contracts/openbb.ts";
import type {
  PortfolioAccountMode,
  PortfolioAccountModeError,
  PortfolioGatewayState,
} from "./contracts/portfolio-monitor.ts";
import type { OpenbbPriceFreshnessOutput } from "./contracts/price-freshness.ts";
import type {
  SystemEntityBreakdown,
  SystemEntityGroup,
  SystemEntityItem,
  SystemEntityState,
  SystemServiceGroup,
  SystemServiceItem,
  SystemServiceState,
  SystemServiceSubItem,
  SystemStatusEntityTotals,
  SystemStatusMetric,
  SystemStatusOverall,
  SystemStatusOverallState,
  SystemStatusOverviewOutput,
  SystemStatusServiceCounts,
} from "./contracts/system-status.ts";

// Pure evaluator for the Vertex System Status page (/status). It turns the results of the
// read-only probes of packages/api/src/server/system-status.ts into one SystemStatusOverviewOutput.
//
// A state is a statement about evidence:
// - `operational`, `degraded` and `outage` need an answer from a probe or recorded collector
//   results.
// - `not_probed`: configured or switched on, and this page has no check for it.
// - `idle`: the source answered and reports nothing to run.
// - `unconfigured`: the setting is absent, the repository is not wired, or the capability is off.
// - A record type whose query failed is `unread` and its counts are null, never zero.
// A `since` value is the start of the current state as the source reports it (a container start
// or stop, the start of the gateway state, the time a source became overdue). It is null when the
// source reports no start: a snapshot time, the newest record time and the last failure time are
// metrics or text. The time of this check is never used in place of a source time.

export type SystemStatusProbe<T> =
  | Readonly<{ kind: "ok"; value: T }>
  | Readonly<{ kind: "unconfigured"; reason: string }>
  | Readonly<{ kind: "error"; message: string }>;

// The collector records of one feed that the connectivity read returned.
export type SystemStatusFeedRecords = Readonly<{
  count: number;
  // The time of the newest of these records. Null when no record was read.
  newestAt: string | null;
}>;

export type SystemStatusConnectivitySample = Readonly<{
  // False when the alert state repository is not wired: `health.pendingDelivery` is then null
  // without a read.
  deliveryStateRead: boolean;
  // The flow collector records by provider id of the connectivity result (`quantdata`,
  // `ibkr-history`). A provider without an entry has no record. Null: the flow repository is not
  // wired.
  flowRecords: Readonly<Record<string, SystemStatusFeedRecords>> | null;
  health: ConnectivityHealthOutput;
  // The OpenBB ingest runs. Null: the OpenBB repository is not wired.
  openbbRuns: SystemStatusFeedRecords | null;
}>;

export type SystemStatusDeployContainer = Pick<
  DeployServiceStatusOutput,
  | "exitCode"
  | "finishedAt"
  | "health"
  | "oomKilled"
  | "present"
  | "restartCount"
  | "running"
  | "service"
  | "startedAt"
  | "status"
> &
  Readonly<{ logErrorLines: number | null }>;

// The part of the QuantVPS deployment snapshot that this page reads. Positions, orders, fills,
// equity, risk, logs and the host label stay on the server side of the probe.
export type SystemStatusDeploySample = Readonly<{
  containers: readonly SystemStatusDeployContainer[];
  snapshotAgeSeconds: number;
  snapshotGeneratedAt: string;
  snapshotStale: boolean;
  v2SnapshotFailed: boolean;
}>;

export type SystemStatusIbkrMonitorSample = Readonly<{
  connected: boolean;
  gateway: PortfolioGatewayState;
  mode: PortfolioAccountMode | null;
  modeError: PortfolioAccountModeError | null;
  // Start of the current gateway state, as the bridge reports it.
  since: string | null;
  // True when the last IBKR data is older than `staleAfterSeconds`, or the bridge reports none.
  stale: boolean;
  staleAfterSeconds: number;
}>;

export type SystemStatusOpenbbSourcesSample = Readonly<{
  monitoredCount: number;
  overdue: readonly OpenbbSourceStatus[];
}>;

export type SystemStatusRuntimeFlags = Readonly<{
  ntfyConfigured: boolean;
  portfolioMonitorConfigured: boolean;
}>;

export type SystemStatusAgentOpsSample = Readonly<{
  failedLast24h: number;
  latestEventAt: string | null;
  paperStageCounts: Readonly<Record<string, number>>;
  statusCounts: Readonly<Record<string, number>>;
}>;

export type SystemStatusEntityRow = Readonly<{
  status: string;
  updatedAt: string;
}>;

export type SystemStatusPriceAlertSample = Readonly<{
  updatedAt: string;
}>;

export type SystemStatusSignalAlertSample = Readonly<{
  fireCount: number;
  updatedAt: string;
}>;

export type SystemStatusOptimizationSample = Readonly<{
  createdAt: string;
  storedTrialCount: number;
}>;

// The rows of one list read with the row limit that the read used. The evaluator sets `capped`
// from these two values, so a limit is written in one place only (the server probe).
export type SystemStatusListSample<Row> = Readonly<{
  // Null when the read has no row limit.
  limit: number | null;
  rows: readonly Row[];
}>;

export type SystemStatusEntitiesInput = Readonly<{
  agentOps: SystemStatusProbe<SystemStatusAgentOpsSample>;
  autopilotCampaigns: SystemStatusProbe<
    SystemStatusListSample<SystemStatusEntityRow>
  >;
  backtestRuns: SystemStatusProbe<
    SystemStatusListSample<SystemStatusEntityRow>
  >;
  deploymentRequests: SystemStatusProbe<
    SystemStatusListSample<SystemStatusEntityRow>
  >;
  goLiveDrafts: SystemStatusProbe<
    SystemStatusListSample<SystemStatusEntityRow> &
      Readonly<{ tradingDay: string }>
  >;
  optimizationRuns: SystemStatusProbe<
    SystemStatusListSample<SystemStatusOptimizationSample>
  >;
  priceAlerts: SystemStatusProbe<
    SystemStatusListSample<SystemStatusPriceAlertSample>
  >;
  signalAlerts: SystemStatusProbe<
    SystemStatusListSample<SystemStatusSignalAlertSample>
  >;
  strategies: SystemStatusProbe<SystemStatusListSample<SystemStatusEntityRow>>;
}>;

export type EvaluateSystemStatusInput = Readonly<{
  capabilities: CapabilityProjection;
  checkedAt: Date;
  connectivity: SystemStatusProbe<SystemStatusConnectivitySample>;
  deployStatus: SystemStatusProbe<SystemStatusDeploySample>;
  enginesStatus: SystemStatusProbe<EnginesStatusOutput>;
  entities: SystemStatusEntitiesInput;
  ibkrMonitor: SystemStatusProbe<SystemStatusIbkrMonitorSample>;
  openbbSources: SystemStatusProbe<SystemStatusOpenbbSourcesSample>;
  priceFreshness: SystemStatusProbe<OpenbbPriceFreshnessOutput>;
  runtimeFlags: SystemStatusRuntimeFlags;
}>;

type FailedProbe = Exclude<SystemStatusProbe<unknown>, { kind: "ok" }>;

const NO_ACTION = "No action needed";
const SUB_ITEM_LIMIT = 120;
const HOUR_MS = 60 * 60 * 1000;
const RECORD_WINDOW_MS = 24 * HOUR_MS;
// A record feed whose newest collector record is older than this has no current evidence. The
// collectors run in market sessions, and 96 hours covers a three-day weekend: from the Friday
// close (16:00 New York time) to the Tuesday open (09:30) is 89.5 hours.
const FEED_RECORD_MAX_AGE_HOURS = 96;
// `z.iso.datetime()` accepts four-digit years only. A time outside (0, year 10000) is not sent.
const ISO_END_MS = Date.UTC(10_000, 0, 1);

const clampText = (value: string, max: number): string => {
  const clean = value.replace(/\s+/gu, " ").trim();
  if (clean.length === 0) return "No detail reported by source";
  return clean.length <= max ? clean : clean.slice(0, max);
};

const msToIsoOrNull = (ms: number): string | null =>
  ms > 0 && ms < ISO_END_MS ? new Date(ms).toISOString() : null;

const toIsoOrNull = (value: string | null): string | null =>
  value === null ? null : msToIsoOrNull(Date.parse(value));

const dateToIsoOrNull = (value: Date | null): string | null =>
  value === null ? null : msToIsoOrNull(value.getTime());

const newestIso = (values: readonly (string | null)[]): string | null => {
  let bestMs = 0;
  for (const value of values) {
    const ms = value === null ? 0 : Date.parse(value);
    if (ms > bestMs && ms < ISO_END_MS) bestMs = ms;
  }
  return msToIsoOrNull(bestMs);
};

// A time for a metric or a text: "2026-11-23 15:59 UTC".
const utcMinuteText = (iso: string | null): string =>
  iso === null
    ? "no time reported"
    : `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

const plural = (count: number, singular: string, pluralWord?: string): string =>
  `${count} ${count === 1 ? singular : (pluralWord ?? `${singular}s`)}`;

const countByStatus = (
  rows: readonly Readonly<{ status: string }>[]
): ReadonlyMap<string, number> => {
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
  }
  return counts;
};

const PROBLEM_STATES: readonly SystemServiceState[] = ["degraded", "outage"];

// A service is at least `degraded` while one of its own sub-items reports a problem.
const withSubItemFloor = (service: SystemServiceItem): SystemServiceItem => {
  const problems = service.subItems.filter((item) =>
    PROBLEM_STATES.includes(item.state)
  ).length;
  if (problems === 0 || PROBLEM_STATES.includes(service.state)) return service;
  return {
    ...service,
    nextStep:
      "Open the details of this row and review the sub-items that report a problem",
    reason: clampText(
      `${plural(problems, "sub-item reports", "sub-items report")} a problem. ${service.reason}`,
      380
    ),
    state: "degraded",
  };
};

type ServiceMeta = Readonly<{
  errorNextStep: string;
  errorState: "degraded" | "outage";
  group: SystemServiceGroup;
  href: string | null;
  id: string;
  name: string;
  unconfiguredNextStep: string;
}>;

const inactiveService = (
  meta: ServiceMeta,
  probe: FailedProbe
): SystemServiceItem => {
  const base = {
    group: meta.group,
    href: meta.href,
    id: meta.id,
    name: meta.name,
    since: null,
    subItems: [],
  };
  if (probe.kind === "unconfigured") {
    return {
      ...base,
      metrics: [{ label: "Server configuration", value: "Absent" }],
      nextStep: meta.unconfiguredNextStep,
      reason: clampText(probe.reason, 380),
      state: "unconfigured",
    };
  }
  return {
    ...base,
    metrics: [
      {
        label: "Probe",
        value: meta.errorState === "outage" ? "No answer" : "Read failed",
      },
    ],
    nextStep: meta.errorNextStep,
    reason: clampText(probe.message, 380),
    state: meta.errorState,
  };
};

const buildPostgresService = (
  entities: SystemStatusEntitiesInput
): SystemServiceItem => {
  const probes: readonly Readonly<{
    id: string;
    name: string;
    probe: SystemStatusProbe<unknown>;
  }>[] = [
    {
      id: "repo-agent-ops",
      name: "Agent ops ledger",
      probe: entities.agentOps,
    },
    {
      id: "repo-strategies",
      name: "Strategy library",
      probe: entities.strategies,
    },
    {
      id: "repo-backtest-runs",
      name: "Backtest runs",
      probe: entities.backtestRuns,
    },
    {
      id: "repo-deployment-requests",
      name: "Deployment requests",
      probe: entities.deploymentRequests,
    },
    {
      id: "repo-autopilot",
      name: "Autopilot campaigns",
      probe: entities.autopilotCampaigns,
    },
    {
      id: "repo-optimizations",
      name: "Optimization runs",
      probe: entities.optimizationRuns,
    },
    {
      id: "repo-price-alerts",
      name: "Price alerts",
      probe: entities.priceAlerts,
    },
    {
      id: "repo-signal-alerts",
      name: "Signal alerts",
      probe: entities.signalAlerts,
    },
    {
      id: "repo-golive-drafts",
      name: "Go-live drafts",
      probe: entities.goLiveDrafts,
    },
  ];

  let okCount = 0;
  let errorCount = 0;
  // The repository answered: no time is reported, so `since` is null on every sub-item.
  const subItems: SystemServiceSubItem[] = probes.map((entry) => {
    const item = { id: entry.id, name: entry.name, since: null };
    if (entry.probe.kind === "ok") {
      okCount += 1;
      return { ...item, detail: "Query answered", state: "operational" };
    }
    if (entry.probe.kind === "error") {
      errorCount += 1;
      return {
        ...item,
        detail: clampText(entry.probe.message, 280),
        state: "outage",
      };
    }
    return {
      ...item,
      detail: clampText(entry.probe.reason, 280),
      state: "unconfigured",
    };
  });
  const unwiredCount = probes.length - okCount - errorCount;

  let state: SystemServiceState = "operational";
  let reason = `${okCount} of ${probes.length} governed record reads answered`;
  let nextStep = NO_ACTION;
  if (errorCount > 0 && okCount === 0) {
    state = "outage";
    reason = `All ${plural(errorCount, "wired record read")} failed against PostgreSQL`;
    nextStep = "Check DATABASE_URL connectivity and the PostgreSQL service log";
  } else if (errorCount > 0) {
    state = "degraded";
    reason = `${plural(errorCount, "record read")} failed while ${okCount} answered`;
    nextStep = "Review the failed sub-items and the database migrations";
  } else if (okCount === 0) {
    state = "unconfigured";
    reason = "No Vertex record repository is wired in this server context";
    nextStep =
      "Wire the Vertex repositories in the request-scope database bindings";
  }

  const metrics: SystemStatusMetric[] = [
    { label: "Answered reads", value: `${okCount}/${probes.length}` },
  ];
  if (errorCount > 0) {
    metrics.push({ label: "Failed reads", value: String(errorCount) });
  }
  if (unwiredCount > 0) {
    metrics.push({
      label: "Repositories not wired",
      value: String(unwiredCount),
    });
  }

  return {
    group: "control_plane",
    // No portal page shows the PostgreSQL reads.
    href: null,
    id: "postgres-storage",
    metrics,
    name: "PostgreSQL & governed stores",
    nextStep,
    reason,
    since: null,
    state,
    subItems,
  };
};

type AlertOutboxState = Readonly<{
  openAlertKeys: number;
  pendingDelivery: "pending" | "not-configured" | "failed" | null;
}>;

const alertOutboxSubItem = (
  id: string,
  name: string,
  probe: SystemStatusProbe<AlertOutboxState>
): SystemServiceSubItem => {
  const item = { id, name, since: null };
  if (probe.kind === "error") {
    return {
      ...item,
      detail: clampText(`Delivery state not read: ${probe.message}`, 280),
      state: "degraded",
    };
  }
  if (probe.kind === "unconfigured") {
    return {
      ...item,
      detail: clampText(probe.reason, 280),
      state: "unconfigured",
    };
  }
  const pending = probe.value.pendingDelivery;
  if (pending === "failed") {
    return {
      ...item,
      detail: "The staged alert delivery failed on its last attempt",
      state: "degraded",
    };
  }
  // No test message is sent, so a delivery that did not fail proves nothing about ntfy.
  return {
    ...item,
    detail:
      pending === null
        ? "No alert delivery is staged"
        : pending === "pending"
          ? "An alert delivery is staged; its result is not recorded yet"
          : "A staged alert was not sent through ntfy: ntfy was not configured when it was staged",
    state: "not_probed",
  };
};

const connectivityOutbox = (
  probe: SystemStatusProbe<SystemStatusConnectivitySample>
): SystemStatusProbe<AlertOutboxState> => {
  if (probe.kind !== "ok") return probe;
  if (!probe.value.deliveryStateRead) {
    return {
      kind: "unconfigured",
      reason:
        "The alert state repository is not wired on this server; no delivery state was read",
    };
  }
  return {
    kind: "ok",
    value: {
      openAlertKeys: probe.value.health.activeAlertKeys.length,
      pendingDelivery: probe.value.health.pendingDelivery,
    },
  };
};

const priceFreshnessOutbox = (
  probe: SystemStatusProbe<OpenbbPriceFreshnessOutput>
): SystemStatusProbe<AlertOutboxState> =>
  probe.kind === "ok"
    ? {
        kind: "ok",
        value: {
          openAlertKeys: probe.value.activeAlertKeys.length,
          pendingDelivery: probe.value.pendingDelivery,
        },
      }
    : probe;

// ntfy has no status endpoint and this page sends no test message. So the row is `not_probed`
// when ntfy is configured, and `degraded` when a monitor outbox records a failed delivery. The
// open alert keys are a metric: an open alert is a statement about a feed, not about delivery.
const buildAlertDeliveryService = (
  input: EvaluateSystemStatusInput
): SystemServiceItem => {
  const base = {
    group: "control_plane",
    href: "/connections",
    id: "alert-delivery",
    name: "Alert delivery (ntfy)",
    since: null,
  } as const;
  if (!input.runtimeFlags.ntfyConfigured) {
    return {
      ...base,
      metrics: [{ label: "Server configuration", value: "Absent" }],
      nextStep:
        "Set VERTEX_PRICE_ALERTS_NTFY_ORIGIN and VERTEX_PRICE_ALERTS_NTFY_TOPIC in the server secrets",
      reason:
        "VERTEX_PRICE_ALERTS_NTFY_ORIGIN and VERTEX_PRICE_ALERTS_NTFY_TOPIC are not configured on this server; no push alert is sent",
      state: "unconfigured",
      subItems: [],
    };
  }

  const outboxes = [
    {
      id: "outbox-feed-connectivity",
      name: "Feed connectivity monitor outbox",
      probe: connectivityOutbox(input.connectivity),
    },
    {
      id: "outbox-price-freshness",
      name: "Price freshness monitor outbox",
      probe: priceFreshnessOutbox(input.priceFreshness),
    },
  ];
  const subItems = outboxes.map((outbox) =>
    alertOutboxSubItem(outbox.id, outbox.name, outbox.probe)
  );
  const problems = subItems.filter((item) => item.state === "degraded");
  let readCount = 0;
  let openAlertKeys = 0;
  for (const outbox of outboxes) {
    if (outbox.probe.kind !== "ok") continue;
    readCount += 1;
    openAlertKeys += outbox.probe.value.openAlertKeys;
  }

  const metrics: SystemStatusMetric[] = [
    { label: "Server configuration", value: "Present" },
    { label: "Outboxes read", value: `${readCount}/${outboxes.length}` },
  ];
  if (readCount > 0) {
    metrics.push({ label: "Open alert keys", value: String(openAlertKeys) });
  }

  if (problems.length > 0) {
    return {
      ...base,
      metrics,
      nextStep:
        "Check that the ntfy endpoint answers, then run the monitor tick again",
      reason: clampText(
        `ntfy is configured. ${problems.map((item) => `${item.name}: ${item.detail}`).join(". ")}`,
        380
      ),
      state: "degraded",
      subItems,
    };
  }
  return {
    ...base,
    metrics,
    nextStep:
      "Send a test alert to confirm delivery; /connections lists the open alerts",
    reason:
      readCount === outboxes.length
        ? "ntfy is configured and no failed delivery is pending; this page sends no test message"
        : `ntfy is configured; ${readCount} of ${outboxes.length} alert outboxes were read and none records a failed delivery; this page sends no test message`,
    state: "not_probed",
    subItems,
  };
};

const buildOpenbbSourcesService = (
  probe: SystemStatusProbe<SystemStatusOpenbbSourcesSample>
): SystemServiceItem => {
  if (probe.kind !== "ok") {
    return inactiveService(
      {
        errorNextStep: "Check the OpenBB repository reads, then reload",
        errorState: "degraded",
        group: "control_plane",
        href: "/connections",
        id: "openbb-sources",
        name: "OpenBB & Smart Money schedules",
        unconfiguredNextStep:
          "Wire the OpenBB repository to check the scheduled ingest sources",
      },
      probe
    );
  }

  const { monitoredCount, overdue } = probe.value;
  const overdueCount = overdue.length;
  const onSchedule = Math.max(0, monitoredCount - overdueCount);

  return {
    group: "control_plane",
    href: "/connections",
    id: "openbb-sources",
    metrics: [
      { label: "On schedule", value: `${onSchedule}/${monitoredCount}` },
      { label: "Overdue", value: String(overdueCount) },
    ],
    name: "OpenBB & Smart Money schedules",
    nextStep:
      overdueCount === 0
        ? NO_ACTION
        : "Run vertex:openbb:tick or review the failing source runs on /connections",
    reason:
      overdueCount === 0
        ? `All ${monitoredCount} scheduled OpenBB and Smart Money sources are on schedule`
        : `${plural(overdueCount, "source")} overdue out of ${monitoredCount} monitored schedules`,
    since: null,
    state: overdueCount === 0 ? "operational" : "degraded",
    subItems: overdue.slice(0, SUB_ITEM_LIMIT).map((source) => ({
      detail: clampText(
        source.reason ??
          `Overdue (${source.kind} source; last status ${source.lastStatus ?? "no run recorded"})`,
        280
      ),
      id: clampText(`openbb-source-${source.source}`, 120),
      name: clampText(source.label, 120),
      since: dateToIsoOrNull(source.overdueSince),
      state: "degraded",
    })),
  };
};

const buildPriceFreshnessService = (
  probe: SystemStatusProbe<OpenbbPriceFreshnessOutput>
): SystemServiceItem => {
  if (probe.kind !== "ok") {
    return inactiveService(
      {
        errorNextStep: "Check the price freshness storage reads, then reload",
        errorState: "degraded",
        group: "control_plane",
        href: null,
        id: "price-freshness",
        name: "Stored price series freshness",
        unconfiguredNextStep:
          "Wire the market bars, daily series and alert state stores to check freshness",
      },
      probe
    );
  }

  const data = probe.value;
  const staleCount = data.stale.length;
  const totalSeries = data.dailySeriesCount + data.dailyBarsCount;

  return {
    group: "control_plane",
    // No portal page shows the stored price freshness; the sub-items here are the detail.
    href: null,
    id: "price-freshness",
    metrics: [
      { label: "Expected session", value: data.expectedSession },
      { label: "Tracked series", value: String(totalSeries) },
      { label: "Stale", value: String(staleCount) },
    ],
    name: "Stored price series freshness",
    nextStep:
      staleCount === 0
        ? NO_ACTION
        : "Run the daily bar refresh and check vertex:price-freshness:tick",
    reason:
      staleCount === 0
        ? `All ${totalSeries} stored daily series and 1d bar series match session ${data.expectedSession}`
        : `${plural(staleCount, "series", "series")} behind expected session ${data.expectedSession}`,
    since: null,
    state: staleCount === 0 ? "operational" : "degraded",
    subItems: data.stale.slice(0, SUB_ITEM_LIMIT).map((entry) => ({
      detail: clampText(
        entry.lastDate === null
          ? `No stored row in ${entry.table} (budget ${entry.maxSessionsBehind} sessions)`
          : `Last date ${entry.lastDate} (${
              entry.sessionsBehind === null
                ? "sessions behind not computed"
                : `${entry.sessionsBehind} sessions behind`
            }, budget ${entry.maxSessionsBehind})`,
        280
      ),
      id: clampText(`stale-${entry.table}-${entry.id}`, 120),
      name: clampText(`${entry.id} (${entry.table})`, 120),
      since: null,
      state: "degraded",
    })),
  };
};

// Mirrors `isProblem` and `stateText` of the Deployments page
// (apps/web/src/components/portal/deployments-workspace.tsx): a container is a problem when it is
// missing, not running, unhealthy or OOM-killed. The restart count and the log error count are
// metrics there and here; they never change a state.
const classifyDeployContainer = (
  container: SystemStatusDeployContainer
): SystemServiceSubItem => {
  const item = {
    id: clampText(`deploy-${container.service}`, 120),
    name: clampText(container.service, 120),
  };
  if (!container.present) {
    return {
      ...item,
      detail: "Container missing on the QuantVPS host",
      since: null,
      state: "outage",
    };
  }
  const exit =
    container.exitCode === null
      ? "exit code not reported"
      : `exit ${container.exitCode}`;
  if (!container.running) {
    return {
      ...item,
      detail: clampText(
        `${container.oomKilled ? "Stopped by the OOM killer" : "Stopped"} (${container.status ?? "status not reported"}, ${exit})`,
        280
      ),
      // A container that does not run reports the time it stopped, not the time it started.
      since: toIsoOrNull(container.finishedAt),
      state: "outage",
    };
  }
  const startedAt = toIsoOrNull(container.startedAt);
  // A healthcheck turns unhealthy and healthy again, and an OOM kill hits a process, without a
  // restart; Docker reports no time for either. The start time is text in the detail, never
  // the start of the state of a running container.
  const runningText =
    startedAt === null
      ? "Running, start time not reported"
      : `Running since ${utcMinuteText(startedAt)}`;
  if (container.oomKilled) {
    return {
      ...item,
      detail: `${runningText}; Docker reports an OOM kill`,
      since: null,
      state: "outage",
    };
  }
  if (container.health === "unhealthy") {
    return {
      ...item,
      detail: `${runningText}; the Docker healthcheck reports unhealthy`,
      since: null,
      state: "outage",
    };
  }
  const counters = [
    container.restartCount === null
      ? "restart count not reported"
      : plural(container.restartCount, "restart"),
    container.logErrorLines === null
      ? "no log read"
      : plural(container.logErrorLines, "log error line"),
  ].join(", ");
  const health =
    container.health ?? container.status ?? "health and status not reported";
  return {
    ...item,
    detail: clampText(
      startedAt === null
        ? `Running (${health}), start time not reported; ${counters}`
        : `Running since ${utcMinuteText(startedAt)} (${health}); ${counters}`,
      280
    ),
    since: null,
    state: "operational",
  };
};

// A sum over the containers whose value was read, with the count of those containers. A value
// that was not read never counts as 0, and no value read prints `noneText`, never 0.
const readSumText = (
  values: readonly (number | null)[],
  readText: string,
  noneText: string
): string => {
  let sum = 0;
  let read = 0;
  for (const value of values) {
    if (value === null) continue;
    sum += value;
    read += 1;
  }
  return read === 0
    ? noneText
    : `${sum} in ${read} of ${values.length} ${readText}`;
};

const buildQuantVpsService = (
  probe: SystemStatusProbe<SystemStatusDeploySample>
): SystemServiceItem => {
  if (probe.kind !== "ok") {
    return inactiveService(
      {
        errorNextStep:
          "Open /deployments and check the QuantVPS status collector and the tailnet",
        errorState: "outage",
        group: "execution_infra",
        href: "/deployments",
        id: "quantvps-stack",
        name: "QuantVPS execution stack",
        unconfiguredNextStep:
          "Configure VERTEX_DEPLOY_STATUS_URL and its token to read the QuantVPS containers",
      },
      probe
    );
  }

  const data = probe.value;
  const subItems = data.containers.map(classifyDeployContainer);
  const problemCount = subItems.filter(
    (item) => item.state === "outage"
  ).length;
  const total = data.containers.length;
  let runningCount = 0;
  for (const container of data.containers) {
    if (container.running) runningCount += 1;
  }

  let state: SystemServiceState = "operational";
  let reason = `${runningCount}/${total} QuantVPS containers running; the snapshot is ${data.snapshotAgeSeconds} s old`;
  let nextStep = NO_ACTION;
  if (problemCount > 0) {
    state = "outage";
    reason = `${plural(problemCount, "QuantVPS container")} missing, stopped, unhealthy or OOM-killed`;
    nextStep = "Open /deployments to read the container status and the logs";
  } else if (data.snapshotStale) {
    state = "degraded";
    reason = `The QuantVPS status snapshot is stale (${data.snapshotAgeSeconds} s old)`;
    nextStep = "Check the QuantVPS status publisher timer and the tailnet";
  } else if (data.v2SnapshotFailed) {
    state = "degraded";
    reason =
      "The v2 telemetry snapshot was not read; the container states come from the v1 document";
    nextStep = "Open /deployments to read the v2 snapshot error";
  } else if (total === 0) {
    state = "idle";
    reason = "The QuantVPS status snapshot lists no container";
    nextStep = "Check the service list of the QuantVPS status collector";
  }

  return {
    group: "execution_infra",
    href: "/deployments",
    id: "quantvps-stack",
    metrics: [
      { label: "Running", value: `${runningCount}/${total}` },
      { label: "Snapshot age", value: `${data.snapshotAgeSeconds} s` },
      {
        label: "Snapshot time",
        value: utcMinuteText(toIsoOrNull(data.snapshotGeneratedAt)),
      },
      { label: "Freshness", value: data.snapshotStale ? "Stale" : "Current" },
      {
        label: "Reported restarts",
        value: readSumText(
          data.containers.map((container) => container.restartCount),
          "containers reporting",
          "Not reported"
        ),
      },
      {
        label: "Log error lines",
        value: readSumText(
          data.containers.map((container) => container.logErrorLines),
          "logs read",
          "No log read"
        ),
      },
    ],
    name: "QuantVPS execution stack",
    nextStep,
    reason,
    // The snapshot time moves with each push: it is a metric, not the start of the state.
    since: null,
    state,
    subItems: subItems.slice(0, SUB_ITEM_LIMIT),
  };
};

// Mirrors `engineHealth` of the Engines page
// (apps/web/src/components/portal/engines-workspace.tsx), in the same order: Failed, Running,
// Timer off, OK. A unit that runs now with its timer off is "Running" there and operational here.
const classifyEngineUnit = (engine: EngineStatus): SystemServiceSubItem => {
  const item = {
    id: clampText(`engine-${engine.unit}`, 120),
    name: clampText(engine.unit, 120),
  };
  const lastRun = toIsoOrNull(engine.lastRunAt);
  const lastExit = toIsoOrNull(engine.lastExitAt);
  // The last exit or run is the time of one run. A failure or a run of successes may have
  // started on an earlier run, so the time is text in the detail, never the start of the state.
  const lastRunText =
    lastExit === null
      ? lastRun === null
        ? "no exit or run time reported"
        : `last run ${utcMinuteText(lastRun)}`
      : `last exit ${utcMinuteText(lastExit)}`;

  if (engine.serviceState === "failed" || engine.result !== "success") {
    const exit =
      engine.exitStatus === null
        ? "exit status not reported"
        : `exit ${engine.exitStatus}`;
    return {
      ...item,
      detail: clampText(
        `Failed (service ${engine.serviceState}, result ${engine.result}, ${exit}); ${lastRunText}`,
        280
      ),
      since: null,
      state: "outage",
    };
  }
  if (
    engine.serviceState === "active" ||
    engine.serviceState === "activating"
  ) {
    return {
      ...item,
      detail: `Running now (timer ${engine.timerActive ? "on" : "off"})`,
      since: lastRun,
      state: "operational",
    };
  }
  if (!engine.timerActive) {
    // The rig reports no time for the timer switch, so this state has no start time.
    return {
      ...item,
      detail: clampText(`Timer off (service ${engine.serviceState})`, 280),
      since: null,
      state: "degraded",
    };
  }
  return {
    ...item,
    detail: `Timer on; the last run succeeded; ${lastRunText}`,
    since: null,
    state: "operational",
  };
};

const buildRigEnginesService = (
  probe: SystemStatusProbe<EnginesStatusOutput>
): SystemServiceItem => {
  if (probe.kind !== "ok") {
    return inactiveService(
      {
        errorNextStep: "Check the rig engine-status publisher and /engines",
        errorState: "outage",
        group: "engines_timers",
        href: "/engines",
        id: "rig-engines",
        name: "Rig trading engine timers",
        unconfiguredNextStep:
          "Set ENGINE_STATUS_URL to read the rig systemd timers",
      },
      probe
    );
  }

  const data = probe.value;
  const subItems = data.engines.map(classifyEngineUnit);
  const failedCount = subItems.filter((item) => item.state === "outage").length;
  const offCount = subItems.filter((item) => item.state === "degraded").length;
  const okCount = subItems.length - failedCount - offCount;

  let state: SystemServiceState = "operational";
  let reason = `${plural(subItems.length, "rig trading-engine unit")} read: each runs now or reports a successful last run`;
  let nextStep = NO_ACTION;
  if (failedCount > 0) {
    state = "outage";
    reason = `${plural(failedCount, "rig engine unit")} failed on the last run`;
    nextStep =
      "Open /engines and review the failed units before the next session";
  } else if (data.stale) {
    state = "degraded";
    reason =
      "The rig engine status push is stale; the unit states may be older than the systemd state";
    nextStep = "Check the rig engine-status push timer";
  } else if (offCount > 0) {
    state = "degraded";
    reason = `${plural(offCount, "rig engine timer")} off while ${okCount} of ${subItems.length} units are in order`;
    nextStep =
      "Confirm on /engines that each timer that is off is off on purpose";
  } else if (subItems.length === 0) {
    state = "idle";
    reason = "The rig engine status snapshot lists no unit";
    nextStep = "Check the unit list of the rig engine-status collector";
  }

  return {
    group: "engines_timers",
    href: "/engines",
    id: "rig-engines",
    metrics: [
      { label: "In order", value: `${okCount}/${subItems.length}` },
      { label: "Failed", value: String(failedCount) },
      { label: "Timer off", value: String(offCount) },
      { label: "Freshness", value: data.stale ? "Stale" : "Current" },
      {
        label: "Snapshot time",
        value: utcMinuteText(toIsoOrNull(data.generatedAt)),
      },
    ],
    name: "Rig trading engine timers",
    nextStep,
    reason,
    // The snapshot time moves with each push: it is a metric, not the start of the state.
    since: null,
    state,
    subItems: subItems.slice(0, SUB_ITEM_LIMIT),
  };
};

// The feeds whose collectors record their results in Postgres. `providerId` is the provider id
// of the connectivity result (packages/api/src/connectivity-health.ts); every issue of that
// result belongs to one of these providers and becomes a sub-item of its feed.
type RecordFeedSpec = Readonly<{
  id: string;
  name: string;
  providerId: string;
  repository: "flow" | "openbb";
}>;

const RECORD_FEEDS: readonly RecordFeedSpec[] = [
  {
    id: "feed-quantdata",
    name: "QuantData options & flow feed",
    providerId: "quantdata",
    repository: "flow",
  },
  {
    id: "feed-openbb",
    name: "OpenBB research ingestion",
    providerId: "openbb",
    repository: "openbb",
  },
  {
    id: "feed-ibkr-history",
    name: "IBKR history & order flow feed",
    providerId: "ibkr-history",
    repository: "flow",
  },
];

const NO_FEED_RECORDS: SystemStatusFeedRecords = { count: 0, newestAt: null };

const issueSubItem = (issue: ConnectivityIssue): SystemServiceSubItem => ({
  // The message is a stored collector error text. Operators already read it on the Connections
  // page. The time is the last failure, not the start of the failing state, so it is text here.
  detail: clampText(
    `Last failure ${utcMinuteText(dateToIsoOrNull(issue.lastFailureAt))}: ${issue.message}`,
    280
  ),
  id: clampText(`issue-${issue.key}`, 120),
  name: clampText(issue.source, 120),
  since: null,
  state: issue.category === "auth_failed" ? "outage" : "degraded",
});

type FeedVerdict = Readonly<{
  nextStep: string;
  reason: string;
  state: SystemServiceState;
}>;

// The state of a record feed whose provider is in the connectivity result. Recorded problems
// come first; then the feed needs a record of its own that is not older than the limit.
const recordFeedVerdict = (
  provider: ConnectivityHealthOutput["providers"][number],
  records: SystemStatusFeedRecords,
  newestRecord: string | null,
  checkedAtMs: number,
  repositoryName: string
): FeedVerdict => {
  // A stored collector summary. Operators already read it on the Connections page.
  const reason = `${provider.summary} (${plural(records.count, "collector record")} of this feed read)`;
  if (provider.status === "not_configured") {
    return {
      nextStep: "Add the provider credentials to the server configuration",
      reason,
      state: "unconfigured",
    };
  }
  if (provider.status === "auth_failed") {
    return {
      nextStep: "Rotate the provider credentials, then check /connections",
      reason,
      state: "outage",
    };
  }
  if (provider.status === "degraded") {
    return {
      nextStep: "Review the failing samples and rate limits on /connections",
      reason,
      state: "degraded",
    };
  }
  if (records.count === 0) {
    return {
      nextStep: "Check that the collector timer of this feed runs",
      reason: `The ${repositoryName} repository answered with no collector record of this feed; no result of this feed is recorded`,
      state: "idle",
    };
  }
  if (newestRecord === null) {
    // The real repositories always return a date; a source that does not is named, not hidden.
    return {
      nextStep: "Check that the collector of this feed writes a record time",
      reason: `${plural(records.count, "collector record")} of this feed read, none with a readable time`,
      state: "idle",
    };
  }
  if (
    checkedAtMs - Date.parse(newestRecord) >
    FEED_RECORD_MAX_AGE_HOURS * HOUR_MS
  ) {
    return {
      nextStep: "Check that the collector timer of this feed runs",
      reason: `No collector record in the last ${FEED_RECORD_MAX_AGE_HOURS} hours (newest: ${utcMinuteText(newestRecord)})`,
      state: "idle",
    };
  }
  return { nextStep: NO_ACTION, reason, state: "operational" };
};

const buildRecordFeedService = (
  spec: RecordFeedSpec,
  connectivity: SystemStatusProbe<SystemStatusConnectivitySample>,
  checkedAtMs: number
): SystemServiceItem => {
  const base = {
    group: "market_feeds",
    href: "/connections",
    id: spec.id,
    name: spec.name,
  } as const;
  if (connectivity.kind !== "ok") {
    return inactiveService(
      {
        ...base,
        errorNextStep:
          "Open /connections and check the connectivity storage reads",
        errorState: "degraded",
        unconfiguredNextStep:
          "Wire the connectivity read in the request-scope database bindings",
      },
      connectivity
    );
  }

  const sample = connectivity.value;
  const repositoryName = spec.repository === "flow" ? "flow" : "OpenBB";
  // Each flow feed reads the records of its own provider, never the sum of the repository.
  const records =
    spec.repository === "openbb"
      ? sample.openbbRuns
      : sample.flowRecords === null
        ? null
        : (sample.flowRecords[spec.providerId] ?? NO_FEED_RECORDS);
  if (records === null) {
    return {
      ...base,
      metrics: [{ label: "Repository", value: "Not wired" }],
      nextStep: `Wire the ${repositoryName} repository in the request-scope database bindings`,
      reason: `The ${repositoryName} repository is not wired on this server; no collector record of this feed was read`,
      since: null,
      state: "unconfigured",
      subItems: [],
    };
  }

  const provider = sample.health.providers.find(
    (entry) => entry.id === spec.providerId
  );
  const issues = sample.health.issues.filter(
    (issue) => issue.provider === spec.providerId
  );
  const newestRecord = toIsoOrNull(records.newestAt);
  const verdict: FeedVerdict =
    provider === undefined
      ? {
          nextStep: "Open /connections to review the feed diagnostics",
          reason: `The connectivity result has no entry for provider ${spec.providerId}; ${plural(records.count, "collector record")} of this feed read`,
          state: "not_probed",
        }
      : recordFeedVerdict(
          provider,
          records,
          newestRecord,
          checkedAtMs,
          repositoryName
        );

  const metrics: SystemStatusMetric[] = [
    {
      label: "Server configuration",
      value:
        provider === undefined
          ? "Not reported by the connectivity result"
          : provider.configured
            ? "Present"
            : "Absent",
    },
    { label: "Records read", value: String(records.count) },
    {
      label: "Newest record",
      value: records.count === 0 ? "None read" : utcMinuteText(newestRecord),
    },
    { label: "Recorded issues", value: String(issues.length) },
  ];
  if (issues.length > 0) {
    metrics.push({
      label: "Last failure",
      value: utcMinuteText(
        newestIso(issues.map((issue) => dateToIsoOrNull(issue.lastFailureAt)))
      ),
    });
  }

  return {
    ...base,
    metrics,
    nextStep: verdict.nextStep,
    reason: clampText(verdict.reason, 380),
    // The records report the last failure, not the start of the failing state.
    since: null,
    state: verdict.state,
    subItems: issues.slice(0, SUB_ITEM_LIMIT).map(issueSubItem),
  };
};

// The first four steps mirror `monitorHealth` of the Portfolio page
// (apps/web/src/components/portal/portfolio-monitor-model.ts), in the same order: mode mismatch,
// gateway starting, gateway disconnected, stale data. The fifth step is a rule of this page only:
// a live gateway with current data and no stated account mode is degraded.
const buildIbkrMonitorService = (
  probe: SystemStatusProbe<SystemStatusIbkrMonitorSample>
): SystemServiceItem => {
  if (probe.kind !== "ok") {
    return inactiveService(
      {
        errorNextStep:
          "Check the ibkr-monitor loopback service and the IB Gateway connection",
        errorState: "outage",
        group: "market_feeds",
        href: "/portfolio",
        id: "feed-ibkr-monitor",
        name: "IBKR read-only monitor",
        unconfiguredNextStep:
          "Configure IBKR_MONITOR_URL to read the IBKR gateway state",
      },
      probe
    );
  }

  const data = probe.value;
  const modeText =
    data.mode ?? `not stated (${data.modeError ?? "no reason reported"})`;
  const gatewaySince = toIsoOrNull(data.since);
  let state: SystemServiceState = "operational";
  let reason = `Gateway live (${modeText} account); the last IBKR data is at most ${data.staleAfterSeconds} s old`;
  let nextStep = NO_ACTION;
  // `data.since` is the start of the gateway state. It is the start of the shown state only when
  // the gateway state alone decides it (connecting, disconnected). A mode problem, stale data or
  // their end may come after the gateway start, so the other states have no `since`.
  let gatewayStateShown = false;
  if (data.modeError === "mismatch") {
    state = "outage";
    reason =
      "IBKR account mode mismatch: the configured mode and the IBKR account list disagree; account data is withheld";
    nextStep =
      "Open /portfolio and check the IBKR gateway trading mode before any session";
  } else if (data.gateway === "starting") {
    state = "degraded";
    gatewayStateShown = true;
    reason = "The IBKR gateway is connecting; the bridge retries";
    nextStep = "Open /portfolio to follow the gateway connection";
  } else if (data.gateway === "disconnected" || !data.connected) {
    state = "outage";
    gatewayStateShown = true;
    reason = "The IBKR gateway is disconnected; the bridge retries";
    nextStep =
      "Open /portfolio for the gateway state and the human recovery step";
  } else if (data.stale) {
    state = "degraded";
    reason = `The gateway is live and the last IBKR data is older than ${data.staleAfterSeconds} s, or the bridge reports no data time`;
    nextStep = "Check the IBKR bridge on /portfolio";
  } else if (data.mode === null) {
    state = "degraded";
    reason = `The gateway is live and the IBKR account mode is ${modeText}`;
    nextStep = "Check the IBKR monitor mode configuration on /portfolio";
  }

  return {
    group: "market_feeds",
    href: "/portfolio",
    id: "feed-ibkr-monitor",
    metrics: [
      { label: "Gateway", value: data.gateway },
      { label: "Account mode", value: clampText(modeText, 120) },
      { label: "Freshness", value: data.stale ? "Stale" : "Current" },
      { label: "Gateway state since", value: utcMinuteText(gatewaySince) },
    ],
    name: "IBKR read-only monitor",
    nextStep,
    reason,
    since: gatewayStateShown ? gatewaySince : null,
    state,
    subItems: [],
  };
};

// The portfolio snapshot endpoint has no recorded result and this page does not call it.
const buildPortfolioSnapshotService = (
  configured: boolean
): SystemServiceItem => ({
  group: "market_feeds",
  href: "/portfolio",
  id: "feed-portfolio-monitor",
  metrics: [
    { label: "Server configuration", value: configured ? "Present" : "Absent" },
  ],
  name: "IBKR portfolio snapshot service",
  nextStep: configured
    ? "Open /portfolio to read the live snapshot"
    : "Set VERTEX_PORTFOLIO_URL in the server environment to enable this endpoint",
  reason: configured
    ? "VERTEX_PORTFOLIO_URL is configured; this page has no check for the portfolio snapshot endpoint"
    : "VERTEX_PORTFOLIO_URL is not configured on this server",
  since: null,
  state: configured ? "not_probed" : "unconfigured",
  subItems: [],
});

const buildCapabilityServices = (
  capabilities: CapabilityProjection
): readonly SystemServiceItem[] => {
  const entries: readonly Readonly<{
    enabled: boolean;
    id: string;
    name: string;
  }>[] = [
    {
      enabled: capabilities.ai,
      id: "capability-ai",
      name: "AI research assistant",
    },
    {
      enabled: capabilities.emailDelivery,
      id: "capability-email",
      name: "Email delivery",
    },
    {
      enabled: capabilities.analytics,
      id: "capability-analytics",
      name: "Product analytics",
    },
    {
      enabled: capabilities.telemetryExport,
      id: "capability-telemetry",
      name: "Telemetry export",
    },
  ];

  return entries.map((entry) => ({
    group: "capabilities",
    // No portal page shows the capability switches.
    href: null,
    id: entry.id,
    metrics: [
      { label: "Switch", value: entry.enabled ? "On" : "Off" },
      { label: "Probe", value: "None on this page" },
    ],
    name: entry.name,
    nextStep: entry.enabled
      ? "Use the capability once to confirm that it works"
      : "Switch the capability on in capabilities.yaml when this deployment needs it",
    reason: entry.enabled
      ? `${entry.name} is switched on in capabilities.yaml; this page has no check for it`
      : `${entry.name} is switched off in capabilities.yaml`,
    since: null,
    state: entry.enabled ? "not_probed" : "unconfigured",
    subItems: [],
  }));
};

type EntityMeta = Readonly<{
  group: SystemEntityGroup;
  href: string;
  id: string;
  name: string;
}>;

// The query failed (`unread`) or the repository is not wired (`unconfigured`): no count was read,
// so every count is null. A failed query is one failed read in `postgres-storage`; it is never
// counted as a failed record.
const notReadEntity = (
  meta: EntityMeta,
  probe: FailedProbe
): SystemEntityItem => ({
  ...meta,
  active: null,
  attention: null,
  breakdown: [],
  capped: false,
  failed: null,
  state: probe.kind === "error" ? "unread" : "unconfigured",
  summary: clampText(
    probe.kind === "error" ? `Not read: ${probe.message}` : probe.reason,
    300
  ),
  total: null,
  updatedAt: null,
});

const entityStateFromCounts = (
  total: number,
  failed: number,
  attention: number
): SystemEntityState => {
  if (failed > 0) return "failed";
  if (attention > 0) return "attention";
  if (total === 0) return "idle";
  return "healthy";
};

type ListOrder = "newest_first" | "least_recently_attempted_first";

// The read returned as many rows as its limit: the counts cover those rows only.
const capOf = (sample: SystemStatusListSample<unknown>): number | null =>
  sample.limit !== null && sample.rows.length >= sample.limit
    ? sample.limit
    : null;

const withCapNote = (
  summary: string,
  cap: number | null,
  order: ListOrder
): string => {
  if (cap === null) return summary;
  return order === "newest_first"
    ? `${summary}; latest ${cap} rows counted; older rows are not counted`
    : `${summary}; the ${cap} least recently attempted rows counted; other rows are not counted`;
};

type ReadEntity = Readonly<{
  active: number;
  attention: number;
  breakdown: readonly SystemEntityBreakdown[];
  cap: number | null;
  emptySummary: string;
  failed: number;
  order: ListOrder;
  summary: string;
  total: number;
  updatedAt: string | null;
}>;

const readEntity = (meta: EntityMeta, read: ReadEntity): SystemEntityItem => ({
  ...meta,
  active: read.active,
  attention: read.attention,
  breakdown: read.breakdown.filter((item) => item.count > 0),
  capped: read.cap !== null,
  failed: read.failed,
  state: entityStateFromCounts(read.total, read.failed, read.attention),
  summary: clampText(
    read.total === 0
      ? read.emptySummary
      : withCapNote(read.summary, read.cap, read.order),
    300
  ),
  total: read.total,
  updatedAt: read.updatedAt,
});

const AGENT_TASKS_META: EntityMeta = {
  group: "operations",
  href: "/agents",
  id: "agent-tasks",
  name: "Agent tasks",
};
const RESEARCH_PAPERS_META: EntityMeta = {
  group: "research",
  href: "/papers",
  id: "research-papers",
  name: "Research papers",
};

const sumCounts = (counts: Readonly<Record<string, number>>): number =>
  Object.values(counts).reduce((sum, value) => sum + value, 0);

const buildAgentOpsEntities = (
  probe: SystemStatusEntitiesInput["agentOps"]
): readonly SystemEntityItem[] => {
  if (probe.kind !== "ok") {
    return [
      notReadEntity(AGENT_TASKS_META, probe),
      notReadEntity(RESEARCH_PAPERS_META, probe),
    ];
  }
  const ops = probe.value;
  const sc = ops.statusCounts;
  const queued = sc["queued"] ?? 0;
  const running = sc["running"] ?? 0;
  const needsReview = sc["needs_review"] ?? 0;
  const blocked = sc["blocked"] ?? 0;
  const succeeded = sc["succeeded"] ?? 0;
  const taskActive = running + queued;
  const taskAttention = needsReview + blocked;

  const verdict = ops.paperStageCounts["verdict"] ?? 0;
  const paperTotal = sumCounts(ops.paperStageCounts);
  const inPipeline = paperTotal - verdict;

  return [
    readEntity(AGENT_TASKS_META, {
      active: taskActive,
      attention: taskAttention,
      breakdown: [
        { count: running, label: "Running", tone: "info" },
        { count: queued, label: "Queued", tone: "neutral" },
        { count: needsReview, label: "Needs review", tone: "warning" },
        { count: blocked, label: "Blocked", tone: "warning" },
        {
          count: ops.failedLast24h,
          label: "Failed (24h)",
          tone: "destructive",
        },
        { count: succeeded, label: "Succeeded", tone: "success" },
      ],
      cap: null,
      emptySummary: "No agent task is recorded in the workspace ledger",
      failed: ops.failedLast24h,
      order: "newest_first",
      summary: `${taskActive} active, ${taskAttention} needing review or blocked, ${ops.failedLast24h} failed in the last 24 hours`,
      total: sumCounts(sc),
      updatedAt: toIsoOrNull(ops.latestEventAt),
    }),
    readEntity(RESEARCH_PAPERS_META, {
      active: inPipeline,
      attention: 0,
      breakdown: [
        { count: inPipeline, label: "In pipeline", tone: "info" },
        { count: verdict, label: "Verdict reached", tone: "success" },
      ],
      cap: null,
      emptySummary: "No research paper is stored",
      failed: 0,
      order: "newest_first",
      summary: `${plural(paperTotal, "paper")} tracked (${inPipeline} in pipeline, ${verdict} with verdict)`,
      total: paperTotal,
      // The summary read returns paper counts only. No paper time is read, so none is shown.
      updatedAt: null,
    }),
  ];
};

const STRATEGIES_META: EntityMeta = {
  group: "strategies",
  href: "/library",
  id: "strategies",
  name: "Strategies",
};

const buildStrategiesEntity = (
  probe: SystemStatusEntitiesInput["strategies"]
): SystemEntityItem => {
  if (probe.kind !== "ok") return notReadEntity(STRATEGIES_META, probe);
  const { rows } = probe.value;
  const counts = countByStatus(rows);
  const liveCand = counts.get("live_candidate") ?? 0;
  const paper = counts.get("paper") ?? 0;
  const backtested = counts.get("backtested") ?? 0;
  const researching =
    (counts.get("idea") ?? 0) + (counts.get("researching") ?? 0);
  const retired = counts.get("retired") ?? 0;

  return readEntity(STRATEGIES_META, {
    active: paper + liveCand,
    attention: 0,
    breakdown: [
      { count: liveCand, label: "Live candidate", tone: "success" },
      { count: paper, label: "Paper", tone: "info" },
      { count: backtested, label: "Backtested", tone: "info" },
      { count: researching, label: "Researching", tone: "neutral" },
      { count: retired, label: "Retired", tone: "neutral" },
    ],
    cap: capOf(probe.value),
    emptySummary: "No strategy is stored in the library",
    failed: 0,
    order: "newest_first",
    summary: `${plural(rows.length, "strategy", "strategies")} (${liveCand} live candidate, ${paper} paper, ${backtested} backtested)`,
    total: rows.length,
    updatedAt: newestIso(rows.map((row) => row.updatedAt)),
  });
};

// Failed runs and failed campaigns count as failures for 24 hours, the same window as agent
// tasks. An older failed record stays in the total and in a neutral breakdown line.
const failedInWindow = (
  rows: readonly SystemStatusEntityRow[],
  windowStartMs: number
): number =>
  rows.filter(
    (row) =>
      row.status === "failed" && Date.parse(row.updatedAt) >= windowStartMs
  ).length;

const BACKTEST_RUNS_META: EntityMeta = {
  group: "strategies",
  href: "/backtest-runs",
  id: "backtest-runs",
  name: "Backtest runs",
};

const buildBacktestRunsEntity = (
  probe: SystemStatusEntitiesInput["backtestRuns"],
  windowStartMs: number
): SystemEntityItem => {
  if (probe.kind !== "ok") return notReadEntity(BACKTEST_RUNS_META, probe);
  const { rows } = probe.value;
  const counts = countByStatus(rows);
  const running = counts.get("running") ?? 0;
  const queued = counts.get("queued") ?? 0;
  const succeeded = counts.get("succeeded") ?? 0;
  const failed = failedInWindow(rows, windowStartMs);
  const failedOlder = (counts.get("failed") ?? 0) - failed;
  const active = running + queued;

  return readEntity(BACKTEST_RUNS_META, {
    active,
    attention: 0,
    breakdown: [
      { count: running, label: "Running", tone: "info" },
      { count: queued, label: "Queued", tone: "neutral" },
      { count: succeeded, label: "Succeeded", tone: "success" },
      { count: failed, label: "Failed (24h)", tone: "destructive" },
      { count: failedOlder, label: "Failed (older)", tone: "neutral" },
    ],
    cap: capOf(probe.value),
    emptySummary: "No backtest run is recorded",
    failed,
    order: "newest_first",
    summary: `${plural(rows.length, "run")} read (${active} active, ${succeeded} succeeded, ${failed} failed in the last 24 hours)`,
    total: rows.length,
    updatedAt: newestIso(rows.map((row) => row.updatedAt)),
  });
};

const DEPLOYMENT_REQUESTS_META: EntityMeta = {
  group: "operations",
  href: "/deployments?view=requests",
  id: "deployment-requests",
  name: "Deployment requests",
};

const buildDeploymentRequestsEntity = (
  probe: SystemStatusEntitiesInput["deploymentRequests"]
): SystemEntityItem => {
  if (probe.kind !== "ok") {
    return notReadEntity(DEPLOYMENT_REQUESTS_META, probe);
  }
  const { rows } = probe.value;
  const counts = countByStatus(rows);
  const requested = counts.get("requested") ?? 0;
  const approved = counts.get("approved") ?? 0;
  const draft = counts.get("draft") ?? 0;
  const rejected = counts.get("rejected") ?? 0;

  return readEntity(DEPLOYMENT_REQUESTS_META, {
    active: approved,
    attention: requested,
    breakdown: [
      { count: requested, label: "Awaiting approval", tone: "warning" },
      { count: approved, label: "Approved", tone: "success" },
      { count: draft, label: "Draft", tone: "neutral" },
      { count: rejected, label: "Rejected", tone: "destructive" },
    ],
    cap: capOf(probe.value),
    emptySummary: "No paper deployment request is filed",
    failed: 0,
    order: "newest_first",
    summary: `${requested} awaiting owner approval, ${approved} approved, ${draft} draft`,
    total: rows.length,
    updatedAt: newestIso(rows.map((row) => row.updatedAt)),
  });
};

const AUTOPILOT_META: EntityMeta = {
  group: "strategies",
  href: "/autopilot",
  id: "autopilot-campaigns",
  name: "Autopilot campaigns",
};

const buildAutopilotEntity = (
  probe: SystemStatusEntitiesInput["autopilotCampaigns"],
  windowStartMs: number
): SystemEntityItem => {
  if (probe.kind !== "ok") return notReadEntity(AUTOPILOT_META, probe);
  const { rows } = probe.value;
  const counts = countByStatus(rows);
  const running = counts.get("running") ?? 0;
  const completed = counts.get("completed") ?? 0;
  const stopped = counts.get("stopped") ?? 0;
  const failed = failedInWindow(rows, windowStartMs);
  const failedOlder = (counts.get("failed") ?? 0) - failed;

  return readEntity(AUTOPILOT_META, {
    active: running,
    attention: 0,
    breakdown: [
      { count: running, label: "Running", tone: "info" },
      { count: completed, label: "Completed", tone: "success" },
      { count: stopped, label: "Stopped", tone: "neutral" },
      { count: failed, label: "Failed (24h)", tone: "destructive" },
      { count: failedOlder, label: "Failed (older)", tone: "neutral" },
    ],
    cap: capOf(probe.value),
    emptySummary: "No autopilot search campaign is stored",
    failed,
    order: "newest_first",
    summary: `${running} running, ${completed} completed, ${failed} failed in the last 24 hours`,
    total: rows.length,
    updatedAt: newestIso(rows.map((row) => row.updatedAt)),
  });
};

const OPTIMIZATION_RUNS_META: EntityMeta = {
  group: "research",
  href: "/optimizations",
  id: "optimization-runs",
  name: "Optimization runs",
};

const buildOptimizationRunsEntity = (
  probe: SystemStatusEntitiesInput["optimizationRuns"]
): SystemEntityItem => {
  if (probe.kind !== "ok") return notReadEntity(OPTIMIZATION_RUNS_META, probe);
  const { rows } = probe.value;
  const trialTotal = rows.reduce((sum, row) => sum + row.storedTrialCount, 0);

  return readEntity(OPTIMIZATION_RUNS_META, {
    // A stored optimization run is a finished study: the record has no status.
    active: 0,
    attention: 0,
    breakdown: [
      { count: rows.length, label: "Recorded runs", tone: "success" },
      { count: trialTotal, label: "Stored trials", tone: "info" },
    ],
    cap: capOf(probe.value),
    emptySummary: "No optimization study is recorded",
    failed: 0,
    order: "newest_first",
    summary: `${plural(rows.length, "run")} with ${plural(trialTotal, "stored trial")}`,
    total: rows.length,
    updatedAt: newestIso(rows.map((row) => row.createdAt)),
  });
};

const PRICE_ALERTS_META: EntityMeta = {
  group: "alerts",
  href: "/price-alerts",
  id: "price-alerts",
  name: "Active price alerts",
};

const buildPriceAlertsEntity = (
  probe: SystemStatusEntitiesInput["priceAlerts"]
): SystemEntityItem => {
  if (probe.kind !== "ok") return notReadEntity(PRICE_ALERTS_META, probe);
  const { rows } = probe.value;

  return readEntity(PRICE_ALERTS_META, {
    active: rows.length,
    attention: 0,
    breakdown: [{ count: rows.length, label: "Active rules", tone: "success" }],
    cap: capOf(probe.value),
    emptySummary: "No active price alert rule of an operator is stored",
    failed: 0,
    order: "least_recently_attempted_first",
    summary: `${plural(rows.length, "active price alert rule")} of operators`,
    total: rows.length,
    updatedAt: newestIso(rows.map((row) => row.updatedAt)),
  });
};

const SIGNAL_ALERTS_META: EntityMeta = {
  group: "alerts",
  href: "/price-alerts",
  id: "signal-alerts",
  name: "Active signal alerts",
};

const buildSignalAlertsEntity = (
  probe: SystemStatusEntitiesInput["signalAlerts"]
): SystemEntityItem => {
  if (probe.kind !== "ok") return notReadEntity(SIGNAL_ALERTS_META, probe);
  const { rows } = probe.value;
  const fires = rows.reduce((sum, row) => sum + row.fireCount, 0);

  return readEntity(SIGNAL_ALERTS_META, {
    active: rows.length,
    attention: 0,
    breakdown: [
      { count: rows.length, label: "Active rules", tone: "success" },
      { count: fires, label: "Recorded fires", tone: "info" },
    ],
    cap: capOf(probe.value),
    emptySummary: "No active signal alert rule of an operator is stored",
    failed: 0,
    order: "least_recently_attempted_first",
    summary: `${plural(rows.length, "active signal alert rule")} of operators, ${plural(fires, "recorded fire")}`,
    total: rows.length,
    updatedAt: newestIso(rows.map((row) => row.updatedAt)),
  });
};

const GOLIVE_DRAFTS_META: EntityMeta = {
  group: "portfolio",
  href: "/drafts",
  id: "golive-drafts",
  name: "Go-live order drafts",
};

const buildGoLiveDraftsEntity = (
  probe: SystemStatusEntitiesInput["goLiveDrafts"]
): SystemEntityItem => {
  if (probe.kind !== "ok") return notReadEntity(GOLIVE_DRAFTS_META, probe);
  const { rows, tradingDay } = probe.value;
  const counts = countByStatus(rows);
  const proposed = counts.get("proposed") ?? 0;
  const approved = counts.get("approved") ?? 0;
  const rejected = counts.get("rejected") ?? 0;
  const expired = counts.get("expired") ?? 0;

  return readEntity(GOLIVE_DRAFTS_META, {
    active: approved,
    attention: proposed,
    breakdown: [
      { count: proposed, label: "Proposed", tone: "warning" },
      { count: approved, label: "Approved", tone: "success" },
      { count: rejected, label: "Rejected", tone: "neutral" },
      { count: expired, label: "Expired", tone: "neutral" },
    ],
    cap: capOf(probe.value),
    emptySummary: `No go-live order draft for session day ${tradingDay}`,
    failed: 0,
    order: "newest_first",
    summary: `Session day ${tradingDay}: ${proposed} proposed awaiting a decision, ${approved} approved, ${rejected + expired} closed`,
    total: rows.length,
    updatedAt: newestIso(rows.map((row) => row.updatedAt)),
  });
};

const buildEntitySummaries = (
  entities: SystemStatusEntitiesInput,
  windowStartMs: number
): SystemEntityItem[] => [
  ...buildAgentOpsEntities(entities.agentOps),
  buildStrategiesEntity(entities.strategies),
  buildBacktestRunsEntity(entities.backtestRuns, windowStartMs),
  buildDeploymentRequestsEntity(entities.deploymentRequests),
  buildAutopilotEntity(entities.autopilotCampaigns, windowStartMs),
  buildOptimizationRunsEntity(entities.optimizationRuns),
  buildPriceAlertsEntity(entities.priceAlerts),
  buildSignalAlertsEntity(entities.signalAlerts),
  buildGoLiveDraftsEntity(entities.goLiveDrafts),
];

const SERVICE_COUNT_KEYS = {
  degraded: "degraded",
  idle: "idle",
  not_probed: "notProbed",
  operational: "operational",
  outage: "outage",
  unconfigured: "unconfigured",
} as const satisfies Record<
  SystemServiceState,
  Exclude<keyof SystemStatusServiceCounts, "total">
>;

const namesInState = (
  services: readonly SystemServiceItem[],
  state: SystemServiceState
): string =>
  services
    .filter((service) => service.state === state)
    .slice(0, 3)
    .map((service) => service.name)
    .join(", ");

// The overall state reads services only. Record outcomes never change it: a failed record query
// already shows in `postgres-storage`, and failed records are named after the headline.
const buildOverall = (
  services: readonly SystemServiceItem[],
  entities: readonly SystemEntityItem[]
): SystemStatusOverall => {
  const counts: SystemStatusServiceCounts = {
    degraded: 0,
    idle: 0,
    notProbed: 0,
    operational: 0,
    outage: 0,
    total: services.length,
    unconfigured: 0,
  };
  for (const service of services) {
    counts[SERVICE_COUNT_KEYS[service.state]] += 1;
  }

  // Sums over the record types that were read; `failed` counts records, never failed queries.
  const entityTotals: SystemStatusEntityTotals = {
    active: 0,
    attention: 0,
    cappedTypes: 0,
    failed: 0,
    totalRecords: 0,
    trackedTypes: entities.length,
    unreadTypes: 0,
  };
  for (const entity of entities) {
    entityTotals.active += entity.active ?? 0;
    entityTotals.attention += entity.attention ?? 0;
    entityTotals.failed += entity.failed ?? 0;
    entityTotals.totalRecords += entity.total ?? 0;
    if (entity.capped) entityTotals.cappedTypes += 1;
    if (entity.state === "unread") entityTotals.unreadTypes += 1;
  }

  let state: SystemStatusOverallState = "operational";
  let headline: string;
  if (counts.outage > 0) {
    state = "outage";
    headline = `${plural(counts.outage, "service")} in outage: ${namesInState(services, "outage")}`;
  } else if (counts.degraded > 0) {
    state = "degraded";
    headline = `${plural(counts.degraded, "service")} degraded: ${namesInState(services, "degraded")}`;
  } else if (counts.operational === 0) {
    state = "degraded";
    headline = `No service is confirmed operational: ${counts.notProbed} not probed, ${counts.unconfigured} not configured`;
  } else {
    headline =
      counts.operational === 1
        ? "The 1 probed service is operational"
        : `All ${counts.operational} probed services operational`;
    if (counts.notProbed > 0) headline += `; ${counts.notProbed} not probed`;
    if (entityTotals.failed > 0) {
      headline += `; ${plural(entityTotals.failed, "failed record")} in the last 24 hours`;
    }
  }

  return { counts, entityTotals, headline: clampText(headline, 290), state };
};

/** Evaluates all service probes and record reads into one status overview. */
export const evaluateSystemStatus = (
  input: EvaluateSystemStatusInput
): SystemStatusOverviewOutput => {
  const services = [
    buildPostgresService(input.entities),
    buildAlertDeliveryService(input),
    buildOpenbbSourcesService(input.openbbSources),
    buildPriceFreshnessService(input.priceFreshness),
    buildQuantVpsService(input.deployStatus),
    ...RECORD_FEEDS.map((spec) =>
      buildRecordFeedService(
        spec,
        input.connectivity,
        input.checkedAt.getTime()
      )
    ),
    buildIbkrMonitorService(input.ibkrMonitor),
    buildPortfolioSnapshotService(
      input.runtimeFlags.portfolioMonitorConfigured
    ),
    buildRigEnginesService(input.enginesStatus),
    ...buildCapabilityServices(input.capabilities),
  ].map(withSubItemFloor);

  const entities = buildEntitySummaries(
    input.entities,
    input.checkedAt.getTime() - RECORD_WINDOW_MS
  );

  return {
    checkedAt: input.checkedAt.toISOString(),
    entities,
    overall: buildOverall(services, entities),
    services,
  };
};
