import type {
  DeployServiceStatusOutput,
  DeploymentStatusOutput,
} from "./contracts/agent-ops.ts";
import type {
  ConnectivityHealthOutput,
  ConnectivityProviderStatus,
} from "./contracts/connectivity.ts";
import type { CapabilityProjection } from "./contracts/dashboard.ts";
import type { EnginesStatusOutput, EngineStatus } from "./contracts/engines.ts";
import type { OpenbbSourceStatus } from "./contracts/openbb.ts";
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
  SystemStatusMetric,
  SystemStatusOverallState,
  SystemStatusOverviewOutput,
} from "./contracts/system-status.ts";

// Pure unified status evaluator for the Vertex System Status Page (/status).
// Synthesizes independent read-only service probes and Postgres entity summaries into
// one typed SystemStatusOverviewOutput without side effects or vague status labels.

export type SystemStatusProbe<T> =
  | Readonly<{ kind: "ok"; value: T; latencyMs?: number }>
  | Readonly<{ kind: "unconfigured"; reason: string }>
  | Readonly<{ kind: "error"; message: string; since?: string | null }>;

export type SystemStatusIbkrMonitorSample = Readonly<{
  fetchedAt: string;
  gateway: string;
  mode: string | null;
  modeError: string | null;
  stale: boolean;
}>;

export type SystemStatusOpenbbSourcesSample = Readonly<{
  checkedAt: string;
  monitoredCount: number;
  overdue: readonly OpenbbSourceStatus[];
}>;

export type SystemStatusRuntimeFlags = Readonly<{
  ibkrHistoryConfigured: boolean;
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
  updatedAt: string | null;
}>;

export type SystemStatusPriceAlertSample = Readonly<{
  updatedAt: string | null;
}>;

export type SystemStatusSignalAlertSample = Readonly<{
  fireCount: number;
  updatedAt: string | null;
}>;

export type SystemStatusOptimizationSample = Readonly<{
  createdAt: string;
  storedTrialCount: number;
}>;

export type SystemStatusEntitiesInput = Readonly<{
  agentOps: SystemStatusProbe<SystemStatusAgentOpsSample>;
  autopilotCampaigns: SystemStatusProbe<readonly SystemStatusEntityRow[]>;
  backtestRuns: SystemStatusProbe<readonly SystemStatusEntityRow[]>;
  deploymentRequests: SystemStatusProbe<readonly SystemStatusEntityRow[]>;
  goLiveDrafts: SystemStatusProbe<readonly SystemStatusEntityRow[]>;
  optimizationRuns: SystemStatusProbe<
    readonly SystemStatusOptimizationSample[]
  >;
  priceAlerts: SystemStatusProbe<readonly SystemStatusPriceAlertSample[]>;
  signalAlerts: SystemStatusProbe<readonly SystemStatusSignalAlertSample[]>;
  strategies: SystemStatusProbe<readonly SystemStatusEntityRow[]>;
}>;

export type EvaluateSystemStatusInput = Readonly<{
  capabilities: CapabilityProjection;
  checkedAt: Date;
  connectivity: SystemStatusProbe<ConnectivityHealthOutput>;
  deployStatus: SystemStatusProbe<DeploymentStatusOutput>;
  enginesStatus: SystemStatusProbe<EnginesStatusOutput>;
  entities: SystemStatusEntitiesInput;
  ibkrMonitor: SystemStatusProbe<SystemStatusIbkrMonitorSample>;
  openbbSources: SystemStatusProbe<SystemStatusOpenbbSourcesSample>;
  priceFreshness: SystemStatusProbe<OpenbbPriceFreshnessOutput>;
  runtimeFlags: SystemStatusRuntimeFlags;
}>;

const clampText = (value: string, max: number): string => {
  const clean = value.replace(/\s+/gu, " ").trim();
  if (clean.length === 0) return "No detail reported by source";
  return clean.length <= max ? clean : clean.slice(0, max);
};

const toIsoOrNull = (value: string | null | undefined): string | null => {
  if (typeof value !== "string" || value.length === 0) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
};

const newestIso = (
  values: readonly (string | null | undefined)[]
): string | null => {
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (typeof value !== "string" || value.length === 0) continue;
    const ms = Date.parse(value);
    if (Number.isFinite(ms) && ms > 0 && ms > bestMs) {
      bestMs = ms;
    }
  }
  return Number.isFinite(bestMs) ? new Date(bestMs).toISOString() : null;
};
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

const nonZeroBreakdown = (
  items: readonly SystemEntityBreakdown[]
): SystemEntityBreakdown[] => items.filter((item) => item.count > 0);

const inactiveService = (
  meta: Readonly<{
    errorNextStep: string;
    errorState: "degraded" | "outage";
    group: SystemServiceGroup;
    href: string;
    id: string;
    name: string;
    unconfiguredNextStep: string;
  }>,
  probe: Exclude<SystemStatusProbe<unknown>, { kind: "ok" }>,
  checkedAtIso: string
): SystemServiceItem => {
  if (probe.kind === "unconfigured") {
    return {
      group: meta.group,
      href: meta.href,
      id: meta.id,
      lastCheckedAt: checkedAtIso,
      metrics: [{ label: "Status", value: "Not configured" }],
      name: meta.name,
      nextStep: meta.unconfiguredNextStep,
      reason: clampText(probe.reason, 380),
      since: null,
      state: "unconfigured",
      subItems: [],
    };
  }
  return {
    group: meta.group,
    href: meta.href,
    id: meta.id,
    lastCheckedAt: checkedAtIso,
    metrics: [
      {
        label: "Probe",
        value: meta.errorState === "outage" ? "Unreachable" : "Failed",
      },
    ],
    name: meta.name,
    nextStep: meta.errorNextStep,
    reason: clampText(probe.message, 380),
    since: toIsoOrNull(probe.since) ?? checkedAtIso,
    state: meta.errorState,
    subItems: [],
  };
};

