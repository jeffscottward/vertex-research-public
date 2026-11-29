import type { RecordStatusCount } from "@darkfactory/db/server";
import { implement } from "@orpc/server";
import { Effect } from "effect";

import { flowProviderMeta } from "../connectivity-health.ts";
import { appContract } from "../contract.ts";
import type { DeploymentStatusOutput } from "../contracts/agent-ops.ts";
import type { EnginesStatusOutput } from "../contracts/engines.ts";
import type { PortfolioMonitorOutput } from "../contracts/portfolio-monitor.ts";
import type { OpenbbPriceFreshnessOutput } from "../contracts/price-freshness.ts";
import type { SystemStatusOverviewOutput } from "../contracts/system-status.ts";
import {
  evaluateSystemStatus,
  SYSTEM_STATUS_RECORD_WINDOW_MS,
  type SystemStatusConnectivitySample,
  type SystemStatusDeploySample,
  type SystemStatusEntitiesInput,
  type SystemStatusFailureCounts,
  type SystemStatusFeedRecords,
  type SystemStatusIbkrMonitorSample,
  type SystemStatusOpenbbSourcesSample,
  type SystemStatusProbe,
  type SystemStatusStatusCount,
} from "../system-status.ts";
import { handleConnectivityHealth, runtimeConfigOf } from "./connectivity.ts";
import type { ApiContext } from "./context.ts";
import {
  DeployStatusUpstreamError,
  type FetchDeployStatusOptions,
  fetchDeploymentSnapshot,
} from "./deploy-status.ts";
import { isolateStepEffect } from "./effect-pipeline.ts";
import { fetchEnginesStatus } from "./engines.ts";
import { orderSessionDay } from "./golive-drafts-sizing.ts";
import { fetchIbkrMonitorSnapshot, IbkrMonitorError } from "./ibkr-monitor.ts";
import {
  LoopbackStatusError,
  type LoopbackStatusOptions,
} from "./loopback-status.ts";
import { loadOpenbbSourceEvaluation } from "./openbb-overdue.ts";
import { requireOperator } from "./operator-access.ts";
import { handlePriceFreshness } from "./price-freshness.ts";

// Read-only server aggregator for systemStatus.overview (GET /system-status/overview).
// Every probe is isolated: a failed or late probe becomes the state of its own service or record
// type, and the request still answers. The upstream fetches (QuantVPS, rig, IBKR monitor) run in
// parallel. The database statements of one request share one connection, so they run one after
// another; no per-query latency is reported, because it would include the wait behind other
// queries.

const DEFAULT_PROBE_DEADLINE_MS = 12_000;
// The stale rule of the Portfolio page (`staleAfterSeconds` in
// apps/web/src/components/portal/portfolio-monitor-model.ts: 3 refresh intervals, at least 30 s)
// with the 60 s refresh interval of the Status page.
const IBKR_STALE_AFTER_SECONDS = 180;
const PROBE_DEADLINE_ERROR_CLASS = "ProbeDeadlineError";
const ERROR_CLASS_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/u;

export type SystemStatusServerOptions = Readonly<{
  clock?: () => Date;
  deployStatus?: FetchDeployStatusOptions;
  enginesStatus?: LoopbackStatusOptions;
  ibkrMonitor?: FetchDeployStatusOptions;
  // A probe that does not settle inside this time is reported as failed. Default 12 000 ms.
  probeDeadlineMs?: number;
}>;

type ProbeEnv = Readonly<{
  clock: () => Date;
  context: ApiContext;
  deadlineMs: number;
}>;

// `text` is the fixed text that a client reads when the probe fails.
type ProbeSpec = Readonly<{ id: string; text: string }>;

// A thrown error of a probe never reaches a client as it is: an error of the database driver or
// of fetch can hold SQL, parameters or an internal URL, so it is replaced by the fixed text of
// the probe. Only the three typed upstream errors add their text; these texts are fixed strings
// with at most an HTTP status or the name of an environment variable.
// This covers thrown errors only. Stored collector error texts (the connectivity issues and
// provider summaries, the OpenBB source reasons) are not thrown here: they pass through the
// evaluator with a length limit. Operators already read these texts on the Connections page.
const sanitizeProbeError = (error: unknown, probeText: string): string =>
  error instanceof DeployStatusUpstreamError ||
  error instanceof LoopbackStatusError ||
  error instanceof IbkrMonitorError
    ? `${probeText}: ${error.message}`
    : probeText;

