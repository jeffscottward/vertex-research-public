// Automated backtest stress & concentration audit (Kwaant RE validation spec):
//   1. 1.5x transaction-cost stress test (hard fail if net return <= 0 or zero-cost baseline)
//   2. 2.0x transaction-cost stress test (resilience score + catastrophic degradation check)
//   3. 1-bar execution delay stress test (entry_lag = +1 bar, exits un-delayed)
//   4. Top-5 / top-5% trade concentration & long/short directional symmetry audit
//
// Deterministic and research-only; never creates, sizes, or authorizes an order.

import { isZeroCostProfile, scaleCostProfile } from "../backtest-costs.ts";
import {
  STRESS_AUDIT_COST_MULTIPLIERS,
  STRESS_AUDIT_DEFAULT_MIN_TRADES,
  STRESS_AUDIT_ENTRY_DELAY_BARS,
  STRESS_AUDIT_MAX_COST_BPS,
  STRESS_AUDIT_VERSION,
  type StressAuditHardFailCode,
  type StressAuditInsufficientReason,
  type StressAuditInsufficientResult,
  type StressAuditResult,
  type StressAuditScorecard,
  type StressAuditWarningCode,
  type StressScenarioMetrics,
  type StressScenarioResult,
} from "../contracts/stress-audit.ts";
import {
  type BarColumns,
  InstantBacktestInputError,
  type InstantRunParams,
  type InstantRunResult,
  runInstantBacktest,
  runSignalBacktest,
  type SignalRunOptions,
  signalsFor,
} from "../instant-backtest-engine.ts";
import {
  auditNonEmptyTradeConcentration,
  type ConcentrationTradeInput,
} from "./quant-concentration.ts";
import type {
  StrategyDefinition,
  StrategyServerSupport,
} from "../strategy-dsl.ts";
import {
  assertServerRunnable,
  compileStrategy,
  type SectorQuadrantSeries,
  type StrategySeriesInput,
} from "../strategy-dsl-compile.ts";

const MIN_EVAL_BARS = 4;
const CATASTROPHIC_2X_RETURN = -0.25;
const CATASTROPHIC_2X_DRAWDOWN = -0.5;
const DELAY_SHARPE_DECAY_RETENTION = 0.5;

type StressAuditConfigInput = Readonly<{
  /** Minimum baseline closed trades in the evaluated window (default: 5). */
  minTrades?: number;
  /** Optional evaluation window start bar index (e.g. out-of-sample split; default: 0). */
  startIndex?: number;
}>;

export type StressAuditInput = StressAuditConfigInput &
  Readonly<{
    bars: BarColumns;
    signals: Int8Array;
    options: SignalRunOptions;
  }>;

export type InstantRuleStressAuditInput = StressAuditConfigInput &
  Readonly<{
    bars: BarColumns;
    params: InstantRunParams;
  }>;

export type StrategyStressAuditInput = StressAuditConfigInput &
  Readonly<{
    bars: BarColumns;
    costBps: number;
    costs?: NonNullable<SignalRunOptions["costs"]>;
    definition: StrategyDefinition;
    maxHoldBars?: number;
    sectorQuadrants?: SectorQuadrantSeries;
    seriesInput?: StrategySeriesInput;
    support?: StrategyServerSupport;
    timeframe?: string;
  }>;

const resolveMinTrades = (value: number | undefined): number => {
  const resolved = value ?? STRESS_AUDIT_DEFAULT_MIN_TRADES;
  if (!(Number.isInteger(resolved) && resolved >= 1 && resolved <= 1000)) {
    throw new InstantBacktestInputError(
      "minTrades must be a whole number from 1 to 1000"
    );
  }
  return resolved;
};

const resolveStartIndex = (
  value: number | undefined,
  barCount: number
): number => {
  const resolved = value ?? 0;
  if (!(Number.isInteger(resolved) && resolved >= 0 && resolved < barCount)) {
    throw new InstantBacktestInputError(
      `startIndex must be a whole number from 0 to ${barCount - 1}`
    );
  }
  return resolved;
};

