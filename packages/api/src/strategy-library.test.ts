import {
  type AgentApiKeyService,
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type {
  AgentTask,
  BacktestResult,
  StrategyPreset,
} from "@darkfactory/db/schema";
import {
  type AgentOpsRepository,
  type BacktestResultSummary,
  type BacktestResultsRepository,
  type BacktestTrialLedger,
  DatabasePersistenceError,
  InvalidRepositoryInputError,
  normalizeBacktestResult,
  type Repositories,
  type ResearchStudyRepository,
  type StrategyLibraryRepository,
  type StrategyListRow,
} from "@darkfactory/db/server";
import type {
  SemanticEvent,
  SemanticEventPort,
  SpanHandle,
} from "@darkfactory/observability/port";
import { ORPCError } from "@orpc/client";
import { describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import { createApiContext } from "./server/context.ts";
import { handleApiRequest } from "./server/handler.ts";
import {
  type CallProcedure,
  callMcpTool,
  listMcpTools,
  MCP_TOOLS,
} from "./server/mcp.ts";
import {
  latestBacktestStats,
  sortStrategies,
  strategyHorizonAlignment,
  studyCandidateSlugs,
  studyVerdictsBySlug,
} from "./strategy-library.ts";

const at = new Date("2026-01-02T03:04:05.000Z");
const later = new Date("2026-01-03T03:04:05.000Z");
const PLAINTEXT = `vrk_${"B".repeat(64)}`;

const strategyRow = (
  overrides: Partial<StrategyListRow> = {}
): StrategyListRow => ({
  backtestCount: 0,
  createdAt: at,
  description: null,
  externalValidation: null,
  favorite: false,
  id: "s-hmm",
  kind: "python",
  name: "HMM forward filter",
  params: [],
  presetCount: 0,
  priority: "normal",
  section: null,
  slug: "hmm",
  sourceRef: "services/research/strategies/hmm.py",
  status: "researching",
  tags: ["regime"],
  updatedAt: at,
  ...overrides,
});

// A third party's claim, in the shape migration 0065 stores for the volume spike breakout row.
const claim = {
  claimedMethod: "10,500 strategies ranked by total net R.",
  claimedMetrics: [
    { label: "Rank", value: "1 of 10,500" },
    { label: "Win rate", value: "14%" },
  ],
  publishedOn: "2026-09-24",
  sourceAuthor: "Lil Fish, YouTube",
  sourceTitle: "I Backtested 10,000 Strategies",
  sourceUrl: "https://youtu.be/XLMG6-SATRk",
};

const presetRow = (
  overrides: Partial<StrategyPreset> = {}
): StrategyPreset => ({
  createdAt: at,
  id: "p-1",
  name: "fast",
  strategyId: "s-hmm",
  updatedAt: at,
  values: { lookback: 10 },
  ...overrides,
});

const task = (): AgentTask => ({
  agent: "omp",
  createdAt: at,
  finishedAt: null,
  id: "task-1",
  kind: "backtest",
  links: [],
  metrics: {},
  paperId: null,
  startedAt: at,
  status: "running",
  summary: null,
  title: "Backtest HMM",
  updatedAt: at,
});

// Rising equity (positive Sharpe) and falling equity (negative Sharpe), daily points.
const equity = (start: number, step: number) => {
  return Array.from({ length: 10 }, (_, index) => ({
    equity: start + step * index + (index % 2 === 0 ? 0 : step / 3),
    t: `2024-01-${String(index + 1).padStart(2, "0")}`,
  }));
};

const strategiesRepository = (
  rows: StrategyListRow[]
): StrategyLibraryRepository & {
  [K in keyof StrategyLibraryRepository]: ReturnType<typeof vi.fn>;
} => {
  return {
    create: vi.fn(async (input) =>
      strategyRow({
        externalValidation: input.externalValidation ?? null,
        id: "s-new",
        kind: input.kind,
        name: input.name,
        priority: input.priority ?? "normal",
        slug: "new",
      })
    ),
    get: vi.fn(async (id: string) => {
      const found = rows.find((row) => row.id === id);
      return found === undefined
        ? null
        : { presets: [presetRow()], strategy: found };
    }),
    latestBacktests: vi.fn(async (ids: readonly string[]) => [
      ...(ids.includes("s-up")
        ? [
            {
              createdAt: later,
              equity: equity(100, 2),
              id: "bt-up",
              maxDrawdown: -0.01,
              strategyId: "s-up",
            },
          ]
        : []),
      ...(ids.includes("s-down")
        ? [
            {
              createdAt: later,
              equity: equity(200, -3),
              id: "bt-down",
              maxDrawdown: -0.2,
              strategyId: "s-down",
            },
          ]
        : []),
    ]),
    list: vi.fn(async () => rows),
    removePreset: vi.fn(async (input) => input.id === "p-1"),
    savePreset: vi.fn(async (input) => {
      if (input.strategyId === "missing") return null;
      if ((input.values as Record<string, unknown>)["lookback"] === 1)
        throw new InvalidRepositoryInputError(
          "values.lookback must be at least 5"
        );
      return presetRow({
        name: input.name,
        values: input.values as StrategyPreset["values"],
      });
    }),
    update: vi.fn(async (input) => {
      const found = rows.find((row) => row.id === input.id);
      return found === undefined
        ? null
        : {
            ...found,
            ...(input.favorite === undefined
              ? {}
              : { favorite: input.favorite }),
            ...(input.priority === undefined
              ? {}
              : { priority: input.priority }),
            ...(input.externalValidation === undefined
              ? {}
              : { externalValidation: input.externalValidation }),
          };
    }),
  } as unknown as StrategyLibraryRepository & {
    [K in keyof StrategyLibraryRepository]: ReturnType<typeof vi.fn>;
  };
};

const memoryBacktests = (): BacktestResultsRepository & {
  rows: BacktestResult[];
} => {
  const rows: BacktestResult[] = [];
  return {
    get: vi.fn(async (id: string) => rows.find((row) => row.id === id) ?? null),
    list: vi.fn(async (filters = {}) => {
      return rows
        .filter(
          (row) =>
            filters.strategyId === undefined ||
            row.strategyId === filters.strategyId
        )
        .map(
          ({
            equity: points,
            drawdown,
            trades,
            folds,
            runConfig,
            benchmark,
            ...rest
          }): BacktestResultSummary => ({
            ...rest,
            foldCount: folds.length,
            pointCount: points.length,
          })
        );
    }),
    record: vi.fn(async (input) => {
      const row: BacktestResult = {
        id: `bt-${rows.length + 1}`,
        ...normalizeBacktestResult(input),
        createdAt: at,
      };
      rows.push(row);
      return row;
    }),
    rows,
    // Ledger fake: counts results in scope; per-trial return stats are database-computed in production.
    trialLedger: vi.fn(
      async (
        backtest: Readonly<{ strategyId: string | null; taskId: string }>
      ): Promise<BacktestTrialLedger> => {
        const inScope = rows.filter((row) =>
          backtest.strategyId === null
            ? row.taskId === backtest.taskId
            : row.strategyId === backtest.strategyId
        );
        return {
          key: backtest.strategyId ?? backtest.taskId,
          others: [],
          scope: backtest.strategyId === null ? "task" : "strategy",
          total: inScope.length,
        };
      }
    ),
  };
};

const agentOps = (): AgentOpsRepository => {
  return {
    getTask: vi.fn(async () => null),
    listTasks: vi.fn(async () => [task()]),
  } as unknown as AgentOpsRepository;
};

const session = (email = "operator@domain.test"): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId: "user-a" },
  session: {
    createdAt: at,
    expiresAt: new Date("2026-01-03T03:04:05.000Z"),
    id: "session-a",
    ipAddress: null,
    updatedAt: at,
    userAgent: null,
    userId: "user-a",
  },
  user: {
    createdAt: at,
    email,
    emailVerified: true,
    id: "user-a",
    image: null,
    name: "user-a",
    role: "member",
    status: "active",
    updatedAt: at,
  },
});

