import type {
  EconomicDashboardBaseEffect,
  EconomicDashboardSpySignal,
  EconomicDashboardSpyTrend,
  EconomicDashboardSpyWeeklyPoint,
  EconomicDashboardTone,
} from "./contracts/economic-dashboard.ts";
import { addDays, daysBetween } from "./cross-asset-readouts.ts";
import type {
  IndicatorFormat,
  IndicatorKind,
} from "./economic-dashboard-catalog.ts";
import { simpleMovingAverage } from "./market-regime-rules.ts";

export interface DatePoint {
  readonly date: string;
  readonly value: number;
}

export interface MonthPoint {
  readonly date: string;
  readonly month: string;
  readonly value: number;
}

export interface IndicatorEvalResult {
  readonly latestDate: string | null;
  readonly latestDisplay: string;
  readonly latestMonth: string | null;
  readonly monthlyScores: ReadonlyMap<string, number>;
  readonly priorDisplay: string | null;
  readonly trendLabel: string;
  readonly trendTone: EconomicDashboardTone;
}

interface IndicatorDeltaPoint {
  readonly delta: number;
  readonly displayVal: number;
  readonly month: string;
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export const toUsdBillions = (value: number, unit: string | null): number => {
  const normalized = (unit ?? "").trim().toLowerCase();
  if (normalized === "usd") return value / 1_000_000_000;
  if (normalized === "millions of usd") return value / 1000;
  return value;
};

export const nextMonthKey = (month: string, offset = 1): string => {
  const parts = month.split("-");
  const year = Number(parts[0]);
  const mon = Number(parts[1]);
  const total = year * 12 + (mon - 1) + offset;
  const nextYear = Math.floor(total / 12);
  const nextMon = ((total % 12) + 12) % 12;
  return `${String(nextYear).padStart(4, "0")}-${String(nextMon + 1).padStart(2, "0")}`;
};

export const monthLabel = (month: string): string => {
  const parts = month.split("-");
  const mon = Number(parts[1]) - 1;
  return `${MONTH_NAMES[mon] ?? month} ${parts[0]}`;
};

/** Resamples date-ordered points to last observation per calendar month, with optional bounded LOCF. */
export const resampleMonthly = (
  points: readonly DatePoint[],
  maxLocfMonths = 0,
  maxMonth?: string
): MonthPoint[] => {
  if (points.length === 0) return [];
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  const byMonth = new Map<string, MonthPoint>();
  for (const pt of sorted) {
    const month = pt.date.slice(0, 7);
    byMonth.set(month, { date: pt.date, month, value: pt.value });
  }
  const base = [...byMonth.values()].sort((a, b) =>
    a.month.localeCompare(b.month)
  );
  if (maxLocfMonths <= 0) return base;

  const filled: MonthPoint[] = [];
  for (let i = 0; i < base.length; i += 1) {
    const current = base[i] as MonthPoint;
    filled.push(current);
    const next = base[i + 1];
    let cursor = current.month;
    for (let step = 1; step <= maxLocfMonths; step += 1) {
      cursor = nextMonthKey(cursor, 1);
      if (next !== undefined && cursor >= next.month) break;
      if (maxMonth !== undefined && cursor > maxMonth) break;
      filled.push({ date: current.date, month: cursor, value: current.value });
    }
  }
  return filled;
};

/** Nearest observation on or before `targetDate` within `maxGapDays`. */
const nearestOnOrBefore = (
  sorted: readonly DatePoint[],
  targetDate: string,
  maxGapDays: number
): number | null => {
  let lo = 0;
  let hi = sorted.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const item = sorted[mid] as DatePoint;
    if (item.date <= targetDate) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best < 0) return null;
  const hit = sorted[best] as DatePoint;
  return daysBetween(hit.date, targetDate) <= maxGapDays ? hit.value : null;
};

