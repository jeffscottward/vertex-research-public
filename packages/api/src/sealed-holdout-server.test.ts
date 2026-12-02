import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import {
  type BacktestRunRecord,
  type BacktestRunsRepository,
  DatabasePersistenceError,
  evaluateSealedHoldoutWindow,
  InvalidRepositoryInputError,
  type Repositories,
  SealedHoldoutAlreadyConsumedError,
  SealedHoldoutAlreadyExistsError,
  SealedHoldoutContaminatedError,
  SealedHoldoutNotConsumedError,
  type SealedHoldoutRecord,
  type SealedHoldoutRepository,
  SealedHoldoutWindowBlockedError,
} from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import { createRouterClient } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import { createApiContext } from "./server/context.ts";
import { handleApiRequest } from "./server/handler.ts";
import { appRouter } from "./server/router.ts";

const NOW = new Date("2026-12-02T12:00:00.000Z");
const SHA256_A = "a".repeat(64);
const API_KEY = "dfk_sealed_holdout_test_key";

const makeRecord = (
  overrides: Partial<SealedHoldoutRecord> = {}
): SealedHoldoutRecord => ({
  id: "sh-1",
  scope: "strategy",
  scopeKey: "strat-1",
  strategyId: "strat-1",
  taskId: null,
  instruments: "SPY",
  dataSource: "ibkr-daily",
  holdoutStart: "2024-01-01",
  holdoutEnd: "2025-12-31",
  status: "sealed",
  sealedAt: NOW,
  sealedBy: "owner",
  sealNotes: "Pre-registered holdout",
  specHash: null,
  trialCountAtConsume: null,
  consumedAt: null,
  consumedBy: null,
  consumedByTaskId: null,
  consumeNotes: null,
  resultBacktestId: null,
  verdict: null,
  verdictSummary: null,
  completedAt: null,
  ...overrides,
});

const makeBacktestInput = () => ({
  taskId: "task-1",
  strategyId: "strat-1",
  strategy: "Momentum V1",
  instruments: "SPY",
  periodStart: "2024-01-01",
  periodEnd: "2025-12-31",
  dataSource: "ibkr-daily",
});

const makeSession = (userId: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId },
  session: {
    createdAt: NOW,
    expiresAt: new Date("2026-12-03T12:00:00.000Z"),
    id: `session-${userId}`,
    ipAddress: null,
    updatedAt: NOW,
    userAgent: null,
    userId,
  },
  user: {
    createdAt: NOW,
    email: `${userId}@domain.test`,
    emailVerified: true,
    id: userId,
    image: null,
    name: userId,
    role: "member",
    status: "active",
    updatedAt: NOW,
  },
});

