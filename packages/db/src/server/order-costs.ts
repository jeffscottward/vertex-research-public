import { and, asc, eq, gte, inArray, isNull, or } from "drizzle-orm";

import type { OrderFillRow, OrderQuoteRow } from "../schema/order-costs.ts";
import { vertexOrderFills, vertexOrderQuotes } from "../schema/index.ts";
import type { DatabaseExecutor } from "./client.ts";

// Fill cost measurement of owner option orders (docs/order-costs.md, migration
// 0130_vertex_order_costs). Rows are only added; the one update sets a mark column that is still
// null. Nothing in the order path reads this repository.

export type OrderFillMarkHorizon = "30m" | "1d";
export type OrderFillInput = Omit<
  OrderFillRow,
  "mark1d" | "mark1dAt" | "mark30m" | "mark30mAt"
>;

export type OrderCostsRepository = Readonly<{
  /** Fills executed since `executedSince` that still have no mark for a horizon. */
  fillsAwaitingMark: (executedSince: Date) => Promise<OrderFillRow[]>;
  /**
   * Every fill of the orders with a fill stored since `since`, and the quotes of these orders and of
   * the orders sent since then.
   */
  readSince: (
    since: Date
  ) => Promise<Readonly<{ fills: OrderFillRow[]; quotes: OrderQuoteRow[] }>>;
  /** Adds the fills that are not stored yet. */
  recordFills: (fills: readonly OrderFillInput[]) => Promise<void>;
  /** Sets the mark of a fill once; a later mark for the same horizon is ignored. */
  recordMark: (
    input: Readonly<{
      execId: string;
      horizon: OrderFillMarkHorizon;
      mark: number;
      markedAt: Date;
    }>
  ) => Promise<void>;
  recordQuote: (quote: OrderQuoteRow) => Promise<void>;
}>;

export const createOrderCostsRepository = (
  database: DatabaseExecutor
): OrderCostsRepository => ({
  fillsAwaitingMark: async (executedSince) =>
    await database
      .select()
      .from(vertexOrderFills)
      .where(
        and(
          gte(vertexOrderFills.executedAt, executedSince),
          or(isNull(vertexOrderFills.mark30m), isNull(vertexOrderFills.mark1d))
        )
      ),
  readSince: async (since) => {
    const refs = database
      .select({ orderRef: vertexOrderFills.orderRef })
      .from(vertexOrderFills)
      .where(gte(vertexOrderFills.recordedAt, since));
    const fills = await database
      .select()
      .from(vertexOrderFills)
      .where(inArray(vertexOrderFills.orderRef, refs))
      .orderBy(asc(vertexOrderFills.recordedAt), asc(vertexOrderFills.execId));
    const quotes = await database
      .select()
      .from(vertexOrderQuotes)
      .where(
        or(
          gte(vertexOrderQuotes.submittedAt, since),
          inArray(vertexOrderQuotes.orderRef, refs)
        )
      )
      .orderBy(asc(vertexOrderQuotes.submittedAt));
    return { fills, quotes };
  },
  recordFills: async (fills) => {
    if (fills.length === 0) return;
    await database
      .insert(vertexOrderFills)
      .values([...fills])
      .onConflictDoNothing();
  },
  recordMark: async ({ execId, horizon, mark, markedAt }) => {
    const [column, values] =
      horizon === "30m"
        ? [vertexOrderFills.mark30m, { mark30m: mark, mark30mAt: markedAt }]
        : [vertexOrderFills.mark1d, { mark1d: mark, mark1dAt: markedAt }];
    await database
      .update(vertexOrderFills)
      .set(values)
      .where(and(eq(vertexOrderFills.execId, execId), isNull(column)));
  },
  recordQuote: async (quote) => {
    await database
      .insert(vertexOrderQuotes)
      .values(quote)
      .onConflictDoNothing();
  },
});
