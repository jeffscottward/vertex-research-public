// What: reads the last price and the dividends of the last two years of one underlying from one
// Yahoo chart document, and estimates the earliest next ex-dividend date.
// Used by: share-risk.ts (options that can turn into shares) and server/portfolio-risk.ts.
// Yahoo lists past dividends only, so the next date is always an estimate. Pure; no I/O.
import { z } from "zod";

import {
  isNyseTradingDay,
  isoDayOf,
  nyseCloseMinute,
  previousNyseTradingDay,
  utcDayOfIso,
} from "../nyse-calendar.ts";
import { newYorkClock } from "../signal-alerts.ts";

/** Yahoo chart URL: two years of daily bars with dividends. IBKR writes "BRK B", Yahoo "BRK-B". */
export const underlyingQuoteUrl = (symbol: string): string =>
  `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol.replace(/[ ./]/gu, "-"))}?range=2y&interval=1d&events=div`;

const SESSION_OPEN_MINUTE = 9 * 60 + 30;
const SESSION_CLOSE_MINUTE = 16 * 60;
/** Oldest input during the session. */
const MAX_AGE_MS = 5 * 60_000;
/** Outside the session an input must be from the last half hour of the last session, or later. */
const CLOSE_WINDOW_MINUTES = 30;
/** Clocks of two hosts can differ this much. */
const CLOCK_ERROR_MS = 60_000;
/** Newest dividends that give the usual amount (one year of a quarterly payer). */
const RECENT_DIVIDENDS = 4;
/** A dividend above this multiple of the median is a special or an uneven one, not the usual one. */
const UNUSUAL_DIVIDEND_RATIO = 2;
/** The next ex-date can come this much earlier than the shortest gap of the last two years. */
const EX_DATE_MARGIN_DAYS = 7;
/** A dividend this much later than the longest gap means that the schedule changed. */
const EX_DATE_OVERDUE_DAYS = 10;

const QuoteChartSchema = z.object({
  chart: z.object({
    result: z
      .array(
        z.object({
          events: z
            .object({
              dividends: z
                .record(
                  z.string(),
                  z.object({
                    amount: z.number().positive(),
                    date: z.number().positive(),
                  })
                )
                .optional(),
            })
            .optional(),
          meta: z.object({
            regularMarketPrice: z.number().positive(),
            regularMarketTime: z.number().positive(),
          }),
        })
      )
      .min(1),
  }),
});

export type Dividend = Readonly<{
  amount: number;
  // YYYY-MM-DD
  exDate: string;
}>;

export type UnderlyingQuote = Readonly<{
  // Oldest first, one per date.
  dividends: readonly Dividend[];
  price: number;
}>;

/** Minutes after midnight, New York, when the regular session of `day` (YYYY-MM-DD) ends. */
export const sessionCloseMinute = (day: string): number =>
  nyseCloseMinute(utcDayOfIso(day), SESSION_CLOSE_MINUTE);

/**
 * True when a price or position from `at` is still the current one: at most five minutes old during
 * the session, from the last close or later outside it. Options of some funds trade 15 minutes
 * longer than the shares and before the open, so their mark can then be newer than the price.
 */
export const isCurrentAt = (at: Date, now: Date): boolean => {
  const age = now.getTime() - at.getTime();
  if (!(age >= -CLOCK_ERROR_MS)) return false;
  const clock = newYorkClock(now);
  const today = utcDayOfIso(clock.day);
  const started =
    isNyseTradingDay(today) && clock.minute >= SESSION_OPEN_MINUTE;
  if (started && clock.minute < sessionCloseMinute(clock.day))
    return age <= MAX_AGE_MS;
  const lastSession = started ? clock.day : previousNyseTradingDay(today);
  const { day, minute } = newYorkClock(at);
  return (
    day > lastSession ||
    (day === lastSession &&
      minute >= sessionCloseMinute(lastSession) - CLOSE_WINDOW_MINUTES)
  );
};

/** The quote, or null when the document is not a chart or its price is not current. */
export const underlyingQuoteFromYahoo = (
  raw: unknown,
  now: Date
): UnderlyingQuote | null => {
  const chart = QuoteChartSchema.safeParse(raw).data?.chart.result[0];
  if (chart === undefined) return null;
  const { regularMarketPrice, regularMarketTime } = chart.meta;
  if (!isCurrentAt(new Date(regularMarketTime * 1000), now)) return null;
  const amounts = new Map<string, number>();
  for (const { amount, date } of Object.values(chart.events?.dividends ?? {})) {
    const exDate = new Date(date * 1000).toISOString().slice(0, 10);
    amounts.set(exDate, (amounts.get(exDate) ?? 0) + amount);
  }
  return {
    dividends: [...amounts]
      .map(([exDate, amount]) => ({ amount, exDate }))
      .toSorted((left, right) => left.exDate.localeCompare(right.exDate)),
    price: regularMarketPrice,
  };
};

// Upper median: a value of the list, not an average of two.
const median = (values: readonly number[]): number =>
  values.toSorted((left, right) => left - right)[
    Math.floor(values.length / 2)
  ] as number;

/**
 * none: no dividend in two years. no-estimate: one dividend only, or the next one is overdue.
 * expected: the ex-date comes on `earliestExDate` or later (never before today). `usualAmount` is
 * the largest recent dividend without the unusual ones, `largestAmount` the largest of all.
 * Every choice is on the early and large side: a warning too many is better than one too few.
 */
export type NextDividend =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "no-estimate" }>
  | Readonly<{
      kind: "expected";
      earliestExDate: string;
      largestAmount: number;
      usualAmount: number;
    }>;

export const nextDividend = (
  dividends: readonly Dividend[],
  // YYYY-MM-DD in New York
  today: string
): NextDividend => {
  if (dividends.length === 0) return { kind: "none" };
  const days = dividends.map((dividend) => utcDayOfIso(dividend.exDate));
  const gaps = days.slice(1).map((day, index) => day - (days[index] as number));
  const last = days.at(-1) as number;
  const now = utcDayOfIso(today);
  if (
    gaps.length === 0 ||
    last + Math.max(...gaps) + EX_DATE_OVERDUE_DAYS < now
  )
    return { kind: "no-estimate" };
  const amounts = dividends.map((dividend) => dividend.amount);
  const limit = median(amounts) * UNUSUAL_DIVIDEND_RATIO;
  return {
    earliestExDate: isoDayOf(
      Math.max(now, last + Math.min(...gaps) - EX_DATE_MARGIN_DAYS)
    ),
    kind: "expected",
    largestAmount: Math.max(...amounts),
    usualAmount: Math.max(
      ...amounts.filter((amount) => amount <= limit).slice(-RECENT_DIVIDENDS)
    ),
  };
};
