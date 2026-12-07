import { oc } from "@orpc/contract";
import { z } from "zod";

import {
  INSTANT_BACKTEST_EQUITY_MAX_POINTS,
  INSTANT_BACKTEST_WINDOW_MAX,
  InstantBacktestBreakoutSchema,
  InstantBacktestSmaCrossSchema,
  InstantBacktestStatsSchema,
} from "./instant-backtest.ts";

// London Strategic Edge (LSE) Data 3.0 & REA-mapped tool endpoints (lseData.*).
// Strictly research and read-only data sourcing: nothing here arms trading, places or changes
// orders, alters risk settings, writes to Postgres, or enqueues execution/Nautilus jobs.
// See docs/vertex-rebuild/londonstrategicedge-rea-endpoints.md.

export const LSE_DEFAULT_BASE_URL = "https://download.londonstrategicedge.com";
export const LSE_MAX_COLUMNS = 64;
const LSE_MAX_TABLE_ROWS = 5000;
const LSE_MAX_CANDLE_ROWS = 10_000;
const LSE_MAX_PAIRS_LIMIT = 1000;
const LSE_MAX_OPTIONS_LIMIT = 1000;
const LSE_MAX_INDICATORS = 16;
const LSE_MAX_FACTORS = 20;

const LSE_TIMEFRAMES = [
  "tick",
  "1s",
  "5s",
  "15s",
  "30s",
  "1m",
  "3m",
  "5m",
  "15m",
  "30m",
  "1h",
  "4h",
  "1d",
  "1w",
  "1mo",
] as const;

const LSE_CANDLE_TIMEFRAMES = [
  "1s",
  "5s",
  "15s",
  "30s",
  "1m",
  "3m",
  "5m",
  "15m",
  "30m",
  "1h",
  "4h",
  "1d",
  "1w",
  "1mo",
] as const;

const LSE_DATA_KINDS = [
  "candles",
  "trades",
  "quotes",
  "orders",
  "book",
  "greeks",
] as const;

const LSE_COMPANION_FEATURES = ["close", "return", "corr"] as const;

const LSE_WEEKDAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;

const LSE_MACRO_KINDS = ["observation", "release", "yield"] as const;

const LSE_MARKET_PATTERN = /^[a-z0-9_]{2,32}$/u;
const LSE_SYMBOL_PATTERN = /^[A-Za-z0-9._:/^-]{1,48}$/u;
const LSE_DATASET_PATTERN = /^[a-z0-9_]{2,64}$/u;
const LSE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2}Z?)?$/u;
const LSE_ISO_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const LSE_INDICATOR_PATTERN =
  /^[a-z][a-z0-9_]{1,24}(?::\d{1,4}(?:,\d{1,4})*)?$/u;
const LSE_MACRO_CODE_PATTERN = /^[A-Za-z0-9._-]{2,80}$/u;
const LSE_COUNTRY_PATTERN = /^[A-Z]{2}$/u;
const LSE_TIMEZONE_PATTERN = /^[A-Za-z0-9_/+.-]{2,64}$/u;

const marketSchema = z.string().regex(LSE_MARKET_PATTERN);
const symbolSchema = z.string().regex(LSE_SYMBOL_PATTERN);
const datasetSchema = z.string().regex(LSE_DATASET_PATTERN);
const parseLseDateBoundMs = (value: string): number => {
  const iso = LSE_ISO_DAY_PATTERN.test(value)
    ? `${value}T00:00:00Z`
    : (() => {
        const normalized = value.replace(" ", "T");
        return normalized.endsWith("Z") ? normalized : `${normalized}Z`;
      })();
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return Number.NaN;
  return new Date(ms).toISOString() === `${iso.slice(0, -1)}.000Z`
    ? ms
    : Number.NaN;
};

const isValidLseDateRange = (from: string, to: string): boolean =>
  LSE_ISO_DAY_PATTERN.test(from) === LSE_ISO_DAY_PATTERN.test(to) &&
  parseLseDateBoundMs(from) <= parseLseDateBoundMs(to);

