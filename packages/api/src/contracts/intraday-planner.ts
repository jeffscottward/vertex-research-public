import { oc } from "@orpc/contract";
import { z } from "zod";

import {
  MARKET_NEWS_MAX_TICKERS,
  MarketNewsFilingItemSchema,
  MarketNewsHeadlineSchema,
  MarketNewsUrlSchema,
} from "./market-news.ts";

// Intraday planner: how often opening gaps filled (stored daily bars), how opening-range breakouts
// ended (5-minute bars), today's reference levels, and a ranked list of the watchlist's gappers with
// their catalysts. Statistics of past bars, not predictions. Research only: no order path, no share
// proposal; the levels are context for defined-risk option structures.

export const INTRADAY_PLANNER_YEARS = [1, 3, 5, 10] as const;
export const INTRADAY_PLANNER_RANGE_MINUTES = [5, 15, 30, 60] as const;
export const INTRADAY_PLANNER_BAR_MINUTES = [5, 15] as const;
export const INTRADAY_PLANNER_TARGET_RS = [1, 1.5, 2, 3] as const;
export const INTRADAY_PLANNER_MIN_GAPS = [1, 2, 3, 5] as const;

/** Rows with fewer observations than this are marked as a small sample on the page. */
export const INTRADAY_PLANNER_SMALL_SAMPLE = 20;

/** Absolute gap size buckets in percent: `min` inclusive, `max` exclusive (null: no limit). */
export const GAP_BUCKETS = [
  { id: "0.1-0.25", max: 0.25, min: 0.1 },
  { id: "0.25-0.5", max: 0.5, min: 0.25 },
  { id: "0.5-1", max: 1, min: 0.5 },
  { id: "1-2", max: 2, min: 1 },
  { id: "2-4", max: 4, min: 2 },
  { id: "4+", max: null, min: 4 },
] as const;
export const GAP_BUCKET_IDS = GAP_BUCKETS.map((bucket) => bucket.id) as [
  (typeof GAP_BUCKETS)[number]["id"],
  ...(typeof GAP_BUCKETS)[number]["id"][],
];

/** Points each part can add to a gapper's score (100 in total). */
export const GAPPER_SCORE_WEIGHTS = {
  catalyst: 40,
  gap: 30,
  rvol: 30,
} as const;

/** US stock or ETF ticker. Futures (ES=F) and indices (^GSPC) have no 09:30 opening gap here. */
export const IntradayPlannerSymbolSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z])?$/u, {
    message: "Symbol: a US stock or ETF ticker",
  });

// GET query values arrive as strings; coerce, then allow only the listed values.
const choice = <const T extends readonly [number, number, ...number[]]>(
  values: T,
  fallback: T[number]
) =>
  z.coerce
    .number()
    .refine((value): value is T[number] => values.includes(value), {
      message: `Allowed values: ${values.join(", ")}`,
    })
    .default(fallback);

export const IntradayPlannerPlanInputSchema = z
  .object({
    /** Bar whose close must leave the opening range. */
    barMinutes: choice(INTRADAY_PLANNER_BAR_MINUTES, 5),
    rangeMinutes: choice(INTRADAY_PLANNER_RANGE_MINUTES, 15),
    symbol: IntradayPlannerSymbolSchema,
    targetR: choice(INTRADAY_PLANNER_TARGET_RS, 1),
    /** Daily history for the gap-fill rates. */
    years: choice(INTRADAY_PLANNER_YEARS, 5),
  })
  .strict()
  .refine((input) => input.rangeMinutes % input.barMinutes === 0, {
    message: "The opening range must be a whole number of bars",
    path: ["barMinutes"],
  });

export const IntradayPlannerGappersInputSchema = z
  .object({ minGapPct: choice(INTRADAY_PLANNER_MIN_GAPS, 2) })
  .strict();

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const count = z.number().int().nonnegative();
const price = z.number().positive();
const shareValue = z.number().min(0).max(1);
const direction = z.enum(["up", "down"]);
const phase = z.enum(["premarket", "opening-range", "regular", "closed"]);

/** A hit rate with its 95% Wilson interval; null when nothing was counted. */
export const PlannerRateSchema = z
  .object({ high: shareValue, low: shareValue, rate: shareValue })
  .strict()
  .nullable();

export const GapFillRowSchema = z
  .object({
    bucket: z.enum(GAP_BUCKET_IDS),
    /** Sessions that closed beyond their open in the gap direction. */
    continued: PlannerRateSchema,
    count,
    direction,
    /** The regular session traded back to the prior close on the same day. */
    filledSameDay: PlannerRateSchema,
    /** Filled by the fifth session (the gap day included); only gaps with five sessions of data. */
    filledWithin5: PlannerRateSchema,
    /** Median move from the open to the day's extreme in the gap direction, in percent. */
    medianExtensionPct: z.number().nullable(),
  })
  .strict();

