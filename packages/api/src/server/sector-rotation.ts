import type {
  SectorRotationPointRecord,
  SectorRotationRepository,
} from "@darkfactory/db/server";
import type { NotificationFetch } from "@darkfactory/notifications/server";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import {
  SECTOR_ROTATION_BENCHMARK,
  SECTOR_ROTATION_HISTORY_DAYS,
  SECTOR_ROTATION_MAX_POINTS,
  SECTOR_ROTATION_SECTORS,
  SECTOR_ROTATION_SNAPSHOT_MAX_TRANSITIONS,
  SECTOR_ROTATION_SNAPSHOT_VERSION,
  type SectorRotationAlert,
  type SectorRotationMapOutput,
  type SectorRotationPoint,
  type SectorRotationQuadrant,
  type SectorRotationSeries,
  type SectorRotationSnapshotSector,
  type SectorRotationTimeframe,
  type SectorRotationTransition,
  STAPLES_RELATIVE_REASON_MAX,
  STAPLES_RELATIVE_SYMBOL,
  type StaplesRelative,
} from "../contracts/sector-rotation.ts";
import {
  type ClosePoint,
  computeTimeframePoints,
  daysBefore,
  isWeekComplete,
  latestOf,
  quadrantChanges,
  SECTOR_ROTATION_PARAMS,
} from "../sector-rotation.ts";
import { newYorkClock } from "../signal-alerts.ts";
import { staplesRelative } from "../staples-relative.ts";
import type { ApiContext } from "./context.ts";
import type { DeployStatusConfig, DeployStatusFetch } from "./deploy-status.ts";
import type { PriceAlertsNtfyConfig } from "./service-config.ts";
import {
  DAILY_HISTORY_DURATION,
  FallbackFailure,
  historyDate,
  historyFetchedAt,
  historyInstrument,
  LIVE_HISTORY_TIMEOUT_MS,
  loadMergedBars,
  sessionRunning,
  settle,
  windowFillBefore,
} from "./merged-bars.ts";
import { requireOperator } from "./operator-access.ts";
import { sendPriceAlertsNtfy } from "./price-alerts-ntfy.ts";
import { fetchDailyBars } from "./yahoo-daily-closes.ts";

// Sector rotation procedures (sectorRotation.*). Operator-only. collect (scheduler, operator agent
// write key) reads five years of daily adjusted closes for SPY and the 11 sector ETFs, stores daily
// and weekly points for every computed date, and records one insert-once alert per daily entry into
// leading or lagging; only a newly recorded alert is sent to the price alert ntfy destination. map
// reads the stored sector points, or computes a custom list on request (two years of bars, 10-minute
// in-process cache). The daily stored map also carries Staples vs S&P 500 (12 months), from XLP and
// SPY closes read on request (two years; kept 10 minutes, or 60 seconds after a failed read).
// snapshot is the versioned research input. Research only: no order path.
// Closes: IBKR ADJUSTED_LAST history first, Yahoo adjusted closes for days before IBKR's first bar.
// collect takes one source per run: IBKR for all 12 symbols (waiting for the service pacing) or Yahoo
// for all when any symbol fails. map is a view: IBKR within merged-bars.ts's per-isolate budget, Yahoo
// for the symbols IBKR could not serve at once.

const api = implement(appContract).$context<ApiContext>();

const FETCH_CONCURRENCY = 4;
const COLLECT_RANGE = "5y" as const;
const MAP_RANGE = "2y" as const;
const RANGE_DAYS = { "2y": 730, "5y": 1826 } as const;
const MAP_CACHE_TTL_MS = 10 * 60_000;
const MAP_CACHE_MAX_ENTRIES = 50;
/** Extra days read before the 12-month window, so a short collection gap still has a map. */
const STORED_LOOKBACK_MARGIN_DAYS = 31;
const ALERT_QUADRANTS: readonly SectorRotationQuadrant[] = [
  "leading",
  "lagging",
];
const NOTIFICATION_TITLE = "Vertex sector rotation";
const ALL_DATES = "0000-01-01";
/** Calendar days a new Leading or Lagging streak may be old and still be alerted (missed runs). */
const ALERT_LOOKBACK_DAYS = 7;