// One semantic event for each failed or late probe: the probe id and the error class, never the
// error message. The class is the name of the thrown error, the type name for a rejection that is
// not an Error, or `ProbeDeadlineError` for a late probe.
// The event repeats on each request while a probe keeps failing (one for each refresh of each
// open tab); there is no limit by time.
// The emit is started and not awaited, so a slow or broken sink never holds the response and
// never fails the request. The promise goes to the `waitUntil` of the request when the context
// has one. Without it the emit runs unattended, and a runtime that ends the request with the
// response may cut it.
const reportProbeFailure = (
  env: ProbeEnv,
  spec: ProbeSpec,
  errorClass: string,
  durationMs: number
): void => {
  const { semanticEvents, waitUntil } = env.context;
  if (semanticEvents === undefined) return;
  const emitted = Effect.runPromise(
    isolateStepEffect(
      async () => {
        await semanticEvents.emit(
          {
            action: "overview",
            attributes: { errorClass, probeId: spec.id },
            correlation: {
              procedure: "systemStatus.overview",
              requestId: env.context.requestId,
            },
            durationMs,
            entityType: "system-status",
            errorCategory:
              errorClass === PROBE_DEADLINE_ERROR_CLASS
                ? "probe-deadline"
                : "probe-error",
            eventId: crypto.randomUUID(),
            name: "system_status.probe_failed",
            occurredAt: env.clock().toISOString(),
            outcome: "failure",
            source: "api",
          },
          waitUntil === undefined ? {} : { waitUntil }
        );
      },
      () => undefined
    )
  );
  try {
    waitUntil?.(emitted);
  } catch {
    // A `waitUntil` that throws must not fail the request: the emit then runs unattended.
  }
};

type SettledProbe<T> = Readonly<{
  errorClass: string | null;
  probe: SystemStatusProbe<T>;
}>;

// Runs one probe on the Effect helpers of effect-pipeline.ts (ADR-018): `isolateStepEffect` turns
// a rejection into an error result, and the Effect timeout turns a probe that does not settle
// into an error result. Effect removes the timer on every exit of the race.
const runProbe = async <T>(
  env: ProbeEnv,
  spec: ProbeSpec,
  task: () => Promise<T>
): Promise<SystemStatusProbe<T>> => {
  const startMs = env.clock().getTime();
  const settled = await Effect.runPromise(
    isolateStepEffect<SettledProbe<T>>(
      async () => ({
        errorClass: null,
        probe: { kind: "ok", value: await task() },
      }),
      (error) => {
        const name = error instanceof Error ? error.name : typeof error;
        return {
          errorClass: ERROR_CLASS_PATTERN.test(name) ? name : "Error",
          probe: {
            kind: "error",
            message: sanitizeProbeError(error, spec.text),
          },
        };
      }
    ).pipe(
      Effect.timeoutOrElse({
        duration: env.deadlineMs,
        orElse: () =>
          Effect.succeed<SettledProbe<T>>({
            errorClass: PROBE_DEADLINE_ERROR_CLASS,
            probe: {
              kind: "error",
              message: `${spec.text}: no answer within ${env.deadlineMs / 1000} s`,
            },
          }),
      })
    )
  );
  if (settled.errorClass !== null) {
    reportProbeFailure(
      env,
      spec,
      settled.errorClass,
      Math.max(0, env.clock().getTime() - startMs)
    );
  }
  return settled.probe;
};

// The connectivity and price freshness handlers replace a storage error by the error of their
// failure factory, and the factory gets a text only. So each repository read of these two probes
// records the class of the error it throws, and the factory gives that name to the replacement:
// the probe-failed event then names the real class.
interface SeenFailure {
  errorClass: string;
}

