import type { PlannerBarSource } from "../contracts/intraday-planner.ts";
import {
  isNyseTradingDay,
  isoDayOf,
  nyseCloseMinute,
  utcDayOfIso,
} from "../nyse-calendar.ts";
import { newYorkOffset } from "../strategy-dsl-compile/indicators.ts";

// Intraday bars grouped into NYSE sessions of 5-minute buckets. Every reader of the planner works on
// these buckets, so stored 1-minute bars and live 5-minute bars give the same statistics.

const MINUTE_MS = 60_000;
const DAY_MINUTES = 1440;
export const BUCKET_MINUTES = 5;
/** New York minutes of the day: premarket starts 04:00, the regular session runs 09:30 to 16:00. */
export const PREMARKET_OPEN = 4 * 60;
export const REGULAR_OPEN = 9 * 60 + 30;
const REGULAR_CLOSE = 16 * 60;
/** A finished session needs this share of its 5-minute buckets to be counted. */
const MIN_COVERAGE = 0.9;

/** One bar as a source delivers it; `t` is its start in epoch ms, `v` is 0 when unknown. */
export type PlannerBar = Readonly<{
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  source: PlannerBarSource;
}>;

/** A bucket of a session; `minute` is its start as New York minutes of the day. */
export type SessionBar = Readonly<{
  minute: number;
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}>;

export type IntradaySession = Readonly<{
  day: string;
  /** The one source of every bar, so volumes of two sessions compare like with like. */
  source: PlannerBarSource;
  closeMinute: number;
  premarket: readonly SessionBar[];
  regular: readonly SessionBar[];
  /** The newest bar of the day, after-hours included. */
  last: SessionBar;
}>;

const mergeBar = (
  into: SessionBar,
  next: Pick<SessionBar, "c" | "h" | "l" | "v">
): SessionBar => ({
  ...into,
  c: next.c,
  h: Math.max(into.h, next.h),
  l: Math.min(into.l, next.l),
  v: into.v + next.v,
});

/** Consecutive bars of a session joined into bars of `minutes`, counted from the 09:30 open. */
export const joinBars = (
  bars: readonly SessionBar[],
  minutes: number
): SessionBar[] => {
  const joined = new Map<number, SessionBar>();
  for (const bar of bars) {
    const minute = bar.minute - ((bar.minute - REGULAR_OPEN) % minutes);
    const into = joined.get(minute);
    joined.set(
      minute,
      into === undefined
        ? { ...bar, minute, t: bar.t - (bar.minute - minute) * MINUTE_MS }
        : mergeBar(into, bar)
    );
  }
  return [...joined.values()];
};

/** The New York close minute of a trading day (13:00 on early closes). */
export const closeMinuteOf = (day: string): number =>
  nyseCloseMinute(utcDayOfIso(day), REGULAR_CLOSE);

/**
 * Sessions of ascending bars, oldest first. Weekends, holidays and bars before 04:00 are dropped.
 * A day whose bars come from two sources keeps the source of its newest bar only.
 */
export const intradaySessions = (
  bars: readonly PlannerBar[]
): IntradaySession[] => {
  const offsets = new Map<number, number>();
  const days = new Map<
    number,
    { source: PlannerBarSource; buckets: Map<number, SessionBar> }
  >();
  for (const bar of bars) {
    const local = Math.floor(
      (bar.t + newYorkOffset(bar.t, offsets)) / MINUTE_MS
    );
    const day = Math.floor(local / DAY_MINUTES);
    const minute = local % DAY_MINUTES;
    if (minute < PREMARKET_OPEN || !isNyseTradingDay(day)) continue;
    let entry = days.get(day);
    if (entry?.source !== bar.source) {
      entry = { buckets: new Map(), source: bar.source };
      days.set(day, entry);
    }
    const start = minute - (minute % BUCKET_MINUTES);
    const into = entry.buckets.get(start);
    entry.buckets.set(
      start,
      into === undefined
        ? {
            c: bar.c,
            h: bar.h,
            l: bar.l,
            minute: start,
            o: bar.o,
            t: bar.t - (minute - start) * MINUTE_MS,
            v: bar.v,
          }
        : mergeBar(into, bar)
    );
  }
  return [...days].map(([key, { buckets, source }]) => {
    const day = isoDayOf(key);
    const closeMinute = closeMinuteOf(day);
    const all = [...buckets.values()];
    return {
      closeMinute,
      day,
      last: all.at(-1) as SessionBar,
      premarket: all.filter((bar) => bar.minute < REGULAR_OPEN),
      regular: all.filter(
        (bar) => bar.minute >= REGULAR_OPEN && bar.minute < closeMinute
      ),
      source,
    };
  });
};

/** The last regular price when the session has its closing bucket, else null. */
export const sessionClose = (session: IntradaySession): number | null => {
  const last = session.regular.at(-1);
  return last?.minute === session.closeMinute - BUCKET_MINUTES ? last.c : null;
};

/** The opening range is whole and at least 90% of the session's buckets, the last one included, exist. */
export const isWholeSession = (
  session: IntradaySession,
  rangeMinutes: number
): boolean =>
  sessionClose(session) !== null &&
  rangeBars(session, rangeMinutes) !== null &&
  session.regular.length >=
    (MIN_COVERAGE * (session.closeMinute - REGULAR_OPEN)) / BUCKET_MINUTES;

/** The buckets of the opening range, or null when one is missing. */
export const rangeBars = (
  session: IntradaySession,
  rangeMinutes: number
): readonly SessionBar[] | null => {
  const bars = session.regular.filter(
    (bar) => bar.minute < REGULAR_OPEN + rangeMinutes
  );
  return bars.length === rangeMinutes / BUCKET_MINUTES ? bars : null;
};

/**
 * Traded volume of the buckets that start in [from, to); 0 when it is unknown. A regular-session
 * window needs 90% of its buckets, so a day with missing bars or an early close does not pass for a
 * quiet one. Empty premarket buckets are normal: nobody traded.
 */
const windowVolume = (
  session: IntradaySession,
  from: number,
  to: number
): number => {
  const bars = [...session.premarket, ...session.regular].filter(
    (bar) => bar.minute >= from && bar.minute < to
  );
  if (
    from >= REGULAR_OPEN &&
    bars.length < (MIN_COVERAGE * (to - from)) / BUCKET_MINUTES
  )
    return 0;
  return bars.reduce((volume, bar) => volume + bar.v, 0);
};

/** Sessions averaged for relative volume, and the fewest that make an average. */
const RVOL_SESSIONS = 20;
const RVOL_MIN_SESSIONS = 5;

export type RelativeVolume = Readonly<{
  value: number;
  baselineSessions: number;
}>;

/**
 * Volume of one clock window over the average of the same window in the previous sessions (at most
 * 20, same source, with volume). Null without volume in the window or with fewer than five such
 * sessions: Yahoo sends 0 for extended-hours volume, which means unknown and not "no trades".
 */
export const relativeVolume = (
  session: IntradaySession,
  earlier: readonly IntradaySession[],
  from: number,
  to: number
): RelativeVolume | null => {
  const volume = windowVolume(session, from, to);
  const baseline = earlier
    .filter((candidate) => candidate.source === session.source)
    .slice(-RVOL_SESSIONS)
    .map((candidate) => windowVolume(candidate, from, to))
    .filter((value) => value > 0);
  if (volume === 0 || baseline.length < RVOL_MIN_SESSIONS) return null;
  const average =
    baseline.reduce((sum, value) => sum + value, 0) / baseline.length;
  return { baselineSessions: baseline.length, value: volume / average };
};
