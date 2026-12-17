import { sma } from "@darkfactory/shared/indicators";

// Multi-bar tight price-range consolidation + contracting-volume detector
// (Signal #33 from @figuringoutmoney gap analysis). Pure functions only;
// exact formula parity with services/research/strategies/published_rules.py
// (`tight_base_volume_dryup`). Research marker only: never authorizes an order.

export type TightBaseBar = Readonly<{
  date: string;
  high: number;
  low: number;
  close: number;
  volume: number | null;
}>;

export const TIGHT_BASE_REASONS = [
  "detected",
  "insufficient_bars",
  "invalid_ohlc",
  "missing_volume",
  "flat_range",
  "thresholds_not_met",
] as const;

export type TightBaseReason = (typeof TIGHT_BASE_REASONS)[number];

export type TightBaseOptions = Readonly<{
  baseBars?: number;
  lookback?: number;
  maxBaseWidthPct?: number;
  maxRangeRatio?: number;
  maxVolumeRatio?: number;
  requireUptrend?: boolean;
  trendPeriod?: number | null;
}>;

export type ResolvedTightBaseOptions = Readonly<{
  baseBars: number;
  lookback: number;
  maxBaseWidthPct: number;
  maxRangeRatio: number;
  maxVolumeRatio: number;
  requireUptrend: boolean;
  trendPeriod: number | null;
}>;

export const TIGHT_BASE_DEFAULTS: ResolvedTightBaseOptions = Object.freeze({
  baseBars: 5,
  lookback: 20,
  maxBaseWidthPct: 0.08,
  maxRangeRatio: 0.65,
  maxVolumeRatio: 0.75,
  requireUptrend: false,
  trendPeriod: 50,
});

export type TightBaseEvaluation = Readonly<{
  aboveTrendMa: boolean | null;
  baseBars: number;
  baseHigh: number | null;
  baseLow: number | null;
  baseWidthPct: number | null;
  detected: boolean;
  endDate: string | null;
  lookback: number;
  rangeRatio: number | null;
  reason: TightBaseReason;
  startDate: string | null;
  volumeRatio: number | null;
}>;

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const round6 = (value: number): number => {
  const scaled = value * 1e6;
  return Number.isFinite(scaled) ? Math.round(scaled) / 1e6 : value;
};

const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

const isValidOhlc = (bar: TightBaseBar): boolean =>
  finite(bar.high) &&
  finite(bar.low) &&
  finite(bar.close) &&
  bar.close > 0 &&
  bar.high >= bar.low &&
  bar.low <= bar.close &&
  bar.close <= bar.high;

const isValidVolume = (volume: number | null): volume is number =>
  finite(volume) && volume >= 0;

/** Validates and fills defaults for tight-base + volume dry-up detection. */
export const resolveTightBaseOptions = (
  options: TightBaseOptions = {}
): ResolvedTightBaseOptions => {
  const baseBars = options.baseBars ?? TIGHT_BASE_DEFAULTS.baseBars;
  const lookback = options.lookback ?? TIGHT_BASE_DEFAULTS.lookback;
  const maxRangeRatio =
    options.maxRangeRatio ?? TIGHT_BASE_DEFAULTS.maxRangeRatio;
  const maxBaseWidthPct =
    options.maxBaseWidthPct ?? TIGHT_BASE_DEFAULTS.maxBaseWidthPct;
  const maxVolumeRatio =
    options.maxVolumeRatio ?? TIGHT_BASE_DEFAULTS.maxVolumeRatio;
  const trendPeriod =
    options.trendPeriod === undefined
      ? TIGHT_BASE_DEFAULTS.trendPeriod
      : options.trendPeriod;
  const requireUptrend =
    options.requireUptrend ?? TIGHT_BASE_DEFAULTS.requireUptrend;

  if (!Number.isSafeInteger(baseBars) || baseBars < 3)
    throw new RangeError("baseBars must be an integer >= 3");
  if (!Number.isSafeInteger(lookback) || lookback <= baseBars)
    throw new RangeError("lookback must be an integer > baseBars");
  if (!finite(maxRangeRatio) || maxRangeRatio <= 0 || maxRangeRatio > 1)
    throw new RangeError("maxRangeRatio must be a finite number in (0, 1]");
  if (!finite(maxBaseWidthPct) || maxBaseWidthPct <= 0)
    throw new RangeError("maxBaseWidthPct must be a finite number > 0");
  if (!finite(maxVolumeRatio) || maxVolumeRatio <= 0 || maxVolumeRatio > 1)
    throw new RangeError("maxVolumeRatio must be a finite number in (0, 1]");
  if (
    trendPeriod !== null &&
    (!Number.isSafeInteger(trendPeriod) || trendPeriod < 1)
  )
    throw new RangeError("trendPeriod must be null or an integer >= 1");

  return {
    baseBars,
    lookback,
    maxBaseWidthPct,
    maxRangeRatio,
    maxVolumeRatio,
    requireUptrend,
    trendPeriod,
  };
};

