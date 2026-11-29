import {
  type AgentApiKeyService,
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
} from "@darkfactory/auth/server";
import {
  type AgentOpsRepository,
  type AgentOpsSummary,
  type AutopilotRepository,
  type BacktestRunsRepository,
  type DeploymentRequestsRepository,
  type FlowRepository,
  type GoLiveDraftsRepository,
  type MarketBarsRepository,
  type MarketDailySeriesRepository,
  type OpenbbFreshnessRepository,
  type OpenbbFreshnessState,
  type OpenbbRepository,
  type OptimizationRunsRepository,
  type PriceAlertRepository,
  type Repositories,
  type SignalAlertRepository,
  STRATEGIES_MAX_LISTED,
  type StrategyLibraryRepository,
} from "@darkfactory/db/server";
import type {
  SemanticEvent,
  SemanticEventPort,
} from "@darkfactory/observability";
import { ORPCError } from "@orpc/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import { CONNECTIVITY_ALERT_MONITOR } from "./connectivity-health.ts";
import v2Fixture from "./contracts/fixtures/deploy-status-v2-stopped-session.json";
import { OPENBB_DAILY_BAR_SYMBOLS, OPENBB_JOBS } from "./contracts/openbb.ts";
import {
  type SystemStatusOverviewOutput,
  SystemStatusOverviewOutputSchema,
} from "./contracts/system-status.ts";
import {
  expectedFreshnessSession,
  OPENBB_ALL_DAILY_SERIES_IDS,
  OPENBB_PRICE_FRESHNESS_MONITOR,
} from "./price-freshness.ts";
import {
  type ApiContext,
  type ApiContextDependencies,
  createApiContext,
} from "./server/context.ts";
import { handleApiRequest } from "./server/handler.ts";
import {
  handleSystemStatusOverview,
  setSystemStatusOptionsForTesting,
} from "./server/system-status.ts";

// Monday 11:00 New York time: the NYSE session is open, so the order session day is this day.
const NOW = new Date("2026-11-23T16:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const NOW_S = Math.floor(NOW.getTime() / 1000);
const HOUR_MS = 3_600_000;
const before = (ms: number): Date => new Date(NOW.getTime() - ms);

// The method names of every fake come from the real repository type, so a wrong name fails the
// type check.
interface StatusRepositories {
  agentOps: Pick<AgentOpsRepository, "summary">;
  autopilot: Pick<AutopilotRepository, "listCampaigns">;
  backtestRuns: Pick<BacktestRunsRepository, "list">;
  deploymentRequests: Pick<DeploymentRequestsRepository, "list">;
  flow: Pick<
    FlowRepository,
    "latestSamples" | "marketPremiumLedger" | "recentSamples"
  >;
  goLiveDrafts: Pick<GoLiveDraftsRepository, "listDrafts">;
  marketBars: Pick<MarketBarsRepository, "latestBars">;
  marketDailySeries: Pick<MarketDailySeriesRepository, "latestPoints">;
  openbb: Pick<
    OpenbbRepository,
    "form4IndexDays" | "lastRunsFor" | "latestRuns" | "tableStats"
  >;
  openbbFreshness: Pick<OpenbbFreshnessRepository, "getFreshnessState">;
  optimizationRuns: Pick<OptimizationRunsRepository, "list">;
  priceAlerts: Pick<PriceAlertRepository, "listActive">;
  signalAlerts: Pick<SignalAlertRepository, "listActive">;
  strategyLibrary: Pick<StrategyLibraryRepository, "list">;
}

const asRepositories = (fakes: Partial<StatusRepositories>): Repositories =>
  fakes as unknown as Repositories;

type RowOf<Method extends (...args: never[]) => Promise<readonly unknown[]>> =
  Awaited<ReturnType<Method>>[number];

// A fake row holds only the fields that the status probes read. The field names and the value
// types come from the real row type, so a value that the real code cannot produce (a draft state
// "pending") fails the type check. The cast adds no field.
const rowsOf =
  <Row>() =>
  <Key extends keyof Row>(rows: readonly Pick<Row, Key>[]): Row[] =>
    rows as unknown as Row[];

const strategyRows = rowsOf<RowOf<StrategyLibraryRepository["list"]>>();
const backtestRows = rowsOf<RowOf<BacktestRunsRepository["list"]>>();
const requestRows = rowsOf<RowOf<DeploymentRequestsRepository["list"]>>();
const campaignRows = rowsOf<RowOf<AutopilotRepository["listCampaigns"]>>();
const optimizationRows = rowsOf<RowOf<OptimizationRunsRepository["list"]>>();
const priceAlertRows = rowsOf<RowOf<PriceAlertRepository["listActive"]>>();
const signalAlertRows = rowsOf<RowOf<SignalAlertRepository["listActive"]>>();
const draftRows = rowsOf<RowOf<GoLiveDraftsRepository["listDrafts"]>>();
const flowSampleRows = rowsOf<RowOf<FlowRepository["recentSamples"]>>();
const openbbRunRows = rowsOf<RowOf<OpenbbRepository["latestRuns"]>>();
const jobRunRows = rowsOf<RowOf<OpenbbRepository["lastRunsFor"]>>();
const form4Rows = rowsOf<RowOf<OpenbbRepository["form4IndexDays"]>>();
const premiumRows = rowsOf<RowOf<FlowRepository["marketPremiumLedger"]>>();
const eventRows = rowsOf<AgentOpsSummary["latestEvents"][number]>();

const okRun = (job: string) =>
  openbbRunRows([
    {
      error: null,
      finishedAt: before(HOUR_MS),
      job,
      startedAt: before(HOUR_MS + 60_000),
      status: "ok",
    },
  ]);

const freshnessState = (
  monitor: string,
  pendingDelivery: OpenbbFreshnessState["pendingDelivery"],
  activeKeys: string[]
): OpenbbFreshnessState => ({
  activeKeys,
  lastTransitionAt: null,
  monitor,
  pendingDelivery,
  pendingEventId: pendingDelivery === null ? null : "event-1",
  pendingKeys: [],
  pendingKind: pendingDelivery === null ? null : "alert",
  updatedAt: NOW,
});

const EXPECTED_SESSION = expectedFreshnessSession(NOW);
const BAR_SYMBOLS: readonly string[] = OPENBB_DAILY_BAR_SYMBOLS;

// Every repository answers and every record is in order.
const healthyRepositories = (): StatusRepositories => ({
  agentOps: {
    summary: vi.fn<AgentOpsRepository["summary"]>(async () => ({
      failedLast24h: 0,
      latestEvents: eventRows([{ at: before(2 * HOUR_MS) }]),
      paperStageCounts: {
        backtested: 0,
        forward_tested: 0,
        implemented: 0,
        ingested: 0,
        queued: 1,
        spec_extracted: 0,
        verdict: 2,
      },
      statusCounts: {
        blocked: 0,
        cancelled: 1,
        failed: 0,
        needs_review: 0,
        queued: 1,
        running: 1,
        succeeded: 5,
      },
    })),
  },
  autopilot: {
    listCampaigns: vi.fn<AutopilotRepository["listCampaigns"]>(async () =>
      campaignRows([
        { status: "running", updatedAt: before(HOUR_MS) },
        { status: "completed", updatedAt: before(30 * HOUR_MS) },
        // Failed more than 24 hours ago: in the total, not a failure of the window.
        { status: "failed", updatedAt: before(25 * HOUR_MS) },
      ])
    ),
  },
  backtestRuns: {
    list: vi.fn<BacktestRunsRepository["list"]>(async () =>
      backtestRows([
        {
          createdAt: before(3 * HOUR_MS),
          finishedAt: before(2 * HOUR_MS),
          startedAt: before(3 * HOUR_MS),
          status: "succeeded",
        },
        {
          createdAt: before(HOUR_MS),
          finishedAt: null,
          startedAt: before(HOUR_MS / 2),
          status: "running",
        },
        {
          createdAt: before(HOUR_MS / 4),
          finishedAt: null,
          startedAt: null,
          status: "queued",
        },
        {
          createdAt: before(50 * HOUR_MS),
          finishedAt: before(49 * HOUR_MS),
          startedAt: before(50 * HOUR_MS),
          status: "failed",
        },
      ])
    ),
  },
  deploymentRequests: {
    list: vi.fn<DeploymentRequestsRepository["list"]>(async () =>
      requestRows([
        { status: "approved", updatedAt: before(5 * HOUR_MS) },
        { status: "draft", updatedAt: before(6 * HOUR_MS) },
      ])
    ),
  },
  flow: {
    latestSamples: vi.fn<FlowRepository["latestSamples"]>(async () => ({
      latest: [],
      latestOk: [],
    })),
    marketPremiumLedger: vi.fn<FlowRepository["marketPremiumLedger"]>(
      async () =>
        premiumRows([
          {
            capturedAt: before(600_000),
            lastAttemptAt: before(600_000),
            lastMessage: "",
            sessionDate: "2026-11-23",
            status: "partial",
          },
        ])
    ),
    recentSamples: vi.fn<FlowRepository["recentSamples"]>(async () =>
      flowSampleRows([
        {
          at: before(60_000),
          message: null,
          source: "gex",
          status: "ok",
          symbol: "SPY",
        },
        {
          at: before(60_000),
          message: null,
          source: "ticks",
          status: "ok",
          symbol: "ES",
        },
      ])
    ),
  },
  goLiveDrafts: {
    listDrafts: vi.fn<GoLiveDraftsRepository["listDrafts"]>(async () =>
      draftRows([
        {
          createdAt: before(3 * HOUR_MS),
          decidedAt: before(2 * HOUR_MS),
          state: "approved",
        },
        {
          createdAt: before(4 * HOUR_MS),
          decidedAt: before(3 * HOUR_MS),
          state: "rejected",
        },
      ])
    ),
  },
  marketBars: {
    latestBars: vi.fn<MarketBarsRepository["latestBars"]>(async () =>
      BAR_SYMBOLS.map((symbol) => ({
        close: 100,
        lastT: Date.parse(`${EXPECTED_SESSION}T00:00:00.000Z`),
        symbol,
      }))
    ),
  },
  marketDailySeries: {
    latestPoints: vi.fn<MarketDailySeriesRepository["latestPoints"]>(async () =>
      OPENBB_ALL_DAILY_SERIES_IDS.map((id) => ({
        adjClose: null,
        close: 100,
        id,
        lastDate: EXPECTED_SESSION,
      }))
    ),
  },
  openbb: {
    form4IndexDays: vi.fn<OpenbbRepository["form4IndexDays"]>(async () =>
      form4Rows([
        {
          complete: true,
          entriesDone: 10,
          entriesListed: 10,
          indexDay: "2026-11-20",
        },
      ])
    ),
    lastRunsFor: vi.fn<OpenbbRepository["lastRunsFor"]>(async () =>
      jobRunRows(
        OPENBB_JOBS.map((job) => {
          const [run] = okRun(job);
          return { job, latest: run ?? null, latestUsable: run ?? null };
        })
      )
    ),
    latestRuns: vi.fn<OpenbbRepository["latestRuns"]>(async () =>
      okRun("daily-prices")
    ),
    tableStats: vi.fn<OpenbbRepository["tableStats"]>(async () => [
      {
        newestDate: "2026-11-20",
        rows: 100,
        table: "openbb_short_volume_daily",
      },
    ]),
  },
  openbbFreshness: {
    getFreshnessState: vi.fn<OpenbbFreshnessRepository["getFreshnessState"]>(
      async () => null
    ),
  },
  optimizationRuns: {
    list: vi.fn<OptimizationRunsRepository["list"]>(async () =>
      optimizationRows([
        { createdAt: before(7 * HOUR_MS), storedTrialCount: 25 },
      ])
    ),
  },
  priceAlerts: {
    listActive: vi.fn<PriceAlertRepository["listActive"]>(async () =>
      priceAlertRows([
        {
          createdAt: before(9 * HOUR_MS),
          state: { lastCheckedAt: before(60_000), status: "active" },
        },
        {
          createdAt: before(8 * HOUR_MS),
          state: { lastCheckedAt: null, status: "active" },
        },
      ])
    ),
  },
  signalAlerts: {
    listActive: vi.fn<SignalAlertRepository["listActive"]>(async () =>
      signalAlertRows([
        {
          createdAt: before(9 * HOUR_MS),
          fireCount: 2,
          lastCheckedAt: before(60_000),
          lastFiredAt: before(5 * HOUR_MS),
        },
        {
          createdAt: before(8 * HOUR_MS),
          fireCount: 0,
          lastCheckedAt: before(120_000),
          lastFiredAt: null,
        },
        {
          createdAt: before(7 * HOUR_MS),
          fireCount: 0,
          lastCheckedAt: null,
          lastFiredAt: null,
        },
      ])
    ),
  },
  strategyLibrary: {
    list: vi.fn<StrategyLibraryRepository["list"]>(async () =>
      strategyRows([
        { status: "paper", updatedAt: before(10 * HOUR_MS) },
        { status: "backtested", updatedAt: before(11 * HOUR_MS) },
      ])
    ),
  },
});

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });

