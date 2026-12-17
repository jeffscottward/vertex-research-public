// 52-week high/low proximity screen (pure kernel shared by oRPC researchLenses.week52Screen and
// scripts/research-lenses/rotation-matrix.ts). Display and research screening only; no orders.

export const WEEK52_SORT_BY = [
  "volume",
  "pctAboveLow",
  "pctBelowHigh",
] as const;

export type Week52SortBy = (typeof WEEK52_SORT_BY)[number];

export const WEEK52_DEFAULTS = Object.freeze({
  limit: 50,
  minBars: 20,
  minPctAboveLow: 70,
  sortBy: "volume" as Week52SortBy,
  volumeWindow: 20,
  window: 252,
});

export type Week52WindowInput = Readonly<{
  asOf: string;
  avgVolume20: number | null;
  barCount: number;
  close: number;
  high52: number;
  latestVolume: number | null;
  low52: number;
  symbol: string;
}>;

export type Week52SeriesInput = Readonly<{
  asOf?: string | null;
  closes: readonly (number | null | undefined)[];
  highs?: readonly (number | null | undefined)[];
  lows?: readonly (number | null | undefined)[];
  symbol: string;
  volumes?: readonly (number | null | undefined)[];
}>;

export type Week52ScreenRow = Readonly<{
  asOf: string;
  avgVolume20: number | null;
  barCount: number;
  close: number;
  high52: number;
  latestVolume: number | null;
  low52: number;
  pctAboveLow: number;
  pctBelowHigh: number;
  rangePositionPct: number | null;
  symbol: string;
}>;

export type Week52ScreenOptions = Readonly<{
  limit?: number;
  maxPctBelowHigh?: number;
  minBars?: number;
  minPctAboveLow?: number;
  sortBy?: Week52SortBy;
  volumeWindow?: number;
  window?: number;
}>;

export type Week52ScreenResult = Readonly<{
  asOf: string | null;
  limit: number;
  matchedCount: number;
  maxPctBelowHigh: number | null;
  minPctAboveLow: number;
  rows: Week52ScreenRow[];
  skippedShortSeries: number;
  sortBy: Week52SortBy;
  universeSize: number;
}>;

type Candidate = Readonly<{
  asOf: string;
  avgVolume20: number | null;
  barCount: number;
  close: number;
  high52: number;
  latestVolume: number | null;
  low52: number;
  rawPctAboveLow: number;
  rawPctBelowHigh: number;
  rawRangePositionPct: number | null;
  symbol: string;
}>;

const isPositiveFinite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

const isNonNegativeFinite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;
const round2 = (value: number): number => Math.round(value * 100) / 100;

const compareVolumeDesc = (a: number | null, b: number | null): number => {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
};

const compareAscii = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const compareCandidates =
  (sortBy: Week52SortBy) =>
  (a: Candidate, b: Candidate): number => {
    if (sortBy === "pctAboveLow") {
      return (
        b.rawPctAboveLow - a.rawPctAboveLow ||
        compareVolumeDesc(a.latestVolume, b.latestVolume) ||
        a.rawPctBelowHigh - b.rawPctBelowHigh ||
        compareAscii(a.symbol, b.symbol)
      );
    }
    if (sortBy === "pctBelowHigh") {
      return (
        a.rawPctBelowHigh - b.rawPctBelowHigh ||
        compareVolumeDesc(a.latestVolume, b.latestVolume) ||
        b.rawPctAboveLow - a.rawPctAboveLow ||
        compareAscii(a.symbol, b.symbol)
      );
    }
    return (
      compareVolumeDesc(a.latestVolume, b.latestVolume) ||
      b.rawPctAboveLow - a.rawPctAboveLow ||
      a.rawPctBelowHigh - b.rawPctBelowHigh ||
      compareAscii(a.symbol, b.symbol)
    );
  };

const isValidWindowItem = (item: Week52WindowInput, minBars: number): boolean =>
  item.barCount >= minBars &&
  isPositiveFinite(item.close) &&
  isPositiveFinite(item.low52) &&
  isPositiveFinite(item.high52) &&
  item.low52 <= item.close &&
  item.close <= item.high52;

const toCandidate = (
  item: Week52WindowInput,
  minPctAboveLow: number,
  maxPctBelowHigh: number | null
): Candidate | null => {
  const rawPctAboveLow = ((item.close - item.low52) / item.low52) * 100;
  const rawPctBelowHigh = ((item.high52 - item.close) / item.high52) * 100;
  if (rawPctAboveLow < minPctAboveLow) return null;
  if (maxPctBelowHigh !== null && rawPctBelowHigh > maxPctBelowHigh) {
    return null;
  }
  const rawRangePositionPct =
    item.high52 > item.low52
      ? ((item.close - item.low52) / (item.high52 - item.low52)) * 100
      : null;
  return {
    asOf: item.asOf,
    avgVolume20: isNonNegativeFinite(item.avgVolume20)
      ? Math.round(item.avgVolume20)
      : null,
    barCount: item.barCount,
    close: item.close,
    high52: item.high52,
    latestVolume: isNonNegativeFinite(item.latestVolume)
      ? Math.round(item.latestVolume)
      : null,
    low52: item.low52,
    rawPctAboveLow,
    rawPctBelowHigh,
    rawRangePositionPct,
    symbol: item.symbol,
  };
};