const assertBaselineCostCeiling = (costBps: number): void => {
  if (
    !(
      Number.isFinite(costBps) &&
      costBps >= 0 &&
      costBps <= STRESS_AUDIT_MAX_COST_BPS
    )
  ) {
    throw new InstantBacktestInputError(
      `costBps must be from 0 to ${STRESS_AUDIT_MAX_COST_BPS} so 2.0x cost stress stays within the 500 bps engine ceiling`
    );
  }
};

const sliceBars = (bars: BarColumns, startIndex: number): BarColumns =>
  startIndex === 0
    ? bars
    : {
        c: bars.c.subarray(startIndex),
        h: bars.h.subarray(startIndex),
        l: bars.l.subarray(startIndex),
        o: bars.o.subarray(startIndex),
        t: bars.t.subarray(startIndex),
      };

const sliceOptions = (
  options: SignalRunOptions,
  startIndex: number
): SignalRunOptions => {
  if (startIndex === 0) return options;
  const trail = options.management?.trail;
  return {
    ...options,
    ...(options.exits === undefined
      ? {}
      : { exits: options.exits.subarray(startIndex) }),
    ...(options.stopDistance === undefined
      ? {}
      : { stopDistance: options.stopDistance.subarray(startIndex) }),
    ...(options.targetDistance === undefined
      ? {}
      : { targetDistance: options.targetDistance.subarray(startIndex) }),
    ...(options.closeAt === undefined
      ? {}
      : { closeAt: options.closeAt.subarray(startIndex) }),
    ...(options.leverage === undefined
      ? {}
      : { leverage: options.leverage.subarray(startIndex) }),
    ...(options.management === undefined
      ? {}
      : {
          management: {
            ...(options.management.breakevenR === undefined
              ? {}
              : { breakevenR: options.management.breakevenR }),
            ...(trail === undefined
              ? {}
              : {
                  trail: {
                    ...trail,
                    atr: trail.atr.subarray(startIndex),
                  },
                }),
          },
        }),
  };
};

const scaleOptionsForCost = (
  options: SignalRunOptions,
  multiplier: number
): SignalRunOptions => ({
  ...options,
  costBps: options.costBps * multiplier,
  ...(options.costs === undefined
    ? {}
    : {
        costs: {
          capital: options.costs.capital,
          profile: scaleCostProfile(options.costs.profile, multiplier),
        },
      }),
});

const isZeroCostBaseline = (options: SignalRunOptions): boolean =>
  options.costBps === 0 &&
  (options.costs === undefined || isZeroCostProfile(options.costs.profile));

const computeCalmar = (
  cagr: number | null,
  maxDrawdown: number
): number | null =>
  cagr === null || maxDrawdown >= 0 ? null : cagr / Math.abs(maxDrawdown);

const extractScenarioMetrics = (
  run: InstantRunResult
): StressScenarioMetrics => {
  const { stats, trades } = run;
  let netPnl = 0;
  let totalCostDrag = 0;
  let hasCostBreakdown = false;
  for (const trade of trades) {
    netPnl += trade.pnl;
    if (trade.costs !== undefined) {
      hasCostBreakdown = true;
      totalCostDrag += trade.costs.total;
    }
  }
  return {
    bars: stats.bars,
    cagr: stats.cagr,
    calmar: computeCalmar(stats.cagr, stats.maxDrawdown),
    expectancy: trades.length === 0 ? null : netPnl / trades.length,
    exposure: stats.exposure,
    maxDrawdown: stats.maxDrawdown,
    netPnl,
    profitFactor: stats.profitFactor,
    sharpe: stats.sharpe,
    sortino: stats.sortino,
    totalCostDrag: hasCostBreakdown ? totalCostDrag : null,
    totalReturn: stats.totalReturn,
    trades: stats.trades,
    winRate: stats.winRate,
  };
};

const retentionOf = (
  stressed: number | null,
  baseline: number | null
): number | null =>
  stressed !== null && baseline !== null && baseline > 0
    ? stressed / baseline
    : null;

