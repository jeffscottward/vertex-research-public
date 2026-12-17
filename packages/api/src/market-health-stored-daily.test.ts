import type {
  MarketDailyColumns,
  MarketDailySeriesRepository,
} from "@darkfactory/db/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MarketHealthTickerSchema } from "./contracts/market-health.ts";
import {
  buildStoredDailySpread,
  clearMarketHealthCache,
  loadMarketHealthSnapshot,
  MARKET_HEALTH_SPREADS,
  MARKET_HEALTH_UNIVERSE,
  type MarketHealthQuoteProvider,
  type MarketHealthStoredDailySpec,
  sampleFromStoredDaily,
} from "./server/market-health.ts";

// Independent edge-case tests for stored-daily US02Y and date-paired 10Y-2Y spread
// (card vertex-health-board-us02y-source).

const FIXED_NOW = new Date("2026-12-15T16:00:00.000Z");
const TODAY_NY = "2026-12-15";

const makeColumns = (
  rows: readonly Readonly<{
    close: number;
    date: string;
    high?: number | null;
    low?: number | null;
  }>[]
): MarketDailyColumns => ({
  adjClose: rows.map(() => null),
  close: rows.map((r) => r.close),
  dates: rows.map((r) => r.date),
  high: rows.map((r) => r.high ?? null),
  low: rows.map((r) => r.low ?? null),
  open: rows.map(() => null),
});

const us02ySpec = (): MarketHealthStoredDailySpec => {
  const found = MARKET_HEALTH_UNIVERSE.find(
    (spec): spec is MarketHealthStoredDailySpec =>
      spec.kind === "stored_daily" && spec.symbol === "US02Y"
  );
  if (found === undefined) throw new Error("missing US02Y stored_daily spec");
  return found;
};

const spreadSpec = () => {
  const found = MARKET_HEALTH_SPREADS[0];
  if (found === undefined) throw new Error("missing 10Y-2Y spread spec");
  return found;
};

const okProvider: MarketHealthQuoteProvider = {
  fetchQuote: vi.fn(async () => ({
    asOf: "2026-12-15T15:55:00.000Z",
    dayHigh: 101,
    dayLow: 99,
    lastPrice: 100,
    previousClose: 99.5,
    source: "yahoo" as const,
    sparkline: [99.5, 100],
    status: "yahoo_delayed" as const,
  })),
};

