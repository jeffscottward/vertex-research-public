// What: whole-market valuation scan storage (valuationScan.*): one run per New York market date
// (when it was collected, the sources and the universe size) and one row per US listed stock of
// that run with its inputs (price, market cap, trailing-twelve-month revenue and net income,
// equity, long-term debt), the four rule values the server computed and the stock's list.
// Rows cascade with their run; a collect keeps the newest runs only. Research only: nothing here
// places, changes or cancels an order.
// Used by: packages/db/src/server/valuation-scan.ts.
// See: docs/vertex-rebuild/designs/valuation-screen/design.md (Whole-market scan).
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";

import { utcTimestamp } from "./timestamp.ts";

export type ValuationScanListValue = "full" | "wide" | "outside" | "undecided";

export const valuationScanRuns = pgTable(
  "valuation_scan_runs",
  {
    asOf: date("as_of", { mode: "string" }).primaryKey(),
    collectedAt: utcTimestamp("collected_at").notNull(),
    source: text("source").notNull(),
    universe: integer("universe").notNull(),
    stored: integer("stored").notNull(),
    full: integer("full_count").notNull(),
    wide: integer("wide_count").notNull(),
    outside: integer("outside_count").notNull(),
    undecided: integer("undecided_count").notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "valuation_scan_runs_fields_check",
      sql`char_length(${table.source}) between 1 and 300 and ${table.universe} >= 0 and ${table.stored} >= 0 and ${table.full} >= 0 and ${table.wide} >= 0 and ${table.outside} >= 0 and ${table.undecided} >= 0`
    ),
  ]
);

export const valuationScanRows = pgTable(
  "valuation_scan_rows",
  {
    asOf: date("as_of", { mode: "string" })
      .notNull()
      .references(() => valuationScanRuns.asOf, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    cik: text("cik"),
    name: text("name").notNull(),
    sector: text("sector"),
    industry: text("industry"),
    price: doublePrecision("price"),
    marketCap: doublePrecision("market_cap"),
    revenueTtm: doublePrecision("revenue_ttm"),
    netIncomeTtm: doublePrecision("net_income_ttm"),
    ttmThrough: date("ttm_through", { mode: "string" }),
    equity: doublePrecision("equity"),
    balanceDate: date("balance_date", { mode: "string" }),
    longTermDebt: doublePrecision("long_term_debt"),
    longTermDebtReported: boolean("long_term_debt_reported"),
    priceToSales: doublePrecision("price_to_sales"),
    longTermDebtToEquity: doublePrecision("long_term_debt_to_equity"),
    netMargin: doublePrecision("net_margin"),
    priceToBook: doublePrecision("price_to_book"),
    list: text("list").$type<ValuationScanListValue>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.asOf, table.symbol] }),
    index("valuation_scan_rows_as_of_list_idx").on(table.asOf, table.list),
    check(
      "valuation_scan_rows_fields_check",
      sql`${table.list} in ('full', 'wide', 'outside', 'undecided') and char_length(${table.symbol}) between 1 and 12 and char_length(${table.name}) between 1 and 200`
    ),
  ]
);

export type ValuationScanRunRow = typeof valuationScanRuns.$inferSelect;
export type ValuationScanStoredRow = typeof valuationScanRows.$inferSelect;
