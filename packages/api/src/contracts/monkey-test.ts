import { BAR_SYMBOL_PATTERN } from "@darkfactory/shared/universes";
import { oc } from "@orpc/contract";
import { z } from "zod";

import { StrategyDefinitionSchema } from "../strategy-dsl.ts";
import {
  INSTANT_BACKTEST_TIMEFRAMES,
  InstantBacktestBreakoutSchema,
  InstantBacktestSeriesSchema,
  InstantBacktestSmaCrossSchema,
} from "./instant-backtest.ts";
// Monkey-Test entry randomizer contract: tests whether a strategy's entry rule beats a
// 1,000-draw random-entry null distribution under identical exits, filters, costs and sizing ("sameExits")
// or identical trade count, holding-duration multiset, side, costs and volTarget leverage
// ("matchedHold", 1x all-in when stop-dependent riskPct is used). Research validation only;
// never creates, sizes or authorizes a trade.

export const MONKEY_TEST_VERSION = "monkey-test-v1" as const;
export const MONKEY_TEST_MODES = ["sameExits", "matchedHold"] as const;
export const MONKEY_TEST_METRICS = [
  "sharpe",
  "totalReturn",
  "profitFactor",
  "expectancy",
  "calmar",
] as const;
export const MONKEY_TEST_INSUFFICIENT_REASONS = [
  "tooFewBars",
  "tooFewTrades",
  "noExitMechanism",
  "insufficientEligibleBars",
  "insufficientSlack",
  "observedMetricUnavailable",
  "insufficientValidDraws",
] as const;

export const MONKEY_TEST_DEFAULT_DRAWS = 1000;
export const MONKEY_TEST_MIN_DRAWS = 10;
export const MONKEY_TEST_MAX_DRAWS = 5000;
export const MONKEY_TEST_MAX_STEPS = 5_000_000;
export const MONKEY_TEST_DEFAULT_PASS_PERCENTILE = 0.95;
export const MONKEY_TEST_DEFAULT_MIN_TRADES = 10;
export const MONKEY_TEST_HISTOGRAM_BINS = 20;

const symbolSchema = z.string().regex(BAR_SYMBOL_PATTERN);

export const MonkeyTestModeSchema = z.enum(MONKEY_TEST_MODES);
export const MonkeyTestMetricSchema = z.enum(MONKEY_TEST_METRICS);
export const MonkeyTestInsufficientReasonSchema = z.enum(
  MONKEY_TEST_INSUFFICIENT_REASONS
);

export const MonkeyTestInstantTargetSchema = z
  .object({
    kind: z.literal("instantRule"),
    rule: z.discriminatedUnion("kind", [
      InstantBacktestSmaCrossSchema,
      InstantBacktestBreakoutSchema,
    ]),
    stopLossPct: z.number().min(0).max(99),
    takeProfitPct: z.number().min(0).max(10_000),
  })
  .strict();

export const MonkeyTestDefinitionTargetSchema = z
  .object({
    definition: StrategyDefinitionSchema,
    kind: z.literal("strategyDefinition"),
    maxHoldBars: z.number().int().min(1).max(10_000).optional(),
  })
  .strict();

export const MonkeyTestTargetSchema = z.discriminatedUnion("kind", [
  MonkeyTestInstantTargetSchema,
  MonkeyTestDefinitionTargetSchema,
]);

export const MonkeyTestRunInputSchema = z
  .object({
    costBps: z.number().min(0).max(500),
    draws: z
      .number()
      .int()
      .min(MONKEY_TEST_MIN_DRAWS)
      .max(MONKEY_TEST_MAX_DRAWS)
      .default(MONKEY_TEST_DEFAULT_DRAWS),
    inSampleFraction: z.number().min(0).max(0.9).default(0),
    metric: MonkeyTestMetricSchema.default("sharpe"),
    minTrades: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(MONKEY_TEST_DEFAULT_MIN_TRADES),
    mode: MonkeyTestModeSchema.default("sameExits"),
    passPercentile: z
      .number()
      .gt(0)
      .lt(1)
      .default(MONKEY_TEST_DEFAULT_PASS_PERCENTILE),
    seed: z.string().min(1).max(200).optional(),
    symbol: symbolSchema,
    target: MonkeyTestTargetSchema,
    timeframe: z.enum(INSTANT_BACKTEST_TIMEFRAMES),
  })
  .strict();

export const MonkeyTestNullDistributionSchema = z
  .object({
    max: z.number(),
    mean: z.number(),
    min: z.number(),
    p5: z.number(),
    p25: z.number(),
    p50: z.number(),
    p75: z.number(),
    p90: z.number(),
    p95: z.number(),
    p99: z.number(),
    stdev: z.number().nonnegative(),
  })
  .strict();

export const MonkeyTestHistogramBinSchema = z
  .object({
    count: z.number().int().nonnegative(),
    from: z.number(),
    to: z.number(),
  })
  .strict();

export const MonkeyTestMetricComparisonSchema = z
  .object({
    nullP50: z.number().nullable(),
    observed: z.number().nullable(),
    percentile: z.number().min(0).max(1).nullable(),
    validDraws: z.number().int().nonnegative(),
  })
  .strict();

export const MonkeyTestSecondaryMetricsSchema = z
  .object({
    expectancy: MonkeyTestMetricComparisonSchema,
    maxDrawdown: MonkeyTestMetricComparisonSchema,
    profitFactor: MonkeyTestMetricComparisonSchema,
    sharpe: MonkeyTestMetricComparisonSchema,
    totalReturn: MonkeyTestMetricComparisonSchema,
    winRate: MonkeyTestMetricComparisonSchema,
  })
  .strict();

