// Monkey-Test entry randomizer for Vertex strategy validation.
// Tests H0: random entries on the same bar series — with identical exit/stop/target/sizing/cost
// mechanics ("sameExits") or identical trade count, holding-duration distribution, side, costs and
// volTarget leverage ("matchedHold", 1x all-in when stop-dependent riskPct is used) — match or beat
// the strategy's observed performance.
// Deterministic (seeded FNV-1a + mulberry32) and research-only; never creates or authorizes orders.

import { createRandom, seedFrom } from "../backtest-analytics.ts";
import {
  MONKEY_TEST_DEFAULT_DRAWS,
  MONKEY_TEST_DEFAULT_MIN_TRADES,
  MONKEY_TEST_DEFAULT_PASS_PERCENTILE,
  MONKEY_TEST_HISTOGRAM_BINS,
  MONKEY_TEST_MAX_DRAWS,
  MONKEY_TEST_MAX_STEPS,
  MONKEY_TEST_MIN_DRAWS,
  MONKEY_TEST_VERSION,
  type MonkeyTestHistogramBin,
  type MonkeyTestInsufficientReason,
  type MonkeyTestInsufficientResult,
  type MonkeyTestMetric,
  type MonkeyTestMetricComparison,
  type MonkeyTestMode,
  type MonkeyTestNullDistribution,
  type MonkeyTestReadyResult,
  type MonkeyTestResult,
} from "../contracts/monkey-test.ts";
import {
  type BarColumns,
  barsInPositionOf,
  InstantBacktestInputError,
  type InstantRunParams,
  type InstantRunResult,
  runInstantBacktest,
  runSignalBacktest,
  type SignalRunOptions,
  signalsFor,
  summarize,
} from "../instant-backtest-engine.ts";
import {
  at,
  hasSpread,
  mean,
  quantile,
  sorted,
  stdev,
} from "./quant-arrays.ts";
import type { StrategyDefinition } from "../strategy-dsl.ts";
import {
  assertServerRunnable,
  compileStrategy,
  type SectorQuadrantSeries,
  type StrategySeriesInput,
} from "../strategy-dsl-compile.ts";

const MIN_EVAL_BARS = 4;

type MonkeyTestConfigInput = Readonly<{
  /** "sameExits" keeps the strategy's exit/stop/target rules; "matchedHold" preserves trade count and hold spans. */
  mode?: MonkeyTestMode;
  /** Primary metric evaluated against the random-entry null distribution (default: "sharpe"). */
  metric?: MonkeyTestMetric;
  /** Requested random-entry draws (default: 1,000). */
  draws?: number;
  /** Percentile required to pass (default: 0.95, i.e. beats >= 95% / 950 of 1,000 random-entry draws). */
  passPercentile?: number;
  /** Minimum observed closed trades in the evaluated window (default: 10). */
  minTrades?: number;
  /** Optional evaluation window start bar index (e.g. out-of-sample split index; default: 0). */
  startIndex?: number;
  /** Optional compute budget ceiling in draws * evalBars (default: 5,000,000). */
  maxSteps?: number;
  /** Deterministic seed string (default derived from mode, metric, bar count and timestamps). */
  seed?: string;
}>;

export type MonkeyTestInput = MonkeyTestConfigInput &
  Readonly<{
    bars: BarColumns;
    observed: InstantRunResult;
    options: SignalRunOptions;
    /** Optional 0/1 mask restricting which bars may receive random entries (same length as `bars`). */
    eligibleMask?: Uint8Array;
  }>;

export type InstantRuleMonkeyTestInput = MonkeyTestConfigInput &
  Readonly<{
    bars: BarColumns;
    params: InstantRunParams;
  }>;

export type StrategyMonkeyTestInput = MonkeyTestConfigInput &
  Readonly<{
    bars: BarColumns;
    definition: StrategyDefinition;
    costBps: number;
    costs?: NonNullable<SignalRunOptions["costs"]>;
    sectorQuadrants?: SectorQuadrantSeries;
    timeframe?: string;
    support?: Readonly<{
      series?: boolean;
      intradayIndicators?: boolean;
    }>;
    seriesInput?: StrategySeriesInput;
    maxHoldBars?: number;
  }>;

type ResolvedConfig = Readonly<{
  draws: number;
  maxSteps: number;
  metric: MonkeyTestMetric;
  minTrades: number;
  mode: MonkeyTestMode;
  passPercentile: number;
  seed: string;
  startIndex: number;
}>;

type PreparedPlan = Readonly<{
  cappedByBudget: boolean;
  config: ResolvedConfig;
  durations: Int32Array;
  effectiveDraws: number;
  eligible: Int32Array;
  eligibleBarsCount: number;
  evalBars: BarColumns;
  evalOptions: SignalRunOptions;
  evalSize: number;
  matchedSlack: number;
  matchedStartFill: number;
  observedBarsInPosition: number;
  observedEval: InstantRunResult;
  observedTrades: number;
  observedValue: number;
}>;

type DrawSamples = Readonly<{
  expectancy: number[];
  maxDrawdown: number[];
  primary: number[];
  primaryPosInfinity: number;
  profitFactor: number[];
  profitFactorPosInfinity: number;
  sharpe: number[];
  totalRandomTrades: number;
  totalReturn: number[];
  winRate: number[];
}>;

