import type { BarColumns } from "../instant-backtest-engine.ts";

export type IntradaySessions = Readonly<{
  bars: BarColumns;
  /** Bar duration in ms: the most common gap between bars of one New York date (ties: smaller). */
  duration: number;
  /** Close time of each bar: ms after midnight of its New York date (bar time + duration). */
  closeMs: Float64Array;
  /** Session open (New York) in ms after midnight. */
  openMs: number;
  /** Session day of each regular bar (0, 1, ...), -1 for every other bar. */
  session: Int32Array;
  /** 1 on the last regular bar of each session day. */
  last: Uint8Array;
  /** Per session day: open of its first and close of its last regular bar. */
  dayOpen: Float64Array;
  dayClose: Float64Array;
}>;

/** The most common gap (ties: the smaller), NaN without gaps. */

export const FIELD_KEY = {
  close: "c",
  high: "h",
  low: "l",
  open: "o",
} as const;
export const MINUTES_PER_DAY = 1440;
export const MINUTE_MS = 60_000;

/** Exponential average seeded with the simple average of the first `length` values. */
export const exponentialMean = (
  values: Float64Array,
  length: number
): Float64Array => {
  const out = new Float64Array(values.length).fill(Number.NaN);
  if (values.length < length) return out;
  const alpha = 2 / (length + 1);
  let value = 0;
  for (let index = 0; index < length; index += 1)
    value += values[index] as number;
  value /= length;
  out[length - 1] = value;
  for (let index = length; index < values.length; index += 1) {
    value += alpha * ((values[index] as number) - value);
    out[index] = value;
  }
  return out;
};

/** Wilder smoothing: simple average seed, then value += (x - value) / length. Starts at `offset`. */
const wilder = (
  values: Float64Array,
  length: number,
  offset: number
): Float64Array => {
  const out = new Float64Array(values.length).fill(Number.NaN);
  const seedEnd = offset + length;
  if (values.length < seedEnd) return out;
  let value = 0;
  for (let index = offset; index < seedEnd; index += 1)
    value += values[index] as number;
  value /= length;
  out[seedEnd - 1] = value;
  for (let index = seedEnd; index < values.length; index += 1) {
    value += ((values[index] as number) - value) / length;
    out[index] = value;
  }
  return out;
};

/** Wilder RSI (0 to 100). 100 when there are no losses in the window. */
export const relativeStrength = (
  values: Float64Array,
  length: number
): Float64Array => {
  const size = values.length;
  const gains = new Float64Array(size);
  const losses = new Float64Array(size);
  for (let index = 1; index < size; index += 1) {
    const change = (values[index] as number) - (values[index - 1] as number);
    gains[index] = change > 0 ? change : 0;
    losses[index] = change < 0 ? -change : 0;
  }
  const up = wilder(gains, length, 1);
  const down = wilder(losses, length, 1);
  const out = new Float64Array(size).fill(Number.NaN);
  for (let index = 0; index < size; index += 1) {
    const loss = down[index] as number;
    if (Number.isNaN(loss)) continue;
    out[index] =
      loss === 0 ? 100 : 100 - 100 / (1 + (up[index] as number) / loss);
  }
  return out;
};

/** Exact two-pass mean and sum of squared deviations of values[start..end]. */
const exactWindow = (
  values: Float64Array,
  start: number,
  end: number
): readonly [average: number, squares: number] => {
  let sum = 0;
  for (let at = start; at <= end; at += 1) sum += values[at] as number;
  const average = sum / (end - start + 1);
  let squares = 0;
  for (let at = start; at <= end; at += 1) {
    const delta = (values[at] as number) - average;
    squares += delta * delta;
  }
  return [average, squares];
};

/** Welford update of a sliding window: `incoming` replaces `outgoing`. */
const slideWindow = (
  average: number,
  squares: number,
  incoming: number,
  outgoing: number,
  length: number
): readonly [average: number, squares: number] => {
  const next = average + (incoming - outgoing) / length;
  return [
    next,
    Math.max(
      0,
      squares + (incoming - outgoing) * (incoming - next + outgoing - average)
    ),
  ];
};

