import type { MarketDailySeriesRepository } from "@darkfactory/db/server";
import type { RunMarketEdge } from "../contracts/market-edge.ts";
import type { SeriesPoint } from "../portfolio-edge.ts";
import { closePoints, runMarketEdge } from "../run-market-edge.ts";
import { loadBenchmark } from "./benchmark-prices.ts";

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
  return runMarketEdge(points, benchmark.points, benchmark.reason);
};
