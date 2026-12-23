import {
  type IntradayPlannerPlanParams,
  ORB_FILTERS,
  type OrbFilter,
  type OrbRow,
  type PlannerIntraday,
  PLANNER_BAR_SOURCES,
} from "../contracts/intraday-planner.ts";
import { previousNyseTradingDay, utcDayOfIso } from "../nyse-calendar.ts";
import {
  BUCKET_MINUTES,
  type IntradaySession,
  isWholeSession,
  joinBars,
  rangeBars,
  REGULAR_OPEN,
  relativeVolume,
  type SessionBar,
  sessionClose,
} from "./sessions.ts";
import { mean, median, rateOf } from "./statistics.ts";

// Opening-range breakout statistics: the first bar that closes outside the range is the entry at
// that close, the stop is the other side of the range, and the target is a multiple of that risk.
// Exits are checked on 5-minute buckets; when one bucket touches both levels the stop counts. The
// numbers describe the underlying: no option premium, spread or cost is in them.

export type OrbSettings = Pick<
  IntradayPlannerPlanParams,
  "barMinutes" | "rangeMinutes" | "targetR"
>;
export type OrbSide = "long" | "short";

/** Opening-range volume of at least this multiple of its average is high relative volume. */
const HIGH_RVOL = 1.5;
/** Smallest opening gap (percent) for the with-gap and against-gap rows. */
const ORB_GAP_PCT = 0.25;

export type OpeningRange = Readonly<{ high: number; low: number }>;

/** High and low of the opening range, or null while a bucket is missing. */
export const openingRange = (
  session: IntradaySession,
  rangeMinutes: number
): OpeningRange | null => {
  const bars = rangeBars(session, rangeMinutes);
  return bars === null
    ? null
    : {
        high: Math.max(...bars.map((bar) => bar.h)),
        low: Math.min(...bars.map((bar) => bar.l)),
      };
};

export type Breakout = Readonly<{
  side: OrbSide;
  price: number;
  /** End of the bar that broke out, in New York minutes and as an instant (ms). */
  endMinute: number;
  endsAt: number;
}>;

/** The first bar of `barMinutes` after the range that closes outside it and ends by `until`. */
export const firstBreakout = (
  session: IntradaySession,
  range: OpeningRange,
  settings: OrbSettings,
  until: number
): Breakout | null => {
  const after = session.regular.filter(
    (bar) => bar.minute >= REGULAR_OPEN + settings.rangeMinutes
  );
  for (const bar of joinBars(after, settings.barMinutes)) {
    const endMinute = bar.minute + settings.barMinutes;
    if (endMinute > until) return null;
    if (bar.c <= range.high && bar.c >= range.low) continue;
    return {
      endMinute,
      endsAt: bar.t + settings.barMinutes * 60_000,
      price: bar.c,
      side: bar.c > range.high ? "long" : "short",
    };
  }
  return null;
};

type Exit = Readonly<{ outcome: "target" | "stop" | "time"; price: number }>;

/** Walks the buckets after the entry: a gap beyond the stop fills at the open, the target at its level. */
const exitOf = (
  bars: readonly SessionBar[],
  sign: number,
  stop: number,
  target: number,
  close: number
): Exit => {
  for (const bar of bars) {
    const worst = sign > 0 ? bar.l : bar.h;
    const best = sign > 0 ? bar.h : bar.l;
    if ((worst - stop) * sign <= 0)
      return {
        outcome: "stop",
        price: (bar.o - stop) * sign <= 0 ? bar.o : stop,
      };
    if ((best - target) * sign >= 0)
      return { outcome: "target", price: target };
  }
  return { outcome: "time", price: close };
};

export type OrbTrade = Readonly<{
  side: OrbSide;
  outcome: Exit["outcome"];
  r: number;
  heldAtClose: boolean;
  /** Opening gap in percent; null when the previous session is not in the data. */
  gapPct: number | null;
  rvol: number | null;
}>;

/** Opening gap against the previous NYSE session's close, in percent. */
export const openingGapPct = (
  session: IntradaySession,
  previous: IntradaySession | undefined
): number | null => {
  const open = session.regular[0]?.o;
  if (
    open === undefined ||
    previous?.day !== previousNyseTradingDay(utcDayOfIso(session.day))
  )
    return null;
  const close = sessionClose(previous);
  return close === null ? null : (open / close - 1) * 100;
};