const container = (overrides: Record<string, unknown> = {}) => ({
  exitCode: 0,
  finishedAt: null,
  health: "healthy",
  image: "vertex/exec:1",
  log: { errorLines: 0, lastLineAt: NOW_ISO, lines: 10, warnLines: 0 },
  oomKilled: false,
  present: true,
  restartCount: 0,
  running: true,
  service: "exec-node",
  startedAt: before(48 * HOUR_MS).toISOString(),
  status: "running",
  ...overrides,
});

const deployPayload = (services: unknown[] = [container()]) => ({
  generatedAt: before(20_000).toISOString(),
  host: "quantvps-prod",
  readOnly: true,
  schema: "vertex-deploy-status-v1",
  services,
});

const enginesPayload = () => ({
  engines: [
    {
      exitStatus: 0,
      lastExitAt: NOW_S - 60,
      lastRunAt: NOW_S - 90,
      nextRunAt: NOW_S + 300,
      result: "success",
      serviceState: "inactive",
      timerActive: true,
      unit: "vertex-openbb.timer",
    },
  ],
  generatedAt: NOW_S - 10,
  schema: "vertex-engine-status-v1",
});

// Shape of ibkr-monitor GET /api/snapshot with balances, a position and PnL that are not zero.
const ibkrPayload = (
  overrides: Readonly<{
    account?: Record<string, unknown>;
    status?: Record<string, unknown>;
  }> = {}
) => ({
  account: {
    configuredMode: "paper",
    mode: "paper",
    modeConfirmedAt: NOW.getTime() - 2000,
    modeError: null,
    modeSource: "confirmed",
    reportedMode: "paper",
    ...overrides.account,
  },
  accountCount: 1,
  completed: [],
  errors: [],
  executions: [],
  options: { names: [], rows: [], today: "2026-11-23", totals: {} },
  orders: [],
  ordersAsOf: NOW.getTime() - 5000,
  pnl: { daily: 4321.5, realized: 765.25, unrealized: 9087.75 },
  positions: [
    {
      avgPrice: 51.75,
      costBasis: 6210,
      currency: "USD",
      dailyPnl: 33.25,
      desc: "ZZQX",
      expiry: "",
      id: "771001",
      last: 57.25,
      marketValue: 6870,
      multiplier: 1,
      position: 120,
      realized: 0,
      right: "",
      secType: "STK",
      strike: 0,
      symbol: "ZZQX",
      unrealized: 660,
      unrealizedPct: 10.6,
      weightPct: 6.9,
    },
  ],
  status: {
    ageS: 2,
    bridge: "live",
    dataAsOf: NOW.getTime() - 2000,
    lastError: "",
    serverTime: NOW.getTime(),
    since: NOW.getTime() - HOUR_MS,
    stale: false,
    ...overrides.status,
  },
  summary: {
    AvailableFunds: 413_579.5,
    BuyingPower: 1_513_579.25,
    NetLiquidation: 987_654.25,
    TotalCashValue: 213_579.75,
  },
});

