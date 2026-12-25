import { readFileSync } from "node:fs";

import {
  createNodeDatabase,
  createOrderCostsRepository,
  type DatabaseResource,
  type OrderCostsRepository,
  type OrderFillInput,
  type OrderQuoteRow,
  openRequestScope,
} from "@darkfactory/db/server";
import { migrate } from "@darkfactory/db/server/migration";
import {
  createPostgresTestDatabase,
  dropPostgresTestDatabase,
  type PostgresTestDatabase,
} from "@darkfactory/testkit/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ApiContext } from "../../../packages/api/src/server/context.ts";
import { withOrderQuoteCapture } from "../../../packages/api/src/server/order-quote-capture.ts";

// Order-time quotes, fills and marks in Postgres (docs/order-costs.md): repository rules, table
// checks, and the migration with its rollback on a clean database. Fictional values only.

const read = (path: string) =>
  readFileSync(
    new URL(`../../../packages/db/${path}`, import.meta.url),
    "utf8"
  );
const migrationSql = read("migrations/0130_vertex_order_costs.sql");
const rollbackSql = read("rollback/0130_vertex_order_costs.down.sql");

let testDatabase: PostgresTestDatabase | undefined;
let resource: DatabaseResource | undefined;
const postgres = (): PostgresTestDatabase => {
  if (testDatabase === undefined) throw new Error("Database not started");
  return testDatabase;
};
const repository = (): OrderCostsRepository => {
  if (resource === undefined) throw new Error("Database not started");
  return createOrderCostsRepository(resource.db);
};

const at = (day: number, hour = 15) => new Date(Date.UTC(2026, 11, day, hour));
const fill = (fields: Partial<OrderFillInput> = {}): OrderFillInput => ({
  execId: "0001.01",
  executedAt: at(10),
  expiry: "20270115",
  orderRef: "vertex-a",
  price: 2.15,
  quantity: 5,
  recordedAt: at(10),
  right: "C",
  side: "BUY",
  strike: 102.5,
  symbol: "MOCKA",
  ...fields,
});
const quote = (fields: Partial<OrderQuoteRow> = {}): OrderQuoteRow => ({
  legs: [
    {
      ask: 2.2,
      askSize: null,
      bid: null,
      bidSize: null,
      expiry: "20270115",
      quoteAt: at(9).toISOString(),
      ratio: 1,
      right: "C",
      side: "BUY",
      source: "ibkr-chain",
      strike: 102.5,
    },
  ],
  orderRef: "vertex-a",
  submittedAt: at(9),
  symbol: "MOCKA",
  ...fields,
});

