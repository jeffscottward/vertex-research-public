// What: options-side net-drift folding, series construction, option-print cross-check, and freshness.
// Used by: packages/api/src/server/flow-control.ts.
import {
  FLOW_FILTER_PROFILE,
  FLOW_STORAGE_FAILURE_PREFIX,
  type FlowControlFreshness,
  type FlowControlOptionsSide,
  type FlowControlState,
  type FlowCrossCheck,
  type FlowIndexOptionTicker,
  type FlowNetDriftSeries,
  type FlowNetDriftTotals,
  type FlowNoDataReason,
  type FlowSymbol,
} from "../../contracts/flow.ts";
import {
  crossCheckResult,
  describeParts,
  describeSide,
  FLOW_CONTROL_RULES,
  FLOW_NET_DRIFT_SLOPE_MINUTES,
  type FlowControlStep,
  type FlowDriftMinute,
  foldControlState,
  groupOptionsState,
  windowTotals,
} from "../../flow/flow-control-rules.ts";
import { FLOW_GROUPS, flowSymbolForTicker } from "../../flow/flow-features.ts";
import type { FlowNetDriftRow } from "../../flow/flow-net-drift.ts";
import { OPTION_SIDE_SIGN } from "../../flow/flow-options.ts";
import {
  FLOW_STALE_SECONDS,
  flowSessionOpen,
  flowStaleSeconds,
} from "../flow/flow-snapshot.ts";
import {
  atMinute,
  directionOf,
  etClock,
  type FlowControlRows,
  MINUTE_MS,
  optionsSessionRange,
  PARTS_LAG_MS,
  samplesOf,
} from "./shared.ts";
export type TickerFold = Readonly<{
  ticker: FlowIndexOptionTicker;
  symbol: FlowSymbol;
  state: FlowControlState;
  reason: FlowNoDataReason | null;
  last: FlowControlStep | null;
  input: readonly FlowDriftMinute[];
  settled: readonly FlowNetDriftRow[];
  zero: readonly FlowNetDriftRow[];
  newestTotal: Date | null;
  cause: string | null;
  closeState: FlowControlState | null;
}>;

const tickerReason = (
  rows: FlowControlRows,
  symbol: FlowSymbol,
  from: Date,
  newestTotal: Date | null,
  last: FlowControlStep | null
): FlowNoDataReason | null => {
  const { now } = rows;
  if (!flowSessionOpen("options", symbol, now)) return "market_closed";
  const { latest, latestOk } = samplesOf(rows, symbol, "net_drift");
  const okRecently =
    latestOk !== undefined &&
    now.getTime() - latestOk.at.getTime() <=
      FLOW_STALE_SECONDS.net_drift * 1000;
  if (latest?.status === "unavailable" && !okRecently)
    return latest.message?.startsWith(FLOW_STORAGE_FAILURE_PREFIX)
      ? "storage_failed"
      : "source_unavailable";
  const newest = Math.max(newestTotal?.getTime() ?? 0, from.getTime());
  if (now.getTime() - newest > FLOW_STALE_SECONDS.net_drift * 1000)
    return "stale";
  if (last === null) return "session_start";
  return last.noDataReason;
};

export const foldTicker = (
  rows: FlowControlRows,
  ticker: FlowIndexOptionTicker,
  from: Date,
  to: Date
): TickerFold => {
  const symbol = flowSymbolForTicker(ticker);
  const own = rows.netDrift.filter(
    (row) =>
      row.ticker === ticker &&
      row.filterProfile === FLOW_FILTER_PROFILE &&
      row.minute >= from &&
      row.minute < to
  );
  const byMinute = (a: FlowNetDriftRow, b: FlowNetDriftRow) =>
    a.minute.getTime() - b.minute.getTime();
  const totals = own.filter((row) => row.part === "total").sort(byMinute);
  const zero = own.filter((row) => row.part === "zero_dte").sort(byMinute);
  const settled = flowSessionOpen("net_drift", symbol, rows.now)
    ? totals.slice(0, -1)
    : totals;
  const input = settled.map((row) => ({
    minute: Math.round((row.minute.getTime() - from.getTime()) / MINUTE_MS),
    netCallPremium: row.netCallPremium,
    netPutPremium: row.netPutPremium,
  }));
  const last = foldControlState(input, FLOW_CONTROL_RULES).at(-1) ?? null;
  const newestTotal = totals.at(-1)?.minute ?? null;
  const reason = tickerReason(rows, symbol, from, newestTotal, last);
  return {
    cause: samplesOf(rows, symbol, "net_drift").latest?.message ?? null,
    closeState: last?.state ?? null,
    input,
    last,
    newestTotal,
    reason,
    settled,
    state: reason === null && last !== null ? last.state : "no_data",
    symbol,
    ticker,
    zero,
  };
};