const recordingFailure =
  <Args extends unknown[], Result>(
    seen: SeenFailure,
    read: (...args: Args) => Promise<Result>
  ) =>
  async (...args: Args): Promise<Result> => {
    try {
      return await read(...args);
    } catch (error) {
      seen.errorClass = error instanceof Error ? error.name : typeof error;
      throw error;
    }
  };

const storageFailure = (seen: SeenFailure) => (): Error => {
  const error = new Error("Storage probe failed");
  error.name = seen.errorClass;
  return error;
};

// The count and the newest time of the collector records of one feed.
const feedRecordsOf = (times: readonly Date[]): SystemStatusFeedRecords => {
  let newestMs = 0;
  for (const time of times) {
    const ms = time.getTime();
    if (ms > newestMs) newestMs = ms;
  }
  return {
    count: times.length,
    newestAt: newestMs > 0 ? new Date(newestMs).toISOString() : null,
  };
};

const probeConnectivity = (
  env: ProbeEnv
): Promise<SystemStatusProbe<SystemStatusConnectivitySample>> => {
  const { flow, openbb, openbbFreshness } = env.context.repositories;
  return runProbe(
    env,
    { id: "connectivity", text: "Connectivity health storage read failed" },
    async () => {
      // The connectivity handler returns issues only. The records of each feed say whether a
      // collector result exists at all and how old the newest one is: a feed with no record of
      // its own, or with old records only, is not shown as operational. The flow rows are
      // counted for each provider with the source rule of the connectivity evaluator.
      const records: {
        flow: Record<string, SystemStatusFeedRecords> | null;
        openbb: SystemStatusFeedRecords | null;
      } = { flow: null, openbb: null };
      const seen: SeenFailure = { errorClass: "Error" };
      const failure = storageFailure(seen);
      const health = await handleConnectivityHealth({
        clock: env.clock,
        config: runtimeConfigOf(env.context),
        failures: { FORBIDDEN: failure, STORAGE_ERROR: failure },
        flow:
          flow === undefined
            ? undefined
            : {
                ...flow,
                recentSamples: recordingFailure(
                  seen,
                  async (limitPerSource) => {
                    const rows = await flow.recentSamples(limitPerSource);
                    const times: Record<string, Date[]> = {};
                    for (const row of rows) {
                      const { provider } = flowProviderMeta(row.source);
                      const list = times[provider] ?? [];
                      list.push(row.at);
                      times[provider] = list;
                    }
                    records.flow = Object.fromEntries(
                      Object.entries(times).map(([provider, list]) => [
                        provider,
                        feedRecordsOf(list),
                      ])
                    );
                    return rows;
                  }
                ),
              },
        freshness:
          openbbFreshness === undefined
            ? undefined
            : {
                ...openbbFreshness,
                getFreshnessState: recordingFailure(seen, (monitor) =>
                  openbbFreshness.getFreshnessState(monitor)
                ),
              },
        ntfy: env.context.priceAlertsNtfy ?? null,
        openbb:
          openbb === undefined
            ? undefined
            : {
                ...openbb,
                latestRuns: recordingFailure(seen, async () => {
                  const rows = await openbb.latestRuns();
                  records.openbb = feedRecordsOf(
                    rows.map((row) => row.finishedAt)
                  );
                  return rows;
                }),
              },
      });
      return {
        deliveryStateRead: openbbFreshness !== undefined,
        flowRecords: records.flow,
        health,
        openbbRuns: records.openbb,
      };
    }
  );
};

const probeOpenbbSources = (
  env: ProbeEnv,
  now: Date
): Promise<SystemStatusProbe<SystemStatusOpenbbSourcesSample>> => {
  const { flow, openbb } = env.context.repositories;
  if (openbb === undefined) {
    return Promise.resolve({
      kind: "unconfigured",
      reason: "The OpenBB repository is not wired on this server",
    });
  }
  return runProbe(
    env,
    { id: "openbb-sources", text: "OpenBB source schedule read failed" },
    async () => {
      // The flow samples add rows to the source list of openbb.status only: they never enter the
      // monitored keys or the overdue list that this page reads, so they are not read here.
      const evaluated = await loadOpenbbSourceEvaluation({
        flow,
        includeFlowSamples: false,
        now,
        openbb,
      });
      return {
        monitoredCount: evaluated.monitoredKeys.length,
        overdue: evaluated.overdueMonitored,
      };
    }
  );
};

