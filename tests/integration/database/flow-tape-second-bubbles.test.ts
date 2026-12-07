import {
  createFlowRepository,
  createNodeDatabase,
  type FlowTapeSecondBubblesRecord,
} from "@darkfactory/db/server";
import { migrate } from "@darkfactory/db/server/migration";
import {
  createPostgresTestDatabase,
  dropPostgresTestDatabase,
  type PostgresTestDatabase,
} from "@darkfactory/testkit/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let testDatabase: PostgresTestDatabase;
let databaseResource: ReturnType<typeof createNodeDatabase>;

const MINUTE = new Date("2026-12-01T15:00:00.000Z");
const NEXT = new Date("2026-12-01T15:01:00.000Z");
const AFTER = new Date("2026-12-01T15:02:00.000Z");

const bubbleRow = (
  symbol: FlowTapeSecondBubblesRecord["symbol"],
  minute: Date,
  trades: number,
  buy: number,
  sell: number,
  unknown: number,
  price: number
): FlowTapeSecondBubblesRecord => ({
  buyContracts: [buy, ...new Array<number>(59).fill(0)],
  contract: `${symbol}Z6`,
  covered: "1".repeat(60),
  minute,
  sellContracts: [sell, ...new Array<number>(59).fill(0)],
  symbol,
  totalTrades: trades,
  trades: [trades, ...new Array<number>(59).fill(0)],
  unknownContracts: [unknown, ...new Array<number>(59).fill(0)],
  vwapPrices: [price, ...new Array<number>(59).fill(0)],
});

const ZEROS = `{${new Array<number>(60).fill(0).join(",")}}`;
const MASK = "1".repeat(60);

describe("flow tape second bubbles on real Postgres", {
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

  it("stores rows, replaces only when total_trades >= stored, and reads ascending in [from, to)", async () => {
    const flow = createFlowRepository(databaseResource.db);
    expect(
      await flow.upsertTapeSecondBubbles([
        bubbleRow("ES", MINUTE, 8, 5, 2, 1, 6000.25),
        bubbleRow("ES", NEXT, 3, 0, 3, 0, 6000.0),
      ])
    ).toBe(2);

    // Fewer trades must not overwrite stored minute
    expect(
      await flow.upsertTapeSecondBubbles([
        bubbleRow("ES", MINUTE, 4, 2, 2, 0, 6001.0),
      ])
    ).toBe(0);

    // Greater or equal trades overwrites stored minute
    expect(
      await flow.upsertTapeSecondBubbles([
        bubbleRow("ES", MINUTE, 9, 6, 2, 1, 6000.5),
      ])
    ).toBe(1);

    const rows = await flow.readTapeSecondBubbles({
      from: MINUTE,
      symbol: "ES",
      to: AFTER,
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]?.totalTrades).toBe(9);
    expect(rows[0]?.buyContracts[0]).toBe(6);
    expect(rows[0]?.vwapPrices[0]).toBe(6000.5);
    expect(rows[1]?.minute).toEqual(NEXT);
  });

  it("enforces check constraints against short arrays, negative values, and NaN/Infinity vwap_prices", async () => {
    const insert =
      "INSERT INTO flow_tape_second_bubbles (buy_contracts, contract, covered, minute, sell_contracts, symbol, total_trades, trades, unknown_contracts, vwap_prices) VALUES ($1::integer[], $2, $3, $4, $5::integer[], $6, $7, $8::integer[], $9::integer[], $10::double precision[])";
    await expect(
      testDatabase.query(insert, [
        "{1,2}",
        "ESZ6",
        MASK,
        AFTER,
        ZEROS,
        "ES",
        1,
        ZEROS,
        ZEROS,
        ZEROS,
      ])
    ).rejects.toThrow(/flow_tape_second_bubbles_check/);

    const nanPrices = `{NaN,${new Array<number>(59).fill(0).join(",")}}`;
    await expect(
      testDatabase.query(insert, [
        ZEROS,
        "ESZ6",
        MASK,
        AFTER,
        ZEROS,
        "ES",
        1,
        ZEROS,
        ZEROS,
        nanPrices,
      ])
    ).rejects.toThrow(/flow_tape_second_bubbles_check/);

    const infPrices = `{Infinity,${new Array<number>(59).fill(0).join(",")}}`;
    await expect(
      testDatabase.query(insert, [
        ZEROS,
        "ESZ6",
        MASK,
        AFTER,
        ZEROS,
        "ES",
        1,
        ZEROS,
        ZEROS,
        infPrices,
      ])
    ).rejects.toThrow(/flow_tape_second_bubbles_check/);
  });
});