export const buildOptionsSide = (
  rows: FlowControlRows,
  primary: TickerFold,
  check: TickerFold,
  from: Date
): FlowControlOptionsSide => {
  const group = FLOW_GROUPS[rows.group];
  const state = groupOptionsState(primary.state, check.state);
  const reason = state === "no_data" ? primary.reason : null;
  const { last } = primary;
  const inputs =
    last === null
      ? { denominator: null, numerator: null, rows: 0 }
      : windowTotals(primary.input, last.minute, FLOW_CONTROL_RULES);
  const windowEnd = last === null ? null : atMinute(from, last.minute + 1);
  const text = describeSide(
    {
      buckets: inputs.rows,
      cause: primary.cause,
      checkInstrument: group.checkTicker,
      closeState: primary.closeState,
      instrument: group.primaryTicker,
      // Clock minutes since 09:30, capped below minBuckets: buckets settle late, so the
      // session_start text must never read "10 of 10" while the reason still applies.
      minutesSinceOpen: Math.min(
        FLOW_CONTROL_RULES.minBuckets - 1,
        Math.max(
          0,
          Math.floor((rows.now.getTime() - from.getTime()) / MINUTE_MS)
        )
      ),
      newestBucketEt:
        primary.newestTotal === null ? null : etClock(primary.newestTotal),
      primaryState: primary.state,
      ratio: last?.ratio ?? null,
      reason,
      sessionDate: rows.sessionDate,
      sessionEndEt: etClock(optionsSessionRange(rows.sessionDate).to),
      staleMinutes: FLOW_STALE_SECONDS.net_drift / 60,
      state,
    },
    FLOW_CONTROL_RULES
  );
  const controlled = state === "buyers" || state === "sellers";
  return {
    asOf: windowEnd?.toISOString() ?? null,
    checkState: check.state,
    checkTicker: group.checkTicker,
    detail: text.detail,
    direction: directionOf(state),
    enterRatio: FLOW_CONTROL_RULES.enterRatio,
    inputs,
    instrument: group.primaryTicker,
    label: text.label,
    noDataReason: reason,
    primaryTicker: group.primaryTicker,
    ratio: last === null || state === "no_data" ? null : last.ratio,
    since:
      controlled && last !== null && last.sinceMinute !== null
        ? atMinute(from, last.sinceMinute).toISOString()
        : null,
    state,
    windowEnd: windowEnd?.toISOString() ?? null,
    windowStart:
      windowEnd === null
        ? null
        : new Date(
            windowEnd.getTime() - FLOW_CONTROL_RULES.windowMinutes * MINUTE_MS
          ).toISOString(),
  };
};

interface Sums {
  call: number;
  callVolume: number;
  put: number;
  putVolume: number;
}

const add = (sums: Sums, row: FlowNetDriftRow): Sums => ({
  call: sums.call + row.netCallPremium,
  callVolume: sums.callVolume + row.netCallVolume,
  put: sums.put + row.netPutPremium,
  putVolume: sums.putVolume + row.netPutVolume,
});

const ZERO: Sums = { call: 0, callVolume: 0, put: 0, putVolume: 0 };

const totalsOf = (sums: Sums): FlowNetDriftTotals => ({
  callMinusPutUsd: sums.call - sums.put,
  netCallPremiumUsd: sums.call,
  netCallVolume: sums.callVolume,
  netPutPremiumUsd: sums.put,
  netPutVolume: sums.putVolume,
});

const minus = (left: Sums, right: Sums): Sums => ({
  call: left.call - right.call,
  callVolume: left.callVolume - right.callVolume,
  put: left.put - right.put,
  putVolume: left.putVolume - right.putVolume,
});

