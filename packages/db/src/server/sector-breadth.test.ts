import type { SQL } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import {
  sectorBreadthMemberDays,
  sectorBreadthMembers,
  sectorBreadthStatus,
} from "../schema/index.ts";
import type { Database } from "./client.ts";
import {
  createSectorBreadthRepository,
  SECTOR_BREADTH_INSERT_BATCH,
  type SectorBreadthMemberDayRecord,
} from "./sector-breadth.ts";

const AT = new Date("2026-11-30T21:51:00.000Z");
const dialect = new PgDialect();

interface Operation {
  conflict?: "nothing" | Record<string, unknown>;
  kind: "select" | "insert" | "update" | "execute";
  orderBy?: unknown[];
  returning?: unknown;
  set?: Record<string, unknown>;
  table?: unknown;
  values?: unknown;
  where?: SQL;
  query?: SQL;
}

// Chainable query double: records each operation and resolves the queued rows.
const createDouble = (outcomes: unknown[] = []) => {
  const operations: Operation[] = [];
  let transactions = 0;
  const builder = (operation: Operation) => {
    operations.push(operation);
    const chain: Record<string, unknown> = {
      from: (table: unknown) => {
        operation.table = table;
        return chain;
      },
      onConflictDoNothing: () => {
        operation.conflict = "nothing";
        return chain;
      },
      onConflictDoUpdate: (config: Record<string, unknown>) => {
        operation.conflict = config;
        return chain;
      },
      orderBy: (...order: unknown[]) => {
        operation.orderBy = order;
        return chain;
      },
      returning: (columns: unknown) => {
        operation.returning = columns;
        return chain;
      },
      set: (values: Record<string, unknown>) => {
        operation.set = values;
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
  const database: Record<string, unknown> = {
    execute: (query: SQL) => {
      operations.push({ kind: "execute", query });
      return Promise.resolve(outcomes.shift() ?? { rows: [] });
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
    database: database as unknown as Database,
    operations,
    transactions: () => transactions,
  };
};

/** The `set` of an operation's onConflictDoUpdate. */
const conflictSet = (
  operation: Operation | undefined
): Record<string, unknown> => {
  const conflict = operation?.conflict;
  if (conflict === undefined || conflict === "nothing")
    throw new Error("no update");
  return conflict["set"] as Record<string, unknown>;
};

const sqlOf = (query: SQL | undefined) => {
  if (query === undefined) throw new Error("no SQL");
  return dialect.sqlToQuery(query);
};

const day = (
  overrides: Partial<SectorBreadthMemberDayRecord> = {}
): SectorBreadthMemberDayRecord => ({
  above: true,
  basis: "adjclose",
  close: 101,
  fetchedAt: AT,
  sector: "XLK",
  session: "2026-11-27",
  sma20: 100,
  symbol: "AAPL",
  ...overrides,
});

describe("createSectorBreadthRepository", () => {
  it("accepts a list in one transaction and keeps the first launch session", async () => {
    const double = createDouble();
    await createSectorBreadthRepository(double.database).acceptMembership({
      at: AT,
      day: "2026-11-30",
      revisionId: 1_384_572_480,
      rows: [
        { sector: "XLK", symbol: "AAPL" },
        { sector: "XLE", symbol: "XOM" },
      ],
      sha256: "a".repeat(64),
    });
    expect(double.transactions()).toBe(1);
    const [members, deactivate, status] = double.operations;
    expect(members?.table).toBe(sectorBreadthMembers);
    expect(members?.values).toEqual([
      {
        active: true,
        firstSeenOn: "2026-11-30",
        lastSeenOn: "2026-11-30",
        sector: "XLK",
        symbol: "AAPL",
        updatedAt: AT,
      },
      {
        active: true,
        firstSeenOn: "2026-11-30",
        lastSeenOn: "2026-11-30",
        sector: "XLE",
        symbol: "XOM",
        updatedAt: AT,
      },
    ]);
    // A known member keeps its first day; its sector, last day and update time change.
    expect(Object.keys(conflictSet(members)).sort()).toEqual([
      "active",
      "lastSeenOn",
      "sector",
      "updatedAt",
    ]);
    expect(deactivate).toMatchObject({
      kind: "update",
      set: { active: false, updatedAt: AT },
      table: sectorBreadthMembers,
    });
    const where = sqlOf(deactivate?.where);
    expect(where.sql).toContain('"active" = $1');
    expect(where.sql).toContain('"symbol" not in ($2, $3)');
    expect(where.params).toEqual([true, "AAPL", "XOM"]);
    expect(status?.table).toBe(sectorBreadthStatus);
    expect(status?.values).toMatchObject({
      id: 1,
      lastAttemptStatus: "accepted",
      launchSession: "2026-11-30",
      memberCount: 2,
      revisionId: 1_384_572_480,
    });
    const set = conflictSet(status);
    expect(sqlOf(set["launchSession"] as SQL).sql).toBe(
      'coalesce("sector_breadth_status"."launch_session", excluded.launch_session)'
    );
  });

  it("records a list check and a collect run on the status row", async () => {
    const double = createDouble();
    const repository = createSectorBreadthRepository(double.database);
    await repository.recordMembershipAttempt({
      at: AT,
      reason: "x".repeat(400),
      status: "rejected",
    });
    await repository.recordCollect({
      at: AT,
      status: "partial",
      summary: "471 of 503 members fetched",
    });
    expect(double.operations[0]?.values).toEqual({
      id: 1,
      lastAttemptAt: AT,
      lastAttemptReason: "x".repeat(300),
      lastAttemptStatus: "rejected",
    });
    expect(double.operations[1]?.conflict).toEqual({
      set: {
        lastCollectAt: AT,
        lastCollectStatus: "partial",
        lastCollectSummary: "471 of 503 members fetched",
      },
      target: sectorBreadthStatus.id,
    });
  });

  it("reads the status row, or null before the first list", async () => {
    const stored = {
      acceptedAt: AT,
      id: 1,
      lastAttemptAt: AT,
      lastAttemptReason: null,
      lastAttemptStatus: "accepted",
      lastCollectAt: null,
      lastCollectStatus: null,
      lastCollectSummary: null,
      launchSession: "2026-11-30",
      memberCount: 503,
      revisionId: 7,
      sha256: "b".repeat(64),
    };
    const double = createDouble([[stored], []]);
    const repository = createSectorBreadthRepository(double.database);
    const { id: _id, ...expected } = stored;
    expect(await repository.getStatus()).toEqual(expected);
    expect(await repository.getStatus()).toBeNull();
    expect(sqlOf(double.operations[0]?.where).params).toEqual([1]);
  });

  it("lists members by symbol and the symbols that have a row for a session", async () => {
    const member = {
      active: true,
      firstSeenOn: "2026-11-30",
      lastSeenOn: "2026-12-01",
      sector: "XLK",
      symbol: "AAPL",
      updatedAt: AT,
    };
    const double = createDouble([[member], [{ symbol: "AAPL" }]]);
    const repository = createSectorBreadthRepository(double.database);
    expect(await repository.listMembers()).toEqual([
      {
        active: true,
        firstSeenOn: "2026-11-30",
        lastSeenOn: "2026-12-01",
        sector: "XLK",
        symbol: "AAPL",
      },
    ]);
    expect(double.operations[0]?.table).toBe(sectorBreadthMembers);
    expect(await repository.symbolsWithRow("2026-12-01")).toEqual(
      new Set(["AAPL"])
    );
    expect(sqlOf(double.operations[1]?.where).params).toEqual(["2026-12-01"]);
  });

  it("inserts member days once, in batches, and counts the created rows", async () => {
    const rows = Array.from(
      { length: SECTOR_BREADTH_INSERT_BATCH + 1 },
      (_, index) => day({ symbol: `S${index}` })
    );
    const double = createDouble([
      Array.from({ length: 499 }, () => ({ symbol: "x" })),
      [{ symbol: "y" }],
    ]);
    const repository = createSectorBreadthRepository(double.database);
    expect(await repository.insertMemberDays(rows)).toBe(500);
    expect(double.operations).toHaveLength(2);
    expect(double.operations[0]).toMatchObject({
      conflict: "nothing",
      table: sectorBreadthMemberDays,
    });
    expect(double.operations[1]?.values).toContainEqual(
      day({ symbol: `S${SECTOR_BREADTH_INSERT_BATCH}` })
    );
    expect(await repository.insertMemberDays([])).toBe(0);
  });

  it("counts cells over the members that were on the list each session", async () => {
    const double = createDouble([
      {
        rows: [
          {
            above: "12",
            eligible: 20,
            members: 21,
            sector: "XLE",
            session: "2026-11-27",
          },
        ],
      },
    ]);
    const repository = createSectorBreadthRepository(double.database);
    expect(
      await repository.countCells({
        launchSession: "2026-11-30",
        sessions: ["2026-11-27", "2026-11-30"],
      })
    ).toEqual([
      {
        above: 12,
        eligible: 20,
        members: 21,
        sector: "XLE",
        session: "2026-11-27",
      },
    ]);
    const query = sqlOf(double.operations[0]?.query);
    expect(query.params).toEqual(["{2026-11-27,2026-11-30}", "2026-11-30"]);
    expect(query.sql).toContain(
      "on (m.first_seen_on <= s.session or m.first_seen_on = $2::date)"
    );
    expect(query.sql).toContain(
      "and (m.active or m.last_seen_on >= s.session)"
    );
    expect(query.sql).toContain('left join "sector_breadth_member_days" d');
    expect(
      await repository.countCells({ launchSession: "x", sessions: [] })
    ).toEqual([]);
    expect(double.operations).toHaveLength(1);
  });
});

describe("sector breadth tables", () => {
  it("name their checks, keys and the session index", () => {
    const members = getTableConfig(sectorBreadthMembers);
    expect(members.checks.map((check) => check.name)).toEqual([
      "sector_breadth_members_check",
    ]);
    const days = getTableConfig(sectorBreadthMemberDays);
    expect(days.checks.map((check) => check.name)).toEqual([
      "sector_breadth_member_days_check",
    ]);
    expect(days.indexes.map((index) => index.config.name)).toEqual([
      "sector_breadth_member_days_session_idx",
    ]);
    expect(days.primaryKeys[0]?.columns.map((column) => column.name)).toEqual([
      "symbol",
      "session",
    ]);
    expect(
      getTableConfig(sectorBreadthStatus).checks.map((check) => check.name)
    ).toEqual(["sector_breadth_status_check"]);
  });
});