type Harness = Readonly<{
  requestSession?: SafeAuthSession | null;
  apiKeyAccess?: "read" | "write";
  strategyLibrary?: StrategyLibraryRepository;
  backtestResults?: BacktestResultsRepository;
  researchStudies?: ResearchStudyRepository;
  semanticEvents?: SemanticEventPort;
  span?: SpanHandle;
}>;

const clientFor = (options: Harness = {}) => {
  const denied = () =>
    new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED, 401);
  const repositories: Repositories = {
    addresses: {} as Repositories["addresses"],
    adminUsers: {} as Repositories["adminUsers"],
    agentOps: agentOps(),
    dashboard: {} as Repositories["dashboard"],
    featureItems: {} as Repositories["featureItems"],
    profiles: {} as Repositories["profiles"],
    userPreferences: {} as Repositories["userPreferences"],
    ...(options.strategyLibrary === undefined
      ? {}
      : { strategyLibrary: options.strategyLibrary }),
    ...(options.backtestResults === undefined
      ? {}
      : { backtestResults: options.backtestResults }),
    ...(options.researchStudies === undefined
      ? {}
      : { researchStudies: options.researchStudies }),
  };
  const keys = {
    authenticate: vi.fn(async (headers: Headers) => {
      if (headers.get("x-api-key") !== PLAINTEXT) throw denied();
      return {
        access: options.apiKeyAccess ?? "read",
        apiKeyId: "key-1",
        email: "operator@domain.test",
        emailVerified: true,
        role: "member" as const,
        status: "active" as const,
        userId: "user-a",
      };
    }),
  } as unknown as AgentApiKeyService;
  return createApiClient({
    baseUrl: "https://darkfactory.localhost",
    fetch: async (request) => {
      if (options.apiKeyAccess !== undefined)
        request.headers.set("x-api-key", PLAINTEXT);
      const requestSession =
        options.requestSession === undefined
          ? session()
          : options.requestSession;
      const context = createApiContext(request, {
        agentApiKeys: keys,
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
          throw denied();
        },
        requireSession: async () => {
          if (requestSession === null) throw denied();
          return requestSession;
        },
        ...(options.semanticEvents === undefined
          ? {}
          : { semanticEvents: options.semanticEvents }),
        ...(options.span === undefined ? {} : { span: options.span }),
      });
      return handleApiRequest(request, context);
    },
  });
};

