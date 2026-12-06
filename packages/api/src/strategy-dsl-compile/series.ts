import {
  type BarColumns,
  InstantBacktestInputError,
  priorExtreme,
  rollingMean,
} from "../instant-backtest-engine.ts";
import {
  isNyseEarlyClose,
  isNyseTradingDay,
  weekday,
} from "../nyse-calendar.ts";
import {
  type CalendarWindowFilter,
  type IvRankFilter,
  resolveStrategySeries,
  STRATEGY_IV_INDEX,
  type StrategySeriesRef,
  type VolRegimeFilter,
} from "../strategy-dsl.ts";
import {
  STRATEGY_SERIES_MAX_FILL_DAYS,
  StrategySeriesDataError,
  type StrategySeriesInput,
} from "./errors.ts";
import { DAY_MS, HOUR_MS } from "./indicators.ts";

export type SeriesFrame = Readonly<{
  barDates: readonly string[];
  /** StrategySeriesInput.calendar and the calendar position of each bar, when given. */
  calendar: Readonly<{ at: Int32Array; dates: readonly string[] }> | undefined;
  input: StrategySeriesInput | undefined;
  intraday: boolean;
}>;

/** Evaluation state of one compile: the bars, the series cache and the (lazy) series frame. */

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

type DailySeries = Readonly<{ dates: readonly string[]; values: Float64Array }>;

/** The finite values of one context series, by date ascending. */
export const dailySeries = (
  input: StrategySeriesInput | undefined,
  id: string
): DailySeries => {
  const byDate = input?.context[id];
  if (byDate === undefined) throw new StrategySeriesDataError(id);
  const dates: string[] = [];
  for (const date of Object.keys(byDate).sort()) {
    if (!DATE_PATTERN.test(date))
      throw new InstantBacktestInputError(
        `Series ${id} has a date that is not YYYY-MM-DD: ${date}`
      );
    if (Number.isFinite(byDate[date])) dates.push(date);
  }
  return {
    dates,
    values: Float64Array.from(dates, (date) => byDate[date] as number),
  };
};

/**
 * The value of a daily series on each bar: the latest value dated on or before the bar date. A
 * daily value is known after its close, so an intraday bar uses only values dated before its date.
 * A value is carried for at most STRATEGY_SERIES_MAX_FILL_DAYS later bar dates without a newer
 * one (the carry restarts whenever a newer value becomes usable). `exact` (daily bars) needs a
 * value dated on the bar date itself; otherwise NaN.
 */
const alignSeries = (
  series: DailySeries,
  values: Float64Array,
  barDates: readonly string[],
  intraday: boolean,
  exact: boolean
): Float64Array => {
  const { dates } = series;
  const out = new Float64Array(barDates.length).fill(Number.NaN);
  let next = 0;
  let age = 0;
  let previousDate: string | undefined;
  for (let index = 0; index < barDates.length; index += 1) {
    const date = barDates[index] as string;
    const before = next;
    while (
      next < dates.length &&
      (intraday
        ? (dates[next] as string) < date
        : (dates[next] as string) <= date)
    )
      next += 1;
    if (next > before) age = 0;
    else if (date !== previousDate) age += 1;
    previousDate = date;
    if (next === 0 || age > STRATEGY_SERIES_MAX_FILL_DAYS) continue;
    if (exact && !intraday && dates[next - 1] !== date) continue;
    out[index] = values[next - 1] as number;
  }
  return out;
};

/** The series id a ref reads for the traded symbol (relative refs need a mapped symbol). */
export const seriesId = (
  ref: StrategySeriesRef,
  input: StrategySeriesInput | undefined
): string => {
  const symbol = input?.symbol;
  const id = resolveStrategySeries(ref, symbol);
  if (id !== undefined) return id;
  throw new InstantBacktestInputError(
    symbol === undefined
      ? `${ref} needs the traded symbol`
      : `${ref} has no series for ${symbol}`
  );
};

/** Calendar position of each bar date; the calendar must be ascending dates holding every bar date. */
const calendarPositions = (
  dates: readonly string[],
  barDates: readonly string[]
): Int32Array => {
  const positions = new Map<string, number>();
  dates.forEach((date, index) => {
    if (
      !DATE_PATTERN.test(date) ||
      (index > 0 && date <= (dates[index - 1] as string))
    )
      throw new InstantBacktestInputError(
        `The calendar must hold ascending YYYY-MM-DD dates without repeats: ${date}`
      );
    positions.set(date, index);
  });
  return Int32Array.from(barDates, (date) => {
    const at = positions.get(date);
    if (at === undefined)
      throw new InstantBacktestInputError(
        `Bar date ${date} is not in the calendar`
      );
    return at;
  });
};

