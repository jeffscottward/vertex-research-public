import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { valuationScanRows, valuationScanRuns } from "../schema/index.ts";
import type { Database } from "./client.ts";
import { DatabasePersistenceError } from "./repository-errors.ts";
import {
  createValuationScanRepository,
  VALUATION_SCAN_INSERT_BATCH,
  type ValuationScanRowRecord,
} from "./valuation-scan.ts";

const dialect = new PgDialect();

interface Operation {
  kind: "select" | "insert" | "delete";
  limit?: number;
  orderBy?: unknown[];
  table?: unknown;
  values?: unknown;
  where?: SQL;
}

// Chainable query double: records each operation and resolves the queued rows.
const createDouble = (outcomes: Array<readonly Record<string, unknown>[]>) => {
  const operations: Operation[] = [];
  const builder = (operation: Operation) => {
    operations.push(operation);
    const chain: Record<string, unknown> = {
      from: (table: unknown) => {
        operation.table = table;
        return chain;
      },
      limit: (limit: number) => {
        operation.limit = limit;
        return chain;
      },
      orderBy: (...order: unknown[]) => {
        operation.orderBy = order;
        return chain;
      },
      then: (resolve: (rows: unknown) => unknown) =>
        Promise.resolve(outcomes.shift() ?? []).then(resolve),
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
  const transactions: unknown[] = [];
  const database = {
    delete: (table: unknown) => builder({ kind: "delete", table }),
    insert: (table: unknown) => builder({ kind: "insert", table }),
    select: () => builder({ kind: "select" }),
    transaction: async (operation: (transaction: unknown) => unknown) => {
      transactions.push(operation);
      return await operation(database);
    },
  } as unknown as Database;
  return { database, operations, transactions };
};

const row = (symbol: string): ValuationScanRowRecord => ({
  balanceDate: "2026-09-30",
  cik: "123",
  equity: 100,
  industry: "Metal Fabrications",
  list: "full",
  longTermDebt: 10,
  longTermDebtReported: true,
  longTermDebtToEquity: 0.1,
  marketCap: 50,
  name: `${symbol} Corp`,
  netIncomeTtm: 5,
  netMargin: 0.05,
  price: 5,
  priceToBook: 0.5,
  priceToSales: 0.5,
  revenueTtm: 100,
  sector: "Industrials",
  symbol,
  ttmThrough: "2026-09-30",
});

const query = (where: SQL | undefined) => dialect.sqlToQuery(where as SQL);

describe("valuation scan repository", () => {
  it("replaces the run of its date in one transaction, in insert batches, and keeps the newest runs", async () => {
    const { database, operations, transactions } = createDouble([]);
    const rows = Array.from(
      { length: VALUATION_SCAN_INSERT_BATCH + 1 },
      (_, index) => row(`S${index}`)
    );
    const result = await createValuationScanRepository(database).replaceRun(
      {
        asOf: "2026-12-22",
        collectedAt: new Date("2026-12-22T23:00:00.000Z"),
        counts: { full: 1, outside: 2, undecided: 3, wide: 4 },
        source: "nasdaq + sec frames",
        universe: 7000,
      },
      rows,
      10
    );
    expect(result).toEqual({ stored: rows.length });
    expect(transactions).toHaveLength(1);
    expect(operations.map((operation) => operation.kind)).toEqual([
      "delete",
      "insert",
      "insert",
      "insert",
      "select",
      "delete",
    ]);
    expect(operations[0]?.table).toBe(valuationScanRuns);
    expect(query(operations[0]?.where).params).toEqual(["2026-12-22"]);
    expect(operations[1]?.values).toMatchObject({
      asOf: "2026-12-22",
      full: 1,
      outside: 2,
      stored: rows.length,
      undecided: 3,
      universe: 7000,
      wide: 4,
    });
    expect(operations[2]?.table).toBe(valuationScanRows);
    expect(operations[2]?.values).toHaveLength(VALUATION_SCAN_INSERT_BATCH);
    expect(operations[3]?.values).toEqual([
      { ...row(`S${VALUATION_SCAN_INSERT_BATCH}`), asOf: "2026-12-22" },
    ]);
    expect(operations[4]?.limit).toBe(10);
    expect(query(operations[5]?.where).sql).toContain("not in");
  });

  it("reads the newest run with its counts, or null", async () => {
    const collectedAt = new Date("2026-12-22T23:00:00.000Z");
    const { database, operations } = createDouble([
      [
        {
          asOf: "2026-12-22",
          collectedAt,
          full: 1,
          outside: 2,
          source: "s",
          stored: 10,
          undecided: 3,
          universe: 12,
          wide: 4,
        },
      ],
      [],
    ]);
    const repository = createValuationScanRepository(database);
    await expect(repository.latestRun()).resolves.toEqual({
      asOf: "2026-12-22",
      collectedAt,
      counts: { full: 1, outside: 2, undecided: 3, wide: 4 },
      source: "s",
      stored: 10,
      universe: 12,
    });
    expect(operations[0]?.limit).toBe(1);
    await expect(repository.latestRun()).resolves.toBeNull();
  });

  it("filters rows by date, list, P/S and an optional market cap", async () => {
    const { database, operations } = createDouble([[row("SIF")], []]);
    const repository = createValuationScanRepository(database);
    await expect(
      repository.rowsOf("2026-12-22", {
        lists: ["full", "wide"],
        marketCapUnder: 5e9,
        priceToSalesUnder: 1,
      })
    ).resolves.toEqual([row("SIF")]);
    const capped = query(operations[0]?.where);
    expect(capped.sql).toContain('"valuation_scan_rows"."market_cap" <');
    expect(capped.params).toEqual(["2026-12-22", "full", "wide", 1, 5e9]);
    await repository.rowsOf("2026-12-22", {
      lists: ["full"],
      marketCapUnder: null,
      priceToSalesUnder: 2,
    });
    const open = query(operations[1]?.where);
    expect(open.sql).not.toContain("market_cap");
    expect(open.params).toEqual(["2026-12-22", "full", 2]);
  });

  it("reads the sectors of the given symbols of one run", async () => {
    const { database, operations } = createDouble([
      [{ industry: "Steel", sector: "Industrials", symbol: "SIF" }],
    ]);
    await expect(
      createValuationScanRepository(database).sectorsOf("2026-12-22", [
        "SIF",
        "BRK-B",
      ])
    ).resolves.toEqual([
      { industry: "Steel", sector: "Industrials", symbol: "SIF" },
    ]);
    expect(query(operations[0]?.where).params).toEqual([
      "2026-12-22",
      "SIF",
      "BRK-B",
    ]);
  });

  it("turns Postgres failures into DatabasePersistenceError and keeps other errors", async () => {
    const failing = (error: unknown) => {
      const reject = () => Promise.reject(error);
      const chain: Record<string, unknown> = {};
      for (const name of ["from", "limit", "orderBy", "values", "where"])
        chain[name] = () => chain;
      chain["then"] = (
        resolve: unknown,
        rejectWith: (reason: unknown) => unknown
      ) => reject().then(resolve as never, rejectWith);
      return {
        delete: () => chain,
        insert: () => chain,
        select: () => chain,
        transaction: () => reject(),
      } as unknown as Database;
    };
    const pg = createValuationScanRepository(
      failing(Object.assign(new Error("terminating"), { code: "57P01" }))
    );
    await expect(pg.latestRun()).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(
      pg.rowsOf("2026-12-22", {
        lists: ["full"],
        marketCapUnder: null,
        priceToSalesUnder: 2,
      })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
    await expect(
      pg.replaceRun(
        {
          asOf: "2026-12-22",
          collectedAt: new Date("2026-12-22T23:00:00.000Z"),
          counts: { full: 0, outside: 0, undecided: 0, wide: 0 },
          source: "s",
          universe: 0,
        },
        [],
        10
      )
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
    const bug = new Error("bug");
    await expect(
      createValuationScanRepository(failing(bug)).latestRun()
    ).rejects.toBe(bug);
  });
});
