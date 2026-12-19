import { oc } from "@orpc/contract";
import { z } from "zod";

import { CalendarDateSchema } from "./calendar-date.ts";

// economicDashboard.get: 5-pillar U.S. Economic Diffusion Index, S&P 500 trend overlay,
// 4-quadrant macro regime, Policy/Market strip, Base Effects Ahead, 4-cohort weekly Investor
// Sentiment (Main Street, Top 1%, Retail, Institutions + K-Gap & Smart-Money Gap), and
// enriched U.S. Economic Calendar computed from stored PostgreSQL series.
// Design: docs/specs/research/macro-optics-economic-dashboard.md.
// Research context only: never places, sizes, or authorizes a trade or share position.

export const ECONOMIC_DASHBOARD_PILLAR_IDS = [
  "Growth",
  "Inflation",
  "Labor",
  "Housing",
  "Liquidity",
] as const;
export type EconomicDashboardPillarId =
  (typeof ECONOMIC_DASHBOARD_PILLAR_IDS)[number];

export const ECONOMIC_DASHBOARD_STATUSES = [
  "ready",
  "partial",
  "no_data",
] as const;
export type EconomicDashboardStatus =
  (typeof ECONOMIC_DASHBOARD_STATUSES)[number];

export const ECONOMIC_DASHBOARD_TONES = [
  "positive",
  "negative",
  "neutral",
] as const;
export type EconomicDashboardTone = (typeof ECONOMIC_DASHBOARD_TONES)[number];

export const ECONOMIC_DASHBOARD_REGIMES = [
  "Goldilocks",
  "Reflation",
  "Stagflation",
  "Disinflation",
  "Insufficient data",
] as const;
export type EconomicDashboardRegime =
  (typeof ECONOMIC_DASHBOARD_REGIMES)[number];

export const ECONOMIC_DASHBOARD_INDEX_LABELS = [
  "Expansion",
  "Contraction",
  "Neutral",
  "Insufficient data",
] as const;
export type EconomicDashboardIndexLabel =
  (typeof ECONOMIC_DASHBOARD_INDEX_LABELS)[number];

export const ECONOMIC_DASHBOARD_STREAK_DIRECTIONS = [
  "above",
  "below",
  "neutral",
  "none",
] as const;
export type EconomicDashboardStreakDirection =
  (typeof ECONOMIC_DASHBOARD_STREAK_DIRECTIONS)[number];

export const ECONOMIC_DASHBOARD_VERDICTS = [
  "Aligned",
  "Divergent",
  "Insufficient data",
] as const;
export type EconomicDashboardVerdict =
  (typeof ECONOMIC_DASHBOARD_VERDICTS)[number];

export const ECONOMIC_DASHBOARD_SPY_SIGNALS = [
  "Bullish",
  "Bearish",
  "Insufficient data",
] as const;
export type EconomicDashboardSpySignal =
  (typeof ECONOMIC_DASHBOARD_SPY_SIGNALS)[number];

export const ECONOMIC_DASHBOARD_WEEKLY_SPY_SIGNALS = [
  "Bullish",
  "Bearish",
  "Pre-history",
] as const;
export type EconomicDashboardWeeklySpySignal =
  (typeof ECONOMIC_DASHBOARD_WEEKLY_SPY_SIGNALS)[number];

export const ECONOMIC_DASHBOARD_COHORT_IDS = [
  "main_street",
  "top_1_pct",
  "retail",
  "institutions",
] as const;
export type EconomicDashboardCohortId =
  (typeof ECONOMIC_DASHBOARD_COHORT_IDS)[number];

export const ECONOMIC_DASHBOARD_GAP_IDS = ["k_gap", "smart_money_gap"] as const;
export type EconomicDashboardGapId =
  (typeof ECONOMIC_DASHBOARD_GAP_IDS)[number];

export const ECONOMIC_DASHBOARD_RESEARCH_ONLY_NOTE =
  "Research context only. Never places, sizes, or authorizes a trade or share position." as const;

const MonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const ScoreSchema = z.number().int().min(0).max(100);
const NullableScoreSchema = ScoreSchema.nullable();
const NullableNumberSchema = z.number().nullable();
const NullableDateSchema = CalendarDateSchema.nullable();

