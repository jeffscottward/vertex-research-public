import type { MarketBarColumns } from "@darkfactory/db/server";

import type { PlannerBarSource } from "../contracts/intraday-planner.ts";
import { isNyseTradingDay, isoDayOf, utcDayOfIso } from "../nyse-calendar.ts";
import { newYorkTime } from "../server/merged-bars.ts";
import {
  closeMinuteOf,
  type IntradaySession,
  intradaySessions,
  type PlannerBar,
  REGULAR_OPEN,
} from "./sessions.ts";

/** Open, high, low and close of one 5-minute bucket. */
export type Ohlc = readonly [o: number, h: number, l: number, c: number];
export type DayPlan = Readonly<{
  day: string;
  /** Buckets from 09:30; the rest of the session repeats the last one's close. */
  open: readonly Ohlc[];
  /** Buckets that end at 09:30. */
  premarket?: readonly Ohlc[];
  volume?: number;
  premarketVolume?: number;
  source?: PlannerBarSource;
  /** Last bucket start to include (default: the closing bucket). */
  until?: number;
}>;

const barAt = (
  day: string,
  minute: number,
  [o, h, l, c]: Ohlc,
  v: number,
  source: PlannerBarSource
): PlannerBar => ({
  c,
  h,
  l,
  o,
  source,
  t: newYorkTime(day, minute).getTime(),
  v,
});

export const dayBars = ({
  day,
  open,
  premarket = [],
  premarketVolume = 0,
  source = "yahoo",
  until = closeMinuteOf(day) - 5,
  volume = 100,
}: DayPlan): PlannerBar[] => {
  const flat = open.at(-1)?.[3] ?? 0;
  const bars = premarket.map((bar, index) =>
    barAt(
      day,
      REGULAR_OPEN - 5 * (premarket.length - index),
      bar,
      premarketVolume,
      source
    )
  );
  for (let minute = REGULAR_OPEN; minute <= until; minute += 5)
    bars.push(
      barAt(
        day,
        minute,
        open[(minute - REGULAR_OPEN) / 5] ?? [flat, flat, flat, flat],
        volume,
        source
      )
    );
  return bars;
};

export const sessionsOf = (...days: readonly DayPlan[]): IntradaySession[] =>
  intradaySessions(days.flatMap(dayBars));

/** Daily bars on consecutive NYSE sessions, the first on `from`. */
export const dailyColumns = (
  bars: readonly Ohlc[],
  from = "2026-10-05"
): MarketBarColumns => {
  const days: number[] = [];
  for (let day = utcDayOfIso(from); days.length < bars.length; day += 1)
    if (isNyseTradingDay(day)) days.push(Date.parse(isoDayOf(day)));
  const column = (index: 0 | 1 | 2 | 3) =>
    Float64Array.from(bars.map((bar) => bar[index]));
  return {
    c: column(3),
    h: column(1),
    l: column(2),
    o: column(0),
    t: Float64Array.from(days),
  };
};
