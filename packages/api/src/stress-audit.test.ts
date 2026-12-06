import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type {
  MarketBarColumns,
  MarketBarSeries,
  MarketBarsRepository,
  Repositories,
} from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import {
  STRESS_AUDIT_DEFAULT_COST_BPS,
  STRESS_AUDIT_VERSION,
  type StressAuditRunInput,
  StressAuditRunInputSchema,
} from "./contracts/stress-audit.ts";
import { createApiContext } from "./server/context.ts";
import { handleApiRequest } from "./server/handler.ts";
import { clearInstantBacktestCacheForTesting } from "./server/instant-backtest.ts";
import { StrategyDefinitionSchema } from "./strategy-dsl.ts";

const at = new Date("2026-12-06T12:00:00.000Z");
const DAY_MS = 86_400_000;

const session = (userId: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId },
  session: {
    createdAt: at,
    expiresAt: new Date("2026-12-07T12:00:00.000Z"),
    id: `session-${userId}`,
    ipAddress: null,
    updatedAt: at,
    userAgent: null,
    userId,
  },
  user: {
    createdAt: at,
    email: `${userId}@domain.test`,
    emailVerified: true,
    id: userId,
    image: null,
    name: userId,
    role: "member",
    status: "active",
    updatedAt: at,
  },
});

const seriesRow = (
  overrides: Partial<MarketBarSeries> = {}
): MarketBarSeries => ({
  barCount: 500,
  firstT: Date.UTC(2020, 0, 2),
  id: "SPY:1d",
  importedAt: at,
  lastT: Date.UTC(2020, 0, 2) + 499 * DAY_MS,
  source: "Test daily bars",
  sourceSha256: "d".repeat(64),
  symbol: "SPY",
  timeframe: "1d",
  ...overrides,
});

const waveColumns = (size: number): MarketBarColumns => {
  const close = Float64Array.from(
    { length: size },
    (_, index) => 100 + index * 0.03 + 12 * Math.sin(index / 4)
  );
  return {
    c: close,
    h: close.map((value) => value + 1),
    l: close.map((value) => value - 1),
    o: close.map((value, index) =>
      index === 0 ? value : (close[index - 1] as number)
    ),
    t: Float64Array.from(
      { length: size },
      (_, index) => Date.UTC(2020, 0, 2) + index * DAY_MS
    ),
  };
};

const fakeRepository = (
  overrides: Partial<MarketBarsRepository> = {}
): MarketBarsRepository => ({
  appendBars: vi.fn(),
  getSeries: vi.fn(async () => seriesRow()),
  latestBars: vi.fn(),
  listSeries: vi.fn(async () => [seriesRow()]),
  loadColumns: vi.fn(async () => waveColumns(500)),
  replaceSeries: vi.fn(),
  ...overrides,
});

const clientFor = (
  options: Readonly<{
    auth?: SafeAuthSession | null;
    operatorEmail?: string;
    marketBars?: MarketBarsRepository;
  }> = {}
) => {
  const auth = options.auth === undefined ? session("operator") : options.auth;
  const repositories = {
    addresses: {},
    adminUsers: {},
    dashboard: {},
    featureItems: {},
    marketBars: options.marketBars,
    profiles: {},
    userPreferences: {},
  } as unknown as Repositories;
  const fetch = async (request: Request): Promise<Response> => {
    const denied = () =>
      new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED, 401);
    const context = createApiContext(request, {
      capabilities: {
        ai: false,
        analytics: false,
        emailDelivery: false,
        telemetryExport: false,
      },
      operatorEmails: [options.operatorEmail ?? "operator@domain.test"],
      repositories,
      requestId: "request-stress-audit-1",
      requireRole: async () => {
        if (auth === null) throw denied();
        return auth;
      },
      requireSession: async () => {
        if (auth === null) throw denied();
        return auth;
      },
    });
    return handleApiRequest(request, context);
  };
  return createApiClient({ baseUrl: "http://localhost:3000/api/rpc", fetch });
};

const baseInstantInput = (
  overrides: Partial<StressAuditRunInput> = {}
): StressAuditRunInput => ({
  costBps: 10,
  symbol: "SPY",
  target: {
    kind: "instantRule",
    rule: { fast: 4, kind: "smaCross", slow: 10 },
    stopLossPct: 0,
    takeProfitPct: 0,
  },
  timeframe: "1d",
  ...overrides,
});

afterEach(() => {
  clearInstantBacktestCacheForTesting();
});

describe("StressAuditRunInputSchema contract", () => {
  it("applies defaults and rejects costBps above 250", () => {
    const parsed = StressAuditRunInputSchema.parse({
      symbol: "SPY",
      target: {
        kind: "instantRule",
        rule: { fast: 5, kind: "smaCross", slow: 20 },
        stopLossPct: 0,
        takeProfitPct: 0,
      },
      timeframe: "1d",
    });
    expect(parsed.costBps).toBe(STRESS_AUDIT_DEFAULT_COST_BPS);
    expect(parsed.inSampleFraction).toBe(0);
    expect(parsed.minTrades).toBe(5);

    expect(() =>
      StressAuditRunInputSchema.parse(baseInstantInput({ costBps: 251 }))
    ).toThrow();
  });
});