export const EconomicDashboardPolicyTileSchema = z
  .object({
    detail: z.string().min(1),
    label: z.string().min(1),
    sinceDate: NullableDateSchema,
    tone: z.enum(ECONOMIC_DASHBOARD_TONES),
  })
  .strict();
export type EconomicDashboardPolicyTile = z.infer<
  typeof EconomicDashboardPolicyTileSchema
>;

export const EconomicDashboardBiggestMoveSchema = z
  .object({
    favorable: z.boolean(),
    momChange: z.number().int(),
    pillar: z.enum(ECONOMIC_DASHBOARD_PILLAR_IDS),
  })
  .strict();
export type EconomicDashboardBiggestMove = z.infer<
  typeof EconomicDashboardBiggestMoveSchema
>;

export const EconomicDashboardSummarySchema = z
  .object({
    biggestMoves: z.array(EconomicDashboardBiggestMoveSchema),
    headline: z.string().min(1),
    indexLabel: z.enum(ECONOMIC_DASHBOARD_INDEX_LABELS),
    indexScore: NullableScoreSchema,
    isInitial: z.boolean(),
    latestMonth: MonthSchema.nullable(),
    momChange: z.number().int().nullable(),
    policyStrip: z
      .object({
        fedPolicy: EconomicDashboardPolicyTileSchema,
        fiscalPolicy: EconomicDashboardPolicyTileSchema,
        riskTolerance: EconomicDashboardPolicyTileSchema,
        spyTrend: EconomicDashboardPolicyTileSchema,
      })
      .strict(),
    priorScore: NullableScoreSchema,
    regime: z.enum(ECONOMIC_DASHBOARD_REGIMES),
    streakDirection: z.enum(ECONOMIC_DASHBOARD_STREAK_DIRECTIONS),
    streakMonths: z.number().int().nonnegative(),
    threeMonthsAgoScore: NullableScoreSchema,
  })
  .strict();
export type EconomicDashboardSummary = z.infer<
  typeof EconomicDashboardSummarySchema
>;

export const EconomicDashboardIndexPointSchema = z
  .object({
    composite: NullableScoreSchema,
    isInitial: z.boolean(),
    month: MonthSchema,
    pillars: z
      .object({
        Growth: NullableScoreSchema,
        Housing: NullableScoreSchema,
        Inflation: NullableScoreSchema,
        Labor: NullableScoreSchema,
        Liquidity: NullableScoreSchema,
      })
      .strict(),
    spyClose: NullableNumberSchema,
  })
  .strict();
export type EconomicDashboardIndexPoint = z.infer<
  typeof EconomicDashboardIndexPointSchema
>;

export const EconomicDashboardSpyWeeklyPointSchema = z
  .object({
    close: z.number().positive(),
    date: CalendarDateSchema,
    signal: z.enum(ECONOMIC_DASHBOARD_WEEKLY_SPY_SIGNALS),
  })
  .strict();
export type EconomicDashboardSpyWeeklyPoint = z.infer<
  typeof EconomicDashboardSpyWeeklyPointSchema
>;

export const EconomicDashboardSpyTrendSchema = z
  .object({
    currentSignal: z.enum(ECONOMIC_DASHBOARD_SPY_SIGNALS),
    days: z.number().int().nonnegative().nullable(),
    lastPrice: NullableNumberSchema,
    pctChange: NullableNumberSchema,
    sinceDate: NullableDateSchema,
    startPrice: NullableNumberSchema,
    weekly: z.array(EconomicDashboardSpyWeeklyPointSchema),
  })
  .strict();
export type EconomicDashboardSpyTrend = z.infer<
  typeof EconomicDashboardSpyTrendSchema
>;

export const EconomicDashboardIndicatorRowSchema = z
  .object({
    ageDays: z.number().int().nonnegative().nullable(),
    asOf: z.string().min(1).nullable(),
    description: z.string().min(1),
    id: z.string().min(1),
    latestDisplay: z.string().min(1),
    name: z.string().min(1),
    priorDisplay: z.string().min(1).nullable(),
    seriesId: z.string().min(1),
    stale: z.boolean(),
    trendLabel: z.string().min(1),
    trendTone: z.enum(ECONOMIC_DASHBOARD_TONES),
    unit: z.string().min(1),
  })
  .strict();
