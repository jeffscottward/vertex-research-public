// What: operator watchlist items, custom tracking baskets, pick-list snapshots, options plays, todos, and market notes.
// Used by: packages/db/src/schema/index.ts, packages/db/src/server/.
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { users } from "./auth-core.ts";
import { utcTimestamp } from "./timestamp.ts";

export const WATCHLIST_SYMBOL_PATTERN = /^[A-Z][A-Z0-9.-]{0,9}$/;

export const WATCHLIST_NOTE_MAX_LENGTH = 500;

export const watchlistItems = pgTable(
  "watchlist_items",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    note: text("note"),
    buyZoneLow: numeric("buy_zone_low"),
    buyZoneHigh: numeric("buy_zone_high"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("watchlist_items_user_symbol_unique_idx").on(
      table.userId,
      table.symbol
    ),
    check(
      "watchlist_items_symbol_check",
      sql`${table.symbol} ~ '^[A-Z][A-Z0-9.\\-]{0,9}$'`
    ),
    check(
      "watchlist_items_note_check",
      sql`${table.note} is null or char_length(${table.note}) <= 500`
    ),
    check(
      "watchlist_items_buy_zone_check",
      sql`(${table.buyZoneLow} is null or ${table.buyZoneLow} > 0) and (${table.buyZoneHigh} is null or ${table.buyZoneHigh} > 0) and (${table.buyZoneLow} is null or ${table.buyZoneHigh} is null or ${table.buyZoneLow} <= ${table.buyZoneHigh})`
    ),
  ]
);

// Private per-user custom baskets ("fake ETFs"): tracked price index only. No orders,
// intents, quantities held, or broker linkage. base_date null = base not fixed yet
// (fixed at the first full session close after creation).
export const BASKET_SYMBOL_PATTERN = /^[A-Z][A-Z0-9]{0,9}$/;

export const BASKET_NAME_MAX_LENGTH = 80;

export const BASKET_MAX_MEMBERS = 50;

export const baskets = pgTable(
  "baskets",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    name: text("name").notNull(),
    baseDate: date("base_date"),
    baseValue: numeric("base_value").default("100").notNull(),
    // Benchmark (SPY) close on base_date; kept so the benchmark line survives after the
    // base date leaves the one-year history window. Null = not known yet.
    benchmarkBasePrice: numeric("benchmark_base_price"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("baskets_user_symbol_unique_idx").on(
      table.userId,
      table.symbol
    ),
    check(
      "baskets_symbol_check",
      sql`${table.symbol} ~ '^[A-Z][A-Z0-9]{0,9}$'`
    ),
    check(
      "baskets_name_check",
      sql`char_length(trim(${table.name})) between 1 and 80`
    ),
    check("baskets_base_value_check", sql`${table.baseValue} > 0`),
    check(
      "baskets_benchmark_base_price_check",
      sql`${table.benchmarkBasePrice} is null or ${table.benchmarkBasePrice} > 0`
    ),
  ]
);

