import type { SQL } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import {
  finvizPageSnapshots,
  finvizRequestGate,
  finvizStockSnapshots,
} from "../schema/index.ts";
import type { Database } from "./client.ts";
import { createFinvizRepository } from "./finviz.ts";
import { DatabasePersistenceError } from "./repository-errors.ts";

// The real locks, clocks and constraints: tests/integration/database/finviz.test.ts.

const dialect = new PgDialect();
const NOW = new Date("2026-12-28T15:00:00.000Z");
const after = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

interface Operation {
  conflict?: unknown;
  kind: "insert" | "select" | "update";
  lock?: string;
  set?: unknown;
  table?: unknown;
  values?: unknown;
  where?: SQL;
}

// Chainable query double: records each operation and resolves the queued rows (or fails).
const createDouble = (outcomes: Array<readonly unknown[] | Error> = []) => {
  const operations: Operation[] = [];
  const builder = (operation: Operation) => {
    operations.push(operation);
    const record = (key: keyof Operation) => (value: unknown) => {
      Object.assign(operation, { [key]: value });
      return chain;
    };
    const chain: Record<string, unknown> = {
      for: record("lock"),
      from: record("table"),
      limit: () => chain,
      onConflictDoNothing: () => record("conflict")("nothing"),
      onConflictDoUpdate: record("conflict"),
      set: record("set"),
      then: (resolve: (rows: unknown) => unknown, reject: () => unknown) => {
        const outcome = outcomes.shift() ?? [];
        return (
          outcome instanceof Error
            ? Promise.reject(outcome)
            : Promise.resolve(outcome)
        ).then(resolve, reject);
      },
      values: record("values"),
      where: record("where"),
    };
    return chain;
  };
  const database = {
    insert: (table: unknown) => builder({ kind: "insert", table }),
    select: () => builder({ kind: "select" }),
    transaction: async (work: (transaction: unknown) => unknown) =>
      await work(database),
    update: (table: unknown) => builder({ kind: "update", table }),
  } as unknown as Database;
  return { operations, repository: createFinvizRepository(database) };
};

const gate = (overrides: Record<string, unknown> = {}) => ({
  day: "2026-12-28",
  dayCount: 4,
  leaseUntil: NOW,
  pausedUntil: null,
  pauseReason: null,
  source: "finviz_page",
  ...overrides,
});

const acquire = async (row: unknown, dayLimit = 200) => {
  const { operations, repository } = createDouble([
    [],
    row === undefined ? [] : [row],
  ]);
  const result = await repository.acquire({
    dayLimit,
    leaseMs: 13_000,
    now: NOW,
    source: "finviz_page",
  });
  return { operations, result };
};

describe("finviz tables", () => {
  it("ties a payload to its source and time, and names the known problems", () => {
    for (const table of [finvizStockSnapshots, finvizPageSnapshots]) {
      const [fields] = getTableConfig(table).checks;
      const text = dialect.sqlToQuery(fields?.value as SQL).sql;
      expect(text).toContain("in ('not_covered', 'unreadable')");
      expect(text).toContain('"fetched_at" is null)');
      expect(text).toContain('"source" is null)');
    }
    expect(
      getTableConfig(finvizRequestGate).checks.map(({ name }) => name)
    ).toEqual(["finviz_request_gate_fields_check"]);
  });
});

