// What: stored OHLCV and daily research market series, autopilot campaigns/candidates, and owner price/signal alerts.
// Used by: packages/db/src/schema/index.ts, packages/db/src/server/.
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  doublePrecision,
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

// Stored OHLCV history for the instant backtest page. One series per symbol and timeframe, with
// the source file's SHA-256 for provenance. Bars are research input only; nothing here places orders.
export const MARKET_BAR_TIMEFRAMES = ["1d", "1m"] as const;

export type MarketBarTimeframe = (typeof MARKET_BAR_TIMEFRAMES)[number];

export const marketBarSeries = pgTable(
  "market_bar_series",
  {
    id: text("id").primaryKey(),
    symbol: text("symbol").notNull(),
    timeframe: text("timeframe").$type<MarketBarTimeframe>().notNull(),
    source: text("source").notNull(),
    sourceSha256: text("source_sha256").notNull(),
    barCount: integer("bar_count").notNull(),
    firstT: bigint("first_t", { mode: "number" }).notNull(),
    lastT: bigint("last_t", { mode: "number" }).notNull(),
    importedAt: utcTimestamp("imported_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("market_bar_series_symbol_timeframe_idx").on(
      table.symbol,
      table.timeframe
    ),
    check(
      "market_bar_series_text_check",
      sql`${table.symbol} ~ '^[A-Z0-9.^=-]{1,20}$' and ${table.timeframe} in ('1d', '1m') and char_length(trim(${table.source})) between 1 and 300 and ${table.sourceSha256} ~ '^[0-9a-f]{64}$'`
    ),
    check(
      "market_bar_series_range_check",
      sql`${table.barCount} >= 2 and ${table.firstT} < ${table.lastT}`
    ),
  ]
);

export const marketBars = pgTable(
  "market_bars",
  {
    seriesId: text("series_id")
      .notNull()
      .references(() => marketBarSeries.id, { onDelete: "cascade" }),
    t: bigint("t", { mode: "number" }).notNull(),
    o: doublePrecision("o").notNull(),
    h: doublePrecision("h").notNull(),
    l: doublePrecision("l").notNull(),
    c: doublePrecision("c").notNull(),
    v: doublePrecision("v"),
  },
  (table) => [
    primaryKey({ columns: [table.seriesId, table.t] }),
    check(
      "market_bars_price_check",
      sql`${table.o} > 0 and ${table.h} > 0 and ${table.l} > 0 and ${table.c} > 0 and ${table.l} <= least(${table.o}, ${table.c}) and ${table.h} >= greatest(${table.o}, ${table.c}) and (${table.v} is null or ${table.v} >= 0)`
    ),
  ]
);

// Stored daily research series of the QuantConnect idea ports (ETFs, continuous futures,
// volatility and rate indices, and derived series such as EY_TNX_RATIO). One row per series with
// the source file's SHA-256 for provenance; points keep every row whose close is a finite number,
// with open, high, low and adj_close null where the source has no usable value. Research input
// only; nothing here places orders.
export const MARKET_DAILY_SERIES_KINDS = [
  "etf",
  "future",
  "index",
  "derived",
] as const;

export type MarketDailySeriesKind = (typeof MARKET_DAILY_SERIES_KINDS)[number];

export const marketDailySeries = pgTable(
  "market_daily_series",
  {
    id: text("id").primaryKey(),
    kind: text("kind").$type<MarketDailySeriesKind>().notNull(),
    source: text("source").notNull(),
    sourceSha256: text("source_sha256").notNull(),
    pointCount: integer("point_count").notNull(),
    firstDate: date("first_date", { mode: "string" }).notNull(),
    lastDate: date("last_date", { mode: "string" }).notNull(),
    importedAt: utcTimestamp("imported_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "market_daily_series_text_check",
      sql`${table.id} ~ '^[A-Z0-9._^=-]{1,20}$' and ${table.kind} in ('etf', 'future', 'index', 'derived') and char_length(trim(${table.source})) between 1 and 300 and ${table.sourceSha256} ~ '^[0-9a-f]{64}$'`
    ),
    check(
      "market_daily_series_range_check",
      sql`${table.pointCount} >= 1 and ${table.firstDate} <= ${table.lastDate} and (${table.pointCount} > 1 or ${table.firstDate} = ${table.lastDate})`
    ),
  ]
);

