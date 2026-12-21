import type {
  MarketDailyColumns,
  MarketDailySeriesRepository,
} from "@darkfactory/db/server";
import { implement } from "@orpc/server";
import { z } from "zod";

import { appContract } from "../contract.ts";
import type { HistorySecType } from "../contracts/market-data.ts";
import {
  type MarketHealthGroup,
  type MarketHealthSnapshotOutput,
  MarketHealthSnapshotOutputSchema,
  type MarketHealthSource,
  type MarketHealthStatus,
  type MarketHealthTicker,
  type MarketHealthUnit,
} from "../contracts/market-health.ts";
import {
  addDays,
  CROSS_ASSET_STALE_DAYS,
  daysBetween,
} from "../cross-asset-readouts.ts";
import type { ApiContext } from "./context.ts";
import type { DeployStatusConfig } from "./deploy-status.ts";
import { newYorkDate } from "./gex-context.ts";
import type { HistoryBarsRequest } from "./ibkr-history.ts";
import { LIVE_HISTORY_TIMEOUT_MS, loadMergedBars } from "./merged-bars.ts";
import { requireOperator } from "./operator-access.ts";
import { fetchBoundedJson } from "./research-lenses.ts";

// Main Tickers & Futures Market Health service (card vertex-markets-futures-health-board).
// Read-only public market data: IBKR (vertex-history) first via merged-bars pacing, Yahoo Finance
// chart v8 as delayed gap-filler, and stored daily series (market_daily_series) for US02Y (FRED
// DGS2) and date-paired 10Y-2Y (TNX minus US02Y). Designed behind MarketHealthQuoteProvider so a
// future live-entitled feed (IBKR CME L1 or QuantPad Live) plugs in with zero UI rewrite.

const MARKET_HEALTH_CACHE_TTL_MS = 60_000;
const STORED_DAILY_LOOKBACK_DAYS = 90;
const STORED_DAILY_TIMEOUT_MS = 5000;
const YAHOO_MAX_BYTES = 2 * 1024 * 1024;
const YAHOO_TIMEOUT_MS = 8000;
const YAHOO_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) vertex-research/market-health";

type MarketHealthTickerBase = Readonly<{
  symbol: string;
  name: string;
  group: MarketHealthGroup;
  unit: MarketHealthUnit;
  href: string | null;
}>;

export type MarketHealthQuoteSpec = MarketHealthTickerBase &
  Readonly<{
    kind: "quote";
    yahooSymbol: string;
    ibkr: Readonly<{
      symbol: string;
      secType: HistorySecType;
      exchange: string;
      useRTH: boolean;
    }> | null;
  }>;

export type MarketHealthStoredDailySpec = MarketHealthTickerBase &
  Readonly<{
    kind: "stored_daily";
    seriesId: string;
    sourceLabel: string;
  }>;

export type MarketHealthTickerSpec =
  | MarketHealthQuoteSpec
  | MarketHealthStoredDailySpec;

const contFutHref = (symbol: string, exchange: string): string =>
  `/charts?symbol=${symbol}&secType=CONTFUT&exchange=${exchange}`;