describe("stressAudit.run oRPC procedure", () => {
  it("runs instantRule stress audit with cache miss then hit and supports costProfileId", async () => {
    const marketBars = fakeRepository();
    const client = clientFor({ marketBars });

    const first = await client.stressAudit.run(baseInstantInput());
    expect(first.timing.cache).toBe("miss");
    expect(first.series.symbol).toBe("SPY");
    expect(first.result.version).toBe(STRESS_AUDIT_VERSION);
    expect(first.result.researchOnly).toBe(true);
    expect(first.result.status).toBe("ready");
    if (first.result.status === "ready") {
      expect(first.result.cost1_5x.costBps).toBe(15);
      expect(first.result.cost2_0x.costBps).toBe(20);
      expect(first.result.delay1Bar.entryDelayBars).toBe(1);
    }

    const second = await client.stressAudit.run(
      baseInstantInput({
        capital: 50_000,
        costBps: 0,
        costProfileId: "ibkr-pro-fixed-us-stock",
      })
    );
    expect(second.timing.cache).toBe("hit");
    expect(second.result.status).toBe("ready");
    if (second.result.status === "ready") {
      expect(second.result.zeroCostBaseline).toBe(false);
      expect(second.result.baseline.totalCostDrag).not.toBeNull();
    }
  });

  it("runs strategyDefinition stress audit with and without maxHoldBars", async () => {
    const marketBars = fakeRepository();
    const client = clientFor({ marketBars });
    const definition = StrategyDefinitionSchema.parse({
      entry: {
        all: [
          {
            left: {
              length: 4,
              name: "sma",
              source: "close",
              type: "indicator",
            },
            op: ">",
            right: {
              length: 10,
              name: "sma",
              source: "close",
              type: "indicator",
            },
          },
        ],
      },
      exit: {
        any: [
          {
            left: {
              length: 4,
              name: "sma",
              source: "close",
              type: "indicator",
            },
            op: "<",
            right: {
              length: 10,
              name: "sma",
              source: "close",
              type: "indicator",
            },
          },
        ],
      },
      name: "SMA Cross Stress",
      sizing: { mode: "allIn" },
      stopLoss: { kind: "none" },
      takeProfit: { kind: "none" },
      version: 1,
    });

    const withoutHold = await client.stressAudit.run({
      costBps: 10,
      inSampleFraction: 0.2,
      symbol: "SPY",
      target: { definition, kind: "strategyDefinition" },
      timeframe: "1d",
    });
    expect(withoutHold.result.status).toBe("ready");

    const withHold = await client.stressAudit.run({
      costBps: 10,
      costProfileId: "ibkr-pro-tiered-us-stock",
      symbol: "SPY",
      target: { definition, kind: "strategyDefinition", maxHoldBars: 15 },
      timeframe: "1d",
    });
    expect(withHold.result.status).toBe("ready");
  });

  it("enforces auth, operator access, repository presence, not found, storage errors, and bad request mapping", async () => {
    const unauth = clientFor({ auth: null, marketBars: fakeRepository() });
    await expect(
      unauth.stressAudit.run(baseInstantInput())
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    const forbidden = clientFor({
      auth: session("non-operator"),
      marketBars: fakeRepository(),
    });
    await expect(
      forbidden.stressAudit.run(baseInstantInput())
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const missingRepo = clientFor();
    await expect(
      missingRepo.stressAudit.run(baseInstantInput())
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });

    const notFound = clientFor({
      marketBars: fakeRepository({ getSeries: vi.fn(async () => null) }),
    });
    await expect(
      notFound.stressAudit.run(baseInstantInput())
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const getSeriesFailed = clientFor({
      marketBars: fakeRepository({
        getSeries: vi.fn(async () => {
          throw new Error("db down");
        }),
      }),
    });
    await expect(
      getSeriesFailed.stressAudit.run(baseInstantInput())
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });

    const loadColumnsFailed = clientFor({
      marketBars: fakeRepository({
        loadColumns: vi.fn(async () => {
          throw new Error("column read failed");
        }),
      }),
    });
    await expect(
      loadColumnsFailed.stressAudit.run(baseInstantInput())
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });

    // Window larger than bar count -> InstantBacktestInputError -> BAD_REQUEST (400)
    const badWindow = clientFor({
      marketBars: fakeRepository({
        getSeries: vi.fn(async () => seriesRow({ barCount: 10 })),
        loadColumns: vi.fn(async () => waveColumns(10)),
      }),
    });
    await expect(
      badWindow.stressAudit.run(
        baseInstantInput({
          target: {
            kind: "instantRule",
            rule: { fast: 5, kind: "smaCross", slow: 20 },
            stopLossPct: 0,
            takeProfitPct: 0,
          },
        })
      )
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ORPCError && error.code === "BAD_REQUEST"
    );

    // Non-InstantBacktestInputError rethrows as internal server error
    const brokenBars = clientFor({
      marketBars: fakeRepository({
        getSeries: vi.fn(async () =>
          seriesRow({ sourceSha256: "e".repeat(64) })
        ),
        loadColumns: vi.fn(
          async () =>
            ({
              c: Float64Array.from([100, 101]),
              o: null,
            }) as unknown as MarketBarColumns
        ),
      }),
    });
    await expect(
      brokenBars.stressAudit.run(baseInstantInput())
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
});
