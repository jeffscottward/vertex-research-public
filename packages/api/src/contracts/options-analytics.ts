import { oc } from "@orpc/contract";
import { z } from "zod";

// Read-only options analytics for one stock symbol (port of Gamma Forge volatility,
// exposure and flow views). Data comes from QuantData through a cached, rate-limited
// server-side client. Research only: nothing here places, changes or cancels orders.

export const OPTIONS_FLOW_HOURS = [1, 6, 24, 72] as const;
export const IV_SURFACE_MONEYNESS = [
  0.8, 0.9, 0.95, 1, 1.05, 1.1, 1.2,
] as const;
export const IV_SKEW_TARGET_DELTAS = [-40, -25, -10, 10, 25, 40] as const;

export const OptionsAnalyticsInputSchema = z
  .object({
    // GET query values arrive as strings; coerce, then allow only the listed windows.
    flowHours: z.coerce
      .number()
      .int()
      .refine(
        (hours) => (OPTIONS_FLOW_HOURS as readonly number[]).includes(hours),
        { message: "flowHours: 1, 6, 24 or 72" }
      )
      .default(24),
    symbol: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z0-9]{1,4})?$/, {
        message: "Symbol: letters and digits, optional class suffix",
      }),
  })
  .strict();

export const OPTIONS_SECTION_STATUSES = ["ok", "empty", "unavailable"] as const;
const SectionStatusSchema = z.enum(OPTIONS_SECTION_STATUSES);

const sectionBase = {
  // Plain-text reason when status is "empty" or "unavailable"; null when "ok".
  message: z.string().max(300).nullable(),
  status: SectionStatusSchema,
};

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const finite = z.number().finite();

export const TermStructurePointSchema = z
  .object({
    atmIv: finite,
    dte: z.number().int().nonnegative(),
    expiry: isoDate,
  })
  .strict();

// `target` is the IV_SKEW_TARGET_DELTAS column the point was chosen for; `delta` is
// the chosen contract's own rounded delta, which can be up to 18 points away.
export const SkewPointSchema = z
  .object({
    delta: z.number().int(),
    expiry: isoDate,
    iv: finite,
    target: z.number().int(),
  })
  .strict();

export const SurfaceRowSchema = z
  .object({
    dte: z.number().int().nonnegative(),
    expiry: isoDate,
    ivs: z.array(finite.nullable()),
  })
  .strict();

export const ARBITRAGE_LIMITS = ["butterfly", "calendar"] as const;

// Contracts whose IV breaks a static no-arbitrage limit (server/iv-arbitrage.ts). The term
// structure, the skew and the surface leave them out.
export const IvArbitrageSchema = z
  .object({
    // Contracts that were compared with at least one other; 0 without a spot price.
    checked: z.number().int().nonnegative(),
    // The largest breaks first, at most 50; flaggedCount counts all of them.
    flagged: z
      .array(
        z
          .object({
            // Dollars per share beyond the limit, at zero-rate Black-Scholes prices.
            excess: finite.nonnegative(),
            expiry: isoDate,
            iv: finite,
            limit: z.enum(ARBITRAGE_LIMITS),
            right: z.enum(["call", "put"]),
            strike: finite,
          })
          .strict()
      )
      .max(50),
    flaggedCount: z.number().int().nonnegative(),
    // Cells whose contract was flagged and that have no other contract to show instead.
    hiddenSkew: z.array(
      z.object({ expiry: isoDate, target: z.number().int() }).strict()
    ),
    hiddenSurface: z.array(
      z.object({ expiry: isoDate, moneyness: finite }).strict()
    ),
    hiddenTerm: z.array(
      z
        .object({ dte: z.number().int().nonnegative(), expiry: isoDate })
        .strict()
    ),
  })
  .strict();

export const VolatilitySectionSchema = z
  .object({
    ...sectionBase,
    arbitrage: IvArbitrageSchema,
    skew: z.array(SkewPointSchema),
    surface: z
      .object({ moneyness: z.array(finite), rows: z.array(SurfaceRowSchema) })
      .strict(),
    termStructure: z.array(TermStructurePointSchema),
  })
  .strict();