export type SectorRotationOptions = Readonly<{
  /** Yahoo chart and IBKR history fetch. */
  fetch?: DeployStatusFetch;
  /** ntfy publish fetch. */
  notify?: NotificationFetch;
  now?: () => Date;
}>;

let options: SectorRotationOptions = {};
const mapCache = new Map<
  string,
  Readonly<{ at: number; value: SectorRotationMapOutput }>
>();
/** The last Staples vs S&P 500 readout and how long it is kept (complete or read_failed). */
let staplesCache: Readonly<{
  at: number;
  ttlMs: number;
  value: StaplesRelative;
}> | null = null;

/** Replaces the fetch, ntfy and clock seams and clears the map cache. */
export const setSectorRotationOptionsForTesting = (
  next: SectorRotationOptions
): void => {
  options = next;
  mapCache.clear();
  staplesCache = null;
  yahooNames.clear();
};

const sectorNames: ReadonlyMap<string, string> = new Map(
  SECTOR_ROTATION_SECTORS.map((sector) => [sector.symbol, sector.name])
);
const SECTOR_SYMBOLS = SECTOR_ROTATION_SECTORS.map((sector) => sector.symbol);

type Failures = Readonly<{
  FORBIDDEN: (options?: { message?: string }) => Error;
  NOT_FOUND: (options?: { message?: string }) => Error;
  STORAGE_ERROR: (options?: { message?: string }) => Error;
  UNAVAILABLE: (options?: { message?: string }) => Error;
}>;

type SymbolError = Readonly<{ symbol: string; reason: string }>;

/** Merged IBKR and Yahoo closes of one symbol, or why there are none. */
type BarsResult =
  | Readonly<{
      ok: true;
      bars: Readonly<{ closes: ClosePoint[]; name: string | null }>;
    }>
  | Readonly<{ ok: false; reason: string; unknown: boolean }>;

type CloseRange = typeof COLLECT_RANGE | typeof MAP_RANGE;

// The last Yahoo display name per symbol: an IBKR read keeps it (never IBKR's contract name). One
// short entry per symbol the operator has mapped; cleared with the test seam.
const yahooNames = new Map<string, string | null>();

/** Yahoo's name when Yahoo was read (remembered), else the last Yahoo name, else the symbol. */
const stableName = (
  symbol: string,
  yahoo: BarsResult | null
): string | null => {
  if (yahoo?.ok !== true) return yahooNames.get(symbol) ?? symbol;
  yahooNames.set(symbol, yahoo.bars.name);
  return yahoo.bars.name;
};

type CloseRead = Readonly<{ result: BarsResult; ibkr: boolean }>;

/**
 * Daily adjusted closes of one symbol: IBKR ADJUSTED_LAST first, Yahoo for the whole range when IBKR
 * fails or has no request slot, and Yahoo for the days before IBKR's first bar when IBKR starts late.
 * Both are adjusted back from the newest close, so the seam has no adjustment step. An IBKR daily bar
 * whose session was still running when the service fetched it is dropped (as Yahoo's live bar is). A
 * Yahoo failure is the symbol's result. The display name is stableName's, never IBKR's contract
 * name. `scheduled`: a collect run that may
 * wait for the service pacing and never reads Yahoo for the whole series (collectCloses decides).
 */
