import { inferAnchoredVwapTimeZone } from "./anchored-vwap.ts";
import { valueAt } from "./indicator-math.ts";

// Shared pure math & structural primitives for Vertex chart structure studies.
// Every helper is causal: a value at bar i never depends on bars after i, except
// for swing pivots, which exist only once `rightBars` later bars confirm them.
// Display and research only: never trading authority or order inputs.

export type StructureBar = Readonly<{
  id: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}>;

export type SwingKind = "high" | "low";

export type SwingPivot = Readonly<{
  kind: SwingKind;
  barIndex: number;
  timestamp: number;
  price: number;
}>;

export type ResampledBar = Readonly<{
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  timestamp: number;
  startIndex: number;
  endIndex: number;
  highIndex: number;
  lowIndex: number;
}>;

/**
 * One higher timeframe: its label, the bucket number of a time, and the clock
 * that time is read from. `session` is the wall clock with the day of a 24-hour
 * market starting at its 17:00 New York roll.
 */
export type HigherTimeframe = Readonly<{
  label: string;
  clock: "utc" | "wall" | "session";
  bucketOf: (clockMs: number) => number;
}>;

export type TimeframePlan = Readonly<{
  ltf: string;
  mtf: HigherTimeframe;
  htf: HigherTimeframe;
}>;

/** Checked array access for in-bounds loops (mirrors indicator-math valueAt). */
export const itemAt = <T>(items: readonly T[], index: number): T => {
  const item = items[index];
  if (item === undefined)
    throw new RangeError(`Structure input is undefined at index ${index}`);
  return item;
};

export const isFiniteCandle = (bar: StructureBar): boolean =>
  Number.isFinite(bar.timestamp) &&
  Number.isFinite(bar.open) &&
  Number.isFinite(bar.high) &&
  Number.isFinite(bar.low) &&
  Number.isFinite(bar.close) &&
  bar.high >= bar.low &&
  bar.open >= bar.low &&
  bar.open <= bar.high &&
  bar.close >= bar.low &&
  bar.close <= bar.high;

export const allFiniteCandles = (candles: readonly StructureBar[]): boolean =>
  candles.length > 0 && candles.every(isFiniteCandle);

export const positiveVolume = (volume: number | undefined): number =>
  typeof volume === "number" && Number.isFinite(volume) && volume > 0
    ? volume
    : 0;

export const medianNumber = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = itemAt(sorted, mid);
  if (sorted.length % 2 === 1) return upper;
  return (itemAt(sorted, mid - 1) + upper) / 2;
};

const trueRangeAt = (
  candles: readonly StructureBar[],
  index: number
): number => {
  const bar = itemAt(candles, index);
  if (index === 0) return bar.high - bar.low;
  const prevClose = itemAt(candles, index - 1).close;
  return Math.max(bar.high, prevClose) - Math.min(bar.low, prevClose);
};

/**
 * Wilder ATR with a causal warm-up: the first `length` bars use the mean true
 * range so far, so every bar has a scale and no later bar can change it.
 */
export const volatilityScale = (
  candles: readonly StructureBar[],
  length = 14
): readonly number[] => {
  const out: number[] = [];
  let value = 0;
  for (let i = 0; i < candles.length; i += 1) {
    const span = Math.min(i + 1, length);
    value += (trueRangeAt(candles, i) - value) / span;
    out.push(value);
  }
  return out;
};

const isSwingExtreme = (
  candles: readonly StructureBar[],
  index: number,
  leftBars: number,
  rightBars: number,
  kind: SwingKind
): boolean => {
  const center = itemAt(candles, index);
  const target = kind === "high" ? center.high : center.low;
  for (let j = index - leftBars; j < index; j += 1) {
    const prev = itemAt(candles, j);
    if (kind === "high" ? target <= prev.high : target >= prev.low)
      return false;
  }
  for (let j = index + 1; j <= index + rightBars; j += 1) {
    const next = itemAt(candles, j);
    if (kind === "high" ? target < next.high : target > next.low) return false;
  }
  return true;
};

/**
 * Fractal swing pivot detector.
 * A swing high requires strictly higher than `leftBars` preceding highs and
 * greater-or-equal than `rightBars` following highs (deterministic on ties).
 */
export const detectSwingPivots = (
  candles: readonly StructureBar[],
  leftBars = 2,
  rightBars = 2
): readonly SwingPivot[] => {
  if (
    leftBars < 1 ||
    rightBars < 1 ||
    candles.length < leftBars + rightBars + 1
  )
    return [];

  const pivots: SwingPivot[] = [];
  const last = candles.length - rightBars;
  for (let i = leftBars; i < last; i += 1) {
    const bar = itemAt(candles, i);
    if (isSwingExtreme(candles, i, leftBars, rightBars, "high")) {
      pivots.push({
        barIndex: i,
        kind: "high",
        price: bar.high,
        timestamp: bar.timestamp,
      });
    }
    if (isSwingExtreme(candles, i, leftBars, rightBars, "low")) {
      pivots.push({
        barIndex: i,
        kind: "low",
        price: bar.low,
        timestamp: bar.timestamp,
      });
    }
  }
  return pivots;
};

