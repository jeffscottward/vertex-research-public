import { describe, expect, it } from "vitest";

import { blackScholes } from "../options/options-chain-greeks.ts";
import {
  alignReturns,
  dailyReturns,
  impliedVolatility,
  MAX_VOLATILITY,
  MIN_VOLATILITY,
  optionValue,
  pairStats,
  RISK_FREE_RATE,
  returnColumns,
  tailRisk,
} from "./portfolio-risk-math.ts";

describe("optionValue", () => {
  it("is the Black-Scholes price before expiry", () => {
    const model = blackScholes({
      dividendYield: 0,
      rate: RISK_FREE_RATE,
      right: "call",
      spot: 100,
      strike: 95,
      volatility: 0.3,
      years: 0.5,
    });
    expect(optionValue("call", 100, 95, 0.5, 0.3)).toBe(model?.price);
  });

  it("is the intrinsic value at expiry and where the model has no value", () => {
    expect(optionValue("call", 110, 100, 0, 0.3)).toBe(10);
    expect(optionValue("put", 110, 100, -0.01, 0.3)).toBe(0);
    expect(optionValue("put", 90, 100, 0, 0.3)).toBe(10);
    // A spot of zero is outside the model: the put is worth its strike.
    expect(optionValue("put", 0, 100, 0.5, 0.3)).toBe(100);
  });
});

describe("impliedVolatility", () => {
  it("recovers the volatility of a model price", () => {
    const mark = optionValue("put", 100, 105, 0.25, 0.42);
    const result = impliedVolatility("put", mark, 100, 105, 0.25);
    expect(result.clamped).toBe(false);
    expect(result.volatility).toBeCloseTo(0.42, 6);
  });

  it("uses the nearest bound for marks outside the model range", () => {
    // Below intrinsic value (a stale mark).
    expect(impliedVolatility("call", 40, 100, 50, 0.1)).toEqual({
      clamped: true,
      volatility: MIN_VOLATILITY,
    });
    expect(impliedVolatility("call", 150, 100, 100, 1)).toEqual({
      clamped: true,
      volatility: MAX_VOLATILITY,
    });
  });
});

describe("dailyReturns", () => {
  it("sorts closes, skips bad closes and repeated dates, and keeps the latest returns", () => {
    const returns = dailyReturns(
      [
        { close: 110, date: "2026-01-03" },
        { close: 100, date: "2026-01-01" },
        { close: 0, date: "2026-01-02" },
        { close: 110, date: "2026-01-03" },
        { close: 99, date: "2026-01-04" },
      ],
      5
    );
    expect([...returns]).toEqual([
      ["2026-01-03", 0.100_000_000_000_000_09],
      ["2026-01-04", -0.099_999_999_999_999_98],
    ]);
    expect([
      ...dailyReturns(
        [
          { close: 100, date: "2026-01-01" },
          { close: 101, date: "2026-01-02" },
          { close: 102, date: "2026-01-03" },
        ],
        1
      ).keys(),
    ]).toEqual(["2026-01-03"]);
  });
});

describe("alignReturns", () => {
  it("keeps the dates of every series in order", () => {
    const first = new Map([
      ["2026-01-03", 0.3],
      ["2026-01-01", 0.1],
      ["2026-01-02", 0.2],
    ]);
    const second = new Map([
      ["2026-01-02", -0.2],
      ["2026-01-03", -0.3],
    ]);
    expect(alignReturns([first, second])).toEqual({
      columns: [
        [0.2, 0.3],
        [-0.2, -0.3],
      ],
      dates: ["2026-01-02", "2026-01-03"],
    });
    expect(alignReturns([])).toEqual({ columns: [], dates: [] });
  });
});

describe("returnColumns and pairStats", () => {
  it("puts every series on one date grid with NaN gaps", () => {
    const columns = returnColumns(
      new Map([
        [
          "A",
          new Map([
            ["2026-01-02", 0.02],
            ["2026-01-01", 0.01],
          ]),
        ],
        ["B", new Map([["2026-01-03", 0.03]])],
      ])
    );
    expect([...(columns.get("A") as Float64Array)]).toEqual([
      0.01,
      0.02,
      Number.NaN,
    ]);
    expect([...(columns.get("B") as Float64Array)]).toEqual([
      Number.NaN,
      Number.NaN,
      0.03,
    ]);
  });

  it("measures co-movement over common dates and returns null without variance", () => {
    const market = Float64Array.from([
      0.01,
      -0.02,
      0.015,
      -0.005,
      0.02,
      Number.NaN,
    ]);
    const doubled = market.map((value) => value * 2);
    doubled[0] = Number.NaN;
    const doubledStats = pairStats(doubled, market);
    expect(doubledStats.observations).toBe(4);
    expect(doubledStats.correlation).toBeCloseTo(1, 12);
    expect(doubledStats.beta).toBeCloseTo(2, 12);
    expect(
      pairStats(
        market.map((value) => -value),
        market
      ).correlation
    ).toBeCloseTo(-1, 12);
    const flat = new Float64Array(6);
    expect(pairStats(flat, market)).toEqual({
      observations: 5,
      correlation: null,
      beta: 0,
    });
    expect(pairStats(market, flat)).toMatchObject({
      correlation: null,
      beta: null,
    });
    expect(
      pairStats(
        Float64Array.from([1, Number.NaN]),
        Float64Array.from([Number.NaN, 1])
      )
    ).toEqual({ observations: 0, correlation: null, beta: null });
  });
});

describe("tailRisk", () => {
  it("takes VaR and ES from the worst scenarios as positive losses", () => {
    const pnls = Array.from({ length: 100 }, (_, index) => index - 10);
    // 5 worst: -10..-6. VaR is the best of them (6), ES their mean loss (8).
    expect(tailRisk(pnls, 0.95)).toEqual({
      expectedShortfall: 8,
      valueAtRisk: 6,
    });
    expect(tailRisk([5, 7], 0.99)).toEqual({
      expectedShortfall: -5,
      valueAtRisk: -5,
    });
  });
});