export const ExposureStrikeSchema = z
  .object({
    // Estimated call-side gamma exposure (>= 0) in dollars per 1% move.
    callGex: finite.nullable(),
    callOpenInterest: z.number().int().nonnegative(),
    // Estimated net gamma exposure (callGex + putGex) in dollars per 1% move;
    // null together with callGex, putGex, and shareOfGrossGammaPct when IV or spot is missing.
    gex: finite.nullable(),
    // Estimated put-side gamma exposure (<= 0) in dollars per 1% move (dealers short puts).
    putGex: finite.nullable(),
    putOpenInterest: z.number().int().nonnegative(),
    // Share of total gross gamma (|callGex| + |putGex|) across all in-range strikes, in percent (0..100).
    shareOfGrossGammaPct: finite.nullable(),
    strike: finite,
  })
  .strict();

export const ExposureSectionSchema = z
  .object({
    ...sectionBase,
    // Expiry whose IVs were used for the gamma estimate.
    gexExpiry: isoDate.nullable(),
    maxPain: finite.nullable(),
    strikes: z.array(ExposureStrikeSchema),
    totalCallGex: finite.nullable(),
    totalGex: finite.nullable(),
    totalPutGex: finite.nullable(),
  })
  .strict();

export const FlowEventSchema = z
  .object({
    contract: z.string().max(40),
    expiry: isoDate,
    flowType: z.string().max(24).nullable(),
    openInterest: z.number().int().nonnegative().nullable().optional(),
    premium: finite,
    right: z.enum(["call", "put"]),
    sentiment: z.enum(["bullish", "bearish", "neutral"]),
    size: z.number().int().nonnegative(),
    strike: finite,
    time: z.string(),
    unusual: z.boolean(),
    volume: z.number().int().nonnegative().nullable().optional(),
    volumeOverOi: z.boolean().nullable().optional(),
  })
  .strict();

export const FlowBucketSchema = z
  .object({
    callPremium: finite,
    netPremium: finite,
    putPremium: finite,
    start: z.string(),
    trades: z.number().int().nonnegative(),
  })
  .strict();

export const FlowSectionSchema = z
  .object({
    ...sectionBase,
    buckets: z.array(FlowBucketSchema),
    callPremium: finite,
    events: z.array(FlowEventSchema),
    hours: z.number().int().positive(),
    putPremium: finite,
  })
  .strict();

// "Read this before trusting the number": the caveats a GEX reading needs (dealer-sign
// assumption, freshness, expiry mix, flow, distance to levels, other dealer Greeks, IV
// regime, session, events). Computed from the same QuantData payloads; no extra requests.
export const GEX_CONTEXT_FACTOR_KEYS = [
  "dealerSign",
  "regime",
  "freshness",
  "expiryMix",
  "levels",
  "flow",
  "dex",
  "lambda",
  "charm",
  "vanna",
  "ivRegime",
  "events",
] as const;
export const GEX_CONTEXT_TONES = ["neutral", "caution", "alert"] as const;
export const GEX_REGIMES = ["positive", "negative", "no_data", "zero"] as const;
export const GEX_FLOW_BIASES = [
  "bullish",
  "bearish",
  "balanced",
  "no_signed_flow",
  "not_received",
] as const;
export const IV_TERM_REGIMES = [
  "inverted",
  "flat",
  "contango",
  "no_term_data",
] as const;
export const MARKET_SESSIONS = [
  "closed",
  "premarket",
  "morning",
  "midday",
  "afternoon",
  "afterhours",
] as const;

export const GexContextFactorSchema = z
  .object({
    detail: z.string().max(300),
    key: z.enum(GEX_CONTEXT_FACTOR_KEYS),
    label: z.string().max(40),
    tone: z.enum(GEX_CONTEXT_TONES),
    value: z.string().max(80),
  })
  .strict();