const expectCode = async (
  promise: Promise<unknown>,
  code: string,
  status: number,
  message?: string | RegExp
): Promise<void> => {
  try {
    await promise;
    throw new Error("Expected the oRPC call to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(ORPCError);
    expect(error).toMatchObject({
      code,
      status,
      ...(message === undefined
        ? {}
        : {
            message:
              typeof message === "string"
                ? message
                : expect.stringMatching(message),
          }),
    });
  }
};

describe("strategy library rules", () => {
  it("derives latest-backtest statistics from equity, falling back to the stored drawdown", () => {
    const stats = latestBacktestStats({
      createdAt: at,
      equity: equity(100, 2),
      id: "bt",
      maxDrawdown: -0.5,
    });
    expect(stats.sharpe).toBeGreaterThan(0);
    expect(stats.sharpeReason).toBeUndefined();
    expect(stats.totalReturn).toBeCloseTo((100 + 18 + 2 / 3) / 100 - 1, 10);
    return expect(
      latestBacktestStats({
        createdAt: at,
        equity: [],
        id: "bt",
        maxDrawdown: -0.5,
      })
    ).toEqual({
      cagr: null,
      cagrReason: "few-equity-points",
      createdAt: at,
      id: "bt",
      maxDrawdown: -0.5,
      sharpe: null,
      sharpeReason: "few-equity-points",
      totalReturn: null,
      totalReturnReason: "few-equity-points",
    });
  });

  it("names why a latest-backtest statistic is null", () => {
    const sameTime = latestBacktestStats({
      createdAt: at,
      equity: [100, 101, 102].map((value) => ({
        equity: value,
        t: "2024-01-01",
      })),
      id: "bt",
      maxDrawdown: null,
    });
    expect(sameTime).toMatchObject({
      cagrReason: "period-too-short",
      maxDrawdown: null,
      sharpeReason: "period-too-short",
      totalReturnReason: "period-too-short",
    });
    const flat = latestBacktestStats({
      createdAt: at,
      equity: equity(100, 0),
      id: "bt",
      maxDrawdown: null,
    });
    expect(flat.sharpe).toBeNull();
    expect(flat.sharpeReason).toBe("flat-returns");
    expect(flat.totalReturn).toBe(0);
    expect(flat.totalReturnReason).toBeUndefined();
    return expect(flat.cagrReason).toBeUndefined();
  });

  it("sorts by name, update time, or metric descending with missing values last", () => {
    const latest = (sharpe: number | null, totalReturn: number | null) => ({
      cagr: null,
      createdAt: at,
      id: "b",
      maxDrawdown: null,
      sharpe,
      totalReturn,
    });
    const normal = "normal" as const;
    const rows = [
      {
        id: "a",
        latestBacktest: null,
        name: "beta",
        priority: normal,
        updatedAt: at,
      },
      {
        id: "b",
        latestBacktest: latest(0.5, -0.1),
        name: "Alpha",
        priority: normal,
        updatedAt: later,
      },
      {
        id: "c",
        latestBacktest: latest(1.2, 0.3),
        name: "gamma",
        priority: normal,
        updatedAt: at,
      },
      {
        id: "d",
        latestBacktest: latest(null, null),
        name: "delta",
        priority: normal,
        updatedAt: at,
      },
    ];
    expect(sortStrategies(rows, "name").map((row) => row.id)).toEqual([
      "b",
      "a",
      "d",
      "c",
    ]);
    expect(sortStrategies(rows, "updated")[0]?.id).toBe("b");
    expect(sortStrategies(rows, "sharpe").map((row) => row.id)).toEqual([
      "c",
      "b",
      "a",
      "d",
    ]);
    return expect(sortStrategies(rows, "return").map((row) => row.id)).toEqual([
      "c",
      "b",
      "a",
      "d",
    ]);
  });

  return it("puts high-priority strategies first inside every sort", () => {
    const row = (
      id: string,
      priority: "normal" | "high",
      updatedAt: Date,
      sharpe: number | null
    ) => ({
      id,
      latestBacktest:
        sharpe === null
          ? null
          : {
              cagr: null,
              createdAt: at,
              id: `bt-${id}`,
              maxDrawdown: null,
              sharpe,
              totalReturn: sharpe,
            },
      name: id,
      priority,
      updatedAt,
    });
    // Without priority every sort would lead with "a": first by name, newest and best metric.
    const rows = [
      row("a", "normal", later, 2),
      row("y", "high", at, null),
      row("b", "normal", at, 1),
      row("z", "high", at, 0.1),
      row("x", "high", later, 0.4),
    ];
    const ids = (sort?: "updated" | "name" | "sharpe" | "return") =>
      sortStrategies(rows, sort).map((entry) => entry.id);
    expect(ids("name")).toEqual(["x", "y", "z", "a", "b"]);
    expect(ids("updated")).toEqual(["x", "z", "y", "a", "b"]);
    expect(ids()).toEqual(ids("updated"));
    expect(ids("sharpe")).toEqual(["x", "z", "y", "a", "b"]);
    expect(ids("return")).toEqual(["x", "z", "y", "a", "b"]);
    return expect(rows.map((entry) => entry.id)).toEqual([
      "a",
      "y",
      "b",
      "z",
      "x",
    ]);
  });
});

describe("strategy study verdicts", () => {
  const tagged = (slug: string, tags: string[]) => ({ slug, tags });

  it("picks only tagged rows whose slug is a valid study id", () => {
    expect(
      studyCandidateSlugs([
        tagged("triple-rsi", ["backtest-study", "failed"]),
        tagged("qc-port-one", ["quantconnect-idea"]),
        tagged("untagged", ["failed"]),
        { slug: "no-tags", tags: null },
        tagged(`long-${"a".repeat(70)}`, ["backtest-study"]),
      ])
    ).toEqual(["triple-rsi", "qc-port-one"]);
  });

  it("keeps a verdict only when it is valid for its kind and the row has that kind's tag", () => {
    const rows = [
      tagged("study-ok", ["backtest-study"]),
      tagged("port-ok", ["quantconnect-idea"]),
      tagged("both", ["quantconnect-idea", "backtest-study"]),
      tagged("wrong-kind", ["quantconnect-idea"]),
      tagged("filter", ["backtest-study"]),
      tagged("bad-verdict", ["backtest-study"]),
      { slug: "no-tags", tags: null },
    ];
    const verdicts = studyVerdictsBySlug(rows, [
      { id: "study-ok", kind: "strategy-backtest", verdict: "no-edge" },
      { id: "port-ok", kind: "qc-port", verdict: "FAIL" },
      { id: "both", kind: "strategy-backtest", verdict: "edge" },
      { id: "wrong-kind", kind: "strategy-backtest", verdict: "edge" },
      { id: "filter", kind: null, verdict: null },
      { id: "bad-verdict", kind: "strategy-backtest", verdict: "PASS" },
      { id: "no-tags", kind: "qc-port", verdict: "PASS" },
      { id: "unknown-slug", kind: "qc-port", verdict: "PASS" },
    ]);
    expect(Object.fromEntries(verdicts)).toEqual({
      both: { kind: "strategy-backtest", verdict: "edge" },
      "port-ok": { kind: "qc-port", verdict: "FAIL" },
      "study-ok": { kind: "strategy-backtest", verdict: "no-edge" },
    });
  });
});

const studiesRepository = (
  verdicts: ResearchStudyRepository["verdicts"]
): ResearchStudyRepository & {
  verdicts: ReturnType<typeof vi.fn>;
} => ({
  get: () => Promise.reject(new Error("not used")),
  upsert: () => Promise.reject(new Error("not used")),
  upsertMany: () => Promise.reject(new Error("not used")),
  verdicts: vi.fn(verdicts),
});

/** A structured event sink that keeps the strategy-library events; `fail` makes emit throw. */
const eventSink = (fail = false) => {
  const events: SemanticEvent[] = [];
  const port: SemanticEventPort = {
    emit: async (event) => {
      if (fail) throw new Error("sink down");
      if (event.name.startsWith("vertex.strategyLibrary.")) events.push(event);
      return {
        analytics: "skipped",
        span: "skipped",
        structuredEvent: "emitted",
      };
    },
  };
  return { events, port };
};

describe("strategyLibrary study verdicts", () => {
  const studyRows = () => [
    strategyRow({
      id: "s-triple",
      slug: "triple-rsi",
      tags: ["backtest-study", "failed"],
    }),
    strategyRow({ id: "s-hmm" }),
  ];

  it("adds the study verdict to list and get rows in one lookup of tagged slugs", async () => {
    const studies = studiesRepository(async () => [
      { id: "triple-rsi", kind: "strategy-backtest", verdict: "no-edge" },
    ]);
    const client = clientFor({
      researchStudies: studies,
      strategyLibrary: strategiesRepository(studyRows()),
    });
    const listed = await client.strategyLibrary.list({ sort: "name" });
    expect(
      Object.fromEntries(
        listed.strategies.map((row) => [row.slug, row.vertexStudy])
      )
    ).toEqual({
      hmm: null,
      "triple-rsi": { kind: "strategy-backtest", verdict: "no-edge" },
    });
    expect(studies.verdicts).toHaveBeenCalledTimes(1);
    expect(studies.verdicts).toHaveBeenCalledWith(["triple-rsi"]);
    const detail = await client.strategyLibrary.get({ id: "s-triple" });
    expect(detail.strategy.vertexStudy).toEqual({
      kind: "strategy-backtest",
      verdict: "no-edge",
    });
  });

  it("makes no lookup and sends no event when no row has a study tag", async () => {
    const studies = studiesRepository(async () => []);
    const sink = eventSink();
    const client = clientFor({
      researchStudies: studies,
      semanticEvents: sink.port,
      strategyLibrary: strategiesRepository([strategyRow()]),
    });
    const listed = await client.strategyLibrary.list({});
    expect(listed.strategies[0]?.vertexStudy).toBeNull();
    expect(studies.verdicts).not.toHaveBeenCalled();
    await expect(
      clientFor({
        semanticEvents: sink.port,
        strategyLibrary: strategiesRepository([strategyRow()]),
      }).strategyLibrary.list({})
    ).resolves.toMatchObject({ strategies: [{ vertexStudy: null }] });
    expect(sink.events).toEqual([]);
  });

  it("gives a read key the study verdict through list and get", async () => {
    const reader = clientFor({
      apiKeyAccess: "read",
      requestSession: null,
      researchStudies: studiesRepository(async () => [
        { id: "triple-rsi", kind: "strategy-backtest", verdict: "no-edge" },
      ]),
      strategyLibrary: strategiesRepository(studyRows()),
    });
    const verdict = { kind: "strategy-backtest", verdict: "no-edge" };
    expect(
      (await reader.strategyLibrary.list({})).strategies.find(
        (row) => row.slug === "triple-rsi"
      )?.vertexStudy
    ).toEqual(verdict);
    expect(
      (await reader.strategyLibrary.get({ id: "s-triple" })).strategy
        .vertexStudy
    ).toEqual(verdict);
  });

  it("still lists when the lookup fails and reports one storage-error event", async () => {
    const sink = eventSink();
    const client = clientFor({
      researchStudies: studiesRepository(() =>
        Promise.reject(new DatabasePersistenceError("research study read"))
      ),
      semanticEvents: sink.port,
      strategyLibrary: strategiesRepository(studyRows()),
    });
    const listed = await client.strategyLibrary.list({});
    expect(listed.strategies.map((row) => row.vertexStudy)).toEqual([
      null,
      null,
    ]);
    expect(sink.events).toHaveLength(1);
    expect(sink.events[0]).toMatchObject({
      action: "studyVerdicts",
      attributes: { candidates: 1 },
      correlation: {
        procedure: "strategyLibrary.list",
        requestId: "request-1",
      },
      entityType: "research-study",
      errorCategory: "storage-error",
      name: "vertex.strategyLibrary.studyVerdicts",
      outcome: "failure",
      source: "api",
    });
  });

  it("reports a missing study store on get and still returns the strategy", async () => {
    const sink = eventSink();
    const span: SpanHandle = {
      addEvent: () => undefined,
      correlation: { requestId: "request-1", traceId: "trace-1" },
      recordMetric: () => undefined,
    };
    const client = clientFor({
      semanticEvents: sink.port,
      span,
      strategyLibrary: strategiesRepository(studyRows()),
    });
    const detail = await client.strategyLibrary.get({ id: "s-triple" });
    expect(detail.strategy.vertexStudy).toBeNull();
    expect(sink.events.map((event) => event.errorCategory)).toEqual([
      "repository-missing",
    ]);
    // The span's correlation stays next to the procedure and request id.
    expect(sink.events[0]?.correlation).toMatchObject({
      procedure: "strategyLibrary.get",
      requestId: "request-1",
      traceId: "trace-1",
    });
  });

  it("never fails the request when reporting fails or no event sink is set", async () => {
    const failing = () =>
      studiesRepository(() => Promise.reject(new Error("down")));
    for (const semanticEvents of [eventSink(true).port, undefined]) {
      const client = clientFor({
        researchStudies: failing(),
        strategyLibrary: strategiesRepository(studyRows()),
        ...(semanticEvents === undefined ? {} : { semanticEvents }),
      });
      expect((await client.strategyLibrary.list({})).strategies).toHaveLength(
        2
      );
    }
  });
});

describe("strategyLibrary procedures", () => {
  it("requires an operator session", async () => {
    const repository = strategiesRepository([strategyRow()]);
    await expectCode(
      clientFor({
        requestSession: null,
        strategyLibrary: repository,
      }).strategyLibrary.list({}),
      "UNAUTHORIZED",
      401
    );
    await expectCode(
      clientFor({
        requestSession: session("outsider@domain.test"),
        strategyLibrary: repository,
      }).strategyLibrary.create({ kind: "python", name: "x" }),
      "FORBIDDEN",
      403
    );
    return expect(repository.create).not.toHaveBeenCalled();
  });

  it("lists with filters and sorts by the latest linked backtest's derived Sharpe", async () => {
    const rows = [
      strategyRow({ id: "s-none", name: "No backtests" }),
      strategyRow({ backtestCount: 1, id: "s-down", name: "Falling" }),
      strategyRow({ backtestCount: 2, id: "s-up", name: "Rising" }),
    ];
    const repository = strategiesRepository(rows);
    const client = clientFor({ strategyLibrary: repository });
    const result = await client.strategyLibrary.list({
      favorite: false,
      search: "regime",
      section: null,
      sort: "sharpe",
      status: "researching",
      tag: " quantjourney ",
    });
    expect(repository.list).toHaveBeenCalledWith({
      favorite: false,
      search: "regime",
      section: null,
      status: "researching",
      tag: "quantjourney",
    });
    expect(repository.latestBacktests).toHaveBeenCalledWith(["s-down", "s-up"]);
    expect(result.strategies.map((row) => row.id)).toEqual([
      "s-up",
      "s-down",
      "s-none",
    ]);
    expect(result.strategies[0]?.latestBacktest).toMatchObject({ id: "bt-up" });
    return expect(result.strategies[2]?.latestBacktest).toBeNull();
  });

  it("returns the priority and the external claim and lists high priority first", async () => {
    const rows = [
      strategyRow({ backtestCount: 2, id: "s-up", name: "Rising" }),
      strategyRow({
        externalValidation: claim,
        id: "s-claim",
        name: "Volume spike breakout",
        priority: "high",
        updatedAt: at,
      }),
      strategyRow({ id: "s-new", name: "Newest", updatedAt: later }),
    ];
    const client = clientFor({ strategyLibrary: strategiesRepository(rows) });
    for (const sort of ["updated", "name", "sharpe", "return"] as const) {
      const listed = await client.strategyLibrary.list({ sort });
      expect(listed.strategies[0]?.id, sort).toBe("s-claim");
    }
    const { strategies } = await client.strategyLibrary.list({});
    expect(strategies.map((row) => row.id)).toEqual([
      "s-claim",
      "s-new",
      "s-up",
    ]);
    expect(strategies[0]).toMatchObject({
      externalValidation: claim,
      priority: "high",
    });
    expect(strategies[1]).toMatchObject({
      externalValidation: null,
      priority: "normal",
    });
    const found = await client.strategyLibrary.get({ id: "s-claim" });
    expect(found.strategy.priority).toBe("high");
    expect(found.strategy.externalValidation).toEqual(claim);
    // The output is a copy: it shares no reference with the repository row.
    expect(found.strategy.externalValidation).not.toBe(claim);
    const plain = await client.strategyLibrary.get({ id: "s-up" });
    expect(plain.strategy.priority).toBe("normal");
    return expect(plain.strategy.externalValidation).toBeNull();
  });

  it("reports missing tables or columns and invalid stored values as a typed storage error", async () => {
    const repository = strategiesRepository([strategyRow()]);
    const client = clientFor({ strategyLibrary: repository });
    const message =
      /^Strategy library storage request failed at \d\d:\d\d UTC\. Its tables or columns can be missing, or a stored value can be invalid: apply the pending strategy-library migrations \(0019, 0065\)\. Reload to check whether a change was saved\.$/u;
    repository.list.mockRejectedValueOnce(
      new DatabasePersistenceError("strategies read")
    );
    await expectCode(
      client.strategyLibrary.list({}),
      "STORAGE_ERROR",
      503,
      message
    );
    repository.get.mockRejectedValueOnce(
      new DatabasePersistenceError(
        "strategy s-hmm read (stored priority must be one of normal, high)"
      )
    );
    return await expectCode(
      client.strategyLibrary.get({ id: "s-hmm" }),
      "STORAGE_ERROR",
      503,
      message
    );
  });

  it("accepts and rejects the priority and the external claim on create and update", async () => {
    const repository = strategiesRepository([
      strategyRow({ externalValidation: claim, priority: "high" }),
    ]);
    const client = clientFor({ strategyLibrary: repository });
    expect(
      await client.strategyLibrary.create({ kind: "python", name: "Plain" })
    ).toMatchObject({ externalValidation: null, priority: "normal" });
    expect(
      await client.strategyLibrary.create({
        externalValidation: claim,
        kind: "python",
        name: "Claimed",
        priority: "high",
      })
    ).toMatchObject({ externalValidation: claim, priority: "high" });
    expect(repository.create).toHaveBeenLastCalledWith({
      externalValidation: claim,
      kind: "python",
      name: "Claimed",
      priority: "high",
    });
    expect(
      await client.strategyLibrary.update({
        externalValidation: null,
        id: "s-hmm",
      })
    ).toMatchObject({ externalValidation: null, priority: "high" });
    expect(repository.update).toHaveBeenLastCalledWith({
      externalValidation: null,
      id: "s-hmm",
    });
    expect(
      await client.strategyLibrary.update({ id: "s-hmm", priority: "normal" })
    ).toMatchObject({ priority: "normal" });
    expect(repository.update).toHaveBeenLastCalledWith({
      id: "s-hmm",
      priority: "normal",
    });
    const metric = { label: "Rank", value: "1" };
    const invalid: Record<string, unknown>[] = [
      { priority: "urgent" },
      { externalValidation: { ...claim, sourceUrl: "http://youtu.be/x" } },
      { externalValidation: { ...claim, sourceUrl: "not a url" } },
      {
        externalValidation: {
          ...claim,
          sourceUrl: `https://x.test/${"a".repeat(300)}`,
        },
      },
      { externalValidation: { ...claim, sourceTitle: " " } },
      { externalValidation: { ...claim, sourceTitle: "t".repeat(201) } },
      { externalValidation: { ...claim, sourceAuthor: "a".repeat(121) } },
      { externalValidation: { ...claim, publishedOn: "24.09.2026" } },
      { externalValidation: { ...claim, publishedOn: "2026-02-30" } },
      { externalValidation: { ...claim, claimedMethod: "m".repeat(1001) } },
      { externalValidation: { ...claim, claimedMetrics: [] } },
      {
        externalValidation: {
          ...claim,
          claimedMetrics: Array.from({ length: 13 }, () => metric),
        },
      },
      {
        externalValidation: {
          ...claim,
          claimedMetrics: [{ ...metric, unit: "R" }],
        },
      },
      {
        externalValidation: {
          ...claim,
          claimedMetrics: [{ label: "l".repeat(61), value: "1" }],
        },
      },
      {
        externalValidation: {
          ...claim,
          claimedMetrics: [{ label: "Rank", value: "v".repeat(81) }],
        },
      },
      { externalValidation: { ...claim, validatedByVertex: true } },
      { externalValidation: { sourceUrl: claim.sourceUrl } },
    ];
    const calls = repository.create.mock.calls.length;
    for (const fields of invalid) {
      await expectCode(
        client.strategyLibrary.create({
          kind: "python",
          name: "x",
          ...fields,
        } as never),
        "BAD_REQUEST",
        400
      );
      await expectCode(
        client.strategyLibrary.update({ id: "s-hmm", ...fields } as never),
        "BAD_REQUEST",
        400
      );
    }
    expect(repository.create.mock.calls).toHaveLength(calls);
    repository.update.mockRejectedValueOnce(
      new InvalidRepositoryInputError(
        "externalValidation.claimedMethod must not contain control characters"
      )
    );
    return await expectCode(
      client.strategyLibrary.update({
        externalValidation: { ...claim, claimedMethod: "line\nbreak" },
        id: "s-hmm",
      }),
      "VALIDATION_ERROR",
      422,
      "externalValidation.claimedMethod must not contain control characters"
    );
  });

  it("creates, updates, saves and removes presets, and maps failures", async () => {
    const repository = strategiesRepository([strategyRow()]);
    const client = clientFor({ strategyLibrary: repository });
    expect(
      await client.strategyLibrary.create({
        kind: "native",
        name: "New idea",
        section: " ",
      })
    ).toMatchObject({ id: "s-new", kind: "native" });
    expect(repository.create).toHaveBeenCalledWith({
      kind: "native",
      name: "New idea",
      section: null,
    });
    expect(
      await client.strategyLibrary.update({ favorite: true, id: "s-hmm" })
    ).toMatchObject({ favorite: true });
    await expectCode(
      client.strategyLibrary.update({ favorite: true, id: "nope" }),
      "NOT_FOUND",
      404
    );
    await expectCode(
      client.strategyLibrary.update({ id: "s-hmm" }),
      "BAD_REQUEST",
      400
    );
    expect(
      await client.strategyLibrary.presets.save({
        name: "slow",
        strategyId: "s-hmm",
        values: { lookback: 50 },
      })
    ).toMatchObject({ name: "slow", values: { lookback: 50 } });
    await expectCode(
      client.strategyLibrary.presets.save({
        name: "x",
        strategyId: "s-hmm",
        values: { lookback: 1 },
      }),
      "VALIDATION_ERROR",
      422,
      "values.lookback must be at least 5"
    );
    await expectCode(
      client.strategyLibrary.presets.save({
        name: "x",
        strategyId: "missing",
        values: { lookback: 9 },
      }),
      "NOT_FOUND",
      404
    );
    expect(
      await client.strategyLibrary.presets.remove({
        id: "p-1",
        strategyId: "s-hmm",
      })
    ).toEqual({ removed: true });
    await expectCode(
      client.strategyLibrary.presets.remove({ id: "p-2", strategyId: "s-hmm" }),
      "NOT_FOUND",
      404
    );
    repository.create.mockRejectedValueOnce(
      new InvalidRepositoryInputError("params[0].default must be at most 250")
    );
    return await expectCode(
      client.strategyLibrary.create({
        kind: "python",
        name: "x",
        params: [{ name: "a" }],
      }),
      "VALIDATION_ERROR",
      422,
      "params[0].default must be at most 250"
    );
  });

  it("links recorded backtests to a strategy and returns them from get with task titles", async () => {
    const backtests = memoryBacktests();
    const repository = strategiesRepository([
      strategyRow({ backtestCount: 1 }),
    ]);
    const client = clientFor({
      backtestResults: backtests,
      strategyLibrary: repository,
    });
    const recorded = await client.agentOps.backtests.record({
      dataSource: "fixture",
      instruments: "SPY",
      periodEnd: "2024-01-10",
      periodStart: "2024-01-01",
      strategy: "hmm v1",
      strategyId: "s-hmm",
      taskId: "task-1",
    });
    expect(recorded.strategyId).toBe("s-hmm");
    expect(
      (await client.agentOps.backtests.list({ strategyId: "s-hmm" })).backtests
    ).toHaveLength(1);
    expect(backtests.list).toHaveBeenLastCalledWith({ strategyId: "s-hmm" });
    const detail = await client.strategyLibrary.get({ id: "s-hmm" });
    expect(detail.presets).toEqual([
      expect.objectContaining({ name: "fast", values: { lookback: 10 } }),
    ]);
    expect(detail.backtests).toEqual([
      expect.objectContaining({
        id: recorded.id,
        strategyId: "s-hmm",
        taskTitle: "Backtest HMM",
      }),
    ]);
    return await expectCode(
      client.strategyLibrary.get({ id: "missing" }),
      "NOT_FOUND",
      404
    );
  });

  it("lets a read key list and get but refuses every write; a write key may write", async () => {
    const repository = strategiesRepository([strategyRow()]);
    const reader = clientFor({
      apiKeyAccess: "read",
      requestSession: null,
      strategyLibrary: repository,
    });
    expect((await reader.strategyLibrary.list({})).strategies).toHaveLength(1);
    // Read keys see the study verdict field (owner decision 2026-11-13).
    expect(
      (await reader.strategyLibrary.list({})).strategies[0]
    ).toHaveProperty("vertexStudy", null);
    expect(
      (await reader.strategyLibrary.get({ id: "s-hmm" })).strategy.id
    ).toBe("s-hmm");
    await expectCode(
      reader.strategyLibrary.create({ kind: "python", name: "x" }),
      "FORBIDDEN",
      403,
      "This API key is read-only"
    );
    await expectCode(
      reader.strategyLibrary.update({ favorite: true, id: "s-hmm" }),
      "FORBIDDEN",
      403,
      "This API key is read-only"
    );
    await expectCode(
      reader.strategyLibrary.presets.save({
        name: "x",
        strategyId: "s-hmm",
        values: { a: 1 },
      }),
      "FORBIDDEN",
      403,
      "This API key is read-only"
    );
    await expectCode(
      reader.strategyLibrary.presets.remove({ id: "p-1", strategyId: "s-hmm" }),
      "FORBIDDEN",
      403,
      "This API key is read-only"
    );
    expect(repository.create).not.toHaveBeenCalled();
    expect(repository.update).not.toHaveBeenCalled();
    const writer = clientFor({
      apiKeyAccess: "write",
      requestSession: null,
      strategyLibrary: repository,
    });
    return expect(
      await writer.strategyLibrary.create({ kind: "python", name: "x" })
    ).toMatchObject({ id: "s-new" });
  });
});

describe("strategy MCP tools", () => {
  it("registers read and write strategy tools against strategyLibrary procedures", () => {
    const tools = new Map(
      listMcpTools().map((tool) => [tool["name"] as string, tool])
    );
    const expected = [
      ["strategies_list", "strategyLibrary/list", true],
      ["strategies_get", "strategyLibrary/get", true],
      ["strategies_create", "strategyLibrary/create", false],
      ["strategies_update", "strategyLibrary/update", false],
      ["strategy_presets_save", "strategyLibrary/presets/save", false],
    ] as const;

    for (const [name, procedure, readOnly] of expected) {
      expect(MCP_TOOLS.find((tool) => tool.name === name)).toMatchObject({
        procedure,
        readOnly,
      });
      expect(
        (tools.get(name)!["annotations"] as { readOnlyHint: boolean })
          .readOnlyHint
      ).toBe(readOnly);
    }
  });

  it("validates arguments, forwards them and surfaces read-key refusals", async () => {
    const call = vi.fn(async () => ({
      ok: true as const,
      value: { strategies: [] },
    }));
    expect(
      (
        await callMcpTool(
          "strategies_list",
          { sort: "best" },
          call as unknown as CallProcedure
        )
      )["isError"]
    ).toBe(true);
    expect(call).not.toHaveBeenCalled();
    await callMcpTool(
      "strategies_list",
      { favorite: true, sort: "sharpe" },
      call as unknown as CallProcedure
    );
    expect(call).toHaveBeenCalledWith("strategyLibrary/list", {
      favorite: true,
      sort: "sharpe",
    });
    await callMcpTool(
      "strategy_presets_save",
      { name: "fast", strategyId: "s-hmm", values: { lookback: 10 } },
      call as unknown as CallProcedure
    );
    expect(call).toHaveBeenLastCalledWith("strategyLibrary/presets/save", {
      name: "fast",
      strategyId: "s-hmm",
      values: { lookback: 10 },
    });
    const refused: CallProcedure = async () => ({
      code: "FORBIDDEN",
      message: "This API key is read-only",
      ok: false,
      status: 403,
    });
    return expect(
      await callMcpTool(
        "strategies_update",
        { favorite: true, id: "s-hmm" },
        refused
      )
    ).toMatchObject({
      content: [{ text: "FORBIDDEN (403): This API key is read-only" }],
      isError: true,
    });
  });

  it("breaks equal-metric ties by strategy name and handles DTE and null metadata in horizon alignment", () => {
    const sharedBacktest = {
      cagr: 0.1,
      createdAt: at,
      id: "bt-1",
      maxDrawdown: -0.04,
      sharpe: 1.5,
      totalReturn: 0.12,
    };
    const sorted = sortStrategies(
      [
        {
          id: "strat-zeta",
          latestBacktest: sharedBacktest,
          name: "Zeta",
          priority: "normal",
          updatedAt: at,
        },
        {
          id: "strat-alpha",
          latestBacktest: sharedBacktest,
          name: "Alpha",
          priority: "normal",
          updatedAt: at,
        },
      ],
      "sharpe"
    );
    expect(sorted.map((item) => item.name)).toEqual(["Alpha", "Zeta"]);

    const withDte = strategyHorizonAlignment({
      description: "Options strategy",
      name: "DTE Test",
      params: [
        { default: "not-a-number", name: "note" },
        { default: 45, name: "targetDte" },
      ],
      section: "options",
      slug: "dte-test",
      tags: ["options"],
    });
    expect(withDte).toBeDefined();

    const withNulls = strategyHorizonAlignment({
      description: null,
      name: "Null Metadata",
      params: null,
      section: null,
      slug: "null-metadata",
      tags: null,
    });
    expect(withNulls).toBeDefined();
  });
});
