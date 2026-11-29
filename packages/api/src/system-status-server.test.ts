import type { Repositories } from "@darkfactory/db/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import { SystemStatusOverviewOutputSchema } from "./contracts/system-status.ts";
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

const NOW = new Date("2026-11-29T03:00:00.000Z");
const NOW_ISO = NOW.toISOString();

const makeSession = (
  user: Readonly<{
    email: string;
    id: string;
    name: string;
    role: "admin" | "member";
  }>
) => ({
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
const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });

const fullRepositories = (): Repositories =>
  ({
    agentOps: {
      summary: vi.fn(async () => ({
        failedLast24h: 0,
        latestEvents: [
          {
            at: NOW,
            id: "ev-1",
            level: "info",
            message: "done",
            taskId: "t-1",
            taskKind: "research",
            taskTitle: "Check",
          },
        ],
        paperStageCounts: { ingested: 1, verdict: 2 },
        statusCounts: {
          blocked: 0,
          cancelled: 0,
          failed: 0,
          needs_review: 0,
          queued: 1,
          running: 1,
          succeeded: 5,
        },
      })),
    },
    autopilot: {
      listCampaigns: vi.fn(async () => [{ status: "running", updatedAt: NOW }]),
    },
    backtestRuns: {
      list: vi.fn(async () => [
        {
          createdAt: NOW,
          finishedAt: NOW,
          startedAt: NOW,
          status: "succeeded",
        },
        {
          createdAt: NOW,
          finishedAt: null,
          startedAt: NOW,
          status: "running",
        },
        {
          createdAt: NOW,
          finishedAt: null,
          startedAt: null,
          status: "queued",
        },
      ]),
    },
    deploymentRequests: {
      list: vi.fn(async () => [{ status: "approved", updatedAt: NOW }]),
    },
    flow: {
      latestSamples: vi.fn(async () => ({ latest: [], latestOk: [] })),
      marketPremiumLedger: vi.fn(async () => []),
      recentSamples: vi.fn(async () => []),
    },
    goLiveDrafts: {
      listDrafts: vi.fn(async () => [
        { createdAt: NOW, decidedAt: NOW, state: "approved" },
        { createdAt: NOW, decidedAt: null, state: "pending" },
      ]),
    },
    marketBars: {
      latestDates: vi.fn(async () => new Map([["SPY", "2026-11-27"]])),
    },
    marketDailySeries: {
      latestDates: vi.fn(async () => new Map([["VIX", "2026-11-27"]])),
    },
    openbb: {
      form4IndexDays: vi.fn(async () => []),
      lastRunsFor: vi.fn(async () => []),
      latestRuns: vi.fn(async () => []),
      tableStats: vi.fn(async () => []),
    },
    openbbFreshness: {
      getFreshnessState: vi.fn(async () => null),
    },
    optimizationRuns: {
      list: vi.fn(async () => [{ createdAt: NOW, storedTrialCount: 25 }]),
    },
    priceAlerts: {
      listActive: vi.fn(async () => [
        {
          createdAt: NOW,
          state: { lastCheckedAt: NOW, status: "active" as const },
        },
        {
          createdAt: NOW,
          state: { lastCheckedAt: null, status: "active" as const },
        },
        {
          createdAt: NOW,
          state: {
            delivery: "sent" as const,
            status: "triggered" as const,
            triggerPrice: "100",
            triggeredAt: NOW,
          },
        },
      ]),
    },
    signalAlerts: {
      listActive: vi.fn(async () => [
        {
          createdAt: NOW,
          fireCount: 2,
          lastCheckedAt: NOW,
          lastFiredAt: NOW,
          status: "active",
        },
        {
          createdAt: NOW,
          fireCount: 0,
          lastCheckedAt: NOW,
          lastFiredAt: null,
          status: "active",
        },
        {
          createdAt: NOW,
          fireCount: 0,
          lastCheckedAt: null,
          lastFiredAt: null,
          status: "active",
        },
      ]),
    },
    strategyLibrary: {
      list: vi.fn(async () => [{ status: "paper", updatedAt: NOW }]),
    },
  }) as unknown as Repositories;

const deployPayload = {
  generatedAt: NOW_ISO,
  host: "quantvps-prod",
  readOnly: true,
  schema: "vertex-deploy-status-v1",
  services: [
    {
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
      startedAt: NOW_ISO,
      status: "running",
    },
  ],
};

const enginesPayload = {
  engines: [
    {
      exitStatus: 0,
      lastExitAt: Math.floor(NOW.getTime() / 1000) - 60,
      lastRunAt: Math.floor(NOW.getTime() / 1000) - 60,
      nextRunAt: Math.floor(NOW.getTime() / 1000) + 300,
      result: "success",
      serviceState: "inactive",
      timerActive: true,
      unit: "vertex-openbb.timer",
    },
  ],
  generatedAt: Math.floor(NOW.getTime() / 1000) - 10,
  schema: "vertex-engine-status-v1",
};