const fetchCloses = async (
  symbol: string,
  range: CloseRange,
  config: DeployStatusConfig | null,
  scheduled = false
): Promise<CloseRead> => {
  const now = clock();
  const instrument = historyInstrument(symbol);
  let read: BarsResult | null = null;
  let ibkr = false;
  const result = await settle(async (): Promise<BarsResult> => {
    const merged = await loadMergedBars<ClosePoint>({
      config,
      fillBefore: historyDate(
        windowFillBefore(now, RANGE_DAYS[range]).getTime() / 1000
      ),
      fromIbkr: (bar, history) => {
        const date = historyDate(bar.t);
        return sessionRunning(date, historyFetchedAt(history)) || bar.c <= 0
          ? null
          : { close: bar.c, date };
      },
      ibkrOnly: scheduled,
      keyOf: (point) => point.date,
      offline: scheduled,
      options: {
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        now: clock,
        ...(scheduled
          ? {
              maxPacedWaitMs: COLLECT_MAX_PACED_WAIT_MS,
              pacedRetries: 1,
              timeoutMs: COLLECT_REQUEST_TIMEOUT_MS,
              unavailableRetries: 0,
            }
          : { timeoutMs: LIVE_HISTORY_TIMEOUT_MS }),
      },
      rejectStale: scheduled,
      request:
        instrument?.secType === "STK"
          ? {
              ...instrument,
              barSize: "1 day",
              duration: DAILY_HISTORY_DURATION[range],
              whatToShow: "ADJUSTED_LAST",
            }
          : null,
      site: "sector-rotation",
      yahoo: async () => {
        const fetched = await fetchDailyBars(symbol, range, {
          ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        });
        read = fetched;
        if (!fetched.ok) throw new FallbackFailure(fetched.reason, fetched);
        return fetched.bars.closes;
      },
    });
    const nyDay = newYorkClock(now).day;
    const fetchedBeforeClose =
      scheduled &&
      merged.history !== null &&
      !sessionRunning(nyDay, now) &&
      sessionRunning(nyDay, historyFetchedAt(merged.history));
    ibkr = merged.history !== null && !fetchedBeforeClose;
    const yahoo = read as BarsResult | null;
    return {
      bars: {
        closes: merged.bars,
        name: stableName(symbol, yahoo),
      },
      ok: true,
    };
  });
  return { ibkr, result };
};

/** Bars for each symbol, a few requests at a time. */
const fetchAllBars = async (
  symbols: readonly string[],
  range: CloseRange,
  // context.marketHistory: absent means not configured.
  config: DeployStatusConfig | null | undefined,
  signal?: AbortSignal | undefined
): Promise<Map<string, BarsResult>> => {
  const out = new Map<string, BarsResult>();
  for (let start = 0; start < symbols.length; start += FETCH_CONCURRENCY) {
    if (signal?.aborted === true) {
      throw new SectorRotationCollectError("Collection aborted");
    }
    const batch = symbols.slice(start, start + FETCH_CONCURRENCY);
    const results = await Promise.all(
      batch.map((symbol) => fetchCloses(symbol, range, config ?? null))
    );
    batch.forEach((symbol, index) => {
      out.set(symbol, (results[index] as CloseRead).result);
    });
  }
  return out;
};

// collect and IBKR pacing (the service allows 6 requests per 120 s, >= 10 s apart): 12 cold symbols take
// about 175-190 s, because the 7th waits for the first request's 120 s window (a 429 with retry_after of
// about 66 s). Each symbol: one request (20 s timeout), at most one paced wait (70 s), one retry (20 s).
// A symbol starts only when its worst case still ends inside the IBKR budget; the scheduler unit allows
// 600 s (TimeoutStartSec), which leaves room for the Yahoo fallback, storage and notifications.
const COLLECT_REQUEST_TIMEOUT_MS = 20_000;
const COLLECT_MAX_PACED_WAIT_MS = 70_000;
const COLLECT_SYMBOL_WORST_MS =
  2 * COLLECT_REQUEST_TIMEOUT_MS + COLLECT_MAX_PACED_WAIT_MS;
const COLLECT_IBKR_BUDGET_MS = 400_000;

/**
 * The closes of one collect run from one source: IBKR for every symbol (one at a time, waiting for the
 * service pacing, see COLLECT_SYMBOL_WORST_MS), or Yahoo for every symbol when IBKR is not configured,
 * any symbol fails or the next symbol's worst case would end past COLLECT_IBKR_BUDGET_MS,
 * so stored points never mix sources within a run.
 */
const collectCloses = async (
  symbols: readonly string[],
  config: DeployStatusConfig | null | undefined,
  signal?: AbortSignal | undefined
): Promise<Map<string, BarsResult>> => {
  if (config === null || config === undefined)
    return fetchAllBars(symbols, COLLECT_RANGE, null, signal);
  const started = clock().getTime();
  const out = new Map<string, BarsResult>();
  for (const symbol of symbols) {
    if (signal?.aborted === true) {
      throw new SectorRotationCollectError("Collection aborted");
    }
    const read =
      clock().getTime() - started + COLLECT_SYMBOL_WORST_MS >
      COLLECT_IBKR_BUDGET_MS
        ? null
        : await fetchCloses(symbol, COLLECT_RANGE, config, true);
    if (read?.ibkr !== true)
      return fetchAllBars(symbols, COLLECT_RANGE, null, signal);
    out.set(symbol, read.result);
  }
  return out;
};