const dateOrTimestampSchema = z
  .string()
  .regex(LSE_DATE_PATTERN)
  .refine((value) => Number.isFinite(parseLseDateBoundMs(value)), {
    message: "Invalid calendar date or timestamp",
  });
const isoDaySchema = z
  .string()
  .regex(LSE_ISO_DAY_PATTERN)
  .refine((value) => Number.isFinite(parseLseDateBoundMs(value)), {
    message: "Invalid calendar date",
  });

const timeframeSchema = z.enum(LSE_TIMEFRAMES);
const candleTimeframeSchema = z.enum(LSE_CANDLE_TIMEFRAMES);
const dataKindSchema = z.enum(LSE_DATA_KINDS);

export const LseScalarSchema = z.union([
  z.string().max(1024),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
export type LseScalar = z.infer<typeof LseScalarSchema>;

const LseColumnNameSchema = z.string().min(1).max(64);
export const LseTabularRowSchema = z
  .record(LseColumnNameSchema, LseScalarSchema)
  .refine((row) => Object.keys(row).length <= LSE_MAX_COLUMNS, {
    message: `At most ${LSE_MAX_COLUMNS} columns per row`,
  });
export type LseTabularRow = z.infer<typeof LseTabularRowSchema>;

export const LseOhlcvBarSchema = z
  .object({
    timestampMs: z.number().int().finite(),
    open: z.number().positive().finite(),
    high: z.number().positive().finite(),
    low: z.number().positive().finite(),
    close: z.number().positive().finite(),
    volume: z.number().min(0).finite(),
  })
  .strict();
export type LseOhlcvBar = z.infer<typeof LseOhlcvBarSchema>;

export const LSE_DATA_ERRORS = {
  BAD_GATEWAY: {
    message: "LSE Data 3.0 upstream error",
    status: 502,
  },
  BAD_REQUEST: {
    message: "Invalid LSE Data 3.0 request",
    status: 400,
  },
  FORBIDDEN: {
    message: "LSE Data 3.0 access refused",
    status: 403,
  },
  NOT_CONFIGURED: {
    message: "LSE Data 3.0 is not configured (LSE_API_KEY)",
    status: 503,
  },
  NOT_FOUND: {
    message: "LSE Data 3.0 resource not found",
    status: 404,
  },
  TOO_MANY_REQUESTS: {
    message: "LSE Data 3.0 rate limit exceeded",
    status: 429,
  },
  UNAUTHORIZED: {
    message: "Authentication required",
    status: 401,
  },
} as const;

// --- 1. status ---
export const LseStatusInputSchema = z
  .object({
    probe: z.boolean().optional().default(false),
  })
  .strict();

const LseUsageSummarySchema = z
  .object({
    plan: z.string().max(64).nullable(),
    callsPerMinute: z.number().int().min(0).nullable(),
    rowsPerExport: z.number().int().min(0).nullable(),
    rowsPerDay: z.number().int().min(0).nullable(),
    rowsUsedToday: z.number().int().min(0).nullable(),
    historyFirst: z.string().max(32).nullable(),
  })
  .strict();

const LseStatusOutputSchema = z
  .object({
    configured: z.boolean(),
    baseUrl: z.string().url(),
    researchOnly: z.literal(true),
    upstreamOk: z.boolean().nullable(),
    upstreamMessage: z.string().max(256).nullable(),
    usage: LseUsageSummarySchema.nullable(),
  })
  .strict();

// --- 2. markets ---
const LseMarketsInputSchema = z.object({}).strict();

const LseMarketEntrySchema = z
  .object({
    folder: z.string().min(1).max(64),
    code: z.string().max(64).nullable(),
    name: z.string().min(1).max(128),
    timeZone: z.string().max(64).nullable(),
    pairs: z.number().int().min(0).nullable(),
    allowed: z.boolean().nullable(),
  })
  .strict();

const LseMarketsOutputSchema = z
  .object({
    markets: z.array(LseMarketEntrySchema).max(64),
    researchOnly: z.literal(true),
  })
  .strict();

// --- 3. pairs ---
export const LsePairsInputSchema = z
  .object({
    market: marketSchema.optional(),
    q: z.string().trim().min(1).max(128).optional(),
    symbol: symbolSchema.optional(),
    sort: z.enum(["symbol", "popular"]).optional(),
    groupBy: z.enum(["underlying"]).optional(),
    underlying: symbolSchema.optional(),
    expiry: isoDaySchema.optional(),
    instrumentType: z
      .enum(["future", "option", "spread", "strategy", "other", "all"])
      .optional(),
    optionType: z.enum(["call", "put", "all"]).optional(),
    limit: z.number().int().min(1).max(LSE_MAX_PAIRS_LIMIT).default(50),
    offset: z.number().int().min(0).max(1_000_000).default(0),
    cursor: z.string().min(1).max(256).optional(),
  })
  .strict();

const LsePairEntrySchema = z
  .object({
    symbol: z.string().min(1).max(64),
    name: z.string().max(256).nullable(),
    market: z.string().max(64).nullable(),
    pairId: z.number().int().nullable(),
    currency: z.string().max(16).nullable(),
    exchange: z.string().max(64).nullable(),
  })
  .strict();

const LsePairsOutputSchema = z
  .object({
    pairs: z.array(LsePairEntrySchema).max(LSE_MAX_PAIRS_LIMIT),
    total: z.number().int().min(0).nullable(),
    nextCursor: z.string().max(256).nullable(),
    hasMore: z.boolean(),
    researchOnly: z.literal(true),
  })
  .strict();

// --- 4. overview ---
export const LseOverviewInputSchema = z
  .object({
    market: marketSchema,
    symbol: symbolSchema.optional(),
    pairId: z.number().int().positive().optional(),
  })
  .strict()
  .refine((v) => v.symbol !== undefined || v.pairId !== undefined, {
    message: "Provide either symbol or pairId",
  });

const LseOverviewOutputSchema = z
  .object({
    market: z.string().min(1).max(64),
    symbol: z.string().max(64).nullable(),
    pairId: z.number().int().nullable(),
    firstTimestamp: z.string().max(64).nullable(),
    lastTimestamp: z.string().max(64).nullable(),
    rowCount: z.number().int().min(0).nullable(),
    fields: LseTabularRowSchema,
    researchOnly: z.literal(true),
  })
  .strict();

// --- 5. factors (splits & dividends) ---
export const LseFactorsInputSchema = z
  .object({
    market: marketSchema,
    symbol: symbolSchema.optional(),
    pairId: z.number().int().positive().optional(),
  })
  .strict()
  .refine((v) => v.symbol !== undefined || v.pairId !== undefined, {
    message: "Provide either symbol or pairId",
  });

const LseFactorsOutputSchema = z
  .object({
    market: z.string().min(1).max(64),
    symbol: z.string().max(64).nullable(),
    splits: z.array(LseTabularRowSchema).max(500),
    dividends: z.array(LseTabularRowSchema).max(2000),
    researchOnly: z.literal(true),
  })
  .strict();

// --- 6. preview ---
export const LsePreviewInputSchema = z
  .object({
    market: marketSchema,
    symbol: symbolSchema.optional(),
    pairId: z.number().int().positive().optional(),
    timeframe: timeframeSchema.default("1d"),
    data: dataKindSchema.default("candles"),
    from: dateOrTimestampSchema.optional(),
    to: dateOrTimestampSchema.optional(),
    adjusted: z.boolean().default(true),
  })
  .strict()
  .refine(
    (v) =>
      v.from === undefined ||
      v.to === undefined ||
      isValidLseDateRange(v.from, v.to),
    {
      message: "from must not be after to",
    }
  );

const LsePreviewOutputSchema = z
  .object({
    market: z.string().min(1).max(64),
    symbol: z.string().max(64).nullable(),
    timeframe: timeframeSchema,
    data: dataKindSchema,
    columns: z.array(LseColumnNameSchema).max(LSE_MAX_COLUMNS),
    rows: z.array(LseTabularRowSchema).max(100),
    researchOnly: z.literal(true),
  })
  .strict();

// --- 7. estimate ---
export const LseEstimateInputSchema = z
  .object({
    market: marketSchema,
    symbol: symbolSchema.optional(),
    pairId: z.number().int().positive().optional(),
    timeframe: timeframeSchema.default("1d"),
    data: dataKindSchema.default("candles"),
    from: dateOrTimestampSchema,
    to: dateOrTimestampSchema,
    format: z.enum(["csv", "parquet"]).default("csv"),
    adjusted: z.boolean().default(true),
  })
  .strict()
  .refine((v) => v.symbol !== undefined || v.pairId !== undefined, {
    message: "Provide either symbol or pairId",
  })
  .refine((v) => isValidLseDateRange(v.from, v.to), {
    message: "from must not be after to",
  });

const LseEstimateOutputSchema = z
  .object({
    rows: z.number().int().min(0).nullable(),
    measuredRows: z.number().int().min(0).nullable(),
    estimatedBytes: z.number().int().min(0).nullable(),
    mode: z.string().max(32).nullable(),
    filename: z.string().max(256).nullable(),
    researchOnly: z.literal(true),
  })
  .strict();

// --- 8. candles (OHLCV export via CSV) ---
export const LseCandlesInputSchema = z
  .object({
    market: marketSchema,
    symbol: symbolSchema,
    timeframe: candleTimeframeSchema.default("1d"),
    from: dateOrTimestampSchema,
    to: dateOrTimestampSchema,
    adjusted: z.boolean().default(true),
    limit: z.number().int().min(1).max(LSE_MAX_CANDLE_ROWS).default(2000),
  })
  .strict()
  .refine((v) => isValidLseDateRange(v.from, v.to), {
    message: "from must not be after to",
  });

const LseCandlesOutputSchema = z
  .object({
    market: marketSchema,
    symbol: symbolSchema,
    timeframe: candleTimeframeSchema,
    adjusted: z.boolean(),
    truncated: z.boolean(),
    barCount: z.number().int().min(0),
    bars: z.array(LseOhlcvBarSchema).max(LSE_MAX_CANDLE_ROWS),
    researchOnly: z.literal(true),
  })
  .strict();

// --- 9. dataset (Dataset Builder with indicators + companion + session filters) ---
const LseDatasetCompanionSchema = z
  .object({
    market: marketSchema,
    symbol: symbolSchema,
    features: z
      .array(z.enum(LSE_COMPANION_FEATURES))
      .min(1)
      .max(LSE_COMPANION_FEATURES.length),
    corrWindow: z.number().int().min(2).max(500).optional(),
  })
  .strict();

const LseDatasetSessionFilterSchema = z
  .object({
    hourStart: z.number().int().min(0).max(23),
    hourEnd: z.number().int().min(0).max(23),
    timezone: z.string().regex(LSE_TIMEZONE_PATTERN).default("UTC"),
    daysOfWeek: z.array(z.enum(LSE_WEEKDAYS)).min(1).max(7).optional(),
  })
  .strict()
  .refine((v) => v.hourStart <= v.hourEnd, {
    message: "hourStart must be less than or equal to hourEnd",
  });

export const LseDatasetInputSchema = z
  .object({
    market: marketSchema,
    symbol: symbolSchema,
    timeframe: candleTimeframeSchema.default("1d"),
    from: dateOrTimestampSchema,
    to: dateOrTimestampSchema,
    adjusted: z.boolean().default(true),
    indicators: z
      .array(z.string().regex(LSE_INDICATOR_PATTERN))
      .max(LSE_MAX_INDICATORS)
      .default([]),
    companion: LseDatasetCompanionSchema.optional(),
    session: LseDatasetSessionFilterSchema.optional(),
    limit: z.number().int().min(1).max(LSE_MAX_TABLE_ROWS).default(1000),
  })
  .strict()
  .refine((v) => isValidLseDateRange(v.from, v.to), {
    message: "from must not be after to",
  });

const LseDatasetOutputSchema = z
  .object({
    market: marketSchema,
    symbol: symbolSchema,
    timeframe: candleTimeframeSchema,
    columns: z.array(LseColumnNameSchema).max(LSE_MAX_COLUMNS),
    rowCount: z.number().int().min(0),
    truncated: z.boolean(),
    rows: z.array(LseTabularRowSchema).max(LSE_MAX_TABLE_ROWS),
    researchOnly: z.literal(true),
  })
  .strict();

// --- 10. optionsChain ---
export const LseOptionsChainInputSchema = z
  .object({
    underlying: symbolSchema,
    type: z.enum(["call", "put"]).optional(),
    expiry: isoDaySchema.optional(),
    strike: z.number().positive().finite().optional(),
    strikeMin: z.number().positive().finite().optional(),
    strikeMax: z.number().positive().finite().optional(),
    minDte: z.number().int().min(0).max(3650).optional(),
    maxDte: z.number().int().min(0).max(3650).optional(),
    limit: z.number().int().min(1).max(LSE_MAX_OPTIONS_LIMIT).default(100),
    offset: z.number().int().min(0).max(1_000_000).default(0),
  })
  .strict()
  .refine(
    (v) =>
      v.strikeMin === undefined ||
      v.strikeMax === undefined ||
      v.strikeMin <= v.strikeMax,
    { message: "strikeMin must not exceed strikeMax" }
  )
  .refine(
    (v) =>
      v.minDte === undefined || v.maxDte === undefined || v.minDte <= v.maxDte,
    { message: "minDte must not exceed maxDte" }
  );

const LseOptionsChainOutputSchema = z
  .object({
    underlying: symbolSchema,
    total: z.number().int().min(0).nullable(),
    contracts: z.array(LseTabularRowSchema).max(LSE_MAX_OPTIONS_LIMIT),
    researchOnly: z.literal(true),
  })
  .strict();

// --- 11. optionsFlow ---
export const LseOptionsFlowInputSchema = z
  .object({
    underlying: symbolSchema.optional(),
    type: z.enum(["call", "put"]).optional(),
    minPremium: z.number().min(0).finite().optional(),
    expiry: isoDaySchema.optional(),
    minDte: z.number().int().min(0).max(3650).optional(),
    maxDte: z.number().int().min(0).max(3650).optional(),
    from: dateOrTimestampSchema.optional(),
    to: dateOrTimestampSchema.optional(),
    order: z.enum(["asc", "desc"]).default("desc"),
    limit: z.number().int().min(1).max(LSE_MAX_OPTIONS_LIMIT).default(100),
    offset: z.number().int().min(0).max(1_000_000).default(0),
  })
  .strict()
  .refine(
    (v) =>
      v.from === undefined ||
      v.to === undefined ||
      isValidLseDateRange(v.from, v.to),
    {
      message: "from must not be after to",
    }
  )
  .refine(
    (v) =>
      v.minDte === undefined || v.maxDte === undefined || v.minDte <= v.maxDte,
    { message: "minDte must not exceed maxDte" }
  );

const LseOptionsFlowOutputSchema = z
  .object({
    total: z.number().int().min(0).nullable(),
    prints: z.array(LseTabularRowSchema).max(LSE_MAX_OPTIONS_LIMIT),
    researchOnly: z.literal(true),
  })
  .strict();

// --- 12. macro (catalogue or series) ---
export const LseMacroInputSchema = z
  .object({
    mode: z.enum(["catalogue", "series"]).default("catalogue"),
    kind: z.enum(LSE_MACRO_KINDS).optional(),
    country: z.string().regex(LSE_COUNTRY_PATTERN).optional(),
    code: z.string().regex(LSE_MACRO_CODE_PATTERN).optional(),
    q: z.string().trim().min(1).max(128).optional(),
    from: isoDaySchema.optional(),
    to: isoDaySchema.optional(),
    limit: z.number().int().min(1).max(LSE_MAX_TABLE_ROWS).default(200),
  })
  .strict()
  .refine(
    (v) =>
      v.mode !== "series" || (v.kind !== undefined && v.code !== undefined),
    { message: "kind and code are required when mode is series" }
  )
  .refine(
    (v) =>
      v.from === undefined ||
      v.to === undefined ||
      isValidLseDateRange(v.from, v.to),
    {
      message: "from must not be after to",
    }
  );

const LseMacroOutputSchema = z
  .object({
    mode: z.enum(["catalogue", "series"]),
    kind: z.enum(LSE_MACRO_KINDS).nullable(),
    code: z.string().max(80).nullable(),
    rowCount: z.number().int().min(0),
    truncated: z.boolean(),
    rows: z.array(LseTabularRowSchema).max(LSE_MAX_TABLE_ROWS),
    researchOnly: z.literal(true),
  })
  .strict();

// --- 13. reference (18 reference collections: screener/fundamentals, profiles, reports, insiders, dividends, splits, calendars, COT) ---
export const LseReferenceInputSchema = z
  .object({
    mode: z.enum(["catalogue", "preview", "rows"]).default("catalogue"),
    dataset: datasetSchema.optional(),
    symbol: symbolSchema.optional(),
    country: z.string().regex(LSE_COUNTRY_PATTERN).optional(),
    q: z.string().trim().min(1).max(128).optional(),
    from: isoDaySchema.optional(),
    to: isoDaySchema.optional(),
    limit: z.number().int().min(1).max(LSE_MAX_TABLE_ROWS).default(200),
    offset: z.number().int().min(0).max(1_000_000).default(0),
  })
  .strict()
  .refine((v) => v.mode === "catalogue" || v.dataset !== undefined, {
    message: "dataset is required when mode is preview or rows",
  })
  .refine(
    (v) =>
      v.from === undefined ||
      v.to === undefined ||
      isValidLseDateRange(v.from, v.to),
    {
      message: "from must not be after to",
    }
  );

const LseReferenceOutputSchema = z
  .object({
    mode: z.enum(["catalogue", "preview", "rows"]),
    dataset: z.string().max(64).nullable(),
    columns: z.array(LseColumnNameSchema).max(LSE_MAX_COLUMNS),
    rowCount: z.number().int().min(0),
    truncated: z.boolean(),
    rows: z.array(LseTabularRowSchema).max(LSE_MAX_TABLE_ROWS),
    researchOnly: z.literal(true),
  })
  .strict();

// --- 14. backtest (LSE candles -> stateless Vertex deterministic engine) ---
const LseBacktestRsiRuleSchema = z
  .object({
    kind: z.literal("rsiReversion"),
    period: z.number().int().min(2).max(INSTANT_BACKTEST_WINDOW_MAX),
    oversold: z.number().min(1).max(98).finite(),
    overbought: z.number().min(2).max(99).finite(),
  })
  .strict()
  .refine((v) => v.oversold < v.overbought, {
    message: "oversold must be strictly less than overbought",
  });

const LseBacktestRuleSchema = z.discriminatedUnion("kind", [
  InstantBacktestSmaCrossSchema,
  InstantBacktestBreakoutSchema,
  LseBacktestRsiRuleSchema,
]);

export const LseBacktestInputSchema = z
  .object({
    market: marketSchema,
    symbol: symbolSchema,
    timeframe: candleTimeframeSchema.default("1d"),
    from: dateOrTimestampSchema,
    to: dateOrTimestampSchema,
    adjusted: z.boolean().default(true),
    rule: LseBacktestRuleSchema,
    stopLossPct: z.number().min(0).max(99).finite().default(0),
    takeProfitPct: z.number().min(0).max(1000).finite().default(0),
    costBps: z.number().min(0).max(500).finite().default(5),
  })
  .strict()
  .refine((v) => isValidLseDateRange(v.from, v.to), {
    message: "from must not be after to",
  });

const LseBacktestEquityPointSchema = z
  .object({
    timestampMs: z.number().int().finite(),
    equity: z.number().finite(),
  })
  .strict();

const LseBacktestOutputSchema = z
  .object({
    market: marketSchema,
    symbol: symbolSchema,
    timeframe: candleTimeframeSchema,
    barCount: z.number().int().min(2),
    firstTimestampMs: z.number().int().finite(),
    lastTimestampMs: z.number().int().finite(),
    stats: InstantBacktestStatsSchema,
    equity: z
      .array(LseBacktestEquityPointSchema)
      .max(INSTANT_BACKTEST_EQUITY_MAX_POINTS),
    researchOnly: z.literal(true),
  })
  .strict();

// --- 15. factorModel (local deterministic replacement for LSE /compute/factor-investing) ---
const LseFactorTiltSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    premium: z.number().min(-100).max(100).finite(),
    vol: z.number().min(0).max(200).finite(),
    tilt: z.number().min(-3).max(3).finite(),
    correlation: z.number().min(-1).max(1).finite().default(0),
  })
  .strict();

