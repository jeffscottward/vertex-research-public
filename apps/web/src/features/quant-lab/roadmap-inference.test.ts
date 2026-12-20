import { describe, expect, it } from "vitest";

import {
  autocorrelationMeanReversion,
  backtestOverfittingAnalysis,
  capmRegressionAnalysis,
  confidenceHypothesisAnalysis,
  diversificationAnalysis,
  monteCarloPortfolio,
} from "./roadmap-inference.ts";

describe("roadmap-inference", () => {
  it("computes the N-asset diversification curve and systematic floor", () => {
    const r = diversificationAnalysis({
      averageCorrelation: 0.25,
      maxAssets: 25,
      singleAssetVol: 0.2,
    });
    expect(r.systematicFloorVol).toBeCloseTo(0.1, 8);
    expect(r.volAt10Assets).toBeGreaterThan(r.systematicFloorVol);
    expect(r.volAtMaxAssets).toBeLessThan(r.volAt10Assets);
    expect(r.curve).toHaveLength(25);

    expect(() =>
      diversificationAnalysis({
        averageCorrelation: 0.2,
        maxAssets: 10,
        singleAssetVol: 0,
      })
    ).toThrow(/Single-asset volatility/u);
    expect(() =>
      diversificationAnalysis({
        averageCorrelation: 1.2,
        maxAssets: 10,
        singleAssetVol: 0.2,
      })
    ).toThrow(/Average correlation/u);
    expect(() =>
      diversificationAnalysis({
        averageCorrelation: 0.2,
        maxAssets: 2,
        singleAssetVol: 0.2,
      })
    ).toThrow(/Maximum assets/u);
  });

  it("fits OLS regression, CAPM expected return, and handles perfect collinearity", () => {
    const market = [0.01, -0.02, 0.015, -0.005, 0.02, -0.01, 0.012, -0.008];
    const noise = [
      0.0005, 0.0005, -0.0005, -0.0005, 0.0005, 0.0005, -0.0005, -0.0005,
    ];
    const asset = market.map((m, i) => 0.001 + 1.5 * m + (noise[i] ?? 0));
    const r = capmRegressionAnalysis({
      assetReturns: asset,
      marketReturns: market,
      periodsPerYear: 252,
      riskFreeAnnual: 0.04,
    });
    expect(r.beta).toBeCloseTo(1.5, 1);
    expect(r.rSquared).toBeGreaterThan(0.95);
    expect(r.tStatBeta).toBeGreaterThan(5);
    expect(r.points).toHaveLength(market.length);

    // Exact linear relationship (residualStdError = 0)
    const exact = capmRegressionAnalysis({
      assetReturns: market.map((m) => 2 * m),
      marketReturns: market,
      periodsPerYear: 12,
      riskFreeAnnual: 0.02,
    });
    expect(exact.tStatBeta).toBe(0);
    expect(exact.tStatAlpha).toBe(0);

    expect(() =>
      capmRegressionAnalysis({
        assetReturns: [0.01, 0.02],
        marketReturns: [0.01, 0.02],
        periodsPerYear: 252,
        riskFreeAnnual: 0.04,
      })
    ).toThrow(/same length/u);
    expect(() =>
      capmRegressionAnalysis({
        assetReturns: asset,
        marketReturns: market,
        periodsPerYear: 0,
        riskFreeAnnual: 0.04,
      })
    ).toThrow(/Periods per year/u);
    expect(() =>
      capmRegressionAnalysis({
        assetReturns: [0, 0, 0, 0],
        marketReturns: [0.01, 0.02, 0.03, 0.04],
        periodsPerYear: 12,
        riskFreeAnnual: 0.04,
      })
    ).toThrow(/non-zero variance/u);
  });

  it("runs multi-horizon Monte Carlo simulation under both normal and fat-tail shocks", () => {
    const fat = monteCarloPortfolio({
      annualReturn: 0.08,
      annualVolatility: 0.2,
      degreesOfFreedom: 5,
      initialCapital: 10_000,
      paths: 120,
      seed: 31,
      stepsPerYear: 12,
      years: 2,
    });
    expect(fat.fan).toHaveLength(25);
    expect(fat.samplePaths).toHaveLength(6);
    expect(fat.p95Terminal).toBeGreaterThan(fat.p5Terminal);
    expect(fat.es95Loss).toBeGreaterThanOrEqual(fat.var95Loss);

    const normal = monteCarloPortfolio({
      annualReturn: 0.08,
      annualVolatility: 0.2,
      degreesOfFreedom: 80,
      initialCapital: 10_000,
      paths: 80,
      seed: 31,
      stepsPerYear: 4,
      years: 1,
    });
    expect(normal.fan).toHaveLength(5);

    const base = {
      annualReturn: 0.08,
      annualVolatility: 0.2,
      degreesOfFreedom: 5,
      initialCapital: 10_000,
      paths: 100,
      seed: 1,
      stepsPerYear: 12,
      years: 2,
    };
    expect(() => monteCarloPortfolio({ ...base, initialCapital: 0 })).toThrow(
      /Initial capital/u
    );
    expect(() => monteCarloPortfolio({ ...base, annualReturn: 25 })).toThrow(
      /Expected annual return/u
    );
    expect(() => monteCarloPortfolio({ ...base, annualVolatility: 0 })).toThrow(
      /Annual volatility/u
    );
    expect(() => monteCarloPortfolio({ ...base, years: 0 })).toThrow(
      /Horizon/u
    );
    expect(() => monteCarloPortfolio({ ...base, stepsPerYear: 0 })).toThrow(
      /Steps per year/u
    );
    expect(() => monteCarloPortfolio({ ...base, paths: 10 })).toThrow(/Paths/u);
    expect(() => monteCarloPortfolio({ ...base, degreesOfFreedom: 2 })).toThrow(
      /Degrees of freedom/u
    );
    expect(() =>
      monteCarloPortfolio({
        ...base,
        paths: 5000,
        stepsPerYear: 52,
        years: 30,
      })
    ).toThrow(/browser budget/u);
    // Cover Marsaglia-Tsang rejection branch deterministically with df = 3
    const lowDf = monteCarloPortfolio({
      ...base,
      degreesOfFreedom: 3,
      paths: 400,
      stepsPerYear: 12,
      years: 2,
    });
    expect(lowDf.fan).toHaveLength(25);
  });

  it("computes confidence intervals, hypothesis tests, Sharpe SE, and required years", () => {
    const returns = [
      0.01, 0.012, 0.008, 0.015, 0.009, 0.011, 0.013, 0.007, 0.014, 0.01,
    ];
    const r = confidenceHypothesisAnalysis({
      confidenceLevel: 0.95,
      nullMeanAnnual: 0,
      periodsPerYear: 252,
      returns,
    });
    expect(r.passesT3MultipleTesting).toBe(true);
    expect(r.pValueTwoSided).toBeLessThan(0.01);
    expect(r.yearsForT2).not.toBeNull();
    expect(r.yearsForT3).toBeGreaterThan(r.yearsForT2 ?? 0);

    // Zero edge against null
    const zeroEdge = confidenceHypothesisAnalysis({
      confidenceLevel: 0.95,
      nullMeanAnnual: 0,
      periodsPerYear: 12,
      returns: [0.01, -0.01, 0.02, -0.02, 0.03, -0.03],
    });
    expect(zeroEdge.yearsForT2).toBeNull();
    expect(zeroEdge.yearsForT3).toBeNull();

    expect(() =>
      confidenceHypothesisAnalysis({
        confidenceLevel: 0.95,
        nullMeanAnnual: 0,
        periodsPerYear: 12,
        returns: [0.01, 0.02],
      })
    ).toThrow(/at least 5/u);
    expect(() =>
      confidenceHypothesisAnalysis({
        confidenceLevel: 0.95,
        nullMeanAnnual: 0,
        periodsPerYear: 0,
        returns,
      })
    ).toThrow(/Periods per year/u);
    expect(() =>
      confidenceHypothesisAnalysis({
        confidenceLevel: 0.4,
        nullMeanAnnual: 0,
        periodsPerYear: 12,
        returns,
      })
    ).toThrow(/Confidence level/u);
    expect(() =>
      confidenceHypothesisAnalysis({
        confidenceLevel: 0.95,
        nullMeanAnnual: 0,
        periodsPerYear: 12,
        returns: [0.01, 0.01, 0.01, 0.01, 0.01],
      })
    ).toThrow(/non-zero/u);
  });

  it("measures ACF correlogram, mean-reverting half-life, momentum, and near-random regimes", () => {
    const alternating = [1, -1, 1, -1, 1, -1, 1, -1, 1, -1, 1, -1];
    const osc = autocorrelationMeanReversion({
      maxLag: 4,
      series: alternating,
    });
    expect(osc.regime).toBe("mean-reverting");
    expect(osc.lag1Phi).toBeLessThan(-0.7);
    // Oscillating phi < 0 has slope <= -1, so continuous OU half-life is undefined (null).
    expect(osc.halfLifePeriods).toBeNull();

    // True Ornstein-Uhlenbeck mean-reverting level series (0 < phi < 1 => -1 < slope < 0)
    const ouSpread = [
      2.0, 1.4, 0.9, 0.5, 0.1, -0.3, -0.8, -0.5, -0.2, 0.2, 0.6, 0.3,
    ];
    const ou = autocorrelationMeanReversion({ maxLag: 3, series: ouSpread });
    expect(ou.halfLifePeriods).not.toBeNull();
    expect(ou.halfLifePeriods ?? 0).toBeGreaterThan(0);

    const trending = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    const mom = autocorrelationMeanReversion({ maxLag: 3, series: trending });
    expect(mom.regime).toBe("momentum");
    expect(mom.halfLifePeriods).toBeNull();

    const noisy = [0.5, -0.2, 0.1, 0.4, -0.5, 0.3, -0.1, -0.3, 0.2, 0.1];
    const nr = autocorrelationMeanReversion({ maxLag: 2, series: noisy });
    expect(nr.regime).toBe("near-random");

    // Constant prefix with last jump (prevVar === 0)
    const flatPrefix = [1, 1, 1, 1, 1, 2];
    const fp = autocorrelationMeanReversion({ maxLag: 2, series: flatPrefix });
    expect(fp.halfLifePeriods).toBeNull();

    expect(() =>
      autocorrelationMeanReversion({ maxLag: 2, series: [1, 2, 3] })
    ).toThrow(/at least 6/u);
    expect(() =>
      autocorrelationMeanReversion({ maxLag: 0, series: alternating })
    ).toThrow(/Max lag/u);
    expect(() =>
      autocorrelationMeanReversion({
        maxLag: 2,
        series: [1, 1, 1, 1, 1, 1],
      })
    ).toThrow(/non-zero variance/u);
  });

  it("computes Deflated Sharpe Ratio, expected noise Sharpe, and overfitting risk tiers", () => {
    const low = backtestOverfittingAnalysis({
      excessKurtosis: 0,
      inSampleSharpe: 2.5,
      observations: 1000,
      outOfSampleSharpe: 2.1,
      skewness: 0,
      trialsTested: 1,
    });
    expect(low.expectedMaxNoiseSharpe).toBe(0);
    expect(low.riskTier).toBe("low");

    const moderate = backtestOverfittingAnalysis({
      excessKurtosis: 1,
      inSampleSharpe: 1.5,
      observations: 504,
      outOfSampleSharpe: 0.9,
      skewness: 0,
      trialsTested: 10,
    });
    expect(moderate.riskTier).toBe("moderate");

    const high = backtestOverfittingAnalysis({
      excessKurtosis: 3,
      inSampleSharpe: 0.8,
      observations: 252,
      outOfSampleSharpe: 0.1,
      skewness: -0.5,
      trialsTested: 200,
    });
    expect(high.riskTier).toBe("high");

    const zeroIs = backtestOverfittingAnalysis({
      excessKurtosis: 0,
      inSampleSharpe: 0,
      observations: 252,
      outOfSampleSharpe: 0,
      skewness: 0,
      trialsTested: 5,
    });
    expect(zeroIs.sharpeDecayFraction).toBe(0);

    expect(() =>
      backtestOverfittingAnalysis({
        excessKurtosis: 0,
        inSampleSharpe: 1,
        observations: 252,
        outOfSampleSharpe: 1,
        skewness: 0,
        trialsTested: 0,
      })
    ).toThrow(/Trials tested/u);
    expect(() =>
      backtestOverfittingAnalysis({
        excessKurtosis: 0,
        inSampleSharpe: 1,
        observations: 10,
        outOfSampleSharpe: 1,
        skewness: 0,
        trialsTested: 5,
      })
    ).toThrow(/Observations/u);
    expect(() =>
      backtestOverfittingAnalysis({
        excessKurtosis: -5,
        inSampleSharpe: 1,
        observations: 100,
        outOfSampleSharpe: 1,
        skewness: 0,
        trialsTested: 5,
      })
    ).toThrow(/Excess kurtosis/u);
  });
});