export const marketDailyPoints = pgTable(
  "market_daily_points",
  {
    seriesId: text("series_id")
      .notNull()
      .references(() => marketDailySeries.id, { onDelete: "cascade" }),
    date: date("date", { mode: "string" }).notNull(),
    open: doublePrecision("open"),
    high: doublePrecision("high"),
    low: doublePrecision("low"),
    close: doublePrecision("close").notNull(),
    adjClose: doublePrecision("adj_close"),
  },
  (table) => [
    primaryKey({ columns: [table.seriesId, table.date] }),
    // NaN sorts above Infinity in Postgres, so `< 'Infinity'` also refuses NaN.
    check(
      "market_daily_points_finite_check",
      sql`${table.close} > '-Infinity'::float8 and ${table.close} < 'Infinity'::float8 and (${table.open} is null or (${table.open} > '-Infinity'::float8 and ${table.open} < 'Infinity'::float8)) and (${table.high} is null or (${table.high} > '-Infinity'::float8 and ${table.high} < 'Infinity'::float8)) and (${table.low} is null or (${table.low} > '-Infinity'::float8 and ${table.low} < 'Infinity'::float8)) and (${table.adjClose} is null or (${table.adjClose} > '-Infinity'::float8 and ${table.adjClose} < 'Infinity'::float8))`
    ),
  ]
);

// Autopilot campaigns (research only): a campaign breeds strategy-definition candidates for one
// stored bar series under CPU and candidate budgets. Status lifecycle (guarded in the repository):
// running <-> stopped, running -> completed (budget used) | failed. completed and failed are final.
// Nothing here creates orders; a paper deployment request is a separate operator action.
export const AUTOPILOT_CAMPAIGN_STATUSES = [
  "running",
  "stopped",
  "completed",
  "failed",
] as const;

export type AutopilotCampaignStatus =
  (typeof AUTOPILOT_CAMPAIGN_STATUSES)[number];

export const autopilotCampaigns = pgTable(
  "autopilot_campaigns",
  {
    bestCandidateId: text("best_candidate_id"),
    bestFitness: doublePrecision("best_fitness"),
    candidateCount: integer("candidate_count").notNull().default(0),
    config: jsonb("config").$type<Record<string, unknown>>().notNull(),
    cpuMs: bigint("cpu_ms", { mode: "number" }).notNull().default(0),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    createdBy: text("created_by").notNull(),
    finishedAt: utcTimestamp("finished_at"),
    gatedCount: integer("gated_count").notNull().default(0),
    generation: integer("generation").notNull().default(0),
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    note: text("note"),
    startedAt: utcTimestamp("started_at"),
    status: text("status").$type<AutopilotCampaignStatus>().notNull(),
    symbol: text("symbol").notNull(),
    tickedAt: utcTimestamp("ticked_at"),
    timeframe: text("timeframe").notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
    verifiedCount: integer("verified_count").notNull().default(0),
    version: integer("version").notNull().default(0),
  },
  (table) => [
    index("autopilot_campaigns_due_idx").on(table.status, table.tickedAt),
    index("autopilot_campaigns_created_idx").on(table.createdAt.desc()),
    check(
      "autopilot_campaigns_status_check",
      sql`${table.status} in ('running', 'stopped', 'completed', 'failed')`
    ),
    check(
      "autopilot_campaigns_counts_check",
      sql`${table.generation} >= 0 and ${table.candidateCount} >= 0 and ${table.gatedCount} >= 0 and ${table.verifiedCount} >= 0 and ${table.cpuMs} >= 0 and ${table.version} >= 0`
    ),
    check(
      "autopilot_campaigns_text_check",
      sql`char_length(trim(${table.name})) between 1 and 120 and char_length(${table.symbol}) between 1 and 64 and char_length(${table.timeframe}) between 1 and 16 and (${table.note} is null or char_length(${table.note}) between 1 and 500)`
    ),
    check(
      "autopilot_campaigns_config_check",
      sql`jsonb_typeof(${table.config}) = 'object' and octet_length(${table.config}::text) <= 8192`
    ),
  ]
);

export const AUTOPILOT_CANDIDATE_STATUSES = [
  "evaluated",
  "rejected",
  "verified",
] as const;

export type AutopilotCandidateStatus =
  (typeof AUTOPILOT_CANDIDATE_STATUSES)[number];

export const AUTOPILOT_CANDIDATE_ORIGINS = [
  "random",
  "crossover",
  "mutation",
  "neighbour",
] as const;

export type AutopilotCandidateOrigin =
  (typeof AUTOPILOT_CANDIDATE_ORIGINS)[number];