const repositoryFor = (
  context: ApiContext,
  failures: Failures
): SectorRotationRepository => {
  const repository = context.repositories.sectorRotation;
  if (repository === undefined) {
    throw failures.STORAGE_ERROR({
      message:
        "Sector rotation storage is not configured on this server; ask the operator",
    });
  }
  return repository;
};

const clock = (): Date => (options.now ?? (() => new Date()))();

/** The fixed-format alert line sent to ntfy and printed by the scheduler. */
export const sectorRotationAlertLine = (
  transition: SectorRotationTransition,
  point: SectorRotationPoint
): string =>
  `Sector rotation: ${transition.symbol}${transition.name === null ? "" : ` (${transition.name})`} entered ${transition.to.slice(0, 1).toUpperCase()}${transition.to.slice(1)} on ${transition.date} (latest ratio ${point.ratio.toFixed(1)}, momentum ${point.momentum.toFixed(1)}). Research only.`;

type StoredWindow = Readonly<{
  asOf: string;
  computedAt: Date;
  bySymbol: ReadonlyMap<string, SectorRotationPoint[]>;
}>;

/**
 * Stored sector points of the 12 months before the newest stored date. Null when nothing was
 * stored in the last 13 months.
 */
const loadStoredWindow = async (
  repository: SectorRotationRepository,
  timeframe: SectorRotationTimeframe
): Promise<StoredWindow | null> => {
  const today = clock().toISOString().slice(0, 10);
  const records = await repository.listPoints({
    fromDate: daysBefore(
      today,
      SECTOR_ROTATION_HISTORY_DAYS + STORED_LOOKBACK_MARGIN_DAYS
    ),
    symbols: SECTOR_SYMBOLS,
    timeframe,
  });
  const first = records[0];
  if (first === undefined) return null;
  let asOf = first.date;
  let computedAt = first.computedAt;
  for (const record of records) {
    if (record.date > asOf) asOf = record.date;
    if (record.computedAt > computedAt) computedAt = record.computedAt;
  }
  const fromDate = daysBefore(asOf, SECTOR_ROTATION_HISTORY_DAYS);
  const bySymbol = new Map<string, SectorRotationPoint[]>();
  for (const record of records) {
    if (record.date < fromDate) continue;
    const points = bySymbol.get(record.symbol) ?? [];
    points.push({
      date: record.date,
      momentum: record.momentum,
      quadrant: record.quadrant,
      ratio: record.ratio,
    });
    bySymbol.set(record.symbol, points);
  }
  return { asOf, bySymbol, computedAt };
};

type SectorPoints = Readonly<{
  /** The newest daily date over every sector; undefined when no sector has points. */
  asOf: string | undefined;
  daily: ReadonlyMap<string, SectorRotationPoint[]>;
  fetchErrors: SymbolError[];
  records: Readonly<
    Record<SectorRotationTimeframe, SectorRotationPointRecord[]>
  >;
}>;

