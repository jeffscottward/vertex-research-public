import type {
  FlowDirectionValue,
  FlowEventKindValue,
  FlowIndexOptionTickerValue,
  FlowNetDriftTickerValue,
  FlowOptionPrintSymbolValue,
  FlowOptionSideValue,
  FlowOptionTickerValue,
  FlowSourceValue,
  FlowSymbolValue,
  flowBook,
  flowBookSnapshots,
  flowEvents,
  flowGex,
  flowLargeTrades,
  flowMarketPremium,
  flowMarketPremiumSessions,
  flowMinutes,
  flowNetDrift,
  flowOptionGaps,
  flowOptionPrints,
  flowSamples,
  flowTapeAudits,
  flowTapeGaps,
  flowTapeSecondBubbles,
  flowTapeSeconds,
  flowWhaleContracts,
} from "../schema/index.ts";
import type { DatabaseExecutor } from "./client.ts";
import { FLOW_UPSERT_BATCH as FLOW_UPSERT_BATCH_VALUE } from "./flow/helpers.ts";
import { createFlowOptionMethods } from "./flow/options.ts";
import { createFlowSnapshotMethods } from "./flow/snapshots.ts";
import { createFlowTapeAndBookMethods } from "./flow/tape-and-book.ts";
import { createFlowWhaleMethods } from "./flow/whales.ts";

// Flow pipeline storage (flow.*, docs/vertex-rebuild/flow-pipeline.md). flow.collect records one
// sample row per source attempt and upserts the derived rows; flow.snapshot reads one symbol's
// window. Rows are derived and regenerable; prune() removes rows older than each table's retention cutoff.
// Exception: the per-second counts of flow_tape_seconds cannot be collected again and are not pruned;
// neither are the tape checks of flow_tape_audits. The collector deletes flow_tape_gaps rows itself.
// Research only: no order path.

export type {
  FlowIndexOptionTickerValue,
  FlowOptionPrintSymbolValue,
  FlowOptionTickerValue,
  FlowSampleStatusValue,
  FlowSourceValue,
  FlowSymbolValue,
} from "../schema/index.ts";

export type FlowSampleRecord = typeof flowSamples.$inferSelect;
export type FlowMinuteRecord = typeof flowMinutes.$inferSelect;
export type FlowBookRecord = typeof flowBook.$inferSelect;
export type FlowBookSnapshotRecord = typeof flowBookSnapshots.$inferSelect;
export type FlowOptionPrintRecord = typeof flowOptionPrints.$inferSelect;
export type FlowOptionGapRecord = typeof flowOptionGaps.$inferSelect;
/** Full-window SQL totals for flow.optionPrints (independent of the newest-prints limit). */
export type FlowOptionTapeSummaryRecord = Readonly<{
  trades: number;
  callPremium: number;
  putPremium: number;
  bullishPremium: number;
  bearishPremium: number;
  sweeps: number;
  blocks: number;
  goldenSweeps: number;
  unusualCount: number;
}>;
export type FlowOptionTapeQuery = Readonly<{
  symbol: FlowOptionPrintSymbolValue;
  from: Date;
  to: Date;
  limit: number;
}>;
export type FlowOptionTapeReadResult = Readonly<{
  summary: FlowOptionTapeSummaryRecord;
  prints: FlowOptionPrintRecord[];
}>;
export type FlowUnusualOptionActivityQuery = Readonly<{
  hours: number;
  limit: number;
  ticker?: string | null;
}>;
export type FlowUnusualOptionActivityRecord = Readonly<{
  bearishPremium: number;
  bullishPremium: number;
  expiry: string;
  lastTradedAt: Date;
  openInterest: number | null;
  premium: number;
  right: "call" | "put";
  strike: number;
  ticker: FlowOptionTickerValue;
  trades: number;
  unusual: boolean;
  volume: number | null;
  volumeOverOi: boolean | null;
}>;
export type FlowUnusualOptionActivityReadResult = Readonly<{
  rows: FlowUnusualOptionActivityRecord[];
  windowEnd: Date | null;
  windowStart: Date | null;
}>;
/** The columns of an option print that the hedging pressure line reads (flow.hedgingPressure). */
export type FlowHedgingPrintRecord = Pick<
  FlowOptionPrintRecord,
  | "id"
  | "tradedAt"
  | "right"
  | "strike"
  | "dte"
  | "iv"
  | "underlyingPrice"
  | "side"
  | "size"
