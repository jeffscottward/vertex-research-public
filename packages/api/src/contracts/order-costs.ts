import { oc } from "@orpc/contract";
import { z } from "zod";

// Read-only fill cost report of owner option orders (docs/order-costs.md): effective spread,
// slippage and markout per symbol and structure, from the quote the server had at the send and the
// stored IBKR fills. Trading data: operator and read-only viewer sessions only, never agent keys.
// Nothing here can place, change or cancel an order.

export const ORDER_COST_STRUCTURES = [
  "single call",
  "single put",
  "vertical",
  "calendar",
  "other combo",
] as const;
/** A group with fewer orders is marked as a small sample. */
export const ORDER_COST_SMALL_SAMPLE = 10;

const count = z.number().int().nonnegative();
const amount = z.number().finite();

const OrderCostMarkoutSchema = z.strictObject({
  /** Per share, weighted by units; null without a marked order. */
  average: amount.nullable(),
  /** Orders whose fills all have a mark. */
  orders: count,
  usd: amount.nullable(),
});

const OrderCostGroupSchema = z.strictObject({
  costUsd: amount,
  effectiveSpread: amount,
  fills: count,
  markout1d: OrderCostMarkoutSchema,
  markout30m: OrderCostMarkoutSchema,
  orders: count,
  quoteAgeSeconds: amount,
  quotedSpread: amount,
  quotedSpreadPaidPct: amount.nullable(),
  /** Orders with a fill more than 5 minutes after the send. */
  restedOrders: count,
  slippage: amount,
  structure: z.enum(ORDER_COST_STRUCTURES),
  symbol: z.string(),
  units: amount,
});

export const OrderCostReportSchema = z.strictObject({
  asOf: z.string(),
  coverage: z.strictObject({
    excludedOrders: z.strictObject({
      crossed: count,
      missing: count,
      oneSided: count,
      stale: count,
      unevenLegs: count,
    }),
    fills: count,
    fillsMeasured: count,
    fillsWithoutUsableQuote: count,
    ordersMeasured: count,
    ordersWithFills: count,
    ordersWithoutFill: count,
  }),
  groups: z.array(OrderCostGroupSchema),
  lastFillStoredAt: z.string().nullable(),
  since: z.string(),
});

export type OrderCostGroup = z.infer<typeof OrderCostGroupSchema>;
export type OrderCostMarkout = z.infer<typeof OrderCostMarkoutSchema>;
export type OrderCostReport = z.infer<typeof OrderCostReportSchema>;

export const orderCostsContract = {
  report: oc
    .errors({
      FORBIDDEN: { message: "Forbidden", status: 403 },
      STORAGE_ERROR: {
        message: "The stored order quotes and fills could not be read",
        status: 503,
      },
      UNAUTHORIZED: { message: "Authentication required", status: 401 },
    })
    .route({
      method: "GET",
      operationId: "orderCosts.report",
      path: "/order-costs/report",
      summary:
        "Read-only fill costs of owner option orders: spread, slippage and markout per symbol and structure",
      tags: ["Orders"],
    })
    .input(
      z.strictObject({
        days: z.coerce.number().int().min(1).max(365).default(90),
      })
    )
    .output(OrderCostReportSchema),
};
