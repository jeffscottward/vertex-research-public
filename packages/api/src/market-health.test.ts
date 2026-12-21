import type {
  MarketDailyColumns,
  MarketDailySeriesRepository,
} from "@darkfactory/db/server";
import { call, ORPCError } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildMarketHealthTicker,
  clearMarketHealthCache,
  createDefaultMarketHealthProvider,
  loadMarketHealthSnapshot,
  MARKET_HEALTH_SPREADS,
  MARKET_HEALTH_UNIVERSE,
  type MarketHealthQuoteProvider,
  type MarketHealthQuoteSpec,
  marketHealthRouter,
} from "./server/market-health.ts";
import {
  HISTORY_CONFIG,
  historyBar,
  historyResponse,
} from "./server/merged-bars.test-support.ts";
import { resetIbkrPacing } from "./server/merged-bars.ts";

const FIXED_NOW = new Date("2026-12-15T16:00:00.000Z");

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });

const ibkrHistoryPayload = (
  url: string,
  closes: number[],
  stale = false
): Response =>
  historyResponse(
    url,
    closes.map((c, idx) => historyBar(1_764_600_000 + idx * 86_400, c, 1000)),
    {
      fetchedAt: "2026-12-15T15:59:00Z",
      stale,
    }
  );

const yahooChartPayload = (
  price: number,
  prevClose?: number,
  high?: number,
  low?: number,
  time = 1_797_346_000,
  closes?: (number | null)[]
) => ({
  chart: {
    result: [
      {
        indicators: {
          quote: [{ close: closes ?? [prevClose ?? price, price] }],
        },
        meta: {
          ...(prevClose === undefined ? {} : { chartPreviousClose: prevClose }),
          ...(high === undefined ? {} : { regularMarketDayHigh: high }),
          ...(low === undefined ? {} : { regularMarketDayLow: low }),
          regularMarketPrice: price,
          regularMarketTime: time,
        },
      },
    ],
  },
});

const dailyColumns = (
  rows: readonly Readonly<[string, number]>[]
): MarketDailyColumns => ({
  adjClose: rows.map(() => null),
  close: rows.map(([, close]) => close),
  dates: rows.map(([date]) => date),
  high: rows.map(() => null),
  low: rows.map(() => null),
  open: rows.map(() => null),
});

const fakeDailyRepo = (
  data: ReadonlyMap<string, MarketDailyColumns>
): MarketDailySeriesRepository =>
  ({
    loadSeries: vi.fn(async (ids: readonly string[]) => {
      const out = new Map<string, MarketDailyColumns>();
      for (const id of ids) {
        const columns = data.get(id);
        if (columns !== undefined) out.set(id, columns);
      }
      return out;
    }),
  }) as unknown as MarketDailySeriesRepository;

const quoteSpecBySymbol = (symbol: string): MarketHealthQuoteSpec => {
  const found = MARKET_HEALTH_UNIVERSE.find(
    (spec): spec is MarketHealthQuoteSpec =>
      spec.kind === "quote" && spec.symbol === symbol
  );
  if (found === undefined) throw new Error(`missing quote spec ${symbol}`);
  return found;
};

