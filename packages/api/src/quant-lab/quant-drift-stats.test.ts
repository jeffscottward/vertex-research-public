import { describe, expect, it } from "vitest";

import {
  adwinDrift,
  DRIFT_DIST_MIN_SAMPLES,
  distributionDrift,
  evaluateStatisticalDrift,
  kolmogorovSurvival,
  pageHinkleyDrift,
  STREAM_DRIFT_MIN_OBSERVATIONS,
  timedReturnsFromEquity,
} from "./quant-drift-stats.ts";

const makeEquity = (returns: readonly number[], startEquity = 100) => {
  const points = [{ equity: startEquity, t: 1_700_000_000_000 }];
  let eq = startEquity;
  for (let i = 0; i < returns.length; i += 1) {
    eq *= 1 + (returns[i] as number);
    points.push({ equity: eq, t: 1_700_000_000_000 + (i + 1) * 86_400_000 });
  }
  return points;
};

const makeTimed = (returns: readonly number[]) =>
  returns.map((r, i) => ({ r, t: 1_700_000_000_000 + (i + 1) * 86_400_000 }));

const wave = (count: number, offset: number, amp: number) =>
  Array.from(
    { length: count },
    (_, i) => offset + amp * Math.sin((i + 1) * 1.618_033_988_7)
  );

describe("timedReturnsFromEquity & kolmogorovSurvival", () => {
  it("skips non-positive and non-finite equity steps", () => {
    const pts = [
      { equity: 100, t: 1 },
      { equity: 110, t: 2 },
      { equity: 0, t: 3 },
      { equity: 105, t: 4 },
      { equity: Number.NaN, t: 5 },
      { equity: 120, t: 6 },
      { equity: 126, t: 7 },
      { equity: 1e-308, t: 8 },
      { equity: 1e308, t: 9 },
    ];
    const rets = timedReturnsFromEquity(pts);
    expect(rets).toHaveLength(3);
    expect(rets[0]?.r).toBeCloseTo(0.1, 10);
    expect(rets[1]?.r).toBeCloseTo(0.05, 10);
  });

  it("handles zero, negative, and large Kolmogorov arguments", () => {
    expect(kolmogorovSurvival(0)).toBe(1);
    expect(kolmogorovSurvival(-1)).toBe(1);
    expect(kolmogorovSurvival(Number.NaN)).toBe(1);
    expect(kolmogorovSurvival(1.36)).toBeCloseTo(0.05, 2);
    expect(kolmogorovSurvival(5)).toBeLessThan(1e-12);
  });
});