/** Daily and weekly points of every fetched sector, for every computed date. */
const computeSectorPoints = (
  fetched: ReadonlyMap<string, BarsResult>,
  benchmark: readonly ClosePoint[],
  now: Date
): SectorPoints => {
  const fetchErrors: SymbolError[] = [];
  const daily = new Map<string, SectorRotationPoint[]>();
  const records: Record<SectorRotationTimeframe, SectorRotationPointRecord[]> =
    { daily: [], weekly: [] };
  let asOf: string | undefined;
  for (const symbol of SECTOR_SYMBOLS) {
    const result = fetched.get(symbol) as BarsResult;
    if (!result.ok) {
      fetchErrors.push({ reason: result.reason, symbol });
      continue;
    }
    const points = computeTimeframePoints(
      result.bars.closes,
      benchmark,
      "daily",
      ALL_DATES
    );
    const last = points.at(-1);
    if (last === undefined) {
      fetchErrors.push({ reason: "Too little price history", symbol });
      continue;
    }
    const benchmarkLast = (benchmark.at(-1) as ClosePoint).date;
    if (last.date < benchmarkLast) {
      fetchErrors.push({
        reason: `Latest point is ${last.date}, older than ${SECTOR_ROTATION_BENCHMARK} ${benchmarkLast}`,
        symbol,
      });
    }
    daily.set(symbol, points);
    if (asOf === undefined || last.date > asOf) asOf = last.date;
    // Only final weeks are stored: a partial week would leave one row per weekday.
    const weekly = computeTimeframePoints(
      result.bars.closes,
      benchmark,
      "weekly",
      ALL_DATES
    ).filter((point) => isWeekComplete(point.date, last.date));
    for (const [timeframe, list] of [
      ["daily", points],
      ["weekly", weekly],
    ] as const)
      for (const point of list)
        records[timeframe].push({
          ...point,
          benchmark: SECTOR_ROTATION_BENCHMARK,
          computedAt: now,
          symbol,
          timeframe,
        });
  }
  return { asOf, daily, fetchErrors, records };
};

/**
 * Records one alert insert-once and sends it only when this call created it. Null means the alert
 * was already recorded by an earlier run (or the second daily timer), so it is not sent again.
 */
const recordAndSend = async (
  repository: SectorRotationRepository,
  priceAlertsNtfy: PriceAlertsNtfyConfig | null,
  transition: SectorRotationTransition,
  line: string,
  now: Date
): Promise<SectorRotationAlert | null> => {
  const key = {
    enteredOn: transition.date,
    quadrant: transition.to,
    symbol: transition.symbol,
  };
  if (!(await repository.recordAlert({ ...key, createdAt: now, line })))
    return null;
  const delivery = await sendPriceAlertsNtfy(
    priceAlertsNtfy,
    { body: line, title: NOTIFICATION_TITLE },
    `sector-rotation:${key.symbol}:${key.quadrant}:${key.enteredOn}`,
    now,
    options.notify
  );
  await repository.recordDelivery({ ...key, delivery });
  return { ...transition, delivery, line };
};

export class SectorRotationCollectError extends Error {
  override readonly name = "SectorRotationCollectError";
}

const DIRECT_LEASE_TTL_MS = 600_000;

export type ExecuteSectorRotationCollectInput = Readonly<{
  dryRun: boolean;
  marketHistory: DeployStatusConfig | null | undefined;
  priceAlertsNtfy: PriceAlertsNtfyConfig | null | undefined;
  repository: SectorRotationRepository;
  signal?: AbortSignal | undefined;
}>;

/** Direct-Postgres sector rotation collector service (used by background worker and legacy RPC). */
export const executeSectorRotationCollect = async (
  input: ExecuteSectorRotationCollectInput
) => {
  const now = clock();
  const fetched = await collectCloses(
    [SECTOR_ROTATION_BENCHMARK, ...SECTOR_SYMBOLS],
    input.marketHistory,
    input.signal
  );
  if (input.signal?.aborted) {
    throw new SectorRotationCollectError("Collection aborted");
  }
  const benchmark = fetched.get(SECTOR_ROTATION_BENCHMARK) as BarsResult;
  if (!benchmark.ok)
    throw new SectorRotationCollectError(
      `${SECTOR_ROTATION_BENCHMARK}: ${benchmark.reason}`
    );
  const { asOf, daily, fetchErrors, records } = computeSectorPoints(
    fetched,
    benchmark.bars.closes,
    now
  );
  if (asOf === undefined)
    throw new SectorRotationCollectError("No sector has enough price history");
  const stored = input.dryRun
    ? { daily: 0, weekly: 0 }
    : {
        daily: await input.repository.upsertPoints(records.daily),
        weekly: await input.repository.upsertPoints(records.weekly),
      };
  const transitions: SectorRotationTransition[] = [];
  const alerts: SectorRotationAlert[] = [];
  const alertFrom = daysBefore(asOf, ALERT_LOOKBACK_DAYS);
  for (const { name, symbol } of SECTOR_ROTATION_SECTORS) {
    if (input.signal?.aborted) {
      throw new SectorRotationCollectError("Collection aborted");
    }
    const points = daily.get(symbol) ?? [];
    for (const change of quadrantChanges(points))
      if (change.date === asOf) transitions.push({ ...change, name, symbol });
    // Alert the current Leading or Lagging streak when it began inside the look-back window, so a
    // missed run still alerts and an entry that already reversed does not.
    const latest = latestOf(points);
    if (
      latest === null ||
      latest.date !== asOf ||
      latest.since < alertFrom ||
      !ALERT_QUADRANTS.includes(latest.quadrant)
    )
      continue;
    // A short history (new listing) can start inside the window with no point before the streak.
    const before = points.at(-1 - latest.periods);
    if (before === undefined) continue;
    const transition = {
      date: latest.since,
      from: before.quadrant,
      name,
      symbol,
      to: latest.quadrant,
    };
    const line = sectorRotationAlertLine(transition, latest);
    const alert = input.dryRun
      ? { ...transition, delivery: "dry-run" as const, line }
      : await recordAndSend(
          input.repository,
          input.priceAlertsNtfy ?? null,
          transition,
          line,
          now
        );
    if (alert === null) continue;
    alerts.push(alert);
  }
  return {
    alerts,
    asOf,
    dryRun: input.dryRun,
    fetchErrors,
    stored,
    transitions,
  };
};

