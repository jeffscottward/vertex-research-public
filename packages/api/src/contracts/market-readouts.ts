import { oc } from "@orpc/contract";
import { z } from "zod";

// Seasonal and volatility readouts (marketReadouts.get) for /markets: five research readouts from
// stored daily closes (VXN, QQQ, SPY) and the SPY gamma flip of markets.json. Each has one definite
// state, the date of its data and the evidence grade of its historical check
// (research/backtests/fom-signals/README.md). Ideas: Michael Silva (@figuringoutmoney) #5, #23, #24,
// #25, #27. Design: docs/vertex-rebuild/designs/markets-readouts/design.md. Research only: no order
// path, no instruction to trade.

/** Grades of research/backtests/fom-signals/README.md, plus not_tested for a claim without a check. */
export const MARKET_READOUT_GRADES = [
  "strong",
  "weak",
  "descriptive",
  "not_supported",
  "not_tested",
] as const;
export type MarketReadoutGrade = (typeof MARKET_READOUT_GRADES)[number];

/** QQQ implied over realized volatility: the line under which options price QQQ risk low. */
export const QQQ_IV_HV_THRESHOLD = 0.65;
/** Realized volatility window (sessions) of the QQQ IV/HV ratio. */
export const QQQ_IV_HV_WINDOW = 21;
/** Fall (and rise between two tops) that makes a zigzag correction. */
export const NDX_CORRECTION_REVERSAL = 0.1;
/** Corrections in one year from which the prior cases split into big rallies and big tops. */
export const NDX_CORRECTION_ALERT_COUNT = 3;
/** Moving-average length of the SPY slope readout. */
export const SPY_SLOPE_SMA_DAYS = 5;
/** |slope| below this counts as flat (0.01%). */
export const SPY_SLOPE_FLAT = 0.0001;
/** Run date of research/backtests/fom-signals whose grades the readouts carry. */
export const MARKET_READOUT_GRADES_AS_OF = "2026-12-14";

const day = z.iso.date();
const finite = z.number();
const reason = z.string().min(1).max(300);

const base = {
  /** Newest close date the readout used; null when it had none. */
  asOf: day.nullable(),
  grade: z.enum(MARKET_READOUT_GRADES),
  /** Why the readout is unavailable, or a limit of its inputs; null when there is none. */
  reason: reason.nullable(),
  /** The newest close is older than the previous NYSE session before today. */
  stale: z.boolean(),
};

export const QqqIvHvReadoutSchema = z
  .object({
    ...base,
    ratio: finite.nullable(),
    /** Annualized, percent. */
    realizedVol: finite.nullable(),
    state: z.enum(["below_threshold", "at_or_above", "unavailable"]),
    threshold: z.literal(QQQ_IV_HV_THRESHOLD),
    vxn: finite.nullable(),
  })
  .strict();

export const SantaClausReadoutSchema = z
  .object({
    ...base,
    /** Session whose close the return starts from (before the last five December sessions). */
    anchorDate: day,
    /** Second January session of the next year. */
    endDate: day,
    firstDate: day,
    result: z.enum(["rally", "no_rally"]).nullable(),
    /** Fraction (0.012 = +1.2%): so far while open, final when closed; null otherwise. */
    returnPct: finite.nullable(),
    /** December year of the window. */
    season: z.number().int(),
    state: z.enum(["upcoming", "open", "closed", "unavailable"]),
    /** Grade of the separate claim "a missing rally is a warning" (contradicted in the check). */
    warningGrade: z.literal("not_supported"),
  })
  .strict();

export const PostMidtermReadoutSchema = z
  .object({
    ...base,
    /** Session whose close the return starts from (on or before startDate). */
    anchorDate: day.nullable(),
    /** 30 June of the year after startDate. */
    endDate: day,
    /** Fraction since the anchor close while active; null otherwise. */
    returnPct: finite.nullable(),
    /** 30 September of the midterm year of the current window, else of the next one. */
    startDate: day,
    state: z.enum(["active", "inactive", "unavailable"]),
  })
  .strict();

export const NdxCorrectionSchema = z
  .object({
    confirmedDate: day,
    topClose: finite,
    topDate: day,
  })
  .strict();

export const NdxCorrectionsReadoutSchema = z
  .object({
    ...base,
    corrections: z.array(NdxCorrectionSchema).max(40),
    count: z.number().int().min(0).nullable(),
    state: z.enum(["three_or_more", "fewer_than_three", "unavailable"]),
    /** Calendar year of the newest close; null when there is none. */
    year: z.number().int().nullable(),
  })
  .strict();

export const SpyGammaFlipSchema = z
  .object({
    /** markets.json gamma time. */
    asOf: z.iso.datetime().nullable(),
    flip: finite.nullable(),
    /** Why there is no position against the flip; null when there is one. */
    reason: reason.nullable(),
    spot: finite.nullable(),
    spotVsFlip: z.enum(["above", "below", "at"]).nullable(),
    /** markets.json is older than its stale limit (the rig stopped pushing). */
    stale: z.boolean(),
  })
  .strict();

export const SpyTrendReadoutSchema = z
  .object({
    ...base,
    gammaFlip: SpyGammaFlipSchema,
    /** SMA5 now over SMA5 one session before, minus 1. */
    slopePct: finite.nullable(),
    sma5: finite.nullable(),
    sma5Previous: finite.nullable(),
    state: z.enum(["rising", "falling", "flat", "unavailable"]),
  })
  .strict();

export const MarketReadoutsGetInputSchema = z.object({}).strict();

export const MarketReadoutsGetOutputSchema = z
  .object({
    generatedAt: z.iso.datetime(),
    /** Run date of the historical checks the grades come from. */
    gradesAsOf: z.literal(MARKET_READOUT_GRADES_AS_OF),
    ndxCorrections: NdxCorrectionsReadoutSchema,
    postMidterm: PostMidtermReadoutSchema,
    qqqIvHv: QqqIvHvReadoutSchema,
    santaClaus: SantaClausReadoutSchema,
    spyTrend: SpyTrendReadoutSchema,
    /** New York date the readouts were computed for. */
    today: day,
  })
  .strict();

export const MARKET_READOUTS_API_ERRORS = {
  FORBIDDEN: { message: "Forbidden", status: 403 },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

const get = oc
  .errors(MARKET_READOUTS_API_ERRORS)
  .route({
    method: "GET",
    operationId: "marketReadouts.get",
    path: "/market-readouts",
    summary:
      "Seasonal and volatility research readouts (QQQ IV/HV, Santa Claus, post-midterm, NDX corrections, SPY slope)",
    tags: ["Market readouts"],
  })
  .input(MarketReadoutsGetInputSchema)
  .output(MarketReadoutsGetOutputSchema);

export const marketReadoutsContract = { get };

export type MarketReadoutsGetOutput = z.infer<
  typeof MarketReadoutsGetOutputSchema
>;
export type QqqIvHvReadout = z.infer<typeof QqqIvHvReadoutSchema>;
export type SantaClausReadout = z.infer<typeof SantaClausReadoutSchema>;
export type PostMidtermReadout = z.infer<typeof PostMidtermReadoutSchema>;
export type NdxCorrectionsReadout = z.infer<typeof NdxCorrectionsReadoutSchema>;
export type NdxCorrection = z.infer<typeof NdxCorrectionSchema>;
export type SpyTrendReadout = z.infer<typeof SpyTrendReadoutSchema>;
export type SpyGammaFlip = z.infer<typeof SpyGammaFlipSchema>;
