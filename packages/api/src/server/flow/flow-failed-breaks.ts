// What: server-side assembly of flow-failed-breaks.v1 (flow.failedBreaks) from stored flow_minutes and the
// contract names of flow_tape_seconds: picks the session, reads its bars and the previous session's
// range, and runs the frozen rules.
// Used by: packages/api/src/server/flow.ts (the flow.failedBreaks handler).
// Research only: describes a recorded price pattern; never an order, a draft or advice.
// See: docs/vertex-rebuild/designs/nq-failed-break/design.md.
import type { FlowMinuteRecord, FlowRepository } from "@darkfactory/db/server";

import {
  FLOW_FAILED_BREAK_RULES_VERSION,
  FLOW_FAILED_BREAKS_VERSION,
  type FlowFailedBreaks,
  type FlowFailedBreaksParsedInput,
} from "../../contracts/flow-failed-breaks.ts";
import {
  FAILED_BREAK_RULES,
  type FailedBreakBar,
  type FailedBreakLevels,
  findFailedBreaks,
} from "../../flow/flow-failed-break-rules.ts";
import {
  isNyseEarlyClose,
  isNyseTradingDay,
  isoDayOf,
  nyseCloseMinute,
  previousNyseTradingDay,
  utcDayOfIso,
} from "../../nyse-calendar.ts";
import { newYorkClock } from "../../signal-alerts.ts";
import { newYorkTime } from "../merged-bars.ts";

const MINUTE_MS = 60_000;
const OPEN_MINUTE = 9 * 60 + 30;
const CASH_CLOSE_MINUTE = 16 * 60;
const GLOBEX_CLOSE_MINUTE = 17 * 60;
const GLOBEX_OPEN_MINUTE = 18 * 60;
/** A session is complete with at most this many missing minutes (the study: 380 of 390). */
const MAX_MISSING_MINUTES = 10;
/** 18:00 to 09:30 New York; a quiet night has some minutes without a trade. */
const NIGHT_MINUTES = 930;
const MIN_NIGHT_COVERAGE = 0.95;

type Repository = Pick<
  FlowRepository,
  "newestMinuteAt" | "readMinutes" | "readTapeSeconds"
>;

type Prior = Readonly<{ day: string; rows: readonly FlowMinuteRecord[] }>;

export type FlowFailedBreaksRows = Readonly<{
  /** Contract of the first and the newest minute of the session and of the prior session's end. */
  contracts: Readonly<{
    first: string | null;
    newest: string | null;
    prior: string | null;
  }>;
  newest: Date;
  /** The previous NYSE trading day; null when the rule does not run on `session`. */
  prior: Prior | null;
  rows: readonly FlowMinuteRecord[];
  session: string;
}>;

/**
 * The newest weekday whose regular hours have started at `newest`. Evenings, nights and weekends keep
 * the finished session, so its signals stay readable until the next 09:30.
 */
export const startedSession = (newest: Date): string => {
  const clock = newYorkClock(newest);
  const day = utcDayOfIso(clock.day);
  const weekday = new Date(`${clock.day}T00:00:00Z`).getUTCDay();
  const started = weekday >= 1 && weekday <= 5 && clock.minute >= OPEN_MINUTE;
  return started ? clock.day : previousNyseTradingDay(day);
};

const runsRules = (session: string): boolean => {
  const day = utcDayOfIso(session);
  return isNyseTradingDay(day) && !isNyseEarlyClose(day);
};

/** Reads the session, the previous regular session and the contract names. Null: nothing stored. */
export const readFlowFailedBreaksRows = async (
  repository: Repository,
  input: FlowFailedBreaksParsedInput
): Promise<FlowFailedBreaksRows | null> => {
  const { symbol } = input;
  const newest = await repository.newestMinuteAt(symbol);
  if (newest === null) return null;
  const session = startedSession(newest);
  const empty = { first: null, newest: null, prior: null };
  if (!runsRules(session))
    return { contracts: empty, newest, prior: null, rows: [], session };
  const priorDay = previousNyseTradingDay(utcDayOfIso(session));
  // The bare symbol is stored when IBKR did not name the contract: that is no proof of a match.
  const contractAt = async (
    row: FlowMinuteRecord | undefined
  ): Promise<string | null> => {
    if (row === undefined) return null;
    const [found] = await repository.readTapeSeconds({
      from: row.minute,
      symbol,
      to: new Date(row.minute.getTime() + MINUTE_MS),
    });
    return found === undefined || found.contract === symbol
      ? null
      : found.contract;
  };
  const [rows, priorRows] = await Promise.all([
    repository.readMinutes({
      from: newYorkTime(isoDayOf(utcDayOfIso(session) - 1), GLOBEX_OPEN_MINUTE),
      symbol,
      to: newYorkTime(session, GLOBEX_CLOSE_MINUTE),
    }),
    repository.readMinutes({
      from: newYorkTime(priorDay, OPEN_MINUTE),
      symbol,
      to: newYorkTime(priorDay, CASH_CLOSE_MINUTE),
    }),
  ]);
  const [first, last, before] = await Promise.all([
    contractAt(rows[0]),
    contractAt(rows.at(-1)),
    contractAt(priorRows.at(-1)),
  ]);
  return {
    contracts: { first, newest: last, prior: before },
    newest,
    prior: { day: priorDay, rows: priorRows },
    rows,
    session,
  };
};

