import { describe, expect, it } from "vitest";

import {
  BAYESIAN_MIN_RETURNS,
  bayesianReturnUncertainty,
  CONFORMAL_MIN_RETURNS,
  conformalReturnIntervals,
  uncertaintyDiagnostics,
} from "./quant-uncertainty.ts";

const makeReturns = (count: number, meanShift: number, amplitude: number) =>
  Array.from(
    { length: count },
    (_, i) => meanShift + amplitude * Math.sin((i + 1) * 1.7)
  );

describe("bayesianReturnUncertainty", () => {
  it("returns null for short, constant, or invalid-prior inputs", () => {
    expect(bayesianReturnUncertainty([0.01, 0.02, -0.01, 0.03])).toBeNull();
    expect(
      bayesianReturnUncertainty([0.01, 0.01, 0.01, 0.01, 0.01])
    ).toBeNull();
    expect(
      bayesianReturnUncertainty([0.01, Number.NaN, 0.02, -0.01, 0.03])
    ).toBeNull();
    const valid = makeReturns(10, 0.01, 0.005);
    expect(
      bayesianReturnUncertainty(valid, 252, { priorStrength: 0 })
    ).toBeNull();
    expect(bayesianReturnUncertainty(valid, 252, { priorShape: 1 })).toBeNull();
    expect(
      bayesianReturnUncertainty(valid, 252, { priorMean: Number.NaN })
    ).toBeNull();
  });

  it("shrinks noisy sample means toward the zero prior and computes exact credible intervals", () => {
    const returns = makeReturns(40, 0.004, 0.005);
    const result = bayesianReturnUncertainty(returns, 252);
    expect(result).not.toBeNull();
    if (result === null) return;

    expect(result.n).toBe(40);
    expect(result.priorMean).toBe(0);
    expect(result.priorStrength).toBe(2);
    expect(result.shrinkageFactor).toBeCloseTo(40 / 42, 10);
    expect(result.posteriorMean).toBeCloseTo((40 * result.sampleMean) / 42, 10);
    expect(result.annualizedPosteriorMean).toBeCloseTo(
      result.posteriorMean * 252,
      10
    );
    expect(result.degreesOfFreedom).toBe(44);
    expect(result.ci95Lower).toBeLessThan(result.ci90Lower);
    expect(result.ci90Lower).toBeLessThan(result.posteriorMean);
    expect(result.posteriorMean).toBeLessThan(result.ci90Upper);
    expect(result.ci90Upper).toBeLessThan(result.ci95Upper);
    expect(result.predictive90Lower).toBeLessThan(result.ci90Lower);
    expect(result.predictive90Upper).toBeGreaterThan(result.ci90Upper);
    expect(result.probPositiveMean).toBeGreaterThan(0.99);
    expect(result.probPositiveMean).toBeLessThanOrEqual(1);
    expect(result.probPositiveNext).toBeGreaterThan(0.5);
    expect(result.probPositiveNext).toBeLessThan(result.probPositiveMean);
  });

  it("handles negative returns and omitted/non-positive periodsPerYear", () => {
    const returns = makeReturns(30, -0.005, 0.003);
    const result = bayesianReturnUncertainty(returns, 0);
    expect(result).not.toBeNull();
    if (result === null) return;
    expect(result.annualizedPosteriorMean).toBeNull();
    expect(result.posteriorMean).toBeLessThan(0);
    expect(result.probPositiveMean).toBeLessThan(0.05);
  });
});