const OPERATOR = {
  email: "operator@vertex.test",
  id: "op-1",
  name: "Operator",
  role: "admin" as const,
};
const VIEWER = {
  email: "viewer@vertex.test",
  id: "viewer-1",
  name: "Agent Viewer",
  role: "member" as const,
};
const MEMBER = {
  email: "member@vertex.test",
  id: "member-1",
  name: "Member",
  role: "member" as const,
};

const makeSession = (user: typeof OPERATOR | typeof VIEWER) => ({
  principal: { role: user.role, status: "active" as const, userId: user.id },
  session: {
    createdAt: NOW,
    expiresAt: NOW,
    id: `sess-${user.id}`,
    ipAddress: null,
    updatedAt: NOW,
    userAgent: null,
    userId: user.id,
  },
  user: {
    createdAt: NOW,
    email: user.email,
    emailVerified: true,
    id: user.id,
    image: null,
    name: user.name,
    role: user.role,
    status: "active" as const,
    updatedAt: NOW,
  },
});

const contextDependencies = (
  overrides: Partial<ApiContextDependencies> = {}
): ApiContextDependencies => ({
  agentViewerEmails: [VIEWER.email],
  capabilities: {
    ai: true,
    analytics: false,
    emailDelivery: true,
    telemetryExport: false,
  },
  operatorEmails: [OPERATOR.email],
  repositories: asRepositories({}),
  requestId: "request-status-1",
  requireRole: vi.fn(async () => makeSession(OPERATOR)),
  requireSession: vi.fn(async () => makeSession(OPERATOR)),
  ...overrides,
});

const baseContext = (
  overrides: Partial<ApiContextDependencies> = {}
): ApiContext =>
  createApiContext(
    new Request("https://vertex.test/api/orpc/systemStatus/overview"),
    contextDependencies(overrides)
  );

// Every upstream setting of the server is present.
const WIRED = {
  deployStatus: {
    token: "a".repeat(40),
    url: "https://quantvps.example.test/status.json",
  },
  engineStatus: "http://127.0.0.1:3462",
  ibkrMonitor: "http://127.0.0.1:3461",
  marketHistory: {
    token: "b".repeat(40),
    url: "https://history.example.test",
  },
  portfolioMonitor: {
    token: "c".repeat(40),
    url: "https://portfolio.example.test",
  },
  priceAlertsNtfy: {
    origin: "https://ntfy.example.test",
    token: "ntfy-token",
    topic: "vertex-alerts",
  },
  quantData: {
    apiKey: "qd-key",
    baseUrl: "https://quantdata.example.test",
  },
} satisfies Partial<ApiContextDependencies>;

const healthyOptions = () => ({
  clock: () => NOW,
  deployStatus: { fetch: vi.fn(async () => jsonResponse(deployPayload())) },
  enginesStatus: { fetch: vi.fn(async () => jsonResponse(enginesPayload())) },
  ibkrMonitor: { fetch: vi.fn(async () => jsonResponse(ibkrPayload())) },
});

const serviceStates = (
  result: SystemStatusOverviewOutput
): Record<string, string> =>
  Object.fromEntries(
    result.services.map((service) => [service.id, service.state])
  );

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

const entityFacts = (result: SystemStatusOverviewOutput, id: string) => {
  const { active, attention, capped, failed, state, total } = entityOf(
    result,
    id
  );
  return { active, attention, capped, failed, state, total };
};

// The sink of the probe-failed events with the `waitUntil` of the request. The handler starts an
// emit and does not await it, so a test awaits `settled()` before it reads the events.
const semanticEventSink = () => {
  const events: SemanticEvent[] = [];
  const tasks: Promise<unknown>[] = [];
  const port: SemanticEventPort = {
    emit: vi.fn(async (event: SemanticEvent) => {
      events.push(event);
      return {
        analytics: "skipped" as const,
        span: "skipped" as const,
        structuredEvent: "emitted" as const,
      };
    }),
  };
  return {
    events,
    port,
    settled: () => Promise.all(tasks),
    tasks,
    waitUntil: (task: Promise<unknown>): void => {
      tasks.push(task);
    },
  };
};

afterEach(() => {
  setSystemStatusOptionsForTesting({});
  vi.useRealTimers();
});

