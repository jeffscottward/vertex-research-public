import { describe, expect, it } from "vitest";

import {
  CALCULATORS,
  type Calculator,
  defaultValues,
  readNumber,
  readPercentPointsSeries,
  readSeries,
  runCalculator,
} from "./calculators.ts";
import { LSE_TOOLS } from "./inventory.ts";
import { QUANT_ROADMAP_COVERAGE } from "./roadmap-inventory.ts";
import { gaussian, seededRandom } from "./stats.ts";

const bySection = (section: Calculator["section"]) => {
  const calculator = CALCULATORS.find((c) => c.section === section);
  if (calculator === undefined) throw new Error(section);
  return calculator;
};

describe("quant lab calculators", () => {
  it("computes every calculator from its defaults", () => {
    for (const calculator of CALCULATORS) {
      const outcome = runCalculator(calculator, defaultValues(calculator));
      expect(outcome, calculator.section).toMatchObject({ ok: true });
      if (outcome.ok) {
        expect(outcome.rows.length).toBeGreaterThan(0);
        for (const row of outcome.rows)
          expect(row.value).not.toMatch(/NaN|undefined/);
      }
    }
    const optionsCalc = bySection("options");
    const deepOtm = runCalculator(optionsCalc, {
      ...defaultValues(optionsCalc),
      days: "1",
      spot: "100",
      strike: "500",
      vol: "0.05",
    });
    expect(deepOtm).toMatchObject({ ok: true });
    if (deepOtm.ok) {
      const lambdaRow = deepOtm.rows.find((row) =>
        row.label.includes("Lambda")
      );
      expect(lambdaRow?.value).toContain("no price");
    }
    const deepOtmPut = runCalculator(optionsCalc, {
      ...defaultValues(optionsCalc),
      days: "1",
      spot: "500",
      strike: "100",
      vol: "0.05",
    });
    expect(deepOtmPut).toMatchObject({ ok: true });
    if (deepOtmPut.ok) {
      const lambdaRow = deepOtmPut.rows.find((row) =>
        row.label.includes("Lambda")
      );
      expect(lambdaRow?.value).toContain("no price");
    }
  });
  it("has a unique section per calculator and a home for every LSE tool section", () => {
    const sections = CALCULATORS.map((c) => c.section);
    expect(new Set(sections).size).toBe(sections.length);
    for (const tool of LSE_TOOLS) {
      if (tool.home.kind === "quant-lab")
        expect([...sections, "yield-curve"]).toContain(tool.home.section);
    }
    expect(new Set(LSE_TOOLS.map((t) => t.lsePath)).size).toBe(
      LSE_TOOLS.length
    );
  });

  it("turns bad field text and range errors into messages", () => {
    const vaR = bySection("value-at-risk");
    expect(
      runCalculator(vaR, { ...defaultValues(vaR), confidence: "x" })
    ).toEqual({
      message: "Confidence must be a number.",
      ok: false,
    });
    expect(
      runCalculator(vaR, { ...defaultValues(vaR), returns: "1 two" })
    ).toEqual({
      message: "Daily returns must be a list of numbers.",
      ok: false,
    });
    expect(
      runCalculator(vaR, { ...defaultValues(vaR), confidence: "0.2" })
    ).toMatchObject({
      ok: false,
    });
    const walk = bySection("walk-forward");
    expect(
      runCalculator(walk, { ...defaultValues(walk), train: "2000" })
    ).toEqual({
      message: "Train plus test size is longer than the data.",
      ok: false,
    });
  });

  it("rethrows unexpected errors", () => {
    const broken: Calculator = {
      ...bySection("drawdown"),
      compute: () => {
        throw new TypeError("boom");
      },
    };
    expect(() => runCalculator(broken, {})).toThrow("boom");
  });

  it("reads missing fields as invalid and keeps percentage points intact for histMoves", () => {
    expect(() => readNumber({}, "x", "X")).toThrow("X must be a number.");
    expect(() => readNumber({ x: " " }, "x", "X")).toThrow(
      "X must be a number."
    );
    expect(() => readSeries({}, "x", "X")).toThrow(
      "X must be a list of numbers."
    );
    const earn = bySection("earnings-iv-crush");
    const plain = runCalculator(earn, {
      ...defaultValues(earn),
      histMoves: "4.2 6.8 5.4",
    });
    const withPct = runCalculator(earn, {
      ...defaultValues(earn),
      histMoves: "4.2% 6.8% 5.4%",
    });
    expect(withPct).toEqual(plain);
    expect(
      runCalculator(earn, { ...defaultValues(earn), histMoves: "bad" })
    ).toMatchObject({ ok: false });
    expect(() => readPercentPointsSeries({}, "histMoves", "Moves")).toThrow(
      "Moves must be a list of numbers."
    );
  });

  it("shows alternate wording for unrecovered drawdowns, stationarity and parity", () => {
    const rows = (
      section: Calculator["section"],
      patch: Record<string, string>
    ) => {
      const calculator = bySection(section);
      const outcome = runCalculator(calculator, {
        ...defaultValues(calculator),
        ...patch,
      });
      return outcome.ok
        ? outcome.rows.map((r) => r.value).join(" | ")
        : outcome.message;
    };
    const alternating = Array.from({ length: 20 }, (_, i) =>
      i % 2 === 0 ? "0.01" : "-0.01"
    ).join(" ");
    expect(rows("garch", { returns: alternating })).toContain("grid edge");
    const draw = gaussian(seededRandom(21));
    const clustered: string[] = [];
    let variance = 1e-4;
    let previous = 0;
    for (let i = 0; i < 600; i += 1) {
      variance = 1e-5 + 0.15 * previous ** 2 + 0.75 * variance;
      previous = Math.sqrt(variance) * draw();
      clustered.push(previous.toFixed(6));
    }
    expect(rows("garch", { returns: clustered.join(" ") })).not.toContain(
      "grid edge"
    );
    expect(rows("drawdown", { returns: "0.1 -0.2 0.01" })).toContain(
      "Not recovered"
    );
    expect(rows("drawdown", { returns: "0.1 -0.2 0.5" })).not.toContain(
      "Not recovered"
    );
    expect(
      rows("stationarity", {
        series:
          "0.01 -0.02 0.015 -0.01 0.02 -0.015 0.01 -0.02 0.012 -0.011 0.009 -0.013",
      })
    ).toContain("Stationary (unit root rejected)");
    expect(rows("stationarity", {})).toContain("Not shown stationary");
    expect(rows("heston", {})).toContain("Met: variance stays above 0");
    const wild = rows("heston", { days: "7", strikes: "100 1000", xi: "1" });
    expect(wild).toContain("Not met");
    expect(wild).toContain("K1000 no IV");
    expect(rows("heston", { days: "30 30" })).toBe("Expiries must differ.");
    expect(rows("heston", { strikes: "100 100" })).toBe("Strikes must differ.");
    expect(rows("parity", {})).toContain("Conversion");
    expect(rows("parity", { call: "2.5" })).toContain("Reversal");
    expect(
      rows("parity", {
        call: "2.70",
        put: "2.70",
        rate: "0",
        spot: "100",
        strike: "100",
      })
    ).toContain("None inside tolerance");

    // Quant Roadmap alternate wording and validation branches
    expect(
      rows("hypothesis-test", {
        returns: "0.01 -0.01 0.02 -0.02 0.03 -0.03",
      })
    ).toContain("Zero edge: cannot estimate");
    expect(
      rows("hypothesis-test", {
        returns:
          "0.01 0.012 0.008 0.015 0.009 0.011 0.013 0.007 0.014 0.010 0.011",
      })
    ).toContain("Clears t ≥ 3 threshold");
    expect(
      rows("autocorrelation", {
        maxLag: "3",
        series: "1 2 3 4 5 6 7 8 9 10 11 12",
      })
    ).toContain("Not mean-reverting");
    expect(
      rows("autocorrelation", {
        maxLag: "3",
        series: "2.0 1.4 0.9 0.5 0.1 -0.3 -0.8 -0.5 -0.2 0.2 0.6 0.3",
      })
    ).toContain("periods");
    expect(rows("roadmap-report", { simulations: "999999" })).toContain(
      "simulations"
    );
    expect(rows("roadmap-report", { maxWeight: "0.2" })).toContain(
      "at least 1.0"
    );
    expect(
      rows("pmcc-diagonal", {
        contracts: "3",
        earnings: "1",
        longDays: "200",
        longIv: "0.35",
        nlv: "100000",
        shortIv: "0.25",
        shortStrike: "95",
      })
    ).toContain("At risk");
    expect(
      rows("pmcc-diagonal", {
        contracts: "1",
        longDays: "200",
        nlv: "500000",
      })
    ).toContain("Short <=2%");
    expect(rows("delta-neutral-hedge", { betaDelta: "0" })).toContain(
      "Balanced"
    );
    expect(
      rows("delta-neutral-hedge", { betaDelta: "-100", gamma: "-2" })
    ).toContain("SPY Call Debit Spread");
    expect(
      rows("delta-neutral-hedge", { betaDelta: "1500", nlv: "50000" })
    ).toContain("Capped from");
    expect(rows("tail-hedge-compare", { budgetPct: "0.05" })).toContain(
      "capped at 2%"
    );
    expect(rows("option-scaling-plan", { budgetPct: "0.05" })).toContain(
      "capped at 2%"
    );
  });

  it("maps every Quant Roadmap chapter to a registered Quant Lab section", () => {
    const sections = new Set([
      ...CALCULATORS.map((c) => c.section),
      "yield-curve",
    ]);
    expect(QUANT_ROADMAP_COVERAGE.length).toBe(26);
    for (const item of QUANT_ROADMAP_COVERAGE) {
      expect(sections.has(item.section)).toBe(true);
    }
  });
});
