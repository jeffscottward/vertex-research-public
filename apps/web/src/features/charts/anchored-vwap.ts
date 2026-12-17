import type { Line } from "./indicator-math.ts";

// Anchored VWAP (YTD, swing low, swing high, or custom NY date) for /charts.
// Mirrors Python services/research/indicators/core.py:anchored_vwap.
// Display and research context only; never a trading input.

export type AnchoredVwapBar = Readonly<{
  close: number;
  high: number;
  low: number;
  timestamp?: number;
  volume?: number;
}>;

export type AnchoredVwapAnchor =
  | Readonly<{ kind: "ytd" }>
  | Readonly<{ kind: "swingLow" }>
  | Readonly<{ kind: "swingHigh" }>
  | Readonly<{ date: string; kind: "custom" }>;

export type AnchoredVwapStatus =
  | "ok"
  | "no_bars"
  | "no_volume"
  | "anchor_not_in_range";

export type AnchoredVwapPosition = "above" | "below" | "at";
export type AnchoredVwapTimeZone = "UTC" | "America/New_York";

export type AnchorResolution =
  | Readonly<{
      anchorDate: string | null;
      anchorIndex: number;
      partialYear: boolean;
      status: "ok";
    }>
  | Readonly<{
      anchorDate: null;
      anchorIndex: null;
      partialYear: false;
      status: "no_bars" | "anchor_not_in_range";
    }>;

export type AnchoredVwapSummary = Readonly<{
  anchorDate: string | null;
  anchorIndex: number | null;
  avwap: number | null;
  close: number | null;
  distancePct: number | null;
  line: Line;
  partialYear: boolean;
  position: AnchoredVwapPosition | null;
  reclaimed: boolean;
  status: AnchoredVwapStatus;
}>;

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

const DAY_MS = 86_400_000;

const DATE_FORMATS: Readonly<
  Record<AnchoredVwapTimeZone, Intl.DateTimeFormat>
> = {
  "America/New_York": new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "America/New_York",
    year: "numeric",
  }),
  UTC: new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "UTC",
    year: "numeric",
  }),
};

/**
 * Formats an epoch-ms timestamp as a YYYY-MM-DD calendar date in `timeZone` (default
 * `America/New_York`), or null when the timestamp is missing or non-finite.
 */
export const nyCalendarDate = (
  timestamp: number | undefined,
  timeZone: AnchoredVwapTimeZone = "America/New_York"
): string | null => {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return null;
  return DATE_FORMATS[timeZone].format(new Date(timestamp));
};

/**
 * Infers UTC for daily/weekly/monthly candles stamped at UTC midnight (`ts % 86_400_000 === 0`)
 * so date boundaries never shift 1 day early in America/New_York; intraday bars use America/New_York.
 */
export const inferAnchoredVwapTimeZone = (
  bars: readonly AnchoredVwapBar[]
): AnchoredVwapTimeZone => {
  let sawFinite = false;
  for (const bar of bars) {
    if (typeof bar.timestamp !== "number" || !Number.isFinite(bar.timestamp)) {
      continue;
    }
    sawFinite = true;
    if (bar.timestamp % DAY_MS !== 0) return "America/New_York";
  }
  return sawFinite ? "UTC" : "America/New_York";
};

/**
 * Cumulative volume-weighted average typical price starting at `anchorIndex`.
 * Mirrors Python `anchored_vwap`: typical price = (high + low + close) / 3,
 * bars before `anchorIndex` are null, zero cumulative volume yields null.
 * Throws RangeError on invalid `anchorIndex` or negative volume.
 */
export const anchoredVwap = (
  bars: readonly AnchoredVwapBar[],
  anchorIndex: number
): Line => {
  if (!Number.isInteger(anchorIndex)) {
    throw new RangeError("anchorIndex must be an integer");
  }
  if (bars.length === 0) {
    if (anchorIndex !== 0) {
      throw new RangeError("anchorIndex must be 0 for empty bars");
    }
    return [];
  }
  if (anchorIndex < 0 || anchorIndex >= bars.length) {
    throw new RangeError(`anchorIndex must be 0..${bars.length - 1}`);
  }
  const out: Line = Array.from({ length: bars.length }, () => null);
  let cumPv = 0;
  let cumV = 0;
  for (let i = anchorIndex; i < bars.length; i += 1) {
    const bar = bars[i] as AnchoredVwapBar;
    const rawVol = bar.volume;
    if (typeof rawVol === "number" && rawVol < 0) {
      throw new RangeError(`bar ${i}: volume must not be negative`);
    }
    const vol =
      typeof rawVol === "number" && Number.isFinite(rawVol) ? rawVol : 0;
    const tp = (bar.high + bar.low + bar.close) / 3;
    if (Number.isFinite(tp) && vol > 0) {
      cumPv += tp * vol;
      cumV += vol;
    }
    if (cumV > 0) {
      out[i] = cumPv / cumV;
    }
  }
  return out;
};

const resolveYtdAnchor = (
  bars: readonly AnchoredVwapBar[],
  timeZone: AnchoredVwapTimeZone
): AnchorResolution => {
  const latestDate = nyCalendarDate(bars.at(-1)?.timestamp, timeZone);
  if (latestDate === null) {
    return {
      anchorDate: null,
      anchorIndex: 0,
      partialYear: false,
      status: "ok",
    };
  }
  const year = latestDate.slice(0, 4);
  const yearStart = `${year}-01-01`;
  const partialCutoff = `${year}-01-10`;
  let anchorIndex = bars.length - 1;
  let anchorDate = latestDate;
  for (let i = 0; i < bars.length; i += 1) {
    const date = nyCalendarDate(bars[i]?.timestamp, timeZone);
    if (date !== null && date >= yearStart) {
      anchorIndex = i;
      anchorDate = date;
      break;
    }
  }
  return {
    anchorDate,
    anchorIndex,
    partialYear: anchorDate > partialCutoff,
    status: "ok",
  };
};