describe("finviz repository", () => {
  it("takes a free lease under a row lock and counts it", async () => {
    const { operations, result } = await acquire(gate({ pausedUntil: NOW }));
    expect(result).toEqual({ lease: after(13), status: "acquired" });
    expect(operations.map(({ kind }) => kind)).toEqual([
      "insert",
      "select",
      "update",
    ]);
    expect(operations[0]).toMatchObject({
      conflict: "nothing",
      table: finvizRequestGate,
      values: { day: "2026-12-28", dayCount: 0, leaseUntil: NOW },
    });
    expect(operations[1]).toMatchObject({ lock: "update" });
    expect(operations[2]?.set).toEqual({
      day: "2026-12-28",
      dayCount: 5,
      leaseUntil: after(13),
    });
  });

  it("starts the count again on a new day", async () => {
    const { operations } = await acquire(
      gate({ day: "2026-12-27", dayCount: 200 })
    );
    expect(operations[2]?.set).toMatchObject({ dayCount: 1 });
  });

  it.each([
    [{ leaseUntil: after(1) }, { status: "busy" }],
    [{ dayCount: 200 }, { status: "day_limit" }],
    [
      { pausedUntil: after(60), pauseReason: "refused" },
      { reason: "refused", status: "paused", until: after(60) },
    ],
    [
      { pausedUntil: after(60) },
      { reason: "Paused by an operator", status: "paused", until: after(60) },
    ],
  ])("takes nothing with the gate %j", async (row, expected) => {
    const { operations, result } = await acquire(gate(row));
    expect(result).toEqual(expected);
    expect(operations).toHaveLength(2);
  });

  it("fails when the gate row is missing", async () => {
    await expect(acquire(undefined)).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
  });

  it("ends its own lease only, after it stores a longer pause", async () => {
    const { operations, repository } = createDouble();
    await repository.release({
      lease: after(13),
      nextAt: after(3),
      pause: { reason: "refused", until: after(60) },
      source: "finviz_page",
    });
    expect(operations.map(({ set }) => set)).toEqual([
      { pausedUntil: after(60), pauseReason: "refused" },
      { leaseUntil: after(3) },
    ]);
    const [pause, lease] = operations.map(({ where }) =>
      dialect.sqlToQuery(where as SQL)
    );
    expect(pause?.sql).toContain(
      '"paused_until" is null or "finviz_request_gate"."paused_until" < '
    );
    expect(lease?.sql).toContain('"lease_until" = ');
    expect(lease?.params).toEqual(["finviz_page", after(13).toISOString()]);
  });

  it("writes no pause when there is none", async () => {
    const { operations, repository } = createDouble();
    await repository.release({
      lease: after(13),
      nextAt: after(3),
      pause: null,
      source: "finviz_page",
    });
    expect(operations).toHaveLength(1);
  });

  it("stores a detail without a problem, and a problem without touching the detail", async () => {
    const { operations, repository } = createDouble();
    await repository.saveDetail({
      at: NOW,
      payload: { name: "Example" },
      source: "finviz_page",
      ticker: "ACME",
    });
    await repository.saveProblem({
      at: NOW,
      problem: "unreadable",
      ticker: "ACME",
    });
    expect(operations.map(({ conflict }) => conflict)).toEqual([
      {
        set: {
          checkedAt: NOW,
          fetchedAt: NOW,
          payload: { name: "Example" },
          problem: null,
          source: "finviz_page",
        },
        target: finvizStockSnapshots.ticker,
      },
      {
        set: { checkedAt: NOW, problem: "unreadable" },
        target: finvizStockSnapshots.ticker,
      },
    ]);
  });

  it("stores and finds a list or group page by its name", async () => {
    const row = { page: "list/upgrades" };
    const { operations, repository } = createDouble([[], [], [row], []]);
    await repository.savePage({
      at: NOW,
      page: "list/upgrades",
      payload: { rows: [], total: 0 },
      source: "finviz_page",
    });
    await repository.savePageProblem({
      at: NOW,
      page: "list/upgrades",
      problem: "unreadable",
    });
    expect(await repository.findPage("list/upgrades")).toBe(row);
    expect(await repository.findPage("list/none")).toBeNull();
    expect(operations.map(({ table }) => table)).toEqual(
      Array.from({ length: 4 }, () => finvizPageSnapshots)
    );
    expect(operations.slice(0, 2).map(({ conflict }) => conflict)).toEqual([
      {
        set: {
          checkedAt: NOW,
          fetchedAt: NOW,
          payload: { rows: [], total: 0 },
          problem: null,
          source: "finviz_page",
        },
        target: finvizPageSnapshots.page,
      },
      {
        set: { checkedAt: NOW, problem: "unreadable" },
        target: finvizPageSnapshots.page,
      },
    ]);
  });

  it("finds a row or null, and names a database failure", async () => {
    const row = { ticker: "ACME" };
    const failure = Object.assign(new Error("down"), { code: "57P01" });
    const { repository } = createDouble([[row], [], failure, new Error("bug")]);
    expect(await repository.find("ACME")).toBe(row);
    expect(await repository.find("NONE")).toBeNull();
    await expect(repository.find("ACME")).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repository.find("ACME")).rejects.toThrow("bug");
  });
});