export const MARKET_HEALTH_UNIVERSE: readonly MarketHealthTickerSpec[] =
  Object.freeze([
    {
      group: "futures",
      href: contFutHref("ES", "CME"),
      ibkr: {
        exchange: "CME",
        secType: "CONTFUT",
        symbol: "ES",
        useRTH: false,
      },
      kind: "quote",
      name: "S&P 500 E-mini",
      symbol: "ES",
      unit: "points",
      yahooSymbol: "ES=F",
    },
    {
      group: "futures",
      href: contFutHref("NQ", "CME"),
      ibkr: {
        exchange: "CME",
        secType: "CONTFUT",
        symbol: "NQ",
        useRTH: false,
      },
      kind: "quote",
      name: "Nasdaq 100 E-mini",
      symbol: "NQ",
      unit: "points",
      yahooSymbol: "NQ=F",
    },
    {
      group: "futures",
      href: contFutHref("RTY", "CME"),
      ibkr: {
        exchange: "CME",
        secType: "CONTFUT",
        symbol: "RTY",
        useRTH: false,
      },
      kind: "quote",
      name: "Russell 2000 E-mini",
      symbol: "RTY",
      unit: "points",
      yahooSymbol: "RTY=F",
    },
    {
      group: "futures",
      href: contFutHref("YM", "CBOT"),
      ibkr: {
        exchange: "CBOT",
        secType: "CONTFUT",
        symbol: "YM",
        useRTH: false,
      },
      kind: "quote",
      name: "Dow 30 E-mini",
      symbol: "YM",
      unit: "points",
      yahooSymbol: "YM=F",
    },
    {
      group: "etf",
      href: "/stock/SPY",
      ibkr: { exchange: "SMART", secType: "STK", symbol: "SPY", useRTH: true },
      kind: "quote",
      name: "SPDR S&P 500 ETF",
      symbol: "SPY",
      unit: "price",
      yahooSymbol: "SPY",
    },
    {
      group: "etf",
      href: "/stock/QQQ",
      ibkr: { exchange: "SMART", secType: "STK", symbol: "QQQ", useRTH: true },
      kind: "quote",
      name: "Invesco QQQ Trust",
      symbol: "QQQ",
      unit: "price",
      yahooSymbol: "QQQ",
    },
    {
      group: "etf",
      href: "/stock/IWM",
      ibkr: { exchange: "SMART", secType: "STK", symbol: "IWM", useRTH: true },
      kind: "quote",
      name: "iShares Russell 2000 ETF",
      symbol: "IWM",
      unit: "price",
      yahooSymbol: "IWM",
    },
    {
      group: "etf",
      href: "/stock/DIA",
      ibkr: { exchange: "SMART", secType: "STK", symbol: "DIA", useRTH: true },
      kind: "quote",
      name: "SPDR Dow Jones ETF",
      symbol: "DIA",
      unit: "price",
      yahooSymbol: "DIA",
    },
    {
      group: "macro",
      href: null,
      ibkr: { exchange: "CBOE", secType: "IND", symbol: "VIX", useRTH: true },
      kind: "quote",
      name: "CBOE Volatility Index",
      symbol: "VIX",
      unit: "points",
      yahooSymbol: "^VIX",
    },
    {
      group: "macro",
      href: contFutHref("GC", "COMEX"),
      ibkr: {
        exchange: "COMEX",
        secType: "CONTFUT",
        symbol: "GC",
        useRTH: false,
      },
      kind: "quote",
      name: "Gold Futures",
      symbol: "GC",
      unit: "price",
      yahooSymbol: "GC=F",
    },
    {
      group: "macro",
      href: contFutHref("CL", "NYMEX"),
      ibkr: {
        exchange: "NYMEX",
        secType: "CONTFUT",
        symbol: "CL",
        useRTH: false,
      },
      kind: "quote",
      name: "WTI Crude Futures",
      symbol: "CL",
      unit: "price",
      yahooSymbol: "CL=F",
    },
    {
      group: "macro",
      href: "/stock/BWET",
      ibkr: { exchange: "SMART", secType: "STK", symbol: "BWET", useRTH: true },
      kind: "quote",
      name: "Tanker Freight / Shipping (Breakwave ETF)",
      symbol: "BWET",
      unit: "price",
      yahooSymbol: "BWET",
    },
    {
      group: "macro",
      href: null,
      ibkr: null,
      kind: "quote",
      name: "US Dollar Index",
      symbol: "DXY",
      unit: "points",
      yahooSymbol: "DX-Y.NYB",
    },
    {
      group: "macro",
      href: null,
      ibkr: null,
      kind: "quote",
      name: "US 10Y Treasury Yield (CBOE TNX)",
      symbol: "US10Y",
      unit: "yield_pct",
      yahooSymbol: "^TNX",
    },
    {
      group: "macro",
      href: null,
      kind: "stored_daily",
      name: "US 2Y Treasury Yield (FRED DGS2)",
      seriesId: "US02Y",
      sourceLabel: "FRED DGS2",
      symbol: "US02Y",
      unit: "yield_pct",
    },
    {
      group: "macro",
      href: null,
      ibkr: null,
      kind: "quote",
      name: "ICE BofA MOVE Bond Volatility Index",
      symbol: "MOVE",
      unit: "points",
      yahooSymbol: "^MOVE",
    },
  ]);

