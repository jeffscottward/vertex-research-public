import { describe, expect, it } from "vitest";

import {
  benjaminiHochberg,
  type CurrentTrial,
  deflatedSharpe,
  effectiveTrialsFromSeries,
  expectedMaxSharpe,
  MAX_EFFECTIVE_TRIALS_MATRIX,
  multipleTesting,
  pairwiseCorrelation,
  perFamilyEffectiveTrials,
  scaleEffectiveTrials,
  scopeTrialsToFamily,
  symmetricEigenvalues,
  type TrialReturns,
  usableTrial,
} from "./quant-multiple-testing.ts";

const trial = (
  id: string,
  meanReturn: number | null,
  stdReturn: number | null = 0.01,
  returns = 252
): TrialReturns => ({
  firstT: "2023-01-01",
  id,
  lastT: "2024-01-01",
  meanReturn,
  returns,
  stdReturn,
});

const current = (
  meanReturn: number,
  skew = 0,
  excessKurtosis = 0
): CurrentTrial => ({
  excessKurtosis,
  periodsPerYear: 252 / (365 / 365.25),
  returns: trial("self", meanReturn),
  skew,
});

describe("expectedMaxSharpe", () => {
  it("matches the closed form and is zero for a single trial", () => {
    // Reference: sqrt(V) * ((1 - gamma) * Phi^-1(1 - 1/N) + gamma * Phi^-1(1 - 1/(N e))), SciPy norm.ppf.
    expect(expectedMaxSharpe(10, 0.01)).toBeCloseTo(0.157_459_830_134_575, 8);
    expect(expectedMaxSharpe(100, 0.5 / 250)).toBeCloseTo(
      0.113_172_001_865_132_14,
      8
    );
    expect(expectedMaxSharpe(1, 0.5)).toBe(0);
    expect(expectedMaxSharpe(0.5, 0.5)).toBe(0);
    // Linear interpolation on (1, 2) stays continuous and non-negative.
    expect(expectedMaxSharpe(1.5, 0.01)).toBeCloseTo(
      0.5 * expectedMaxSharpe(2, 0.01),
      12
    );
    return expect(expectedMaxSharpe(1.25, 0.01)).toBeGreaterThan(0);
  });
});