describe("marketHealth service", () => {
  beforeEach(() => {
    clearMarketHealthCache();
    resetIbkrPacing();
  });

  it("defines the 16 universe tickers including BWET and stored-daily US02Y + 10Y-2Y spread", () => {
    expect(MARKET_HEALTH_UNIVERSE.map((t) => t.symbol)).toEqual([
      "ES",
      "NQ",
      "RTY",
      "YM",
      "SPY",
      "QQQ",
      "IWM",
      "DIA",
      "VIX",
      "GC",
      "CL",
      "BWET",
      "DXY",
      "US10Y",
      "US02Y",
      "MOVE",
    ]);
    const ym = quoteSpecBySymbol("YM");
    expect(ym.ibkr?.exchange).toBe("CBOT");
    expect(ym.href).toBe("/charts?symbol=YM&secType=CONTFUT&exchange=CBOT");
    const bwet = quoteSpecBySymbol("BWET");
    expect(bwet).toEqual({
      group: "macro",
      href: "/stock/BWET",
      ibkr: { exchange: "SMART", secType: "STK", symbol: "BWET", useRTH: true },
      kind: "quote",
      name: "Tanker Freight / Shipping (Breakwave ETF)",
      symbol: "BWET",
      unit: "price",
      yahooSymbol: "BWET",
    });
    const dxy = quoteSpecBySymbol("DXY");
    expect(dxy.href).toBeNull();
    expect(dxy.yahooSymbol).toBe("DX-Y.NYB");
    const move = quoteSpecBySymbol("MOVE");
    expect(move.yahooSymbol).toBe("^MOVE");
    const us10y = quoteSpecBySymbol("US10Y");
    expect(us10y.yahooSymbol).toBe("^TNX");

    const us02y = MARKET_HEALTH_UNIVERSE.find((t) => t.symbol === "US02Y");
    expect(us02y).toEqual({
      group: "macro",
      href: null,
      kind: "stored_daily",
      name: "US 2Y Treasury Yield (FRED DGS2)",
      seriesId: "US02Y",
      sourceLabel: "FRED DGS2",
      symbol: "US02Y",
      unit: "yield_pct",
    });

    expect(MARKET_HEALTH_SPREADS).toEqual([
      {
        longSeriesId: "TNX",
        name: "US 10Y minus 2Y yield spread (bp)",
        shortSeriesId: "US02Y",
        symbol: "10Y-2Y",
      },
    ]);
  });

  it("buildMarketHealthTicker handles unavailable, valid, clamped range, and missing prevClose", () => {
    const es = quoteSpecBySymbol("ES");

    const unavailable = buildMarketHealthTicker(es, null);
    expect(unavailable.status).toBe("no_quote");
    expect(unavailable.lastPrice).toBeNull();
    expect(unavailable.dayChange).toBeNull();
    expect(unavailable.note).toBe("No quote returned from IBKR or Yahoo");
    expect(unavailable.sparkline).toEqual([]);

    const customUnavailable = buildMarketHealthTicker(es, null, "custom note");
    expect(customUnavailable.note).toBe("custom note");

    const withRange = buildMarketHealthTicker(es, {
      asOf: "2026-12-15T16:00:00.000Z",
      dayHigh: 6050,
      dayLow: 6000,
      lastPrice: 6060,
      previousClose: 6000,
      source: "ibkr",
      sparkline: [6000, -1, 6060],
      status: "ibkr_live",
    });
    expect(withRange.dayChange).toBe(60);
    expect(withRange.dayChangePct).toBeCloseTo(1.0);
    expect(withRange.rangePosition).toBe(1);
    expect(withRange.sparkline).toEqual([6000, 6060]);

    const flatRangeNoPrev = buildMarketHealthTicker(es, {
      asOf: null,
      dayHigh: 6000,
      dayLow: 6000,
      lastPrice: 6000,
      note: "single bar",
      previousClose: null,
      source: "yahoo",
      sparkline: [6000],
      status: "yahoo_delayed",
    });
    expect(flatRangeNoPrev.dayChange).toBeNull();
    expect(flatRangeNoPrev.dayChangePct).toBeNull();
    expect(flatRangeNoPrev.rangePosition).toBeNull();
    expect(flatRangeNoPrev.note).toBe("single bar");
  });

  it("uses IBKR first, Yahoo for gaps (never 2YY=F), and stored daily series for US02Y and 10Y-2Y", async () => {
    const requestedUrls: string[] = [];
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);
      if (url.startsWith(HISTORY_CONFIG.url)) {
        const body =
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as { symbol?: string })
            : {};
        const sym = body.symbol ?? new URL(url).searchParams.get("symbol");
        if (sym === "ES") {
          return ibkrHistoryPayload(url, [6000, 6042.5], false);
        }
        if (sym === "NQ") {
          return ibkrHistoryPayload(url, [21_100], true);
        }
        return jsonResponse({ error: "not found" }, 404);
      }
      if (new URL(url).hostname === "query1.finance.yahoo.com") {
        if (url.includes("DX-Y.NYB")) {
          return jsonResponse({ chart: { result: [] } }, 200);
        }
        if (url.includes("%5ETNX")) {
          return new Response("upstream error", { status: 500 });
        }
        if (url.includes("%5EMOVE")) {
          return jsonResponse(yahooChartPayload(95.4, 94.1, 96, 93.8));
        }
        if (url.includes("/BWET?")) {
          return jsonResponse(yahooChartPayload(645, 638.5, 655.06, 640.93));
        }
        return jsonResponse(yahooChartPayload(500, 495, 502, 494));
      }
      return new Response("unexpected", { status: 404 });
    });

    const marketDailySeries = fakeDailyRepo(
      new Map([
        [
          "TNX",
          dailyColumns([
            ["2026-12-11", 4.35],
            ["2026-12-12", 4.4],
          ]),
        ],
        [
          "US02Y",
          dailyColumns([
            ["2026-12-11", 4.18],
            ["2026-12-12", 4.22],
          ]),
        ],
      ])
    );

    const snapshot = await loadMarketHealthSnapshot({
      config: HISTORY_CONFIG,
      fetchImpl,
      marketDailySeries,
      now: () => FIXED_NOW,
      skipCache: true,
    });

    expect(requestedUrls.some((url) => url.includes("2YY"))).toBe(false);

    const es = snapshot.tickers.find((t) => t.symbol === "ES");
    expect(es?.status).toBe("ibkr_delayed");
    expect(es?.source).toBe("ibkr");
    expect(es?.lastPrice).toBe(6042.5);
    expect(es?.previousClose).toBe(6000);

    const nq = snapshot.tickers.find((t) => t.symbol === "NQ");
    expect(nq?.status).toBe("ibkr_delayed");
    expect(nq?.note).toBe("IBKR history cache is stale");
    expect(nq?.previousClose).toBeNull();

    const spy = snapshot.tickers.find((t) => t.symbol === "SPY");
    expect(spy?.status).toBe("yahoo_delayed");
    expect(spy?.source).toBe("yahoo");
    expect(spy?.lastPrice).toBe(500);

    const bwet = snapshot.tickers.find((t) => t.symbol === "BWET");
    expect(bwet?.status).toBe("yahoo_delayed");
    expect(bwet?.source).toBe("yahoo");
    expect(bwet?.group).toBe("macro");
    expect(bwet?.name).toBe("Tanker Freight / Shipping (Breakwave ETF)");
    expect(bwet?.href).toBe("/stock/BWET");
    expect(bwet?.lastPrice).toBe(645);
    expect(bwet?.previousClose).toBe(638.5);
    expect(bwet?.dayChange).toBe(6.5);

    const move = snapshot.tickers.find((t) => t.symbol === "MOVE");
    expect(move?.status).toBe("yahoo_delayed");
    expect(move?.lastPrice).toBe(95.4);

    const dxy = snapshot.tickers.find((t) => t.symbol === "DXY");
    expect(dxy?.status).toBe("no_quote");
    expect(dxy?.lastPrice).toBeNull();

    const tnx = snapshot.tickers.find((t) => t.symbol === "US10Y");
    expect(tnx?.status).toBe("no_quote");

    const us02y = snapshot.tickers.find((t) => t.symbol === "US02Y");
    expect(us02y?.status).toBe("stored_daily");
    expect(us02y?.source).toBe("stored_daily");
    expect(us02y?.lastPrice).toBe(4.22);
    expect(us02y?.previousClose).toBe(4.18);
    expect(us02y?.asOf).toBe("2026-12-12");
    expect(us02y?.note).toBe("Stored daily (FRED DGS2)");

    const spread = snapshot.tickers.at(-1);
    expect(spread?.symbol).toBe("10Y-2Y");
    expect(spread?.status).toBe("stored_daily");
    expect(spread?.source).toBe("stored_daily");
    expect(spread?.lastPrice).toBe(18);
    expect(spread?.previousClose).toBe(17);
    expect(spread?.dayChange).toBe(1);
    expect(spread?.asOf).toBe("2026-12-12");
    expect(spread?.sparkline).toEqual([17, 18]);
    expect(snapshot.tickers).toHaveLength(MARKET_HEALTH_UNIVERSE.length + 1);
  });

  it("handles malformed Yahoo responses and fallback to closes when meta lacks price", async () => {
    const provider = createDefaultMarketHealthProvider();
    const dxy = quoteSpecBySymbol("DXY");

    const invalidSchema = await provider.fetchQuote(dxy, {
      config: null,
      fetchImpl: vi.fn(async () => jsonResponse({ bad: true })),
      now: () => FIXED_NOW,
    });
    expect(invalidSchema).toBeNull();

    const noPrice = await provider.fetchQuote(dxy, {
      config: null,
      fetchImpl: vi.fn(async () =>
        jsonResponse({
          chart: {
            result: [{ indicators: { quote: [{ close: [null] }] }, meta: {} }],
          },
        })
      ),
      now: () => FIXED_NOW,
    });
    expect(noPrice).toBeNull();

    const closesOnly = await provider.fetchQuote(dxy, {
      config: null,
      fetchImpl: vi.fn(async () =>
        jsonResponse({
          chart: {
            result: [
              {
                indicators: { quote: [{ close: [105.5, 106.2] }] },
                meta: { regularMarketTime: 0 },
              },
            ],
          },
        })
      ),
      now: () => FIXED_NOW,
    });
    expect(closesOnly?.lastPrice).toBe(106.2);
    expect(closesOnly?.previousClose).toBe(105.5);
    expect(closesOnly?.asOf).toBeNull();

    const chartPrevFallback = await provider.fetchQuote(dxy, {
      config: null,
      fetchImpl: vi.fn(async () =>
        jsonResponse({
          chart: {
            result: [
              {
                indicators: { quote: [{ close: [] }] },
                meta: {
                  chartPreviousClose: 104.5,
                  regularMarketPrice: 105.0,
                  regularMarketTime: 1_797_346_000,
                },
              },
            ],
          },
        })
      ),
      now: () => FIXED_NOW,
    });
    expect(chartPrevFallback?.lastPrice).toBe(105.0);
    expect(chartPrevFallback?.previousClose).toBe(104.5);
    expect(chartPrevFallback?.sparkline).toEqual([105.0]);

    const closesOverChartPrev = await provider.fetchQuote(dxy, {
      config: null,
      fetchImpl: vi.fn(async () =>
        jsonResponse({
          chart: {
            result: [
              {
                indicators: { quote: [{ close: [104.0, 105.2, 106.0] }] },
                meta: {
                  chartPreviousClose: 101.0,
                  regularMarketPrice: 106.0,
                  regularMarketTime: 1_797_346_000,
                },
              },
            ],
          },
        })
      ),
      now: () => FIXED_NOW,
    });

    const metaPrevNoIndicators = await provider.fetchQuote(dxy, {
      config: null,
      fetchImpl: vi.fn(async () =>
        jsonResponse({
          chart: {
            result: [
              {
                meta: {
                  previousClose: 100,
                  regularMarketPrice: 101,
                },
              },
            ],
          },
        })
      ),
      now: () => FIXED_NOW,
    });
    expect(metaPrevNoIndicators?.previousClose).toBe(100);
    expect(metaPrevNoIndicators?.sparkline).toEqual([101]);

    const noPrevClose = await provider.fetchQuote(dxy, {
      config: null,
      fetchImpl: vi.fn(async () =>
        jsonResponse({
          chart: {
            result: [{ meta: { regularMarketPrice: 101 } }],
          },
        })
      ),
      now: () => FIXED_NOW,
    });
    expect(noPrevClose?.previousClose).toBeNull();
    expect(closesOverChartPrev?.previousClose).toBe(105.2);
  });

  it("caches snapshots within TTL across quote provider and marketDailySeries calls", async () => {
    const fetchQuote = vi.fn(async () => ({
      asOf: "2026-12-15T16:00:00.000Z",
      dayHigh: 105,
      dayLow: 95,
      lastPrice: 100,
      previousClose: 99,
      source: "yahoo" as const,
      sparkline: [99, 100],
      status: "yahoo_delayed" as const,
    }));
    const provider: MarketHealthQuoteProvider = { fetchQuote };
    const marketDailySeries = fakeDailyRepo(
      new Map([
        ["TNX", dailyColumns([["2026-12-12", 4.4]])],
        ["US02Y", dailyColumns([["2026-12-12", 4.2]])],
      ])
    );
    const quoteCount = MARKET_HEALTH_UNIVERSE.filter(
      (spec) => spec.kind === "quote"
    ).length;

    const first = await loadMarketHealthSnapshot({
      marketDailySeries,
      now: () => FIXED_NOW,
      provider,
    });
    const second = await loadMarketHealthSnapshot({
      marketDailySeries,
      now: () => new Date(FIXED_NOW.getTime() + 10_000),
      provider,
    });
    expect(second).toBe(first);
    expect(fetchQuote).toHaveBeenCalledTimes(quoteCount);
    expect(marketDailySeries.loadSeries).toHaveBeenCalledTimes(1);
    expect(marketDailySeries.loadSeries).toHaveBeenCalledWith(
      ["US02Y", "TNX"],
      { from: "2026-09-16", to: "2026-12-15" }
    );
  });

  it("enforces operator access on marketHealthRouter.snapshot", async () => {
    await expect(
      call(
        marketHealthRouter.snapshot,
        {},
        {
          context: {
            requireSession: async () => {
              throw new ORPCError("UNAUTHORIZED");
            },
          } as never,
        }
      )
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("serves cached snapshot and forwards marketDailySeries through marketHealthRouter.snapshot", async () => {
    const provider: MarketHealthQuoteProvider = {
      fetchQuote: vi.fn(async () => ({
        asOf: "2026-12-15T16:00:00.000Z",
        dayHigh: 105,
        dayLow: 95,
        lastPrice: 100,
        previousClose: 99,
        source: "yahoo" as const,
        sparkline: [99, 100],
        status: "yahoo_delayed" as const,
      })),
    };
    const preloaded = await loadMarketHealthSnapshot({
      now: () => new Date(),
      provider,
    });
    const operatorContext = (marketDailySeries?: MarketDailySeriesRepository) =>
      ({
        deployStatus: null,
        operatorEmails: ["op@vertex.test"],
        repositories:
          marketDailySeries === undefined ? {} : { marketDailySeries },
        requireSession: async () => ({
          principal: { id: "u1", role: "admin" },
          user: {
            email: "op@vertex.test",
            emailVerified: true,
            id: "u1",
            role: "admin",
            status: "active",
          },
        }),
      }) as never;

    const cachedResult = await call(
      marketHealthRouter.snapshot,
      {},
      { context: operatorContext() }
    );
    expect(cachedResult).toStrictEqual(preloaded);

    // Cache-miss path through router forwards context.repositories.marketDailySeries.
    clearMarketHealthCache();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ chart: { result: [] } }));
    try {
      const repo = fakeDailyRepo(
        new Map([
          ["TNX", dailyColumns([["2026-12-12", 4.35]])],
          ["US02Y", dailyColumns([["2026-12-12", 4.2]])],
        ])
      );
      const freshResult = await call(
        marketHealthRouter.snapshot,
        {},
        { context: operatorContext(repo) }
      );
      expect(repo.loadSeries).toHaveBeenCalledTimes(1);
      expect(
        freshResult.tickers.find((t) => t.symbol === "US02Y")?.lastPrice
      ).toBe(4.2);
      expect(
        freshResult.tickers.find((t) => t.symbol === "10Y-2Y")?.lastPrice
      ).toBe(15);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