/**
 * Mean and sample standard deviation (ddof 1) of each full window of `length` values, NaN before
 * bar `length - 1` and for a window with a value that is not finite. Sliding Welford update with an
 * exact two-pass recompute every `length` bars (and after a gap), so rounding drift stays bounded:
 * O(bars). A flat window (all values equal) has deviation exactly 0.
 */
export const rollingMoments = (
  values: Float64Array,
  length: number
): Readonly<{ mean: Float64Array; deviation: Float64Array }> => {
  const size = values.length;
  const mean = new Float64Array(size).fill(Number.NaN);
  const deviation = new Float64Array(size).fill(Number.NaN);
  let bad = 0; // values in the window that are not finite
  let run = 0; // equal values ending at the bar
  let state: readonly [average: number, squares: number] | undefined; // previous window
  for (let index = 0; index < size; index += 1) {
    const value = values[index] as number;
    if (!Number.isFinite(value)) bad += 1;
    if (index >= length && !Number.isFinite(values[index - length] as number))
      bad -= 1;
    run = index > 0 && value === values[index - 1] ? run + 1 : 1;
    if (index < length - 1) continue;
    if (bad > 0) {
      state = undefined;
      continue;
    }
    const start = index - length + 1;
    state =
      state === undefined || start % length === 0
        ? exactWindow(values, start, index)
        : slideWindow(
            state[0],
            state[1],
            value,
            values[index - length] as number,
            length
          );
    const flat = run >= length;
    mean[index] = flat ? value : state[0];
    deviation[index] = flat ? 0 : Math.sqrt(state[1] / (length - 1));
  }
  return { deviation, mean };
};

/**
 * Rolling z-score (gs-quant `zscores`): (x - mean) / sample deviation of the `length` values ending
 * at the bar, the bar included. NaN before bar `length - 1` and for a flat window.
 */
export const rollingZScore = (
  values: Float64Array,
  length: number
): Float64Array => {
  const { mean, deviation } = rollingMoments(values, length);
  const out = new Float64Array(values.length).fill(Number.NaN);
  for (let index = length - 1; index < values.length; index += 1) {
    const spread = deviation[index] as number;
    if (spread > 0)
      out[index] =
        ((values[index] as number) - (mean[index] as number)) / spread;
  }
  return out;
};

/** Bars per year used to annualize realizedVol (daily bars). */
export const REALIZED_VOL_PERIODS_PER_YEAR = 252;

/**
 * Annualized realized volatility in percent (gs-quant `volatility`): sample deviation of the
 * `length` simple returns ending at the bar × √252 × 100. NaN before bar `length` and when a
 * window contains a return from a non-positive price.
 */
export const realizedVolatility = (
  values: Float64Array,
  length: number
): Float64Array => {
  const size = values.length;
  const out = new Float64Array(size).fill(Number.NaN);
  const returns = new Float64Array(size).fill(Number.NaN);
  for (let index = 1; index < size; index += 1) {
    const previous = values[index - 1] as number;
    const current = values[index] as number;
    if (previous > 0 && current > 0) returns[index] = current / previous - 1;
  }
  const scale = 100 * Math.sqrt(REALIZED_VOL_PERIODS_PER_YEAR);
  const { deviation } = rollingMoments(returns, length);
  for (let index = length; index < size; index += 1)
    out[index] = scale * (deviation[index] as number);
  return out;
};

/** Wilder average true range. The first bar's true range is high - low. */
export const averageTrueRange = (
  bars: BarColumns,
  length: number
): Float64Array => {
  const size = bars.c.length;
  const ranges = new Float64Array(size);
  for (let index = 0; index < size; index += 1) {
    const high = bars.h[index] as number;
    const low = bars.l[index] as number;
    if (index === 0) {
      ranges[index] = high - low;
      continue;
    }
    const previous = bars.c[index - 1] as number;
    ranges[index] = Math.max(
      high - low,
      Math.abs(high - previous),
      Math.abs(low - previous)
    );
  }
  return wilder(ranges, length, 0);
};

