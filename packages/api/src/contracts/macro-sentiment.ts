import { oc } from "@orpc/contract";
import { z } from "zod";

import { CalendarDateSchema } from "./calendar-date.ts";

// macroSentiment.get: read-only macro valuation, consumer stress, yield-curve un-inversion timing,
// and NAAIM Exposure Index readouts (@figuringoutmoney #15, #16, #21; design
// docs/vertex-rebuild/designs/fom-macro-sentiment-sources/plan.md). Research context only: nothing
// here opens, sizes, arms, or routes an order, and Vertex never opens share positions.

export const MACRO_SENTIMENT_RESEARCH_ONLY_NOTE =
  "Research context only. Not a trade signal." as const;
export const MACRO_SENTIMENT_RESEARCH_GRADE = "not graded" as const;
export const YIELD_CURVE_TIMING_CONTEXT_NOTE =
  "Un-inversion timing context: historically, recessions follow curve un-inversion more closely than initial inversion. Research context only." as const;
export const BUFFETT_PROXY_NOTE =
  "Fed Z.1 nonfinancial corporate equities / nominal GDP (excludes financials, includes closely-held equity; typically 30-50 pp above Wilshire 5000 / GDP)." as const;
export const NAAIM_PUBLIC_DELAY_DAYS = 90 as const;
export const NAAIM_PUBLIC_DELAY_NOTE =
  "Public naaim.org data carries a 3-month publication delay." as const;

export const BUFFETT_VALUATION_BANDS = [
  "below_80",
  "fair_80_120",
  "overvalued_120_200",
  "extreme_above_200",
] as const;
export type BuffettValuationBand = (typeof BUFFETT_VALUATION_BANDS)[number];

export const YIELD_CURVE_TIMING_STATES = [
  "inverted",
  "uninverted_recently",
  "normal",
  "no_reading",
] as const;
export type YieldCurveTimingState = (typeof YIELD_CURVE_TIMING_STATES)[number];

export const NAAIM_EXPOSURE_BANDS = [
  "extreme_bullish",
  "neutral",
  "extreme_bearish",
] as const;
export type NaaimExposureBand = (typeof NAAIM_EXPOSURE_BANDS)[number];

export const MACRO_SENTIMENT_SECTION_STATUSES = [
  "ok",
  "insufficient_data",
] as const;
export type MacroSentimentSectionStatus =
  (typeof MACRO_SENTIMENT_SECTION_STATUSES)[number];

const isoDate = CalendarDateSchema;
const nullableDate = isoDate.nullable();
const nullableFinite = z.number().nullable();
const nullableInt = z.number().int().nonnegative().nullable();
const nullableReason = z.string().min(1).max(300).nullable();
const nullableTimestamp = z.iso.datetime({ offset: true }).nullable();

export const BuffettIndicatorReadoutSchema = z
  .object({
    alignedQuarters: z.number().int().nonnegative(),
    band: z.enum(BUFFETT_VALUATION_BANDS).nullable(),
    equitiesUsdTrillions: nullableFinite,
    gdpUsdTrillions: nullableFinite,
    ingestUpdatedAt: nullableTimestamp,
    latestDate: nullableDate,
    percentile: nullableFinite,
    proxyNote: z.literal(BUFFETT_PROXY_NOTE),
    ratioPct: nullableFinite,
    reason: nullableReason,
    stale: z.boolean(),
    status: z.enum(MACRO_SENTIMENT_SECTION_STATUSES),
  })
  .strict();
export type BuffettIndicatorReadout = z.infer<
  typeof BuffettIndicatorReadoutSchema
>;

const ConsumerIndicatorBaseFields = {
  ingestUpdatedAt: nullableTimestamp,
  latestDate: nullableDate,
  reason: nullableReason,
  stale: z.boolean(),
  status: z.enum(MACRO_SENTIMENT_SECTION_STATUSES),
  value: nullableFinite,
};

export const UmichSentimentIndicatorSchema = z
  .object({
    ...ConsumerIndicatorBaseFields,
    depressed: z.boolean().nullable(),
    yoyChange: nullableFinite,
  })
  .strict();
export type UmichSentimentIndicator = z.infer<
  typeof UmichSentimentIndicatorSchema
>;

export const UnemploymentIndicatorSchema = z
  .object({
    ...ConsumerIndicatorBaseFields,
    min12m: nullableFinite,
    riseFrom12mLow: nullableFinite,
    turningUp: z.boolean().nullable(),
  })
  .strict();