export type EconomicDashboardIndicatorRow = z.infer<
  typeof EconomicDashboardIndicatorRowSchema
>;

export const EconomicDashboardPillarGroupSchema = z
  .object({
    name: z.string().min(1).nullable(),
    rows: z.array(EconomicDashboardIndicatorRowSchema),
  })
  .strict();

export const EconomicDashboardPillarSectionSchema = z
  .object({
    groups: z.array(EconomicDashboardPillarGroupSchema),
    note: z.string().min(1),
    title: z.enum(["Economic data", "Market pricing", "Federal Reserve"]),
  })
  .strict();

export const EconomicDashboardBaseEffectSchema = z
  .object({
    currentDisplay: z.string().min(1),
    name: z.string().min(1),
    note: z.string().min(1),
    watchMonth: MonthSchema.nullable(),
  })
  .strict();
export type EconomicDashboardBaseEffect = z.infer<
  typeof EconomicDashboardBaseEffectSchema
>;

export const EconomicDashboardPillarSeriesPointSchema = z
  .object({
    isInitial: z.boolean(),
    month: MonthSchema,
    score: NullableScoreSchema,
  })
  .strict();

export const EconomicDashboardPillarSchema = z
  .object({
    baseEffects: z.array(EconomicDashboardBaseEffectSchema),
    dataDirection: z.string().min(1),
    dataTone: z.enum(ECONOMIC_DASHBOARD_TONES),
    id: z.enum(ECONOMIC_DASHBOARD_PILLAR_IDS),
    invertedForComposite: z.boolean(),
    marketDirection: z.string().min(1),
    marketTone: z.enum(ECONOMIC_DASHBOARD_TONES),
    momChange: z.number().int().nullable(),
    percentile: NullableScoreSchema,
    score: NullableScoreSchema,
    sections: z.array(EconomicDashboardPillarSectionSchema),
    series24m: z.array(EconomicDashboardPillarSeriesPointSchema),
    sparkline12m: z.array(NullableScoreSchema),
    staleCount: z.number().int().nonnegative(),
    statusLabel: z.string().min(1),
    statusTone: z.enum(ECONOMIC_DASHBOARD_TONES),
    subtitle: z.string().min(1),
    summary: z.string().min(1),
    threeMonthChange: z.number().int().nullable(),
    title: z.string().min(1),
    verdict: z.enum(ECONOMIC_DASHBOARD_VERDICTS),
  })
  .strict();
export type EconomicDashboardPillar = z.infer<
  typeof EconomicDashboardPillarSchema
>;

export const EconomicDashboardSentimentInputRowSchema = z
  .object({
    asOf: NullableDateSchema,
    description: z.string().min(1),
    id: z.string().min(1),
    latestDisplay: z.string().min(1),
    name: z.string().min(1),
    score: NullableScoreSchema,
    stale: z.boolean(),
    tone: z.enum(ECONOMIC_DASHBOARD_TONES),
  })
  .strict();

export const EconomicDashboardSentimentCohortSchema = z
  .object({
    description: z.string().min(1),
    id: z.enum(ECONOMIC_DASHBOARD_COHORT_IDS),
    inputs: z.array(EconomicDashboardSentimentInputRowSchema),
    moodLabel: z.string().min(1),
    moodTone: z.enum(ECONOMIC_DASHBOARD_TONES),
    name: z.string().min(1),
    score: NullableScoreSchema,
  })
  .strict();
export type EconomicDashboardSentimentCohort = z.infer<
  typeof EconomicDashboardSentimentCohortSchema
>;

export const EconomicDashboardSentimentGapSchema = z
  .object({
    id: z.enum(ECONOMIC_DASHBOARD_GAP_IDS),
    interpretation: z.string().min(1),
    name: z.string().min(1),
    value: z.number().int().nullable(),
  })
  .strict();
export type EconomicDashboardSentimentGap = z.infer<
  typeof EconomicDashboardSentimentGapSchema
>;

