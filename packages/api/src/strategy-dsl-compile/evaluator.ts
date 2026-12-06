import { canonicalJson } from "../canonical-json.ts";
import {
  type BarColumns,
  InstantBacktestInputError,
  priorExtreme,
  rollingMean,
} from "../instant-backtest-engine.ts";
import {
  isSessionIndicator,
  isTrendIndicator,
  type SectorQuadrantFilter,
  type SeriesFilter,
  STRATEGY_CALENDAR_INTRADAY_REFUSAL,
  STRATEGY_INTRADAY_INDICATOR_MINUTES,
  STRATEGY_INTRADAY_TIMEFRAME_MESSAGE,
  type StrategyCondition,
  type StrategyDefinition,
  type StrategyExpr,
  type StrategyIndicatorExpr,
  type StrategyIntraday,
  type StrategySessionIndicatorExpr,
  type StrategyTrendIndicatorExpr,
} from "../strategy-dsl.ts";
import {
  SectorQuadrantDataError,
  type SectorQuadrantPoint,
  type SectorQuadrantSeries,
  StrategyUnsupportedError,
  sectorQuadrantKey,
} from "./errors.ts";
import {
  averageDirectionalIndex,
  averageTrueRange,
  DAY_MS,
  exponentialMean,
  FIELD_KEY,
  MINUTE_MS,
  MINUTES_PER_DAY,
  minutesOf,
  realizedVolatility,
  relativeStrength,
  relativeVolumeAtTime,
  rollingMoments,
  rollingZScore,
  shift,
} from "./indicators.ts";
import {
  alignOn,
  calendarMask,
  dailySeries,
  ivRankMask,
  maskOf,
  seriesId,
  seriesValues,
  termRatioSeries,
  volRegimeMask,
  within,
} from "./series.ts";
import {
  alignToGrid,
  attachSessions,
  type ExprContext,
  indicatorBuckets,
  type LeafExpr,
  noiseBandSeries,
  type SeriesCache,
  sessionDailyBars,
  sessionDays,
  sessionLayouts,
  sessionReturnSeries,
  type TreeExpr,
  trendSeries,
  vwapSeries,
} from "./sessions.ts";

const dailyIndicator = (
  bars: BarColumns,
  expr: StrategyIndicatorExpr | StrategyTrendIndicatorExpr,
  cache: SeriesCache
): Float64Array => {
  let days = sessionDays.get(cache);
  if (days === undefined) {
    days = sessionDailyBars(bars);
    sessionDays.set(cache, days);
  }
  const count = days.bars.c.length;
  if (expr.length > count) {
    throw new InstantBacktestInputError(
      `${expr.name} length ${expr.length} is longer than the ${count} daily bars`
    );
  }
  const daily = isTrendIndicator(expr)
    ? trendSeries(days.bars, expr)
    : evaluateCurrent(
        days.bars,
        {
          length: expr.length,
          name: expr.name,
          source: expr.source,
          type: "indicator",
        },
        new Map()
      );
  const lag = expr.name === "highest" || expr.name === "lowest" ? 0 : 1;
  const out = new Float64Array(bars.c.length);
  for (let index = 0; index < out.length; index += 1) {
    const at = (days.day[index] as number) - lag;
    out[index] = at < 0 ? Number.NaN : (daily[at] as number);
  }
  return out;
};

// Intraday sessions (strategy-dsl.ts StrategyIntradaySchema and the session indicators).

/** Regular-session layout of intraday bars for one intraday block. */

const intradayIndicator = (
  expr: StrategyIndicatorExpr | StrategyTrendIndicatorExpr,
  cache: SeriesCache,
  offset: number
): Float64Array => {
  const sessions = sessionLayouts.get(cache);
  if (sessions === undefined)
    throw new InstantBacktestInputError(STRATEGY_INTRADAY_TIMEFRAME_MESSAGE);
  const timeframe = String(expr.timeframe);
  const minutes = STRATEGY_INTRADAY_INDICATOR_MINUTES[timeframe] as number;
  alignToGrid("timeframe", timeframe, minutes, sessions);
  const buckets = indicatorBuckets(sessions, minutes);
  const count = buckets.bars.c.length;
  if (expr.length > count)
    throw new InstantBacktestInputError(
      `${expr.name} length ${expr.length} is longer than the ${count} ${timeframe} bars`
    );
  let values: Float64Array;
  if (isTrendIndicator(expr)) values = trendSeries(buckets.bars, expr);
  else if (expr.name === "highest" || expr.name === "lowest") {
    const source = buckets.bars[FIELD_KEY[expr.source]];
    const padded = new Float64Array(count + 1).fill(Number.NaN);
    padded.set(source);
    values = priorExtreme(
      padded,
      expr.length,
      expr.name === "highest" ? 1 : -1
    ).subarray(1);
  } else
    values = evaluateCurrent(
      buckets.bars,
      {
        length: expr.length,
        name: expr.name,
        source: expr.source,
        type: "indicator",
      },
      new Map()
    );
  const shifted = shift(values, offset);
  return Float64Array.from(buckets.read, (at) =>
    at < 0 ? Number.NaN : (shifted[at] as number)
  );
};