const buildPostgresService = (
  entities: SystemStatusEntitiesInput,
  checkedAtIso: string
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
  let unconfiguredCount = 0;
  let maxLatencyMs = 0;
  const subItems: SystemServiceSubItem[] = [];

  for (const entry of probes) {
    if (entry.probe.kind === "ok") {
      okCount += 1;
      const ms = entry.probe.latencyMs ?? 0;
      if (ms > maxLatencyMs) maxLatencyMs = ms;
      subItems.push({
        detail: `Query succeeded (${ms} ms)`,
        id: entry.id,
        name: entry.name,
        since: checkedAtIso,
        state: "operational",
      });
    } else if (entry.probe.kind === "error") {
      errorCount += 1;
      subItems.push({
        detail: clampText(entry.probe.message, 280),
        id: entry.id,
        name: entry.name,
        since: toIsoOrNull(entry.probe.since) ?? checkedAtIso,
        state: "outage",
      });
    } else {
      unconfiguredCount += 1;
      subItems.push({
        detail: clampText(entry.probe.reason, 280),
        id: entry.id,
        name: entry.name,
        since: null,
        state: "unconfigured",
      });
    }
  }

  let state: SystemServiceState = "operational";
  let reason = `${okCount} of ${probes.length} governed repositories answered (max ${maxLatencyMs} ms)`;
  let nextStep = "No action needed";

  if (errorCount > 0 && okCount === 0) {
    state = "outage";
    reason = `All ${errorCount} active repository probes failed against PostgreSQL`;
    nextStep = "Check DATABASE_URL connectivity and PostgreSQL service logs";
  } else if (errorCount > 0) {
    state = "degraded";
    reason = `${plural(errorCount, "repository probe")} failed while ${okCount} answered`;
    nextStep = "Inspect failing repository sub-items and database migrations";
  } else if (okCount === 0) {
    state = "unconfigured";
    reason = "No Vertex entity repositories are wired in this server context";
    nextStep = "Wire Vertex repositories in request-scope database bindings";
  }

  const metrics: SystemStatusMetric[] = [
    { label: "Healthy repos", value: `${okCount}/${probes.length}` },
    { label: "Max latency", value: `${maxLatencyMs} ms` },
  ];
  if (errorCount > 0) {
    metrics.push({ label: "Failed probes", value: String(errorCount) });
  }
  if (unconfiguredCount > 0) {
    metrics.push({ label: "Unwired repos", value: String(unconfiguredCount) });
  }

  return {
    group: "control_plane",
    href: "/connections",
    id: "postgres-storage",
    lastCheckedAt: checkedAtIso,
    metrics,
    name: "PostgreSQL & governed stores",
    nextStep,
    reason,
    since: okCount > 0 || errorCount > 0 ? checkedAtIso : null,
    state,
    subItems,
  };
};

const buildAlertDeliveryService = (
  connectivity: SystemStatusProbe<ConnectivityHealthOutput>,
  checkedAtIso: string
): SystemServiceItem => {
  if (connectivity.kind !== "ok") {
    return inactiveService(
      {
        errorNextStep: "Inspect /connections and connectivity alert storage",
        errorState: "degraded",
        group: "control_plane",
        href: "/connections",
        id: "alert-delivery",
        name: "Alert delivery (ntfy)",
        unconfiguredNextStep:
          "Configure VERTEX_PRICE_ALERTS_NTFY_ORIGIN and VERTEX_PRICE_ALERTS_NTFY_TOPIC to enable push alerts",
      },
      connectivity,
      checkedAtIso
    );
  }

  const data = connectivity.value;
  const activeCount = data.activeAlertKeys.length;
  let state: SystemServiceState = "operational";
  let reason =
    activeCount === 0
      ? "ntfy transport configured with zero active feed alert keys"
      : `ntfy transport active with ${plural(activeCount, "open alert key")}`;
  let nextStep =
    activeCount === 0
      ? "No action needed"
      : "Review active feed issues on /connections";

  if (!data.ntfyConfigured) {
    state = "unconfigured";
    reason =
      "VERTEX_PRICE_ALERTS_NTFY_ORIGIN and VERTEX_PRICE_ALERTS_NTFY_TOPIC are not configured on this server; outbound push alerts are disabled";
    nextStep =
      "Set VERTEX_PRICE_ALERTS_NTFY_ORIGIN, VERTEX_PRICE_ALERTS_NTFY_TOPIC, and optional VERTEX_PRICE_ALERTS_NTFY_TOKEN in server secrets";
  } else if (data.pendingDelivery === "failed") {
    state = "degraded";
    reason = `Pending ${data.pendingKind ?? "alert"} delivery failed on last attempt`;
    nextStep = "Check ntfy endpoint reachability and rerun connectivity tick";
  }

  const metrics: SystemStatusMetric[] = [
    { label: "ntfy", value: data.ntfyConfigured ? "Configured" : "Off" },
    { label: "Active keys", value: String(activeCount) },
  ];
  if (data.pendingDelivery !== null) {
    metrics.push({ label: "Pending delivery", value: data.pendingDelivery });
  }

  return {
    group: "control_plane",
    href: "/connections",
    id: "alert-delivery",
    lastCheckedAt: checkedAtIso,
    metrics,
    name: "Alert delivery (ntfy)",
    nextStep,
    reason,
    since: data.checkedAt.toISOString(),
    state,
    subItems: data.activeAlertKeys.slice(0, 120).map((key) => ({
      detail: "Active connectivity alert key tracked in durable outbox",
      id: clampText(`alert-key-${key}`, 120),
      name: clampText(key, 120),
      since: data.checkedAt.toISOString(),
      state: "degraded",
    })),
  };
};