export const EconomicDashboardSentimentSeriesPointSchema = z
  .object({
    sentiment: NullableScoreSchema,
    spyClose: NullableNumberSchema,
    weekEnd: CalendarDateSchema,
  })
  .strict();

export const EconomicDashboardSentimentSchema = z
  .object({
    asOfWeek: NullableDateSchema,
    change13w: z.number().int().nullable(),
    cohorts: z.array(EconomicDashboardSentimentCohortSchema),
    gaps: z.array(EconomicDashboardSentimentGapSchema),
    moodLabel: z.string().min(1),
    moodTone: z.enum(ECONOMIC_DASHBOARD_TONES),
    percentile: NullableScoreSchema,
    score: NullableScoreSchema,
    series2y: z.array(EconomicDashboardSentimentSeriesPointSchema),
    trendSummary: z.string().min(1),
    wowChange: z.number().int().nullable(),
  })
  .strict();
export type EconomicDashboardSentiment = z.infer<
  typeof EconomicDashboardSentimentSchema
>;

export const EconomicDashboardCalendarRowSchema = z
  .object({
    date: CalendarDateSchema,
    id: z.string().min(1),
    lastDisplay: z.string().min(1),
    name: z.string().min(1),
    pillars: z.array(z.enum(ECONOMIC_DASHBOARD_PILLAR_IDS)),
    priorDisplay: z.string().min(1).nullable(),
    source: z.string().min(1),
    timeEt: z.string().min(1),
    trendLabel: z.string().min(1),
    trendTone: z.enum(ECONOMIC_DASHBOARD_TONES),
    why: z.string().min(1),
  })
  .strict();
export type EconomicDashboardCalendarRow = z.infer<
  typeof EconomicDashboardCalendarRowSchema
>;

export const EconomicDashboardCalendarSchema = z
  .object({
    nextWeek: z.array(EconomicDashboardCalendarRowSchema),
    nextWeekLabel: z.string().min(1),
    thisWeek: z.array(EconomicDashboardCalendarRowSchema),
    thisWeekLabel: z.string().min(1),
  })
  .strict();
export type EconomicDashboardCalendar = z.infer<
  typeof EconomicDashboardCalendarSchema
>;

export const EconomicDashboardGetInputSchema = z.object({}).strict();

export const EconomicDashboardOutputSchema = z
  .object({
    asOf: CalendarDateSchema,
    calendar: EconomicDashboardCalendarSchema,
    generatedAt: z.iso.datetime(),
    indexSeries: z.array(EconomicDashboardIndexPointSchema),
    pillars: z.array(EconomicDashboardPillarSchema).length(5),
    researchOnlyNote: z.literal(ECONOMIC_DASHBOARD_RESEARCH_ONLY_NOTE),
    sentiment: EconomicDashboardSentimentSchema,
    sourceNotices: z.array(z.string().min(1)),
    spyTrend: EconomicDashboardSpyTrendSchema,
    status: z.enum(ECONOMIC_DASHBOARD_STATUSES),
    summary: EconomicDashboardSummarySchema,
  })
  .strict();
export type EconomicDashboardOutput = z.infer<
  typeof EconomicDashboardOutputSchema
>;

export const ECONOMIC_DASHBOARD_API_ERRORS = {
  FORBIDDEN: { message: "Forbidden", status: 403 },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

const economicDashboardBase = oc.errors(ECONOMIC_DASHBOARD_API_ERRORS);

export const economicDashboardContract = {
  get: economicDashboardBase
    .route({
      description:
        "Read-only 5-pillar U.S. Economic Diffusion Index, S&P 500 trend overlay, 4-quadrant macro regime, Policy/Market strip, Base Effects Ahead, 4-cohort weekly Investor Sentiment, and enriched U.S. Economic Calendar computed from stored PostgreSQL series. Research context only; never authorizes a trade.",
      method: "GET",
      operationId: "economicDashboard.get",
      path: "/economic-dashboard",
      summary: "Read U.S. Economic Dashboard (5 pillars, sentiment, calendar)",
      tags: ["Market context"],
    })
    .input(EconomicDashboardGetInputSchema)
    .output(EconomicDashboardOutputSchema),
};
