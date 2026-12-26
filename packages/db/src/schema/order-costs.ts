import { sql } from "drizzle-orm";
import {
  check,
  doublePrecision,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

// Fill cost measurement of owner option orders (docs/order-costs.md, card
// vertex-order-quote-capture-tca): the option quote the server had when it sent an order, the IBKR
// fills of these orders, and the IBKR mark of a filled contract some time later. Measurement only:
// nothing in the order path reads these tables. No account number, net liquidation or user id.

const utcTimestamp = (name: string) =>
  timestamp(name, { mode: "date", withTimezone: true });

/** One leg of a sent order with the quote the server had; the quote fields are null without one. */
export type OrderQuoteLeg = Readonly<{
  ask: number | null;
  askSize: number | null;
  bid: number | null;
  bidSize: number | null;
  /** YYYYMMDD. */
  expiry: string;
  /** ISO time of the quote. */
  quoteAt: string | null;
  ratio: number;
  right: "C" | "P";
  side: "BUY" | "SELL";
  source: string | null;
  strike: number;
}>;

// Append-only. A go-live draft that the order bridge refused is sent again with the same ref, so the
// send time is part of the key; the newest row of a ref is the send that counts.
export const vertexOrderQuotes = pgTable(
  "vertex_order_quotes",
  {
    legs: jsonb("legs_json").$type<readonly OrderQuoteLeg[]>().notNull(),
    orderRef: text("order_ref").notNull(),
    submittedAt: utcTimestamp("submitted_at").notNull(),
    symbol: text("symbol").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.orderRef, table.submittedAt],
      name: "vertex_order_quotes_pk",
    }),
    index("vertex_order_quotes_submitted_at_idx").on(table.submittedAt),
    check(
      "vertex_order_quotes_fields_check",
      sql`char_length(${table.orderRef}) between 1 and 80 and char_length(${table.symbol}) between 1 and 24 and jsonb_typeof(${table.legs}) = 'array' and jsonb_array_length(${table.legs}) between 1 and 6`
    ),
  ]
);

// One IBKR execution of one option leg. mark_30m and mark_1d are the IBKR position marks of the
// contract some time after the fill (the first one in the window stays).
export const vertexOrderFills = pgTable(
  "vertex_order_fills",
  {
    execId: text("exec_id").primaryKey(),
    // Null when the IBKR time text cannot be read: the fill counts, without a markout.
    executedAt: utcTimestamp("executed_at"),
    expiry: text("expiry").notNull(),
    mark1d: doublePrecision("mark_1d"),
    mark1dAt: utcTimestamp("mark_1d_at"),
    mark30m: doublePrecision("mark_30m"),
    mark30mAt: utcTimestamp("mark_30m_at"),
    orderRef: text("order_ref").notNull(),
    price: doublePrecision("price").notNull(),
    quantity: doublePrecision("quantity").notNull(),
    recordedAt: utcTimestamp("recorded_at").notNull(),
    right: text("right").notNull().$type<"C" | "P">(),
    side: text("side").notNull().$type<"BUY" | "SELL">(),
    strike: doublePrecision("strike").notNull(),
    symbol: text("symbol").notNull(),
  },
  (table) => [
    index("vertex_order_fills_executed_at_idx").on(table.executedAt),
    index("vertex_order_fills_recorded_at_idx").on(table.recordedAt),
    check(
      "vertex_order_fills_fields_check",
      sql`char_length(${table.execId}) between 1 and 80 and char_length(${table.orderRef}) between 1 and 80 and char_length(${table.symbol}) between 1 and 24 and ${table.expiry} ~ '^[0-9]{8}$' and ${table.right} in ('C', 'P') and ${table.side} in ('BUY', 'SELL') and ${table.strike} > 0 and ${table.strike} < 'Infinity'::float8 and ${table.quantity} > 0 and ${table.quantity} < 'Infinity'::float8 and ${table.price} >= 0 and ${table.price} < 'Infinity'::float8`
    ),
    check(
      "vertex_order_fills_marks_check",
      sql`(${table.mark30m} is null) = (${table.mark30mAt} is null) and (${table.mark1d} is null) = (${table.mark1dAt} is null) and (${table.mark30m} is null or (${table.mark30m} >= 0 and ${table.mark30m} < 'Infinity'::float8)) and (${table.mark1d} is null or (${table.mark1d} >= 0 and ${table.mark1d} < 'Infinity'::float8))`
    ),
  ]
);

export type OrderQuoteRow = typeof vertexOrderQuotes.$inferSelect;
export type OrderFillRow = typeof vertexOrderFills.$inferSelect;
