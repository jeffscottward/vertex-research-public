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

describe("marketHealth contract schemas", () => {
  it("exports the expected enums", () => {
    expect(MARKET_HEALTH_GROUPS).toEqual(["futures", "etf", "macro"]);
    expect(MARKET_HEALTH_STATUSES).toEqual([
      "ibkr_live",
      "ibkr_delayed",
      "yahoo_delayed",
      "no_quote",
    ]);
    expect(MARKET_HEALTH_SOURCES).toEqual(["ibkr", "yahoo"]);
    expect(MARKET_HEALTH_UNITS).toEqual([
      "price",
      "points",
      "yield_pct",
      "spread_bp",
    ]);
  });

  it("accepts valid ibkr_delayed, ibkr_live, yahoo_delayed, and unavailable tickers", () => {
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

  it("rejects mismatched status and source or missing lastPrice on available tickers", () => {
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
  });

  it("rejects zero prices, external hrefs, and unknown fields", () => {
    expect(
      MarketHealthTickerSchema.safeParse({ ...baseTicker, lastPrice: 0 })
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