describe("systemStatus.overview: all wired and healthy", () => {
  it("reports operational overall and the state of every service", async () => {
    const repositories = healthyRepositories();
    const sink = semanticEventSink();
    const result = await handleSystemStatusOverview(
      baseContext({
        ...WIRED,
        repositories: asRepositories(repositories),
        semanticEvents: sink.port,
      }),
      healthyOptions()
    );

    expect(SystemStatusOverviewOutputSchema.parse(result)).toEqual(result);
    expect(serviceStates(result)).toEqual({
      "alert-delivery": "not_probed",
      "capability-ai": "not_probed",
      "capability-analytics": "unconfigured",
      "capability-email": "not_probed",
      "capability-telemetry": "unconfigured",
      "feed-ibkr-history": "operational",
      "feed-ibkr-monitor": "operational",
      "feed-openbb": "operational",
      "feed-portfolio-monitor": "not_probed",
      "feed-quantdata": "operational",
      "openbb-sources": "operational",
      "postgres-storage": "operational",
      "price-freshness": "operational",
      "quantvps-stack": "operational",
      "rig-engines": "operational",
    });
    expect(result.overall.state).toBe("operational");
    expect(result.overall.headline).toBe(
      "All 9 probed services operational; 4 not probed"
    );
    expect(result.overall.counts).toEqual({
      degraded: 0,
      idle: 0,
      notProbed: 4,
      operational: 9,
      outage: 0,
      total: 15,
      unconfigured: 2,
    });
    expect(result.checkedAt).toBe(NOW_ISO);
    // No probe failed, so no failure event is emitted.
    expect(sink.events).toEqual([]);

    // The price freshness success path: every tracked series was read at the expected session.
    expect(serviceOf(result, "price-freshness").metrics).toEqual([
      { label: "Expected session", value: EXPECTED_SESSION },
      {
        label: "Tracked series",
        value: String(
          OPENBB_ALL_DAILY_SERIES_IDS.length + OPENBB_DAILY_BAR_SYMBOLS.length
        ),
      },
      { label: "Stale", value: "0" },
    ]);
    expect(repositories.marketBars.latestBars).toHaveBeenCalledWith("1d");
    expect(repositories.openbbFreshness.getFreshnessState).toHaveBeenCalledWith(
      OPENBB_PRICE_FRESHNESS_MONITOR
    );
    expect(repositories.openbbFreshness.getFreshnessState).toHaveBeenCalledWith(
      CONNECTIVITY_ALERT_MONITOR
    );
    // Each flow feed counts the records of its own provider: one gex row, one ticks row.
    expect(serviceOf(result, "feed-quantdata").metrics).toEqual([
      { label: "Server configuration", value: "Present" },
      { label: "Records read", value: "1" },
      { label: "Newest record", value: "2026-11-23 15:59 UTC" },
      { label: "Recorded issues", value: "0" },
    ]);
    expect(serviceOf(result, "feed-ibkr-history").metrics).toContainEqual({
      label: "Records read",
      value: "1",
    });
    expect(serviceOf(result, "feed-openbb").metrics).toContainEqual({
      label: "Newest record",
      value: "2026-11-23 15:00 UTC",
    });
    // A snapshot time is a metric. A start that the source reports is `since` only when it is
    // the start of the shown state; else it is text or a metric.
    expect(serviceOf(result, "quantvps-stack")).toMatchObject({ since: null });
    expect(serviceOf(result, "quantvps-stack").metrics).toContainEqual({
      label: "Snapshot time",
      value: "2026-11-23 15:59 UTC",
    });
    expect(serviceOf(result, "rig-engines")).toMatchObject({ since: null });
    const containerStart = before(48 * HOUR_MS).toISOString();
    expect(serviceOf(result, "quantvps-stack").subItems[0]).toMatchObject({
      detail: expect.stringContaining(
        `Running since ${containerStart.slice(0, 10)} ${containerStart.slice(11, 16)} UTC`
      ),
      since: null,
    });
    const gatewayStart = before(HOUR_MS).toISOString();
    expect(serviceOf(result, "feed-ibkr-monitor")).toMatchObject({
      metrics: expect.arrayContaining([
        {
          label: "Gateway state since",
          value: `${gatewayStart.slice(0, 10)} ${gatewayStart.slice(11, 16)} UTC`,
        },
      ]),
      since: null,
    });
    // The execution host label of the deployment document is not sent.
    expect(JSON.stringify(result)).not.toContain("quantvps-prod");
  });

  it("reports the counts of every record type from the rows that were read", async () => {
    const repositories = healthyRepositories();
    const result = await handleSystemStatusOverview(
      baseContext({ ...WIRED, repositories: asRepositories(repositories) }),
      healthyOptions()
    );

    expect(result.entities.map((entity) => entity.id)).toEqual([
      "agent-tasks",
      "research-papers",
      "strategies",
      "backtest-runs",
      "deployment-requests",
      "autopilot-campaigns",
      "optimization-runs",
      "price-alerts",
      "signal-alerts",
      "golive-drafts",
    ]);
    const healthy = { capped: false, failed: 0, state: "healthy" };
    expect(entityFacts(result, "agent-tasks")).toEqual({
      ...healthy,
      active: 2,
      attention: 0,
      total: 8,
    });
    expect(entityFacts(result, "research-papers")).toEqual({
      ...healthy,
      active: 1,
      attention: 0,
      total: 3,
    });
    expect(entityFacts(result, "strategies")).toEqual({
      ...healthy,
      active: 1,
      attention: 0,
      total: 2,
    });
    // The failed run is 49 hours old: outside the 24 hour window, so it is not a failure.
    expect(entityFacts(result, "backtest-runs")).toEqual({
      ...healthy,
      active: 2,
      attention: 0,
      total: 4,
    });
    expect(entityFacts(result, "deployment-requests")).toEqual({
      ...healthy,
      active: 1,
      attention: 0,
      total: 2,
    });
    expect(entityFacts(result, "autopilot-campaigns")).toEqual({
      ...healthy,
      active: 1,
      attention: 0,
      total: 3,
    });
    expect(entityFacts(result, "optimization-runs")).toEqual({
      ...healthy,
      active: 0,
      attention: 0,
      total: 1,
    });
    expect(entityFacts(result, "price-alerts")).toEqual({
      ...healthy,
      active: 2,
      attention: 0,
      total: 2,
    });
    expect(entityFacts(result, "signal-alerts")).toEqual({
      ...healthy,
      active: 3,
      attention: 0,
      total: 3,
    });
    expect(entityFacts(result, "golive-drafts")).toEqual({
      ...healthy,
      active: 1,
      attention: 0,
      total: 2,
    });
    expect(result.overall.entityTotals).toEqual({
      active: 14,
      attention: 0,
      cappedTypes: 0,
      failed: 0,
      totalRecords: 30,
      trackedTypes: 10,
      unreadTypes: 0,
    });

    // Times come from the rows: the newest row time of each list.
    expect(entityOf(result, "agent-tasks").updatedAt).toBe(
      before(2 * HOUR_MS).toISOString()
    );
    expect(entityOf(result, "research-papers").updatedAt).toBeNull();
    expect(entityOf(result, "backtest-runs").updatedAt).toBe(
      before(HOUR_MS / 4).toISOString()
    );
    expect(entityOf(result, "price-alerts").updatedAt).toBe(
      before(60_000).toISOString()
    );
    expect(entityOf(result, "signal-alerts").updatedAt).toBe(
      before(120_000).toISOString()
    );
    expect(entityOf(result, "golive-drafts").updatedAt).toBe(
      before(2 * HOUR_MS).toISOString()
    );

    // The list reads use the limit that the evaluator gets, and the operator list.
    expect(repositories.backtestRuns.list).toHaveBeenCalledWith({ limit: 100 });
    expect(repositories.deploymentRequests.list).toHaveBeenCalledWith({
      limit: 100,
    });
    expect(repositories.autopilot.listCampaigns).toHaveBeenCalledWith(100);
    expect(repositories.optimizationRuns.list).toHaveBeenCalledWith({
      limit: 100,
    });
    expect(repositories.priceAlerts.listActive).toHaveBeenCalledWith(100, [
      OPERATOR.email,
    ]);
    expect(repositories.signalAlerts.listActive).toHaveBeenCalledWith(100, [
      OPERATOR.email,
    ]);
    expect(repositories.strategyLibrary.list).toHaveBeenCalledWith();
    expect(repositories.goLiveDrafts.listDrafts).toHaveBeenCalledWith({
      tradingDay: "2026-11-23",
    });
  });
});

describe("systemStatus.overview: capped list reads", () => {
  it("marks a list that returned as many rows as its limit", async () => {
    // The strategy list has no limit argument here: the repository cuts it at this number.
    expect(STRATEGIES_MAX_LISTED).toBe(500);
    const repositories = healthyRepositories();
    vi.mocked(repositories.strategyLibrary.list).mockResolvedValue(
      strategyRows(
        Array.from({ length: STRATEGIES_MAX_LISTED }, () => ({
          status: "idea" as const,
          updatedAt: before(HOUR_MS),
        }))
      )
    );
    vi.mocked(repositories.backtestRuns.list).mockResolvedValue(
      backtestRows(
        Array.from({ length: 100 }, () => ({
          createdAt: before(HOUR_MS),
          finishedAt: before(HOUR_MS / 2),
          startedAt: before(HOUR_MS),
          status: "succeeded" as const,
        }))
      )
    );
    vi.mocked(repositories.optimizationRuns.list).mockResolvedValue(
      optimizationRows(
        Array.from({ length: 99 }, () => ({
          createdAt: before(HOUR_MS),
          storedTrialCount: 1,
        }))
      )
    );

    const result = await handleSystemStatusOverview(
      baseContext({ repositories: asRepositories(repositories) }),
      { clock: () => NOW }
    );

    expect(entityFacts(result, "strategies")).toEqual({
      active: 0,
      attention: 0,
      capped: true,
      failed: 0,
      state: "healthy",
      total: 500,
    });
    expect(entityOf(result, "strategies").summary).toBe(
      "500 strategies (0 live candidate, 0 paper, 0 backtested); latest 500 rows counted; older rows are not counted"
    );
    expect(entityFacts(result, "backtest-runs")).toMatchObject({
      capped: true,
      total: 100,
    });
    expect(entityOf(result, "backtest-runs").summary).toContain(
      "latest 100 rows counted; older rows are not counted"
    );
    // One row below the limit is not capped.
    expect(entityFacts(result, "optimization-runs")).toMatchObject({
      capped: false,
      total: 99,
    });
    expect(result.overall.entityTotals.cappedTypes).toBe(2);
  });
});

