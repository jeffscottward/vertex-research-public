import { atr, valueAt } from "./indicator-math.ts";

// Shared pure math & structural primitives for Vertex chart structure studies.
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

export type TimeframeLabels = Readonly<{
  ltf: string;
  mtf: string;
  htf: string;
  mtfMultiplier: number;
  htfMultiplier: number;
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

export const medianBarRange = (candles: readonly StructureBar[]): number => {
  const ranges: number[] = [];
  for (const bar of candles) {
    const span = bar.high - bar.low;
    if (Number.isFinite(span) && span > 0) ranges.push(span);
  }
  return medianNumber(ranges);
};

export const atrValues = (
  candles: readonly StructureBar[],
  length = 14
): readonly (number | null)[] =>
  atr(
    {
      close: candles.map((bar) => bar.close),
      high: candles.map((bar) => bar.high),
      low: candles.map((bar) => bar.low),
    },
    length
  );

export const atrAt = (
  series: readonly (number | null)[],
  index: number,
  fallback: number
): number => {
  const value = series[index];
  if (typeof value === "number" && Number.isFinite(value) && value > 0)
    return value;
  return fallback > 0 ? fallback : 0;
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

/**
 * Deterministic bar-count resampler into higher-timeframe buckets.
 * Preserves the exact base `highIndex` and `lowIndex` for pixel-locked overlays.
 */
export const resampleHigherTimeframe = (
  candles: readonly StructureBar[],
  multiplier: number
): readonly ResampledBar[] => {
  const step = Math.trunc(multiplier);
  if (step < 2 || candles.length < step) return [];

  const out: ResampledBar[] = [];
  for (let start = 0; start < candles.length; start += step) {
    const end = Math.min(candles.length - 1, start + step - 1);
    out.push(aggregateBucket(candles, start, end));
  }
  return out;
};

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const inferTimeframeLabels = (
  candles: readonly StructureBar[]
): TimeframeLabels => {
  const deltas: number[] = [];
  for (let i = 1; i < candles.length; i += 1) {
    const diff =
      itemAt(candles, i).timestamp - itemAt(candles, i - 1).timestamp;
    if (Number.isFinite(diff) && diff > 0) deltas.push(diff);
  }
  const step = medianNumber(deltas);
  if (step <= 0)
    return {
      htf: "12x",
      htfMultiplier: 12,
      ltf: "Base",
      mtf: "4x",
      mtfMultiplier: 4,
    };
  if (step <= 2 * MINUTE_MS)
    return {
      htf: "15m",
      htfMultiplier: 15,
      ltf: "1m",
      mtf: "5m",
      mtfMultiplier: 5,
    };
  if (step <= 10 * MINUTE_MS)
    return {
      htf: "1h",
      htfMultiplier: 12,
      ltf: "5m",
      mtf: "15m",
      mtfMultiplier: 3,
    };
  if (step <= 30 * MINUTE_MS)
    return {
      htf: "4h",
      htfMultiplier: 16,
      ltf: "15m",
      mtf: "1h",
      mtfMultiplier: 4,
    };
  if (step <= 2 * HOUR_MS)
    return {
      htf: "1D",
      htfMultiplier: 7,
      ltf: "1h",
      mtf: "4h",
      mtfMultiplier: 4,
    };
  if (step <= 12 * HOUR_MS)
    return {
      htf: "1W",
      htfMultiplier: 12,
      ltf: "4h",
      mtf: "1D",
      mtfMultiplier: 4,
    };
  if (step <= 2 * DAY_MS)
    return {
      htf: "1M",
      htfMultiplier: 21,
      ltf: "1D",
      mtf: "1W",
      mtfMultiplier: 5,
    };
  return {
    htf: "12x",
    htfMultiplier: 12,
    ltf: "HTF",
    mtf: "4x",
    mtfMultiplier: 4,
  };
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