describe("effectiveTrialsFromSeries", () => {
  const wave = (phase: number, freq: number, length = 60): number[] =>
    Array.from({ length }, (_, index) =>
      Math.sin(((index + 1) * freq + phase) * 0.37)
    );

  // Build K mutually orthogonal zero-mean streams using the discrete cosine basis (DCT-II).
  const orthogonalBasis = (count: number, length = 64): number[][] =>
    Array.from({ length: count }, (_, row) =>
      Array.from(
        { length },
        (_, col) =>
          0.01 * Math.cos((Math.PI * (row + 1) * (col + 0.5)) / length)
      )
    );

  it("handles pairwiseCorrelation edge cases and non-finite entries", () => {
    const a = wave(0, 1, 25);
    const b = a.map((value) => 2 * value + 0.5);
    expect(pairwiseCorrelation(a, b, 20)).toBeCloseTo(1, 12);
    expect(
      pairwiseCorrelation(
        a,
        a.map((value) => -value),
        20
      )
    ).toBeCloseTo(-1, 12);
    // Skips non-finite entries when enough finite pairs overlap.
    expect(
      pairwiseCorrelation(
        [...a, Number.NaN],
        [...b, Number.POSITIVE_INFINITY],
        20
      )
    ).toBeCloseTo(1, 12);
    // Too few finite overlapping observations returns null.
    expect(
      pairwiseCorrelation(
        [1, 2, Number.NaN, 4, 5],
        [1, 2, 3, Number.POSITIVE_INFINITY, 5],
        4
      )
    ).toBeNull();
    // Zero-variance stream returns null.
    expect(pairwiseCorrelation(a, new Array(25).fill(0.01), 20)).toBeNull();
    return expect(
      pairwiseCorrelation(new Array(25).fill(0.01), a, 20)
    ).toBeNull();
  });

  it("computes symmetricEigenvalues for empty, 1x1, diagonal, and correlated matrices", () => {
    expect(symmetricEigenvalues([])).toEqual([]);
    expect(symmetricEigenvalues([[3.5]])).toEqual([3.5]);
    expect(
      symmetricEigenvalues([
        [1, 0],
        [0, 1],
      ])
    ).toEqual([1, 1]);
    // 2x2 matrix with negative tau branch: a_00 = 3, a_11 = 1, a_01 = 1 -> 2 +/- sqrt(2).
    const eigs = symmetricEigenvalues([
      [3, 1],
      [1, 1],
    ]);
    expect(eigs[0]).toBeCloseTo(2 + Math.SQRT2, 10);
    return expect(eigs[1]).toBeCloseTo(2 - Math.SQRT2, 10);
  });

  it("returns exact boundary counts for N=0, N=1, identical, orthogonal, and opposite streams", () => {
    expect(effectiveTrialsFromSeries([])).toEqual({
      averageCorrelation: 0,
      averagePositiveCorrelation: 0,
      effectiveTrials: 0,
      rawTrials: 0,
      sampled: 0,
    });
    expect(effectiveTrialsFromSeries([], { totalTrials: 12 })).toMatchObject({
      effectiveTrials: 12,
      rawTrials: 12,
      sampled: 0,
    });
    const single = wave(0, 1, 40);
    expect(effectiveTrialsFromSeries([single])).toEqual({
      averageCorrelation: 0,
      averagePositiveCorrelation: 0,
      effectiveTrials: 1,
      rawTrials: 1,
      sampled: 1,
    });
    // Single sampled stream with totalTrials > 1 falls back conservatively to totalTrials.
    expect(
      effectiveTrialsFromSeries([single], { totalTrials: 500 }).effectiveTrials
    ).toBe(500);
    // Identical streams collapse to N_eff = 1.
    const clones = effectiveTrialsFromSeries([single, single, single, single]);
    expect(clones.effectiveTrials).toBeCloseTo(1, 10);
    expect(clones.averageCorrelation).toBeCloseTo(1, 10);
    expect(clones.averagePositiveCorrelation).toBeCloseTo(1, 10);
    // Orthogonal streams stay at N_eff = M.
    const orth = orthogonalBasis(6);
    const orthResult = effectiveTrialsFromSeries(orth);
    expect(orthResult.effectiveTrials).toBeCloseTo(6, 10);
    expect(orthResult.averageCorrelation).toBeCloseTo(0, 10);
    // Exact opposite pair (+r, -r) stays at N_eff = 2 (no false discount for negative correlation).
    const opposite = effectiveTrialsFromSeries([
      single,
      single.map((value) => -value),
    ]);
    expect(opposite.averageCorrelation).toBeCloseTo(-1, 10);
    expect(opposite.averagePositiveCorrelation).toBe(0);
    return expect(opposite.effectiveTrials).toBeCloseTo(2, 10);
  });

  it("preserves exact cluster counts under unequal cluster sizes (strict monotonicity)", () => {
    const basis = orthogonalBasis(5);
    const [b0, b1, b2, b3, b4] = basis as [
      number[],
      number[],
      number[],
      number[],
      number[],
    ];
    // 10 clones of b0 plus 4 orthogonal streams -> exact K = 5 independent trials.
    const imbalanced = [
      ...Array.from({ length: 10 }, () => b0),
      b1,
      b2,
      b3,
      b4,
    ];
    const result = effectiveTrialsFromSeries(imbalanced);
    expect(result.effectiveTrials).toBeCloseTo(5, 9);
    // Adding more clones of b0 never reduces N_eff.
    const moreClones = [...imbalanced, b0, b0, b0, b0, b0];
    return expect(
      effectiveTrialsFromSeries(moreClones).effectiveTrials
    ).toBeCloseTo(5, 9);
  });

  it("scales subsamples linearly and handles edge cases in scaleEffectiveTrials", () => {
    expect(scaleEffectiveTrials(5, 10, 0)).toBe(0);
    expect(scaleEffectiveTrials(5, 1, 200)).toBe(200);
    expect(scaleEffectiveTrials(5, Number.NaN, 200)).toBe(200);
    expect(scaleEffectiveTrials(Number.NaN, 10, 200)).toBe(200);
    expect(scaleEffectiveTrials(4, 10, 8)).toBe(4);
    expect(scaleEffectiveTrials(1, 20, 2000)).toBe(1);
    expect(scaleEffectiveTrials(20, 20, 2000)).toBe(2000);
    // Equicorrelated rho = 0.75: N_eff(20) = 1 + 19*0.25 = 5.75 -> N_eff(2000) = 1 + 1999*0.25 = 500.75.
    expect(scaleEffectiveTrials(5.75, 20, 2000)).toBeCloseTo(500.75, 10);
    // Integration via totalTrials option and matrix limit guard.
    const [o0, o1] = orthogonalBasis(2) as [number[], number[]];
    const scaled = effectiveTrialsFromSeries([o0, o0, o1, o1], {
      totalTrials: 100,
    });
    expect(scaled.rawTrials).toBe(100);
    expect(scaled.sampled).toBe(4);
    // sampleEffective = 2, m = 4 -> r = 1/3 -> 1 + 99/3 = 34.
    expect(scaled.effectiveTrials).toBeCloseTo(34, 9);
    // Explicit minOverlap clamping (>= 3) and NaN fallback to default (20).
    const short = [0.01, -0.02, 0.03, -0.01, 0.02];
    expect(
      effectiveTrialsFromSeries([short, short], { minOverlap: 5 })
        .effectiveTrials
    ).toBeCloseTo(1, 10);
    expect(
      effectiveTrialsFromSeries([short.slice(0, 2), short.slice(0, 2)], {
        minOverlap: 1,
      }).effectiveTrials
    ).toBeCloseTo(2, 10);
    expect(
      effectiveTrialsFromSeries([short, short], { minOverlap: Number.NaN })
        .effectiveTrials
    ).toBeCloseTo(2, 10);
    // Uncorrelated fallback for zero-variance peer (null correlation -> rho = 0).
    const withFlat = effectiveTrialsFromSeries([o0, new Array(64).fill(0)]);
    expect(withFlat.effectiveTrials).toBeCloseTo(2, 10);
    return expect(() =>
      effectiveTrialsFromSeries(
        Array.from({ length: MAX_EFFECTIVE_TRIALS_MATRIX + 1 }, () => [0])
      )
    ).toThrow(RangeError);
  });
});

