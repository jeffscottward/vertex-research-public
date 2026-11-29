import { describe, expect, it } from "vitest";

import {
  type ConnectivityFlowSampleInput,
  type ConnectivityOpenbbRunInput,
  type ConnectivityRuntimeConfigSummary,
  evaluateConnectivityHealth,
} from "./connectivity-health.ts";
import type { ConnectivityHealthOutput } from "./contracts/connectivity.ts";
import type { EngineStatus } from "./contracts/engines.ts";
import type { OpenbbSourceStatus } from "./contracts/openbb.ts";
import type { OpenbbPriceFreshnessOutput } from "./contracts/price-freshness.ts";
import {
  type SystemStatusOverviewOutput,
  SystemStatusOverviewOutputSchema,
} from "./contracts/system-status.ts";
import {
  type EvaluateSystemStatusInput,
  evaluateSystemStatus,
  type SystemStatusConnectivitySample,
  type SystemStatusDeployContainer,
  type SystemStatusDeploySample,
  type SystemStatusEntitiesInput,
  type SystemStatusFeedRecords,
  type SystemStatusIbkrMonitorSample,
  type SystemStatusListSample,
  type SystemStatusProbe,
} from "./system-status.ts";

const NOW = new Date("2026-11-23T16:00:00.000Z");
const HOUR_MS = 3_600_000;
const before = (ms: number): Date => new Date(NOW.getTime() - ms);
const isoBefore = (ms: number): string => before(ms).toISOString();

const ok = <T>(value: T): SystemStatusProbe<T> => ({ kind: "ok", value });
const failedProbe = (message: string): SystemStatusProbe<never> => ({
  kind: "error",
  message,
});
const unwired = (reason: string): SystemStatusProbe<never> => ({
  kind: "unconfigured",
  reason,
});
const list = <Row>(
  rows: readonly Row[],
  limit: number | null = 100
): SystemStatusProbe<SystemStatusListSample<Row>> => ok({ limit, rows });

const ALL_CONFIGURED: ConnectivityRuntimeConfigSummary = {
  deployStatus: true,
  engineStatus: true,
  ibkrMonitor: true,
  ibkrRecovery: true,
  marketHistory: true,
  portfolioMonitor: true,
  priceAlertsNtfy: true,
  quantData: true,
  researchLenses: true,
};

// The health value comes from the real connectivity evaluator, so the providers, the issue keys
// and the summaries are values that the real code produces.
const healthOf = (
  input: Readonly<{
    config?: ConnectivityRuntimeConfigSummary;
    flowSamples?: readonly ConnectivityFlowSampleInput[];
    openbbRuns?: readonly ConnectivityOpenbbRunInput[];
  }> = {},
  delivery: Partial<
    Pick<
      ConnectivityHealthOutput,
      "activeAlertKeys" | "pendingDelivery" | "pendingKind"
    >
  > = {}
): ConnectivityHealthOutput => ({
  activeAlertKeys: [],
  checkedAt: NOW,
  ntfyConfigured: true,
  pendingDelivery: null,
  pendingKind: null,
  ...evaluateConnectivityHealth({
    config: input.config ?? ALL_CONFIGURED,
    flowSamples: input.flowSamples ?? [],
    openbbRuns: input.openbbRuns ?? [],
  }),
  ...delivery,
});

// The records of one feed, as the connectivity probe counts them.
const feedRecords = (
  count: number,
  newestAt: string | null = count === 0 ? null : isoBefore(60_000)
): SystemStatusFeedRecords => ({ count, newestAt });

const connectivity = (
  overrides: Partial<SystemStatusConnectivitySample> = {}
): SystemStatusProbe<SystemStatusConnectivitySample> =>
  ok({
    deliveryStateRead: true,
    flowRecords: { "ibkr-history": feedRecords(8), quantdata: feedRecords(16) },
    health: healthOf(),
    openbbRuns: feedRecords(23, isoBefore(HOUR_MS)),
    ...overrides,
  });

const flowFailure = (
  symbol: string,
  source: string,
  message: string
): ConnectivityFlowSampleInput => ({
  at: before(60_000),
  message,
  source,
  status: "unavailable",
  symbol,
});

const container = (
  overrides: Partial<SystemStatusDeployContainer> = {}
): SystemStatusDeployContainer => ({
  exitCode: 0,
  finishedAt: null,
  health: "healthy",
  logErrorLines: 0,
  oomKilled: false,
  present: true,
  restartCount: 0,
  running: true,
  service: "exec-node",
  startedAt: isoBefore(48 * HOUR_MS),
  status: "running",
  ...overrides,
});

const deploy = (
  overrides: Partial<SystemStatusDeploySample> = {}
): SystemStatusProbe<SystemStatusDeploySample> =>
  ok({
    containers: [container()],
    snapshotAgeSeconds: 20,
    snapshotGeneratedAt: isoBefore(20_000),
    snapshotStale: false,
    v2SnapshotFailed: false,
    ...overrides,
  });

const engine = (overrides: Partial<EngineStatus> = {}): EngineStatus => ({
  exitStatus: 0,
  lastExitAt: isoBefore(60_000),
  lastRunAt: isoBefore(90_000),
  nextRunAt: isoBefore(-300_000),
  result: "success",
  serviceState: "inactive",
  timerActive: true,
  unit: "vertex-openbb.timer",
  ...overrides,
});

const engines = (
  units: readonly EngineStatus[] = [engine()],
  stale = false
): EvaluateSystemStatusInput["enginesStatus"] =>
  ok({ engines: [...units], generatedAt: isoBefore(10_000), stale });

const ibkr = (
  overrides: Partial<SystemStatusIbkrMonitorSample> = {}
): SystemStatusProbe<SystemStatusIbkrMonitorSample> =>
  ok({
    connected: true,
    gateway: "live",
    mode: "paper",
    modeError: null,
    since: isoBefore(HOUR_MS),
    stale: false,
    staleAfterSeconds: 180,
    ...overrides,
  });

const freshness = (
  overrides: Partial<OpenbbPriceFreshnessOutput> = {}
): SystemStatusProbe<OpenbbPriceFreshnessOutput> =>
  ok({
    activeAlertKeys: [],
    checkedAt: NOW,
    dailyBarsCount: 4,
    dailySeriesCount: 6,
    expectedSession: "2026-11-20",
    ntfyConfigured: true,
    pendingDelivery: null,
    pendingKind: null,
    stale: [],
    ...overrides,
  });

const overdueSource = (
  overrides: Partial<OpenbbSourceStatus> = {}
): OpenbbSourceStatus => ({
  kind: "openbb",
  label: "COT positions",
  lastOkAt: before(72 * HOUR_MS),
  lastRunAt: before(2 * HOUR_MS),
  lastStatus: "failed",
  maxAgeSeconds: 86_400,
  overdue: true,
  overdueSince: before(48 * HOUR_MS),
  reason: "Last ok run older than 24 h",
  smartMoney: false,
  source: "cot",
  ...overrides,
});

const healthyEntities = (): SystemStatusEntitiesInput => ({
  agentOps: ok({
    failedLast24h: 0,
    latestEventAt: isoBefore(2 * HOUR_MS),
    paperStageCounts: { queued: 1, verdict: 2 },
    statusCounts: { queued: 1, running: 1, succeeded: 5 },
  }),
  autopilotCampaigns: list([
    { status: "running", updatedAt: isoBefore(HOUR_MS) },
  ]),
  backtestRuns: list([
    { status: "succeeded", updatedAt: isoBefore(2 * HOUR_MS) },
  ]),
  deploymentRequests: list([
    { status: "approved", updatedAt: isoBefore(5 * HOUR_MS) },
  ]),
  goLiveDrafts: ok({
    limit: null,
    rows: [{ status: "approved", updatedAt: isoBefore(2 * HOUR_MS) }],
    tradingDay: "2026-11-23",
  }),
  optimizationRuns: list([
    { createdAt: isoBefore(7 * HOUR_MS), storedTrialCount: 25 },
  ]),
  priceAlerts: list([{ updatedAt: isoBefore(60_000) }]),
  signalAlerts: list([{ fireCount: 2, updatedAt: isoBefore(120_000) }]),
  strategies: list(
    [{ status: "paper", updatedAt: isoBefore(10 * HOUR_MS) }],
    500
  ),
});

const healthyInput = (
  overrides: Partial<EvaluateSystemStatusInput> = {}
): EvaluateSystemStatusInput => ({
  capabilities: {
    ai: true,
    analytics: true,
    emailDelivery: true,
    telemetryExport: true,
  },
  checkedAt: NOW,
  connectivity: connectivity(),
  deployStatus: deploy(),
  enginesStatus: engines(),
  entities: healthyEntities(),
  ibkrMonitor: ibkr(),
  openbbSources: ok({ monitoredCount: 24, overdue: [] }),
  priceFreshness: freshness(),
  runtimeFlags: { ntfyConfigured: true, portfolioMonitorConfigured: true },
  ...overrides,
});

// Every result of this file passes the contract schema and the sub-item rule: a service is never
// operational, not probed, idle or unconfigured while one of its own sub-items reports a problem.
const evaluate = (
  overrides: Partial<EvaluateSystemStatusInput> = {}
): SystemStatusOverviewOutput => {
  const result = evaluateSystemStatus(healthyInput(overrides));
  expect(SystemStatusOverviewOutputSchema.parse(result)).toEqual(result);
  for (const service of result.services) {
    const problem = service.subItems.some(
      (item) => item.state === "degraded" || item.state === "outage"
    );
    if (problem) {
      expect(["degraded", "outage"], service.id).toContain(service.state);
    }
  }
  return result;
};

const withEntities = (
  overrides: Partial<SystemStatusEntitiesInput>
): Partial<EvaluateSystemStatusInput> => ({
  entities: { ...healthyEntities(), ...overrides },
});

const serviceOf = (result: SystemStatusOverviewOutput, id: string) => {
  const service = result.services.find((entry) => entry.id === id);
  if (service === undefined) throw new Error(`no service ${id}`);
  return service;
};

