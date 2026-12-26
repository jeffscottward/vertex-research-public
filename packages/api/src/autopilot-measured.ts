// What a stored Autopilot candidate adds, from its stored out-of-sample equity points: alpha over
// its own underlying and over the S&P 500, and the change of a portfolio's drawdown. Read-only
// research numbers. No gate check, status or promotion rule reads them: the gate checks with
// similar names ask for option returns after time decay and roll cost, which these are not. Pure
// functions; no order path. Method: docs/vertex-rebuild/autopilot.md.

import type { AutopilotMeasuredOutput } from "./contracts/autopilot.ts";
import { drawdownSeries } from "./portfolio-combination.ts";
import {
  type BenchmarkComparison,
  compareWithBenchmark,
  EDGE_MIN_OBSERVATIONS,
  EDGE_MIN_YEARS,
  type SeriesPoint,
  type TimeSeries,
  timeSeries,
} from "./portfolio-edge.ts";

const DAY_MS = 86_400_000;
const YEAR_MS = 365.25 * DAY_MS;

type AlphaRow = AutopilotMeasuredOutput["alphas"][number];
type DrawdownRow = AutopilotMeasuredOutput["drawdown"];

const NOT_GATED =
  "The gate has not run on this candidate, so it has no stored out-of-sample returns.";

/** Prices of one symbol, or the sentence that says why there are none. */
export type MeasuredPrices = Readonly<{
  points: readonly SeriesPoint[] | null;
  reason: string | null;
  symbol: string;
}>;

/**
 * Points as a time series. Daily points move to their UTC midnight, the stamp of the daily price
 * store, because some sources stamp a daily bar at the session open.
 */
const seriesOf = (
  points: readonly SeriesPoint[],
  timeframe: string
): TimeSeries =>
  timeSeries(
    timeframe === "1d"
      ? points.map(({ t, value }) => ({ t: t - (t % DAY_MS), value }))
      : points
  );

/** Years are rounded down, so 2.96 years never reads as the 3 that it misses. */
const tooShort = (returns: number, years: number): string =>
  `Too short: ${returns} returns over ${(Math.floor(years * 10) / 10).toFixed(1)} years. An estimate needs at least ${EDGE_MIN_OBSERVATIONS} returns and ${EDGE_MIN_YEARS} years.`;

/**
 * The stored equity points from the out-of-sample split on. `reason` says why they cannot carry an
 * estimate, whatever the prices are; the caller then needs no prices.
 */
export const outOfSampleOf = (
  curve: readonly Readonly<{ equity: number; t: string }>[],
  splitT: string | null
): Readonly<{ points: readonly SeriesPoint[]; reason: string | null }> => {
  if (splitT === null) return { points: [], reason: NOT_GATED };
  const split = Date.parse(splitT);
  const points = curve
    .map((point) => ({ t: Date.parse(point.t), value: point.equity }))
    .filter((point) => point.t >= split);
  const returns = Math.max(0, points.length - 1);
  const years = ((points.at(-1)?.t ?? 0) - (points[0]?.t ?? 0)) / YEAR_MS;
  return {
    points,
    reason:
      returns < EDGE_MIN_OBSERVATIONS || years < EDGE_MIN_YEARS
        ? tooShort(returns, years)
        : null,
  };
};

const noEstimate = (
  comparison: BenchmarkComparison,
  symbol: string
): string => {
  switch (comparison.reason) {
    case "different-dates":
      return `The stored returns and the ${symbol} prices are from different times.`;
    case "too-short":
      return tooShort(comparison.run.length, comparison.years);
    default:
      return `The candidate or ${symbol} did not move in this period.`;
  }
};

const compare = (
  run: TimeSeries,
  prices: MeasuredPrices,
  timeframe: string
): BenchmarkComparison | string =>
  prices.points === null || prices.points.length === 0
    ? (prices.reason ?? `No stored ${prices.symbol} prices.`)
    : compareWithBenchmark(run, seriesOf(prices.points, timeframe));

const alphaRow = (
  comparison: BenchmarkComparison | string,
  symbol: string
): AlphaRow => {
  if (typeof comparison === "string")
    return { estimate: null, reason: comparison, symbol };
  return comparison.alpha === null
    ? { estimate: null, reason: noEstimate(comparison, symbol), symbol }
    : { estimate: comparison.alpha, reason: null, symbol };
};

/** Value path that starts at 1. */
const pathOf = (returns: readonly number[]): number[] => {
  const path = [1];
  for (const change of returns)
    path.push((path.at(-1) as number) * (1 + change));
  return path;
};

const worstFall = (path: readonly number[]): number =>
  Math.max(...drawdownSeries(path));

/**
 * Half the money in the market fund; the other half in the candidate, or in cash. Both halves are
 * bought once and held. Against cash, only the candidate's own gains and losses count: holding less
 * of the fund is not a benefit of the candidate.
 */
const drawdownRow = (
  comparison: BenchmarkComparison | string,
  symbol: string
): DrawdownRow => {
  if (typeof comparison === "string")
    return { estimate: null, reason: comparison, symbol };
  if (comparison.reason !== null)
    return { estimate: null, reason: noEstimate(comparison, symbol), symbol };
  const market = pathOf(comparison.benchmark);
  const run = pathOf(comparison.run);
  const withCash = worstFall(market.map((value) => value + 1));
  if (withCash === 0)
    return {
      estimate: null,
      reason: `${symbol} did not fall in this period, so there is no drawdown to change.`,
      symbol,
    };
  const withCandidate = worstFall(
    market.map((value, index) => value + (run[index] as number))
  );
  return {
    estimate: {
      maxDrawdownWithCandidate: -withCandidate,
      maxDrawdownWithCash: -withCash,
      observations: comparison.run.length,
      reduction: 1 - withCandidate / withCash,
      years: comparison.years,
    },
    reason: null,
    symbol,
  };
};

/**
 * Alpha over the underlying, alpha over the market fund when that is another symbol, and the
 * change of the market fund's drawdown.
 */
export const measureCandidate = (
  points: readonly SeriesPoint[],
  underlying: MeasuredPrices,
  market: MeasuredPrices,
  timeframe: string
): AutopilotMeasuredOutput => {
  const run = seriesOf(points, timeframe);
  const againstMarket = compare(run, market, timeframe);
  return {
    alphas: [
      ...(underlying.symbol === market.symbol
        ? []
        : [alphaRow(compare(run, underlying, timeframe), underlying.symbol)]),
      alphaRow(againstMarket, market.symbol),
    ],
    drawdown: drawdownRow(againstMarket, market.symbol),
  };
};