const buildScenarioResult = (
  label: string,
  costMultiplier: number,
  costBps: number,
  entryDelayBars: number,
  baseline: StressScenarioMetrics,
  metrics: StressScenarioMetrics,
  passed: boolean
): StressScenarioResult => ({
  costBps,
  costMultiplier,
  deltaVsBaseline: {
    maxDrawdown: metrics.maxDrawdown - baseline.maxDrawdown,
    sharpe:
      metrics.sharpe !== null && baseline.sharpe !== null
        ? metrics.sharpe - baseline.sharpe
        : null,
    totalReturn: metrics.totalReturn - baseline.totalReturn,
    trades: metrics.trades - baseline.trades,
  },
  entryDelayBars,
  label,
  metrics,
  passed,
  retentionVsBaseline: {
    sharpe: retentionOf(metrics.sharpe, baseline.sharpe),
    totalReturn: retentionOf(metrics.totalReturn, baseline.totalReturn),
  },
});

const insufficientResult = (
  reason: StressAuditInsufficientReason,
  evalBars: number,
  observedTrades: number,
  summary: string
): StressAuditInsufficientResult => ({
  evalBars,
  observedTrades,
  passed: false,
  reason,
  researchOnly: true,
  status: "insufficient",
  summary,
  version: STRESS_AUDIT_VERSION,
});

const collectHardFails = (
  baseline: StressScenarioMetrics,
  cost1_5x: StressScenarioResult,
  concentrationHardFail: boolean,
  concentrationStatus: "pass" | "caution" | "fail" | "unprofitable",
  zeroCostBaseline: boolean
): StressAuditHardFailCode[] => {
  const hardFails: StressAuditHardFailCode[] = [];
  if (zeroCostBaseline) hardFails.push("zero_cost_baseline");
  if (baseline.totalReturn <= 0) hardFails.push("baseline_unprofitable");
  if (!(cost1_5x.passed || zeroCostBaseline)) {
    hardFails.push("cost_1_5x_non_positive");
  }
  if (concentrationHardFail && concentrationStatus === "fail") {
    hardFails.push("top5_concentration_gte_100pct");
  }
  return hardFails;
};

const collectWarnings = (
  cost2_0x: StressScenarioResult,
  delay1Bar: StressScenarioResult,
  concentrationStatus: "pass" | "caution" | "fail" | "unprofitable",
  directionalAsymmetric: boolean,
  zeroCostBaseline: boolean
): StressAuditWarningCode[] => {
  const warnings: StressAuditWarningCode[] = [];
  if (!(cost2_0x.passed || zeroCostBaseline)) {
    warnings.push("cost_2_0x_non_positive");
  }
  if (
    cost2_0x.metrics.totalReturn <= CATASTROPHIC_2X_RETURN ||
    cost2_0x.metrics.maxDrawdown <= CATASTROPHIC_2X_DRAWDOWN
  ) {
    warnings.push("cost_2_0x_catastrophic");
  }
  if (!delay1Bar.passed) {
    warnings.push("delay_1bar_non_positive");
  } else if (
    delay1Bar.retentionVsBaseline.sharpe !== null &&
    delay1Bar.retentionVsBaseline.sharpe < DELAY_SHARPE_DECAY_RETENTION
  ) {
    warnings.push("delay_1bar_sharpe_decay");
  }
  if (concentrationStatus === "caution") {
    warnings.push("top5_concentration_caution");
  }
  if (directionalAsymmetric) {
    warnings.push("directional_asymmetry");
  }
  return warnings;
};