const collect = api.sectorRotation.collect
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    // Scheduler only: one run stores points and sends alerts for the whole deployment.
    if (context.agentApiKeyPresented !== true)
      throw failures.FORBIDDEN({
        message: "sectorRotation.collect needs an agent API key",
      });
    const repository = repositoryFor(context, failures);
    const leaseOwner = `web:${context.requestId}`.slice(0, 128);
    const lease =
      context.collectorJobs === undefined
        ? null
        : await context.collectorJobs.acquireDirectLease({
            collector: "sector_rotation",
            leaseOwner,
            leaseTtlMs: DIRECT_LEASE_TTL_MS,
            payload: { dryRun: input.dryRun },
            requestedBy:
              context.session?.user.email ?? context.principal.userId,
            trigger: "api",
          });
    if (lease !== null && !lease.acquired) {
      throw failures.UNAVAILABLE({
        message: "Sector rotation collection is already running",
      });
    }
    try {
      const output = await executeSectorRotationCollect({
        dryRun: input.dryRun,
        marketHistory: context.marketHistory,
        priceAlertsNtfy: context.priceAlertsNtfy,
        repository,
      });
      if (lease !== null && context.collectorJobs !== undefined) {
        await context.collectorJobs.complete({
          jobId: lease.job.id,
          leaseOwner,
          result: {
            alerts: output.alerts.length,
            asOf: output.asOf,
            storedDaily: output.stored.daily,
            storedWeekly: output.stored.weekly,
          },
        });
      }
      return output;
    } catch (error) {
      if (lease !== null && context.collectorJobs !== undefined) {
        await context.collectorJobs.fail({
          error: error instanceof Error ? error.message : String(error),
          jobId: lease.job.id,
          leaseOwner,
        });
      }
      if (error instanceof SectorRotationCollectError)
        throw failures.UNAVAILABLE({ message: error.message });
      throw error;
    }
  });

const recordChatDelivery = api.sectorRotation.recordChatDelivery
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    // Scheduler only: the tick client reports its chat post result for an undelivered alert.
    if (context.agentApiKeyPresented !== true)
      throw failures.FORBIDDEN({
        message: "sectorRotation.recordChatDelivery needs an agent API key",
      });
    const updated = await repositoryFor(context, failures).recordChatDelivery(
      input
    );
    return { updated };
  });

const seriesOf = (
  symbol: string,
  name: string | null,
  points: readonly SectorRotationPoint[]
): SectorRotationSeries => {
  const kept = points.slice(-SECTOR_ROTATION_MAX_POINTS);
  return { latest: latestOf(kept), name, points: kept, symbol };
};

