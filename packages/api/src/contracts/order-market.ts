import { z } from "zod";

// Market checks of the order ticket (docs/vertex-orders.md, "Market checks"): halt status, live bid
// and ask, and price steps of one order. Read-only advice: no order rule uses it, and every value
// that is missing, old or not live is a named reason, never a guess.

/** Halt status and quotes older than this are unknown. The price steps are contract data and stay. */
export const ORDER_MARKET_MAX_AGE_MS = 30_000;

export const ORDER_MARKET_MAX_LEGS = 6;

export const OrderSymbolSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9.]{0,9}$/, "Symbol must be 1-10 letters");

export const OrderMarketLegSchema = z
  .object({
    expiry: z.string().regex(/^\d{8}$/, "Expiry must be YYYYMMDD"),
    right: z.enum(["C", "P"]),
    strike: z.number().finite().positive().max(100_000),
  })
  .strict();
export type OrderMarketLeg = z.infer<typeof OrderMarketLegSchema>;

export const OrderMarketRequestSchema = z
  .object({
    // The option legs of the order; empty for a share order.
    legs: z.array(OrderMarketLegSchema).max(ORDER_MARKET_MAX_LEGS),
    symbol: OrderSymbolSchema,
  })
  .strict();
export type OrderMarketRequest = z.infer<typeof OrderMarketRequestSchema>;

export const OrderMarketUnknownSchema = z.enum([
  "ambiguous-contract", // more than one contract matches
  "busy", // the history service is serving another request
  "crossed", // the bid is above the ask
  "market-closed", // outside the US regular session: nothing live is read
  "missing", // IBKR sent no usable value in time
  "no-permission", // no market data subscription for it
  "not-configured", // no history service
  "not-live", // delayed or frozen data
  "one-sided", // a bid or an ask, not both
  "switched-off", // the option quotes switch of the history service is off
  "no-answer", // the service or IBKR did not answer
  "no-contract", // IBKR has no such stock or option
  "unsupported", // the history service is older than this check
]);
export type OrderMarketUnknown = z.infer<typeof OrderMarketUnknownSchema>;

export const OrderMarketHaltSchema = z.object({
  // With state "unconfirmed": what IBKR reported in data that is not live.
  kind: z.enum(["general", "volatility"]).nullable(),
  reason: OrderMarketUnknownSchema.nullable(),
  state: z.enum(["halted", "not-halted", "unconfirmed"]),
});
export type OrderMarketHalt = z.infer<typeof OrderMarketHaltSchema>;

/** The price step from this price up to the next band. The first band starts at 0. */
export const OrderPriceBandSchema = z.object({
  from: z.number().nonnegative(),
  increment: z.number().positive(),
});
export type OrderPriceBand = z.infer<typeof OrderPriceBandSchema>;

export const OrderMarketInstrumentSchema = z.object({
  bands: z.array(OrderPriceBandSchema).min(1).nullable(),
  bandsReason: OrderMarketUnknownSchema.nullable(),
  // A live quote with 0 < bid <= ask, else null and the reason.
  quote: z.object({ ask: z.number(), bid: z.number() }).nullable(),
  quoteReason: OrderMarketUnknownSchema.nullable(),
});
export type OrderMarketInstrument = z.infer<typeof OrderMarketInstrumentSchema>;

export const OrderMarketCheckSchema = z.object({
  // Age of the halt status and the quotes when the server answered; null when nothing live was read.
  ageMs: z.number().int().nonnegative().nullable(),
  halt: OrderMarketHaltSchema,
  // In the order of the request.
  legs: z.array(OrderMarketInstrumentSchema).max(ORDER_MARKET_MAX_LEGS),
  // The stock: its quote and price steps are read for a share order only.
  underlying: OrderMarketInstrumentSchema,
});
export type OrderMarketCheck = z.infer<typeof OrderMarketCheckSchema>;