/**
 * Derived tiles: `symbol` = `longSeriesId` minus `shortSeriesId`, in basis points, paired by
 * exact calendar date from `market_daily_series`. Both series are stored in percent.
 */
export type MarketHealthSpreadSpec = Readonly<{
  longSeriesId: string;
  name: string;
  shortSeriesId: string;
  symbol: string;
}>;

export const MARKET_HEALTH_SPREADS: readonly MarketHealthSpreadSpec[] =
  Object.freeze([
    {
      longSeriesId: "TNX",
      name: "US 10Y minus 2Y yield spread (bp)",
      shortSeriesId: "US02Y",
      symbol: "10Y-2Y",
    },
  ]);

export type StoredDailyLoadResult =
  | Readonly<{ kind: "ok"; series: ReadonlyMap<string, MarketDailyColumns> }>
  | Readonly<{ kind: "unconfigured"; note: string }>
  | Readonly<{ kind: "failed"; note: string }>;

export type MarketHealthQuoteSample = Readonly<{
  asOf: string | null;
  dayHigh: number | null;
  dayLow: number | null;
  lastPrice: number;
  note?: string | null;
  previousClose: number | null;
  source: MarketHealthSource;
  sparkline: readonly number[];
  status: Exclude<MarketHealthStatus, "no_quote">;
}>;

export type MarketHealthProviderOptions = Readonly<{
  config: DeployStatusConfig | null;
  fetchImpl: typeof fetch;
  now: () => Date;
}>;

export interface MarketHealthQuoteProvider {
  readonly fetchQuote: (
    spec: MarketHealthQuoteSpec,
    options: MarketHealthProviderOptions
  ) => Promise<MarketHealthQuoteSample | null>;
}

const YahooHealthChartSchema = z.object({
  chart: z.object({
    result: z
      .array(
        z.object({
          indicators: z
            .object({
              quote: z
                .array(
                  z.object({
                    close: z.array(z.number().nullable()).optional(),
                  })
                )
                .optional(),
            })
            .optional(),
          meta: z
            .object({
              chartPreviousClose: z.number().optional(),
              previousClose: z.number().optional(),
              regularMarketDayHigh: z.number().optional(),
              regularMarketDayLow: z.number().optional(),
              regularMarketPrice: z.number().optional(),
              regularMarketTime: z.number().optional(),
            })
            .optional(),
        })
      )
      .nullable(),
  }),
});

const positiveOrNull = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;

const computeRangePosition = (
  lastPrice: number,
  dayLow: number | null,
  dayHigh: number | null
): number | null => {
  if (dayLow === null || dayHigh === null || dayHigh <= dayLow) return null;
  const raw = (lastPrice - dayLow) / (dayHigh - dayLow);
  return Math.min(1, Math.max(0, raw));
};

type StoredDailyPoint = Readonly<{
  close: number;
  date: string;
  high: number | null;
  low: number | null;
}>;

const extractPositivePoints = (
  columns: MarketDailyColumns | undefined
): readonly StoredDailyPoint[] => {
  if (columns === undefined) return [];
  const points: StoredDailyPoint[] = [];
  for (const [index, date] of columns.dates.entries()) {
    const close = positiveOrNull(columns.close[index]);
    if (close === null) continue;
    points.push({
      close,
      date,
      high: positiveOrNull(columns.high[index]),
      low: positiveOrNull(columns.low[index]),
    });
  }
  return points;
};

