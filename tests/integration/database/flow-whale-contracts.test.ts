import { readFileSync } from "node:fs";

import {
  createFlowRepository,
  createNodeDatabase,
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

import { readFlowOptionWhales } from "../../../packages/api/src/server/flow/flow-option-whales.ts";
import { collectWhaleOpenInterest } from "../../../packages/api/src/server/flow/flow-whale-oi-collect.ts";
import type {
  QuantDataClient,
  QuantDataResult,
} from "../../../packages/api/src/server/quantdata-client.ts";

// The whale_oi source on real Postgres: stored prints become whale contracts after the day ends, the
// daily open interest history grades them, and flow.optionWhales shows the result. The Quant Data
// answers are made up. The suite then applies the guarded rollback of migration 0134.

let testDatabase: PostgresTestDatabase;
let databaseResource: DatabaseResource;

// Thursday 2026-12-10, 13:00 New York.
const AT = new Date("2026-12-10T18:00:00.000Z");
// The next day before the option session closes, then after the weekend.
const FRIDAY = new Date("2026-12-11T15:00:00.000Z");
const MONDAY = new Date("2026-12-14T15:00:00.000Z");

const sweep = (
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
  openInterest: 500,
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

/** One session map per strike; a missing strike gets HTTP 422 ("data-unavailable"). */
const clientWith = (
  history: Readonly<Record<number, Readonly<Record<string, number>>>>
): QuantDataClient & { asked: number[] } => {
  const asked: number[] = [];
  return {
    asked,
    cooldownSeconds: () => 0,
    freeStarts: () => 24,
    request: async (_endpoint, payload): Promise<QuantDataResult> => {
      const { strikePrice } = payload["filter"] as { strikePrice: number };
      asked.push(strikePrice);
      const sessions = history[strikePrice];
      if (sessions === undefined)
        return {
          httpStatus: 422,
          message: "no data",
          ok: false,
          reason: "http",
          retryAfterSeconds: null,
        };
      const data = Object.fromEntries(
        Object.entries(sessions).map(([day, callOpenInterest]) => [
          day,
          { callOpenInterest, putOpenInterest: 0 },
        ])
      );
      return { body: { data }, data, ok: true };
    },
  };
};

/** A small print of every option ticker: the day before it is then complete. */
const sessionStart = (at: Date): FlowOptionPrintRecord[] =>
  (
    [
      ["SPY", "SPY"],
      ["ES", "SPX"],
      ["QQQ", "QQQ"],
      ["NQ", "NDX"],
      ["IWM", "IWM"],
      ["NVDA", "NVDA"],
    ] as const
  ).map(([symbol, ticker]) =>
    sweep(`${ticker}-${at.getTime()}`, {
      premium: 10_000,
      size: 10,
      strike: 1,
      symbol,
      ticker,
      tradedAt: at,
    })
  );

describe("flow whale contracts on real Postgres", { concurrent: false }, () => {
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

  it("finds, grades and shows the whales of a day", async () => {
    const repository = createFlowRepository(databaseResource.db);
    await repository.insertOptionPrints([
      sweep("kept", { premium: 3_000_000 }),
      sweep("gone", { premium: 2_000_000, strike: 710 }),
      sweep("silent", { strike: 720 }),
      sweep("ndx", { strike: 25_000, symbol: "NQ", ticker: "NDX" }),
      // Inside the open interest: no whale.
      sweep("within", { openInterest: 1000, strike: 730 }),
      // The check day is no finished day on Friday.
      sweep("friday", {
        strike: 740,
        tradedAt: new Date("2026-12-11T14:45:00.000Z"),
      }),
    ]);
    const friday = clientWith({
      700: { "2026-12-10": 500, "2026-12-11": 1600 },
      // Still the old count on the morning of the check day.
      710: { "2026-12-10": 500, "2026-12-11": 500 },
      25000: { "2026-12-10": 500, "2026-12-11": 900 },
    });
    const collect = (client: QuantDataClient, now: Date) =>
      collectWhaleOpenInterest({ client, dryRun: false, now, repository });

    // Five tickers have no print of Friday yet, so the last prints of Thursday can be missing.
    await expect(collect(friday, FRIDAY)).resolves.toMatchObject({
      message: "0 whale contracts found, 0 asked, 0 graded",
    });
    await repository.insertOptionPrints(sessionStart(FRIDAY));
    await expect(collect(friday, FRIDAY)).resolves.toMatchObject({
      message: "4 whale contracts found, 4 asked, 2 graded",
      status: "ok",
    });
    // The largest premium first; the same minute asks nothing twice and adds nothing twice.
    expect(friday.asked.slice(0, 2)).toEqual([700, 710]);
    await expect(collect(friday, FRIDAY)).resolves.toMatchObject({
      message: "0 whale contracts found, 0 asked, 0 graded",
      status: "empty",
    });

    const before = await readFlowOptionWhales(
      { chain: undefined, flow: repository },
      { ticker: "SPY" },
      FRIDAY
    );
    expect(
      before.whales
        .filter((whale) => whale.tradeDay === "2026-12-10")
        .map((whale) => [
          whale.strike,
          whale.nextDay.state,
          whale.nextDay.source,
        ])
    ).toEqual([
      [700, "still_open", "history"],
      [710, "waiting", null],
      [720, "waiting", null],
    ]);

    const monday = clientWith({
      710: { "2026-12-10": 500, "2026-12-11": 500, "2026-12-14": 500 },
      740: { "2026-12-11": 500, "2026-12-14": 700 },
    });
    await repository.insertOptionPrints(
      sessionStart(new Date(MONDAY.getTime() - 60_000))
    );
    // The whale of Friday was never asked, so it comes first.
    await expect(collect(monday, MONDAY)).resolves.toMatchObject({
      message: "1 whale contracts found, 3 asked, 2 graded",
    });
    expect(monday.asked[0]).toBe(740);

    const stored = await repository.readWhaleContracts({
      from: "2026-12-01",
      ticker: "SPY",
    });
    expect(
      stored.map((row) => [
        row.tradeDay,
        row.strike,
        row.state,
        row.nextOpenInterest,
        row.nextSource,
        row.attempts,
      ])
    ).toEqual([
      ["2026-12-11", 740, "partly_open", 700, "history", 1],
      ["2026-12-10", 700, "still_open", 1600, "history", 1],
      ["2026-12-10", 710, "gone", 500, "history", 2],
      ["2026-12-10", 720, "waiting", null, null, 2],
    ]);
    await expect(
      repository.readWhaleContracts({ from: "2026-12-01", ticker: "NDX" })
    ).resolves.toMatchObject([{ state: "partly_open", strike: 25_000 }]);

    // Eleven days later the silent contract is given up.
    await collect(clientWith({}), new Date("2026-12-21T15:00:00.000Z"));
    const [silent] = (
      await repository.readWhaleContracts({ from: "2026-12-10", ticker: "SPY" })
    ).filter((row) => row.strike === 720);
    expect(silent).toMatchObject({ nextOpenInterest: null, state: "no_data" });
  });

  it("does not change a graded row", async () => {
    const repository = createFlowRepository(databaseResource.db);
    const read = async () =>
      (
        await repository.readWhaleContracts({
          from: "2026-12-10",
          ticker: "SPY",
        })
      ).find((row) => row.strike === 700);
    const graded = await read();
    await repository.recordWhaleAttempt({
      expiry: "2027-03-19",
      gradedAt: null,
      historyNextOpenInterest: 1,
      historyOpenInterest: 1,
      lastAttemptAt: MONDAY,
      lastMessage: "late",
      nextOpenInterest: null,
      nextSource: null,
      right: "call",
      state: "waiting",
      strike: 700,
      ticker: "SPY",
      tradeDay: "2026-12-10",
    });
    await expect(read()).resolves.toEqual(graded);
  });

  it.each([
    ["a result without a count", { state: "gone" as const }],
    ["a count without a source", { nextOpenInterest: 5, state: "gone" }],
    ["an end without a time", { gradedAt: null, state: "no_data" as const }],
    ["a size inside the open interest", { sweepSize: 500 }],
  ])("refuses %s", async (_what, overrides) => {
    const repository = createFlowRepository(databaseResource.db);
    const [row] = await repository.readWhaleContracts({
      from: "2026-12-10",
      ticker: "NDX",
    });
    if (row === undefined) throw new Error("no stored row");
    await expect(
      repository.insertWhaleContracts([
        {
          ...row,
          nextOpenInterest: null,
          nextSource: null,
          state: "no_data",
          strike: 26_000,
          ...overrides,
        } as typeof row,
      ])
    ).rejects.toThrow();
  });

  it("the guarded rollback restores the sample check, and the view works without the table", async () => {
    const rollback = readFileSync(
      new URL(
        "../../../packages/db/rollback/0134_flow_whale_contracts.down.sql",
        import.meta.url
      ),
      "utf8"
    );
    await databaseResource.db.execute(rollback);
    const repository = createFlowRepository(databaseResource.db);
    const { whales } = await readFlowOptionWhales(
      { chain: undefined, flow: repository },
      { ticker: "SPY" },
      FRIDAY
    );
    // The history graded this contract; without the table it waits for a print again.
    expect(whales.find((whale) => whale.strike === 700)?.nextDay.state).toBe(
      "waiting"
    );
    await expect(
      repository.recordSample({
        at: MONDAY,
        items: 0,
        message: null,
        source: "whale_oi",
        status: "empty",
        symbol: "SPY",
      })
    ).rejects.toThrow();
  });
});
