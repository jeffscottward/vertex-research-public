// What: futures-side session aggregation, tape minutes, agreement timing, and capture status.
// Used by: packages/api/src/server/flow-control.ts, packages/api/src/server/flow-control/deep-trades.ts.
import {
  FLOW_STORAGE_FAILURE_PREFIX,
  type FlowControlFuturesSide,
  type FlowControlOptionsSide,
  type FlowSymbol,
} from "../../contracts/flow.ts";
import {
  describeFuturesSide,
  FLOW_FUTURES_RULES,
  type FlowAgreementResult,
  type FlowFuturesReason,
  type FlowFuturesStep,
  type FlowTapeMinute,
  foldFuturesState,
  futuresWindowTotals,
} from "../../flow/flow-control-rules.ts";
import {
  type FlowDeepMinute,
  type FlowDeepTradeRow,
  sumDeepTradesByMinute,
} from "../../flow/flow-deep-trades.ts";
import {
  FLOW_INSTRUMENTS,
  type FlowGroup,
  type FlowMinuteRow,
} from "../../flow/flow-features.ts";
import { isNyseTradingDay, utcDayOfIso } from "../../nyse-calendar.ts";
import { newYorkClock } from "../../signal-alerts.ts";
import { flowStaleSeconds } from "../flow/flow-snapshot.ts";
import {
  atMinute,
  directionOf,
  etClock,
  type FlowControlRows,
  futuresSessionRange,
  MINUTE_MS,
  samplesOf,
} from "./shared.ts";

export type FuturesSession = Readonly<{
  range: Readonly<{ from: Date; to: Date }>;
  inRange: (at: Date) => boolean;
  /** Whole minutes after 09:30 New York. */
  minuteOf: (at: Date) => number;
  trades: readonly FlowDeepTradeRow[];
  /** Minute rows, ascending. */
  tape: readonly FlowMinuteRow[];
  /** Deep-trade sums per session minute; a minute without a deep trade has no entry. */
  byMinute: ReadonlyMap<number, FlowDeepMinute>;
}>;

export const futuresSessionOf = (
  rows: FlowControlRows,
  group: FlowGroup
): FuturesSession => {
  const range = futuresSessionRange(rows.sessionDate);
  const inRange = (at: Date) => at >= range.from && at < range.to;
  const trades = rows.largeTrades.filter((row) => inRange(row.second));
  return {
    byMinute: new Map(
      sumDeepTradesByMinute(trades, range.from).map((entry) => [
        entry.minute,
        entry,
      ])
    ),
    inRange,
    minuteOf: (at: Date) =>
      Math.floor((at.getTime() - range.from.getTime()) / MINUTE_MS),
    range,
    tape: rows.tape
      .filter((row) => row.symbol === group.future && inRange(row.minute))
      .sort((a, b) => a.minute.getTime() - b.minute.getTime()),
    trades,
  };
};

const NO_DEEP_TRADE = { buyVolume: 0, sellVolume: 0, trades: 0 };

/** The fold input: the covered minutes of the ended rows, each with the deep trades of its minute. */
const tapeMinutesOf = (
  session: FuturesSession,
  ended: readonly FlowMinuteRow[]
): readonly FlowTapeMinute[] =>
  ended
    .filter((row) => row.coveredSeconds >= FLOW_FUTURES_RULES.minCoveredSeconds)
    .map((row) => {
      const minute = session.minuteOf(row.minute);
      const deep = session.byMinute.get(minute) ?? NO_DEEP_TRADE;
      return {
        close: row.close,
        deepBuy: deep.buyVolume,
        deepSell: deep.sellVolume,
        deepTrades: deep.trades,
        delta: row.delta,
        minute,
        volume: row.volume,
        vwap: row.vwap,
      };
    });

/** The reason chain of the futures side: closed, failed read, stale read, then the fold. */
const futuresReason = (
  rows: FlowControlRows,
  group: FlowGroup,
  last: FlowFuturesStep | null
): FlowFuturesReason | null => {
  const { now } = rows;
  const staleMs = flowStaleSeconds("ticks", group.future) * 1000;
  const { latest, latestOk } = samplesOf(rows, group.future, "ticks");
  const today = newYorkClock(now).day;
  const open = futuresSessionRange(today);
  // A weekend or an NYSE holiday is closed: the page then shows the last trading session.
  if (
    !isNyseTradingDay(utcDayOfIso(today)) ||
    now < open.from ||
    now >= open.to
  )
    return "market_closed";
  const okRecently =
    latestOk !== undefined && now.getTime() - latestOk.at.getTime() <= staleMs;
  if (latest?.status === "unavailable" && !okRecently)
    return latest.message?.startsWith(FLOW_STORAGE_FAILURE_PREFIX)
      ? "storage_failed"
      : "source_unavailable";
  const newest = Math.max(latestOk?.at.getTime() ?? 0, open.from.getTime());
  if (now.getTime() - newest > staleMs) return "stale";
  if (last !== null) return last.noDataReason;
  // No stored minute has ended yet: the rule of the fold, with the minutes that have ended since 09:30.
  const ended = Math.floor((now.getTime() - open.from.getTime()) / MINUTE_MS);
  return ended < FLOW_FUTURES_RULES.minBuckets ? "session_start" : "gap";
};