export const seriesFrame = (
  bars: BarColumns,
  input: StrategySeriesInput | undefined
): SeriesFrame => {
  const barDates = Array.from(bars.t, (t) =>
    new Date(t).toISOString().slice(0, 10)
  );
  const dates = input?.calendar;
  return {
    barDates,
    calendar:
      dates === undefined
        ? undefined
        : { at: calendarPositions(dates, barDates), dates },
    input,
    intraday: isIntraday(bars.t),
  };
};

/** alignSeries on the bar dates, or on the calendar and then read at the bar dates. */
export const alignOn = (
  frame: SeriesFrame,
  series: DailySeries,
  values: Float64Array,
  exact: boolean
): Float64Array => {
  const { calendar } = frame;
  if (calendar === undefined)
    return alignSeries(series, values, frame.barDates, frame.intraday, exact);
  const aligned = alignSeries(
    series,
    values,
    calendar.dates,
    frame.intraday,
    exact
  );
  return Float64Array.from(calendar.at, (at) => aligned[at] as number);
};

/** The value of a series ref on each bar, aligned like the series filter (carried, not exact). */
export const seriesValues = (
  frame: SeriesFrame,
  ref: StrategySeriesRef
): Float64Array => {
  const series = dailySeries(frame.input, seriesId(ref, frame.input));
  return alignOn(frame, series, series.values, false);
};

/** 100 × (v − min) / (max − min) over the `length` values ending at each value; NaN when flat. */
export const ivRankSeries = (
  values: Float64Array,
  length: number
): Float64Array => {
  const highest = priorExtreme(values, length - 1, 1);
  const lowest = priorExtreme(values, length - 1, -1);
  const out = new Float64Array(values.length).fill(Number.NaN);
  for (let index = length - 1; index < values.length; index += 1) {
    const value = values[index] as number;
    const high = Math.max(highest[index] as number, value);
    const low = Math.min(lowest[index] as number, value);
    if (high > low) out[index] = (100 * (value - low)) / (high - low);
  }
  return out;
};

/** VIX / VIX3M on the dates where both have a value (and VIX3M is above 0). */
export const termRatioSeries = (
  input: StrategySeriesInput | undefined
): DailySeries => {
  const vix = dailySeries(input, "VIX");
  const vix3m = dailySeries(input, "VIX3M");
  const dates: string[] = [];
  const ratios: number[] = [];
  let other = 0;
  vix.dates.forEach((date, index) => {
    while (other < vix3m.dates.length && (vix3m.dates[other] as string) < date)
      other += 1;
    const denominator = vix3m.values[other] as number;
    if (vix3m.dates[other] !== date || !(denominator > 0)) return;
    dates.push(date);
    ratios.push((vix.values[index] as number) / denominator);
  });
  return { dates, values: Float64Array.from(ratios) };
};

/** True when `value` is a number in [min, max]; a missing bound is open. */
export const within = (
  value: number,
  min: number | undefined,
  max: number | undefined
): boolean =>
  !Number.isNaN(value) &&
  (min === undefined || value >= min) &&
  (max === undefined || value <= max);

export const maskOf = (
  size: number,
  pass: (index: number) => boolean
): Uint8Array =>
  Uint8Array.from({ length: size }, (_, index) => (pass(index) ? 1 : 0));

const NEW_YORK_PARTS = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  hour: "numeric",
  hourCycle: "h23",
  minute: "numeric",
  month: "numeric",
  second: "numeric",
  timeZone: "America/New_York",
  year: "numeric",
});

/** New York wall clock minus UTC, in milliseconds, at a whole-second instant. */
const newYorkOffsetMs = (instant: number): number => {
  const parts = new Map<string, number>(
    NEW_YORK_PARTS.formatToParts(instant).map((part) => [
      part.type,
      Number(part.value),
    ])
  );
  return (
    Date.UTC(
      parts.get("year") as number,
      (parts.get("month") as number) - 1,
      parts.get("day") as number,
      parts.get("hour") as number,
      parts.get("minute") as number,
      parts.get("second") as number
    ) - instant
  );
};

/**
 * Instant of a New York wall-clock time (minutes after midnight, in market hours) on the New York
 * calendar date `day`. The offset is read five hours later on the UTC clock, which is the same
 * New York day after the 02:00 clock change, so it holds in summer and winter time.
 */
const newYorkInstant = (day: number, minutes: number): Date => {
  const wall = day * DAY_MS + minutes * 60_000;
  return new Date(wall - newYorkOffsetMs(wall + 5 * 3_600_000));
};

/**
 * Regular NYSE session of the New York calendar date `day` (UTC day number), null when the day is
 * not a trading day. Open 09:30 New York time; close 16:00, or 13:00 on an early close: 3 July,
 * the day after Thanksgiving and 24 December.
 */