export const ORB_FILTERS = [
  "all",
  "high-rvol",
  "with-gap",
  "against-gap",
] as const;
export const OrbRowSchema = z
  .object({
    averageR: z.number().nullable(),
    count,
    filter: z.enum(ORB_FILTERS),
    /** The session closed outside the range on the breakout side. */
    heldAtClose: PlannerRateSchema,
    medianR: z.number().nullable(),
    side: z.enum(["long", "short"]),
    stopFirst: count,
    /** Target reached before the stop. */
    targetFirst: PlannerRateSchema,
    timeExit: count,
  })
  .strict();

export const PLANNER_BAR_SOURCES = ["stored", "ibkr", "yahoo"] as const;

export const PlannerIntradaySchema = z.discriminatedUnion("status", [
  z
    .object({
      from: isoDate,
      /** Sessions in which no bar closed outside the opening range. */
      noBreakout: count,
      rows: z.array(OrbRowSchema),
      sessions: count,
      /** Sessions left out: missing opening-range bars or more than 10% of the bars. */
      skipped: count,
      sources: z.array(
        z.object({ sessions: count, source: z.enum(PLANNER_BAR_SOURCES) })
      ),
      status: z.literal("ready"),
      to: isoDate,
    })
    .strict(),
  z.object({ reason: z.string(), status: z.literal("unavailable") }).strict(),
]);

/** Reference levels of one breakout side and the defined-risk structure that expresses it. */
export const PlannerSideSchema = z
  .object({
    side: z.enum(["long", "short"]),
    stop: price,
    structure: z.enum(["call debit spread", "put debit spread"]),
    target: price,
    trigger: price,
  })
  .strict();

export const PlannerTodaySchema = z
  .object({
    breakout: z
      .object({ at: z.date(), price, side: z.enum(["long", "short"]) })
      .strict()
      .nullable(),
    bucket: z.enum(GAP_BUCKET_IDS).nullable(),
    day: isoDate,
    direction,
    /** Same-day fill rate of past gaps in this direction and size bucket. */
    fill: z.object({ count, rate: PlannerRateSchema }).strict().nullable(),
    filled: z.boolean(),
    gapPct: z.number(),
    lastAt: z.date(),
    lastPrice: price,
    /** The regular-session open, or the last premarket price before 09:30. */
    open: price,
    openIndicated: z.boolean(),
    openingRange: z
      .object({
        high: price,
        low: price,
        /** Volume of the opening range / its average over the previous sessions. */
        rvol: z.number().nonnegative().nullable(),
      })
      .strict()
      .nullable(),
    phase,
    priorClose: price,
    priorDay: isoDate,
    sides: z.array(PlannerSideSchema).max(2),
    source: z.enum(PLANNER_BAR_SOURCES),
  })
  .strict();

export const IntradayPlannerPlanOutputSchema = z
  .object({
    asOf: z.date(),
    gapFill: z
      .object({
        /** Gaps of 40% or more: probably an unadjusted split, not counted. */
        excluded: count,
        /** Opens within 0.1% of the prior close: no gap. */
        flat: count,
        from: isoDate,
        rows: z.array(GapFillRowSchema),
        sessions: count,
        source: z.string(),
        to: isoDate,
      })
      .strict(),
    intraday: PlannerIntradaySchema,
    symbol: z.string(),
    today: z.discriminatedUnion("status", [
      z
        .object({ plan: PlannerTodaySchema, status: z.literal("ready") })
        .strict(),
      z
        .object({ reason: z.string(), status: z.literal("unavailable") })
        .strict(),
    ]),
  })
  .strict();

/** What moved the stock, strongest class first. */
export const GAPPER_CATALYSTS = [
  "earnings",
  "deal",
  "distress",
  "offering",
  "executive",
  "analyst",
  "legal",
  "other-8k",
  "headline",
] as const;

export const GapperFilingSchema = z
  .object({
    filedAt: z.date(),
    /** Only the date is known (stored OpenBB filing), so it may precede the prior close. */
    dateOnly: z.boolean(),
    items: z.array(MarketNewsFilingItemSchema).max(30),
    source: z.enum(["edgar", "openbb"]),
    title: z.string(),
    url: MarketNewsUrlSchema,
  })
  .strict();

export const GapperCatalystSchema = z.discriminatedUnion("status", [
  z
    .object({
      kind: z.enum(GAPPER_CATALYSTS),
      /** An SEC 8-K filing supports the class; false: headlines only. */
      secConfirmed: z.boolean(),
      status: z.literal("found"),
    })
    .strict(),
  /** Every source answered and none had an item since the prior close. */
  z.object({ status: z.literal("none") }).strict(),
  /** Nothing found, and at least one source failed or was not asked. */
  z.object({ status: z.literal("unknown") }).strict(),
]);