type ClassifiedMetric =
  | Readonly<{ kind: "finite"; value: number }>
  | Readonly<{ kind: "posInfinity" }>
  | Readonly<{ kind: "undefined" }>;

/** Omits keys whose value is `undefined`, keeping exactOptionalPropertyTypes strict. */
const omitUndefined = <T extends Record<string, unknown>>(
  source: T
): { [K in keyof T]?: Exclude<T[K], undefined> } => {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined) result[key] = value;
  }
  return result as { [K in keyof T]?: Exclude<T[K], undefined> };
};

/**
 * Floyd's algorithm: uniformly samples `k` distinct integers from `[0, n)` without replacement
 * in O(k) time and writes them into `out[0..k-1]`.
 */
export const sampleDistinctIndexes = (
  n: number,
  k: number,
  random: () => number,
  out: Int32Array
): void => {
  const chosen = new Set<number>();
  let write = 0;
  for (let upper = n - k; upper < n; upper += 1) {
    const pick = Math.floor(random() * (upper + 1));
    const value = chosen.has(pick) ? upper : pick;
    chosen.add(value);
    out[write] = value;
    write += 1;
  }
};

/**
 * Exact stars-and-bars sampler: uniformly partitions `slack` non-negative integer bars across
 * `trades + 1` gaps (`gaps[0..trades]`) using `cuts` as a scratch buffer of length `trades`.
 */
export const sampleStarsAndBars = (
  slack: number,
  trades: number,
  random: () => number,
  cuts: Int32Array,
  gaps: Int32Array
): void => {
  if (slack === 0) {
    gaps.fill(0);
    return;
  }
  sampleDistinctIndexes(slack + trades, trades, random, cuts);
  cuts.sort();
  gaps[0] = cuts[0] as number;
  for (let index = 1; index < trades; index += 1) {
    gaps[index] = (cuts[index] as number) - (cuts[index - 1] as number) - 1;
  }
  gaps[trades] = slack + trades - 1 - (cuts[trades - 1] as number);
};

/** Mean net return per closed trade, or null when no trade closed. */
const expectancyOf = (run: InstantRunResult): number | null => {
  if (run.trades.length === 0) return null;
  let total = 0;
  for (const trade of run.trades) total += trade.netReturn;
  return total / run.trades.length;
};

/** True when a run with `profitFactor === null` (zero gross loss) has at least one winning trade (+Infinity). */
const isInfiniteProfitFactor = (run: InstantRunResult): boolean =>
  run.trades.some((trade) => trade.pnl > 0);

/** Extracts one scalar validation metric from a backtest result, or null when undefined. */
export const extractMonkeyMetric = (
  run: InstantRunResult,
  metric: MonkeyTestMetric
): number | null => {
  switch (metric) {
    case "sharpe":
      return run.stats.sharpe;
    case "totalReturn":
      return run.stats.totalReturn;
    case "profitFactor":
      return run.stats.profitFactor;
    case "expectancy":
      return expectancyOf(run);
    case "calmar": {
      const { cagr, maxDrawdown } = run.stats;
      if (cagr === null || !(maxDrawdown < 0)) return null;
      const value = cagr / Math.abs(maxDrawdown);
      return Number.isFinite(value) ? value : null;
    }
  }
};

/**
 * Classifies a random-draw metric into finite, +Infinity right-tail (e.g. zero-loss profitFactor
 * or zero-drawdown positive-CAGR calmar), or undefined so right-tail draws are never censored.
 */
const classifyDrawMetric = (
  run: InstantRunResult,
  metric: MonkeyTestMetric
): ClassifiedMetric => {
  const value = extractMonkeyMetric(run, metric);
  if (value !== null && Number.isFinite(value)) {
    return { kind: "finite", value };
  }
  if (metric === "profitFactor" && isInfiniteProfitFactor(run)) {
    return { kind: "posInfinity" };
  }
  if (
    metric === "calmar" &&
    run.stats.cagr !== null &&
    run.stats.cagr > 0 &&
    run.stats.maxDrawdown === 0
  ) {
    return { kind: "posInfinity" };
  }
  return { kind: "undefined" };
};

const defaultSeedFor = (
  bars: BarColumns,
  mode: MonkeyTestMode,
  metric: MonkeyTestMetric,
  startIndex: number
): string =>
  `monkey:${mode}:${metric}:${bars.c.length}:${startIndex}:${bars.t[startIndex]}:${bars.t[bars.c.length - 1]}`;

/** Validates `startIndex` is an integer within `[0, size)`. */
const resolveStartIndex = (
  startIndex: number | undefined,
  size: number
): number => {
  const resolved = startIndex ?? 0;
  if (!Number.isInteger(resolved) || resolved < 0 || resolved >= size) {
    throw new InstantBacktestInputError(
      "startIndex must be an integer within the bar range"
    );
  }
  return resolved;
};