const entityOf = (result: SystemStatusOverviewOutput, id: string) => {
  const entity = result.entities.find((entry) => entry.id === id);
  if (entity === undefined) throw new Error(`no entity ${id}`);
  return entity;
};

const NOTHING_TO_PROBE: Partial<EvaluateSystemStatusInput> = {
  capabilities: {
    ai: false,
    analytics: false,
    emailDelivery: false,
    telemetryExport: false,
  },
  runtimeFlags: { ntfyConfigured: false, portfolioMonitorConfigured: false },
};

describe("evaluateSystemStatus: service list", () => {
  it("lists the fifteen services with their group and link", () => {
    const result = evaluate();

    expect(
      result.services.map((service) => [
        service.id,
        service.group,
        service.href,
      ])
    ).toEqual([
      ["postgres-storage", "control_plane", null],
      ["alert-delivery", "control_plane", "/connections"],
      ["openbb-sources", "control_plane", "/connections"],
      ["price-freshness", "control_plane", null],
      ["quantvps-stack", "execution_infra", "/deployments"],
      ["feed-quantdata", "market_feeds", "/connections"],
      ["feed-openbb", "market_feeds", "/connections"],
      ["feed-ibkr-history", "market_feeds", "/connections"],
      ["feed-ibkr-monitor", "market_feeds", "/portfolio"],
      ["feed-portfolio-monitor", "market_feeds", "/portfolio"],
      ["rig-engines", "engines_timers", "/engines"],
      ["capability-ai", "capabilities", null],
      ["capability-email", "capabilities", null],
      ["capability-analytics", "capabilities", null],
      ["capability-telemetry", "capabilities", null],
    ]);
    expect(result.checkedAt).toBe(NOW.toISOString());
  });
});

describe("evaluateSystemStatus: overall rule", () => {
  it("is operational when every probed service is operational, and names the services without a probe", () => {
    const result = evaluate();

    expect(result.overall.state).toBe("operational");
    expect(result.overall.headline).toBe(
      "All 9 probed services operational; 6 not probed"
    );
    expect(result.overall.counts).toEqual({
      degraded: 0,
      idle: 0,
      notProbed: 6,
      operational: 9,
      outage: 0,
      total: 15,
      unconfigured: 0,
    });
  });

  it("leaves out the not-probed part when every service has a probe", () => {
    const result = evaluate(NOTHING_TO_PROBE);

    expect(result.overall.state).toBe("operational");
    expect(result.overall.headline).toBe("All 9 probed services operational");
    expect(result.overall.counts).toMatchObject({
      notProbed: 0,
      unconfigured: 6,
    });
  });

  it("names the one operational service in the singular", () => {
    const result = evaluate({
      ...NOTHING_TO_PROBE,
      connectivity: connectivity({ flowRecords: null, openbbRuns: null }),
      deployStatus: unwired("no deploy url"),
      enginesStatus: unwired("no engine url"),
      entities: {
        agentOps: unwired("x"),
        autopilotCampaigns: unwired("x"),
        backtestRuns: unwired("x"),
        deploymentRequests: unwired("x"),
        goLiveDrafts: unwired("x"),
        optimizationRuns: unwired("x"),
        priceAlerts: unwired("x"),
        signalAlerts: unwired("x"),
        strategies: unwired("x"),
      },
      openbbSources: unwired("no openbb"),
      priceFreshness: unwired("no stores"),
    });

    expect(result.overall.state).toBe("operational");
    expect(result.overall.headline).toBe("The 1 probed service is operational");
  });

  it("never changes the overall state for failed records, and names them after the headline", () => {
    const one = evaluate(
      withEntities({
        backtestRuns: list([
          { status: "failed", updatedAt: isoBefore(HOUR_MS) },
        ]),
      })
    );
    expect(one.overall.state).toBe("operational");
    expect(one.overall.headline).toBe(
      "All 9 probed services operational; 6 not probed; 1 failed record in the last 24 hours"
    );

    const three = evaluate(
      withEntities({
        agentOps: ok({
          failedLast24h: 2,
          latestEventAt: null,
          paperStageCounts: {},
          statusCounts: { failed: 2 },
        }),
        backtestRuns: list([
          { status: "failed", updatedAt: isoBefore(HOUR_MS) },
        ]),
      })
    );
    expect(three.overall.state).toBe("operational");
    expect(three.overall.headline).toBe(
      "All 9 probed services operational; 6 not probed; 3 failed records in the last 24 hours"
    );
    expect(three.overall.entityTotals.failed).toBe(3);
  });

  it("is degraded with at most three names when a service is degraded", () => {
    const result = evaluate({
      deployStatus: deploy({ snapshotStale: true }),
      enginesStatus: engines([engine()], true),
      ibkrMonitor: ibkr({ stale: true }),
      openbbSources: ok({ monitoredCount: 24, overdue: [overdueSource()] }),
    });

    expect(result.overall.state).toBe("degraded");
    expect(result.overall.headline).toBe(
      "4 services degraded: OpenBB & Smart Money schedules, QuantVPS execution stack, IBKR read-only monitor"
    );
  });

  it("is in outage when a service is in outage, also next to degraded services", () => {
    const result = evaluate({
      enginesStatus: failedProbe("Rig trading-engine status read failed"),
      ibkrMonitor: ibkr({ stale: true }),
    });

    expect(result.overall.state).toBe("outage");
    expect(result.overall.headline).toBe(
      "1 service in outage: Rig trading engine timers"
    );
    expect(result.overall.counts).toMatchObject({ degraded: 1, outage: 1 });
  });

  it("is degraded when no service is confirmed operational", () => {
    const result = evaluate({
      connectivity: connectivity({
        flowRecords: {},
        openbbRuns: feedRecords(0),
      }),
      deployStatus: deploy({ containers: [] }),
      enginesStatus: engines([]),
      entities: {
        agentOps: unwired("x"),
        autopilotCampaigns: unwired("x"),
        backtestRuns: unwired("x"),
        deploymentRequests: unwired("x"),
        goLiveDrafts: unwired("x"),
        optimizationRuns: unwired("x"),
        priceAlerts: unwired("x"),
        signalAlerts: unwired("x"),
        strategies: unwired("x"),
      },
      ibkrMonitor: unwired("IBKR_MONITOR_URL is not configured on this server"),
      openbbSources: unwired("no openbb"),
      priceFreshness: unwired("no stores"),
    });

    expect(result.overall.counts).toEqual({
      degraded: 0,
      idle: 5,
      notProbed: 6,
      operational: 0,
      outage: 0,
      total: 15,
      unconfigured: 4,
    });
    expect(result.overall.state).toBe("degraded");
    expect(result.overall.headline).toBe(
      "No service is confirmed operational: 6 not probed, 4 not configured"
    );
  });
});

describe("evaluateSystemStatus: PostgreSQL reads", () => {
  it("is operational when every read answered, with no invented time", () => {
    const service = serviceOf(evaluate(), "postgres-storage");

    expect(service).toMatchObject({
      metrics: [{ label: "Answered reads", value: "9/9" }],
      nextStep: "No action needed",
      reason: "9 of 9 governed record reads answered",
      since: null,
      state: "operational",
    });
    expect(service.subItems).toHaveLength(9);
    expect(service.subItems[0]).toEqual({
      detail: "Query answered",
      id: "repo-agent-ops",
      name: "Agent ops ledger",
      since: null,
      state: "operational",
    });
    expect(JSON.stringify(service)).not.toMatch(/latency| ms/iu);
  });

  it("is degraded when some reads failed and counts the unwired repositories", () => {
    const service = serviceOf(
      evaluate(
        withEntities({
          priceAlerts: unwired("The price alerts repository is not wired"),
          strategies: failedProbe("Strategies list read failed"),
        })
      ),
      "postgres-storage"
    );

    expect(service).toMatchObject({
      metrics: [
        { label: "Answered reads", value: "7/9" },
        { label: "Failed reads", value: "1" },
        { label: "Repositories not wired", value: "1" },
      ],
      reason: "1 record read failed while 7 answered",
      state: "degraded",
    });
    expect(
      service.subItems.find((item) => item.id === "repo-strategies")
    ).toEqual({
      detail: "Strategies list read failed",
      id: "repo-strategies",
      name: "Strategy library",
      since: null,
      state: "outage",
    });
    expect(
      service.subItems.find((item) => item.id === "repo-price-alerts")
    ).toMatchObject({
      detail: "The price alerts repository is not wired",
      state: "unconfigured",
    });
  });

  it("is in outage when every wired read failed", () => {
    const failed = failedProbe("read failed");
    const service = serviceOf(
      evaluate({
        entities: {
          agentOps: failed,
          autopilotCampaigns: failed,
          backtestRuns: failed,
          deploymentRequests: failed,
          goLiveDrafts: failed,
          optimizationRuns: failed,
          priceAlerts: failed,
          signalAlerts: unwired("not wired"),
          strategies: failed,
        },
      }),
      "postgres-storage"
    );

    expect(service).toMatchObject({
      reason: "All 8 wired record reads failed against PostgreSQL",
      state: "outage",
    });
  });
});

