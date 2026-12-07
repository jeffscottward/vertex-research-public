import { describe, expect, it } from "vitest";

import {
  LSE_DATA_ERRORS,
  LSE_MAX_COLUMNS,
  LseBacktestInputSchema,
  LseCandlesInputSchema,
  LseDatasetInputSchema,
  LseEstimateInputSchema,
  LseFactorModelInputSchema,
  LseFactorsInputSchema,
  LseMacroInputSchema,
  LseOptionsChainInputSchema,
  LseOptionsFlowInputSchema,
  LseOverviewInputSchema,
  LsePairsInputSchema,
  LsePreviewInputSchema,
  LseReferenceInputSchema,
  LseStatusInputSchema,
  LseTabularRowSchema,
  lseDataContract,
} from "./lse-data.ts";

describe("lseData contract schemas", () => {
  it("exposes all 15 research-only procedures and Vertex standard error map", () => {
    expect(Object.keys(lseDataContract).sort()).toEqual([
      "backtest",
      "candles",
      "dataset",
      "estimate",
      "factorModel",
      "factors",
      "macro",
      "markets",
      "optionsChain",
      "optionsFlow",
      "overview",
      "pairs",
      "preview",
      "reference",
      "status",
    ]);
    expect(LSE_DATA_ERRORS.NOT_CONFIGURED.status).toBe(503);
    expect(LSE_DATA_ERRORS.TOO_MANY_REQUESTS.status).toBe(429);
    expect(LSE_DATA_ERRORS.BAD_GATEWAY.status).toBe(502);
  });

  it("validates status, pairs, overview, factors, preview, and estimate inputs", () => {
    expect(LseStatusInputSchema.parse({})).toEqual({ probe: false });
    expect(LseStatusInputSchema.parse({ probe: true })).toEqual({
      probe: true,
    });
    expect(
      LsePairsInputSchema.parse({ market: "us_stocks", q: "AAPL" })
    ).toMatchObject({ limit: 50, market: "us_stocks", offset: 0, q: "AAPL" });

    expect(
      LseOverviewInputSchema.safeParse({ market: "us_stocks" }).success
    ).toBe(false);
    expect(
      LseOverviewInputSchema.safeParse({
        market: "us_stocks",
        symbol: "AAPL",
      }).success
    ).toBe(true);
    expect(
      LseOverviewInputSchema.safeParse({
        market: "us_stocks",
        pairId: 42,
      }).success
    ).toBe(true);

    expect(
      LseFactorsInputSchema.safeParse({ market: "uk_stocks" }).success
    ).toBe(false);
    expect(
      LseFactorsInputSchema.safeParse({ market: "uk_stocks", symbol: "ULVR" })
        .success
    ).toBe(true);

    expect(
      LsePreviewInputSchema.safeParse({
        from: "2026-10-15",
        market: "us_stocks",
        to: "2026-10-10",
      }).success
    ).toBe(false);
    expect(
      LsePreviewInputSchema.parse({ market: "us_stocks", symbol: "AAPL" })
    ).toMatchObject({ adjusted: true, data: "candles", timeframe: "1d" });

    expect(
      LseEstimateInputSchema.safeParse({
        from: "2026-10-01",
        market: "us_stocks",
        to: "2026-10-14",
      }).success
    ).toBe(false);
    expect(
      LseEstimateInputSchema.safeParse({
        from: "2026-10-20",
        market: "us_stocks",
        symbol: "AAPL",
        to: "2026-10-14",
      }).success
    ).toBe(false);
    expect(
      LseEstimateInputSchema.safeParse({
        from: "2026-10-01",
        market: "us_stocks",
        symbol: "AAPL",
        to: "2026-10-14",
      }).success
    ).toBe(true);
  });

  it("rejects path traversal and malformed identifiers", () => {
    expect(
      LseReferenceInputSchema.safeParse({
        dataset: "../etc/passwd",
        mode: "preview",
      }).success
    ).toBe(false);
    expect(
      LseCandlesInputSchema.safeParse({
        from: "2026-10-01",
        market: "us_stocks/../cme",
        symbol: "AAPL",
        to: "2026-10-14",
      }).success
    ).toBe(false);
    expect(
      LseCandlesInputSchema.safeParse({
        from: "2026-10-15",
        market: "us_stocks",
        symbol: "AAPL",
        to: "2026-10-01",
      }).success
    ).toBe(false);
  });

  it("enforces bounded tabular rows and dataset builder filters", () => {
    const oversizedRow: Record<string, number> = {};
    for (let i = 0; i <= LSE_MAX_COLUMNS; i += 1) {
      oversizedRow[`c${i}`] = i;
    }
    expect(LseTabularRowSchema.safeParse(oversizedRow).success).toBe(false);
    expect(
      LseTabularRowSchema.safeParse({ close: 100.5, symbol: "AAPL" }).success
    ).toBe(true);

    expect(
      LseDatasetInputSchema.safeParse({
        companion: {
          corrWindow: 20,
          features: ["close", "corr"],
          market: "us_stocks",
          symbol: "MSFT",
        },
        from: "2026-10-01",
        indicators: ["rsi:14", "sma:20"],
        market: "us_stocks",
        session: {
          daysOfWeek: ["monday", "friday"],
          hourEnd: 15,
          hourStart: 10,
          timezone: "America/New_York",
        },
        symbol: "AAPL",
        timeframe: "5m",
        to: "2026-10-14",
      }).success
    ).toBe(true);

    expect(
      LseDatasetInputSchema.safeParse({
        from: "2026-10-01",
        market: "us_stocks",
        session: { hourEnd: 9, hourStart: 15, timezone: "UTC" },
        symbol: "AAPL",
        to: "2026-10-14",
      }).success
    ).toBe(false);

    expect(
      LseDatasetInputSchema.safeParse({
        from: "2026-10-20",
        market: "us_stocks",
        symbol: "AAPL",
        to: "2026-10-14",
      }).success
    ).toBe(false);
  });

  it("validates options, macro, reference, backtest, and factorModel constraints", () => {
    expect(
      LseOptionsChainInputSchema.safeParse({
        strikeMax: 100,
        strikeMin: 200,
        underlying: "AAPL",
      }).success
    ).toBe(false);
    expect(
      LseOptionsChainInputSchema.safeParse({
        maxDte: 10,
        minDte: 30,
        underlying: "AAPL",
      }).success
    ).toBe(false);
    expect(
      LseOptionsChainInputSchema.safeParse({
        maxDte: 30,
        minDte: 5,
        strikeMax: 220,
        strikeMin: 180,
        underlying: "AAPL",
      }).success
    ).toBe(true);

    expect(
      LseOptionsFlowInputSchema.safeParse({
        from: "2026-10-22",
        to: "2026-10-20",
      }).success
    ).toBe(false);
    expect(
      LseOptionsFlowInputSchema.safeParse({ maxDte: 5, minDte: 10 }).success
    ).toBe(false);
    expect(
      LseOptionsFlowInputSchema.safeParse({
        from: "2026-10-20",
        maxDte: 30,
        minDte: 5,
        minPremium: 50_000,
        to: "2026-10-22",
      }).success
    ).toBe(true);

    expect(LseMacroInputSchema.safeParse({ mode: "series" }).success).toBe(
      false
    );
    expect(
      LseMacroInputSchema.safeParse({
        code: "US.core_inflation_rate",
        from: "2026-01-01",
        kind: "observation",
        mode: "series",
        to: "2025-01-01",
      }).success
    ).toBe(false);
    expect(
      LseMacroInputSchema.safeParse({
        code: "US.core_inflation_rate",
        kind: "observation",
        mode: "series",
      }).success
    ).toBe(true);

    expect(LseReferenceInputSchema.safeParse({ mode: "rows" }).success).toBe(
      false
    );
    expect(
      LseReferenceInputSchema.safeParse({
        dataset: "insider_trades",
        from: "2026-10-15",
        mode: "rows",
        to: "2026-10-01",
      }).success
    ).toBe(false);
    expect(
      LseReferenceInputSchema.safeParse({
        dataset: "insider_trades",
        mode: "rows",
      }).success
    ).toBe(true);

    expect(
      LseBacktestInputSchema.safeParse({
        from: "2026-01-01",
        market: "us_stocks",
        rule: {
          kind: "rsiReversion",
          overbought: 30,
          oversold: 70,
          period: 14,
        },
        symbol: "AAPL",
        to: "2026-10-01",
      }).success
    ).toBe(false);
    expect(
      LseBacktestInputSchema.safeParse({
        from: "2026-10-02",
        market: "us_stocks",
        rule: { fast: 10, kind: "smaCross", slow: 20 },
        symbol: "AAPL",
        to: "2026-10-01",
      }).success
    ).toBe(false);
    expect(
      LseBacktestInputSchema.safeParse({
        from: "2026-01-01",
        market: "us_stocks",
        rule: {
          kind: "rsiReversion",
          overbought: 70,
          oversold: 30,
          period: 14,
        },
        symbol: "AAPL",
        to: "2026-10-01",
      }).success
    ).toBe(true);

    expect(
      LseFactorModelInputSchema.safeParse({
        factors: [],
        marketReturn: 8,
        marketVol: 15,
      }).success
    ).toBe(false);
    expect(
      LseFactorModelInputSchema.safeParse({
        factors: [{ name: "Value", premium: 3, tilt: 0.5, vol: 12 }],
        marketReturn: 8,
        marketVol: 15,
      }).success
    ).toBe(true);
  });

  it("normalizes UTC timestamps and rejects mixed date/timestamp ranges", () => {
    // Space-separated UTC timestamp after ISO Z timestamp on same day must fail
    expect(
      LseCandlesInputSchema.safeParse({
        from: "2026-01-01 12:00:00",
        market: "us_stocks",
        symbol: "AAPL",
        timeframe: "1h",
        to: "2026-01-01T00:00:00Z",
      }).success
    ).toBe(false);

    // Space-separated UTC timestamp before ISO Z timestamp must pass
    expect(
      LseCandlesInputSchema.safeParse({
        from: "2026-01-01 00:00:00",
        market: "us_stocks",
        symbol: "AAPL",
        timeframe: "1h",
        to: "2026-01-01T12:00:00Z",
      }).success
    ).toBe(true);

    // Mixed date-only and timestamp precision must fail (matches LSE 400 date-mixed)
    expect(
      LseCandlesInputSchema.safeParse({
        from: "2026-01-01",
        market: "us_stocks",
        symbol: "AAPL",
        timeframe: "1h",
        to: "2026-01-02T00:00:00Z",
      }).success
    ).toBe(false);
    expect(
      LseCandlesInputSchema.safeParse({
        from: "2026-01-01T00:00:00Z",
        market: "us_stocks",
        symbol: "AAPL",
        timeframe: "1h",
        to: "2026-01-02",
      }).success
    ).toBe(false);

    // Invalid calendar dates and V8 rollover dates must fail (both paired and single-bound)
    for (const bad of [
      "2026-13-40",
      "2026-02-29",
      "2026-02-30",
      "2026-04-31",
      "2026-01-01T24:00:00Z",
    ]) {
      expect(
        LsePreviewInputSchema.safeParse({
          from: bad,
          market: "us_stocks",
          symbol: "AAPL",
        }).success
      ).toBe(false);
    }
    const invalidExpiry = LseOptionsChainInputSchema.safeParse({
      expiry: "2026-02-30",
      underlying: "AAPL",
    });
    expect(invalidExpiry.success).toBe(false);
    if (!invalidExpiry.success) {
      expect(invalidExpiry.error.issues[0]?.path).toEqual(["expiry"]);
    }
    expect(
      LseOptionsChainInputSchema.safeParse({
        expiry: "2026-02-28",
        underlying: "AAPL",
      }).success
    ).toBe(true);

    // Real leap day 2024-02-29 must pass
    expect(
      LseCandlesInputSchema.safeParse({
        from: "2024-02-29",
        market: "us_stocks",
        symbol: "AAPL",
        timeframe: "1d",
        to: "2024-03-01",
      }).success
    ).toBe(true);
  });
});