export const buildSeries = (
  fold: TickerFold,
  role: "primary" | "check",
  from: Date
): FlowNetDriftSeries => {
  const newestSettled = fold.settled.at(-1)?.minute ?? null;
  const newestZero = fold.zero.at(-1)?.minute ?? null;
  const partsStatus =
    newestSettled === null
      ? "no_data"
      : newestZero === null ||
          newestZero.getTime() < newestSettled.getTime() - PARTS_LAG_MS
        ? "partial"
        : "complete";
  // Both parts exist up to the newest zero_dte bucket; later points and a partial series have
  // no expiry split (longer needs both parts).
  const zeroEnd = partsStatus === "complete" ? newestZero : null;
  let total = ZERO;
  const points = fold.settled.map((row) => {
    total = add(total, row);
    const zero = fold.zero
      .filter((entry) => entry.minute <= row.minute)
      .reduce(add, ZERO);
    const longer = minus(total, zero);
    const both = zeroEnd !== null && row.minute <= zeroEnd;
    return {
      both,
      sums: { longer, total, zero },
      view: {
        longer: both
          ? { netCallPremiumUsd: longer.call, netPutPremiumUsd: longer.put }
          : null,
        minute: row.minute.toISOString(),
        total: { netCallPremiumUsd: total.call, netPutPremiumUsd: total.put },
        underlyingPrice: row.underlyingPrice,
        zeroDte: both
          ? { netCallPremiumUsd: zero.call, netPutPremiumUsd: zero.put }
          : null,
      },
    };
  });
  const lastBoth = points.findLast((point) => point.both);
  const lastPoint = points.at(-1);
  const lastRow = fold.settled.at(-1);
  const earlier =
    lastRow === undefined
      ? undefined
      : points[
          fold.settled.findLastIndex(
            (row) =>
              row.minute.getTime() <=
              lastRow.minute.getTime() -
                FLOW_NET_DRIFT_SLOPE_MINUTES * MINUTE_MS
          )
        ];
  const slope =
    lastPoint === undefined || earlier === undefined
      ? null
      : (lastPoint.sums.total.call -
          lastPoint.sums.total.put -
          (earlier.sums.total.call - earlier.sums.total.put)) /
        FLOW_NET_DRIFT_SLOPE_MINUTES;
  const { last } = fold;
  return {
    asOf: last === null ? null : atMinute(from, last.minute + 1).toISOString(),
    filterProfile: FLOW_FILTER_PROFILE,
    partsDetail: partsStatus === "partial" ? describeParts(fold.ticker) : null,
    partsStatus,
    points: points.map((point) => point.view),
    role,
    slopeUsdPerMinute: slope,
    slopeWindowMinutes: FLOW_NET_DRIFT_SLOPE_MINUTES,
    ticker: fold.ticker,
    totals: {
      cumulativeFrom: from.toISOString(),
      longer: lastBoth === undefined ? null : totalsOf(lastBoth.sums.longer),
      total: lastPoint === undefined ? null : totalsOf(lastPoint.sums.total),
      zeroDte: lastBoth === undefined ? null : totalsOf(lastBoth.sums.zero),
    },
  };
};

export const buildCrossCheck = (
  rows: FlowControlRows,
  options: FlowControlOptionsSide
): Omit<FlowCrossCheck, "detail"> => {
  const ticker = FLOW_GROUPS[rows.group].primaryTicker;
  if (rows.crossPrints === null)
    return {
      oldestUnreadAt: null,
      result: "not_collected",
      storedPrints: 0,
      ticker,
      unreadRanges: 0,
    };
  if (options.windowStart === null || options.windowEnd === null)
    return {
      oldestUnreadAt: null,
      result: "not_comparable",
      storedPrints: 0,
      ticker,
      unreadRanges: 0,
    };
  const start = new Date(options.windowStart);
  const end = new Date(options.windowEnd);
  const read = rows.crossPrints;
  // Prints read for another range cannot be compared with this window.
  if (read.from > start || read.to < end)
    return {
      oldestUnreadAt: null,
      result: "not_comparable",
      storedPrints: 0,
      ticker,
      unreadRanges: 0,
    };
  const prints = read.prints.filter(
    (print) =>
      print.ticker === ticker && print.tradedAt >= start && print.tradedAt < end
  );
  const figure = prints.reduce(
    (sum, print) =>
      sum +
      print.premium *
        OPTION_SIDE_SIGN[print.side] *
        (print.right === "call" ? 1 : -1),
    0
  );
  const gaps = (rows.crossGaps ?? []).filter(
    (gap) => gap.startTime < end && gap.endTime > start
  );
  const oldest = gaps.reduce<Date | null>(
    (min, gap) => (min === null || gap.startTime < min ? gap.startTime : min),
    null
  );
  return {
    oldestUnreadAt: oldest?.toISOString() ?? null,
    result: crossCheckResult(options.inputs.numerator, figure, prints.length),
    storedPrints: prints.length,
    ticker,
    unreadRanges: gaps.length,
  };
};

/** One freshness row: the net drift of a ticker, or the tape of the group's future. */

export const buildFreshnessRow = (
  rows: FlowControlRows,
  source: "net_drift" | "ticks",
  symbol: FlowSymbol,
  instrument: string
): FlowControlFreshness => {
  const { latest, latestOk } = samplesOf(rows, symbol, source);
  const age =
    latestOk === undefined
      ? null
      : Math.max(
          0,
          Math.round((rows.now.getTime() - latestOk.at.getTime()) / 1000)
        );
  const state = (() => {
    if (age === null) return "never" as const;
    if (!flowSessionOpen(source, symbol, rows.now)) return "closed" as const;
    return age > flowStaleSeconds(source, symbol)
      ? ("stale" as const)
      : ("fresh" as const);
  })();
  return {
    ageSeconds: age,
    instrument,
    lastOkAt: latestOk?.at.toISOString() ?? null,
    message: latest?.message ?? null,
    source,
    state,
  };
};

/** The stored rows of the group's future inside the futures session of the session date. */