export const GexProfilePointSchema = z
  .object({
    gex: finite,
    spot: finite.positive(),
  })
  .strict();

export const GexContextSchema = z
  .object({
    // Sign convention behind GEX, the levels, vanna and charm.
    dealerSignAssumption: z.literal("dealers long calls, short puts"),
    expiry: z
      .object({
        monthlyOpexDays: z.number().int().nonnegative(),
        nextExpiry: isoDate.nullable(),
        nextExpiryDte: z.number().int().nonnegative().nullable(),
        nextMonthlyOpex: isoDate,
      })
      .strict(),
    factors: z.array(GexContextFactorSchema),
    flow: z
      .object({
        bearishPremium: finite,
        bias: z.enum(GEX_FLOW_BIASES),
        bullishPremium: finite,
        newestTradeAt: z.string().nullable(),
        weekShare: finite.nullable(),
        // Share of flow premium in contracts expiring today and within 7 days.
        zeroDteShare: finite.nullable(),
      })
      .strict(),
    greeks: z
      .object({
        // Estimated change of dealer delta (dollars) per calendar day.
        netCharm: finite.nullable(),
        // Net delta of open interest in dollars, holders' side (calls +, puts -); does
        // not use the dealer-sign assumption.
        netDex: finite.nullable(),
        // OI-premium-weighted net elasticity (% option move per +1% spot move, holders'
        // side: calls +, puts -); null when option premium, spot, or IV is missing.
        netLambda: finite.nullable(),
        // Estimated change of dealer delta (dollars) per +1 IV point.
        netVanna: finite.nullable(),
      })
      .strict(),
    iv: z
      .object({
        backIv: finite.nullable(),
        frontIv: finite.nullable(),
        regime: z.enum(IV_TERM_REGIMES),
      })
      .strict(),
    levels: z
      .object({
        // Strikes with the largest positive and the most negative estimated GEX.
        callWall: finite.nullable(),
        callWallMoves: finite.nullable(),
        // One-day implied move in dollars: spot x front ATM IV / sqrt(252).
        dailyMove: finite.nullable(),
        // Spot where the estimated GEX profile crosses zero (nearest crossing to spot).
        flip: finite.nullable(),
        // Signed distance from spot to each level, in daily implied moves.
        flipMoves: finite.nullable(),
        // Strike with the largest absolute estimated net GEX (dealer gamma magnet).
        kingNode: finite.nullable(),
        putWall: finite.nullable(),
        putWallMoves: finite.nullable(),
      })
      .strict(),
    // Estimated net GEX over the +/-30% hypothetical spot sweep (121 steps) that finds the
    // zero-gamma flip; empty when GEX could not be estimated.
    profile: z.array(GexProfilePointSchema).max(121),
    regime: z.enum(GEX_REGIMES),
    session: z.enum(MARKET_SESSIONS),
  })
  .strict();

// Strike profiles (open interest, flow volume, net premium and max pain by strike) on one strike
// ladder: the exposure display strikes plus the max-pain strike. Flow comes from the snapshot's
// first order-flow page ("quantdata_page") or, for the option tickers the flow collector stores,
// from every stored print of the window ("stored_prints").
export const STRIKE_PROFILE_FLOW_SOURCES = [
  "quantdata_page",
  "stored_prints",
] as const;

export const StrikeProfileRowSchema = z
  .object({
    bearishPremium: finite.nonnegative(),
    // Premium by QuantData sentiment; neutral prints add to neither.
    bullishPremium: finite.nonnegative(),
    callOpenInterest: z.number().int().nonnegative(),
    // Contracts in the counted flow prints (not total exchange volume).
    callVolume: z.number().int().nonnegative(),
    // Intrinsic value in dollars of all open contracts (all expiries) if the underlying
    // settles at this strike; the smallest is max pain.
    holderPayout: finite.nonnegative(),
    putOpenInterest: z.number().int().nonnegative(),
    putVolume: z.number().int().nonnegative(),
    strike: finite,
    trades: z.number().int().nonnegative(),
  })
  .strict();

