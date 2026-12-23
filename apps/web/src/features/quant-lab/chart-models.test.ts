import { describe, expect, it } from "vitest";

import { CALCULATORS, defaultValues } from "./calculators.ts";
import { buildQuantLabChartModel } from "./chart-models.ts";

describe("buildQuantLabChartModel", () => {
  it("builds a valid chart model for every registered calculator from defaults", () => {
    for (const calc of CALCULATORS) {
      const model = buildQuantLabChartModel(calc.section, defaultValues(calc));
      expect(model, calc.section).not.toBeNull();
    }
  });

  it("handles alternate chart branches and invalid inputs cleanly", () => {
    // Unknown/non-calculator section returns null
    expect(buildQuantLabChartModel("yield-curve", {})).toBeNull();

    // Invalid inputs catch cleanly and return null
    expect(
      buildQuantLabChartModel("value-at-risk", { returns: "not numbers" })
    ).toBeNull();

    // Roadmap report invalid schema returns null
    const roadmap = CALCULATORS.find((c) => c.section === "roadmap-report");
    if (roadmap === undefined) throw new Error("missing roadmap-report");
    expect(
      buildQuantLabChartModel("roadmap-report", {
        ...defaultValues(roadmap),
        simulations: "999999",
      })
    ).toBeNull();

    // Walk-forward with zero windows returns null
    const wf = CALCULATORS.find((c) => c.section === "walk-forward");
    if (wf === undefined) throw new Error("missing walk-forward");
    expect(
      buildQuantLabChartModel("walk-forward", {
        ...defaultValues(wf),
        train: "2000",
      })
    ).toBeNull();

    // Heston duplicate strikes/expiries, all-missing IV, and Feller violation branches
    const heston = CALCULATORS.find((c) => c.section === "heston");
    if (heston === undefined) throw new Error("missing heston");
    expect(
      buildQuantLabChartModel("heston", {
        ...defaultValues(heston),
        strikes: "100 100",
      })
    ).toBeNull();
    expect(
      buildQuantLabChartModel("heston", {
        ...defaultValues(heston),
        days: "7",
        strikes: "500 600",
        xi: "1",
      })
    ).toBeNull();
    const hestonNotMet = buildQuantLabChartModel("heston", {
      ...defaultValues(heston),
      days: "30",
      strikes: "90 100 110 1000",
      xi: "1",
    });
    expect(hestonNotMet?.subtitle).toContain("not met");

    // Parity inside tolerance branch
    const parity = CALCULATORS.find((c) => c.section === "parity");
    if (parity === undefined) throw new Error("missing parity");
    const parityNone = buildQuantLabChartModel("parity", {
      ...defaultValues(parity),
      call: "2.70",
      put: "2.70",
      rate: "0",
      spot: "100",
      strike: "100",
    });
    expect(parityNone?.kind).toBe("bars");

    // Forward inside tolerance branch
    const fwd = CALCULATORS.find((c) => c.section === "forward-pricing");
    if (fwd === undefined) throw new Error("missing forward-pricing");
    const fwdFair = buildQuantLabChartModel("forward-pricing", {
      ...defaultValues(fwd),
      carry: "0",
      days: "365",
      observed: "100",
      rate: "0",
      spot: "100",
      tolerance: "0.5",
    });
    expect(fwdFair?.kind).toBe("multi-line");

    // Hypothesis test clearing t >= 3 branch
    const hyp = CALCULATORS.find((c) => c.section === "hypothesis-test");
    if (hyp === undefined) throw new Error("missing hypothesis-test");
    const hypStrong = buildQuantLabChartModel("hypothesis-test", {
      ...defaultValues(hyp),
      returns:
        "0.01 0.012 0.008 0.015 0.009 0.011 0.013 0.007 0.014 0.010 0.011",
    });
    expect(hypStrong?.kind).toBe("distribution");

    // Autocorrelation mean-reverting and momentum bar colors
    const acf = CALCULATORS.find((c) => c.section === "autocorrelation");
    if (acf === undefined) throw new Error("missing autocorrelation");
    expect(
      buildQuantLabChartModel("autocorrelation", {
        ...defaultValues(acf),
        maxLag: "3",
        series: "1 -1 1 -1 1 -1 1 -1 1 -1 1 -1",
      })?.kind
    ).toBe("bars");
    expect(
      buildQuantLabChartModel("autocorrelation", {
        ...defaultValues(acf),
        maxLag: "3",
        series: "1 2 3 4 5 6 7 8 9 10 11 12",
      })?.kind
    ).toBe("bars");

    // Drawdown underwater points must stay <= 0 matching negative Max DD highlight
    const ddCalc = CALCULATORS.find((c) => c.section === "drawdown");
    if (ddCalc === undefined) throw new Error("missing drawdown");
    const ddModel = buildQuantLabChartModel("drawdown", defaultValues(ddCalc));
    expect(ddModel?.kind).toBe("multi-line");
    if (ddModel?.kind === "multi-line") {
      expect(ddModel.series[0]?.points.every((p) => p.y <= 0)).toBe(true);
    }

    // Multi-day horizon VaR builds histogram from horizon sums
    const varCalc = CALCULATORS.find((c) => c.section === "value-at-risk");
    if (varCalc === undefined) throw new Error("missing value-at-risk");
    const var5d = buildQuantLabChartModel("value-at-risk", {
      ...defaultValues(varCalc),
      horizon: "5",
    });
    expect(var5d?.kind).toBe("distribution");
    expect(var5d?.subtitle).toContain("(5d)");

    // Correlation neutral-tone branch (uncorrelated pair)
    const corr = buildQuantLabChartModel("correlation", {
      a: "1 -1 1 -1 1 -1 1 -1",
      b: "1 1 -1 -1 1 1 -1 -1",
      c: "1 1 1 1 -1 -1 -1 -1",
    });
    expect(corr?.kind).toBe("heatmap");

    // Stationarity stationary branch
    const stat = CALCULATORS.find((c) => c.section === "stationarity");
    if (stat === undefined) throw new Error("missing stationarity");
    expect(
      buildQuantLabChartModel("stationarity", {
        series:
          "0.01 -0.02 0.015 -0.01 0.02 -0.015 0.01 -0.02 0.012 -0.011 0.009 -0.013",
      })?.kind
    ).toBe("multi-line");

    // PMCC diagonal upside-risk branch
    const pmcc = CALCULATORS.find((c) => c.section === "pmcc-diagonal");
    if (pmcc === undefined) throw new Error("missing pmcc-diagonal");
    const pmccUnsafe = buildQuantLabChartModel("pmcc-diagonal", {
      ...defaultValues(pmcc),
      shortStrike: "95",
    });
    expect(pmccUnsafe?.kind).toBe("multi-line");
    expect(pmccUnsafe?.subtitle).toContain("Upside risk");
  });
});