describe("conformalReturnIntervals", () => {
  it("returns null for short, constant, or invalid options", () => {
    expect(conformalReturnIntervals(makeReturns(19, 0, 0.01))).toBeNull();
    expect(
      conformalReturnIntervals(new Array<number>(25).fill(0.002))
    ).toBeNull();
    const valid = makeReturns(40, 0.001, 0.01);
    expect(conformalReturnIntervals(valid, { alpha: 0 })).toBeNull();
    expect(conformalReturnIntervals(valid, { alpha: 1 })).toBeNull();
    expect(conformalReturnIntervals(valid, { forecastWindow: 1 })).toBeNull();
    expect(
      conformalReturnIntervals(valid, { calibrationWindow: 4 })
    ).toBeNull();
    expect(conformalReturnIntervals(valid, { forecastWindow: 36 })).toBeNull();
    // Triggers evaluated === 0 when forecastWindow + minCalibration >= n
    expect(
      conformalReturnIntervals(makeReturns(20, 0, 0.01), {
        calibrationWindow: 10,
        forecastWindow: 12,
      })
    ).toBeNull();
  });

  it("achieves calibrated coverage on stationary returns with strictly causal windows", () => {
    const returns = makeReturns(120, 0.001, 0.015);
    const result = conformalReturnIntervals(returns);
    expect(result).not.toBeNull();
    if (result === null) return;

    expect(result.n).toBe(120);
    expect(result.targetCoverage).toBeCloseTo(0.9, 10);
    expect(result.evaluated).toBeGreaterThan(50);
    expect(result.empiricalCoverage).toBeGreaterThanOrEqual(0.8);
    expect(result.empiricalCoverage).toBeLessThanOrEqual(1);
    expect(result.status).toBe("calibrated");
    expect(result.meanIntervalWidth).toBeGreaterThan(0);
    expect(result.latestLower).toBeLessThan(result.latestPointForecast);
    expect(result.latestUpper).toBeGreaterThan(result.latestPointForecast);
    expect(result.latestUpper - result.latestLower).toBeCloseTo(
      2 * result.latestRadius,
      10
    );
  });

  it("flags undercovered intervals when volatility suddenly expands", () => {
    const calm = makeReturns(20, 0, 0.001);
    const shock = Array.from({ length: 12 }, (_, i) =>
      i % 2 === 0 ? 0.2 : -0.2
    );
    const result = conformalReturnIntervals([...calm, ...shock], {
      alpha: 0.1,
      calibrationWindow: 20,
      forecastWindow: 5,
    });
    expect(result).not.toBeNull();
    if (result === null) return;
    expect(result.coverageGap).toBeLessThan(-0.1);
    expect(result.status).toBe("undercovered");
  });

  it("flags overcovered intervals when volatility collapses below calibration history", () => {
    const volatile = Array.from({ length: 18 }, (_, i) =>
      i % 2 === 0 ? 0.15 : -0.15
    );
    const calm = makeReturns(30, 0, 0.001);
    const result = conformalReturnIntervals([...volatile, ...calm], {
      alpha: 0.35,
      calibrationWindow: 40,
      forecastWindow: 5,
    });
    expect(result).not.toBeNull();
    if (result === null) return;
    expect(result.coverageGap).toBeGreaterThan(0.1);
    expect(result.status).toBe("overcovered");
  });
});

describe("uncertaintyDiagnostics", () => {
  it("reports explicit reasons for short or constant series", () => {
    const short = uncertaintyDiagnostics([0.01, -0.01, 0.02]);
    expect(short.advisoryOnly).toBe(true);
    expect(short.bayesian).toBeNull();
    expect(short.bayesianReason).toContain(String(BAYESIAN_MIN_RETURNS));
    expect(short.conformal).toBeNull();
    expect(short.conformalReason).toContain(String(CONFORMAL_MIN_RETURNS));

    const flat = uncertaintyDiagnostics(new Array<number>(25).fill(0.01));
    expect(flat.bayesian).toBeNull();
    expect(flat.bayesianReason).toContain("non-zero variation");
    expect(flat.conformal).toBeNull();
    expect(flat.conformalReason).toContain("non-zero variation");
  });

  it("populates both Bayesian and conformal diagnostics on rich return series", () => {
    const diag = uncertaintyDiagnostics(makeReturns(80, 0.002, 0.01), 252);
    expect(diag.advisoryOnly).toBe(true);
    expect(diag.bayesian).not.toBeNull();
    expect(diag.bayesianReason).toBeNull();
    expect(diag.conformal).not.toBeNull();
    expect(diag.conformalReason).toBeNull();
  });
});
