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
import { FLOW_FUTURES_RULES } from "../../flow/flow-control-rules.ts";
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
import { flowSessionDate } from "./flow-snapshot.ts";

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
const CONTRACT_MINUTES = 5;

type Repository = Pick<
  FlowRepository,
  "newestMinuteAt" | "readMinutes" | "readTapeSeconds"
>;

type Prior = Readonly<{ day: string; rows: readonly FlowMinuteRecord[] }>;

export type FlowFailedBreaksRows = Readonly<{
  /** Contract at the start and the end of the session's rows and at the prior session's end. */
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
  // The collector stores a minute before its contract name, so a few minutes are searched. The bare
  // symbol is stored when IBKR did not name the contract: that is no proof of a match.
  const contractsOf = async (
    few: readonly FlowMinuteRecord[]
  ): Promise<readonly string[]> => {
    const [from, to] = [few[0], few.at(-1)];
    if (from === undefined || to === undefined) return [];
    const stored = await repository.readTapeSeconds({
      from: from.minute,
      symbol,
      to: new Date(to.minute.getTime() + MINUTE_MS),
    });
    return stored.map((row) => row.contract).filter((name) => name !== symbol);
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
    contractsOf(rows.slice(0, CONTRACT_MINUTES)),
    contractsOf(rows.slice(-CONTRACT_MINUTES)),
    contractsOf(priorRows.slice(-CONTRACT_MINUTES)),
  ]);
  return {
    contracts: {
      first: first[0] ?? null,
      newest: last.at(-1) ?? null,
      prior: before.at(-1) ?? null,
    },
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
const priorComplete = (prior: Prior): boolean => {
  const close = nyseCloseMinute(utcDayOfIso(prior.day), CASH_CLOSE_MINUTE);
  // NQ trades on after an early close; those minutes do not stand in for missing ones.
  const closeAt = newYorkTime(prior.day, close);
  const stored = prior.rows.filter((row) => row.minute < closeAt).length;
  return stored + MAX_MISSING_MINUTES >= close - OPEN_MINUTE;
};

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
  notes: FlowFailedBreaks["levelNotes"];
}> => {
  const { first, newest } = contracts;
  const whole = priorComplete(prior);
  const wholeNight = night.length >= NIGHT_MINUTES * MIN_NIGHT_COVERAGE;
  const overnight = rangeOf(
    newest !== null && first === newest && wholeNight ? night : []
  );
  const before = rangeOf(
    newest !== null && contracts.prior === newest && whole ? prior.rows : []
  );
  const names = [first, newest, contracts.prior];
  const notes: FlowFailedBreaks["levelNotes"] = [];
  if (!whole) notes.push("prior_incomplete");
  if (names.includes(null)) notes.push("contract_not_stored");
  if (newest !== null && names.some((name) => name !== null && name !== newest))
    notes.push("contract_roll");
  if (!wholeNight) notes.push("night_incomplete");
  return {
    levels: {
      onh: overnight.high,
      onl: overnight.low,
      pdh: before.high,
      pdl: before.low,
    },
    notes,
  };
};

const clamp = (value: number, high: number): number =>
  Math.max(0, Math.min(high, value));

/**
 * First regular or later minute that is not stored or was recorded only in part; every later signal
 * is provisional. The limit is below 60 because an out-of-order print costs a complete minute a few
 * covered seconds for good (docs/vertex-rebuild/designs/vertex-failed-break-review-p3/plan.md).
 */
const firstGap = (
  rows: readonly FlowMinuteRecord[],
  minuteOf: (time: Date) => number
): number => {
  const whole = new Set(
    rows
      .filter(
        (row) => row.coveredSeconds >= FLOW_FUTURES_RULES.minCoveredSeconds
      )
      .map((row) => minuteOf(row.minute))
  );
  let minute = 0;
  while (whole.has(minute)) minute += 1;
  return minute;
};

/**
 * The newest NYSE session that has started at `now`, when it is later than `session`: the tape
 * stopped before it. Its first minutes are tolerated as missing, as inside a session.
 */
const laterSessionOf = (session: string, now: Date): string | null => {
  const tolerated = (MAX_MISSING_MINUTES + 1) * MINUTE_MS;
  const started = flowSessionDate(new Date(now.getTime() - tolerated));
  return started > session ? started : null;
};

/** Builds flow-failed-breaks.v1. The newest stored minute may still change, so it is not used. */
export const buildFlowFailedBreaks = (
  rows: FlowFailedBreaksRows | null,
  now: Date
): FlowFailedBreaks => {
  const base: FlowFailedBreaks = {
    asOf: null,
    laterSession: null,
    levelNotes: [],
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
  const laterSession = laterSessionOf(rows.session, now);
  if (rows.prior === null)
    return {
      ...base,
      laterSession,
      session: rows.session,
      state: "not_a_full_session",
    };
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
  const { levels, notes } = levelsOf(rows.contracts, rows.prior, night);
  const gap = firstGap(rows.rows, minuteOf);
  const complete =
    laterSession === null &&
    notes.length === 0 &&
    recorded + MAX_MISSING_MINUTES >= expected;
  const newestUsed = bars.at(-1);
  return {
    ...base,
    asOf: newestUsed === undefined ? null : at(newestUsed.minute + 1),
    laterSession,
    levelNotes: notes,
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
