// What: the frozen failed-break rules of the NQ study as a pure function over 1-minute bars: a level is
// swept by at least one tick and a 5-minute candle closes back inside within 3 candles.
// Twin of services/research/strategies/failed_break.py `find_signals`; both tests read
// fixtures/flow-failed-break/session.json. A rule change needs both files and a new study.
// Research only: a signal describes a price pattern; it is never an order or advice.
// Used by: packages/api/src/server/flow/flow-failed-breaks.ts.
// See: docs/specs/strategies/failed-break-reversion-nq.md (rules 2-6).
import type {
  FlowFailedBreakLevel,
  FlowFailedBreakSide,
} from "../contracts/flow-failed-breaks.ts";

export const FAILED_BREAK_RULES = Object.freeze({
  candleMinutes: 5,
  /** Minutes after 09:30 New York: 09:35. */
  firstClose: 5,
  /** Minutes after 09:30 New York: 16:25. */
  lastClose: 415,
  maxBreakCandles: 3,
  minAgeMinutes: 15,
  regularMinutes: 390,
  tick: 0.25,
});

/** One traded minute; `minute` counts from 09:30 New York (overnight minutes are negative). */
export type FailedBreakBar = Readonly<{
  close: number;
  high: number;
  low: number;
  minute: number;
}>;

export type FailedBreakLevels = Readonly<{
  onh: number | null;
  onl: number | null;
  pdh: number | null;
  pdl: number | null;
}>;

export type FailedBreak = Readonly<{
  close: number;
  extreme: number;
  extremeMinute: number;
  level: number;
  levels: readonly FlowFailedBreakLevel[];
  /** Close of the confirmation candle, minutes after 09:30 New York. */
  minute: number;
  side: FlowFailedBreakSide;
}>;

type Extreme = Readonly<{ minute: number; price: number }>;
type Candle = Readonly<{
  close: number;
  high: Extreme;
  low: Extreme;
  start: number;
}>;
interface OpenBreak {
  candles: number;
  extreme: Extreme;
  level: number;
}
interface Tracker {
  active: OpenBreak | null;
  /** 1 for a high, -1 for a low: `sign * price` grows away from the inside. */
  readonly sign: 1 | -1;
  readonly name: FlowFailedBreakLevel;
  /** Null for the developing session extremes. */
  readonly price: number | null;
  /** The last level that was traded or broken. */
  used: number | null;
}
type Finished = Readonly<{ found: OpenBreak; tracker: Tracker }>;

const beyond = (sign: 1 | -1, a: Extreme, b: Extreme): boolean =>
  sign * a.price > sign * b.price;

const buildCandles = (
  bars: readonly FailedBreakBar[],
  end: number
): Candle[] => {
  const size = FAILED_BREAK_RULES.candleMinutes;
  const out: Candle[] = [];
  for (const bar of bars) {
    if (bar.minute < 0 || bar.minute >= end) continue;
    const start = Math.floor(bar.minute / size) * size;
    const high = { minute: bar.minute, price: bar.high };
    const low = { minute: bar.minute, price: bar.low };
    const last = out.at(-1);
    if (last?.start === start)
      out[out.length - 1] = {
        close: bar.close,
        high: beyond(1, high, last.high) ? high : last.high,
        low: beyond(-1, low, last.low) ? low : last.low,
        start,
      };
    else out.push({ close: bar.close, high, low, start });
  }
  return out;
};