export const LseFactorModelInputSchema = z
  .object({
    marketReturn: z.number().min(-100).max(200).finite(),
    marketVol: z.number().positive().max(200).finite(),
    riskFreeRate: z.number().min(-20).max(50).finite().default(3),
    factors: z.array(LseFactorTiltSchema).min(1).max(LSE_MAX_FACTORS),
  })
  .strict();

const LseFactorContributionSchema = z
  .object({
    name: z.string().min(1).max(64),
    excessReturn: z.number().finite(),
    activeRisk: z.number().min(0).finite(),
  })
  .strict();

export const LseFactorModelOutputSchema = z
  .object({
    totalExcess: z.number().finite(),
    portfolioReturn: z.number().finite(),
    portfolioVol: z.number().min(0).finite(),
    trackingError: z.number().min(0).finite(),
    sharpe: z.number().finite().nullable(),
    informationRatio: z.number().finite().nullable(),
    contributions: z.array(LseFactorContributionSchema).max(LSE_MAX_FACTORS),
    researchOnly: z.literal(true),
  })
  .strict();

const lse = oc.errors(LSE_DATA_ERRORS);

const status = lse
  .route({
    description:
      "Report whether LSE Data 3.0 is configured and optionally probe /v3/health and /v3/usage.",
    method: "GET",
    path: "/lse-data/status",
    summary: "LSE Data 3.0 status",
    tags: ["lse-data"],
  })
  .input(LseStatusInputSchema)
  .output(LseStatusOutputSchema);