const loadStoredDailySeries = async (
  repo: MarketDailySeriesRepository | undefined,
  ids: readonly string[],
  from: string,
  to: string,
  timeoutMs: number
): Promise<StoredDailyLoadResult> => {
  if (repo === undefined) {
    return {
      kind: "unconfigured",
      note: "Daily price series storage is not configured",
    };
  }
  let timer: Parameters<typeof clearTimeout>[0];
  try {
    const series = await Promise.race([
      repo.loadSeries(ids, { from, to }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("stored daily read timeout")),
          timeoutMs
        );
      }),
    ]);
    return { kind: "ok", series };
  } catch {
    return { kind: "failed", note: "Daily price series read failed" };
  } finally {
    clearTimeout(timer);
  }
};

export const sampleFromStoredDaily = (
  spec: MarketHealthStoredDailySpec,
  loaded: StoredDailyLoadResult,
  todayNy: string
): Readonly<{
  noQuoteNote?: string;
  sample: MarketHealthQuoteSample | null;
}> => {
  if (loaded.kind !== "ok") {
    return { noQuoteNote: loaded.note, sample: null };
  }
  const points = extractPositivePoints(loaded.series.get(spec.seriesId));
  const latest = points.at(-1);
  if (latest === undefined) {
    return {
      noQuoteNote: `No recent stored daily bars for ${spec.seriesId}`,
      sample: null,
    };
  }
  const prior = points.at(-2);
  const ageDays = daysBetween(latest.date, todayNy);
  const baseNote = `Stored daily (${spec.sourceLabel})`;
  const note =
    ageDays > CROSS_ASSET_STALE_DAYS
      ? `${baseNote}; stale (${ageDays}d old)`
      : baseNote;
  return {
    sample: {
      asOf: latest.date,
      dayHigh: latest.high,
      dayLow: latest.low,
      lastPrice: latest.close,
      note,
      previousClose: prior === undefined ? null : prior.close,
      source: "stored_daily",
      sparkline: points.map((point) => point.close),
      status: "stored_daily",
    },
  };
};

/**
 * Computes a yield spread tile in basis points (`longSeriesId` minus `shortSeriesId`) by
 * inner-joining stored daily closes on exact `YYYY-MM-DD` calendar dates. Never coerces missing
 * or non-overlapping series to zero.
 */
