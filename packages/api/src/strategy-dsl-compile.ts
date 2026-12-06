import {
  type BarColumns,
  type InstantRunResult,
  type PositionManagement,
  runSignalBacktest,
  type SignalRunOptions,
} from "./instant-backtest-engine.ts";
import type {
  StrategyDefinition,
  StrategyExpr,
  StrategyIntraday,
  StrategyManagement,
  StrategyOptions,
  StrategyPortfolio,
  StrategyServerSupport,
} from "./strategy-dsl.ts";
import {
  assertServerRunnable as assertServerRunnableImpl,
  SectorQuadrantDataError as SectorQuadrantDataErrorClass,
  type SectorQuadrantPoint as SectorQuadrantPointType,
  type SectorQuadrantSeries as SectorQuadrantSeriesType,
  STRATEGY_SERIES_MAX_FILL_DAYS as STRATEGY_SERIES_MAX_FILL_DAYS_IMPL,
  type StrategySeriesContext as StrategySeriesContextType,
  StrategySeriesDataError as StrategySeriesDataErrorClass,
  type StrategySeriesInput as StrategySeriesInputType,
  StrategyUnsupportedError as StrategyUnsupportedErrorClass,
  sectorQuadrantKey as sectorQuadrantKeyImpl,
} from "./strategy-dsl-compile/errors.ts";
import {
  conditionSeries,
  evaluate,
  evaluateLeaf,
  filterMasks,
  inSession,
  intradayIndicatorSeries as intradayIndicatorSeriesImpl,
  sessionIndicatorSeries as sessionIndicatorSeriesImpl,
} from "./strategy-dsl-compile/evaluator.ts";
import {
  averageDirectionalIndex as averageDirectionalIndexImpl,
  averageTrueRange as averageTrueRangeImpl,
  exponentialMean as exponentialMeanImpl,
  type IntradaySessions as IntradaySessionsType,
  REALIZED_VOL_PERIODS_PER_YEAR as REALIZED_VOL_PERIODS_PER_YEAR_IMPL,
  realizedVolatility as realizedVolatilityImpl,
  relativeStrength as relativeStrengthImpl,
  relativeVolumeAtTime as relativeVolumeAtTimeImpl,
  rollingZScore as rollingZScoreImpl,
  volTargetLeverage as volTargetLeverageImpl,
} from "./strategy-dsl-compile/indicators.ts";
import {
  ivRankSeries as ivRankSeriesImpl,
  nyseSession as nyseSessionImpl,
  type SeriesFrame,
  seriesFrame,
} from "./strategy-dsl-compile/series.ts";
import {
  attachSessions,
  type ExprContext,
  type IntradayGates,
  intradayGates,
  intradaySessions as intradaySessionsImpl,
  type SeriesCache,
} from "./strategy-dsl-compile/sessions.ts";

// Compiles a validated strategy definition to engine signals and runs it. Indicator values are NaN
// until enough bars exist; any comparison with NaN is false. highest and lowest use the bars
// BEFORE the signal bar (a Donchian channel), so "close > highest(high, 20)" is a breakout.

export type IntradaySessions = IntradaySessionsType;
export type SectorQuadrantPoint = SectorQuadrantPointType;
export type SectorQuadrantSeries = SectorQuadrantSeriesType;
export type StrategySeriesContext = StrategySeriesContextType;
export type StrategySeriesInput = StrategySeriesInputType;

export type SectorQuadrantDataError = SectorQuadrantDataErrorClass;
export const SectorQuadrantDataError = SectorQuadrantDataErrorClass;
export type StrategySeriesDataError = StrategySeriesDataErrorClass;
export const StrategySeriesDataError = StrategySeriesDataErrorClass;
export type StrategyUnsupportedError = StrategyUnsupportedErrorClass;
export const StrategyUnsupportedError = StrategyUnsupportedErrorClass;

export const exponentialMean = exponentialMeanImpl;
export const relativeStrength = relativeStrengthImpl;
export const rollingZScore = rollingZScoreImpl;
export const REALIZED_VOL_PERIODS_PER_YEAR = REALIZED_VOL_PERIODS_PER_YEAR_IMPL;
export const realizedVolatility = realizedVolatilityImpl;
export const averageTrueRange = averageTrueRangeImpl;
export const averageDirectionalIndex = averageDirectionalIndexImpl;
export const relativeVolumeAtTime = relativeVolumeAtTimeImpl;
export const intradaySessions = intradaySessionsImpl;
export const intradayIndicatorSeries = intradayIndicatorSeriesImpl;
export const sessionIndicatorSeries = sessionIndicatorSeriesImpl;
export const volTargetLeverage = volTargetLeverageImpl;
export const sectorQuadrantKey = sectorQuadrantKeyImpl;
export const assertServerRunnable = assertServerRunnableImpl;
export const STRATEGY_SERIES_MAX_FILL_DAYS = STRATEGY_SERIES_MAX_FILL_DAYS_IMPL;
export const ivRankSeries = ivRankSeriesImpl;
export const nyseSession = nyseSessionImpl;

