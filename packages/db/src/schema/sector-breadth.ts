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
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { utcTimestamp } from "./timestamp.ts";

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

// Sector rotation map (sectorRotation.*): ratio and momentum of each stored sector against its
// benchmark, recomputed and upserted by (timeframe, symbol, date). Alerts are insert-once by
// (symbol, quadrant, entered_on), so a rerun never sends the same alert twice. Research only.
export type SectorRotationTimeframeValue = "daily" | "weekly";

export type SectorRotationQuadrantValue =
  | "leading"
  | "weakening"
  | "lagging"
  | "improving";

export type SectorRotationAlertDeliveryValue =
  | "pending"
  | "sent"
  | "not-configured"
  | "failed";

export const sectorRotationPoints = pgTable(
  "sector_rotation_points",
  {
    timeframe: text("timeframe")
      .$type<SectorRotationTimeframeValue>()
      .notNull(),
    symbol: text("symbol").notNull(),
    benchmark: text("benchmark").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    ratio: doublePrecision("ratio").notNull(),
    momentum: doublePrecision("momentum").notNull(),
    quadrant: text("quadrant").$type<SectorRotationQuadrantValue>().notNull(),
    computedAt: utcTimestamp("computed_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.timeframe, table.symbol, table.date] }),
    index("sector_rotation_points_timeframe_date_idx").on(
      table.timeframe,
      table.date
    ),
    check(
      "sector_rotation_points_fields_check",
      sql`${table.timeframe} in ('daily', 'weekly') and ${table.symbol} ~ '^[A-Z][A-Z0-9.\\-]{0,9}$' and ${table.benchmark} ~ '^[A-Z][A-Z0-9.\\-]{0,9}$' and ${table.quadrant} in ('leading', 'weakening', 'lagging', 'improving')`
    ),
    check(
      "sector_rotation_points_values_check",
      sql`${table.ratio} > 0 and ${table.ratio} < 'Infinity'::double precision and ${table.momentum} > 0 and ${table.momentum} < 'Infinity'::double precision`
    ),
  ]
);

export type SectorRotationPointRow = typeof sectorRotationPoints.$inferSelect;

export const sectorRotationAlerts = pgTable(
  "sector_rotation_alerts",
  {
    symbol: text("symbol").notNull(),
    quadrant: text("quadrant").$type<SectorRotationQuadrantValue>().notNull(),
    enteredOn: date("entered_on", { mode: "string" }).notNull(),
    line: text("line").notNull(),
    delivery: text("delivery")
      .$type<SectorRotationAlertDeliveryValue>()
      .default("pending")
      .notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.symbol, table.quadrant, table.enteredOn] }),
    check(
      "sector_rotation_alerts_fields_check",
      sql`${table.symbol} ~ '^[A-Z][A-Z0-9.\\-]{0,9}$' and ${table.quadrant} in ('leading', 'weakening', 'lagging', 'improving') and char_length(${table.line}) between 1 and 300 and ${table.delivery} in ('pending', 'sent', 'not-configured', 'failed')`
    ),
  ]
);

export type SectorRotationAlertRow = typeof sectorRotationAlerts.$inferSelect;

// Breadth-90 signal (breadth90.*): NYSE up/down volume and advance/decline sessions pushed by the
// rig tick (scripts/breadth-90), the ARMED/FORMING/FIRED/THRUST events (insert-once by kind, date
// and tier) and one status row per market. Research only: no order path.
export type Breadth90DayKindValue =
  | "UP_90"
  | "UP_80"
  | "NEUTRAL"
  | "DOWN_80"
  | "DOWN_90";

export type Breadth90StateValue = "IDLE" | "ARMED" | "FORMING" | "FIRED";

export type Breadth90EventKindValue = "ARMED" | "FORMING" | "FIRED" | "THRUST";

export type Breadth90TierValue =
  | "strict"
  | "standard"
  | "major"
  | "volume-only";

export type Breadth90TriggerValue = "UP_90" | "UP_80_X2";

export type Breadth90GradeValue = "major" | "volume-only";

