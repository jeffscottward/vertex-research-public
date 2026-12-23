import type {
  MarketBarColumns,
  MarketBarsRepository,
  OpenbbRepository,
} from "@darkfactory/db/server";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import {
  type Gapper,
  type GapperFiling,
  type GapperRvol,
  IntradayPlannerSymbolSchema,
  type IntradayPlannerGappersOutput,
  type IntradayPlannerPlanOutput,
  type IntradayPlannerPlanParams,
} from "../contracts/intraday-planner.ts";
import {
  gapBucketOf,
  gapDirection,
  gapFillStatistics,
  gapRowOf,
  historyStart,
} from "../intraday-planner/gap-fill.ts";
import {
  catalystOf,
  gapperRvol,
  gapperScore,
  rankGappers,
  rvolWindow,
  strongestFirst,
} from "../intraday-planner/gappers.ts";
import { orbStatistics } from "../intraday-planner/opening-range.ts";
import {
  closeMinuteOf,
  type IntradaySession,
  intradaySessions,
  type PlannerBar,
} from "../intraday-planner/sessions.ts";
import {
  barsUntil,
  lastPriceAt,
  type PlannerClock,
  plannerClock,
  type SessionGap,
  sessionGap,
  todayPlan,
} from "../intraday-planner/today.ts";
import {
  plannerBarsFromYahoo,
  plannerChartUrl,
  type PlannerYahooRange,
} from "../intraday-planner/yahoo-chart.ts";
import { describe8kItems, selectNewsSymbols } from "../market-news.ts";
import { waitAtMost } from "./bounded-wait.ts";
import type { ApiContext } from "./context.ts";
import type { DeployStatusConfig } from "./deploy-status.ts";
import { columnsFor } from "./instant-backtest.ts";
import {
  loadNewsFeeds,
  type MarketNewsOptions,
  mapWithConcurrency,
  NO_SEC_FILER_REASON,
  type TickerFeeds,
} from "./market-news.ts";
import {
  historyFetchedAt,
  historyInstrument,
  IBKR_DEFERRED_REASON,
  IBKR_PACING,
  LIVE_HISTORY_TIMEOUT_MS,
  loadMergedBars,
  newYorkTime,
  windowFillBefore,
} from "./merged-bars.ts";
import { requireOperator } from "./operator-access.ts";
import { fetchBoundedJson } from "./research-lenses.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";

// Intraday planner procedures (intradayPlanner.*), operator only and read-only. Daily gap statistics
// read stored 1d bars. Opening-range statistics read stored 1m bars where a series exists, and live
// 5-minute bars for the newest sessions: IBKR first, Yahoo when IBKR cannot serve and for the
// sessions before IBKR's first bar. The gapper list quotes the watchlist from Yahoo, because the
// history service allows two IBKR requests a minute; those two go to the premarket volume of the
// largest gappers, which Yahoo does not have. No order path.

const YAHOO_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) vertex-research/intraday-planner";
const YAHOO_MAX_BYTES = 4 * 1024 * 1024;
const YAHOO_TIMEOUT_MS = 8000;
const QUOTE_CONCURRENCY = 4;
/** Calendar days of live 5-minute bars: two IBKR pages, the same window as Yahoo's 60d. */
const LIVE_DAYS = 60;
const IBKR_PAGE = "31 D";
/** Stored 1-minute history used for the opening-range statistics. */
const STORED_INTRADAY_YEARS = 2;
const GAPPER_FILL_YEARS = 5;
/** Opening-range length that names the phase of the gapper list. */
const GAPPER_RANGE_MINUTES = 15;
const IBKR_RVOL_READS = 2;
const SHOWN_ITEMS = 3;
const FILINGS_READ = 10;
const CATALYST_FORMS = ["8-K", "8-K/A"] as const;
/**
 * Live bars are reused for the IBKR pacing window, also while the first read still runs: a settings
 * change or a refresh would otherwise find no IBKR slot and switch to another source.
 */
const LIVE_CACHE_MS = IBKR_PACING.windowMs;
/** Longest wait on a read that another request started (two IBKR pages, then Yahoo). */
const SHARED_READ_WAIT_MS = 40_000;
const LIVE_CACHE_ENTRIES = 8;

export type IntradayPlannerOptions = Pick<MarketNewsOptions, "fetch" | "now">;

let plannerOptions: IntradayPlannerOptions = {};
export const setIntradayPlannerOptionsForTesting = (
  options: IntradayPlannerOptions
): void => {
  plannerOptions = options;
  liveCache.clear();
};

