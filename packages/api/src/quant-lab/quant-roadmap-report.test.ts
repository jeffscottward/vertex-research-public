import { describe, expect, it } from "vitest";

import {
  QuantRoadmapRiskReportInputSchema,
  QuantRoadmapRiskReportOutputSchema,
} from "../contracts/quant-lab.ts";
import {
  computeQuantRoadmapRiskReport,
  projectCappedSimplex,
  QuantRoadmapReportError,
} from "./quant-roadmap-report.ts";

// Fictional monthly sleeve return series for deterministic testing.
const SLEEVE_EQUITY_OPTIONS = [
  0.024, -0.015, 0.018, 0.031, -0.042, 0.019, 0.012, -0.022, 0.029, -0.008,
  0.016, -0.028, 0.014, 0.022, -0.011, 0.007, -0.036, 0.025, 0.011, -0.006,
  0.019, -0.018, 0.027, -0.009,
];
const SLEEVE_RATES_HEDGE = [
  -0.004, 0.011, 0.003, -0.009, 0.018, -0.002, 0.005, 0.012, -0.007, 0.006,
  -0.003, 0.015, -0.005, -0.002, 0.008, 0.002, 0.016, -0.006, 0.001, 0.004,
  -0.005, 0.009, -0.004, 0.007,
];
const SLEEVE_COMMODITY_SPREAD = [
  0.012, 0.004, -0.014, 0.019, -0.008, 0.015, -0.006, 0.009, 0.011, -0.017,
  0.013, 0.005, -0.011, 0.016, -0.004, 0.008, -0.009, 0.014, 0.006, -0.012,
  0.01, 0.003, -0.007, 0.015,
];