>;
/**
 * The stored option prints of one strike, right and sentiment (optionsAnalytics strike profiles):
 * contracts, premium, print count and the oldest and newest trade time.
 */
export type FlowOptionStrikeTotalRecord = Readonly<{
  strike: number;
  right: "call" | "put";
  sentiment: FlowDirectionValue;
  contracts: number;
  premium: number;
  trades: number;
  oldestAt: Date;
  newestAt: Date;
}>;
export type FlowEventRecord = typeof flowEvents.$inferSelect;
export type FlowGexRecord = typeof flowGex.$inferSelect;
export type FlowNetDriftRecord = typeof flowNetDrift.$inferSelect;
export type FlowLargeTradeRecord = typeof flowLargeTrades.$inferSelect;
export type FlowTapeSecondsRecord = typeof flowTapeSeconds.$inferSelect;
export type FlowTapeSecondBubblesRecord =
  typeof flowTapeSecondBubbles.$inferSelect;
export type FlowTapeGapRecord = typeof flowTapeGaps.$inferSelect;
export type FlowTapeAuditRecord = typeof flowTapeAudits.$inferSelect;
export type FlowMarketPremiumRecord = typeof flowMarketPremium.$inferSelect;
export type FlowMarketPremiumSessionRecord =
  typeof flowMarketPremiumSessions.$inferSelect;
/** net_bullish: net premium descending; net_bearish: net premium ascending; total: premium descending. */
export type FlowMarketPremiumSort = "net_bullish" | "net_bearish" | "total";
export type FlowMarketPremiumRankingQuery = Readonly<{
  /** Session dates (YYYY-MM-DD) to sum over; empty gives an empty ranking. */
  sessionDates: readonly string[];
  /** Only rows of this filter profile count, so two filter definitions never mix in one sum. */
  filterProfile: string;
  ticker: string | null;
  sort: FlowMarketPremiumSort;
  limit: number;
}>;
export type FlowMarketPremiumRankingRow = Readonly<{
  /** Position in the whole market order of the sessions (also with a ticker filter). */
  rank: number;
  ticker: string;
  bullishPremium: number;
  bearishPremium: number;
  premium: number;
  tradeCount: number;
  volume: number;
  sessionsPresent: number;
}>;
export type FlowMarketPremiumRanking = Readonly<{
  rows: FlowMarketPremiumRankingRow[];
  /** Over every ticker of the sessions, without the ticker filter. */
  totals: Readonly<{
    tickers: number;
    bullishPremium: number;
    bearishPremium: number;
    premium: number;
  }>;
}>;
export type FlowLargeTradeQuery = Readonly<{
  symbol: "ES" | "NQ";
  from: Date;
  to: Date;
}>;
/** A range of minutes of one streamed future: from <= minute < to. */
export type FlowTapeSecondsQuery = Readonly<{
  symbol: "ES" | "NQ";
  /** Inclusive. */
  from: Date;
  /** Exclusive. */
  to: Date;
}>;
/** A range of flow_minutes rows of one symbol: from <= minute < to. */
export type FlowMinutesQuery = Readonly<{
  symbol: FlowSymbolValue;
  /** Inclusive. */
  from: Date;
  /** Exclusive. */
  to: Date;
}>;
/** A range of L2 depth snapshots of one future: from <= captured_at < to, capped at limit. */
export type FlowBookSnapshotsQuery = Readonly<{
  symbol: "ES" | "NQ";
  /** Inclusive. */
  from: Date;
  /** Exclusive. */
  to: Date;
  limit: number;
}>;
/** The option prints of one symbol with from <= traded_at < to, at most `limit` rows. */
export type FlowHedgingPrintsQuery = Readonly<{
  symbol: FlowSymbolValue;
  /** Inclusive. */
  from: Date;
  /** Exclusive. */
  to: Date;
  limit: number;
}>;
/** Big option prints of one symbol with from <= traded_at < to and premium >= minPremiumUsd. */
export type FlowLargeOptionPrintsQuery = Readonly<{
  symbol: FlowSymbolValue;
  /** Inclusive. */
  from: Date;
  /** Exclusive. */
  to: Date;
  /** Inclusive minimum print premium in US dollars. */
  minPremiumUsd: number;
  limit: number;
}>;
/** Per-minute option print aggregates of one symbol with from <= traded_at < to. */
export type FlowOptionPrintMinutesQuery = Readonly<{
  symbol: FlowSymbolValue;
  /** Inclusive. */
  from: Date;
  /** Exclusive. */
  to: Date;
}>;
export type FlowOptionPrintMinuteRecord = Readonly<{
  minute: Date;
  callPrints: number;
  putPrints: number;
  callPremium: number;
  putPremium: number;
  callVolume: number;
  putVolume: number;
  lastTradedAt: Date;
  lastPrice: number | null;
}>;
/** Per-session-date option print aggregates of one symbol with from <= traded_at < to. */
export type FlowOptionPrintDaysQuery = Readonly<{
  symbol: FlowSymbolValue;
  /** Inclusive. */
  from: Date;
  /** Exclusive. */
  to: Date;
  limit: number;
}>;
export type FlowOptionPrintDayRecord = Readonly<{
  session: string;
  callPrints: number;
  putPrints: number;
  callPremium: number;
  putPremium: number;
  callVolume: number;
  putVolume: number;
  lastPrice: number | null;
}>;
export type FlowOptionPrintBucketMinutes = 5 | 15 | 30;
/** Per-(strike, slot, right, side) option print aggregates of one symbol with from <= traded_at < to. */
export type FlowOptionPrintStrikeBucketsQuery = Readonly<{
  symbol: FlowSymbolValue;
  /** Inclusive session start (09:30 New York). */
  from: Date;
  /** Exclusive session end (16:15 New York). */
  to: Date;
  bucketMinutes: FlowOptionPrintBucketMinutes;
}>;
export type FlowOptionPrintStrikeBucketRecord = Readonly<{
  strike: number;
  slotIndex: number;
  right: "call" | "put";
  side: FlowOptionSideValue;
  premium: number;
  prints: number;
  volume: number;
  lastTradedAt: Date;
}>;
export type FlowOptionPrintSlotPriceRecord = Readonly<{
  slotIndex: number;
  price: number;
  pricedAt: Date;
}>;