const buildOpenbbSourcesService = (
  probe: SystemStatusProbe<SystemStatusOpenbbSourcesSample>,
  checkedAtIso: string
): SystemServiceItem => {
  if (probe.kind !== "ok") {
    return inactiveService(
      {
        errorNextStep: "Inspect OpenBB repository query errors and retry",
        errorState: "degraded",
        group: "control_plane",
        href: "/connections",
        id: "openbb-sources",
        name: "OpenBB & Smart Money schedules",
        unconfiguredNextStep:
          "Wire openbb repository to evaluate scheduled ingest sources",
      },
      probe,
      checkedAtIso
    );
  }

  const { checkedAt, monitoredCount, overdue } = probe.value;
  const overdueCount = overdue.length;
  const onSchedule = Math.max(0, monitoredCount - overdueCount);

  return {
    group: "control_plane",
    href: "/connections",
    id: "openbb-sources",
    lastCheckedAt: checkedAtIso,
    metrics: [
      { label: "On schedule", value: `${onSchedule}/${monitoredCount}` },
      { label: "Overdue", value: String(overdueCount) },
    ],
    name: "OpenBB & Smart Money schedules",
    nextStep:
      overdueCount === 0
        ? "No action needed"
        : "Run vertex:openbb:tick or inspect failing source runs on /connections",
    reason:
      overdueCount === 0
        ? `All ${monitoredCount} scheduled OpenBB and Smart Money sources are on schedule`
        : `${plural(overdueCount, "source")} overdue out of ${monitoredCount} monitored schedules`,
    since: toIsoOrNull(checkedAt),
    state: overdueCount === 0 ? "operational" : "degraded",
    subItems: overdue.slice(0, 120).map((source) => ({
      detail: clampText(
        source.reason ??
          `Overdue (${source.kind} source; last status ${source.lastStatus ?? "no run recorded"})`,
        280
      ),
      id: clampText(`openbb-source-${source.source}`, 120),
      name: clampText(source.label, 120),
      since: (source.overdueSince ?? source.lastOkAt)?.toISOString() ?? null,
      state: "degraded",
    })),
  };
};

const buildPriceFreshnessService = (
  probe: SystemStatusProbe<OpenbbPriceFreshnessOutput>,
  checkedAtIso: string
): SystemServiceItem => {
  if (probe.kind !== "ok") {
    return inactiveService(
      {
        errorNextStep: "Check price freshness storage query and retry",
        errorState: "degraded",
        group: "control_plane",
        href: "/markets",
        id: "price-freshness",
        name: "Stored price series freshness",
        unconfiguredNextStep:
          "Wire market bars and daily series stores to check freshness",
      },
      probe,
      checkedAtIso
    );
  }

  const data = probe.value;
  const staleCount = data.stale.length;
  const totalSeries = data.dailySeriesCount + data.dailyBarsCount;

  return {
    group: "control_plane",
    href: "/markets",
    id: "price-freshness",
    lastCheckedAt: checkedAtIso,
    metrics: [
      { label: "Expected session", value: data.expectedSession },
      { label: "Tracked series", value: String(totalSeries) },
      { label: "Stale", value: String(staleCount) },
    ],
    name: "Stored price series freshness",
    nextStep:
      staleCount === 0
        ? "No action needed"
        : "Run daily bar refresh and check vertex:price-freshness:tick",
    reason:
      staleCount === 0
        ? `All ${totalSeries} stored daily series and 1d bar series match session ${data.expectedSession}`
        : `${plural(staleCount, "series", "series")} behind expected session ${data.expectedSession}`,
    since: data.checkedAt.toISOString(),
    state: staleCount === 0 ? "operational" : "degraded",
    subItems: data.stale.slice(0, 40).map((entry) => ({
      detail: clampText(
        entry.lastDate === null
          ? `No stored bars yet in ${entry.table} (budget ${entry.maxSessionsBehind} sessions)`
          : `Last date ${entry.lastDate} (${entry.sessionsBehind ?? 0} sessions behind, max ${entry.maxSessionsBehind})`,
        280
      ),
      id: clampText(`stale-${entry.table}-${entry.id}`, 120),
      name: clampText(`${entry.id} (${entry.table})`, 120),
      since: null,
      state: "degraded",
    })),
  };
};

const classifyDeployContainer = (
  container: DeployServiceStatusOutput
): SystemServiceSubItem => {
  let state: SystemServiceState = "operational";
  let detail = `Running (${container.health ?? container.status ?? "active"})`;

  if (!container.present) {
    state = "outage";
    detail = "Container missing from QuantVPS host";
  } else if (container.oomKilled) {
    state = "outage";
    detail = `Terminated by OOM killer (exit ${container.exitCode ?? 137})`;
  } else if (!container.running) {
    state = "outage";
    detail = `Stopped (${container.status ?? "exited"}, exit ${container.exitCode ?? 0})`;
  } else if (container.health === "unhealthy") {
    state = "outage";
    detail = "Running but Docker healthcheck reports unhealthy";
  } else if (container.health === "starting") {
    state = "degraded";
    detail = "Container starting and warming up";
  } else {
    const restarts = container.restartCount ?? 0;
    const errorLines = container.log?.errorLines ?? 0;
    if (restarts > 0 || errorLines > 0) {
      state = "degraded";
      detail = `Running with ${plural(restarts, "restart")} and ${plural(errorLines, "log error")}`;
    }
  }

  return {
    detail,
    id: clampText(`deploy-${container.service}`, 120),
    name: clampText(container.service, 120),
    since: toIsoOrNull(container.startedAt ?? container.finishedAt),
    state,
  };
};