const ibkrPayload = (mode: "paper" | null = "paper") => ({
  account: {
    mode,
    modeConfirmedAt: mode === null ? null : NOW.getTime(),
    modeError: mode === null ? "unconfirmed" : null,
    modeSource: mode === null ? null : "account_code",
  },
  completed: [],
  executions: [],
  messages: [],
  orders: [],
  pnl: {
    daily: 0,
    realized: 0,
    unrealized: 0,
  },
  positions: [],
  status: {
    bridge: "live",
    dataAsOf: NOW.getTime(),
    lastError: null,
    serverTime: NOW.getTime(),
    since: NOW.getTime(),
    stale: false,
  },
  summary: {},
});

const baseContext = (
  overrides: Partial<ApiContextDependencies> = {}
): ApiContext =>
  createApiContext(
    new Request("https://vertex.test/api/orpc/systemStatus/overview"),
    {
      agentViewerEmails: [VIEWER.email],
      capabilities: {
        ai: true,
        analytics: false,
        emailDelivery: true,
        telemetryExport: false,
      },
      operatorEmails: [OPERATOR.email],
      repositories: {} as Repositories,
      requireRole: vi.fn(async () => makeSession(OPERATOR)),
      requireSession: vi.fn(async () => makeSession(OPERATOR)),
      ...overrides,
    }
  );
afterEach(() => {
  setSystemStatusOptionsForTesting({});
});