/** Stored option prints of one symbol with from <= traded_at < to and expiry >= minExpiry. */
export type FlowOptionStrikeTotalsQuery = Readonly<{
  symbol: FlowSymbolValue;
  /** Inclusive. */
  from: Date;
  /** Exclusive. */
  to: Date;
  /** ISO date (YYYY-MM-DD), inclusive. */
  minExpiry: string;
}>;
export type FlowWhaleCandidatesQuery = Readonly<{
  symbol: FlowOptionPrintSymbolValue;
  /** Inclusive. */
  from: Date;
  /** Exclusive. */
  to: Date;
  /** Smallest sum of sweep premium of one contract on one New York day, inclusive. */
  minSweepPremium: number;
  /** Calendar days from the New York trade day to the expiration, both inclusive. */
  minDte: number;
  maxDte: number;
  limit: number;
}>;
/** One contract on one New York trade day; `sweep*` fields cover sweeps and golden sweeps only. */
export type FlowWhaleCandidateRecord = Readonly<{
  tradeDay: string;
  expiry: string;
  strike: number;
  right: "call" | "put";
  sweeps: number;
  sweepPremium: number;
  sweepSize: number;
  bullishPremium: number;
  bearishPremium: number;
  /** Premium of blocks, splits and single prints. */
  otherPremium: number;
  /** Largest open interest above 0 on the prints of that day; null when none reports one. */
  openInterest: number | null;
}>;
export type FlowOptionDayOpenInterestQuery = Readonly<{
  symbol: FlowOptionPrintSymbolValue;
  /** Inclusive. */
  from: Date;
  /** Exclusive. */
  to: Date;
  expiries: readonly string[];
  strikes: readonly number[];
}>;
/** Largest open interest above 0 per contract and New York day. */
export type FlowOptionDayOpenInterestRecord = Readonly<{
  day: string;
  expiry: string;
  strike: number;
  right: "call" | "put";
  openInterest: number;
}>;
export type FlowWhaleContractRecord = typeof flowWhaleContracts.$inferSelect;
/** The key of one stored whale contract. */
export type FlowWhaleContractKey = Pick<
  FlowWhaleContractRecord,
  "ticker" | "tradeDay" | "expiry" | "strike" | "right"
