import { describe, expect, it } from "vitest";

import {
  expectedValueAnalysis,
  fatTailsAnalysis,
  randomWalkAnalysis,
  returnsAnalysis,
  timeValueAnalysis,
  unitStudentTPdf,
  volatilityDragAnalysis,
} from "./roadmap-foundations.ts";

describe("roadmap-foundations", () => {
  it("computes simple vs log returns and compounding", () => {
    const r = returnsAnalysis([100, 120, 96]);
    expect(r.simpleReturns[0]).toBeCloseTo(0.2, 6);
    expect(r.simpleReturns[1]).toBeCloseTo(-0.2, 6);
    expect(r.arithmeticSumSimple).toBeCloseTo(0, 6);
    expect(r.compoundedReturn).toBeCloseTo(-0.04, 6);
    expect(Math.exp(r.cumulativeLogReturn) - 1).toBeCloseTo(-0.04, 6);
    expect(r.growthPath).toEqual([1, 1.2, 0.96]);

    expect(() => returnsAnalysis([100])).toThrow(/at least two/u);
    expect(() => returnsAnalysis([100, 0])).toThrow(/greater than zero/u);
  });

  it("computes time value of money, effective rate, continuous limit, and Fisher real rate", () => {
    const r = timeValueAnalysis({
      annualRate: 0.06,
      compoundsPerYear: 12,
      inflationRate: 0.02,
      principal: 1000,
      years: 10,
    });
    expect(r.effectiveAnnualRate).toBeCloseTo((1 + 0.06 / 12) ** 12 - 1, 8);
    expect(r.continuousFutureValue).toBeGreaterThan(r.futureValue);
    expect(r.realFutureValue).toBeLessThan(r.futureValue);
    expect(
      r.presentValueOfPrincipal * (1 + r.effectiveAnnualRate) ** 10
    ).toBeCloseTo(1000, 4);
    expect(r.schedule.length).toBeGreaterThanOrEqual(3);

    expect(() =>
      timeValueAnalysis({
        annualRate: 0.05,
        compoundsPerYear: 12,
        inflationRate: 0.02,
        principal: 0,
        years: 5,
      })
    ).toThrow(/Principal/u);
    expect(() =>
      timeValueAnalysis({
        annualRate: 0.05,
        compoundsPerYear: 12,
        inflationRate: 0.02,
        principal: 100,
        years: 0,
      })
    ).toThrow(/Horizon/u);
    expect(() =>
      timeValueAnalysis({
        annualRate: 0.05,
        compoundsPerYear: 0,
        inflationRate: 0.02,
        principal: 100,
        years: 5,
      })
    ).toThrow(/Compounding/u);
    expect(() =>
      timeValueAnalysis({
        annualRate: -1,
        compoundsPerYear: 12,
        inflationRate: 0.02,
        principal: 100,
        years: 5,
      })
    ).toThrow(/Annual rate/u);
    expect(() =>
      timeValueAnalysis({
        annualRate: 0.05,
        compoundsPerYear: 12,
        inflationRate: 1.5,
        principal: 100,
        years: 5,
      })
    ).toThrow(/Inflation/u);
  });

  it("computes expected value, break-even probability, and deterministic LLN convergence", () => {
    const r = expectedValueAnalysis({
      lossPayoff: 1,
      seed: 17,
      trials: 500,
      winPayoff: 1.5,
      winProbability: 0.5,
    });
    expect(r.expectedValue).toBeCloseTo(0.25, 6);
    expect(r.breakEvenWinRate).toBeCloseTo(0.4, 6);
    expect(r.standardDeviation).toBeCloseTo(1.25, 6);
    expect(r.runningAverages).toHaveLength(500);

    expect(() =>
      expectedValueAnalysis({
        lossPayoff: 1,
        seed: 1,
        trials: 50,
        winPayoff: 1,
        winProbability: 1.2,
      })
    ).toThrow(/Win probability/u);
    expect(() =>
      expectedValueAnalysis({
        lossPayoff: 0,
        seed: 1,
        trials: 50,
        winPayoff: 1,
        winProbability: 0.5,
      })
    ).toThrow(/positive/u);
    expect(() =>
      expectedValueAnalysis({
        lossPayoff: 1,
        seed: 1,
        trials: 5,
        winPayoff: 1,
        winProbability: 0.5,
      })
    ).toThrow(/Trials/u);
  });

  it("simulates random walk paths and analytical square-root-of-time bands", () => {
    const r = randomWalkAnalysis({
      driftPerStep: 0,
      paths: 4,
      seed: 23,
      startPrice: 100,
      stepVolatility: 0.01,
      steps: 16,
    });
    expect(r.paths).toHaveLength(4);
    expect(r.terminalSpreadOneSigma).toBeCloseTo(0.04, 8);
    expect(r.horizonVol252).toBeCloseTo(0.01 * Math.sqrt(252), 8);
    expect(r.upperTwoSigma[16]).toBeGreaterThan(r.upperOneSigma[16] ?? 0);
    expect(r.lowerTwoSigma[16]).toBeLessThan(r.lowerOneSigma[16] ?? 0);

    expect(() =>
      randomWalkAnalysis({
        driftPerStep: 0,
        paths: 2,
        seed: 1,
        startPrice: 0,
        stepVolatility: 0.01,
        steps: 10,
      })
    ).toThrow(/Start price/u);
    expect(() =>
      randomWalkAnalysis({
        driftPerStep: 12,
        paths: 2,
        seed: 1,
        startPrice: 100,
        stepVolatility: 0.01,
        steps: 10,
      })
    ).toThrow(/Drift per step/u);
    expect(() =>
      randomWalkAnalysis({
        driftPerStep: 0,
        paths: 2,
        seed: 1,
        startPrice: 100,
        stepVolatility: 0,
        steps: 10,
      })
    ).toThrow(/Step volatility/u);
    expect(() =>
      randomWalkAnalysis({
        driftPerStep: 0,
        paths: 2,
        seed: 1,
        startPrice: 100,
        stepVolatility: 0.01,
        steps: 2,
      })
    ).toThrow(/Steps/u);
    expect(() =>
      randomWalkAnalysis({
        driftPerStep: 0,
        paths: 0,
        seed: 1,
        startPrice: 100,
        stepVolatility: 0.01,
        steps: 10,
      })
    ).toThrow(/Paths/u);
  });

  it("quantifies volatility drag across regimes", () => {
    const r = volatilityDragAnalysis({
      arithmeticMean: 0.1,
      volatility: 0.2,
      years: 10,
    });
    expect(r.geometricCagr).toBeCloseTo(Math.exp(0.08) - 1, 8);
    expect(r.annualDrag).toBeGreaterThan(0);
    expect(r.terminalWealthZeroVol).toBeGreaterThan(r.terminalWealthWithVol);
    expect(r.curves).toHaveLength(4);

    expect(() =>
      volatilityDragAnalysis({
        arithmeticMean: 0.1,
        volatility: -0.1,
        years: 5,
      })
    ).toThrow(/Annual volatility/u);
    expect(() =>
      volatilityDragAnalysis({ arithmeticMean: 0.1, volatility: 0.2, years: 0 })
    ).toThrow(/Horizon/u);
    expect(() =>
      volatilityDragAnalysis({ arithmeticMean: -1, volatility: 0.2, years: 5 })
    ).toThrow(/Arithmetic mean/u);
  });

  it("compares normal vs Student-t fat tails and counts sample tail exceedances", () => {
    const series = [
      0.002, -0.001, 0.003, -0.002, 0.001, 0.002, -0.003, 0.001, -0.002, 0.002,
      0.001, -0.001, 0.002, -0.002, 0.001, -0.001, 0.003, -0.002, -0.045, 0.002,
      -0.001, 0.001, 0.002, -0.002, 0.001,
    ];
    const r = fatTailsAnalysis(series, 4);
    expect(r.excessKurtosis).toBeGreaterThan(5);
    expect(r.empiricalThreeSigmaCount).toBeGreaterThanOrEqual(1);
    expect(r.studentTThreeSigmaProb).toBeGreaterThan(r.normalThreeSigmaProb);
    expect(r.tailRiskMultiplier3Sigma).toBeGreaterThan(2);
    expect(unitStudentTPdf(0, 4)).toBeGreaterThan(0.4);
    expect(r.densityCurve.length).toBeGreaterThan(20);

    expect(() => fatTailsAnalysis([0.01, 0.02], 4)).toThrow(/at least 5/u);
    expect(() => fatTailsAnalysis(series, 2)).toThrow(/Degrees of freedom/u);
    expect(() => fatTailsAnalysis([0.01, 0.01, 0.01, 0.01, 0.01], 4)).toThrow(
      /non-zero/u
    );
  });
});