/** A custom list (or another benchmark) computed from daily closes (IBKR, then Yahoo) on request. */
const computeMap = async (
  timeframe: SectorRotationTimeframe,
  benchmarkSymbol: string,
  symbols: readonly string[],
  universe: "sectors" | "custom",
  failures: Failures,
  config: DeployStatusConfig | null | undefined
): Promise<SectorRotationMapOutput> => {
  const now = clock();
  const key = `${timeframe}|${benchmarkSymbol}|${universe}|${[...symbols].sort().join(",")}`;
  const cached = mapCache.get(key);
  if (cached !== undefined && now.getTime() - cached.at < MAP_CACHE_TTL_MS)
    return cached.value;
  const fetched = await fetchAllBars(
    [...new Set([benchmarkSymbol, ...symbols])],
    MAP_RANGE,
    config
  );
  const benchmark = fetched.get(benchmarkSymbol) as BarsResult;
  if (!benchmark.ok)
    throw benchmark.unknown
      ? failures.NOT_FOUND({
          message: `Benchmark ${benchmarkSymbol}: ${benchmark.reason}`,
        })
      : failures.UNAVAILABLE({
          message: `Benchmark ${benchmarkSymbol}: ${benchmark.reason}`,
        });
  const asOf = (benchmark.bars.closes.at(-1) as ClosePoint).date;
  const fromDate = daysBefore(asOf, SECTOR_ROTATION_HISTORY_DAYS);
  const errors: SymbolError[] = [];
  const series: SectorRotationSeries[] = [];
  for (const symbol of symbols) {
    const result = fetched.get(symbol) as BarsResult;
    if (!result.ok) {
      errors.push({ reason: result.reason, symbol });
      continue;
    }
    const points = computeTimeframePoints(
      result.bars.closes,
      benchmark.bars.closes,
      timeframe,
      fromDate
    );
    if (points.length === 0) {
      errors.push({ reason: "Too little price history", symbol });
      continue;
    }
    series.push(
      seriesOf(symbol, sectorNames.get(symbol) ?? result.bars.name, points)
    );
  }
  const value: SectorRotationMapOutput = {
    asOf,
    benchmark: benchmarkSymbol,
    errors,
    generatedAt: now.toISOString(),
    params: SECTOR_ROTATION_PARAMS[timeframe],
    series,
    source: "computed",
    timeframe,
    universe,
  };
  for (const [entry, stored] of mapCache)
    if (now.getTime() - stored.at >= MAP_CACHE_TTL_MS) mapCache.delete(entry);
  // Insertion order: the first key is the oldest entry.
  if (mapCache.size >= MAP_CACHE_MAX_ENTRIES)
    mapCache.delete(mapCache.keys().next().value as string);
  mapCache.set(key, { at: now.getTime(), value });
  return value;
};

/** Characters of one symbol's fetch failure kept in the reason, so both symbols fit. */
const STAPLES_FAILURE_CHARS = 100;
/**
 * How long a read_failed readout is kept: an outage answers from memory for a minute instead of
 * making every daily map wait for the fetch timeouts. A complete readout keeps MAP_CACHE_TTL_MS.
 */
const STAPLES_FAILED_CACHE_MS = 60_000;

/**
 * Staples vs S&P 500 (12 months) from XLP and SPY daily closes read on request. When either
 * symbol could not be read the state is read_failed, and the reason names each failure.
 */
const staplesReadout = async (
  config: DeployStatusConfig | null | undefined
): Promise<StaplesRelative> => {
  const now = clock().getTime();
  if (staplesCache !== null && now - staplesCache.at < staplesCache.ttlMs)
    return staplesCache.value;
  const symbols = [STAPLES_RELATIVE_SYMBOL, SECTOR_ROTATION_BENCHMARK];
  const fetched = await fetchAllBars(symbols, MAP_RANGE, config);
  const failures: string[] = [];
  const [staples, benchmark] = symbols.map((symbol) => {
    const result = fetched.get(symbol) as BarsResult;
    if (result.ok) return result.bars.closes;
    failures.push(
      `${symbol} closes could not be read: ${result.reason.slice(0, STAPLES_FAILURE_CHARS)}`
    );
    return [];
  }) as [ClosePoint[], ClosePoint[]];
  if (failures.length > 0) {
    const value: StaplesRelative = {
      asOf: null,
      changePct: null,
      fromDate: null,
      reason: `${failures.join("; ")}.`.slice(0, STAPLES_RELATIVE_REASON_MAX),
      sessions: 0,
      state: "read_failed",
    };
    staplesCache = { at: now, ttlMs: STAPLES_FAILED_CACHE_MS, value };
    return value;
  }
  const value = staplesRelative(staples, benchmark);
  staplesCache = { at: now, ttlMs: MAP_CACHE_TTL_MS, value };
  return value;
};