const buildQuantVpsService = (
  probe: SystemStatusProbe<DeploymentStatusOutput>,
  checkedAtIso: string
): SystemServiceItem => {
  if (probe.kind !== "ok") {
    return inactiveService(
      {
        errorNextStep:
          "Open /deployments and verify QuantVPS status collector and tailnet",
        errorState: "outage",
        group: "execution_infra",
        href: "/deployments",
        id: "quantvps-stack",
        name: "QuantVPS execution stack",
        unconfiguredNextStep:
          "Configure VERTEX_DEPLOY_STATUS_URL and token to monitor QuantVPS containers",
      },
      probe,
      checkedAtIso
    );
  }

  const data = probe.value;
  const subItems = data.services.map(classifyDeployContainer);
  const outageCount = subItems.filter((item) => item.state === "outage").length;
  const degradedCount = subItems.filter(
    (item) => item.state === "degraded"
  ).length;
  const runningCount = data.services.filter((svc) => svc.running).length;

  let state: SystemServiceState = "operational";
  let reason = `${runningCount}/${data.services.length} QuantVPS services running on ${data.source.host} (age ${data.source.ageSeconds}s)`;
  let nextStep = "No action needed";

  if (outageCount > 0) {
    state = "outage";
    reason = `${plural(outageCount, "QuantVPS service")} stopped, missing, or unhealthy on ${data.source.host}`;
    nextStep = "Open /deployments to inspect container status and recent logs";
  } else if (data.source.stale) {
    state = "degraded";
    reason = `QuantVPS status snapshot from ${data.source.host} is stale (${data.source.ageSeconds}s old)`;
    nextStep = "Check the QuantVPS status publisher timer and tailnet tunnel";
  } else if (degradedCount > 0) {
    state = "degraded";
    reason = `${plural(degradedCount, "QuantVPS service")} reported restarts, startup warmup, or log errors`;
    nextStep = "Inspect service logs on /deployments";
  } else if (data.snapshotError !== undefined) {
    state = "degraded";
    reason = `v2 telemetry snapshot fell back to v1: ${clampText(data.snapshotError, 240)}`;
    nextStep = "Check v2 snapshot endpoint on /deployments";
  } else if (data.services.length === 0) {
    state = "idle";
    reason = `No QuantVPS services reported in host snapshot from ${data.source.host}`;
    nextStep = "Verify QuantVPS status collector configuration on /deployments";
  }

  const metrics: SystemStatusMetric[] = [
    { label: "Host", value: clampText(data.source.host, 120) },
    { label: "Running", value: `${runningCount}/${data.services.length}` },
    { label: "Snapshot age", value: `${data.source.ageSeconds}s` },
  ];
  if (data.source.stale) {
    metrics.push({ label: "Freshness", value: "Stale" });
  }

  return {
    group: "execution_infra",
    href: "/deployments",
    id: "quantvps-stack",
    lastCheckedAt: checkedAtIso,
    metrics,
    name: "QuantVPS execution stack",
    nextStep,
    reason: clampText(reason, 380),
    since: toIsoOrNull(data.source.generatedAt),
    state,
    subItems: subItems.slice(0, 120),
  };
};

const classifyEngineUnit = (engine: EngineStatus): SystemServiceSubItem => {
  const id = clampText(`engine-${engine.unit}`, 120);
  const name = clampText(engine.unit, 120);
  const lastRun = toIsoOrNull(engine.lastRunAt);
  const lastExitOrRun = toIsoOrNull(engine.lastExitAt) ?? lastRun;

  if (engine.serviceState === "failed" || engine.result !== "success") {
    return {
      detail: clampText(
        `Failed (${engine.serviceState}, result ${engine.result}, exit ${engine.exitStatus ?? 1})`,
        280
      ),
      id,
      name,
      since: lastExitOrRun,
      state: "outage",
    };
  }
  if (!engine.timerActive) {
    return {
      detail: clampText(`Timer inactive (service ${engine.serviceState})`, 280),
      id,
      name,
      since: lastExitOrRun,
      state: "degraded",
    };
  }
  if (
    engine.serviceState === "active" ||
    engine.serviceState === "activating"
  ) {
    return {
      detail: "Running now (timer active)",
      id,
      name,
      since: lastRun,
      state: "operational",
    };
  }
  return {
    detail: "Timer active and last run succeeded",
    id,
    name,
    since: lastExitOrRun,
    state: "operational",
  };
};

const buildRigEnginesService = (
  probe: SystemStatusProbe<EnginesStatusOutput>,
  checkedAtIso: string
): SystemServiceItem => {
  if (probe.kind !== "ok") {
    return inactiveService(
      {
        errorNextStep: "Check rig engine-status publisher and /engines",
        errorState: "outage",
        group: "engines_timers",
        href: "/engines",
        id: "rig-engines",
        name: "Rig trading engine timers",
        unconfiguredNextStep:
          "Set ENGINE_STATUS_URL to monitor rig systemd timers",
      },
      probe,
      checkedAtIso
    );
  }

  const data = probe.value;
  const subItems = data.engines.map(classifyEngineUnit);
  const failedCount = subItems.filter((item) => item.state === "outage").length;
  const offCount = subItems.filter((item) => item.state === "degraded").length;
  const okCount = subItems.length - failedCount - offCount;

  let state: SystemServiceState = "operational";
  let reason = `All ${subItems.length} rig trading-engine timers active and healthy`;
  let nextStep = "No action needed";

  if (failedCount > 0) {
    state = "outage";
    reason = `${plural(failedCount, "rig engine unit")} failed on last run`;
    nextStep = "Open /engines to inspect failing units before next session";
  } else if (data.stale) {
    state = "degraded";
    reason =
      "Rig engine status push is stale; unit states may not reflect current systemd status";
    nextStep = "Verify rig engine-status SSH push timer";
  } else if (offCount > 0) {
    state = "degraded";
    reason = `${plural(offCount, "rig engine timer")} turned off while ${okCount} remain active`;
    nextStep = "Confirm on /engines whether paused timers are intentional";
  } else if (data.engines.length === 0) {
    state = "idle";
    reason = "No rig trading-engine timers reported in snapshot";
    nextStep = "Verify rig engine-status collector unit list on /engines";
  }

  return {
    group: "engines_timers",
    href: "/engines",
    id: "rig-engines",
    lastCheckedAt: checkedAtIso,
    metrics: [
      { label: "Active OK", value: `${okCount}/${subItems.length}` },
      { label: "Failed", value: String(failedCount) },
      { label: "Timer off", value: String(offCount) },
    ],
    name: "Rig trading engine timers",
    nextStep,
    reason,
    since: toIsoOrNull(data.generatedAt),
    state,
    subItems: subItems.slice(0, 120),
  };
};

const mapProviderStatus = (
  status: ConnectivityProviderStatus["status"]
): SystemServiceState => {
  if (status === "auth_failed") return "outage";
  if (status === "degraded") return "degraded";
  if (status === "not_configured") return "unconfigured";
  return "operational";
};

