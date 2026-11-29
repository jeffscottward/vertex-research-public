import { implement } from "@orpc/server";

import type { ConnectivityRuntimeConfigSummary } from "../connectivity-health.ts";
import { appContract } from "../contract.ts";
import type { DeploymentStatusOutput } from "../contracts/agent-ops.ts";
import type { ConnectivityHealthOutput } from "../contracts/connectivity.ts";
import type { EnginesStatusOutput } from "../contracts/engines.ts";
import type { PortfolioMonitorOutput } from "../contracts/portfolio-monitor.ts";
import type { OpenbbPriceFreshnessOutput } from "../contracts/price-freshness.ts";
import type { SystemStatusOverviewOutput } from "../contracts/system-status.ts";
import {
  evaluateSystemStatus,
  type SystemStatusEntitiesInput,
  type SystemStatusIbkrMonitorSample,
  type SystemStatusOpenbbSourcesSample,
  type SystemStatusProbe,
} from "../system-status.ts";
import { handleConnectivityHealth } from "./connectivity.ts";
import type { ApiContext } from "./context.ts";
import {
  DeployStatusUpstreamError,
  type FetchDeployStatusOptions,
  fetchDeploymentSnapshot,
} from "./deploy-status.ts";
import { fetchEnginesStatus } from "./engines.ts";
import { fetchIbkrMonitorSnapshot, IbkrMonitorError } from "./ibkr-monitor.ts";
import {
  LoopbackStatusError,
  type LoopbackStatusOptions,
} from "./loopback-status.ts";
import { loadOpenbbSourceEvaluation } from "./openbb-overdue.ts";
import { requireOperator } from "./operator-access.ts";
import { handlePriceFreshness } from "./price-freshness.ts";

// Read-only server aggregator for systemStatus.overview (GET /system-status/overview).
// Runs all service probes and governed entity queries concurrently with strict error
// isolation so one unreachable upstream or unwired repository degrades cleanly instead
// of blocking the unified Status Page.

const ENTITY_LIST_LIMIT = 100;
const IBKR_STALE_AFTER_MS = 180_000;

export type SystemStatusServerOptions = Readonly<{
  clock?: () => Date;
  deployStatus?: FetchDeployStatusOptions;
  enginesStatus?: LoopbackStatusOptions;
  ibkrMonitor?: FetchDeployStatusOptions;
}>;

// Return safe typed upstream errors verbatim; replace unexpected DB/driver/network
// throws with a fixed non-leaking summary so SQL queries, params, or internal URLs
// never reach clients.
const sanitizeProbeError = (error: unknown, fallbackMessage: string): string =>
  error instanceof DeployStatusUpstreamError ||
  error instanceof LoopbackStatusError ||
  error instanceof IbkrMonitorError
    ? error.message
    : fallbackMessage;

const runProbe = async <T>(
  clock: () => Date,
  fallbackMessage: string,
  task: () => Promise<T>
): Promise<SystemStatusProbe<T>> => {
  const startMs = clock().getTime();
  try {
    const value = await task();
    const latencyMs = Math.max(0, clock().getTime() - startMs);
    return { kind: "ok", latencyMs, value };
  } catch (error) {
    return {
      kind: "error",
      message: sanitizeProbeError(error, fallbackMessage),
      since: clock().toISOString(),
    };
  }
};

const nyTradingDay = (now: Date): string =>
  new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "America/New_York",
    year: "numeric",
  }).format(now);

const runtimeConfigOf = (
  context: ApiContext
): ConnectivityRuntimeConfigSummary => ({
  deployStatus: Boolean(context.deployStatus || context.deployStatusV2),
  engineStatus: Boolean(context.engineStatus),
  ibkrMonitor: Boolean(context.ibkrMonitor),
  ibkrRecovery: Boolean(context.ibkrRecovery),
  marketHistory: Boolean(context.marketHistory),
  portfolioMonitor: Boolean(context.portfolioMonitor),
  priceAlertsNtfy: Boolean(context.priceAlertsNtfy),
  quantData: Boolean(context.quantData),
  researchLenses: Boolean(context.researchLenses),
});

