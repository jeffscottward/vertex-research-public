// Pure watchlist technical screener model (research display only; never an order input).
// Reuses Wilder RSI(14) from @darkfactory/shared/indicators and EMA, MACD, Bollinger from
// apps/web/src/features/charts/indicator-math.ts over daily OHLCV bars.

import { rsi } from "@darkfactory/shared/indicators";
import type { StatusBadgeProps } from "@darkfactory/ui";
import { bollinger, ema, macd } from "../../features/charts/indicator-math.ts";
import type { DailyBar } from "./watchlist-analytics.ts";

export const TECHNICALS_FILTERS = [
  "all",
  "bullish",
  "bearish",
  "oversold",
  "overbought",
  "macd-cross",
] as const;
export type TechnicalsFilter = (typeof TECHNICALS_FILTERS)[number];

export type EmaTrendState = "uptrend" | "downtrend" | "mixed" | "insufficient";
export type MacdCrossState = "bullish" | "bearish" | "none" | "insufficient";
export type TechnicalRegime =
  | "strong-bullish"
  | "bullish"
  | "neutral"
  | "bearish"
  | "strong-bearish"
  | "insufficient";

export type TechnicalRow = Readonly<{
  symbol: string;
  barCount: number;
  close: number | null;
  changePct: number | null;
  rsi14: number | null;
  rsiFlag: "oversold" | "overbought" | null;
  emaTrend: EmaTrendState;
  macdHistogram: number | null;
  macdCross: MacdCrossState;
  rvol20: number | null;
  rvolReason: string | null;
  bollingerPctB: number | null;
  score: number | null;
  regime: TechnicalRegime;
}>;

export const TECHNICALS_FILTER_LABELS: Readonly<
  Record<TechnicalsFilter, string>
> = Object.freeze({
  all: "All",
  bearish: "Bearish",
  bullish: "Bullish",
  "macd-cross": "MACD cross",
  overbought: "RSI > 70",
  oversold: "RSI < 30",
});

export const EMA_TREND_LABELS: Readonly<Record<EmaTrendState, string>> =
  Object.freeze({
    downtrend: "Downtrend",
    insufficient: "Need 50+ bars",
    mixed: "Mixed",
    uptrend: "Uptrend",
  });

export const EMA_TREND_SORT_RANK: Readonly<
  Record<EmaTrendState, number | null>
> = Object.freeze({
  downtrend: -1,
  insufficient: null,
  mixed: 0,
  uptrend: 1,
});

export const MACD_CROSS_LABELS: Readonly<Record<MacdCrossState, string>> =
  Object.freeze({
    bearish: "Bearish cross",
    bullish: "Bullish cross",
    insufficient: "Need 35+ bars",
    none: "No recent cross",
  });

export const REGIME_META: Readonly<
  Record<
    TechnicalRegime,
    Readonly<{ label: string; status: StatusBadgeProps["status"] }>
  >
> = Object.freeze({
  bearish: { label: "Bearish", status: "warning" },
  bullish: { label: "Bullish", status: "success" },
  insufficient: { label: "Insufficient history", status: "info" },
  neutral: { label: "Neutral", status: "neutral" },
  "strong-bearish": { label: "Strong bearish", status: "destructive" },
  "strong-bullish": { label: "Strong bullish", status: "success" },
});

const RSI_PERIOD = 14;
const RVOL_LOOKBACK = 20;

const computeRsi14 = (closes: readonly number[]): number | null => {
  if (closes.length < RSI_PERIOD + 1) return null;
  const series = rsi(closes, RSI_PERIOD);
  const last = series.at(-1) as number;
  // Shared rsi() emits NaN on a flat warmup-complete series (0 gain, 0 loss); map to neutral 50.
  return Number.isNaN(last) ? 50 : last;
};

const computeMacdCross = (
  histogram: readonly (number | null)[]
): MacdCrossState => {
  const recent: number[] = [];
  for (let i = histogram.length - 1; i >= 0 && recent.length < 3; i -= 1) {
    const value = histogram[i];
    if (typeof value === "number" && Number.isFinite(value))
      recent.unshift(value);
  }
  if (recent.length < 2) return "insufficient";
  const lastIndex = recent.length - 1;
  const checkPair = (
    prev: number,
    curr: number
  ): "bullish" | "bearish" | null => {
    if (prev <= 0 && curr > 0) return "bullish";
    if (prev >= 0 && curr < 0) return "bearish";
    return null;
  };
  const latestCross = checkPair(
    recent[lastIndex - 1] as number,
    recent[lastIndex] as number
  );
  if (latestCross !== null) return latestCross;
  if (recent.length === 3) {
    const priorCross = checkPair(recent[0] as number, recent[1] as number);
    if (priorCross !== null) return priorCross;
  }
  return "none";
};