const currentTime = (): Date => (plannerOptions.now ?? (() => new Date()))();
const fetchOption = () =>
  plannerOptions.fetch === undefined ? {} : { fetch: plannerOptions.fetch };

type LiveBars = Readonly<{
  /** The bars describe the market up to this instant. */
  asOf: Date;
  bars: readonly PlannerBar[];
}>;
type LiveResult =
  | Readonly<{ ok: true; live: LiveBars }>
  | Readonly<{ ok: false; reason: string }>;

type CachedRead = Readonly<{ until: number; result: Promise<LiveResult> }>;
const liveCache = new Map<string, CachedRead>();

const fetchYahooBars = async (
  symbol: string,
  range: PlannerYahooRange
): Promise<PlannerBar[]> => {
  const bars = plannerBarsFromYahoo(
    await fetchBoundedJson(
      {
        headers: { "user-agent": YAHOO_USER_AGENT },
        label: "Yahoo chart",
        maxBytes: YAHOO_MAX_BYTES,
        url: plannerChartUrl(symbol, range),
      },
      { ...fetchOption(), timeoutMs: YAHOO_TIMEOUT_MS }
    )
  );
  if (bars === null) throw new Error("Yahoo has no bars for this symbol");
  return bars;
};

const reasonOf = (error: unknown): string => (error as Error).message;

/** 5-minute bars with extended hours: IBKR first, then `yahoo` (never asked when null). */
const loadLiveBars = async (
  symbol: string,
  config: DeployStatusConfig | null,
  now: Date,
  pages: number,
  yahoo: (() => Promise<PlannerBar[]>) | null
): Promise<LiveResult> => {
  const instrument = historyInstrument(symbol);
  try {
    const merged = await loadMergedBars<PlannerBar>({
      config,
      fillBefore: windowFillBefore(now, LIVE_DAYS).toISOString(),
      fromIbkr: ({ c, h, l, o, t, v }) =>
        Math.min(o, h, l, c) <= 0
          ? null
          : { c, h, l, o, source: "ibkr", t: t * 1000, v: v ?? 0 },
      ibkrOnly: yahoo === null,
      keyOf: (bar) => new Date(bar.t).toISOString(),
      options: {
        ...fetchOption(),
        // The pacing slot starts when IBKR is asked, which can be long after the request began.
        now: currentTime,
        timeoutMs: LIVE_HISTORY_TIMEOUT_MS,
      },
      pages,
      rejectStale: true,
      request:
        instrument === null
          ? null
          : {
              ...instrument,
              barSize: "5 mins",
              duration: IBKR_PAGE,
              useRTH: false,
            },
      site: "intraday-planner",
      yahoo: yahoo ?? (async () => []),
    });
    // loadMergedBars gives a reason exactly when it has no IBKR bar, and an empty Yahoo read throws.
    if (merged.bars.length === 0)
      return {
        ok: false,
        reason:
          merged.ibkrError === IBKR_DEFERRED_REASON
            ? "IBKR allows two history requests a minute; refresh later"
            : String(merged.ibkrError),
      };
    const asOf = new Date(
      Math.min(
        now.getTime(),
        merged.history === null
          ? now.getTime()
          : historyFetchedAt(merged.history).getTime()
      )
    );
    return { live: { asOf, bars: barsUntil(merged.bars, asOf) }, ok: true };
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
  }
};

/** One read per key and pacing window, shared while it runs. A failed read is not kept. */
const sharedRead = async (
  key: string,
  now: Date,
  load: () => Promise<LiveResult>
): Promise<LiveResult> => {
  const hit = liveCache.get(key);
  if (hit !== undefined && now.getTime() < hit.until) {
    const waited = await waitAtMost(hit.result, SHARED_READ_WAIT_MS);
    if (!waited.timedOut) return waited.value;
  }
  const entry = {
    result: load(),
    until: currentTime().getTime() + LIVE_CACHE_MS,
  };
  liveCache.delete(key);
  const [oldest] = liveCache.keys();
  if (liveCache.size >= LIVE_CACHE_ENTRIES && oldest !== undefined)
    liveCache.delete(oldest);
  liveCache.set(key, entry);
  const result = await entry.result;
  if (!result.ok && liveCache.get(key) === entry) liveCache.delete(key);
  return result;
};

