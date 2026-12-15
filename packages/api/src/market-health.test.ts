import { call, ORPCError } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MarketHealthTickerSchema } from "./contracts/market-health.ts";
import {
  buildMarketHealthSpread,
  buildMarketHealthTicker,
  clearMarketHealthCache,
  createDefaultMarketHealthProvider,
  loadMarketHealthSnapshot,
  MARKET_HEALTH_SPREADS,
  MARKET_HEALTH_UNIVERSE,
  type MarketHealthQuoteProvider,
  marketHealthRouter,
  yahooSessionDate,
} from "./server/market-health.ts";
import {
  HISTORY_CONFIG,
  historyBar,
  historyResponse,
} from "./server/merged-bars.test-support.ts";
import { resetIbkrPacing } from "./server/merged-bars.ts";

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

describe("market health 10Y-2Y spread", () => {
  const spec = MARKET_HEALTH_SPREADS[0];
  if (spec === undefined) throw new Error("missing spread spec");
  const leg = (
    symbol: string,
    overrides: Partial<Parameters<typeof buildMarketHealthSpread>[1] & object>
  ) =>
    MarketHealthTickerSchema.parse({
      asOf: "2026-12-03T15:55:00.000Z",
      dayChange: 0,
      dayChangePct: 0,
      dayHigh: null,
      dayLow: null,
      group: "macro",
      href: null,
      lastPrice: 4,
      name: symbol,
      note: null,
      previousClose: 4,
      rangePosition: null,
      source: "yahoo",
      sparkline: [4],
      status: "yahoo_delayed",
      symbol,
      unit: "yield_pct",
      ...overrides,
    });

  it("is US10Y minus US02Y in basis points, negative when the curve is inverted", () => {
    expect(spec).toEqual({
      long: "US10Y",
      name: "US 10Y minus 2Y yield spread (bp)",
      short: "US02Y",
      symbol: "10Y-2Y",
    });
    const spread = buildMarketHealthSpread(
      spec,
      leg("US10Y", {
        asOf: "2026-12-03T16:00:00.000Z",
        lastPrice: 4.871,
        previousClose: 4.937,
        source: "ibkr",
        sparkline: [4.95, 4.871],
        status: "ibkr_delayed",
      }),
      leg("US02Y", {
        lastPrice: 4.82,
        previousClose: 4.815,
        sparkline: [4.82, 4.84],
      }),
      { long: "2026-12-03", short: "2026-12-03" }
    );
    expect(spread.lastPrice).toBe(5.1);
    expect(spread.previousClose).toBe(12.2);
    expect(spread.dayChange).toBe(-7.1);
    expect(spread.dayChangePct).toBeNull();
    expect(spread.sparkline).toEqual([13, 3.1]);
    expect(spread.status).toBe("yahoo_delayed");
    expect(spread.source).toBe("yahoo");
    expect(spread.asOf).toBe("2026-12-03T15:55:00.000Z");
    expect(spread.unit).toBe("spread_bp");
    expect(MarketHealthTickerSchema.parse(spread)).toEqual(spread);

    const inverted = buildMarketHealthSpread(
      spec,
      leg("US10Y", { lastPrice: 4, previousClose: null }),
      leg("US02Y", {
        asOf: null,
        lastPrice: 4.5,
        source: "ibkr",
        status: "ibkr_live",
      }),
      { long: "2026-12-03", short: null }
    );
    expect(inverted.lastPrice).toBe(-50);
    expect(inverted.previousClose).toBeNull();
    expect(inverted.dayChange).toBeNull();
    expect(inverted.asOf).toBeNull();
    expect(inverted.status).toBe("yahoo_delayed");
    expect(MarketHealthTickerSchema.parse(inverted).lastPrice).toBe(-50);
    expect(inverted.note).toBe(
      "Legs not from one session: US10Y 2026-12-03, US02Y no bar date"
    );
    expect(inverted.sparkline).toEqual([]);

    const mixedDays = buildMarketHealthSpread(
      spec,
      leg("US10Y", { asOf: "2026-12-15T14:41:44.000Z" }),
      leg("US02Y", { asOf: "2026-12-11T03:32:12.000Z" }),
      // The futures leg reopened in the evening: its last bar is already the next session.
      { long: "2026-12-15", short: "2026-12-16" }
    );
    expect(mixedDays.note).toBe(
      "Legs not from one session: US10Y 2026-12-15, US02Y 2026-12-16"
    );
    expect(mixedDays.asOf).toBe("2026-12-11T03:32:12.000Z");
    expect(mixedDays.dayChange).toBeNull();
    expect(mixedDays.previousClose).toBeNull();
    expect(mixedDays.sparkline).toEqual([]);
    const unequal = buildMarketHealthSpread(
      spec,
      leg("US10Y", { sparkline: [4, 4.1, 4.2] }),
      leg("US02Y", { sparkline: [3.9, 4] }),
      { long: "2026-12-03", short: "2026-12-03" }
    );
    expect(unequal.sparkline).toEqual([]);
    expect(unequal.dayChange).toBe(0);
    expect(
      buildMarketHealthSpread(
        spec,
        leg("US10Y", { asOf: null }),
        leg("US02Y", {}),
        { long: null, short: null }
      ).asOf
    ).toBeNull();
  });

  it("gives no_quote, never zero, when a leg has no quote", () => {
    const missing = buildMarketHealthSpread(spec, undefined, leg("US02Y", {}), {
      long: null,
      short: null,
    });
    expect(missing.status).toBe("no_quote");
    expect(missing.lastPrice).toBeNull();
    expect(missing.note).toBe("No quote for US10Y or US02Y");
    expect(MarketHealthTickerSchema.parse(missing).status).toBe("no_quote");
    const noPrice = buildMarketHealthSpread(
      spec,
      leg("US10Y", {}),
      leg("US02Y", {
        lastPrice: null,
        previousClose: null,
        source: null,
        sparkline: [],
        status: "no_quote",
      }),
      { long: "2026-12-03", short: "2026-12-03" }
    );
    expect(noPrice.status).toBe("no_quote");
    expect(
      buildMarketHealthSpread(spec, leg("US10Y", {}), undefined, {
        long: null,
        short: null,
      }).status
    ).toBe("no_quote");
  });

  it("rejects a zero or negative value on every unit except spread_bp", () => {
    const result = MarketHealthTickerSchema.safeParse({
      ...leg("US10Y", {}),
      lastPrice: -1,
    });
    expect(result.success).toBe(false);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...leg("US10Y", {}),
        sparkline: [0],
      }).success
    ).toBe(false);
  });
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
      "US10Y",
      "US02Y",
      "MOVE",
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
    resetIbkrPacing();
    const esSample = await createDefaultMarketHealthProvider().fetchQuote(
      MARKET_HEALTH_UNIVERSE[0] as (typeof MARKET_HEALTH_UNIVERSE)[number],
      { config: HISTORY_CONFIG, fetchImpl, now: () => FIXED_NOW }
    );
    expect(esSample?.sessionDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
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

    const tnx = snapshot.tickers.find((t) => t.symbol === "US10Y");
    expect(tnx?.status).toBe("no_quote");
    const spread = snapshot.tickers.at(-1);
    expect(spread?.symbol).toBe("10Y-2Y");
    expect(spread?.status).toBe("no_quote");
    expect(snapshot.tickers).toHaveLength(MARKET_HEALTH_UNIVERSE.length + 1);
  });

  it("dates each Yahoo bar in its exchange zone and pairs spread legs of one session", async () => {
    // ES=F stamps its 2026-12-15 session at 00:00 New York (05:00 UTC).
    expect(yahooSessionDate(1_797_310_800, "America/New_York")).toBe(
      "2026-12-15"
    );
    expect(yahooSessionDate(1_797_310_800, "Not/AZone")).toBe("2026-12-15");
    expect(yahooSessionDate(1_797_310_800, undefined)).toBe("2026-12-15");
    expect(yahooSessionDate(Number.NaN, undefined)).toBeNull();

    const chart = (
      closes: (number | null)[],
      timestamp: (number | null)[] | undefined
    ) =>
      jsonResponse({
        chart: {
          result: [
            {
              indicators: { quote: [{ close: closes }] },
              meta: {
                exchangeTimezoneName: "America/New_York",
                previousClose: 4.8,
                regularMarketPrice: 4.85,
                regularMarketTime: 1_797_346_000,
              },
              ...(timestamp === undefined ? {} : { timestamp }),
            },
          ],
        },
      });
    const fetchImpl: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("%5ETNX"))
        return chart([4.8, 4.85, null], [1_797_224_400, 1_797_310_800, null]);
      if (url.includes("2YY%3DF"))
        return chart([4.7, 4.75], [1_797_224_400, 1_797_310_800]);
      return jsonResponse({ chart: { result: [] } });
    });
    const snapshot = await loadMarketHealthSnapshot({
      fetchImpl,
      now: () => FIXED_NOW,
      skipCache: true,
    });
    const spread = snapshot.tickers.at(-1);
    expect(spread?.note).toBe("Derived: US10Y minus US02Y, basis points");
    expect(spread?.lastPrice).toBe(0);
    expect(spread?.dayChange).toBe(0);
    expect(spread?.sparkline).toEqual([10, 10]);

    const provider = createDefaultMarketHealthProvider();
    const us02y = MARKET_HEALTH_UNIVERSE.find((t) => t.symbol === "US02Y");
    if (us02y === undefined) throw new Error("missing US02Y");
    const noStamps = await provider.fetchQuote(us02y, {
      config: null,
      fetchImpl: vi.fn(async () => chart([4.7], undefined)),
      now: () => FIXED_NOW,
    });
    expect(noStamps?.sessionDate).toBeNull();
    const noBar = await provider.fetchQuote(us02y, {
      config: null,
      fetchImpl: vi.fn(async () => chart([null], [1_797_310_800])),
      now: () => FIXED_NOW,
    });
    expect(noBar?.sessionDate).toBeNull();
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