const storageProbeError = (): Error => new Error("Storage probe failed");
const probeConnectivity = (
  context: ApiContext,
  clock: () => Date
): Promise<SystemStatusProbe<ConnectivityHealthOutput>> =>
  runProbe(clock, "Connectivity health storage probe failed", () =>
    handleConnectivityHealth({
      clock,
      config: runtimeConfigOf(context),
      failures: {
        FORBIDDEN: storageProbeError,
        STORAGE_ERROR: storageProbeError,
      },
      flow: context.repositories.flow,
      freshness: context.repositories.openbbFreshness,
      ntfy: context.priceAlertsNtfy ?? null,
      openbb: context.repositories.openbb,
    })
  );

const probeOpenbbSources = (
  context: ApiContext,
  clock: () => Date,
  now: Date
): Promise<SystemStatusProbe<SystemStatusOpenbbSourcesSample>> => {
  const openbb = context.repositories.openbb;
  if (openbb === undefined) {
    return Promise.resolve({
      kind: "unconfigured",
      reason: "OpenBB repository is not wired in this server context",
    });
  }
  return runProbe(clock, "OpenBB source schedule query failed", async () => {
    const evaluated = await loadOpenbbSourceEvaluation({
      flow: context.repositories.flow,
      includeFlowSamples: true,
      now,
      openbb,
    });
    return {
      checkedAt: now.toISOString(),
      monitoredCount: evaluated.monitoredKeys.length,
      overdue: evaluated.overdueMonitored,
    };
  });
};

const probePriceFreshness = (
  context: ApiContext,
  clock: () => Date
): Promise<SystemStatusProbe<OpenbbPriceFreshnessOutput>> => {
  const { marketBars, marketDailySeries, openbbFreshness } =
    context.repositories;
  if (
    marketBars === undefined ||
    marketDailySeries === undefined ||
    openbbFreshness === undefined
  ) {
    return Promise.resolve({
      kind: "unconfigured",
      reason:
        "Market bars, daily series, or freshness store is not wired on this server",
    });
  }
  return runProbe(clock, "Price freshness storage query failed", () =>
    handlePriceFreshness({
      bars: marketBars,
      clock,
      context,
      failures: {
        STORAGE_ERROR: storageProbeError,
      },
      freshness: openbbFreshness,
      series: marketDailySeries,
    })
  );
};

const probeDeployStatus = (
  context: ApiContext,
  clock: () => Date,
  options?: FetchDeployStatusOptions
): Promise<SystemStatusProbe<DeploymentStatusOutput>> => {
  const v1 = context.deployStatus ?? null;
  const v2 = context.deployStatusV2 ?? null;
  if (v1 === null && v2 === null) {
    return Promise.resolve({
      kind: "unconfigured",
      reason:
        "VERTEX_DEPLOY_STATUS_URL and VERTEX_DEPLOY_STATUS_V2_URL are not configured on this server",
    });
  }
  return runProbe(clock, "QuantVPS deployment status probe failed", () =>
    fetchDeploymentSnapshot(v1, v2, { now: clock, ...options })
  );
};

const probeEnginesStatus = (
  context: ApiContext,
  clock: () => Date,
  options?: LoopbackStatusOptions
): Promise<SystemStatusProbe<EnginesStatusOutput>> => {
  const base = context.engineStatus ?? null;
  if (base === null) {
    return Promise.resolve({
      kind: "unconfigured",
      reason: "ENGINE_STATUS_URL is not configured on this server",
    });
  }
  return runProbe(clock, "Rig trading-engine status probe failed", () =>
    fetchEnginesStatus(base, { now: clock, ...options })
  );
};

const toIbkrSample = (
  snapshot: PortfolioMonitorOutput,
  now: Date
): SystemStatusIbkrMonitorSample => {
  const generatedMs = Date.parse(snapshot.status.generatedAt);
  const stale =
    !Number.isFinite(generatedMs) ||
    generatedMs <= 0 ||
    now.getTime() - generatedMs > IBKR_STALE_AFTER_MS;
  return {
    fetchedAt: snapshot.status.generatedAt,
    gateway: snapshot.status.gateway,
    mode: snapshot.account.mode,
    modeError: snapshot.account.modeError,
    stale,
  };
};