const aggregateBucket = (
  candles: readonly StructureBar[],
  start: number,
  end: number
): ResampledBar => {
  const first = itemAt(candles, start);
  const lastBar = itemAt(candles, end);
  let high = first.high;
  let low = first.low;
  let highIndex = start;
  let lowIndex = start;
  let volume = 0;
  for (let i = start; i <= end; i += 1) {
    const bar = itemAt(candles, i);
    if (bar.high > high) {
      high = bar.high;
      highIndex = i;
    }
    if (bar.low < low) {
      low = bar.low;
      lowIndex = i;
    }
    volume += positiveVolume(bar.volume);
  }
  return {
    close: lastBar.close,
    endIndex: end,
    high,
    highIndex,
    low,
    lowIndex,
    open: first.open,
    startIndex: start,
    timestamp: first.timestamp,
    volume,
  };
};

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const NEW_YORK_CLOCK = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  hour: "numeric",
  hourCycle: "h23",
  month: "numeric",
  timeZone: "America/New_York",
  year: "numeric",
});

const newYorkOffsetMs = (utcHourMs: number): number => {
  const clock = { day: 0, hour: 0, month: 0, year: 0 };
  for (const { type, value } of NEW_YORK_CLOCK.formatToParts(utcHourMs))
    if (type in clock) clock[type as keyof typeof clock] = Number(value);
  return (
    Date.UTC(clock.year, clock.month - 1, clock.day, clock.hour) - utcHourMs
  );
};

/** New York wall-clock milliseconds; one offset lookup per UTC hour. */
const newYorkClock = (utcTimes: readonly number[]): readonly number[] => {
  const offsets = new Map<number, number>();
  return utcTimes.map((utcMs) => {
    const hour = Math.floor(utcMs / HOUR_MS) * HOUR_MS;
    const offset = offsets.get(hour) ?? newYorkOffsetMs(hour);
    offsets.set(hour, offset);
    return utcMs + offset;
  });
};

const OVERNIGHT_START_HOUR = 20;
const OVERNIGHT_END_HOUR = 4;
const SESSION_ROLL_MS = 7 * HOUR_MS;

/**
 * Futures and forex trade through the night and start a new day at 17:00 New
 * York time, so Sunday evening belongs to Monday. Stocks, extended hours
 * included, never trade between 20:00 and 04:00.
 */
const sessionClock = (wall: readonly number[]): readonly number[] => {
  const tradesOvernight = wall.some((wallMs) => {
    const hour = (wallMs % DAY_MS) / HOUR_MS;
    return hour >= OVERNIGHT_START_HOUR || hour < OVERNIGHT_END_HOUR;
  });
  return tradesOvernight
    ? wall.map((wallMs) => wallMs + SESSION_ROLL_MS)
    : wall;
};

const clockTimes = (
  candles: readonly StructureBar[],
  clock: HigherTimeframe["clock"]
): readonly number[] => {
  const utc = candles.map((bar) => bar.timestamp);
  // Daily and longer bars are stamped at UTC midnight of their own date.
  if (clock === "utc" || inferAnchoredVwapTimeZone(candles) === "UTC")
    return utc;
  const wall = newYorkClock(utc);
  return clock === "session" ? sessionClock(wall) : wall;
};

/**
 * Resamples into calendar buckets (clock hours, trading days, weeks, months), so
 * loading more or less history never moves a bucket boundary. Only closed
 * buckets are returned: the last one stays open until a bar of the next bucket
 * arrives. Keeps the exact base `highIndex` and `lowIndex` for the overlays.
 */
export const resampleHigherTimeframe = (
  candles: readonly StructureBar[],
  timeframe: HigherTimeframe
): readonly ResampledBar[] => {
  const keys = clockTimes(candles, timeframe.clock).map(timeframe.bucketOf);
  const out: ResampledBar[] = [];
  let start = 0;
  for (let i = 1; i < candles.length; i += 1) {
    if (keys[i] === keys[start]) continue;
    out.push(aggregateBucket(candles, start, i - 1));
    start = i;
  }
  return out;
};

const everyMs =
  (span: number) =>
  (clockMs: number): number =>
    Math.floor(clockMs / span);
const everyMonths =
  (months: number) =>
  (clockMs: number): number => {
    const date = new Date(clockMs);
    return Math.floor(
      (date.getUTCFullYear() * 12 + date.getUTCMonth()) / months
    );
  };
// Epoch day 0 was a Thursday; the shift starts each week on Monday.
const weekOf = (clockMs: number): number =>
  Math.floor((clockMs / DAY_MS + 3) / 7);