/** Advances one level by one candle; returns the break when the candle closes back inside. */
const step = (
  tracker: Tracker,
  candle: Candle,
  level: number | null
): OpenBreak | null => {
  const { sign } = tracker;
  const reach = sign === 1 ? candle.high : candle.low;
  let current = tracker.active;
  if (current === null) {
    if (
      level === null ||
      level === tracker.used ||
      sign * (reach.price - level) < FAILED_BREAK_RULES.tick
    )
      return null;
    current = { candles: 0, extreme: reach, level };
    tracker.active = current;
  } else if (beyond(sign, reach, current.extreme)) current.extreme = reach;
  current.candles += 1;
  const inside = sign * (candle.close - current.level) < 0;
  if (!inside && current.candles < FAILED_BREAK_RULES.maxBreakCandles)
    return null;
  tracker.active = null;
  // One level, one signal; a new session extreme is a new level.
  tracker.used = current.level;
  return inside ? current : null;
};

const newTracker = (
  name: FlowFailedBreakLevel,
  sign: 1 | -1,
  price: number | null
): Tracker => ({ active: null, name, price, sign, used: null });

const agedPrice = (extreme: Extreme | null, start: number): number | null =>
  extreme !== null && start - extreme.minute >= FAILED_BREAK_RULES.minAgeMinutes
    ? extreme.price
    : null;

const toSignal = (candle: Candle, done: readonly Finished[]): FailedBreak => {
  const { sign } = (done as readonly [Finished, ...Finished[]])[0].tracker;
  // The farthest extreme and the level nearest to it; the first of equal ones wins.
  const [{ found }] = [...done].sort(
    (a, b) => sign * (b.found.extreme.price - a.found.extreme.price)
  ) as [Finished, ...Finished[]];
  const { extreme } = found;
  const level = sign * Math.max(...done.map((item) => sign * item.found.level));
  return {
    close: candle.close,
    extreme: extreme.price,
    extremeMinute: extreme.minute,
    level,
    levels: done.map((item) => item.tracker.name),
    minute: candle.start + FAILED_BREAK_RULES.candleMinutes,
    side: sign === 1 ? "short" : "long",
  };
};

const startTrackers = (levels: FailedBreakLevels): readonly Tracker[] => [
  ...[
    newTracker("PDH", 1, levels.pdh),
    newTracker("PDL", -1, levels.pdl),
    newTracker("ONH", 1, levels.onh),
    newTracker("ONL", -1, levels.onl),
  ].filter((tracker) => tracker.price !== null),
  newTracker("SH", 1, null),
  newTracker("SL", -1, null),
];

/** The regular-session high (sign 1) or low (sign -1) after one more candle. */
const extend = (
  sign: 1 | -1,
  extreme: Extreme | null,
  candle: Candle
): Extreme | null => {
  if (candle.start >= FAILED_BREAK_RULES.regularMinutes) return extreme;
  const reach = sign === 1 ? candle.high : candle.low;
  return extreme === null || beyond(sign, reach, extreme) ? reach : extreme;
};

/**
 * All failed breaks of one session in time order. Only candles that end at or before `through`
 * (minutes after 09:30) are used, so a candle that is still forming never makes a signal.
 */
export const findFailedBreaks = (
  bars: readonly FailedBreakBar[],
  levels: FailedBreakLevels,
  through: number
): FailedBreak[] => {
  const { candleMinutes, lastClose } = FAILED_BREAK_RULES;
  const whole = Math.floor(through / candleMinutes) * candleMinutes;
  const trackers = startTrackers(levels);
  let high: Extreme | null = null;
  let low: Extreme | null = null;
  const out: FailedBreak[] = [];
  for (const candle of buildCandles(bars, Math.min(whole, lastClose))) {
    const session = {
      "-1": agedPrice(low, candle.start),
      "1": agedPrice(high, candle.start),
    };
    const done = trackers.flatMap((tracker): Finished[] => {
      const found = step(
        tracker,
        candle,
        tracker.price ?? session[tracker.sign]
      );
      return found === null ? [] : [{ found, tracker }];
    });
    high = extend(1, high, candle);
    low = extend(-1, low, candle);
    // Levels on both sides in one candle cancel each other.
    if (new Set(done.map((item) => item.tracker.sign)).size === 1)
      out.push(toSignal(candle, done));
  }
  return out;
};