const storedBars = (columns: MarketBarColumns, from: number): PlannerBar[] => {
  const bars: PlannerBar[] = [];
  for (const [index, t] of columns.t.entries()) {
    if (t < from) continue;
    const volume = columns.v?.[index] ?? 0;
    bars.push({
      c: columns.c[index] as number,
      h: columns.h[index] as number,
      l: columns.l[index] as number,
      o: columns.o[index] as number,
      source: "stored",
      t,
      v: Number.isNaN(volume) ? 0 : volume,
    });
  }
  return bars;
};

/** Stored sessions before the first live session, then the live ones. */
const joinSessions = (
  stored: readonly IntradaySession[],
  live: readonly IntradaySession[]
): IntradaySession[] => {
  const first = live[0]?.day;
  return [
    ...stored.filter((session) => first === undefined || session.day < first),
    ...live,
  ];
};

type Failures = Readonly<
  Record<
    "NOT_FOUND" | "STORAGE_ERROR",
    (options?: { message?: string }) => Error
  >
>;

const BAR_READ_FAILED =
  "Bar storage: the read of the stored bars failed; no plan was made; retry";

const readStored = async (
  repository: MarketBarsRepository,
  symbol: string,
  timeframe: "1d" | "1m"
): Promise<Readonly<{ columns: MarketBarColumns; source: string }> | null> => {
  const series = await repository.getSeries(symbol, timeframe);
  if (series === null) return null;
  const { columns } = await columnsFor(repository, series);
  return { columns, source: series.source };
};

const buildPlan = async (
  context: ApiContext,
  input: IntradayPlannerPlanParams,
  failures: Failures
): Promise<IntradayPlannerPlanOutput> => {
  const repository = context.repositories.marketBars;
  if (repository === undefined)
    throw failures.STORAGE_ERROR({
      message: storageNotConfiguredMessage("Bar"),
    });
  const now = currentTime();
  const { symbol } = input;
  let daily: Awaited<ReturnType<typeof readStored>>;
  let minute: Awaited<ReturnType<typeof readStored>>;
  try {
    daily = await readStored(repository, symbol, "1d");
    minute = daily === null ? null : await readStored(repository, symbol, "1m");
  } catch {
    throw failures.STORAGE_ERROR({ message: BAR_READ_FAILED });
  }
  if (daily === null) throw failures.NOT_FOUND();
  const config = context.marketHistory ?? null;
  const result = await sharedRead(`plan:${symbol}`, now, () =>
    loadLiveBars(symbol, config, now, 2, () => fetchYahooBars(symbol, "plan"))
  );
  const asOf = result.ok ? result.live.asOf : now;
  const clock = plannerClock(asOf, input.rangeMinutes);
  const gapFill = gapFillStatistics(
    daily.columns,
    historyStart(now, input.years),
    clock.day
  );
  if (gapFill === null)
    throw failures.NOT_FOUND({
      message: "The stored daily bars hold no session of the chosen history",
    });
  const stored =
    minute === null
      ? []
      : intradaySessions(
          storedBars(
            minute.columns,
            Date.parse(historyStart(now, STORED_INTRADAY_YEARS))
          )
        );
  const live = result.ok ? intradaySessions(result.live.bars) : [];
  const sessions = joinSessions(stored, live);
  return {
    asOf,
    gapFill: { ...gapFill, source: daily.source },
    intraday: orbStatistics(sessions, input, clock.day),
    symbol,
    today: result.ok
      ? todayPlan(live, clock, gapFill.rows, input, asOf)
      : { reason: result.reason, status: "missing" },
  };
};

type Quote = Readonly<{
  symbol: string;
  gap: SessionGap;
  sessions: readonly IntradaySession[];
}>;
type QuoteResult =
  | Readonly<{ ok: true; quote: Quote }>
  | Readonly<{ ok: false; symbol: string; reason: string }>;

const quoteOf = async (
  symbol: string,
  clock: PlannerClock,
  now: Date
): Promise<QuoteResult> => {
  if (!IntradayPlannerSymbolSchema.safeParse(symbol).success)
    return { ok: false, reason: "Not a US stock or ETF ticker", symbol };
  try {
    const sessions = intradaySessions(
      barsUntil(await fetchYahooBars(symbol, "gappers"), now)
    );
    const gap = sessionGap(sessions, clock);
    return gap.ok
      ? { ok: true, quote: { gap: gap.gap, sessions, symbol } }
      : { ok: false, reason: gap.reason, symbol };
  } catch (error) {
    return { ok: false, reason: reasonOf(error), symbol };
  }
};

