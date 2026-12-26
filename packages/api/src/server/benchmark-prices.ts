import type {
  MarketDailyColumns,
  MarketDailySeriesRepository,
} from "@darkfactory/db/server";

import { PORTFOLIO_RISK_BENCHMARK } from "../contracts/portfolio-risk.ts";
import type { SeriesPoint } from "../portfolio-edge.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";
import { storageReadRequestFailedMessage } from "./storage-request-failed.ts";

const isoDay = (t: number): string => new Date(t).toISOString().slice(0, 10);

export type PriceSeries = Readonly<{
  points: readonly SeriesPoint[] | null;
  /** Why `points` is null. */
  reason: string | null;
}>;

/**
 * Daily closes of the benchmark from the first to the last day of `equities`. The closes leave dividends
 * out, like the bars of the engine, so a run that always holds the benchmark has an alpha of 0.
 * Without prices the caller still answers; only its edge test does not.
 */
export const loadBenchmark = async (
  repository: MarketDailySeriesRepository | undefined,
  equities: readonly (readonly Readonly<{ t: number }>[])[]
): Promise<PriceSeries> => {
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
      reason: `No stored ${PORTFOLIO_RISK_BENCHMARK} prices on these days.`,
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
