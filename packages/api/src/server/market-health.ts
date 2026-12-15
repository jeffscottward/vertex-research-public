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
import type { ApiContext } from "./context.ts";
import type { DeployStatusConfig } from "./deploy-status.ts";
import type { HistoryBarsRequest } from "./ibkr-history.ts";
import { LIVE_HISTORY_TIMEOUT_MS, loadMergedBars } from "./merged-bars.ts";
import { requireOperator } from "./operator-access.ts";
import { fetchBoundedJson } from "./research-lenses.ts";

// Main Tickers & Futures Market Health service (card vertex-markets-futures-health-board).
// Read-only public market data: IBKR (vertex-history) first via merged-bars pacing, Yahoo Finance
// chart v8 as delayed gap-filler. Designed behind MarketHealthQuoteProvider so a future live-entitled
// feed (IBKR CME L1 or QuantPad Live) plugs in with zero UI rewrite.

const MARKET_HEALTH_CACHE_TTL_MS = 60_000;
const YAHOO_MAX_BYTES = 2 * 1024 * 1024;
const YAHOO_TIMEOUT_MS = 8000;
const YAHOO_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) vertex-research/market-health";

export type MarketHealthTickerSpec = Readonly<{
  symbol: string;
  name: string;
  group: MarketHealthGroup;
  unit: MarketHealthUnit;
  href: string | null;
  yahooSymbol: string;
  ibkr: Readonly<{
    symbol: string;
    secType: HistorySecType;
    exchange: string;
    useRTH: boolean;
  }> | null;
}>;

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
      name: "Dow 30 E-mini",
      symbol: "YM",
      unit: "points",
      yahooSymbol: "YM=F",
    },
    {
      group: "etf",
      href: "/stock/SPY",
      ibkr: { exchange: "SMART", secType: "STK", symbol: "SPY", useRTH: true },
      name: "SPDR S&P 500 ETF",
      symbol: "SPY",
      unit: "price",
      yahooSymbol: "SPY",
    },
    {
      group: "etf",
      href: "/stock/QQQ",
      ibkr: { exchange: "SMART", secType: "STK", symbol: "QQQ", useRTH: true },
      name: "Invesco QQQ Trust",
      symbol: "QQQ",
      unit: "price",
      yahooSymbol: "QQQ",
    },
    {
      group: "etf",
      href: "/stock/IWM",
      ibkr: { exchange: "SMART", secType: "STK", symbol: "IWM", useRTH: true },
      name: "iShares Russell 2000 ETF",
      symbol: "IWM",
      unit: "price",
      yahooSymbol: "IWM",
    },
    {
      group: "etf",
      href: "/stock/DIA",
      ibkr: { exchange: "SMART", secType: "STK", symbol: "DIA", useRTH: true },
      name: "SPDR Dow Jones ETF",
      symbol: "DIA",
      unit: "price",
      yahooSymbol: "DIA",
    },
    {
      group: "macro",
      href: null,
      ibkr: { exchange: "CBOE", secType: "IND", symbol: "VIX", useRTH: true },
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
      name: "WTI Crude Futures",
      symbol: "CL",
      unit: "price",
      yahooSymbol: "CL=F",
    },
    {
      group: "macro",
      href: null,
      ibkr: null,
      name: "US Dollar Index",
      symbol: "DXY",
      unit: "points",
      yahooSymbol: "DX-Y.NYB",
    },
    {
      group: "macro",
      href: null,
      ibkr: null,
      name: "US 10Y Treasury Yield (CBOE TNX)",
      symbol: "US10Y",
      unit: "yield_pct",
      yahooSymbol: "^TNX",
    },
    {
      group: "macro",
      href: null,
      ibkr: null,
      name: "US 2Y Treasury Yield (CBOT 2YY futures)",
      symbol: "US02Y",
      unit: "yield_pct",
      yahooSymbol: "2YY=F",
    },
    {
      group: "macro",
      href: null,
      ibkr: null,
      name: "ICE BofA MOVE Bond Volatility Index",
      symbol: "MOVE",
      unit: "points",
      yahooSymbol: "^MOVE",
    },
  ]);