describe("order costs (Postgres)", () => {
  beforeAll(async () => {
    testDatabase = await createPostgresTestDatabase();
    resource = createNodeDatabase({
      connectionString: testDatabase.databaseUrl,
      maxConnections: 2,
    });
    await migrate(resource.db);
  }, 60_000);

  afterAll(async () => {
    try {
      await resource?.close();
    } finally {
      if (testDatabase !== undefined)
        await dropPostgresTestDatabase(testDatabase);
    }
  });

  it("rolls back and applies again on a clean database", async () => {
    const tables = async () =>
      (
        await postgres().query<{ name: string }>(
          "select table_name as name from information_schema.tables where table_name in ('vertex_order_fills', 'vertex_order_quotes') order by 1"
        )
      ).map((row) => row.name);
    expect(await tables()).toEqual([
      "vertex_order_fills",
      "vertex_order_quotes",
    ]);
    await postgres().query(rollbackSql);
    expect(await tables()).toEqual([]);
    await postgres().query(migrationSql);
    expect(await tables()).toEqual([
      "vertex_order_fills",
      "vertex_order_quotes",
    ]);
  });

  it("stores a quote and a fill once, and never changes them", async () => {
    const store = repository();
    await store.recordQuote(quote());
    await store.recordQuote(quote({ symbol: "OTHER" }));
    await store.recordFills([]);
    await store.recordFills([fill()]);
    await store.recordFills([
      fill({ price: 9 }),
      fill({ execId: "0002.01", executedAt: null, recordedAt: at(20) }),
    ]);
    const rows = await store.readSince(at(1));
    expect(rows.quotes).toEqual([quote()]);
    expect(rows.fills).toEqual([
      {
        ...fill(),
        mark1d: null,
        mark1dAt: null,
        mark30m: null,
        mark30mAt: null,
      },
      expect.objectContaining({ execId: "0002.01", executedAt: null }),
    ]);
  });

  it("reads whole orders: every fill and quote of an order with a recent fill", async () => {
    const store = repository();
    await store.recordQuote(quote({ orderRef: "vertex-old" }));
    await store.recordFills([
      fill({ execId: "0003.01", orderRef: "vertex-old" }),
    ]);
    await store.recordQuote(
      quote({ orderRef: "vertex-open", submittedAt: at(19) })
    );
    // vertex-a: sent on the 9th, filled on the 10th and stored again on the 20th.
    const rows = await store.readSince(at(18));
    expect(rows.fills.map((row) => row.execId)).toEqual(["0001.01", "0002.01"]);
    expect(rows.quotes.map((row) => row.orderRef)).toEqual([
      "vertex-a",
      "vertex-open",
    ]);
  });

  it("keeps the first mark and lists the fills that wait for one", async () => {
    const store = repository();
    const waiting = async () =>
      (await store.fillsAwaitingMark(at(10))).map((row) => row.execId).sort();
    expect(await waiting()).toEqual(["0001.01", "0003.01"]);
    expect(await store.fillsAwaitingMark(at(11))).toEqual([]);
    for (const [horizon, mark] of [
      ["30m", 2.3],
      ["30m", 9],
      ["1d", 0],
      ["1d", 9],
    ] as const)
      await store.recordMark({
        execId: "0001.01",
        horizon,
        mark,
        markedAt: at(11),
      });
    expect(await waiting()).toEqual(["0003.01"]);
    const { fills } = await store.readSince(at(1));
    expect(fills.find((row) => row.execId === "0001.01")).toMatchObject({
      mark1d: 0,
      mark1dAt: at(11),
      mark30m: 2.3,
      mark30mAt: at(11),
    });
  });

  it("does not hold back an order while the table is locked: the real request scope", async () => {
    if (testDatabase === undefined || resource === undefined)
      throw new Error("Database not started");
    const scope = await openRequestScope({
      connectionString: testDatabase.databaseUrl,
      schedule: () => undefined,
    });
    const context = {
      repositories: { orderCosts: createOrderCostsRepository(scope.db) },
      requestId: "request-locked",
      scheduleDatabaseTask: scope.schedule,
    } as unknown as ApiContext;
    const store = repository();
    const lockedRow = async () =>
      (await store.readSince(at(1))).quotes.filter(
        (row) => row.orderRef === "vertex-locked"
      );
    let finalized: Promise<void> | undefined;
    await resource.db.transaction(async (locker) => {
      await locker.execute(
        "lock table vertex_order_quotes in access exclusive mode"
      );
      const result = await withOrderQuoteCapture(context, async (order) => {
        order.capture({
          legs: [
            {
              expiry: "20270115",
              ratio: 1,
              right: "C",
              side: "BUY",
              strike: 100,
            },
          ],
          orderRef: "vertex-locked",
          submittedAt: at(9),
          symbol: "MOCKA",
        });
        // The order still uses the one connection of the request.
        await scope.db.execute("select 1");
        return "placed";
      });
      // The answer is here while the insert still waits for the lock.
      expect(result).toBe("placed");
      finalized = scope.finalize();
    });
    await finalized;
    expect(await lockedRow()).toHaveLength(1);
  });

  it.each([
    ["price", { price: -1 }],
    ["quantity", { quantity: 0 }],
    ["quantity", { quantity: Number.POSITIVE_INFINITY }],
    ["strike", { strike: 0 }],
    ["expiry", { expiry: "2027-01-15" }],
    ["symbol", { symbol: "" }],
  ] as const)("refuses a fill with a bad %s", async (_name, fields) => {
    await expect(
      repository().recordFills([fill({ execId: "bad.01", ...fields })])
    ).rejects.toThrow();
  });

  it("refuses a quote without legs and a negative mark", async () => {
    await expect(
      repository().recordQuote(quote({ legs: [], orderRef: "vertex-bad" }))
    ).rejects.toThrow();
    await expect(
      repository().recordMark({
        execId: "0003.01",
        horizon: "1d",
        mark: -1,
        markedAt: at(11),
      })
    ).rejects.toThrow();
  });

  it("refuses the rollback while rows exist", async () => {
    await expect(postgres().query(rollbackSql)).rejects.toThrow(
      /refusing rollback/u
    );
    await postgres().query("ROLLBACK");
    expect((await repository().readSince(at(1))).quotes).not.toEqual([]);
  });
});