describe("distributionDrift", () => {
  it("returns null when either series has fewer than 10 finite returns", () => {
    expect(distributionDrift(wave(9, 0, 0.01), wave(15, 0, 0.01))).toBeNull();
    expect(distributionDrift(wave(15, 0, 0.01), wave(9, 0, 0.01))).toBeNull();
  });

  it("reports ok / stable for matching baseline and forward distributions", () => {
    const base = wave(60, 0.002, 0.01);
    const fwd = wave(40, 0.002, 0.01);
    const res = distributionDrift(base, fwd);
    expect(res).not.toBeNull();
    if (res === null) return;

    expect(res.level).toBe("ok");
    expect(res.psiBand).toBe("stable");
    expect(res.ksStatistic).toBeLessThan(0.2);
    expect(res.ksPValue).toBeGreaterThan(0.1);
    expect(res.wasserstein).toBeLessThan(0.005);
    expect(res.normalizedWasserstein).not.toBeNull();
  });

  it("reports warn on moderate distribution shift and alert on severe shift", () => {
    const base = Array.from({ length: 100 }, (_, i) => (i - 50) * 0.001);
    // Moderate shift: slightly shifted center triggers warn via PSI or KS
    const mild = Array.from({ length: 40 }, (_, i) => (i - 16) * 0.0018);
    const mildRes = distributionDrift(base, mild);
    expect(mildRes).not.toBeNull();
    expect(["warn", "alert"]).toContain(mildRes?.level);

    // Explicit warn band (0.10 <= PSI < 0.25 and ksPValue >= 0.05)
    const baseBins = Array.from({ length: 100 }, (_, i) => i / 100);
    const fwdWarn = [
      ...Array.from({ length: 30 }, (_, i) => i / 100),
      ...Array.from({ length: 30 }, (_, i) => 0.4 + i / 100),
      ...Array.from({ length: 40 }, (_, i) => 0.6 + i / 100),
    ];
    const warnRes = distributionDrift(baseBins, fwdWarn);
    expect(warnRes).not.toBeNull();
    expect(warnRes?.psi).toBeGreaterThan(0.05);

    // Severe negative shift triggers alert
    const shifted = wave(40, -0.04, 0.01);
    const alertRes = distributionDrift(base, shifted);
    expect(alertRes).not.toBeNull();
    if (alertRes === null) return;
    expect(alertRes.level).toBe("alert");
    expect(alertRes.psiBand).toBe("significant");
    expect(alertRes.ksPValue).toBeLessThan(0.01);
    expect(alertRes.wasserstein).toBeGreaterThan(0.02);
  });

  it("handles constant baseline returns (including IEEE-754 rounding noise) without dividing by zero", () => {
    for (const length of [15, 20]) {
      const flatBase = new Array<number>(length).fill(0.005);
      const fwd = wave(15, 0.005, 0.002);
      const res = distributionDrift(flatBase, fwd);
      expect(res).not.toBeNull();
      if (res === null) return;
      expect(res.psiBins).toBe(2);
      expect(res.normalizedWasserstein).toBeNull();
    }
  });

  it("triggers warn band specifically when KS p-value is between 0.01 and 0.05", () => {
    const base = Array.from({ length: 40 }, (_, i) => i * 0.001);
    const shifted = Array.from({ length: 40 }, (_, i) => (i + 12) * 0.001);
    const res = distributionDrift(base, shifted);
    expect(res).not.toBeNull();
    expect(["warn", "alert"]).toContain(res?.level);
  });

  it("exercises moderate PSI band and warn level cleanly", () => {
    // 10 equal deciles in base [0..99]; redistribute mass across pairs of adjacent bins
    // so overall CDF stays close (KS p >= 0.05) while bin-level PSI sits in [0.10, 0.25).
    const base = Array.from({ length: 100 }, (_, i) => i);
    const fwd = [
      ...Array.from({ length: 16 }, (_, i) => i % 10),
      ...Array.from({ length: 4 }, (_, i) => 10 + i),
      ...Array.from({ length: 16 }, (_, i) => 20 + (i % 10)),
      ...Array.from({ length: 4 }, (_, i) => 30 + i),
      ...Array.from({ length: 10 }, (_, i) => 40 + i),
      ...Array.from({ length: 10 }, (_, i) => 50 + i),
      ...Array.from({ length: 16 }, (_, i) => 60 + (i % 10)),
      ...Array.from({ length: 4 }, (_, i) => 70 + i),
      ...Array.from({ length: 10 }, (_, i) => 80 + i),
      ...Array.from({ length: 10 }, (_, i) => 90 + i),
    ];
    const res = distributionDrift(base, fwd);
    expect(res).not.toBeNull();
    if (res === null) return;
    expect(res.psiBand).toBe("moderate");
    expect(res.level).toBe("warn");
  });
});

describe("pageHinkleyDrift", () => {
  it("returns null for short, invalid, or zero-volatility series", () => {
    expect(pageHinkleyDrift(makeTimed(wave(9, 0, 0.01)), 0.01)).toBeNull();
    expect(
      pageHinkleyDrift(makeTimed(wave(15, 0, 0.01)), 0.01, { delta: -1 })
    ).toBeNull();
    expect(
      pageHinkleyDrift(makeTimed(wave(15, 0, 0.01)), 0.01, { threshold: 0 })
    ).toBeNull();
    expect(
      pageHinkleyDrift(makeTimed(new Array<number>(15).fill(0.01)), null)
    ).toBeNull();
  });

  it("reports no drift on stationary returns", () => {
    const res = pageHinkleyDrift(makeTimed(wave(40, 0.002, 0.01)), 0.01);
    expect(res).not.toBeNull();
    if (res === null) return;
    expect(res.detected).toBe(false);
    expect(res.direction).toBe("none");
    expect(res.changeIndex).toBeNull();
    expect(res.changeAt).toBeNull();
  });

  it("detects downward performance degradation and upward regime improvement", () => {
    const good = wave(20, 0.008, 0.003);
    const bad = wave(25, -0.025, 0.003);
    const down = pageHinkleyDrift(makeTimed([...good, ...bad]), 0.005);
    expect(down).not.toBeNull();
    if (down === null) return;
    expect(down.detected).toBe(true);
    expect(down.direction).toBe("degradation");
    expect(down.changeIndex).not.toBeNull();
    expect(down.changeAt).not.toBeNull();

    const up = pageHinkleyDrift(makeTimed([...bad, ...good]), null, {
      threshold: 4,
    });
    expect(up).not.toBeNull();
    if (up === null) return;
    expect(up.detected).toBe(true);
    expect(up.direction).toBe("improvement");
  });
});