export const evaluateStressScorecard = (
  baseline: StressScenarioMetrics,
  cost1_5x: StressScenarioResult,
  cost2_0x: StressScenarioResult,
  delay1Bar: StressScenarioResult,
  concentrationHardFail: boolean,
  concentrationPassesStrict: boolean,
  concentrationStatus: "pass" | "caution" | "fail" | "unprofitable",
  directionalAsymmetric: boolean,
  zeroCostBaseline: boolean
): StressAuditScorecard => {
  const hardFails = collectHardFails(
    baseline,
    cost1_5x,
    concentrationHardFail,
    concentrationStatus,
    zeroCostBaseline
  );
  const warnings = collectWarnings(
    cost2_0x,
    delay1Bar,
    concentrationStatus,
    directionalAsymmetric,
    zeroCostBaseline
  );

  // Kwaant RE Spec §2.5 formulas:
  // Cost & Delay Resilience = 50 * I(Net_1.5x > 0) + 25 * I(Net_2.0x > 0) + 25 * I(Net_delay1 > 0)
  const costDelayScore =
    (cost1_5x.passed ? 50 : 0) +
    (cost2_0x.passed ? 25 : 0) +
    (delay1Bar.passed ? 25 : 0);

  // Drawdown & Concentration Quality = 50 * clip(Calmar / 2.0, 0, 1) + 50 * I(top5_share < 0.50)
  let calmarPart = 0;
  if (baseline.calmar !== null && baseline.calmar > 0) {
    calmarPart = 50 * Math.min(1, Math.max(0, baseline.calmar / 2));
  } else if (
    baseline.calmar === null &&
    baseline.cagr !== null &&
    baseline.cagr > 0 &&
    baseline.maxDrawdown === 0
  ) {
    calmarPart = 50;
  }
  const concentrationPart = concentrationPassesStrict ? 50 : 0;
  const drawdownConcentrationScore =
    Math.round((calmarPart + concentrationPart) * 100) / 100;

  return {
    checks: {
      cost1_5x: cost1_5x.passed,
      cost2_0x: cost2_0x.passed,
      delay1Bar: delay1Bar.passed,
      directionalSymmetry: !directionalAsymmetric,
      top5Concentration: concentrationPassesStrict,
    },
    costDelayScore,
    drawdownConcentrationScore,
    hardFails,
    passed: hardFails.length === 0,
    warnings,
  };
};

const pctText = (value: number): string => `${(value * 100).toFixed(2)}%`;

const buildAuditSummary = (
  scorecard: StressAuditScorecard,
  baseline: StressScenarioMetrics,
  cost1_5x: StressScenarioResult,
  cost2_0x: StressScenarioResult,
  delay1Bar: StressScenarioResult,
  top5Share: number | null
): string => {
  const verdict = scorecard.passed
    ? "PASS"
    : `FAIL (${scorecard.hardFails.join(", ")})`;
  const shareText =
    top5Share === null ? "unprofitable (net <= 0)" : pctText(top5Share);
  return `${verdict}: base ${pctText(baseline.totalReturn)}, 1.5x cost ${pctText(cost1_5x.metrics.totalReturn)}, 2.0x cost ${pctText(cost2_0x.metrics.totalReturn)}, +1-bar delay ${pctText(delay1Bar.metrics.totalReturn)}, top-5 share ${shareText}. Cost/Delay score ${scorecard.costDelayScore}/100.`;
};

/**
 * Runs the automated Kwaant stress & concentration audit (baseline 1.0x, 1.5x cost stress,
 * 2.0x cost stress, 1-bar entry execution delay, and top-5 / top-5% concentration & directional
 * symmetry audit) over precompiled signals.
 */