const probeIbkrMonitor = (
  context: ApiContext,
  clock: () => Date,
  now: Date,
  options?: FetchDeployStatusOptions
): Promise<SystemStatusProbe<SystemStatusIbkrMonitorSample>> => {
  const base = context.ibkrMonitor ?? null;
  if (base === null) {
    return Promise.resolve({
      kind: "unconfigured",
      reason: "IBKR_MONITOR_URL is not configured on this server",
    });
  }
  return runProbe(clock, "IBKR read-only monitor probe failed", async () =>
    toIbkrSample(
      await fetchIbkrMonitorSnapshot(base, { now: clock, ...options }),
      now
    )
  );
};

const probeEntities = async (
  context: ApiContext,
  clock: () => Date,
  now: Date
): Promise<SystemStatusEntitiesInput> => {
  const {
    agentOps: agentOpsRepo,
    autopilot: autopilotRepo,
    backtestRuns: backtestRunsRepo,
    deploymentRequests: deploymentRequestsRepo,
    goLiveDrafts: goLiveDraftsRepo,
    optimizationRuns: optimizationRunsRepo,
    priceAlerts: priceAlertsRepo,
    signalAlerts: signalAlertsRepo,
    strategyLibrary: strategyLibraryRepo,
  } = context.repositories;
  const tradingDay = nyTradingDay(now);

  const [
    agentOps,
    strategies,
    backtestRuns,
    deploymentRequests,
    autopilotCampaigns,
    optimizationRuns,
    priceAlerts,
    signalAlerts,
    goLiveDrafts,
  ] = await Promise.all([
    agentOpsRepo === undefined
      ? Promise.resolve<SystemStatusEntitiesInput["agentOps"]>({
          kind: "unconfigured",
          reason: "Agent ops repository is not wired on this server",
        })
      : runProbe(
          clock,
          "Agent operations repository query failed",
          async () => {
            const summary = await agentOpsRepo.summary();
            const latestEventAt =
              summary.latestEvents[0]?.at.toISOString() ?? null;
            return {
              failedLast24h: summary.failedLast24h,
              latestEventAt,
              paperStageCounts: summary.paperStageCounts,
              statusCounts: summary.statusCounts,
            };
          }
        ),
    strategyLibraryRepo === undefined
      ? Promise.resolve<SystemStatusEntitiesInput["strategies"]>({
          kind: "unconfigured",
          reason: "Strategy library repository is not wired on this server",
        })
      : runProbe(clock, "Strategies repository query failed", async () =>
          (await strategyLibraryRepo.list()).map((row) => ({
            status: row.status,
            updatedAt: row.updatedAt.toISOString(),
          }))
        ),
    backtestRunsRepo === undefined
      ? Promise.resolve<SystemStatusEntitiesInput["backtestRuns"]>({
          kind: "unconfigured",
          reason: "Backtest runs repository is not wired on this server",
        })
      : runProbe(clock, "Backtest runs repository query failed", async () =>
          (await backtestRunsRepo.list({ limit: ENTITY_LIST_LIMIT })).map(
            (row) => ({
              status: row.status,
              updatedAt: (
                row.finishedAt ??
                row.startedAt ??
                row.createdAt
              ).toISOString(),
            })
          )
        ),
    deploymentRequestsRepo === undefined
      ? Promise.resolve<SystemStatusEntitiesInput["deploymentRequests"]>({
          kind: "unconfigured",
          reason: "Deployment requests repository is not wired on this server",
        })
      : runProbe(
          clock,
          "Deployment requests repository query failed",
          async () =>
            (
              await deploymentRequestsRepo.list({ limit: ENTITY_LIST_LIMIT })
            ).map((row) => ({
              status: row.status,
              updatedAt: row.updatedAt.toISOString(),
            }))
        ),
    autopilotRepo === undefined
      ? Promise.resolve<SystemStatusEntitiesInput["autopilotCampaigns"]>({
          kind: "unconfigured",
          reason: "Autopilot repository is not wired on this server",
        })
      : runProbe(
          clock,
          "Autopilot campaigns repository query failed",
          async () =>
            (await autopilotRepo.listCampaigns(ENTITY_LIST_LIMIT)).map(
              (row) => ({
                status: row.status,
                updatedAt: row.updatedAt.toISOString(),
              })
            )
        ),
    optimizationRunsRepo === undefined
      ? Promise.resolve<SystemStatusEntitiesInput["optimizationRuns"]>({
          kind: "unconfigured",
          reason: "Optimization runs repository is not wired on this server",
        })
      : runProbe(clock, "Optimization runs repository query failed", async () =>
          (await optimizationRunsRepo.list({ limit: ENTITY_LIST_LIMIT })).map(
            (row) => ({
              createdAt: row.createdAt.toISOString(),
              storedTrialCount: row.storedTrialCount,
            })
          )
        ),
    priceAlertsRepo === undefined
      ? Promise.resolve<SystemStatusEntitiesInput["priceAlerts"]>({
          kind: "unconfigured",
          reason: "Price alerts repository is not wired on this server",
        })
      : runProbe(clock, "Price alerts repository query failed", async () =>
          (
            await priceAlertsRepo.listActive(
              ENTITY_LIST_LIMIT,
              context.operatorEmails
            )
          ).map((row) => ({
            updatedAt: (row.state.status === "active"
              ? (row.state.lastCheckedAt ?? row.createdAt)
              : row.state.triggeredAt
            ).toISOString(),
          }))
        ),
    signalAlertsRepo === undefined
      ? Promise.resolve<SystemStatusEntitiesInput["signalAlerts"]>({
          kind: "unconfigured",
          reason: "Signal alerts repository is not wired on this server",
        })
      : runProbe(clock, "Signal alerts repository query failed", async () =>
          (
            await signalAlertsRepo.listActive(
              ENTITY_LIST_LIMIT,
              context.operatorEmails
            )
          ).map((row) => ({
            fireCount: row.fireCount,
            updatedAt: (
              row.lastFiredAt ??
              row.lastCheckedAt ??
              row.createdAt
            ).toISOString(),
          }))
        ),
    goLiveDraftsRepo === undefined
      ? Promise.resolve<SystemStatusEntitiesInput["goLiveDrafts"]>({
          kind: "unconfigured",
          reason: "Go-live drafts repository is not wired on this server",
        })
      : runProbe(clock, "Go-live drafts repository query failed", async () =>
          (await goLiveDraftsRepo.listDrafts({ tradingDay })).map((row) => ({
            status: row.state,
            updatedAt: (row.decidedAt ?? row.createdAt).toISOString(),
          }))
        ),
  ]);

  return {
    agentOps,
    autopilotCampaigns,
    backtestRuns,
    deploymentRequests,
    goLiveDrafts,
    optimizationRuns,
    priceAlerts,
    signalAlerts,
    strategies,
  };
};