const markets = lse
  .route({
    description:
      "List the LSE Data 3.0 markets catalogue (/v3/markets) and key allowances.",
    method: "GET",
    path: "/lse-data/markets",
    summary: "LSE Data 3.0 markets",
    tags: ["lse-data"],
  })
  .input(LseMarketsInputSchema)
  .output(LseMarketsOutputSchema);

const pairs = lse
  .route({
    description:
      "Search and page LSE Data 3.0 instruments (/v3/pairs) across stocks, forex, crypto, futures, options, and indices.",
    method: "GET",
    path: "/lse-data/pairs",
    summary: "LSE Data 3.0 symbol search",
    tags: ["lse-data"],
  })
  .input(LsePairsInputSchema)
  .output(LsePairsOutputSchema);

const overview = lse
  .route({
    description:
      "Read archive coverage, history bounds, and row counts for one instrument (/v3/overview).",
    method: "GET",
    path: "/lse-data/overview",
    summary: "LSE Data 3.0 archive overview",
    tags: ["lse-data"],
  })
  .input(LseOverviewInputSchema)
  .output(LseOverviewOutputSchema);

const factors = lse
  .route({
    description:
      "Read corporate action splits and dividends for one instrument (/v3/factors).",
    method: "GET",
    path: "/lse-data/factors",
    summary: "LSE Data 3.0 splits and dividends",
    tags: ["lse-data"],
  })
  .input(LseFactorsInputSchema)
  .output(LseFactorsOutputSchema);