// biome-ignore lint/performance/noBarrelFile: preserve existing strategy-dsl-compile calendar exports from leaf nyse-calendar.ts.
export {
  isNyseTradingDay,
  NYSE_SPECIAL_CLOSURES,
  nyseHolidays,
} from "./nyse-calendar.ts";

export type CompiledStrategy = Readonly<{
  signals: Int8Array;
  /** 1 on every bar where any exit condition holds, also when the entry conditions hold. */
  exits: Uint8Array;
  stopDistance?: Float64Array;
  targetDistance?: Float64Array;
  /** The definition's options block, unchanged, for the options runner. */
  options?: StrategyOptions;
  /** Stop management for the engine (trail ATR on the signal bars), when the definition has it. */
  management?: PositionManagement;
  /** With an intraday block: 1 on the last regular bar of each session day (market on close). */
  closeAt?: Uint8Array;
  /** With volTarget sizing: the leverage at each signal bar (see volTargetLeverage). */
  leverage?: Float64Array;
  /** The definition's portfolio block, unchanged, for the options runner. */
  portfolio?: StrategyPortfolio;
}>;

const distanceSeries = (
  bars: BarColumns,
  level: StrategyDefinition["stopLoss"],
  cache: SeriesCache
): Float64Array | undefined => {
  if (level.kind !== "atr") return undefined;
  const atr = evaluateLeaf(
    bars,
    { length: level.length, name: "atr", source: "close", type: "indicator" },
    cache
  );
  return atr.map((value) => value * level.multiple);
};

/** The engine form of the definition's management: the trail ATR is the DSL ATR of the bars. */
const managementOf = (
  bars: BarColumns,
  management: StrategyManagement | undefined,
  cache: SeriesCache
): PositionManagement | undefined => {
  if (management === undefined) return undefined;
  const { breakevenR, trail } = management;
  return {
    ...(breakevenR === undefined ? {} : { breakevenR }),
    ...(trail === undefined
      ? {}
      : {
          trail: {
            activateR: trail.activateR,
            atr: evaluateLeaf(
              bars,
              {
                length: trail.length,
                name: "atr",
                source: "close",
                type: "indicator",
              },
              cache
            ),
            multiple: trail.multiple,
          },
        }),
  };
};

/** Sessions and gates of an intraday block (none without one). */
const intradayLayout = (
  bars: BarColumns,
  intraday: StrategyIntraday | undefined,
  cache: SeriesCache
): Readonly<{ gates?: IntradayGates; sessions?: IntradaySessions }> => {
  if (intraday === undefined) return {};
  const sessions = attachSessions(bars, intraday, cache);
  return { gates: intradayGates(sessions, intraday), sessions };
};

/** A fresh evaluation context; the series frame is built on first use. */
const expressionContext = (
  bars: BarColumns,
  seriesInput: StrategySeriesInput | undefined
): ExprContext => {
  let frame: SeriesFrame | undefined;
  return {
    bars,
    cache: new Map(),
    frame: () => {
      frame ??= seriesFrame(bars, seriesInput);
      return frame;
    },
  };
};

/**
 * Values of one expression on each bar, NaN where not available, with the semantics of a condition
 * side (series expressions read `seriesInput`). For portfolio selection scores.
 */
export const evaluateStrategyExpression = (
  bars: BarColumns,
  expr: StrategyExpr,
  seriesInput?: StrategySeriesInput
): Float64Array => evaluate(expressionContext(bars, seriesInput), expr).slice();

/** The options and portfolio blocks of a definition, unchanged, for the options runner. */
const optionBlocks = (
  definition: StrategyDefinition
): Pick<CompiledStrategy, "options" | "portfolio"> => ({
  ...(definition.options === undefined ? {} : { options: definition.options }),
  ...(definition.portfolio === undefined
    ? {}
    : { portfolio: definition.portfolio }),
});

/**
 * Compiles a validated definition to signals: 1 when every entry condition and filter holds, at
 * least one entry.any condition holds (when there are any) and the bar is in the session (and,
 * with an intraday block, an entry bar of it), otherwise -1 when any exit condition holds (on an
 * exit bar of the intraday block), otherwise 0. The exit mask keeps exits on bars where the entry
 * conditions also hold, so an open position still exits there. An intraday block on bars without
 * two bars on one New York date is refused (STRATEGY_INTRADAY_DAILY_UNSUPPORTED).
 */
