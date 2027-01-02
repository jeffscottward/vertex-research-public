import { eventIterator, oc } from "@orpc/contract";
import { z } from "zod";

import {
  FLOW_WHALE_OI_SOURCES,
  FLOW_WHALE_RULES_VERSION,
  FLOW_WHALE_STATES,
} from "../flow/flow-whale-rules.ts";

import {
  FlowFailedBreaksInputSchema,
  FlowFailedBreaksSchema,
} from "./flow-failed-breaks.ts";
import { GEX_REGIMES, IV_TERM_REGIMES } from "./options-analytics.ts";

// Unified order-flow + options-flow pipeline (flow.*). The scheduler (flow.collect) samples IBKR
// ticks and depth through vertex-history and QuantData options flow, turns them into per-minute
// features and events, and stores them in Postgres (flow_* tables, migration 0052). flow.snapshot
// reads one symbol's view: underlying order flow, options flow, GEX levels, events, a confluence
// summary and per-source freshness. Research only: nothing here places, changes or cancels orders,
// and a confluence reading is a description of recent flow, never an instruction to trade.
// flow.tapeSpeed reads the per-second counts of the ES or NQ tape as bars with bursts
// (flow-tape-speed.v1): a description of how fast the tape traded, never a trade signal.
// flow.hedgingPressure reads the stored SPY or SPX option prints of the newest options session as
// a running sum of estimated dealer hedge notional (flow-hedging-pressure.v1): an estimate, never
// a trade signal.
// flow.putCallRatio reads the stored SPY or SPX option prints as gross put/call premium and volume
// ratios over the newest options session and over stored sessions (flow-put-call-ratio.v1):
// research context only, never a trade signal.
// flow.tradeBubbles reads the stored ES or NQ 1-minute prices and deep futures trades as
// size-proportional bubbles on the price chart (flow-trade-bubbles.v1): research context only,
// never a trade signal.
// flow.failedBreaks marks NQ sweeps of a session level that closed back inside
// (flow-failed-breaks.v1, contracts/flow-failed-breaks.ts): a price pattern, never a trade signal.
// Doc: docs/vertex-rebuild/flow-pipeline.md.

export const FLOW_SYMBOLS = ["SPY", "ES", "QQQ", "NQ"] as const;
export const FLOW_INDEX_OPTION_TICKERS = ["SPY", "SPX", "QQQ", "NDX"] as const;
export const FLOW_EXTRA_OPTION_TICKERS = ["IWM", "NVDA"] as const;
export const FLOW_OPTION_TICKERS = [
  ...FLOW_INDEX_OPTION_TICKERS,
  ...FLOW_EXTRA_OPTION_TICKERS,
] as const;
export const FLOW_OPTION_PRINT_SYMBOLS = [
  ...FLOW_SYMBOLS,
  ...FLOW_EXTRA_OPTION_TICKERS,
] as const;
export const FLOW_SOURCES = [
  "ticks",
  "depth",
  "options",
  "gex",
  "net_drift",
  "market_premium",
  "whale_oi",
] as const;
/**
 * Market-wide sources with their own ledger and cadence. Their attempts are recorded under SPY, and
 * the market hours and age rules of the SPY sources do not apply to them.
 */
export const FLOW_LEDGER_SOURCES = ["market_premium", "whale_oi"] as const;
/** Maximum age metadata for every QuantVPS flow collector source (single source of truth). */
export type FlowSourceMetadata = Readonly<{
  label: string;
  /** Seconds after which a source's newest data counts as stale while its market is open. */
  maxAgeSeconds: number;
  smartMoney: boolean;
}>;
export const FLOW_SOURCE_METADATA: Readonly<
  Record<(typeof FLOW_SOURCES)[number], FlowSourceMetadata>
> = {
  depth: {
    label: "Order book depth",
    maxAgeSeconds: 180,
    smartMoney: false,
  },
  gex: {
    label: "Options GEX",
    maxAgeSeconds: 1800,
    smartMoney: false,
  },
  market_premium: {
    label: "Large options premium (QuantData)",
    maxAgeSeconds: 1800,
    smartMoney: true,
  },
  net_drift: {
    label: "Options net drift",
    maxAgeSeconds: 300,
    smartMoney: false,
  },
  options: {
    label: "Options prints",
    maxAgeSeconds: 300,
    smartMoney: false,
  },
  ticks: {
    label: "Trade ticks",
    maxAgeSeconds: 600,
    smartMoney: false,
  },
  // A run without work is recorded too, so a sample arrives about every 5 minutes at all hours.
  whale_oi: {
    label: "Whale next-day open interest",
    maxAgeSeconds: 1800,
    smartMoney: false,
  },
};
/**
 * The sources of flow-snapshot.v1 freshness; net_drift freshness is in flow.control only,
 * market_premium (market-wide, recorded under SPY) is in smartMoney.ranking only, and whale_oi
 * (also recorded under SPY) has none: flow.optionWhales shows each contract's own result.
 */
export const FLOW_SNAPSHOT_SOURCES = [
  "ticks",
  "depth",
  "options",
  "gex",
] as const;
/** Net drift parts: all expiries and same-day (0DTE) expiries; longer = total − zero_dte on read. */
export const FLOW_EXPIRY_PARTS = ["total", "zero_dte"] as const;
/** Id of the net drift request filter (out of the money, no complex, floor, tied or cancelled trades). */
export const FLOW_FILTER_PROFILE = "otm-clean.v1";
export const FLOW_SAMPLE_STATUSES = [
  "ok",
  "empty",
  "unavailable",
  "skipped",
] as const;
export const FLOW_EVENT_KINDS = [
  "large_print",
  "off_exchange_print",
  "absorption",
  "stacked_imbalance",
  "exhaustion",
  "iceberg_detected",
  "iceberg_exhausted",
  "option_sweep",
  "option_block",
  "option_golden_sweep",
  "option_print",
] as const;
export const FLOW_DIRECTIONS = ["bullish", "bearish", "neutral"] as const;
export const FLOW_OPTION_SIDES = [
  "above_ask",
  "ask",
  "mid",
  "bid",
  "below_bid",
  "not_classified",
] as const;
// `not_reported`: the feed gave no moneyness for the print (stored as `unknown`, see
// StoredMoneyness in flow-options.ts).
export const FLOW_MONEYNESS = ["itm", "atm", "otm", "not_reported"] as const;
export const FLOW_CONSOLIDATIONS = [
  "sweep",
  "block",
  "split",
  "other",
] as const;
export const FLOW_OPTION_SENTIMENTS = [
  "bullish",
  "bearish",
  "neutral",
] as const;
export const FLOW_VOTES = [
  "bullish",
  "bearish",
  "neutral",
  "no_data",
  "context",
] as const;
export const FLOW_CONFLUENCE_SUMMARIES = [
  "agree_bullish",
  "agree_bearish",
  "disagree",
  "neutral",
  "insufficient",
] as const;
export const FLOW_FRESHNESS_STATES = [
  "fresh",
  "stale",
  "closed",
  "never",
] as const;
export const FLOW_FACTOR_KEYS = [
  "order_flow",
  "book",
  "options_flow",
  "gex",
] as const;
export const FLOW_SNAPSHOT_VERSION = "flow-snapshot.v1" as const;
export const FLOW_SNAPSHOT_MINUTES_DEFAULT = 120;
export const FLOW_SNAPSHOT_MINUTES_MAX = 390;
export const FLOW_SNAPSHOT_MAX_EVENTS = 60;
export const FLOW_SNAPSHOT_MAX_PRINTS = 25;
export const FLOW_EVENTS_VERSION = "flow-events.v1" as const;
export const FLOW_EVENTS_MAX = 200;
export const FLOW_OPTION_PRINTS_VERSION = "flow-option-prints.v1" as const;
export const FLOW_OPTION_PRINTS_DEFAULT_WINDOW_MINUTES = 60;
export const FLOW_OPTION_PRINTS_MAX_WINDOW_MINUTES = 390;
export const FLOW_OPTION_PRINTS_DEFAULT_LIMIT = 50;
export const FLOW_OPTION_PRINTS_MAX_LIMIT = 200;

export type FlowSymbol = (typeof FLOW_SYMBOLS)[number];
export type FlowIndexOptionTicker = (typeof FLOW_INDEX_OPTION_TICKERS)[number];
export type FlowExtraOptionTicker = (typeof FLOW_EXTRA_OPTION_TICKERS)[number];
export type FlowOptionTicker = (typeof FLOW_OPTION_TICKERS)[number];
export type FlowOptionPrintSymbol = (typeof FLOW_OPTION_PRINT_SYMBOLS)[number];
export type FlowSource = (typeof FLOW_SOURCES)[number];
/** A source that follows the session of its symbol. */
export type FlowSessionSource = Exclude<
  FlowSource,
  (typeof FLOW_LEDGER_SOURCES)[number]
>;
export type FlowSnapshotSource = (typeof FLOW_SNAPSHOT_SOURCES)[number];
export type FlowExpiryPart = (typeof FLOW_EXPIRY_PARTS)[number];
export type FlowSampleStatus = (typeof FLOW_SAMPLE_STATUSES)[number];
export type FlowEventKind = (typeof FLOW_EVENT_KINDS)[number];
export type FlowDirection = (typeof FLOW_DIRECTIONS)[number];
export type FlowOptionSide = (typeof FLOW_OPTION_SIDES)[number];
export type FlowMoneyness = (typeof FLOW_MONEYNESS)[number];
export type FlowConsolidation = (typeof FLOW_CONSOLIDATIONS)[number];
export type FlowOptionSentiment = (typeof FLOW_OPTION_SENTIMENTS)[number];
export type FlowVote = (typeof FLOW_VOTES)[number];
export type FlowConfluenceSummary = (typeof FLOW_CONFLUENCE_SUMMARIES)[number];
export type FlowFreshnessState = (typeof FLOW_FRESHNESS_STATES)[number];
export type FlowFactorKey = (typeof FLOW_FACTOR_KEYS)[number];

// Control document (flow.control): who is in control of one index group.
export const FLOW_GROUP_IDS = ["sp500", "nasdaq100"] as const;
export const FLOW_CONTROL_STATES = [
  "buyers",
  "sellers",
  "balanced",
  "mixed",
  "no_data",
] as const;
/** Why a side has no state; the order is the priority (the first that applies wins). */
export const FLOW_NO_DATA_REASONS = [
  "market_closed",
  "source_unavailable",
  "storage_failed",
  "stale",
  "gap",
  "session_start",
  "not_collected",
] as const;
/** Start of a sample message whose source answered but whose rows could not be stored. */
export const FLOW_STORAGE_FAILURE_PREFIX = "storage: write failed";
export const FLOW_PARTS_STATUSES = ["complete", "partial", "no_data"] as const;
/**
 * agree: both sides show the same control side. diverge: opposite control sides. one_sided: one side
 * is in control and the other is balanced. not_comparable: a side has no data or the options side is mixed.
 */
export const FLOW_AGREEMENT_STATES = [
  "not_comparable",
  "agree",
  "diverge",
  "one_sided",
  "both_balanced",
] as const;
/** The entry check of the futures fold that failed first (packages/api/src/flow-control-rules.ts). */
export const FLOW_FUTURES_HOLDS = [
  "few_trades",
  "delta_against",
  "price_against",
] as const;
export const FLOW_CROSS_CHECK_RESULTS = [
  "same_direction",
  "opposite_direction",
  "not_comparable",
  "not_collected",
] as const;
export const FLOW_STUDY_STATUSES = [
  "edge",
  "no-edge",
  "needs-more-data",
  "not_tested",
] as const;
export const FLOW_CAPTURE_MODES = ["sampled", "streamed"] as const;
export const FLOW_SIGNING_METHODS = ["quote", "tick"] as const;
export const FLOW_TRADE_SIDES = ["buy", "sell"] as const;
export const FLOW_TICKER_ROLES = ["primary", "check"] as const;
export const FLOW_SESSION_EVENTS = ["fomc"] as const;
export const FLOW_CONTROL_VERSION = "flow-control.v1" as const;
export const FLOW_CONTROL_MAX_POINTS = 420;
export const FLOW_CONTROL_MAX_TRADES = 60;
export const FLOW_CONTROL_MAX_MINUTES = 420;
export const FLOW_CONTROL_MAX_ABSORPTIONS = 20;
export const FLOW_CONTROL_MAX_FRESHNESS = 12;
export const FLOW_CONTROL_MAX_NOTES = 12;
export type FlowGroupId = (typeof FLOW_GROUP_IDS)[number];
export type FlowControlState = (typeof FLOW_CONTROL_STATES)[number];
export type FlowNoDataReason = (typeof FLOW_NO_DATA_REASONS)[number];
export type FlowPartsStatus = (typeof FLOW_PARTS_STATUSES)[number];
export type FlowAgreementState = (typeof FLOW_AGREEMENT_STATES)[number];
export type FlowCrossCheckResult = (typeof FLOW_CROSS_CHECK_RESULTS)[number];
export type FlowStudyStatus = (typeof FLOW_STUDY_STATUSES)[number];

// Tape speed document (flow.tapeSpeed): trades and contracts per second of one streamed future.
/** The symbols with a streamed tape (FLOW_INSTRUMENTS ticks "stream"). */
export const FLOW_TAPE_SYMBOLS = ["ES", "NQ"] as const;
/**
 * counted: the minute has per-second counts and the bar has a covered second. not_recorded: the
 * minute was collected (it has a minute row) and has no per-second counts. no_data: every other
 * bar. The order is the priority.
 */
export const FLOW_TAPE_SPEED_BAR_STATES = [
  "counted",
  "not_recorded",
  "no_data",
] as const;
export const FLOW_TAPE_SPEED_VERSION = "flow-tape-speed.v1" as const;
/** The 390-minute window has 391 minutes on its axis and one bar per minute. */
export const FLOW_TAPE_SPEED_MAX_BARS = 391;
export const FLOW_TAPE_SPEED_MAX_BURSTS = 50;
export type FlowTapeSymbol = (typeof FLOW_TAPE_SYMBOLS)[number];
export type FlowTapeSpeedBarState = (typeof FLOW_TAPE_SPEED_BAR_STATES)[number];

// Hedging pressure document (flow.hedgingPressure): running dealer hedge notional of one session.
/** The symbols with stored option prints (FLOW_INSTRUMENTS sources include "options"). */
export const FLOW_HEDGING_SYMBOLS = ["SPY", "ES"] as const;
export const FLOW_HEDGING_PRESSURE_VERSION =
  "flow-hedging-pressure.v1" as const;