/** Wilder ADX line with TA-Lib smoothing. DX is 0 when +DI and -DI are both 0. */
export const averageDirectionalIndex = (
  bars: BarColumns,
  length: number
): Float64Array => {
  const size = bars.c.length;
  const out = new Float64Array(size).fill(Number.NaN);
  let plusSum = 0;
  let minusSum = 0;
  let rangeSum = 0;
  let dxTotal = 0;
  let average = Number.NaN;
  for (let index = 1; index < size; index += 1) {
    const high = bars.h[index] as number;
    const low = bars.l[index] as number;
    const previous = bars.c[index - 1] as number;
    const upMove = high - (bars.h[index - 1] as number);
    const downMove = (bars.l[index - 1] as number) - low;
    const plusMove = upMove > 0 && upMove > downMove ? upMove : 0;
    const minusMove = downMove > 0 && downMove > upMove ? downMove : 0;
    const range = Math.max(
      high - low,
      Math.abs(high - previous),
      Math.abs(low - previous)
    );
    if (index < length) {
      plusSum += plusMove;
      minusSum += minusMove;
      rangeSum += range;
      continue;
    }
    plusSum += plusMove - plusSum / length;
    minusSum += minusMove - minusSum / length;
    rangeSum += range - rangeSum / length;
    const plus = rangeSum === 0 ? 0 : (100 * plusSum) / rangeSum;
    const minus = rangeSum === 0 ? 0 : (100 * minusSum) / rangeSum;
    const total = plus + minus;
    const dx = total === 0 ? 0 : (100 * Math.abs(plus - minus)) / total;
    if (index < 2 * length - 1) {
      dxTotal += dx;
      continue;
    }
    average = Number.isNaN(average)
      ? (dxTotal + dx) / length
      : (average * (length - 1) + dx) / length;
    out[index] = average;
  }
  return out;
};

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
const NEW_YORK = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  hour: "numeric",
  hourCycle: "h23",
  minute: "numeric",
  month: "numeric",
  timeZone: "America/New_York",
  year: "numeric",
});

/** New York local time minus UTC, in ms, for the UTC hour that holds `t`. */
export const newYorkOffset = (
  t: number,
  cache: Map<number, number>
): number => {
  const hour = Math.floor(t / HOUR_MS);
  const cached = cache.get(hour);
  if (cached !== undefined) return cached;
  const parts = new Map(
    NEW_YORK.formatToParts(hour * HOUR_MS).map((part) => [
      part.type,
      Number(part.value),
    ])
  );
  const local = Date.UTC(
    parts.get("year") as number,
    (parts.get("month") as number) - 1,
    parts.get("day") as number,
    parts.get("hour") as number,
    parts.get("minute") as number
  );
  const offset = local - hour * HOUR_MS;
  cache.set(hour, offset);
  return offset;
};

/** Cumulative session volume through the last bar with slot <= `slot` (0 when there is none). */
const cumulativeAsOf = (
  slots: readonly number[],
  totals: readonly number[],
  slot: number
): number => {
  let low = 0;
  let high = slots.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((slots[middle] as number) <= slot) low = middle + 1;
    else high = middle;
  }
  return low === 0 ? 0 : (totals[low - 1] as number);
};

/**
 * Relative volume at time. Session = New York calendar date of the bar, slot = New York minute of
 * day. Value = session volume so far / mean volume of the `lookback` previous sessions through the
 * same slot. NaN with fewer than `lookback` previous sessions or a zero mean. Input is chronological.
 * When every session has exactly one bar (daily bars), every bar uses slot 0, so the value is volume
 * / mean volume of the previous `lookback` bars, also when a fixed UTC bar time moves in New York time
 * at a daylight saving change.
 */
