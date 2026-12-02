import type { SQL } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import {
  SEALED_HOLDOUT_ACTOR_MAX,
  SEALED_HOLDOUT_DATA_SOURCE_MAX,
  SEALED_HOLDOUT_INSTRUMENTS_MAX,
  SEALED_HOLDOUT_LIST_MAX,
  SEALED_HOLDOUT_NOTES_MAX,
  SEALED_HOLDOUT_RESULT_VERDICTS,
  SEALED_HOLDOUT_SCOPES,
  SEALED_HOLDOUT_STATUSES,
  SEALED_HOLDOUT_VERDICTS,
  sealedHoldoutLedger,
} from "../schema/index.ts";
import type { BacktestResultDraft } from "./backtest-results.ts";
import type { DatabaseExecutor } from "./client.ts";
import { createBacktestResultsRepository } from "./repositories.ts";
import {
  DatabasePersistenceError,
  InvalidRepositoryInputError,
} from "./repository-errors.ts";
import {
  createSealedHoldoutRepository,
  evaluateSealedHoldoutWindow,
  isSealedHoldoutRetestError,
  SealedHoldoutAlreadyConsumedError,
  SealedHoldoutAlreadyExistsError,
  SealedHoldoutContaminatedError,
  SealedHoldoutNotConsumedError,
  type SealedHoldoutRecord,
  SealedHoldoutWindowBlockedError,
  sealedHoldoutWindowsOverlap,
} from "./sealed-holdout.ts";

const NOW = new Date("2026-12-02T12:00:00.000Z");
const SHA256_A = "a".repeat(64);
const dialect = new PgDialect();

type Outcome = { reject: unknown } | { resolve: unknown };

interface Operation {
  forLock?: string;
  kind: "select" | "insert" | "update" | "execute";
  limit?: number;
  orderBy?: unknown[];
  query?: SQL;
  returning?: unknown;
  set?: Record<string, unknown>;
  table?: unknown;
  values?: unknown;
  where?: SQL;
}

const ok = (value: unknown): Outcome => ({ resolve: value });
const fail = (error: unknown): Outcome => ({ reject: error });

const createDouble = (outcomes: Outcome[] = []) => {
  const operations: Operation[] = [];
  let transactions = 0;

  const nextOutcome = (): Promise<unknown> => {
    const next = outcomes.shift();
    if (next === undefined) return Promise.resolve([]);
    if ("reject" in next) return Promise.reject(next.reject);
    return Promise.resolve(next.resolve);
  };

  const builder = (operation: Operation) => {
    operations.push(operation);
    const chain: Record<string, unknown> = {
      for: (mode: string) => {
        operation.forLock = mode;
        return chain;
      },
      from: (table: unknown) => {
        operation.table = table;
        return chain;
      },
      limit: (n: number) => {
        operation.limit = n;
        return chain;
      },
      orderBy: (...order: unknown[]) => {
        operation.orderBy = order;
        return chain;
      },
      returning: (columns: unknown) => {
        operation.returning = columns ?? true;
        return chain;
      },
      set: (values: Record<string, unknown>) => {
        operation.set = values;
        return chain;
      },
      then: (
        onFulfilled?: (rows: unknown) => unknown,
        onRejected?: (err: unknown) => unknown
      ) => nextOutcome().then(onFulfilled, onRejected),
      values: (values: unknown) => {
        operation.values = values;
        return chain;
      },
      where: (condition: SQL) => {
        operation.where = condition;
        return chain;
      },
    };
    return chain;
  };

  const database: Record<string, unknown> = {
    execute: (query: SQL) => {
      operations.push({ kind: "execute", query });
      return nextOutcome();
    },
    insert: (table: unknown) => builder({ kind: "insert", table }),
    select: () => builder({ kind: "select" }),
    transaction: async (work: (tx: unknown) => Promise<unknown>) => {
      transactions += 1;
      return await work(database);
    },
    update: (table: unknown) => builder({ kind: "update", table }),
  };

  return {
    database: database as unknown as DatabaseExecutor,
    operations,
    transactionCount: () => transactions,
  };
};