const resolveConfigFields = (
  input: MonkeyTestConfigInput,
  bars: BarColumns,
  size: number
): ResolvedConfig => {
  const draws = input.draws ?? MONKEY_TEST_DEFAULT_DRAWS;
  if (
    !Number.isInteger(draws) ||
    draws < MONKEY_TEST_MIN_DRAWS ||
    draws > MONKEY_TEST_MAX_DRAWS
  ) {
    throw new InstantBacktestInputError(
      `draws must be an integer from ${MONKEY_TEST_MIN_DRAWS} to ${MONKEY_TEST_MAX_DRAWS}`
    );
  }
  const passPercentile =
    input.passPercentile ?? MONKEY_TEST_DEFAULT_PASS_PERCENTILE;
  if (
    !Number.isFinite(passPercentile) ||
    passPercentile <= 0 ||
    passPercentile >= 1
  ) {
    throw new InstantBacktestInputError(
      "passPercentile must be strictly between 0 and 1"
    );
  }
  const minTrades = input.minTrades ?? MONKEY_TEST_DEFAULT_MIN_TRADES;
  if (!Number.isInteger(minTrades) || minTrades < 1) {
    throw new InstantBacktestInputError("minTrades must be a positive integer");
  }
  const startIndex = resolveStartIndex(input.startIndex, size);
  const maxSteps = input.maxSteps ?? MONKEY_TEST_MAX_STEPS;
  if (!Number.isInteger(maxSteps) || maxSteps < 1) {
    throw new InstantBacktestInputError("maxSteps must be a positive integer");
  }
  const mode = input.mode ?? "sameExits";
  const metric = input.metric ?? "sharpe";
  const seed = input.seed ?? defaultSeedFor(bars, mode, metric, startIndex);
  return {
    draws,
    maxSteps,
    metric,
    minTrades,
    mode,
    passPercentile,
    seed,
    startIndex,
  };
};

const assertConfig = (input: MonkeyTestInput, size: number): ResolvedConfig => {
  if (input.observed.equity.length !== size) {
    throw new InstantBacktestInputError(
      "observed equity must match the bar count"
    );
  }
  if (input.eligibleMask !== undefined && input.eligibleMask.length !== size) {
    throw new InstantBacktestInputError(
      "eligibleMask must match the bar count"
    );
  }
  return resolveConfigFields(input, input.bars, size);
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
  const { management } = options;
  const slicedManagement =
    management === undefined
      ? undefined
      : omitUndefined({
          breakevenR: management.breakevenR,
          trail:
            management.trail === undefined
              ? undefined
              : {
                  ...management.trail,
                  atr: management.trail.atr.subarray(startIndex),
                },
        });
  return {
    ...options,
    ...omitUndefined({
      closeAt: options.closeAt?.subarray(startIndex),
      exits: options.exits?.subarray(startIndex),
      leverage: options.leverage?.subarray(startIndex),
      management: slicedManagement,
      stopDistance: options.stopDistance?.subarray(startIndex),
      targetDistance: options.targetDistance?.subarray(startIndex),
    }),
  };
};

const hasAnyFlagInRange = (
  mask: Uint8Array | undefined,
  start: number,
  end: number
): boolean => {
  if (mask === undefined) return false;
  for (let index = start; index < end; index += 1) {
    if (mask[index] === 1) return true;
  }
  return false;
};

/**
 * True when `options` can close a position opened at an arbitrary bar (without needing signal -1).
 * Earliest fill is bar 1 and exit signals only arm for `index < size - 1`, so `exits[0]`,
 * `exits[size - 1]`, and `closeAt[0]` can never close a position.
 */
const hasExitMechanism = (options: SignalRunOptions, size: number): boolean =>
  options.stopLossPct > 0 ||
  options.takeProfitPct > 0 ||
  options.stopDistance !== undefined ||
  options.targetDistance !== undefined ||
  options.maxHoldBars !== undefined ||
  hasAnyFlagInRange(options.exits, 1, size - 1) ||
  hasAnyFlagInRange(options.closeAt, 1, size);

/** Collects bar indexes in `[0, size - 1)` where a random entry signal can legally execute. */
const collectEligibleBars = (
  size: number,
  options: SignalRunOptions,
  eligibleMask: Uint8Array | undefined
): Int32Array => {
  const indexes: number[] = [];
  for (let index = 0; index < size - 1; index += 1) {
    if (eligibleMask !== undefined && eligibleMask[index] !== 1) continue;
    if (options.closeAt?.[index] === 1 || options.exits?.[index] === 1) {
      continue;
    }
    const invalidSeries =
      (options.stopDistance !== undefined &&
        !((options.stopDistance[index] as number) > 0)) ||
      (options.targetDistance !== undefined &&
        !((options.targetDistance[index] as number) > 0)) ||
      (options.leverage !== undefined &&
        !((options.leverage[index] as number) > 0));
    if (invalidSeries) continue;
    indexes.push(index);
  }
  return Int32Array.from(indexes);
};

/**
 * Earliest fill bar in `[1, size)` from which every subsequent signal bar has a positive leverage
 * value (or `1` when no leverage series is configured). Returns `size` when none exists.
 */
const matchedHoldStartFill = (
  leverage: Float64Array | undefined,
  size: number
): number => {
  if (leverage === undefined) return 1;
  let lastInvalid = -1;
  for (let index = 0; index < size - 1; index += 1) {
    if (!((leverage[index] as number) > 0)) lastInvalid = index;
  }
  return Math.min(size, lastInvalid + 2);
};

