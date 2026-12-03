import { call, ORPCError } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildMarketHealthTicker,
  clearMarketHealthCache,
  createDefaultMarketHealthProvider,
  loadMarketHealthSnapshot,
  MARKET_HEALTH_UNIVERSE,
  type MarketHealthQuoteProvider,
  marketHealthRouter,
} from "./server/market-health.ts";
import { resetIbkrPacing } from "./server/merged-bars.ts";
import {
  HISTORY_CONFIG,
  historyBar,
  historyResponse,
} from "./server/merged-bars.test-support.ts";

const FIXED_NOW = new Date("2026-12-03T16:00:00.000Z");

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
      fetchedAt: "2026-12-03T15:59:00Z",
      stale,
    }
  );

const yahooChartPayload = (
  price: number,
  prevClose?: number,
  high?: number,
  low?: number,
  time = 1_764_777_600,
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

describe("marketHealth service", () => {
  beforeEach(() => {
    clearMarketHealthCache();
    resetIbkrPacing();
  });

  it("defines the 13 core tickers with expected exchanges and hrefs", () => {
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
      "DXY",
      "TNX",
    ]);
    const ym = MARKET_HEALTH_UNIVERSE.find((t) => t.symbol === "YM");
    expect(ym?.ibkr?.exchange).toBe("CBOT");
    expect(ym?.href).toBe("/charts?symbol=YM&secType=CONTFUT&exchange=CBOT");
    const dxy = MARKET_HEALTH_UNIVERSE.find((t) => t.symbol === "DXY");
    expect(dxy?.href).toBeNull();
    expect(dxy?.yahooSymbol).toBe("DX-Y.NYB");
  });

  it("buildMarketHealthTicker handles unavailable, valid, clamped range, and missing prevClose", () => {
    const es = MARKET_HEALTH_UNIVERSE[0];
    if (es === undefined) throw new Error("missing ES");

    const unavailable = buildMarketHealthTicker(es, null);
    expect(unavailable.status).toBe("no_quote");
    expect(unavailable.lastPrice).toBeNull();
    expect(unavailable.dayChange).toBeNull();
    expect(unavailable.sparkline).toEqual([]);

    const withRange = buildMarketHealthTicker(es, {
      asOf: "2026-12-03T16:00:00.000Z",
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

  it("uses IBKR first when configured and falls back to Yahoo for gaps", async () => {
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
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
        return jsonResponse(yahooChartPayload(500, 495, 502, 494));
      }
      return new Response("unexpected", { status: 404 });
    });

    const snapshot = await loadMarketHealthSnapshot({
      config: HISTORY_CONFIG,
      fetchImpl,
      now: () => FIXED_NOW,
      skipCache: true,
    });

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

    const dxy = snapshot.tickers.find((t) => t.symbol === "DXY");
    expect(dxy?.status).toBe("no_quote");
    expect(dxy?.lastPrice).toBeNull();

    const tnx = snapshot.tickers.find((t) => t.symbol === "TNX");
    expect(tnx?.status).toBe("no_quote");
  });

  it("handles malformed Yahoo responses and fallback to closes when meta lacks price", async () => {
    const provider = createDefaultMarketHealthProvider();
    const dxy = MARKET_HEALTH_UNIVERSE.find((t) => t.symbol === "DXY");
    if (dxy === undefined) throw new Error("missing DXY");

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
                  regularMarketTime: 1_764_777_600,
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
                  regularMarketTime: 1_764_777_600,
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

  it("caches snapshots within TTL and supports custom provider", async () => {
    const fetchQuote = vi.fn(async () => ({
      asOf: "2026-12-03T16:00:00.000Z",
      dayHigh: 105,
      dayLow: 95,
      lastPrice: 100,
      previousClose: 99,
      source: "yahoo" as const,
      sparkline: [99, 100],
      status: "yahoo_delayed" as const,
    }));
    const provider: MarketHealthQuoteProvider = { fetchQuote };

    const first = await loadMarketHealthSnapshot({
      now: () => FIXED_NOW,
      provider,
    });
    const second = await loadMarketHealthSnapshot({
      now: () => new Date(FIXED_NOW.getTime() + 10_000),
      provider,
    });
    expect(second).toBe(first);
    expect(fetchQuote).toHaveBeenCalledTimes(MARKET_HEALTH_UNIVERSE.length);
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

  it("serves cached snapshot through marketHealthRouter.snapshot for an operator", async () => {
    const provider: MarketHealthQuoteProvider = {
      fetchQuote: vi.fn(async () => ({
        asOf: "2026-12-03T16:00:00.000Z",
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
    const result = await call(
      marketHealthRouter.snapshot,
      {},
      {
        context: {
          deployStatus: null,
          operatorEmails: ["op@vertex.test"],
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
        } as never,
      }
    );
    expect(result).toStrictEqual(preloaded);
  });
});