const map = api.sectorRotation.map
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    if (input.universe.kind === "custom")
      return computeMap(
        input.timeframe,
        input.benchmark,
        input.universe.symbols,
        "custom",
        failures,
        context.marketHistory
      );
    if (input.benchmark !== SECTOR_ROTATION_BENCHMARK)
      return computeMap(
        input.timeframe,
        input.benchmark,
        SECTOR_SYMBOLS,
        "sectors",
        failures,
        context.marketHistory
      );
    const [window, staplesVsSp500] = await Promise.all([
      loadStoredWindow(repositoryFor(context, failures), input.timeframe),
      input.timeframe === "daily"
        ? staplesReadout(context.marketHistory)
        : undefined,
    ]);
    if (window === null) throw failures.NOT_FOUND();
    const series: SectorRotationSeries[] = [];
    const missing: SymbolError[] = [];
    for (const sector of SECTOR_ROTATION_SECTORS) {
      const points = window.bySymbol.get(sector.symbol);
      if (points === undefined)
        missing.push({ reason: "Not yet collected", symbol: sector.symbol });
      else series.push(seriesOf(sector.symbol, sector.name, points));
    }
    return {
      asOf: window.asOf,
      benchmark: SECTOR_ROTATION_BENCHMARK,
      errors: missing,
      generatedAt: window.computedAt.toISOString(),
      params: SECTOR_ROTATION_PARAMS[input.timeframe],
      series,
      source: "stored" as const,
      ...(staplesVsSp500 === undefined ? {} : { staplesVsSp500 }),
      timeframe: input.timeframe,
      universe: "sectors" as const,
    };
  });

const snapshot = api.sectorRotation.snapshot
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const window = await loadStoredWindow(
      repositoryFor(context, failures),
      input.timeframe
    );
    if (window === null) throw failures.NOT_FOUND();
    let previousDate: string | null = null;
    for (const points of window.bySymbol.values())
      for (const point of points)
        if (
          point.date < window.asOf &&
          (previousDate === null || point.date > previousDate)
        )
          previousDate = point.date;
    const sectors: SectorRotationSnapshotSector[] = [];
    const changes: SectorRotationTransition[] = [];
    const recent: SectorRotationTransition[] = [];
    for (const sector of SECTOR_ROTATION_SECTORS) {
      const points = window.bySymbol.get(sector.symbol) ?? [];
      const latest = latestOf(points);
      if (latest === null) continue;
      sectors.push({ ...latest, name: sector.name, symbol: sector.symbol });
      const current = points.find((point) => point.date === window.asOf);
      const before = points.find((point) => point.date === previousDate);
      if (
        current !== undefined &&
        before !== undefined &&
        current.quadrant !== before.quadrant
      )
        changes.push({
          date: window.asOf,
          from: before.quadrant,
          name: sector.name,
          symbol: sector.symbol,
          to: current.quadrant,
        });
      for (const change of quadrantChanges(points))
        recent.push({ ...change, name: sector.name, symbol: sector.symbol });
    }
    recent.sort(
      (a, b) => b.date.localeCompare(a.date) || a.symbol.localeCompare(b.symbol)
    );
    return {
      asOf: window.asOf,
      benchmark: SECTOR_ROTATION_BENCHMARK,
      changes,
      previousDate,
      recentTransitions: recent.slice(
        0,
        SECTOR_ROTATION_SNAPSHOT_MAX_TRANSITIONS
      ),
      schemaVersion: SECTOR_ROTATION_SNAPSHOT_VERSION,
      sectors,
      timeframe: input.timeframe,
    };
  });

export const sectorRotationRouter = {
  collect,
  map,
  recordChatDelivery,
  snapshot,
};