describe("deflatedSharpe", () => {
  it("matches Bailey and Lopez de Prado's published example", () => {
    // Annual SR 2.5, 5 years daily, 100 trials, V[SR] = 0.5 (annual), skew -3, kurtosis 10 -> DSR ~ 0.9004.
    const result = deflatedSharpe({
      kurtosis: 10,
      observations: 1250,
      sharpe: 2.5 / Math.sqrt(250),
      sharpeVariance: 0.5 / 250,
      skew: -3,
      trials: 100,
    })!;
    return expect(result.probability).toBeCloseTo(0.9004, 4);
  });

  it("matches the optimizer's hand-computed case", () => {
    const result = deflatedSharpe({
      kurtosis: 3,
      observations: 100,
      sharpe: 0.3,
      sharpeVariance: 0.01,
      skew: 0,
      trials: 10,
    })!;
    expect(result.expectedMaxSharpe).toBeCloseTo(0.157_459_8, 7);
    expect(result.z).toBeCloseTo(1.387_384_1, 6);
    return expect(result.probability).toBeCloseTo(0.917_338, 6);
  });

  it("is undefined for one observation or a non-positive deflation term", () => {
    const base = {
      kurtosis: 3,
      observations: 100,
      sharpe: 0.3,
      sharpeVariance: 0.01,
      skew: 0,
      trials: 10,
    };
    expect(deflatedSharpe({ ...base, observations: 1 })).toBeNull();
    return expect(deflatedSharpe({ ...base, skew: 10 })).toBeNull();
  });
});