/** Relative volume of an IBKR read; a copy from before 04:00 still describes the day before. */
const ibkrVolume = (result: LiveResult, clock: PlannerClock): GapperRvol => {
  if (!result.ok) return { reason: result.reason, status: "missing" };
  const readClock = plannerClock(result.live.asOf, GAPPER_RANGE_MINUTES);
  return readClock.day === clock.day
    ? gapperRvol(intradaySessions(result.live.bars), readClock, "ibkr")
    : { reason: `No IBKR bars for ${clock.day} yet`, status: "missing" };
};

/**
 * Relative volume per symbol: Yahoo after the open. Before it, IBKR for the two largest gappers;
 * the other symbols keep the reason there is none.
 */
const relativeVolumes = async (
  quotes: readonly Quote[],
  clock: PlannerClock,
  config: DeployStatusConfig | null,
  now: Date
): Promise<ReadonlyMap<string, GapperRvol>> => {
  const premarket = rvolWindow(clock).basis === "premarket";
  const largest = [...quotes]
    .sort((a, b) => Math.abs(b.gap.gapPct) - Math.abs(a.gap.gapPct))
    .slice(0, premarket ? IBKR_RVOL_READS : 0);
  const volumes = new Map(
    quotes.map((quote) => [
      quote.symbol,
      gapperRvol(quote.sessions, clock, "yahoo"),
    ])
  );
  for (const { symbol } of largest) {
    const result = await sharedRead(`rvol:${symbol}`, now, () =>
      loadLiveBars(symbol, config, now, 1, null)
    );
    volumes.set(symbol, ibkrVolume(result, clock));
  }
  return volumes;
};

/** The stock's own fill rate for a gap of this size, from stored daily bars. */
const gapperFill = async (
  repository: MarketBarsRepository | undefined,
  { gap, symbol }: Quote,
  clock: PlannerClock,
  now: Date
): Promise<Gapper["fill"]> => {
  const bucket = gapBucketOf(gap.gapPct);
  const series = await repository?.getSeries(symbol, "1d");
  if (repository === undefined || !series || bucket === null) return null;
  // Read past the instant backtest's cache: it holds four series, and a list would empty it.
  const statistics = gapFillStatistics(
    await repository.loadColumns(series.id),
    historyStart(now, GAPPER_FILL_YEARS),
    clock.day
  );
  const row = gapRowOf(statistics?.rows ?? [], gap.gapPct);
  return row === null
    ? null
    : { bucket, count: row.count, rate: row.filledSameDay };
};

type Window = Readonly<{ since: Date; until: Date; from: string; to: string }>;

const NO_FILER_ERROR = `filings: ${NO_SEC_FILER_REASON}`;
const FILINGS_FAILED = /^filings: /u;

/** Stored OpenBB 8-K filings of the window's days, for a stock whose live EDGAR read failed. */
const storedFilings = async (
  repository: OpenbbRepository | undefined,
  symbol: string,
  window: Window
): Promise<GapperFiling[]> => {
  const rows =
    (await repository?.secFilings(symbol, FILINGS_READ, CATALYST_FORMS)) ?? [];
  return rows
    .filter(
      (row) => row.filingDate >= window.from && row.filingDate <= window.to
    )
    .map((row) => ({
      dateOnly: true,
      filedAt: new Date(`${row.filingDate}T00:00:00Z`),
      items: describe8kItems(row.description),
      source: "openbb",
      title: `${symbol} filed a ${row.formType}`,
      url: row.url,
    }));
};

const attempt = async <T>(
  label: string,
  read: Promise<T>,
  fallback: T
): Promise<Readonly<{ value: T; errors: string[] }>> => {
  try {
    return { errors: [], value: await read };
  } catch {
    return { errors: [`${label}: database request failed`], value: fallback };
  }
};

/** Prior close to now, or to the session's close once it has finished. */
const catalystWindow = (clock: PlannerClock, now: Date): Window => ({
  from: clock.priorDay,
  since: newYorkTime(clock.priorDay, closeMinuteOf(clock.priorDay)),
  to: clock.day,
  until: clock.phase === "closed" ? newYorkTime(clock.day, clock.minute) : now,
});

