// What: Finviz research data (finviz.stock, finviz.list, finviz.industries). finviz_stock_snapshots
// holds the newest parsed detail of one symbol (payload, no history) and the last problem of that
// symbol; finviz_page_snapshots holds the same for the list and group pages. finviz_request_gate holds
// one row per source: the lease of the one running read, the pause after a refusal and the day count.
// Research only: nothing here places, changes or cancels an order.
// Used by: packages/db/src/server/finviz.ts.
// See: docs/vertex-rebuild/designs/finviz-source/design.md, docs/vertex-rebuild/designs/finviz-lists/design.md.
import { sql } from "drizzle-orm";
import {
  check,
  date,
  integer,
  jsonb,
  pgTable,
  text,
} from "drizzle-orm/pg-core";

import { utcTimestamp } from "./timestamp.ts";

/** not_covered: Finviz has no page. unreadable: the page is not in the known form. */
export type FinvizProblem = "not_covered" | "unreadable";

export const finvizStockSnapshots = pgTable(
  "finviz_stock_snapshots",
  {
    checkedAt: utcTimestamp("checked_at").notNull(),
    fetchedAt: utcTimestamp("fetched_at"),
    /** FinvizStockDetail, checked against the contract schema when it is read. */
    payload: jsonb("payload").$type<unknown>(),
    /** Result of the last read; null when it succeeded. The payload of an earlier read stays. */
    problem: text("problem").$type<FinvizProblem>(),
    /** Id of the source adapter that read the payload; null until a read succeeds. */
    source: text("source"),
    /** The ticker as Finviz writes it (BRK-B). */
    ticker: text("ticker").primaryKey(),
  },
  (table) => [
    check(
      "finviz_stock_snapshots_fields_check",
      sql`char_length(${table.ticker}) between 1 and 12 and (${table.problem} is null or ${table.problem} in ('not_covered', 'unreadable')) and (${table.payload} is null) = (${table.fetchedAt} is null) and (${table.payload} is null) = (${table.source} is null) and (${table.payload} is not null or ${table.problem} is not null)`
    ),
  ]
);

export const finvizPageSnapshots = pgTable(
  "finviz_page_snapshots",
  {
    checkedAt: utcTimestamp("checked_at").notNull(),
    fetchedAt: utcTimestamp("fetched_at"),
    /** The page as the API names it: "list/upgrades" or "groups/industry". */
    page: text("page").primaryKey(),
    /** FinvizListDetail or FinvizIndustriesDetail, checked against the contract schema when it is read. */
    payload: jsonb("payload").$type<unknown>(),
    /** Result of the last read; null when it succeeded. The payload of an earlier read stays. */
    problem: text("problem").$type<FinvizProblem>(),
    /** Id of the source adapter that read the payload; null until a read succeeds. */
    source: text("source"),
  },
  (table) => [
    check(
      "finviz_page_snapshots_fields_check",
      sql`char_length(${table.page}) between 1 and 60 and (${table.problem} is null or ${table.problem} in ('not_covered', 'unreadable')) and (${table.payload} is null) = (${table.fetchedAt} is null) and (${table.payload} is null) = (${table.source} is null) and (${table.payload} is not null or ${table.problem} is not null)`
    ),
  ]
);

export const finvizRequestGate = pgTable(
  "finviz_request_gate",
  {
    /** New York day of `dayCount`. */
    day: date("day", { mode: "string" }).notNull(),
    dayCount: integer("day_count").notNull(),
    /** No new read starts before this time. */
    leaseUntil: utcTimestamp("lease_until").notNull(),
    /** Set after a refusal, or by an operator to stop the reader (a finite time). */
    pausedUntil: utcTimestamp("paused_until"),
    pauseReason: text("pause_reason"),
    /** Id of the source adapter, for example finviz_page. */
    source: text("source").primaryKey(),
  },
  (table) => [
    check(
      "finviz_request_gate_fields_check",
      sql`char_length(${table.source}) between 1 and 40 and ${table.dayCount} >= 0 and (${table.pausedUntil} is null or isfinite(${table.pausedUntil})) and (${table.pauseReason} is null or char_length(${table.pauseReason}) between 1 and 200)`
    ),
  ]
);

export type FinvizStockSnapshotRow = typeof finvizStockSnapshots.$inferSelect;
export type FinvizPageSnapshotRow = typeof finvizPageSnapshots.$inferSelect;