const computeContiguousRvol = (
  bars: readonly DailyBar[]
): Readonly<{ value: number | null; reason: string | null }> => {
  if (bars.length < RVOL_LOOKBACK + 1)
    return { reason: "Need 21 bars with volume", value: null };
  const latest = bars.at(-1) as DailyBar;
  const prior = bars.slice(-(RVOL_LOOKBACK + 1), -1);
  if (latest.volume === null || prior.some((bar) => bar.volume === null))
    return { reason: "No volume in bar feed", value: null };
  const sum = prior.reduce((total, bar) => total + (bar.volume as number), 0);
  const mean = sum / RVOL_LOOKBACK;
  if (mean <= 0) return { reason: "Prior 20-day volume is zero", value: null };
  return { reason: null, value: latest.volume / mean };
};

const regimeForScore = (score: number): TechnicalRegime => {
  if (score >= 3) return "strong-bullish";
  if (score >= 1) return "bullish";
  if (score <= -3) return "strong-bearish";
  if (score <= -1) return "bearish";
  return "neutral";
};

const classifyEmaTrend = (
  close: number | null,
  ema20: number | null,
  ema50: number | null
): EmaTrendState => {
  if (close === null || ema20 === null || ema50 === null) return "insufficient";
  if (close > ema20 && ema20 > ema50) return "uptrend";
  if (close < ema20 && ema20 < ema50) return "downtrend";
  return "mixed";
};

const scoreVote = (
  value: number | null,
  high: number,
  low: number
): number | null => {
  if (value === null) return null;
  if (value >= high) return 1;
  if (value <= low) return -1;
  return 0;
};

const computeMomentumScore = (
  inputs: Readonly<{
    rsi14: number | null;
    emaTrend: EmaTrendState;
    macdHistogram: number | null;
    bollingerPctB: number | null;
  }>
): Readonly<{ score: number | null; regime: TechnicalRegime }> => {
  const votes = [
    scoreVote(inputs.rsi14, 55, 45),
    EMA_TREND_SORT_RANK[inputs.emaTrend],
    inputs.macdHistogram === null ? null : Math.sign(inputs.macdHistogram),
    scoreVote(inputs.bollingerPctB, 0.6, 0.4),
  ].filter((vote): vote is number => vote !== null);

  if (votes.length < 2) return { regime: "insufficient", score: null };
  const score = votes.reduce((total, vote) => total + vote, 0);
  return { regime: regimeForScore(score), score };
};

export const computeTechnicalRow = (
  symbol: string,
  bars: readonly DailyBar[]
): TechnicalRow => {
  const closes = bars.map((bar) => bar.close);
  const last = bars.at(-1);
  const prev = bars.length >= 2 ? bars.at(-2) : undefined;
  const close = last?.close ?? null;
  const changePct =
    last !== undefined && prev !== undefined
      ? ((last.close - prev.close) / prev.close) * 100
      : null;

  const rsi14 = computeRsi14(closes);
  const rsiFlag =
    rsi14 === null
      ? null
      : rsi14 < 30
        ? "oversold"
        : rsi14 > 70
          ? "overbought"
          : null;

  const emaTrend = classifyEmaTrend(
    close,
    ema(closes, 20).at(-1) ?? null,
    ema(closes, 50).at(-1) ?? null
  );

  const macdResult = macd(closes, 12, 26, 9);
  const macdHistogram = macdResult.histogram.at(-1) ?? null;
  const macdCross = computeMacdCross(macdResult.histogram);

  const rvol = computeContiguousRvol(bars);

  const bb = bollinger(closes, 20, 2);
  const bbUpper = bb.upper.at(-1) ?? null;
  const bbLower = bb.lower.at(-1) ?? null;
  const bollingerPctB =
    close !== null && bbUpper !== null && bbLower !== null && bbUpper > bbLower
      ? (close - bbLower) / (bbUpper - bbLower)
      : null;

  const { score, regime } = computeMomentumScore({
    bollingerPctB,
    emaTrend,
    macdHistogram,
    rsi14,
  });

  return {
    barCount: bars.length,
    bollingerPctB,
    changePct,
    close,
    emaTrend,
    macdCross,
    macdHistogram,
    regime,
    rsi14,
    rsiFlag,
    rvol20: rvol.value,
    rvolReason: rvol.reason,
    score,
    symbol,
  };
};

export const filterTechnicalRows = (
  rows: readonly TechnicalRow[],
  filter: TechnicalsFilter
): TechnicalRow[] => {
  if (filter === "all") return [...rows];
  return rows.filter((row) => {
    if (filter === "bullish")
      return row.regime === "strong-bullish" || row.regime === "bullish";
    if (filter === "bearish")
      return row.regime === "strong-bearish" || row.regime === "bearish";
    if (filter === "oversold") return row.rsi14 !== null && row.rsi14 < 30;
    if (filter === "overbought") return row.rsi14 !== null && row.rsi14 > 70;
    return row.macdCross === "bullish" || row.macdCross === "bearish";
  });
};