describe("systemStatus.overview: alert delivery", () => {
  const alertDelivery = async (
    states: Readonly<Record<string, OpenbbFreshnessState | null>>
  ) => {
    const repositories = healthyRepositories();
    vi.mocked(
      repositories.openbbFreshness.getFreshnessState
    ).mockImplementation(async (monitor) => states[monitor] ?? null);
    const result = await handleSystemStatusOverview(
      baseContext({ ...WIRED, repositories: asRepositories(repositories) }),
      healthyOptions()
    );
    return serviceOf(result, "alert-delivery");
  };

  it("is degraded when the price freshness monitor records a failed delivery", async () => {
    const service = await alertDelivery({
      [OPENBB_PRICE_FRESHNESS_MONITOR]: freshnessState(
        OPENBB_PRICE_FRESHNESS_MONITOR,
        "failed",
        ["daily_bars:SPY"]
      ),
    });

    expect(service.state).toBe("degraded");
    expect(service.subItems.map((item) => [item.id, item.state])).toEqual([
      ["outbox-feed-connectivity", "not_probed"],
      ["outbox-price-freshness", "degraded"],
    ]);
  });

  it("is degraded when the connectivity monitor records a failed delivery", async () => {
    const service = await alertDelivery({
      [CONNECTIVITY_ALERT_MONITOR]: freshnessState(
        CONNECTIVITY_ALERT_MONITOR,
        "failed",
        []
      ),
    });

    expect(service.state).toBe("degraded");
    expect(service.subItems.map((item) => [item.id, item.state])).toEqual([
      ["outbox-feed-connectivity", "degraded"],
      ["outbox-price-freshness", "not_probed"],
    ]);
  });

  it("stays not probed with open alert keys and no failed delivery: no sub-item reports a problem", async () => {
    const service = await alertDelivery({
      [CONNECTIVITY_ALERT_MONITOR]: freshnessState(
        CONNECTIVITY_ALERT_MONITOR,
        null,
        ["flow:SPY:gex:auth_failed", "openbb:macro:feed_error"]
      ),
      [OPENBB_PRICE_FRESHNESS_MONITOR]: freshnessState(
        OPENBB_PRICE_FRESHNESS_MONITOR,
        "pending",
        ["daily_bars:SPY"]
      ),
    });

    expect(service.state).toBe("not_probed");
    expect(service.metrics).toContainEqual({
      label: "Open alert keys",
      value: "3",
    });
    expect(service.subItems.map((item) => item.state)).toEqual([
      "not_probed",
      "not_probed",
    ]);
  });
});

describe("systemStatus.overview: records that wait", () => {
  it("needs review for a proposed draft and sends no time for an empty event ledger", async () => {
    const repositories = healthyRepositories();
    vi.mocked(repositories.goLiveDrafts.listDrafts).mockResolvedValue(
      draftRows([
        {
          createdAt: before(3 * HOUR_MS),
          decidedAt: null,
          state: "proposed",
        },
        {
          createdAt: before(5 * HOUR_MS),
          decidedAt: before(4 * HOUR_MS),
          state: "expired",
        },
      ])
    );
    vi.mocked(repositories.agentOps.summary).mockResolvedValue({
      failedLast24h: 0,
      latestEvents: [],
      paperStageCounts: {
        backtested: 0,
        forward_tested: 0,
        implemented: 0,
        ingested: 0,
        queued: 0,
        spec_extracted: 0,
        verdict: 0,
      },
      statusCounts: {
        blocked: 0,
        cancelled: 0,
        failed: 0,
        needs_review: 0,
        queued: 0,
        running: 0,
        succeeded: 0,
      },
    });

    const result = await handleSystemStatusOverview(
      baseContext({ repositories: asRepositories(repositories) }),
      { clock: () => NOW }
    );

    expect(entityFacts(result, "golive-drafts")).toEqual({
      active: 0,
      attention: 1,
      capped: false,
      failed: 0,
      state: "attention",
      total: 2,
    });
    // An undecided draft reports the time it was created.
    expect(entityOf(result, "golive-drafts").updatedAt).toBe(
      before(3 * HOUR_MS).toISOString()
    );
    expect(entityFacts(result, "agent-tasks")).toEqual({
      active: 0,
      attention: 0,
      capped: false,
      failed: 0,
      state: "idle",
      total: 0,
    });
    expect(entityOf(result, "agent-tasks").updatedAt).toBeNull();
  });
});

describe("systemStatus.overview: nothing wired", () => {
  it("reports unconfigured for every unwired service and null counts for every record type", async () => {
    const result = await handleSystemStatusOverview(baseContext());

    expect(SystemStatusOverviewOutputSchema.parse(result)).toEqual(result);
    expect(serviceStates(result)).toEqual({
      "alert-delivery": "unconfigured",
      "capability-ai": "not_probed",
      "capability-analytics": "unconfigured",
      "capability-email": "not_probed",
      "capability-telemetry": "unconfigured",
      "feed-ibkr-history": "unconfigured",
      "feed-ibkr-monitor": "unconfigured",
      "feed-openbb": "unconfigured",
      "feed-portfolio-monitor": "unconfigured",
      "feed-quantdata": "unconfigured",
      "openbb-sources": "unconfigured",
      "postgres-storage": "unconfigured",
      "price-freshness": "unconfigured",
      "quantvps-stack": "unconfigured",
      "rig-engines": "unconfigured",
    });
    // No service is confirmed operational, so the overall state is not operational.
    expect(result.overall.state).toBe("degraded");
    expect(result.overall.headline).toBe(
      "No service is confirmed operational: 2 not probed, 13 not configured"
    );
    for (const entity of result.entities) {
      expect(entity).toMatchObject({
        active: null,
        attention: null,
        capped: false,
        failed: null,
        state: "unconfigured",
        total: null,
      });
    }
    expect(result.overall.entityTotals).toEqual({
      active: 0,
      attention: 0,
      cappedTypes: 0,
      failed: 0,
      totalRecords: 0,
      trackedTypes: 10,
      unreadTypes: 0,
    });
    expect(serviceOf(result, "feed-openbb").reason).toBe(
      "The OpenBB repository is not wired on this server; no collector record of this feed was read"
    );
  });

  it("reports a flow feed with no record of its own as idle while the other flow feed is operational", async () => {
    const repositories = healthyRepositories();
    // Only QuantData rows are stored; the history collector recorded nothing.
    vi.mocked(repositories.flow.recentSamples).mockResolvedValue(
      flowSampleRows([
        {
          at: before(60_000),
          message: null,
          source: "gex",
          status: "ok",
          symbol: "SPY",
        },
        {
          at: before(3 * HOUR_MS),
          message: null,
          source: "gex",
          status: "ok",
          symbol: "QQQ",
        },
        {
          at: before(2 * HOUR_MS),
          message: null,
          source: "options",
          status: "ok",
          symbol: "SPY",
        },
      ])
    );
    const result = await handleSystemStatusOverview(
      baseContext({
        marketHistory: WIRED.marketHistory,
        quantData: WIRED.quantData,
        repositories: asRepositories({ flow: repositories.flow }),
      }),
      { clock: () => NOW }
    );

    const history = serviceOf(result, "feed-ibkr-history");
    expect(history.state).toBe("idle");
    expect(history.metrics).toEqual([
      { label: "Server configuration", value: "Present" },
      { label: "Records read", value: "0" },
      { label: "Newest record", value: "None read" },
      { label: "Recorded issues", value: "0" },
    ]);
    const quantData = serviceOf(result, "feed-quantdata");
    expect(quantData.state).toBe("operational");
    expect(quantData.reason).toBe(
      "Configured; no active feed errors (3 collector records of this feed read)"
    );
    expect(quantData.metrics).toEqual([
      { label: "Server configuration", value: "Present" },
      { label: "Records read", value: "3" },
      { label: "Newest record", value: "2026-11-23 15:59 UTC" },
      { label: "Recorded issues", value: "0" },
    ]);
  });

  it("reports a feed whose newest record is older than 96 hours as idle", async () => {
    const repositories = healthyRepositories();
    vi.mocked(repositories.openbb.latestRuns).mockResolvedValue([
      ...openbbRunRows([
        {
          error: null,
          finishedAt: before(97 * HOUR_MS),
          job: "daily-prices",
          startedAt: before(98 * HOUR_MS),
          status: "ok",
        },
      ]),
    ]);
    const result = await handleSystemStatusOverview(
      baseContext({
        repositories: asRepositories({ openbb: repositories.openbb }),
      }),
      { clock: () => NOW }
    );

    expect(serviceOf(result, "feed-openbb")).toMatchObject({
      reason:
        "No collector record in the last 96 hours (newest: 2026-11-19 15:00 UTC)",
      state: "idle",
    });
  });

  it("reports a feed whose repository answered with no record as idle, never operational", async () => {
    const repositories = healthyRepositories();
    vi.mocked(repositories.flow.recentSamples).mockResolvedValue([]);
    vi.mocked(repositories.openbb.latestRuns).mockResolvedValue([]);
    const result = await handleSystemStatusOverview(
      baseContext({
        ...WIRED,
        repositories: asRepositories({
          flow: repositories.flow,
          openbb: repositories.openbb,
        }),
      }),
      healthyOptions()
    );

    expect(serviceOf(result, "feed-quantdata").state).toBe("idle");
    expect(serviceOf(result, "feed-ibkr-history").state).toBe("idle");
    expect(serviceOf(result, "feed-openbb")).toMatchObject({
      reason:
        "The OpenBB repository answered with no collector record of this feed; no result of this feed is recorded",
      state: "idle",
    });
    // The alert state repository is not wired: no delivery state was read.
    expect(serviceOf(result, "alert-delivery")).toMatchObject({
      reason:
        "ntfy is configured; 0 of 2 alert outboxes were read and none records a failed delivery; this page sends no test message",
      state: "not_probed",
    });
  });
});