export const compileStrategy = (
  bars: BarColumns,
  definition: StrategyDefinition,
  sectorQuadrants?: SectorQuadrantSeries,
  seriesInput?: StrategySeriesInput
): CompiledStrategy => {
  const size = bars.c.length;
  const context = expressionContext(bars, seriesInput);
  const { cache } = context;
  const { gates, sessions } = intradayLayout(bars, definition.intraday, cache);
  const filters = filterMasks(context, definition, sectorQuadrants);
  const entries = [
    ...definition.entry.all.map((condition) =>
      conditionSeries(context, condition)
    ),
    ...filters,
  ];
  const exits = definition.exit.any.map((condition) =>
    conditionSeries(context, condition)
  );
  const anyOf = (definition.entry.any ?? []).map((condition) =>
    conditionSeries(context, condition)
  );
  const signals = new Int8Array(size);
  const exitMask = new Uint8Array(size);
  for (let index = 0; index < size; index += 1) {
    const enter =
      entries.every((series) => series[index] === 1) &&
      (anyOf.length === 0 || anyOf.some((series) => series[index] === 1)) &&
      (definition.session === undefined ||
        inSession(bars.t[index] as number, definition.session)) &&
      (gates === undefined || gates.entry[index] === 1);
    const exit =
      exits.some((series) => series[index] === 1) &&
      (gates === undefined || gates.exit[index] === 1);
    if (exit) exitMask[index] = 1;
    if (enter) signals[index] = 1;
    else if (exit) signals[index] = -1;
  }
  const stopDistance = distanceSeries(bars, definition.stopLoss, cache);
  const targetDistance = distanceSeries(bars, definition.takeProfit, cache);
  const management = managementOf(bars, definition.management, cache);
  const { sizing } = definition;
  return {
    exits: exitMask,
    signals,
    ...(stopDistance === undefined ? {} : { stopDistance }),
    ...(targetDistance === undefined ? {} : { targetDistance }),
    ...optionBlocks(definition),
    ...(management === undefined ? {} : { management }),
    ...(sessions === undefined ? {} : { closeAt: sessions.last }),
    ...(sizing.mode === "volTarget"
      ? { leverage: volTargetLeverage(bars, sizing, sessions) }
      : {}),
  };
};

/**
 * Compiles and runs a validated definition on the equity engine of the server paths. Starting
 * equity is 1. Refuses (StrategyUnsupportedError) an options block always, filters and
 * expressions that read series unless `support.series` (then `seriesInput` is their input), and
 * 5m/15m indicator timeframes and the trend indicators unless `support.intradayIndicators` (as
 * Python plan_run).
 */
export const runStrategyDefinition = (
  bars: BarColumns,
  definition: StrategyDefinition,
  costBps: number,
  costs?: NonNullable<SignalRunOptions["costs"]>,
  sectorQuadrants?: SectorQuadrantSeries,
  timeframe?: string,
  support?: StrategyServerSupport,
  seriesInput?: StrategySeriesInput,
  maxHoldBars?: number
): InstantRunResult => {
  // The equity engine would trade the underlying of an options block, so options are refused
  // whatever `support` says (the options runner is separate; callers that want only the signals
  // call compileStrategy). With a known timeframe it also refuses calendar filters on intraday
  // timeframes; compile still checks the bar spacing when the timeframe is not given.
  const series = support?.series === true;
  const intradayIndicators = support?.intradayIndicators === true;
  assertServerRunnable(definition, timeframe, {
    ...(series ? { series } : {}),
    ...(intradayIndicators ? { intradayIndicators } : {}),
  });
  const compiled = compileStrategy(
    bars,
    definition,
    sectorQuadrants,
    series ? seriesInput : undefined
  );
  return runSignalBacktest(bars, compiled.signals, {
    costBps,
    ...(costs === undefined ? {} : { costs }),
    ...(maxHoldBars === undefined ? {} : { maxHoldBars }),
    exits: compiled.exits,
    stopLossPct:
      definition.stopLoss.kind === "pct" ? definition.stopLoss.pct : 0,
    takeProfitPct:
      definition.takeProfit.kind === "pct" ? definition.takeProfit.pct : 0,
    ...(compiled.stopDistance === undefined
      ? {}
      : { stopDistance: compiled.stopDistance }),
    ...(compiled.targetDistance === undefined
      ? {}
      : { targetDistance: compiled.targetDistance }),
    ...(definition.sizing.mode === "riskPct"
      ? { riskPct: definition.sizing.riskPct }
      : {}),
    ...(compiled.management === undefined
      ? {}
      : { management: compiled.management }),
    ...(definition.sizing.mode === "riskPct" &&
    definition.sizing.maxLeverage !== undefined
      ? { maxLeverage: definition.sizing.maxLeverage }
      : {}),
    ...(definition.side === undefined ? {} : { side: definition.side }),
    ...(compiled.closeAt === undefined ? {} : { closeAt: compiled.closeAt }),
    ...(compiled.leverage === undefined ? {} : { leverage: compiled.leverage }),
  });
};