export const basketMembers = pgTable(
  "basket_members",
  {
    basketId: text("basket_id")
      .notNull()
      .references(() => baskets.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    weight: numeric("weight").notNull(),
    basePrice: numeric("base_price"),
    sharesAtBase: numeric("shares_at_base"),
  },
  (table) => [
    primaryKey({ columns: [table.basketId, table.symbol] }),
    check(
      "basket_members_symbol_check",
      sql`${table.symbol} ~ '^[A-Z][A-Z0-9.\\-]{0,9}$'`
    ),
    check(
      "basket_members_weight_check",
      sql`${table.weight} > 0 and ${table.weight} <= 1`
    ),
    check(
      "basket_members_base_check",
      sql`(${table.basePrice} is null or ${table.basePrice} > 0) and (${table.sharesAtBase} is null or ${table.sharesAtBase} > 0)`
    ),
  ]
);

// Dated snapshots of external stock-pick lists with provenance per row (source slug, list slug,
// as-of date, import method). Research only: no orders. bucket_symbol links a basket by symbol.
export const PICK_LIST_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

export const PICK_LIST_NAME_MAX_LENGTH = 80;

export const PICK_LIST_MAX_MEMBERS = 200;

export const PICK_LIST_IMPORT_METHODS = ["manual", "adapter"] as const;

export const pickLists = pgTable(
  "pick_lists",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    source: text("source").notNull(),
    sourceLabel: text("source_label").notNull(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    bucketSymbol: text("bucket_symbol"),
    // The basket the list was last synced into; cleared when that basket is deleted.
    bucketBasketId: text("bucket_basket_id").references(() => baskets.id, {
      onDelete: "set null",
    }),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("pick_lists_user_source_slug_unique_idx").on(
      table.userId,
      table.source,
      table.slug
    ),
    check(
      "pick_lists_fields_check",
      sql`${table.source} ~ '^[a-z0-9][a-z0-9-]{0,39}$' and ${table.slug} ~ '^[a-z0-9][a-z0-9-]{0,39}$' and char_length(trim(${table.sourceLabel})) between 1 and 80 and char_length(trim(${table.name})) between 1 and 80 and (${table.bucketSymbol} is null or ${table.bucketSymbol} ~ '^[A-Z][A-Z0-9]{0,9}$')`
    ),
  ]
);

export const pickListSnapshots = pgTable(
  "pick_list_snapshots",
  {
    id: text("id").primaryKey(),
    pickListId: text("pick_list_id")
      .notNull()
      .references(() => pickLists.id, { onDelete: "cascade" }),
    asOf: date("as_of").notNull(),
    method: text("method").notNull(),
    importedAt: utcTimestamp("imported_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("pick_list_snapshots_list_as_of_unique_idx").on(
      table.pickListId,
      table.asOf
    ),
    check(
      "pick_list_snapshots_method_check",
      sql`${table.method} in ('manual', 'adapter')`
    ),
  ]
);

export const pickListMembers = pgTable(
  "pick_list_members",
  {
    snapshotId: text("snapshot_id")
      .notNull()
      .references(() => pickListSnapshots.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    rank: integer("rank"),
    weight: numeric("weight"),
    sector: text("sector"),
    rating: text("rating"),
    thesis: text("thesis"),
    targetPrice: numeric("target_price"),
    addedOn: date("added_on"),
  },
  (table) => [
    primaryKey({ columns: [table.snapshotId, table.symbol] }),
    check(
      "pick_list_members_fields_check",
      sql`${table.symbol} ~ '^[A-Z][A-Z0-9.\\-]{0,9}$' and (${table.rank} is null or ${table.rank} between 1 and 1000) and (${table.weight} is null or (${table.weight} >= 0 and ${table.weight} <= 1)) and (${table.targetPrice} is null or ${table.targetPrice} > 0) and (${table.sector} is null or char_length(${table.sector}) <= 60) and (${table.rating} is null or char_length(${table.rating}) <= 40) and (${table.thesis} is null or char_length(${table.thesis}) <= 2000)`
    ),
  ]
);

// The sector of each bucket member as of the last Make or Refresh bucket. A same-date re-import
// deletes the snapshot it replaces, so without this copy a member the re-import dropped would lose
// its sector while its bucket still holds it. Members without a known sector have no row.
export const pickListBucketSectors = pgTable(
  "pick_list_bucket_sectors",
  {
    pickListId: text("pick_list_id")
      .notNull()
      .references(() => pickLists.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    sector: text("sector").notNull(),
    /** Date of the snapshot that named the sector. */
    asOf: date("as_of").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.pickListId, table.symbol] }),
    check(
      "pick_list_bucket_sectors_fields_check",
      sql`${table.symbol} ~ '^[A-Z][A-Z0-9.\\-]{0,9}$' and char_length(trim(${table.sector})) between 1 and 60`
    ),
  ]
);

// Operator's options plays (research ideas with defined risk). Options only; never orders.
// legs: [{ side, right, strike, expiry, quantity }]; validated by the repository on write and
// shape-checked here (non-empty array). Defined risk is required: max_loss_usd > 0 and
// defined_risk must be true.
export const PLAYS_MAX = 200;

