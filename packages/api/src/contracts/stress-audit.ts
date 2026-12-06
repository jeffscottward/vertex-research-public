import { BAR_SYMBOL_PATTERN } from "@darkfactory/shared/universes";
import { oc } from "@orpc/contract";
import { z } from "zod";

import { COST_PROFILE_PRESET_IDS } from "../backtest-costs.ts";
import { StrategyDefinitionSchema } from "../strategy-dsl.ts";
import {
  INSTANT_BACKTEST_TIMEFRAMES,
  InstantBacktestBreakoutSchema,
  InstantBacktestSeriesSchema,
  InstantBacktestSmaCrossSchema,
} from "./instant-backtest.ts";

// Automated backtest stress & concentration audit contract (Kwaant RE validation spec):
// 1. 1.5x and 2.0x transaction-cost stress test (scaling costBps and optional CostProfile).
// 2. 1-bar execution delay stress test (shifting every entry one bar later, t + 2 open).
// 3. Top-5 / top-5% trade concentration and long/short directional symmetry audit.
// Research validation only; never creates, sizes or authorizes an order.

export const STRESS_AUDIT_VERSION = "stress-audit-v1" as const;
export const STRESS_AUDIT_COST_MULTIPLIERS = [1.5, 2] as const;
export const STRESS_AUDIT_ENTRY_DELAY_BARS = 1 as const;
export const STRESS_AUDIT_DEFAULT_COST_BPS = 10;
export const STRESS_AUDIT_MAX_COST_BPS = 250;
export const STRESS_AUDIT_DEFAULT_CAPITAL = 100_000;
export const STRESS_AUDIT_DEFAULT_MIN_TRADES = 5;

export const CONCENTRATION_TOP_N = 5;
export const CONCENTRATION_TOP_PCT = 0.05;
export const CONCENTRATION_CAUTION_THRESHOLD = 0.5;
export const CONCENTRATION_HARD_FAIL_THRESHOLD = 1;

export const CONCENTRATION_STATUS_VALUES = [
  "pass",
  "caution",
  "fail",
  "unprofitable",
] as const;

export const CONCENTRATION_FLAG_VALUES = [
  "unprofitable",
  "top5_concentration_fail",
  "top5_concentration_caution",
  "directional_asymmetry",
] as const;

export const DIRECTIONAL_MODE_VALUES = [
  "long_only",
  "short_only",
  "both",
] as const;

export const DOMINANT_SIDE_VALUES = [
  "long",
  "short",
  "balanced",
  "none",
] as const;

export const STRESS_AUDIT_INSUFFICIENT_REASONS = [
  "tooFewBars",
  "tooFewTrades",
] as const;

export const STRESS_AUDIT_HARD_FAIL_CODES = [
  "zero_cost_baseline",
  "baseline_unprofitable",
  "cost_1_5x_non_positive",
  "top5_concentration_gte_100pct",
] as const;

export const STRESS_AUDIT_WARNING_CODES = [
  "cost_2_0x_non_positive",
  "cost_2_0x_catastrophic",
  "delay_1bar_non_positive",
  "delay_1bar_sharpe_decay",
  "top5_concentration_caution",
  "directional_asymmetry",
] as const;

const symbolSchema = z.string().regex(BAR_SYMBOL_PATTERN);
const nullableNumber = z.number().finite().nullable();

export const ConcentrationStatusSchema = z.enum(CONCENTRATION_STATUS_VALUES);
export const ConcentrationFlagSchema = z.enum(CONCENTRATION_FLAG_VALUES);
export const DirectionalModeSchema = z.enum(DIRECTIONAL_MODE_VALUES);
export const DominantSideSchema = z.enum(DOMINANT_SIDE_VALUES);
export const StressAuditInsufficientReasonSchema = z.enum(
  STRESS_AUDIT_INSUFFICIENT_REASONS
);
export const StressAuditHardFailCodeSchema = z.enum(
  STRESS_AUDIT_HARD_FAIL_CODES
);
export const StressAuditWarningCodeSchema = z.enum(STRESS_AUDIT_WARNING_CODES);

export const TopTradesSliceSchema = z
  .object({
    count: z.number().int().nonnegative(),
    limit: z.number().int().min(1),
    netPnlExcludingTop: z.number().finite(),
    pnl: z.number().finite(),
    shareOfGrossProfit: nullableNumber,
    shareOfNetProfit: nullableNumber,
  })
  .strict();

export const TopTradeEntrySchema = z
  .object({
    entryT: z.string().nullable(),
    exitT: z.string().nullable(),
    pnl: z.number().finite(),
    rank: z.number().int().min(1),
    shareOfGrossProfit: nullableNumber,
    shareOfNetProfit: nullableNumber,
    side: z.enum(["long", "short"]),
    tradeIndex: z.number().int().nonnegative(),
  })
  .strict();

