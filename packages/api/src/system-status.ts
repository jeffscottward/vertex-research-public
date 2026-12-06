import type { DeployServiceStatusOutput } from "./contracts/agent-ops.ts";
import type { ConnectivityHealthOutput } from "./contracts/connectivity.ts";
import type { CapabilityProjection } from "./contracts/dashboard.ts";
import type { EnginesStatusOutput } from "./contracts/engines.ts";
import type { OpenbbSourceStatus } from "./contracts/openbb.ts";
import type {
  PortfolioAccountMode,
  PortfolioAccountModeError,
  PortfolioGatewayState,
} from "./contracts/portfolio-monitor.ts";
import type { OpenbbPriceFreshnessOutput } from "./contracts/price-freshness.ts";
import type {
  SystemEntityItem,
  SystemServiceItem,
  SystemServiceState,
  SystemStatusEntityTotals,
  SystemStatusOverall,
  SystemStatusOverallState,
  SystemStatusOverviewOutput,
  SystemStatusServiceCounts,
} from "./contracts/system-status.ts";
import { buildEntitySummaries } from "./system-status/entities.ts";
import {
  buildCapabilityServices,
  buildIbkrMonitorService,
  buildPortfolioSnapshotService,
  buildRecordFeedService,
  RECORD_FEEDS,
} from "./system-status/feed-services.ts";
import {
  clampText,
  HOUR_MS,
  plural,
  withSubItemFloor,
} from "./system-status/helpers.ts";
import {
  buildQuantVpsService,
  buildRigEnginesService,
} from "./system-status/host-services.ts";
import {
  buildAlertDeliveryService,
  buildOpenbbSourcesService,
  buildPostgresService,
  buildPriceFreshnessService,
} from "./system-status/platform-services.ts";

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

// The exact count of the records of one status and the newest record time of that status.
export type SystemStatusStatusCount = Readonly<{
  count: number;
  newestAt: string | null;
  status: string;
}>;

// The counts of every status of one record type, read without a row limit.
export type SystemStatusStatusCounts = Readonly<{
  counts: readonly SystemStatusStatusCount[];
}>;

// Status counts plus the count of failed records whose time is in the last 24 hours.
export type SystemStatusFailureCounts = SystemStatusStatusCounts &
  Readonly<{ failedInWindow: number }>;

export type SystemStatusOptimizationTotals = Readonly<{
  count: number;
  newestAt: string | null;
  trialCount: number;
}>;

export type SystemStatusPriceAlertTotals = Readonly<{
  count: number;
  newestAt: string | null;
}>;

export type SystemStatusSignalAlertTotals = Readonly<{
  count: number;
  fireCount: number;
  newestAt: string | null;
}>;

export type SystemStatusEntitiesInput = Readonly<{
  agentOps: SystemStatusProbe<SystemStatusAgentOpsSample>;
  autopilotCampaigns: SystemStatusProbe<SystemStatusFailureCounts>;
  backtestRuns: SystemStatusProbe<SystemStatusFailureCounts>;
  deploymentRequests: SystemStatusProbe<SystemStatusStatusCounts>;
  goLiveDrafts: SystemStatusProbe<
    SystemStatusStatusCounts & Readonly<{ tradingDay: string }>
  >;
  optimizationRuns: SystemStatusProbe<SystemStatusOptimizationTotals>;
  priceAlerts: SystemStatusProbe<SystemStatusPriceAlertTotals>;
  signalAlerts: SystemStatusProbe<SystemStatusSignalAlertTotals>;
  strategies: SystemStatusProbe<SystemStatusStatusCounts>;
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

// Failed backtest runs, campaigns and agent tasks count as failures for this window. The server
// passes its start to the count reads.
export const SYSTEM_STATUS_RECORD_WINDOW_MS = 24 * HOUR_MS;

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

  const entities = buildEntitySummaries(input.entities);

  return {
    checkedAt: input.checkedAt.toISOString(),
    entities,
    overall: buildOverall(services, entities),
    services,
  };
};