export const PLAY_STATUSES = ["idea", "armed", "taken", "dropped"] as const;

export type PlayStatus = (typeof PLAY_STATUSES)[number];

export interface PlayLeg {
  readonly expiry: string;
  readonly quantity: number;
  readonly right: "call" | "put";
  readonly side: "buy" | "sell";
  readonly strike: number;
}

export const plays = pgTable(
  "plays",
  {
    id: text("id").primaryKey(),
    ticker: text("ticker").notNull(),
    structure: text("structure").notNull(),
    legs: jsonb("legs").$type<PlayLeg[]>().notNull(),
    maxLossUsd: numeric("max_loss_usd").notNull(),
    definedRisk: boolean("defined_risk").default(true).notNull(),
    thesis: text("thesis").notNull(),
    trigger: text("trigger").notNull(),
    exitRule: text("exit_rule").notNull(),
    status: text("status").$type<PlayStatus>().notNull(),
    notes: text("notes"),
    sourceUrl: text("source_url"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("plays_updated_at_idx").on(table.updatedAt),
    check("plays_max_loss_check", sql`${table.maxLossUsd} > 0`),
    check("plays_defined_risk_check", sql`${table.definedRisk} = true`),
    check(
      "plays_status_check",
      sql`${table.status} in ('idea', 'armed', 'taken', 'dropped')`
    ),
    check(
      "plays_legs_check",
      sql`case when jsonb_typeof(${table.legs}) = 'array' then jsonb_array_length(${table.legs}) between 1 and 8 else false end`
    ),
    check(
      "plays_fields_check",
      sql`${table.ticker} ~ '^[A-Z][A-Z0-9.\\-]{0,9}$' and char_length(trim(${table.structure})) between 1 and 80 and char_length(trim(${table.thesis})) between 1 and 2000 and char_length(trim(${table.trigger})) between 1 and 500 and char_length(trim(${table.exitRule})) between 1 and 500 and (${table.notes} is null or char_length(${table.notes}) <= 2000) and (${table.sourceUrl} is null or ${table.sourceUrl} ~ '^https://')`
    ),
  ]
);

export type WatchlistItem = typeof watchlistItems.$inferSelect;

export type NewWatchlistItem = typeof watchlistItems.$inferInsert;

export type Basket = typeof baskets.$inferSelect;

export type BasketMember = typeof basketMembers.$inferSelect;

export type PickList = typeof pickLists.$inferSelect;

export type PickListSnapshot = typeof pickListSnapshots.$inferSelect;

export type PickListMember = typeof pickListMembers.$inferSelect;

export type PickListBucketSector = typeof pickListBucketSectors.$inferSelect;

export type Play = typeof plays.$inferSelect;

export type NewPlay = typeof plays.$inferInsert;

// Private per-user to-do list for the owner (portal /todos and the agent API).
// Plain notes only: no orders, intents or trading linkage.
export const TODO_STATUSES = ["open", "done"] as const;

export type TodoStatus = (typeof TODO_STATUSES)[number];

export const TODO_TITLE_MAX_LENGTH = 200;

export const TODO_NOTE_MAX_LENGTH = 2000;

export const TODO_MAX_TAGS = 10;

export const TODO_TAG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export const todos = pgTable(
  "todos",
  {
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    dueDate: date("due_date", { mode: "string" }),
    id: text("id").primaryKey(),
    note: text("note"),
    sourceUrl: text("source_url"),
    status: text("status").$type<TodoStatus>().default("open").notNull(),
    tags: text("tags").array().default(sql`'{}'::text[]`).notNull(),
    title: text("title").notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("todos_user_status_due_idx").on(
      table.userId,
      table.status,
      table.dueDate
    ),
    check(
      "todos_text_check",
      sql`char_length(trim(${table.title})) between 1 and 200 and (${table.note} is null or char_length(${table.note}) <= 2000) and ${table.status} in ('open', 'done') and cardinality(${table.tags}) <= 10 and (${table.sourceUrl} is null or (char_length(${table.sourceUrl}) <= 2000 and ${table.sourceUrl} ~ '^https?://'))`
    ),
  ]
);

export type Todo = typeof todos.$inferSelect;

// Owner market notes (marketNotes.*): dated narrative context the owner sends (a reel, an article
// or plain text). One row per source (source_key is the normalized URL, or a hash of the text for
// owner text), with the claims and their verification status in jsonb. "expired" is derived from
// review_by and never stored. Research context only: no order path.
export type MarketNoteSourceKindValue = "reel" | "article" | "owner-text";

export type MarketNoteStanceValue = "risk-on" | "risk-off" | "neutral";

export type MarketNoteConfidenceValue = "low" | "medium" | "high";

export type MarketNoteStoredStatusValue = "active" | "retired";

export type MarketNoteClaimStatusValue =
  | "unverified"
  | "supported"
  | "contradicted"
  | "cannot-check";

export interface MarketNoteClaimValue {
  id: string;
  text: string;
  status: MarketNoteClaimStatusValue;
  evidence: string | null;
  /** ISO timestamp of the check; null while the claim is unverified. */
  checkedAt: string | null;
}

export interface MarketNoteAffectedValue {
  tickers: string[];
  sectors: string[];
  strategies: string[];
}

export const marketNotes = pgTable(
  "market_notes",
  {
    id: text("id").primaryKey(),
    sourceKey: text("source_key").notNull(),
    receivedAt: utcTimestamp("received_at").notNull(),
    asOf: date("as_of", { mode: "string" }).notNull(),
    sourceKind: text("source_kind")
      .$type<MarketNoteSourceKindValue>()
      .notNull(),
    sourceUrl: text("source_url"),
    sourceAuthor: text("source_author"),
    rawText: text("raw_text").notNull(),
    theme: text("theme").notNull(),
    claims: jsonb("claims").$type<MarketNoteClaimValue[]>().notNull(),
    affected: jsonb("affected").$type<MarketNoteAffectedValue>().notNull(),
    stance: text("stance").$type<MarketNoteStanceValue>().notNull(),
    stanceConfidence: text("stance_confidence")
      .$type<MarketNoteConfidenceValue>()
      .notNull(),
    reviewBy: date("review_by", { mode: "string" }).notNull(),
    status: text("status")
      .$type<MarketNoteStoredStatusValue>()
      .notNull()
      .default("active"),
    ownerMessageUrl: text("owner_message_url"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    // One note per source: a second add of the same source returns the stored note.
    uniqueIndex("market_notes_source_key_idx").on(table.sourceKey),
    index("market_notes_received_at_idx").on(table.receivedAt),
    check(
      "market_notes_fields_check",
      sql`${table.sourceKind} in ('reel', 'article', 'owner-text') and ${table.stance} in ('risk-on', 'risk-off', 'neutral') and ${table.stanceConfidence} in ('low', 'medium', 'high') and ${table.status} in ('active', 'retired') and char_length(${table.rawText}) between 1 and 200000`
    ),
    // The same limits as the oRPC contract: 1 to 12 claims in an array, an object for the affected
    // area, a theme of 1 to 300 characters and a review date on or after the market date.
    check(
      "market_notes_content_check",
      sql`case when jsonb_typeof(${table.claims}) = 'array' then jsonb_array_length(${table.claims}) between 1 and 12 else false end and jsonb_typeof(${table.affected}) = 'object' and char_length(${table.theme}) between 1 and 300 and ${table.reviewBy} >= ${table.asOf}`
    ),
    // Owner text has no URL; a reel or an article always has one.
    check(
      "market_notes_source_check",
      sql`(${table.sourceKind} = 'owner-text' and ${table.sourceUrl} is null) or (${table.sourceKind} in ('reel', 'article') and ${table.sourceUrl} is not null)`
    ),
  ]
);

export type MarketNoteRow = typeof marketNotes.$inferSelect;