export interface Breadth90BasketValue {
  asOf: string | null;
  reportPath: string | null;
  rulesNote: string | null;
  summary: string | null;
  tiers: {
    id: string;
    label: string;
    tickers: string[];
    weightPctNlv: number | null;
  }[];
}

export const breadth90Days = pgTable(
  "breadth90_days",
  {
    date: date("date", { mode: "string" }).primaryKey(),
    uvol: doublePrecision("uvol").notNull(),
    dvol: doublePrecision("dvol").notNull(),
    adv: integer("adv").notNull(),
    decl: integer("decl").notNull(),
    upPct: doublePrecision("up_pct").notNull(),
    advPct: doublePrecision("adv_pct"),
    kind: text("kind").$type<Breadth90DayKindValue>().notNull(),
    final: boolean("final").notNull(),
    source: text("source").notNull(),
    /** The source's own timestamp, kept as sent (sources differ in format). */
    sourceAsOf: text("source_as_of").notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "breadth90_days_fields_check",
      sql`${table.kind} in ('UP_90', 'UP_80', 'NEUTRAL', 'DOWN_80', 'DOWN_90') and char_length(${table.source}) between 1 and 40 and char_length(${table.sourceAsOf}) between 1 and 64`
    ),
    check(
      "breadth90_days_values_check",
      sql`${table.uvol} >= 0 and ${table.uvol} < 'Infinity'::double precision and ${table.dvol} >= 0 and ${table.dvol} < 'Infinity'::double precision and ${table.adv} >= 0 and ${table.decl} >= 0 and ${table.upPct} between 0 and 100 and (${table.advPct} is null or ${table.advPct} between 0 and 100)`
    ),
  ]
);

export type Breadth90DayRow = typeof breadth90Days.$inferSelect;

export const breadth90Events = pgTable(
  "breadth90_events",
  {
    id: text("id").primaryKey(),
    kind: text("kind").$type<Breadth90EventKindValue>().notNull(),
    date: date("date", { mode: "string" }).notNull(),
    tier: text("tier").$type<Breadth90TierValue>().notNull(),
    upPct: doublePrecision("up_pct").notNull(),
    advPct: doublePrecision("adv_pct"),
    armedOn: date("armed_on", { mode: "string" }),
    strict: boolean("strict").notNull(),
    trigger: text("trigger").$type<Breadth90TriggerValue>(),
    grade: text("grade").$type<Breadth90GradeValue>(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("breadth90_events_kind_date_tier_idx").on(
      table.kind,
      table.date,
      table.tier
    ),
    index("breadth90_events_date_idx").on(table.date),
    check(
      "breadth90_events_fields_check",
      sql`${table.kind} in ('ARMED', 'FORMING', 'FIRED', 'THRUST') and ${table.tier} in ('strict', 'standard', 'major', 'volume-only') and (${table.trigger} is null or ${table.trigger} in ('UP_90', 'UP_80_X2')) and (${table.grade} is null or ${table.grade} in ('major', 'volume-only')) and ${table.upPct} between 0 and 100 and (${table.advPct} is null or ${table.advPct} between 0 and 100)`
    ),
  ]
);

export type Breadth90EventRow = typeof breadth90Events.$inferSelect;

export const breadth90Status = pgTable(
  "breadth90_status",
  {
    id: text("id").primaryKey(),
    state: text("state").$type<Breadth90StateValue>().notNull(),
    armedOn: date("armed_on", { mode: "string" }),
    strict: boolean("strict").notNull(),
    sessionsLeft: integer("sessions_left"),
    asOf: utcTimestamp("as_of").notNull(),
    basket: jsonb("basket").$type<Breadth90BasketValue>(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "breadth90_status_fields_check",
      sql`${table.id} = 'nyse' and ${table.state} in ('IDLE', 'ARMED', 'FORMING', 'FIRED') and (${table.sessionsLeft} is null or ${table.sessionsLeft} >= 0)`
    ),
  ]
);

export type Breadth90StatusRow = typeof breadth90Status.$inferSelect;