/** One point per minute of the options session, 09:30 to 16:15 New York: 405 minutes. */
export const FLOW_HEDGING_MAX_POINTS = 405;
export type FlowHedgingSymbol = (typeof FLOW_HEDGING_SYMBOLS)[number];

// Put/call ratio document (flow.putCallRatio): gross put/call premium and volume ratios of stored
// option prints over the newest options session (running) and over stored sessions (daily).
/** The symbols with stored option prints (FLOW_INSTRUMENTS sources include "options"). */
export const FLOW_PUT_CALL_RATIO_SYMBOLS = ["SPY", "ES"] as const;
export const FLOW_PUT_CALL_RATIO_VERSION = "flow-put-call-ratio.v1" as const;
/** One point per minute of the options session, 09:30 to 16:15 New York: 405 minutes. */
export const FLOW_PUT_CALL_RATIO_MAX_POINTS = 405;
/** Daily sessions returned (14-day option print retention holds at most ~10-14 sessions). */
export const FLOW_PUT_CALL_RATIO_MAX_DAYS = 20;
export type FlowPutCallRatioSymbol =
  (typeof FLOW_PUT_CALL_RATIO_SYMBOLS)[number];

// Strike × time options flow heatmap (flow.strikeHeatmap): directional signed net premium of
// stored option prints across strikes and intraday time buckets of the newest options session.
/** The symbols with stored option prints (FLOW_INSTRUMENTS sources include "options"). */
export const FLOW_STRIKE_HEATMAP_SYMBOLS = ["SPY", "ES"] as const;
export const FLOW_STRIKE_HEATMAP_VERSION = "flow-strike-heatmap.v1" as const;
/** Supported time bucket widths in minutes (all divide 09:30 New York open cleanly). */
export const FLOW_STRIKE_HEATMAP_BUCKETS = [5, 15, 30] as const;
/** 09:30 to 16:15 New York (405 minutes) at 5-minute granularity = 81 slots. */
export const FLOW_STRIKE_HEATMAP_MAX_SLOTS = 81;
/** Maximum displayed strikes per session (top strikes by gross premium). */
export const FLOW_STRIKE_HEATMAP_MAX_STRIKES = 20;
/** Maximum sparse cells returned (20 strikes × 81 slots). */
export const FLOW_STRIKE_HEATMAP_MAX_CELLS =
  FLOW_STRIKE_HEATMAP_MAX_STRIKES * FLOW_STRIKE_HEATMAP_MAX_SLOTS;
export type FlowStrikeHeatmapSymbol =
  (typeof FLOW_STRIKE_HEATMAP_SYMBOLS)[number];
export type FlowStrikeHeatmapBucketMinutes =
  (typeof FLOW_STRIKE_HEATMAP_BUCKETS)[number];

// Option print bubbles on the intraday price chart (flow.optionBubbles): large stored option
// prints overlaid on the newest options session's underlying price trajectory, sized by premium,
// colored by right (call/put), and styled by aggressor side.
/** The symbols with stored option prints (FLOW_INSTRUMENTS sources include "options"). */
export const FLOW_OPTION_BUBBLES_SYMBOLS = ["SPY", "ES"] as const;
export const FLOW_OPTION_BUBBLES_VERSION = "flow-option-bubbles.v1" as const;
/** Supported minimum print premium thresholds in US dollars. */
export const FLOW_OPTION_BUBBLES_MIN_PREMIUMS = [
  100_000, 250_000, 500_000, 1_000_000,
] as const;
/** Maximum large option prints returned per session (largest prints by premium). */
export const FLOW_OPTION_BUBBLES_MAX_BUBBLES = 120;
/** One price point per minute of the options session, 09:30 to 16:15 New York: 405 minutes. */
export const FLOW_OPTION_BUBBLES_MAX_POINTS = 405;
/** Maximum clipped open collector gap bands returned per session. */
export const FLOW_OPTION_BUBBLES_MAX_GAPS = 50;
export type FlowOptionBubblesSymbol =
  (typeof FLOW_OPTION_BUBBLES_SYMBOLS)[number];
export type FlowOptionBubblesMinPremiumUsd =
  (typeof FLOW_OPTION_BUBBLES_MIN_PREMIUMS)[number];

// Off-exchange (dark pool) print levels (flow.offExchangeLevels): SPY sampled IBKR FINRA TRF
// prints (>= 10,000 shares) clustered into horizontal price levels on the price chart, paired
// with FINRA weekly OTC (ATS and non-ATS) context. Research input only.
export const FLOW_OFF_EXCHANGE_SYMBOLS = ["SPY"] as const;
export const FLOW_OFF_EXCHANGE_RANGES = ["1d", "5d", "14d"] as const;
export const FLOW_OFF_EXCHANGE_BUCKETS = [1, 5, 15] as const;
export const FLOW_OFF_EXCHANGE_LEVELS_VERSION =
  "flow-off-exchange-levels.v1" as const;
export const FLOW_OFF_EXCHANGE_RULES_VERSION =
  "flow-off-exchange-levels-rules.v1" as const;
export const FLOW_OFF_EXCHANGE_MAX_BARS = 420;
export const FLOW_OFF_EXCHANGE_MAX_PRINTS = 500;
export const FLOW_OFF_EXCHANGE_MAX_LEVELS = 10;
export const FLOW_OFF_EXCHANGE_MAX_SESSIONS = 14;
export const FLOW_OFF_EXCHANGE_MAX_FINRA_WEEKS = 8;
export type FlowOffExchangeSymbol = (typeof FLOW_OFF_EXCHANGE_SYMBOLS)[number];
export type FlowOffExchangeRange = (typeof FLOW_OFF_EXCHANGE_RANGES)[number];
export type FlowOffExchangeBucketMinutes =
  (typeof FLOW_OFF_EXCHANGE_BUCKETS)[number];

const finite = z.number().finite();
const count = z.number().int().nonnegative();
const nonNegative = finite.nonnegative();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const timestamp = z.string().max(40);
const text = (max: number) => z.string().max(max);

/** The rules of the options-side fold (packages/api/src/flow-control-rules.ts). */
export const FlowControlRulesSchema = z
  .object({
    version: text(40),
    windowMinutes: z.number().int().min(1).max(390),
    enterRatio: z.number().min(0).max(1),
    exitRatio: z.number().min(0).max(1),
    minMinutes: z.number().int().min(1).max(60),
    minBuckets: z.number().int().min(1).max(390),
  })
  .strict();
export type FlowControlRules = z.infer<typeof FlowControlRulesSchema>;

/** The rules of the futures-side fold: the options numbers plus the tape and entry-check numbers. */
export const FlowFuturesRulesSchema = FlowControlRulesSchema.extend({
  version: z.literal("flow-futures-rules.v1"),
  maxMissingMinutes: z.number().int().min(0).max(30),
  minCoveredSeconds: z.number().int().min(1).max(60),
  minTrades: z.number().int().min(1).max(1000),
}).strict();
export type FlowFuturesRules = z.infer<typeof FlowFuturesRulesSchema>;

export const FlowCollectInputSchema = z
  .object({
    /** Fetch and compute, but store nothing. */
    dryRun: z.boolean().default(false),
    /**
     * Operator backfill: ignore market sessions and due times (IBKR budget checks still apply), and
     * read options flow from the last 72 h, so a closed market shows its last session.
     */
    seed: z.boolean().default(false),
    /** Limit the run to these symbols (default: all). */
    symbols: z
      .array(z.enum(FLOW_OPTION_PRINT_SYMBOLS))
      .min(1)
      .max(FLOW_OPTION_PRINT_SYMBOLS.length)
      .optional(),
  })
  .strict();

export const FlowCollectRunSchema = z
  .object({
    symbol: z.enum(FLOW_OPTION_PRINT_SYMBOLS),
    source: z.enum(FLOW_SOURCES),
    status: z.enum(FLOW_SAMPLE_STATUSES),
    /** Rows written (minutes, book snapshots, option prints or GEX snapshots). */
    items: count,
    /** Derived events written. */
    events: count,
    message: text(300).nullable(),
  })
  .strict();

/** The budget line of one collect run (scripts/flow/tick.ts prints it). */
export const FlowCollectBudgetSchema = z
  .object({
    /** Free QuantData starts beyond the caller reserve at the end of the run; null without QuantData. */
    quantDataFree: count.nullable(),
    quantDataReserve: count,
    /** IBKR history requests in the last 120 s; null when the run did not read the window. */
    ibkrRecent: count.nullable(),
    ibkrLimit: count,
    runSeconds: count,
  })
  .strict();

export const FlowCollectOutputSchema = z
  .object({
    at: timestamp,
    /** true: another collect run was still active in this server, so this one did nothing. */
    busy: z.boolean(),
    dryRun: z.boolean(),
    runs: z.array(FlowCollectRunSchema),
    budget: FlowCollectBudgetSchema,
    /** Rows removed by the retention rule (per-table retention). */
    pruned: count,
  })
  .strict();

const snapshotMinutes = z.coerce
  .number()
  .int()
  .min(15)
  .max(FLOW_SNAPSHOT_MINUTES_MAX)
  .default(FLOW_SNAPSHOT_MINUTES_DEFAULT);

export const FlowSnapshotInputSchema = z
  .object({
    symbol: z.enum(FLOW_SYMBOLS),
    minutes: snapshotMinutes,
  })
  .strict();

export const FlowFreshnessSchema = z
  .object({
    source: z.enum(FLOW_SNAPSHOT_SOURCES),
    state: z.enum(FLOW_FRESHNESS_STATES),
    /** Last sample that stored data (status ok). */
    lastOkAt: timestamp.nullable(),
    ageSeconds: count.nullable(),
    /** Last sample of any status, with its message. */
    lastStatus: z.enum(FLOW_SAMPLE_STATUSES).nullable(),
    message: text(300).nullable(),
    sessionOpen: z.boolean(),
  })
  .strict();

export const FlowMinuteSchema = z
  .object({
    minute: timestamp,
    trades: count,
    volume: nonNegative,
    buyVolume: nonNegative,
    sellVolume: nonNegative,
    delta: finite,
    /** Cumulative delta over the stored minutes of the window. */
    cvd: finite,
    vwap: finite.nullable(),
    close: finite.nullable(),
    /** Seconds of this minute inside a sampled tick window (0..60). */
    coveredSeconds: count,
    bookPressure: finite.nullable(),
    optionTrades: count,
    callPremium: nonNegative,
    putPremium: nonNegative,
    bullishPremium: nonNegative,
    bearishPremium: nonNegative,
  })
  .strict();

export const FlowBookSchema = z
  .object({
    at: timestamp,
    bestBid: finite.nullable(),
    bestAsk: finite.nullable(),
    bidSize: nonNegative,
    askSize: nonNegative,
    /** (bid size − ask size) ÷ (bid size + ask size), −1..1. */
    pressure: finite.nullable(),
    levels: count,
  })
  .strict();

export const FlowOrderFlowSummarySchema = z
  .object({
    volume: nonNegative,
    delta: finite,
    /** delta ÷ volume, −1..1; null without volume. */
    deltaRatio: finite.nullable(),
    coveredSeconds: count,
    windowSeconds: count,
    largePrints: count,
    /** Off-exchange (FINRA TRF) share of volume; null for futures or without volume. */
    offExchangeShare: finite.nullable(),
    lastPrice: finite.nullable(),
    vwap: finite.nullable(),
    book: FlowBookSchema.nullable(),
  })
  .strict();

export const FlowOptionPrintViewSchema = z
  .object({
    at: timestamp,
    contract: text(40),
    right: z.enum(["call", "put"]),
    strike: finite,
    expiry: isoDate,
    size: count,
    price: finite.nullable(),
    premium: nonNegative,
    side: z.enum(FLOW_OPTION_SIDES),
    sentiment: z.enum(FLOW_OPTION_SENTIMENTS),
    consolidation: z.enum(FLOW_CONSOLIDATIONS),
    moneyness: z.enum(FLOW_MONEYNESS),
    unusual: z.boolean(),
    goldenSweep: z.boolean(),
    /** Null: not reported (the print reports open interest 0, so Quant Data's flag is not usable). */
    volumeOverOi: z.boolean().nullable(),
    /** Null: not reported (the print reports open interest 0, so Quant Data's flag is not usable). */
    opening: z.boolean().nullable(),
  })
  .strict();

export const FlowOptionsSummarySchema = z
  .object({
    ticker: z.enum(FLOW_OPTION_TICKERS),
    trades: count,
    callPremium: nonNegative,
    putPremium: nonNegative,
    putCallPremiumRatio: finite.nullable(),
    bullishPremium: nonNegative,
    bearishPremium: nonNegative,
    /** Premium filled at or above the ask (buyer-initiated) and at or below the bid. */
    askSidePremium: nonNegative,
    bidSidePremium: nonNegative,
    sweeps: count,
    sweepPremium: nonNegative,
    blocks: count,
    blockPremium: nonNegative,
    unusual: count,
    /** Prints with Vol > OI; prints whose flag is not reported never count. */
    volumeOverOi: count,
    /** Prints whose Opening and Vol > OI flags are not reported (the print reports open interest 0). */
    oiFlagsNotReported: count,
    otmPremiumShare: finite.nullable(),
    zeroDtePremiumShare: finite.nullable(),
    /** Opening premium ÷ premium of prints that report the Opening flag; null without any. */
    openingPremiumShare: finite.nullable(),
    topPrints: z.array(FlowOptionPrintViewSchema).max(FLOW_SNAPSHOT_MAX_PRINTS),
  })
  .strict();

const levels = z
  .object({
    flip: finite.nullable(),
    callWall: finite.nullable(),
    putWall: finite.nullable(),
    maxPain: finite.nullable(),
    kingNode: finite.nullable(),
  })
  .strict();

export const FlowGexSchema = z
  .object({
    at: timestamp,
    ticker: z.enum(FLOW_INDEX_OPTION_TICKERS),
    /** Options underlying price at the snapshot. */
    spot: finite.nullable(),
    /** Symbol price − options underlying price (ES − SPX); 0 for SPY; null when unknown. */
    basis: finite.nullable(),
    regime: z.enum(GEX_REGIMES),
    totalGex: finite.nullable(),
    netDex: finite.nullable(),
    zeroDteShare: finite.nullable(),
    ivRegime: z.enum(IV_TERM_REGIMES),
    /** Levels in options-underlying price (SPX for ES). */
    levels,
    /** The same levels in the symbol's own price (shifted by basis); null without basis. */
    symbolLevels: levels.nullable(),
  })
  .strict();

