import { describe, expect, it } from "vitest";

import {
  drawdownAnalysis,
  positionSizing,
  riskAdjustedReturns,
  valueAtRisk,
} from "./risk.ts";

const returns = [
  0.01, -0.02, 0.015, -0.005, 0.003, -0.03, 0.02, 0.004, -0.01, 0.012,
];
const base = {
  confidence: 0.9,
  horizonDays: 1,
  returns,
  seed: 1,
  simulations: 5000,
};

describe("value at risk", () => {
  it("reports all three methods with ES at or beyond VaR", () => {
    const report = valueAtRisk(base);
    for (const method of [
      report.historical,
      report.parametric,
      report.monteCarlo,
    ]) {
      expect(method.valueAtRisk).toBeGreaterThan(0);
      expect(method.expectedShortfall).toBeGreaterThanOrEqual(
        method.valueAtRisk
      );
    }
    // 10% quantile of the sample (type 7) is -0.021.
    expect(report.historical.valueAtRisk).toBeCloseTo(0.021, 6);
    expect(report.monteCarlo.valueAtRisk).toBeCloseTo(
      report.parametric.valueAtRisk,
      2
    );
  });

  it("scales to a multi-day horizon with overlapping windows", () => {
    const one = valueAtRisk(base);
    const five = valueAtRisk({ ...base, horizonDays: 5 });
    expect(five.horizonDays).toBe(5);
    expect(five.parametric.valueAtRisk).toBeGreaterThan(
      one.parametric.valueAtRisk
    );
  });

  it("floors gains at zero loss", () => {
    const report = valueAtRisk({ ...base, returns: [0.01, 0.02, 0.03, 0.04] });
    expect(report.historical.valueAtRisk).toBe(0);
    expect(report.parametric.valueAtRisk).toBe(0);
  });

  it("rejects bad input", () => {
    expect(() => valueAtRisk({ ...base, returns: [0.1] })).toThrow(
      "at least 2"
    );
    expect(() => valueAtRisk({ ...base, confidence: 0.4 })).toThrow(
      "confidence"
    );
    expect(() => valueAtRisk({ ...base, horizonDays: 0 })).toThrow(
      "horizon must"
    );
    expect(() => valueAtRisk({ ...base, horizonDays: 1.5 })).toThrow(
      "horizon must"
    );
    expect(() => valueAtRisk({ ...base, horizonDays: 11 })).toThrow("longer");
    expect(() => valueAtRisk({ ...base, simulations: 10 })).toThrow(
      "simulations"
    );
    expect(() => valueAtRisk({ ...base, simulations: 100.5 })).toThrow(
      "simulations"
    );
    expect(() => valueAtRisk({ ...base, simulations: 100_001 })).toThrow(
      "100000"
    );
  });
});

describe("drawdown analysis", () => {
  it("finds the deepest drawdown, its recovery and the longest run", () => {
    const r = drawdownAnalysis([0.1, -0.5, 0.2, 1, -0.1]);
    expect(r.maxDrawdown).toBeCloseTo(0.5);
    expect(r.peakIndex).toBe(1);
    expect(r.troughIndex).toBe(2);
    expect(r.recoveryIndex).toBe(4);
    expect(r.longestDurationPoints).toBe(2);
    expect(r.underwater[0]).toBe(0);
  });

  it("reports no recovery while still under water and none for a rising curve", () => {
    expect(drawdownAnalysis([0.1, -0.2, 0.05]).recoveryIndex).toBeNull();
    const rising = drawdownAnalysis([0.01, 0.02]);
    expect(rising.maxDrawdown).toBe(0);
    expect(rising.recoveryIndex).toBeNull();
    expect(() => drawdownAnalysis([])).toThrow(RangeError);
  });
});

describe("risk-adjusted returns", () => {
  it("annualises Sharpe, Sortino, Calmar and information ratio", () => {
    const r = riskAdjustedReturns(returns, {
      benchmark: returns.map((x) => x / 2),
      periodsPerYear: 252,
      riskFree: 0,
    });
    expect(r.annualReturn).toBeCloseTo((-0.001 / 10) * 252, 6);
    expect(r.sharpe).toBeCloseTo(r.annualReturn / r.annualVolatility, 9);
    expect(r.sortino).toBeLessThan(0);
    expect(r.calmar).toBeLessThan(0);
    expect(r.informationRatio).toBeCloseTo(r.sharpe, 9);
  });

  it("returns 0 ratios for flat series and null without a benchmark", () => {
    const r = riskAdjustedReturns([0, 0, 0], {
      periodsPerYear: 12,
      riskFree: 0,
    });
    expect(r.sharpe).toBe(0);
    expect(r.sortino).toBe(0);
    expect(r.calmar).toBe(0);
    expect(r.informationRatio).toBeNull();
    const same = riskAdjustedReturns([0.01, 0.02], {
      benchmark: [0.01, 0.02],
      periodsPerYear: 12,
      riskFree: 0,
    });
    expect(same.informationRatio).toBe(0);
  });

  it("rejects short series and mismatched benchmarks", () => {
    expect(() =>
      riskAdjustedReturns([0.1], { periodsPerYear: 1, riskFree: 0 })
    ).toThrow();
    expect(() =>
      riskAdjustedReturns([0.1, 0.2], {
        benchmark: [0.1],
        periodsPerYear: 1,
        riskFree: 0,
      })
    ).toThrow("same length");
  });
});

describe("position sizing", () => {
  const sizing = {
    assetVolatility: 0.3,
    kellyFraction: 0.5,
    payoffRatio: 1.5,
    riskPerTrade: 0.01,
    stopDistance: 0.05,
    targetVolatility: 0.15,
    winRate: 0.55,
  };

  it("computes Kelly and exposure fractions", () => {
    const r = positionSizing(sizing);
    expect(r.edge).toBeCloseTo(0.375);
    expect(r.fullKelly).toBeCloseTo(0.25);
    expect(r.fractionalKelly).toBeCloseTo(0.125);
    expect(r.fixedFractionalExposure).toBeCloseTo(0.2);
    expect(r.volatilityTargetExposure).toBeCloseTo(0.5);
  });

  it("floors Kelly at zero without an edge and rejects bad input", () => {
    expect(positionSizing({ ...sizing, winRate: 0.2 }).fullKelly).toBe(0);
    expect(() => positionSizing({ ...sizing, winRate: 2 })).toThrow("win rate");
    expect(() => positionSizing({ ...sizing, payoffRatio: 0 })).toThrow(
      "payoff"
    );
    expect(() => positionSizing({ ...sizing, stopDistance: 0 })).toThrow(
      "stop"
    );
    expect(() => positionSizing({ ...sizing, assetVolatility: 0 })).toThrow(
      "volatility"
    );
  });
});