const createFakeRepository = (
  overrides: Partial<SealedHoldoutRepository> = {}
): SealedHoldoutRepository => {
  const rows = new Map<string, SealedHoldoutRecord>();
  let seq = 0;

  return {
    seal: async (input) => {
      for (const existing of rows.values()) {
        if (
          existing.scope === input.scope &&
          existing.scopeKey === input.scopeKey
        ) {
          throw new SealedHoldoutAlreadyExistsError(
            input.scope,
            input.scopeKey
          );
        }
      }
      const row = makeRecord({
        id: `sh-${++seq}`,
        scope: input.scope,
        scopeKey: input.scopeKey,
        strategyId: input.scope === "strategy" ? input.scopeKey : null,
        taskId: input.scope === "task" ? input.scopeKey : null,
        instruments: input.instruments,
        dataSource: input.dataSource,
        holdoutStart: input.holdoutStart,
        holdoutEnd: input.holdoutEnd,
        sealedBy: input.sealedBy,
        sealNotes: input.sealNotes ?? null,
      });
      rows.set(row.id, row);
      return row;
    },
    consume: async (input) => {
      const existing = rows.get(input.id);
      if (existing === undefined) return null;
      if (existing.status !== "sealed") {
        throw new SealedHoldoutAlreadyConsumedError(
          existing.id,
          existing.status
        );
      }
      const updated: SealedHoldoutRecord = {
        ...existing,
        status: "consumed",
        specHash: input.specHash,
        trialCountAtConsume: 7,
        consumedAt: NOW,
        consumedBy: input.consumedBy,
        consumedByTaskId: input.consumedByTaskId ?? null,
        consumeNotes: input.consumeNotes ?? null,
      };
      rows.set(updated.id, updated);
      return updated;
    },
    recordResult: async (input) => {
      const existing = rows.get(input.id);
      if (existing === undefined) return null;
      if (existing.status !== "consumed") {
        throw new SealedHoldoutNotConsumedError(existing.id, existing.status);
      }
      const backtestId = `bt-${++seq}`;
      const updated: SealedHoldoutRecord = {
        ...existing,
        status: "completed",
        resultBacktestId: backtestId,
        verdict: input.verdict,
        verdictSummary: input.verdictSummary ?? null,
        completedAt: NOW,
      };
      rows.set(updated.id, updated);
      return { holdout: updated, backtestId };
    },
    abandon: async (input) => {
      const existing = rows.get(input.id);
      if (existing === undefined) return null;
      if (existing.status !== "consumed") {
        throw new SealedHoldoutNotConsumedError(existing.id, existing.status);
      }
      const updated: SealedHoldoutRecord = {
        ...existing,
        status: "completed",
        verdict: "abandoned",
        verdictSummary: input.verdictSummary,
        completedAt: NOW,
      };
      rows.set(updated.id, updated);
      return updated;
    },
    get: async (id) => rows.get(id) ?? null,
    getByScope: async (scope, scopeKey) => {
      for (const row of rows.values()) {
        if (row.scope === scope && row.scopeKey === scopeKey) return row;
      }
      return null;
    },
    list: async (filters = {}) =>
      [...rows.values()]
        .filter(
          (row) =>
            (filters.scope === undefined || row.scope === filters.scope) &&
            (filters.status === undefined || row.status === filters.status)
        )
        .slice(0, filters.limit ?? 100),
    checkWindow: async (input) => {
      let found: SealedHoldoutRecord | null = null;
      for (const row of rows.values()) {
        if (row.scope === input.scope && row.scopeKey === input.scopeKey) {
          found = row;
          break;
        }
      }
      return evaluateSealedHoldoutWindow(
        found,
        input.periodStart,
        input.periodEnd
      );
    },
    ...overrides,
  };
};

interface ClientOptions {
  apiKey?: string;
  keyAccess?: "read" | "write";
  repository?: SealedHoldoutRepository;
  sessionUser?: string | null;
  extraRepositories?: Partial<Repositories>;
}

const buildContext = (request: Request, options: ClientOptions) => {
  const repositories: Repositories = {
    addresses: {} as Repositories["addresses"],
    adminUsers: {} as Repositories["adminUsers"],
    dashboard: {} as Repositories["dashboard"],
    featureItems: {} as Repositories["featureItems"],
    profiles: {} as Repositories["profiles"],
    userPreferences: {} as Repositories["userPreferences"],
    ...(options.repository === undefined
      ? {}
      : { sealedHoldout: options.repository }),
    ...options.extraRepositories,
  };
  const agentApiKeys = {
    authenticate: vi.fn(async (headers: Headers) => {
      if (headers.get("x-api-key") !== API_KEY) {
        throw new AuthAuthorizationError(
          AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
          401
        );
      }
      return {
        access: options.keyAccess ?? "write",
        apiKeyId: "key-1",
        email: "owner@domain.test",
        emailVerified: true,
        role: "member" as const,
        status: "active" as const,
        userId: "owner",
      };
    }),
  };
  const userId =
    options.sessionUser === undefined ? "owner" : options.sessionUser;
  return createApiContext(request, {
    agentApiKeys: agentApiKeys as never,
    agentViewerEmails: ["viewer@domain.test"],
    backtestRunsEngine: "nautilus",
    capabilities: {
      ai: false,
      analytics: false,
      emailDelivery: false,
      telemetryExport: false,
    },
    operatorEmails: ["owner@domain.test"],
    repositories,
    requireRole: vi.fn(async () => {
      if (userId === null) {
        throw new AuthAuthorizationError(
          AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
          401
        );
      }
      return makeSession(userId);
    }),
    requireSession: vi.fn(async () => {
      if (userId === null) {
        throw new AuthAuthorizationError(
          AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
          401
        );
      }
      return makeSession(userId);
    }),
  });
};

const httpClientFor = (options: ClientOptions) =>
  createApiClient({
    baseUrl: "https://darkfactory.localhost",
    fetch: async (request) => {
      if (options.apiKey !== undefined) {
        request.headers.set("x-api-key", options.apiKey);
      }
      const context = buildContext(request, options);
      const response = await handleApiRequest(request, context);
      return response ?? new Response("Not Found", { status: 404 });
    },
  });