/**
 * Derived tiles: `symbol` = `long` minus `short`, in basis points. Both legs are tickers of
 * MARKET_HEALTH_UNIVERSE with unit yield_pct.
 */
export type MarketHealthSpreadSpec = Readonly<{
  long: string;
  name: string;
  short: string;
  symbol: string;
}>;

export const MARKET_HEALTH_SPREADS: readonly MarketHealthSpreadSpec[] =
  Object.freeze([
    {
      long: "US10Y",
      name: "US 10Y minus 2Y yield spread (bp)",
      short: "US02Y",
      symbol: "10Y-2Y",
    },
  ]);

const STATUS_RANK: Readonly<Record<MarketHealthStatus, number>> = {
  ibkr_delayed: 1,
  ibkr_live: 0,
  no_quote: 3,
  yahoo_delayed: 2,
};

const toBp = (longPct: number, shortPct: number): number =>
  Math.round((longPct - shortPct) * 10_000) / 100;

/** Session date (YYYY-MM-DD, exchange time) of each leg's last daily bar; null when unknown. */
export type MarketHealthSpreadSessions = Readonly<{
  long: string | null;
  short: string | null;
}>;

/**
 * The spread tile of two yield tickers: value, previous close and sparkline in basis points
 * (long minus short). The tile takes the less live status and the older time of its legs. The
 * change and sparkline need both legs' last daily bars in one session (a futures leg can already
 * be in the next session in the evening) and sparklines of equal length. A missing leg or
 * previous close gives no_quote or a null change; never a zero.
 */
export const buildMarketHealthSpread = (
  spec: MarketHealthSpreadSpec,
  long: MarketHealthTicker | undefined,
  short: MarketHealthTicker | undefined,
  sessions: MarketHealthSpreadSessions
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
  if (
    long === undefined ||
    short === undefined ||
    long.lastPrice === null ||
    short.lastPrice === null ||
    long.source === null ||
    short.source === null
  ) {
    return {
      ...base,
      asOf: null,
      dayChange: null,
      dayChangePct: null,
      lastPrice: null,
      note: `No quote for ${spec.long} or ${spec.short}`,
      previousClose: null,
      source: null,
      sparkline: [],
      status: "no_quote",
    };
  }
  const longDay = sessions.long;
  const shortDay = sessions.short;
  // Legs from different sessions, or of unknown session, cannot give a same-session change or
  // history: the tile keeps only the current value and says why.
  const sameDay = longDay !== null && longDay === shortDay;
  const lastPrice = toBp(long.lastPrice, short.lastPrice);
  const previousClose =
    !sameDay || long.previousClose === null || short.previousClose === null
      ? null
      : toBp(long.previousClose, short.previousClose);
  const dayChange =
    previousClose === null
      ? null
      : Math.round((lastPrice - previousClose) * 100) / 100;
  // Points pair from the end only when both legs hold the same number of sessions.
  const sparkline =
    sameDay && long.sparkline.length === short.sparkline.length
      ? long.sparkline.map((value, index) =>
          toBp(value, short.sparkline[index] as number)
        )
      : [];
  const worse =
    STATUS_RANK[long.status] >= STATUS_RANK[short.status] ? long : short;
  const asOfs = [long.asOf, short.asOf].filter(
    (value): value is string => value !== null
  );
  const note = sameDay
    ? `Derived: ${spec.long} minus ${spec.short}, basis points`
    : `Legs not from one session: ${spec.long} ${longDay ?? "no bar date"}, ${spec.short} ${shortDay ?? "no bar date"}`;
  return {
    ...base,
    asOf: asOfs.length === 2 ? (asOfs.sort()[0] as string) : null,
    dayChange,
    dayChangePct: null,
    lastPrice,
    note,
    previousClose,
    source: worse.source,
    sparkline,
    status: worse.status,
  };
};