/** Mid-rank percentile in [0, 1] counting ties as half and +Infinity draws as strictly above finite observed. */
const midRankPercentile = (
  observed: number,
  samples: readonly number[],
  posInfinityCount = 0
): number => {
  let below = 0;
  let equal = 0;
  for (const value of samples) {
    if (value < observed) below += 1;
    else if (value === observed) equal += 1;
  }
  return (below + 0.5 * equal) / (samples.length + posInfinityCount);
};

/** Exact finite-sample one-sided Monte Carlo p-value: (1 + #{null >= observed}) / (B + 1). */
const monteCarloPValue = (
  observed: number,
  samples: readonly number[],
  posInfinityCount = 0
): number => {
  let atOrAbove = posInfinityCount;
  for (const value of samples) {
    if (value >= observed) atOrAbove += 1;
  }
  return (1 + atOrAbove) / (samples.length + posInfinityCount + 1);
};

const summarizeNullDistribution = (
  ordered: readonly number[]
): MonkeyTestNullDistribution => ({
  max: at(ordered, ordered.length - 1),
  mean: mean(ordered),
  min: at(ordered, 0),
  p5: quantile(ordered, 0.05),
  p25: quantile(ordered, 0.25),
  p50: quantile(ordered, 0.5),
  p75: quantile(ordered, 0.75),
  p90: quantile(ordered, 0.9),
  p95: quantile(ordered, 0.95),
  p99: quantile(ordered, 0.99),
  stdev: stdev(ordered),
});

const buildHistogram = (
  ordered: readonly number[],
  maxBins: number
): MonkeyTestHistogramBin[] => {
  const low = at(ordered, 0);
  const high = at(ordered, ordered.length - 1);
  if (high <= low) {
    return [{ count: ordered.length, from: low, to: high }];
  }
  const binCount = Math.min(maxBins, ordered.length);
  const width = (high - low) / binCount;
  const counts = new Int32Array(binCount);
  for (const value of ordered) {
    const raw = Math.floor((value - low) / width);
    const bucket = raw >= binCount ? binCount - 1 : raw;
    counts[bucket] = (counts[bucket] as number) + 1;
  }
  const bins: MonkeyTestHistogramBin[] = [];
  for (let index = 0; index < binCount; index += 1) {
    bins.push({
      count: counts[index] as number,
      from: low + index * width,
      to: index === binCount - 1 ? high : low + (index + 1) * width,
    });
  }
  return bins;
};

const compareMetric = (
  observed: number | null,
  samples: readonly number[],
  posInfinityCount = 0
): MonkeyTestMetricComparison => {
  const validDraws = samples.length + posInfinityCount;
  const percentile =
    observed === null || validDraws === 0
      ? null
      : midRankPercentile(observed, samples, posInfinityCount);
  return {
    nullP50: samples.length === 0 ? null : quantile(sorted(samples), 0.5),
    observed,
    percentile,
    validDraws,
  };
};

const insufficient = (
  config: ResolvedConfig,
  details: Readonly<{
    eligibleBars: number;
    evalBars: number;
    observedTrades: number;
    reason: MonkeyTestInsufficientReason;
    summary: string;
  }>
): MonkeyTestInsufficientResult => ({
  ...details,
  metric: config.metric,
  mode: config.mode,
  passed: false,
  passPercentile: config.passPercentile,
  requestedDraws: config.draws,
  researchOnly: true,
  seed: config.seed,
  status: "insufficient",
  version: MONKEY_TEST_VERSION,
});

const shuffleInPlace = (values: Int32Array, random: () => number): void => {
  for (let index = values.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    const current = values[index] as number;
    values[index] = values[swap] as number;
    values[swap] = current;
  }
};

const formatMetric = (value: number, metric: MonkeyTestMetric): string =>
  metric === "totalReturn" || metric === "expectancy"
    ? `${(value * 100).toFixed(2)}%`
    : value.toFixed(2);

const forwardConfig = (input: MonkeyTestConfigInput): MonkeyTestConfigInput =>
  omitUndefined({
    draws: input.draws,
    maxSteps: input.maxSteps,
    metric: input.metric,
    minTrades: input.minTrades,
    mode: input.mode,
    passPercentile: input.passPercentile,
    seed: input.seed,
    startIndex: input.startIndex,
  });

/**
 * Slices a pre-run observed result at `startIndex`. Refuses straddling or boundary-entry trades
 * (`entryIndex < startIndex <= exitIndex` or `entryIndex === startIndex`) so in-sample fills
 * cannot leak into out-of-sample equity while random draws start flat at `startIndex`.
 */
const sliceObserved = (
  observed: InstantRunResult,
  evalBars: BarColumns,
  startIndex: number
): InstantRunResult => {
  if (startIndex === 0) return observed;
  for (const trade of observed.trades) {
    if (trade.entryIndex < startIndex && trade.exitIndex >= startIndex) {
      throw new InstantBacktestInputError(
        "observed run has a trade straddling startIndex; run observed backtest starting flat at startIndex"
      );
    }
    if (trade.entryIndex === startIndex) {
      throw new InstantBacktestInputError(
        "observed run has a boundary trade filled at startIndex from an in-sample signal; run observed backtest starting flat at startIndex"
      );
    }
  }
  const trades = observed.trades.filter(
    (trade) => trade.entryIndex > startIndex
  );
  const equity = observed.equity.subarray(startIndex);
  return {
    equity,
    stats: summarize(evalBars, equity, trades, barsInPositionOf(trades)),
    trades,
  };
};