const probePriceFreshness = (
  env: ProbeEnv
): Promise<SystemStatusProbe<OpenbbPriceFreshnessOutput>> => {
  const { marketBars, marketDailySeries, openbbFreshness } =
    env.context.repositories;
  if (
    marketBars === undefined ||
    marketDailySeries === undefined ||
    openbbFreshness === undefined
  ) {
    return Promise.resolve({
      kind: "unconfigured",
      reason:
        "The market bars, daily series or alert state store is not wired on this server",
    });
  }
  return runProbe(
    env,
    { id: "price-freshness", text: "Price freshness storage read failed" },
    () => {
      const seen: SeenFailure = { errorClass: "Error" };
      return handlePriceFreshness({
        bars: {
          ...marketBars,
          latestBars: recordingFailure(seen, (timeframe) =>
            marketBars.latestBars(timeframe)
          ),
        },
        clock: env.clock,
        context: env.context,
        failures: { STORAGE_ERROR: storageFailure(seen) },
        freshness: {
          ...openbbFreshness,
          getFreshnessState: recordingFailure(seen, (monitor) =>
            openbbFreshness.getFreshnessState(monitor)
          ),
        },
        series: {
          ...marketDailySeries,
          latestPoints: recordingFailure(seen, (ids) =>
            marketDailySeries.latestPoints(ids)
          ),
        },
      });
    }
  );
};

// Keeps the container states and the snapshot time. Positions, orders, fills, equity, risk, logs
// and the host label of the v2 document do not enter the evaluator.
const toDeploySample = (
  snapshot: DeploymentStatusOutput
): SystemStatusDeploySample => ({
  containers: snapshot.services.map((service) => ({
    exitCode: service.exitCode,
    finishedAt: service.finishedAt,
    health: service.health,
    logErrorLines: service.log === null ? null : service.log.errorLines,
    oomKilled: service.oomKilled,
    present: service.present,
    restartCount: service.restartCount,
    running: service.running,
    service: service.service,
    startedAt: service.startedAt,
    status: service.status,
  })),
  snapshotAgeSeconds: snapshot.source.ageSeconds,
  snapshotGeneratedAt: snapshot.source.generatedAt,
  snapshotStale: snapshot.source.stale,
  v2SnapshotFailed: snapshot.snapshotError !== undefined,
});

const probeDeployStatus = (
  env: ProbeEnv,
  options?: FetchDeployStatusOptions
): Promise<SystemStatusProbe<SystemStatusDeploySample>> => {
  const v1 = env.context.deployStatus ?? null;
  const v2 = env.context.deployStatusV2 ?? null;
  if (v1 === null && v2 === null) {
    return Promise.resolve({
      kind: "unconfigured",
      reason:
        "VERTEX_DEPLOY_STATUS_URL and VERTEX_DEPLOY_STATUS_V2_URL are not configured on this server",
    });
  }
  return runProbe(
    env,
    {
      id: "deploy-status",
      text: "QuantVPS deployment status read failed",
    },
    async () =>
      toDeploySample(
        await fetchDeploymentSnapshot(v1, v2, { now: env.clock, ...options })
      )
  );
};

const probeEnginesStatus = (
  env: ProbeEnv,
  options?: LoopbackStatusOptions
): Promise<SystemStatusProbe<EnginesStatusOutput>> => {
  const base = env.context.engineStatus ?? null;
  if (base === null) {
    return Promise.resolve({
      kind: "unconfigured",
      reason: "ENGINE_STATUS_URL is not configured on this server",
    });
  }
  return runProbe(
    env,
    {
      id: "engines-status",
      text: "Rig trading-engine status read failed",
    },
    () => fetchEnginesStatus(base, { now: env.clock, ...options })
  );
};

