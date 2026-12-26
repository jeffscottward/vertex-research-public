import type {
  MarketDailyColumns,
  MarketDailySeriesRepository,
} from "@darkfactory/db/server";
import type { RunMarketEdge } from "../contracts/market-edge.ts";
import { PORTFOLIO_RISK_BENCHMARK } from "../contracts/portfolio-risk.ts";
import type { SeriesPoint } from "../portfolio-edge.ts";
import { closePoints, runMarketEdge } from "../run-market-edge.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";
import { storageReadRequestFailedMessage } from "./storage-request-failed.ts";

// Stored daily closes of the market benchmark (SPY) for Portfolio Combos and the backtest detail
// reads. A missing store never fails a read; the answer carries the reason. Research only.

const isoDay = (t: number): string => new Date(t).toISOString().slice(0, 10);

type BenchmarkPrices = Readonly<{
  points: readonly SeriesPoint[] | null;
  /** Why `points` is null. */
  reason: string | null;
}>;

/**
 * Daily closes of the benchmark over the days of the runs. The closes leave dividends out, like
 * the bars of the engine, so a run that always holds the benchmark has an alpha of 0. Without
 * prices the combination still answers; only its edge test does not.
 */
export const loadBenchmark = async (
  repository: MarketDailySeriesRepository | undefined,
  equities: readonly (readonly Readonly<{ t: number }>[])[]
): Promise<BenchmarkPrices> => {
  if (repository === undefined)
    return {
      points: null,
      reason: storageNotConfiguredMessage("Daily series"),
    };
  const times = equities.flatMap((equity) => equity.map((point) => point.t));
  let columns: MarketDailyColumns | undefined;
  try {
    columns = (
      await repository.loadSeries([PORTFOLIO_RISK_BENCHMARK], {
        from: isoDay(times.reduce((low, t) => Math.min(low, t))),
        to: isoDay(times.reduce((high, t) => Math.max(high, t))),
      })
    ).get(PORTFOLIO_RISK_BENCHMARK);
  } catch {
    return {
      points: null,
      reason: storageReadRequestFailedMessage("Daily series"),
    };
  }
  if (columns === undefined || columns.dates.length === 0)
    return {
      points: null,
      reason: `No stored ${PORTFOLIO_RISK_BENCHMARK} prices on the days of these runs.`,
    };
  const { close, dates } = columns;
  return {
    points: dates.map((day, index) => ({
      t: Date.parse(day),
      value: close[index] as number,
    })),
    reason: null,
  };
};

/** One backtest against SPY for its detail read. A result without daily equity reads no closes. */
export const loadRunMarketEdge = async (
  repository: MarketDailySeriesRepository | undefined,
  points: readonly SeriesPoint[]
): Promise<RunMarketEdge> => {
  // The days first: an evening in New York is already the next day in UTC, so the range of the
  // raw times would leave out the first close.
  const daily = closePoints(points);
  const benchmark =
    daily === null || daily.length === 0
      ? { points: null, reason: null }
      : await loadBenchmark(repository, [daily]);
  return runMarketEdge(daily ?? points, benchmark.points, benchmark.reason);
};