export const runStressAudit = (input: StressAuditInput): StressAuditResult => {
  const minTrades = resolveMinTrades(input.minTrades);
  assertBaselineCostCeiling(input.options.costBps);
  const fullSize = input.bars.c.length;
  const startIndex = resolveStartIndex(input.startIndex, fullSize);
  const evalBars = sliceBars(input.bars, startIndex);
  const evalSignals =
    startIndex === 0 ? input.signals : input.signals.subarray(startIndex);
  const evalOptions = sliceOptions(input.options, startIndex);

  if (evalBars.c.length < MIN_EVAL_BARS) {
    // Validate full inputs via runSignalBacktest semantics before returning insufficient.
    runSignalBacktest(input.bars, input.signals, input.options);
    return insufficientResult(
      "tooFewBars",
      evalBars.c.length,
      0,
      `Evaluation window has ${evalBars.c.length} bars; at least ${MIN_EVAL_BARS} bars are required.`
    );
  }

  const baseOptions: SignalRunOptions = {
    ...evalOptions,
    entryDelayBars: 0,
  };
  const baselineRun = runSignalBacktest(evalBars, evalSignals, baseOptions);
  if (baselineRun.trades.length < minTrades) {
    return insufficientResult(
      "tooFewTrades",
      evalBars.c.length,
      baselineRun.trades.length,
      `Baseline generated ${baselineRun.trades.length} closed trades; at least ${minTrades} trades are required for stress and concentration audit.`
    );
  }

  const baselineMetrics = extractScenarioMetrics(baselineRun);
  const zeroCost =
    isZeroCostBaseline(baseOptions) ||
    (baseOptions.costBps === 0 &&
      baselineMetrics.totalCostDrag !== null &&
      baselineMetrics.totalCostDrag <= 0);

  const [mult1_5, mult2_0] = STRESS_AUDIT_COST_MULTIPLIERS;
  const run1_5x = runSignalBacktest(
    evalBars,
    evalSignals,
    scaleOptionsForCost(baseOptions, mult1_5)
  );
  const metrics1_5x = extractScenarioMetrics(run1_5x);
  const cost1_5x = buildScenarioResult(
    "1.5x transaction costs",
    mult1_5,
    baseOptions.costBps * mult1_5,
    0,
    baselineMetrics,
    metrics1_5x,
    !zeroCost && metrics1_5x.trades > 0 && metrics1_5x.totalReturn > 0
  );

  const run2_0x = runSignalBacktest(
    evalBars,
    evalSignals,
    scaleOptionsForCost(baseOptions, mult2_0)
  );
  const metrics2_0x = extractScenarioMetrics(run2_0x);
  const cost2_0x = buildScenarioResult(
    "2.0x transaction costs",
    mult2_0,
    baseOptions.costBps * mult2_0,
    0,
    baselineMetrics,
    metrics2_0x,
    !zeroCost && metrics2_0x.trades > 0 && metrics2_0x.totalReturn > 0
  );

  const runDelay = runSignalBacktest(evalBars, evalSignals, {
    ...baseOptions,
    entryDelayBars: STRESS_AUDIT_ENTRY_DELAY_BARS,
  });
  const metricsDelay = extractScenarioMetrics(runDelay);
  const delay1Bar = buildScenarioResult(
    "1-bar execution delay",
    1,
    baseOptions.costBps,
    STRESS_AUDIT_ENTRY_DELAY_BARS,
    baselineMetrics,
    metricsDelay,
    metricsDelay.trades > 0 && metricsDelay.totalReturn > 0
  );

  const side = baseOptions.side ?? "long";
  const [firstTrade, ...restTrades] = baselineRun.trades;
  const toConcentrationTrade = (
    trade: InstantRunResult["trades"][number]
  ): ConcentrationTradeInput => ({
    entryT: evalBars.t[trade.entryIndex] as number,
    exitT: evalBars.t[trade.exitIndex] as number,
    pnl: trade.pnl,
    side,
  });
  const concentration = auditNonEmptyTradeConcentration([
    toConcentrationTrade(firstTrade as InstantRunResult["trades"][number]),
    ...restTrades.map(toConcentrationTrade),
  ]);

  const scorecard = evaluateStressScorecard(
    baselineMetrics,
    cost1_5x,
    cost2_0x,
    delay1Bar,
    concentration.hardFail,
    concentration.passesStrictThreshold,
    concentration.status,
    concentration.directional.asymmetric,
    zeroCost
  );

  return {
    baseline: baselineMetrics,
    concentration,
    cost1_5x,
    cost2_0x,
    delay1Bar,
    evalBars: evalBars.c.length,
    passed: scorecard.passed,
    researchOnly: true,
    scorecard,
    status: "ready",
    summary: buildAuditSummary(
      scorecard,
      baselineMetrics,
      cost1_5x,
      cost2_0x,
      delay1Bar,
      concentration.top5.shareOfNetProfit
    ),
    version: STRESS_AUDIT_VERSION,
    zeroCostBaseline: zeroCost,
  };
};