// Reads six status fields (connected, gateway, since, dataAsOf, mode, modeError). Balances,
// positions, orders, executions and PnL do not enter the evaluator. `stale` reads `dataAsOf`,
// the time of the last IBKR data: `generatedAt` is the clock of the bridge, which is current
// whenever the bridge answers.
const toIbkrSample = (
  snapshot: PortfolioMonitorOutput,
  now: Date
): SystemStatusIbkrMonitorSample => {
  const dataMs =
    snapshot.status.dataAsOf === null
      ? Number.NaN
      : Date.parse(snapshot.status.dataAsOf);
  return {
    connected: snapshot.status.connected,
    gateway: snapshot.status.gateway,
    mode: snapshot.account.mode,
    modeError: snapshot.account.modeError,
    since: snapshot.status.since,
    // A missing or unreadable data time gives NaN, and NaN is never inside the limit.
    stale: !(now.getTime() - dataMs <= IBKR_STALE_AFTER_SECONDS * 1000),
    staleAfterSeconds: IBKR_STALE_AFTER_SECONDS,
  };
};

const probeIbkrMonitor = (
  env: ProbeEnv,
  now: Date,
  options?: FetchDeployStatusOptions
): Promise<SystemStatusProbe<SystemStatusIbkrMonitorSample>> => {
  const base = env.context.ibkrMonitor ?? null;
  if (base === null) {
    return Promise.resolve({
      kind: "unconfigured",
      reason: "IBKR_MONITOR_URL is not configured on this server",
    });
  }
  return runProbe(
    env,
    { id: "ibkr-monitor", text: "IBKR read-only monitor read failed" },
    async () =>
      toIbkrSample(
        await fetchIbkrMonitorSnapshot(base, { now: env.clock, ...options }),
        now
      )
  );
};

const isoOrNull = (value: Date | null): string | null =>
  value === null ? null : value.toISOString();

// Merges the counts of one status (a read may return a status once, or once for each record) and
// keeps the newest time of each status.
const statusCountsOf = (
  entries: readonly Readonly<{
    count: number;
    newestAt: Date | null;
    status: string;
  }>[]
): SystemStatusStatusCount[] => {
  const merged = new Map<string, { count: number; newestMs: number }>();
  for (const entry of entries) {
    const current = merged.get(entry.status) ?? { count: 0, newestMs: 0 };
    const ms = entry.newestAt?.getTime() ?? 0;
    merged.set(entry.status, {
      count: current.count + entry.count,
      newestMs: Math.max(current.newestMs, ms),
    });
  }
  return [...merged].map(([status, value]) => ({
    count: value.count,
    newestAt:
      value.newestMs > 0 ? new Date(value.newestMs).toISOString() : null,
    status,
  }));
};

// The failed records whose time is in the window come from the `failed` status of the read.
const failureCountsOf = (
  entries: readonly RecordStatusCount[]
): SystemStatusFailureCounts => ({
  counts: statusCountsOf(entries),
  failedInWindow: entries
    .filter((entry) => entry.status === "failed")
    .reduce((sum, entry) => sum + entry.countSince, 0),
});

const notWired = (name: string): SystemStatusProbe<never> => ({
  kind: "unconfigured",
  reason: `The ${name} repository is not wired on this server`,
});