/** Read-only operator handler for `systemStatus.overview`. */
export const handleSystemStatusOverview = async (
  context: ApiContext,
  options: SystemStatusServerOptions = {}
): Promise<SystemStatusOverviewOutput> => {
  const clock = options.clock ?? (() => new Date());
  const now = clock();

  const [
    connectivity,
    openbbSources,
    priceFreshness,
    deployStatus,
    enginesStatus,
    ibkrMonitor,
    entities,
  ] = await Promise.all([
    probeConnectivity(context, clock),
    probeOpenbbSources(context, clock, now),
    probePriceFreshness(context, clock),
    probeDeployStatus(context, clock, options.deployStatus),
    probeEnginesStatus(context, clock, options.enginesStatus),
    probeIbkrMonitor(context, clock, now, options.ibkrMonitor),
    probeEntities(context, clock, now),
  ]);

  return evaluateSystemStatus({
    capabilities: context.capabilities,
    checkedAt: now,
    connectivity,
    deployStatus,
    enginesStatus,
    entities,
    ibkrMonitor,
    openbbSources,
    priceFreshness,
    runtimeFlags: {
      ibkrHistoryConfigured: Boolean(context.marketHistory),
      portfolioMonitorConfigured: Boolean(context.portfolioMonitor),
    },
  });
};

let serverOptions: SystemStatusServerOptions = {};

/** Test seam: overrides clock and upstream fetch options for systemStatusRouter. */
export const setSystemStatusOptionsForTesting = (
  options: SystemStatusServerOptions = {}
): void => {
  serverOptions = options;
};

const api = implement(appContract).$context<ApiContext>();

const overview = api.systemStatus.overview
  .use(requireOperator)
  .handler(({ context }) => handleSystemStatusOverview(context, serverOptions));

export const systemStatusRouter = { overview };