export const MonkeyTestReadyResultSchema = z
  .object({
    cappedByBudget: z.boolean(),
    draws: z.number().int().min(MONKEY_TEST_MIN_DRAWS),
    edgeOverMedian: z.number(),
    eligibleBars: z.number().int().nonnegative(),
    evalBars: z.number().int().min(2),
    histogram: z
      .array(MonkeyTestHistogramBinSchema)
      .min(1)
      .max(MONKEY_TEST_HISTOGRAM_BINS),
    meanRandomTrades: z.number().nonnegative(),
    metric: MonkeyTestMetricSchema,
    mode: MonkeyTestModeSchema,
    nullDistribution: MonkeyTestNullDistributionSchema,
    observed: z.number(),
    observedBarsInPosition: z.number().int().nonnegative(),
    observedTrades: z.number().int().nonnegative(),
    passed: z.boolean(),
    passPercentile: z.number().gt(0).lt(1),
    percentile: z.number().min(0).max(1),
    pValue: z.number().gt(0).lte(1),
    requestedDraws: z.number().int().min(MONKEY_TEST_MIN_DRAWS),
    researchOnly: z.literal(true),
    secondary: MonkeyTestSecondaryMetricsSchema,
    seed: z.string(),
    status: z.literal("ready"),
    summary: z.string(),
    validDraws: z.number().int().min(MONKEY_TEST_MIN_DRAWS),
    version: z.literal(MONKEY_TEST_VERSION),
    zScore: z.number().nullable(),
  })
  .strict();

export const MonkeyTestInsufficientResultSchema = z
  .object({
    eligibleBars: z.number().int().nonnegative(),
    evalBars: z.number().int().nonnegative(),
    metric: MonkeyTestMetricSchema,
    mode: MonkeyTestModeSchema,
    observedTrades: z.number().int().nonnegative(),
    passed: z.literal(false),
    passPercentile: z.number().gt(0).lt(1),
    reason: MonkeyTestInsufficientReasonSchema,
    requestedDraws: z.number().int().min(MONKEY_TEST_MIN_DRAWS),
    researchOnly: z.literal(true),
    seed: z.string(),
    status: z.literal("insufficient"),
    summary: z.string(),
    version: z.literal(MONKEY_TEST_VERSION),
  })
  .strict();

export const MonkeyTestResultSchema = z.discriminatedUnion("status", [
  MonkeyTestReadyResultSchema,
  MonkeyTestInsufficientResultSchema,
]);

export const MonkeyTestRunOutputSchema = z
  .object({
    result: MonkeyTestResultSchema,
    series: InstantBacktestSeriesSchema,
    timing: z
      .object({
        cache: z.enum(["hit", "miss"]),
        computeMs: z.number().nonnegative(),
        loadMs: z.number().nonnegative(),
      })
      .strict(),
  })
  .strict();

export const MONKEY_TEST_ERRORS = {
  BAD_REQUEST: { message: "Invalid monkey-test parameters", status: 400 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  NOT_FOUND: { message: "No stored bars for this series", status: 404 },
  STORAGE_ERROR: {
    message: "Bar storage request failed. Nothing was changed. Try again.",
    status: 503,
  },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

const monkeyTest = oc.errors(MONKEY_TEST_ERRORS);

const run = monkeyTest
  .route({
    method: "POST",
    operationId: "monkeyTest.run",
    path: "/monkey-test/run",
    summary:
      "Run a 1,000-draw Monkey-Test entry randomizer over stored bars to separate entry edge from drift and exit mechanics (research only, no orders)",
    tags: ["Strategy validation"],
  })
  .input(MonkeyTestRunInputSchema)
  .output(MonkeyTestRunOutputSchema);

export const monkeyTestContract = { run };

export type MonkeyTestMode = z.infer<typeof MonkeyTestModeSchema>;
export type MonkeyTestMetric = z.infer<typeof MonkeyTestMetricSchema>;
export type MonkeyTestInsufficientReason = z.infer<
  typeof MonkeyTestInsufficientReasonSchema
>;
export type MonkeyTestTarget = z.infer<typeof MonkeyTestTargetSchema>;
export type MonkeyTestRunInput = z.input<typeof MonkeyTestRunInputSchema>;
export type MonkeyTestRunParsedInput = z.infer<typeof MonkeyTestRunInputSchema>;
export type MonkeyTestNullDistribution = z.infer<
  typeof MonkeyTestNullDistributionSchema
>;
export type MonkeyTestHistogramBin = z.infer<
  typeof MonkeyTestHistogramBinSchema
>;
export type MonkeyTestMetricComparison = z.infer<
  typeof MonkeyTestMetricComparisonSchema
>;
export type MonkeyTestSecondaryMetrics = z.infer<
  typeof MonkeyTestSecondaryMetricsSchema
>;
export type MonkeyTestReadyResult = z.infer<typeof MonkeyTestReadyResultSchema>;
export type MonkeyTestInsufficientResult = z.infer<
  typeof MonkeyTestInsufficientResultSchema
>;
export type MonkeyTestResult = z.infer<typeof MonkeyTestResultSchema>;
export type MonkeyTestRunOutput = z.infer<typeof MonkeyTestRunOutputSchema>;
