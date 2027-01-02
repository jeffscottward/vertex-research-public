import {
  createFlowRepository,
  createNodeDatabase,
  createOptionChainSnapshotsRepository,
  type DatabaseResource,
  type FlowOptionPrintRecord,
} from "@darkfactory/db/server";
import { migrate } from "@darkfactory/db/server/migration";
import {
  createPostgresTestDatabase,
  dropPostgresTestDatabase,
  type PostgresTestDatabase,
} from "@darkfactory/testkit/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Real Postgres proof for the reads behind flow.optionWhales: sweep totals per contract and New York
// day, the premium and expiration limits, open interest 0 as not reported, and the newest usable
// chain value.

let testDatabase: PostgresTestDatabase;
let databaseResource: DatabaseResource;

const FROM = new Date("2026-12-01T05:00:00.000Z");
const TO = new Date("2026-12-15T00:00:00.000Z");
// Thursday 2026-12-10, 13:00 New York.
const AT = new Date("2026-12-10T18:00:00.000Z");

const print = (
  id: string,
  overrides: Partial<FlowOptionPrintRecord> = {}
): FlowOptionPrintRecord => ({
  ask: 12.1,
  bid: 11.9,
  consolidation: "sweep",
  dte: 99,
  expiry: "2027-03-19",
  goldenSweep: false,
  id,
  iv: 18.5,
  moneyness: "otm",
  moneynessPct: 0.4,
  openInterest: 5000,
  opening: false,
  premium: 1_000_000,
  price: 10,
  right: "call",
  sentiment: "bullish",
  side: "ask",
  size: 1000,
  strike: 700,
  symbol: "SPY",
  ticker: "SPY",
  tradedAt: AT,
  underlyingPrice: 683.5,
  unusual: false,
  volume: 500,
  volumeOverOi: false,
  ...overrides,
});