const resolveSwingAnchor = (
  bars: readonly AnchoredVwapBar[],
  kind: "swingLow" | "swingHigh",
  timeZone: AnchoredVwapTimeZone
): AnchorResolution => {
  let bestIndex = 0;
  let bestVal =
    kind === "swingLow"
      ? (bars[0] as AnchoredVwapBar).low
      : (bars[0] as AnchoredVwapBar).high;
  for (let i = 1; i < bars.length; i += 1) {
    const val =
      kind === "swingLow"
        ? (bars[i] as AnchoredVwapBar).low
        : (bars[i] as AnchoredVwapBar).high;
    if (kind === "swingLow" ? val < bestVal : val > bestVal) {
      bestVal = val;
      bestIndex = i;
    }
  }
  return {
    anchorDate: nyCalendarDate(bars[bestIndex]?.timestamp, timeZone),
    anchorIndex: bestIndex,
    partialYear: false,
    status: "ok",
  };
};

const resolveCustomAnchor = (
  bars: readonly AnchoredVwapBar[],
  rawDate: string,
  timeZone: AnchoredVwapTimeZone
): AnchorResolution => {
  const target = rawDate.trim();
  if (ISO_DATE_PATTERN.test(target)) {
    for (let i = 0; i < bars.length; i += 1) {
      const date = nyCalendarDate(bars[i]?.timestamp, timeZone);
      if (date !== null && date >= target) {
        return {
          anchorDate: date,
          anchorIndex: i,
          partialYear: false,
          status: "ok",
        };
      }
    }
  }
  return {
    anchorDate: null,
    anchorIndex: null,
    partialYear: false,
    status: "anchor_not_in_range",
  };
};

/** Resolves an anchor rule (`ytd`, `swingLow`, `swingHigh`, `custom`) into a bar index. */
export const resolveAnchorIndex = (
  bars: readonly AnchoredVwapBar[],
  anchor: AnchoredVwapAnchor,
  timeZone?: AnchoredVwapTimeZone
): AnchorResolution => {
  if (bars.length === 0) {
    return {
      anchorDate: null,
      anchorIndex: null,
      partialYear: false,
      status: "no_bars",
    };
  }
  const zone = timeZone ?? inferAnchoredVwapTimeZone(bars);
  if (anchor.kind === "ytd") return resolveYtdAnchor(bars, zone);
  if (anchor.kind === "swingLow" || anchor.kind === "swingHigh") {
    return resolveSwingAnchor(bars, anchor.kind, zone);
  }
  return resolveCustomAnchor(bars, anchor.date, zone);
};

/** Computes the Anchored VWAP line and latest-bar reclaim summary safely for UI display. */
export const summarizeAnchoredVwap = (
  bars: readonly AnchoredVwapBar[],
  anchor: AnchoredVwapAnchor,
  timeZone?: AnchoredVwapTimeZone
): AnchoredVwapSummary => {
  const resolution = resolveAnchorIndex(bars, anchor, timeZone);
  if (resolution.status !== "ok") {
    return {
      anchorDate: null,
      anchorIndex: null,
      avwap: null,
      close: bars.at(-1)?.close ?? null,
      distancePct: null,
      line: Array.from({ length: bars.length }, () => null),
      partialYear: false,
      position: null,
      reclaimed: false,
      status: resolution.status,
    };
  }
  // UI wrapper never throws on dirty negative volume: sanitize to 0 before computing.
  const sanitized = bars.map((bar) =>
    typeof bar.volume === "number" && bar.volume < 0
      ? { ...bar, volume: 0 }
      : bar
  );
  const line = anchoredVwap(sanitized, resolution.anchorIndex);
  const lastIndex = sanitized.length - 1;
  const lastBar = sanitized[lastIndex] as AnchoredVwapBar;
  const avwap = line[lastIndex] ?? null;
  if (avwap === null) {
    return {
      anchorDate: resolution.anchorDate,
      anchorIndex: resolution.anchorIndex,
      avwap: null,
      close: lastBar.close,
      distancePct: null,
      line,
      partialYear: resolution.partialYear,
      position: null,
      reclaimed: false,
      status: "no_volume",
    };
  }
  const distancePct =
    avwap > 0
      ? Math.round(((lastBar.close - avwap) / avwap) * 10_000) / 100
      : null;
  const position: AnchoredVwapPosition | null =
    distancePct === null
      ? null
      : Math.abs(distancePct) < 0.005
        ? "at"
        : distancePct > 0
          ? "above"
          : "below";
  const prevBar = lastIndex > 0 ? sanitized[lastIndex - 1] : undefined;
  const prevAvwap =
    lastIndex > 0 ? (line[lastIndex - 1] as number | null) : null;
  const reclaimed =
    prevBar !== undefined &&
    resolution.anchorIndex < lastIndex &&
    prevAvwap !== null &&
    lastBar.close > avwap &&
    prevBar.close <= prevAvwap;
  return {
    anchorDate: resolution.anchorDate,
    anchorIndex: resolution.anchorIndex,
    avwap,
    close: lastBar.close,
    distancePct,
    line,
    partialYear: resolution.partialYear,
    position,
    reclaimed,
    status: "ok",
  };
};