export const buildFuturesSide = (
  rows: FlowControlRows,
  group: FlowGroup,
  session: FuturesSession
): FlowControlFuturesSide => {
  const rules = FLOW_FUTURES_RULES;
  // The stored minutes that have ended, covered or not; the minute in progress is left out.
  const ended = session.tape.filter(
    (row) => row.minute.getTime() + MINUTE_MS <= rows.now.getTime()
  );
  const newestStored = ended.at(-1);
  const input = tapeMinutesOf(session, ended);
  // The fold runs through the newest stored minute: a state must not outlive its tape.
  const last =
    foldFuturesState(
      input,
      rules,
      newestStored === undefined ? -1 : session.minuteOf(newestStored.minute)
    ).at(-1) ?? null;
  const reason = futuresReason(rows, group, last);
  // Without a reason the last step exists and holds a state.
  const step = reason === null ? last : null;
  const state = step?.state ?? "no_data";
  const inputs =
    last === null
      ? { denominator: null, numerator: null, rows: 0 }
      : futuresWindowTotals(input, last.minute, rules);
  // The end of the newest stored minute.
  const windowEnd =
    last === null ? null : atMinute(session.range.from, last.minute + 1);
  const newestCovered = input.at(-1);
  const { latest, latestOk } = samplesOf(rows, group.future, "ticks");
  const hold = step?.hold ?? null;
  const trades = last?.trades ?? 0;
  const text = describeFuturesSide(
    {
      cause: latest?.message ?? null,
      coveredMinutes: inputs.rows,
      hold,
      instrument: group.future,
      newestReadEt: latestOk === undefined ? null : etClock(latestOk.at),
      ratio: step?.ratio ?? null,
      reason,
      sessionDate: rows.sessionDate,
      staleMinutes: flowStaleSeconds("ticks", group.future) / 60,
      state,
      trades,
    },
    rules
  );
  return {
    // The end of the newest covered minute: it shows how old the tape is.
    asOf:
      newestCovered === undefined
        ? null
        : atMinute(session.range.from, newestCovered.minute + 1).toISOString(),
    detail: text.detail,
    direction: directionOf(state),
    enterRatio: rules.enterRatio,
    hold,
    inputs,
    instrument: group.future,
    label: text.label,
    noDataReason: reason,
    ratio: step?.ratio ?? null,
    since:
      step === null || step.sinceMinute === null
        ? null
        : atMinute(session.range.from, step.sinceMinute).toISOString(),
    state,
    trades,
    windowEnd: windowEnd?.toISOString() ?? null,
    windowStart:
      windowEnd === null
        ? null
        : new Date(
            windowEnd.getTime() - rules.windowMinutes * MINUTE_MS
          ).toISOString(),
  };
};

/** The later start of the two sides for agree and diverge; null for every other agreement. */

export const agreementSince = (
  agreement: FlowAgreementResult,
  futures: FlowControlFuturesSide,
  options: FlowControlOptionsSide
): string | null => {
  if (
    (agreement.state !== "agree" && agreement.state !== "diverge") ||
    futures.since === null ||
    options.since === null
  )
    return null;
  return futures.since > options.since ? futures.since : options.since;
};

/**
 * The capture mode of the deep trades of one session of a symbol: streamed when the collector
 * reads the tape of the symbol and no row of the session came from the sampled collector. One
 * sampled row makes the session sampled, because its sums are then lower bounds. Without a row
 * the tick mode of the symbol decides.
 */

export const flowCaptureOf = (
  symbol: FlowSymbol,
  trades: readonly FlowDeepTradeRow[]
): "sampled" | "streamed" =>
  FLOW_INSTRUMENTS[symbol].ticks === "stream" &&
  trades.every((row) => row.capture !== "sampled")
    ? "streamed"
    : "sampled";