export const DirectionalSideStatsSchema = z
  .object({
    breakeven: z.number().int().nonnegative(),
    expectancy: nullableNumber,
    grossLoss: z.number().finite(),
    grossProfit: z.number().finite(),
    losses: z.number().int().nonnegative(),
    netPnl: z.number().finite(),
    profitFactor: nullableNumber,
    shareOfNetProfit: nullableNumber,
    trades: z.number().int().nonnegative(),
    winRate: nullableNumber,
    wins: z.number().int().nonnegative(),
  })
  .strict();

export const DirectionalSymmetryAuditSchema = z
  .object({
    asymmetric: z.boolean(),
    dominantSide: DominantSideSchema,
    long: DirectionalSideStatsSchema,
    mode: DirectionalModeSchema,
    short: DirectionalSideStatsSchema,
  })
  .strict();

export const TradeConcentrationAuditSchema = z
  .object({
    advisoryOnly: z.literal(true),
    directional: DirectionalSymmetryAuditSchema,
    flags: z.array(ConcentrationFlagSchema),
    grossLoss: z.number().finite(),
    grossProfit: z.number().finite(),
    hardFail: z.boolean(),
    largestTradePnl: nullableNumber,
    largestTradeShareOfNetProfit: nullableNumber,
    losingTrades: z.number().int().nonnegative(),
    passesStrictThreshold: z.boolean(),
    status: ConcentrationStatusSchema,
    summary: z.string(),
    top5: TopTradesSliceSchema,
    top5Pct: TopTradesSliceSchema,
    topTrades: z.array(TopTradeEntrySchema).max(CONCENTRATION_TOP_N),
    totalNetPnl: z.number().finite(),
    totalTrades: z.number().int().min(1),
    winningTrades: z.number().int().nonnegative(),
  })
  .strict();

export const StressAuditInstantTargetSchema = z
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

export const StressAuditDefinitionTargetSchema = z
  .object({
    definition: StrategyDefinitionSchema,
    kind: z.literal("strategyDefinition"),
    maxHoldBars: z.number().int().min(1).max(10_000).optional(),
  })
  .strict();

export const StressAuditTargetSchema = z.discriminatedUnion("kind", [
  StressAuditInstantTargetSchema,
  StressAuditDefinitionTargetSchema,
]);

export const StressAuditRunInputSchema = z
  .object({
    capital: z
      .number()
      .positive()
      .max(1_000_000_000)
      .default(STRESS_AUDIT_DEFAULT_CAPITAL),
    costBps: z
      .number()
      .min(0)
      .max(STRESS_AUDIT_MAX_COST_BPS)
      .default(STRESS_AUDIT_DEFAULT_COST_BPS),
    costProfileId: z
      .enum(
        COST_PROFILE_PRESET_IDS as [
          (typeof COST_PROFILE_PRESET_IDS)[number],
          ...(typeof COST_PROFILE_PRESET_IDS)[number][],
        ]
      )
      .optional(),
    inSampleFraction: z.number().min(0).max(0.9).default(0),
    minTrades: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(STRESS_AUDIT_DEFAULT_MIN_TRADES),
    symbol: symbolSchema,
    target: StressAuditTargetSchema,
    timeframe: z.enum(INSTANT_BACKTEST_TIMEFRAMES),
  })
  .strict();

export const StressScenarioMetricsSchema = z
  .object({
    bars: z.number().int().min(2),
    cagr: nullableNumber,
    calmar: nullableNumber,
    expectancy: nullableNumber,
    exposure: z.number().min(0).max(1),
    maxDrawdown: z.number().finite().max(0),
    netPnl: z.number().finite(),
    profitFactor: nullableNumber,
    sharpe: nullableNumber,
    sortino: nullableNumber,
    totalCostDrag: nullableNumber,
    totalReturn: z.number().finite(),
    trades: z.number().int().nonnegative(),
    winRate: nullableNumber,
  })
  .strict();

export const StressScenarioResultSchema = z
  .object({
    costBps: z.number().min(0),
    costMultiplier: z.number().positive(),
    deltaVsBaseline: z
      .object({
        maxDrawdown: z.number().finite(),
        sharpe: nullableNumber,
        totalReturn: z.number().finite(),
        trades: z.number().int(),
      })
      .strict(),
    entryDelayBars: z.number().int().nonnegative(),
    label: z.string().min(1),
    metrics: StressScenarioMetricsSchema,
    passed: z.boolean(),
    retentionVsBaseline: z
      .object({
        sharpe: nullableNumber,
        totalReturn: nullableNumber,
      })
      .strict(),
  })
  .strict();