const probeEntities = async (
  env: ProbeEnv,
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
  } = env.context.repositories;
  const { operatorEmails } = env.context;
  // The session day of the draft queue (/drafts, goLiveDrafts.queue): today before 16:00 New
  // York time on an NYSE trading day, else the next NYSE trading day.
  const tradingDay = orderSessionDay(now);
  // Start of the failure window of the count reads.
  const since = new Date(now.getTime() - SYSTEM_STATUS_RECORD_WINDOW_MS);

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
      ? notWired("agent ops")
      : runProbe(
          env,
          { id: "agent-ops", text: "Agent operations summary read failed" },
          async () => {
            const summary = await agentOpsRepo.summary();
            return {
              failedLast24h: summary.failedLast24h,
              latestEventAt: summary.latestEvents[0]?.at.toISOString() ?? null,
              paperStageCounts: summary.paperStageCounts,
              statusCounts: summary.statusCounts,
            };
          }
        ),
    strategyLibraryRepo === undefined
      ? notWired("strategy library")
      : runProbe(
          env,
          { id: "strategies", text: "Strategy counts read failed" },
          async () => ({
            counts: statusCountsOf(
              await strategyLibraryRepo.countByStatus(since)
            ),
          })
        ),
    backtestRunsRepo === undefined
      ? notWired("backtest runs")
      : runProbe(
          env,
          { id: "backtest-runs", text: "Backtest run counts read failed" },
          async () =>
            failureCountsOf(await backtestRunsRepo.countByStatus(since))
        ),
    deploymentRequestsRepo === undefined
      ? notWired("deployment requests")
      : runProbe(
          env,
          {
            id: "deployment-requests",
            text: "Deployment request counts read failed",
          },
          async () => ({
            counts: statusCountsOf(
              await deploymentRequestsRepo.countByStatus(since)
            ),
          })
        ),
    autopilotRepo === undefined
      ? notWired("autopilot")
      : runProbe(
          env,
          {
            id: "autopilot-campaigns",
            text: "Autopilot campaign counts read failed",
          },
          async () =>
            failureCountsOf(await autopilotRepo.countCampaignsByStatus(since))
        ),
    optimizationRunsRepo === undefined
      ? notWired("optimization runs")
      : runProbe(
          env,
          {
            id: "optimization-runs",
            text: "Optimization run totals read failed",
          },
          async () => {
            const totals = await optimizationRunsRepo.totals();
            return {
              count: totals.count,
              newestAt: isoOrNull(totals.newestAt),
              trialCount: totals.trialCount,
            };
          }
        ),
    priceAlertsRepo === undefined
      ? notWired("price alerts")
      : runProbe(
          env,
          { id: "price-alerts", text: "Price alert counts read failed" },
          async () => {
            const totals = await priceAlertsRepo.countActive(operatorEmails);
            return {
              count: totals.count,
              newestAt: isoOrNull(totals.newestAt),
            };
          }
        ),
    signalAlertsRepo === undefined
      ? notWired("signal alerts")
      : runProbe(
          env,
          { id: "signal-alerts", text: "Signal alert counts read failed" },
          async () => {
            const totals = await signalAlertsRepo.countActive(operatorEmails);
            return {
              count: totals.count,
              fireCount: totals.fireCount,
              newestAt: isoOrNull(totals.newestAt),
            };
          }
        ),
    goLiveDraftsRepo === undefined
      ? notWired("go-live drafts")
      : runProbe(
          env,
          { id: "golive-drafts", text: "Go-live drafts list read failed" },
          async () => ({
            // The drafts of one session day are few and are read without a row limit; they are
            // counted here. The time of a draft is its decision, else its creation.
            counts: statusCountsOf(
              (await goLiveDraftsRepo.listDrafts({ tradingDay })).map(
                (row) => ({
                  count: 1,
                  newestAt: row.decidedAt ?? row.createdAt,
                  status: row.state,
                })
              )
            ),
            tradingDay,
          })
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
  const env: ProbeEnv = {
    clock,
    context,
    deadlineMs: options.probeDeadlineMs ?? DEFAULT_PROBE_DEADLINE_MS,
  };

  const [
    connectivity,
    openbbSources,
    priceFreshness,
    deployStatus,
    enginesStatus,
    ibkrMonitor,
    entities,
  ] = await Promise.all([
    probeConnectivity(env),
    probeOpenbbSources(env, now),
    probePriceFreshness(env),
    probeDeployStatus(env, options.deployStatus),
    probeEnginesStatus(env, options.enginesStatus),
    probeIbkrMonitor(env, now, options.ibkrMonitor),
    probeEntities(env, now),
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
      ntfyConfigured: Boolean(context.priceAlertsNtfy),
      portfolioMonitorConfigured: Boolean(context.portfolioMonitor),
    },
  });
};

let serverOptions: SystemStatusServerOptions = {};

/** Test seam: overrides the clock, the probe deadline and the upstream fetch options. */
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
