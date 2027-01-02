// What: shared constants, state types, attempt helpers, and storage error tagging for flow.collect.
// Used by: packages/api/src/server/flow-collect.ts and flow-collect/*.ts.
import type {
  FlowBookSnapshotRecord,
  FlowPruneTable,
  FlowRepository,
} from "@darkfactory/db/server";

import type {
  FlowCollectOutput,
  FlowIndexOptionTicker,
  FlowOptionPrintSymbol,
  FlowSampleStatus,
  FlowSource,
  FlowSymbol,
  FlowTapeSymbol,
} from "../../contracts/flow.ts";
import type {
  MarketDepthOutput,
  MarketTicksOutput,
} from "../../contracts/market-data.ts";
import type { OptionsAnalyticsOutput } from "../../contracts/options-analytics.ts";
import type { FlowEventRow, FlowInstrument } from "../../flow/flow-features.ts";
import type {
  MarketDepthHistory,
  MarketHistoryPacing,
  MarketTape,
} from "../market-data.ts";
import type { QuantDataClient } from "../quantdata-client.ts";

/** A source is due again this many seconds after its last attempt (any status). */
export const FLOW_DUE_SECONDS: Readonly<Record<FlowSource, number>> = {
  depth: 50,
  gex: 840,
  /** Due on every run; its own ledger sets the cadence (flow-market-premium-collect.ts). */
  market_premium: 0,
  /** Due on every run; netDriftTurn alone sets the cadence, each group on alternate minutes. */
  net_drift: 0,
  /**
   * optionTurn parity sets the 2-minute live cadence (even: SPY, SPX, IWM; odd: QQQ, NDX, NVDA).
   * 50 s blocks duplicate ticks in the same minute without causing 4-minute skips on timer jitter.
   */
  options: 50,
  /**
   * Sampled ticks (one tick turn: SPY; ES and NQ read the streamed tape, FLOW_TAPE_DUE_SECONDS).
   * With the 60 s timer, 350 s gives one sample about every 360 s and stays below the starved
   * limit (410 s).
   */
  ticks: 350,
  /** About every 5 minutes: FLOW_WHALE_OI_REQUESTS contracts per run grade a day in an hour. */
  whale_oi: 290,
};
/**
 * The streamed tape of a symbol is due again this many seconds after its last read. The timer runs
 * every 60 s, so the tape is read on every run.
 */
export const FLOW_TAPE_DUE_SECONDS = 50;
/**
 * The most answers of one tape read. One answer holds at most 20,000 prints (a single second is
 * never split), so 12 answers hold more than the ring of 200,000 prints. A read that still has
 * more after them is a failed request.
 */
export const FLOW_TAPE_MAX_ANSWERS = 12;
/**
 * A tape read starts this many seconds before the minute of the last stored ok sample (twice this
 * before the present minute without one, tapeCursor). The minute that is read again heals a minute
 * that a print reached late.
 */
export const FLOW_TAPE_REREAD_SECONDS = 60;
/**
 * A tape read starts at most this many seconds before the present minute. Without the limit, the
 * first run after a collector or database outage of hours would read the whole ring in one
 * request; when that request fails, no sample is stored and each later run repeats a larger read.
 * The limit bounds the work of one run. Minutes before the limit are not read by this run: they
 * become tape gaps (flow_tape_gaps) that the catch-up reads back from the ring, one chunk per run
 * (FLOW_TAPE_CATCHUP_SECONDS).
 */
export const FLOW_TAPE_LOOKBACK_SECONDS = 600;
/** No sampled tick fetch (any sampled symbol) within this many seconds of another one. */
export const FLOW_TICKS_STAGGER_SECONDS = 110;
/**
 * Fetch ticks only while the IBKR 120 s window holds at most this many requests (of 6). A starved
 * symbol (FLOW_TICKS_STARVED_SECONDS) has a higher limit.
 */
export const FLOW_IBKR_MAX_RECENT = 2;
/**
 * A symbol whose newest tick attempt (ok, empty or unavailable) is older than this is starved and
 * stops yielding to /charts: it fetches as soon as the window has room for its two requests. Without
 * this limit a steady client (a bar backfill at 3 to 4 requests per 120 s) kept every tick sample
 * out for hours. The one tick turn (SPY) is due every 350 s and the 60 s timer starts it about
 * every 360 s, which is below 410 s, so a symbol is starved only when its normal turn was missed,
 * and it still gets a sample before /flow calls ticks stale (FLOW_STALE_SECONDS.ticks, 600 s). The
 * turn guard test of flow-collect.test.ts fails when the turns no longer fit below 410 s. A failed
 * starved fetch is an attempt too: the symbol then yields again for 410 s and does not retry every
 * minute.
 */