describe("flow option whale reads on real Postgres", {
  concurrent: false,
}, () => {
  beforeAll(async () => {
    testDatabase = await createPostgresTestDatabase();
    databaseResource = createNodeDatabase({
      connectionString: testDatabase.databaseUrl,
      maxConnections: 4,
    });
    return await migrate(databaseResource.db);
  }, 60_000);

  afterAll(async () => {
    try {
      if (databaseResource !== undefined) return await databaseResource.close();
      return;
    } finally {
      if (testDatabase !== undefined)
        await dropPostgresTestDatabase(testDatabase);
    }
  }, 60_000);

  it("adds up the sweeps of one contract day and applies premium and expiration limits", async () => {
    const flow = createFlowRepository(databaseResource.db);
    await flow.insertOptionPrints([
      // Two sweeps and a golden sweep add up to $1,000,000; the block does not count.
      print("sum-1", { premium: 400_000, size: 400 }),
      print("sum-2", {
        premium: 400_000,
        sentiment: "bearish",
        size: 400,
        tradedAt: new Date("2026-12-10T19:00:00.000Z"),
      }),
      print("sum-3", {
        consolidation: "other",
        goldenSweep: true,
        openInterest: 0,
        opening: null,
        premium: 200_000,
        size: 200,
        volumeOverOi: null,
      }),
      print("sum-block", {
        consolidation: "block",
        premium: 3_000_000,
        size: 3000,
        tradedAt: new Date("2026-12-10T20:00:00.000Z"),
      }),
      // One dollar short, also with a block on top.
      print("short", { premium: 999_999, strike: 701 }),
      print("short-block", { consolidation: "block", strike: 701 }),
      // The same contract on two New York days stays apart: 23:59 and 00:01 New York.
      print("day-1", {
        premium: 600_000,
        strike: 702,
        tradedAt: new Date("2026-12-11T04:59:00.000Z"),
      }),
      print("day-2", {
        premium: 600_000,
        strike: 702,
        tradedAt: new Date("2026-12-11T05:01:00.000Z"),
      }),
      // 29, 30, 365 and 366 days from 2026-12-10.
      print("dte-29", { expiry: "2027-01-08", strike: 703 }),
      print("dte-30", { expiry: "2027-01-09", strike: 703 }),
      print("dte-365", { expiry: "2027-12-10", strike: 703 }),
      print("dte-366", { expiry: "2027-12-11", strike: 703 }),
      // Open interest 0 only, another right, another symbol, and a print at the end of the window.
      print("zero-oi", {
        openInterest: 0,
        opening: null,
        right: "put",
        volumeOverOi: null,
      }),
      print("other-symbol", { symbol: "QQQ", ticker: "QQQ" }),
      print("at-end", { strike: 704, tradedAt: TO }),
      // A larger contract of the same day, and a small one of a later day.
      print("large", { expiry: "2027-06-18", premium: 9_000_000 }),
      print("later", {
        premium: 1_000_001,
        strike: 650,
        tradedAt: new Date("2026-12-11T18:00:00.000Z"),
      }),
    ]);

    const query = {
      from: FROM,
      limit: 50,
      maxDte: 365,
      minDte: 30,
      minSweepPremium: 1_000_000,
      symbol: "SPY" as const,
      to: TO,
    };
    const rows = await flow.readWhaleCandidates(query);
    expect(rows).toHaveLength(6);
    expect(rows).toContainEqual({
      bearishPremium: 400_000,
      bullishPremium: 600_000,
      expiry: "2027-03-19",
      openInterest: 5000,
      otherPremium: 3_000_000,
      right: "call",
      strike: 700,
      sweepPremium: 1_000_000,
      sweepSize: 1000,
      sweeps: 3,
      tradeDay: "2026-12-10",
    });
    expect(
      rows.map((row) => [row.expiry, row.strike, row.right, row.openInterest])
    ).toEqual([
      // Newest trade day first, then the largest sweep premium.
      ["2027-03-19", 650, "call", 5000],
      ["2027-06-18", 700, "call", 5000],
      ["2027-01-09", 703, "call", 5000],
      ["2027-03-19", 700, "call", 5000],
      ["2027-03-19", 700, "put", null],
      ["2027-12-10", 703, "call", 5000],
    ]);
    await expect(
      flow.readWhaleCandidates({ ...query, limit: 1 })
    ).resolves.toHaveLength(1);
  });

  it("reads open interest per contract and New York day", async () => {
    const flow = createFlowRepository(databaseResource.db);
    await flow.insertOptionPrints([
      print("oi-1", { openInterest: 15_000, strike: 800 }),
      print("oi-2", { openInterest: 15_500, strike: 800 }),
      print("oi-0", {
        openInterest: 0,
        opening: null,
        strike: 801,
        volumeOverOi: null,
      }),
      // Not asked for: another strike, expiration and symbol.
      print("oi-strike", { strike: 802 }),
      print("oi-expiry", {
        expiry: "2027-04-16",
        openInterest: 7,
        strike: 800,
      }),
      print("oi-symbol", {
        openInterest: 99_000,
        strike: 800,
        symbol: "QQQ",
        ticker: "QQQ",
      }),
    ]);
    const query = {
      expiries: ["2027-03-19"],
      from: FROM,
      strikes: [800, 801],
      symbol: "SPY" as const,
      to: TO,
    };
    await expect(flow.readOptionDayOpenInterest(query)).resolves.toEqual([
      {
        day: "2026-12-10",
        expiry: "2027-03-19",
        openInterest: 15_500,
        right: "call",
        strike: 800,
      },
    ]);
    await expect(
      flow.readOptionDayOpenInterest({ ...query, strikes: [] })
    ).resolves.toEqual([]);
  });

  it("takes the newest chain snapshot of the day that reports open interest", async () => {
    const chain = createOptionChainSnapshotsRepository(databaseResource.db);
    const snapshot = async (
      day: string,
      time: string,
      openInterest: number | null,
      contract: {
        expiry?: string;
        right?: "call" | "put";
        strike?: number;
      } = {}
    ) =>
      await chain.ingestSnapshot({
        expiry: contract.expiry ?? "2027-03-19",
        quotes: [
          {
            ask: 1,
            bid: 1,
            iv: 0.2,
            last: 1,
            openInterest,
            quoteSource: "yahoo",
            right: contract.right ?? "call",
            source: "yahoo",
            strike: contract.strike ?? 700,
            volume: 1,
          },
        ],
        snapshotAt: new Date(`${day}T${time}:00.000Z`),
        source: "yahoo",
        spot: 690,
        tradingDay: day,
        underlying: "SPY",
      });
    await snapshot("2026-12-10", "20:30", 4000);
    await snapshot("2026-12-11", "15:20", 5000);
    await snapshot("2026-12-11", "17:30", 9000);
    await snapshot("2026-12-11", "20:30", 0);
    await snapshot("2026-12-11", "18:00", 70, { right: "put" });
    // Not asked for: another day, expiration and strike.
    await snapshot("2026-12-09", "20:30", 1);
    await snapshot("2026-12-11", "20:31", 2, { expiry: "2027-04-16" });
    await snapshot("2026-12-11", "20:32", 3, { strike: 701 });
    const query = {
      expiries: ["2027-03-19"],
      strikes: [700],
      tradingDays: ["2026-12-10", "2026-12-11"],
      underlying: "SPY",
    };
    const rows = await chain.readOpenInterest(query);
    expect(
      rows.map((row) => [
        row.tradingDay,
        row.expiry,
        row.strike,
        row.right,
        row.openInterest,
      ])
    ).toEqual([
      ["2026-12-10", "2027-03-19", 700, "call", 4000],
      ["2026-12-11", "2027-03-19", 700, "call", 9000],
      ["2026-12-11", "2027-03-19", 700, "put", 70],
    ]);
    await expect(
      chain.readOpenInterest({ ...query, underlying: "QQQ" })
    ).resolves.toEqual([]);
  });
});