describe("systemStatus server aggregator and router", () => {
  it("aggregates all wired repositories and upstream services concurrently", async () => {
    const context = baseContext({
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
      repositories: fullRepositories(),
    });

    const result = await handleSystemStatusOverview(context, {
      clock: () => NOW,
      deployStatus: { fetch: vi.fn(async () => jsonResponse(deployPayload)) },
      enginesStatus: { fetch: vi.fn(async () => jsonResponse(enginesPayload)) },
      ibkrMonitor: {
        fetch: vi.fn(async () => jsonResponse(ibkrPayload("paper"))),
      },
    });

    expect(SystemStatusOverviewOutputSchema.parse(result)).toEqual(result);
    expect(result.services.find((s) => s.id === "quantvps-stack")?.state).toBe(
      "operational"
    );
    expect(result.services.find((s) => s.id === "rig-engines")?.state).toBe(
      "operational"
    );
    expect(
      result.services.find((s) => s.id === "feed-ibkr-monitor")?.state
    ).toBe("operational");
    expect(
      result.services.find((s) => s.id === "postgres-storage")?.state
    ).toBe("operational");
    expect(result.entities).toHaveLength(10);
    expect(result.entities.find((e) => e.id === "agent-tasks")?.total).toBe(7);
  });

  it("handles completely unconfigured repositories and upstream endpoints cleanly", async () => {
    const context = baseContext({
      repositories: {} as Repositories,
    });
    const result = await handleSystemStatusOverview(context);
    expect(SystemStatusOverviewOutputSchema.parse(result)).toEqual(result);
    expect(
      result.services.find((s) => s.id === "postgres-storage")?.state
    ).toBe("unconfigured");
    expect(result.services.find((s) => s.id === "quantvps-stack")?.state).toBe(
      "unconfigured"
    );
    expect(result.services.find((s) => s.id === "rig-engines")?.state).toBe(
      "unconfigured"
    );
    expect(
      result.services.find((s) => s.id === "feed-ibkr-monitor")?.state
    ).toBe("unconfigured");
    expect(result.entities.every((e) => e.state === "unconfigured")).toBe(true);
  });

  it("isolates individual upstream and repository failures without failing the overview", async () => {
    const repos = fullRepositories();
    if (repos.agentOps !== undefined) {
      vi.mocked(repos.agentOps.summary).mockRejectedValueOnce(
        new Error("agentOps query failed")
      );
    }
    if (repos.strategyLibrary !== undefined) {
      vi.mocked(repos.strategyLibrary.list).mockRejectedValueOnce(
        "string rejection"
      );
    }
    if (repos.openbbFreshness !== undefined) {
      vi.mocked(repos.openbbFreshness.getFreshnessState).mockRejectedValue(
        new Error("freshness db error")
      );
    }
    if (repos.openbb !== undefined) {
      vi.mocked(repos.openbb.latestRuns).mockRejectedValue(
        new Error("openbb db error")
      );
      vi.mocked(repos.openbb.lastRunsFor).mockRejectedValue(
        new Error("openbb overdue error")
      );
    }

    const context = baseContext({
      deployStatus: {
        token: "a".repeat(40),
        url: "https://quantvps.example.test/status.json",
      },
      engineStatus: "http://127.0.0.1:3462",
      ibkrMonitor: "http://127.0.0.1:3461",
      repositories: repos,
    });

    const result = await handleSystemStatusOverview(context, {
      clock: () => NOW,
      deployStatus: {
        fetch: vi.fn(async () => {
          throw new Error("quantvps unreachable");
        }),
      },
      enginesStatus: {
        fetch: vi.fn(async () => {
          throw new Error("rig unreachable");
        }),
      },
      ibkrMonitor: {
        fetch: vi.fn(async () => jsonResponse(ibkrPayload(null))),
      },
    });

    expect(SystemStatusOverviewOutputSchema.parse(result)).toEqual(result);
    expect(result.overall.state).toBe("outage");
    expect(result.services.find((s) => s.id === "quantvps-stack")?.state).toBe(
      "outage"
    );
    expect(result.services.find((s) => s.id === "rig-engines")?.state).toBe(
      "outage"
    );
    expect(
      result.services.find((s) => s.id === "postgres-storage")?.state
    ).toBe("degraded");
    expect(result.entities.find((e) => e.id === "agent-tasks")?.state).toBe(
      "failed"
    );
    expect(result.entities.find((e) => e.id === "strategies")?.state).toBe(
      "failed"
    );
    // Raw DB/rejection internals must not leak to clients
    expect(result.entities.find((e) => e.id === "strategies")?.summary).toBe(
      "Strategies repository query failed"
    );
    expect(result.entities.find((e) => e.id === "agent-tasks")?.summary).toBe(
      "Agent operations repository query failed"
    );
    expect(result.entities.find((e) => e.id === "strategies")?.attention).toBe(
      0
    );
    expect(
      result.services
        .find((s) => s.id === "feed-ibkr-monitor")
        ?.metrics.find((m) => m.label === "Mode")?.value
    ).toBe("error (not-configured)");

    // Verify IbkrMonitorError is surfaced cleanly as an outage without leaking raw fetch details
    const ibkrErrResult = await handleSystemStatusOverview(
      baseContext({
        ibkrMonitor: "http://127.0.0.1:3461",
      }),
      {
        clock: () => NOW,
        ibkrMonitor: {
          fetch: vi.fn(async () => {
            throw new Error("socket hang up");
          }),
        },
      }
    );
    expect(
      ibkrErrResult.services.find((s) => s.id === "feed-ibkr-monitor")?.state
    ).toBe("outage");
  });

  it("enforces operator auth over HTTP while allowing operator sessions, read-only agent viewers, and read-only API keys", async () => {
    setSystemStatusOptionsForTesting({ clock: () => NOW });
    const call = (context: ApiContext, headers?: Record<string, string>) => {
      const client = createApiClient({
        baseUrl: "https://vertex.test",
        fetch: (request) => {
          if (headers === undefined) {
            return handleApiRequest(request, context);
          }
          const merged = new Headers(request.headers);
          for (const [k, v] of Object.entries(headers)) {
            merged.set(k, v);
          }
          return handleApiRequest(
            new Request(request, { headers: merged }),
            context
          );
        },
      });
      return client.systemStatus.overview({});
    };

    const opResult = await call(baseContext());
    expect(opResult.checkedAt).toBe(NOW_ISO);
    const viewerResult = await call(
      baseContext({
        requireSession: vi.fn(async () => makeSession(VIEWER)),
      })
    );
    expect(viewerResult.checkedAt).toBe(NOW_ISO);

    const keyResult = await call(
      baseContext({
        agentApiKeys: {
          authenticate: vi.fn(async () => ({
            access: "read" as const,
            apiKeyId: "key-1",
            email: OPERATOR.email,
            emailVerified: true,
            role: "admin" as const,
            status: "active" as const,
            userId: OPERATOR.id,
          })),
          create: vi.fn(),
          list: vi.fn(),
          revoke: vi.fn(),
        },
      }),
      { "x-api-key": "test-read-key" }
    );
    expect(keyResult.checkedAt).toBe(NOW_ISO);

    await expect(
      call(
        baseContext({
          requireSession: vi.fn(async () => makeSession(MEMBER)),
        })
      )
    ).rejects.toThrow(/Operator access required/u);

    const emptyAgentOps = await handleSystemStatusOverview(
      baseContext({
        repositories: {
          agentOps: {
            summary: vi.fn(async () => ({
              failedLast24h: 0,
              latestEvents: [],
              paperStageCounts: {},
              statusCounts: {},
            })),
          },
        } as unknown as Repositories,
      }),
      { clock: () => NOW }
    );
    expect(
      emptyAgentOps.entities.find((e) => e.id === "agent-tasks")?.updatedAt
    ).toBeNull();
  });
});