describe("evaluateSystemStatus: alert delivery", () => {
  it("is not configured without the ntfy setting", () => {
    const service = serviceOf(
      evaluate({
        runtimeFlags: {
          ntfyConfigured: false,
          portfolioMonitorConfigured: true,
        },
      }),
      "alert-delivery"
    );

    expect(service).toMatchObject({ state: "unconfigured", subItems: [] });
  });

  it("is not probed when ntfy is configured and no delivery failed, also with open alert keys", () => {
    const service = serviceOf(
      evaluate({
        connectivity: connectivity({
          health: healthOf(
            {},
            { activeAlertKeys: ["flow:SPY:gex:auth_failed", "openbb:cot"] }
          ),
        }),
        priceFreshness: freshness({ activeAlertKeys: ["daily_bars:SPY"] }),
      }),
      "alert-delivery"
    );

    // An open alert key is a statement about a feed. It is a metric here, not a degraded
    // sub-item below a row that is not degraded.
    expect(service.state).toBe("not_probed");
    expect(service.reason).toBe(
      "ntfy is configured and no failed delivery is pending; this page sends no test message"
    );
    expect(service.metrics).toEqual([
      { label: "Server configuration", value: "Present" },
      { label: "Outboxes read", value: "2/2" },
      { label: "Open alert keys", value: "3" },
    ]);
    expect(service.subItems).toEqual([
      {
        detail: "No alert delivery is staged",
        id: "outbox-feed-connectivity",
        name: "Feed connectivity monitor outbox",
        since: null,
        state: "not_probed",
      },
      {
        detail: "No alert delivery is staged",
        id: "outbox-price-freshness",
        name: "Price freshness monitor outbox",
        since: null,
        state: "not_probed",
      },
    ]);
  });

  it("is degraded when the connectivity monitor records a failed delivery", () => {
    const service = serviceOf(
      evaluate({
        connectivity: connectivity({
          health: healthOf(
            {},
            { pendingDelivery: "failed", pendingKind: "alert" }
          ),
        }),
      }),
      "alert-delivery"
    );

    expect(service.state).toBe("degraded");
    expect(service.reason).toBe(
      "ntfy is configured. Feed connectivity monitor outbox: The staged alert delivery failed on its last attempt"
    );
    expect(service.subItems.map((item) => item.state)).toEqual([
      "degraded",
      "not_probed",
    ]);
  });

  it("is degraded when the price freshness monitor records a failed delivery", () => {
    const service = serviceOf(
      evaluate({
        priceFreshness: freshness({
          pendingDelivery: "failed",
          pendingKind: "alert",
        }),
      }),
      "alert-delivery"
    );

    expect(service.state).toBe("degraded");
    expect(service.subItems.map((item) => item.state)).toEqual([
      "not_probed",
      "degraded",
    ]);
  });

  it("names a staged delivery that did not fail without calling it delivered", () => {
    const service = serviceOf(
      evaluate({
        connectivity: connectivity({
          health: healthOf(
            {},
            { pendingDelivery: "pending", pendingKind: "alert" }
          ),
        }),
        priceFreshness: freshness({
          pendingDelivery: "not-configured",
          pendingKind: "recovery",
        }),
      }),
      "alert-delivery"
    );

    expect(service.state).toBe("not_probed");
    expect(service.subItems.map((item) => item.detail)).toEqual([
      "An alert delivery is staged; its result is not recorded yet",
      "A staged alert was not sent through ntfy: ntfy was not configured when it was staged",
    ]);
  });

  it("is degraded when a delivery state read failed, and says how many outboxes were read", () => {
    const service = serviceOf(
      evaluate({
        connectivity: failedProbe("Connectivity health storage read failed"),
      }),
      "alert-delivery"
    );

    expect(service.state).toBe("degraded");
    expect(service.metrics).toContainEqual({
      label: "Outboxes read",
      value: "1/2",
    });
    expect(service.subItems[0]).toMatchObject({
      detail:
        "Delivery state not read: Connectivity health storage read failed",
      state: "degraded",
    });
  });

  it("says that no delivery state was read when the alert state repository is not wired", () => {
    const service = serviceOf(
      evaluate({
        connectivity: connectivity({ deliveryStateRead: false }),
        priceFreshness: unwired(
          "The market bars, daily series or alert state store is not wired on this server"
        ),
      }),
      "alert-delivery"
    );

    expect(service.state).toBe("not_probed");
    expect(service.reason).toBe(
      "ntfy is configured; 0 of 2 alert outboxes were read and none records a failed delivery; this page sends no test message"
    );
    expect(service.metrics).toEqual([
      { label: "Server configuration", value: "Present" },
      { label: "Outboxes read", value: "0/2" },
    ]);
    expect(service.subItems.map((item) => item.state)).toEqual([
      "unconfigured",
      "unconfigured",
    ]);
  });
});

describe("evaluateSystemStatus: OpenBB schedules and price freshness", () => {
  it("lists every overdue source with the time the source reports", () => {
    const service = serviceOf(
      evaluate({
        openbbSources: ok({
          monitoredCount: 24,
          overdue: [
            overdueSource(),
            overdueSource({
              kind: "flow",
              label: "Market premium",
              lastStatus: null,
              overdueSince: null,
              reason: null,
              source: "market_premium",
            }),
            overdueSource({ reason: null, source: "short-volume" }),
          ],
        }),
      }),
      "openbb-sources"
    );

    expect(service).toMatchObject({
      metrics: [
        { label: "On schedule", value: "21/24" },
        { label: "Overdue", value: "3" },
      ],
      reason: "3 sources overdue out of 24 monitored schedules",
      since: null,
      state: "degraded",
    });
    expect(service.subItems).toEqual([
      {
        detail: "Last ok run older than 24 h",
        id: "openbb-source-cot",
        name: "COT positions",
        since: isoBefore(48 * HOUR_MS),
        state: "degraded",
      },
      {
        detail: "Overdue (flow source; last status no run recorded)",
        id: "openbb-source-market_premium",
        name: "Market premium",
        since: null,
        state: "degraded",
      },
      {
        detail: "Overdue (openbb source; last status failed)",
        id: "openbb-source-short-volume",
        name: "COT positions",
        since: isoBefore(48 * HOUR_MS),
        state: "degraded",
      },
    ]);
  });

  it("is operational with one overdue source fewer than monitored, and degraded for a failed read", () => {
    expect(serviceOf(evaluate(), "openbb-sources")).toMatchObject({
      reason: "All 24 scheduled OpenBB and Smart Money sources are on schedule",
      state: "operational",
    });
    expect(
      serviceOf(
        evaluate({
          openbbSources: failedProbe("OpenBB source schedule read failed"),
        }),
        "openbb-sources"
      )
    ).toMatchObject({
      metrics: [{ label: "Probe", value: "Read failed" }],
      reason: "OpenBB source schedule read failed",
      since: null,
      state: "degraded",
    });
  });

  it("lists every stale series", () => {
    const service = serviceOf(
      evaluate({
        priceFreshness: freshness({
          stale: [
            {
              id: "SPY",
              lastDate: "2026-11-18",
              maxSessionsBehind: 1,
              sessionsBehind: 2,
              table: "daily_bars",
            },
            {
              id: "VIX",
              lastDate: null,
              maxSessionsBehind: 1,
              sessionsBehind: null,
              table: "daily_series",
            },
            {
              id: "DGS10",
              lastDate: "2026-11-10",
              maxSessionsBehind: 3,
              sessionsBehind: null,
              table: "daily_series",
            },
          ],
        }),
      }),
      "price-freshness"
    );

    expect(service).toMatchObject({
      href: null,
      reason: "3 series behind expected session 2026-11-20",
      since: null,
      state: "degraded",
    });
    expect(service.subItems.map((item) => item.detail)).toEqual([
      "Last date 2026-11-18 (2 sessions behind, budget 1)",
      "No stored row in daily_series (budget 1 sessions)",
      "Last date 2026-11-10 (sessions behind not computed, budget 3)",
    ]);
    expect(serviceOf(evaluate(), "price-freshness")).toMatchObject({
      reason:
        "All 10 stored daily series and 1d bar series match session 2026-11-20",
      state: "operational",
    });
    expect(
      serviceOf(
        evaluate({
          priceFreshness: failedProbe("Price freshness storage read failed"),
        }),
        "price-freshness"
      )
    ).toMatchObject({ href: null, state: "degraded" });
  });
});