export const StrikeProfilesSchema = z
  .object({
    flow: z
      .object({
        // Page: no further provider page. Stored: no collector gap overlaps the window and
        // the collector's options source is not stale.
        complete: z.boolean(),
        newestTradeAt: z.string().nullable(),
        offLadderTrades: z.number().int().nonnegative(),
        oldestTradeAt: z.string().nullable(),
        source: z.enum(STRIKE_PROFILE_FLOW_SOURCES),
        // Counted prints of the source, and those at strikes that are not on the ladder.
        trades: z.number().int().nonnegative(),
      })
      .strict(),
    // Ascending strike, at most 81 rows.
    strikes: z.array(StrikeProfileRowSchema),
  })
  .strict();

export const OptionsAnalyticsOutputSchema = z
  .object({
    context: GexContextSchema,
    exposure: ExposureSectionSchema,
    flow: FlowSectionSchema,
    // Data limits the reader must know (proxies, approximations, missing fields).
    notes: z.array(z.string().max(300)),
    rateLimited: z.boolean(),
    receivedAt: z.string(),
    retryAfterSeconds: z.number().nonnegative().nullable(),
    source: z.literal("quantdata"),
    spot: finite.nullable(),
    strikeProfiles: StrikeProfilesSchema,
    symbol: z.string(),
    volatility: VolatilitySectionSchema,
  })
  .strict();

