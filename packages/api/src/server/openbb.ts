import {
  MarketBarsInputError,
  type MarketBarsRepository,
  type MarketDailySeriesInput,
  MarketDailySeriesInputError,
  type MarketDailySeriesRepository,
  type Openbb13fFilingRow,
  type Openbb13fRow,
  type OpenbbOptionIvDailyRow,
  type OpenbbRepository,
} from "@darkfactory/db/server";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import {
  OPENBB_AIS_CATEGORIES,
  OPENBB_AIS_COVERAGE_NOTE,
  OPENBB_CORE7,
  OPENBB_CROSS_ASSET_SERIES_KINDS,
  OPENBB_CROSS_ASSET_SOURCE,
  OPENBB_DAILY_BAR_SYMBOLS,
  OPENBB_DAILY_PRICES_SOURCE,
  OPENBB_INSIDER_CLUSTER_SPAN_DAYS,
  OPENBB_IV_PERCENTILE_MIN_SESSIONS,
  OPENBB_IV_PERCENTILE_SESSIONS,
  OPENBB_JOB_METADATA,
  OPENBB_LSE_READ_DEFAULT_LIMIT,
  OPENBB_PRICE_SERIES_IDS,
  OPENBB_PRICE_SERIES_KINDS,
  OPENBB_VOL_INDEX_IDS,
  type Openbb13fChange,
  type OpenbbMacroOutput,
  type OpenbbVolContextOutput,
  openbbBlockedRetryAt,
  openbbIsCrossAssetSeriesId,
  openbbIsPriceSeriesId,
  SEC_FORM4_DEFAULT_DAYS,
  SEC_FORM4_STATE_MAX_ACCESSIONS,
} from "../contracts/openbb.ts";
import { insiderClusters } from "../insider-clusters.ts";
import {
  buildIpoLockupCalendar,
  computeFomcDiff,
  computeSecForensicDiff,
  computeShortSqueezeDilution,
} from "../openbb-catalysts.ts";
import {
  openbbIvHistory,
  openbbIvOneYear,
  openbbVolIndexProxy,
} from "../openbb-iv-standing.ts";
import { evaluateForm4Overdue } from "../openbb-overdue.ts";
import type { ApiContext } from "./context.ts";
import { loadOpenbbSourceEvaluation } from "./openbb-overdue.ts";
import { requireOperator } from "./operator-access.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";

// OpenBB procedures (openbb.*, docs/vertex-rebuild/openbb.md). Operator-only. ingest and recordRun
// (scheduler, scripts/openbb/tick.ts) also need an agent API key, like sectorRotation.collect; they
// upsert by primary key, so a repeated batch is harmless. Vol index closes go to the market daily
// series tables (kind `index`, source `cboe`). Rows of the job `daily-prices` are appended to the
// stored price series and `1d` bar series. The reads are read-only. Research only: no orders.

const api = implement(appContract).$context<ApiContext>();

type Failures = Readonly<{
  BAD_REQUEST: (options?: { message?: string }) => Error;
  FORBIDDEN: (options?: { message?: string }) => Error;
  STORAGE_ERROR: (options?: { message?: string }) => Error;
}>;

const DAY_MS = 86_400_000;
const VX_EARLIER_SESSIONS = 5;
const CLOSES_LOOKBACK_DAYS = 30;
/** Calendar days loaded for vol indices (~288 NYSE sessions so 1y proxies have 252 closes). */
const VOL_INDEX_LOOKBACK_DAYS = 420;
const SEC_FILINGS_LIMIT = 25;
/** sec13fAccessions cap: 23 filers x 4 quarters x many years stays far below it. */
const SEC_13F_ACCESSIONS_LIMIT = 5000;
const SEC_FORM4_LIMIT = 50;
const FTD_LIMIT = 60;
const SHORTS_FTD_LIMIT = 500;
const SPLITS_LIMIT = 100;
/** Default history of openbb.macro and daily openbb.factors (a year with margin). */
const DEFAULT_HISTORY_DAYS = 400;
/** Default history of monthly openbb.factors (ten years). */
const DEFAULT_MONTHLY_HISTORY_DAYS = 3653;

const systemClock = (): Date => new Date();
let clock = systemClock;

/** Test seam: fixes "today" for the default date windows. */
export const setOpenbbClockForTesting = (next: (() => Date) | null): void => {
  clock = next ?? systemClock;
};

const NY_DATE = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  month: "2-digit",
  timeZone: "America/New_York",
  year: "numeric",
});