/**
 * Compiles an instant rule (SMA crossover, breakout, or RSI reversion) on full bars to preserve
 * indicator warmup and runs the automated 1.5x/2.0x cost stress, 1-bar delay, and top-5 trade
 * concentration audit starting flat from `startIndex`.
 */
export const runInstantRuleStressAudit = (
  input: InstantRuleStressAuditInput
): StressAuditResult => {
  assertBaselineCostCeiling(input.params.costBps);
  // Validate bars and rule parameters upfront via runInstantBacktest semantics.
  runInstantBacktest(input.bars, input.params);
  const signals = signalsFor(
    input.bars,
    input.params.rule,
    input.bars.c.length
  );
  const options: SignalRunOptions = {
    costBps: input.params.costBps,
    stopLossPct: input.params.stopLossPct,
    takeProfitPct: input.params.takeProfitPct,
    ...(input.params.costs === undefined ? {} : { costs: input.params.costs }),
  };
  return runStressAudit({
    bars: input.bars,
    options,
    signals,
    ...(input.minTrades === undefined ? {} : { minTrades: input.minTrades }),
    ...(input.startIndex === undefined ? {} : { startIndex: input.startIndex }),
  });
};

/**
 * Compiles a StrategyDefinition on full bars to preserve indicator warmup and runs the automated
 * 1.5x/2.0x cost stress, 1-bar delay, and top-5 trade concentration audit starting flat from
 * `startIndex`.
 */
export const runStrategyStressAudit = (
  input: StrategyStressAuditInput
): StressAuditResult => {
  assertBaselineCostCeiling(input.costBps);
  const support: StrategyServerSupport = {
    ...(input.support?.intradayIndicators === undefined
      ? {}
      : { intradayIndicators: input.support.intradayIndicators }),
    ...(input.support?.series === undefined
      ? {}
      : { series: input.support.series }),
  };
  assertServerRunnable(input.definition, input.timeframe, support);
  const seriesInput = support.series === true ? input.seriesInput : undefined;
  const compiled = compileStrategy(
    input.bars,
    input.definition,
    input.sectorQuadrants,
    seriesInput
  );
  const riskSizing =
    input.definition.sizing.mode === "riskPct"
      ? input.definition.sizing
      : undefined;
  const options: SignalRunOptions = {
    costBps: input.costBps,
    exits: compiled.exits,
    stopLossPct:
      input.definition.stopLoss.kind === "pct"
        ? input.definition.stopLoss.pct
        : 0,
    takeProfitPct:
      input.definition.takeProfit.kind === "pct"
        ? input.definition.takeProfit.pct
        : 0,
    ...(compiled.closeAt === undefined ? {} : { closeAt: compiled.closeAt }),
    ...(input.costs === undefined ? {} : { costs: input.costs }),
    ...(compiled.leverage === undefined ? {} : { leverage: compiled.leverage }),
    ...(compiled.management === undefined
      ? {}
      : { management: compiled.management }),
    ...(input.maxHoldBars === undefined
      ? {}
      : { maxHoldBars: input.maxHoldBars }),
    ...(riskSizing === undefined ? {} : { riskPct: riskSizing.riskPct }),
    ...(riskSizing?.maxLeverage === undefined
      ? {}
      : { maxLeverage: riskSizing.maxLeverage }),
    ...(input.definition.side === undefined
      ? {}
      : { side: input.definition.side }),
    ...(compiled.stopDistance === undefined
      ? {}
      : { stopDistance: compiled.stopDistance }),
    ...(compiled.targetDistance === undefined
      ? {}
      : { targetDistance: compiled.targetDistance }),
  };
  return runStressAudit({
    bars: input.bars,
    options,
    signals: compiled.signals,
    ...(input.minTrades === undefined ? {} : { minTrades: input.minTrades }),
    ...(input.startIndex === undefined ? {} : { startIndex: input.startIndex }),
  });
};