// One candidate = one trial. Every row counts in the multiple-testing ledger of its series
// (symbol/timeframe), across campaigns. The in-sample return summary feeds the deflated Sharpe ratio.
export const autopilotCandidates = pgTable(
  "autopilot_candidates",
  {
    campaignId: text("campaign_id")
      .notNull()
      .references(() => autopilotCampaigns.id, { onDelete: "restrict" }),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
    deploymentRequestId: text("deployment_request_id"),
    firstT: utcTimestamp("first_t").notNull(),
    fitness: doublePrecision("fitness"),
    gate: jsonb("gate").$type<Record<string, unknown>>(),
    gatedAt: utcTimestamp("gated_at"),
    generation: integer("generation").notNull(),
    genome: jsonb("genome").$type<Record<string, unknown>>().notNull(),
    genomeKey: text("genome_key").notNull(),
    id: text("id").primaryKey(),
    inSample: jsonb("in_sample").$type<Record<string, unknown>>().notNull(),
    label: text("label").notNull(),
    lastT: utcTimestamp("last_t").notNull(),
    oosSharpe: doublePrecision("oos_sharpe"),
    origin: text("origin").$type<AutopilotCandidateOrigin>().notNull(),
    parentIds: jsonb("parent_ids").$type<string[]>().notNull(),
    returnsCount: integer("returns_count").notNull(),
    returnsMean: doublePrecision("returns_mean").notNull(),
    returnsStd: doublePrecision("returns_std").notNull(),
    series: text("series").notNull(),
    status: text("status")
      .$type<AutopilotCandidateStatus>()
      .notNull()
      .default("evaluated"),
    strategyId: text("strategy_id"),
  },
  (table) => [
    uniqueIndex("autopilot_candidates_genome_unique_idx").on(
      table.campaignId,
      table.genomeKey
    ),
    index("autopilot_candidates_fitness_idx").on(
      table.campaignId,
      table.fitness.desc().nullsLast()
    ),
    index("autopilot_candidates_series_idx").on(
      table.series,
      table.createdAt.desc()
    ),
    check(
      "autopilot_candidates_status_check",
      sql`${table.status} in ('evaluated', 'rejected', 'verified')`
    ),
    check(
      "autopilot_candidates_origin_check",
      sql`${table.origin} in ('random', 'crossover', 'mutation', 'neighbour')`
    ),
    check(
      "autopilot_candidates_gate_check",
      sql`(${table.status} = 'evaluated') = (${table.gatedAt} is null) and (${table.gate} is null or (jsonb_typeof(${table.gate}) = 'object' and octet_length(${table.gate}::text) <= 65536))`
    ),
    check(
      "autopilot_candidates_json_check",
      sql`jsonb_typeof(${table.genome}) = 'object' and jsonb_typeof(${table.definition}) = 'object' and jsonb_typeof(${table.inSample}) = 'object' and jsonb_typeof(${table.parentIds}) = 'array' and octet_length(${table.definition}::text) <= 65536`
    ),
    check(
      "autopilot_candidates_text_check",
      sql`char_length(${table.label}) between 1 and 500 and char_length(${table.genomeKey}) between 2 and 2000 and char_length(${table.series}) between 3 and 81 and ${table.generation} >= 0 and ${table.returnsCount} >= 0`
    ),
    check(
      "autopilot_candidates_handoff_check",
      sql`(${table.deploymentRequestId} is null or (${table.status} = 'verified' and ${table.strategyId} is not null))`
    ),
  ]
);

// Owner price alerts (priceAlerts.*): one symbol from the owner's watchlist, an at-or-above or
// at-or-below level, and a state. An active rule has no trigger fields; a triggered rule has all
// of them. Research only: nothing here places orders.
export type PriceAlertKindValue = "above" | "below";

export type PriceAlertRoleValue = "price" | "stop" | "target";

export type PriceAlertStatusValue = "active" | "triggered";

export type PriceAlertDeliveryValue =
  | "pending"
  | "sent"
  | "not-configured"
  | "failed";

export const priceAlertRules = pgTable(
  "price_alert_rules",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    kind: text("kind").$type<PriceAlertKindValue>().notNull(),
    role: text("role").$type<PriceAlertRoleValue>().notNull(),
    level: numeric("level").notNull(),
    note: text("note"),
    status: text("status")
      .$type<PriceAlertStatusValue>()
      .default("active")
      .notNull(),
    lastCheckedAt: utcTimestamp("last_checked_at"),
    triggeredAt: utcTimestamp("triggered_at"),
    triggerPrice: numeric("trigger_price"),
    delivery: text("delivery").$type<PriceAlertDeliveryValue>(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("price_alert_rules_user_created_idx").on(
      table.userId,
      table.createdAt
    ),
    index("price_alert_rules_status_updated_idx").on(
      table.status,
      table.updatedAt
    ),
    check(
      "price_alert_rules_fields_check",
      sql`${table.symbol} ~ '^[A-Z][A-Z0-9.\\-]{0,9}$' and ${table.kind} in ('above', 'below') and ${table.role} in ('price', 'stop', 'target') and ${table.level} > 0 and (${table.note} is null or char_length(${table.note}) <= 200)`
    ),
    check(
      "price_alert_rules_state_check",
      sql`(${table.status} = 'active' and ${table.triggeredAt} is null and ${table.triggerPrice} is null and ${table.delivery} is null) or (${table.status} = 'triggered' and ${table.triggeredAt} is not null and ${table.triggerPrice} > 0 and ${table.delivery} in ('pending', 'sent', 'not-configured', 'failed'))`
    ),
  ]
);

