// What: sector breadth storage (sectorBreadth.*): the S&P 500 member list with each member's GICS
// sector (as its Select Sector SPDR key) and first and last day on the list; one insert-once row per
// member and NYSE session with its close, 20-day average and whether the close is above it; and one
// status row (the accepted list's provenance, the last list check and the last collect run).
// Counts per sector and session are computed at read time from these rows. No foreign keys.
// Research only: nothing here places, changes or cancels an order.
// Used by: packages/db/src/server/sector-breadth.ts.
// See: docs/vertex-rebuild/designs/sector-breadth-heat-calendar/design.md (Storage).
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

const utc = (name: string) =>
  timestamp(name, { mode: "date", withTimezone: true });

/** The 11 Select Sector SPDR keys (SECTOR_ROTATION_SECTORS in packages/api). */
export const SECTOR_BREADTH_SECTOR_KEYS = [
  "XLB",
  "XLC",
  "XLE",
  "XLF",
  "XLI",
  "XLK",
  "XLP",
  "XLRE",
  "XLU",
  "XLV",
  "XLY",
] as const;
export type SectorBreadthSectorKey =
  (typeof SECTOR_BREADTH_SECTOR_KEYS)[number];
export type SectorBreadthBasis = "adjclose" | "close";
export type SectorBreadthAttemptStatus = "accepted" | "rejected" | "failed";
export type SectorBreadthCollectStatus = "complete" | "partial" | "throttled";

const SECTOR_LIST = sql.raw(
  SECTOR_BREADTH_SECTOR_KEYS.map((key) => `'${key}'`).join(", ")
);

export const sectorBreadthMembers = pgTable(
  "sector_breadth_members",
  {
    active: boolean("active").notNull(),
    /** First New York day the member was on an accepted list. */
    firstSeenOn: date("first_seen_on", { mode: "string" }).notNull(),
    /** Last New York day the member was on an accepted list. */
    lastSeenOn: date("last_seen_on", { mode: "string" }).notNull(),
    sector: text("sector").$type<SectorBreadthSectorKey>().notNull(),
    symbol: text("symbol").primaryKey(),
    updatedAt: utc("updated_at").notNull(),
  },
  (table) => [
    check(
      "sector_breadth_members_check",
      sql`${table.symbol} ~ '^[A-Z][A-Z0-9-]{0,9}$' and ${table.sector} in (${SECTOR_LIST}) and ${table.firstSeenOn} <= ${table.lastSeenOn}`
    ),
  ]
);

export const sectorBreadthMemberDays = pgTable(
  "sector_breadth_member_days",
  {
    above: boolean("above").notNull(),
    basis: text("basis").$type<SectorBreadthBasis>().notNull(),
    close: doublePrecision("close").notNull(),
    fetchedAt: utc("fetched_at").notNull(),
    /** The member's sector when the row was written. */
    sector: text("sector").$type<SectorBreadthSectorKey>().notNull(),
    session: date("session", { mode: "string" }).notNull(),
    sma20: doublePrecision("sma20").notNull(),
    symbol: text("symbol").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.symbol, table.session] }),
    index("sector_breadth_member_days_session_idx").on(
      table.session,
      table.sector
    ),
    check(
      "sector_breadth_member_days_check",
      sql`${table.symbol} ~ '^[A-Z][A-Z0-9-]{0,9}$' and ${table.sector} in (${SECTOR_LIST}) and ${table.basis} in ('adjclose', 'close') and ${table.close} > 0 and ${table.close} < 'Infinity'::double precision and ${table.sma20} > 0 and ${table.sma20} < 'Infinity'::double precision`
    ),
  ]
);

export const sectorBreadthStatus = pgTable(
  "sector_breadth_status",
  {
    acceptedAt: utc("accepted_at"),
    id: integer("id").primaryKey(),
    lastAttemptAt: utc("last_attempt_at"),
    lastAttemptReason: text("last_attempt_reason"),
    lastAttemptStatus: text(
      "last_attempt_status"
    ).$type<SectorBreadthAttemptStatus>(),
    lastCollectAt: utc("last_collect_at"),
    lastCollectStatus: text(
      "last_collect_status"
    ).$type<SectorBreadthCollectStatus>(),
    lastCollectSummary: text("last_collect_summary"),
    /** The first accepted list's New York day: sessions before it are backfilled. */
    launchSession: date("launch_session", { mode: "string" }),
    memberCount: integer("member_count"),
    revisionId: bigint("revision_id", { mode: "number" }),
    sha256: text("sha256"),
  },
  (table) => [
    check(
      "sector_breadth_status_check",
      sql`${table.id} = 1 and (${table.lastAttemptStatus} is null or ${table.lastAttemptStatus} in ('accepted', 'rejected', 'failed')) and (${table.lastCollectStatus} is null or ${table.lastCollectStatus} in ('complete', 'partial', 'throttled')) and (${table.sha256} is null or ${table.sha256} ~ '^[0-9a-f]{64}$') and (${table.lastAttemptReason} is null or char_length(${table.lastAttemptReason}) <= 300) and (${table.lastCollectSummary} is null or char_length(${table.lastCollectSummary}) <= 300) and (${table.memberCount} is null or ${table.memberCount} >= 0)`
    ),
  ]
);

export type SectorBreadthMemberRow = typeof sectorBreadthMembers.$inferSelect;
export type SectorBreadthMemberDayRow =
  typeof sectorBreadthMemberDays.$inferSelect;
export type SectorBreadthStatusRow = typeof sectorBreadthStatus.$inferSelect;