export const OPTIONS_ANALYTICS_ERRORS = {
  BAD_REQUEST: { message: "Invalid request", status: 400 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  NOT_CONFIGURED: {
    message: "QuantData is not configured (QUANTDATA_API_KEY)",
    status: 503,
  },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

const snapshot = oc
  .errors(OPTIONS_ANALYTICS_ERRORS)
  .route({
    method: "GET",
    operationId: "optionsAnalytics.snapshot",
    path: "/options-analytics/snapshot",
    summary:
      "Read-only IV term structure, skew, IV surface, estimated GEX, option flow and the GEX context (caveats) for one symbol",
    tags: ["Market data"],
  })
  .input(OptionsAnalyticsInputSchema)
  .output(OptionsAnalyticsOutputSchema);

export const GREEK_HEATMAP_METRICS = [
  "gex",
  "vex",
  "charm",
  "dex",
  "lambda",
  "volumeGex",
] as const;
export type GreekHeatmapMetric = (typeof GREEK_HEATMAP_METRICS)[number];

export const GREEK_HEATMAP_STATUSES = ["ok", "empty", "failed"] as const;
export type GreekHeatmapStatus = (typeof GREEK_HEATMAP_STATUSES)[number];
const GreekHeatmapStatusSchema = z.enum(GREEK_HEATMAP_STATUSES);

export const GreekHeatmapInputSchema = z
  .object({
    symbol: OptionsAnalyticsInputSchema.shape.symbol,
  })
  .strict();

export const GreekHeatmapExpirySchema = z
  .object({
    dte: z.number().int().nonnegative(),
    expiry: isoDate,
  })
  .strict();

export const GreekHeatmapMarksSchema = z
  .object({
    // Strike with the largest positive net exposure across the shown expiries.
    callWall: finite.nullable(),
    // Per-expiry spot-sweep zero crossing nearest spot (GEX and Volume-GEX; null otherwise).
    flip: finite.nullable(),
    // Strike with the largest absolute net exposure across the shown expiries.
    kingStrike: finite.nullable(),
    // Strike with the most negative net exposure across the shown expiries.
    putWall: finite.nullable(),
  })
  .strict();

export const GreekHeatmapRowSchema = z
  .object({
    strike: finite,
    // Net sum across shown expiries at this strike; null when every cell is null.
    total: finite.nullable(),
    // Aligned 1:1 with `expiries`; null when no OI/volume or no IV exists at this cell.
    values: z.array(finite.nullable()),
  })
  .strict();

export const GreekHeatmapMetricDataSchema = z
  .object({
    // Net sum per expiry column across in-range strikes; aligned 1:1 with `expiries`.
    expiryTotals: z.array(finite.nullable()),
    // Net sum across all in-range strikes and shown expiries.
    grandTotal: finite.nullable(),
    marks: GreekHeatmapMarksSchema,
    message: z.string().max(300).nullable(),
    // Ordered descending by strike (highest at top, lowest at bottom).
    rows: z.array(GreekHeatmapRowSchema),
    status: GreekHeatmapStatusSchema,
  })
  .strict();

export const GreekHeatmapOutputSchema = z
  .object({
    expiries: z.array(GreekHeatmapExpirySchema),
    message: z.string().max(300).nullable(),
    metrics: z
      .object({
        charm: GreekHeatmapMetricDataSchema,
        dex: GreekHeatmapMetricDataSchema,
        gex: GreekHeatmapMetricDataSchema,
        lambda: GreekHeatmapMetricDataSchema,
        vex: GreekHeatmapMetricDataSchema,
        volumeGex: GreekHeatmapMetricDataSchema,
      })
      .strict(),
    notes: z.array(z.string().max(300)),
    rateLimited: z.boolean(),
    receivedAt: z.string(),
    retryAfterSeconds: z.number().nonnegative().nullable(),
    source: z.literal("quantdata"),
    spot: finite.nullable(),
    status: GreekHeatmapStatusSchema,
    symbol: z.string(),
  })
  .strict();

const greekHeatmap = oc
  .errors(OPTIONS_ANALYTICS_ERRORS)
  .route({
    method: "GET",
    operationId: "optionsAnalytics.greekHeatmap",
    path: "/options-analytics/greek-heatmap",
    summary:
      "Read-only strike-by-expiry Greek exposure heatmap (GEX, VEX, charm, DEX, lambda and volume-GEX) with king, wall and gamma flip marks for one symbol",
    tags: ["Market data"],
  })
  .input(GreekHeatmapInputSchema)
  .output(GreekHeatmapOutputSchema);

export const optionsAnalyticsContract = { greekHeatmap, snapshot };

export type OptionsAnalyticsInput = z.input<typeof OptionsAnalyticsInputSchema>;
export type OptionsAnalyticsParsedInput = z.output<
  typeof OptionsAnalyticsInputSchema
>;
export type OptionsAnalyticsOutput = z.infer<
  typeof OptionsAnalyticsOutputSchema
>;
export type VolatilitySection = z.infer<typeof VolatilitySectionSchema>;
export type ExposureSection = z.infer<typeof ExposureSectionSchema>;
export type FlowSection = z.infer<typeof FlowSectionSchema>;
export type FlowEvent = z.infer<typeof FlowEventSchema>;
export type GexContext = z.infer<typeof GexContextSchema>;
export type GexContextFactor = z.infer<typeof GexContextFactorSchema>;
export type GexProfilePoint = z.infer<typeof GexProfilePointSchema>;
export type OptionsSectionStatus = (typeof OPTIONS_SECTION_STATUSES)[number];
export type GreekHeatmapInput = z.input<typeof GreekHeatmapInputSchema>;
export type GreekHeatmapParsedInput = z.output<typeof GreekHeatmapInputSchema>;
export type GreekHeatmapOutput = z.infer<typeof GreekHeatmapOutputSchema>;
export type GreekHeatmapExpiry = z.infer<typeof GreekHeatmapExpirySchema>;
export type GreekHeatmapMarks = z.infer<typeof GreekHeatmapMarksSchema>;
export type GreekHeatmapRow = z.infer<typeof GreekHeatmapRowSchema>;
export type GreekHeatmapMetricData = z.infer<
  typeof GreekHeatmapMetricDataSchema
>;
export type StrikeProfiles = z.infer<typeof StrikeProfilesSchema>;
export type StrikeProfileRow = z.infer<typeof StrikeProfileRowSchema>;
export type StrikeProfileFlowSource =
  (typeof STRIKE_PROFILE_FLOW_SOURCES)[number];
