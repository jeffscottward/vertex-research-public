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
  MONKEY_TEST_DEFAULT_DRAWS,
  MONKEY_TEST_VERSION,
  type MonkeyTestRunInput,
  MonkeyTestRunInputSchema,
} from "./contracts/monkey-test.ts";
import { createApiContext } from "./server/context.ts";
import { handleApiRequest } from "./server/handler.ts";
import { clearInstantBacktestCacheForTesting } from "./server/instant-backtest.ts";
import { StrategyDefinitionSchema } from "./strategy-dsl.ts";

const at = new Date("2026-12-02T12:00:00.000Z");
const DAY_MS = 86_400_000;

const session = (userId: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId },
  session: {
    createdAt: at,
    expiresAt: new Date("2026-12-03T12:00:00.000Z"),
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
  sourceSha256: "c".repeat(64),
  symbol: "SPY",
  timeframe: "1d",
  ...overrides,
});

const waveColumns = (size: number): MarketBarColumns => {
  const close = Float64Array.from(
    { length: size },
    (_, index) => 100 + index * 0.02 + 12 * Math.sin(index / 4)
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
      requestId: "request-monkey-test-1",
      requireRole: async () => {
        throw denied();
      },
      requireSession: async () => {
        if (auth === null) throw denied();
        return auth;
      },
    });
    return handleApiRequest(request, context);
  };
  return createApiClient({
    baseUrl: "https://darkfactory.localhost",
    fetch,
  });
};

const baseInstantInput = (
  overrides: Partial<MonkeyTestRunInput> = {}
): MonkeyTestRunInput => ({
  costBps: 5,
  draws: 100,
  metric: "sharpe",
  mode: "sameExits",
  seed: "contract-seed-1",
  symbol: "SPY",
  target: {
    kind: "instantRule",
    rule: { fast: 3, kind: "smaCross", slow: 8 },
    stopLossPct: 0,
    takeProfitPct: 0,
  },
  timeframe: "1d",
  ...overrides,
});

afterEach(() => {
  clearInstantBacktestCacheForTesting();
});

describe("MonkeyTestRunInputSchema", () => {
  it("applies canonical 1,000-draw defaults", () => {
    const parsed = MonkeyTestRunInputSchema.parse({
      costBps: 5,
      symbol: "SPY",
      target: {
        kind: "instantRule",
        rule: { fast: 5, kind: "smaCross", slow: 20 },
        stopLossPct: 0,
        takeProfitPct: 0,
      },
      timeframe: "1d",
    });
    expect(parsed.draws).toBe(MONKEY_TEST_DEFAULT_DRAWS);
    expect(parsed.mode).toBe("sameExits");
    expect(parsed.metric).toBe("sharpe");
    expect(parsed.passPercentile).toBe(0.95);
    expect(parsed.minTrades).toBe(10);
    expect(parsed.inSampleFraction).toBe(0);
  });
});