const holdDurationsOf = (
  trades: InstantRunResult["trades"]
): Readonly<{ durations: Int32Array; totalHoldSpan: number }> => {
  const durations = new Int32Array(trades.length);
  let totalHoldSpan = 0;
  for (let index = 0; index < trades.length; index += 1) {
    const trade = at(trades, index);
    const hold = Math.max(1, trade.exitIndex - trade.entryIndex);
    durations[index] = hold;
    totalHoldSpan += hold;
  }
  return { durations, totalHoldSpan };
};

const prepareMonkeyPlan = (
  input: MonkeyTestInput,
  config: ResolvedConfig
):
  | Readonly<{ ok: true; plan: PreparedPlan }>
  | Readonly<{ ok: false; result: MonkeyTestInsufficientResult }> => {
  const evalBars = sliceBars(input.bars, config.startIndex);
  const evalSize = evalBars.c.length;
  const evalOptions = sliceOptions(input.options, config.startIndex);
  const evalMask = input.eligibleMask?.subarray(config.startIndex);
  const observedEval = sliceObserved(
    input.observed,
    evalBars,
    config.startIndex
  );
  const observedTrades = observedEval.trades.length;
  const observedBarsInPosition = barsInPositionOf(observedEval.trades);

  if (evalSize < MIN_EVAL_BARS) {
    return {
      ok: false,
      result: insufficient(config, {
        eligibleBars: 0,
        evalBars: evalSize,
        observedTrades,
        reason: "tooFewBars",
        summary: `Evaluated window has ${evalSize} bars; at least ${MIN_EVAL_BARS} bars are required for a Monkey Test.`,
      }),
    };
  }

  if (observedTrades < config.minTrades) {
    return {
      ok: false,
      result: insufficient(config, {
        eligibleBars: 0,
        evalBars: evalSize,
        observedTrades,
        reason: "tooFewTrades",
        summary: `Observed strategy closed ${observedTrades} trade(s) in the evaluated window; at least ${config.minTrades} are required.`,
      }),
    };
  }

  const observedValue = extractMonkeyMetric(observedEval, config.metric);
  if (observedValue === null || !Number.isFinite(observedValue)) {
    return {
      ok: false,
      result: insufficient(config, {
        eligibleBars: 0,
        evalBars: evalSize,
        observedTrades,
        reason: "observedMetricUnavailable",
        summary: `Observed strategy metric "${config.metric}" could not be computed on the evaluated window (no return variance, no losing trades, or zero drawdown).`,
      }),
    };
  }

  const eligible = collectEligibleBars(evalSize, evalOptions, evalMask);
  const matchedStartFill = matchedHoldStartFill(evalOptions.leverage, evalSize);
  const eligibleBarsCount =
    config.mode === "matchedHold"
      ? Math.max(0, evalSize - matchedStartFill)
      : eligible.length;

  if (config.mode === "sameExits" && !hasExitMechanism(evalOptions, evalSize)) {
    return {
      ok: false,
      result: insufficient(config, {
        eligibleBars: eligibleBarsCount,
        evalBars: evalSize,
        observedTrades,
        reason: "noExitMechanism",
        summary:
          'sameExits mode requires an explicit exit mask, stop-loss, take-profit, maxHoldBars, or session close; use "matchedHold" mode for signal-only exits.',
      }),
    };
  }

  // Require strictly more eligible bars than observedTrades (and >= minTrades) so random draws
  // always have non-zero combinatorial entropy (never C(E, E) = 1).
  const minEligibleRequired = Math.max(config.minTrades, observedTrades + 1);
  if (config.mode === "sameExits" && eligible.length < minEligibleRequired) {
    return {
      ok: false,
      result: insufficient(config, {
        eligibleBars: eligibleBarsCount,
        evalBars: evalSize,
        observedTrades,
        reason: "insufficientEligibleBars",
        summary: `Only ${eligible.length} eligible entry bar(s) exist in the evaluated window; at least ${minEligibleRequired} are required for non-degenerate random entry sampling.`,
      }),
    };
  }

  const { durations, totalHoldSpan } = holdDurationsOf(observedEval.trades);
  const matchedSlack =
    evalSize - 1 - matchedStartFill - (totalHoldSpan + observedTrades - 1);
  if (config.mode === "matchedHold" && matchedSlack < 0) {
    return {
      ok: false,
      result: insufficient(config, {
        eligibleBars: eligibleBarsCount,
        evalBars: evalSize,
        observedTrades,
        reason: "insufficientSlack",
        summary: `Observed trades occupy ${totalHoldSpan} bar(s) across ${observedTrades} trades, leaving no room for non-overlapping random placement in ${evalSize} bars.`,
      }),
    };
  }

  const effectiveDraws = Math.min(
    config.draws,
    Math.floor(config.maxSteps / evalSize)
  );
  if (effectiveDraws < MONKEY_TEST_MIN_DRAWS) {
    return {
      ok: false,
      result: insufficient(config, {
        eligibleBars: eligibleBarsCount,
        evalBars: evalSize,
        observedTrades,
        reason: "insufficientValidDraws",
        summary: `Compute budget (${config.maxSteps} bar-steps) allows only ${effectiveDraws} draw(s) on ${evalSize} bars; at least ${MONKEY_TEST_MIN_DRAWS} are required.`,
      }),
    };
  }

  return {
    ok: true,
    plan: {
      cappedByBudget: effectiveDraws < config.draws,
      config,
      durations,
      effectiveDraws,
      eligible,
      eligibleBarsCount,
      evalBars,
      evalOptions,
      evalSize,
      matchedSlack,
      matchedStartFill,
      observedBarsInPosition,
      observedEval,
      observedTrades,
      observedValue,
    },
  };
};

