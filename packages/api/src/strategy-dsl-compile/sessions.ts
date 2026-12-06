import {
  alphaTrend,
  chandelierExit,
  supertrend,
} from "@darkfactory/shared/indicators";
import {
  type BarColumns,
  InstantBacktestInputError,
} from "../instant-backtest-engine.ts";
import {
  STRATEGY_INTRADAY_DAILY_REFUSAL,
  type StrategyExpr,
  type StrategyIntraday,
  type StrategyTrendIndicatorExpr,
  strategyIntradayGridRefusal,
} from "../strategy-dsl.ts";
import { StrategyUnsupportedError } from "./errors.ts";
import {
  DAY_MS,
  HOUR_MS,
  type IntradaySessions,
  MINUTE_MS,
  minutesOf,
  newYorkOffset,
} from "./indicators.ts";
import type { SeriesFrame } from "./series.ts";

export type SeriesCache = Map<string, Float64Array>;
export type LeafExpr = Extract<
  StrategyExpr,
  { type: "price" | "const" | "indicator" }
>;
export type TreeExpr = Exclude<StrategyExpr, LeafExpr>;

/** What series expressions and filters read: the bar dates and the series input. */

export type ExprContext = Readonly<{
  bars: BarColumns;
  cache: SeriesCache;
  frame: () => SeriesFrame;
}>;

// Indicator timeframe "1d" (strategy-dsl.ts STRATEGY_INDICATOR_TIMEFRAMES).

/** A session day starts at 17:00 New York: the day key is the New York date of t + 7 hours. */
const SESSION_DAY_SHIFT_MS = 7 * HOUR_MS;

/** Daily bars built from the signal bars, and the daily index of every signal bar. */
type SessionDays = Readonly<{ bars: BarColumns; day: Int32Array }>;

/**
 * Daily bars of the signal bars: one per session day (New York date of t + 7 hours, so US
 * regular-hours bars keep their date and FX or futures days start at 17:00 New York). Daily bar =
 * first open, highest high, lowest low, last close and summed volume (when present) of its signal
 * bars; its time is the time of its first signal bar. Input is chronological.
 */
export const sessionDailyBars = (bars: BarColumns): SessionDays => {
  const size = bars.c.length;
  const offsets = new Map<number, number>();
  const day = new Int32Array(size);
  const t: number[] = [];
  const o: number[] = [];
  const h: number[] = [];
  const l: number[] = [];
  const c: number[] = [];
  const v: number[] = [];
  let key = Number.NaN;
  for (let index = 0; index < size; index += 1) {
    const shifted = (bars.t[index] as number) + SESSION_DAY_SHIFT_MS;
    const next = Math.floor(
      (shifted + newYorkOffset(shifted, offsets)) / DAY_MS
    );
    const high = bars.h[index] as number;
    const low = bars.l[index] as number;
    const volume = bars.v === undefined ? 0 : (bars.v[index] as number);
    if (next === key) {
      const last = c.length - 1;
      if (high > (h[last] as number)) h[last] = high;
      if (low < (l[last] as number)) l[last] = low;
      v[last] = (v[last] as number) + volume;
    } else {
      key = next;
      t.push(bars.t[index] as number);
      o.push(bars.o[index] as number);
      h.push(high);
      l.push(low);
      v.push(volume);
      c.push(0);
    }
    c[c.length - 1] = bars.c[index] as number;
    day[index] = c.length - 1;
  }
  return {
    bars: {
      c: Float64Array.from(c),
      h: Float64Array.from(h),
      l: Float64Array.from(l),
      o: Float64Array.from(o),
      t: Float64Array.from(t),
      ...(bars.v === undefined ? {} : { v: Float64Array.from(v) }),
    },
    day,
  };
};

export const sessionDays = new WeakMap<SeriesCache, SessionDays>();

/**
 * Indicator on daily bars, mapped to the signal bars without look-ahead: a bar of day D reads
 * highest and lowest at day D (their window is the days before D) and every other indicator at day
 * D - 1, the last completed day (NaN on the first day).
 */

const mostCommonGap = (gaps: ReadonlyMap<number, number>): number => {
  let duration = Number.NaN;
  let most = 0;
  for (const [gap, count] of gaps) {
    if (count > most || (count === most && gap < duration)) {
      duration = gap;
      most = count;
    }
  }
  return duration;
};

/**
 * Regular-session layout of the bars, or undefined when no two bars share a New York date (daily
 * or longer bars). A bar is regular when it opens at or after `open` and closes at or before
 * `close` (New York time; the close time uses the offset at the bar's open).
 */