/** The trade of one whole session, or null when no bar closed outside the range. */
const orbTrade = (
  sessions: readonly IntradaySession[],
  index: number,
  settings: OrbSettings
): OrbTrade | null => {
  const session = sessions[index] as IntradaySession;
  const range = openingRange(session, settings.rangeMinutes) as OpeningRange;
  // A breakout on the closing bar leaves no time for a trade.
  const breakout = firstBreakout(
    session,
    range,
    settings,
    session.closeMinute - BUCKET_MINUTES
  );
  if (breakout === null) return null;
  const { price: entry, side } = breakout;
  const sign = side === "long" ? 1 : -1;
  const stop = side === "long" ? range.low : range.high;
  const risk = Math.abs(entry - stop);
  const close = sessionClose(session) as number;
  const exit = exitOf(
    session.regular.filter((bar) => bar.minute >= breakout.endMinute),
    sign,
    stop,
    entry + sign * risk * settings.targetR,
    close
  );
  return {
    gapPct: openingGapPct(session, sessions[index - 1]),
    heldAtClose: side === "long" ? close > range.high : close < range.low,
    outcome: exit.outcome,
    r: ((exit.price - entry) * sign) / risk,
    rvol:
      relativeVolume(
        session,
        sessions.slice(0, index),
        REGULAR_OPEN,
        REGULAR_OPEN + settings.rangeMinutes
      )?.value ?? null,
    side,
  };
};

/** The gap in the breakout direction: positive with it, negative against it, 0 when unknown. */
const alignedGap = (trade: OrbTrade): number =>
  (trade.gapPct ?? 0) * (trade.side === "long" ? 1 : -1);

const FILTERS: Readonly<Record<OrbFilter, (trade: OrbTrade) => boolean>> = {
  "against-gap": (trade) => alignedGap(trade) <= -ORB_GAP_PCT,
  all: () => true,
  "high-rvol": (trade) => (trade.rvol ?? 0) >= HIGH_RVOL,
  "with-gap": (trade) => alignedGap(trade) >= ORB_GAP_PCT,
};

const orbRow = (
  trades: readonly OrbTrade[],
  side: OrbSide,
  filter: OrbFilter
): OrbRow => {
  const matches = trades.filter(
    (trade) => trade.side === side && FILTERS[filter](trade)
  );
  const results = matches.map((trade) => trade.r);
  const ended = (outcome: Exit["outcome"]) =>
    matches.filter((trade) => trade.outcome === outcome).length;
  return {
    averageR: mean(results),
    count: matches.length,
    filter,
    heldAtClose: rateOf(matches, (trade) => trade.heldAtClose),
    medianR: median(results),
    side,
    stopFirst: ended("stop"),
    targetFirst: rateOf(matches, (trade) => trade.outcome === "target"),
    timeExit: ended("time"),
  };
};

/**
 * Breakout statistics of every finished session before `today` (the running or newest planned
 * session is never part of its own history).
 */
export const orbStatistics = (
  sessions: readonly IntradaySession[],
  settings: OrbSettings,
  today: string
): PlannerIntraday => {
  const past = sessions.filter((session) => session.day < today);
  const whole = past.flatMap((session, index) =>
    isWholeSession(session, settings.rangeMinutes) ? [index] : []
  );
  const first = whole[0];
  if (first === undefined)
    return {
      reason: "No whole intraday session in the available bars",
      status: "unavailable",
    };
  const trades = whole.flatMap((index) => {
    const trade = orbTrade(past, index, settings);
    return trade === null ? [] : [trade];
  });
  const tested = whole.map((index) => past[index] as IntradaySession);
  return {
    from: (past[first] as IntradaySession).day,
    noBreakout: whole.length - trades.length,
    rows: (["long", "short"] as const).flatMap((side) =>
      ORB_FILTERS.map((filter) => orbRow(trades, side, filter))
    ),
    sessions: whole.length,
    skipped: past.length - whole.length,
    sources: PLANNER_BAR_SOURCES.flatMap((source) => {
      const count = tested.filter((session) => session.source === source);
      return count.length === 0 ? [] : [{ sessions: count.length, source }];
    }),
    status: "ready",
    to: (tested.at(-1) as IntradaySession).day,
  };
};