>;
/** What one look at the next-day open interest writes to a stored whale contract. */
export type FlowWhaleAttemptRecord = FlowWhaleContractKey &
  Pick<
    FlowWhaleContractRecord,
    | "gradedAt"
    | "historyNextOpenInterest"
    | "historyOpenInterest"
    | "lastMessage"
    | "nextOpenInterest"
    | "nextSource"
    | "state"
  > &
  Readonly<{ lastAttemptAt: Date }>;
export type FlowWaitingWhalesQuery = Readonly<{
  /** Newest check day (YYYY-MM-DD) that can have a count, inclusive. */
  checkDayTo: string;
  /** Contracts that were tried at or after this time are left out. */
  triedBefore: Date;
  limit: number;
}>;
export type FlowPruneTable =
  | "flow_samples"
  | "flow_minutes"
  | "flow_book"
  | "flow_book_snapshots"
  | "flow_option_prints"
  | "flow_events"
  | "flow_gex"
  | "flow_option_gaps"
  | "flow_net_drift"
  | "flow_large_trades"
  | "flow_tape_second_bubbles";
export type FlowNetDriftQuery = Readonly<{
  tickers: readonly FlowNetDriftTickerValue[];
  /** Inclusive. */
  from: Date;
  /** Exclusive. */
  to: Date;
}>;

/** Rows one insert statement may hold (keeps each statement well under the parameter limit). */
export const FLOW_UPSERT_BATCH = FLOW_UPSERT_BATCH_VALUE;

/**
 * The rule that decides if a new minute row replaces the stored row of the same minute.
 * `coverage`: the new row covers at least as many seconds. The sampled ticks need this rule: a
 * later sample that covers less of the minute holds fewer trades, so it must not replace the row.
 * `trades`: the new row holds at least as many trades. The streamed tape needs this rule: a late
 * or out-of-order trade gives a later read more trades and fewer covered seconds, and that read
 * is the correct one. A read after a service restart holds fewer trades, so the stored row stays.
 */
export type FlowMinuteReplace = "coverage" | "trades";

export type FlowWindowQuery = Readonly<{
  symbol: FlowSymbolValue;
  /** Inclusive. */
  from: Date;
  /** Inclusive. */
  to: Date;
  /**
   * The GEX snapshot is the newest at or before this time (default `to`). The snapshot reader
   * passes now: GEX comes from previous-session open interest, so it still applies after a
   * window that ended at a closed market's last print.
   */
  gexAt?: Date;
}>;

export type FlowWindowRows = Readonly<{
  minutes: FlowMinuteRecord[];
  books: FlowBookRecord[];
  prints: FlowOptionPrintRecord[];
  events: FlowEventRecord[];
  /** Newest GEX snapshot at or before the window end. */
  gex: FlowGexRecord | null;
}>;

export type FlowEventsQuery = Readonly<{
  symbol: FlowSymbolValue;
  /** Inclusive. */
  from: Date;
  /** Inclusive. */
  to: Date;
  /** Optional event kind filter; omit for all kinds. */
  kinds?: readonly FlowEventKindValue[];
  /** Maximum rows returned, newest first. */
  limit: number;
}>;