const RAW_ERROR_TEXTS = [
  "agentOps boom: select * from agent_tasks",
  "string rejection with postgres://user:pw@db.internal/vertex",
  "freshness db error",
  "openbb db error",
  "openbb overdue error",
  "quantvps unreachable at https://quantvps.example.test",
  "rig unreachable",
  "socket hang up",
  "bars boom",
  "odd name boom",
];

const failingSetup = () => {
  const repositories = healthyRepositories();
  vi.mocked(repositories.agentOps.summary).mockRejectedValue(
    new TypeError("agentOps boom: select * from agent_tasks")
  );
  vi.mocked(repositories.strategyLibrary.list).mockRejectedValue(
    "string rejection with postgres://user:pw@db.internal/vertex"
  );
  const oddName = new Error("odd name boom");
  oddName.name = "odd name; drop table";
  vi.mocked(repositories.backtestRuns.list).mockRejectedValue(oddName);
  vi.mocked(repositories.openbbFreshness.getFreshnessState).mockRejectedValue(
    new RangeError("freshness db error")
  );
  vi.mocked(repositories.openbb.latestRuns).mockRejectedValue(
    new RangeError("openbb db error")
  );
  vi.mocked(repositories.openbb.lastRunsFor).mockRejectedValue(
    new Error("openbb overdue error")
  );
  vi.mocked(repositories.marketBars.latestBars).mockRejectedValue(
    new RangeError("bars boom")
  );
  const options = {
    clock: () => NOW,
    deployStatus: {
      fetch: vi.fn(async () => {
        throw new Error(
          "quantvps unreachable at https://quantvps.example.test"
        );
      }),
    },
    enginesStatus: {
      fetch: vi.fn(async () => {
        throw new Error("rig unreachable");
      }),
    },
    ibkrMonitor: {
      fetch: vi.fn(async () => {
        throw new Error("socket hang up");
      }),
    },
  };
  return { options, repositories };
};