describe("benjaminiHochberg", () => {
  it("matches statsmodels fdr_bh in input order", () => {
    // Reference: statsmodels 0.15.0 multipletests(p, method="fdr_bh").
    const q = benjaminiHochberg([0.01, 0.04, 0.03, 0.005, 0.2, 0.5]);
    const expected = [0.03, 0.06, 0.06, 0.03, 0.24, 0.5];
    for (const [index, value] of expected.entries())
      expect(q[index]).toBeCloseTo(value, 12);
    return expect(benjaminiHochberg([])).toEqual([]);
  });
});

describe("usableTrial", () => {
  it("annualizes by observed frequency and tests the mean", () => {
    const result = usableTrial(trial("a", 0.001))!;
    // 252 returns over 365 days -> 252.69 periods per year.
    expect(result.annualSharpe).toBeCloseTo(
      0.1 * Math.sqrt(252 / (365 / 365.25)),
      10
    );
    return expect(result.pValue).toBeLessThan(0.1);
  });

  it("rejects trials without enough returns, spread or elapsed time", () => {
    expect(usableTrial(trial("a", 0.001, 0.01, 2))).toBeNull();
    expect(usableTrial(trial("a", null))).toBeNull();
    expect(usableTrial(trial("a", 0.001, null))).toBeNull();
    expect(usableTrial(trial("a", 0.001, 0))).toBeNull();
    expect(usableTrial(trial("a", 0.001, 1e-17))).toBeNull();
    expect(usableTrial({ ...trial("a", 0.001), firstT: null })).toBeNull();
    expect(usableTrial({ ...trial("a", 0.001), lastT: null })).toBeNull();
    return expect(
      usableTrial({ ...trial("a", 0.001), lastT: "2023-01-01T00:00:00Z" })
    ).toBeNull();
  });
});

