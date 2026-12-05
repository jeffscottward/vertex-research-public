import { describe, expect, it } from "vitest";

import {
  type StrategyDefinition,
  StrategyDefinitionSchema,
} from "./strategy-dsl.ts";
import { evaluateStrategyDefinitionHorizonAlignment } from "./strategy-horizon-alignment.ts";

const parse = (raw: unknown): StrategyDefinition =>
  StrategyDefinitionSchema.parse(raw);

describe("evaluateStrategyDefinitionHorizonAlignment", () => {
  it("flags fast daily signals (rvol + short rsi) paired with 365 DTE LEAPS options as mismatched", () => {
    const def = parse({
      entry: {
        all: [
          {
            left: { length: 20, name: "rvol", type: "indicator" },
            op: ">",
            right: { type: "const", value: 2 },
          },
          {
            left: { length: 2, name: "rsi", type: "indicator" },
            op: "<",
            right: { type: "const", value: 15 },
          },
        ],
      },
      name: "Fast Event Scalp",
      options: {
        dte: { min: 365, target: 365 },
        maxLossPct: 1,
        structure: "callDebitVertical",
        widthSigma: 1,
      },
      version: 1,
    });

    const result = evaluateStrategyDefinitionHorizonAlignment(def);
    expect(result.horizon).toBe("1d");
    expect(result.dteAlignment).toMatchObject({
      dte: 365,
      dteBucket: "1y+",
      status: "mismatched",
    });
    expect(result.status).toBe("mismatched");
    expect(
      result.mismatches.some((m) => m.code === "dte-horizon-mismatch")
    ).toBe(true);
  });

  it("flags long-term trend signals (sma 200) paired with 7 DTE short-dated options as mismatched", () => {
    const def = parse({
      entry: {
        all: [
          {
            left: { field: "close", type: "price" },
            op: ">",
            right: { length: 200, name: "sma", type: "indicator" },
          },
        ],
      },
      name: "Long Trend Thesis",
      options: {
        dte: { min: 7, target: 7 },
        maxLossPct: 1,
        structure: "callDebitVertical",
        widthSigma: 1,
      },
      version: 1,
    });

    const result = evaluateStrategyDefinitionHorizonAlignment(def);
    expect(result.horizon).toBe("1y+");
    expect(result.dteAlignment).toMatchObject({
      dte: 7,
      dteBucket: "1d",
      status: "mismatched",
    });
    expect(result.status).toBe("mismatched");
  });

  it("marks aligned macro/monthly definitions (vixTermStructure + sma 50 + 45 DTE) as aligned", () => {
    const def = parse({
      entry: {
        all: [
          {
            left: { field: "close", type: "price" },
            op: ">",
            right: { length: 50, name: "sma", type: "indicator" },
          },
        ],
      },
      filters: [{ maxRatio: 1, type: "vixTermStructure" }],
      name: "Macro Vol Regime",
      options: {
        dte: { min: 35, target: 45 },
        maxLossPct: 1.5,
        structure: "callDebitVertical",
        widthSigma: 1,
      },
      version: 1,
    });

    const result = evaluateStrategyDefinitionHorizonAlignment(def);
    expect(result).toMatchObject({
      dteAlignment: { status: "aligned" },
      horizon: "1m",
      mismatches: [],
      status: "aligned",
    });
  });

  it("classifies intraday definitions without options as 1d advisory and inspects math, change, series, returnStdev, regression, realizedVol, 5m timeframe, calendarWindow, and portfolio legs", () => {
    const intraday = parse({
      entry: {
        all: [
          {
            left: {
              length: 10,
              name: "sma",
              timeframe: "5m",
              type: "indicator",
            },
            op: ">",
            right: { name: "vwap", type: "indicator" },
          },
          {
            left: {
              length: 10,
              name: "ema",
              timeframe: "15m",
              type: "indicator",
            },
            op: ">",
            right: { name: "vwap", type: "indicator" },
          },
        ],
        any: [
          {
            left: {
              left: { field: "close", type: "price" },
              op: "sub",
              right: { length: 100, name: "ema", type: "indicator" },
              type: "math",
            },
            op: ">",
            right: { type: "const", value: 0 },
          },
        ],
      },
      intraday: {
        close: "15:55",
        entryFrom: "09:45",
        entryTo: "15:30",
        open: "09:30",
        timezone: "America/New_York",
      },
      name: "Intraday Flow",
      version: 1,
    });
    const intradayResult = evaluateStrategyDefinitionHorizonAlignment(intraday);
    expect(intradayResult.horizon).toBe("1d");
    expect(intradayResult.dteAlignment).toBeNull();
    expect(intradayResult.detectedDrivers).toContain("news_headlines");

    const expressions = parse({
      entry: {
        all: [
          {
            left: {
              length: 5,
              of: { field: "close", type: "price" },
              type: "change",
            },
            op: ">",
            right: { type: "const", value: 0 },
          },
          {
            left: {
              length: 20,
              of: { field: "close", type: "price" },
              type: "returnStdev",
            },
            op: "<",
            right: { length: 20, name: "realizedVol", type: "indicator" },
          },
          {
            left: { series: "VIX", type: "series" },
            op: "<",
            right: { type: "const", value: 25 },
          },
          {
            left: { field: "close", type: "price" },
            op: ">",
            right: {
              lag: 1,
              length: 100,
              type: "regression",
              x: { field: "close", type: "price" },
              y: { field: "close", type: "price" },
            },
          },
          {
            left: {
              minCount: 3,
              monthsAhead: 1,
              of: { field: "close", type: "price" },
              type: "seasonal",
            },
            op: ">",
            right: { type: "const", value: 0 },
          },
        ],
      },
      filters: [{ type: "calendarWindow", window: "opexWeek" }],
      name: "Multi-expression Macro",
      version: 1,
    });
    const exprResult = evaluateStrategyDefinitionHorizonAlignment(expressions);
    expect(exprResult.detectedDrivers).toEqual(
      expect.arrayContaining([
        "market_sentiment",
        "macroeconomics",
        "earnings_guidance",
      ])
    );

    const portfolio = parse({
      entry: {
        all: [
          {
            left: { field: "close", type: "price" },
            op: ">",
            right: { length: 50, name: "sma", type: "indicator" },
          },
        ],
      },
      name: "Core Portfolio Roll",
      options: {
        dte: { min: 35, target: 45 },
        maxLossPct: 1,
        structure: "callDebitVertical",
        widthSigma: 1,
      },
      portfolio: {
        legs: [
          {
            entry: {
              all: [
                {
                  left: { field: "close", type: "price" },
                  op: ">",
                  right: { length: 100, name: "sma", type: "indicator" },
                },
              ],
            },
            exit: {
              any: [
                {
                  left: { field: "close", type: "price" },
                  op: "<",
                  right: { length: 50, name: "sma", type: "indicator" },
                },
              ],
            },
            filters: [{ maxRatio: 1, type: "vixTermStructure" }],
            options: {
              dte: { min: 90, target: 120 },
              maxLossPct: 1,
              structure: "callDebitVertical",
              widthSigma: 1,
            },
          },
        ],
        policy: "roll",
        symbols: ["SPY", "QQQ"],
      },
      version: 1,
    });
    expect(
      evaluateStrategyDefinitionHorizonAlignment(portfolio).dteAlignment
    ).toMatchObject({ dte: 45 });

    // Portfolio leg without exit & without root options exercises portfolioDtes[0] fallback.
    const legOnlyDte = parse({
      entry: {
        all: [
          {
            left: { field: "close", type: "price" },
            op: ">",
            right: { length: 100, name: "sma", type: "indicator" },
          },
        ],
      },
      name: "Quarterly Leg Roll",
      options: {
        dte: { min: 90, target: 120 },
        maxLossPct: 1,
        structure: "callDebitVertical",
        widthSigma: 1,
      },
      portfolio: {
        cadence: "daily",
        legs: [
          {
            entry: {
              all: [
                {
                  left: { field: "close", type: "price" },
                  op: ">",
                  right: { length: 100, name: "sma", type: "indicator" },
                },
              ],
            },
            options: {
              dte: { min: 90, target: 120 },
              maxLossPct: 1,
              structure: "callDebitVertical",
              widthSigma: 1,
            },
          },
        ],
        policy: "flat",
        symbols: ["SPY"],
      },
      version: 1,
    });
    expect(evaluateStrategyDefinitionHorizonAlignment(legOnlyDte).horizon).toBe(
      "1q"
    );
  });
});