export type PriceAlertRuleRow = typeof priceAlertRules.$inferSelect;

// Owner signal alerts and watches (priceAlerts.signals.*, LuxAlgo P4). The condition is a JSON
// document validated by the oRPC contract (two lines and an operator); the evaluator lives in
// packages/api. A watch starts "proposed" (from Quant) and runs only after the owner starts it.
// Each fire is one signal_alert_events row, insert-once by (rule, bar). Research only: no orders.
export type SignalAlertKindValue = "alert" | "watch";

export type SignalAlertOriginValue = "manual" | "strategy" | "quant";

export type SignalAlertStatusValue =
  | "proposed"
  | "active"
  | "done"
  | "dismissed";

export type SignalAlertFrequencyValue = "once" | "per-bar" | "per-bar-close";

export type SignalAlertTimeframeValue = "5m" | "15m" | "1h" | "1d";

export type SignalAlertDeliveryValue =
  | "pending"
  | "sent"
  | "not-configured"
  | "failed";

export const signalAlertRules = pgTable(
  "signal_alert_rules",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").$type<SignalAlertKindValue>().notNull(),
    origin: text("origin").$type<SignalAlertOriginValue>().notNull(),
    name: text("name").notNull(),
    symbol: text("symbol").notNull(),
    timeframe: text("timeframe").$type<SignalAlertTimeframeValue>().notNull(),
    condition: jsonb("condition").$type<Record<string, unknown>>().notNull(),
    frequency: text("frequency").$type<SignalAlertFrequencyValue>().notNull(),
    status: text("status").$type<SignalAlertStatusValue>().notNull(),
    /** When the rule became active: created active, or a proposed watch started. */
    activatedAt: utcTimestamp("activated_at"),
    lastCheckedAt: utcTimestamp("last_checked_at"),
    lastBarAt: utcTimestamp("last_bar_at"),
    lastFiredBarAt: utcTimestamp("last_fired_bar_at"),
    lastFiredAt: utcTimestamp("last_fired_at"),
    fireCount: integer("fire_count").default(0).notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("signal_alert_rules_user_created_idx").on(
      table.userId,
      table.createdAt
    ),
    index("signal_alert_rules_status_updated_idx").on(
      table.status,
      table.updatedAt
    ),
    check(
      "signal_alert_rules_fields_check",
      sql`${table.symbol} ~ '^[A-Z][A-Z0-9.\\-]{0,9}(=F)?$' and ${table.kind} in ('alert', 'watch') and ${table.origin} in ('manual', 'strategy', 'quant') and ${table.status} in ('proposed', 'active', 'done', 'dismissed') and ${table.frequency} in ('once', 'per-bar', 'per-bar-close') and ${table.timeframe} in ('5m', '15m', '1h', '1d') and char_length(${table.name}) between 1 and 120 and ${table.fireCount} >= 0`
    ),
  ]
);

export type SignalAlertRuleRow = typeof signalAlertRules.$inferSelect;

export const signalAlertEvents = pgTable(
  "signal_alert_events",
  {
    id: text("id").primaryKey(),
    ruleId: text("rule_id")
      .notNull()
      .references(() => signalAlertRules.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    barAt: utcTimestamp("bar_at").notNull(),
    price: numeric("price").notNull(),
    delivery: text("delivery").$type<SignalAlertDeliveryValue>().notNull(),
    firedAt: utcTimestamp("fired_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("signal_alert_events_rule_bar_idx").on(
      table.ruleId,
      table.barAt
    ),
    index("signal_alert_events_user_fired_idx").on(table.userId, table.firedAt),
    check(
      "signal_alert_events_delivery_check",
      sql`${table.delivery} in ('pending', 'sent', 'not-configured', 'failed')`
    ),
  ]
);

export type SignalAlertEventRow = typeof signalAlertEvents.$inferSelect;