export type FlowRepository = Readonly<{
  recordSample: (sample: FlowSampleRecord) => Promise<void>;
  /**
   * Upserts by (symbol, minute). The rule `replace` decides if a new row replaces a stored row
   * (see `FlowMinuteReplace`). The default is `coverage`.
   */
  upsertMinutes: (
    rows: readonly FlowMinuteRecord[],
    replace?: FlowMinuteReplace
  ) => Promise<number>;
  /** Insert-once rows; each returns how many rows were new. */
  insertBooks: (rows: readonly FlowBookRecord[]) => Promise<number>;
  insertOptionPrints: (
    rows: readonly FlowOptionPrintRecord[]
  ) => Promise<number>;
  insertEvents: (rows: readonly FlowEventRecord[]) => Promise<number>;
  insertGex: (rows: readonly FlowGexRecord[]) => Promise<number>;
  /**
   * Stores the events and the deep trades of one futures tick sample in one transaction
   * (both or none); insert-once, so a stored key is never rewritten. Returns the new rows.
   */
  insertTickSample: (
    input: Readonly<{
      events: readonly FlowEventRecord[];
      trades: readonly FlowLargeTradeRecord[];
    }>
  ) => Promise<Readonly<{ events: number; trades: number }>>;
  /** Deep trades of a symbol with from <= second < to (end-exclusive), by second, then seq. */
  readLargeTrades: (
    query: FlowLargeTradeQuery
  ) => Promise<FlowLargeTradeRecord[]>;
  /**
   * Upserts the per-second counts by (symbol, minute). A new row replaces the stored row when it
   * holds at least as many trades (the `trades` rule of the minute rows, so both tables keep the
   * same read of a minute). Returns the rows written.
   */
  upsertTapeSeconds: (
    rows: readonly FlowTapeSecondsRecord[]
  ) => Promise<number>;
  /** Per-second counts of a symbol with from <= minute < to, ascending by minute. */
  readTapeSeconds: (
    query: FlowTapeSecondsQuery
  ) => Promise<FlowTapeSecondsRecord[]>;
  /**
   * Upserts per-second signed tape bubble aggregates by (symbol, minute). Replaces a stored row
   * only when the new read holds at least as many trades. Returns the rows written.
   */
  upsertTapeSecondBubbles: (
    rows: readonly FlowTapeSecondBubblesRecord[]
  ) => Promise<number>;
  /**
   * Per-second signed tape bubble aggregates of a symbol with from <= minute < to, ascending by
   * minute. Returns an empty array if migration 0112 has not yet been applied (SQLSTATE 42P01).
   */
  readTapeSecondBubbles: (
    query: FlowTapeSecondsQuery
  ) => Promise<FlowTapeSecondBubblesRecord[]>;
  /**
   * Upserts CME L2 depth snapshots by (symbol, captured_at). A streamed snapshot replaces a
   * sampled snapshot at the same timestamp, and equal-mode updates refresh the book.
   */
  upsertBookSnapshots: (
    rows: readonly FlowBookSnapshotRecord[]
  ) => Promise<number>;
  /**
   * L2 depth snapshots of ES or NQ with from <= captured_at < to. Queries newest-first up to
   * limit so long windows never drop recent snapshots, then returns rows ascending by captured_at.
   */
  readBookSnapshots: (
    query: FlowBookSnapshotsQuery
  ) => Promise<FlowBookSnapshotRecord[]>;
  /** The minutes of a symbol that have a minute row, with from <= minute < to, ascending. */
  readMinuteStarts: (query: FlowTapeSecondsQuery) => Promise<Date[]>;
  /** Newest stored minute row for a symbol, or null when none exists. */
  newestMinuteAt: (symbol: FlowSymbolValue) => Promise<Date | null>;
  /** Stored flow_minutes rows of a symbol with from <= minute < to, ascending by minute. */
  readMinutes: (query: FlowMinutesQuery) => Promise<FlowMinuteRecord[]>;
  /**
   * The option prints of a symbol with from <= traded_at < to, ascending by traded_at, then id,
   * at most `limit` rows; only the columns of the hedging pressure line.
   */
  readHedgingPrints: (
    query: FlowHedgingPrintsQuery
  ) => Promise<FlowHedgingPrintRecord[]>;
  /**
   * Big option prints of a symbol with from <= traded_at < to and premium >= minPremiumUsd,
   * ordered by premium desc, traded_at desc, id desc, at most `limit` rows.
   */
  readLargeOptionPrints: (
    query: FlowLargeOptionPrintsQuery
  ) => Promise<FlowOptionPrintRecord[]>;
  /**
   * Per-minute call and put sums of a symbol with from <= traded_at < to, ascending by minute.
   */
  readOptionPrintMinutes: (
    query: FlowOptionPrintMinutesQuery
  ) => Promise<FlowOptionPrintMinuteRecord[]>;
  /**
   * Per-session-date (New York regular options hours 09:30 to 16:15, Mon-Fri) call and put sums
   * of a symbol with from <= traded_at < to; returns the newest `limit` sessions, oldest first.
   */
  readOptionPrintDays: (
    query: FlowOptionPrintDaysQuery
  ) => Promise<FlowOptionPrintDayRecord[]>;
  /**
   * Domain-agnostic per-(strike, slotIndex, right, side) option print sums of a symbol with
   * from <= traded_at < to, ordered by strike desc, slotIndex asc, right asc, side asc.
   */
  readOptionPrintStrikeBuckets: (
    query: FlowOptionPrintStrikeBucketsQuery
  ) => Promise<FlowOptionPrintStrikeBucketRecord[]>;
  /**
   * Newest finite positive underlying_price per time slot of a symbol with from <= traded_at < to,
   * breaking equal-timestamp ties by id desc (at most 81 rows per options session).
   */
  readOptionPrintSlotPrices: (
    query: FlowOptionPrintStrikeBucketsQuery
  ) => Promise<FlowOptionPrintSlotPriceRecord[]>;
  /**
   * The option prints of a symbol with from <= traded_at < to, expiry >= minExpiry and a strike
   * above 0, grouped by strike, right and sentiment, ascending by strike, then right, then
   * sentiment.
   */
  readOptionStrikeTotals: (
    query: FlowOptionStrikeTotalsQuery
  ) => Promise<FlowOptionStrikeTotalRecord[]>;
  /**
   * Contract days whose sweeps reach a premium within an expiration range, newest trade day first,
   * then largest sweep premium (candidates of the whale rules; the open interest rule is not applied).
   */
  readWhaleCandidates: (
    query: FlowWhaleCandidatesQuery
  ) => Promise<FlowWhaleCandidateRecord[]>;
  /** Open interest per contract and New York day, for every pair of the given expiries and strikes. */
  readOptionDayOpenInterest: (
    query: FlowOptionDayOpenInterestQuery
  ) => Promise<FlowOptionDayOpenInterestRecord[]>;
  /** Trade days from `from` (YYYY-MM-DD, inclusive) on that hold stored whale contracts, oldest first. */
  whaleContractDays: (from: string) => Promise<string[]>;
  /** Insert-once by (ticker, trade day, expiry, strike, right); returns how many rows were new. */
  insertWhaleContracts: (
    rows: readonly FlowWhaleContractRecord[]
  ) => Promise<number>;
  /**
   * Waiting whale contracts whose check day is here: contracts that were never tried first, then
   * the longest since the last try, then the newest trade day and the largest sweep premium.
   */
  waitingWhaleContracts: (
    query: FlowWaitingWhalesQuery
  ) => Promise<FlowWhaleContractRecord[]>;
  /** Stores one look at a waiting contract and counts the attempt; a graded row never changes. */
  recordWhaleAttempt: (attempt: FlowWhaleAttemptRecord) => Promise<void>;
  /**
   * Stored whale contracts of a ticker from a trade day (inclusive) on, newest trade day first.
   * Returns an empty array if migration 0134 has not yet been applied (SQLSTATE 42P01).
   */
  readWhaleContracts: (
    query: Readonly<{ ticker: FlowOptionTickerValue; from: string }>
  ) => Promise<FlowWhaleContractRecord[]>;
  /** Full-window aggregates plus up to `limit` newest option prints for a symbol in [from, to]. */
  readOptionTape: (
    query: FlowOptionTapeQuery
  ) => Promise<FlowOptionTapeReadResult>;
  /**
   * Unusual option contracts (unusual = true or volume_over_oi = true) aggregated per
   * (ticker, expiry, strike, right) over the newest stored window, sorted by total premium desc.
   */
  readUnusualOptionActivity: (
    query: FlowUnusualOptionActivityQuery
  ) => Promise<FlowUnusualOptionActivityReadResult>;
  /** Newest priced total net drift row of a ticker with minute <= at, or null. */
  netDriftPriceAtOrBefore: (
    ticker: FlowIndexOptionTickerValue,
    at: Date
  ) => Promise<Readonly<{ minute: Date; price: number }> | null>;
  /** Deletes rows older than each table's cutoff; returns the rows removed. */
  prune: (cutoffs: Readonly<Record<FlowPruneTable, Date>>) => Promise<number>;
  /** Upserts by (ticker, part, minute); a row is rewritten only when a value or the filter profile changed. */
  upsertNetDrift: (rows: readonly FlowNetDriftRecord[]) => Promise<number>;
  /** Net drift rows of the tickers with from <= minute < to, ascending by minute. */
  readNetDrift: (query: FlowNetDriftQuery) => Promise<FlowNetDriftRecord[]>;
  /** Newest stored minute of the total part of a ticker. */
  newestNetDriftMinute: (
    ticker: FlowNetDriftTickerValue
  ) => Promise<Date | null>;
  /** Newest stored option print time for a symbol (paging stops there). */
  newestOptionPrintAt: (
    symbol: FlowOptionPrintSymbolValue
  ) => Promise<Date | null>;
  /** Unfetched option-print ranges of a symbol, newest end first. */
  optionGaps: (
    symbol: FlowOptionPrintSymbolValue
  ) => Promise<FlowOptionGapRecord[]>;
  /** Stores a new gap; a stored gap with the same symbol and start keeps the later end. */
  addOptionGap: (gap: FlowOptionGapRecord) => Promise<void>;
  /** Moves a stored gap's end back to where the next read resumes. */
  moveOptionGapEnd: (
    symbol: FlowOptionPrintSymbolValue,
    startTime: Date,
    endTime: Date
  ) => Promise<void>;
  /** Deletes a gap that was read completely. */
  deleteOptionGap: (
    symbol: FlowOptionPrintSymbolValue,
    startTime: Date
  ) => Promise<void>;
  /** Tape ranges of ES or NQ that the look-back limit cut, oldest start first. */
  tapeGaps: (symbol: "ES" | "NQ") => Promise<FlowTapeGapRecord[]>;
  /** Stores a new tape gap; a stored gap with the same symbol and start keeps the later end. */
  addTapeGap: (gap: FlowTapeGapRecord) => Promise<void>;
  /**
   * Moves a stored tape gap's start forward to the end of the part that was read; a stored gap
   * that already starts there merges with it and keeps the later end. No gap: nothing happens.
   */
  moveTapeGapStart: (
    symbol: "ES" | "NQ",
    startTime: Date,
    nextStart: Date
  ) => Promise<void>;
  /** Deletes a tape gap that was read to its start (or that the ring can no longer hold). */
  deleteTapeGap: (symbol: "ES" | "NQ", startTime: Date) => Promise<void>;
  /** Insert-once by (symbol, from_second); returns 1 when the check is new, else 0. */
  insertTapeAudit: (row: FlowTapeAuditRecord) => Promise<number>;
  /** Tape checks of a symbol with from <= from_second < to, ascending by from_second. */
  readTapeAudits: (
    query: FlowTapeSecondsQuery
  ) => Promise<FlowTapeAuditRecord[]>;
  /** Newest stored minute, book or option print time for a symbol (the snapshot window ends there). */
  newestDataAt: (symbol: FlowSymbolValue) => Promise<Date | null>;
  /**
   * Newest sample of any status and newest ok sample, per source. `sources` limits the read to
   * the sources that the caller uses (two queries per source); the default is every source.
   */
  latestSamples: (
    symbol: FlowOptionPrintSymbolValue,
    sources?: readonly FlowSourceValue[]
  ) => Promise<
    Readonly<{
      latest: FlowSampleRecord[];
      latestOk: FlowSampleRecord[];
    }>
  >;
  /**
   * Newest flow collector samples per (symbol, source) pair, newest first (bounded 1..20 per
   * pair), in symbol then source order. One statement: a lateral read of the primary key for each
   * pair.
   */
  recentSamples: (limitPerSource: number) => Promise<FlowSampleRecord[]>;
  readWindow: (query: FlowWindowQuery) => Promise<FlowWindowRows>;
  /** Stored flow events for a symbol in [from, to], optionally filtered by kind, newest first. */
  readEvents: (query: FlowEventsQuery) => Promise<FlowEventRecord[]>;
  /**
   * Stores one market premium capture in one transaction: upserts the rows by (session date,
   * ticker), the newest capture replacing the values, deletes the session's rows of older captures
   * (all rows share one session date and capture time), and replaces the ledger row of the session.
   * Returns the rows written.
   */
  storeMarketPremium: (
    input: Readonly<{
      rows: readonly FlowMarketPremiumRecord[];
      session: FlowMarketPremiumSessionRecord;
    }>
  ) => Promise<number>;
  /** Ledger rows with from <= session date <= to (YYYY-MM-DD, inclusive), oldest first. */
  marketPremiumLedger: (
    range: Readonly<{ from: string; to: string }>
  ) => Promise<FlowMarketPremiumSessionRecord[]>;
  /**
   * Per ticker sums over the given sessions, in sort order then by ticker, at most limit rows. A
   * ticker filter returns that ticker's row (or none) with its rank in the whole market.
   */
  marketPremiumRanking: (
    query: FlowMarketPremiumRankingQuery
  ) => Promise<FlowMarketPremiumRanking>;
}>;

export const createFlowRepository = (
  database: DatabaseExecutor
): FlowRepository => ({
  ...createFlowOptionMethods(database),
  ...createFlowSnapshotMethods(database),
  ...createFlowTapeAndBookMethods(database),
  ...createFlowWhaleMethods(database),
});