/** Wednesday-aligned Net Liquidity in USD billions: (WALCL - TGA - RRP). */
export const computeNetLiquidityPoints = (
  walcl: readonly DatePoint[],
  tga: readonly DatePoint[],
  rrp: readonly DatePoint[],
  walclUnit: string | null,
  tgaUnit: string | null,
  rrpUnit: string | null
): DatePoint[] => {
  if (walcl.length === 0 || tga.length === 0 || rrp.length === 0) return [];
  const sortedWalcl = [...walcl].sort((a, b) => a.date.localeCompare(b.date));
  const sortedTga = [...tga].sort((a, b) => a.date.localeCompare(b.date));
  const sortedRrp = [...rrp].sort((a, b) => a.date.localeCompare(b.date));
  const out: DatePoint[] = [];
  for (const w of sortedWalcl) {
    const tgaVal = nearestOnOrBefore(sortedTga, w.date, 10);
    const rrpVal = nearestOnOrBefore(sortedRrp, w.date, 10);
    if (tgaVal === null || rrpVal === null) continue;
    const billions =
      toUsdBillions(w.value, walclUnit) -
      toUsdBillions(tgaVal, tgaUnit) -
      toUsdBillions(rrpVal, rrpUnit);
    if (billions > 0) {
      out.push({ date: w.date, value: billions });
    }
  }
  return out;
};

/** Rolling 12-month sum of monthly fiscal flow series (optional negation for deficit magnitude). */
export const computeRolling12mPoints = (
  points: readonly DatePoint[],
  negate: boolean
): DatePoint[] => {
  const monthly = resampleMonthly(points);
  if (monthly.length < 12) return [];
  const out: DatePoint[] = [];
  for (let i = 11; i < monthly.length; i += 1) {
    let sum = 0;
    for (let j = i - 11; j <= i; j += 1) {
      const val = (monthly[j] as MonthPoint).value;
      sum += negate ? -val : val;
    }
    const anchor = monthly[i] as MonthPoint;
    out.push({ date: anchor.date, value: sum });
  }
  return out;
};