const emptyEvaluation = (
  resolved: ResolvedTightBaseOptions,
  reason: Exclude<TightBaseReason, "detected" | "thresholds_not_met">,
  startDate: string | null = null,
  endDate: string | null = null
): TightBaseEvaluation => ({
  aboveTrendMa: null,
  baseBars: resolved.baseBars,
  baseHigh: null,
  baseLow: null,
  baseWidthPct: null,
  detected: false,
  endDate,
  lookback: resolved.lookback,
  rangeRatio: null,
  reason,
  startDate,
  volumeRatio: null,
});

const evaluateWithResolved = (
  bars: readonly TightBaseBar[],
  index: number,
  resolved: ResolvedTightBaseOptions,
  trendSma: Float64Array | null
): TightBaseEvaluation => {
  if (
    !Number.isSafeInteger(index) ||
    index < resolved.lookback - 1 ||
    index >= bars.length
  )
    return emptyEvaluation(resolved, "insufficient_bars");

  const lookbackSlice = bars.slice(index - resolved.lookback + 1, index + 1);
  const baseSlice = bars.slice(index - resolved.baseBars + 1, index + 1);
  const startDate = (baseSlice[0] as TightBaseBar).date;
  const currentBar = bars[index] as TightBaseBar;
  const endDate = currentBar.date;

  if (!lookbackSlice.every(isValidOhlc))
    return emptyEvaluation(resolved, "invalid_ohlc", startDate, endDate);

  const lookbackVolumes: number[] = [];
  for (const bar of lookbackSlice) {
    if (!isValidVolume(bar.volume))
      return emptyEvaluation(resolved, "missing_volume", startDate, endDate);
    lookbackVolumes.push(bar.volume);
  }
  const lookbackMeanVol = mean(lookbackVolumes);
  if (lookbackMeanVol <= 0)
    return emptyEvaluation(resolved, "missing_volume", startDate, endDate);

  const lookbackRanges = lookbackSlice.map((bar) => bar.high - bar.low);
  const lookbackMeanRange = mean(lookbackRanges);
  if (lookbackMeanRange <= 0)
    return emptyEvaluation(resolved, "flat_range", startDate, endDate);

  const baseRanges = baseSlice.map((bar) => bar.high - bar.low);
  const baseVolumes = baseSlice.map((bar) => bar.volume as number);
  const baseHigh = Math.max(...baseSlice.map((bar) => bar.high));
  const baseLow = Math.min(...baseSlice.map((bar) => bar.low));

  const rangeRatio = mean(baseRanges) / lookbackMeanRange;
  const baseWidthPct = (baseHigh - baseLow) / currentBar.close;
  const volumeRatio = mean(baseVolumes) / lookbackMeanVol;

  const trendValue = trendSma?.[index];
  const aboveTrendMa =
    trendValue !== undefined && finite(trendValue)
      ? currentBar.close > trendValue
      : null;

  const detected =
    rangeRatio <= resolved.maxRangeRatio &&
    baseWidthPct <= resolved.maxBaseWidthPct &&
    volumeRatio <= resolved.maxVolumeRatio &&
    (!resolved.requireUptrend || aboveTrendMa === true);

  return {
    aboveTrendMa,
    baseBars: resolved.baseBars,
    baseHigh: round6(baseHigh),
    baseLow: round6(baseLow),
    baseWidthPct: round6(baseWidthPct),
    detected,
    endDate,
    lookback: resolved.lookback,
    rangeRatio: round6(rangeRatio),
    reason: detected ? "detected" : "thresholds_not_met",
    startDate,
    volumeRatio: round6(volumeRatio),
  };
};

const computeTrendSma = (
  bars: readonly TightBaseBar[],
  trendPeriod: number | null
): Float64Array | null => {
  if (trendPeriod === null) return null;
  const closes = bars.map((bar) => bar.close);
  return closes.every(finite) ? sma(closes, trendPeriod) : null;
};

/** Evaluates tight-base consolidation + volume dry-up at one bar index. */
export const evaluateTightBaseAt = (
  bars: readonly TightBaseBar[],
  index: number,
  options: TightBaseOptions = {}
): TightBaseEvaluation => {
  const resolved = resolveTightBaseOptions(options);
  return evaluateWithResolved(
    bars,
    index,
    resolved,
    computeTrendSma(bars, resolved.trendPeriod)
  );
};

/** Evaluates tight-base consolidation + volume dry-up across every bar in chronological order. */
export const scanTightBaseVolumeDryup = (
  bars: readonly TightBaseBar[],
  options: TightBaseOptions = {}
): TightBaseEvaluation[] => {
  const resolved = resolveTightBaseOptions(options);
  const trendSma = computeTrendSma(bars, resolved.trendPeriod);
  return bars.map((_, index) =>
    evaluateWithResolved(bars, index, resolved, trendSma)
  );
};

/** Evaluates tight-base consolidation + volume dry-up on the latest completed bar. */
export const detectLatestTightBase = (
  bars: readonly TightBaseBar[],
  options: TightBaseOptions = {}
): TightBaseEvaluation => {
  const resolved = resolveTightBaseOptions(options);
  if (bars.length === 0) return emptyEvaluation(resolved, "insufficient_bars");
  return evaluateWithResolved(
    bars,
    bars.length - 1,
    resolved,
    computeTrendSma(bars, resolved.trendPeriod)
  );
};