const buildGapper = async (
  context: ApiContext,
  quote: Quote,
  news: TickerFeeds,
  rvol: GapperRvol,
  clock: PlannerClock,
  now: Date
): Promise<Gapper> => {
  const window = catalystWindow(clock, now);
  const inWindow = (at: Date): boolean =>
    at >= window.since && at <= window.until;
  const live = news.filings
    .filter((filing) => inWindow(filing.filedAt))
    .map(
      ({ filedAt, items, title, url }): GapperFiling => ({
        dateOnly: false,
        filedAt,
        items,
        source: "edgar",
        title,
        url,
      })
    );
  const failed = [
    ...news.errors.filter((error) => error !== NO_FILER_ERROR),
    ...news.skipped.map((source) => `${source}: no answer on this load`),
  ];
  const [stored, fill] = await Promise.all([
    attempt(
      "stored filings",
      failed.some((error) => FILINGS_FAILED.test(error))
        ? storedFilings(context.repositories.openbb, quote.symbol, window)
        : Promise.resolve([]),
      []
    ),
    attempt(
      "stored daily bars",
      gapperFill(context.repositories.marketBars, quote, clock, now),
      null
    ),
  ]);
  const filings = [...live, ...stored.value];
  const headlines = news.headlines.filter((headline) =>
    inWindow(headline.publishedAt)
  );
  // A date-only filing is scored only when its whole day is in the window. The prior day may mean
  // before that day's close, and the day of a finished session may mean after its close.
  const dated = filings.filter(({ dateOnly, filedAt }) => {
    const day = filedAt.toISOString().slice(0, 10);
    return (
      !dateOnly ||
      (day > window.from && (clock.phase !== "closed" || day < window.to))
    );
  });
  const catalyst = catalystOf(dated, headlines, failed.length > 0);
  const { gapPct, openIndicated, priorClose, session } = quote.gap;
  return {
    catalyst,
    direction: gapDirection(gapPct),
    filings: filings.slice(0, SHOWN_ITEMS),
    fill: fill.value,
    gapPct,
    headlines: strongestFirst(headlines).slice(0, SHOWN_ITEMS),
    lastAt: lastPriceAt(session, now),
    lastPrice: session.last.c,
    openIndicated,
    priorClose,
    rvol,
    sourceErrors: [...failed, ...stored.errors, ...fill.errors],
    symbol: quote.symbol,
    ...gapperScore(gapPct, rvol, catalyst),
  };
};

const buildGappers = async (
  context: ApiContext,
  symbols: readonly string[],
  minGapPct: number,
  now: Date
): Promise<
  Pick<
    IntradayPlannerGappersOutput,
    "asOf" | "day" | "gappers" | "phase" | "quoteErrors" | "scanned"
  >
> => {
  const clock = plannerClock(now, GAPPER_RANGE_MINUTES);
  const config = context.marketHistory ?? null;
  const results = await mapWithConcurrency(
    symbols,
    QUOTE_CONCURRENCY,
    (symbol) => quoteOf(symbol, clock, now)
  );
  const quotes = results.flatMap((result) =>
    result.ok && Math.abs(result.quote.gap.gapPct) >= minGapPct
      ? [result.quote]
      : []
  );
  const [volumes, news] = await Promise.all([
    relativeVolumes(quotes, clock, config, now),
    loadNewsFeeds(
      quotes.map((quote) => quote.symbol),
      { ...plannerOptions, marketHistory: config }
    ),
  ]);
  const gappers = await Promise.all(
    quotes.map((quote, index) =>
      buildGapper(
        context,
        quote,
        news[index] as TickerFeeds,
        volumes.get(quote.symbol) as GapperRvol,
        clock,
        now
      )
    )
  );
  return {
    asOf: now,
    day: clock.day,
    gappers: rankGappers(gappers),
    phase: clock.phase,
    quoteErrors: results.flatMap((result) =>
      result.ok ? [] : [{ reason: result.reason, symbol: result.symbol }]
    ),
    scanned: symbols.length,
  };
};

const api = implement(appContract).$context<ApiContext>();

const plan = api.intradayPlanner.plan
  .use(requireOperator)
  .handler(({ context, errors, input }) =>
    buildPlan(context, input, errors as unknown as Failures)
  );

const gappers = api.intradayPlanner.gappers
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    const failures = errors as unknown as Failures;
    const repository = context.repositories.watchlist;
    if (repository === undefined)
      throw failures.STORAGE_ERROR({
        message: storageNotConfiguredMessage("Watchlist"),
      });
    let items: Awaited<ReturnType<typeof repository.listByUser>>;
    try {
      items = await repository.listByUser(context.principal.userId);
    } catch {
      throw failures.STORAGE_ERROR({
        message:
          "Watchlist storage: the read failed; no gapper was ranked; retry",
      });
    }
    return {
      ...(await buildGappers(
        context,
        selectNewsSymbols(items),
        input.minGapPct,
        currentTime()
      )),
      watchlistSize: items.length,
    };
  });

export const intradayPlannerRouter = { gappers, plan };