const preview = lse
  .route({
    description:
      "Preview the latest rows of candles, trades, quotes, or options greeks (/v3/preview).",
    method: "GET",
    path: "/lse-data/preview",
    summary: "LSE Data 3.0 data preview",
    tags: ["lse-data"],
  })
  .input(LsePreviewInputSchema)
  .output(LsePreviewOutputSchema);

const estimate = lse
  .route({
    description:
      "Estimate row counts and byte size before running an export (/v3/estimate).",
    method: "GET",
    path: "/lse-data/estimate",
    summary: "LSE Data 3.0 export estimate",
    tags: ["lse-data"],
  })
  .input(LseEstimateInputSchema)
  .output(LseEstimateOutputSchema);

const candles = lse
  .route({
    description:
      "Fetch validated OHLCV candles from LSE Data 3.0 (/v3/export?format=csv).",
    method: "GET",
    path: "/lse-data/candles",
    summary: "LSE Data 3.0 OHLCV candles",
    tags: ["lse-data"],
  })
  .input(LseCandlesInputSchema)
  .output(LseCandlesOutputSchema);

const dataset = lse
  .route({
    description:
      "Build an enriched research dataset via LSE Data 3.0 Dataset Builder (/v3/dataset/export) with server-side indicators, companion asset features, and session filters.",
    method: "POST",
    path: "/lse-data/dataset",
    summary: "LSE Data 3.0 dataset builder",
    tags: ["lse-data"],
  })
  .input(LseDatasetInputSchema)
  .output(LseDatasetOutputSchema);