/** Calendar date in New York (`YYYY-MM-DD`) shifted by `days`. */
const nyDate = (days = 0, from?: string, now: Date = clock()): string => {
  const base = from ?? NY_DATE.format(now);
  return new Date(Date.parse(`${base}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
};

const repositoriesFor = (
  context: ApiContext,
  failures: Failures
): Readonly<{
  bars: MarketBarsRepository;
  openbb: OpenbbRepository;
  series: MarketDailySeriesRepository;
}> => {
  const { marketBars, marketDailySeries, openbb } = context.repositories;
  if (
    openbb === undefined ||
    marketDailySeries === undefined ||
    marketBars === undefined
  )
    throw failures.STORAGE_ERROR({
      message: storageNotConfiguredMessage("OpenBB"),
    });
  return { bars: marketBars, openbb, series: marketDailySeries };
};

const isoDay = (epochMs: number): string =>
  new Date(epochMs).toISOString().slice(0, 10);

const requireWriteKey = (
  context: ApiContext,
  failures: Failures,
  procedure: string
): void => {
  if (context.agentApiKeyPresented !== true)
    throw failures.FORBIDDEN({
      message: `openbb.${procedure} needs an agent API key`,
    });
};

const sha256Hex = async (text: string): Promise<string> =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
    ),
    (byte) => byte.toString(16).padStart(2, "0")
  ).join("");

/**
 * IV percentile of the newest row: the percentile (0..100) of its atm_iv_30d among the stored values of
 * the window (the newest 252 sessions), as the share of the other values strictly below it. Null
 * when the newest value is missing or fewer than 252 sessions have a value.
 */
export const openbbIvPercentile = (
  rows: readonly Pick<OpenbbOptionIvDailyRow, "atmIv30d">[]
): number | null => {
  const latest = rows.at(-1)?.atmIv30d ?? null;
  const values = rows.flatMap((row) =>
    row.atmIv30d === null ? [] : [row.atmIv30d]
  );
  if (latest === null || values.length < OPENBB_IV_PERCENTILE_MIN_SESSIONS)
    return null;
  const below = values.filter((value) => value < latest).length;
  return (100 * below) / (values.length - 1);
};

const openbbIvHistoryState = (
  rows: readonly OpenbbOptionIvDailyRow[]
): "affected" | "clean" | "source_unverified" => {
  if (rows.some((row) => row.source === "yahoo_fallback")) return "affected";
  if (rows.length > 0 && rows.every((row) => row.source === "cboe"))
    return "clean";
  return "source_unverified";
};

/**
 * The newest two ledger books of each filer (one accession per period: the earliest filed, the
 * same original 13F-HR that sec-13f picks for the period).
 * Only ledger books are full books, so pre-ledger top-50 books never yield a false `sold`.
 */
export const openbbNewest13fBooks = (
  filings: readonly Openbb13fFilingRow[]
): Map<string, Openbb13fFilingRow[]> => {
  const byFiler = new Map<string, Map<string, Openbb13fFilingRow>>();
  for (const filing of filings) {
    const periods = byFiler.get(filing.filerCik) ?? new Map();
    const kept = periods.get(filing.periodEnding);
    if (kept === undefined || filing.filedOn < kept.filedOn)
      periods.set(filing.periodEnding, filing);
    byFiler.set(filing.filerCik, periods);
  }
  return new Map(
    [...byFiler].map(([cik, periods]) => [
      cik,
      [...periods.values()]
        .sort((a, b) => b.periodEnding.localeCompare(a.periodEnding))
        .slice(0, 2),
    ])
  );
};

const daysBetween = (from: string, to: string): number =>
  Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS
  );

const changeOf = (
  now: Openbb13fRow | undefined,
  before: Openbb13fRow | undefined
): Openbb13fChange["change"] => {
  if (before === undefined) return "new";
  if (now === undefined) return "sold";
  const [current, previous] =
    now.shares !== null && before.shares !== null
      ? [now.shares, before.shares]
      : [now.value, before.value];
  if (current > previous) return "added";
  return current < previous ? "reduced" : "unchanged";
};

/** The quarter end before a quarter end (2026-09-30 -> 2026-06-30, 2026-03-31 -> 2025-12-31). */
export const openbbQuarterBefore = (period: string): string => {
  const year = Number(period.slice(0, 4));
  const before: Readonly<Record<string, string>> = {
    "06": "03-31",
    "09": "06-30",
    "12": "09-30",
  };
  const monthDay = before[period.slice(5, 7)];
  return monthDay === undefined ? `${year - 1}-12-31` : `${year}-${monthDay}`;
};

/**
 * Quarter-over-quarter 13F changes per (filer, CUSIP, option type) between each filer's two
 * newest ledger books. `rows` are the holdings of those books that match the symbol. A filer is
 * left out unless its two newest books are consecutive quarters (one book only, or a missing
 * quarter, gives no change).
 */
export const openbb13fChanges = (
  books: ReadonlyMap<string, readonly Openbb13fFilingRow[]>,
  rows: readonly Openbb13fRow[]
): Openbb13fChange[] => {
  const changes: Openbb13fChange[] = [];
  for (const [current, previous] of books.values()) {
    if (
      current === undefined ||
      previous === undefined ||
      previous.periodEnding !== openbbQuarterBefore(current.periodEnding)
    )
      continue;
    const of = (book: Openbb13fFilingRow) =>
      new Map(
        rows
          .filter((row) => row.accessionNumber === book.accessionNumber)
          .map((row) => [`${row.cusip}|${row.optionType}`, row])
      );
    const now = of(current);
    const before = of(previous);
    for (const key of new Set([...now.keys(), ...before.keys()])) {
      const held = now.get(key);
      const was = before.get(key);
      const any = (held ?? was) as Openbb13fRow;
      changes.push({
        accessionNumber: current.accessionNumber,
        change: changeOf(held, was),
        cusip: any.cusip,
        delayDays: daysBetween(current.periodEnding, current.filedOn),
        filedOn: current.filedOn,
        filerCik: current.filerCik,
        filerName: current.filerName,
        issuer: any.issuer,
        optionType: any.optionType,
        period: current.periodEnding,
        previousPeriod: previous.periodEnding,
        previousShares: was?.shares ?? null,
        previousValue: was?.value ?? null,
        shares: held?.shares ?? null,
        value: held?.value ?? null,
      });
    }
  }
  const size = (change: Openbb13fChange) =>
    Math.max(change.value ?? 0, change.previousValue ?? 0);
  return changes.sort(
    (a, b) =>
      size(b) - size(a) ||
      a.filerCik.localeCompare(b.filerCik) ||
      a.cusip.localeCompare(b.cusip) ||
      a.optionType.localeCompare(b.optionType)
  );
};

type Close = Readonly<{ close: number; date: string }>;

/** top / bottom when both closes are from the same session (and bottom is not 0), else null. */
const ratio = (top: Close | undefined, bottom: Close | undefined) =>
  top === undefined ||
  bottom === undefined ||
  top.date !== bottom.date ||
  bottom.close === 0
    ? null
    : top.close / bottom.close;

/**
 * Kind, source and create rule of a daily_series id: price series must already exist (manual
 * import); cross-asset series and Cboe vol indices are created on their first ingest.
 */
const dailySeriesOwner = (
  id: string
): Readonly<{
  createIfMissing: boolean;
  kind: MarketDailySeriesInput["kind"];
  source: string;
}> => {
  if (openbbIsPriceSeriesId(id))
    return {
      createIfMissing: false,
      kind: OPENBB_PRICE_SERIES_KINDS[id],
      source: OPENBB_DAILY_PRICES_SOURCE,
    };
  if (openbbIsCrossAssetSeriesId(id))
    return {
      createIfMissing: true,
      kind: OPENBB_CROSS_ASSET_SERIES_KINDS[id],
      source: OPENBB_CROSS_ASSET_SOURCE,
    };
  return { createIfMissing: true, kind: "index", source: "cboe" };
};

const ingest = api.openbb.ingest
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    requireWriteKey(context, failures, "ingest");
    const { bars, openbb, series } = repositoriesFor(context, failures);
    const { batch } = input;
    let written = 0;
    if (batch.table === "daily_series") {
      const byId = new Map<string, typeof batch.rows>();
      for (const row of batch.rows)
        byId.set(row.seriesId, [...(byId.get(row.seriesId) ?? []), row]);
      for (const [id, rows] of byId) {
        const points = rows.map(({ seriesId: _id, ...point }) => ({
          ...point,
          adjClose: point.adjClose ?? null,
        }));
        const owner = dailySeriesOwner(id);
        try {
          // Price series must already exist (manual import); Cboe vol indices and cross-asset
          // series may be created. Points of a series another source owns are appended only
          // after its last date, so `written` counts what was stored, not what was sent.
          const result = await series.upsertPoints(
            {
              id,
              kind: owner.kind,
              source: owner.source,
              sourceSha256: await sha256Hex(JSON.stringify(points)),
            },
            points,
            { createIfMissing: owner.createIfMissing }
          );
          written += result.written;
        } catch (error) {
          if (error instanceof MarketDailySeriesInputError)
            throw failures.BAD_REQUEST({ message: `${id}: ${error.message}` });
          throw error;
        }
      }
    } else if (batch.table === "daily_bars") {
      const bySymbol = new Map<string, typeof batch.rows>();
      for (const row of batch.rows)
        bySymbol.set(row.symbol, [...(bySymbol.get(row.symbol) ?? []), row]);
      for (const [symbol, rows] of bySymbol) {
        try {
          // Only bars after the stored last bar are inserted, so `written` counts what was stored.
          const result = await bars.appendBars(
            { symbol, timeframe: "1d" },
            rows
              .map((row) => ({
                c: row.close,
                h: row.high,
                l: row.low,
                o: row.open,
                t: Date.parse(`${row.date}T00:00:00Z`),
                v: row.volume,
              }))
              .sort((a, b) => a.t - b.t)
          );
          written += result.written;
        } catch (error) {
          if (error instanceof MarketBarsInputError)
            throw failures.BAD_REQUEST({
              message: `${symbol}: ${error.message}`,
            });
          throw error;
        }
      }
    } else if (batch.table === "macro_points")
      written = await openbb.upsertMacroPoints(batch.rows);
    else if (batch.table === "sec_13f_filings") {
      // A ledger row is stored only when its whole book is: then sec-13f skips the filing. A
      // filing with a missing holdings chunk stays out of the ledger and is fetched again.
      const counts = await openbb.holdings13fCounts(
        batch.rows.map((row) => row.accessionNumber)
      );
      written = await openbb.upsertRows(
        "sec_13f_filings",
        batch.rows.filter((row) => counts.get(row.accessionNumber) === row.rows)
      );
    } else if (batch.table === "sec_form4_filings")
      written = await openbb.upsertRows(
        batch.table,
        batch.rows.map((row) => ({
          ...row,
          acceptedAt: row.acceptedAt === null ? null : new Date(row.acceptedAt),
        }))
      );
    else if (batch.table === "ais_vessels")
      written = await openbb.upsertRows(
        batch.table,
        batch.rows.map((row) => ({
          ...row,
          observedAt: new Date(row.observedAt),
        }))
      );
    else if (batch.table === "option_iv_daily")
      written = await openbb.upsertRows(batch.table, batch.rows);
    else written = await openbb.upsertRows(batch.table, batch.rows as never);
    return { received: batch.rows.length, table: batch.table, written };
  });

const recordRun = api.openbb.recordRun
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    requireWriteKey(context, failures, "recordRun");
    const { openbb } = repositoriesFor(context, failures);
    const run = await openbb.recordRun({
      ...input,
      finishedAt: new Date(input.finishedAt),
      startedAt: new Date(input.startedAt),
    });
    return { id: run.id };
  });

const sec13fAccessions = api.openbb.sec13fAccessions
  .use(requireOperator)
  .handler(async ({ context, errors }) => {
    const failures = errors as unknown as Failures;
    requireWriteKey(context, failures, "sec13fAccessions");
    const { openbb } = repositoriesFor(context, failures);
    return {
      accessions: await openbb.sec13fAccessions(SEC_13F_ACCESSIONS_LIMIT),
    };
  });

const status = api.openbb.status
  .use(requireOperator)
  .handler(async ({ context, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    const now = clock();
    const [runs, streaks, tables, lastFallbackAt] = await Promise.all([
      openbb.latestRuns(),
      openbb.blockedStreaks(),
      openbb.tableStats(),
      openbb.lastYahooFallbackAt(),
    ]);
    const evaluated = await loadOpenbbSourceEvaluation({
      flow: context.repositories.flow,
      includeFlowSamples: true,
      now,
      openbb,
      tables,
    });
    const streakOf = new Map(streaks.map((streak) => [streak.job, streak]));
    return {
      checkedAt: now,
      lastFallbackAt,
      overdueCount: evaluated.sources.filter((source) => source.overdue).length,
      runs: runs.map((run) => {
        const streak = streakOf.get(run.job);
        // A run recorded between the two reads can leave a streak without its blocked newest run.
        if (streak === undefined || run.status !== "blocked_upstream")
          return { ...run, blocked: null };
        return {
          ...run,
          blocked: {
            attempts: streak.attempts,
            nextRetryAt: openbbBlockedRetryAt(streak.attempts, run.startedAt),
            since: streak.since,
          },
        };
      }),
      sources: evaluated.sources,
      tables,
    };
  });

/** Reads OpenBB vol context from Postgres; shared by openbb.volContext and marketRegime.get. */
export const readOpenbbVolContext = async (
  openbb: OpenbbRepository,
  series: MarketDailySeriesRepository,
  asOf: string | null = null,
  now: Date = clock()
): Promise<OpenbbVolContextOutput> => {
  const [loaded, curveDates, ivRows, term] = await Promise.all([
    series.loadSeries(OPENBB_VOL_INDEX_IDS, {
      from: nyDate(-VOL_INDEX_LOOKBACK_DAYS, asOf ?? undefined, now),
      ...(asOf === null ? {} : { to: asOf }),
    }),
    openbb.vxCurveDates(asOf, VX_EARLIER_SESSIONS + 1),
    openbb.optionIvDaily(OPENBB_CORE7, asOf, OPENBB_IV_PERCENTILE_SESSIONS),
    openbb.optionIvTermLatest(asOf),
  ]);
  const closesCutoff = nyDate(-CLOSES_LOOKBACK_DAYS, asOf ?? undefined, now);
  const indices = OPENBB_VOL_INDEX_IDS.flatMap((id) => {
    const columns = loaded.get(id);
    const date = columns?.dates.at(-1);
    return columns === undefined || date === undefined || date < closesCutoff
      ? []
      : [{ close: columns.close.at(-1) as number, date, id }];
  });
  const close = (id: string) => indices.find((index) => index.id === id);
  const latestDate = curveDates[0];
  const earlierDate = curveDates[VX_EARLIER_SESSIONS];
  const curveRows = await openbb.vxCurve(
    [latestDate, earlierDate].filter((day) => day !== undefined)
  );
  const curve = (day: string | undefined) =>
    day === undefined
      ? null
      : {
          asOf: day,
          points: curveRows
            .filter((row) => row.asOf === day)
            .map(({ contractMonth, price }) => ({ contractMonth, price })),
        };
  const ivOneYear = openbbIvOneYear(OPENBB_CORE7, ivRows, loaded);
  const ivDaily = OPENBB_CORE7.flatMap((underlying) => {
    const rows = ivRows.filter((row) => row.underlying === underlying);
    const latest = rows.at(-1);
    if (latest === undefined) return [];
    const { source: _source, ...publicRow } = latest;
    return [
      {
        ...publicRow,
        historyState: openbbIvHistoryState(rows),
        ivPercentile: openbbIvPercentile(rows),
        sessions: rows.length,
      },
    ];
  });
  const dates = [
    ...indices.map((index) => index.date),
    ...ivDaily.map((row) => row.asOf),
    ...curveDates.slice(0, 1),
  ].sort();
  return {
    asOf: dates.at(-1) ?? null,
    indices,
    ivDaily,
    ivOneYear,
    ratios: {
      vix3mVix6m: ratio(close("VIX3M"), close("VIX6M")),
      vix9dVix: ratio(close("VIX9D"), close("VIX")),
      vixVix3m: ratio(close("VIX"), close("VIX3M")),
    },
    term,
    vxCurve: { earlier: curve(earlierDate), latest: curve(latestDate) },
  };
};

/** Reads OpenBB macro series and points from Postgres; shared by openbb.macro and marketRegime.get. */
export const readOpenbbMacro = async (
  openbb: OpenbbRepository,
  ids: readonly string[] | null = null,
  fromInput?: string,
  now: Date = clock()
): Promise<OpenbbMacroOutput> => {
  const from = fromInput ?? nyDate(-DEFAULT_HISTORY_DAYS, undefined, now);
  const series = await openbb.macroSeries(ids);
  const points = await openbb.macroPoints(
    series.map((row) => row.id),
    from
  );
  return {
    from,
    series: series.map((row) => ({
      ...row,
      points: points
        .filter((point) => point.seriesId === row.id)
        .map(({ date, value }) => ({ date, value })),
    })),
  };
};

const volContext = api.openbb.volContext
  .use(requireOperator)
  .handler(({ context, input, errors }) => {
    const { openbb, series } = repositoriesFor(
      context,
      errors as unknown as Failures
    );
    return readOpenbbVolContext(openbb, series, input.asOf ?? null);
  });

const ivHistory = api.openbb.ivHistory
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const { openbb, series } = repositoriesFor(
      context,
      errors as unknown as Failures
    );
    const asOf = input.asOf ?? null;
    const requiredSessions = input.sessions + OPENBB_IV_PERCENTILE_SESSIONS - 1;
    const proxyLookbackDays = Math.ceil(requiredSessions * 1.6) + 30;
    const proxyIndex = openbbVolIndexProxy(input.symbol);
    const loadProxy = async () => {
      if (proxyIndex === null) return;
      try {
        const loaded = await series.loadSeries([proxyIndex], {
          from: nyDate(-proxyLookbackDays, asOf ?? undefined),
          ...(asOf === null ? {} : { to: asOf }),
        });
        return loaded.get(proxyIndex);
      } catch (error) {
        if (error instanceof MarketDailySeriesInputError)
          throw errors.BAD_REQUEST({ message: error.message });
        throw error;
      }
    };
    const [ownRows, proxyColumns] = await Promise.all([
      openbb.optionIvDaily([input.symbol], asOf, requiredSessions),
      loadProxy(),
    ]);
    return openbbIvHistory({
      ownRows,
      proxyColumns,
      proxyLookbackDays,
      requestedSessions: input.sessions,
      symbol: input.symbol,
    });
  });

const cot = api.openbb.cot
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    const from = nyDate(-7 * input.weeks);
    const rows = await openbb.cot(input.market ?? null, from);
    return {
      from,
      rows: rows.map(({ spreading: _spreading, ...row }) => ({
        ...row,
        net: row.long - row.short,
      })),
    };
  });

const macro = api.openbb.macro
  .use(requireOperator)
  .handler(({ context, input, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    return readOpenbbMacro(openbb, input.ids ?? null, input.from);
  });

const events = api.openbb.events
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    const from = input.from ?? nyDate(-7);
    // A lone `from` beyond the default end gets a 30-day window of its own.
    const defaultTo = nyDate(30);
    const ownWindow = nyDate(30, from);
    const to = input.to ?? (ownWindow > defaultTo ? ownWindow : defaultTo);
    return {
      events: await openbb.events(from, to, input.kinds ?? null),
      from,
      to,
    };
  });

const shorts = api.openbb.shorts
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    const from = nyDate(-input.days);
    const [shortVolume, shortInterest, otcWeekly, ftd] = await Promise.all([
      openbb.shortVolume(input.symbol, from),
      openbb.shortInterest(input.symbol, from),
      openbb.otcWeekly(input.symbol, from),
      openbb.ftd(input.symbol, from, SHORTS_FTD_LIMIT),
    ]);
    return {
      from,
      ftd,
      otcWeekly,
      shortInterest,
      shortVolume: shortVolume.map((row) => ({
        ...row,
        shortRatio:
          row.totalVolume > 0 ? row.shortVolume / row.totalVolume : null,
      })),
      symbol: input.symbol,
    };
  });

const sec = api.openbb.sec
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    const [filings, insiderTrades, ftd] = await Promise.all([
      openbb.secFilings(input.symbol, SEC_FILINGS_LIMIT),
      openbb.insiderTrades(input.symbol, SEC_FORM4_LIMIT),
      openbb.ftd(input.symbol, null, FTD_LIMIT),
    ]);
    // 13F rows match by their symbol, else by the symbol's CUSIPs: the CUSIP-to-ticker map
    // (openbb_cusip_symbols, from the SEC fails-to-deliver files) and the symbol's FTD rows.
    const [mapped, ledger] = await Promise.all([
      openbb.cusipsForSymbol(input.symbol),
      openbb.sec13fFilings(),
    ]);
    const cusips = [...new Set([...mapped, ...ftd.map((row) => row.cusip)])];
    const books = openbbNewest13fBooks(ledger);
    const [holdings13f, bookRows] = await Promise.all([
      openbb.holdings13f(input.symbol, cusips),
      openbb.holdings13fOfFilings(
        [...books.values()].flat().map((book) => book.accessionNumber),
        input.symbol,
        cusips
      ),
    ]);
    return {
      changes13f: openbb13fChanges(books, bookRows),
      filings,
      ftd,
      holdings13f,
      insiderTrades,
      symbol: input.symbol,
    };
  });

const factors = api.openbb.factors
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    const from =
      input.from ??
      nyDate(
        input.frequency === "monthly"
          ? -DEFAULT_MONTHLY_HISTORY_DAYS
          : -DEFAULT_HISTORY_DAYS
      );
    return {
      frequency: input.frequency,
      from,
      rows: await openbb.factors(input.frequency, from),
    };
  });

const dailyPricesState = api.openbb.dailyPricesState
  .use(requireOperator)
  .handler(async ({ context, errors }) => {
    const failures = errors as unknown as Failures;
    requireWriteKey(context, failures, "dailyPricesState");
    const { bars, series } = repositoriesFor(context, failures);
    const symbols: readonly string[] = OPENBB_DAILY_BAR_SYMBOLS;
    try {
      const [points, lastBars] = await Promise.all([
        series.latestPoints(OPENBB_PRICE_SERIES_IDS),
        bars.latestBars("1d"),
      ]);
      return {
        bars: lastBars
          .filter((bar) => symbols.includes(bar.symbol))
          .map((bar) => ({
            close: bar.close,
            lastDate: isoDay(bar.lastT),
            symbol: bar.symbol as (typeof OPENBB_DAILY_BAR_SYMBOLS)[number],
          })),
        series: points.map((point) => ({
          ...point,
          id: point.id as (typeof OPENBB_PRICE_SERIES_IDS)[number],
        })),
      };
    } catch (error) {
      throw failures.STORAGE_ERROR({
        message: `openbb.dailyPricesState: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  });

const form4State = api.openbb.form4State
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    requireWriteKey(context, failures, "form4State");
    const { openbb } = repositoriesFor(context, failures);
    try {
      return await openbb.form4State(
        input.from,
        input.to,
        SEC_FORM4_STATE_MAX_ACCESSIONS
      );
    } catch (error) {
      throw failures.STORAGE_ERROR({
        message: `openbb.form4State: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  });

const SEC_13F_MAX_AGE_MS =
  OPENBB_JOB_METADATA["sec-13f"].maxAgeHours * 3_600_000;

const changes13f = api.openbb.changes13f
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    const now = clock();
    const [rows, ledger, [runs]] = await Promise.all([
      openbb.changes13fMarket({
        change: input.change,
        limit: input.limit,
        ticker: input.ticker ?? null,
      }),
      openbb.sec13fFilings(),
      openbb.lastRunsFor(["sec-13f"]),
    ]);
    const books = openbbNewest13fBooks(ledger);
    let filersWithTwoBooks = 0;
    for (const [current, previous] of books.values()) {
      if (
        current !== undefined &&
        previous !== undefined &&
        previous.periodEnding === openbbQuarterBefore(current.periodEnding)
      )
        filersWithTwoBooks += 1;
    }
    const lastOk = runs?.latestUsable?.finishedAt ?? null;
    const overdueSince =
      lastOk !== null && now.getTime() - lastOk.getTime() > SEC_13F_MAX_AGE_MS
        ? new Date(lastOk.getTime() + SEC_13F_MAX_AGE_MS)
        : null;
    return {
      changes: rows.map((row) => ({
        ...row,
        delayDays: daysBetween(row.period, row.filedOn),
      })),
      coverage: {
        filersWithTwoBooks,
        lastOkAt: lastOk?.toISOString() ?? null,
        lastRunAt: runs?.latest?.finishedAt.toISOString() ?? null,
        lastStatus: runs?.latest?.status ?? null,
        overdue: lastOk === null || overdueSince !== null,
        overdueSince: overdueSince?.toISOString() ?? null,
        totalFilers: books.size,
      },
      delay:
        "SEC Form 13F-HR, due 45 days after quarter end; delay is filing date minus quarter end.",
      receivedAt: now.toISOString(),
      source:
        "SEC EDGAR Form 13F-HR full quarterly holdings across tracked filers (sec-13f)",
    };
  });

const insiderClustersProcedure = api.openbb.insiderClusters
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    const now = clock();
    const since = new Date(now.getTime() - input.days * DAY_MS);
    const from = new Date(
      since.getTime() - OPENBB_INSIDER_CLUSTER_SPAN_DAYS * DAY_MS
    );
    const [{ purchases, owners }, [runs], days] = await Promise.all([
      openbb.insiderPurchases(from),
      openbb.lastRunsFor(["sec-form4"]),
      openbb.form4IndexDays(nyDate(-SEC_FORM4_DEFAULT_DAYS)),
    ]);
    const lastOk = runs?.latestUsable?.finishedAt ?? null;
    const form4 = evaluateForm4Overdue({ days, lastOkAt: lastOk, now });
    return {
      clusters: insiderClusters(purchases, owners, since, input.symbol),
      coverage: {
        incompleteDays: form4.incompleteDays,
        lastOkAt: lastOk?.toISOString() ?? null,
        lastRunAt: runs?.latest?.finishedAt.toISOString() ?? null,
        lastStatus: runs?.latest?.status ?? null,
        newestCompleteDay: form4.newestCompleteDay,
        overdue: form4.overdue,
      },
      days: input.days,
      delay:
        "Previous business day: EDGAR publishes the daily index after about 22:00 ET; insiders file within 2 business days of the trade.",
      receivedAt: now.toISOString(),
      source: "SEC EDGAR Form 4 (daily index, every issuer)",
    };
  });

const fundamentals = api.openbb.fundamentals
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    const rows = await openbb.companyFundamentals(
      input.symbol,
      input.formType ?? null,
      input.limit ?? OPENBB_LSE_READ_DEFAULT_LIMIT
    );
    return {
      rows: rows.map(({ updatedAt: _updatedAt, ...row }) => ({
        ...row,
        source: "sec_edgar" as const,
      })),
      symbol: input.symbol,
    };
  });

const dividends = api.openbb.dividends
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    const rows = await openbb.corporateActions(
      input.symbol ?? null,
      input.actionType ?? null,
      input.from ?? null,
      input.limit ?? OPENBB_LSE_READ_DEFAULT_LIMIT
    );
    return {
      rows: rows.map(({ updatedAt: _updatedAt, ...row }) => ({
        ...row,
        source: "yahoo" as const,
      })),
    };
  });

const aisVessels = api.openbb.aisVessels
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    const rows = await openbb.aisVessels(
      input.category ?? null,
      input.movingOnly ?? false,
      input.limit ?? OPENBB_LSE_READ_DEFAULT_LIMIT
    );
    const categoryCounts = Object.fromEntries(
      OPENBB_AIS_CATEGORIES.map((category) => [category, 0])
    ) as Record<(typeof OPENBB_AIS_CATEGORIES)[number], number>;
    for (const row of rows) {
      categoryCounts[row.shipCategory] += 1;
    }
    return {
      categoryCounts,
      coverageNote: OPENBB_AIS_COVERAGE_NOTE,
      coverageRegion: "baltic_nordic" as const,
      source: "digitraffic" as const,
      vessels: rows.map(({ updatedAt: _updatedAt, observedAt, ...row }) => ({
        ...row,
        observedAt: observedAt.toISOString(),
        source: "digitraffic" as const,
      })),
    };
  });

const fomcDiff = api.openbb.fomcDiff
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    const [statements, dotPlot] = await Promise.all([
      openbb.fomcStatements(24),
      openbb.fomcDotPlot(200),
    ]);
    return computeFomcDiff(statements, dotPlot, {
      compareMeetingDate: input.compareMeetingDate,
      meetingDate: input.meetingDate,
    });
  });

const secForensicDiff = api.openbb.secForensicDiff
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    const formType = input.formType ?? null;
    const [sections, fundamentalRows, splits] = await Promise.all([
      openbb.secForensicSections(input.symbol, formType, 24),
      openbb.companyFundamentals(input.symbol, null, 200),
      openbb.corporateActions(input.symbol, "split", null, SPLITS_LIMIT),
    ]);
    return computeSecForensicDiff(
      input.symbol,
      formType,
      sections,
      fundamentalRows,
      splits
    );
  });

const ipoLockupCalendar = api.openbb.ipoLockupCalendar
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    const rows = await openbb.secEquityCatalysts({
      asOf: nyDate(0),
      fromDate: input.fromDate ?? null,
      kinds: input.kinds ?? null,
      limit: input.limit,
      symbol: input.symbol ?? null,
      toDate: input.toDate ?? null,
    });
    return buildIpoLockupCalendar(rows, nyDate(0));
  });

const shortSqueezeDilution = api.openbb.shortSqueezeDilution
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const { openbb } = repositoriesFor(context, errors as unknown as Failures);
    const asOfDate = nyDate(0);
    const from180d = nyDate(-180);
    const from60d = nyDate(-60);
    const [
      shortInterest,
      shortVolume,
      ftd,
      fundamentalRows,
      catalysts,
      splits,
    ] = await Promise.all([
      openbb.shortInterest(input.symbol, from180d),
      openbb.shortVolume(input.symbol, from60d),
      openbb.ftd(input.symbol, from60d, SHORTS_FTD_LIMIT),
      openbb.companyFundamentals(input.symbol, null, 200),
      openbb.secEquityCatalysts({
        asOf: asOfDate,
        fromDate: nyDate(-365),
        kinds: null,
        limit: 200,
        symbol: input.symbol,
        toDate: null,
      }),
      openbb.corporateActions(input.symbol, "split", null, SPLITS_LIMIT),
    ]);
    return computeShortSqueezeDilution({
      asOfDate,
      catalysts,
      ftd,
      fundamentals: fundamentalRows,
      shortInterest,
      shortVolume,
      splits,
      symbol: input.symbol,
    });
  });

export const openbbRouter = {
  aisVessels,
  changes13f,
  cot,
  dailyPricesState,
  dividends,
  events,
  factors,
  fomcDiff,
  form4State,
  fundamentals,
  ingest,
  insiderClusters: insiderClustersProcedure,
  ipoLockupCalendar,
  ivHistory,
  macro,
  recordRun,
  sec,
  sec13fAccessions,
  secForensicDiff,
  shortSqueezeDilution,
  shorts,
  status,
  volContext,
};
