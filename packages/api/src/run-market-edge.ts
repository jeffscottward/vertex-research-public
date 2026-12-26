// One backtest against the market, for the backtest detail pages: beta, alpha, t, returns and years
// against SPY, and the days without a SPY close. The formula is the one of Portfolio Combos
// (portfolio-edge.ts) with the run as the only slot. A missing close is reported and left out, never
// filled. Pure functions; research only, no order path.

import {
  MARKET_EDGE_GAPS_MAX,
  type RunMarketEdge,
} from "./contracts/market-edge.ts";
import { PORTFOLIO_RISK_BENCHMARK } from "./contracts/portfolio-risk.ts";
import {
  isNyseTradingDay,
  isoDayOf,
  nyseCloseMinute,
  utcDayOfIso,
} from "./nyse-calendar.ts";
import {
  alignSeries,
  edgesFor,
  type SeriesPoint,
  SHARED_DATE_SHARE,
  timeSeries,
} from "./portfolio-edge.ts";
import { newYorkClock } from "./signal-alerts.ts";

const DAY_MS = 86_400_000;
const NYSE_CLOSE_MINUTE = 16 * 60;

type Missing = RunMarketEdge["missing"];
const NONE_MISSING: Missing = { days: 0, gaps: [], gapsTotal: 0, runDays: 0 };

/**
 * The UTC day number of the close that a point holds, or null for a value from inside the day. A
 * date alone (UTC midnight) and New York midnight name the day; every other time must be at or
 * after the NYSE close of its New York day.
 */
const closeDay = (t: number): number | null => {
  if (t % DAY_MS === 0) return t / DAY_MS;
  const { day: date, minute } = newYorkClock(new Date(t));
  const day = utcDayOfIso(date);
  return minute === 0 || minute >= nyseCloseMinute(day, NYSE_CLOSE_MINUTE)
    ? day
    : null;
};

/**
 * The points stamped at UTC midnight like the stored closes; null without one close per day. A
 * series that mixes UTC midnights with other times is refused: 19:00 New York is midnight UTC in
 * winter only, so its points would change their day with the clock.
 */
export const closePoints = (
  points: readonly SeriesPoint[]
): SeriesPoint[] | null => {
  const seen = new Set<number>();
  const daily: SeriesPoint[] = [];
  const dates = points.filter((point) => point.t % DAY_MS === 0).length;
  if (dates > 0 && dates < points.length) return null;
  for (const point of points) {
    const day = closeDay(point.t);
    if (day === null || seen.has(day)) return null;
    seen.add(day);
    daily.push({ t: day * DAY_MS, value: point.value });
  }
  return daily;
};

/** The NYSE trading days of `days` without a close, joined to gaps over the days of the run. */
const missingCloses = (
  days: readonly number[],
  closes: ReadonlySet<number>
): Missing => {
  const gaps: Missing["gaps"] = [];
  let open = false;
  for (const day of days) {
    const date = isoDayOf(day);
    const last = gaps.at(-1);
    if (closes.has(day)) open = false;
    else if (open && last !== undefined) {
      last.days += 1;
      last.to = date;
    } else {
      gaps.push({ days: 1, from: date, to: date });
      open = true;
    }
  }
  return {
    days: gaps.reduce((sum, gap) => sum + gap.days, 0),
    gaps: gaps.slice(0, MARKET_EDGE_GAPS_MAX),
    gapsTotal: gaps.length,
    runDays: days.length,
  };
};

/**
 * The equity of one run against the daily closes of SPY. `closes` is null when the store has none;
 * `sourceReason` then says why.
 */
export const runMarketEdge = (
  points: readonly SeriesPoint[],
  closes: readonly SeriesPoint[] | null,
  sourceReason: string | null
): RunMarketEdge => {
  const without = (reason: RunMarketEdge["reason"]): RunMarketEdge => ({
    edge: null,
    missing: NONE_MISSING,
    reason,
    shared: null,
    sourceReason,
    symbol: PORTFOLIO_RISK_BENCHMARK,
  });
  if (points.length === 0) return without("no-equity");
  const daily = closePoints(points);
  if (daily === null) return without("not-daily");
  if (closes === null || closes.length === 0) return without("no-benchmark");
  const series = timeSeries(daily);
  const market = timeSeries(closes);
  const runDays = [...series.keys()]
    .map((t) => t / DAY_MS)
    .filter(isNyseTradingDay);
  const closeDays = new Set([...market.keys()].map((t) => t / DAY_MS));
  const missing = missingCloses(runDays, closeDays);
  const { alignment, times } = alignSeries([series, market]);
  const [first, last] = [times[0], times.at(-1)];
  if (first === undefined || last === undefined)
    return { ...without("too-short"), missing };
  // Days before the first or after the last close only shorten the comparison. Many missing closes
  // inside it do not: one return then covers a long gap and can set the whole result.
  const inside = runDays.filter(
    (day) => day * DAY_MS >= first && day * DAY_MS <= last
  );
  const covered = inside.filter((day) => closeDays.has(day)).length;
  if (covered < SHARED_DATE_SHARE * inside.length)
    return { ...without("benchmark-gaps"), missing };
  const [edge] = edgesFor([{ series, weight: 1 }], market);
  return {
    ...without(edge?.reason ?? null),
    edge: edge?.benchmark ?? null,
    missing,
    shared:
      alignment === "month-end"
        ? null
        : {
            from: isoDayOf(first / DAY_MS),
            returns: times.length - 1,
            to: isoDayOf(last / DAY_MS),
          },
  };
};