const runSameExitsDraws = (
  plan: PreparedPlan,
  random: () => number,
  collect: (drawRun: InstantRunResult) => void
): void => {
  // Discrete renewal flat-bar entry hazard p = N / (max(1, E - H) + N) stays strictly in (0, 1)
  // even for high-exposure strategies, preventing zero-entropy collapse to C(E, E) = 1.
  const flatBars = Math.max(
    1,
    plan.eligible.length - plan.observedBarsInPosition
  );
  const hazard = plan.observedTrades / (flatBars + plan.observedTrades);
  const targetEntries = Math.min(
    plan.eligible.length - 1,
    Math.max(1, Math.round(hazard * plan.eligible.length))
  );
  const randomSignals = new Int8Array(plan.evalSize);
  const entrySample = new Int32Array(targetEntries);
  for (let draw = 0; draw < plan.effectiveDraws; draw += 1) {
    randomSignals.fill(0);
    sampleDistinctIndexes(
      plan.eligible.length,
      targetEntries,
      random,
      entrySample
    );
    for (const slot of entrySample) {
      randomSignals[plan.eligible[slot] as number] = 1;
    }
    collect(runSignalBacktest(plan.evalBars, randomSignals, plan.evalOptions));
  }
};

const runMatchedHoldDraws = (
  plan: PreparedPlan,
  random: () => number,
  collect: (drawRun: InstantRunResult) => void
): void => {
  const randomSignals = new Int8Array(plan.evalSize);
  const matchedExits = new Uint8Array(plan.evalSize);
  const cuts = new Int32Array(plan.observedTrades);
  const gaps = new Int32Array(plan.observedTrades + 1);
  const matchedOptions: SignalRunOptions = {
    costBps: plan.evalOptions.costBps,
    exits: matchedExits,
    ...omitUndefined({
      costs: plan.evalOptions.costs,
      leverage: plan.evalOptions.leverage,
      side: plan.evalOptions.side,
    }),
    stopLossPct: 0,
    takeProfitPct: 0,
  };
  for (let draw = 0; draw < plan.effectiveDraws; draw += 1) {
    randomSignals.fill(0);
    matchedExits.fill(0);
    shuffleInPlace(plan.durations, random);
    sampleStarsAndBars(
      plan.matchedSlack,
      plan.observedTrades,
      random,
      cuts,
      gaps
    );
    let cursor = plan.matchedStartFill + (gaps[0] as number);
    for (let index = 0; index < plan.observedTrades; index += 1) {
      const exitFill = cursor + (plan.durations[index] as number);
      randomSignals[cursor - 1] = 1;
      matchedExits[exitFill - 1] = 1;
      cursor = exitFill + 1 + (gaps[index + 1] as number);
    }
    collect(runSignalBacktest(plan.evalBars, randomSignals, matchedOptions));
  }
};

const pushFinite = (target: number[], value: number | null): void => {
  if (value !== null && Number.isFinite(value)) target.push(value);
};

const executeMonkeyDraws = (plan: PreparedPlan): DrawSamples => {
  const random = createRandom(seedFrom(plan.config.seed));
  const primary: number[] = [];
  let primaryPosInfinity = 0;
  const sharpe: number[] = [];
  const totalReturn: number[] = [];
  const maxDrawdown: number[] = [];
  const winRate: number[] = [];
  const profitFactor: number[] = [];
  let profitFactorPosInfinity = 0;
  const expectancy: number[] = [];
  let totalRandomTrades = 0;

  const collect = (drawRun: InstantRunResult): void => {
    totalRandomTrades += drawRun.trades.length;
    const classified = classifyDrawMetric(drawRun, plan.config.metric);
    if (classified.kind === "finite") primary.push(classified.value);
    else if (classified.kind === "posInfinity") primaryPosInfinity += 1;

    pushFinite(sharpe, drawRun.stats.sharpe);
    pushFinite(totalReturn, drawRun.stats.totalReturn);
    pushFinite(maxDrawdown, drawRun.stats.maxDrawdown);
    pushFinite(winRate, drawRun.stats.winRate);
    const pf = classifyDrawMetric(drawRun, "profitFactor");
    if (pf.kind === "finite") profitFactor.push(pf.value);
    else if (pf.kind === "posInfinity") profitFactorPosInfinity += 1;
    pushFinite(expectancy, expectancyOf(drawRun));
  };

  if (plan.config.mode === "sameExits") {
    runSameExitsDraws(plan, random, collect);
  } else {
    runMatchedHoldDraws(plan, random, collect);
  }

  return {
    expectancy,
    maxDrawdown,
    primary,
    primaryPosInfinity,
    profitFactor,
    profitFactorPosInfinity,
    sharpe,
    totalRandomTrades,
    totalReturn,
    winRate,
  };
};