export const relativeVolumeAtTime = (
  t: Float64Array,
  volume: Float64Array,
  lookback: number
): Float64Array => {
  const size = t.length;
  const out = new Float64Array(size).fill(Number.NaN);
  // The New York UTC offset changes only on whole UTC hours, so one lookup per UTC hour is enough.
  const offsets = new Map<number, number>();
  const days = new Float64Array(size);
  const slots = new Float64Array(size);
  let oneBarSessions = true;
  for (let index = 0; index < size; index += 1) {
    const local =
      (t[index] as number) + newYorkOffset(t[index] as number, offsets);
    const day = Math.floor(local / DAY_MS);
    days[index] = day;
    slots[index] = Math.floor((local - day * DAY_MS) / MINUTE_MS);
    if (index > 0 && days[index - 1] === day) oneBarSessions = false;
  }
  if (oneBarSessions) slots.fill(0);
  const sessions: { slots: number[]; totals: number[] }[] = [];
  let current = { slots: [] as number[], totals: [] as number[] };
  let total = 0;
  for (let index = 0; index < size; index += 1) {
    const slot = slots[index] as number;
    if (index === 0 || days[index] !== days[index - 1]) {
      if (index > 0) sessions.push(current);
      current = { slots: [], totals: [] };
      total = 0;
    }
    total += volume[index] as number;
    current.slots.push(slot);
    current.totals.push(total);
    if (sessions.length < lookback) continue;
    let sum = 0;
    for (
      let back = sessions.length - lookback;
      back < sessions.length;
      back += 1
    ) {
      const session = sessions[back] as (typeof sessions)[number];
      sum += cumulativeAsOf(session.slots, session.totals, slot);
    }
    if (sum !== 0) out[index] = total / (sum / lookback);
  }
  return out;
};

/** Series value `offset` bars ago; NaN before the first available bar. */
export const shift = (values: Float64Array, offset: number): Float64Array => {
  const out = new Float64Array(values.length).fill(Number.NaN);
  if (offset < values.length)
    out.set(values.subarray(0, values.length - offset), offset);
  return out;
};

export const minutesOf = (time: string): number => {
  const [hours, minutes] = time.split(":").map(Number) as [number, number];
  return hours * 60 + minutes;
};

/** True when the bar's UTC minute of day is in [start, end); wraps past midnight when end < start. */

export const volTargetLeverage = (
  bars: BarColumns,
  sizing: Readonly<{ length: number; maxLeverage: number; targetPct: number }>,
  sessions?: IntradaySessions
): Float64Array => {
  const size = bars.c.length;
  let last = sessions?.last;
  if (last === undefined) {
    const offsets = new Map<number, number>();
    const dates = Array.from(bars.t, (t) =>
      Math.floor((t + newYorkOffset(t, offsets)) / DAY_MS)
    );
    last = Uint8Array.from(dates, (date, index) =>
      index === size - 1 || dates[index + 1] !== date ? 1 : 0
    );
  }
  const { length, maxLeverage, targetPct } = sizing;
  const closes: number[] = [];
  const out = new Float64Array(size);
  let leverage = Number.NaN;
  for (let index = 0; index < size; index += 1) {
    if (last[index] === 1) {
      closes.push(bars.c[index] as number);
      if (closes.length > length) {
        const returns: number[] = [];
        for (let at = closes.length - length; at < closes.length; at += 1)
          returns.push((closes[at] as number) / (closes[at - 1] as number) - 1);
        let sum = 0;
        for (const value of returns) sum += value;
        const mean = sum / length;
        let squares = 0;
        for (const value of returns) squares += (value - mean) * (value - mean);
        const sigma = Math.sqrt(squares / (length - 1));
        // sigma 0 gives Infinity, so maxLeverage; a NaN close gives NaN (no entry).
        leverage = Math.min(maxLeverage, targetPct / 100 / sigma);
      }
    }
    out[index] = leverage;
  }
  return out;
};