/**
 * A trend indicator, offset applied: on the signal bars without a timeframe and on 1d (offset in
 * signal bars after the mapping, as for every 1d indicator), on buckets for 5m and 15m (offset in
 * buckets before the mapping).
 */
const trendIndicator = (
  bars: BarColumns,
  expr: StrategyTrendIndicatorExpr,
  cache: SeriesCache
): Float64Array => {
  const offset = expr.offset ?? 0;
  const key = `${expr.name}:${expr.length}:${expr.multiple}:${expr.output}${"momentum" in expr ? `:${expr.momentum}` : ""}:${offset}${expr.timeframe === undefined ? "" : `:${expr.timeframe}`}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  let series: Float64Array;
  if (expr.timeframe === "1d")
    series = shift(dailyIndicator(bars, expr, cache), offset);
  else if (expr.timeframe === undefined) {
    if (expr.length > bars.c.length)
      throw new InstantBacktestInputError(
        `${expr.name} length ${expr.length} is longer than the ${bars.c.length} bars`
      );
    series = shift(trendSeries(bars, expr), offset);
  } else series = intradayIndicator(expr, cache, offset);
  cache.set(key, series);
  return series;
};

/**
 * One classic or trend indicator of the bars under an intraday block, offset applied (the golden
 * fixture reads it).
 */
export const intradayIndicatorSeries = (
  bars: BarColumns,
  intraday: StrategyIntraday,
  expr: StrategyIndicatorExpr | StrategyTrendIndicatorExpr
): Float64Array => {
  const cache: SeriesCache = new Map();
  attachSessions(bars, intraday, cache);
  return evaluateLeaf(bars, expr, cache).slice();
};

/** One session indicator of the bars under an intraday block (the golden fixture reads it). */
export const sessionIndicatorSeries = (
  bars: BarColumns,
  intraday: StrategyIntraday,
  expr: StrategySessionIndicatorExpr
): Float64Array => {
  const cache: SeriesCache = new Map();
  attachSessions(bars, intraday, cache);
  return sessionIndicator(expr, cache);
};

const sessionIndicator = (
  expr: StrategySessionIndicatorExpr,
  cache: SeriesCache
): Float64Array => {
  const sessions = sessionLayouts.get(cache);
  if (sessions === undefined)
    throw new InstantBacktestInputError(
      `${expr.name} reads the intraday session; add an intraday block`
    );
  const key =
    expr.name === "vwap"
      ? "vwap"
      : expr.name === "sessionReturn"
        ? `sessionReturn:${expr.from}:${expr.to}`
        : `noiseBand:${expr.band}:${expr.length}:${expr.multiple ?? 1}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const series =
    expr.name === "vwap"
      ? vwapSeries(sessions)
      : expr.name === "sessionReturn"
        ? sessionReturnSeries(sessions, expr.from, expr.to)
        : noiseBandSeries(sessions, expr.band, expr.length, expr.multiple ?? 1);
  cache.set(key, series);
  return series;
};

/**
 * volTarget leverage at each bar: min(maxLeverage, targetPct / 100 / sigma), sigma = sample
 * standard deviation of the last `length` close-to-close returns of the session days completed at
 * that bar (their last bar is at or before it). Session days are the regular ones of `sessions`,
 * otherwise the New York dates of the bars. NaN until `length` + 1 day closes exist.
 */