export const intradaySessions = (
  bars: BarColumns,
  intraday: StrategyIntraday
): IntradaySessions | undefined => {
  const size = bars.t.length;
  const offsets = new Map<number, number>();
  const day = new Float64Array(size);
  const local = new Float64Array(size);
  const gaps = new Map<number, number>();
  for (let index = 0; index < size; index += 1) {
    const t = bars.t[index] as number;
    const shifted = t + newYorkOffset(t, offsets);
    const date = Math.floor(shifted / DAY_MS);
    day[index] = date;
    local[index] = shifted - date * DAY_MS;
    if (index > 0 && date === day[index - 1]) {
      const gap = t - (bars.t[index - 1] as number);
      if (gap > 0) gaps.set(gap, (gaps.get(gap) ?? 0) + 1);
    }
  }
  const duration = mostCommonGap(gaps);
  if (Number.isNaN(duration)) return undefined;
  const openMs = minutesOf(intraday.open) * MINUTE_MS;
  const closeLimit = minutesOf(intraday.close) * MINUTE_MS;
  const closeMs = new Float64Array(size);
  const session = new Int32Array(size).fill(-1);
  const last = new Uint8Array(size);
  const dayOpen: number[] = [];
  const dayClose: number[] = [];
  let lastDay = Number.NaN;
  let lastIndex = -1;
  for (let index = 0; index < size; index += 1) {
    const close = (local[index] as number) + duration;
    closeMs[index] = close;
    if (!((local[index] as number) >= openMs && close <= closeLimit)) continue;
    if (day[index] !== lastDay) {
      if (lastIndex >= 0) last[lastIndex] = 1;
      lastDay = day[index] as number;
      dayOpen.push(bars.o[index] as number);
      dayClose.push(Number.NaN);
    }
    session[index] = dayOpen.length - 1;
    dayClose[dayClose.length - 1] = bars.c[index] as number;
    lastIndex = index;
  }
  if (lastIndex >= 0) last[lastIndex] = 1;
  return {
    bars,
    closeMs,
    dayClose: Float64Array.from(dayClose),
    dayOpen: Float64Array.from(dayOpen),
    duration,
    last,
    openMs,
    session,
  };
};

/** 1 on the bars where an intraday block allows an entry signal, and where exit conditions count. */
export type IntradayGates = Readonly<{ entry: Uint8Array; exit: Uint8Array }>;

/**
 * Gates of the intraday block: exits on regular bars of the exit grid (exitEvery, else the
 * decision grid, else every regular bar); entries on regular bars of the decision grid (every
 * regular bar without decisionEvery) when the close time is in [entryFrom, entryTo] and the bar is
 * not the last regular bar of its session day.
 */
export const intradayGates = (
  sessions: IntradaySessions,
  intraday: StrategyIntraday
): IntradayGates => {
  const size = sessions.session.length;
  const from = minutesOf(intraday.entryFrom) * MINUTE_MS;
  const to = minutesOf(intraday.entryTo) * MINUTE_MS;
  const onGrid = (close: number, every: number | undefined): boolean =>
    every === undefined ||
    (close - sessions.openMs) % (every * MINUTE_MS) === 0;
  const exitEvery = intraday.exitEvery ?? intraday.decisionEvery;
  const entry = new Uint8Array(size);
  const exit = new Uint8Array(size);
  for (let index = 0; index < size; index += 1) {
    if ((sessions.session[index] as number) < 0) continue;
    const close = sessions.closeMs[index] as number;
    if (onGrid(close, exitEvery)) exit[index] = 1;
    if (
      onGrid(close, intraday.decisionEvery) &&
      close >= from &&
      close <= to &&
      sessions.last[index] === 0
    )
      entry[index] = 1;
  }
  return { entry, exit };
};

/** vwap of each regular bar since the first regular bar of its session day. */
export const vwapSeries = (sessions: IntradaySessions): Float64Array => {
  const { bars, session } = sessions;
  const out = new Float64Array(session.length).fill(Number.NaN);
  let current = -1;
  let priced = 0;
  let volume = 0;
  let typicalSum = 0;
  let count = 0;
  for (let index = 0; index < session.length; index += 1) {
    const day = session[index] as number;
    if (day < 0) continue;
    if (day !== current) {
      current = day;
      priced = 0;
      volume = 0;
      typicalSum = 0;
      count = 0;
    }
    const typical =
      ((bars.h[index] as number) +
        (bars.l[index] as number) +
        (bars.c[index] as number)) /
      3;
    const traded = bars.v === undefined ? 0 : (bars.v[index] as number);
    priced += typical * traded;
    volume += traded;
    typicalSum += typical;
    count += 1;
    // No volume (or not a number) yet: the running mean of the typical prices.
    out[index] = volume > 0 ? priced / volume : typicalSum / count;
  }
  return out;
};