const rangeOf = (
  bars: readonly Readonly<{ high: number; low: number }>[]
): Readonly<{ high: number | null; low: number | null }> => {
  let high: number | null = null;
  let low: number | null = null;
  for (const bar of bars) {
    if (high === null || bar.high > high) high = bar.high;
    if (low === null || bar.low < low) low = bar.low;
  }
  return { high, low };
};

const NO_LEVELS: FailedBreakLevels = {
  onh: null,
  onl: null,
  pdh: null,
  pdl: null,
};

/** False when the previous session misses minutes: its true high or low may not be stored. */
const priorComplete = (prior: Prior): boolean =>
  prior.rows.length + MAX_MISSING_MINUTES >=
  nyseCloseMinute(utcDayOfIso(prior.day), CASH_CLOSE_MINUTE) - OPEN_MINUTE;

/**
 * Levels on the price scale of the newest contract. After a contract roll the older contract's
 * prices are about 1% away, so its levels are dropped, not adjusted.
 */
const levelsOf = (
  contracts: FlowFailedBreaksRows["contracts"],
  prior: Prior,
  night: readonly FailedBreakBar[]
): Readonly<{
  levels: FailedBreakLevels;
  note: FlowFailedBreaks["levelNote"];
}> => {
  const { first, newest } = contracts;
  const whole = priorComplete(prior);
  const overnight = rangeOf(newest !== null && first === newest ? night : []);
  const before = rangeOf(
    newest !== null && contracts.prior === newest && whole ? prior.rows : []
  );
  const note = ((): FlowFailedBreaks["levelNote"] => {
    if (!whole) return "prior_incomplete";
    if (newest === null || first === null || contracts.prior === null)
      return "contract_unknown";
    return first === newest && contracts.prior === newest
      ? null
      : "contract_roll";
  })();
  return {
    levels: {
      onh: overnight.high,
      onl: overnight.low,
      pdh: before.high,
      pdl: before.low,
    },
    note,
  };
};

const clamp = (value: number, high: number): number =>
  Math.max(0, Math.min(high, value));

/** First regular or later minute without a stored bar; every later signal is provisional. */
const firstGap = (bars: readonly FailedBreakBar[]): number => {
  const stored = new Set(bars.map((bar) => bar.minute));
  let minute = 0;
  while (stored.has(minute)) minute += 1;
  return minute;
};

/** Builds flow-failed-breaks.v1. The newest stored minute may still change, so it is not used. */
export const buildFlowFailedBreaks = (
  rows: FlowFailedBreaksRows | null,
  now: Date
): FlowFailedBreaks => {
  const base: FlowFailedBreaks = {
    asOf: null,
    levelNote: null,
    levels: NO_LEVELS,
    minutes: { expected: 0, recorded: 0 },
    priorSession: null,
    rulesVersion: FLOW_FAILED_BREAK_RULES_VERSION,
    schemaVersion: FLOW_FAILED_BREAKS_VERSION,
    session: null,
    signals: [],
    state: "empty",
    symbol: "NQ",
  };
  if (rows === null) return base;
  if (rows.prior === null)
    return { ...base, session: rows.session, state: "not_a_full_session" };
  const openMs = newYorkTime(rows.session, OPEN_MINUTE).getTime();
  const minuteOf = (time: Date): number =>
    Math.floor((time.getTime() - openMs) / MINUTE_MS);
  const at = (minute: number): string =>
    new Date(openMs + minute * MINUTE_MS).toISOString();
  const through = clamp(
    minuteOf(rows.newest),
    GLOBEX_CLOSE_MINUTE - OPEN_MINUTE
  );
  const bars = rows.rows
    .map(
      (row): FailedBreakBar => ({
        close: row.close,
        high: row.high,
        low: row.low,
        minute: minuteOf(row.minute),
      })
    )
    .filter((bar) => bar.minute < through);
  const { regularMinutes } = FAILED_BREAK_RULES;
  const night = bars.filter((bar) => bar.minute < 0);
  const recorded = bars.filter(
    (bar) => bar.minute >= 0 && bar.minute < regularMinutes
  ).length;
  const expected = clamp(minuteOf(now), regularMinutes);
  const { levels, note } = levelsOf(rows.contracts, rows.prior, night);
  const gap = firstGap(bars);
  const complete =
    note === null &&
    recorded + MAX_MISSING_MINUTES >= expected &&
    night.length >= NIGHT_MINUTES * MIN_NIGHT_COVERAGE;
  return {
    ...base,
    asOf: at(through),
    levelNote: note,
    levels,
    minutes: { expected, recorded },
    priorSession: levels.pdh === null ? null : rows.prior.day,
    session: rows.session,
    signals: findFailedBreaks(bars, levels, through).map((signal) => ({
      close: signal.close,
      extreme: signal.extreme,
      extremeAt: at(signal.extremeMinute),
      level: signal.level,
      levels: [...signal.levels],
      provisional: signal.minute > gap,
      side: signal.side,
      t: at(signal.minute),
    })),
    state: complete ? "ok" : "partial",
  };
};