// Hours and minutes start at the same moment in UTC and in New York.
const TIMEFRAMES = Object.freeze({
  "1D": { bucketOf: everyMs(DAY_MS), clock: "session", label: "1D" },
  "1h": { bucketOf: everyMs(HOUR_MS), clock: "utc", label: "1h" },
  "1M": { bucketOf: everyMonths(1), clock: "session", label: "1M" },
  "1W": { bucketOf: weekOf, clock: "session", label: "1W" },
  "1Y": { bucketOf: everyMonths(12), clock: "session", label: "1Y" },
  "3M": { bucketOf: everyMonths(3), clock: "session", label: "3M" },
  "4h": { bucketOf: everyMs(4 * HOUR_MS), clock: "wall", label: "4h" },
  "5m": { bucketOf: everyMs(5 * MINUTE_MS), clock: "utc", label: "5m" },
  "15m": { bucketOf: everyMs(15 * MINUTE_MS), clock: "utc", label: "15m" },
} satisfies Record<string, HigherTimeframe>);

const stepLabel = (step: number): string => {
  if (step <= 0) return "Base";
  if (step < HOUR_MS) return `${Number((step / MINUTE_MS).toFixed(1))}m`;
  if (step < DAY_MS) return `${Number((step / HOUR_MS).toFixed(1))}h`;
  if (step <= 2 * DAY_MS) return "1D";
  return step <= 10 * DAY_MS ? "1W" : "1M";
};

/** The two higher timeframes for the chart interval, from the median bar step. */
export const inferTimeframes = (
  candles: readonly StructureBar[]
): TimeframePlan => {
  const deltas: number[] = [];
  for (let i = 1; i < candles.length; i += 1) {
    const diff =
      itemAt(candles, i).timestamp - itemAt(candles, i - 1).timestamp;
    if (diff > 0) deltas.push(diff);
  }
  const step = medianNumber(deltas);
  const plan = (
    mtf: keyof typeof TIMEFRAMES,
    htf: keyof typeof TIMEFRAMES
  ): TimeframePlan => ({
    htf: TIMEFRAMES[htf],
    ltf: stepLabel(step),
    mtf: TIMEFRAMES[mtf],
  });
  if (step <= MINUTE_MS) return plan("5m", "15m");
  if (step <= 5 * MINUTE_MS) return plan("15m", "1h");
  if (step <= 15 * MINUTE_MS) return plan("1h", "4h");
  if (step <= HOUR_MS) return plan("4h", "1D");
  if (step < DAY_MS) return plan("1D", "1W");
  if (step <= 2 * DAY_MS) return plan("1W", "1M");
  if (step <= 10 * DAY_MS) return plan("1M", "3M");
  return plan("3M", "1Y");
};

const rsiFromAverages = (avgGain: number, avgLoss: number): number => {
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
};

/** Wilder's Relative Strength Index (0..100). */
export const rsiSeries = (
  closes: readonly number[],
  period = 14
): readonly (number | null)[] => {
  const n = closes.length;
  const out: (number | null)[] = Array.from({ length: n }, () => null);
  if (period < 1 || n <= period) return out;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i += 1) {
    const diff = valueAt(closes, i) - valueAt(closes, i - 1);
    if (diff > 0) gainSum += diff;
    else if (diff < 0) lossSum -= diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = rsiFromAverages(avgGain, avgLoss);

  for (let i = period + 1; i < n; i += 1) {
    const diff = valueAt(closes, i) - valueAt(closes, i - 1);
    avgGain = (avgGain * (period - 1) + (diff > 0 ? diff : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (diff < 0 ? -diff : 0)) / period;
    out[i] = rsiFromAverages(avgGain, avgLoss);
  }
  return out;
};

/** Commodity Channel Index: `(TP - SMA(TP)) / (0.015 * MeanDev)`. */
export const cciSeries = (
  candles: readonly StructureBar[],
  period = 20
): readonly (number | null)[] => {
  const n = candles.length;
  const out: (number | null)[] = Array.from({ length: n }, () => null);
  if (period < 2 || n < period) return out;

  const tp = candles.map((bar) => (bar.high + bar.low + bar.close) / 3);
  for (let i = period - 1; i < n; i += 1) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j += 1) sum += valueAt(tp, j);
    const mean = sum / period;
    let devSum = 0;
    for (let j = i - period + 1; j <= i; j += 1)
      devSum += Math.abs(valueAt(tp, j) - mean);
    const meanDev = devSum / period;
    out[i] = meanDev === 0 ? 0 : (valueAt(tp, i) - mean) / (0.015 * meanDev);
  }
  return out;
};

/**
 * On-Balance Volume series. Returns `null` when volume is absent or zero
 * across all bars (e.g. forex feeds) so callers can truthfully fall back.
 */
export const obvSeries = (
  candles: readonly StructureBar[]
): readonly number[] | null => {
  if (candles.length === 0) return null;
  if (!candles.some((bar) => positiveVolume(bar.volume) > 0)) return null;

  const out: number[] = [0];
  let cumulative = 0;
  for (let i = 1; i < candles.length; i += 1) {
    const prev = itemAt(candles, i - 1);
    const curr = itemAt(candles, i);
    const vol = positiveVolume(curr.volume);
    if (curr.close > prev.close) cumulative += vol;
    else if (curr.close < prev.close) cumulative -= vol;
    out.push(cumulative);
  }
  return out;
};
