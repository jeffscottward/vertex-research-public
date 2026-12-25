import { valuationScanRows } from "@darkfactory/db/schema";
import {
  createNodeDatabase,
  createValuationScanRepository,
  type Database,
  type ValuationScanRowRecord,
} from "@darkfactory/db/server";
import { migrate } from "@darkfactory/db/server/migration";
import {
  createPostgresTestDatabase,
  dropPostgresTestDatabase,
  type PostgresTestDatabase,
} from "@darkfactory/testkit/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let testDatabase: PostgresTestDatabase | undefined;
let resource: { db: Database; close: () => Promise<void> } | undefined;

const database = (): Database => {
  if (resource === undefined) throw new Error("Database not started");
  return resource.db;
};

const row = (
  symbol: string,
  overrides: Partial<ValuationScanRowRecord> = {}
): ValuationScanRowRecord => ({
  balanceDate: "2026-09-30",
  cik: "90168",
  equity: 50,
  industry: "Metal Fabrications",
  list: "full",
  longTermDebt: 5,
  longTermDebtReported: true,
  longTermDebtToEquity: 0.1,
  marketCap: 40,
  name: `${symbol} Inc`,
  netIncomeTtm: 2,
  netMargin: 0.02,
  price: 6.5,
  priceToBook: 0.8,
  priceToSales: 0.4,
  revenueTtm: 100,
  sector: "Industrials",
  symbol,
  ttmThrough: "2026-09-30",
  ...overrides,
});

const run = (asOf: string) => ({
  asOf,
  collectedAt: new Date(`${asOf}T23:40:00.000Z`),
  counts: { full: 1, outside: 0, undecided: 0, wide: 1 },
  source: "Nasdaq screener; SEC XBRL frames",
  universe: 7000,
});

describe("valuation scan repository (Postgres)", () => {
  beforeAll(async () => {
    testDatabase = await createPostgresTestDatabase();
    resource = createNodeDatabase({
      connectionString: testDatabase.databaseUrl,
      maxConnections: 4,
    });
    await migrate(resource.db);
  });

  afterAll(async () => {
    try {
      await resource?.close();
    } finally {
      if (testDatabase !== undefined) {
        await dropPostgresTestDatabase(testDatabase);
      }
    }
  });

  it("replaces a run, filters rows, prunes old runs and cascades their rows", async () => {
    const repository = createValuationScanRepository(database());
    const longName = "N".repeat(200);
    await repository.replaceRun(run("2026-12-21"), [row("OLD")], 2);
    await repository.replaceRun(
      run("2026-12-22"),
      [
        row("SIF"),
        row("BRK-B", { list: "wide", marketCap: 9e11, priceToSales: 1.5 }),
        row("ABCDE.XY", { list: "outside", name: longName, priceToSales: 3 }),
        row("NOSEC", {
          cik: null,
          list: "undecided",
          priceToSales: null,
          revenueTtm: null,
        }),
      ],
      2
    );
    // A rerun of the same date replaces it.
    await repository.replaceRun(
      run("2026-12-22"),
      [
        row("SIF"),
        row("BRK-B", { list: "wide", marketCap: 9e11, priceToSales: 1.5 }),
        row("ABCDE.XY", { list: "outside", name: longName, priceToSales: 3 }),
      ],
      2
    );
    await expect(repository.latestRun()).resolves.toMatchObject({
      asOf: "2026-12-22",
      stored: 3,
      universe: 7000,
    });
    const both = await repository.rowsOf("2026-12-22", {
      lists: ["full", "wide"],
      marketCapUnder: null,
      priceToSalesUnder: 2,
    });
    expect(both.map((item) => item.symbol)).toEqual(["SIF", "BRK-B"]);
    const small = await repository.rowsOf("2026-12-22", {
      lists: ["full", "wide"],
      marketCapUnder: 5e9,
      priceToSalesUnder: 1,
    });
    expect(small.map((item) => item.symbol)).toEqual(["SIF"]);

    await expect(
      repository.sectorsOf("2026-12-22", ["BRK-B", "BRK.B", "NOPE"])
    ).resolves.toEqual([
      {
        industry: row("BRK-B").industry,
        sector: row("BRK-B").sector,
        symbol: "BRK-B",
      },
    ]);

    // keepRuns 1: the 2026-12-21 run and its rows go.
    await repository.replaceRun(run("2026-12-23"), [row("SIF")], 1);
    const remaining = await database()
      .select({ asOf: valuationScanRows.asOf })
      .from(valuationScanRows);
    expect(new Set(remaining.map((item) => item.asOf))).toEqual(
      new Set(["2026-12-23"])
    );
    await expect(
      repository.rowsOf("2026-12-21", {
        lists: ["full"],
        marketCapUnder: null,
        priceToSalesUnder: 2,
      })
    ).resolves.toEqual([]);
  });
});
