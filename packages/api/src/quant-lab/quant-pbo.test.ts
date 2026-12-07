import { describe, expect, it } from "vitest";

import { createRandom } from "../backtest-analytics.ts";
import {
  alignTrialReturns,
  assessPbo,
  computePbo,
  DEFAULT_PBO_PARTITIONS,
  MAX_PBO_PARTITIONS,
  MAX_PBO_RETURN_MAGNITUDE,
  MAX_PBO_WORK,
  MIN_PBO_PARTITIONS,
  OptimizationPboSchema,
  PBO_METRICS,
  PBO_VERSION,
  PboAssessmentSchema,
  PboInputError,
  PboInputSchema,
  PboResultSchema,
  pboCombinationCount,
  TrialEquitySeriesSchema,
  toOptimizationPbo,
} from "./quant-pbo.ts";

// Deterministic Box-Muller standard normal generator from a seeded uniform PRNG.
const normalGenerator = (seed: number): (() => number) => {
  const uniform = createRandom(seed);
  return () => {
    const u1 = Math.max(1e-12, uniform());
    const u2 = uniform();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
};

// Reference matrices pinned directly against services/research/backtesting/optimizer.py.
const SMALL_MATRIX: readonly (readonly number[])[] = [
  [0.01, 0.02, 0.03, 0.01, -0.01, 0.02, 0.01, 0.03],
  [0.02, -0.01, 0.01, 0.04, 0.02, -0.02, 0.03, 0.0],
  [-0.01, 0.0, 0.02, -0.01, 0.01, 0.01, -0.02, 0.02],
];

const DETERMINISTIC_S16_MATRIX: readonly (readonly number[])[] = Array.from(
  { length: 6 },
  (_, trial) =>
    Array.from(
      { length: 64 },
      (__, period) =>
        0.001 * (((trial + 1) % 3) - 1) +
        0.01 * Math.sin((trial + 1) * 1.7 + period * 0.37) +
        0.005 * Math.cos(period * (trial + 2) * 0.19)
    )
);

describe("pboCombinationCount", () => {
  it("computes exact C(S, S/2) for all valid even partition counts", () => {
    expect(DEFAULT_PBO_PARTITIONS).toBe(16);
    expect(MIN_PBO_PARTITIONS).toBe(2);
    expect(MAX_PBO_PARTITIONS).toBe(16);
    expect(PBO_METRICS).toEqual(["sharpe", "mean"]);
    expect(pboCombinationCount(2)).toBe(2);
    expect(pboCombinationCount(4)).toBe(6);
    expect(pboCombinationCount(6)).toBe(20);
    expect(pboCombinationCount(8)).toBe(70);
    expect(pboCombinationCount(10)).toBe(252);
    expect(pboCombinationCount(12)).toBe(924);
    expect(pboCombinationCount(14)).toBe(3432);
    expect(pboCombinationCount(16)).toBe(12_870);
  });

  it("rejects odd, non-integer, or out-of-range partition counts", () => {
    for (const invalid of [0, 1, 3, 7, 15, 18, 4.5, Number.NaN]) {
      expect(() => pboCombinationCount(invalid)).toThrow(PboInputError);
    }
  });
});

describe("computePbo — Python optimizer parity", () => {
  it("matches optimizer.py exactly on the small S=4 matrix for sharpe and mean", () => {
    const sharpe = computePbo({
      includeLogits: true,
      metric: "sharpe",
      partitions: 4,
      returns: SMALL_MATRIX,
    });
    expect(sharpe.version).toBe(PBO_VERSION);
    expect(sharpe.researchOnly).toBe(true);
    expect(sharpe.pbo).toBe(0);
    expect(sharpe.nTrials).toBe(3);
    expect(sharpe.nPeriodsInput).toBe(8);
    expect(sharpe.nPeriodsUsed).toBe(8);
    expect(sharpe.droppedPeriods).toBe(0);
    expect(sharpe.nPartitions).toBe(4);
    expect(sharpe.periodsPerPartition).toBe(2);
    expect(sharpe.nCombinations).toBe(6);
    expect(sharpe.metric).toBe("sharpe");
    expect(sharpe.logits).toHaveLength(6);
    for (const logit of sharpe.logits ?? []) {
      expect(logit).toBeCloseTo(1.098_612_288_668, 10);
    }
    expect(PboResultSchema.parse(sharpe)).toEqual(sharpe);

    const meanResult = computePbo({
      includeLogits: true,
      metric: "mean",
      partitions: 4,
      returns: SMALL_MATRIX,
    });
    expect(meanResult.pbo).toBe(0);
    const expectedMeanLogits = [
      1.098_612_288_668, 0.510_825_623_766, 0.510_825_623_766,
      1.098_612_288_668, 1.098_612_288_668, 1.098_612_288_668,
    ];
    for (let i = 0; i < expectedMeanLogits.length; i += 1) {
      expect(meanResult.logits?.[i]).toBeCloseTo(
        expectedMeanLogits[i] as number,
        10
      );
    }
  });

  it("drops trailing periods that do not fill a full partition, matching optimizer.py", () => {
    const padded = SMALL_MATRIX.map((row) => [...row, 0.99, -0.99, 0.5]);
    const base = computePbo({
      includeLogits: true,
      partitions: 4,
      returns: SMALL_MATRIX,
    });
    const result = computePbo({
      includeLogits: true,
      partitions: 4,
      returns: padded,
    });
    expect(result.nPeriodsInput).toBe(11);
    expect(result.nPeriodsUsed).toBe(8);
    expect(result.droppedPeriods).toBe(3);
    expect(result.pbo).toBe(base.pbo);
    expect(result.logits).toEqual(base.logits);
  });

  it("uses average mid-ranks for OOS ties and lowest-index tie-breaking for IS ties, matching optimizer.py", () => {
    // OOS mid-rank ties: trials 0 and 1 are identical, both beat trial 2.
    const oosTied = [
      [0.01, 0.02, 0.01, 0.02, 0.01, 0.02, 0.01, 0.02],
      [0.01, 0.02, 0.01, 0.02, 0.01, 0.02, 0.01, 0.02],
      [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
    ];
    const rOosTied = computePbo({
      includeLogits: true,
      partitions: 4,
      returns: oosTied,
    });
    expect(rOosTied.pbo).toBe(0);
    for (const logit of rOosTied.logits ?? []) {
      expect(logit).toBeCloseTo(0.510_825_623_766, 10);
    }

    // IS tie-breaking with divergent OOS: on IS=[0,1] trials 0 and 1 tie identically,
    // while on OOS=[2,3] trial 0 is best (+0.05) and trial 1 is worst (-0.05).
    // Lowest-index tie-break picks trial 0 -> logit[0] = +1.0986 (highest-index would give -1.0986).
    const isTiedDivergentOos = [
      [0.02, 0.02, 0.04, 0.04, 0.05, 0.05, 0.05, 0.05],
      [0.02, 0.02, 0.04, 0.04, -0.05, -0.05, -0.05, -0.05],
      [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
    ];
    const expectedLogits = [
      1.098_612_288_668, 1.098_612_288_668, 1.098_612_288_668,
      1.098_612_288_668, 1.098_612_288_668, 0.510_825_623_766,
    ];
    for (const metric of PBO_METRICS) {
      const r = computePbo({
        includeLogits: true,
        metric,
        partitions: 4,
        returns: isTiedDivergentOos,
      });
      expect(r.pbo).toBe(0);
      for (let i = 0; i < expectedLogits.length; i += 1) {
        expect(r.logits?.[i]).toBeCloseTo(expectedLogits[i] as number, 10);
      }
    }
  });

  it("matches optimizer.py exactly at S=16 (12,870 splits) in canonical order", () => {
    const sharpe = computePbo({
      includeLogits: true,
      returns: DETERMINISTIC_S16_MATRIX,
    });
    expect(sharpe.nPartitions).toBe(16);
    expect(sharpe.nCombinations).toBe(12_870);
    expect(sharpe.nPeriodsUsed).toBe(64);
    expect(sharpe.pbo).toBeCloseTo(0.908_935_508_935_508_9, 12);

    const expectedFirst5 = [
      0.287_682_072_452, -0.916_290_731_874, -1.791_759_469_228,
      -1.791_759_469_228, -0.287_682_072_452,
    ];
    const expectedLast5 = [
      0.287_682_072_452, -0.916_290_731_874, -0.916_290_731_874,
      -0.287_682_072_452, 0.916_290_731_874,
    ];
    for (let i = 0; i < 5; i += 1) {
      expect(sharpe.logits?.[i]).toBeCloseTo(expectedFirst5[i] as number, 10);
      expect(sharpe.logits?.[12_870 - 5 + i]).toBeCloseTo(
        expectedLast5[i] as number,
        10
      );
    }

    const meanResult = computePbo({
      includeLogits: true,
      metric: "mean",
      returns: DETERMINISTIC_S16_MATRIX,
    });
    expect(meanResult.pbo).toBeCloseTo(0.919_580_419_580_419_6, 12);
    for (let i = 0; i < 5; i += 1) {
      expect(meanResult.logits?.[i]).toBeCloseTo(
        expectedFirst5[i] as number,
        10
      );
    }
  });
});

describe("computePbo — statistical properties & diagnostics", () => {
  it("reports PBO = 0 and positive OOS dominance when one trial genuinely dominates", () => {
    const randn = normalGenerator(42);
    const periods = 160;
    const noise = Array.from({ length: 12 }, () =>
      Array.from({ length: periods }, () => randn() * 0.01)
    );
    const dominant = Array.from(
      { length: periods },
      () => 0.02 + randn() * 0.001
    );

    const result = computePbo({ returns: [...noise, dominant] });
    expect(result.logits).toBeNull();
    expect(result.nPartitions).toBe(16);
    expect(result.nCombinations).toBe(12_870);
    expect(result.pbo).toBe(0);
    expect(result.probabilityOfLoss).toBe(0);
    expect(result.logitSummary.min).toBeGreaterThan(0);
    expect(result.logitSummary.median).toBeGreaterThan(0);
    expect(result.stochasticDominance.outperformanceRate).toBe(1);
    expect(result.stochasticDominance.meanOosExcess).toBeGreaterThan(0);
    expect(result.degradation.finitePairs).toBe(12_870);
    expect(result.degradation.meanOos).toBeGreaterThan(0);

    const compact = toOptimizationPbo(result);
    expect(OptimizationPboSchema.parse(compact)).toEqual({
      metric: "sharpe",
      nCombinations: 12_870,
      nPartitions: 16,
      nPeriodsUsed: 160,
      nTrials: 13,
      pbo: 0,
    });
  });

  it("reports PBO near 0.50 on pure IID zero-mean noise at S=16", () => {
    const pbos: number[] = [];
    for (let seed = 1; seed <= 5; seed += 1) {
      const randn = normalGenerator(seed * 101);
      const matrix = Array.from({ length: 20 }, () =>
        Array.from({ length: 160 }, () => randn() * 0.01)
      );
      const result = computePbo({ returns: matrix });
      pbos.push(result.pbo);
    }
    const avgPbo = pbos.reduce((a, b) => a + b, 0) / pbos.length;
    expect(avgPbo).toBeGreaterThan(0.35);
    expect(avgPbo).toBeLessThan(0.65);
  });

  it("reports high PBO and negative degradation slope on deliberately overfit trials", () => {
    // Each trial has a larger spike in its own partition and proportionally worse losses outside it,
    // so stronger IS winners suffer steeper OOS losses (negative OLS degradation slope).
    const partitions = 8;
    const block = 4;
    const periods = partitions * block;
    const matrix = Array.from({ length: partitions }, (_, trial) =>
      Array.from({ length: periods }, (__, period) => {
        const b = Math.floor(period / block);
        if (b === trial) return 0.08 + trial * 0.02 + (period % 2) * 0.005;
        return -(0.02 + trial * 0.006) + (period % 2) * 0.005;
      })
    );
    const result = computePbo({
      metric: "mean",
      partitions,
      returns: matrix,
    });
    expect(result.pbo).toBeGreaterThan(0.9);
    expect(result.probabilityOfLoss).toBeGreaterThan(0.9);
    expect(result.stochasticDominance.meanOosExcess).toBeLessThan(0);
    expect(result.degradation.slope).not.toBeNull();
    expect(result.degradation.slope as number).toBeLessThan(0);
    expect(PboResultSchema.parse(result)).toEqual(result);
  });

  it("computes scale-invariant OLS degradation accurately across normal, tiny, huge, and overflow-slope scales", () => {
    // Standard scale: Trial 0 always wins IS with sum(IS) + sum(OOS) = const => slope = -1, R^2 = 1.
    const baseMatrix = [
      [0.01, 0.01, 0.04, 0.04, 0.02, 0.02, 0.06, 0.06],
      [-0.01, -0.01, -0.01, -0.01, -0.01, -0.01, -0.01, -0.01],
    ];
    const base = computePbo({
      metric: "mean",
      partitions: 4,
      returns: baseMatrix,
    });
    expect(base.degradation.finitePairs).toBe(6);
    expect(base.degradation.slope).toBeCloseTo(-1, 10);
    expect(base.degradation.rSquared).toBeCloseTo(1, 10);
    expect(base.degradation.intercept).toBeCloseTo(0.065, 10);

    // Subnormal-product scale (1e-160) and overflow-product scale (1e80) must never leak NaN.
    for (const scale of [1e-160, 1e80]) {
      const scaled = baseMatrix.map((row) => row.map((v) => v * scale));
      const r = computePbo({ metric: "mean", partitions: 4, returns: scaled });
      expect(r.degradation.slope).toBeCloseTo(-1, 10);
      expect(r.degradation.rSquared).toBeCloseTo(1, 10);
      expect(PboResultSchema.parse(r)).toEqual(r);
    }

    // Extreme scaleY / scaleX ratio (> 1e308): rawSlope overflows to Infinity, so slope/intercept
    // become null while rSquared stays finite in [0, 1] and passes PboResultSchema.
    const overflowingSlope = [
      [1e-200, 1e-200, -1e130, -1e130],
      [-2e130, -2e130, 2e-200, 2e-200],
    ];
    const rOverflowSlope = computePbo({
      metric: "mean",
      partitions: 2,
      returns: overflowingSlope,
    });
    expect(rOverflowSlope.degradation.slope).toBeNull();
    expect(rOverflowSlope.degradation.intercept).toBeNull();
    expect(rOverflowSlope.degradation.rSquared).toBeCloseTo(1, 10);
    expect(PboResultSchema.parse(rOverflowSlope)).toEqual(rOverflowSlope);
  });

  it("handles zero-variance positive, negative, and zero return series cleanly", () => {
    // Constant positive -> +Inf Sharpe, constant negative -> -Inf Sharpe, constant zero -> 0 Sharpe.
    const allConstant = [
      [0.01, 0.01, 0.01, 0.01],
      [-0.01, -0.01, -0.01, -0.01],
      [0.0, 0.0, 0.0, 0.0],
    ];
    const r = computePbo({ partitions: 2, returns: allConstant });
    expect(r.pbo).toBe(0);
    expect(r.probabilityOfLoss).toBe(0);
    expect(r.degradation.finitePairs).toBe(0);
    expect(r.degradation.meanIs).toBeNull();
    expect(r.degradation.meanOos).toBeNull();
    expect(r.degradation.slope).toBeNull();
    expect(r.degradation.intercept).toBeNull();
    expect(r.degradation.rSquared).toBeNull();
    expect(r.stochasticDominance.finiteSplits).toBe(0);
    expect(r.stochasticDominance.meanOosOptimal).toBeNull();
    expect(r.stochasticDominance.meanOosMedianTrial).toBeNull();
    expect(r.stochasticDominance.meanOosExcess).toBeNull();
    expect(r.stochasticDominance.outperformanceRate).toBe(1);

    // Even-N (2 trials) with [+Inf, -Inf] and [+Inf, finite]: Trial 0 beats Trial 1 on every split,
    // so outperformanceRate must be 1 (never 0 from (-Inf + +Inf)/2 NaN or +Inf > +Inf).
    const posAndNegConstant = [
      [0.01, 0.01, 0.01, 0.01],
      [-0.01, -0.01, -0.01, -0.01],
    ];
    const r2 = computePbo({ partitions: 2, returns: posAndNegConstant });
    expect(r2.pbo).toBe(0);
    expect(r2.stochasticDominance.finiteSplits).toBe(0);
    expect(r2.stochasticDominance.outperformanceRate).toBe(1);

    const posInfAndFinite = [
      [0.01, 0.01, 0.01, 0.01],
      [0.005, 0.015, 0.005, 0.015],
    ];
    const rInfFin = computePbo({ partitions: 2, returns: posInfAndFinite });
    expect(rInfFin.pbo).toBe(0);
    expect(rInfFin.stochasticDominance.outperformanceRate).toBe(1);

    // Constant-negative winner loses OOS (probabilityOfLoss = 1) with -Inf Sharpe.
    const allNegConstant = [
      [-0.01, -0.01, -0.01, -0.01],
      [-0.02, -0.02, -0.02, -0.02],
    ];
    const rNeg = computePbo({ partitions: 2, returns: allNegConstant });
    expect(rNeg.probabilityOfLoss).toBe(1);
    expect(rNeg.pbo).toBe(1);
    expect(rNeg.stochasticDominance.outperformanceRate).toBe(0);

    // Identical constant finite IS/OOS gives scaleX = 0 -> null slope.
    const flatMean = [
      [0.02, 0.02, 0.02, 0.02],
      [0.01, 0.01, 0.01, 0.01],
    ];
    const rFlat = computePbo({
      metric: "mean",
      partitions: 2,
      returns: flatMean,
    });
    expect(rFlat.degradation.finitePairs).toBe(2);
    expect(rFlat.degradation.slope).toBeNull();
    expect(rFlat.degradation.intercept).toBeNull();
    expect(rFlat.degradation.rSquared).toBeNull();

    // Non-zero IS variance with constant OOS across finite pairs -> slope = 0, rSquared = null.
    const constantOosWinner = [
      [0.05, 0.05, 0.01, 0.01],
      [0.01, 0.01, 0.03, 0.03],
    ];
    const rZeroSyy = computePbo({
      metric: "mean",
      partitions: 2,
      returns: constantOosWinner,
    });
    expect(rZeroSyy.degradation.slope).toBe(0);
    expect(rZeroSyy.degradation.intercept).toBeCloseTo(0.01, 12);
    expect(rZeroSyy.degradation.rSquared).toBeNull();

    // Mixed finite and +Inf splits: Trial 0 is constant positive on blocks 0,1 (+Inf on A=[0,1])
    // and varying on blocks 2,3 (finite on B=[2,3]), so some splits have non-finite pairs while
    // other splits have finite pairs.
    const mixedFiniteInf = [
      [0.02, 0.02, 0.02, 0.02, 0.01, 0.03, 0.02, 0.04],
      [0.0, 0.01, -0.01, 0.0, 0.0, 0.01, -0.01, 0.0],
    ];
    const rMixed = computePbo({ partitions: 4, returns: mixedFiniteInf });
    expect(rMixed.degradation.finitePairs).toBeGreaterThan(0);
    expect(rMixed.degradation.finitePairs).toBeLessThan(rMixed.nCombinations);
    expect(rMixed.degradation.meanIs).not.toBeNull();
    expect(rMixed.degradation.meanOos).not.toBeNull();
  });

  it("runs S=16 with 40 trials x 256 periods comfortably within latency budget", () => {
    const randn = normalGenerator(99);
    const matrix = Array.from({ length: 40 }, () =>
      Array.from({ length: 256 }, () => randn() * 0.01)
    );
    const start = performance.now();
    const result = computePbo({ returns: matrix });
    const elapsedMs = performance.now() - start;
    expect(result.nCombinations).toBe(12_870);
    expect(result.nTrials).toBe(40);
    expect(result.pbo).toBeGreaterThanOrEqual(0);
    expect(result.pbo).toBeLessThanOrEqual(1);
    expect(elapsedMs).toBeLessThan(5000);
  });
});

describe("computePbo, assessPbo & Zod contracts — validation and error handling", () => {
  it("parses boundary-validated PboInputSchema directly into computePbo and assessPbo under exactOptionalPropertyTypes", () => {
    const parsed = PboInputSchema.parse({
      partitions: 4,
      returns: SMALL_MATRIX.map((row) => [...row]),
    });
    const computed = computePbo(parsed);
    const assessed = assessPbo(parsed);
    expect(PboResultSchema.parse(computed)).toEqual(computed);
    expect(PboAssessmentSchema.parse(assessed)).toEqual(assessed);
    expect(assessed.result).toEqual(computed);

    // Reject odd or out-of-range partitions, too few trials, and non-finite numbers at schema boundary.
    expect(() =>
      PboInputSchema.parse({ partitions: 3, returns: SMALL_MATRIX })
    ).toThrow();
    expect(() =>
      PboInputSchema.parse({ partitions: 18, returns: SMALL_MATRIX })
    ).toThrow();
    expect(() =>
      PboInputSchema.parse({ returns: [SMALL_MATRIX[0]] })
    ).toThrow();
    expect(() =>
      OptimizationPboSchema.parse({
        metric: "sharpe",
        nCombinations: 6,
        nPartitions: 3,
        nPeriodsUsed: 8,
        nTrials: 3,
        pbo: 0.2,
      })
    ).toThrow();
    expect(() =>
      TrialEquitySeriesSchema.parse({
        equity: [{ equity: 100, t: "2025-01-01" }],
        id: "",
      })
    ).toThrow();
  });

  it("rejects invalid matrices, partition counts, metrics, non-finite/extreme values, and work overflow", () => {
    expect(() => computePbo({ partitions: 7, returns: SMALL_MATRIX })).toThrow(
      PboInputError
    );
    expect(() =>
      computePbo({
        metric: "sortino" as "sharpe",
        partitions: 4,
        returns: SMALL_MATRIX,
      })
    ).toThrow(PboInputError);
    expect(() =>
      computePbo({ partitions: 4, returns: [SMALL_MATRIX[0] as number[]] })
    ).toThrow(PboInputError);
    expect(() =>
      computePbo({
        partitions: 4,
        returns: [
          [0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08],
          [0.01, 0.02, 0.03],
        ],
      })
    ).toThrow(PboInputError);
    expect(() =>
      computePbo({
        partitions: 4,
        returns: [
          [0.01, Number.NaN, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08],
          [0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08],
        ],
      })
    ).toThrow(PboInputError);
    expect(() =>
      computePbo({
        partitions: 4,
        returns: [
          [0.01, Number.POSITIVE_INFINITY, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08],
          [0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08],
        ],
      })
    ).toThrow(PboInputError);
    // Extreme magnitude beyond MAX_PBO_RETURN_MAGNITUDE that would overflow float64 sums.
    expect(() =>
      computePbo({
        partitions: 2,
        returns: [
          [MAX_PBO_RETURN_MAGNITUDE * 10, 0, 0, 0],
          [0, 0, 0, 0],
        ],
      })
    ).toThrow(PboInputError);
    expect(() =>
      computePbo({
        partitions: 8,
        returns: [
          [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
          [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        ],
      })
    ).toThrow(PboInputError);

    // Exceed MAX_PBO_WORK: at S=16 (12,870 combos), 389 trials => 5,006,430 > 5,000,000.
    const tooManyTrials = Math.floor(MAX_PBO_WORK / 12_870) + 1;
    const oversized = Array.from({ length: tooManyTrials }, () =>
      Array.from({ length: 32 }, () => 0.01)
    );
    expect(() => computePbo({ partitions: 16, returns: oversized })).toThrow(
      PboInputError
    );
  });

  it("assessPbo returns structured result or reason without throwing", () => {
    const ok = assessPbo({ partitions: 4, returns: SMALL_MATRIX });
    expect(PboAssessmentSchema.parse(ok)).toEqual(ok);
    expect(ok.reason).toBeNull();
    expect(ok.result?.pbo).toBe(0);

    const bad = assessPbo({
      partitions: 16,
      returns: [
        [0.01, 0.02],
        [0.02, 0.01],
      ],
    });
    expect(PboAssessmentSchema.parse(bad)).toEqual(bad);
    expect(bad.result).toBeNull();
    expect(bad.reason).toContain("partition");
  });
});

describe("alignTrialReturns", () => {
  it("aligns multiple equity curves by UTC epoch ms (matching YYYY-MM-DD and ISO UTC) and feeds computePbo", () => {
    const dates = Array.from(
      { length: 9 },
      (_, i) => `2025-01-${String(i + 1).padStart(2, "0")}`
    );
    const trialA = dates.map((t, i) => ({ equity: 100 * 1.01 ** i, t }));
    // Trial B uses explicit UTC midnight timestamps for equivalent dates plus extra outer dates.
    const trialB = [
      { equity: 99, t: "2024-12-31T00:00:00Z" },
      ...dates.map((t, i) => ({
        equity: 100 * (i % 2 === 0 ? 1.0 : 0.99),
        t: `${t}T00:00:00Z`,
      })),
      { equity: 105, t: "2025-01-20T00:00:00Z" },
    ];
    const parsedA = TrialEquitySeriesSchema.parse({
      equity: trialA,
      id: "trial-a",
    });
    const parsedB = TrialEquitySeriesSchema.parse({
      equity: trialB,
      id: "trial-b",
    });
    const aligned = alignTrialReturns([parsedA, parsedB]);
    expect(aligned.trialIds).toEqual(["trial-a", "trial-b"]);
    expect(aligned.dates).toEqual(dates.slice(1));
    expect(aligned.returns).toHaveLength(2);
    expect(aligned.returns[0]).toHaveLength(8);
    expect(aligned.returns[0]?.[0]).toBeCloseTo(0.01, 12);

    const pbo = computePbo({ partitions: 4, returns: aligned.returns });
    expect(pbo.pbo).toBe(0);
  });

  it("rejects fewer than two trials, empty id, non-monotonic timestamps, non-positive equity, overflow returns, or insufficient overlap", () => {
    expect(() =>
      alignTrialReturns([
        {
          equity: [
            { equity: 100, t: "2025-01-01" },
            { equity: 101, t: "2025-01-02" },
          ],
          id: "only-one",
        },
      ])
    ).toThrow(PboInputError);

    // Empty trial id
    expect(() =>
      alignTrialReturns([
        {
          equity: [
            { equity: 100, t: "2025-01-01" },
            { equity: 101, t: "2025-01-02" },
          ],
          id: "   ",
        },
        {
          equity: [
            { equity: 100, t: "2025-01-01" },
            { equity: 101, t: "2025-01-02" },
          ],
          id: "b",
        },
      ])
    ).toThrow(PboInputError);

    // Non-positive equity
    expect(() =>
      alignTrialReturns([
        {
          equity: [
            { equity: 100, t: "2025-01-01" },
            { equity: 0, t: "2025-01-02" },
          ],
          id: "a",
        },
        {
          equity: [
            { equity: 100, t: "2025-01-01" },
            { equity: 101, t: "2025-01-02" },
          ],
          id: "b",
        },
      ])
    ).toThrow(PboInputError);

    // Invalid timestamp
    expect(() =>
      alignTrialReturns([
        {
          equity: [
            { equity: 100, t: "not-a-date" },
            { equity: 101, t: "2025-01-02" },
          ],
          id: "a",
        },
        {
          equity: [
            { equity: 100, t: "2025-01-01" },
            { equity: 101, t: "2025-01-02" },
          ],
          id: "b",
        },
      ])
    ).toThrow(PboInputError);

    // Non-increasing timestamps
    expect(() =>
      alignTrialReturns([
        {
          equity: [
            { equity: 100, t: "2025-01-02" },
            { equity: 101, t: "2025-01-02" },
          ],
          id: "a",
        },
        {
          equity: [
            { equity: 100, t: "2025-01-01" },
            { equity: 101, t: "2025-01-02" },
          ],
          id: "b",
        },
      ])
    ).toThrow(PboInputError);

    // Extreme equity jump causing Infinity return ratio
    expect(() =>
      alignTrialReturns([
        {
          equity: [
            { equity: 1e-308, t: "2025-01-01" },
            { equity: 1e308, t: "2025-01-02" },
          ],
          id: "a",
        },
        {
          equity: [
            { equity: 100, t: "2025-01-01" },
            { equity: 101, t: "2025-01-02" },
          ],
          id: "b",
        },
      ])
    ).toThrow(PboInputError);

    // Too few common timestamps (< 2 points => < 1 return)
    expect(() =>
      alignTrialReturns([
        {
          equity: [
            { equity: 100, t: "2025-01-01" },
            { equity: 101, t: "2025-01-02" },
          ],
          id: "a",
        },
        {
          equity: [
            { equity: 100, t: "2025-01-02" },
            { equity: 101, t: "2025-01-03" },
          ],
          id: "b",
        },
      ])
    ).toThrow(PboInputError);
  });
});