/** Computes date-aligned ratio numerator / denominator (skipping non-positive denominators). */
export const computeRatioPoints = (
  numerator: readonly DatePoint[],
  denominator: readonly DatePoint[]
): DatePoint[] => {
  const denomByDate = new Map<string, number>();
  for (const pt of denominator) {
    if (pt.value > 0) denomByDate.set(pt.date, pt.value);
  }
  const out: DatePoint[] = [];
  for (const pt of numerator) {
    const denom = denomByDate.get(pt.date);
    if (denom !== undefined && pt.value > 0) {
      out.push({ date: pt.date, value: pt.value / denom });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
};

/** Computes date-aligned spread minuend - subtrahend (nearest subtrahend within 5 days). */
export const computeSpreadPoints = (
  minuend: readonly DatePoint[],
  subtrahend: readonly DatePoint[]
): DatePoint[] => {
  if (minuend.length === 0 || subtrahend.length === 0) return [];
  const sortedSub = [...subtrahend].sort((a, b) =>
    a.date.localeCompare(b.date)
  );
  const out: DatePoint[] = [];
  for (const pt of minuend) {
    const sub = nearestOnOrBefore(sortedSub, pt.date, 5);
    if (sub !== null) {
      out.push({ date: pt.date, value: pt.value - sub });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
};

export const sampleStdDev = (values: readonly number[]): number => {
  if (values.length < 2) return 0;
  const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
  const variance =
    values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
};

export const computePercentile = (
  history: readonly number[],
  value: number
): number | null => {
  if (history.length < 2) return null;
  let below = 0;
  for (const item of history) {
    if (item < value) below += 1;
  }
  return Math.round((below / (history.length - 1)) * 100);
};

export const formatIndicatorValue = (
  value: number,
  format: IndicatorFormat,
  unit: string | null = null
): string => {
  if (format === "pct") return `${value.toFixed(1)}%`;
  if (format === "pct_level") return `${value.toFixed(2)}%`;
  if (format === "num1") return value.toFixed(1);
  if (format === "num2") return value.toFixed(2);
  if (format === "thousands") {
    const k = Math.abs(value) >= 10_000 ? value / 1000 : value;
    return `${Math.round(k).toLocaleString("en-US")}K`;
  }
  if (format === "millions_home") {
    const m = Math.abs(value) >= 10_000 ? value / 1_000_000 : value;
    return `${m.toFixed(2)}M`;
  }
  const billions = toUsdBillions(value, unit);
  return `$${Math.round(billions).toLocaleString("en-US")}B`;
};

const monthValueMap = (
  monthly: readonly MonthPoint[]
): ReadonlyMap<string, MonthPoint> => {
  const map = new Map<string, MonthPoint>();
  for (const pt of monthly) map.set(pt.month, pt);
  return map;
};

const computeIndicatorDeltas = (
  monthly: readonly MonthPoint[],
  byMonth: ReadonlyMap<string, MonthPoint>,
  kind: IndicatorKind
): IndicatorDeltaPoint[] => {
  const deltas: IndicatorDeltaPoint[] = [];
  for (const pt of monthly) {
    if (kind === "yoy") {
      const m12 = byMonth.get(nextMonthKey(pt.month, -12));
      const m3 = byMonth.get(nextMonthKey(pt.month, -3));
      if (
        m12 === undefined ||
        m3 === undefined ||
        m12.value <= 0 ||
        m3.value <= 0 ||
        pt.value <= 0
      ) {
        continue;
      }
      const yoy = (pt.value / m12.value - 1) * 100;
      const ann3m = ((pt.value / m3.value) ** 4 - 1) * 100;
      deltas.push({ delta: ann3m - yoy, displayVal: yoy, month: pt.month });
      continue;
    }
    const cur3: number[] = [];
    const prev3: number[] = [];
    for (let k = 0; k < 3; k += 1) {
      const c = byMonth.get(nextMonthKey(pt.month, -k));
      const p = byMonth.get(nextMonthKey(pt.month, -(k + 3)));
      if (c !== undefined) cur3.push(c.value);
      if (p !== undefined) prev3.push(p.value);
    }
    if (cur3.length === 0 || prev3.length === 0) continue;
    const m3 = cur3.reduce((a, b) => a + b, 0) / cur3.length;
    const p3 = prev3.reduce((a, b) => a + b, 0) / prev3.length;
    deltas.push({ delta: m3 - p3, displayVal: pt.value, month: pt.month });
  }
  return deltas;
};

const scoreDeltas = (
  deltas: readonly IndicatorDeltaPoint[],
  kind: IndicatorKind,
  higherIsGood: boolean
): Readonly<{
  lastRaw: number;
  lastSigned: number;
  monthlyScores: ReadonlyMap<string, number>;
}> => {
  const monthlyScores = new Map<string, number>();
  let lastRaw = 0;
  let lastSigned = 0;
  for (let i = 0; i < deltas.length; i += 1) {
    const item = deltas[i] as IndicatorDeltaPoint;
    const window = deltas.slice(Math.max(0, i - 35), i + 1).map((d) => d.delta);
    const sigma =
      window.length >= 6 ? sampleStdDev(window) : kind === "yoy" ? 1.0 : 0;
    const deadband = kind === "yoy" ? 0.15 : Math.max(1e-4, 0.25 * sigma);
    const denom = Math.max(kind === "yoy" ? 0.3 : 1e-4, 2 * sigma);
    const raw =
      Math.abs(item.delta) < deadband ? 0 : clamp(item.delta / denom, -1, 1);
    const signed = higherIsGood ? raw : -raw;
    monthlyScores.set(item.month, signed);
    lastRaw = raw;
    lastSigned = signed;
  }
  return { lastRaw, lastSigned, monthlyScores };
};

/** Evaluates a single indicator's monthly directional scores [-1, +1] and latest display metrics. */
export const evaluateIndicator = (
  points: readonly DatePoint[],
  kind: IndicatorKind,
  higherIsGood: boolean,
  format: IndicatorFormat,
  maxLocfMonths: number,
  unit: string | null = null,
  maxMonth?: string
): IndicatorEvalResult => {
  const monthly = resampleMonthly(points, maxLocfMonths, maxMonth);
  const latestPt = monthly.at(-1);
  if (latestPt === undefined) {
    return {
      latestDate: null,
      latestDisplay: "No stored data",
      latestMonth: null,
      monthlyScores: new Map(),
      priorDisplay: null,
      trendLabel: "Insufficient data",
      trendTone: "neutral",
    };
  }

  const deltas = computeIndicatorDeltas(monthly, monthValueMap(monthly), kind);
  const { lastRaw, lastSigned, monthlyScores } = scoreDeltas(
    deltas,
    kind,
    higherIsGood
  );

  const priorPt = monthly.at(-2) ?? null;
  let latestDisplay: string;
  let priorDisplay: string | null;
  if (kind === "yoy") {
    const lastDelta = deltas.at(-1);
    const prevDelta = deltas.at(-2);
    latestDisplay =
      lastDelta === undefined
        ? formatIndicatorValue(latestPt.value, "num2", unit)
        : formatIndicatorValue(lastDelta.displayVal, format, unit);
    priorDisplay =
      prevDelta === undefined
        ? null
        : formatIndicatorValue(prevDelta.displayVal, format, unit);
  } else {
    latestDisplay = formatIndicatorValue(latestPt.value, format, unit);
    priorDisplay =
      priorPt === null
        ? null
        : formatIndicatorValue(priorPt.value, format, unit);
  }

  const trendLabel =
    deltas.length === 0
      ? "Insufficient history"
      : lastRaw > 0
        ? "Rising"
        : lastRaw < 0
          ? "Falling"
          : "Flat";
  const trendTone: EconomicDashboardTone =
    deltas.length === 0 || lastSigned === 0
      ? "neutral"
      : lastSigned > 0
        ? "positive"
        : "negative";

  return {
    latestDate: latestPt.date,
    latestDisplay,
    latestMonth: latestPt.month,
    monthlyScores,
    priorDisplay,
    trendLabel,
    trendTone,
  };
};

const stepSpySignal = (
  price: number,
  sma50: number,
  sma200: number,
  slope20: number,
  current: "Bullish" | "Bearish" | null
): "Bullish" | "Bearish" => {
  if (current === null) return price >= sma200 ? "Bullish" : "Bearish";
  if (price > sma200 && sma50 >= sma200) return "Bullish";
  if (price < sma200 && (sma50 < sma200 || slope20 < 0)) return "Bearish";
  return current;
};

/** Computes rule-based SPY 50D/200D + 20D-slope trend call state machine and weekly series. */
export const computeSpyTrend = (
  spyPoints: readonly DatePoint[],
  asOf: string
): EconomicDashboardSpyTrend => {
  const sorted = [...spyPoints]
    .filter((pt) => pt.value > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const lastPt = sorted.at(-1);
  if (lastPt === undefined) {
    return {
      currentSignal: "Insufficient data",
      days: null,
      lastPrice: null,
      pctChange: null,
      sinceDate: null,
      startPrice: null,
      weekly: [],
    };
  }
  const closes = sorted.map((p) => p.value);
  const signals: ("Pre-history" | "Bullish" | "Bearish")[] = [];
  const sma200History: (number | null)[] = [];
  let state: "Bullish" | "Bearish" | null = null;
  let sinceDate: string | null = null;
  let startPrice: number | null = null;

  for (let i = 0; i < sorted.length; i += 1) {
    const pt = sorted[i] as DatePoint;
    if (i < 199) {
      sma200History.push(null);
      signals.push("Pre-history");
      continue;
    }
    const slice = closes.slice(0, i + 1);
    const sma50 = simpleMovingAverage(slice, 50) as number;
    const sma200 = simpleMovingAverage(slice, 200) as number;
    sma200History.push(sma200);
    const prev200 = i >= 219 ? (sma200History[i - 20] as number) : null;
    const slope20 = prev200 === null ? 0 : sma200 - prev200;
    const next = stepSpySignal(pt.value, sma50, sma200, slope20, state);
    if (next !== state) {
      state = next;
      sinceDate = pt.date;
      startPrice = pt.value;
    }
    signals.push(state);
  }

  const weekly: EconomicDashboardSpyWeeklyPoint[] = [];
  for (let i = 0; i < sorted.length; i += 5) {
    const pt = sorted[i] as DatePoint;
    weekly.push({
      close: Number(pt.value.toFixed(2)),
      date: pt.date,
      signal: signals[i] as "Pre-history" | "Bullish" | "Bearish",
    });
  }
  const lastWeekly = weekly.at(-1);
  if (lastWeekly === undefined || lastWeekly.date !== lastPt.date) {
    weekly.push({
      close: Number(lastPt.value.toFixed(2)),
      date: lastPt.date,
      signal: signals.at(-1) as "Pre-history" | "Bullish" | "Bearish",
    });
  }

  const currentSignal: EconomicDashboardSpySignal =
    state ?? "Insufficient data";
  const pctChange =
    startPrice === null
      ? null
      : Number((((lastPt.value - startPrice) / startPrice) * 100).toFixed(2));
  const days =
    sinceDate === null ? null : Math.max(0, daysBetween(sinceDate, asOf));

  return {
    currentSignal,
    days,
    lastPrice: Number(lastPt.value.toFixed(2)),
    pctChange,
    sinceDate,
    startPrice: startPrice === null ? null : Number(startPrice.toFixed(2)),
    weekly,
  };
};

/** Projects forward 1–6 month YoY base-effect impact from prior-year monthly spikes. */
export const computeBaseEffect = (
  name: string,
  points: readonly DatePoint[],
  mode: "pace_3m" | "flat"
): EconomicDashboardBaseEffect | null => {
  const monthly = resampleMonthly(points);
  if (monthly.length < 13) return null;
  const byMonth = monthValueMap(monthly);
  const latest = monthly.at(-1) as MonthPoint;
  const prev12 = byMonth.get(nextMonthKey(latest.month, -12));
  const prev3 = byMonth.get(nextMonthKey(latest.month, -3));
  if (
    prev12 === undefined ||
    prev3 === undefined ||
    prev12.value <= 0 ||
    prev3.value <= 0 ||
    latest.value <= 0
  ) {
    return null;
  }

  const currentYoy = (latest.value / prev12.value - 1) * 100;
  const monthlyPace =
    mode === "pace_3m" ? (latest.value / prev3.value) ** (1 / 3) - 1 : 0;

  let bestMonth: string | null = null;
  let bestProjected = currentYoy;
  let bestAbsDelta = 0;

  for (let k = 1; k <= 6; k += 1) {
    const targetMonth = nextMonthKey(latest.month, k);
    const compPt = byMonth.get(nextMonthKey(targetMonth, -12));
    if (compPt === undefined || compPt.value <= 0) continue;
    const projectedLevel =
      mode === "pace_3m" ? latest.value * (1 + monthlyPace) ** k : latest.value;
    const projectedYoy = (projectedLevel / compPt.value - 1) * 100;
    const absDelta = Math.abs(projectedYoy - currentYoy);
    if (absDelta > bestAbsDelta) {
      bestAbsDelta = absDelta;
      bestMonth = targetMonth;
      bestProjected = projectedYoy;
    }
  }

  if (bestMonth === null || bestAbsDelta < 0.3) return null;

  const signCur = currentYoy >= 0 ? "+" : "";
  const signProj = bestProjected >= 0 ? "+" : "";
  const assumption =
    mode === "pace_3m"
      ? `at its recent pace (${(monthlyPace * 100).toFixed(2)}%/mo)`
      : "if levels stay flat";
  return {
    currentDisplay: `${signCur}${currentYoy.toFixed(1)}%`,
    name,
    note: `Watch ${monthLabel(bestMonth)}: ${assumption}, base effects shift YoY from ${signCur}${currentYoy.toFixed(1)}% toward ${signProj}${bestProjected.toFixed(1)}%.`,
    watchMonth: bestMonth,
  };
};

/** Returns the Friday date (YYYY-MM-DD) for the week containing `date`. */
export const weekEndFriday = (date: string): string => {
  const parsed = new Date(`${date}T12:00:00Z`);
  const day = parsed.getUTCDay();
  const offset = day === 6 ? -1 : day === 0 ? -2 : 5 - day;
  return addDays(date, offset);
};

/** Resamples date-ordered points into weekly Friday observations (last reading per week). */
export const resampleWeekly = (points: readonly DatePoint[]): DatePoint[] => {
  if (points.length === 0) return [];
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  const byWeek = new Map<string, number>();
  for (const pt of sorted) {
    byWeek.set(weekEndFriday(pt.date), pt.value);
  }
  return [...byWeek.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, value]) => ({ date, value }));
};

/** Computes weekly % deviation from trailing 52-week moving average. */
export const computeDeviationFromMa52 = (
  weekly: readonly DatePoint[]
): DatePoint[] => {
  if (weekly.length < 52) return [];
  const out: DatePoint[] = [];
  for (let i = 51; i < weekly.length; i += 1) {
    let sum = 0;
    for (let j = i - 51; j <= i; j += 1) {
      sum += (weekly[j] as DatePoint).value;
    }
    const ma = sum / 52;
    const pt = weekly[i] as DatePoint;
    if (ma > 0) {
      out.push({ date: pt.date, value: ((pt.value - ma) / ma) * 100 });
    }
  }
  return out;
};

/** Computes non-repainting trailing 10-year (3650-day) percentile score 0-100 at each observation. */
export const scoreWeeklySeries = (
  weekly: readonly DatePoint[],
  higherIsBullish: boolean,
  minSamples = 26
): ReadonlyMap<string, number> => {
  const scores = new Map<string, number>();
  let start = 0;
  for (let i = 0; i < weekly.length; i += 1) {
    const pt = weekly[i] as DatePoint;
    while (
      start < i &&
      daysBetween((weekly[start] as DatePoint).date, pt.date) > 3650
    ) {
      start += 1;
    }
    const slice = weekly.slice(start, i + 1).map((p) => p.value);
    if (slice.length < minSamples) continue;
    const pct = computePercentile(slice, pt.value) as number;
    scores.set(pt.date, higherIsBullish ? pct : 100 - pct);
  }
  return scores;
};