describe("evaluateSystemStatus: QuantVPS containers", () => {
  it("treats restarts and log errors as metrics, as the Deployments page does", () => {
    const service = serviceOf(
      evaluate({
        deployStatus: deploy({
          containers: [
            container({ logErrorLines: 7, restartCount: 3 }),
            container({
              health: null,
              logErrorLines: null,
              restartCount: null,
              service: "redis",
            }),
            container({
              health: null,
              service: "ib-gateway",
              status: null,
            }),
            container({ health: "starting", service: "warmup" }),
          ],
        }),
      }),
      "quantvps-stack"
    );

    expect(service.state).toBe("operational");
    expect(service.reason).toBe(
      "4/4 QuantVPS containers running; the snapshot is 20 s old"
    );
    expect(service.metrics).toEqual([
      { label: "Running", value: "4/4" },
      { label: "Snapshot age", value: "20 s" },
      { label: "Snapshot time", value: "2026-11-23 15:59 UTC" },
      { label: "Freshness", value: "Current" },
      // Sums over the containers whose value was read: redis reports neither value.
      { label: "Reported restarts", value: "3 in 3 of 4 containers reporting" },
      { label: "Log error lines", value: "7 in 3 of 4 logs read" },
    ]);
    // The snapshot time moves with each push: it is a metric, never the start of the state.
    expect(service.since).toBeNull();
    expect(
      service.subItems.map((item) => [item.name, item.state, item.detail])
    ).toEqual([
      [
        "exec-node",
        "operational",
        "Running since 2026-11-21 16:00 UTC (healthy); 3 restarts, 7 log error lines",
      ],
      [
        "redis",
        "operational",
        "Running since 2026-11-21 16:00 UTC (running); restart count not reported, no log read",
      ],
      [
        "ib-gateway",
        "operational",
        "Running since 2026-11-21 16:00 UTC (health and status not reported); 0 restarts, 0 log error lines",
      ],
      [
        "warmup",
        "operational",
        "Running since 2026-11-21 16:00 UTC (starting); 0 restarts, 0 log error lines",
      ],
    ]);
    // A healthcheck can turn healthy again without a restart: the start is text, not `since`.
    expect(service.subItems.map((item) => item.since)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it("prints no 0 for restarts or log error lines that were not read", () => {
    const unread = serviceOf(
      evaluate({
        deployStatus: deploy({
          containers: [
            container({ logErrorLines: null, restartCount: null }),
            container({
              logErrorLines: null,
              present: false,
              restartCount: null,
              running: false,
              service: "missing",
            }),
          ],
        }),
      }),
      "quantvps-stack"
    );
    expect(unread.metrics).toContainEqual({
      label: "Reported restarts",
      value: "Not reported",
    });
    expect(unread.metrics).toContainEqual({
      label: "Log error lines",
      value: "No log read",
    });

    const empty = serviceOf(
      evaluate({ deployStatus: deploy({ containers: [] }) }),
      "quantvps-stack"
    );
    expect(empty.metrics).toContainEqual({
      label: "Log error lines",
      value: "No log read",
    });
  });

  it("names a running container without a start time", () => {
    const service = serviceOf(
      evaluate({
        deployStatus: deploy({
          containers: [
            container({ health: "unhealthy", startedAt: null }),
            container({ oomKilled: true, service: "oom", startedAt: null }),
            container({ service: "fine", startedAt: null }),
          ],
        }),
      }),
      "quantvps-stack"
    );
    expect(service.subItems.map((item) => [item.detail, item.since])).toEqual([
      [
        "Running, start time not reported; the Docker healthcheck reports unhealthy",
        null,
      ],
      ["Running, start time not reported; Docker reports an OOM kill", null],
      [
        "Running (healthy), start time not reported; 0 restarts, 0 log error lines",
        null,
      ],
    ]);
  });

  it("is in outage for a missing, stopped, unhealthy or OOM-killed container", () => {
    const service = serviceOf(
      evaluate({
        deployStatus: deploy({
          containers: [
            container({ present: false, running: false, service: "missing" }),
            container({
              exitCode: 1,
              finishedAt: isoBefore(3 * HOUR_MS),
              running: false,
              service: "stopped",
              status: "exited",
            }),
            container({
              exitCode: null,
              // Docker's zero time: no time is reported.
              finishedAt: "0001-01-01T00:00:00Z",
              oomKilled: true,
              running: false,
              service: "oom-stopped",
              status: null,
            }),
            container({ oomKilled: true, service: "oom-running" }),
            container({ health: "unhealthy", service: "unhealthy" }),
            container({ service: "fine" }),
          ],
          snapshotStale: true,
        }),
      }),
      "quantvps-stack"
    );

    expect(service.state).toBe("outage");
    expect(service.reason).toBe(
      "5 QuantVPS containers missing, stopped, unhealthy or OOM-killed"
    );
    expect(
      service.subItems.map((item) => [
        item.name,
        item.state,
        item.detail,
        item.since,
      ])
    ).toEqual([
      ["missing", "outage", "Container missing on the QuantVPS host", null],
      // A stopped container reports the time it stopped, not the time it started.
      ["stopped", "outage", "Stopped (exited, exit 1)", isoBefore(3 * HOUR_MS)],
      [
        "oom-stopped",
        "outage",
        "Stopped by the OOM killer (status not reported, exit code not reported)",
        null,
      ],
      // An OOM kill and a failed healthcheck start after the container started: the start time
      // is text in the detail, never the start of the state.
      [
        "oom-running",
        "outage",
        "Running since 2026-11-21 16:00 UTC; Docker reports an OOM kill",
        null,
      ],
      [
        "unhealthy",
        "outage",
        "Running since 2026-11-21 16:00 UTC; the Docker healthcheck reports unhealthy",
        null,
      ],
      [
        "fine",
        "operational",
        "Running since 2026-11-21 16:00 UTC (healthy); 0 restarts, 0 log error lines",
        null,
      ],
    ]);
    expect(service.metrics).toContainEqual({
      label: "Freshness",
      value: "Stale",
    });
  });

  it("is degraded for a stale snapshot or a failed v2 snapshot, and idle for an empty one", () => {
    expect(
      serviceOf(
        evaluate({ deployStatus: deploy({ snapshotStale: true }) }),
        "quantvps-stack"
      )
    ).toMatchObject({
      reason: "The QuantVPS status snapshot is stale (20 s old)",
      state: "degraded",
    });
    expect(
      serviceOf(
        evaluate({ deployStatus: deploy({ v2SnapshotFailed: true }) }),
        "quantvps-stack"
      )
    ).toMatchObject({
      reason:
        "The v2 telemetry snapshot was not read; the container states come from the v1 document",
      state: "degraded",
    });
    expect(
      serviceOf(
        evaluate({ deployStatus: deploy({ containers: [] }) }),
        "quantvps-stack"
      )
    ).toMatchObject({
      reason: "The QuantVPS status snapshot lists no container",
      state: "idle",
    });
  });

  it("is in outage when the status endpoint did not answer and not configured without a URL", () => {
    expect(
      serviceOf(
        evaluate({
          deployStatus: failedProbe(
            "QuantVPS deployment status read failed: no answer within 12 s"
          ),
        }),
        "quantvps-stack"
      )
    ).toMatchObject({
      metrics: [{ label: "Probe", value: "No answer" }],
      reason: "QuantVPS deployment status read failed: no answer within 12 s",
      since: null,
      state: "outage",
      subItems: [],
    });
    expect(
      serviceOf(evaluate({ deployStatus: unwired("no url") }), "quantvps-stack")
    ).toMatchObject({
      metrics: [{ label: "Server configuration", value: "Absent" }],
      reason: "no url",
      state: "unconfigured",
    });
  });
});

describe("evaluateSystemStatus: rig engine units", () => {
  it("uses the order of the Engines page: failed, running, timer off, in order", () => {
    const service = serviceOf(
      evaluate({
        enginesStatus: engines([
          engine({
            exitStatus: null,
            lastExitAt: null,
            result: "exit-code",
            serviceState: "failed",
            unit: "failed-no-exit.service",
          }),
          engine({
            exitStatus: 2,
            result: "exit-code",
            unit: "failed-result.service",
          }),
          // Runs now with its timer off: "Running" on the Engines page, operational here.
          engine({
            serviceState: "active",
            timerActive: false,
            unit: "running-timer-off.service",
          }),
          engine({ serviceState: "activating", unit: "starting.service" }),
          engine({ timerActive: false, unit: "timer-off.service" }),
          engine({ unit: "in-order.service" }),
        ]),
      }),
      "rig-engines"
    );

    expect(
      service.subItems.map((item) => [
        item.name,
        item.state,
        item.detail,
        item.since,
      ])
    ).toEqual([
      // The last exit or run is the time of one run, not the start of the state: it is text.
      [
        "failed-no-exit.service",
        "outage",
        "Failed (service failed, result exit-code, exit status not reported); last run 2026-11-23 15:58 UTC",
        null,
      ],
      [
        "failed-result.service",
        "outage",
        "Failed (service inactive, result exit-code, exit 2); last exit 2026-11-23 15:59 UTC",
        null,
      ],
      [
        "running-timer-off.service",
        "operational",
        "Running now (timer off)",
        isoBefore(90_000),
      ],
      [
        "starting.service",
        "operational",
        "Running now (timer on)",
        isoBefore(90_000),
      ],
      ["timer-off.service", "degraded", "Timer off (service inactive)", null],
      [
        "in-order.service",
        "operational",
        "Timer on; the last run succeeded; last exit 2026-11-23 15:59 UTC",
        null,
      ],
    ]);
    expect(service).toMatchObject({
      metrics: [
        { label: "In order", value: "3/6" },
        { label: "Failed", value: "2" },
        { label: "Timer off", value: "1" },
        { label: "Freshness", value: "Current" },
        { label: "Snapshot time", value: "2026-11-23 15:59 UTC" },
      ],
      reason: "2 rig engine units failed on the last run",
      state: "outage",
    });
  });

  it("says when a unit reports neither an exit time nor a run time", () => {
    const service = serviceOf(
      evaluate({
        enginesStatus: engines([
          engine({ lastExitAt: null, lastRunAt: null, result: "exit-code" }),
          engine({ lastExitAt: null, lastRunAt: null, unit: "fine.service" }),
        ]),
      }),
      "rig-engines"
    );
    expect(service.subItems.map((item) => [item.detail, item.since])).toEqual([
      [
        "Failed (service inactive, result exit-code, exit 0); no exit or run time reported",
        null,
      ],
      ["Timer on; the last run succeeded; no exit or run time reported", null],
    ]);
  });

  it("is degraded for a stale push or a timer that is off, idle without units", () => {
    expect(
      serviceOf(
        evaluate({ enginesStatus: engines([engine()], true) }),
        "rig-engines"
      )
    ).toMatchObject({ state: "degraded" });
    expect(
      serviceOf(
        evaluate({
          enginesStatus: engines([
            engine({ timerActive: false, unit: "off.service" }),
            engine(),
          ]),
        }),
        "rig-engines"
      )
    ).toMatchObject({
      reason: "1 rig engine timer off while 1 of 2 units are in order",
      state: "degraded",
    });
    expect(
      serviceOf(evaluate({ enginesStatus: engines([]) }), "rig-engines")
    ).toMatchObject({
      reason: "The rig engine status snapshot lists no unit",
      state: "idle",
    });
    expect(serviceOf(evaluate(), "rig-engines")).toMatchObject({
      reason:
        "1 rig trading-engine unit read: each runs now or reports a successful last run",
      since: null,
      state: "operational",
    });
  });
});

describe("evaluateSystemStatus: recorded feeds", () => {
  const failingHealth = healthOf({
    flowSamples: [
      flowFailure("SPY", "gex", "QuantData HTTP 401 for gex"),
      flowFailure("SPY", "options", "QuantData HTTP 500"),
      flowFailure("ES", "ticks", "history request timed out"),
      flowFailure("NQ", "depth", "history HTTP 403"),
    ],
    openbbRuns: [
      {
        error: "FRED HTTP 502",
        finishedAt: before(HOUR_MS),
        job: "macro",
        startedAt: before(HOUR_MS + 60_000),
        status: "failed",
      },
    ],
  });

  it("puts every issue of the connectivity result into one service", () => {
    const result = evaluate({
      connectivity: connectivity({ health: failingHealth }),
    });

    expect(failingHealth.issues).toHaveLength(5);
    // This fails when a provider of the connectivity result has no feed service.
    for (const issue of failingHealth.issues) {
      const owners = result.services.filter((service) =>
        service.subItems.some((item) => item.id === `issue-${issue.key}`)
      );
      expect(owners, issue.key).toHaveLength(1);
    }
    expect(
      new Set(failingHealth.issues.map((issue) => issue.provider))
    ).toEqual(new Set(["quantdata", "ibkr-history", "openbb"]));
  });

  it("takes the feed state from the recorded issues: the history feed is not left out", () => {
    const result = evaluate({
      connectivity: connectivity({ health: failingHealth }),
    });

    const history = serviceOf(result, "feed-ibkr-history");
    expect(history.state).toBe("outage");
    expect(history.metrics).toEqual([
      { label: "Server configuration", value: "Present" },
      { label: "Records read", value: "8" },
      { label: "Newest record", value: "2026-11-23 15:59 UTC" },
      { label: "Recorded issues", value: "2" },
      { label: "Last failure", value: "2026-11-23 15:59 UTC" },
    ]);
    // The records report the last failure, not the start of the failing state: the time is
    // text and a metric, and `since` is null.
    expect(history.subItems).toEqual([
      {
        detail: "Last failure 2026-11-23 15:59 UTC: history HTTP 403",
        id: "issue-flow:NQ:depth:auth_failed",
        name: "NQ depth",
        since: null,
        state: "outage",
      },
      {
        detail: "Last failure 2026-11-23 15:59 UTC: history request timed out",
        id: "issue-flow:ES:ticks:unreachable",
        name: "ES ticks",
        since: null,
        state: "degraded",
      },
    ]);
    expect(history.since).toBeNull();

    expect(serviceOf(result, "feed-quantdata").state).toBe("outage");
    const openbb = serviceOf(result, "feed-openbb");
    expect(openbb.state).toBe("degraded");
    expect(openbb.reason).toBe(
      "1 degraded feed(s): FRED HTTP 502 (23 collector records of this feed read)"
    );
    expect(openbb.since).toBeNull();
    expect(openbb.metrics).toContainEqual({
      label: "Last failure",
      value: "2026-11-23 15:00 UTC",
    });
    expect(result.overall.state).toBe("outage");
  });

  it("is operational when records of the feed were read and none reports a problem", () => {
    const result = evaluate();

    expect(serviceOf(result, "feed-quantdata")).toEqual({
      group: "market_feeds",
      href: "/connections",
      id: "feed-quantdata",
      metrics: [
        { label: "Server configuration", value: "Present" },
        { label: "Records read", value: "16" },
        { label: "Newest record", value: "2026-11-23 15:59 UTC" },
        { label: "Recorded issues", value: "0" },
      ],
      name: "QuantData options & flow feed",
      nextStep: "No action needed",
      reason:
        "Configured; no active feed errors (16 collector records of this feed read)",
      since: null,
      state: "operational",
      subItems: [],
    });
    // Each flow feed shows the count of its own provider.
    expect(serviceOf(result, "feed-ibkr-history")).toMatchObject({
      reason:
        "Configured; no active feed errors (8 collector records of this feed read)",
      state: "operational",
    });
    expect(serviceOf(result, "feed-openbb")).toMatchObject({
      reason:
        "Latest recorded ingest runs healthy (23 collector records of this feed read)",
      state: "operational",
    });
    expect(serviceOf(result, "feed-openbb").metrics).toContainEqual({
      label: "Newest record",
      value: "2026-11-23 15:00 UTC",
    });
  });

  it("is idle for a flow feed with no record of its own, while the other flow feed is operational", () => {
    const result = evaluate({
      connectivity: connectivity({
        flowRecords: { quantdata: feedRecords(16) },
      }),
    });

    expect(serviceOf(result, "feed-quantdata").state).toBe("operational");
    const history = serviceOf(result, "feed-ibkr-history");
    expect(history).toMatchObject({
      reason:
        "The flow repository answered with no collector record of this feed; no result of this feed is recorded",
      state: "idle",
    });
    expect(history.metrics).toEqual([
      { label: "Server configuration", value: "Present" },
      { label: "Records read", value: "0" },
      { label: "Newest record", value: "None read" },
      { label: "Recorded issues", value: "0" },
    ]);
  });

  it("is operational for a newest record of 96 hours and idle for an older one", () => {
    const atLimit = isoBefore(96 * HOUR_MS);
    const pastLimit = isoBefore(96 * HOUR_MS + 1);
    const result = evaluate({
      connectivity: connectivity({
        flowRecords: {
          "ibkr-history": feedRecords(8, pastLimit),
          quantdata: feedRecords(16, atLimit),
        },
        openbbRuns: feedRecords(23, isoBefore(200 * HOUR_MS)),
      }),
    });

    expect(serviceOf(result, "feed-quantdata")).toMatchObject({
      reason:
        "Configured; no active feed errors (16 collector records of this feed read)",
      state: "operational",
    });
    expect(serviceOf(result, "feed-quantdata").metrics).toContainEqual({
      label: "Newest record",
      value: "2026-11-19 16:00 UTC",
    });
    expect(serviceOf(result, "feed-ibkr-history")).toMatchObject({
      nextStep: "Check that the collector timer of this feed runs",
      reason:
        "No collector record in the last 96 hours (newest: 2026-11-19 15:59 UTC)",
      state: "idle",
    });
    expect(serviceOf(result, "feed-openbb")).toMatchObject({
      reason:
        "No collector record in the last 96 hours (newest: 2026-11-15 08:00 UTC)",
      state: "idle",
    });
  });

  it("is idle when the records carry no readable time", () => {
    const result = evaluate({
      connectivity: connectivity({
        flowRecords: {
          "ibkr-history": feedRecords(8, "not a date"),
          quantdata: feedRecords(16, null),
        },
      }),
    });

    for (const [id, count] of [
      ["feed-quantdata", 16],
      ["feed-ibkr-history", 8],
    ] as const) {
      const feed = serviceOf(result, id);
      // Records were read, so the text names them and does not say that none exists.
      expect(feed).toMatchObject({
        nextStep: "Check that the collector of this feed writes a record time",
        reason: `${count} collector records of this feed read, none with a readable time`,
        state: "idle",
      });
      expect(feed.metrics).toContainEqual({
        label: "Newest record",
        value: "no time reported",
      });
    }
  });

  it("is not configured when the repository of the feed is not wired, never operational", () => {
    const result = evaluate({
      connectivity: connectivity({ flowRecords: null, openbbRuns: null }),
    });

    for (const id of ["feed-quantdata", "feed-ibkr-history"]) {
      expect(serviceOf(result, id)).toMatchObject({
        metrics: [{ label: "Repository", value: "Not wired" }],
        reason:
          "The flow repository is not wired on this server; no collector record of this feed was read",
        state: "unconfigured",
      });
    }
    expect(serviceOf(result, "feed-openbb")).toMatchObject({
      reason:
        "The OpenBB repository is not wired on this server; no collector record of this feed was read",
      state: "unconfigured",
    });
  });

  it("is idle when the repository answered with no record", () => {
    const result = evaluate({
      connectivity: connectivity({
        flowRecords: {},
        openbbRuns: feedRecords(1, isoBefore(HOUR_MS)),
      }),
    });

    for (const id of ["feed-quantdata", "feed-ibkr-history"]) {
      expect(serviceOf(result, id)).toMatchObject({
        reason:
          "The flow repository answered with no collector record of this feed; no result of this feed is recorded",
        state: "idle",
      });
    }
    expect(serviceOf(result, "feed-openbb")).toMatchObject({
      reason:
        "Latest recorded ingest runs healthy (1 collector record of this feed read)",
      state: "operational",
    });
    expect(
      serviceOf(
        evaluate({
          connectivity: connectivity({ openbbRuns: feedRecords(0) }),
        }),
        "feed-openbb"
      )
    ).toMatchObject({
      reason:
        "The OpenBB repository answered with no collector record of this feed; no result of this feed is recorded",
      state: "idle",
    });
  });

  it("is not configured without the provider setting, and at least degraded while a recorded issue is open", () => {
    const config = {
      ...ALL_CONFIGURED,
      marketHistory: false,
      quantData: false,
    };
    const quiet = evaluate({
      connectivity: connectivity({ health: healthOf({ config }) }),
    });
    expect(serviceOf(quiet, "feed-quantdata")).toMatchObject({
      metrics: [
        { label: "Server configuration", value: "Absent" },
        { label: "Records read", value: "16" },
        { label: "Newest record", value: "2026-11-23 15:59 UTC" },
        { label: "Recorded issues", value: "0" },
      ],
      reason:
        "Not configured on this server (QUANTDATA_API_KEY) (16 collector records of this feed read)",
      state: "unconfigured",
    });

    // The collector runs on another host and records a failure. The row is not left as
    // "Not configured" above a sub-item that reports a problem.
    const failing = evaluate({
      connectivity: connectivity({
        health: healthOf({
          config,
          flowSamples: [
            flowFailure("ES", "ticks", "history request timed out"),
            flowFailure("NQ", "ticks", "history request timed out"),
          ],
        }),
      }),
    });
    expect(serviceOf(failing, "feed-ibkr-history")).toMatchObject({
      nextStep:
        "Open the details of this row and review the sub-items that report a problem",
      reason:
        "2 sub-items report a problem. Not configured on this server (VERTEX_HISTORY_URL, VERTEX_DEPLOY_STATUS_TOKEN) (8 collector records of this feed read)",
      state: "degraded",
    });
    const single = evaluate({
      connectivity: connectivity({
        health: healthOf({
          config,
          flowSamples: [flowFailure("SPY", "gex", "QuantData HTTP 500")],
        }),
      }),
    });
    expect(serviceOf(single, "feed-quantdata").reason).toMatch(
      /^1 sub-item reports a problem\. /u
    );
  });

  it("is degraded when the connectivity read failed, with the fixed probe text", () => {
    const result = evaluate({
      connectivity: failedProbe("Connectivity health storage read failed"),
    });

    for (const id of ["feed-quantdata", "feed-openbb", "feed-ibkr-history"]) {
      expect(serviceOf(result, id)).toMatchObject({
        reason: "Connectivity health storage read failed",
        state: "degraded",
      });
    }
  });

  it("is not probed when the connectivity result has no entry for the provider", () => {
    const health = healthOf();
    const service = serviceOf(
      evaluate({
        connectivity: connectivity({
          health: {
            ...health,
            providers: health.providers.filter(
              (provider) => provider.id !== "quantdata"
            ),
          },
        }),
      }),
      "feed-quantdata"
    );

    expect(service).toMatchObject({
      metrics: [
        {
          label: "Server configuration",
          value: "Not reported by the connectivity result",
        },
        { label: "Records read", value: "16" },
        { label: "Newest record", value: "2026-11-23 15:59 UTC" },
        { label: "Recorded issues", value: "0" },
      ],
      reason:
        "The connectivity result has no entry for provider quantdata; 16 collector records of this feed read",
      state: "not_probed",
    });
  });

  it("names a failure time that is not a date, and sends no time for it", () => {
    const [issue] = failingHealth.issues;
    if (issue === undefined) throw new Error("no issue");
    const service = serviceOf(
      evaluate({
        connectivity: connectivity({
          health: {
            ...failingHealth,
            issues: [{ ...issue, lastFailureAt: new Date(Number.NaN) }],
          },
        }),
      }),
      `feed-${issue.provider}`
    );

    expect(service.since).toBeNull();
    expect(service.metrics).toContainEqual({
      label: "Last failure",
      value: "no time reported",
    });
    expect(service.subItems[0]).toMatchObject({
      detail: `Last failure no time reported: ${issue.message}`,
      since: null,
    });
  });
});

describe("evaluateSystemStatus: IBKR monitor", () => {
  const ibkrService = (overrides: Partial<SystemStatusIbkrMonitorSample>) =>
    serviceOf(evaluate({ ibkrMonitor: ibkr(overrides) }), "feed-ibkr-monitor");

  it("is operational for a live gateway with current data", () => {
    expect(ibkrService({})).toMatchObject({
      metrics: [
        { label: "Gateway", value: "live" },
        { label: "Account mode", value: "paper" },
        { label: "Freshness", value: "Current" },
        { label: "Gateway state since", value: "2026-11-23 15:00 UTC" },
      ],
      reason:
        "Gateway live (paper account); the last IBKR data is at most 180 s old",
      // Live and in order may start after the gateway start (stale data or a mode problem ended).
      since: null,
      state: "operational",
    });
  });

  it("uses the order of the Portfolio page: mismatch, starting, disconnected, stale, mode", () => {
    expect(
      ibkrService({
        gateway: "disconnected",
        mode: null,
        modeError: "mismatch",
        stale: true,
      })
    ).toMatchObject({
      // The gateway state does not decide this state, so its start is a metric only.
      metrics: expect.arrayContaining([
        { label: "Gateway state since", value: "2026-11-23 15:00 UTC" },
      ]),
      reason:
        "IBKR account mode mismatch: the configured mode and the IBKR account list disagree; account data is withheld",
      since: null,
      state: "outage",
    });
    expect(
      ibkrService({ connected: false, gateway: "starting", stale: true })
    ).toMatchObject({
      reason: "The IBKR gateway is connecting; the bridge retries",
      since: isoBefore(HOUR_MS),
      state: "degraded",
    });
    // The gateway state alone decides a disconnected row, so its start is `since`.
    expect(
      ibkrService({ connected: false, gateway: "disconnected" })
    ).toMatchObject({
      reason: "The IBKR gateway is disconnected; the bridge retries",
      since: isoBefore(HOUR_MS),
      state: "outage",
    });
    expect(
      ibkrService({ connected: false, gateway: "disconnected", since: null })
    ).toMatchObject({
      metrics: expect.arrayContaining([
        { label: "Gateway state since", value: "no time reported" },
      ]),
      reason: "The IBKR gateway is disconnected; the bridge retries",
      since: null,
      state: "outage",
    });
    expect(ibkrService({ connected: false })).toMatchObject({
      state: "outage",
    });
    expect(
      ibkrService({ mode: null, modeError: "not-reported", stale: true })
    ).toMatchObject({
      metrics: [
        { label: "Gateway", value: "live" },
        { label: "Account mode", value: "not stated (not-reported)" },
        { label: "Freshness", value: "Stale" },
        { label: "Gateway state since", value: "2026-11-23 15:00 UTC" },
      ],
      reason:
        "The gateway is live and the last IBKR data is older than 180 s, or the bridge reports no data time",
      since: null,
      state: "degraded",
    });
    expect(
      ibkrService({ mode: null, modeError: "not-configured" })
    ).toMatchObject({
      reason:
        "The gateway is live and the IBKR account mode is not stated (not-configured)",
      since: null,
      state: "degraded",
    });
  });

  it("names a sample that has neither a mode nor a mode error", () => {
    // The contract of the monitor refuses this pair; the evaluator still names it.
    expect(ibkrService({ mode: null, modeError: null })).toMatchObject({
      reason:
        "The gateway is live and the IBKR account mode is not stated (no reason reported)",
      state: "degraded",
    });
  });

  it("is in outage when the monitor did not answer", () => {
    expect(
      serviceOf(
        evaluate({
          ibkrMonitor: failedProbe("IBKR read-only monitor read failed"),
        }),
        "feed-ibkr-monitor"
      )
    ).toMatchObject({ since: null, state: "outage" });
  });
});

describe("evaluateSystemStatus: rows without a probe", () => {
  it("is not probed for a configured portfolio endpoint and not configured without it", () => {
    expect(serviceOf(evaluate(), "feed-portfolio-monitor")).toMatchObject({
      metrics: [{ label: "Server configuration", value: "Present" }],
      reason:
        "VERTEX_PORTFOLIO_URL is configured; this page has no check for the portfolio snapshot endpoint",
      state: "not_probed",
    });
    expect(
      serviceOf(evaluate(NOTHING_TO_PROBE), "feed-portfolio-monitor")
    ).toMatchObject({
      metrics: [{ label: "Server configuration", value: "Absent" }],
      reason: "VERTEX_PORTFOLIO_URL is not configured on this server",
      state: "unconfigured",
    });
  });

  it("is not probed for a capability that is on and not configured for one that is off", () => {
    const result = evaluate({
      capabilities: {
        ai: true,
        analytics: false,
        emailDelivery: true,
        telemetryExport: false,
      },
    });

    expect(serviceOf(result, "capability-email")).toEqual({
      group: "capabilities",
      href: null,
      id: "capability-email",
      metrics: [
        { label: "Switch", value: "On" },
        { label: "Probe", value: "None on this page" },
      ],
      name: "Email delivery",
      nextStep: "Use the capability once to confirm that it works",
      reason:
        "Email delivery is switched on in capabilities.yaml; this page has no check for it",
      since: null,
      state: "not_probed",
      subItems: [],
    });
    expect(serviceOf(result, "capability-analytics")).toMatchObject({
      href: null,
      metrics: [
        { label: "Switch", value: "Off" },
        { label: "Probe", value: "None on this page" },
      ],
      reason: "Product analytics is switched off in capabilities.yaml",
      state: "unconfigured",
    });
    expect(serviceOf(result, "capability-ai").state).toBe("not_probed");
    expect(serviceOf(result, "capability-telemetry").state).toBe(
      "unconfigured"
    );
  });
});

type EntityFacts = Readonly<{
  active: number | null;
  attention: number | null;
  capped: boolean;
  failed: number | null;
  state: string;
  total: number | null;
}>;

const facts = (result: SystemStatusOverviewOutput, id: string): EntityFacts => {
  const { active, attention, capped, failed, state, total } = entityOf(
    result,
    id
  );
  return { active, attention, capped, failed, state, total };
};

describe("evaluateSystemStatus: record types", () => {
  it("counts agent tasks and research papers from the summary", () => {
    const result = evaluate(
      withEntities({
        agentOps: ok({
          failedLast24h: 1,
          latestEventAt: isoBefore(HOUR_MS),
          paperStageCounts: { ingested: 3, queued: 2, verdict: 4 },
          statusCounts: {
            blocked: 2,
            cancelled: 1,
            failed: 6,
            needs_review: 3,
            queued: 4,
            running: 5,
            succeeded: 7,
          },
        }),
      })
    );

    expect(facts(result, "agent-tasks")).toEqual({
      active: 9,
      attention: 5,
      capped: false,
      failed: 1,
      state: "failed",
      total: 28,
    });
    expect(entityOf(result, "agent-tasks")).toMatchObject({
      breakdown: [
        { count: 5, label: "Running", tone: "info" },
        { count: 4, label: "Queued", tone: "neutral" },
        { count: 3, label: "Needs review", tone: "warning" },
        { count: 2, label: "Blocked", tone: "warning" },
        { count: 1, label: "Failed (24h)", tone: "destructive" },
        { count: 7, label: "Succeeded", tone: "success" },
      ],
      group: "operations",
      href: "/agents",
      summary:
        "9 active, 5 needing review or blocked, 1 failed in the last 24 hours",
      updatedAt: isoBefore(HOUR_MS),
    });
    expect(facts(result, "research-papers")).toEqual({
      active: 5,
      attention: 0,
      capped: false,
      failed: 0,
      state: "healthy",
      total: 9,
    });
    expect(entityOf(result, "research-papers")).toMatchObject({
      breakdown: [
        { count: 5, label: "In pipeline", tone: "info" },
        { count: 4, label: "Verdict reached", tone: "success" },
      ],
      summary: "9 papers tracked (5 in pipeline, 4 with verdict)",
      // No paper time is read.
      updatedAt: null,
    });
  });

  it("needs review for blocked agent tasks without a failure, and is empty without records", () => {
    const attention = evaluate(
      withEntities({
        agentOps: ok({
          failedLast24h: 0,
          latestEventAt: null,
          paperStageCounts: { queued: 1 },
          statusCounts: { blocked: 1 },
        }),
      })
    );
    expect(facts(attention, "agent-tasks")).toEqual({
      active: 0,
      attention: 1,
      capped: false,
      failed: 0,
      state: "attention",
      total: 1,
    });
    expect(entityOf(attention, "agent-tasks").updatedAt).toBeNull();
    expect(entityOf(attention, "research-papers").summary).toBe(
      "1 paper tracked (1 in pipeline, 0 with verdict)"
    );

    const empty = evaluate(
      withEntities({
        agentOps: ok({
          failedLast24h: 0,
          latestEventAt: null,
          paperStageCounts: {},
          statusCounts: {},
        }),
      })
    );
    expect(facts(empty, "agent-tasks")).toEqual({
      active: 0,
      attention: 0,
      capped: false,
      failed: 0,
      state: "idle",
      total: 0,
    });
    expect(entityOf(empty, "agent-tasks")).toMatchObject({
      breakdown: [],
      summary: "No agent task is recorded in the workspace ledger",
    });
    expect(facts(empty, "research-papers")).toMatchObject({
      state: "idle",
      total: 0,
    });
    expect(entityOf(empty, "research-papers").summary).toBe(
      "No research paper is stored"
    );
  });

  it("counts strategies by status", () => {
    const at = isoBefore(HOUR_MS);
    const result = evaluate(
      withEntities({
        strategies: list(
          [
            { status: "live_candidate", updatedAt: at },
            { status: "paper", updatedAt: at },
            { status: "paper", updatedAt: isoBefore(60_000) },
            { status: "backtested", updatedAt: at },
            { status: "idea", updatedAt: at },
            { status: "researching", updatedAt: at },
            { status: "retired", updatedAt: at },
          ],
          500
        ),
      })
    );

    expect(facts(result, "strategies")).toEqual({
      active: 3,
      attention: 0,
      capped: false,
      failed: 0,
      state: "healthy",
      total: 7,
    });
    expect(entityOf(result, "strategies")).toMatchObject({
      breakdown: [
        { count: 1, label: "Live candidate", tone: "success" },
        { count: 2, label: "Paper", tone: "info" },
        { count: 1, label: "Backtested", tone: "info" },
        { count: 2, label: "Researching", tone: "neutral" },
        { count: 1, label: "Retired", tone: "neutral" },
      ],
      href: "/library",
      summary: "7 strategies (1 live candidate, 2 paper, 1 backtested)",
      updatedAt: isoBefore(60_000),
    });

    const one = evaluate(
      withEntities({ strategies: list([{ status: "idea", updatedAt: at }]) })
    );
    expect(entityOf(one, "strategies").summary).toBe(
      "1 strategy (0 live candidate, 0 paper, 0 backtested)"
    );
    const empty = evaluate(withEntities({ strategies: list([]) }));
    expect(facts(empty, "strategies")).toEqual({
      active: 0,
      attention: 0,
      capped: false,
      failed: 0,
      state: "idle",
      total: 0,
    });
    expect(entityOf(empty, "strategies")).toMatchObject({
      summary: "No strategy is stored in the library",
      updatedAt: null,
    });
  });

  it("counts a failed backtest run as a failure for 24 hours only", () => {
    const result = evaluate(
      withEntities({
        backtestRuns: list([
          { status: "running", updatedAt: isoBefore(60_000) },
          { status: "queued", updatedAt: isoBefore(120_000) },
          { status: "queued", updatedAt: isoBefore(180_000) },
          { status: "succeeded", updatedAt: isoBefore(HOUR_MS) },
          // Exactly 24 hours old: inside the window.
          { status: "failed", updatedAt: isoBefore(24 * HOUR_MS) },
          // One millisecond older: outside.
          { status: "failed", updatedAt: isoBefore(24 * HOUR_MS + 1) },
          { status: "failed", updatedAt: isoBefore(200 * HOUR_MS) },
        ]),
      })
    );

    expect(facts(result, "backtest-runs")).toEqual({
      active: 3,
      attention: 0,
      capped: false,
      failed: 1,
      state: "failed",
      total: 7,
    });
    expect(entityOf(result, "backtest-runs")).toMatchObject({
      breakdown: [
        { count: 1, label: "Running", tone: "info" },
        { count: 2, label: "Queued", tone: "neutral" },
        { count: 1, label: "Succeeded", tone: "success" },
        { count: 1, label: "Failed (24h)", tone: "destructive" },
        { count: 2, label: "Failed (older)", tone: "neutral" },
      ],
      href: "/backtest-runs",
      summary:
        "7 runs read (3 active, 1 succeeded, 1 failed in the last 24 hours)",
      updatedAt: isoBefore(60_000),
    });

    // Only old failures: the record type is not `failed`.
    const old = evaluate(
      withEntities({
        backtestRuns: list([
          { status: "failed", updatedAt: isoBefore(30 * HOUR_MS) },
        ]),
      })
    );
    expect(facts(old, "backtest-runs")).toEqual({
      active: 0,
      attention: 0,
      capped: false,
      failed: 0,
      state: "healthy",
      total: 1,
    });
    expect(entityOf(old, "backtest-runs").summary).toBe(
      "1 run read (0 active, 0 succeeded, 0 failed in the last 24 hours)"
    );
    const empty = evaluate(withEntities({ backtestRuns: list([]) }));
    expect(facts(empty, "backtest-runs")).toMatchObject({
      state: "idle",
      total: 0,
    });
    expect(entityOf(empty, "backtest-runs").summary).toBe(
      "No backtest run is recorded"
    );
  });

  it("needs review for a deployment request that waits for approval", () => {
    const at = isoBefore(HOUR_MS);
    const result = evaluate(
      withEntities({
        deploymentRequests: list([
          { status: "requested", updatedAt: at },
          { status: "requested", updatedAt: at },
          { status: "approved", updatedAt: at },
          { status: "draft", updatedAt: at },
          { status: "rejected", updatedAt: at },
        ]),
      })
    );

    expect(facts(result, "deployment-requests")).toEqual({
      active: 1,
      attention: 2,
      capped: false,
      failed: 0,
      state: "attention",
      total: 5,
    });
    expect(entityOf(result, "deployment-requests")).toMatchObject({
      breakdown: [
        { count: 2, label: "Awaiting approval", tone: "warning" },
        { count: 1, label: "Approved", tone: "success" },
        { count: 1, label: "Draft", tone: "neutral" },
        { count: 1, label: "Rejected", tone: "destructive" },
      ],
      href: "/deployments?view=requests",
      summary: "2 awaiting owner approval, 1 approved, 1 draft",
    });
    const empty = evaluate(withEntities({ deploymentRequests: list([]) }));
    expect(facts(empty, "deployment-requests")).toMatchObject({
      state: "idle",
      total: 0,
    });
    expect(entityOf(empty, "deployment-requests").summary).toBe(
      "No paper deployment request is filed"
    );
  });

  it("counts a failed autopilot campaign as a failure for 24 hours only", () => {
    const result = evaluate(
      withEntities({
        autopilotCampaigns: list([
          { status: "running", updatedAt: isoBefore(60_000) },
          { status: "completed", updatedAt: isoBefore(HOUR_MS) },
          { status: "stopped", updatedAt: isoBefore(HOUR_MS) },
          { status: "failed", updatedAt: isoBefore(2 * HOUR_MS) },
          { status: "failed", updatedAt: isoBefore(25 * HOUR_MS) },
        ]),
      })
    );

    expect(facts(result, "autopilot-campaigns")).toEqual({
      active: 1,
      attention: 0,
      capped: false,
      failed: 1,
      state: "failed",
      total: 5,
    });
    expect(entityOf(result, "autopilot-campaigns")).toMatchObject({
      breakdown: [
        { count: 1, label: "Running", tone: "info" },
        { count: 1, label: "Completed", tone: "success" },
        { count: 1, label: "Stopped", tone: "neutral" },
        { count: 1, label: "Failed (24h)", tone: "destructive" },
        { count: 1, label: "Failed (older)", tone: "neutral" },
      ],
      summary: "1 running, 1 completed, 1 failed in the last 24 hours",
    });
    const empty = evaluate(withEntities({ autopilotCampaigns: list([]) }));
    expect(facts(empty, "autopilot-campaigns")).toMatchObject({
      state: "idle",
      total: 0,
    });
    expect(entityOf(empty, "autopilot-campaigns").summary).toBe(
      "No autopilot search campaign is stored"
    );
  });

  it("counts optimization runs and their stored trials", () => {
    const result = evaluate(
      withEntities({
        optimizationRuns: list([
          { createdAt: isoBefore(HOUR_MS), storedTrialCount: 25 },
          { createdAt: isoBefore(2 * HOUR_MS), storedTrialCount: 0 },
        ]),
      })
    );

    expect(facts(result, "optimization-runs")).toEqual({
      active: 0,
      attention: 0,
      capped: false,
      failed: 0,
      state: "healthy",
      total: 2,
    });
    expect(entityOf(result, "optimization-runs")).toMatchObject({
      breakdown: [
        { count: 2, label: "Recorded runs", tone: "success" },
        { count: 25, label: "Stored trials", tone: "info" },
      ],
      summary: "2 runs with 25 stored trials",
      updatedAt: isoBefore(HOUR_MS),
    });
    const empty = evaluate(withEntities({ optimizationRuns: list([]) }));
    expect(facts(empty, "optimization-runs")).toMatchObject({
      state: "idle",
      total: 0,
    });
    expect(entityOf(empty, "optimization-runs").summary).toBe(
      "No optimization study is recorded"
    );
  });

  it("counts active price alerts and signal alerts", () => {
    const result = evaluate(
      withEntities({
        priceAlerts: list([
          { updatedAt: isoBefore(60_000) },
          { updatedAt: isoBefore(HOUR_MS) },
        ]),
        signalAlerts: list([
          { fireCount: 2, updatedAt: isoBefore(120_000) },
          { fireCount: 0, updatedAt: isoBefore(HOUR_MS) },
          { fireCount: 5, updatedAt: isoBefore(2 * HOUR_MS) },
        ]),
      })
    );

    expect(facts(result, "price-alerts")).toEqual({
      active: 2,
      attention: 0,
      capped: false,
      failed: 0,
      state: "healthy",
      total: 2,
    });
    expect(entityOf(result, "price-alerts")).toMatchObject({
      breakdown: [{ count: 2, label: "Active rules", tone: "success" }],
      summary: "2 active price alert rules of operators",
      updatedAt: isoBefore(60_000),
    });
    expect(facts(result, "signal-alerts")).toEqual({
      active: 3,
      attention: 0,
      capped: false,
      failed: 0,
      state: "healthy",
      total: 3,
    });
    expect(entityOf(result, "signal-alerts")).toMatchObject({
      breakdown: [
        { count: 3, label: "Active rules", tone: "success" },
        { count: 7, label: "Recorded fires", tone: "info" },
      ],
      summary: "3 active signal alert rules of operators, 7 recorded fires",
      updatedAt: isoBefore(120_000),
    });

    const empty = evaluate(
      withEntities({ priceAlerts: list([]), signalAlerts: list([]) })
    );
    expect(facts(empty, "price-alerts")).toMatchObject({
      state: "idle",
      total: 0,
    });
    expect(entityOf(empty, "price-alerts").summary).toBe(
      "No active price alert rule of an operator is stored"
    );
    expect(entityOf(empty, "signal-alerts").summary).toBe(
      "No active signal alert rule of an operator is stored"
    );
  });

  it("needs review for a proposed go-live draft of the session day", () => {
    const at = isoBefore(HOUR_MS);
    const drafts = (
      rows: readonly Readonly<{ status: string; updatedAt: string }>[]
    ): SystemStatusEntitiesInput["goLiveDrafts"] =>
      ok({ limit: null, rows, tradingDay: "2026-11-24" });
    const result = evaluate(
      withEntities({
        goLiveDrafts: drafts([
          { status: "proposed", updatedAt: at },
          { status: "proposed", updatedAt: at },
          { status: "approved", updatedAt: at },
          { status: "rejected", updatedAt: at },
          { status: "expired", updatedAt: at },
        ]),
      })
    );

    expect(facts(result, "golive-drafts")).toEqual({
      active: 1,
      attention: 2,
      capped: false,
      failed: 0,
      state: "attention",
      total: 5,
    });
    expect(entityOf(result, "golive-drafts")).toMatchObject({
      breakdown: [
        { count: 2, label: "Proposed", tone: "warning" },
        { count: 1, label: "Approved", tone: "success" },
        { count: 1, label: "Rejected", tone: "neutral" },
        { count: 1, label: "Expired", tone: "neutral" },
      ],
      href: "/drafts",
      summary:
        "Session day 2026-11-24: 2 proposed awaiting a decision, 1 approved, 2 closed",
    });
    const empty = evaluate(withEntities({ goLiveDrafts: drafts([]) }));
    expect(facts(empty, "golive-drafts")).toMatchObject({
      state: "idle",
      total: 0,
    });
    expect(entityOf(empty, "golive-drafts").summary).toBe(
      "No go-live order draft for session day 2026-11-24"
    );
  });
});

describe("evaluateSystemStatus: record types that were not read", () => {
  it("is unread with null counts for a failed query, and unconfigured for an unwired repository", () => {
    const result = evaluate(
      withEntities({
        agentOps: failedProbe("Agent operations summary read failed"),
        backtestRuns: unwired("The backtest runs repository is not wired"),
        strategies: failedProbe("Strategies list read failed"),
      })
    );

    const unread = {
      active: null,
      attention: null,
      capped: false,
      failed: null,
      state: "unread",
      total: null,
    };
    expect(facts(result, "agent-tasks")).toEqual(unread);
    expect(facts(result, "research-papers")).toEqual(unread);
    expect(entityOf(result, "agent-tasks")).toMatchObject({
      breakdown: [],
      summary: "Not read: Agent operations summary read failed",
      updatedAt: null,
    });
    expect(facts(result, "strategies")).toEqual(unread);
    expect(entityOf(result, "strategies").summary).toBe(
      "Not read: Strategies list read failed"
    );
    expect(facts(result, "backtest-runs")).toEqual({
      ...unread,
      state: "unconfigured",
    });
    expect(entityOf(result, "backtest-runs").summary).toBe(
      "The backtest runs repository is not wired"
    );

    // Sums cover the record types that were read. One failed agent-ops query is two unread
    // types and no failed record.
    expect(result.overall.entityTotals).toEqual({
      active: 5,
      attention: 0,
      cappedTypes: 0,
      failed: 0,
      totalRecords: 6,
      trackedTypes: 10,
      unreadTypes: 3,
    });
    expect(result.overall.state).toBe("degraded");
    expect(result.overall.headline).toBe(
      "1 service degraded: PostgreSQL & governed stores"
    );
  });

  it("gives a definite text for an overdue source whose stored reason is empty", () => {
    const service = serviceOf(
      evaluate({
        openbbSources: ok({
          monitoredCount: 24,
          overdue: [overdueSource({ reason: "" })],
        }),
      }),
      "openbb-sources"
    );

    expect(service.subItems[0]?.detail).toBe("No detail reported by source");
  });
});

describe("evaluateSystemStatus: capped list reads", () => {
  const rows = (count: number) =>
    Array.from({ length: count }, () => ({
      status: "succeeded",
      updatedAt: isoBefore(HOUR_MS),
    }));

  it("is capped when a list returned as many rows as its limit", () => {
    const result = evaluate(
      withEntities({
        backtestRuns: list(rows(100), 100),
        deploymentRequests: list(rows(99), 100),
        priceAlerts: list(
          Array.from({ length: 3 }, () => ({ updatedAt: isoBefore(HOUR_MS) })),
          3
        ),
        signalAlerts: list(
          Array.from({ length: 2 }, () => ({
            fireCount: 1,
            updatedAt: isoBefore(HOUR_MS),
          })),
          2
        ),
      })
    );

    expect(facts(result, "backtest-runs")).toMatchObject({
      capped: true,
      total: 100,
    });
    expect(entityOf(result, "backtest-runs").summary).toBe(
      "100 runs read (0 active, 100 succeeded, 0 failed in the last 24 hours); latest 100 rows counted; older rows are not counted"
    );
    expect(facts(result, "deployment-requests")).toMatchObject({
      capped: false,
      total: 99,
    });
    // The alert lists are read least recently attempted first, so the text does not say "latest".
    expect(entityOf(result, "price-alerts")).toMatchObject({
      capped: true,
      summary:
        "3 active price alert rules of operators; the 3 least recently attempted rows counted; other rows are not counted",
    });
    expect(entityOf(result, "signal-alerts")).toMatchObject({
      capped: true,
      summary:
        "2 active signal alert rules of operators, 2 recorded fires; the 2 least recently attempted rows counted; other rows are not counted",
    });
    // A read without a limit is never capped.
    expect(facts(result, "golive-drafts").capped).toBe(false);
    expect(result.overall.entityTotals.cappedTypes).toBe(3);
  });
});

describe("evaluateSystemStatus: times", () => {
  it("sends no time at or after year 10000 and none at or before zero", () => {
    const farFuture = "+010000-01-01T00:00:00.000Z";
    const lastValid = "9999-12-31T23:59:59.999Z";
    const result = evaluate({
      ...withEntities({
        agentOps: ok({
          failedLast24h: 0,
          latestEventAt: farFuture,
          paperStageCounts: { queued: 1 },
          statusCounts: { queued: 1 },
        }),
        autopilotCampaigns: list([
          { status: "running", updatedAt: "not a date" },
          { status: "running", updatedAt: "1970-01-01T00:00:00.000Z" },
        ]),
        backtestRuns: list([
          { status: "succeeded", updatedAt: farFuture },
          { status: "succeeded", updatedAt: isoBefore(HOUR_MS) },
        ]),
        strategies: list([{ status: "paper", updatedAt: lastValid }]),
      }),
      enginesStatus: ok({
        engines: [
          engine({ lastExitAt: farFuture, lastRunAt: "1969-12-31T23:59:59Z" }),
        ],
        generatedAt: farFuture,
        stale: false,
      }),
      ibkrMonitor: ibkr({ since: "1970-01-01T00:00:00.000Z" }),
    });

    expect(entityOf(result, "agent-tasks").updatedAt).toBeNull();
    expect(entityOf(result, "autopilot-campaigns").updatedAt).toBeNull();
    // The far-future row is skipped; the newest valid row gives the time.
    expect(entityOf(result, "backtest-runs").updatedAt).toBe(
      isoBefore(HOUR_MS)
    );
    expect(entityOf(result, "strategies").updatedAt).toBe(lastValid);
    const rig = serviceOf(result, "rig-engines");
    expect(rig.since).toBeNull();
    expect(rig.metrics).toContainEqual({
      label: "Snapshot time",
      value: "no time reported",
    });
    expect(rig.subItems[0]?.since).toBeNull();
    expect(serviceOf(result, "feed-ibkr-monitor").since).toBeNull();
  });
});

describe("evaluateSystemStatus: text bounds", () => {
  it("cuts a stored collector text at the bound of its field", () => {
    const long = `QuantData HTTP 500 ${"x".repeat(900)}`;
    const result = evaluate({
      connectivity: connectivity({
        health: healthOf({ flowSamples: [flowFailure("SPY", "gex", long)] }),
      }),
    });

    const feed = serviceOf(result, "feed-quantdata");
    expect(feed.reason).toHaveLength(380);
    expect(feed.subItems[0]?.detail).toHaveLength(280);
  });

  it("keeps at most 120 sub-items", () => {
    const units = Array.from({ length: 130 }, (_, index) =>
      engine({ unit: `unit-${index}.service` })
    );
    const result = evaluate({ enginesStatus: engines(units) });

    expect(serviceOf(result, "rig-engines").subItems).toHaveLength(120);
    expect(serviceOf(result, "rig-engines").metrics[0]).toEqual({
      label: "In order",
      value: "130/130",
    });
  });
});