describe("multipleTesting", () => {
  it("deflates against every trial in the ledger and ranks the backtest with BH", () => {
    const result = multipleTesting(
      {
        key: "strategy-1",
        others: [trial("b", 0.0002), trial("c", -0.0004), trial("d", null)],
        scope: "strategy",
        total: 4,
      },
      current(0.002)
    );
    expect(result.ledger).toEqual({
      key: "strategy-1",
      sampled: 4,
      scope: "strategy",
      trials: 4,
      usableTrials: 3,
    });
    expect(result.deflatedSharpe?.trials).toBe(4);
    expect(result.deflatedSharpe?.effectiveTrials).toBeUndefined();
    expect(result.deflatedSharpe?.expectedMaxSharpe).toBeGreaterThan(0);
    expect(result.deflatedSharpeReason).toBeNull();
    expect(result.benjaminiHochberg).toMatchObject({
      alpha: 0.05,
      discoveries: 1,
      tested: 3,
    });
    return expect(result.benjaminiHochberg?.qValue).toBeLessThan(0.05);
  });

  it("counts results outside the sample as BH tests with p = 1", () => {
    const result = multipleTesting(
      {
        key: "strategy-1",
        others: [trial("b", 0.0002)],
        scope: "strategy",
        total: 10,
      },
      current(0.002)
    );
    expect(result.ledger.sampled).toBe(2);
    expect(result.benjaminiHochberg?.tested).toBe(10);
    return expect(result.deflatedSharpe?.trials).toBe(10);
  });

  it("uses no deflation for a single trial (DSR equals PSR against zero)", () => {
    const result = multipleTesting(
      { key: "task-1", others: [], scope: "task", total: 1 },
      current(0.001)
    );
    expect(result.deflatedSharpe?.expectedMaxSharpe).toBe(0);
    return expect(result.deflatedSharpe?.sharpeVariance).toBe(0);
  });

  it("states why when the Sharpe variance or the deflation term is unknown", () => {
    const unknownVariance = multipleTesting(
      { key: "task-1", others: [trial("b", null)], scope: "task", total: 3 },
      current(0.001)
    );
    expect(unknownVariance.deflatedSharpe).toBeNull();
    expect(unknownVariance.deflatedSharpeReason).toContain("variance");
    const undefinedTerm = multipleTesting(
      { key: "task-1", others: [], scope: "task", total: 1 },
      current(0.002, 80, -2)
    );
    expect(undefinedTerm.deflatedSharpe).toBeNull();
    return expect(undefinedTerm.deflatedSharpeReason).toContain("skew");
  });

  it("explains a backtest without usable returns", () => {
    const missing = multipleTesting(
      { key: "task-1", others: [trial("b", 0.001)], scope: "task", total: 2 },
      null
    );
    expect(missing.deflatedSharpe).toBeNull();
    expect(missing.benjaminiHochberg).toBeNull();
    expect(missing.ledger.usableTrials).toBe(1);
    const flat = multipleTesting(
      { key: "task-1", others: [], scope: "task", total: 1 },
      { ...current(0.001), returns: trial("self", 0.001, 0) }
    );
    return expect(flat.benjaminiHochbergReason).toContain(
      "three equity returns"
    );
  });

  it("deflates with effectiveTrials while preserving integer raw trials", () => {
    const others = [trial("b", 0.0002), trial("c", -0.0004)];
    const raw = multipleTesting(
      { key: "series-1", others, scope: "autopilot", total: 2000 },
      current(0.0015)
    );
    const calibrated = multipleTesting(
      {
        effectiveTrials: 5,
        key: "series-1",
        others,
        scope: "autopilot",
        total: 2000,
      },
      current(0.0015)
    );
    expect(calibrated.deflatedSharpe?.trials).toBe(2000);
    expect(calibrated.deflatedSharpe?.effectiveTrials).toBe(5);
    expect(calibrated.deflatedSharpe!.expectedMaxSharpe).toBeLessThan(
      raw.deflatedSharpe!.expectedMaxSharpe
    );
    expect(calibrated.deflatedSharpe!.probability).toBeGreaterThan(
      raw.deflatedSharpe!.probability
    );
    // Out-of-range effectiveTrials is ignored and falls back to raw total.
    const invalid = multipleTesting(
      {
        effectiveTrials: 5000,
        key: "series-1",
        others,
        scope: "autopilot",
        total: 2000,
      },
      current(0.0015)
    );
    expect(invalid.deflatedSharpe?.effectiveTrials).toBeUndefined();
    return expect(invalid.deflatedSharpe?.expectedMaxSharpe).toBe(
      raw.deflatedSharpe?.expectedMaxSharpe
    );
  });

  it("scopes N_eff and Sharpe variance strictly per strategyFamily while keeping untagged trials fail-closed", () => {
    const baseReturns = Array.from({ length: 60 }, (_, i) =>
      i % 2 === 0 ? 0.004 : -0.001
    );
    const peerReturns = Array.from({ length: 60 }, (_, i) =>
      i % 3 === 0 ? 0.003 : -0.0015
    );
    const brokenOther = Array.from({ length: 60 }, (_, i) =>
      i % 2 === 0 ? -0.012 : 0.001
    );

    const entries = [
      {
        annualSharpe: 0.545,
        id: "lib/long-calendar-spread-c",
        returns: baseReturns,
        strategyFamily: "swing-options-short-medium",
      },
      {
        annualSharpe: 0.337,
        id: "lib/long-calendar-spread-b",
        returns: peerReturns,
        strategyFamily: "swing-options-short-medium",
      },
      {
        annualSharpe: 0.42,
        id: "untagged-legacy-peer",
        returns: baseReturns.map((v, i) => v + (i % 5 === 0 ? 0.001 : 0)),
      },
      {
        annualSharpe: -3.14,
        id: "broken-0dte-form",
        returns: brokenOther,
        strategyFamily: "daily-0dte-options",
      },
      {
        annualSharpe: -2.23,
        id: "broken-intraday-form",
        returns: brokenOther,
        strategyFamily: "intraday-non-0dte",
      },
    ];

    const entriesWithLegacy = [
      ...entries,
      {
        annualSharpe: 0.48,
        id: "legacy-swing-options-alias",
        returns: peerReturns,
        strategyFamily: "swing-options",
      },
    ];
    const scoped = scopeTrialsToFamily(entriesWithLegacy, "swing-options");
    expect(scoped.excluded).toBe(2);
    expect(scoped.matched.map((e) => e.id)).toEqual([
      "lib/long-calendar-spread-c",
      "lib/long-calendar-spread-b",
      "untagged-legacy-peer",
      "legacy-swing-options-alias",
    ]);
    const aliasEff = perFamilyEffectiveTrials(
      entriesWithLegacy,
      "swing-options",
      { minOverlap: 10 }
    );
    expect(aliasEff.family).toBe("swing-options-short-medium");
    expect(aliasEff.rawTrials).toBe(4);

    const familyEff = perFamilyEffectiveTrials(
      entries,
      "swing-options-short-medium",
      { minOverlap: 10 }
    );
    expect(familyEff.family).toBe("swing-options-short-medium");
    expect(familyEff.rawTrials).toBe(3);
    expect(familyEff.excludedTrials).toBe(2);
    expect(familyEff.effectiveTrials).toBeGreaterThanOrEqual(1);
    expect(familyEff.effectiveTrials).toBeLessThanOrEqual(3);
    expect(Math.sqrt(familyEff.sharpeVariance)).toBeLessThan(0.15);

    // Single-entry family (all tagged) computes zero Sharpe variance cleanly
    const singleEff = perFamilyEffectiveTrials(
      entries.filter((e) => e.strategyFamily !== undefined),
      "daily-0dte-options",
      { totalFamilyTrials: 2 }
    );
    expect(singleEff.sharpeVariance).toBe(0);
    expect(singleEff.excludedTrials).toBe(3);

    // Empty family computes zero variance and zero trials cleanly
    const emptyEff = perFamilyEffectiveTrials(
      entries.filter((e) => e.strategyFamily !== undefined),
      "leaps-options"
    );
    expect(emptyEff.rawTrials).toBe(0);
    expect(emptyEff.sharpeVariance).toBe(0);

    // multipleTesting excludes unrelated broken families and discards stale pooled effectiveTrials
    const others: TrialReturns[] = [
      {
        ...trial("same-family", 0.001, 0.01),
        strategyFamily: "swing-options-short-medium",
      },
      {
        ...trial("untagged-legacy", 0.0009, 0.01),
      },
      {
        ...trial("broken-other-family-1", -0.018, 0.01),
        strategyFamily: "daily-0dte-options",
      },
      {
        ...trial("broken-other-family-2", -0.015, 0.01),
        strategyFamily: "intraday-non-0dte",
      },
    ];
    const pooled = multipleTesting(
      {
        effectiveTrials: 4,
        key: "global",
        others,
        scope: "strategy",
        total: 5,
      },
      current(0.0014)
    );
    const familyScoped = multipleTesting(
      {
        effectiveTrials: 4,
        key: "global",
        others,
        scope: "strategy",
        strategyFamily: "swing-options-short-medium",
        total: 5,
      },
      current(0.0014)
    );
    expect(familyScoped.ledger.strategyFamily).toBe(
      "swing-options-short-medium"
    );
    expect(familyScoped.ledger.excludedOtherFamilyTrials).toBe(2);
    expect(familyScoped.ledger.trials).toBe(3);
    expect(familyScoped.deflatedSharpe?.effectiveTrials).toBeUndefined();
    expect(familyScoped.deflatedSharpe!.probability).toBeGreaterThan(
      pooled.deflatedSharpe!.probability
    );
  });
});