describe("monkeyTest.run oRPC procedure", () => {
  it("runs a Monkey Test for an instantRule target and reuses the bar column cache", async () => {
    const repo = fakeRepository();
    const client = clientFor({ marketBars: repo });

    const first = await client.monkeyTest.run(baseInstantInput());
    expect(first.series.symbol).toBe("SPY");
    expect(first.timing.cache).toBe("miss");
    expect(first.result.version).toBe(MONKEY_TEST_VERSION);
    expect(first.result.researchOnly).toBe(true);
    expect(first.result.status).toBe("ready");
    if (first.result.status !== "ready") throw new Error("expected ready");
    expect(first.result.draws).toBe(100);
    // Non-degenerate null distribution for smaCross in sameExits mode (no 0-entropy collapse).
    expect(first.result.nullDistribution.stdev).toBeGreaterThan(0);
    expect(first.result.histogram.length).toBeGreaterThan(1);

    const second = await client.monkeyTest.run(baseInstantInput());
    expect(second.timing.cache).toBe("hit");
    expect(second.result).toEqual(first.result);
    expect(repo.loadColumns).toHaveBeenCalledTimes(1);
  });

  it("runs a Monkey Test for a strategyDefinition target with inSampleFraction OOS split", async () => {
    const definition = StrategyDefinitionSchema.parse({
      entry: {
        all: [
          {
            left: {
              length: 3,
              name: "sma",
              source: "close",
              type: "indicator",
            },
            op: "crossesAbove",
            right: {
              length: 8,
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
              length: 3,
              name: "sma",
              source: "close",
              type: "indicator",
            },
            op: "crossesBelow",
            right: {
              length: 8,
              name: "sma",
              source: "close",
              type: "indicator",
            },
          },
        ],
      },
      name: "SMA Cross OOS",
      sizing: { mode: "allIn" },
      stopLoss: { kind: "none" },
      takeProfit: { kind: "none" },
      version: 1,
    });
    const client = clientFor({ marketBars: fakeRepository() });
    const output = await client.monkeyTest.run({
      costBps: 5,
      draws: 50,
      inSampleFraction: 0.4,
      mode: "matchedHold",
      symbol: "SPY",
      target: {
        definition,
        kind: "strategyDefinition",
        maxHoldBars: 8,
      },
      timeframe: "1d",
    });
    if (output.result.status !== "ready") throw new Error("expected ready");
    expect(output.result.evalBars).toBe(300);
    expect(output.result.mode).toBe("matchedHold");
  });

  it("enforces auth, operator permission, missing series, storage errors, and bad strategy input", async () => {
    const unauth = clientFor({ auth: null, marketBars: fakeRepository() });
    await expect(
      unauth.monkeyTest.run(baseInstantInput())
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    const forbidden = clientFor({
      auth: session("viewer"),
      marketBars: fakeRepository(),
    });
    await expect(
      forbidden.monkeyTest.run(baseInstantInput())
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const missingRepo = clientFor();
    await expect(
      missingRepo.monkeyTest.run(baseInstantInput())
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });

    const notFound = clientFor({
      marketBars: fakeRepository({ getSeries: vi.fn(async () => null) }),
    });
    await expect(
      notFound.monkeyTest.run(baseInstantInput())
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const getSeriesFail = clientFor({
      marketBars: fakeRepository({
        getSeries: vi.fn(async () => {
          throw new Error("db down");
        }),
      }),
    });
    await expect(
      getSeriesFail.monkeyTest.run(baseInstantInput())
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });

    const loadFail = clientFor({
      marketBars: fakeRepository({
        loadColumns: vi.fn(async () => {
          throw new Error("load failed");
        }),
      }),
    });
    await expect(
      loadFail.monkeyTest.run(baseInstantInput())
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });

    // Options strategy is refused as BAD_REQUEST.
    const optionsDef = StrategyDefinitionSchema.parse({
      entry: {
        all: [
          {
            left: {
              length: 3,
              name: "sma",
              source: "close",
              type: "indicator",
            },
            op: "crossesAbove",
            right: {
              length: 8,
              name: "sma",
              source: "close",
              type: "indicator",
            },
          },
        ],
      },
      exit: { any: [] },
      name: "Options Strategy",
      options: {
        dte: { min: 20, target: 45 },
        longDelta: 0.5,
        maxLossPct: 2,
        structure: "callDebitVertical",
        widthSigma: 1,
      },
      sizing: { mode: "allIn" },
      stopLoss: { kind: "none" },
      takeProfit: { kind: "none" },
      version: 1,
    });
    const client = clientFor({ marketBars: fakeRepository() });
    await expect(
      client.monkeyTest.run({
        costBps: 5,
        draws: 20,
        symbol: "SPY",
        target: { definition: optionsDef, kind: "strategyDefinition" },
        timeframe: "1d",
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ORPCError && error.code === "BAD_REQUEST"
    );
    clearInstantBacktestCacheForTesting();
    const brokenClient = clientFor({
      marketBars: fakeRepository({
        loadColumns: vi.fn(async () => ({
          c: new Float64Array(10),
          h: new Float64Array(10),
          l: new Float64Array(10),
          o: null as unknown as Float64Array,
          t: new Float64Array(10),
        })),
      }),
    });
    await expect(
      brokenClient.monkeyTest.run(baseInstantInput())
    ).rejects.toMatchObject({ status: 500 });
  });
});
