import type { OrderQuoteRow } from "@darkfactory/db/server";

import type { ApiContext } from "./context.ts";
import { scheduleOrderCostTask } from "./order-cost-task.ts";
import { lastOrderQuote } from "./order-quote-book.ts";

// What: saves the option quote the server had when it sent an order (docs/order-costs.md).
// The order comes first: before the order is finished this file only reads memory, and no failure
// here reaches the order. The write is handed to the request's background scheduler after the
// handler and the placement lease are done, because a request has one database connection and an
// insert that waits would hold back the outcome row and the lease release.

type Leg = Readonly<{
  expiry: string;
  ratio: number;
  right: "C" | "P";
  side: "BUY" | "SELL";
  strike: number;
}>;

export type OrderQuoteCapture = Readonly<{
  /** Copies the quotes of the legs; call it directly before the gateway call. */
  capture: (
    order: Readonly<{
      legs: readonly Leg[];
      orderRef: string;
      submittedAt: Date;
      symbol: string;
    }>
  ) => void;
  /** The order did not reach IBKR (refused or not taken): nothing is stored. */
  discard: () => void;
}>;

const quoteRow = (
  order: Parameters<OrderQuoteCapture["capture"]>[0]
): OrderQuoteRow => ({
  legs: order.legs.map((leg) => {
    const quote = lastOrderQuote(
      { ...leg, symbol: order.symbol },
      order.submittedAt
    );
    return {
      ask: quote?.ask ?? null,
      askSize: quote?.askSize ?? null,
      bid: quote?.bid ?? null,
      bidSize: quote?.bidSize ?? null,
      expiry: leg.expiry,
      quoteAt: quote?.quoteAt.toISOString() ?? null,
      ratio: leg.ratio,
      right: leg.right,
      side: leg.side,
      source: quote?.source ?? null,
      strike: leg.strike,
    };
  }),
  orderRef: order.orderRef,
  submittedAt: order.submittedAt,
  symbol: order.symbol,
});

/**
 * Runs `placeOrder` and, once it has settled, schedules the write of the captured quote. The result
 * or error of `placeOrder` is always passed on unchanged.
 */
export const withOrderQuoteCapture = async <T>(
  context: ApiContext,
  placeOrder: (capture: OrderQuoteCapture) => Promise<T>
): Promise<T> => {
  const captured: { row: OrderQuoteRow | null } = { row: null };
  try {
    return await placeOrder({
      capture: (order) => {
        try {
          captured.row = quoteRow(order);
        } catch {
          // Measured as "missing".
        }
      },
      discard: () => {
        captured.row = null;
      },
    });
  } finally {
    const { row } = captured;
    const { orderCosts } = context.repositories;
    if (row !== null && orderCosts !== undefined)
      scheduleOrderCostTask(
        context,
        "quoteCapture",
        { orderRef: row.orderRef },
        () => orderCosts.recordQuote(row)
      );
  }
};