const buildConnectivityFeedService = (
  providerId: "quantdata" | "openbb",
  name: string,
  connectivity: SystemStatusProbe<ConnectivityHealthOutput>,
  checkedAtIso: string
): SystemServiceItem => {
  if (connectivity.kind !== "ok") {
    return inactiveService(
      {
        errorNextStep: "Inspect /connections connectivity health diagnostics",
        errorState: "degraded",
        group: "market_feeds",
        href: "/connections",
        id: `feed-${providerId}`,
        name,
        unconfiguredNextStep:
          "Configure provider credentials and collector schedules",
      },
      connectivity,
      checkedAtIso
    );
  }

  const data = connectivity.value;
  const provider = data.providers.find((entry) => entry.id === providerId);
  const matchingIssues = data.issues.filter(
    (issue) => issue.provider === providerId
  );

  if (provider === undefined) {
    return {
      group: "market_feeds",
      href: "/connections",
      id: `feed-${providerId}`,
      lastCheckedAt: checkedAtIso,
      metrics: [{ label: "Status", value: "Not reported" }],
      name,
      nextStep: "Open /connections to review feed diagnostics",
      reason: `${name} was omitted from connectivity evaluation`,
      since: data.checkedAt.toISOString(),
      state: "unconfigured",
      subItems: [],
    };
  }

  const state = mapProviderStatus(provider.status);
  const nextStep =
    provider.status === "auth_failed"
      ? "Rotate provider API credentials immediately via /connections"
      : provider.status === "degraded"
        ? "Inspect failing samples and rate limits on /connections"
        : provider.status === "not_configured"
          ? "Add provider credentials in server configuration to activate"
          : "No action needed";

  const latestIssueAt = newestIso(
    matchingIssues.map((issue) => issue.lastFailureAt.toISOString())
  );

  return {
    group: "market_feeds",
    href: "/connections",
    id: `feed-${providerId}`,
    lastCheckedAt: checkedAtIso,
    metrics: [
      { label: "Configured", value: provider.configured ? "Yes" : "No" },
      { label: "Issues", value: String(provider.activeIssueCount) },
    ],
    name,
    nextStep,
    reason: clampText(provider.summary, 380),
    since: latestIssueAt ?? data.checkedAt.toISOString(),
    state,
    subItems: matchingIssues.slice(0, 120).map((issue) => ({
      detail: clampText(issue.message, 280),
      id: clampText(`issue-${issue.key}`, 120),
      name: clampText(issue.source, 120),
      since: issue.lastFailureAt.toISOString(),
      state: issue.category === "auth_failed" ? "outage" : "degraded",
    })),
  };
};

const buildIbkrMonitorService = (
  probe: SystemStatusProbe<SystemStatusIbkrMonitorSample>,
  checkedAtIso: string
): SystemServiceItem => {
  if (probe.kind !== "ok") {
    return inactiveService(
      {
        errorNextStep:
          "Check ibkr-monitor loopback service and IB Gateway connection",
        errorState: "outage",
        group: "market_feeds",
        href: "/portfolio",
        id: "feed-ibkr-monitor",
        name: "IBKR read-only monitor",
        unconfiguredNextStep:
          "Configure IBKR_MONITOR_URL to monitor live IBKR gateway health",
      },
      probe,
      checkedAtIso
    );
  }

  const data = probe.value;
  const modeLabel =
    data.mode ?? `error (${data.modeError ?? "mode omitted by bridge"})`;
  let state: SystemServiceState = "operational";
  let reason = `Gateway ${data.gateway} (${modeLabel} mode) responding cleanly`;
  let nextStep = "No action needed";

  const gatewayHealthy =
    data.gateway === "live" || data.gateway === "connected";
  if (data.gateway === "disconnected" || data.gateway === "offline") {
    state = "outage";
    reason = `IBKR gateway is ${data.gateway} (${modeLabel})`;
    nextStep =
      "Open /portfolio to check IBKR gateway status and human recovery";
  } else if (data.modeError === "mismatch") {
    state = "outage";
    reason =
      "IBKR account mode mismatch: configured mode and IBKR account list disagree";
    nextStep =
      "Open /portfolio and verify IBKR gateway trading mode before any session";
  } else if (data.modeError !== null || data.mode === null) {
    state = "degraded";
    reason = `IBKR account mode check reported ${data.modeError ?? "missing mode"} (gateway ${data.gateway})`;
    nextStep = "Inspect IBKR monitor mode configuration on /portfolio";
  } else if (data.stale || !gatewayHealthy) {
    state = "degraded";
    reason = data.stale
      ? `IBKR monitor snapshot is stale (gateway ${data.gateway})`
      : `IBKR gateway reports ${data.gateway} state`;
    nextStep = "Inspect IBKR bridge health on /portfolio";
  }

  return {
    group: "market_feeds",
    href: "/portfolio",
    id: "feed-ibkr-monitor",
    lastCheckedAt: checkedAtIso,
    metrics: [
      { label: "Gateway", value: clampText(data.gateway, 120) },
      { label: "Mode", value: clampText(modeLabel, 120) },
      { label: "Freshness", value: data.stale ? "Stale" : "Current" },
    ],
    name: "IBKR read-only monitor",
    nextStep,
    reason: clampText(reason, 380),
    since: toIsoOrNull(data.fetchedAt),
    state,
    subItems: [],
  };
};

const buildRuntimeFlagService = (
  id: string,
  name: string,
  envVar: string,
  href: string,
  configured: boolean,
  checkedAtIso: string
): SystemServiceItem => ({
  group: "market_feeds",
  href,
  id,
  lastCheckedAt: checkedAtIso,
  metrics: configured
    ? [
        { label: "Configuration", value: "Wired" },
        { label: "Probe", value: "Config only" },
      ]
    : [{ label: "Configuration", value: "Off" }],
  name,
  nextStep: configured
    ? `Open ${href} to verify live upstream response`
    : `Set ${envVar} in server environment to enable this endpoint`,
  reason: configured
    ? `${envVar} is configured in the server runtime; live reachability is verified on demand`
    : `${envVar} is not configured on this server`,
  since: null,
  state: configured ? "idle" : "unconfigured",
  subItems: [],
});

const buildCapabilityServices = (
  capabilities: CapabilityProjection,
  checkedAtIso: string
): readonly SystemServiceItem[] => {
  const entries: readonly Readonly<{
    enabled: boolean;
    id: string;
    name: string;
    portLabel: string;
  }>[] = [
    {
      enabled: capabilities.ai,
      id: "capability-ai",
      name: "AI research assistant",
      portLabel: "AI assistant port",
    },
    {
      enabled: capabilities.emailDelivery,
      id: "capability-email",
      name: "Email delivery",
      portLabel: "Email delivery port",
    },
    {
      enabled: capabilities.analytics,
      id: "capability-analytics",
      name: "Product analytics",
      portLabel: "Product analytics port",
    },
    {
      enabled: capabilities.telemetryExport,
      id: "capability-telemetry",
      name: "Telemetry export",
      portLabel: "Telemetry export port",
    },
  ];

  return entries.map((entry) => ({
    group: "capabilities",
    href: "/modules",
    id: entry.id,
    lastCheckedAt: checkedAtIso,
    metrics: [
      { label: "Port", value: entry.portLabel },
      { label: "Mode", value: entry.enabled ? "Enabled" : "Disabled" },
    ],
    name: entry.name,
    nextStep: entry.enabled
      ? "No action needed"
      : "Enable capability credentials when required for this deployment",
    reason: entry.enabled
      ? `${entry.portLabel} is enabled in this runtime`
      : `${entry.portLabel} is disabled in current environment configuration`,
    since: null,
    state: entry.enabled ? "operational" : "idle",
    subItems: [],
  }));
};

