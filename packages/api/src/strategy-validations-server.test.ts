import {
  type AgentApiKeyService,
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type {
  MarketBarColumns,
  MarketBarSeries,
  MarketBarsRepository,
  Repositories,
  StrategyValidationRunRecord,
  StrategyValidationRunsRepository,
} from "@darkfactory/db/server";
import { afterEach, describe, expect, it } from "vitest";

import { createApiClient } from "./client.ts";
import {
  type StrategyValidationReport,
  type StrategyValidationSubmitInput,
  StrategyValidationSubmitInputSchema,
} from "./contracts/strategy-validations.ts";
import { createApiContext } from "./server/context.ts";
import { handleApiRequest } from "./server/handler.ts";
import { clearInstantBacktestCacheForTesting } from "./server/instant-backtest.ts";
import {
  STRATEGY_VALIDATION_STALE_ERROR,
  STRATEGY_VALIDATION_STALE_MS,
} from "./server/strategy-validations.ts";
import { STRATEGY_TEMPLATES } from "./strategy-dsl.ts";
import { validationReport } from "./strategy-validation-report.test-support.ts";

const at = new Date("2026-12-31T12:00:00.000Z");
const DAY_MS = 86_400_000;
const SHA = "b".repeat(64);

const session: SafeAuthSession = {
  principal: { role: "member", status: "active", userId: "operator" },
  session: {
    createdAt: at,
    expiresAt: new Date("2027-01-01T12:00:00.000Z"),
    id: "session-1",
    ipAddress: null,
    updatedAt: at,
    userAgent: null,
    userId: "operator",
  },
  user: {
    createdAt: at,
    email: "operator@domain.test",
    emailVerified: true,
    id: "operator",
    image: null,
    name: "operator",
    role: "member",
    status: "active",
    updatedAt: at,
  },
};

const columns = (size: number, volume = false): MarketBarColumns => {
  const price = Float64Array.from({ length: size }, (_, index) => 100 + index);
  return {
    c: price,
    h: price,
    l: price,
    o: price,
    t: Float64Array.from({ length: size }, (_, index) => index * DAY_MS),
    ...(volume ? { v: Float64Array.from(price, () => Number.NaN) } : {}),
  };
};

const barsOf = (
  size: number,
  overrides: Partial<MarketBarsRepository> = {}
): MarketBarsRepository =>
  ({
    getSeries: async (symbol: string) =>
      symbol === "SPY"
        ? ({
            barCount: size,
            firstT: 0,
            id: "SPY:1d",
            importedAt: at,
            lastT: (size - 1) * DAY_MS,
            source: "Test daily bars",
            sourceSha256: SHA,
            symbol,
            timeframe: "1d",
          } satisfies MarketBarSeries)
        : null,
    loadColumns: async () => columns(size, true),
    ...overrides,
  }) as unknown as MarketBarsRepository;

/** In-memory repository with the transition rules of the Drizzle one. */
const memoryRuns = () => {
  const rows = new Map<string, StrategyValidationRunRecord>();
  const change = (
    id: string,
    patch: Partial<StrategyValidationRunRecord>,
    from = "running"
  ) => {
    const row = rows.get(id);
    if (row?.status !== from) return null;
    const next = { ...row, ...patch };
    rows.set(id, next);
    return next;
  };
  const repository: StrategyValidationRunsRepository = {
    claimNext: async () => {
      const queued = [...rows.values()].find((row) => row.status === "queued");
      return queued === undefined
        ? null
        : change(
            queued.id,
            {
              attempts: queued.attempts + 1,
              startedAt: new Date(),
              status: "running",
            },
            "queued"
          );
    },
    complete: async (id, report) =>
      change(id, { finishedAt: at, report, status: "succeeded" }),
    create: async (input) => {
      const row: StrategyValidationRunRecord = {
        ...input,
        attempts: 0,
        createdAt: at,
        error: null,
        finishedAt: null,
        id: `sv-${rows.size + 1}`,
        report: null,
        startedAt: null,
        status: "queued",
      };
      rows.set(row.id, row);
      return row;
    },
    fail: async (id, error) =>
      change(id, { error, finishedAt: at, status: "failed" }),
    failStale: async (before, error) => {
      let count = 0;
      for (const row of rows.values())
        if (
          row.startedAt !== null &&
          row.startedAt < before &&
          change(row.id, { error, finishedAt: at, status: "failed" })
        )
          count += 1;
      return count;
    },
    get: async (id) => rows.get(id) ?? null,
    list: async () =>
      [...rows.values()].map(({ report, ...row }) => {
        const stored = report as unknown as StrategyValidationReport | null;
        return {
          ...row,
          gateFailed: stored?.gate.failed.length ?? null,
          gateStatus: stored?.gate.status ?? null,
          outOfSampleReturn: stored?.outOfSample.totalReturn ?? null,
          outOfSampleSharpe: stored?.outOfSample.sharpe ?? null,
        };
      }),
    release: async (id) =>
      (rows.get(id)?.attempts ?? 0) > 1
        ? null
        : change(id, { startedAt: null, status: "queued" }),
  };
  return { repository, rows };
};

type Harness = Readonly<{
  access?: "read" | "write";
  bars?: MarketBarsRepository | undefined;
  runs?: StrategyValidationRunsRepository | undefined;
}>;

const clientFor = (harness: Harness) => {
  const repositories = {
    marketBars: harness.bars,
    strategyValidationRuns: harness.runs,
  } as unknown as Repositories;
  const { access } = harness;
  return createApiClient({
    baseUrl: "https://darkfactory.localhost",
    fetch: async (request: Request) => {
      if (access !== undefined) request.headers.set("x-api-key", "key");
      return await handleApiRequest(
        request,
        createApiContext(request, {
          ...(access === undefined
            ? {}
            : {
                agentApiKeys: {
                  authenticate: async () => ({
                    access,
                    apiKeyId: "key-1",
                    email: "operator@domain.test",
                    emailVerified: true,
                    role: "member" as const,
                    status: "active" as const,
                    userId: "operator",
                  }),
                } as unknown as AgentApiKeyService,
              }),
          capabilities: {
            ai: false,
            analytics: false,
            emailDelivery: false,
            telemetryExport: false,
          },
          operatorEmails: ["operator@domain.test"],
          repositories,
          requestId: "request-1",
          requireRole: async () => {
            throw new AuthAuthorizationError(
              AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
              401
            );
          },
          requireSession: async () => session,
        })
      );
    },
  }).backtestRuns.validations;
};

const input: StrategyValidationSubmitInput = {
  cases: validationReport.cases.map((item, index) => ({
    id: item.id,
    rule: { fast: 5, kind: "smaCross", slow: 50 * (index + 1) },
  })),
  family: "trend-following",
  from: "1970-01-01",
  name: validationReport.name,
  priorTrials: { count: 0, sharpeVariance: null },
  settings: { paths: 3, testBars: 126, trainBars: 504, warmupBars: 300 },
  symbol: "SPY",
  to: "1999-01-01",
};

afterEach(() => clearInstantBacktestCacheForTesting());

describe("strategy validation submit input", () => {
  it("fills the defaults of the command and refuses unusable requests", () => {
    const { settings: _settings, ...plain } = input;
    expect(StrategyValidationSubmitInputSchema.parse(plain)).toMatchObject({
      costBps: 5,
      settings: {
        blockBars: 21,
        horizonBars: 252,
        paths: 500,
        seed: 20_261_230,
        testBars: 252,
        trainBars: 1008,
        warmupBars: 500,
      },
    });
    const messages = (patch: object) =>
      StrategyValidationSubmitInputSchema.safeParse({
        ...input,
        ...patch,
      }).error?.issues.map((issue) => issue.message);
    expect(messages({ cases: [input.cases[0], input.cases[0]] })).toEqual([
      "Case ids must be unique",
    ]);
    expect(messages({ from: "2000-01-01" })).toEqual([
      "from must not be after to",
    ]);
    expect(
      messages({ priorTrials: { count: 3, sharpeVariance: null } })
    ).toEqual(["A count above 0 needs the variance of the Sharpe ratios"]);
    expect(messages({ costBps: 0 })).toHaveLength(1);
  });
});

describe("backtestRuns.validations", () => {
  it("queues a run, gives it to the worker and shows its report", async () => {
    const { repository, rows } = memoryRuns();
    const harness = { bars: barsOf(1600), runs: repository };
    const operator = clientFor(harness);
    const worker = clientFor({ ...harness, access: "write" });
    await expect(worker.claim({})).resolves.toEqual({ run: null });

    const queued = await operator.submit(input);
    expect(queued).toMatchObject({ report: null, status: "queued" });
    expect(rows.get(queued.id)?.requestedBy).toBe("operator");

    const { run } = await worker.claim({});
    expect(run?.id).toBe(queued.id);
    const barsSha256 = run?.barsSha256 as string;
    expect(run?.request.bars.t).toHaveLength(1600);
    // An unknown volume is NaN in the store and null in JSON.
    expect(run?.request.bars.v?.[0]).toBeNull();
    expect(run?.request.cases[0]).toEqual({
      id: input.cases[0]?.id,
      spec: {
        costBps: 5,
        rule: { fast: 5, kind: "smaCross", slow: 50 },
        stopLossPct: 0,
        takeProfitPct: 0,
      },
    });
    expect(run?.request).not.toHaveProperty("settings.workers");

    const delivery = { barsSha256, id: queued.id, report: validationReport };
    await expect(worker.complete(delivery)).resolves.toEqual({
      id: queued.id,
      status: "succeeded",
    });
    await expect(worker.complete(delivery)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    const reader = clientFor({ ...harness, access: "read" });
    await expect(reader.get({ id: queued.id })).resolves.toMatchObject({
      report: validationReport,
      status: "succeeded",
    });
    expect((await reader.list({})).runs).toEqual([
      expect.objectContaining({
        caseCount: 2,
        gateFailed: 2,
        gateStatus: "fail",
        name: input.name,
        outOfSampleSharpe: validationReport.outOfSample.sharpe,
        symbol: "SPY",
      }),
    ]);
    // The worker procedures and submit need a write key.
    await expect(reader.claim({})).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(reader.submit(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("refuses bars and rules that the validation command would refuse", async () => {
    const { repository, rows } = memoryRuns();
    const submit = (size: number, patch: object = {}) =>
      clientFor({ bars: barsOf(size), runs: repository }).submit({
        ...input,
        ...patch,
      });
    const refusal = async (attempt: Promise<unknown>) => {
      clearInstantBacktestCacheForTesting();
      return await attempt.then(
        () => "accepted",
        (error: { message: string }) => error.message
      );
    };
    expect(await refusal(submit(1600, { symbol: "QQQ" }))).toBe(
      "No stored daily bars for QQQ"
    );
    expect(await refusal(submit(755))).toContain("756 are needed");
    expect(
      await refusal(submit(800, { settings: { testBars: 5, trainBars: 50 } }))
    ).toContain("at most 100 test windows");
    expect(await refusal(submit(20_001, { to: "2040-01-01" }))).toContain(
      "the limit is 20000"
    );
    const templates = Object.values(STRATEGY_TEMPLATES);
    const options = templates.find(
      (template) => template.options !== undefined
    );
    expect(
      await refusal(
        submit(1600, {
          cases: [
            {
              id: "options",
              rule: { definition: options, kind: "dsl" },
            },
          ],
        })
      )
    ).toContain("Case options: ");
    const sector = {
      ...(templates.find(
        (template) => template.options === undefined
      ) as object),
      filters: [
        { quadrants: ["leading"], sector: "XLK", type: "sectorQuadrant" },
      ],
    };
    expect(
      await refusal(
        submit(1600, {
          cases: [{ id: "sector", rule: { definition: sector, kind: "dsl" } }],
        })
      )
    ).toContain("remove the sectorQuadrant filter");
    expect(rows.size).toBe(0);

    const plain = templates.find(
      (template) =>
        template.filters === undefined && template.options === undefined
    );
    await expect(
      submit(1600, {
        cases: [{ id: "plain", rule: { definition: plain, kind: "dsl" } }],
      })
    ).resolves.toMatchObject({ status: "queued" });
  });

  it("fails a claimed run whose bars are gone or cannot be read and takes the next one", async () => {
    const { repository, rows } = memoryRuns();
    const bars = barsOf(1600);
    const operator = clientFor({ bars, runs: repository });
    const first = await operator.submit(input);
    const second = await operator.submit(input);
    const third = await operator.submit(input);
    let calls = 0;
    const worker = clientFor({
      access: "write",
      bars: barsOf(1600, {
        getSeries: async (symbol, timeframe) => {
          calls += 1;
          if (calls === 1) return null;
          if (calls === 2) throw new Error("connection lost");
          return await bars.getSeries(symbol, timeframe);
        },
      }),
      runs: repository,
    });
    expect((await worker.claim({})).run?.id).toBe(third.id);
    expect(rows.get(first.id)?.error).toBe("No stored daily bars for SPY");
    expect(rows.get(second.id)?.error).toContain("could not be read");
  });

  it("stops after five runs that cannot be loaded", async () => {
    const { repository, rows } = memoryRuns();
    const operator = clientFor({ bars: barsOf(1600), runs: repository });
    for (let index = 0; index < 6; index += 1) await operator.submit(input);
    const worker = clientFor({
      access: "write",
      bars: barsOf(1600, { getSeries: async () => null }),
      runs: repository,
    });
    await expect(worker.claim({})).resolves.toEqual({ run: null });
    expect(
      [...rows.values()].filter((row) => row.status === "queued")
    ).toHaveLength(1);
  });

  it("refuses a report on changed bars or of another request", async () => {
    const { repository, rows } = memoryRuns();
    const worker = clientFor({
      access: "write",
      bars: barsOf(1600),
      runs: repository,
    });
    const deliver = async (
      report: StrategyValidationReport,
      store: MarketBarsRepository = barsOf(1600)
    ) => {
      const { id } = await worker.submit(input);
      const { run } = await worker.claim({});
      const barsSha256 = run?.barsSha256 as string;
      clearInstantBacktestCacheForTesting();
      await expect(
        clientFor({ access: "write", bars: store, runs: repository }).complete({
          barsSha256,
          id,
          report,
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      clearInstantBacktestCacheForTesting();
      return rows.get(id)?.error;
    };
    const plain = columns(1600, true);
    const corrected = {
      ...plain,
      c: Float64Array.from(plain.c, (price) => price + 1),
    };
    for (const store of [
      barsOf(1600, { loadColumns: async () => corrected }),
      barsOf(1600, { getSeries: async () => null }),
    ])
      expect(await deliver(validationReport, store)).toContain(
        "stored bars changed"
      );
    expect(await deliver({ ...validationReport, name: "Other" })).toContain(
      "different name"
    );
    expect(
      await deliver({
        ...validationReport,
        settings: { ...validationReport.settings, seed: 1 },
      })
    ).toContain("different setting seed");
    await expect(
      worker.complete({
        barsSha256: SHA,
        id: "missing",
        report: validationReport,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // A stale check failed the run between the read and the update.
    const { id } = await worker.submit(input);
    const { run } = await worker.claim({});
    const barsSha256 = run?.barsSha256 as string;
    const raced = clientFor({
      access: "write",
      bars: barsOf(1600),
      runs: { ...repository, complete: async () => null },
    });
    await expect(
      raced.complete({ barsSha256, id, report: validationReport })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("takes a report when a newer day was stored during the run", async () => {
    const { repository } = memoryRuns();
    const access = "write" as const;
    const worker = clientFor({ access, bars: barsOf(1600), runs: repository });
    const { id } = await worker.submit(input);
    expect((await worker.get({ id })).spec.to).toBe("1974-05-19");
    const { run } = await worker.claim({});
    expect(run?.request.bars.t).toHaveLength(1600);
    clearInstantBacktestCacheForTesting();
    const later = clientFor({ access, bars: barsOf(1601), runs: repository });
    await expect(
      later.complete({
        barsSha256: run?.barsSha256 as string,
        id,
        report: validationReport,
      })
    ).resolves.toEqual({ id, status: "succeeded" });
  });

  it("puts a stopped run back in the queue, then fails it", async () => {
    const { repository, rows } = memoryRuns();
    const worker = clientFor({
      access: "write",
      // Some series have no volume.
      bars: barsOf(1600, { loadColumns: async () => columns(1600) }),
      runs: repository,
    });
    const { id } = await worker.submit(input);
    const stop = { error: "The worker stopped", id, retry: true };
    await expect(worker.fail(stop)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await worker.claim({})).run?.request.bars).not.toHaveProperty("v");
    await expect(worker.fail(stop)).resolves.toEqual({ id, status: "queued" });
    await worker.claim({});
    await expect(worker.fail(stop)).resolves.toEqual({ id, status: "failed" });
    expect(rows.get(id)?.error).toBe("The worker stopped");

    const other = await worker.submit(input);
    await worker.claim({});
    await expect(
      worker.fail({ error: "InputError", id: other.id })
    ).resolves.toEqual({ id: other.id, status: "failed" });
  });

  it("fails a run that lost its worker and names missing storage", async () => {
    const { repository, rows } = memoryRuns();
    const client = clientFor({ bars: barsOf(1600), runs: repository });
    const { id } = await client.submit(input);
    rows.set(id, {
      ...(rows.get(id) as StrategyValidationRunRecord),
      startedAt: new Date(Date.now() - STRATEGY_VALIDATION_STALE_MS - 1000),
      status: "running",
    });
    await expect(client.get({ id })).resolves.toMatchObject({
      error: STRATEGY_VALIDATION_STALE_ERROR,
      status: "failed",
    });
    await expect(client.get({ id: "missing" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      clientFor({ bars: barsOf(1600) }).list({})
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });
    await expect(
      clientFor({ runs: repository }).list({})
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });
  });
});
