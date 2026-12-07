// What: shared types, session-range helpers, and sample utilities for flow-control.v1 assembly.
// Used by: packages/api/src/server/flow-control.ts and flow-control/*.ts.
import type {
  FlowControlState,
  FlowGroupId,
  FlowStudyStatus,
  FlowSymbol,
} from "../../contracts/flow.ts";
import type { FlowDeepTradeRow } from "../../flow/flow-deep-trades.ts";
import type { FlowEventRow, FlowMinuteRow } from "../../flow/flow-features.ts";
import type { FlowNetDriftRow } from "../../flow/flow-net-drift.ts";
import type { FlowOptionPrintRow } from "../../flow/flow-options.ts";
import { nyseCloseMinute, utcDayOfIso } from "../../nyse-calendar.ts";
import { type FlowSampleRow, flowClockText } from "../flow/flow-snapshot.ts";
import { newYorkTime } from "../merged-bars.ts";

export const MINUTE_MS = 60_000;
/** A zero_dte part whose newest bucket is this far behind the newest total bucket is partial. */
export const PARTS_LAG_MS = 5 * MINUTE_MS;

export type FlowStudyRead = Readonly<{
  status: FlowStudyStatus;
  testedOn: string | null;
  rulesVersion: string | null;
}>;

export type FlowControlRows = Readonly<{
  group: FlowGroupId;
  now: Date;
  sessionDate: string;
  netDrift: readonly FlowNetDriftRow[];
  /** Keyed by flow symbol; the samples of a ticker are those of flowSymbolForTicker(ticker). */
  samples: Readonly<
    Partial<
      Record<
        FlowSymbol,
        Readonly<{
          latest: readonly FlowSampleRow[];
          latestOk: readonly FlowSampleRow[];
        }>
      >
    >
  >;
  /** Stored option prints of the cross-check and the range they were read for (from and to inclusive). */
  crossPrints: Readonly<{
    prints: readonly FlowOptionPrintRow[];
    from: Date;
    to: Date;
  }> | null;
  crossGaps: readonly Readonly<{ startTime: Date; endTime: Date }>[] | null;
  study: FlowStudyRead;
  /** Deep trades of the group's future (any time; filtered to the futures session here). */
  largeTrades: readonly FlowDeepTradeRow[];
  /** Minute rows of the group's future over the options session. */
  tape: readonly FlowMinuteRow[];
  /** Events of the group's future over the options session. */
  tapeEvents: readonly FlowEventRow[];
  /** Last one-minute close of the primary ticker before the session, or null. */
  previousClose: number | null;
  sessionEvent: FlowSessionEventRead;
  /**
   * Checks of the future's streamed tape against IBKR history over the futures session
   * (flow_tape_audits), or null when they could not be read.
   */
  tapeAudits: readonly FlowTapeAuditRow[] | null;
}>;

/** The counts of one check of the streamed tape against IBKR history. */
export type FlowTapeAuditRow = Readonly<{
  comparedSeconds: number;
  matchedSeconds: number;
}>;

/** The FOMC mark of the session date and whether the event calendar was read. */
export type FlowSessionEventRead = Readonly<{
  event: "fomc" | null;
  calendar: "read" | "not_read";
}>;

/** The futures deep-trade session of a New York date: 09:30 to 16:00, end-exclusive. */
export const futuresSessionRange = (
  date: string
): Readonly<{ from: Date; to: Date }> => ({
  from: newYorkTime(date, 570),
  to: newYorkTime(date, 960),
});

/** The options session of a New York date: 09:30 to 16:15 (13:15 on an NYSE early close). */
export const optionsSessionRange = (
  date: string
): Readonly<{ from: Date; to: Date }> => ({
  from: newYorkTime(date, 570),
  to: newYorkTime(date, nyseCloseMinute(utcDayOfIso(date), 975)),
});

/** New York wall time as "HH:MM ET". */
export const etClock = (date: Date): string => `${flowClockText(date)} ET`;

export const atMinute = (from: Date, minute: number): Date =>
  new Date(from.getTime() + minute * MINUTE_MS);

export const samplesOf = (
  rows: FlowControlRows,
  symbol: FlowSymbol,
  source: "net_drift" | "ticks"
) => {
  const entry = rows.samples[symbol];
  return {
    latest: entry?.latest.find((sample) => sample.source === source),
    latestOk: entry?.latestOk.find((sample) => sample.source === source),
  };
};

export const directionOf = (state: FlowControlState) => {
  if (state === "buyers") return "bullish" as const;
  if (state === "sellers") return "bearish" as const;
  return "neutral" as const;
};