export const buildStoredDailySpread = (
  spec: MarketHealthSpreadSpec,
  loaded: StoredDailyLoadResult,
  todayNy: string
): MarketHealthTicker => {
  const base = {
    dayHigh: null,
    dayLow: null,
    group: "macro" as const,
    href: null,
    name: spec.name,
    rangePosition: null,
    symbol: spec.symbol,
    unit: "spread_bp" as const,
  };
  if (loaded.kind !== "ok") {
    return {
      ...base,
      asOf: null,
      dayChange: null,
      dayChangePct: null,
      lastPrice: null,
      note: loaded.note,
      previousClose: null,
      source: null,
      sparkline: [],
      status: "no_quote",
    };
  }
  const longPoints = extractPositivePoints(
    loaded.series.get(spec.longSeriesId)
  );
  const shortPoints = extractPositivePoints(
    loaded.series.get(spec.shortSeriesId)
  );
  const longLast = longPoints.at(-1);
  const shortLast = shortPoints.at(-1);
  if (longLast === undefined || shortLast === undefined) {
    return {
      ...base,
      asOf: null,
      dayChange: null,
      dayChangePct: null,
      lastPrice: null,
      note: `Stored daily series missing for ${spec.longSeriesId} or ${spec.shortSeriesId}`,
      previousClose: null,
      source: null,
      sparkline: [],
      status: "no_quote",
    };
  }
  const shortByDate = new Map(
    shortPoints.map((point) => [point.date, point.close])
  );
  const paired: Readonly<{ bp: number; date: string }>[] = [];
  for (const longPoint of longPoints) {
    const shortClose = shortByDate.get(longPoint.date);
    if (shortClose !== undefined) {
      paired.push({
        bp: Math.round((longPoint.close - shortClose) * 10_000) / 100 + 0,
        date: longPoint.date,
      });
    }
  }
  const latest = paired.at(-1);
  if (latest === undefined) {
    return {
      ...base,
      asOf: null,
      dayChange: null,
      dayChangePct: null,
      lastPrice: null,
      note: `No overlapping stored daily dates for ${spec.longSeriesId} and ${spec.shortSeriesId}`,
      previousClose: null,
      source: null,
      sparkline: [],
      status: "no_quote",
    };
  }
  const prior = paired.at(-2);
  const previousClose = prior === undefined ? null : prior.bp;
  const dayChange =
    previousClose === null
      ? null
      : Math.round((latest.bp - previousClose) * 100) / 100 + 0;
  const noteParts = [
    `Stored daily closes: ${spec.longSeriesId} minus ${spec.shortSeriesId} (bp)`,
  ];
  if (longLast.date !== shortLast.date) {
    noteParts.push(
      `paired through ${latest.date} (${spec.longSeriesId} ${longLast.date}, ${spec.shortSeriesId} ${shortLast.date})`
    );
  }
  const ageDays = daysBetween(latest.date, todayNy);
  if (ageDays > CROSS_ASSET_STALE_DAYS) {
    noteParts.push(`stale (${ageDays}d old)`);
  }
  return {
    ...base,
    asOf: latest.date,
    dayChange,
    dayChangePct: null,
    lastPrice: latest.bp,
    note: noteParts.join("; "),
    previousClose,
    source: "stored_daily",
    sparkline: paired.slice(-20).map((point) => point.bp),
    status: "stored_daily",
  };
};

export const buildMarketHealthTicker = (
  spec: MarketHealthTickerSpec,
  sample: MarketHealthQuoteSample | null,
  noQuoteNote?: string
): MarketHealthTicker => {
  if (sample === null) {
    return {
      asOf: null,
      dayChange: null,
      dayChangePct: null,
      dayHigh: null,
      dayLow: null,
      group: spec.group,
      href: spec.href,
      lastPrice: null,
      name: spec.name,
      note: noQuoteNote ?? "No quote returned from IBKR or Yahoo",
      previousClose: null,
      rangePosition: null,
      source: null,
      sparkline: [],
      status: "no_quote",
      symbol: spec.symbol,
      unit: spec.unit,
    };
  }

  const prev = positiveOrNull(sample.previousClose);
  const dayChange = prev === null ? null : sample.lastPrice - prev;
  const dayChangePct =
    prev === null || dayChange === null ? null : (dayChange / prev) * 100;
  const dayHigh = positiveOrNull(sample.dayHigh);
  const dayLow = positiveOrNull(sample.dayLow);
  const sparkline = sample.sparkline
    .filter((point) => Number.isFinite(point) && point > 0)
    .slice(-20);

  return {
    asOf: sample.asOf,
    dayChange,
    dayChangePct,
    dayHigh,
    dayLow,
    group: spec.group,
    href: spec.href,
    lastPrice: sample.lastPrice,
    name: spec.name,
    note: sample.note ?? null,
    previousClose: prev,
    rangePosition: computeRangePosition(sample.lastPrice, dayLow, dayHigh),
    source: sample.source,
    sparkline,
    status: sample.status,
    symbol: spec.symbol,
    unit: spec.unit,
  };
};

type IbkrBarRow = Readonly<{
  close: number;
  high: number;
  low: number;
  timeIso: string;
}>;