describe("systemStatus.overview: failed probes", () => {
  it("isolates every failed probe and sends no thrown error text", async () => {
    const { options, repositories } = failingSetup();
    const result = await handleSystemStatusOverview(
      baseContext({ ...WIRED, repositories: asRepositories(repositories) }),
      options
    );

    expect(SystemStatusOverviewOutputSchema.parse(result)).toEqual(result);
    expect(serviceStates(result)).toMatchObject({
      "alert-delivery": "degraded",
      "feed-ibkr-history": "degraded",
      "feed-ibkr-monitor": "outage",
      "feed-openbb": "degraded",
      "feed-quantdata": "degraded",
      "openbb-sources": "degraded",
      "postgres-storage": "degraded",
      "price-freshness": "degraded",
      "quantvps-stack": "outage",
      "rig-engines": "outage",
    });
    expect(result.overall.state).toBe("outage");
    expect(result.overall.headline).toBe(
      "3 services in outage: QuantVPS execution stack, IBKR read-only monitor, Rig trading engine timers"
    );

    // A failed query is `unread` with null counts: never the number zero, never a failed record.
    for (const id of [
      "agent-tasks",
      "research-papers",
      "strategies",
      "backtest-runs",
    ]) {
      expect(entityFacts(result, id)).toEqual({
        active: null,
        attention: null,
        capped: false,
        failed: null,
        state: "unread",
        total: null,
      });
    }
    expect(entityOf(result, "strategies").summary).toBe(
      "Not read: Strategies list read failed"
    );
    expect(entityOf(result, "agent-tasks").summary).toBe(
      "Not read: Agent operations summary read failed"
    );
    expect(result.overall.entityTotals).toMatchObject({
      failed: 0,
      unreadTypes: 4,
    });
    expect(serviceOf(result, "postgres-storage").reason).toBe(
      "3 record reads failed while 6 answered"
    );
    // A typed upstream error adds its own fixed text, never the text of the cause.
    expect(serviceOf(result, "quantvps-stack").reason).toBe(
      "QuantVPS deployment status read failed: Status request failed"
    );
    expect(serviceOf(result, "price-freshness").reason).toBe(
      "Price freshness storage read failed"
    );

    const serialized = JSON.stringify(result);
    for (const text of RAW_ERROR_TEXTS) {
      expect(serialized).not.toContain(text);
    }
    expect(serialized).not.toContain("postgres://");
    expect(serialized).not.toContain("example.test");
  });

  it("emits one semantic event for each failed probe with the error class and no message", async () => {
    const { options, repositories } = failingSetup();
    const sink = semanticEventSink();
    await handleSystemStatusOverview(
      baseContext({
        ...WIRED,
        repositories: asRepositories(repositories),
        semanticEvents: sink.port,
        waitUntil: sink.waitUntil,
      }),
      options
    );
    await sink.settled();

    const byProbe = Object.fromEntries(
      sink.events.map((event) => [
        event.attributes?.["probeId"],
        event.attributes?.["errorClass"],
      ])
    );
    expect(byProbe).toEqual({
      "agent-ops": "TypeError",
      // A name that is not an identifier is replaced.
      "backtest-runs": "Error",
      // The connectivity and price freshness handlers replace the storage error; the event
      // still names the class of the error that the repository read threw.
      connectivity: "RangeError",
      "deploy-status": "DeployStatusUpstreamError",
      "engines-status": "LoopbackStatusError",
      "ibkr-monitor": "IbkrMonitorError",
      "openbb-sources": "Error",
      "price-freshness": "RangeError",
      // A rejection that is not an Error reports its type.
      strategies: "string",
    });
    expect(sink.events).toHaveLength(9);
    // Each emit gets the `waitUntil` of the request, and each started emit is handed to it.
    expect(sink.tasks).toHaveLength(9);
    expect(sink.port.emit).toHaveBeenCalledWith(expect.anything(), {
      waitUntil: sink.waitUntil,
    });
    for (const event of sink.events) {
      expect(event).toMatchObject({
        action: "overview",
        correlation: {
          procedure: "systemStatus.overview",
          requestId: "request-status-1",
        },
        durationMs: 0,
        entityType: "system-status",
        errorCategory: "probe-error",
        name: "system_status.probe_failed",
        occurredAt: NOW_ISO,
        outcome: "failure",
        source: "api",
      });
    }
    const serialized = JSON.stringify(sink.events);
    for (const text of RAW_ERROR_TEXTS) {
      expect(serialized).not.toContain(text);
    }
  });

  it("names the class of a storage error that a reused handler replaces", async () => {
    class PoolExhaustedError extends Error {
      override name = "PoolExhaustedError";
    }
    const repositories = healthyRepositories();
    vi.mocked(repositories.flow.recentSamples).mockRejectedValue(
      "flow rejection text"
    );
    vi.mocked(repositories.marketDailySeries.latestPoints).mockRejectedValue(
      new PoolExhaustedError("series boom")
    );
    const sink = semanticEventSink();
    const result = await handleSystemStatusOverview(
      baseContext({
        repositories: asRepositories(repositories),
        semanticEvents: sink.port,
        waitUntil: sink.waitUntil,
      }),
      { clock: () => NOW }
    );
    await sink.settled();

    expect(
      Object.fromEntries(
        sink.events.map((event) => [
          event.attributes?.["probeId"],
          event.attributes?.["errorClass"],
        ])
      )
    ).toEqual({
      connectivity: "string",
      "price-freshness": "PoolExhaustedError",
    });
    const serialized = `${JSON.stringify(result)}${JSON.stringify(sink.events)}`;
    expect(serialized).not.toContain("series boom");
    expect(serialized).not.toContain("flow rejection text");
  });

  it("answers when the event sink itself fails", async () => {
    const { options, repositories } = failingSetup();
    const sink = semanticEventSink();
    const emit = vi.fn<SemanticEventPort["emit"]>(async () => {
      throw new Error("sink down");
    });
    const result = await handleSystemStatusOverview(
      baseContext({
        ...WIRED,
        repositories: asRepositories(repositories),
        semanticEvents: { emit },
        waitUntil: sink.waitUntil,
      }),
      options
    );

    // The failure of the sink stays inside the started emit: no task rejects.
    await expect(sink.settled()).resolves.toHaveLength(9);
    expect(emit).toHaveBeenCalledTimes(9);
    expect(result.overall.state).toBe("outage");
    expect(JSON.stringify(result)).not.toContain("sink down");
  });

  it("answers when the waitUntil of the request throws, and still emits each event", async () => {
    const { options, repositories } = failingSetup();
    const sink = semanticEventSink();
    const waitUntil = vi.fn((_task: Promise<unknown>): void => {
      throw new Error("waitUntil down");
    });
    const result = await handleSystemStatusOverview(
      baseContext({
        ...WIRED,
        repositories: asRepositories(repositories),
        semanticEvents: sink.port,
        waitUntil,
      }),
      options
    );

    expect(result.overall.state).toBe("outage");
    expect(waitUntil).toHaveBeenCalledTimes(9);
    // The emit runs unattended when the hook throws: each event still arrives.
    await vi.waitFor(() => expect(sink.events).toHaveLength(9));
    expect(JSON.stringify(result)).not.toContain("waitUntil down");
  });

  it("does not wait for a sink that never settles, with and without waitUntil", async () => {
    const neverSettles = () =>
      vi.fn<SemanticEventPort["emit"]>(
        () =>
          new Promise(() => {
            // Never settles: a sink that hangs.
          })
      );

    const withWaitUntil = failingSetup();
    const sink = semanticEventSink();
    const hangingEmit = neverSettles();
    const result = await handleSystemStatusOverview(
      baseContext({
        ...WIRED,
        repositories: asRepositories(withWaitUntil.repositories),
        semanticEvents: { emit: hangingEmit },
        waitUntil: sink.waitUntil,
      }),
      withWaitUntil.options
    );
    // The response is here while every emit is still pending.
    expect(result.overall.state).toBe("outage");
    expect(sink.tasks).toHaveLength(9);
    await vi.waitFor(() => expect(hangingEmit).toHaveBeenCalledTimes(9));
    const pending = Symbol("pending");
    await expect(
      Promise.race([sink.settled(), Promise.resolve(pending)])
    ).resolves.toBe(pending);

    // A context without waitUntil: the emit is started and left unattended.
    const withoutWaitUntil = failingSetup();
    const unattendedEmit = neverSettles();
    const second = await handleSystemStatusOverview(
      baseContext({
        ...WIRED,
        repositories: asRepositories(withoutWaitUntil.repositories),
        semanticEvents: { emit: unattendedEmit },
      }),
      withoutWaitUntil.options
    );
    expect(second.overall.state).toBe("outage");
    await vi.waitFor(() => expect(unattendedEmit).toHaveBeenCalledTimes(9));
    expect(unattendedEmit).toHaveBeenCalledWith(expect.anything(), {});
  });

  it("passes the fixed text of a typed upstream error", async () => {
    const result = await handleSystemStatusOverview(baseContext({ ...WIRED }), {
      ...healthyOptions(),
      deployStatus: {
        fetch: vi.fn(async () => jsonResponse({ nope: true }, 503)),
      },
    });

    const quantVps = serviceOf(result, "quantvps-stack");
    expect(quantVps.state).toBe("outage");
    expect(quantVps.reason).toMatch(/503/u);
    expect(quantVps.reason).not.toContain("example.test");
  });
});

describe("systemStatus.overview: probe deadline", () => {
  it("reports a probe that does not settle as failed after 12 s and clears its timer", async () => {
    vi.useFakeTimers({ now: NOW });
    const repositories = healthyRepositories();
    vi.mocked(repositories.strategyLibrary.list).mockReturnValue(
      new Promise(() => {
        // Never settles: a statement that waits behind a blocked connection.
      })
    );
    const sink = semanticEventSink();
    const pending = handleSystemStatusOverview(
      baseContext({
        repositories: asRepositories({
          backtestRuns: repositories.backtestRuns,
          strategyLibrary: repositories.strategyLibrary,
        }),
        semanticEvents: sink.port,
        waitUntil: sink.waitUntil,
      })
    );
    let settled = false;
    void pending.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(11_999);
    expect(settled).toBe(false);
    // The backtest probe settled: its deadline timer is gone. One timer is left, of the probe
    // that still waits.
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(vi.getTimerCount()).toBe(0);
    expect(entityFacts(result, "strategies")).toMatchObject({
      state: "unread",
      total: null,
    });
    expect(entityOf(result, "strategies").summary).toBe(
      "Not read: Strategies list read failed: no answer within 12 s"
    );
    expect(entityFacts(result, "backtest-runs")).toMatchObject({
      state: "healthy",
      total: 4,
    });
    await sink.settled();
    expect(sink.events).toHaveLength(1);
    expect(sink.events[0]).toMatchObject({
      attributes: { errorClass: "ProbeDeadlineError", probeId: "strategies" },
      durationMs: 12_000,
      errorCategory: "probe-deadline",
      name: "system_status.probe_failed",
    });
  });

  it("takes the deadline from the option", async () => {
    vi.useFakeTimers({ now: NOW });
    const pending = handleSystemStatusOverview(
      baseContext({ engineStatus: WIRED.engineStatus }),
      {
        enginesStatus: {
          fetch: () =>
            new Promise<Response>(() => {
              // Never settles.
            }),
        },
        probeDeadlineMs: 500,
      }
    );
    await vi.advanceTimersByTimeAsync(500);
    const result = await pending;

    expect(serviceOf(result, "rig-engines")).toMatchObject({
      reason: "Rig trading-engine status read failed: no answer within 0.5 s",
      state: "outage",
    });
  });
});

