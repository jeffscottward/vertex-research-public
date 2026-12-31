import { readFileSync } from "node:fs";
import type { SQL } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { strategyValidationRuns } from "../schema/index.ts";
import type { DatabaseExecutor } from "./client.ts";
import {
  createStrategyValidationRunsRepository,
  STRATEGY_VALIDATION_ERROR_MAX,
} from "./strategy-validation-runs.ts";

// The SQL runs on Postgres in tests/integration/database/strategy-validation-runs.test.ts.

const NOW = new Date("2026-12-31T12:00:00.000Z");
const row = { id: "sv-1", status: "running" };

const setup = (rows: readonly unknown[]) => {
  const writes: Record<string, unknown>[] = [];
  const wheres: string[] = [];
  const limits: number[] = [];
  const chain = (): Record<string, unknown> => {
    const self: Record<string, unknown> = {
      from: () => self,
      limit: (value: number) => {
        limits.push(value);
        return self;
      },
      orderBy: () => self,
      returning: () => self,
      set: (values: Record<string, unknown>) => {
        writes.push(values);
        return self;
      },
      then: (done: (value: unknown) => unknown) =>
        Promise.resolve(rows).then(done),
      values: (values: Record<string, unknown>) => {
        writes.push(values);
        return self;
      },
      where: (condition: SQL) => {
        wheres.push(new PgDialect().sqlToQuery(condition).sql);
        return self;
      },
    };
    return self;
  };
  const database = {
    insert: chain,
    select: chain,
    update: chain,
  } as unknown as DatabaseExecutor;
  return {
    limits,
    repository: createStrategyValidationRunsRepository(database, {
      generateId: () => "sv-1",
      now: () => NOW,
    }),
    wheres,
    writes,
  };
};

describe("strategy_validation_runs table", () => {
  it("has the recent and queued indexes, the checks and the app-role grant", () => {
    const config = getTableConfig(strategyValidationRuns);
    expect(config.name).toBe("strategy_validation_runs");
    expect(config.indexes.map((index) => index.config.name)).toEqual([
      "strategy_validation_runs_recent_idx",
      "strategy_validation_runs_queued_idx",
    ]);
    expect(config.checks.map((check) => check.name)).toEqual([
      "strategy_validation_runs_fields_check",
      "strategy_validation_runs_state_check",
    ]);
    expect(
      readFileSync(
        new URL(
          "../../migrations/0133_strategy_validation_runs.sql",
          import.meta.url
        ),
        "utf8"
      )
    ).toContain('ON TABLE "strategy_validation_runs" TO "vertex_research"');
  });
});

describe("createStrategyValidationRunsRepository", () => {
  it("creates a queued run and reads it", async () => {
    const { repository, writes } = setup([row]);
    const spec = { name: "SMA cross" };
    await expect(
      repository.create({ requestedBy: "operator", spec })
    ).resolves.toBe(row);
    expect(writes).toEqual([
      {
        createdAt: NOW,
        id: "sv-1",
        requestedBy: "operator",
        spec,
        status: "queued",
      },
    ]);
    await expect(repository.get("sv-1")).resolves.toBe(row);
    await expect(setup([]).repository.get("sv-1")).resolves.toBeNull();
  });

  it("bounds the list limit", async () => {
    const { limits, repository } = setup([row]);
    await expect(repository.list(0)).resolves.toEqual([row]);
    await repository.list(5000);
    expect(limits).toEqual([1, 100]);
  });

  it("claims the oldest queued run with a row lock that other callers skip", async () => {
    const { repository, wheres, writes } = setup([row]);
    await expect(repository.claimNext()).resolves.toBe(row);
    expect(wheres[0]).toContain("for update skip locked");
    expect(writes[0]).toMatchObject({ startedAt: NOW, status: "running" });
    await expect(setup([]).repository.claimNext()).resolves.toBeNull();
  });

  it("changes only running runs and bounds the error text", async () => {
    const { repository, wheres, writes } = setup([row]);
    await repository.complete("sv-1", { version: "v1" });
    await repository.fail("sv-1", ` ${"x".repeat(700)}`);
    await repository.fail("sv-1", " ");
    await repository.release("sv-1");
    await expect(repository.failStale(NOW, "stopped")).resolves.toBe(1);
    expect(writes).toMatchObject([
      { finishedAt: NOW, report: { version: "v1" }, status: "succeeded" },
      { error: "x".repeat(STRATEGY_VALIDATION_ERROR_MAX), status: "failed" },
      { error: "Validation failed", status: "failed" },
      { startedAt: null, status: "queued" },
      { error: "stopped", status: "failed" },
    ]);
    for (const where of wheres) expect(where).toContain('"status" = ');
    expect(wheres[3]).toContain('"attempts" < ');
  });
});
