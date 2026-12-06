import type { OpenbbPriceFreshnessOutput } from "../contracts/price-freshness.ts";
import type {
  SystemServiceItem,
  SystemServiceState,
  SystemServiceSubItem,
  SystemStatusMetric,
} from "../contracts/system-status.ts";
import type {
  EvaluateSystemStatusInput,
  SystemStatusConnectivitySample,
  SystemStatusEntitiesInput,
  SystemStatusOpenbbSourcesSample,
  SystemStatusProbe,
} from "../system-status.ts";
import {
  clampText,
  dateToIsoOrNull,
  inactiveService,
  NO_ACTION,
  plural,
  SUB_ITEM_LIMIT,
} from "./helpers.ts";

export const buildPostgresService = (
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
export const buildAlertDeliveryService = (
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

export const buildOpenbbSourcesService = (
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

export const buildPriceFreshnessService = (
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

// The container rule is `containerHealth` (service-health.ts), the rule of the Deployments page.
// The restart count and the log error count are metrics there and here; they never change a state.