const buildReadyResult = (
  plan: PreparedPlan,
  samples: DrawSamples
): MonkeyTestReadyResult => {
  const ordered = sorted(samples.primary);
  const nullDistribution = summarizeNullDistribution(ordered);
  const validDraws = samples.primary.length + samples.primaryPosInfinity;
  const percentile = midRankPercentile(
    plan.observedValue,
    samples.primary,
    samples.primaryPosInfinity
  );
  const pValue = monteCarloPValue(
    plan.observedValue,
    samples.primary,
    samples.primaryPosInfinity
  );
  const rawZ = hasSpread(nullDistribution.mean, nullDistribution.stdev)
    ? (plan.observedValue - nullDistribution.mean) / nullDistribution.stdev
    : Number.NaN;
  const zScore = Number.isFinite(rawZ) ? rawZ : null;
  const edgeOverMedian = plan.observedValue - nullDistribution.p50;
  const { config } = plan;

  return {
    cappedByBudget: plan.cappedByBudget,
    draws: plan.effectiveDraws,
    edgeOverMedian,
    eligibleBars: plan.eligibleBarsCount,
    evalBars: plan.evalSize,
    histogram: buildHistogram(ordered, MONKEY_TEST_HISTOGRAM_BINS),
    meanRandomTrades: samples.totalRandomTrades / plan.effectiveDraws,
    metric: config.metric,
    mode: config.mode,
    nullDistribution,
    observed: plan.observedValue,
    observedBarsInPosition: plan.observedBarsInPosition,
    observedTrades: plan.observedTrades,
    passed: percentile >= config.passPercentile,
    passPercentile: config.passPercentile,
    percentile,
    pValue,
    requestedDraws: config.draws,
    researchOnly: true,
    secondary: {
      expectancy: compareMetric(
        expectancyOf(plan.observedEval),
        samples.expectancy
      ),
      maxDrawdown: compareMetric(
        plan.observedEval.stats.maxDrawdown,
        samples.maxDrawdown
      ),
      profitFactor: compareMetric(
        plan.observedEval.stats.profitFactor,
        samples.profitFactor,
        samples.profitFactorPosInfinity
      ),
      sharpe: compareMetric(plan.observedEval.stats.sharpe, samples.sharpe),
      totalReturn: compareMetric(
        plan.observedEval.stats.totalReturn,
        samples.totalReturn
      ),
      winRate: compareMetric(plan.observedEval.stats.winRate, samples.winRate),
    },
    seed: config.seed,
    status: "ready",
    summary: `Strategy ${config.metric} (${formatMetric(plan.observedValue, config.metric)}) beat ${(percentile * 100).toFixed(1)}% of ${validDraws.toLocaleString("en-US")} random-entry draws (${config.mode}; null median ${formatMetric(nullDistribution.p50, config.metric)}, one-sided p = ${pValue.toFixed(4)}; threshold >= ${(config.passPercentile * 100).toFixed(0)}%). Research validation only.`,
    validDraws,
    version: MONKEY_TEST_VERSION,
    zScore,
  };
};

/**
 * Runs a seeded Monkey-Test entry randomizer over an observed backtest run.
 * Research validation only; returns a discriminated `"ready" | "insufficient"` report.
 */
export const runMonkeyTest = (input: MonkeyTestInput): MonkeyTestResult => {
  const config = assertConfig(input, input.bars.c.length);
  const prepared = prepareMonkeyPlan(input, config);
  if (!prepared.ok) return prepared.result;
  const samples = executeMonkeyDraws(prepared.plan);
  if (samples.primary.length < MONKEY_TEST_MIN_DRAWS) {
    return insufficient(config, {
      eligibleBars: prepared.plan.eligibleBarsCount,
      evalBars: prepared.plan.evalSize,
      observedTrades: prepared.plan.observedTrades,
      reason: "insufficientValidDraws",
      summary: `Only ${samples.primary.length} of ${prepared.plan.effectiveDraws} random-entry draw(s) produced a finite "${config.metric}" metric; at least ${MONKEY_TEST_MIN_DRAWS} are required.`,
    });
  }
  return buildReadyResult(prepared.plan, samples);
};

/**
 * Entry eligibility mask honoring a StrategyDefinition's filters, UTC session window, and intraday
 * entry gates via compileStrategy with an empty entry condition (no duplicated gate logic).
 */
const strategyEntryMask = (
  bars: BarColumns,
  definition: StrategyDefinition,
  sectorQuadrants: SectorQuadrantSeries | undefined,
  seriesInput: StrategySeriesInput | undefined
): Uint8Array | undefined => {
  const hasFilters = (definition.filters?.length ?? 0) > 0;
  if (
    !hasFilters &&
    definition.session === undefined &&
    definition.intraday === undefined
  ) {
    return undefined;
  }
  const {
    entry: _entry,
    exit: _exit,
    management: _management,
    ...rest
  } = definition;
  const gateCompiled = compileStrategy(
    bars,
    {
      ...rest,
      entry: { all: [] },
      exit: { any: [] },
      sizing: { mode: "allIn" },
      stopLoss: { kind: "none" },
      takeProfit: { kind: "none" },
    },
    sectorQuadrants,
    seriesInput
  );
  const size = bars.c.length;
  const mask = new Uint8Array(size);
  for (let index = 0; index < size; index += 1) {
    if (gateCompiled.signals[index] === 1) mask[index] = 1;
  }
  return mask;
};