const directClientFor = (options: ClientOptions) => {
  const request = new Request("https://darkfactory.localhost/api/orpc");
  return createRouterClient(appRouter, {
    context: buildContext(request, options),
  });
};

const expectOrpcCode = async (
  promise: Promise<unknown>,
  code: string
): Promise<void> => {
  try {
    await promise;
    expect.unreachable(`Expected ORPCError ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(ORPCError);
    expect((error as ORPCError<string, unknown>).code).toBe(code);
  }
};

describe("agentOps.sealedHoldout oRPC router", () => {
  it("runs the full one-shot lifecycle: seal -> checkWindow -> consume -> recordResult -> permanently blocked", async () => {
    const repo = createFakeRepository();
    const client = httpClientFor({ repository: repo });

    const before = await client.agentOps.sealedHoldout.checkWindow({
      scope: "strategy",
      scopeKey: "strat-1",
      periodStart: "2024-01-01",
      periodEnd: "2025-12-31",
    });
    expect(before).toEqual({
      allowed: true,
      reason: "no_holdout",
      holdout: null,
    });

    const sealed = await client.agentOps.sealedHoldout.seal({
      scope: "strategy",
      scopeKey: "strat-1",
      instruments: "SPY",
      dataSource: "ibkr-daily",
      holdoutStart: "2024-01-01",
      holdoutEnd: "2025-12-31",
      sealNotes: "Final unseen period",
    });
    expect(sealed.status).toBe("sealed");
    expect(sealed.sealedBy).toBe("owner");

    // Duplicate seal rejected
    await expectOrpcCode(
      client.agentOps.sealedHoldout.seal({
        scope: "strategy",
        scopeKey: "strat-1",
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "2024-01-01",
        holdoutEnd: "2025-12-31",
      }),
      "HOLDOUT_ALREADY_SEALED"
    );

    // Research-phase window check: disjoint allowed, overlapping blocked
    const disjoint = await client.agentOps.sealedHoldout.checkWindow({
      scope: "strategy",
      scopeKey: "strat-1",
      periodStart: "2020-01-01",
      periodEnd: "2023-12-31",
    });
    expect(disjoint.allowed).toBe(true);
    expect(disjoint.reason).toBe("disjoint_window");

    const blocked = await client.agentOps.sealedHoldout.checkWindow({
      scope: "strategy",
      scopeKey: "strat-1",
      periodStart: "2023-06-01",
      periodEnd: "2024-03-01",
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe("sealed_window_blocked");

    // Cannot record result before consuming
    await expectOrpcCode(
      client.agentOps.sealedHoldout.recordResult({
        id: sealed.id,
        verdict: "passed",
        backtest: makeBacktestInput(),
      }),
      "HOLDOUT_NOT_CONSUMED"
    );

    // One-shot consume
    const consumed = await client.agentOps.sealedHoldout.consume({
      id: sealed.id,
      specHash: SHA256_A,
      consumedByTaskId: "task-1",
      consumeNotes: "Frozen spec v1",
    });
    expect(consumed.status).toBe("consumed");
    expect(consumed.trialCountAtConsume).toBe(7);

    // Second consume permanently blocked
    await expectOrpcCode(
      client.agentOps.sealedHoldout.consume({
        id: sealed.id,
        specHash: SHA256_A,
      }),
      "HOLDOUT_ALREADY_CONSUMED"
    );

    // Record the ONE final holdout result
    const recorded = await client.agentOps.sealedHoldout.recordResult({
      id: sealed.id,
      verdict: "passed",
      verdictSummary: "Holdout Sharpe 1.32",
      backtest: makeBacktestInput(),
    });
    expect(recorded.holdout.status).toBe("completed");
    expect(recorded.holdout.resultBacktestId).toBe(recorded.backtestId);

    // Second result attempt blocked
    await expectOrpcCode(
      client.agentOps.sealedHoldout.recordResult({
        id: sealed.id,
        verdict: "passed",
        backtest: makeBacktestInput(),
      }),
      "HOLDOUT_NOT_CONSUMED"
    );

    // Post-completion checkWindow reports completed_retest_blocked
    const after = await client.agentOps.sealedHoldout.checkWindow({
      scope: "strategy",
      scopeKey: "strat-1",
      periodStart: "2024-06-01",
      periodEnd: "2024-12-31",
    });
    expect(after.allowed).toBe(false);
    expect(after.reason).toBe("completed_retest_blocked");

    // Reads: get, getByScope, list
    expect(
      (await client.agentOps.sealedHoldout.get({ id: sealed.id })).holdout.id
    ).toBe(sealed.id);
    expect(
      (
        await client.agentOps.sealedHoldout.getByScope({
          scope: "strategy",
          scopeKey: "strat-1",
        })
      ).holdout?.id
    ).toBe(sealed.id);
    expect(
      (
        await client.agentOps.sealedHoldout.getByScope({
          scope: "task",
          scopeKey: "missing",
        })
      ).holdout
    ).toBeNull();
    expect(
      (
        await client.agentOps.sealedHoldout.list({
          scope: "strategy",
          status: "completed",
          limit: 10,
        })
      ).holdouts
    ).toHaveLength(1);
    expect(
      (await client.agentOps.sealedHoldout.list({})).holdouts
    ).toHaveLength(1);
  });

  it("supports abandon on a consumed holdout and enforces NOT_FOUND on missing ids", async () => {
    const repo = createFakeRepository();
    const client = httpClientFor({ repository: repo });

    const sealed = await client.agentOps.sealedHoldout.seal({
      scope: "task",
      scopeKey: "task-1",
      instruments: "QQQ",
      dataSource: "polygon",
      holdoutStart: "2024-01-01",
      holdoutEnd: "2025-12-31",
    });
    await client.agentOps.sealedHoldout.consume({
      id: sealed.id,
      specHash: SHA256_A,
    });

    const abandoned = await client.agentOps.sealedHoldout.abandon({
      id: sealed.id,
      verdictSummary: "Vendor data gap aborted final holdout run",
    });
    expect(abandoned.status).toBe("completed");
    expect(abandoned.verdict).toBe("abandoned");

    await expectOrpcCode(
      client.agentOps.sealedHoldout.get({ id: "missing" }),
      "NOT_FOUND"
    );
    await expectOrpcCode(
      client.agentOps.sealedHoldout.consume({
        id: "missing",
        specHash: SHA256_A,
      }),
      "NOT_FOUND"
    );
    await expectOrpcCode(
      client.agentOps.sealedHoldout.recordResult({
        id: "missing",
        verdict: "failed",
        backtest: { ...makeBacktestInput(), strategyId: null },
      }),
      "NOT_FOUND"
    );
    await expectOrpcCode(
      client.agentOps.sealedHoldout.abandon({
        id: "missing",
        verdictSummary: "reason",
      }),
      "NOT_FOUND"
    );
  });

  it("enforces read/write access controls for read-only keys, agent viewers, and unconfigured storage", async () => {
    const repo = createFakeRepository();
    const writeKeyClient = httpClientFor({
      repository: repo,
      apiKey: API_KEY,
      keyAccess: "write",
    });
    const readKeyClient = httpClientFor({
      repository: repo,
      apiKey: API_KEY,
      keyAccess: "read",
    });
    const viewerDirectClient = directClientFor({
      repository: repo,
      sessionUser: "viewer",
    });
    const noStorageClient = httpClientFor({});

    const sealed = await writeKeyClient.agentOps.sealedHoldout.seal({
      scope: "strategy",
      scopeKey: "strat-1",
      instruments: "SPY",
      dataSource: "ibkr-daily",
      holdoutStart: "2024-01-01",
      holdoutEnd: "2025-12-31",
    });

    // Read-access API key can call all read procedures, blocked on writes
    expect(
      (await readKeyClient.agentOps.sealedHoldout.get({ id: sealed.id }))
        .holdout.id
    ).toBe(sealed.id);
    expect(
      (
        await readKeyClient.agentOps.sealedHoldout.getByScope({
          scope: "strategy",
          scopeKey: "strat-1",
        })
      ).holdout?.id
    ).toBe(sealed.id);
    expect(
      (await readKeyClient.agentOps.sealedHoldout.list({})).holdouts
    ).toHaveLength(1);
    expect(
      (
        await readKeyClient.agentOps.sealedHoldout.checkWindow({
          scope: "strategy",
          scopeKey: "strat-1",
          periodStart: "2024-01-01",
          periodEnd: "2024-06-01",
        })
      ).allowed
    ).toBe(false);

    await expectOrpcCode(
      readKeyClient.agentOps.sealedHoldout.consume({
        id: sealed.id,
        specHash: SHA256_A,
      }),
      "FORBIDDEN"
    );

    // Direct router call by read-only viewer hits defense-in-depth requireWriteAccess
    await expectOrpcCode(
      viewerDirectClient.agentOps.sealedHoldout.seal({
        scope: "strategy",
        scopeKey: "strat-2",
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "2024-01-01",
        holdoutEnd: "2025-12-31",
      }),
      "FORBIDDEN"
    );
    await expectOrpcCode(
      viewerDirectClient.agentOps.sealedHoldout.consume({
        id: sealed.id,
        specHash: SHA256_A,
      }),
      "FORBIDDEN"
    );
    await expectOrpcCode(
      viewerDirectClient.agentOps.sealedHoldout.recordResult({
        id: sealed.id,
        verdict: "passed",
        backtest: makeBacktestInput(),
      }),
      "FORBIDDEN"
    );
    await expectOrpcCode(
      viewerDirectClient.agentOps.sealedHoldout.abandon({
        id: sealed.id,
        verdictSummary: "nope",
      }),
      "FORBIDDEN"
    );

    // Missing repository throws STORAGE_ERROR
    await expectOrpcCode(
      noStorageClient.agentOps.sealedHoldout.list({}),
      "STORAGE_ERROR"
    );
  });

  it("maps every repository domain and persistence error to the exact oRPC error code", async () => {
    const throwingClient = (error: unknown) =>
      directClientFor({
        repository: createFakeRepository({
          seal: async () => {
            throw error;
          },
          consume: async () => {
            throw error;
          },
          recordResult: async () => {
            throw error;
          },
          abandon: async () => {
            throw error;
          },
          get: async () => {
            throw error;
          },
          getByScope: async () => {
            throw error;
          },
          list: async () => {
            throw error;
          },
          checkWindow: async () => {
            throw error;
          },
        }),
      });

    await expectOrpcCode(
      throwingClient(
        new InvalidRepositoryInputError("bad")
      ).agentOps.sealedHoldout.seal({
        scope: "strategy",
        scopeKey: "strat-1",
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "2024-01-01",
        holdoutEnd: "2025-12-31",
      }),
      "VALIDATION_ERROR"
    );
    await expectOrpcCode(
      throwingClient(
        new SealedHoldoutContaminatedError("strategy", "strat-1")
      ).agentOps.sealedHoldout.seal({
        scope: "strategy",
        scopeKey: "strat-1",
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "2024-01-01",
        holdoutEnd: "2025-12-31",
      }),
      "HOLDOUT_CONTAMINATED"
    );
    await expectOrpcCode(
      throwingClient(
        new SealedHoldoutWindowBlockedError("blocked")
      ).agentOps.sealedHoldout.recordResult({
        id: "sh-1",
        verdict: "passed",
        backtest: makeBacktestInput(),
      }),
      "HOLDOUT_WINDOW_BLOCKED"
    );
    await expectOrpcCode(
      throwingClient(
        new DatabasePersistenceError("db down")
      ).agentOps.sealedHoldout.get({
        id: "sh-1",
      }),
      "STORAGE_ERROR"
    );
    await expectOrpcCode(
      throwingClient(
        new DatabasePersistenceError("db down")
      ).agentOps.sealedHoldout.getByScope({
        scope: "strategy",
        scopeKey: "strat-1",
      }),
      "STORAGE_ERROR"
    );
    await expectOrpcCode(
      throwingClient(
        new DatabasePersistenceError("db down")
      ).agentOps.sealedHoldout.list({}),
      "STORAGE_ERROR"
    );
    await expectOrpcCode(
      throwingClient(
        new DatabasePersistenceError("db down")
      ).agentOps.sealedHoldout.checkWindow({
        scope: "strategy",
        scopeKey: "strat-1",
        periodStart: "2024-01-01",
        periodEnd: "2024-12-31",
      }),
      "STORAGE_ERROR"
    );
    await expectOrpcCode(
      throwingClient(
        new DatabasePersistenceError("db down")
      ).agentOps.sealedHoldout.abandon({
        id: "sh-1",
        verdictSummary: "reason",
      }),
      "STORAGE_ERROR"
    );
    await expect(
      throwingClient(new Error("unexpected")).agentOps.sealedHoldout.consume({
        id: "sh-1",
        specHash: SHA256_A,
      })
    ).rejects.toThrow("unexpected");
  });

  it("blocks backtestRuns.submit when overlapping a sealed holdout (preflight and DB trigger)", async () => {
    const repo = createFakeRepository();
    await repo.seal({
      scope: "strategy",
      scopeKey: "strat-1",
      instruments: "SPY",
      dataSource: "ibkr-daily",
      holdoutStart: "2024-01-01",
      holdoutEnd: "2025-12-31",
      sealedBy: "owner",
    });

    const createdRuns: BacktestRunRecord[] = [];
    const fakeRuns: Partial<BacktestRunsRepository> = {
      create: vi.fn(async (input) => {
        const record: BacktestRunRecord = {
          id: "run-1",
          status: "queued",
          strategyId: input.strategyId,
          strategyRevision: input.strategyRevision,
          strategySnapshot: input.strategySnapshot,
          spec: input.spec,
          engineVersion: input.engineVersion,
          requestedBy: input.requestedBy,
          error: null,
          report: null,
          createdAt: NOW,
          startedAt: null,
          finishedAt: null,
        };
        createdRuns.push(record);
        return record;
      }),
    };
    const fakeStrategies = {
      get: vi.fn(async (id: string) => ({
        strategy: {
          id,
          slug: "momentum-v1",
          name: "Momentum V1",
          kind: "native" as const,
          params: [],
          sourceRef: null,
          updatedAt: NOW,
        },
      })),
    } as unknown as NonNullable<Repositories["strategyLibrary"]>;
    const fakeMarketBars = {} as NonNullable<Repositories["marketBars"]>;

    const client = directClientFor({
      repository: repo,
      extraRepositories: {
        backtestRuns: fakeRuns as BacktestRunsRepository,
        marketBars: fakeMarketBars,
        strategyLibrary: fakeStrategies,
      },
    });

    // Overlapping holdout blocked at preflight
    await expectOrpcCode(
      client.backtestRuns.submit({
        from: "2023-06-01",
        rule: { fast: 10, kind: "smaCross", slow: 30 },
        strategyId: "strat-1",
        symbol: "SPY",
        timeframe: "1d",
        to: "2024-03-01",
      }),
      "VALIDATION_ERROR"
    );
    expect(createdRuns).toHaveLength(0);

    // Disjoint in-sample window succeeds
    const okRun = await client.backtestRuns.submit({
      from: "2020-01-01",
      rule: { fast: 10, kind: "smaCross", slow: 30 },
      strategyId: "strat-1",
      symbol: "SPY",
      timeframe: "1d",
      to: "2023-12-31",
    });
    expect(okRun.id).toBe("run-1");

    const raceClient = directClientFor({
      extraRepositories: {
        backtestRuns: {
          create: vi.fn(async () => {
            throw Object.assign(new Error("sealed_holdout_retest_blocked"), {
              code: "23505",
              constraint: "sealed_holdout_retest_blocked",
            });
          }),
        } as unknown as BacktestRunsRepository,
        marketBars: fakeMarketBars,
        strategyLibrary: fakeStrategies,
      },
    });
    await expectOrpcCode(
      raceClient.backtestRuns.submit({
        from: "2024-01-01",
        rule: { fast: 10, kind: "smaCross", slow: 30 },
        strategyId: "strat-1",
        symbol: "SPY",
        timeframe: "1d",
        to: "2025-12-31",
      }),
      "VALIDATION_ERROR"
    );

    const errorClient = directClientFor({
      extraRepositories: {
        backtestRuns: {
          create: vi.fn(async () => {
            throw new Error("disk full");
          }),
        } as unknown as BacktestRunsRepository,
        marketBars: fakeMarketBars,
        strategyLibrary: fakeStrategies,
      },
    });
    await expect(
      errorClient.backtestRuns.submit({
        from: "2020-01-01",
        rule: { fast: 10, kind: "smaCross", slow: 30 },
        strategyId: "strat-1",
        symbol: "SPY",
        timeframe: "1d",
        to: "2023-12-31",
      })
    ).rejects.toThrow("disk full");
  });

  it("surfaces a descriptive 409 CONFLICT on agentOps.backtests.record when blocked by a sealed holdout", async () => {
    const client = directClientFor({
      extraRepositories: {
        backtestResults: {
          record: vi.fn(async () => {
            throw new SealedHoldoutWindowBlockedError(
              "Backtest overlaps a sealed or completed final holdout"
            );
          }),
        } as unknown as NonNullable<Repositories["backtestResults"]>,
      },
    });
    try {
      await client.agentOps.backtests.record(makeBacktestInput());
      expect.unreachable("Expected CONFLICT");
    } catch (error) {
      expect(error).toBeInstanceOf(ORPCError);
      const orpc = error as ORPCError<string, unknown>;
      expect(orpc.code).toBe("CONFLICT");
      expect(orpc.message).toContain("sealed or completed final holdout");
    }
  });
});