const fetchIbkrQuote = async (
  spec: MarketHealthQuoteSpec,
  options: MarketHealthProviderOptions
): Promise<MarketHealthQuoteSample | null> => {
  if (spec.ibkr === null) return null;
  const request: HistoryBarsRequest = {
    barSize: "1 day",
    currency: "USD",
    duration: "10 D",
    exchange: spec.ibkr.exchange,
    secType: spec.ibkr.secType,
    symbol: spec.ibkr.symbol,
    useRTH: spec.ibkr.useRTH,
    whatToShow: "TRADES",
  };
  const merged = await loadMergedBars<IbkrBarRow>({
    config: options.config,
    fromIbkr: (bar) => ({
      close: bar.c,
      high: bar.h,
      low: bar.l,
      timeIso: new Date(bar.t * 1000).toISOString(),
    }),
    ibkrOnly: true,
    keyOf: (row) => row.timeIso,
    options: {
      fetch: options.fetchImpl,
      now: options.now,
      timeoutMs: LIVE_HISTORY_TIMEOUT_MS,
    },
    request,
    site: "market-health",
    yahoo: Promise.resolve.bind(
      Promise,
      [] as readonly IbkrBarRow[]
    ) as () => Promise<readonly IbkrBarRow[]>,
  });

  const latest = merged.bars.at(-1);
  if (latest === undefined || merged.history === null) return null;
  const prior = merged.bars.at(-2);

  return {
    asOf: merged.history.fetchedAt,
    dayHigh: positiveOrNull(latest.high),
    dayLow: positiveOrNull(latest.low),
    lastPrice: latest.close,
    note: merged.history.stale
      ? "IBKR history cache is stale"
      : "IBKR historical bars (delayed)",
    previousClose: prior === undefined ? null : prior.close,
    source: "ibkr",
    sparkline: merged.bars.map((row) => row.close),
    status: "ibkr_delayed",
  };
};