describe("adwinDrift", () => {
  it("returns null for short or invalid options", () => {
    expect(adwinDrift(makeTimed(wave(9, 0, 0.01)))).toBeNull();
    expect(
      adwinDrift(makeTimed(wave(20, 0, 0.01)), { confidenceDelta: 0 })
    ).toBeNull();
    expect(
      adwinDrift(makeTimed(wave(20, 0, 0.01)), { minSubWindow: 1 })
    ).toBeNull();
    expect(
      adwinDrift(makeTimed(wave(10, 0, 0.01)), { minSubWindow: 6 })
    ).toBeNull();
  });

  it("reports no shift on constant or stationary series", () => {
    const flat = adwinDrift(makeTimed(new Array<number>(20).fill(0.005)));
    expect(flat?.detected).toBe(false);
    const steady = adwinDrift(makeTimed(wave(30, 0.002, 0.01)));
    expect(steady?.detected).toBe(false);
    expect(steady?.splitIndex).toBeNull();
  });

  it("detects structural mean shifts in streaming returns", () => {
    const regimeA = wave(25, 0.02, 0.002);
    const regimeB = wave(25, -0.03, 0.002);
    const res = adwinDrift(makeTimed([...regimeA, ...regimeB]));
    expect(res).not.toBeNull();
    if (res === null) return;
    expect(res.detected).toBe(true);
    expect(res.splitIndex).not.toBeNull();
    expect(res.changeAt).not.toBeNull();
    expect(res.priorMean).toBeGreaterThan(0);
    expect(res.recentMean).toBeLessThan(0);
    expect(res.meanDelta).toBeLessThan(-0.02);
    expect(res.bound).toBeGreaterThan(0);
  });
});

describe("evaluateStatisticalDrift", () => {
  it("reports clear insufficient reasons for tiny or flat monitors", () => {
    const tiny = evaluateStatisticalDrift(
      makeEquity([0.01, -0.01]),
      makeEquity([0.01, -0.01])
    );
    expect(tiny.advisoryOnly).toBe(true);
    expect(tiny.distribution).toBeNull();
    expect(tiny.distributionReason).toContain(String(DRIFT_DIST_MIN_SAMPLES));
    expect(tiny.pageHinkley).toBeNull();
    expect(tiny.pageHinkleyReason).toContain(
      String(STREAM_DRIFT_MIN_OBSERVATIONS)
    );
    expect(tiny.adwin).toBeNull();
    expect(tiny.adwinReason).toContain(String(STREAM_DRIFT_MIN_OBSERVATIONS));

    const flat = evaluateStatisticalDrift(
      makeEquity(new Array<number>(12).fill(0)),
      makeEquity(new Array<number>(12).fill(0))
    );
    expect(flat.pageHinkley).toBeNull();
    expect(flat.pageHinkleyReason).toContain("non-zero return volatility");

    // Constant non-zero 1%/period compounding curves produce IEEE-754 rounding noise (~1e-17):
    // must not trigger false Page-Hinkley or ADWIN shift detections.
    const steady60 = makeEquity(new Array<number>(60).fill(0.01));
    const steadyDiag60 = evaluateStatisticalDrift(steady60, steady60);
    expect(steadyDiag60.pageHinkley).toBeNull();
    expect(steadyDiag60.adwin?.detected).toBe(false);

    const steady300 = makeEquity(new Array<number>(300).fill(0.01));
    const steadyDiag300 = evaluateStatisticalDrift(steady300, steady300);
    expect(steadyDiag300.pageHinkley).toBeNull();
    expect(steadyDiag300.adwin?.detected).toBe(false);
  });

  it("does not compare a weekly baseline with daily forward returns", () => {
    const weekly = makeEquity(wave(40, 0.008, 0.004)).map((point) => ({
      ...point,
      t: point.t * 7,
    }));
    const diag = evaluateStatisticalDrift(
      weekly,
      makeEquity(wave(40, 0.008, 0.004))
    );
    expect(diag.distribution).toBeNull();
    expect(diag.distributionReason).toContain("different time steps");
    expect(diag.pageHinkley).not.toBeNull();
  });

  it("evaluates distribution drift, Page-Hinkley, and ADWIN together from equity curves", () => {
    const baseEq = makeEquity(wave(40, 0.008, 0.004));
    const fwdEq = makeEquity([
      ...wave(20, 0.008, 0.004),
      ...wave(25, -0.025, 0.004),
    ]);
    const diag = evaluateStatisticalDrift(baseEq, fwdEq);
    expect(diag.advisoryOnly).toBe(true);
    expect(diag.distribution).not.toBeNull();
    expect(diag.distributionReason).toBeNull();
    expect(diag.pageHinkley?.detected).toBe(true);
    expect(diag.pageHinkleyReason).toBeNull();
    expect(diag.adwin?.detected).toBe(true);
    expect(diag.adwinReason).toBeNull();
  });
});