const tooFewBarsResult = (
  input: MonkeyTestConfigInput,
  evalBars: BarColumns,
  seed: string
): MonkeyTestInsufficientResult => {
  const evalSize = evalBars.c.length;
  const config = resolveConfigFields(
    { ...forwardConfig(input), seed, startIndex: 0 },
    evalBars,
    evalSize
  );
  return insufficient(config, {
    eligibleBars: 0,
    evalBars: evalSize,
    observedTrades: 0,
    reason: "tooFewBars",
    summary: `Evaluated window has ${evalSize} bar(s); at least ${MIN_EVAL_BARS} bars are required.`,
  });
};

/**
 * Runs a Monkey Test directly over a parameterized instant-backtest rule.
 * Computes signals on full bars (preserving indicator warmup), uses exit transition edges
 * (`signals[i] === -1 && signals[i - 1] !== -1`) so persistent state rules like `smaCross` do not
 * leak their entry regime into the eligible bar set, and evaluates the observed run flat from
 * `startIndex` so observed and random draws share an identical starting state.
 */
export const runInstantRuleMonkeyTest = (
  input: InstantRuleMonkeyTestInput
): MonkeyTestResult => {
  // Validate bars and params upfront via runInstantBacktest semantics before slicing.
  const fullObserved = runInstantBacktest(input.bars, input.params);
  const fullSize = input.bars.c.length;
  const startIndex = resolveStartIndex(input.startIndex, fullSize);
  const signals = signalsFor(input.bars, input.params.rule, fullSize);
  const exits = new Uint8Array(fullSize);
  for (let index = 1; index < fullSize; index += 1) {
    if (signals[index] === -1 && signals[index - 1] !== -1) exits[index] = 1;
  }
  const fullOptions: SignalRunOptions = {
    costBps: input.params.costBps,
    exits,
    stopLossPct: input.params.stopLossPct,
    takeProfitPct: input.params.takeProfitPct,
    ...omitUndefined({ costs: input.params.costs }),
  };
  const evalBars = sliceBars(input.bars, startIndex);
  const seed =
    input.seed ??
    defaultSeedFor(
      input.bars,
      input.mode ?? "sameExits",
      input.metric ?? "sharpe",
      startIndex
    );
  if (evalBars.c.length < MIN_EVAL_BARS) {
    return tooFewBarsResult(input, evalBars, seed);
  }
  const evalOptions = sliceOptions(fullOptions, startIndex);
  const observed =
    startIndex === 0
      ? fullObserved
      : runSignalBacktest(evalBars, signals.subarray(startIndex), evalOptions);
  return runMonkeyTest({
    ...forwardConfig(input),
    bars: evalBars,
    observed,
    options: evalOptions,
    seed,
    startIndex: 0,
  });
};

/**
 * Compiles a StrategyDefinition once on full bars (preserving indicator warmup) and runs a
 * Monkey Test from `startIndex` starting flat with identical exits, stops, targets, session /
 * intraday entry gates, sizing, and costs.
 */
export const runStrategyMonkeyTest = (
  input: StrategyMonkeyTestInput
): MonkeyTestResult => {
  const support = omitUndefined({
    intradayIndicators: input.support?.intradayIndicators,
    series: input.support?.series,
  });
  assertServerRunnable(input.definition, input.timeframe, support);
  const startIndex = resolveStartIndex(input.startIndex, input.bars.c.length);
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
  const fullOptions: SignalRunOptions = {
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
    ...omitUndefined({
      closeAt: compiled.closeAt,
      costs: input.costs,
      leverage: compiled.leverage,
      management: compiled.management,
      maxHoldBars: input.maxHoldBars,
      maxLeverage: riskSizing?.maxLeverage,
      riskPct: riskSizing?.riskPct,
      side: input.definition.side,
      stopDistance: compiled.stopDistance,
      targetDistance: compiled.targetDistance,
    }),
  };
  const evalBars = sliceBars(input.bars, startIndex);
  const seed =
    input.seed ??
    defaultSeedFor(
      input.bars,
      input.mode ?? "sameExits",
      input.metric ?? "sharpe",
      startIndex
    );
  if (evalBars.c.length < MIN_EVAL_BARS) {
    // Validate fullOptions via runSignalBacktest before returning tooFewBars.
    runSignalBacktest(input.bars, compiled.signals, fullOptions);
    return tooFewBarsResult(input, evalBars, seed);
  }
  const evalOptions = sliceOptions(fullOptions, startIndex);
  const evalSignals =
    startIndex === 0 ? compiled.signals : compiled.signals.subarray(startIndex);
  const observed = runSignalBacktest(evalBars, evalSignals, evalOptions);
  const fullMask = strategyEntryMask(
    input.bars,
    input.definition,
    input.sectorQuadrants,
    seriesInput
  );
  const evalMask =
    fullMask === undefined
      ? undefined
      : startIndex === 0
        ? fullMask
        : fullMask.subarray(startIndex);
  return runMonkeyTest({
    ...forwardConfig(input),
    bars: evalBars,
    ...omitUndefined({ eligibleMask: evalMask }),
    observed,
    options: evalOptions,
    seed,
    startIndex: 0,
  });
};