export const GapperRvolSchema = z.discriminatedUnion("status", [
  z
    .object({
      /** premarket: 04:00 to now or 09:30; session: 09:30 to now or the close. */
      basis: z.enum(["premarket", "session"]),
      baselineSessions: count,
      source: z.enum(["ibkr", "yahoo"]),
      status: z.literal("ready"),
      value: z.number().nonnegative(),
    })
    .strict(),
  z.object({ reason: z.string(), status: z.literal("unavailable") }).strict(),
]);

export const GapperSchema = z
  .object({
    catalyst: GapperCatalystSchema,
    direction,
    filings: z.array(GapperFilingSchema).max(3),
    /** Same-day fill rate of this stock's past gaps of this size; null without stored daily bars. */
    fill: z
      .object({
        bucket: z.enum(GAP_BUCKET_IDS),
        count,
        rate: PlannerRateSchema,
      })
      .strict()
      .nullable(),
    gapPct: z.number(),
    headlines: z.array(MarketNewsHeadlineSchema).max(3),
    lastAt: z.date(),
    lastPrice: price,
    openIndicated: z.boolean(),
    priorClose: price,
    rvol: GapperRvolSchema,
    score: z.number().min(0).max(100),
    scoreParts: z
      .object({
        catalyst: z.number().nonnegative(),
        gap: z.number().nonnegative(),
        rvol: z.number().nonnegative(),
      })
      .strict(),
    sourceErrors: z.array(z.string()),
    symbol: z.string(),
  })
  .strict();

export const IntradayPlannerGappersOutputSchema = z
  .object({
    asOf: z.date(),
    day: isoDate,
    /** Highest score first. */
    gappers: z.array(GapperSchema).max(MARKET_NEWS_MAX_TICKERS),
    phase,
    /** Watchlist symbols without a usable quote. */
    quoteErrors: z.array(
      z.object({ reason: z.string(), symbol: z.string() }).strict()
    ),
    scanned: count,
    watchlistSize: count,
  })
  .strict();

export const INTRADAY_PLANNER_ERRORS = {
  BAD_REQUEST: { message: "Invalid intraday planner parameters", status: 400 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  NOT_FOUND: { message: "No stored daily bars for this symbol", status: 404 },
  STORAGE_ERROR: {
    message:
      "Planner storage: database request failed; no bars or watchlist were read; retry",
    status: 503,
  },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

const planner = oc.errors(INTRADAY_PLANNER_ERRORS);

const plan = planner
  .route({
    method: "GET",
    operationId: "intradayPlanner.plan",
    path: "/intraday-planner/plan",
    summary:
      "Gap-fill rates, opening-range breakout statistics and today's reference levels for one symbol (research only, no orders)",
    tags: ["Intraday planner"],
  })
  .input(IntradayPlannerPlanInputSchema)
  .output(IntradayPlannerPlanOutputSchema);

const gappers = planner
  .route({
    method: "GET",
    operationId: "intradayPlanner.gappers",
    path: "/intraday-planner/gappers",
    summary:
      "Watchlist gappers ranked by gap, relative volume and 8-K or headline catalyst (research only, no orders)",
    tags: ["Intraday planner"],
  })
  .input(IntradayPlannerGappersInputSchema)
  .output(IntradayPlannerGappersOutputSchema);

export const intradayPlannerContract = { gappers, plan };

export type GapBucketId = (typeof GAP_BUCKET_IDS)[number];
export type PlannerRate = z.infer<typeof PlannerRateSchema>;
export type GapFillRow = z.infer<typeof GapFillRowSchema>;
export type OrbRow = z.infer<typeof OrbRowSchema>;
export type OrbFilter = (typeof ORB_FILTERS)[number];
export type PlannerBarSource = (typeof PLANNER_BAR_SOURCES)[number];
export type PlannerPhase = z.infer<typeof phase>;
export type PlannerIntraday = z.infer<typeof PlannerIntradaySchema>;
export type PlannerToday = z.infer<typeof PlannerTodaySchema>;
export type GapperCatalystKind = (typeof GAPPER_CATALYSTS)[number];
export type GapperCatalyst = z.infer<typeof GapperCatalystSchema>;
export type GapperFiling = z.infer<typeof GapperFilingSchema>;
export type GapperRvol = z.infer<typeof GapperRvolSchema>;
export type Gapper = z.infer<typeof GapperSchema>;
export type IntradayPlannerPlanInput = z.input<
  typeof IntradayPlannerPlanInputSchema
>;
export type IntradayPlannerPlanParams = z.output<
  typeof IntradayPlannerPlanInputSchema
>;
export type IntradayPlannerPlanOutput = z.infer<
  typeof IntradayPlannerPlanOutputSchema
>;
export type IntradayPlannerGappersInput = z.input<
  typeof IntradayPlannerGappersInputSchema
>;
export type IntradayPlannerGappersOutput = z.infer<
  typeof IntradayPlannerGappersOutputSchema
>;