export const FLOW_TICKS_STARVED_SECONDS = 410;
/** The vertex-history limit (6 per 120 s) minus the two requests of one tick fetch. */
export const FLOW_IBKR_MAX_RECENT_STARVED = 4;
export const FLOW_TICKS_COUNT = 1000;
export const FLOW_DEPTH_ROWS = 10;
/** QuantData pages for the new options window of one symbol per run. */
export const FLOW_OPTION_PAGES_MAX = 6;
/**
 * QuantData pages per option ticker and run in total: the new window first, stored gaps get the
 * rest (at least 2). Parity-staggered (3 tickers on even minutes, 3 on odd): at most 24 option
 * requests per minute, inside the vertex-web QuantData budget (54 per minute, 6 reserved for
 * /charts) and the account limit (240 per 60 s).
 */
export const FLOW_OPTION_RUN_PAGES_MAX = 8;
export const FLOW_OPTION_LOOKBACK_MS = 15 * 60_000;
export const FLOW_SEED_OPTION_LOOKBACK_MS = 72 * 3_600_000;
/**
 * Retention per table. flow_minutes keeps 730 days, like deep trades and net drift, so a later
 * study can replay the futures state of every streamed session. flow_gex keeps 730 days so the gamma
 * flip of each session stays available for the forward test of the bearish put-spread rule
 * (docs/specs/strategies/bearish-put-spread.md). A rollback to a version that keeps 14 days prunes
 * the older rows.
 */
export const FLOW_RETENTION_DAYS: Readonly<Record<FlowPruneTable, number>> = {
  flow_book: 14,
  flow_book_snapshots: 7,
  flow_events: 14,
  flow_gex: 730,
  flow_large_trades: 730,
  flow_minutes: 730,
  flow_net_drift: 730,
  flow_option_gaps: 14,
  flow_option_prints: 14,
  flow_samples: 14,
  flow_tape_second_bubbles: 7,
};
/**
 * Collector calls leave 6 of the shared client's 54 starts per 60 s free; the client holds the
 * window (withCallerReserve). One uncached /charts or /stock symbol costs 5 starts (snapshot:
 * term-structure, open interest, order flow; Greek heatmap: two heat-map calls on the cached
 * term-structure; the options chain reads the cached term-structure and 24 h order flow, also
 * when it overlaps the snapshot), so one such load per 60 s always fits. A second uncached
 * symbol in the same window fits only when the collector left starts unused; requests beyond
 * the free starts are not sent, and those sections report the rate limit with a retry time.
 */
export const FLOW_QUANTDATA_CALLER_RESERVE = 6;
/** One GEX estimate sends three QuantData requests; one estimate runs per run. */
export const FLOW_GEX_REQUESTS_PER_RUN = 3;
/** One net drift read per symbol sends two requests: total and zero_dte. */
export const FLOW_NET_DRIFT_REQUESTS_PER_SYMBOL = 2;
/** Whale contracts of one run (one request each); the largest stored day has about 40. */
export const FLOW_WHALE_OI_REQUESTS = 4;
/** QuantData worst case of one source for one symbol; a source with less free starts is skipped. */
export const FLOW_QUANTDATA_SOURCE_MAX: Readonly<
  Partial<Record<FlowSource, number>>
> = {
  gex: FLOW_GEX_REQUESTS_PER_RUN,
  market_premium: 1,
  net_drift: FLOW_NET_DRIFT_REQUESTS_PER_SYMBOL,
  options: FLOW_OPTION_RUN_PAGES_MAX,
  whale_oi: FLOW_WHALE_OI_REQUESTS,
};

/** The IBKR history window of vertex-history: 6 requests per 120 s. */
export const FLOW_IBKR_LIMIT = 6;
/** The caller prunes at most once per this interval (deps.pruneDue). */
export const FLOW_PRUNE_INTERVAL_MS = 3_600_000;