export const nyseSession = (
  day: number
): { open: Date; close: Date; earlyClose: boolean } | null => {
  if (!isNyseTradingDay(day)) return null;
  const earlyClose = isNyseEarlyClose(day);
  return {
    close: newYorkInstant(day, earlyClose ? 13 * 60 : 16 * 60),
    earlyClose,
    open: newYorkInstant(day, 9 * 60 + 30),
  };
};

/** First and last UTC day number of the month holding `day`, and its month (1 to 12). */
const monthOf = (
  day: number
): Readonly<{ first: number; last: number; month: number }> => {
  const date = new Date(day * DAY_MS);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  return {
    first: Date.UTC(year, month, 1) / DAY_MS,
    last: Date.UTC(year, month + 1, 1) / DAY_MS - 1,
    month: month + 1,
  };
};

/**
 * 1 on daily bars inside the calendar window (see CalendarWindowFilterSchema). Trading days come
 * from the NYSE holiday rules, not from the bars; a bar on a day that does not trade is outside
 * the turnOfMonth and opexWeek windows.
 */
export const calendarMask = (
  filter: CalendarWindowFilter,
  days: Float64Array
): Uint8Array => {
  const count = (from: number, to: number): number => {
    let total = 0;
    for (let day = from; day <= to; day += 1)
      if (isNyseTradingDay(day)) total += 1;
    return total;
  };
  return maskOf(days.length, (index) => {
    const day = days[index] as number;
    const month = monthOf(day);
    if (filter.window === "months") return filter.months.includes(month.month);
    if (!isNyseTradingDay(day)) return false;
    if (filter.window === "turnOfMonth")
      return (
        -count(day, month.last) >= filter.fromDay ||
        count(month.first, day) <= filter.toDay
      );
    const thirdFriday = month.first + ((5 - weekday(month.first) + 7) % 7) + 14;
    let expiry = thirdFriday;
    while (!isNyseTradingDay(expiry)) expiry -= 1;
    let start = thirdFriday - 5; // the Sunday before the week
    while (!isNyseTradingDay(start)) start -= 1;
    return day >= start && day <= expiry;
  });
};

/** ivRank mask: the traded symbol's IV index rank on the bar date is within [min, max]. */
export const ivRankMask = (
  filter: IvRankFilter,
  frame: SeriesFrame
): Uint8Array => {
  const { input } = frame;
  const symbol = input?.symbol;
  if (symbol === undefined)
    throw new InstantBacktestInputError("ivRank needs the traded symbol");
  if (!Object.hasOwn(STRATEGY_IV_INDEX, symbol))
    throw new InstantBacktestInputError(
      `ivRank has no implied-volatility index for ${symbol}`
    );
  const index = dailySeries(input, STRATEGY_IV_INDEX[symbol] as string);
  const rank = alignOn(
    frame,
    index,
    ivRankSeries(index.values, filter.length),
    true
  );
  return maskOf(frame.barDates.length, (at) =>
    within(rank[at] as number, filter.min, filter.max)
  );
};

/** volRegime mask: VIX, VIX / VIX3M and the SPY trend on the bar date. */
export const volRegimeMask = (
  filter: VolRegimeFilter,
  frame: SeriesFrame
): Uint8Array => {
  const { input } = frame;
  const vix = dailySeries(input, "VIX");
  const ratio = termRatioSeries(input);
  const spy = dailySeries(input, "SPY");
  const average = rollingMean(spy.values, filter.trendLength);
  const trend = spy.values.map((close, index) =>
    close > (average[index] as number) ? 1 : 0
  );
  const vixOn = alignOn(frame, vix, vix.values, true);
  const ratioOn = alignOn(frame, ratio, ratio.values, true);
  const trendOn = alignOn(frame, spy, trend, true);
  return maskOf(
    frame.barDates.length,
    (at) =>
      (vixOn[at] as number) <= filter.maxVix &&
      (ratioOn[at] as number) <= filter.maxTermRatio &&
      trendOn[at] === 1
  );
};

/** series mask: the condition evaluated on the series, each side aligned to the bars. */

const INTRADAY_GAP_MS = 20 * HOUR_MS;

export const isIntraday = (t: Float64Array): boolean => {
  for (let index = 1; index < t.length; index += 1) {
    if ((t[index] as number) - (t[index - 1] as number) < INTRADAY_GAP_MS)
      return true;
  }
  return false;
};

/**
 * 1 on bars where the filter passes. A point is known after its period closes, so a daily or
 * weekly bar (signal at its close) may use a point of the same date, and an intraday bar uses only
 * points dated before its date. No usable point means 0 (no entry).
 */