export const FlowSnapshotEventSchema = z
  .object({
    at: timestamp,
    kind: z.enum(FLOW_EVENT_KINDS),
    direction: z.enum(FLOW_DIRECTIONS),
    price: finite.nullable(),
    size: nonNegative.nullable(),
    premium: nonNegative.nullable(),
    detail: text(200),
  })
  .strict();

export const FlowFactorSchema = z
  .object({
    key: z.enum(FLOW_FACTOR_KEYS),
    label: text(40),
    vote: z.enum(FLOW_VOTES),
    value: text(80),
    detail: text(300),
  })
  .strict();

export const FlowConfluenceSchema = z
  .object({
    summary: z.enum(FLOW_CONFLUENCE_SUMMARIES),
    label: text(80),
    /** Directional factors only (order flow, book, options flow); GEX is context. */
    bullish: count,
    bearish: count,
    known: count,
    factors: z.array(FlowFactorSchema),
  })
  .strict();

export const FlowSnapshotSchema = z
  .object({
    schemaVersion: z.literal(FLOW_SNAPSHOT_VERSION),
    symbol: z.enum(FLOW_SYMBOLS),
    generatedAt: timestamp,
    /** The window ends at the newest stored data (not now), so a closed market shows its last session. */
    windowStart: timestamp,
    windowEnd: timestamp,
    freshness: z.array(FlowFreshnessSchema),
    minutes: z.array(FlowMinuteSchema),
    orderFlow: FlowOrderFlowSummarySchema,
    optionsFlow: FlowOptionsSummarySchema,
    gex: FlowGexSchema.nullable(),
    events: z.array(FlowSnapshotEventSchema).max(FLOW_SNAPSHOT_MAX_EVENTS),
    confluence: FlowConfluenceSchema,
    notes: z.array(text(300)),
  })
  .strict();