const optionsChain = lse
  .route({
    description:
      "Read US options contracts and chain snapshots from LSE Data 3.0 (/v3/options/chain).",
    method: "GET",
    path: "/lse-data/options/chain",
    summary: "LSE Data 3.0 options chain",
    tags: ["lse-data"],
  })
  .input(LseOptionsChainInputSchema)
  .output(LseOptionsChainOutputSchema);

const optionsFlow = lse
  .route({
    description:
      "Read US options flow prints from LSE Data 3.0 (/v3/options/flow).",
    method: "GET",
    path: "/lse-data/options/flow",
    summary: "LSE Data 3.0 options flow",
    tags: ["lse-data"],
  })
  .input(LseOptionsFlowInputSchema)
  .output(LseOptionsFlowOutputSchema);

const macro = lse
  .route({
    description:
      "List LSE Data 3.0 macro/sovereign yield series or read one series (/v3/macro, /v3/macro/series).",
    method: "GET",
    path: "/lse-data/macro",
    summary: "LSE Data 3.0 macro series",
    tags: ["lse-data"],
  })
  .input(LseMacroInputSchema)
  .output(LseMacroOutputSchema);

const reference = lse
  .route({
    description:
      "Query LSE Data 3.0 reference collections (/v3/reference, /preview, /export) covering screener/fundamentals, company profiles, financial reports, insider trades, dividends, splits, calendars, and COT.",
    method: "GET",
    path: "/lse-data/reference",
    summary: "LSE Data 3.0 reference collections",
    tags: ["lse-data"],
  })
  .input(LseReferenceInputSchema)
  .output(LseReferenceOutputSchema);

