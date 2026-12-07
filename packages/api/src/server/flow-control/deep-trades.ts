// What: deep futures trades summary, session levels, and disclosure notes for flow-control.v1.
// Used by: packages/api/src/server/flow-control.ts.
import {
  FLOW_CONTROL_MAX_ABSORPTIONS,
  FLOW_CONTROL_MAX_MINUTES,
  FLOW_CONTROL_MAX_TRADES,
  type FlowControl,
  type FlowDeepTrades,
} from "../../contracts/flow.ts";
import { FLOW_FUTURES_RULES } from "../../flow/flow-control-rules.ts";
import type { FlowDeepTradeRow } from "../../flow/flow-deep-trades.ts";
import { FLOW_INSTRUMENTS, type FlowGroup } from "../../flow/flow-features.ts";
import type { FlowNetDriftRow } from "../../flow/flow-net-drift.ts";
import { type FuturesSession, flowCaptureOf } from "./futures-side.ts";
import {
  type FlowControlRows,
  futuresSessionRange,
  MINUTE_MS,
} from "./shared.ts";

/**
 * The newest stored minute may be this many minutes behind the last ended minute of the clock (not
 * clamped to the session end) without a gap.
 */
const COVERAGE_STORE_LAG_MINUTES = 2;
export const buildDeepTrades = (
  rows: FlowControlRows,
  group: FlowGroup,
  session: FuturesSession
): FlowDeepTrades => {
  const { byMinute, inRange, minuteOf, range, tape, trades } = session;
  const methods = new Set(trades.map((row) => row.signing));
  const signing =
    methods.size === 1 ? (trades[0] as FlowDeepTradeRow).signing : null;
  const windowMinutes = FLOW_FUTURES_RULES.windowMinutes;
  // The minutes of the session that have ended; the minute in progress has no complete row.
  const ended = Math.floor(
    (Math.min(rows.now.getTime(), range.to.getTime()) - range.from.getTime()) /
      MINUTE_MS
  );
  // The newest stored minute that has ended (the tape is in ascending order).
  const newestStored = tape
    .map((row) => minuteOf(row.minute))
    .filter((minute) => minute < ended)
    .at(-1);
  // The collector stores a minute some seconds after it ends. The window ends after the newest
  // stored minute when that minute is at most COVERAGE_STORE_LAG_MINUTES behind the last ended
  // minute of the clock, so a stream without a gap gives the share 1. The clock minute is not
  // clamped to the session end, so the same rule covers the 15:59 row, which the collector stores
  // some seconds after 16:00; the allowance for it ends at 16:02. A larger delay is a gap: the
  // window ends after the last ended minute of the session.
  const clockEnded = Math.floor(
    (rows.now.getTime() - range.from.getTime()) / MINUTE_MS
  );
  const windowEnd =
    newestStored !== undefined &&
    clockEnded - 1 - newestStored <= COVERAGE_STORE_LAG_MINUTES
      ? newestStored + 1
      : ended;
  let coverage: FlowDeepTrades["coverage"];
  if (ended <= 0)
    coverage = {
      seenSeconds: 0,
      share: null,
      windowSeconds: windowMinutes * 60,
    };
  else {
    const windowSeconds = Math.min(windowMinutes, windowEnd) * 60;
    const seenSeconds = tape
      .filter((row) => {
        const n = minuteOf(row.minute);
        return n >= windowEnd - windowMinutes && n < windowEnd;
      })
      .reduce((sum, row) => sum + row.coveredSeconds, 0);
    coverage = {
      seenSeconds,
      share: tape.length === 0 ? null : seenSeconds / windowSeconds,
      windowSeconds,
    };
  }
  let buyVolume = 0;
  let sellVolume = 0;
  for (const row of trades)
    if (row.side === "buy") buyVolume += row.size;
    else sellVolume += row.size;
  const capture = flowCaptureOf(group.future, trades);
  const audits = capture === "streamed" ? (rows.tapeAudits ?? []) : [];
  return {
    absorptions: rows.tapeEvents
      .filter(
        (event) =>
          event.kind === "absorption" &&
          event.symbol === group.future &&
          inRange(event.at)
      )
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, FLOW_CONTROL_MAX_ABSORPTIONS)
      .map((event) => ({
        at: event.at.toISOString(),
        detail: event.detail.slice(0, 200),
        direction: event.direction,
        price: event.price,
      })),
    audit:
      audits.length === 0
        ? null
        : {
            checks: audits.length,
            comparedSeconds: audits.reduce(
              (sum, row) => sum + row.comparedSeconds,
              0
            ),
            matchedSeconds: audits.reduce(
              (sum, row) => sum + row.matchedSeconds,
              0
            ),
          },
    capture,
    coverage,
    limitSize: FLOW_INSTRUMENTS[group.future].deepTradeLimit,
    minutes: tape.slice(0, FLOW_CONTROL_MAX_MINUTES).map((row) => {
      const entry = byMinute.get(minuteOf(row.minute));
      return {
        buyVolume: entry?.buyVolume ?? 0,
        coveredSeconds: row.coveredSeconds,
        minute: row.minute.toISOString(),
        sellVolume: entry?.sellVolume ?? 0,
      };
    }),
    signing,
    sums: {
      buyVolume,
      cumulativeFrom: trades.length === 0 ? null : range.from.toISOString(),
      netVolume: buyVolume - sellVolume,
      sellVolume,
    },
    symbol: group.future,
    totalTrades: trades.length,
    trades: [...trades]
      .reverse()
      .slice(0, FLOW_CONTROL_MAX_TRADES)
      .map((row) => ({
        at: row.second.toISOString(),
        price: row.price,
        side: row.side,
        signing: row.signing,
        size: row.size,
      })),
  };
};