export const StressAuditScorecardSchema = z
  .object({
    checks: z
      .object({
        cost1_5x: z.boolean(),
        cost2_0x: z.boolean(),
        delay1Bar: z.boolean(),
        directionalSymmetry: z.boolean(),
        top5Concentration: z.boolean(),
      })
      .strict(),
    costDelayScore: z.number().min(0).max(100),
    drawdownConcentrationScore: z.number().min(0).max(100),
    hardFails: z.array(StressAuditHardFailCodeSchema),
    passed: z.boolean(),
    warnings: z.array(StressAuditWarningCodeSchema),
  })
  .strict();

export const StressAuditReadyResultSchema = z
  .object({
    baseline: StressScenarioMetricsSchema,
    concentration: TradeConcentrationAuditSchema,
    cost1_5x: StressScenarioResultSchema,
    cost2_0x: StressScenarioResultSchema,
    delay1Bar: StressScenarioResultSchema,
    evalBars: z.number().int().min(2),
    passed: z.boolean(),
    researchOnly: z.literal(true),
    scorecard: StressAuditScorecardSchema,
    status: z.literal("ready"),
    summary: z.string(),
    version: z.literal(STRESS_AUDIT_VERSION),
    zeroCostBaseline: z.boolean(),
  })
  .strict();

export const StressAuditInsufficientResultSchema = z
  .object({
    evalBars: z.number().int().nonnegative(),
    observedTrades: z.number().int().nonnegative(),
    passed: z.literal(false),
    reason: StressAuditInsufficientReasonSchema,
    researchOnly: z.literal(true),
    status: z.literal("insufficient"),
    summary: z.string(),
    version: z.literal(STRESS_AUDIT_VERSION),
  })
  .strict();

export const StressAuditResultSchema = z.discriminatedUnion("status", [
  StressAuditReadyResultSchema,
  StressAuditInsufficientResultSchema,
]);

export const StressAuditRunOutputSchema = z
  .object({
    result: StressAuditResultSchema,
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

export const STRESS_AUDIT_ERRORS = {
  BAD_REQUEST: { message: "Invalid stress-audit parameters", status: 400 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  NOT_FOUND: { message: "No stored bars for this series", status: 404 },
  STORAGE_ERROR: {
    message: "Bar storage request failed. Nothing was changed. Try again.",
    status: 503,
  },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

const stressAudit = oc.errors(STRESS_AUDIT_ERRORS);

const run = stressAudit
  .route({
    method: "POST",
    operationId: "stressAudit.run",
    path: "/stress-audit/run",
    summary:
      "Run automated 1.5x/2.0x transaction-cost stress, 1-bar execution delay stress, and top-5 trade concentration audit over stored bars (research only, no orders)",
    tags: ["Strategy validation"],
  })
  .input(StressAuditRunInputSchema)
  .output(StressAuditRunOutputSchema);

export const stressAuditContract = { run };

export type ConcentrationStatus = z.infer<typeof ConcentrationStatusSchema>;
export type ConcentrationFlag = z.infer<typeof ConcentrationFlagSchema>;
export type DirectionalMode = z.infer<typeof DirectionalModeSchema>;
export type DominantSide = z.infer<typeof DominantSideSchema>;
export type TopTradesSlice = z.infer<typeof TopTradesSliceSchema>;
export type TopTradeEntry = z.infer<typeof TopTradeEntrySchema>;
export type DirectionalSideStats = z.infer<typeof DirectionalSideStatsSchema>;
export type DirectionalSymmetryAudit = z.infer<
  typeof DirectionalSymmetryAuditSchema
>;
export type TradeConcentrationAudit = z.infer<
  typeof TradeConcentrationAuditSchema
>;
export type StressAuditInsufficientReason = z.infer<
  typeof StressAuditInsufficientReasonSchema
>;
export type StressAuditHardFailCode = z.infer<
  typeof StressAuditHardFailCodeSchema
>;
export type StressAuditWarningCode = z.infer<
  typeof StressAuditWarningCodeSchema
>;
export type StressAuditTarget = z.infer<typeof StressAuditTargetSchema>;
export type StressAuditRunInput = z.input<typeof StressAuditRunInputSchema>;
export type StressAuditRunParsedInput = z.infer<
  typeof StressAuditRunInputSchema
>;
export type StressScenarioMetrics = z.infer<typeof StressScenarioMetricsSchema>;
export type StressScenarioResult = z.infer<typeof StressScenarioResultSchema>;
export type StressAuditScorecard = z.infer<typeof StressAuditScorecardSchema>;
export type StressAuditReadyResult = z.infer<
  typeof StressAuditReadyResultSchema
>;
export type StressAuditInsufficientResult = z.infer<
  typeof StressAuditInsufficientResultSchema
>;
export type StressAuditResult = z.infer<typeof StressAuditResultSchema>;
export type StressAuditRunOutput = z.infer<typeof StressAuditRunOutputSchema>;