/**
 * Screens pre-aggregated 52-week window stats (from Postgres `trailingWindowStats` or local arrays).
 * Filters and sorts on unrounded floats with deterministic ASCII symbol tie-breaking.
 */
export const screenWeek52WindowStats = (
  stats: readonly Week52WindowInput[],
  options: Week52ScreenOptions = {}
): Week52ScreenResult => {
  const limit = options.limit ?? WEEK52_DEFAULTS.limit;
  const minBars = options.minBars ?? WEEK52_DEFAULTS.minBars;
  const minPctAboveLow =
    options.minPctAboveLow ?? WEEK52_DEFAULTS.minPctAboveLow;
  const maxPctBelowHigh = options.maxPctBelowHigh ?? null;
  const sortBy = options.sortBy ?? WEEK52_DEFAULTS.sortBy;

  let skippedShortSeries = 0;
  let latestAsOf: string | null = null;
  const matched: Candidate[] = [];

  for (const item of stats) {
    if (!isValidWindowItem(item, minBars)) {
      skippedShortSeries += 1;
      continue;
    }
    if (item.asOf !== "" && (latestAsOf === null || item.asOf > latestAsOf)) {
      latestAsOf = item.asOf;
    }
    const candidate = toCandidate(item, minPctAboveLow, maxPctBelowHigh);
    if (candidate !== null) matched.push(candidate);
  }

  matched.sort(compareCandidates(sortBy));

  const rows: Week52ScreenRow[] = matched.slice(0, limit).map((item) => ({
    asOf: item.asOf,
    avgVolume20: item.avgVolume20,
    barCount: item.barCount,
    close: round6(item.close),
    high52: round6(item.high52),
    latestVolume: item.latestVolume,
    low52: round6(item.low52),
    pctAboveLow: round2(item.rawPctAboveLow),
    pctBelowHigh: round2(item.rawPctBelowHigh),
    rangePositionPct:
      item.rawRangePositionPct === null
        ? null
        : round2(item.rawRangePositionPct),
    symbol: item.symbol,
  }));

  return {
    asOf: latestAsOf,
    limit,
    matchedCount: matched.length,
    maxPctBelowHigh,
    minPctAboveLow,
    rows,
    skippedShortSeries,
    sortBy,
    universeSize: stats.length,
  };
};

const seriesToWindowInput = (
  security: Week52SeriesInput,
  window: number,
  volumeWindow: number
): Week52WindowInput => {
  const total = security.closes.length;
  const start = Math.max(0, total - window);
  let barCount = 0;
  let high52 = Number.NEGATIVE_INFINITY;
  let low52 = Number.POSITIVE_INFINITY;
  let lastClose = Number.NaN;
  let latestVolume: number | null = null;
  const recentVolumes: (number | null)[] = [];

  for (let i = start; i < total; i += 1) {
    const close = security.closes[i];
    if (!isPositiveFinite(close)) continue;
    const rawHigh = security.highs?.[i];
    const rawLow = security.lows?.[i];
    const high = isPositiveFinite(rawHigh) ? Math.max(rawHigh, close) : close;
    const low = isPositiveFinite(rawLow) ? Math.min(rawLow, close) : close;
    barCount += 1;
    high52 = Math.max(high52, high);
    low52 = Math.min(low52, low);
    lastClose = close;
    const vol = security.volumes?.[i];
    latestVolume = isNonNegativeFinite(vol) ? vol : null;
    recentVolumes.push(latestVolume);
  }

  const volSlice = recentVolumes
    .slice(-volumeWindow)
    .filter((val): val is number => val !== null);
  const avgVolume20 =
    volSlice.length > 0
      ? volSlice.reduce((sum, val) => sum + val, 0) / volSlice.length
      : null;

  return {
    asOf: security.asOf ?? "",
    avgVolume20,
    barCount,
    close: lastClose,
    high52: barCount > 0 ? high52 : Number.NaN,
    latestVolume,
    low52: barCount > 0 ? low52 : Number.NaN,
    symbol: security.symbol,
  };
};

/**
 * Pure array adapter for local scripts (`scripts/research-lenses/rotation-matrix.ts`):
 * derives trailing 52-week stats from raw close/high/low/volume arrays and delegates to
 * `screenWeek52WindowStats`.
 */
export const screen52WeekSeries = (
  securities: readonly Week52SeriesInput[],
  options: Week52ScreenOptions = {}
): Week52ScreenResult => {
  const window = options.window ?? WEEK52_DEFAULTS.window;
  const volumeWindow = options.volumeWindow ?? WEEK52_DEFAULTS.volumeWindow;
  return screenWeek52WindowStats(
    securities.map((security) =>
      seriesToWindowInput(security, window, volumeWindow)
    ),
    options
  );
};