/** sessionReturn (see STRATEGY_SESSION_INDICATORS): NaN before `to` and when a price is missing. */
export const sessionReturnSeries = (
  sessions: IntradaySessions,
  from: string,
  to: string
): Float64Array => {
  const { bars, closeMs, dayClose, dayOpen, session } = sessions;
  const timed = from !== "prevClose" && from !== "open";
  if (timed) alignToGrid("sessionReturn from", from, minutesOf(from), sessions);
  alignToGrid("sessionReturn to", to, minutesOf(to), sessions);
  const toMs = minutesOf(to) * MINUTE_MS;
  const fromMs = timed ? minutesOf(from) * MINUTE_MS : Number.NaN;
  const target = new Float64Array(dayOpen.length).fill(Number.NaN);
  const anchor = new Float64Array(dayOpen.length).fill(Number.NaN);
  for (let day = 0; day < dayOpen.length; day += 1) {
    if (from === "open") anchor[day] = dayOpen[day] as number;
    else if (from === "prevClose" && day > 0)
      anchor[day] = dayClose[day - 1] as number;
  }
  for (let index = 0; index < session.length; index += 1) {
    const day = session[index] as number;
    if (day < 0) continue;
    if (closeMs[index] === toMs) target[day] = bars.c[index] as number;
    if (closeMs[index] === fromMs) anchor[day] = bars.c[index] as number;
  }
  const out = new Float64Array(session.length).fill(Number.NaN);
  for (let index = 0; index < session.length; index += 1) {
    const day = session[index] as number;
    if (day < 0 || (closeMs[index] as number) < toMs) continue;
    out[index] = (target[day] as number) / (anchor[day] as number) - 1;
  }
  return out;
};

/** noiseBand (see STRATEGY_SESSION_INDICATORS); today's move never enters its own sigma. */
export const noiseBandSeries = (
  sessions: IntradaySessions,
  band: "upper" | "lower",
  length: number,
  multiple: number
): Float64Array => {
  const { bars, closeMs, dayClose, dayOpen, openMs, session } = sessions;
  const moves = new Map<number, number[]>();
  const out = new Float64Array(session.length).fill(Number.NaN);
  for (let index = 0; index < session.length; index += 1) {
    const day = session[index] as number;
    if (day < 0) continue;
    const slot = (closeMs[index] as number) - openMs;
    let history = moves.get(slot);
    if (history === undefined) {
      history = [];
      moves.set(slot, history);
    }
    let sigma = Number.NaN;
    if (history.length >= length) {
      let sum = 0;
      for (let at = history.length - length; at < history.length; at += 1)
        sum += history[at] as number;
      sigma = sum / length;
    }
    const open = dayOpen[day] as number;
    const previous = day > 0 ? (dayClose[day - 1] as number) : Number.NaN;
    out[index] =
      band === "upper"
        ? Math.max(open, previous) * (1 + multiple * sigma)
        : Math.min(open, previous) * (1 - multiple * sigma);
    history.push(Math.abs((bars.c[index] as number) / open - 1));
  }
  return out;
};

/** Refuses (STRATEGY_INTRADAY_GRID_MISALIGNED) `minutes` that are not whole bar durations. */
export const alignToGrid = (
  field: string,
  value: string | number,
  minutes: number,
  sessions: IntradaySessions
): void => {
  if ((minutes * MINUTE_MS) % sessions.duration !== 0)
    throw new StrategyUnsupportedError(
      strategyIntradayGridRefusal(field, value, sessions.duration)
    );
};

export const sessionLayouts = new WeakMap<SeriesCache, IntradaySessions>();

/**
 * Lays out the sessions of an intraday block for the session indicators read through `cache`.
 * Refuses bars without two bars on one New York date (STRATEGY_INTRADAY_DAILY_UNSUPPORTED), and
 * open, close, entryFrom, entryTo, decisionEvery or exitEvery that are not whole multiples of the bar
 * duration (STRATEGY_INTRADAY_GRID_MISALIGNED; times in minutes since midnight New York).
 */