const backtest = lse
  .route({
    description:
      "Run a stateless deterministic backtest over historical LSE Data 3.0 OHLCV candles using Vertex's instant backtest engine. Research only; places no orders and writes no database records.",
    method: "POST",
    path: "/lse-data/backtest",
    summary: "LSE Data 3.0 stateless backtest",
    tags: ["lse-data"],
  })
  .input(LseBacktestInputSchema)
  .output(LseBacktestOutputSchema);

const factorModel = lse
  .route({
    description:
      "Compute factor-tilted portfolio expected return, excess return, volatility, tracking error, Sharpe ratio, and information ratio locally (deterministic replacement for LSE /compute/factor-investing).",
    method: "POST",
    path: "/lse-data/factor-model",
    summary: "LSE factor-investing model",
    tags: ["lse-data"],
  })
  .input(LseFactorModelInputSchema)
  .output(LseFactorModelOutputSchema);

export const lseDataContract = {
  backtest,
  candles,
  dataset,
  estimate,
  factorModel,
  factors,
  macro,
  markets,
  optionsChain,
  optionsFlow,
  overview,
  pairs,
  preview,
  reference,
  status,
};

export type LseFactorModelInput = z.infer<typeof LseFactorModelInputSchema>;
export type LseFactorModelOutput = z.infer<typeof LseFactorModelOutputSchema>;
