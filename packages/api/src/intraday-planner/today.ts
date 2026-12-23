import type {
  GapFillRow,
  PlannerPhase,
  PlannerToday,
} from "../contracts/intraday-planner.ts";
import {
  isNyseTradingDay,
  previousNyseTradingDay,
  utcDayOfIso,
} from "../nyse-calendar.ts";
import { newYorkClock } from "../signal-alerts.ts";
import { gapBucketOf, gapDirection, gapRowOf } from "./gap-fill.ts";
import {
  firstBreakout,
  type OpeningRange,
  openingRange,
  type OrbSettings,
} from "./opening-range.ts";
import {
  BUCKET_MINUTES,
  closeMinuteOf,
  type IntradaySession,
  PREMARKET_OPEN,
  type PlannerBar,
  REGULAR_OPEN,
  relativeVolume,
  sessionClose,
} from "./sessions.ts";

// The session the planner is about, and its numbers: gap, opening range, breakout and levels.

export type PlannerClock = Readonly<{
  /** The running NYSE session from 04:00 New York, else the newest finished one. */
  day: string;
  priorDay: string;
  phase: PlannerPhase;
  /** Buckets that end after this New York minute are still forming. */
  minute: number;
}>;

/** Phase of an instant; `rangeMinutes` is the length of the opening range. */
export const plannerClock = (at: Date, rangeMinutes: number): PlannerClock => {
  const clock = newYorkClock(at);
  const utcDay = utcDayOfIso(clock.day);
  const running = isNyseTradingDay(utcDay) && clock.minute >= PREMARKET_OPEN;
  const day = running ? clock.day : previousNyseTradingDay(utcDay);
  const priorDay = previousNyseTradingDay(utcDayOfIso(day));
  const closeMinute = closeMinuteOf(day);
  if (!running || clock.minute >= closeMinute)
    return { day, minute: closeMinute, phase: "closed", priorDay };
  const started: PlannerPhase =
    clock.minute < REGULAR_OPEN + rangeMinutes ? "opening-range" : "regular";
  return {
    day,
    minute: clock.minute,
    phase: clock.minute < REGULAR_OPEN ? "premarket" : started,
    priorDay,
  };
};

export type SessionGap = Readonly<{
  gapPct: number;
  open: number;
  /** The open is the last premarket price: 09:30 has not come, or its bar has not arrived. */
  openIndicated: boolean;
  priorClose: number;
  session: IntradaySession;
}>;

export type SessionGapResult =
  | Readonly<{ ok: true; gap: SessionGap }>
  | Readonly<{ ok: false; reason: string }>;

/** The gap of the clock's session against the close of the NYSE session before it. */
export const sessionGap = (
  sessions: readonly IntradaySession[],
  clock: PlannerClock
): SessionGapResult => {
  const session = sessions.find((entry) => entry.day === clock.day);
  const prior = sessions.find((entry) => entry.day === clock.priorDay);
  const priorClose = prior === undefined ? null : sessionClose(prior);
  if (session === undefined)
    return { ok: false, reason: `No bar for ${clock.day} yet` };
  if (priorClose === null)
    return { ok: false, reason: `No closing bar for ${clock.priorDay}` };
  const first = session.regular[0];
  const indicated = session.premarket.at(-1);
  const open = first?.o ?? indicated?.c;
  if (open === undefined)
    return { ok: false, reason: `No session price for ${clock.day}` };
  return {
    gap: {
      gapPct: (open / priorClose - 1) * 100,
      open,
      openIndicated: first === undefined,
      priorClose,
      session,
    },
    ok: true,
  };
};

const BUCKET_MS = BUCKET_MINUTES * 60_000;

/** When the newest price of a session was known: the end of its bucket, at most `asOf`. */
export const lastPriceAt = (session: IntradaySession, asOf: Date): Date =>
  new Date(Math.min(session.last.t + BUCKET_MS, asOf.getTime()));

/** Drops bars that start after `asOf` (a source clock ahead of ours). */
export const barsUntil = (
  bars: readonly PlannerBar[],
  asOf: Date
): PlannerBar[] => bars.filter((bar) => bar.t < asOf.getTime());

const sidesOf = (
  range: OpeningRange,
  targetR: number
): PlannerToday["sides"] => {
  const risk = range.high - range.low;
  // A one-price range has no risk to measure. A short target at or below zero is no level either.
  const down = range.low - targetR * risk;
  if (risk <= 0) return [];
  return [
    {
      side: "long",
      stop: range.low,
      structure: "call debit spread",
      target: range.high + targetR * risk,
      trigger: range.high,
    },
    ...(down > 0
      ? [
          {
            side: "short" as const,
            stop: range.high,
            structure: "put debit spread" as const,
            target: down,
            trigger: range.low,
          },
        ]
      : []),
  ];
};

/** Today's gap, its historical fill rate, the opening range once complete, and reference levels. */
export const todayPlan = (
  sessions: readonly IntradaySession[],
  clock: PlannerClock,
  rows: readonly GapFillRow[],
  settings: OrbSettings,
  asOf: Date
): Readonly<
  | { status: "ready"; plan: PlannerToday }
  | { status: "unavailable"; reason: string }
> => {
  const found = sessionGap(sessions, clock);
  if (!found.ok) return { reason: found.reason, status: "unavailable" };
  const { gapPct, open, openIndicated, priorClose, session } = found.gap;
  const direction = gapDirection(gapPct);
  const row = gapRowOf(rows, gapPct);
  const rangeEnd = REGULAR_OPEN + settings.rangeMinutes;
  const range =
    clock.minute >= rangeEnd
      ? openingRange(session, settings.rangeMinutes)
      : null;
  const breakout =
    range === null
      ? null
      : firstBreakout(session, range, settings, clock.minute);
  return {
    plan: {
      breakout:
        breakout === null
          ? null
          : {
              at: new Date(breakout.endsAt),
              price: breakout.price,
              side: breakout.side,
            },
      bucket: gapBucketOf(gapPct),
      day: clock.day,
      direction,
      fill: row === null ? null : { count: row.count, rate: row.filledSameDay },
      filled: session.regular.some((bar) =>
        direction === "up" ? bar.l <= priorClose : bar.h >= priorClose
      ),
      gapPct,
      lastAt: lastPriceAt(session, asOf),
      lastPrice: session.last.c,
      open,
      openIndicated,
      openingRange:
        range === null
          ? null
          : {
              ...range,
              rvol:
                relativeVolume(
                  session,
                  sessions.filter((entry) => entry.day < clock.day),
                  REGULAR_OPEN,
                  rangeEnd
                )?.value ?? null,
            },
      phase: clock.phase,
      priorClose,
      priorDay: clock.priorDay,
      sides: range === null ? [] : sidesOf(range, settings.targetR),
      source: session.source,
    },
    status: "ready",
  };
};