describe("systemStatus.overview: IBKR monitor", () => {
  const ibkrResult = async (payload: unknown) => {
    const result = await handleSystemStatusOverview(
      baseContext({ ibkrMonitor: WIRED.ibkrMonitor }),
      {
        clock: () => NOW,
        ibkrMonitor: { fetch: vi.fn(async () => jsonResponse(payload)) },
      }
    );
    return serviceOf(result, "feed-ibkr-monitor");
  };

  it("is stale when the last IBKR data is old, also with a current bridge clock", async () => {
    const service = await ibkrResult(
      ibkrPayload({
        status: {
          dataAsOf: NOW.getTime() - 181_000,
          serverTime: NOW.getTime(),
        },
      })
    );

    expect(service.state).toBe("degraded");
    expect(service.metrics).toContainEqual({
      label: "Freshness",
      value: "Stale",
    });
    // Stale data may start after the gateway state, so `since` is null. The metric holds the
    // start of the gateway state, not the bridge clock.
    expect(service.since).toBeNull();
    const gatewaySince = before(HOUR_MS).toISOString();
    expect(service.metrics).toContainEqual({
      label: "Gateway state since",
      value: `${gatewaySince.slice(0, 10)} ${gatewaySince.slice(11, 16)} UTC`,
    });
  });

  it("is current at the limit of 180 s and stale when the bridge reports no data time", async () => {
    const atLimit = await ibkrResult(
      ibkrPayload({ status: { dataAsOf: NOW.getTime() - 180_000 } })
    );
    expect(atLimit.state).toBe("operational");
    expect(atLimit.reason).toBe(
      "Gateway live (paper account); the last IBKR data is at most 180 s old"
    );

    const noData = await ibkrResult(
      ibkrPayload({ status: { dataAsOf: null, since: null } })
    );
    expect(noData.state).toBe("degraded");
    expect(noData.since).toBeNull();
  });

  it("reports a mode error that the bridge can send", async () => {
    const service = await ibkrResult(
      ibkrPayload({
        account: {
          mode: null,
          modeConfirmedAt: null,
          modeError: "not-configured",
          modeSource: null,
        },
      })
    );

    expect(service.state).toBe("degraded");
    expect(service.metrics).toContainEqual({
      label: "Account mode",
      value: "not stated (not-configured)",
    });
  });
});

describe("systemStatus.overview: go-live session day", () => {
  const tradingDayAt = async (now: Date): Promise<unknown> => {
    const repositories = healthyRepositories();
    const result = await handleSystemStatusOverview(
      baseContext({
        repositories: asRepositories({
          goLiveDrafts: repositories.goLiveDrafts,
        }),
      }),
      { clock: () => now }
    );
    expect(entityOf(result, "golive-drafts").summary).toContain("Session day");
    return vi.mocked(repositories.goLiveDrafts.listDrafts).mock.calls[0]?.[0];
  };

  it("reads the day of the draft queue: the next session after 16:00 New York time", async () => {
    // Monday 15:59 New York time: still this session.
    expect(await tradingDayAt(new Date("2026-11-23T20:59:00.000Z"))).toEqual({
      tradingDay: "2026-11-23",
    });
    // Monday 16:00 New York time: the next session.
    expect(await tradingDayAt(new Date("2026-11-23T21:00:00.000Z"))).toEqual({
      tradingDay: "2026-11-24",
    });
  });

  it("reads the next NYSE trading day on a Saturday", async () => {
    // Saturday 10:00 New York time.
    expect(await tradingDayAt(new Date("2026-11-21T15:00:00.000Z"))).toEqual({
      tradingDay: "2026-11-23",
    });
  });
});

// Values of the IBKR snapshot above and of the v2 deployment document that must never be sent.
const PRIVATE_VALUES = [
  // IBKR balances, PnL and position.
  "987654.25",
  "213579.75",
  "413579.5",
  "1513579.25",
  "4321.5",
  "765.25",
  "9087.75",
  "ZZQX",
  "6870",
  "6210",
  "51.75",
  "57.25",
  // v2 deployment document: equity, positions, orders, fills, account, log text.
  "150000.25",
  "120000.5",
  "480002",
  "90000",
  "10100",
  "100.5",
  "ORCL",
  "AMZN",
  "0042",
  "4501",
  "ibapi handshake timeout",
];

describe("systemStatus.overview: payload privacy", () => {
  it("sends no balance, position, order, fill, equity or PnL value", async () => {
    // The v2 fixture was generated at 2026-10-03T11:18:30Z.
    const at = new Date("2026-10-03T11:19:00.000Z");
    const ibkrAt = (offsetMs: number): number => at.getTime() - offsetMs;
    const result = await handleSystemStatusOverview(
      baseContext({
        deployStatusV2: {
          token: "d".repeat(40),
          url: "https://quantvps.tailnet.test:8443/vertex-status/v2",
        },
        ibkrMonitor: WIRED.ibkrMonitor,
      }),
      {
        clock: () => at,
        deployStatus: {
          fetch: vi.fn(async () => jsonResponse(structuredClone(v2Fixture))),
        },
        ibkrMonitor: {
          fetch: vi.fn(async () =>
            jsonResponse(
              ibkrPayload({
                account: { modeConfirmedAt: ibkrAt(2000) },
                status: {
                  dataAsOf: ibkrAt(2000),
                  serverTime: ibkrAt(0),
                  since: ibkrAt(HOUR_MS),
                },
              })
            )
          ),
        },
      }
    );

    expect(SystemStatusOverviewOutputSchema.parse(result)).toEqual(result);
    // Both probes answered: the container states and the gateway state are in the payload.
    expect(serviceOf(result, "feed-ibkr-monitor").state).toBe("operational");
    const quantVps = serviceOf(result, "quantvps-stack");
    expect(quantVps.subItems).toHaveLength(v2Fixture.services.length);
    expect(quantVps.state).toBe("outage");

    const serialized = JSON.stringify(result);
    for (const value of PRIVATE_VALUES) {
      expect(serialized, value).not.toContain(value);
    }
  });
});

describe("systemStatus.overview: access", () => {
  const clientFor = (
    overrides: Partial<ApiContextDependencies>,
    apiKey?: string
  ) =>
    createApiClient({
      baseUrl: "https://vertex.test",
      fetch: (request) => {
        if (apiKey !== undefined) request.headers.set("x-api-key", apiKey);
        return handleApiRequest(
          request,
          createApiContext(request, contextDependencies(overrides))
        );
      },
    });

  const expectCode = async (
    promise: Promise<unknown>,
    code: string,
    status: number
  ): Promise<void> => {
    try {
      await promise;
      throw new Error("Expected the oRPC call to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(ORPCError);
      expect(error).toMatchObject({ code, status });
    }
  };

  it("answers an operator session and a read-only agent viewer session", async () => {
    setSystemStatusOptionsForTesting({ clock: () => NOW });

    const operator = await clientFor({}).systemStatus.overview({});
    expect(operator.checkedAt).toBe(NOW_ISO);
    expect(operator.services).toHaveLength(15);
    expect(operator.entities).toHaveLength(10);

    const viewer = await clientFor({
      requireSession: vi.fn(async () => makeSession(VIEWER)),
    }).systemStatus.overview({});
    expect(viewer.checkedAt).toBe(NOW_ISO);
  });

  it("refuses a request without a session with 401 and a member with 403", async () => {
    await expectCode(
      clientFor({
        requireSession: vi.fn(async () => {
          throw new AuthAuthorizationError(
            AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
            401
          );
        }),
      }).systemStatus.overview({}),
      "UNAUTHORIZED",
      401
    );
    await expectCode(
      clientFor({
        requireSession: vi.fn(async () => makeSession(MEMBER)),
      }).systemStatus.overview({}),
      "FORBIDDEN",
      403
    );
  });

  it("refuses an API key of an operator, with read access and with write access", async () => {
    for (const access of ["read", "write"] as const) {
      const authenticate = vi.fn(async () => ({
        access,
        apiKeyId: "key-1",
        email: OPERATOR.email,
        emailVerified: true,
        role: "admin" as const,
        status: "active" as const,
        userId: OPERATOR.id,
      }));
      const agentApiKeys: AgentApiKeyService = {
        authenticate,
        create: vi.fn(),
        list: vi.fn(),
        revoke: vi.fn(),
      };
      await expectCode(
        clientFor({ agentApiKeys }, "vrk_status_key").systemStatus.overview({}),
        "FORBIDDEN",
        403
      );
      // The scope gate refuses the path before the key is read.
      expect(authenticate).not.toHaveBeenCalled();
    }
  });
});