const fetchYahooQuote = async (
  spec: MarketHealthQuoteSpec,
  options: MarketHealthProviderOptions
): Promise<MarketHealthQuoteSample | null> => {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    spec.yahooSymbol
  )}?range=5d&interval=1d`;
  try {
    const raw = await fetchBoundedJson(
      {
        headers: { "user-agent": YAHOO_USER_AGENT },
        label: "Yahoo Finance",
        maxBytes: YAHOO_MAX_BYTES,
        url,
      },
      {
        fetch: options.fetchImpl,
        timeoutMs: YAHOO_TIMEOUT_MS,
      }
    );
    const parsed = YahooHealthChartSchema.safeParse(raw);
    if (!parsed.success) return null;
    const entry = parsed.data.chart.result?.[0];
    if (entry === undefined) return null;

    const rawCloses = entry.indicators?.quote?.[0]?.close ?? [];
    const closes = rawCloses.filter(
      (value): value is number =>
        typeof value === "number" && Number.isFinite(value) && value > 0
    );
    const meta = entry.meta;
    const lastPrice =
      positiveOrNull(meta?.regularMarketPrice) ?? closes.at(-1) ?? null;
    if (lastPrice === null) return null;

    const previousClose =
      positiveOrNull(meta?.previousClose) ??
      closes.at(-2) ??
      positiveOrNull(meta?.chartPreviousClose) ??
      null;
    const asOf =
      typeof meta?.regularMarketTime === "number" &&
      Number.isFinite(meta.regularMarketTime) &&
      meta.regularMarketTime > 0
        ? new Date(meta.regularMarketTime * 1000).toISOString()
        : null;

    return {
      asOf,
      dayHigh: positiveOrNull(meta?.regularMarketDayHigh),
      dayLow: positiveOrNull(meta?.regularMarketDayLow),
      lastPrice,
      note: "Yahoo Finance delayed quote",
      previousClose,
      source: "yahoo",
      sparkline: closes.length > 0 ? closes : [lastPrice],
      status: "yahoo_delayed",
    };
  } catch {
    return null;
  }
};

export const createDefaultMarketHealthProvider =
  (): MarketHealthQuoteProvider => ({
    fetchQuote: async (spec, options) => {
      const ibkr = await fetchIbkrQuote(spec, options);
      if (ibkr !== null) return ibkr;
      return fetchYahooQuote(spec, options);
    },
  });

let cachedSnapshot: Readonly<{
  atMs: number;
  snapshot: MarketHealthSnapshotOutput;
}> | null = null;

export const clearMarketHealthCache = (): void => {
  cachedSnapshot = null;
};

export type LoadMarketHealthOptions = Readonly<{
  config?: DeployStatusConfig | null;
  fetchImpl?: typeof fetch;
  marketDailySeries?: MarketDailySeriesRepository;
  now?: () => Date;
  provider?: MarketHealthQuoteProvider;
  skipCache?: boolean;
  storedDailyTimeoutMs?: number;
}>;

const STORED_DAILY_SERIES_IDS: readonly string[] = Object.freeze([
  ...new Set([
    ...MARKET_HEALTH_UNIVERSE.filter(
      (spec): spec is MarketHealthStoredDailySpec =>
        spec.kind === "stored_daily"
    ).map((spec) => spec.seriesId),
    ...MARKET_HEALTH_SPREADS.flatMap((spec) => [
      spec.longSeriesId,
      spec.shortSeriesId,
    ]),
  ]),
]);

export const loadMarketHealthSnapshot = async (
  options: LoadMarketHealthOptions = {}
): Promise<MarketHealthSnapshotOutput> => {
  const nowFn = options.now ?? (() => new Date());
  const nowDate = nowFn();
  const nowMs = nowDate.getTime();

  if (
    !options.skipCache &&
    cachedSnapshot !== null &&
    nowMs - cachedSnapshot.atMs < MARKET_HEALTH_CACHE_TTL_MS
  ) {
    return cachedSnapshot.snapshot;
  }

  const provider = options.provider ?? createDefaultMarketHealthProvider();
  const providerOptions: MarketHealthProviderOptions = {
    config: options.config ?? null,
    fetchImpl: options.fetchImpl ?? fetch,
    now: nowFn,
  };
  const todayNy = newYorkDate(nowDate);
  const from = addDays(todayNy, -STORED_DAILY_LOOKBACK_DAYS);

  const [storedResult, quoteSamples] = await Promise.all([
    loadStoredDailySeries(
      options.marketDailySeries,
      STORED_DAILY_SERIES_IDS,
      from,
      todayNy,
      options.storedDailyTimeoutMs ?? STORED_DAILY_TIMEOUT_MS
    ),
    Promise.all(
      MARKET_HEALTH_UNIVERSE.map(async (spec) =>
        spec.kind === "quote"
          ? await provider.fetchQuote(spec, providerOptions)
          : null
      )
    ),
  ]);

  const universeTickers = MARKET_HEALTH_UNIVERSE.map((spec, index) => {
    if (spec.kind === "stored_daily") {
      const resolved = sampleFromStoredDaily(spec, storedResult, todayNy);
      return buildMarketHealthTicker(
        spec,
        resolved.sample,
        resolved.noQuoteNote
      );
    }
    return buildMarketHealthTicker(spec, quoteSamples[index] ?? null);
  });

  const tickers = [
    ...universeTickers,
    ...MARKET_HEALTH_SPREADS.map((spec) =>
      buildStoredDailySpread(spec, storedResult, todayNy)
    ),
  ];

  const snapshot = MarketHealthSnapshotOutputSchema.parse({
    generatedAt: nowDate.toISOString(),
    tickers,
  });

  if (!options.skipCache && storedResult.kind !== "failed") {
    cachedSnapshot = { atMs: nowMs, snapshot };
  }

  return snapshot;
};

const os = implement(appContract.marketHealth).$context<ApiContext>();

export const marketHealthRouter = os.router({
  snapshot: os.snapshot.use(requireOperator).handler(({ context }) => {
    const { marketDailySeries } = context.repositories;
    return loadMarketHealthSnapshot({
      config: context.deployStatus ?? null,
      ...(marketDailySeries === undefined ? {} : { marketDailySeries }),
    });
  }),
});