describe("market health stored daily US02Y and 10Y-2Y edge cases", () => {
  beforeEach(() => {
    clearMarketHealthCache();
  });

  it("pairs TNX and US02Y by exact date when TNX leads FRED DGS2 and across holiday gaps", () => {
    const loaded = {
      kind: "ok" as const,
      series: new Map([
        [
          "TNX",
          makeColumns([
            { close: 4.3, date: "2026-12-09" },
            { close: 4.34, date: "2026-12-10" }, // bond holiday gap in US02Y
            { close: 4.38, date: "2026-12-11" },
            { close: 4.42, date: "2026-12-12" },
            { close: 4.49, date: "2026-12-14" }, // TNX T-1 ahead of FRED T-2
          ]),
        ],
        [
          "US02Y",
          makeColumns([
            { close: 4.15, date: "2026-12-09" },
            { close: 4.2, date: "2026-12-11" },
            { close: 4.21, date: "2026-12-12" },
          ]),
        ],
      ]),
    };

    const spread = buildStoredDailySpread(spreadSpec(), loaded, TODAY_NY);
    expect(MarketHealthTickerSchema.parse(spread)).toEqual(spread);
    expect(spread.status).toBe("stored_daily");
    expect(spread.source).toBe("stored_daily");
    expect(spread.asOf).toBe("2026-12-12");
    expect(spread.lastPrice).toBe(21);
    expect(spread.previousClose).toBe(18);
    expect(spread.dayChange).toBe(3);
    expect(spread.dayChangePct).toBeNull();
    expect(spread.sparkline).toEqual([15, 18, 21]);
    expect(spread.note).toBe(
      "Stored daily closes: TNX minus US02Y (bp); paired through 2026-12-12 (TNX 2026-12-14, US02Y 2026-12-12)"
    );
  });

  it("handles negative (inverted) and zero spreads without producing -0", () => {
    const loaded = {
      kind: "ok" as const,
      series: new Map([
        [
          "TNX",
          makeColumns([
            { close: 4.0, date: "2026-12-11" },
            { close: 3.95, date: "2026-12-12" },
            { close: 4.25, date: "2026-12-14" },
          ]),
        ],
        [
          "US02Y",
          makeColumns([
            { close: 4.5, date: "2026-12-11" },
            { close: 4.5, date: "2026-12-12" },
            { close: 4.25, date: "2026-12-14" },
          ]),
        ],
      ]),
    };

    const zeroEnd = buildStoredDailySpread(spreadSpec(), loaded, TODAY_NY);
    expect(Object.is(zeroEnd.lastPrice, -0)).toBe(false);
    expect(zeroEnd.lastPrice).toBe(0);
    expect(zeroEnd.previousClose).toBe(-55);
    expect(zeroEnd.dayChange).toBe(55);
    expect(zeroEnd.sparkline).toEqual([-50, -55, 0]);
    expect(MarketHealthTickerSchema.parse(zeroEnd).lastPrice).toBe(0);

    const inverted = buildStoredDailySpread(
      spreadSpec(),
      {
        kind: "ok",
        series: new Map([
          [
            "TNX",
            makeColumns([
              { close: 4.1, date: "2026-12-11" },
              { close: 3.9, date: "2026-12-12" },
            ]),
          ],
          [
            "US02Y",
            makeColumns([
              { close: 4.4, date: "2026-12-11" },
              { close: 4.4, date: "2026-12-12" },
            ]),
          ],
        ]),
      },
      TODAY_NY
    );
    expect(inverted.lastPrice).toBe(-50);
    expect(inverted.previousClose).toBe(-30);
    expect(inverted.dayChange).toBe(-20);
    expect(inverted.sparkline).toEqual([-30, -50]);
    expect(MarketHealthTickerSchema.parse(inverted).lastPrice).toBe(-50);
  });

  it("handles a single paired bar (null previousClose and dayChange) and filters non-positive/NaN closes", () => {
    const loaded = {
      kind: "ok" as const,
      series: new Map([
        [
          "TNX",
          makeColumns([
            { close: 0, date: "2026-12-10" },
            { close: Number.NaN, date: "2026-12-11" },
            { close: 4.35, date: "2026-12-12" },
          ]),
        ],
        [
          "US02Y",
          makeColumns([
            { close: -1, date: "2026-12-10" },
            { close: 4.1, date: "2026-12-11" },
            { close: 4.2, date: "2026-12-12" },
          ]),
        ],
      ]),
    };

    const spread = buildStoredDailySpread(spreadSpec(), loaded, TODAY_NY);
    expect(spread.status).toBe("stored_daily");
    expect(spread.lastPrice).toBe(15);
    expect(spread.previousClose).toBeNull();
    expect(spread.dayChange).toBeNull();
    expect(spread.sparkline).toEqual([15]);

    const us02y = sampleFromStoredDaily(us02ySpec(), loaded, TODAY_NY);
    expect(us02y.sample?.lastPrice).toBe(4.2);
    expect(us02y.sample?.previousClose).toBe(4.1);
    expect(us02y.sample?.sparkline).toEqual([4.1, 4.2]);
  });

  it("returns no_quote (never zero) on missing TNX, missing US02Y, empty series, or disjoint dates", () => {
    const missingTnx = buildStoredDailySpread(
      spreadSpec(),
      {
        kind: "ok",
        series: new Map([
          ["US02Y", makeColumns([{ close: 4.2, date: "2026-12-12" }])],
        ]),
      },
      TODAY_NY
    );
    expect(missingTnx.status).toBe("no_quote");
    expect(missingTnx.lastPrice).toBeNull();
    expect(missingTnx.note).toBe(
      "Stored daily series missing for TNX or US02Y"
    );

    const missingUs02y = buildStoredDailySpread(
      spreadSpec(),
      {
        kind: "ok",
        series: new Map([
          ["TNX", makeColumns([{ close: 4.4, date: "2026-12-12" }])],
        ]),
      },
      TODAY_NY
    );
    expect(missingUs02y.status).toBe("no_quote");
    expect(missingUs02y.note).toBe(
      "Stored daily series missing for TNX or US02Y"
    );

    const disjoint = buildStoredDailySpread(
      spreadSpec(),
      {
        kind: "ok",
        series: new Map([
          ["TNX", makeColumns([{ close: 4.4, date: "2026-12-12" }])],
          ["US02Y", makeColumns([{ close: 4.2, date: "2026-12-11" }])],
        ]),
      },
      TODAY_NY
    );
    expect(disjoint.status).toBe("no_quote");
    expect(disjoint.lastPrice).toBeNull();
    expect(disjoint.note).toBe(
      "No overlapping stored daily dates for TNX and US02Y"
    );
    expect(MarketHealthTickerSchema.parse(disjoint).status).toBe("no_quote");

    const emptyUs02y = sampleFromStoredDaily(
      us02ySpec(),
      { kind: "ok", series: new Map() },
      TODAY_NY
    );
    expect(emptyUs02y).toEqual({
      noQuoteNote: "No recent stored daily bars for US02Y",
      sample: null,
    });
  });

  it("flags stored daily US02Y and 10Y-2Y as stale when newest date is >5 calendar days old", () => {
    const loaded = {
      kind: "ok" as const,
      series: new Map([
        [
          "TNX",
          makeColumns([
            { close: 4.35, date: "2026-12-04" },
            { close: 4.4, date: "2026-12-08" },
          ]),
        ],
        [
          "US02Y",
          makeColumns([
            { close: 4.2, date: "2026-12-04", high: 4.24, low: 4.16 },
          ]),
        ],
      ]),
    };

    const us02y = sampleFromStoredDaily(us02ySpec(), loaded, TODAY_NY);
    expect(us02y.sample?.asOf).toBe("2026-12-04");
    expect(us02y.sample?.previousClose).toBeNull();
    expect(us02y.sample?.dayHigh).toBe(4.24);
    expect(us02y.sample?.dayLow).toBe(4.16);
    expect(us02y.sample?.note).toBe(
      "Stored daily (FRED DGS2); stale (11d old)"
    );

    const spread = buildStoredDailySpread(spreadSpec(), loaded, TODAY_NY);
    expect(spread.asOf).toBe("2026-12-04");
    expect(spread.note).toBe(
      "Stored daily closes: TNX minus US02Y (bp); paired through 2026-12-04 (TNX 2026-12-08, US02Y 2026-12-04); stale (11d old)"
    );
  });

  it("caps stored daily sparklines to the last 20 paired dates", () => {
    const rowsTnx = Array.from({ length: 25 }, (_, i) => ({
      close: 4.5 + i * 0.01,
      date: `2026-11-${String(i + 1).padStart(2, "0")}`,
    }));
    const rowsUs02y = Array.from({ length: 25 }, (_, i) => ({
      close: 4.2 + i * 0.005,
      date: `2026-11-${String(i + 1).padStart(2, "0")}`,
    }));
    const loaded = {
      kind: "ok" as const,
      series: new Map([
        ["TNX", makeColumns(rowsTnx)],
        ["US02Y", makeColumns(rowsUs02y)],
      ]),
    };

    const spread = buildStoredDailySpread(spreadSpec(), loaded, "2026-11-26");
    expect(spread.sparkline).toHaveLength(20);
    expect(spread.sparkline[0]).toBe(32.5);
    expect(spread.sparkline.at(-1)).toBe(42);
  });

  it("degrades only US02Y and 10Y-2Y when storage is unconfigured, throws, or times out, and skips cache on read failure", async () => {
    const unconfigured = await loadMarketHealthSnapshot({
      now: () => FIXED_NOW,
      provider: okProvider,
      skipCache: true,
    });
    const us02yUnconf = unconfigured.tickers.find((t) => t.symbol === "US02Y");
    const spreadUnconf = unconfigured.tickers.find(
      (t) => t.symbol === "10Y-2Y"
    );
    const spyUnconf = unconfigured.tickers.find((t) => t.symbol === "SPY");
    expect(us02yUnconf?.status).toBe("no_quote");
    expect(us02yUnconf?.note).toBe(
      "Daily price series storage is not configured"
    );
    expect(spreadUnconf?.status).toBe("no_quote");
    expect(spreadUnconf?.note).toBe(
      "Daily price series storage is not configured"
    );
    expect(spyUnconf?.status).toBe("yahoo_delayed");

    const failingRepo = {
      loadSeries: vi.fn(async () => {
        throw new Error("secret postgres connection string");
      }),
    } as unknown as MarketDailySeriesRepository;
    const failed = await loadMarketHealthSnapshot({
      marketDailySeries: failingRepo,
      now: () => FIXED_NOW,
      provider: okProvider,
    });
    const us02yFail = failed.tickers.find((t) => t.symbol === "US02Y");
    const spreadFail = failed.tickers.find((t) => t.symbol === "10Y-2Y");
    expect(us02yFail?.status).toBe("no_quote");
    expect(us02yFail?.note).toBe("Daily price series read failed");
    expect(spreadFail?.status).toBe("no_quote");
    expect(spreadFail?.note).toBe("Daily price series read failed");

    // Failed stored-daily read must NOT poison the 60s snapshot cache.
    const recoveringRepo = {
      loadSeries: vi.fn(
        async () =>
          new Map([
            ["TNX", makeColumns([{ close: 4.4, date: "2026-12-12" }])],
            ["US02Y", makeColumns([{ close: 4.2, date: "2026-12-12" }])],
          ])
      ),
    } as unknown as MarketDailySeriesRepository;
    const recovered = await loadMarketHealthSnapshot({
      marketDailySeries: recoveringRepo,
      now: () => new Date(FIXED_NOW.getTime() + 1000),
      provider: okProvider,
    });
    expect(recoveringRepo.loadSeries).toHaveBeenCalledTimes(1);
    expect(recovered.tickers.find((t) => t.symbol === "US02Y")?.status).toBe(
      "stored_daily"
    );
    expect(
      recovered.tickers.find((t) => t.symbol === "10Y-2Y")?.lastPrice
    ).toBe(20);

    // Timeout isolates slow DB reads so live/delayed tiles still resolve.
    clearMarketHealthCache();
    const slowRepo = {
      loadSeries: vi.fn(
        () => new Promise<Map<string, MarketDailyColumns>>(() => undefined)
      ),
    } as unknown as MarketDailySeriesRepository;
    const timedOut = await loadMarketHealthSnapshot({
      marketDailySeries: slowRepo,
      now: () => FIXED_NOW,
      provider: okProvider,
      storedDailyTimeoutMs: 10,
    });
    expect(timedOut.tickers.find((t) => t.symbol === "US02Y")?.note).toBe(
      "Daily price series read failed"
    );
    expect(timedOut.tickers.find((t) => t.symbol === "10Y-2Y")?.note).toBe(
      "Daily price series read failed"
    );
    expect(timedOut.tickers.find((t) => t.symbol === "SPY")?.status).toBe(
      "yahoo_delayed"
    );
  });
});
