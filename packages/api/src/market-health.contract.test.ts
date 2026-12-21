import { describe, expect, it } from "vitest";

import {
  MARKET_HEALTH_GROUPS,
  MARKET_HEALTH_SOURCES,
  MARKET_HEALTH_STATUSES,
  MARKET_HEALTH_UNITS,
  MarketHealthSnapshotOutputSchema,
  MarketHealthTickerSchema,
} from "./contracts/market-health.ts";

const baseTicker = {
  asOf: "2026-12-03T16:00:00.000Z",
  dayChange: 18.25,
  dayChangePct: 0.3,
  dayHigh: 6050,
  dayLow: 6010,
  group: "futures" as const,
  href: "/charts?symbol=ES&secType=CONTFUT&exchange=CME",
  lastPrice: 6042.5,
  name: "S&P 500 E-mini",
  note: null,
  previousClose: 6024.25,
  rangePosition: 0.8125,
  source: "ibkr" as const,
  sparkline: [6024.25, 6030, 6042.5],
  status: "ibkr_delayed" as const,
  symbol: "ES",
  unit: "points" as const,
};

const storedDailyTicker = {
  asOf: "2026-12-12",
  dayChange: 0.05,
  dayChangePct: 1.2,
  dayHigh: null,
  dayLow: null,
  group: "macro" as const,
  href: null,
  lastPrice: 4.2,
  name: "US 2Y Treasury Yield (FRED DGS2)",
  note: "Stored daily (FRED DGS2)",
  previousClose: 4.15,
  rangePosition: null,
  source: "stored_daily" as const,
  sparkline: [4.15, 4.2],
  status: "stored_daily" as const,
  symbol: "US02Y",
  unit: "yield_pct" as const,
};

describe("marketHealth contract schemas", () => {
  it("exports the expected enums", () => {
    expect(MARKET_HEALTH_GROUPS).toEqual(["futures", "etf", "macro"]);
    expect(MARKET_HEALTH_STATUSES).toEqual([
      "ibkr_live",
      "ibkr_delayed",
      "yahoo_delayed",
      "stored_daily",
      "no_quote",
    ]);
    expect(MARKET_HEALTH_SOURCES).toEqual(["ibkr", "yahoo", "stored_daily"]);
    expect(MARKET_HEALTH_UNITS).toEqual([
      "price",
      "points",
      "yield_pct",
      "spread_bp",
    ]);
  });

  it("accepts valid ibkr_delayed, ibkr_live, yahoo_delayed, stored_daily, and unavailable tickers", () => {
    expect(MarketHealthTickerSchema.safeParse(baseTicker).success).toBe(true);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...baseTicker,
        status: "ibkr_live",
      }).success
    ).toBe(true);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...baseTicker,
        group: "etf",
        href: "/stock/SPY",
        source: "yahoo",
        status: "yahoo_delayed",
        symbol: "SPY",
        unit: "price",
      }).success
    ).toBe(true);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...baseTicker,
        group: "macro",
        href: "/stock/BWET",
        lastPrice: 645,
        name: "Tanker Freight / Shipping (Breakwave ETF)",
        previousClose: 638.5,
        source: "yahoo",
        sparkline: [638.5, 641.2, 645],
        status: "yahoo_delayed",
        symbol: "BWET",
        unit: "price",
      }).success
    ).toBe(true);
    expect(MarketHealthTickerSchema.safeParse(storedDailyTicker).success).toBe(
      true
    );
    expect(
      MarketHealthTickerSchema.safeParse({
        ...storedDailyTicker,
        dayChange: -3.5,
        dayChangePct: null,
        lastPrice: -15,
        name: "US 10Y minus 2Y yield spread (bp)",
        previousClose: -11.5,
        sparkline: [-11.5, -15],
        symbol: "10Y-2Y",
        unit: "spread_bp",
      }).success
    ).toBe(true);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...baseTicker,
        asOf: null,
        dayChange: null,
        dayChangePct: null,
        dayHigh: null,
        dayLow: null,
        group: "macro",
        href: null,
        lastPrice: null,
        note: "Upstream unavailable",
        previousClose: null,
        rangePosition: null,
        source: null,
        sparkline: [],
        status: "no_quote",
        symbol: "DXY",
        unit: "points",
      }).success
    ).toBe(true);
  });

  it("rejects unavailable tickers that carry price, source, or sparkline", () => {
    expect(
      MarketHealthTickerSchema.safeParse({
        ...baseTicker,
        lastPrice: 100,
        source: null,
        sparkline: [],
        status: "no_quote",
      }).success
    ).toBe(false);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...baseTicker,
        lastPrice: null,
        source: "yahoo",
        sparkline: [],
        status: "no_quote",
      }).success
    ).toBe(false);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...baseTicker,
        lastPrice: null,
        source: null,
        sparkline: [100],
        status: "no_quote",
      }).success
    ).toBe(false);
  });

  it("rejects mismatched status and source, missing lastPrice, or invalid asOf format", () => {
    expect(
      MarketHealthTickerSchema.safeParse({
        ...baseTicker,
        lastPrice: null,
        source: "ibkr",
        status: "ibkr_delayed",
      }).success
    ).toBe(false);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...baseTicker,
        source: "ibkr",
        status: "yahoo_delayed",
      }).success
    ).toBe(false);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...baseTicker,
        source: "yahoo",
        status: "ibkr_live",
      }).success
    ).toBe(false);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...baseTicker,
        source: "yahoo",
        status: "ibkr_delayed",
      }).success
    ).toBe(false);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...storedDailyTicker,
        source: "yahoo",
      }).success
    ).toBe(false);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...storedDailyTicker,
        asOf: null,
      }).success
    ).toBe(false);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...storedDailyTicker,
        asOf: "2026-12-12T00:00:00.000Z",
      }).success
    ).toBe(false);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...storedDailyTicker,
        asOf: "2026-02-30",
      }).success
    ).toBe(false);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...baseTicker,
        asOf: "2026-12-12",
      }).success
    ).toBe(false);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...baseTicker,
        asOf: "2026-12-12",
        source: "yahoo",
        status: "yahoo_delayed",
      }).success
    ).toBe(false);
  });

  it("rejects zero prices on non-spread units, external hrefs, and unknown fields", () => {
    expect(
      MarketHealthTickerSchema.safeParse({ ...baseTicker, lastPrice: 0 })
        .success
    ).toBe(false);
    expect(
      MarketHealthTickerSchema.safeParse({ ...baseTicker, sparkline: [0] })
        .success
    ).toBe(false);
    expect(
      MarketHealthTickerSchema.safeParse({
        ...baseTicker,
        href: "https://example.com",
      }).success
    ).toBe(false);
    expect(
      MarketHealthSnapshotOutputSchema.safeParse({
        extra: true,
        generatedAt: "2026-12-03T16:00:00.000Z",
        tickers: [baseTicker],
      }).success
    ).toBe(false);
  });
});