const failedEntity = (
  id: string,
  name: string,
  group: SystemEntityGroup,
  href: string,
  probe: Exclude<SystemStatusProbe<unknown>, { kind: "ok" }>
): SystemEntityItem => ({
  active: 0,
  attention: 0,
  breakdown: [],
  failed: probe.kind === "error" ? 1 : 0,
  group,
  href,
  id,
  name,
  state: probe.kind === "error" ? "failed" : "unconfigured",
  summary: clampText(
    probe.kind === "error" ? probe.message : probe.reason,
    300
  ),
  total: 0,
  updatedAt: probe.kind === "error" ? toIsoOrNull(probe.since) : null,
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

const buildAgentOpsEntities = (
  probe: SystemStatusEntitiesInput["agentOps"]
): readonly SystemEntityItem[] => {
  if (probe.kind !== "ok") {
    return [
      failedEntity(
        "agent-tasks",
        "Agent tasks",
        "operations",
        "/agents",
        probe
      ),
      failedEntity(
        "research-papers",
        "Research papers",
        "research",
        "/papers",
        probe
      ),
    ];
  }
  const ops = probe.value;
  const sc = ops.statusCounts;
  const queued = sc["queued"] ?? 0;
  const running = sc["running"] ?? 0;
  const needsReview = sc["needs_review"] ?? 0;
  const blocked = sc["blocked"] ?? 0;
  const failed = sc["failed"] ?? 0;
  const succeeded = sc["succeeded"] ?? 0;
  const cancelled = sc["cancelled"] ?? 0;
  const taskTotal =
    queued + running + needsReview + blocked + failed + succeeded + cancelled;
  const taskActive = running + queued;
  const taskAttention = needsReview + blocked;

  const ps = ops.paperStageCounts;
  const verdict = ps["verdict"] ?? 0;
  const paperTotal = Object.values(ps).reduce((sum, n) => sum + n, 0);
  const inPipeline = Math.max(0, paperTotal - verdict);

  return [
    {
      active: taskActive,
      attention: taskAttention,
      breakdown: nonZeroBreakdown([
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
      ]),
      failed: ops.failedLast24h,
      group: "operations",
      href: "/agents",
      id: "agent-tasks",
      name: "Agent tasks",
      state: entityStateFromCounts(taskTotal, ops.failedLast24h, taskAttention),
      summary:
        taskTotal === 0
          ? "No agent tasks recorded in workspace ledger"
          : `${taskActive} active, ${taskAttention} needing review or blocked, ${ops.failedLast24h} failed in last 24h`,
      total: taskTotal,
      updatedAt: toIsoOrNull(ops.latestEventAt),
    },
    {
      active: inPipeline,
      attention: 0,
      breakdown: nonZeroBreakdown([
        { count: inPipeline, label: "In pipeline", tone: "info" },
        { count: verdict, label: "Verdict reached", tone: "success" },
      ]),
      failed: 0,
      group: "research",
      href: "/papers",
      id: "research-papers",
      name: "Research papers",
      state: entityStateFromCounts(paperTotal, 0, 0),
      summary:
        paperTotal === 0
          ? "No research papers ingested yet"
          : `${plural(paperTotal, "paper")} tracked (${inPipeline} in pipeline, ${verdict} with verdict)`,
      total: paperTotal,
      updatedAt: toIsoOrNull(ops.latestEventAt),
    },
  ];
};

const buildStrategiesEntity = (
  probe: SystemStatusEntitiesInput["strategies"]
): SystemEntityItem => {
  if (probe.kind !== "ok") {
    return failedEntity(
      "strategies",
      "Strategies",
      "strategies",
      "/library",
      probe
    );
  }
  const rows = probe.value;
  const counts = countByStatus(rows);
  const liveCand = counts.get("live_candidate") ?? 0;
  const paper = counts.get("paper") ?? 0;
  const backtested = counts.get("backtested") ?? 0;
  const researching =
    (counts.get("idea") ?? 0) + (counts.get("researching") ?? 0);
  const retired = counts.get("retired") ?? 0;

  return {
    active: paper + liveCand,
    attention: 0,
    breakdown: nonZeroBreakdown([
      { count: liveCand, label: "Live candidate", tone: "success" },
      { count: paper, label: "Paper", tone: "info" },
      { count: backtested, label: "Backtested", tone: "info" },
      { count: researching, label: "Researching", tone: "neutral" },
      { count: retired, label: "Retired", tone: "neutral" },
    ]),
    failed: 0,
    group: "strategies",
    href: "/library",
    id: "strategies",
    name: "Strategies",
    state: entityStateFromCounts(rows.length, 0, 0),
    summary:
      rows.length === 0
        ? "No strategies stored in library"
        : `${plural(rows.length, "strategy", "strategies")} (${liveCand} live candidate, ${paper} paper, ${backtested} backtested)`,
    total: rows.length,
    updatedAt: newestIso(rows.map((r) => r.updatedAt)),
  };
};

const buildBacktestRunsEntity = (
  probe: SystemStatusEntitiesInput["backtestRuns"]
): SystemEntityItem => {
  if (probe.kind !== "ok") {
    return failedEntity(
      "backtest-runs",
      "Backtest runs",
      "strategies",
      "/backtest-runs",
      probe
    );
  }
  const rows = probe.value;
  const counts = countByStatus(rows);
  const running = counts.get("running") ?? 0;
  const queued = counts.get("queued") ?? 0;
  const succeeded = counts.get("succeeded") ?? 0;
  const failed = counts.get("failed") ?? 0;
  const active = running + queued;

  return {
    active,
    attention: 0,
    breakdown: nonZeroBreakdown([
      { count: running, label: "Running", tone: "info" },
      { count: queued, label: "Queued", tone: "neutral" },
      { count: succeeded, label: "Succeeded", tone: "success" },
      { count: failed, label: "Failed", tone: "destructive" },
    ]),
    failed,
    group: "strategies",
    href: "/backtest-runs",
    id: "backtest-runs",
    name: "Backtest runs",
    state: entityStateFromCounts(rows.length, failed, 0),
    summary:
      rows.length === 0
        ? "No recent backtest runs recorded"
        : `${rows.length} recent runs (${active} active, ${succeeded} succeeded, ${failed} failed)`,
    total: rows.length,
    updatedAt: newestIso(rows.map((r) => r.updatedAt)),
  };
};

const buildDeploymentRequestsEntity = (
  probe: SystemStatusEntitiesInput["deploymentRequests"]
): SystemEntityItem => {
  if (probe.kind !== "ok") {
    return failedEntity(
      "deployment-requests",
      "Deployment requests",
      "operations",
      "/deployments?view=requests",
      probe
    );
  }
  const rows = probe.value;
  const counts = countByStatus(rows);
  const requested = counts.get("requested") ?? 0;
  const approved = counts.get("approved") ?? 0;
  const draft = counts.get("draft") ?? 0;
  const rejected = counts.get("rejected") ?? 0;

  return {
    active: approved,
    attention: requested,
    breakdown: nonZeroBreakdown([
      { count: requested, label: "Awaiting approval", tone: "warning" },
      { count: approved, label: "Approved", tone: "success" },
      { count: draft, label: "Draft", tone: "neutral" },
      { count: rejected, label: "Rejected", tone: "destructive" },
    ]),
    failed: 0,
    group: "operations",
    href: "/deployments?view=requests",
    id: "deployment-requests",
    name: "Deployment requests",
    state: entityStateFromCounts(rows.length, 0, requested),
    summary:
      rows.length === 0
        ? "No paper deployment requests filed"
        : `${requested} awaiting owner approval, ${approved} approved, ${draft} draft`,
    total: rows.length,
    updatedAt: newestIso(rows.map((r) => r.updatedAt)),
  };
};

const buildAutopilotEntity = (
  probe: SystemStatusEntitiesInput["autopilotCampaigns"]
): SystemEntityItem => {
  if (probe.kind !== "ok") {
    return failedEntity(
      "autopilot-campaigns",
      "Autopilot campaigns",
      "strategies",
      "/autopilot",
      probe
    );
  }
  const rows = probe.value;
  const counts = countByStatus(rows);
  const running = counts.get("running") ?? 0;
  const completed = counts.get("completed") ?? 0;
  const stopped = counts.get("stopped") ?? 0;
  const failed = counts.get("failed") ?? 0;

  return {
    active: running,
    attention: 0,
    breakdown: nonZeroBreakdown([
      { count: running, label: "Running", tone: "info" },
      { count: completed, label: "Completed", tone: "success" },
      { count: stopped, label: "Stopped", tone: "neutral" },
      { count: failed, label: "Failed", tone: "destructive" },
    ]),
    failed,
    group: "strategies",
    href: "/autopilot",
    id: "autopilot-campaigns",
    name: "Autopilot campaigns",
    state: entityStateFromCounts(rows.length, failed, 0),
    summary:
      rows.length === 0
        ? "No autopilot search campaigns created"
        : `${running} running, ${completed} completed, ${failed} failed`,
    total: rows.length,
    updatedAt: newestIso(rows.map((r) => r.updatedAt)),
  };
};

const buildOptimizationRunsEntity = (
  probe: SystemStatusEntitiesInput["optimizationRuns"]
): SystemEntityItem => {
  if (probe.kind !== "ok") {
    return failedEntity(
      "optimization-runs",
      "Optimization runs",
      "research",
      "/optimizations",
      probe
    );
  }
  const rows = probe.value;
  const trialTotal = rows.reduce((sum, r) => sum + r.storedTrialCount, 0);

  return {
    active: 0,
    attention: 0,
    breakdown: nonZeroBreakdown([
      { count: rows.length, label: "Recorded runs", tone: "success" },
      { count: trialTotal, label: "Stored trials", tone: "info" },
    ]),
    failed: 0,
    group: "research",
    href: "/optimizations",
    id: "optimization-runs",
    name: "Optimization runs",
    state: entityStateFromCounts(rows.length, 0, 0),
    summary:
      rows.length === 0
        ? "No optimization studies recorded"
        : `${plural(rows.length, "run")} covering ${plural(trialTotal, "trial")}`,
    total: rows.length,
    updatedAt: newestIso(rows.map((r) => r.createdAt)),
  };
};

const buildPriceAlertsEntity = (
  probe: SystemStatusEntitiesInput["priceAlerts"]
): SystemEntityItem => {
  if (probe.kind !== "ok") {
    return failedEntity(
      "price-alerts",
      "Active price alerts",
      "alerts",
      "/price-alerts",
      probe
    );
  }
  const rows = probe.value;
  const active = rows.length;

  return {
    active,
    attention: 0,
    breakdown: nonZeroBreakdown([
      { count: active, label: "Active rules", tone: "success" },
    ]),
    failed: 0,
    group: "alerts",
    href: "/price-alerts",
    id: "price-alerts",
    name: "Active price alerts",
    state: entityStateFromCounts(active, 0, 0),
    summary:
      active === 0
        ? "No active operator price alert rules monitored"
        : `${plural(active, "active price alert rule")} monitored`,
    total: active,
    updatedAt: newestIso(rows.map((r) => r.updatedAt)),
  };
};

const buildSignalAlertsEntity = (
  probe: SystemStatusEntitiesInput["signalAlerts"]
): SystemEntityItem => {
  if (probe.kind !== "ok") {
    return failedEntity(
      "signal-alerts",
      "Active signal alerts",
      "alerts",
      "/price-alerts",
      probe
    );
  }
  const rows = probe.value;
  const active = rows.length;
  const fires = rows.reduce((sum, r) => sum + r.fireCount, 0);

  return {
    active,
    attention: 0,
    breakdown: nonZeroBreakdown([
      { count: active, label: "Active rules", tone: "success" },
      { count: fires, label: "Recorded fires", tone: "info" },
    ]),
    failed: 0,
    group: "alerts",
    href: "/price-alerts",
    id: "signal-alerts",
    name: "Active signal alerts",
    state: entityStateFromCounts(active, 0, 0),
    summary:
      active === 0
        ? "No active technical signal alert rules monitored"
        : `${plural(active, "active signal alert rule")} monitored, ${plural(fires, "total fire")}`,
    total: active,
    updatedAt: newestIso(rows.map((r) => r.updatedAt)),
  };
};

const buildGoLiveDraftsEntity = (
  probe: SystemStatusEntitiesInput["goLiveDrafts"]
): SystemEntityItem => {
  if (probe.kind !== "ok") {
    return failedEntity(
      "golive-drafts",
      "Go-live order drafts",
      "portfolio",
      "/drafts",
      probe
    );
  }
  const rows = probe.value;
  const counts = countByStatus(rows);
  const proposed = counts.get("proposed") ?? 0;
  const approved = counts.get("approved") ?? 0;
  const rejected = counts.get("rejected") ?? 0;
  const expired = counts.get("expired") ?? 0;

  return {
    active: approved,
    attention: proposed,
    breakdown: nonZeroBreakdown([
      { count: proposed, label: "Proposed", tone: "warning" },
      { count: approved, label: "Approved", tone: "success" },
      { count: rejected, label: "Rejected", tone: "neutral" },
      { count: expired, label: "Expired", tone: "neutral" },
    ]),
    failed: 0,
    group: "portfolio",
    href: "/drafts",
    id: "golive-drafts",
    name: "Go-live order drafts",
    state: entityStateFromCounts(rows.length, 0, proposed),
    summary:
      rows.length === 0
        ? "No go-live order drafts for current trading day"
        : `${proposed} proposed awaiting decision, ${approved} approved, ${rejected + expired} closed`,
    total: rows.length,
    updatedAt: newestIso(rows.map((r) => r.updatedAt)),
  };
};

const buildEntitySummaries = (
  entities: SystemStatusEntitiesInput
): readonly SystemEntityItem[] => [
  ...buildAgentOpsEntities(entities.agentOps),
  buildStrategiesEntity(entities.strategies),
  buildBacktestRunsEntity(entities.backtestRuns),
  buildDeploymentRequestsEntity(entities.deploymentRequests),
  buildAutopilotEntity(entities.autopilotCampaigns),
  buildOptimizationRunsEntity(entities.optimizationRuns),
  buildPriceAlertsEntity(entities.priceAlerts),
  buildSignalAlertsEntity(entities.signalAlerts),
  buildGoLiveDraftsEntity(entities.goLiveDrafts),
];

/** Evaluates all service probes and entity snapshots into one unified status overview. */
export const evaluateSystemStatus = (
  input: EvaluateSystemStatusInput
): SystemStatusOverviewOutput => {
  const checkedAtIso = input.checkedAt.toISOString();

  const services: SystemServiceItem[] = [
    buildPostgresService(input.entities, checkedAtIso),
    buildAlertDeliveryService(input.connectivity, checkedAtIso),
    buildOpenbbSourcesService(input.openbbSources, checkedAtIso),
    buildPriceFreshnessService(input.priceFreshness, checkedAtIso),
    buildQuantVpsService(input.deployStatus, checkedAtIso),
    buildConnectivityFeedService(
      "quantdata",
      "QuantData options & flow feed",
      input.connectivity,
      checkedAtIso
    ),
    buildConnectivityFeedService(
      "openbb",
      "OpenBB research ingestion",
      input.connectivity,
      checkedAtIso
    ),
    buildIbkrMonitorService(input.ibkrMonitor, checkedAtIso),
    buildRuntimeFlagService(
      "feed-ibkr-history",
      "IBKR history service",
      "VERTEX_HISTORY_URL",
      "/charts",
      input.runtimeFlags.ibkrHistoryConfigured,
      checkedAtIso
    ),
    buildRuntimeFlagService(
      "feed-portfolio-monitor",
      "IBKR portfolio snapshot service",
      "VERTEX_PORTFOLIO_URL",
      "/portfolio",
      input.runtimeFlags.portfolioMonitorConfigured,
      checkedAtIso
    ),
    buildRigEnginesService(input.enginesStatus, checkedAtIso),
    ...buildCapabilityServices(input.capabilities, checkedAtIso),
  ];

  const entities = [...buildEntitySummaries(input.entities)];

  const counts = {
    degraded: 0,
    idle: 0,
    operational: 0,
    outage: 0,
    total: services.length,
    unconfigured: 0,
  };
  for (const service of services) {
    counts[service.state] += 1;
  }

  const entityTotals = {
    active: 0,
    attention: 0,
    failed: 0,
    totalRecords: 0,
    trackedTypes: entities.length,
  };
  for (const entity of entities) {
    entityTotals.active += entity.active;
    entityTotals.attention += entity.attention;
    entityTotals.failed += entity.failed;
    entityTotals.totalRecords += entity.total;
  }

  let overallState: SystemStatusOverallState = "operational";
  let headline = `All ${plural(counts.operational, "active service")} operational`;

  if (counts.outage > 0) {
    overallState = "outage";
    const names = services
      .filter((s) => s.state === "outage")
      .slice(0, 3)
      .map((s) => s.name)
      .join(", ");
    headline = `${plural(counts.outage, "service")} in outage: ${names}`;
  } else if (counts.degraded > 0) {
    overallState = "degraded";
    const names = services
      .filter((s) => s.state === "degraded")
      .slice(0, 3)
      .map((s) => s.name)
      .join(", ");
    headline = `${plural(counts.degraded, "service")} degraded: ${names}`;
  } else if (entityTotals.failed > 0) {
    overallState = "degraded";
    headline = `${plural(counts.operational, "service")} operational; ${plural(entityTotals.failed, "entity failure")} ${entityTotals.failed === 1 ? "needs" : "need"} review`;
  }

  return {
    checkedAt: checkedAtIso,
    entities,
    overall: {
      counts,
      entityTotals,
      headline: clampText(headline, 290),
      state: overallState,
    },
    services,
  };
};