const makeRow = (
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
  sealedBy: "operator@vertex.test",
  sealNotes: null,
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

const pgError = (code: string, constraint?: string) =>
  Object.assign(new Error(`pg ${code}`), { code, constraint });

const baseBacktest = () => ({
  taskId: "task-1",
  strategyId: "strat-1",
  strategy: "Momentum V1",
  instruments: "SPY",
  periodStart: "2024-01-01",
  periodEnd: "2025-12-31",
  dataSource: "ibkr-daily",
});

describe("sealedHoldoutLedger schema & pure window helpers", () => {
  it("exposes expected schema constants, indexes, foreign keys, and checks", () => {
    expect(SEALED_HOLDOUT_SCOPES).toEqual(["strategy", "task"]);
    expect(SEALED_HOLDOUT_STATUSES).toEqual([
      "sealed",
      "consumed",
      "completed",
    ]);
    expect(SEALED_HOLDOUT_VERDICTS).toEqual([
      "passed",
      "failed",
      "inconclusive",
      "abandoned",
    ]);
    expect(SEALED_HOLDOUT_RESULT_VERDICTS).toEqual([
      "passed",
      "failed",
      "inconclusive",
    ]);
    expect(SEALED_HOLDOUT_INSTRUMENTS_MAX).toBe(500);
    expect(SEALED_HOLDOUT_DATA_SOURCE_MAX).toBe(300);
    expect(SEALED_HOLDOUT_ACTOR_MAX).toBe(200);
    expect(SEALED_HOLDOUT_NOTES_MAX).toBe(2000);
    expect(SEALED_HOLDOUT_LIST_MAX).toBe(200);

    const cfg = getTableConfig(sealedHoldoutLedger);
    expect(cfg.name).toBe("sealed_holdout_ledger");
    expect(cfg.indexes.map((i) => i.config.name).sort()).toEqual([
      "sealed_holdout_ledger_result_unique_idx",
      "sealed_holdout_ledger_scope_unique_idx",
      "sealed_holdout_ledger_status_idx",
      "sealed_holdout_ledger_strategy_idx",
    ]);
    expect(cfg.checks.map((c) => c.name).sort()).toEqual([
      "sealed_holdout_ledger_scope_check",
      "sealed_holdout_ledger_state_check",
      "sealed_holdout_ledger_window_check",
    ]);
    expect(cfg.foreignKeys).toHaveLength(4);
  });

  it("evaluates window overlaps and status-based guard reasons accurately", () => {
    expect(
      sealedHoldoutWindowsOverlap(
        "2023-01-01",
        "2023-12-31",
        "2024-01-01",
        "2025-12-31"
      )
    ).toBe(false);
    expect(
      sealedHoldoutWindowsOverlap(
        "2023-01-01",
        "2024-01-01",
        "2024-01-01",
        "2025-12-31"
      )
    ).toBe(true);
    expect(
      sealedHoldoutWindowsOverlap(
        "2026-01-01",
        "2026-12-31",
        "2024-01-01",
        "2025-12-31"
      )
    ).toBe(false);

    expect(
      evaluateSealedHoldoutWindow(null, "2024-01-01", "2024-06-01")
    ).toEqual({
      allowed: true,
      reason: "no_holdout",
      holdout: null,
    });

    const sealed = makeRow({ status: "sealed" });
    expect(
      evaluateSealedHoldoutWindow(sealed, "2022-01-01", "2023-12-31")
    ).toEqual({
      allowed: true,
      reason: "disjoint_window",
      holdout: sealed,
    });
    expect(
      evaluateSealedHoldoutWindow(sealed, "2023-06-01", "2024-02-01")
    ).toEqual({
      allowed: false,
      reason: "sealed_window_blocked",
      holdout: sealed,
    });

    const consumed = makeRow({ status: "consumed", specHash: SHA256_A });
    expect(
      evaluateSealedHoldoutWindow(consumed, "2024-01-01", "2025-12-31")
    ).toEqual({
      allowed: false,
      reason: "consumed_requires_holdout_record",
      holdout: consumed,
    });

    const completed = makeRow({
      status: "completed",
      specHash: SHA256_A,
      verdict: "passed",
      resultBacktestId: "bt-1",
    });
    expect(
      evaluateSealedHoldoutWindow(completed, "2024-01-01", "2025-12-31")
    ).toEqual({
      allowed: false,
      reason: "completed_retest_blocked",
      holdout: completed,
    });

    expect(
      isSealedHoldoutRetestError(
        pgError("23505", "sealed_holdout_retest_blocked")
      )
    ).toBe(true);
    expect(isSealedHoldoutRetestError(pgError("23505", "other"))).toBe(false);
    expect(isSealedHoldoutRetestError(new Error("boom"))).toBe(false);
  });
});

describe("createSealedHoldoutRepository", () => {
  it("seals strategy and task scopes, trims notes, and validates dates/bounds", async () => {
    const stratRow = makeRow({ sealNotes: "Pre-registered" });
    const taskRow = makeRow({
      id: "sh-2",
      scope: "task",
      scopeKey: "task-1",
      strategyId: null,
      taskId: "task-1",
    });
    const double = createDouble([ok([stratRow]), ok([taskRow])]);
    let seq = 0;
    const repo = createSealedHoldoutRepository(double.database, {
      now: () => NOW,
      generateId: () => `sh-${++seq}`,
    });

    const sealedStrat = await repo.seal({
      scope: "strategy",
      scopeKey: " strat-1 ",
      instruments: " SPY ",
      dataSource: " ibkr-daily ",
      holdoutStart: "2024-01-01",
      holdoutEnd: "2025-12-31",
      sealedBy: " operator@vertex.test ",
      sealNotes: " Pre-registered ",
    });
    expect(sealedStrat.id).toBe("sh-1");
    expect(double.operations[0]?.values).toMatchObject({
      scope: "strategy",
      scopeKey: "strat-1",
      strategyId: "strat-1",
      taskId: null,
      sealNotes: "Pre-registered",
    });

    const sealedTask = await repo.seal({
      scope: "task",
      scopeKey: "task-1",
      instruments: "QQQ",
      dataSource: "polygon",
      holdoutStart: "2024-01-01",
      holdoutEnd: "2025-12-31",
      sealedBy: "operator@vertex.test",
      sealNotes: "   ",
    });
    expect(sealedTask.taskId).toBe("task-1");
    expect(double.operations[1]?.values).toMatchObject({
      scope: "task",
      scopeKey: "task-1",
      strategyId: null,
      taskId: "task-1",
      sealNotes: null,
    });

    await expect(
      repo.seal({
        scope: "strategy",
        scopeKey: "   ",
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "2024-01-01",
        holdoutEnd: "2025-12-31",
        sealedBy: "op",
      })
    ).rejects.toThrow(InvalidRepositoryInputError);

    await expect(
      repo.seal({
        scope: "strategy",
        scopeKey: "strat-1",
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "2024/01/01",
        holdoutEnd: "2025-12-31",
        sealedBy: "op",
      })
    ).rejects.toThrow(InvalidRepositoryInputError);

    await expect(
      repo.seal({
        scope: "strategy",
        scopeKey: "strat-1",
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "0000-01-01",
        holdoutEnd: "2025-12-31",
        sealedBy: "op",
      })
    ).rejects.toThrow(InvalidRepositoryInputError);

    await expect(
      repo.seal({
        scope: "strategy",
        scopeKey: "strat-1",
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "2024-02-31",
        holdoutEnd: "2025-12-31",
        sealedBy: "op",
      })
    ).rejects.toThrow(InvalidRepositoryInputError);

    await expect(
      repo.seal({
        scope: "strategy",
        scopeKey: "strat-1",
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "2025-12-31",
        holdoutEnd: "2025-12-31",
        sealedBy: "op",
      })
    ).rejects.toThrow(InvalidRepositoryInputError);

    await expect(
      repo.seal({
        scope: "strategy",
        scopeKey: "strat-1",
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "2024-01-01",
        holdoutEnd: "2025-12-31",
        sealedBy: "op",
        sealNotes: "x".repeat(SEALED_HOLDOUT_NOTES_MAX + 1),
      })
    ).rejects.toThrow(InvalidRepositoryInputError);
  });

  it("maps seal Postgres constraint, contamination, FK, missing-row, and persistence errors", async () => {
    const double = createDouble([
      fail(pgError("23505", "sealed_holdout_ledger_scope_unique_idx")),
      fail(pgError("23514", "sealed_holdout_contaminated")),
      fail(pgError("23514", "sealed_holdout_ledger_window_check")),
      fail(pgError("23503", "sealed_holdout_ledger_strategy_id_fk")),
      fail(pgError("08006")),
      fail(new Error("raw-error")),
      ok([]),
    ]);
    const repo = createSealedHoldoutRepository(double.database, {
      now: () => NOW,
      generateId: () => "sh-1",
    });
    const input = {
      scope: "strategy" as const,
      scopeKey: "strat-1",
      instruments: "SPY",
      dataSource: "ibkr-daily",
      holdoutStart: "2024-01-01",
      holdoutEnd: "2025-12-31",
      sealedBy: "op",
    };

    await expect(repo.seal(input)).rejects.toThrow(
      SealedHoldoutAlreadyExistsError
    );
    await expect(repo.seal(input)).rejects.toThrow(
      SealedHoldoutContaminatedError
    );
    await expect(repo.seal(input)).rejects.toThrow(InvalidRepositoryInputError);
    await expect(repo.seal(input)).rejects.toThrow(InvalidRepositoryInputError);
    await expect(repo.seal(input)).rejects.toThrow(DatabasePersistenceError);
    await expect(repo.seal(input)).rejects.toThrow("raw-error");
    await expect(repo.seal(input)).rejects.toThrow(DatabasePersistenceError);
  });

  it("consumes once (strategy & task scope), captures trialCountAtConsume, and blocks re-consume", async () => {
    const sealedStrat = makeRow({ status: "sealed" });
    const consumedStrat = makeRow({
      status: "consumed",
      specHash: SHA256_A,
      trialCountAtConsume: 14,
      consumedAt: NOW,
      consumedBy: "operator@vertex.test",
    });
    const sealedTask = makeRow({
      id: "sh-2",
      scope: "task",
      scopeKey: "task-1",
      strategyId: null,
      taskId: "task-1",
      status: "sealed",
    });
    const consumedTask = makeRow({
      ...sealedTask,
      status: "consumed",
      specHash: SHA256_A,
      trialCountAtConsume: 3,
      consumedAt: NOW,
      consumedBy: "operator@vertex.test",
    });

    const double = createDouble([
      // 1. strategy consume (FOR UPDATE, advisory lock, count, update)
      ok([sealedStrat]),
      ok({ rows: [] }),
      ok([{ total: 14 }]),
      ok([consumedStrat]),
      // 2. task consume (FOR UPDATE, advisory lock, count, update)
      ok([sealedTask]),
      ok({ rows: [] }),
      ok([{ total: 3 }]),
      ok([consumedTask]),
      // 3. missing row
      ok([]),
      // 4. already consumed
      ok([consumedStrat]),
      // 5. unexpected 23505 without scopeInfo
      fail(pgError("23505", "some_unique")),
    ]);
    const repo = createSealedHoldoutRepository(double.database, {
      now: () => NOW,
      generateId: () => "unused",
    });

    const first = await repo.consume({
      id: "sh-1",
      specHash: SHA256_A,
      consumedBy: "operator@vertex.test",
      consumedByTaskId: "task-9",
      consumeNotes: "Final frozen check",
    });
    expect(first?.status).toBe("consumed");
    expect(first?.trialCountAtConsume).toBe(14);
    expect(double.operations[0]?.forLock).toBe("update");
    expect(double.operations[1]?.kind).toBe("execute");
    expect(dialect.sqlToQuery(double.operations[1]!.query!).sql).toContain(
      "pg_advisory_xact_lock"
    );

    const second = await repo.consume({
      id: "sh-2",
      specHash: SHA256_A,
      consumedBy: "operator@vertex.test",
    });
    expect(second?.trialCountAtConsume).toBe(3);

    expect(
      await repo.consume({
        id: "sh-missing",
        specHash: SHA256_A,
        consumedBy: "operator@vertex.test",
      })
    ).toBeNull();

    await expect(
      repo.consume({
        id: "sh-1",
        specHash: SHA256_A,
        consumedBy: "operator@vertex.test",
      })
    ).rejects.toThrow(SealedHoldoutAlreadyConsumedError);

    await expect(
      repo.consume({
        id: "sh-1",
        specHash: SHA256_A,
        consumedBy: "operator@vertex.test",
      })
    ).rejects.toThrow(SealedHoldoutWindowBlockedError);

    await expect(
      repo.consume({
        id: "sh-1",
        specHash: "not-a-sha256",
        consumedBy: "operator@vertex.test",
      })
    ).rejects.toThrow(InvalidRepositoryInputError);
  });

  it("atomically records one holdout result with transaction-local GUC and enforces scope/window checks", async () => {
    const consumedStrat = makeRow({
      status: "consumed",
      specHash: SHA256_A,
      trialCountAtConsume: 5,
      consumedAt: NOW,
      consumedBy: "operator@vertex.test",
    });
    const completedStrat = makeRow({
      ...consumedStrat,
      status: "completed",
      resultBacktestId: "bt-1",
      verdict: "passed",
      verdictSummary: "OOS Sharpe 1.15",
      completedAt: NOW,
    });
    const consumedTask = makeRow({
      id: "sh-2",
      scope: "task",
      scopeKey: "task-1",
      strategyId: null,
      taskId: "task-1",
      status: "consumed",
      specHash: SHA256_A,
      trialCountAtConsume: 2,
      consumedAt: NOW,
      consumedBy: "operator@vertex.test",
    });
    const completedTask = makeRow({
      ...consumedTask,
      status: "completed",
      resultBacktestId: "bt-2",
      verdict: "failed",
      completedAt: NOW,
    });

    const double = createDouble([
      // 1. strategy recordResult success: select FOR UPDATE, execute set_config, insert backtest, update holdout
      ok([consumedStrat]),
      ok({ rows: [] }),
      ok([{ id: "bt-1" }]),
      ok([completedStrat]),
      // 2. task recordResult success
      ok([consumedTask]),
      ok({ rows: [] }),
      ok([{ id: "bt-2" }]),
      ok([completedTask]),
      // 3. missing row
      ok([]),
      // 4. still sealed (not consumed)
      ok([makeRow({ status: "sealed" })]),
      // 5. strategy mismatch
      ok([consumedStrat]),
      // 6. task mismatch
      ok([consumedTask]),
      // 7. disjoint window
      ok([consumedStrat]),
      // 8. DB trigger raises sealed_holdout_retest_blocked
      ok([consumedStrat]),
      ok({ rows: [] }),
      fail(pgError("23505", "sealed_holdout_retest_blocked")),
    ]);

    let seq = 0;
    const repo = createSealedHoldoutRepository(double.database, {
      now: () => NOW,
      generateId: () => `bt-${++seq}`,
    });

    const outcome = await repo.recordResult({
      id: "sh-1",
      verdict: "passed",
      verdictSummary: "OOS Sharpe 1.15",
      backtest: baseBacktest(),
    });
    expect(outcome).toEqual({ holdout: completedStrat, backtestId: "bt-1" });
    const execOp = double.operations.find((op) => op.kind === "execute");
    expect(execOp?.query).toBeDefined();
    expect(dialect.sqlToQuery(execOp!.query!).sql).toContain(
      "vertex.sealed_holdout_id"
    );

    const taskOutcome = await repo.recordResult({
      id: "sh-2",
      verdict: "failed",
      backtest: { ...baseBacktest(), strategyId: null },
    });
    expect(taskOutcome?.backtestId).toBe("bt-2");

    expect(
      await repo.recordResult({
        id: "sh-missing",
        verdict: "passed",
        backtest: baseBacktest(),
      })
    ).toBeNull();

    await expect(
      repo.recordResult({
        id: "sh-1",
        verdict: "passed",
        backtest: baseBacktest(),
      })
    ).rejects.toThrow(SealedHoldoutNotConsumedError);

    await expect(
      repo.recordResult({
        id: "sh-1",
        verdict: "passed",
        backtest: { ...baseBacktest(), strategyId: "other-strat" },
      })
    ).rejects.toThrow(InvalidRepositoryInputError);

    await expect(
      repo.recordResult({
        id: "sh-2",
        verdict: "passed",
        backtest: { ...baseBacktest(), taskId: "other-task" },
      })
    ).rejects.toThrow(InvalidRepositoryInputError);

    await expect(
      repo.recordResult({
        id: "sh-1",
        verdict: "passed",
        backtest: {
          ...baseBacktest(),
          periodStart: "2022-01-01",
          periodEnd: "2023-12-31",
        },
      })
    ).rejects.toThrow(InvalidRepositoryInputError);

    await expect(
      repo.recordResult({
        id: "sh-1",
        verdict: "passed",
        backtest: baseBacktest(),
      })
    ).rejects.toThrow(SealedHoldoutWindowBlockedError);

    // Invalid backtest payload caught before DB transaction
    await expect(
      repo.recordResult({
        id: "sh-1",
        verdict: "passed",
        backtest: {
          ...baseBacktest(),
          periodStart: "2025-12-31",
          periodEnd: "2024-01-01",
        },
      })
    ).rejects.toThrow(InvalidRepositoryInputError);

    // Unexpected non-BacktestResultInputError propagates
    await expect(
      repo.recordResult({
        id: "sh-1",
        verdict: "passed",
        backtest: null as unknown as BacktestResultDraft,
      })
    ).rejects.toThrow(TypeError);
  });

  it("abandons a consumed holdout permanently and rejects non-consumed states", async () => {
    const consumed = makeRow({
      status: "consumed",
      specHash: SHA256_A,
      trialCountAtConsume: 4,
      consumedAt: NOW,
      consumedBy: "operator@vertex.test",
    });
    const abandoned = makeRow({
      ...consumed,
      status: "completed",
      verdict: "abandoned",
      verdictSummary: "Runner OOM during holdout evaluation",
      completedAt: NOW,
    });
    const double = createDouble([
      ok([consumed]),
      ok([abandoned]),
      ok([]),
      ok([abandoned]),
    ]);
    const repo = createSealedHoldoutRepository(double.database, {
      now: () => NOW,
      generateId: () => "unused",
    });

    const out = await repo.abandon({
      id: "sh-1",
      verdictSummary: "Runner OOM during holdout evaluation",
    });
    expect(out?.verdict).toBe("abandoned");

    expect(
      await repo.abandon({ id: "sh-missing", verdictSummary: "reason" })
    ).toBeNull();

    await expect(
      repo.abandon({ id: "sh-1", verdictSummary: "second abandon" })
    ).rejects.toThrow(SealedHoldoutNotConsumedError);
  });

  it("supports get, getByScope, list filters/limits, checkWindow, and read error mapping", async () => {
    const row = makeRow();
    const double = createDouble([
      ok([row]),
      ok([]),
      fail(pgError("08006")),
      fail(new Error("read-boom")),
      ok([row]),
      ok([]),
      fail(pgError("08006")),
      ok([row]),
      ok([row]),
      fail(pgError("08006")),
      ok([row]),
    ]);
    const repo = createSealedHoldoutRepository(double.database, {
      now: () => NOW,
      generateId: () => "unused",
    });

    expect((await repo.get(" sh-1 "))?.id).toBe("sh-1");
    expect(await repo.get("missing")).toBeNull();
    await expect(repo.get("sh-1")).rejects.toThrow(DatabasePersistenceError);
    await expect(repo.get("sh-1")).rejects.toThrow("read-boom");

    expect((await repo.getByScope("strategy", "strat-1"))?.id).toBe("sh-1");
    expect(await repo.getByScope("task", "missing")).toBeNull();
    await expect(repo.getByScope("strategy", "strat-1")).rejects.toThrow(
      DatabasePersistenceError
    );

    expect(await repo.list()).toHaveLength(1);
    expect(
      await repo.list({ scope: "strategy", status: "sealed", limit: 999 })
    ).toHaveLength(1);
    expect(
      double.operations.filter((o) => o.kind === "select").at(-1)?.limit
    ).toBe(SEALED_HOLDOUT_LIST_MAX);
    await expect(repo.list()).rejects.toThrow(DatabasePersistenceError);
    await expect(repo.list({ limit: 0 })).rejects.toThrow(
      InvalidRepositoryInputError
    );

    const check = await repo.checkWindow({
      scope: "strategy",
      scopeKey: "strat-1",
      periodStart: "2024-06-01",
      periodEnd: "2024-12-31",
    });
    expect(check.allowed).toBe(false);
    expect(check.reason).toBe("sealed_window_blocked");

    await expect(
      repo.checkWindow({
        scope: "strategy",
        scopeKey: "strat-1",
        periodStart: "2024-12-31",
        periodEnd: "2024-01-01",
      })
    ).rejects.toThrow(InvalidRepositoryInputError);
  });

  it("maps sealed_holdout_retest_blocked on backtestResults.record to SealedHoldoutWindowBlockedError", async () => {
    const double = createDouble([
      fail(pgError("23505", "sealed_holdout_retest_blocked")),
    ]);
    const backtestRepo = createBacktestResultsRepository(double.database, {
      now: () => NOW,
      generateId: () => "bt-1",
    });
    await expect(backtestRepo.record(baseBacktest())).rejects.toThrow(
      SealedHoldoutWindowBlockedError
    );
  });
});