export type UnemploymentIndicator = z.infer<typeof UnemploymentIndicatorSchema>;

export const CreditCardDelinquencyIndicatorSchema = z
  .object({
    ...ConsumerIndicatorBaseFields,
    yoyChange: nullableFinite,
  })
  .strict();
export type CreditCardDelinquencyIndicator = z.infer<
  typeof CreditCardDelinquencyIndicatorSchema
>;

export const RevolvingCreditIndicatorSchema = z
  .object({
    ...ConsumerIndicatorBaseFields,
    yoyChangePct: nullableFinite,
  })
  .strict();
export type RevolvingCreditIndicator = z.infer<
  typeof RevolvingCreditIndicatorSchema
>;

export const BankDepositsIndicatorSchema = z
  .object({
    ...ConsumerIndicatorBaseFields,
    decliningYoy: z.boolean().nullable(),
    yoyChangePct: nullableFinite,
  })
  .strict();
export type BankDepositsIndicator = z.infer<typeof BankDepositsIndicatorSchema>;

export const YieldCurveTimingSchema = z
  .object({
    daysInState: nullableInt,
    daysSinceUninversion: nullableInt,
    ingestUpdatedAt: nullableTimestamp,
    invertedSince: nullableDate,
    latestDate: nullableDate,
    latestSpread: nullableFinite,
    stale: z.boolean(),
    state: z.enum(YIELD_CURVE_TIMING_STATES),
    uninvertedOn: nullableDate,
    windowTruncated: z.boolean(),
  })
  .strict();
export type YieldCurveTiming = z.infer<typeof YieldCurveTimingSchema>;

export const ConsumerStressReadoutSchema = z
  .object({
    bankDeposits: BankDepositsIndicatorSchema,
    creditCardDelinquency: CreditCardDelinquencyIndicatorSchema,
    reason: nullableReason,
    revolvingCredit: RevolvingCreditIndicatorSchema,
    status: z.enum(MACRO_SENTIMENT_SECTION_STATUSES),
    umichSentiment: UmichSentimentIndicatorSchema,
    unemployment: UnemploymentIndicatorSchema,
    yieldCurve: z
      .object({
        contextNote: z.literal(YIELD_CURVE_TIMING_CONTEXT_NOTE),
        spread2s10s: YieldCurveTimingSchema,
        spread3m10y: YieldCurveTimingSchema,
      })
      .strict(),
  })
  .strict();
export type ConsumerStressReadout = z.infer<typeof ConsumerStressReadoutSchema>;

export const NaaimExposureReadoutSchema = z
  .object({
    band: z.enum(NAAIM_EXPOSURE_BANDS).nullable(),
    bearish: nullableFinite,
    bullish: nullableFinite,
    change4w: nullableFinite,
    delayNote: z.literal(NAAIM_PUBLIC_DELAY_NOTE),
    ingestUpdatedAt: nullableTimestamp,
    latestDate: nullableDate,
    priorDate4w: nullableDate,
    publicDelayDays: z.literal(NAAIM_PUBLIC_DELAY_DAYS),
    reason: nullableReason,
    stale: z.boolean(),
    status: z.enum(MACRO_SENTIMENT_SECTION_STATUSES),
    stdDev: nullableFinite,
    value: nullableFinite,
  })
  .strict();
export type NaaimExposureReadout = z.infer<typeof NaaimExposureReadoutSchema>;

export const MacroSentimentOutputSchema = z
  .object({
    asOf: isoDate,
    buffett: BuffettIndicatorReadoutSchema,
    consumerStress: ConsumerStressReadoutSchema,
    naaim: NaaimExposureReadoutSchema,
    researchGrade: z.literal(MACRO_SENTIMENT_RESEARCH_GRADE),
    researchOnlyNote: z.literal(MACRO_SENTIMENT_RESEARCH_ONLY_NOTE),
  })
  .strict();
export type MacroSentimentOutput = z.infer<typeof MacroSentimentOutputSchema>;

export const MACRO_SENTIMENT_API_ERRORS = {
  BAD_REQUEST: { message: "Invalid request", status: 400 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

const get = oc
  .errors(MACRO_SENTIMENT_API_ERRORS)
  .route({
    method: "GET",
    operationId: "macroSentiment.get",
    path: "/macro-sentiment",
    summary:
      "Read-only macro valuation, consumer stress, yield-curve timing, and NAAIM exposure readouts",
    tags: ["Market context"],
  })
  .input(z.object({}).strict())
  .output(MacroSentimentOutputSchema);

export const macroSentimentContract = { get };
