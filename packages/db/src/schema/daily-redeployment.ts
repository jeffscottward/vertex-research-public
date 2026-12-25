// What: Proposal-only daily midnight redeployment and rebalancing plans + option positions.
// Used by: packages/db/src/server/daily-redeployment-repository.ts and packages/api/src/server/daily-redeployment.ts.
// See: docs/specs/research/daily-redeployment-plan.md.
// Proposal and preference only: zero order placement, zero arming, zero share positions.
import { sql } from "drizzle-orm";
import {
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

export const DAILY_REDEPLOYMENT_REGIME_VALUES = [
  "risk_on",
  "mixed",
  "risk_off",
  "incomplete",
] as const;
export type DailyRedeploymentRegime =
  (typeof DAILY_REDEPLOYMENT_REGIME_VALUES)[number];

export const DAILY_REDEPLOYMENT_NLV_SOURCES = [
  "configured_reference",
  "model_reference",
] as const;
export type DailyRedeploymentNlvSource =
  (typeof DAILY_REDEPLOYMENT_NLV_SOURCES)[number];

export const DAILY_REDEPLOYMENT_BUCKET_STATUSES = [
  "funded",
  "underweight",
  "overweight",
  "paused",
] as const;
export type DailyRedeploymentBucketStatus =
  (typeof DAILY_REDEPLOYMENT_BUCKET_STATUSES)[number];

export const DAILY_REDEPLOYMENT_ACTIONS = [
  "open",
  "add",
  "rebalance",
  "roll",
  "hold",
  "trim",
] as const;
export type DailyRedeploymentAction =
  (typeof DAILY_REDEPLOYMENT_ACTIONS)[number];

export const DAILY_REDEPLOYMENT_STRUCTURES = [
  "callDebitVertical",
  "putDebitVertical",
  "putCreditVertical",
  "callCreditVertical",
  "longCall",
  "longPut",
] as const;
export type DailyRedeploymentStructure =
  (typeof DAILY_REDEPLOYMENT_STRUCTURES)[number];

export const DAILY_REDEPLOYMENT_EXECUTION_MODES = [
  "manual_approval",
  "auto_eligible_intraday",
] as const;
export type DailyRedeploymentExecutionMode =
  (typeof DAILY_REDEPLOYMENT_EXECUTION_MODES)[number];

export const DAILY_REDEPLOYMENT_PREFERENCES = [
  "manual_pending",
  "approved_proposal",
  "auto_rebalance_eligible",
  "skipped",
] as const;
export type DailyRedeploymentPreference =
  (typeof DAILY_REDEPLOYMENT_PREFERENCES)[number];

export const DAILY_REDEPLOYMENT_BOTTOM_VERDICTS = [
  "wait",
  "confirmed_bottom",
] as const;
export type DailyRedeploymentBottomVerdict =
  (typeof DAILY_REDEPLOYMENT_BOTTOM_VERDICTS)[number];

export const DAILY_REDEPLOYMENT_EXIT_RULE = "owner_standing_rule_v1" as const;

export type DailyRedeploymentBucketRecord = Readonly<{
  id: string;
  name: string;
  currentPct: number;
  targetPct: number;
  status: DailyRedeploymentBucketStatus;
}>;

export type DailyRedeploymentPhaseRecord = Readonly<{
  id: string;
  label: string;
  startDayOffset: number;
  durationDays: number;
  triggerCondition: string;
  executionMode: DailyRedeploymentExecutionMode;
}>;

export type DailyRedeploymentMarketNoteRecord = Readonly<{
  id: string;
  theme: string;
  stance: "risk-on" | "risk-off" | "neutral";
  confidence: "low" | "medium" | "high";
  reviewBy: string | null;
  claimCounts: Readonly<{
    supported: number;
    contradicted: number;
    unverified: number;
    cannotCheck: number;
  }>;
}>;

export type DailyRedeploymentReportUrlsRecord = Readonly<{
  htmlUrl: string | null;
  pdfFilename: string | null;
}>;

export type DailyRedeploymentSourceMetadataRecord = Readonly<{
  planId: string;
  planVersion: number;
  regimeAsOf: string;
  optionChainAsOf: string;
  generatorVersion: string;
  scheduledSlot: string;
}>;

export type DailyRedeploymentLegRecord = Readonly<{
  side: "long" | "short";
  optionType: "call" | "put";
  strike: number;
  expiry: string;
  premium: number;
  delta: number | null;
  gamma: number | null;
  theta: number | null;
  vega: number | null;
  iv: number | null;
}>;

export type DailyRedeploymentGateInputsRecord = Readonly<{
  existingOpenPremiumUsd: number;
  earningsWithin7Days: boolean;
  qualityHoldPassed: boolean;
}>;

export type DailyRedeploymentGateVerdictRecord = Readonly<{
  id:
    | "defined_risk_options_only"
    | "max_loss_2pct_nlv"
    | "premium_cap_per_name"
    | "short_option_exclusions"
    | "standing_exit_rule"
    | "bid_ask_spread";
  label: string;
  passed: boolean;
  detail: string;
  /** Set only on `bid_ask_spread`, the one gate with a third state. */
  status?: "pass" | "blocked" | "not_live" | undefined;
}>;

/** A trade the generator blocked at its bid/ask check. */
export type DailyRedeploymentBlockedProposalRecord = Readonly<{
  positionKey: string;
  symbol: string;
  structure: DailyRedeploymentStructure;
  reason: string;
}>;

const utc = (name: string) =>
  timestamp(name, { mode: "date", withTimezone: true });

export const dailyRedeploymentPlans = pgTable(
  "daily_redeployment_plans",
  {
    blockedProposalsJson: jsonb("blocked_proposals_json")
      .$type<readonly DailyRedeploymentBlockedProposalRecord[]>()
      .default([])
      .notNull(),
    // Null on plans whose generator did not report a bottom verdict.
    bottomVerdict:
      text("bottom_verdict").$type<DailyRedeploymentBottomVerdict>(),
    bottomVerdictReason: text("bottom_verdict_reason"),
    bucketsJson: jsonb("buckets_json")
      .$type<readonly DailyRedeploymentBucketRecord[]>()
      .notNull(),
    currentAtRiskPct: doublePrecision("current_at_risk_pct").notNull(),
    generatedAt: utc("generated_at").notNull(),
    marketNotesJson: jsonb("market_notes_json")
      .$type<readonly DailyRedeploymentMarketNoteRecord[]>()
      .notNull(),
    nlvReferenceUsd: doublePrecision("nlv_reference_usd").notNull(),
    nlvSource: text("nlv_source").$type<DailyRedeploymentNlvSource>().notNull(),
    phasesJson: jsonb("phases_json")
      .$type<readonly DailyRedeploymentPhaseRecord[]>()
      .notNull(),
    planDate: date("plan_date", { mode: "string" }).primaryKey(),
    regimeSummary: text("regime_summary")
      .$type<DailyRedeploymentRegime>()
      .notNull(),
    reportUrlsJson: jsonb("report_urls_json")
      .$type<DailyRedeploymentReportUrlsRecord>()
      .notNull(),
    sourceMetadataJson: jsonb("source_metadata_json")
      .$type<DailyRedeploymentSourceMetadataRecord>()
      .notNull(),
    summaryHeadline: text("summary_headline").notNull(),
    targetAtRiskPct: doublePrecision("target_at_risk_pct").notNull(),
    updatedAt: utc("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "daily_redeployment_plans_regime_check",
      sql`${table.regimeSummary} in ('risk_on', 'mixed', 'risk_off', 'incomplete')`
    ),
    check(
      "daily_redeployment_plans_nlv_check",
      sql`${table.nlvReferenceUsd} > 0 and ${table.nlvSource} in ('configured_reference', 'model_reference')`
    ),
    check(
      "daily_redeployment_plans_risk_pct_check",
      sql`${table.currentAtRiskPct} >= 0 and ${table.currentAtRiskPct} <= 100 and ${table.targetAtRiskPct} >= 0 and ${table.targetAtRiskPct} <= 100`
    ),
    check(
      "daily_redeployment_plans_headline_check",
      sql`char_length(${table.summaryHeadline}) between 1 and 280`
    ),
    check(
      "daily_redeployment_plans_json_arrays_check",
      sql`jsonb_typeof(${table.bucketsJson}) = 'array' and jsonb_typeof(${table.phasesJson}) = 'array' and jsonb_typeof(${table.marketNotesJson}) = 'array'`
    ),
    check(
      "daily_redeployment_plans_blocked_proposals_check",
      sql`jsonb_typeof(${table.blockedProposalsJson}) = 'array'`
    ),
    check(
      "daily_redeployment_plans_bottom_verdict_check",
      sql`(${table.bottomVerdict} is null and ${table.bottomVerdictReason} is null) or (${table.bottomVerdict} is not null and ${table.bottomVerdict} in ('wait', 'confirmed_bottom') and ${table.bottomVerdictReason} is not null and char_length(${table.bottomVerdictReason}) between 1 and 400)`
    ),
  ]
);

export const dailyRedeploymentPositions = pgTable(
  "daily_redeployment_positions",
  {
    action: text("action").$type<DailyRedeploymentAction>().notNull(),
    bucketId: text("bucket_id").notNull(),
    contracts: integer("contracts").notNull(),
    currentNlvPct: doublePrecision("current_nlv_pct").notNull(),
    dte: integer("dte").notNull(),
    executionMode: text("execution_mode")
      .$type<DailyRedeploymentExecutionMode>()
      .notNull(),
    exitRule: text("exit_rule")
      .$type<typeof DAILY_REDEPLOYMENT_EXIT_RULE>()
      .notNull(),
    gateInputsJson: jsonb("gate_inputs_json")
      .$type<DailyRedeploymentGateInputsRecord>()
      .notNull(),
    gatesJson: jsonb("gates_json")
      .$type<readonly DailyRedeploymentGateVerdictRecord[]>()
      .notNull(),
    legsJson: jsonb("legs_json")
      .$type<readonly DailyRedeploymentLegRecord[]>()
      .notNull(),
    maxLossNlvPct: doublePrecision("max_loss_nlv_pct").notNull(),
    maxLossUsd: doublePrecision("max_loss_usd").notNull(),
    maxProfitUsd: doublePrecision("max_profit_usd"),
    operatorNote: text("operator_note"),
    operatorPreference: text("operator_preference")
      .$type<DailyRedeploymentPreference>()
      .default("manual_pending")
      .notNull(),
    phaseId: text("phase_id").notNull(),
    planDate: date("plan_date", { mode: "string" })
      .notNull()
      .references(() => dailyRedeploymentPlans.planDate, {
        onDelete: "cascade",
      }),
    positionKey: text("position_key").notNull(),
    preferenceUpdatedAt: utc("preference_updated_at"),
    preferenceUpdatedBy: text("preference_updated_by"),
    rank: integer("rank").notNull(),
    rationale: text("rationale").notNull(),
    spotPrice: doublePrecision("spot_price").notNull(),
    structure: text("structure").$type<DailyRedeploymentStructure>().notNull(),
    symbol: text("symbol").notNull(),
    targetNlvPct: doublePrecision("target_nlv_pct").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.planDate, table.positionKey] }),
    uniqueIndex("daily_redeployment_positions_date_rank_idx").on(
      table.planDate,
      table.rank
    ),
    index("daily_redeployment_positions_date_symbol_idx").on(
      table.planDate,
      table.symbol
    ),
    check(
      "daily_redeployment_positions_key_symbol_check",
      sql`${table.positionKey} ~ '^[a-z0-9][a-z0-9_-]{0,63}$' and ${table.symbol} ~ '^[A-Z]{1,6}(?:[.-][A-Z])?$' and ${table.rank} >= 1`
    ),
    check(
      "daily_redeployment_positions_enums_check",
      sql`${table.action} in ('open', 'add', 'rebalance', 'roll', 'hold', 'trim') and ${table.structure} in ('callDebitVertical', 'putDebitVertical', 'putCreditVertical', 'callCreditVertical', 'longCall', 'longPut') and ${table.executionMode} in ('manual_approval', 'auto_eligible_intraday') and ${table.exitRule} = 'owner_standing_rule_v1' and ${table.operatorPreference} in ('manual_pending', 'approved_proposal', 'auto_rebalance_eligible', 'skipped')`
    ),
    check(
      "daily_redeployment_positions_numbers_check",
      sql`${table.currentNlvPct} >= 0 and ${table.currentNlvPct} <= 100 and ${table.targetNlvPct} >= 0 and ${table.targetNlvPct} <= 100 and ${table.maxLossNlvPct} >= 0 and ${table.maxLossUsd} >= 0 and (${table.maxProfitUsd} is null or ${table.maxProfitUsd} >= 0) and ${table.spotPrice} > 0 and ${table.contracts} >= 0 and ${table.dte} >= 0`
    ),
    check(
      "daily_redeployment_positions_json_check",
      sql`jsonb_typeof(${table.legsJson}) = 'array' and jsonb_array_length(${table.legsJson}) between 1 and 2 and jsonb_typeof(${table.gatesJson}) = 'array' and jsonb_array_length(${table.gatesJson}) between 5 and 6`
    ),
    check(
      "daily_redeployment_positions_text_check",
      sql`char_length(${table.rationale}) between 1 and 1000 and (${table.operatorNote} is null or char_length(${table.operatorNote}) <= 500)`
    ),
    check(
      "daily_redeployment_positions_pref_rules_check",
      sql`(${table.operatorPreference} <> 'auto_rebalance_eligible' or ${table.executionMode} = 'auto_eligible_intraday') and ((${table.preferenceUpdatedAt} is null) = (${table.preferenceUpdatedBy} is null))`
    ),
  ]
);

export type DailyRedeploymentPlanRow =
  typeof dailyRedeploymentPlans.$inferSelect;
export type DailyRedeploymentPositionRow =
  typeof dailyRedeploymentPositions.$inferSelect;