export const FLOW_API_ERRORS = {
  BAD_REQUEST: { message: "Invalid request", status: 400 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  STORAGE_ERROR: { message: "Flow storage request failed; retry", status: 503 },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

export const FlowControlInputSchema = z
  .object({ group: z.enum(FLOW_GROUP_IDS) })
  .strict();

export const FlowControlSideSchema = z
  .object({
    instrument: text(12),
    state: z.enum(FLOW_CONTROL_STATES),
    noDataReason: z.enum(FLOW_NO_DATA_REASONS).nullable(),
    direction: z.enum(FLOW_DIRECTIONS),
    label: text(120),
    detail: text(300),
    since: timestamp.nullable(),
    asOf: timestamp.nullable(),
    ratio: z.number().min(-1).max(1).nullable(),
    enterRatio: z.number().min(0).max(1),
    windowStart: timestamp.nullable(),
    windowEnd: timestamp.nullable(),
    inputs: z
      .object({
        numerator: z.number().nullable(),
        denominator: z.number().nullable(),
        rows: count,
      })
      .strict(),
  })
  .strict();

export const FlowControlOptionsSideSchema = FlowControlSideSchema.extend({
  primaryTicker: z.enum(FLOW_INDEX_OPTION_TICKERS),
  checkTicker: z.enum(FLOW_INDEX_OPTION_TICKERS),
  checkState: z.enum(FLOW_CONTROL_STATES),
}).strict();

/** The futures side: `ratio` is the deep-trade ratio before the entry checks. */
export const FlowControlFuturesSideSchema = FlowControlSideSchema.extend({
  hold: z.enum(FLOW_FUTURES_HOLDS).nullable(),
  trades: count,
}).strict();

export const FlowAgreementSchema = z
  .object({
    state: z.enum(FLOW_AGREEMENT_STATES),
    direction: z.enum(FLOW_DIRECTIONS),
    label: text(120),
    detail: text(300),
    since: timestamp.nullable(),
  })
  .strict();

export const FlowNetDriftTotalsSchema = z
  .object({
    netCallPremiumUsd: z.number(),
    netPutPremiumUsd: z.number(),
    callMinusPutUsd: z.number(),
    netCallVolume: z.number(),
    netPutVolume: z.number(),
  })
  .strict();

/** Cumulative since 09:30 New York. */
export const FlowNetDriftLineSchema = z
  .object({ netCallPremiumUsd: z.number(), netPutPremiumUsd: z.number() })
  .strict();

export const FlowNetDriftPointSchema = z
  .object({
    minute: timestamp,
    total: FlowNetDriftLineSchema,
    zeroDte: FlowNetDriftLineSchema.nullable(),
    longer: FlowNetDriftLineSchema.nullable(),
    underlyingPrice: z.number().nullable(),
  })
  .strict();

export const FlowNetDriftSeriesSchema = z
  .object({
    ticker: z.enum(FLOW_INDEX_OPTION_TICKERS),
    role: z.enum(FLOW_TICKER_ROLES),
    asOf: timestamp.nullable(),
    filterProfile: text(40),
    totals: z
      .object({
        cumulativeFrom: timestamp,
        total: FlowNetDriftTotalsSchema.nullable(),
        zeroDte: FlowNetDriftTotalsSchema.nullable(),
        longer: FlowNetDriftTotalsSchema.nullable(),
      })
      .strict(),
    partsStatus: z.enum(FLOW_PARTS_STATUSES),
    partsDetail: text(300).nullable(),
    slopeUsdPerMinute: z.number().nullable(),
    slopeWindowMinutes: z.number().int().min(1).max(390),
    points: z.array(FlowNetDriftPointSchema).max(FLOW_CONTROL_MAX_POINTS),
  })
  .strict();

export const FlowDeepTradesSchema = z
  .object({
    symbol: z.enum(FLOW_SYMBOLS),
    limitSize: z.number().nullable(),
    signing: z.enum(FLOW_SIGNING_METHODS).nullable(),
    capture: z.enum(FLOW_CAPTURE_MODES),
    coverage: z
      .object({
        seenSeconds: count,
        windowSeconds: count,
        share: z.number().min(0).max(1).nullable(),
      })
      .strict(),
    // The checks of the streamed tape against IBKR history in the session (flow_tape_audits,
    // 09:30 to 16:00 New York): checks, compared seconds and matching seconds. A check samples
    // the tape; coverage itself is not checked. Null for a sampled capture, without a stored
    // check, or when the checks could not be read.
    audit: z
      .object({
        checks: count,
        comparedSeconds: count,
        matchedSeconds: count,
      })
      .strict()
      .nullable(),
    sums: z
      .object({
        buyVolume: z.number(),
        sellVolume: z.number(),
        netVolume: z.number(),
        cumulativeFrom: timestamp.nullable(),
      })
      .strict(),
    trades: z
      .array(
        z
          .object({
            at: timestamp,
            side: z.enum(FLOW_TRADE_SIDES),
            size: z.number(),
            price: z.number(),
            signing: z.enum(FLOW_SIGNING_METHODS),
          })
          .strict()
      )
      .max(FLOW_CONTROL_MAX_TRADES),
    totalTrades: count,
    minutes: z
      .array(
        z
          .object({
            minute: timestamp,
            buyVolume: z.number(),
            sellVolume: z.number(),
            coveredSeconds: z.number().int().min(0).max(60),
          })
          .strict()
      )
      .max(FLOW_CONTROL_MAX_MINUTES),
    absorptions: z
      .array(
        z
          .object({
            at: timestamp,
            direction: z.enum(FLOW_DIRECTIONS),
            price: z.number().nullable(),
            detail: text(200),
          })
          .strict()
      )
      .max(FLOW_CONTROL_MAX_ABSORPTIONS),
  })
  .strict();

export const FlowCrossCheckSchema = z
  .object({
    ticker: z.enum(FLOW_INDEX_OPTION_TICKERS),
    result: z.enum(FLOW_CROSS_CHECK_RESULTS),
    storedPrints: count,
    unreadRanges: count,
    oldestUnreadAt: timestamp.nullable(),
    detail: text(300),
  })
  .strict();

export const FlowControlStudySchema = z
  .object({
    status: z.enum(FLOW_STUDY_STATUSES),
    strategyId: text(80),
    testedOn: text(10).nullable(),
    rulesVersion: text(400).nullable(),
    detail: text(300),
    agreementDetail: text(120),
  })
  .strict();

export const FlowControlFreshnessSchema = z
  .object({
    source: z.enum(FLOW_SOURCES),
    instrument: text(12),
    state: z.enum(FLOW_FRESHNESS_STATES),
    lastOkAt: timestamp.nullable(),
    ageSeconds: count.nullable(),
    message: text(300).nullable(),
  })
  .strict();

export const FlowSessionLevelsSchema = z
  .object({
    ticker: z.enum(FLOW_INDEX_OPTION_TICKERS),
    sessionOpen: z.number().nullable(),
    sessionHigh: z.number().nullable(),
    sessionLow: z.number().nullable(),
    previousClose: z.number().nullable(),
    source: z.literal("one_minute_closes"),
  })
  .strict();

export const FlowControlSchema = z
  .object({
    schemaVersion: z.literal(FLOW_CONTROL_VERSION),
    group: z.enum(FLOW_GROUP_IDS),
    generatedAt: timestamp,
    session: z
      .object({
        date: text(10),
        open: z.boolean(),
        optionsOpen: z.boolean(),
        futuresOpen: z.boolean(),
        event: z.enum(FLOW_SESSION_EVENTS).nullable(),
      })
      .strict(),
    levels: FlowSessionLevelsSchema.nullable(),
    rules: FlowControlRulesSchema,
    futuresRules: FlowFuturesRulesSchema,
    futures: FlowControlFuturesSideSchema,
    options: FlowControlOptionsSideSchema,
    agreement: FlowAgreementSchema,
    netDrift: z.array(FlowNetDriftSeriesSchema).max(2),
    deepTrades: FlowDeepTradesSchema,
    crossCheck: FlowCrossCheckSchema,
    study: FlowControlStudySchema,
    freshness: z
      .array(FlowControlFreshnessSchema)
      .max(FLOW_CONTROL_MAX_FRESHNESS),
    notes: z.array(text(300)).max(FLOW_CONTROL_MAX_NOTES),
  })
  .strict();

export const FlowTapeSpeedInputSchema = z
  .object({
    symbol: z.enum(FLOW_TAPE_SYMBOLS),
    minutes: snapshotMinutes,
  })
  .strict();

/** The rule that marks a burst second (packages/api/src/flow-tape-speed-rules.ts). */
export const FlowTapeSpeedRulesSchema = z
  .object({
    version: text(40),
    /** The baseline of a second: the mean trades per second of this many seconds before it. */
    baselineSeconds: count,
    /** Fewer covered seconds in the baseline: the second is not evaluated. */
    minBaselineCoveredSeconds: count,
    /** A burst second has at least this multiple of its baseline... */
    multiple: finite.positive(),
    /** ...and at least this many trades. */
    floorTrades: count,
  })
  .strict();

export const FlowTapeSpeedBarSchema = z
  .object({
    start: timestamp,
    state: z.enum(FLOW_TAPE_SPEED_BAR_STATES),
    /** Covered seconds of the bar (0..bucketSeconds). The counts below are of these seconds. */
    coveredSeconds: count,
    trades: count,
    contracts: count,
    /** The most trades, and the most contracts, of one covered second of the bar. */
    peakTrades: count,
    peakContracts: count,
    burstSeconds: count,
  })
  .strict();

/** A run of consecutive burst seconds. */
export const FlowTapeSpeedBurstSchema = z
  .object({
    /** The first second of the burst. */
    start: timestamp,
    seconds: count,
    /** The most trades of one second of the burst. */
    peakTrades: count,
    contracts: count,
    /** Mean trades per second before the first second of the burst. */
    baseline: nonNegative,
    /** peakTrades ÷ baseline; null for a baseline of 0. */
    multiple: finite.nullable(),
  })
  .strict();

export const FlowTapeSpeedTotalsSchema = z
  .object({
    /** Covered seconds on the axis, and those of them that the rule could evaluate. */
    coveredSeconds: count,
    evaluatedSeconds: count,
    /** Bursts with a second on the axis; `bursts` of the document lists the newest of them. */
    bursts: count,
  })
  .strict();

export const FlowTapeSpeedSchema = z
  .object({
    schemaVersion: z.literal(FLOW_TAPE_SPEED_VERSION),
    symbol: z.enum(FLOW_TAPE_SYMBOLS),
    /** Local symbol of the contract of the newest per-second row of the axis; null without one. */
    contract: text(20).nullable(),
    /** Start of the first bar; bar i starts i × bucketSeconds later. */
    axisStart: timestamp,
    bucketSeconds: count,
    /** End of the newest minute of the axis that has per-second counts; null without one. */
    storedUntil: timestamp.nullable(),
    rules: FlowTapeSpeedRulesSchema,
    /** The freshness of the tape (the ticks source of the symbol). */
    tape: FlowFreshnessSchema,
    totals: FlowTapeSpeedTotalsSchema,
    bars: z.array(FlowTapeSpeedBarSchema).max(FLOW_TAPE_SPEED_MAX_BARS),
    /** Oldest first. */
    bursts: z.array(FlowTapeSpeedBurstSchema).max(FLOW_TAPE_SPEED_MAX_BURSTS),
  })
  .strict();

export const FlowHedgingPressureInputSchema = z
  .object({
    symbol: z.enum(FLOW_HEDGING_SYMBOLS),
  })
  .strict();

/** The assumptions of the delta of each print (packages/api/src/flow-hedging-pressure-rules.ts). */
export const FlowHedgingPressureRulesSchema = z
  .object({
    version: z.literal("hedging-pressure.v1"),
    /** Risk-free rate of the Black-Scholes delta (a fraction per year). */
    rate: nonNegative,
    /** Dividend yield of the Black-Scholes delta (a fraction per year). */
    dividendYield: nonNegative,
    /** Volatility (a fraction) used when the stored IV is below 1%. */
    volFallback: finite.positive(),
  })
  .strict();

/** One minute and its own hedge notional. */
export const FlowHedgingMinuteSchema = z
  .object({
    minute: timestamp,
    minuteNet: finite,
  })
  .strict();

/** One minute with at least one counted print; the sums are running sums at its end (US dollars). */
export const FlowHedgingPointSchema = z
  .object({
    minute: timestamp,
    net: finite,
    calls: finite,
    puts: finite,
    minuteNet: finite,
    /** Counted prints of the minute. */
    prints: count,
    /** Underlying price of the newest priced print up to this minute; null before the first. */
    price: finite.nullable(),
  })
  .strict();

export const FlowHedgingTotalsSchema = z
  .object({
    /** Prints read in the session, signed prints, and the prints that are not counted. */
    prints: count,
    signed: count,
    notSigned: count,
    notPriced: count,
    /** Counted prints whose IV was below 1% and used the fallback volatility. */
    ivAdjusted: count,
    net: finite,
    calls: finite,
    puts: finite,
    /** Sum of the absolute hedge notional of the counted prints. */
    gross: nonNegative,
    largestRise: FlowHedgingMinuteSchema.nullable(),
    largestFall: FlowHedgingMinuteSchema.nullable(),
  })
  .strict();

/** Open gaps of the collector inside the session, clipped to the session. */
export const FlowHedgingUnreadSchema = z
  .object({
    from: timestamp,
    to: timestamp,
    ranges: count,
  })
  .strict();

export const FlowHedgingPressureSchema = z
  .object({
    schemaVersion: z.literal(FLOW_HEDGING_PRESSURE_VERSION),
    symbol: z.enum(FLOW_HEDGING_SYMBOLS),
    ticker: z.enum(FLOW_INDEX_OPTION_TICKERS),
    /** New York date of the options session; null when no print is stored. */
    session: isoDate.nullable(),
    rules: FlowHedgingPressureRulesSchema,
    /** The freshness of the options source of the symbol. */
    options: FlowFreshnessSchema,
    /** Trade time of the newest counted print; null without one. */
    storedUntil: timestamp.nullable(),
    /** The read cap dropped the newest prints of the session. */
    truncated: z.boolean(),
    unread: FlowHedgingUnreadSchema.nullable(),
    totals: FlowHedgingTotalsSchema,
    /** Oldest first. */
    points: z.array(FlowHedgingPointSchema).max(FLOW_HEDGING_MAX_POINTS),
  })
  .strict();

export const FlowPutCallRatioInputSchema = z
  .object({
    symbol: z.enum(FLOW_PUT_CALL_RATIO_SYMBOLS),
  })
  .strict();

/** The rules of the put/call ratio lines (packages/api/src/flow-put-call-ratio-rules.ts). */
export const FlowPutCallRatioRulesSchema = z
  .object({
    version: z.literal("put-call-ratio.v1"),
    /** Minimum print premium stored by the collector (US dollars). */
    minPremiumUsd: finite.positive(),
    /** Retention window of flow_option_prints (calendar days). */
    retentionDays: z.number().int().min(1),
    /** Equal put and call reference line. */
    parity: z.literal(1),
  })
  .strict();

/** One minute and its running put/call ratio extreme. */
export const FlowPutCallRatioMinuteSchema = z
  .object({
    minute: timestamp,
    ratio: nonNegative,
  })
  .strict();

/** One minute of the newest session with at least one print; sums and ratios are running. */
export const FlowPutCallRatioPointSchema = z
  .object({
    minute: timestamp,
    /** Running putPremium / callPremium; null when callPremium is 0. */
    premiumRatio: nonNegative.nullable(),
    /** Running putVolume / callVolume; null when callVolume is 0. */
    volumeRatio: nonNegative.nullable(),
    callPremium: nonNegative,
    putPremium: nonNegative,
    callVolume: count,
    putVolume: count,
    /** Stored prints in this minute. */
    prints: count,
    /** Underlying price of the newest priced print up to this minute; null before the first. */
    price: finite.nullable(),
  })
  .strict();

/**
 * One stored options session (09:30 to 16:15 New York, 13:15 on an NYSE early close) in the
 * multi-day series.
 */
export const FlowPutCallRatioDaySchema = z
  .object({
    session: isoDate,
    prints: count,
    callPrints: count,
    putPrints: count,
    callPremium: nonNegative,
    putPremium: nonNegative,
    callVolume: count,
    putVolume: count,
    /** Session putPremium / callPremium; null when callPremium is 0. */
    premiumRatio: nonNegative.nullable(),
    /** Session putVolume / callVolume; null when callVolume is 0. */
    volumeRatio: nonNegative.nullable(),
    /** Underlying price of the newest priced print in the session; null without one. */
    price: finite.nullable(),
    /** True when an open collector gap overlaps this session's regular options hours. */
    incomplete: z.boolean(),
  })
  .strict();

export const FlowPutCallRatioTotalsSchema = z
  .object({
    prints: count,
    callPrints: count,
    putPrints: count,
    callPremium: nonNegative,
    putPremium: nonNegative,
    callVolume: count,
    putVolume: count,
    premiumRatio: nonNegative.nullable(),
    volumeRatio: nonNegative.nullable(),
    premiumHigh: FlowPutCallRatioMinuteSchema.nullable(),
    premiumLow: FlowPutCallRatioMinuteSchema.nullable(),
    volumeHigh: FlowPutCallRatioMinuteSchema.nullable(),
    volumeLow: FlowPutCallRatioMinuteSchema.nullable(),
  })
  .strict();

export const FlowPutCallRatioSchema = z
  .object({
    schemaVersion: z.literal(FLOW_PUT_CALL_RATIO_VERSION),
    symbol: z.enum(FLOW_PUT_CALL_RATIO_SYMBOLS),
    ticker: z.enum(FLOW_INDEX_OPTION_TICKERS),
    /** New York date of the newest options session; null when no print is stored. */
    session: isoDate.nullable(),
    rules: FlowPutCallRatioRulesSchema,
    /** The freshness of the options source of the symbol. */
    options: FlowFreshnessSchema,
    /** Trade time of the newest stored print in the newest session; null without one. */
    storedUntil: timestamp.nullable(),
    /** Open collector gaps overlapping the newest session, clipped to the session. */
    unread: FlowHedgingUnreadSchema.nullable(),
    totals: FlowPutCallRatioTotalsSchema,
    /** Running session ratios, oldest first. */
    points: z
      .array(FlowPutCallRatioPointSchema)
      .max(FLOW_PUT_CALL_RATIO_MAX_POINTS),
    /** Daily session ratios over stored sessions, oldest first. */
    days: z.array(FlowPutCallRatioDaySchema).max(FLOW_PUT_CALL_RATIO_MAX_DAYS),
  })
  .strict();

const strikeHeatmapBucketMinutesInput = z
  .union([
    z.literal(5),
    z.literal(15),
    z.literal(30),
    z.literal("5").transform(() => 5 as const),
    z.literal("15").transform(() => 15 as const),
    z.literal("30").transform(() => 30 as const),
  ])
  .default(15);

const strikeHeatmapBucketMinutesOutput = z.union([
  z.literal(5),
  z.literal(15),
  z.literal(30),
]);

export const FlowStrikeHeatmapInputSchema = z
  .object({
    bucketMinutes: strikeHeatmapBucketMinutesInput,
    symbol: z.enum(FLOW_STRIKE_HEATMAP_SYMBOLS),
  })
  .strict();

/** The rules of the strike × time options flow heatmap (packages/api/src/flow-strike-heatmap-rules.ts). */
export const FlowStrikeHeatmapRulesSchema = z
  .object({
    version: z.literal("strike-heatmap.v1"),
    /** Minimum print premium stored by the collector (US dollars). */
    minPremiumUsd: finite.positive(),
    /** Retention window of flow_option_prints (calendar days). */
    retentionDays: z.number().int().min(1),
    /** Maximum strikes returned per session (top strikes by gross premium). */
    maxStrikes: z.number().int().min(1).max(FLOW_STRIKE_HEATMAP_MAX_STRIKES),
    /** Default time bucket width in minutes. */
    defaultBucketMinutes: strikeHeatmapBucketMinutesOutput,
  })
  .strict();

/** One time slot of the newest options session (aggregated across all session strikes). */
export const FlowStrikeHeatmapSlotSchema = z
  .object({
    index: z
      .number()
      .int()
      .min(0)
      .max(FLOW_STRIKE_HEATMAP_MAX_SLOTS - 1),
    start: timestamp,
    end: timestamp,
    netPremium: finite,
    bullishPremium: nonNegative,
    bearishPremium: nonNegative,
    grossPremium: nonNegative,
    prints: count,
    unsignedPrints: count,
    volume: count,
    /** Carried-forward newest positive underlying price at or before the end of this slot; null before first priced print. */
    price: finite.positive().nullable(),
    /** True when any open flow_option_gaps range overlaps this slot. */
    unread: z.boolean(),
  })
  .strict();

/** One displayed strike row (top strikes by gross premium, sorted descending by strike). */
export const FlowStrikeHeatmapStrikeSchema = z
  .object({
    strike: finite.positive(),
    netPremium: finite,
    bullishPremium: nonNegative,
    bearishPremium: nonNegative,
    callPremium: nonNegative,
    putPremium: nonNegative,
    grossPremium: nonNegative,
    prints: count,
    unsignedPrints: count,
    volume: count,
  })
  .strict();

/** One non-empty (strike, slotIndex) cell for a displayed strike. */
export const FlowStrikeHeatmapCellSchema = z
  .object({
    strike: finite.positive(),
    slotIndex: z
      .number()
      .int()
      .min(0)
      .max(FLOW_STRIKE_HEATMAP_MAX_SLOTS - 1),
    netPremium: finite,
    bullishPremium: nonNegative,
    bearishPremium: nonNegative,
    callPremium: nonNegative,
    putPremium: nonNegative,
    grossPremium: nonNegative,
    prints: count,
    unsignedPrints: count,
    volume: count,
  })
  .strict();

/** Session-wide option flow totals across all strikes, plus omitted-strike accounting. */
export const FlowStrikeHeatmapTotalsSchema = z
  .object({
    netPremium: finite,
    bullishPremium: nonNegative,
    bearishPremium: nonNegative,
    callPremium: nonNegative,
    putPremium: nonNegative,
    grossPremium: nonNegative,
    prints: count,
    unsignedPrints: count,
    volume: count,
    totalStrikes: count,
    shownStrikes: count,
    omittedStrikes: count,
    omittedGrossPremium: nonNegative,
    omittedNetPremium: finite,
    omittedPrints: count,
    latestPrice: finite.positive().nullable(),
  })
  .strict();

export const FlowStrikeHeatmapSchema = z
  .object({
    schemaVersion: z.literal(FLOW_STRIKE_HEATMAP_VERSION),
    symbol: z.enum(FLOW_STRIKE_HEATMAP_SYMBOLS),
    ticker: z.enum(FLOW_INDEX_OPTION_TICKERS),
    /** New York date of the newest options session; null when no print is stored. */
    session: isoDate.nullable(),
    bucketMinutes: strikeHeatmapBucketMinutesOutput,
    /** Trade time of the newest stored print in the newest session; null without one. */
    storedUntil: timestamp.nullable(),
    /** The freshness of the options source of the symbol. */
    options: FlowFreshnessSchema,
    /** Open collector gaps overlapping the newest session, clipped to the session. */
    unread: FlowHedgingUnreadSchema.nullable(),
    rules: FlowStrikeHeatmapRulesSchema,
    slots: z
      .array(FlowStrikeHeatmapSlotSchema)
      .max(FLOW_STRIKE_HEATMAP_MAX_SLOTS),
    strikes: z
      .array(FlowStrikeHeatmapStrikeSchema)
      .max(FLOW_STRIKE_HEATMAP_MAX_STRIKES),
    cells: z
      .array(FlowStrikeHeatmapCellSchema)
      .max(FLOW_STRIKE_HEATMAP_MAX_CELLS),
    totals: FlowStrikeHeatmapTotalsSchema,
  })
  .strict();

const optionBubblesMinPremiumInput = z
  .union([
    z.literal(100_000),
    z.literal(250_000),
    z.literal(500_000),
    z.literal(1_000_000),
    z.literal("100000").transform(() => 100_000 as const),
    z.literal("250000").transform(() => 250_000 as const),
    z.literal("500000").transform(() => 500_000 as const),
    z.literal("1000000").transform(() => 1_000_000 as const),
  ])
  .default(250_000);

const optionBubblesMinPremiumOutput = z.union([
  z.literal(100_000),
  z.literal(250_000),
  z.literal(500_000),
  z.literal(1_000_000),
]);

export const FlowOptionBubblesInputSchema = z
  .object({
    minPremiumUsd: optionBubblesMinPremiumInput,
    symbol: z.enum(FLOW_OPTION_BUBBLES_SYMBOLS),
  })
  .strict();

/** The rules of option print bubbles (packages/api/src/flow-option-bubbles-rules.ts). */
export const FlowOptionBubblesRulesSchema = z
  .object({
    version: z.literal("option-bubbles.v1"),
    /** Minimum print premium stored by the collector (US dollars). */
    storedMinPremiumUsd: finite.positive(),
    /** Default user-facing premium filter floor (US dollars). */
    defaultMinPremiumUsd: optionBubblesMinPremiumOutput,
    /** Retention window of flow_option_prints (calendar days). */
    retentionDays: z.number().int().min(1),
    /** Maximum big prints returned per session (largest by premium). */
    maxBubbles: z.number().int().min(1).max(FLOW_OPTION_BUBBLES_MAX_BUBBLES),
  })
  .strict();

/** One clipped open collector gap interval inside the newest options session. */
export const FlowOptionBubblesGapSchema = z
  .object({
    start: timestamp,
    end: timestamp,
  })
  .strict();

/** One minute of the intraday underlying price path from stored option prints. */
export const FlowOptionBubblesPricePointSchema = z
  .object({
    minute: timestamp,
    price: finite.positive(),
    /** True when any open flow_option_gaps range overlaps this minute. */
    unread: z.boolean(),
  })
  .strict();

/** One big option print rendered as a bubble on the intraday price chart. */
export const FlowOptionBubblesItemSchema = z
  .object({
    id: text(64),
    at: timestamp,
    contract: text(40),
    right: z.enum(["call", "put"]),
    strike: finite.positive(),
    expiry: isoDate,
    dte: nonNegative.nullable(),
    size: count,
    price: finite.nullable(),
    premium: nonNegative,
    /** Underlying price reported on the print; null when not reported (not plotted on Y axis). */
    underlyingPrice: finite.positive().nullable(),
    side: z.enum(FLOW_OPTION_SIDES),
    /** Directional sign from shared OPTION_SIDE_SIGN: +1 bullish, -1 bearish, 0 unsigned. */
    directionalSign: z.union([z.literal(-1), z.literal(0), z.literal(1)]),
    sentiment: z.enum(FLOW_OPTION_SENTIMENTS),
    consolidation: z.enum(FLOW_CONSOLIDATIONS),
    moneyness: z.enum(FLOW_MONEYNESS),
    unusual: z.boolean(),
    goldenSweep: z.boolean(),
    /** Null: not reported (the print reports open interest 0, so Quant Data's flag is not usable). */
    opening: z.boolean().nullable(),
    /** Null: not reported (the print reports open interest 0, so Quant Data's flag is not usable). */
    volumeOverOi: z.boolean().nullable(),
    iv: finite.nullable(),
  })
  .strict();

/** Summary totals of the newest options session and the returned big option print bubbles. */
export const FlowOptionBubblesTotalsSchema = z
  .object({
    sessionPrints: count,
    sessionGrossPremium: nonNegative,
    shownBubbles: count,
    plottedBubbles: count,
    unplottedBubbles: count,
    callBubbles: count,
    putBubbles: count,
    callPremium: nonNegative,
    putPremium: nonNegative,
    askSidePremium: nonNegative,
    bidSidePremium: nonNegative,
    unsignedPremium: nonNegative,
    bullishPremium: nonNegative,
    bearishPremium: nonNegative,
    maxBubblePremium: nonNegative,
    latestPrice: finite.positive().nullable(),
  })
  .strict();

export const FlowOptionBubblesSchema = z
  .object({
    schemaVersion: z.literal(FLOW_OPTION_BUBBLES_VERSION),
    symbol: z.enum(FLOW_OPTION_BUBBLES_SYMBOLS),
    ticker: z.enum(FLOW_INDEX_OPTION_TICKERS),
    /** New York date of the newest options session; null when no print is stored. */
    session: isoDate.nullable(),
    /** Session open (09:30 New York) in ISO UTC; null when no print is stored. */
    sessionStart: timestamp.nullable(),
    /** Session close (16:15 New York, 13:15 on an NYSE early close) in ISO UTC; null when no print is stored. */
    sessionEnd: timestamp.nullable(),
    minPremiumUsd: optionBubblesMinPremiumOutput,
    /** Trade time of the newest stored print in the newest session; null without one. */
    storedUntil: timestamp.nullable(),
    /** The freshness of the options source of the symbol. */
    options: FlowFreshnessSchema,
    /** Open collector gaps overlapping the newest session, clipped to the session. */
    unread: FlowHedgingUnreadSchema.nullable(),
    /** Individual clipped open collector gap intervals for chart shading, oldest first. */
    gaps: z.array(FlowOptionBubblesGapSchema).max(FLOW_OPTION_BUBBLES_MAX_GAPS),
    rules: FlowOptionBubblesRulesSchema,
    /** 1-minute underlying price trajectory across the session, oldest first. */
    pricePoints: z
      .array(FlowOptionBubblesPricePointSchema)
      .max(FLOW_OPTION_BUBBLES_MAX_POINTS),
    /** Largest prints meeting minPremiumUsd, ordered chronologically (at asc, id asc). */
    bubbles: z
      .array(FlowOptionBubblesItemSchema)
      .max(FLOW_OPTION_BUBBLES_MAX_BUBBLES),
    /** True when more than rules.maxBubbles prints met minPremiumUsd in the session. */
    truncated: z.boolean(),
    totals: FlowOptionBubblesTotalsSchema,
  })
  .strict();

export const FLOW_LIQUIDITY_HEATMAP_VERSION =
  "flow-liquidity-heatmap.v1" as const;
export const FLOW_LIQUIDITY_HEATMAP_RULES_VERSION =
  "flow-liquidity-heatmap-rules.v1" as const;
export const FLOW_LIQUIDITY_HEATMAP_MAX_COLUMNS = 240;
export const FLOW_LIQUIDITY_HEATMAP_MAX_PRICE_BUCKETS = 80;
export const FLOW_LIQUIDITY_HEATMAP_MAX_TRADES = 500;
export const FLOW_LIQUIDITY_HEATMAP_MAX_WALLS = 10;
export const FLOW_LIQUIDITY_HEATMAP_MAX_BUBBLES = 600;
export const FLOW_LIQUIDITY_HEATMAP_BUBBLE_SIDES = [
  "buy",
  "sell",
  "unsigned",
] as const;
export const FLOW_LIQUIDITY_HEATMAP_BUBBLE_SOURCES = [
  "tape_seconds",
  "large_trades",
  "none",
] as const;
export const FLOW_LIQUIDITY_HEATMAP_CAPTURE_MODES = [
  "streamed",
  "sampled",
  "mixed",
  "none",
] as const;
export const FLOW_LIQUIDITY_HEATMAP_CELL_SIDES = [
  "bid",
  "ask",
  "both",
] as const;
export const FLOW_LIQUIDITY_HEATMAP_COLUMN_STATES = [
  "recorded",
  "no_data",
] as const;

export const FLOW_ICEBERG_RULES_VERSION = "flow-iceberg-rules.v1" as const;
export const FLOW_ICEBERG_MAX_LEVELS = 20;
export const FLOW_ICEBERG_DETECTION_METHODS = ["l2_tape_inferred"] as const;
export const FLOW_ICEBERG_SURVIVAL_MODELS = ["lognormal_prior"] as const;
export const FLOW_ICEBERG_SIDES = ["bid", "ask"] as const;
export const FLOW_ICEBERG_STATUSES = ["active", "exhausted"] as const;
export const FLOW_ICEBERG_ZONES = [
  "intact",
  "watch",
  "break_risk",
  "exhausted",
] as const;

export type FlowIcebergDetectionMethod =
  (typeof FLOW_ICEBERG_DETECTION_METHODS)[number];
export type FlowIcebergSurvivalModel =
  (typeof FLOW_ICEBERG_SURVIVAL_MODELS)[number];
export type FlowIcebergSide = (typeof FLOW_ICEBERG_SIDES)[number];
export type FlowIcebergStatus = (typeof FLOW_ICEBERG_STATUSES)[number];
export type FlowIcebergZone = (typeof FLOW_ICEBERG_ZONES)[number];
export type FlowLiquidityHeatmapCaptureMode =
  (typeof FLOW_LIQUIDITY_HEATMAP_CAPTURE_MODES)[number];
export type FlowLiquidityHeatmapCellSide =
  (typeof FLOW_LIQUIDITY_HEATMAP_CELL_SIDES)[number];
export type FlowLiquidityHeatmapColumnState =
  (typeof FLOW_LIQUIDITY_HEATMAP_COLUMN_STATES)[number];
export type FlowLiquidityHeatmapBubbleSide =
  (typeof FLOW_LIQUIDITY_HEATMAP_BUBBLE_SIDES)[number];
export type FlowLiquidityHeatmapBubbleSource =
  (typeof FLOW_LIQUIDITY_HEATMAP_BUBBLE_SOURCES)[number];

export const FlowLiquidityHeatmapInputSchema = z
  .object({
    minutes: snapshotMinutes,
    symbol: z.enum(FLOW_TAPE_SYMBOLS),
  })
  .strict();

export const FlowLiquidityHeatmapCellSchema = z
  .object({
    /** Integer index into priceLevels. */
    p: z
      .number()
      .int()
      .min(0)
      .max(FLOW_LIQUIDITY_HEATMAP_MAX_PRICE_BUCKETS - 1),
    /** Total resting contracts in this price bucket at this column. */
    s: z.number().positive(),
    side: z.enum(FLOW_LIQUIDITY_HEATMAP_CELL_SIDES),
  })
  .strict();

export const FlowLiquidityHeatmapColumnSchema = z
  .object({
    bestAsk: z.number().positive().nullable(),
    bestBid: z.number().positive().nullable(),
    capture: z.enum(FLOW_CAPTURE_MODES).nullable(),
    cells: z
      .array(FlowLiquidityHeatmapCellSchema)
      .max(FLOW_LIQUIDITY_HEATMAP_MAX_PRICE_BUCKETS),
    mid: z.number().positive().nullable(),
    state: z.enum(FLOW_LIQUIDITY_HEATMAP_COLUMN_STATES),
    t: timestamp,
  })
  .strict();

export const FlowLiquidityHeatmapDomLevelSchema = z
  .object({
    askSize: z.number().nonnegative(),
    bidSize: z.number().nonnegative(),
    p: z
      .number()
      .int()
      .min(0)
      .max(FLOW_LIQUIDITY_HEATMAP_MAX_PRICE_BUCKETS - 1),
    price: z.number().positive(),
  })
  .strict();

export const FlowLiquidityHeatmapTradeSchema = z
  .object({
    capture: z.enum(FLOW_CAPTURE_MODES),
    price: z.number().positive(),
    side: z.enum(FLOW_TRADE_SIDES),
    signing: z.enum(FLOW_SIGNING_METHODS),
    size: z.number().positive(),
    t: timestamp,
  })
  .strict();

export const FlowLiquidityHeatmapBubbleSchema = z
  .object({
    buySize: z.number().nonnegative(),
    price: z.number().positive(),
    sellSize: z.number().nonnegative(),
    side: z.enum(FLOW_LIQUIDITY_HEATMAP_BUBBLE_SIDES),
    size: z.number().positive(),
    t: timestamp,
    trades: z.number().int().positive(),
    unknownSize: z.number().nonnegative(),
  })
  .strict();

export const FlowLiquidityHeatmapWallSchema = z
  .object({
    columnsPresent: z.number().int().min(1),
    persistencePct: z.number().min(0).max(100),
    price: z.number().positive(),
    side: z.enum(["bid", "ask"]),
    size: z.number().positive(),
  })
  .strict();

export const FlowLiquidityHeatmapIcebergSchema = z
  .object({
    detectionMethod: z.enum(FLOW_ICEBERG_DETECTION_METHODS),
    displayedSize: z.number().nonnegative(),
    estimatedRemaining: z.number().int().nonnegative(),
    exhaustionProb: z.number().min(0).max(1),
    filledVolume: z.number().positive(),
    firstSeenAt: timestamp,
    lambdaRate: z.number().nonnegative(),
    lastSeenAt: timestamp,
    medianDisplayedSize: z.number().positive(),
    ofi: z.number().finite(),
    price: z.number().positive(),
    refillCount: z.number().int().nonnegative(),
    refillRate: z.number().nonnegative(),
    side: z.enum(FLOW_ICEBERG_SIDES),
    status: z.enum(FLOW_ICEBERG_STATUSES),
    survivalModel: z.enum(FLOW_ICEBERG_SURVIVAL_MODELS),
    tickIndex: z.number().int().positive(),
    tradedToDisplayedRatio: z.number().positive(),
    zone: z.enum(FLOW_ICEBERG_ZONES),
  })
  .strict();

export const FlowLiquidityHeatmapRulesSchema = z
  .object({
    icebergHorizonContracts: z.number().int().positive(),
    icebergMinFilled: z.number().int().positive(),
    icebergMinRatio: z.number().positive(),
    icebergRulesVersion: z.literal(FLOW_ICEBERG_RULES_VERSION),
    intensityQuantile: z.number().positive().max(1),
    largeTradeLimit: z.number().positive(),
    maxBubbles: z.number().int().positive(),
    maxColumns: z.number().int().positive(),
    maxPriceBuckets: z.number().int().positive(),
    sampleSeconds: z.number().int().positive(),
    version: z.literal(FLOW_LIQUIDITY_HEATMAP_RULES_VERSION),
  })
  .strict();

export const FlowLiquidityHeatmapSchema = z
  .object({
    axisEnd: timestamp,
    axisStart: timestamp,
    bookLevelsPerSide: z.number().int().nonnegative().max(20),
    bubbleScale: z
      .object({
        maxSize: z.number().nonnegative(),
        p95Size: z.number().nonnegative(),
        totalBubbles: z.number().int().nonnegative(),
      })
      .strict(),
    bubbleSource: z.enum(FLOW_LIQUIDITY_HEATMAP_BUBBLE_SOURCES),
    bubbleStepSeconds: z.number().int().positive().nullable(),
    bubbles: z
      .array(FlowLiquidityHeatmapBubbleSchema)
      .max(FLOW_LIQUIDITY_HEATMAP_MAX_BUBBLES),
    bubblesTruncated: z.boolean(),
    capture: z.enum(FLOW_LIQUIDITY_HEATMAP_CAPTURE_MODES),
    columnSeconds: z.number().int().positive(),
    columns: z
      .array(FlowLiquidityHeatmapColumnSchema)
      .max(FLOW_LIQUIDITY_HEATMAP_MAX_COLUMNS),
    contract: z.string().min(1).max(20).nullable(),
    currentDom: z
      .array(FlowLiquidityHeatmapDomLevelSchema)
      .max(FLOW_LIQUIDITY_HEATMAP_MAX_PRICE_BUCKETS),
    depth: FlowFreshnessSchema,
    icebergs: z
      .array(FlowLiquidityHeatmapIcebergSchema)
      .max(FLOW_ICEBERG_MAX_LEVELS),
    minTick: z.number().positive(),
    priceLevels: z
      .array(z.number().positive())
      .max(FLOW_LIQUIDITY_HEATMAP_MAX_PRICE_BUCKETS),
    priceMax: z.number().positive().nullable(),
    priceMin: z.number().positive().nullable(),
    priceStep: z.number().positive(),
    rules: FlowLiquidityHeatmapRulesSchema,
    scale: z
      .object({
        maxSize: z.number().nonnegative(),
        p95Size: z.number().nonnegative(),
        totalCells: z.number().int().nonnegative(),
      })
      .strict(),
    schemaVersion: z.literal(FLOW_LIQUIDITY_HEATMAP_VERSION),
    symbol: z.enum(FLOW_TAPE_SYMBOLS),
    totals: z
      .object({
        coveragePct: z.number().min(0).max(100),
        largeTrades: z.number().int().nonnegative(),
        recordedColumns: z.number().int().nonnegative(),
        snapshots: z.number().int().nonnegative(),
        totalColumns: z.number().int().nonnegative(),
      })
      .strict(),
    trades: z
      .array(FlowLiquidityHeatmapTradeSchema)
      .max(FLOW_LIQUIDITY_HEATMAP_MAX_TRADES),
    tradesTruncated: z.boolean(),
    walls: z
      .array(FlowLiquidityHeatmapWallSchema)
      .max(FLOW_LIQUIDITY_HEATMAP_MAX_WALLS),
    windowEnd: timestamp,
    windowStart: timestamp,
  })
  .strict();

export const FLOW_TRADE_BUBBLES_VERSION = "flow-trade-bubbles.v1" as const;
export const FLOW_TRADE_BUBBLES_RULES_VERSION = "trade-bubbles.v1" as const;
export const FLOW_TRADE_BUBBLES_MAX_CANDLES = 395;
export const FLOW_TRADE_BUBBLES_MAX_BUBBLES = 500;
export const FLOW_TRADE_BUBBLES_CAPTURE_MODES = [
  "streamed",
  "sampled",
  "mixed",
  "none",
] as const;

export type FlowTradeBubblesCaptureMode =
  (typeof FLOW_TRADE_BUBBLES_CAPTURE_MODES)[number];

export const FlowTradeBubblesInputSchema = z
  .object({
    minutes: snapshotMinutes,
    symbol: z.enum(FLOW_TAPE_SYMBOLS),
  })
  .strict();

export const FlowTradeBubblesRulesSchema = z
  .object({
    deepTradeLimit: finite.positive(),
    deepTradeLimitMeasuredOn: isoDate,
    maxBubbles: z.number().int().positive(),
    retentionDays: z.number().int().positive(),
    version: z.literal(FLOW_TRADE_BUBBLES_RULES_VERSION),
  })
  .strict();

export const FlowTradeBubblesPriceRangeSchema = z
  .object({
    max: finite.positive(),
    min: finite.positive(),
  })
  .strict();

export const FlowTradeBubblesCandleSchema = z
  .object({
    close: finite.positive(),
    coveredSeconds: z.number().int().min(0).max(60),
    high: finite.positive(),
    low: finite.positive(),
    minute: timestamp,
    open: finite.positive(),
    volume: nonNegative,
    vwap: finite.positive(),
  })
  .strict();

export const FlowTradeBubbleSchema = z
  .object({
    capture: z.enum(FLOW_CAPTURE_MODES),
    limitSize: finite.positive(),
    price: finite.positive(),
    second: timestamp,
    seq: count,
    side: z.enum(FLOW_TRADE_SIDES),
    signing: z.enum(FLOW_SIGNING_METHODS),
    size: finite.positive(),
    sizeMultiple: finite.positive(),
  })
  .strict();

export const FlowTradeBubblesTotalsSchema = z
  .object({
    buyTrades: count,
    buyVolume: nonNegative,
    largestBubble: FlowTradeBubbleSchema.nullable(),
    maxSize: finite.positive().nullable(),
    netVolume: finite,
    p95Size: finite.positive().nullable(),
    sellTrades: count,
    sellVolume: nonNegative,
    shownTrades: count,
    totalTrades: count,
    truncated: z.boolean(),
  })
  .strict();

export const FlowTradeBubblesSchema = z
  .object({
    bubbles: z.array(FlowTradeBubbleSchema).max(FLOW_TRADE_BUBBLES_MAX_BUBBLES),
    candles: z
      .array(FlowTradeBubblesCandleSchema)
      .max(FLOW_TRADE_BUBBLES_MAX_CANDLES),
    captureMode: z.enum(FLOW_TRADE_BUBBLES_CAPTURE_MODES),
    minutes: z.number().int().min(15).max(390),
    priceRange: FlowTradeBubblesPriceRangeSchema.nullable(),
    rules: FlowTradeBubblesRulesSchema,
    schemaVersion: z.literal(FLOW_TRADE_BUBBLES_VERSION),
    symbol: z.enum(FLOW_TAPE_SYMBOLS),
    tape: FlowFreshnessSchema,
    tickSize: finite.positive(),
    totals: FlowTradeBubblesTotalsSchema,
    windowEnd: timestamp,
    windowStart: timestamp,
  })
  .strict();

const flow = oc.errors(FLOW_API_ERRORS);
const tags = ["Flow"];

const collect = flow
  .route({
    method: "POST",
    operationId: "flow.collect",
    path: "/flow/collect",
    summary:
      "Scheduler: sample ticks, depth, options flow (SPY, SPX, QQQ, NDX, IWM, NVDA), GEX, net drift and market premium, store features and events",
    tags,
  })
  .input(FlowCollectInputSchema)
  .output(FlowCollectOutputSchema);

const snapshot = flow
  .route({
    method: "GET",
    operationId: "flow.snapshot",
    path: "/flow/snapshot",
    summary:
      "One symbol's order flow, options flow, GEX levels, events and confluence (research input)",
    tags,
  })
  .input(FlowSnapshotInputSchema)
  .output(FlowSnapshotSchema);

const control = flow
  .route({
    method: "GET",
    operationId: "flow.control",
    path: "/flow/control",
    summary:
      "One index group: who is in control on the futures side and the options side, net drift and study status (research input)",
    tags,
  })
  .input(FlowControlInputSchema)
  .output(FlowControlSchema);

export const FlowEventsInputSchema = z
  .object({
    symbol: z.enum(FLOW_SYMBOLS),
    from: timestamp,
    to: timestamp,
    kinds: z
      .array(z.enum(FLOW_EVENT_KINDS))
      .min(1)
      .max(FLOW_EVENT_KINDS.length)
      .optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(FLOW_EVENTS_MAX)
      .default(FLOW_EVENTS_MAX),
  })
  .strict();

export const FlowEventsOutputSchema = z
  .object({
    schemaVersion: z.literal(FLOW_EVENTS_VERSION),
    symbol: z.enum(FLOW_SYMBOLS),
    from: timestamp,
    to: timestamp,
    events: z.array(FlowSnapshotEventSchema).max(FLOW_EVENTS_MAX),
    truncated: z.boolean(),
  })
  .strict();

const events = flow
  .route({
    method: "GET",
    operationId: "flow.events",
    path: "/flow/events",
    summary:
      "Stored flow_events (e.g. stacked imbalances, absorption) for one symbol and time range (research input)",
    tags,
  })
  .input(FlowEventsInputSchema)
  .output(FlowEventsOutputSchema);

const tapeSpeed = flow
  .route({
    method: "GET",
    operationId: "flow.tapeSpeed",
    path: "/flow/tape-speed",
    summary:
      "ES or NQ: trades and contracts per second as bars, and bursts by the tape speed rule (research input)",
    tags,
  })
  .input(FlowTapeSpeedInputSchema)
  .output(FlowTapeSpeedSchema);

const hedgingPressure = flow
  .route({
    method: "GET",
    operationId: "flow.hedgingPressure",
    path: "/flow/hedging-pressure",
    summary:
      "SPY or ES: running dealer hedge notional of the session's option prints (research input)",
    tags,
  })
  .input(FlowHedgingPressureInputSchema)
  .output(FlowHedgingPressureSchema);

const putCallRatio = flow
  .route({
    method: "GET",
    operationId: "flow.putCallRatio",
    path: "/flow/put-call-ratio",
    summary:
      "SPY or ES: put/call premium and volume ratios over the newest options session and over stored days (research input)",
    tags,
  })
  .input(FlowPutCallRatioInputSchema)
  .output(FlowPutCallRatioSchema);

const strikeHeatmap = flow
  .route({
    method: "GET",
    operationId: "flow.strikeHeatmap",
    path: "/flow/strike-heatmap",
    summary:
      "SPY or ES: strike × time signed net-premium heatmap over the newest options session (research input)",
    tags,
  })
  .input(FlowStrikeHeatmapInputSchema)
  .output(FlowStrikeHeatmapSchema);

const optionBubbles = flow
  .route({
    method: "GET",
    operationId: "flow.optionBubbles",
    path: "/flow/option-bubbles",
    summary:
      "SPY or ES: big option prints as bubbles on the intraday underlying price chart over the newest options session (research input)",
    tags,
  })
  .input(FlowOptionBubblesInputSchema)
  .output(FlowOptionBubblesSchema);

export const FlowOptionPrintsInputSchema = z
  .object({
    ticker: z.enum(FLOW_OPTION_TICKERS).default("SPY"),
    windowMinutes: z.coerce
      .number()
      .int()
      .min(5)
      .max(FLOW_OPTION_PRINTS_MAX_WINDOW_MINUTES)
      .default(FLOW_OPTION_PRINTS_DEFAULT_WINDOW_MINUTES),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(FLOW_OPTION_PRINTS_MAX_LIMIT)
      .default(FLOW_OPTION_PRINTS_DEFAULT_LIMIT),
  })
  .strict();

export const FLOW_OPTION_WHALES_VERSION = "flow-option-whales.v1" as const;
export const FLOW_OPTION_WHALES_MAX_ROWS = 200;

export const FlowOptionWhalesInputSchema = z
  .object({ ticker: z.enum(FLOW_OPTION_TICKERS).default("SPY") })
  .strict();

export const FlowOptionWhaleSchema = z
  .object({
    contract: text(40),
    tradeDay: isoDate,
    expiry: isoDate,
    strike: finite,
    right: z.enum(["call", "put"]),
    dte: count,
    sweeps: count,
    sweepPremium: nonNegative,
    sweepSize: count,
    /** Blocks, splits and single prints of the same contract; they never make a whale. */
    otherPremium: nonNegative,
    /** Net direction of the sweep premium (Quant Data sentiment). */
    sentiment: z.enum(FLOW_OPTION_SENTIMENTS),
    /** Null: not reported, so the open interest rule could not be checked. */
    openInterest: nonNegative.nullable(),
    /** 180 days or more to expiration: the position can lose first. */
    early: z.boolean(),
    nextDay: z
      .object({
        day: isoDate,
        state: z.enum(FLOW_WHALE_STATES),
        openInterest: nonNegative.nullable(),
        source: z.enum(FLOW_WHALE_OI_SOURCES).nullable(),
        /** (next-day open interest - open interest) / sweep size. */
        keptShare: finite.nullable(),
      })
      .strict(),
  })
  .strict();

export const FlowOptionWhalesSchema = z
  .object({
    schemaVersion: z.literal(FLOW_OPTION_WHALES_VERSION),
    rulesVersion: z.literal(FLOW_WHALE_RULES_VERSION),
    asOf: timestamp,
    ticker: z.enum(FLOW_OPTION_TICKERS),
    /** First New York trade day that the read covers. */
    fromDay: isoDate,
    /** Trading days with prints that the collector has not read yet: totals can be too small. */
    incompleteDays: z.array(isoDate).max(31),
    /** Contract days that meet size and time, but whose sweeps stay within open interest. */
    withinOpenInterest: count,
    /** True when more rows exist than the response holds. */
    truncated: z.boolean(),
    whales: z.array(FlowOptionWhaleSchema).max(FLOW_OPTION_WHALES_MAX_ROWS),
  })
  .strict();

const optionWhales = flow
  .route({
    method: "GET",
    operationId: "flow.optionWhales",
    path: "/flow/option-whales",
    summary:
      "SPY, SPX, QQQ, NDX, IWM or NVDA: contracts with $1M+ of sweeps above open interest, 30 to 365 days out, with the next day's open interest (research input)",
    tags,
  })
  .input(FlowOptionWhalesInputSchema)
  .output(FlowOptionWhalesSchema);

export const FlowOptionTapeSummarySchema = z
  .object({
    ticker: z.enum(FLOW_OPTION_TICKERS),
    trades: count,
    callPremium: nonNegative,
    putPremium: nonNegative,
    bullishPremium: nonNegative,
    bearishPremium: nonNegative,
    sweeps: count,
    blocks: count,
    goldenSweeps: count,
    unusualCount: count,
  })
  .strict();

export const FlowOptionPrintsSchema = z
  .object({
    schemaVersion: z.literal(FLOW_OPTION_PRINTS_VERSION),
    asOf: timestamp,
    windowStart: timestamp,
    windowEnd: timestamp,
    ticker: z.enum(FLOW_OPTION_TICKERS),
    symbol: z.enum(FLOW_OPTION_PRINT_SYMBOLS),
    windowMinutes: z
      .number()
      .int()
      .min(5)
      .max(FLOW_OPTION_PRINTS_MAX_WINDOW_MINUTES),
    source: z.literal("QuantData order-flow/consolidated"),
    delay: text(200),
    freshness: FlowFreshnessSchema,
    unreadRanges: count,
    summary: FlowOptionTapeSummarySchema,
    prints: z
      .array(FlowOptionPrintViewSchema)
      .max(FLOW_OPTION_PRINTS_MAX_LIMIT),
  })
  .strict();

const liquidityHeatmap = flow
  .route({
    method: "GET",
    operationId: "flow.liquidityHeatmap",
    path: "/flow/liquidity-heatmap",
    summary:
      "ES or NQ: recorded CME L2 resting liquidity heatmap over time, mid/BBO price, large-trade dots, and current DOM (research input)",
    tags,
  })
  .input(FlowLiquidityHeatmapInputSchema)
  .output(FlowLiquidityHeatmapSchema);

const failedBreaks = flow
  .route({
    method: "GET",
    operationId: "flow.failedBreaks",
    path: "/flow/failed-breaks",
    summary:
      "NQ: sweeps of a previous-day, overnight or session level that closed back inside, from stored 1-minute tape (research input)",
    tags,
  })
  .input(FlowFailedBreaksInputSchema)
  .output(FlowFailedBreaksSchema);

export const FLOW_LIVE_DOM_VERSION = "flow-live-dom.v1" as const;
export const FLOW_LIVE_DOM_RULES_VERSION = "flow-live-dom-rules.v1" as const;
export const FLOW_LIVE_DOM_MAX_LEVELS = 80;
export const FLOW_LIVE_DOM_ROWS_MIN = 1;
export const FLOW_LIVE_DOM_ROWS_MAX = 10;
export const FLOW_LIVE_DOM_ROWS_DEFAULT = 10;
export const FLOW_LIVE_DOM_WINDOW_SECONDS = [300, 900, 1800, 3600] as const;
export const FLOW_LIVE_DOM_WINDOW_SECONDS_DEFAULT = 900 as const;
export const FLOW_LIVE_DOM_CADENCE_MS = [500, 1000, 2000] as const;
export const FLOW_LIVE_DOM_CADENCE_MS_DEFAULT = 500 as const;
export const FLOW_LIVE_DOM_STREAM_LEASE_MS = 20_000;
export const FLOW_LIVE_DOM_MAX_POLLS_PER_LEASE = 40;
export const FLOW_LIVE_DOM_HEARTBEAT_MS = 5000;
export const FLOW_LIVE_DOM_SOURCES = [
  "live_stream",
  "recorded_fallback",
  "empty",
] as const;
export const FLOW_LIVE_DOM_VOLUME_SOURCES = [
  "streamed_tape",
  "large_trades_only",
  "none",
] as const;
/** Why the traded volume of a frame can be incomplete (first match wins, "none" = no known gap). */
export const FLOW_LIVE_DOM_VOLUME_LIMITS = [
  "none",
  "prices",
  "prints",
  "feed_start",
] as const;
/** vertex-history /dom returns at most this many traded prices (DOM_MAX_VOLUME_LEVELS). */
export const FLOW_LIVE_DOM_MAX_VOLUME_PRICES = 200;
/** vertex-history /dom before 1.12.0 counted at most this many trades. */
export const FLOW_LIVE_DOM_MAX_VOLUME_PRINTS = 50_000;
export const FLOW_LIVE_DOM_BOOK_STATES = [
  "normal",
  "locked",
  "crossed",
  "one_sided",
  "empty",
] as const;
export const FLOW_LIVE_DOM_FEED_STATES = [
  "live",
  "starting",
  "down",
  "off",
  "halted",
  "recorded",
  "never",
] as const;
export const FLOW_LIVE_DOM_TRADE_SIDES = ["buy", "sell", "unsigned"] as const;
export const FLOW_LIVE_DOM_IMBALANCE_SIDES = ["buy", "sell"] as const;
export const FLOW_LIVE_DOM_RECONNECT_REASONS = [
  "lease_expired",
  "recorded_fallback",
  "upstream_interrupted",
] as const;

export type FlowLiveDomWindowSeconds =
  (typeof FLOW_LIVE_DOM_WINDOW_SECONDS)[number];
export type FlowLiveDomCadenceMs = (typeof FLOW_LIVE_DOM_CADENCE_MS)[number];
export type FlowLiveDomSource = (typeof FLOW_LIVE_DOM_SOURCES)[number];
export type FlowLiveDomVolumeSource =
  (typeof FLOW_LIVE_DOM_VOLUME_SOURCES)[number];
export type FlowLiveDomVolumeLimit =
  (typeof FLOW_LIVE_DOM_VOLUME_LIMITS)[number];
export type FlowLiveDomBookState = (typeof FLOW_LIVE_DOM_BOOK_STATES)[number];
export type FlowLiveDomFeedState = (typeof FLOW_LIVE_DOM_FEED_STATES)[number];
export type FlowLiveDomTradeSide = (typeof FLOW_LIVE_DOM_TRADE_SIDES)[number];
export type FlowLiveDomImbalanceSide =
  (typeof FLOW_LIVE_DOM_IMBALANCE_SIDES)[number];
export type FlowLiveDomReconnectReason =
  (typeof FLOW_LIVE_DOM_RECONNECT_REASONS)[number];

const domWindowSeconds = z.coerce
  .number()
  .int()
  .refine(
    (value): value is FlowLiveDomWindowSeconds =>
      (FLOW_LIVE_DOM_WINDOW_SECONDS as readonly number[]).includes(value),
    {
      message: "windowSeconds must be one of 300, 900, 1800, 3600",
    }
  )
  .default(FLOW_LIVE_DOM_WINDOW_SECONDS_DEFAULT);

const domCadenceMs = z.coerce
  .number()
  .int()
  .refine(
    (value): value is FlowLiveDomCadenceMs =>
      (FLOW_LIVE_DOM_CADENCE_MS as readonly number[]).includes(value),
    {
      message: "cadenceMs must be one of 500, 1000, 2000",
    }
  )
  .default(FLOW_LIVE_DOM_CADENCE_MS_DEFAULT);

export const FlowLiveDomInputSchema = z
  .object({
    rows: z.coerce
      .number()
      .int()
      .min(FLOW_LIVE_DOM_ROWS_MIN)
      .max(FLOW_LIVE_DOM_ROWS_MAX)
      .default(FLOW_LIVE_DOM_ROWS_DEFAULT),
    since: z.coerce.number().int().min(1).max(9_999_999_999).optional(),
    symbol: z.enum(FLOW_TAPE_SYMBOLS),
    windowSeconds: domWindowSeconds,
  })
  .strict();

export const FlowLiveDomStreamInputSchema = FlowLiveDomInputSchema.extend({
  cadenceMs: domCadenceMs,
}).strict();

export const FlowLiveDomRowSchema = z
  .object({
    askSize: z.number().nonnegative(),
    bidSize: z.number().nonnegative(),
    cumAskSize: z.number().nonnegative(),
    cumBidSize: z.number().nonnegative(),
    imbalance: z.enum(FLOW_LIVE_DOM_IMBALANCE_SIDES).nullable(),
    isBestAsk: z.boolean(),
    isBestBid: z.boolean(),
    isLastTrade: z.boolean(),
    isPoc: z.boolean(),
    price: z.number().positive(),
    tickIndex: z.number().int(),
    tradedBuy: z.number().nonnegative(),
    tradedDelta: z.number().finite(),
    tradedSell: z.number().nonnegative(),
    tradedTotal: z.number().nonnegative(),
    tradedUnsigned: z.number().nonnegative(),
    trades: z.number().int().nonnegative(),
  })
  .strict();

export const FlowLiveDomLastTradeSchema = z
  .object({
    price: z.number().positive(),
    side: z.enum(FLOW_LIVE_DOM_TRADE_SIDES),
    size: z.number().positive(),
    t: timestamp,
  })
  .strict();

export const FlowLiveDomTotalsSchema = z
  .object({
    askSize: z.number().nonnegative(),
    bidSharePct: z.number().min(0).max(100).nullable(),
    bidSize: z.number().nonnegative(),
    tradedBuy: z.number().nonnegative(),
    tradedDelta: z.number().finite(),
    tradedSell: z.number().nonnegative(),
    tradedTotal: z.number().nonnegative(),
    tradedUnsigned: z.number().nonnegative(),
    trades: z.number().int().nonnegative(),
  })
  .strict();

export const FlowLiveDomFeedSchema = z
  .object({
    error: z.string().max(200).nullable(),
    lastAt: timestamp.nullable(),
    state: z.enum(FLOW_LIVE_DOM_FEED_STATES),
  })
  .strict();

export const FlowLiveDomRulesSchema = z
  .object({
    heartbeatMs: z.number().int().positive(),
    imbalanceMinContracts: z.number().int().positive(),
    imbalanceRatio: z.number().positive(),
    maxLevels: z.number().int().positive(),
    maxPollsPerLease: z.number().int().positive(),
    streamLeaseMs: z.number().int().positive(),
    version: z.literal(FLOW_LIVE_DOM_RULES_VERSION),
  })
  .strict();

export const FlowLiveDomSchema = z
  .object({
    bestAsk: z.number().positive().nullable(),
    bestBid: z.number().positive().nullable(),
    bookState: z.enum(FLOW_LIVE_DOM_BOOK_STATES),
    capturedAt: timestamp,
    contract: z.string().min(1).max(20).nullable(),
    depthFeed: FlowLiveDomFeedSchema,
    depthUpdates: z.number().int().nonnegative(),
    lastTrade: FlowLiveDomLastTradeSchema.nullable(),
    mid: z.number().positive().nullable(),
    minTick: z.number().positive(),
    pocPrice: z.number().positive().nullable(),
    pocVolume: z.number().nonnegative(),
    rows: z.array(FlowLiveDomRowSchema).max(FLOW_LIVE_DOM_MAX_LEVELS),
    rules: FlowLiveDomRulesSchema,
    schemaVersion: z.literal(FLOW_LIVE_DOM_VERSION),
    seq: z.number().int().nonnegative(),
    since: z.number().int().min(1).nullable(),
    source: z.enum(FLOW_LIVE_DOM_SOURCES),
    spread: z.number().finite().nullable(),
    spreadTicks: z.number().int().nullable(),
    symbol: z.enum(FLOW_TAPE_SYMBOLS),
    /** First second of the unbroken trade stream; null when it is not known. */
    tapeCoveredSince: timestamp.nullable(),
    tapeFeed: FlowLiveDomFeedSchema,
    tapeSeq: z.number().int().nonnegative(),
    totals: FlowLiveDomTotalsSchema,
    volumeLimit: z.enum(FLOW_LIVE_DOM_VOLUME_LIMITS),
    volumeSource: z.enum(FLOW_LIVE_DOM_VOLUME_SOURCES),
    windowSeconds: z.number().int().positive(),
  })
  .strict();

export const FlowLiveDomStreamEventSchema = z.discriminatedUnion("type", [
  z
    .object({
      frame: FlowLiveDomSchema,
      type: z.literal("frame"),
    })
    .strict(),
  z
    .object({
      at: timestamp,
      seq: z.number().int().nonnegative(),
      type: z.literal("heartbeat"),
    })
    .strict(),
  z
    .object({
      at: timestamp,
      reason: z.enum(FLOW_LIVE_DOM_RECONNECT_REASONS),
      retryAfterMs: z.number().int().min(0).max(30_000),
      type: z.literal("reconnect"),
    })
    .strict(),
]);

const liveDom = flow
  .route({
    method: "GET",
    operationId: "flow.liveDom",
    path: "/flow/live-dom",
    summary:
      "ES or NQ: single live CME L2 DOM ladder frame with per-price traded volume and recorded fallback (research input)",
    tags,
  })
  .input(FlowLiveDomInputSchema)
  .output(FlowLiveDomSchema);

const liveDomStream = flow
  .route({
    method: "GET",
    operationId: "flow.liveDomStream",
    path: "/flow/live-dom/stream",
    summary:
      "ES or NQ: streaming SSE CME L2 DOM ladder with per-price traded volume over a bounded lease (research input)",
    tags,
  })
  .input(FlowLiveDomStreamInputSchema)
  .output(eventIterator(FlowLiveDomStreamEventSchema));
const tradeBubbles = flow
  .route({
    method: "GET",
    operationId: "flow.tradeBubbles",
    path: "/flow/trade-bubbles",
    summary:
      "ES or NQ: 1-minute price bars and stored deep futures trades as sized bubbles (research input)",
    tags,
  })
  .input(FlowTradeBubblesInputSchema)
  .output(FlowTradeBubblesSchema);

const optionPrints = flow
  .route({
    method: "GET",
    operationId: "flow.optionPrints",
    path: "/flow/option-prints",
    summary:
      "Read stored live QuantData option prints, full-window summary, freshness and unread gap count for one option ticker (research input)",
    tags,
  })
  .input(FlowOptionPrintsInputSchema)
  .output(FlowOptionPrintsSchema);

const offExchangeBucketMinutesOutput = z.union([
  z.literal(1),
  z.literal(5),
  z.literal(15),
]);

export const FlowOffExchangeLevelsInputSchema = z
  .object({
    symbol: z.enum(FLOW_OFF_EXCHANGE_SYMBOLS),
    range: z.enum(FLOW_OFF_EXCHANGE_RANGES).default("5d"),
  })
  .strict();

export const FlowOffExchangeBarSchema = z
  .object({
    start: timestamp,
    session: isoDate,
    open: finite.positive(),
    high: finite.positive(),
    low: finite.positive(),
    close: finite.positive(),
    vwap: finite.positive(),
    volume: nonNegative,
    offExchangeVolume: nonNegative,
    offExchangeShare: finite.min(0).max(1).nullable(),
    coveredSeconds: count,
    possibleSeconds: z.number().int().positive(),
  })
  .strict();

export const FlowOffExchangePrintSchema = z
  .object({
    key: z.string().min(1).max(160),
    at: timestamp,
    session: isoDate,
    price: finite.positive(),
    size: finite.positive(),
    notional: finite.positive(),
    direction: z.enum(FLOW_DIRECTIONS),
    levelIndex: z
      .number()
      .int()
      .min(0)
      .max(FLOW_OFF_EXCHANGE_MAX_LEVELS - 1)
      .nullable(),
  })
  .strict();

export const FlowOffExchangeLevelSchema = z
  .object({
    rank: z.number().int().min(1).max(FLOW_OFF_EXCHANGE_MAX_LEVELS),
    bandLow: nonNegative,
    bandHigh: finite.positive(),
    price: finite.positive(),
    minPrice: finite.positive(),
    maxPrice: finite.positive(),
    totalShares: finite.positive(),
    totalNotional: finite.positive(),
    prints: z.number().int().positive(),
    buyShares: nonNegative,
    sellShares: nonNegative,
    neutralShares: nonNegative,
    dominantDirection: z.enum(FLOW_DIRECTIONS),
    firstAt: timestamp,
    lastAt: timestamp,
    distanceFromSpot: finite.nullable(),
    distancePct: finite.nullable(),
  })
  .strict();

export const FlowOffExchangeTotalsSchema = z
  .object({
    prints: count,
    totalShares: nonNegative,
    totalNotional: nonNegative,
    buyShares: nonNegative,
    sellShares: nonNegative,
    neutralShares: nonNegative,
    totalClusterCount: count,
    omittedLevels: count,
    omittedPrints: count,
    truncated: z.boolean(),
    sampledVolume: nonNegative,
    sampledOffExchangeVolume: nonNegative,
    sampledOffExchangeShare: finite.min(0).max(1).nullable(),
    coveredSeconds: count,
    barsCount: count,
  })
  .strict();

export const FlowOffExchangeFinraWeekSchema = z
  .object({
    weekStart: isoDate,
    atsShares: nonNegative,
    atsTrades: count,
    nonAtsShares: nonNegative,
    nonAtsTrades: count,
    totalShares: nonNegative,
    atsShare: finite.min(0).max(1).nullable(),
    avgAtsTradeSize: finite.positive().nullable(),
    tier: text(20).nullable(),
    lastUpdated: isoDate.nullable(),
  })
  .strict();

export const FlowOffExchangeLevelsRulesSchema = z
  .object({
    version: z.literal(FLOW_OFF_EXCHANGE_RULES_VERSION),
    clusterStep: finite.positive(),
    minPrintShares: z.number().int().positive(),
    maxLevels: z.number().int().min(1).max(FLOW_OFF_EXCHANGE_MAX_LEVELS),
    maxPrints: z.number().int().min(1).max(FLOW_OFF_EXCHANGE_MAX_PRINTS),
    readCap: z.number().int().positive(),
    finraMaxWeeks: z
      .number()
      .int()
      .min(1)
      .max(FLOW_OFF_EXCHANGE_MAX_FINRA_WEEKS),
    capture: z.literal("sampled"),
  })
  .strict();

export const FlowOffExchangeLevelsSchema = z
  .object({
    schemaVersion: z.literal(FLOW_OFF_EXCHANGE_LEVELS_VERSION),
    symbol: z.enum(FLOW_OFF_EXCHANGE_SYMBOLS),
    range: z.enum(FLOW_OFF_EXCHANGE_RANGES),
    bucketMinutes: offExchangeBucketMinutesOutput,
    anchorSession: isoDate.nullable(),
    sessions: z.array(isoDate).max(FLOW_OFF_EXCHANGE_MAX_SESSIONS),
    windowStart: timestamp.nullable(),
    windowEnd: timestamp.nullable(),
    latestPrice: finite.positive().nullable(),
    latestPriceAt: timestamp.nullable(),
    bars: z.array(FlowOffExchangeBarSchema).max(FLOW_OFF_EXCHANGE_MAX_BARS),
    prints: z
      .array(FlowOffExchangePrintSchema)
      .max(FLOW_OFF_EXCHANGE_MAX_PRINTS),
    levels: z
      .array(FlowOffExchangeLevelSchema)
      .max(FLOW_OFF_EXCHANGE_MAX_LEVELS),
    totals: FlowOffExchangeTotalsSchema,
    finraWeekly: z
      .array(FlowOffExchangeFinraWeekSchema)
      .max(FLOW_OFF_EXCHANGE_MAX_FINRA_WEEKS),
    ticks: FlowFreshnessSchema,
    rules: FlowOffExchangeLevelsRulesSchema,
  })
  .strict();

const offExchangeLevels = flow
  .route({
    method: "GET",
    operationId: "flow.offExchangeLevels",
    path: "/flow/off-exchange-levels",
    summary:
      "SPY: off-exchange (FINRA TRF) print levels on the price chart with FINRA weekly OTC context (research input)",
    tags,
  })
  .input(FlowOffExchangeLevelsInputSchema)
  .output(FlowOffExchangeLevelsSchema);

export const flowContract = {
  collect,
  control,
  events,
  failedBreaks,
  hedgingPressure,
  liquidityHeatmap,
  liveDom,
  liveDomStream,
  offExchangeLevels,
  optionBubbles,
  optionPrints,
  optionWhales,
  putCallRatio,
  snapshot,
  strikeHeatmap,
  tapeSpeed,
  tradeBubbles,
};

export type FlowCollectInput = z.input<typeof FlowCollectInputSchema>;
export type FlowCollectParsedInput = z.output<typeof FlowCollectInputSchema>;
export type FlowCollectOutput = z.infer<typeof FlowCollectOutputSchema>;
export type FlowCollectRun = z.infer<typeof FlowCollectRunSchema>;
export type FlowCollectBudget = z.infer<typeof FlowCollectBudgetSchema>;
export type FlowControlInput = z.infer<typeof FlowControlInputSchema>;
export type FlowControl = z.infer<typeof FlowControlSchema>;
export type FlowControlSide = z.infer<typeof FlowControlSideSchema>;
export type FlowControlOptionsSide = z.infer<
  typeof FlowControlOptionsSideSchema
>;
export type FlowControlFuturesSide = z.infer<
  typeof FlowControlFuturesSideSchema
>;
export type FlowFuturesHold = (typeof FLOW_FUTURES_HOLDS)[number];
export type FlowAgreement = z.infer<typeof FlowAgreementSchema>;
export type FlowNetDriftTotals = z.infer<typeof FlowNetDriftTotalsSchema>;
export type FlowNetDriftPoint = z.infer<typeof FlowNetDriftPointSchema>;
export type FlowNetDriftSeries = z.infer<typeof FlowNetDriftSeriesSchema>;
export type FlowDeepTrades = z.infer<typeof FlowDeepTradesSchema>;
export type FlowCrossCheck = z.infer<typeof FlowCrossCheckSchema>;
export type FlowControlStudy = z.infer<typeof FlowControlStudySchema>;
export type FlowControlFreshness = z.infer<typeof FlowControlFreshnessSchema>;
export type FlowSnapshotInput = z.input<typeof FlowSnapshotInputSchema>;
export type FlowSnapshotParsedInput = z.output<typeof FlowSnapshotInputSchema>;
export type FlowSnapshot = z.infer<typeof FlowSnapshotSchema>;
export type FlowFreshness = z.infer<typeof FlowFreshnessSchema>;
export type FlowMinute = z.infer<typeof FlowMinuteSchema>;
export type FlowBook = z.infer<typeof FlowBookSchema>;
export type FlowOrderFlowSummary = z.infer<typeof FlowOrderFlowSummarySchema>;
export type FlowOptionsSummary = z.infer<typeof FlowOptionsSummarySchema>;
export type FlowOptionPrintView = z.infer<typeof FlowOptionPrintViewSchema>;
export type FlowGex = z.infer<typeof FlowGexSchema>;
export type FlowSnapshotEvent = z.infer<typeof FlowSnapshotEventSchema>;
export type FlowFactor = z.infer<typeof FlowFactorSchema>;
export type FlowConfluence = z.infer<typeof FlowConfluenceSchema>;
export type FlowEventsInput = z.input<typeof FlowEventsInputSchema>;
export type FlowEventsParsedInput = z.output<typeof FlowEventsInputSchema>;
export type FlowEventsOutput = z.infer<typeof FlowEventsOutputSchema>;
export type FlowTapeSpeedInput = z.input<typeof FlowTapeSpeedInputSchema>;
export type FlowTapeSpeedParsedInput = z.output<
  typeof FlowTapeSpeedInputSchema
>;
export type FlowTapeSpeed = z.infer<typeof FlowTapeSpeedSchema>;
export type FlowTapeSpeedBar = z.infer<typeof FlowTapeSpeedBarSchema>;
export type FlowTapeSpeedBurst = z.infer<typeof FlowTapeSpeedBurstSchema>;
export type FlowTapeSpeedRules = z.infer<typeof FlowTapeSpeedRulesSchema>;
export type FlowHedgingPressureInput = z.infer<
  typeof FlowHedgingPressureInputSchema
>;
export type FlowHedgingPressure = z.infer<typeof FlowHedgingPressureSchema>;
export type FlowHedgingPressureRules = z.infer<
  typeof FlowHedgingPressureRulesSchema
>;
export type FlowHedgingPoint = z.infer<typeof FlowHedgingPointSchema>;
export type FlowHedgingTotals = z.infer<typeof FlowHedgingTotalsSchema>;
export type FlowHedgingMinute = z.infer<typeof FlowHedgingMinuteSchema>;
export type FlowHedgingUnread = z.infer<typeof FlowHedgingUnreadSchema>;
export type FlowPutCallRatioInput = z.infer<typeof FlowPutCallRatioInputSchema>;
export type FlowPutCallRatio = z.infer<typeof FlowPutCallRatioSchema>;
export type FlowPutCallRatioRules = z.infer<typeof FlowPutCallRatioRulesSchema>;
export type FlowPutCallRatioPoint = z.infer<typeof FlowPutCallRatioPointSchema>;
export type FlowPutCallRatioDay = z.infer<typeof FlowPutCallRatioDaySchema>;
export type FlowPutCallRatioTotals = z.infer<
  typeof FlowPutCallRatioTotalsSchema
>;
export type FlowPutCallRatioMinute = z.infer<
  typeof FlowPutCallRatioMinuteSchema
>;
export type FlowStrikeHeatmapInput = z.input<
  typeof FlowStrikeHeatmapInputSchema
>;
export type FlowStrikeHeatmapParsedInput = z.output<
  typeof FlowStrikeHeatmapInputSchema
>;
export type FlowStrikeHeatmap = z.infer<typeof FlowStrikeHeatmapSchema>;
export type FlowStrikeHeatmapRules = z.infer<
  typeof FlowStrikeHeatmapRulesSchema
>;
export type FlowStrikeHeatmapSlot = z.infer<typeof FlowStrikeHeatmapSlotSchema>;
export type FlowStrikeHeatmapStrike = z.infer<
  typeof FlowStrikeHeatmapStrikeSchema
>;
export type FlowStrikeHeatmapCell = z.infer<typeof FlowStrikeHeatmapCellSchema>;
export type FlowStrikeHeatmapTotals = z.infer<
  typeof FlowStrikeHeatmapTotalsSchema
>;
export type FlowLiquidityHeatmapInput = z.input<
  typeof FlowLiquidityHeatmapInputSchema
>;
export type FlowLiquidityHeatmapParsedInput = z.output<
  typeof FlowLiquidityHeatmapInputSchema
>;
export type FlowLiquidityHeatmap = z.infer<typeof FlowLiquidityHeatmapSchema>;
export type FlowLiquidityHeatmapBubble = z.infer<
  typeof FlowLiquidityHeatmapBubbleSchema
>;
export type FlowLiquidityHeatmapCell = z.infer<
  typeof FlowLiquidityHeatmapCellSchema
>;
export type FlowLiquidityHeatmapColumn = z.infer<
  typeof FlowLiquidityHeatmapColumnSchema
>;
export type FlowLiquidityHeatmapDomLevel = z.infer<
  typeof FlowLiquidityHeatmapDomLevelSchema
>;
export type FlowLiquidityHeatmapTrade = z.infer<
  typeof FlowLiquidityHeatmapTradeSchema
>;
export type FlowLiquidityHeatmapWall = z.infer<
  typeof FlowLiquidityHeatmapWallSchema
>;
export type FlowLiquidityHeatmapIceberg = z.infer<
  typeof FlowLiquidityHeatmapIcebergSchema
>;
export type FlowLiquidityHeatmapRules = z.infer<
  typeof FlowLiquidityHeatmapRulesSchema
>;
export type FlowOffExchangeLevelsInput = z.input<
  typeof FlowOffExchangeLevelsInputSchema
>;
export type FlowOffExchangeLevelsParsedInput = z.output<
  typeof FlowOffExchangeLevelsInputSchema
>;
export type FlowOffExchangeLevels = z.infer<typeof FlowOffExchangeLevelsSchema>;
export type FlowOffExchangeBar = z.infer<typeof FlowOffExchangeBarSchema>;
export type FlowOffExchangePrint = z.infer<typeof FlowOffExchangePrintSchema>;
export type FlowOffExchangeLevel = z.infer<typeof FlowOffExchangeLevelSchema>;
export type FlowOffExchangeTotals = z.infer<typeof FlowOffExchangeTotalsSchema>;
export type FlowOffExchangeFinraWeek = z.infer<
  typeof FlowOffExchangeFinraWeekSchema
>;
export type FlowOffExchangeLevelsRules = z.infer<
  typeof FlowOffExchangeLevelsRulesSchema
>;
export type FlowLiveDomInput = z.input<typeof FlowLiveDomInputSchema>;
export type FlowLiveDomParsedInput = z.output<typeof FlowLiveDomInputSchema>;
export type FlowLiveDomStreamInput = z.input<
  typeof FlowLiveDomStreamInputSchema
>;
export type FlowLiveDomStreamParsedInput = z.output<
  typeof FlowLiveDomStreamInputSchema
>;
export type FlowLiveDomRow = z.infer<typeof FlowLiveDomRowSchema>;
export type FlowLiveDomLastTrade = z.infer<typeof FlowLiveDomLastTradeSchema>;
export type FlowLiveDomTotals = z.infer<typeof FlowLiveDomTotalsSchema>;
export type FlowLiveDomFeed = z.infer<typeof FlowLiveDomFeedSchema>;
export type FlowLiveDomRules = z.infer<typeof FlowLiveDomRulesSchema>;
export type FlowLiveDom = z.infer<typeof FlowLiveDomSchema>;
export type FlowLiveDomStreamEvent = z.infer<
  typeof FlowLiveDomStreamEventSchema
>;
export type FlowOptionBubblesInput = z.input<
  typeof FlowOptionBubblesInputSchema
>;
export type FlowOptionBubblesParsedInput = z.output<
  typeof FlowOptionBubblesInputSchema
>;
export type FlowOptionBubbles = z.infer<typeof FlowOptionBubblesSchema>;
export type FlowOptionBubblesRules = z.infer<
  typeof FlowOptionBubblesRulesSchema
>;
export type FlowOptionBubblesGap = z.infer<typeof FlowOptionBubblesGapSchema>;
export type FlowOptionBubblesPricePoint = z.infer<
  typeof FlowOptionBubblesPricePointSchema
>;
export type FlowOptionBubblesItem = z.infer<typeof FlowOptionBubblesItemSchema>;
export type FlowOptionBubblesTotals = z.infer<
  typeof FlowOptionBubblesTotalsSchema
>;
export type FlowTradeBubblesInput = z.input<typeof FlowTradeBubblesInputSchema>;
export type FlowTradeBubblesParsedInput = z.output<
  typeof FlowTradeBubblesInputSchema
>;
export type FlowTradeBubblesRules = z.infer<typeof FlowTradeBubblesRulesSchema>;
export type FlowTradeBubblesPriceRange = z.infer<
  typeof FlowTradeBubblesPriceRangeSchema
>;
export type FlowTradeBubblesCandle = z.infer<
  typeof FlowTradeBubblesCandleSchema
>;
export type FlowTradeBubble = z.infer<typeof FlowTradeBubbleSchema>;
export type FlowTradeBubblesTotals = z.infer<
  typeof FlowTradeBubblesTotalsSchema
>;
export type FlowTradeBubbles = z.infer<typeof FlowTradeBubblesSchema>;

export type FlowOptionPrintsInput = z.input<typeof FlowOptionPrintsInputSchema>;
export type FlowOptionPrintsParsedInput = z.output<
  typeof FlowOptionPrintsInputSchema
>;
export type FlowOptionTapeSummary = z.infer<typeof FlowOptionTapeSummarySchema>;
export type FlowOptionPrints = z.infer<typeof FlowOptionPrintsSchema>;
export type FlowOptionWhalesParsedInput = z.output<
  typeof FlowOptionWhalesInputSchema
>;
export type FlowOptionWhale = z.infer<typeof FlowOptionWhaleSchema>;
export type FlowOptionWhales = z.infer<typeof FlowOptionWhalesSchema>;