export const attachSessions = (
  bars: BarColumns,
  intraday: StrategyIntraday,
  cache: SeriesCache
): IntradaySessions => {
  const sessions = intradaySessions(bars, intraday);
  if (sessions === undefined)
    throw new StrategyUnsupportedError(STRATEGY_INTRADAY_DAILY_REFUSAL);
  for (const field of ["open", "close", "entryFrom", "entryTo"] as const)
    alignToGrid(field, intraday[field], minutesOf(intraday[field]), sessions);
  for (const field of ["decisionEvery", "exitEvery"] as const) {
    const every = intraday[field];
    if (every !== undefined) alignToGrid(field, every, every, sessions);
  }
  sessionLayouts.set(cache, sessions);
  return sessions;
};

// Indicator timeframes "5m" and "15m" (strategy-dsl.ts STRATEGY_INDICATOR_TIMEFRAMES).

/** Bucket bars and, for every signal bar, the index of the bucket it reads (-1: none yet). */
type IndicatorBuckets = Readonly<{ bars: BarColumns; read: Int32Array }>;

/**
 * Buckets of `minutes` over the regular-session bars of `sessions`, the completed-bar rule of
 * services/research/strategies/trend_trio/rules.py `buckets`: consecutive regular bars with the
 * same key floor(t / period) (t = bar open in UTC ms, period = minutes in ms) form one bucket bar
 * (first open, highest high, lowest low, last close, summed volume; time of its first bar) that
 * ends at (key + 1) × period. Every signal bar (regular or not) opens at t, closes at t + the bar
 * duration and reads the newest bucket whose end is at or before that close.
 */
export const indicatorBuckets = (
  sessions: IntradaySessions,
  minutes: number
): IndicatorBuckets => {
  const { bars, duration, session } = sessions;
  const period = minutes * MINUTE_MS;
  const t: number[] = [];
  const o: number[] = [];
  const h: number[] = [];
  const l: number[] = [];
  const c: number[] = [];
  const v: number[] = [];
  const end: number[] = [];
  let key = Number.NaN;
  for (let index = 0; index < bars.t.length; index += 1) {
    if ((session[index] as number) < 0) continue;
    const start = bars.t[index] as number;
    const next = Math.floor(start / period);
    const high = bars.h[index] as number;
    const low = bars.l[index] as number;
    const volume = bars.v === undefined ? 0 : (bars.v[index] as number);
    if (next === key) {
      const last = c.length - 1;
      if (high > (h[last] as number)) h[last] = high;
      if (low < (l[last] as number)) l[last] = low;
      v[last] = (v[last] as number) + volume;
    } else {
      key = next;
      t.push(start);
      o.push(bars.o[index] as number);
      h.push(high);
      l.push(low);
      v.push(volume);
      c.push(0);
      end.push((next + 1) * period);
    }
    c[c.length - 1] = bars.c[index] as number;
  }
  const read = new Int32Array(bars.t.length);
  let newest = -1;
  for (let index = 0; index < read.length; index += 1) {
    const close = (bars.t[index] as number) + duration;
    while (newest + 1 < end.length && (end[newest + 1] as number) <= close)
      newest += 1;
    read[index] = newest;
  }
  return {
    bars: {
      c: Float64Array.from(c),
      h: Float64Array.from(h),
      l: Float64Array.from(l),
      o: Float64Array.from(o),
      t: Float64Array.from(t),
      ...(bars.v === undefined ? {} : { v: Float64Array.from(v) }),
    },
    read,
  };
};

/** supertrend, alphaTrend or chandelierExit on `bars` (kernels of @darkfactory/shared/indicators). */
export const trendSeries = (
  bars: BarColumns,
  expr: StrategyTrendIndicatorExpr
): Float64Array => {
  if (expr.name === "supertrend")
    return supertrend(bars.h, bars.l, bars.c, expr.length, expr.multiple)[
      expr.output
    ];
  if (expr.name === "chandelierExit")
    return chandelierExit(bars.h, bars.l, bars.c, expr.length, expr.multiple)[
      expr.output
    ];
  if (expr.momentum === "mfi" && bars.v === undefined)
    throw new InstantBacktestInputError(
      "alphaTrend momentum mfi needs bar volume; use momentum rsi"
    );
  return alphaTrend(
    bars.h,
    bars.l,
    bars.c,
    bars.v ?? null,
    expr.length,
    expr.multiple,
    expr.momentum
  )[expr.output];
};

/**
 * Indicator on 5m or 15m buckets (indicatorBuckets) of the intraday block's regular bars, `offset`
 * buckets ago, mapped to the signal bars by the completed-bar rule (NaN while no bucket is
 * readable). highest and lowest include the bucket read (their window is the `length` buckets
 * ending at it), as a 1d highest includes the last completed day. A bucket length that is not a
 * whole multiple of the bar duration is refused (STRATEGY_INTRADAY_GRID_MISALIGNED).
 */