export type MarketHealthQuoteSample = Readonly<{
  asOf: string | null;
  /** Session date (YYYY-MM-DD, exchange time) of the last daily bar; null when unknown. */
  sessionDate?: string | null;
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
    spec: MarketHealthTickerSpec,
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
              exchangeTimezoneName: z.string().optional(),
              previousClose: z.number().optional(),
              regularMarketDayHigh: z.number().optional(),
              regularMarketDayLow: z.number().optional(),
              regularMarketPrice: z.number().optional(),
              regularMarketTime: z.number().optional(),
            })
            .optional(),
          timestamp: z.array(z.number().nullable()).optional(),
        })
      )
      .nullable(),
  }),
});

/**
 * YYYY-MM-DD of an epoch-seconds bar time in the exchange time zone (Yahoo daily bars are stamped
 * at the start of their session, so a futures bar opened in the evening carries the next trade
 * date). New York when the zone is absent or unknown; null for a time that is not a date.
 */
export const yahooSessionDate = (
  epochSeconds: number,
  timeZone: string | undefined
): string | null => {
  const at = new Date(epochSeconds * 1000);
  if (!Number.isFinite(at.getTime())) return null;
  const format = (zone: string): string =>
    new Intl.DateTimeFormat("en-CA", {
      day: "2-digit",
      month: "2-digit",
      timeZone: zone,
      year: "numeric",
    }).format(at);
  try {
    return format(timeZone ?? "America/New_York");
  } catch {
    return format("America/New_York");
  }
};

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

export const buildMarketHealthTicker = (
  spec: MarketHealthTickerSpec,
  sample: MarketHealthQuoteSample | null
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
      note: "No quote returned from IBKR or Yahoo",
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
  spec: MarketHealthTickerSpec,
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
    sessionDate: latest.timeIso.slice(0, 10),
    source: "ibkr",
    sparkline: merged.bars.map((row) => row.close),
    status: "ibkr_delayed",
  };
};

const fetchYahooQuote = async (
  spec: MarketHealthTickerSpec,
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
    const isClose = (value: number | null | undefined): value is number =>
      typeof value === "number" && Number.isFinite(value) && value > 0;
    const closes = rawCloses.filter(isClose);
    const meta = entry.meta;
    const lastBar = rawCloses.findLastIndex(isClose);
    const lastStamp = lastBar < 0 ? null : (entry.timestamp?.[lastBar] ?? null);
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
      sessionDate:
        lastStamp === null
          ? null
          : yahooSessionDate(lastStamp, meta?.exchangeTimezoneName),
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
  now?: () => Date;
  provider?: MarketHealthQuoteProvider;
  skipCache?: boolean;
}>;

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

  const quoted = await Promise.all(
    MARKET_HEALTH_UNIVERSE.map(async (spec) => {
      const sample = await provider.fetchQuote(spec, providerOptions);
      return {
        sessionDate: sample?.sessionDate ?? null,
        ticker: buildMarketHealthTicker(spec, sample),
      };
    })
  );
  const bySymbol = new Map(quoted.map((leg) => [leg.ticker.symbol, leg]));
  const tickers = [
    ...quoted.map((leg) => leg.ticker),
    ...MARKET_HEALTH_SPREADS.map((spec) => {
      const long = bySymbol.get(spec.long);
      const short = bySymbol.get(spec.short);
      return buildMarketHealthSpread(spec, long?.ticker, short?.ticker, {
        long: long?.sessionDate ?? null,
        short: short?.sessionDate ?? null,
      });
    }),
  ];

  const snapshot = MarketHealthSnapshotOutputSchema.parse({
    generatedAt: nowDate.toISOString(),
    tickers,
  });

  if (!options.skipCache) {
    cachedSnapshot = { atMs: nowMs, snapshot };
  }

  return snapshot;
};

const os = implement(appContract.marketHealth).$context<ApiContext>();

export const marketHealthRouter = os.router({
  snapshot: os.snapshot
    .use(requireOperator)
    .handler(async ({ context }) =>
      loadMarketHealthSnapshot({ config: context.deployStatus ?? null })
    ),
});