export const evaluateLeaf = (
  bars: BarColumns,
  expr: LeafExpr,
  cache: SeriesCache
): Float64Array => {
  if (isTrendIndicator(expr)) return trendIndicator(bars, expr, cache);
  const current = evaluateCurrent(bars, expr, cache);
  if (expr.type === "const" || isSessionIndicator(expr)) return current;
  const offset = expr.offset ?? 0;
  if (offset === 0) return current;
  const key =
    expr.type === "price"
      ? `price:${expr.field}@${offset}`
      : `${indicatorKey(expr)}@${offset}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  // 5m and 15m count the offset in buckets, before the mapping.
  const series =
    expr.type === "indicator" &&
    expr.timeframe !== undefined &&
    expr.timeframe !== "1d"
      ? intradayIndicator(expr, cache, offset)
      : shift(current, offset);
  cache.set(key, series);
  return series;
};

const indicatorKey = (expr: StrategyIndicatorExpr): string =>
  `${expr.name}:${expr.length}:${expr.source}${expr.timeframe === undefined ? "" : `:${expr.timeframe}`}`;

const evaluateCurrent = (
  bars: BarColumns,
  expr: Exclude<LeafExpr, StrategyTrendIndicatorExpr>,
  cache: SeriesCache
): Float64Array => {
  const size = bars.c.length;
  if (expr.type === "price") return bars[FIELD_KEY[expr.field]];
  if (expr.type === "const") return new Float64Array(size).fill(expr.value);
  if (isSessionIndicator(expr)) return sessionIndicator(expr, cache);
  if (expr.timeframe !== undefined) {
    const key = indicatorKey(expr);
    const series =
      cache.get(key) ??
      (expr.timeframe === "1d"
        ? dailyIndicator(bars, expr, cache)
        : intradayIndicator(expr, cache, 0));
    cache.set(key, series);
    return series;
  }
  if (expr.length > size) {
    throw new InstantBacktestInputError(
      `${expr.name} length ${expr.length} is longer than the ${size} bars`
    );
  }
  const key = indicatorKey(expr);
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const source = bars[FIELD_KEY[expr.source]];
  const series = {
    adx: () => averageDirectionalIndex(bars, expr.length),
    atr: () => averageTrueRange(bars, expr.length),
    ema: () => exponentialMean(source, expr.length),
    highest: () => priorExtreme(source, expr.length, 1),
    lowest: () => priorExtreme(source, expr.length, -1),
    realizedVol: () => realizedVolatility(source, expr.length),
    rsi: () => relativeStrength(source, expr.length),
    rvol: () => {
      if (bars.v === undefined)
        throw new InstantBacktestInputError("rvol needs bar volume");
      return relativeVolumeAtTime(bars.t, bars.v, expr.length);
    },
    sma: () => rollingMean(source, expr.length),
    zscore: () => rollingZScore(source, expr.length),
  }[expr.name]();
  cache.set(key, series);
  return series;
};

/**
 * Values of an expression on each bar (NaN = not available). Leaves use the indicator cache; every
 * other node is memoized by its canonical JSON within one compile.
 */
export const evaluate = (
  context: ExprContext,
  expr: StrategyExpr
): Float64Array => {
  if (
    expr.type === "price" ||
    expr.type === "const" ||
    expr.type === "indicator"
  )
    return evaluateLeaf(context.bars, expr, context.cache);
  const key = `expr:${canonicalJson(expr)}`;
  const cached = context.cache.get(key);
  if (cached !== undefined) return cached;
  const values = evaluateTree(context, expr);
  context.cache.set(key, values);
  return values;
};

const finiteOrNaN = (value: number): number =>
  Number.isFinite(value) ? value : Number.NaN;

const MATH: Readonly<
  Record<
    Extract<StrategyExpr, { type: "math" }>["op"],
    (left: number, right: number) => number
  >
> = {
  add: (left, right) => left + right,
  div: (left, right) => left / right,
  mul: (left, right) => left * right,
  sub: (left, right) => left - right,
};

/** Sample standard deviation of the last `length` one-bar simple returns (NaN when one is missing). */
const returnDeviation = (
  values: Float64Array,
  length: number
): Float64Array => {
  const returns = new Float64Array(values.length).fill(Number.NaN);
  for (let index = 1; index < values.length; index += 1)
    returns[index] = finiteOrNaN(
      (values[index] as number) / (values[index - 1] as number) - 1
    );
  return rollingMoments(returns, length).deviation;
};

/**
 * a0 + a1 × x[t] by least squares of y[s] on x[s − lag] over the `length` bars s ending at t
 * (two-pass sums in bar order). NaN when a value is missing or the x window is flat.
 */
const regressionSeries = (
  y: Float64Array,
  x: Float64Array,
  length: number,
  lag: number
): Float64Array => {
  const out = new Float64Array(y.length).fill(Number.NaN);
  for (let index = length - 1 + lag; index < y.length; index += 1) {
    const first = index - length + 1;
    let sumX = 0;
    let sumY = 0;
    for (let at = first; at <= index; at += 1) {
      sumX += x[at - lag] as number;
      sumY += y[at] as number;
    }
    const current = x[index] as number;
    if (
      !(
        Number.isFinite(sumX) &&
        Number.isFinite(sumY) &&
        Number.isFinite(current)
      )
    )
      continue;
    const meanX = sumX / length;
    const meanY = sumY / length;
    let squares = 0;
    let products = 0;
    for (let at = first; at <= index; at += 1) {
      const deltaX = (x[at - lag] as number) - meanX;
      squares += deltaX * deltaX;
      products += deltaX * ((y[at] as number) - meanY);
    }
    if (!(squares > 0)) continue;
    const slope = products / squares;
    const intercept = meanY - slope * meanX;
    out[index] = finiteOrNaN(intercept + slope * current);
  }
  return out;
};

/**
 * Mean of the finite values at this and earlier bars in the UTC calendar month `monthsAhead` after
 * the bar's month; NaN with fewer than `minCount` values.
 */
const seasonalSeries = (
  values: Float64Array,
  t: Float64Array,
  monthsAhead: number,
  minCount: number
): Float64Array => {
  const out = new Float64Array(values.length).fill(Number.NaN);
  const sums = new Float64Array(12);
  const counts = new Float64Array(12);
  for (let index = 0; index < values.length; index += 1) {
    const month = new Date(t[index] as number).getUTCMonth();
    const value = values[index] as number;
    if (Number.isFinite(value)) {
      sums[month] = (sums[month] as number) + value;
      counts[month] = (counts[month] as number) + 1;
    }
    const target = (month + monthsAhead) % 12;
    const count = counts[target] as number;
    if (count >= minCount) out[index] = (sums[target] as number) / count;
  }
  return out;
};

const evaluateTree = (context: ExprContext, expr: TreeExpr): Float64Array => {
  const size = context.bars.c.length;
  switch (expr.type) {
    case "series":
      return shift(
        seriesValues(context.frame(), expr.series),
        expr.offset ?? 0
      );
    case "math": {
      const left = evaluate(context, expr.left);
      const right = evaluate(context, expr.right);
      const apply = MATH[expr.op];
      return Float64Array.from({ length: size }, (_, index) =>
        finiteOrNaN(apply(left[index] as number, right[index] as number))
      );
    }
    case "change": {
      const of = evaluate(context, expr.of);
      const offset = expr.offset ?? 0;
      const out = new Float64Array(size).fill(Number.NaN);
      for (let index = offset + expr.length; index < size; index += 1)
        out[index] = finiteOrNaN(
          (of[index - offset] as number) /
            (of[index - offset - expr.length] as number) -
            1
        );
      return out;
    }
    case "returnStdev":
      return returnDeviation(evaluate(context, expr.of), expr.length);
    case "regression":
      return regressionSeries(
        evaluate(context, expr.y),
        evaluate(context, expr.x),
        expr.length,
        expr.lag
      );
    default:
      return seasonalSeries(
        evaluate(context, expr.of),
        context.bars.t,
        expr.monthsAhead,
        expr.minCount
      );
  }
};

const compare = (op: StrategyCondition["op"], left: number, right: number) => {
  switch (op) {
    case ">":
    case "crossesAbove":
      return left > right;
    case ">=":
      return left >= right;
    case "<":
    case "crossesBelow":
      return left < right;
    default:
      return left <= right;
  }
};

/** 1 where `left op right` holds. A cross is true when the relation holds now but not on the previous bar. */
const compareSeries = (
  op: StrategyCondition["op"],
  left: Float64Array,
  right: Float64Array
): Uint8Array => {
  if (op === "breaksAbove" || op === "breaksBelow")
    return breakSeries(op, left, right);
  const out = new Uint8Array(left.length);
  const cross = op === "crossesAbove" || op === "crossesBelow";
  let previous = false;
  for (let index = 0; index < left.length; index += 1) {
    const now = compare(op, left[index] as number, right[index] as number);
    out[index] = (cross ? now && !previous : now) ? 1 : 0;
    previous = now;
  }
  return out;
};

/**
 * breaksAbove at bar i: left[i] > right[i] and left[i - 1] <= right[i] (the previous left against
 * the current right). breaksBelow: left[i] < right[i] and left[i - 1] >= right[i]. False at bar 0
 * and whenever a value is NaN.
 */
const breakSeries = (
  op: "breaksAbove" | "breaksBelow",
  left: Float64Array,
  right: Float64Array
): Uint8Array => {
  const out = new Uint8Array(left.length);
  for (let index = 1; index < left.length; index += 1) {
    const now = left[index] as number;
    const level = right[index] as number;
    const before = left[index - 1] as number;
    const fired =
      op === "breaksAbove"
        ? now > level && before <= level
        : now < level && before >= level;
    if (fired) out[index] = 1;
  }
  return out;
};

/**
 * oncePerLevel: drops a bar where the condition holds when the same right value (exact double)
 * already made it hold on an earlier bar. Changes `fired` in place.
 */
const oncePerLevel = (fired: Uint8Array, right: Float64Array): Uint8Array => {
  const levels = new Set<number>();
  for (let index = 0; index < fired.length; index += 1) {
    if (fired[index] !== 1) continue;
    const level = right[index] as number;
    if (levels.has(level)) fired[index] = 0;
    else levels.add(level);
  }
  return fired;
};

/** Boolean series of one condition on the bars. */
export const conditionSeries = (
  context: ExprContext,
  condition: StrategyCondition
): Uint8Array => {
  const left = evaluate(context, condition.left);
  const right = evaluate(context, condition.right);
  const fired = compareSeries(condition.op, left, right);
  return condition.oncePerLevel === true ? oncePerLevel(fired, right) : fired;
};

export const inSession = (
  t: number,
  session: NonNullable<StrategyDefinition["session"]>
): boolean => {
  const minute =
    ((Math.floor(t / MINUTE_MS) % MINUTES_PER_DAY) + MINUTES_PER_DAY) %
    MINUTES_PER_DAY;
  const start = minutesOf(session.startUtc);
  const end = minutesOf(session.endUtc);
  return start < end
    ? minute >= start && minute < end
    : minute >= start || minute < end;
};

/** One stored sector rotation point, reduced to what a filter needs. */

const seriesMask = (filter: SeriesFilter, context: ExprContext): Uint8Array => {
  const frame = context.frame();
  const series = dailySeries(frame.input, seriesId(filter.series, frame.input));
  if (series.values.length === 0) return new Uint8Array(frame.barDates.length);
  const { values } = series;
  const columns: BarColumns = {
    c: values,
    h: values,
    l: values,
    o: values,
    t: Float64Array.from(series.dates, (date) =>
      Date.parse(`${date}T00:00:00Z`)
    ),
  };
  // The condition reads the close only (no series expressions), so the frame is never read here.
  const own: ExprContext = {
    bars: columns,
    cache: new Map(),
    frame: context.frame,
  };
  const side = (expr: StrategyExpr) =>
    alignOn(frame, series, evaluate(own, expr), false);
  return compareSeries(
    filter.condition.op,
    side(filter.condition.left),
    side(filter.condition.right)
  );
};

/** Smallest gap between bars below this means intraday bars. */

const filterSeries = (
  t: Float64Array,
  filter: SectorQuadrantFilter,
  points: readonly SectorQuadrantPoint[],
  intraday: boolean
): Uint8Array => {
  const allowed = new Set<string>(filter.quadrants);
  const out = new Uint8Array(t.length);
  let next = 0;
  let quadrant: string | undefined;
  for (let index = 0; index < t.length; index += 1) {
    const date = new Date(t[index] as number).toISOString().slice(0, 10);
    while (next < points.length) {
      const point = points[next] as SectorQuadrantPoint;
      if (intraday ? point.date >= date : point.date > date) break;
      quadrant = point.quadrant;
      next += 1;
    }
    if (quadrant !== undefined && allowed.has(quadrant)) out[index] = 1;
  }
  return out;
};

export const filterMasks = (
  context: ExprContext,
  definition: StrategyDefinition,
  sectorQuadrants: SectorQuadrantSeries | undefined
): Uint8Array[] => {
  const filters = definition.filters ?? [];
  if (filters.length === 0) return [];
  const { bars } = context;
  const frame = context.frame();
  const { barDates, intraday } = frame;
  return filters.map((filter) => {
    switch (filter.type) {
      case "sectorQuadrant": {
        const points = sectorQuadrants?.[sectorQuadrantKey(filter)];
        if (points === undefined)
          throw new SectorQuadrantDataError(filter.sector, filter.timeframe);
        return filterSeries(bars.t, filter, points, intraday);
      }
      case "ivRank":
        return ivRankMask(filter, frame);
      case "vixTermStructure": {
        const ratio = termRatioSeries(frame.input);
        const on = alignOn(frame, ratio, ratio.values, true);
        return maskOf(barDates.length, (at) =>
          within(on[at] as number, filter.minRatio, filter.maxRatio)
        );
      }
      case "volRegime":
        return volRegimeMask(filter, frame);
      case "calendarWindow":
        // Fail closed: the UTC date of an intraday bar is not its exchange session.
        if (intraday)
          throw new StrategyUnsupportedError(
            STRATEGY_CALENDAR_INTRADAY_REFUSAL
          );
        return calendarMask(
          filter,
          bars.t.map((t) => Math.floor(t / DAY_MS))
        );
      default:
        return seriesMask(filter, context);
    }
  });
};