export const buildLevels = (
  rows: FlowControlRows,
  group: FlowGroup
): FlowControl["levels"] => {
  const ticker = group.primaryTicker;
  const range = futuresSessionRange(rows.sessionDate);
  const byMinute = new Map<number, FlowNetDriftRow>();
  for (const row of rows.netDrift) {
    if (
      row.ticker !== ticker ||
      row.underlyingPrice === null ||
      row.minute < range.from ||
      row.minute >= range.to
    )
      continue;
    const key = row.minute.getTime();
    if (row.part === "total" || !byMinute.has(key)) byMinute.set(key, row);
  }
  const prices = [...byMinute.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, row]) => row.underlyingPrice as number);
  if (prices.length === 0 && rows.previousClose === null) return null;
  return {
    previousClose: rows.previousClose,
    sessionHigh: prices.length === 0 ? null : Math.max(...prices),
    sessionLow: prices.length === 0 ? null : Math.min(...prices),
    sessionOpen: prices[0] ?? null,
    source: "one_minute_closes",
    ticker,
  };
};

/**
 * The notes of the deep trades block and of the session event. `tickSigned` counts the deep trades
 * of the session that the tick rule signed.
 */

export const deepTradeNotes = (
  rows: FlowControlRows,
  group: FlowGroup,
  deep: FlowDeepTrades,
  tickSigned: number
): string[] => {
  const limit = String(deep.limitSize);
  const levels = `Session levels are from one-minute closes of ${group.primaryTicker}; on a half day the previous close is not the official close.`;
  return [
    ...(deep.capture === "streamed"
      ? [
          `Deep trades are single prints of at least ${limit} contracts on ${group.future}, from the streamed tape.`,
          `Each side comes from the quote rule against the quotes of the same contract; the tick rule signed ${tickSigned} of ${deep.totalTrades} deep trades of this session.`,
          levels,
          "Tape coverage counts the seconds between received trades of a live stream; it is not checked against a second source.",
          rows.tapeAudits === null
            ? "The checks of the tape against IBKR history were not read."
            : "Every 5 minutes the collector compares the newest IBKR history prints with the tape, second by second (print count and contracts); a check samples the tape, so it does not prove that the whole session is complete.",
        ]
      : [
          `Deep trades are single prints of at least ${limit} contracts on ${group.future}, from a sampled tape; sums are lower bounds.`,
          "Futures sides come from the quote rule where the sampled quotes cover a print, else from the tick rule; a part of this session was sampled, so the sums of this session are lower bounds.",
          levels,
          "Coverage is approximate: it comes from flow_minutes.covered_seconds, which counts the edge seconds that deep-trade detection leaves out.",
        ]),
    ...(rows.sessionEvent.event === "fomc"
      ? ["FOMC meeting day (Federal Reserve calendar)."]
      : []),
    ...(rows.sessionEvent.calendar === "not_read"
      ? ["The event calendar was not read; no FOMC mark for this session."]
      : []),
  ];
};