export type FlowCollectDeps = Readonly<{
  now: Date;
  repository: FlowRepository;
  ticks: (instrument: FlowInstrument) => Promise<MarketTicksOutput>;
  /** One answer of the streamed tape from the exchange second `since` (no IBKR request). */
  tape: (instrument: FlowInstrument, since: number) => Promise<MarketTape>;
  /** The newest 1000 IBKR history prints of a streamed future, quotes off (one IBKR request). */
  tapeHistory: (instrument: FlowInstrument) => Promise<MarketTicksOutput>;
  depth: (instrument: FlowInstrument) => Promise<MarketDepthOutput>;
  /** Streamed L2 depth history snapshots for ES/NQ (optional; falls back to depth when absent). */
  depthHistory?: (
    instrument: FlowInstrument,
    since: number
  ) => Promise<MarketDepthHistory>;
  pacing: () => Promise<MarketHistoryPacing>;
  /** Delete rows older than the retention cutoff in this run. */
  pruneDue: boolean;
  quantData: QuantDataClient | null;
  analytics:
    | ((ticker: FlowIndexOptionTicker) => Promise<OptionsAnalyticsOutput>)
    | null;
  /** Milliseconds since the run started (the budget line). */
  elapsedMs: () => number;
  /** Optional abort signal checked between source/symbol steps. */
  signal?: AbortSignal | undefined;
}>;

export type Run = FlowCollectOutput["runs"][number];
export type Attempt = Readonly<{
  status: FlowSampleStatus;
  items: number;
  events: number;
  message: string | null;
  /** false: reported in the run output only (not due, closed, budget), not stored as a sample. */
  record: boolean;
}>;

/** State shared by the sources of one run. */
export interface RunState {
  readonly deps: FlowCollectDeps;
  readonly dryRun: boolean;
  /** true once one symbol ran its GEX estimate in this run. */
  gexDone: boolean;
  /** Newest attempt per symbol and source (stored samples). */
  readonly last: Map<string, Date>;
  /** Newest stored ok sample per symbol and source (the cursor of the streamed tape). */
  readonly lastOk: Map<string, Date>;
  pacing: MarketHistoryPacing | null | undefined;
  /** Symbol price from this run's depth or ticks (for the ES − SPX basis). */
  readonly prices: Map<FlowSymbol, number>;
  /** Operator backfill: no session or due checks, longer options look-back. */
  readonly seed: boolean;
  /** Streamed L2 book snapshots collected by depth in this run (ES/NQ), for live iceberg event correlation. */
  readonly streamedSnapshots: Map<
    FlowTapeSymbol,
    readonly FlowBookSnapshotRecord[]
  >;
}

export const sampleKey = (symbol: FlowOptionPrintSymbol, source: FlowSource) =>
  `${symbol}:${source}`;

export const notDue = (message: string): Attempt => ({
  events: 0,
  items: 0,
  message,
  record: false,
  status: "skipped",
});

export const unavailableAttempt = (message: string): Attempt => ({
  events: 0,
  items: 0,
  message: message.slice(0, 300),
  record: true,
  status: "unavailable",
});

export const failed = (error: unknown): Attempt =>
  unavailableAttempt(error instanceof Error ? error.message : "request failed");

export const secondsSince = (state: RunState, at: Date | undefined): number =>
  at === undefined
    ? Number.POSITIVE_INFINITY
    : (state.deps.now.getTime() - at.getTime()) / 1000;

export const store = async <T>(
  state: RunState,
  rows: readonly T[],
  write: (rows: readonly T[]) => Promise<number>
): Promise<number> => (state.dryRun ? rows.length : await write(rows));

export const snapshotContractName = (
  localSymbol: string | null | undefined,
  fallback: string
): string => {
  const trimmed = localSymbol?.trim() ?? "";
  return trimmed.length > 0 && trimmed.length <= 20 ? trimmed : fallback;
};

export const storeEvents = (state: RunState, events: readonly FlowEventRow[]) =>
  store(state, events, (rows) => state.deps.repository.insertEvents(rows));

/** A repository call that throws; the run names a storage failure only for these. */
export class FlowStorageError extends Error {
  readonly causeName: string;

  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : "lookup failed", { cause });
    this.name = "FlowStorageError";
    this.causeName = cause instanceof Error ? cause.name : typeof cause;
  }
}

type RepositoryMethod = (...args: unknown[]) => Promise<unknown>;

/** Every repository method (all of them return promises) rethrows its error as a FlowStorageError. */
export const storageTagged = (repository: FlowRepository): FlowRepository =>
  Object.fromEntries(
    Object.entries(repository).map(([name, method]) => [
      name,
      async (...args: unknown[]): Promise<unknown> => {
        try {
          return await Reflect.apply(
            method as RepositoryMethod,
            repository,
            args
          );
        } catch (error) {
          throw new FlowStorageError(error);
        }
      },
    ])
  ) as FlowRepository;