describe("projectCappedSimplex", () => {
  it("projects weights onto the capped probability simplex including zero and saturated edge cases", () => {
    const capped = projectCappedSimplex([0.9, 0.08, 0.02], 0.5);
    expect(capped[0]).toBeCloseTo(0.5, 6);
    expect(capped.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    expect(Math.max(...capped)).toBeLessThanOrEqual(0.5 + 1e-9);

    const zeroInput = projectCappedSimplex([0, 0, 0], 0.5);
    expect(zeroInput.every((w) => Math.abs(w - 1 / 3) < 1e-6)).toBe(true);

    const redistributeZeroFree = projectCappedSimplex([1, 0, 0], 0.4);
    expect(redistributeZeroFree[0]).toBeCloseTo(0.4, 6);
    expect(redistributeZeroFree[1]).toBeCloseTo(0.3, 6);
    expect(redistributeZeroFree[2]).toBeCloseTo(0.3, 6);

    const saturated = projectCappedSimplex([1, 1], 0.5);
    expect(saturated[0]).toBeCloseTo(0.5, 6);
    expect(saturated[1]).toBeCloseTo(0.5, 6);
  });
});

describe("computeQuantRoadmapRiskReport", () => {
  it("computes deterministic sleeve stats, capped frontier, and fat-tail Monte Carlo fan", () => {
    const input = QuantRoadmapRiskReportInputSchema.parse({
      confidence: 0.95,
      horizonPeriods: 12,
      maxWeight: 0.5,
      periodsPerYear: 12,
      riskFreeAnnual: 0.04,
      seed: 19,
      simulations: 600,
      sleeves: [
        { name: "Defined-risk equity calls", returns: SLEEVE_EQUITY_OPTIONS },
        { name: "Defined-risk rates hedge", returns: SLEEVE_RATES_HEDGE },
        {
          name: "Defined-risk commodity spreads",
          returns: SLEEVE_COMMODITY_SPREAD,
        },
      ],
      tailDf: 5,
    });

    const report = computeQuantRoadmapRiskReport(input);
    expect(() =>
      QuantRoadmapRiskReportOutputSchema.parse(report)
    ).not.toThrow();
    expect(report.researchOnly).toBe(true);
    expect(report.definedRiskNotice).toContain("No share positions");
    expect(report.observations).toBe(24);
    expect(report.sleeves).toHaveLength(3);
    expect(report.sleeves[0]?.betaToFirst).toBe(1);
    expect(report.sleeves[1]?.betaToFirst ?? 0).toBeLessThan(0);
    expect(report.correlationMatrix[0]?.[0]).toBe(1);
    expect(report.correlationMatrix[0]?.[1] ?? 0).toBeLessThan(0);
    expect(report.minVariance.annualVolatility).toBeLessThanOrEqual(
      report.equalWeight.annualVolatility + 1e-6
    );
    expect(report.maxSharpe.sharpe).toBeGreaterThanOrEqual(
      report.equalWeight.sharpe - 1e-6
    );
    expect(Math.max(...report.maxSharpe.weights)).toBeLessThanOrEqual(
      0.5 + 1e-5
    );
    expect(report.frontier.length).toBeGreaterThan(1);
    expect(report.monteCarlo.fanSteps).toHaveLength(13);
    expect(report.monteCarlo.fanSteps[0]?.p50).toBe(1);
    expect(report.monteCarlo.p95Multiple).toBeGreaterThan(
      report.monteCarlo.p5Multiple
    );
    expect(report.monteCarlo.studentTEs).toBeGreaterThanOrEqual(
      report.monteCarlo.studentTVar
    );
    expect(report.monteCarlo.normalEs).toBeGreaterThanOrEqual(
      report.monteCarlo.normalVar
    );

    // Deterministic repeatability
    const again = computeQuantRoadmapRiskReport(input);
    expect(again).toEqual(report);
  });

  it("handles zero-volatility constant sleeves cleanly without NaN", () => {
    const flat = Array.from({ length: 12 }, () => 0);
    const input = QuantRoadmapRiskReportInputSchema.parse({
      horizonPeriods: 4,
      maxWeight: 0.6,
      periodsPerYear: 12,
      riskFreeAnnual: 0.02,
      seed: 1,
      simulations: 600,
      sleeves: [
        { name: "Flat A", returns: flat },
        { name: "Flat B", returns: flat },
      ],
      tailDf: 2.5,
    });
    const report = computeQuantRoadmapRiskReport({ ...input, seed: 0 });
    expect(report.sleeves[0]?.sharpe).toBe(0);
    expect(report.sleeves[0]?.tStatistic).toBe(0);
    expect(report.sleeves[0]?.pValue).toBe(1);
    expect(report.correlationMatrix[0]?.[1]).toBe(0);
    expect(report.sleeves[0]?.betaToFirst).toBe(1);
    expect(report.sleeves[1]?.betaToFirst).toBe(0);
    expect(report.equalWeight.sharpe).toBe(0);
  });

  it("stays finite on extreme 420-period high returns without Infinity overflow", () => {
    const highA = Array.from({ length: 420 }, (_, i) =>
      i % 2 === 0 ? 4.8 : 4.9
    );
    const highB = Array.from({ length: 420 }, (_, i) =>
      i % 2 === 0 ? 4.7 : 4.6
    );
    const input = QuantRoadmapRiskReportInputSchema.parse({
      horizonPeriods: 4,
      maxWeight: 0.6,
      periodsPerYear: 12,
      riskFreeAnnual: 0.04,
      seed: 13,
      simulations: 100,
      sleeves: [
        { name: "High A", returns: highA },
        { name: "High B", returns: highB },
      ],
      tailDf: 5,
    });
    const report = computeQuantRoadmapRiskReport(input);
    expect(() =>
      QuantRoadmapRiskReportOutputSchema.parse(report)
    ).not.toThrow();
    expect(Number.isFinite(report.sleeves[0]?.annualCagr ?? Number.NaN)).toBe(
      true
    );
  });

  it("rejects fewer than two sleeves, infeasible weight cap, and mismatched lengths", () => {
    expect(() =>
      computeQuantRoadmapRiskReport({
        confidence: 0.95,
        horizonPeriods: 6,
        maxWeight: 1,
        periodsPerYear: 12,
        riskFreeAnnual: 0.04,
        seed: 7,
        simulations: 100,
        sleeves: [{ name: "Only one", returns: SLEEVE_EQUITY_OPTIONS }],
        tailDf: 5,
      })
    ).toThrow(QuantRoadmapReportError);

    expect(() =>
      computeQuantRoadmapRiskReport({
        confidence: 0.95,
        horizonPeriods: 6,
        maxWeight: 0.4,
        periodsPerYear: 12,
        riskFreeAnnual: 0.04,
        seed: 7,
        simulations: 100,
        sleeves: [
          { name: "A", returns: SLEEVE_EQUITY_OPTIONS },
          { name: "B", returns: SLEEVE_RATES_HEDGE },
        ],
        tailDf: 5,
      })
    ).toThrow(/at least 1\.0/u);

    expect(() =>
      computeQuantRoadmapRiskReport({
        confidence: 0.95,
        horizonPeriods: 6,
        maxWeight: 0.6,
        periodsPerYear: 12,
        riskFreeAnnual: 0.04,
        seed: 7,
        simulations: 100,
        sleeves: [
          { name: "A", returns: SLEEVE_EQUITY_OPTIONS },
          { name: "B", returns: SLEEVE_RATES_HEDGE.slice(0, 12) },
        ],
        tailDf: 5,
      })
    ).toThrow(/same observation count/u);

    expect(() =>
      computeQuantRoadmapRiskReport({
        confidence: 0.95,
        horizonPeriods: 60,
        maxWeight: 0.6,
        periodsPerYear: 12,
        riskFreeAnnual: 0.04,
        seed: 7,
        simulations: 10_000,
        sleeves: [
          { name: "A", returns: SLEEVE_EQUITY_OPTIONS },
          { name: "B", returns: SLEEVE_RATES_HEDGE },
        ],
        tailDf: 5,
      })
    ).toThrow(/step budget/u);
  });
});
