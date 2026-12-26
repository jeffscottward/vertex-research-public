import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it } from "vitest";

import type { DatabaseExecutor } from "./client.ts";
import { createOrderCostsRepository } from "./order-costs.ts";

// The statements of the repository. Their effect in Postgres:
// tests/integration/database/order-costs.test.ts.

const AT = new Date("2026-12-22T15:00:00.000Z");

const harness = () => {
  const statements: { params: unknown[]; sql: string }[] = [];
  const database = drizzle(async (sql, params) => {
    statements.push({ params, sql });
    return { rows: [] };
  });
  return {
    repository: createOrderCostsRepository(
      database as unknown as DatabaseExecutor
    ),
    statements,
  };
};

const FILL = {
  execId: "0001.01",
  executedAt: AT,
  expiry: "20270115",
  orderRef: "vertex-a",
  price: 2.15,
  quantity: 5,
  recordedAt: AT,
  right: "C",
  side: "BUY",
  strike: 100,
  symbol: "MOCKA",
} as const;

describe("order costs repository", () => {
  it("only adds quotes and fills, and ignores a row that is stored", async () => {
    const { repository, statements } = harness();
    await repository.recordFills([]);
    expect(statements).toEqual([]);
    await repository.recordFills([FILL]);
    await repository.recordQuote({
      legs: [],
      orderRef: "vertex-a",
      submittedAt: AT,
      symbol: "MOCKA",
    });
    expect(statements.map(({ sql }) => sql)).toEqual([
      expect.stringMatching(
        /^insert into "vertex_order_fills" .* on conflict do nothing$/u
      ),
      expect.stringMatching(
        /^insert into "vertex_order_quotes" .* on conflict do nothing$/u
      ),
    ]);
  });

  it.each([
    ["30m", "mark_30m"],
    ["1d", "mark_1d"],
  ] as const)(
    "sets the %s mark only while it is empty",
    async (horizon, column) => {
      const { repository, statements } = harness();
      await repository.recordMark({
        execId: "0001.01",
        horizon,
        mark: 2.3,
        markedAt: AT,
      });
      expect(statements).toHaveLength(1);
      expect(statements[0]?.sql).toBe(
        `update "vertex_order_fills" set "${column}" = $1, "${column}_at" = $2 where ("vertex_order_fills"."exec_id" = $3 and "vertex_order_fills"."${column}" is null)`
      );
      expect(statements[0]?.params).toEqual([2.3, AT.toISOString(), "0001.01"]);
    }
  );

  it("reads the fills that wait for a mark, and whole orders for the report", async () => {
    const { repository, statements } = harness();
    expect(await repository.fillsAwaitingMark(AT)).toEqual([]);
    expect(await repository.readSince(AT)).toEqual({ fills: [], quotes: [] });
    const [waiting, fills, quotes] = statements.map(({ sql }) => sql);
    expect(waiting).toContain(
      '("vertex_order_fills"."mark_30m" is null or "vertex_order_fills"."mark_1d" is null)'
    );
    const recent =
      '"order_ref" in (select "order_ref" from "vertex_order_fills" where "vertex_order_fills"."recorded_at" >=';
    expect(fills).toContain(recent);
    expect(quotes).toContain(recent);
    expect(quotes).toContain('"vertex_order_quotes"."submitted_at" >=');
  });
});
