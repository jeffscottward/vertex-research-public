import { describe, expect, it } from "vitest";
import {
  AUTOPILOT_GATE,
  type AutopilotLedger,
  evaluateGate,
  evaluateInSample,
  inSampleReturns,
  neighbourCheck,
  outOfSampleSharpe,
  splitIndex,
} from "./autopilot-gate.ts";
import { genomeDefinition } from "./autopilot-genome.ts";
import {
  type BarColumns,
  InstantBacktestInputError,
} from "./instant-backtest-engine.ts";
import type { StrategyDefinition } from "./strategy-dsl.ts";

const DAY_MS = 86_400_000;

// A rising series with a 40-bar cycle: buying above a short average and leaving below it earns
// money in every part of the series.
const trending = (size: number): BarColumns => {
  const c = Float64Array.from(
    { length: size },
    (_, index) => 100 * Math.exp(0.0008 * index) + 4 * Math.sin(index / 6.4)
  );
  const o = Float64Array.from(c, (close, index) =>
    index === 0 ? close : (c[index - 1] as number)
  );
  return {
    c,
    h: Float64Array.from(
      c,
      (close, index) => Math.max(close, o[index] as number) + 0.3
    ),
    l: Float64Array.from(
      c,
      (close, index) => Math.min(close, o[index] as number) - 0.3
    ),
    o,
    t: Float64Array.from(
      { length: size },
      (_, index) => Date.UTC(2015, 0, 1) + index * DAY_MS
    ),
  };
};

const momentum: StrategyDefinition = genomeDefinition(
  {
    entry: [{ block: "trendEma", params: [20] }],
    exit: [{ block: "exitBelowSma", params: [5] }],
    stop: null,
    target: null,
  },
  "AP momentum"
);

const never: StrategyDefinition = {
  ...momentum,
  entry: {
    all: [
      {
        left: { field: "close", type: "price" },
        op: ">",
        right: { type: "const", value: 1e9 },
      },
    ],
  },
};

const ledger = (total: number, spread = 0.0002): AutopilotLedger => ({
  key: "TEST/1d",
  others: Array.from({ length: Math.min(total - 1, 40) }, (_, index) => ({
    firstT: "2015-01-01T00:00:00.000Z",
    id: `t${index}`,
    lastT: "2018-06-01T00:00:00.000Z",
    meanReturn: spread * ((index % 7) - 3),
    returns: 600,
    stdReturn: 0.01,
  })),
  total,
});

describe("autopilot gate", () => {
  const bars = trending(1000);

  it("scores only the in-sample bars", () => {
    const result = evaluateInSample(bars, momentum, 2);
    expect(splitIndex(1000)).toBe(600);
    expect(result.summary.returns).toBe(599);
    expect(result.summary.lastT).toBe(
      new Date(bars.t[599] as number).toISOString()
    );
    expect(result.trades).toBeGreaterThan(
      AUTOPILOT_GATE.inSampleTradesForFullFitness
    );
    expect(result.sharpe).toBeGreaterThan(0);
    expect(result.fitness).toBe(result.sharpe);
    const idle = evaluateInSample(bars, never, 2);
    expect(idle.fitness).toBeNull();
    expect(idle.trades).toBe(0);
    expect(idle.sharpe).toBeNull();
  });

  it("scales the fitness down for few trades", () => {
    const rare = genomeDefinition(
      {
        entry: [{ block: "emaCross", params: [20, 200] }],
        exit: [{ block: "exitBelowSma", params: [200] }],
        stop: null,
        target: null,
      },
      "AP rare"
    );
    const result = evaluateInSample(trending(1000), rare, 2);
    expect(result.trades).toBeGreaterThan(0);
    expect(result.trades).toBeLessThan(
      AUTOPILOT_GATE.inSampleTradesForFullFitness
    );
    expect(result.fitness).toBeCloseTo(
      (result.sharpe as number) *
        (result.trades / AUTOPILOT_GATE.inSampleTradesForFullFitness)
    );
  });

  it("passes a robust candidate when it is the only trial", () => {
    const inSample = evaluateInSample(bars, momentum, 2);
    const report = evaluateGate({
      bars,
      costBps: 2,
      definition: momentum,
      inSample,
      ledger: ledger(1),
      seed: "a",
    });
    const failed = report.checks
      .filter((item) => !item.passed)
      .map((item) => item.id);
    expect(failed).toEqual([]);
    expect(report.passed).toBe(true);
    expect(report.folds).toHaveLength(3);
    expect(report.curve.length).toBeLessThanOrEqual(AUTOPILOT_GATE.curvePoints);
    expect(report.splitT).toBe(new Date(bars.t[600] as number).toISOString());
    expect(report.costStress.costBps).toBe(4);
    expect(report.deflatedSharpe?.trials).toBe(1);
    expect(report.version).toBe("autopilot-gate-v1");
  });

  it("rejects the same candidate when it was one of many trials", () => {
    const inSample = evaluateInSample(bars, momentum, 2);
    const report = evaluateGate({
      bars,
      costBps: 2,
      definition: momentum,
      inSample,
      ledger: ledger(1_000_000, 0.004),
      seed: "a",
    });
    const dsr = report.checks.find((item) => item.id === "deflatedSharpe");
    expect(dsr?.passed).toBe(false);
    expect(report.passed).toBe(false);
    expect(report.deflatedSharpe?.trials).toBe(1_000_000);
    expect(report.fdr?.tested).toBe(1_000_000);
  });

  it("calibrates DSR using effectiveTrials without changing raw trial count", () => {
    const inSample = evaluateInSample(bars, momentum, 2);
    const returns = inSampleReturns(bars, momentum, 2);
    expect(returns).toHaveLength(splitIndex(bars.c.length) - 1);
    const rawReport = evaluateGate({
      bars,
      costBps: 2,
      definition: momentum,
      inSample,
      ledger: ledger(1_000_000, 0.004),
      seed: "a",
    });
    const calibratedReport = evaluateGate({
      bars,
      costBps: 2,
      definition: momentum,
      inSample,
      ledger: { ...ledger(1_000_000, 0.004), effectiveTrials: 1.5 },
      seed: "a",
    });
    const dsrCheck = calibratedReport.checks.find(
      (item) => item.id === "deflatedSharpe"
    );
    expect(rawReport.deflatedSharpe?.probability).toBeLessThan(
      AUTOPILOT_GATE.deflatedSharpeMin
    );
    expect(calibratedReport.deflatedSharpe?.trials).toBe(1_000_000);
    expect(calibratedReport.deflatedSharpe?.effectiveTrials).toBe(1.5);
    expect(calibratedReport.deflatedSharpe?.probability).toBeGreaterThan(
      rawReport.deflatedSharpe?.probability ?? 0
    );
    expect(dsrCheck?.detail).toContain(
      "1.5 effective independent trials (from 1000000 raw trials)"
    );
    // When effectiveTrials matches raw total (within 0.05), keep concise raw-trial wording.
    const equalReport = evaluateGate({
      bars,
      costBps: 2,
      definition: momentum,
      inSample,
      ledger: { ...ledger(10, 0.004), effectiveTrials: 10 },
      seed: "a",
    });
    expect(
      equalReport.checks.find((item) => item.id === "deflatedSharpe")?.detail
    ).toContain("deflated for 10 trials on this series");
  });

  it("rejects a candidate without trades and explains every check", () => {
    const inSample = evaluateInSample(bars, never, 0);
    const report = evaluateGate({
      bars,
      costBps: 0,
      definition: never,
      inSample,
      ledger: ledger(5),
      seed: "b",
    });
    expect(report.passed).toBe(false);
    expect(report.monteCarlo).toBeNull();
    expect(report.deflatedSharpe).toBeNull();
    expect(report.fdr).toBeNull();
    expect(report.oos.sharpe).toBeNull();
    expect(report.checks.every((item) => !item.passed)).toBe(true);
    expect(report.checks.find((item) => item.id === "monteCarlo")?.detail).toBe(
      "No out-of-sample trades to resample."
    );
    expect(report.checks.find((item) => item.id === "oosSharpe")?.detail).toBe(
      "Annualized Sharpe ratio on the last 40% of the bars: not computed: the out-of-sample equity did not move, so there is no return variance."
    );
    expect(report.costStress.costBps).toBe(2);
  });

  it("refuses too few bars and non-increasing times", () => {
    expect(() => evaluateInSample(trending(100), momentum, 2)).toThrow(
      InstantBacktestInputError
    );
    const flat = { ...bars, t: new Float64Array(1000) };
    expect(() => evaluateInSample(flat, momentum, 2)).toThrow(
      "Bar times must increase"
    );
    expect(() => outOfSampleSharpe(trending(10), momentum, 2)).toThrow(
      InstantBacktestInputError
    );
  });

  it("measures the out-of-sample Sharpe of a full run", () => {
    expect(outOfSampleSharpe(bars, momentum, 2)).toBeGreaterThan(0.5);
    expect(outOfSampleSharpe(bars, never, 2)).toBeNull();
  });

  it("checks the parameter neighbourhood", () => {
    expect(neighbourCheck(1, [0.9, 0.8, 0.6, 0.2]).passed).toBe(true);
    expect(neighbourCheck(1, [0.9, 0.4, 0.3, null]).passed).toBe(false);
    expect(neighbourCheck(1, [0.9, -0.1]).value).toBe(0.5);
    expect(neighbourCheck(1, []).passed).toBe(false);
    expect(neighbourCheck(null, [1, 2]).value).toBe(0);
    expect(neighbourCheck(-1, [-0.4]).passed).toBe(false);
    // Trend-following marks parameter neighbourhood diagnostic (not required)
    const trendNeighbour = neighbourCheck(1, [], "trend-following");
    expect(trendNeighbour.passed).toBe(true);
    expect(trendNeighbour.threshold).toBe(
      "not required for this strategy family"
    );
    // Macro-regime v2 drops continuous neighbourhood gate (diagnostic only)
    const macroNeighbour = neighbourCheck(
      1,
      [0.9, 0.8, 0.6, 0.2],
      "macro-regime"
    );
    expect(macroNeighbour.passed).toBe(true);
    expect(macroNeighbour.detail).toContain("of 4 neighbours hold up");
    // Swing mean-reversion keeps >= 75% neighbourhood requirement
    expect(
      neighbourCheck(1, [0.9, 0.8, 0.6, 0.2], "swing-mean-reversion").passed
    ).toBe(true);
  });

  it("applies v2 bar-based profiles, Stage-2 Option-Twin, and dispatches option families to evaluateStrategyFamilyGate", () => {
    const inSample = evaluateInSample(bars, momentum, 2);
    const twinModel = {
      commissionPerContract: 0.65,
      exchangeAndOccFeePerContract: 0.0253,
      exitWideningCentsPerLeg: 0,
      multiplier: 100,
      nbboHalfSpreadCentsPerLeg: 2.0,
      roundTripSides: 2 as const,
    };
    const twinTrades = (gross: number) =>
      Array.from({ length: 10 }, () => ({
        contracts: 1,
        grossPnlDollars: gross,
        legs: 2,
        maxRiskDollars: 1000,
        model: twinModel,
      }));

    // Options-native families dispatch cleanly to evaluateStrategyFamilyGate and fail closed without comboStress/layer1Audit
    for (const optionFamily of [
      "swing-options",
      "swing-options-short-medium",
      "daily-0dte-options",
      "rare-event-options",
      "leaps-options",
      "bearish-hedge-sleeve",
      "event-calendar-non-0dte",
    ] as const) {
      const optReport = evaluateGate({
        bars,
        costBps: 2,
        definition: momentum,
        inSample,
        ledger: ledger(1),
        seed: "opt-dispatch",
        strategyFamily: optionFamily,
      });
      expect(optReport.passed).toBe(false);
      expect(optReport.strategyFamilyReport?.executionAuthority).toBe("none");
      expect(optReport.checks).toHaveLength(7);
      expect(optReport.checks.find((c) => c.id === "costs")?.passed).toBe(
        false
      );
    }

    // Options-native family passes when full optionGateInput is supplied (including effectiveTrials)
    const optionPass = evaluateGate({
      bars,
      costBps: 2,
      definition: momentum,
      inSample,
      ledger: { ...ledger(1), effectiveTrials: 1 },
      optionGateInput: {
        comboStress: {
          accountNlvDollars: 100_000,
          defaultModel: twinModel,
          trades: twinTrades(120),
        },
        deflatedSharpeProbability: 0.98,
        fdrQValue: 0.01,
        layer1Audit: { definedRiskOnly: true, optionsOnly: true },
        neighbourPassShare: 0.9,
        oosMaxDrawdown: -0.08,
        oosReturns: Array.from({ length: 25 }, () => 0.01),
        oosSharpe: 1.1,
        profitableFolds: 3,
        regimeSplitValidated: true,
        regimesCovered: 3,
        tradesOos: 25,
        tradesTotal: 70,
        trialsTotal: 3,
        yearsCovered: 6,
      },
      seed: "opt-pass",
      strategyFamily: "swing-options-short-medium",
    });
    expect(optionPass.passed).toBe(true);
    expect(optionPass.strategyFamily).toBe("swing-options-short-medium");
    expect(optionPass.strategyFamilyReport?.status).toBe("pass");

    // Failing neighbourPassShare on swing-options-short-medium surfaces in report.checks
    const optionBadNeighbours = evaluateGate({
      bars,
      costBps: 2,
      definition: momentum,
      inSample,
      ledger: ledger(1),
      optionGateInput: {
        comboStress: {
          accountNlvDollars: 100_000,
          defaultModel: twinModel,
          trades: twinTrades(120),
        },
        deflatedSharpeProbability: 0.98,
        fdrQValue: 0.01,
        layer1Audit: { definedRiskOnly: true, optionsOnly: true },
        neighbourPassShare: 0.2,
        oosMaxDrawdown: -0.08,
        oosReturns: Array.from({ length: 25 }, () => 0.01),
        oosSharpe: 1.1,
        profitableFolds: 3,
        regimeSplitValidated: true,
        regimesCovered: 3,
        tradesOos: 25,
        tradesTotal: 70,
        trialsTotal: 3,
        yearsCovered: 6,
      },
      seed: "opt-bad-nbr",
      strategyFamily: "swing-options-short-medium",
    });
    expect(optionBadNeighbours.passed).toBe(false);
    expect(
      optionBadNeighbours.checks.find((c) => c.id === "deflatedSharpe")?.passed
    ).toBe(false);

    // Options-native family with empty OOS returns yields null blockDrawdown -> null monteCarlo
    const optionEmpty = evaluateGate({
      bars,
      costBps: 2,
      definition: never,
      inSample: evaluateInSample(bars, never, 2),
      ledger: ledger(1),
      optionGateInput: {
        oosReturns: [],
        regimesCovered: 1,
      },
      seed: "opt-empty",
      strategyFamily: "event-calendar-non-0dte",
    });
    expect(optionEmpty.passed).toBe(false);
    expect(optionEmpty.monteCarlo).toBeNull();
    expect(optionEmpty.deflatedSharpe).toBeNull();
    expect(optionEmpty.fdr).toBeNull();

    // Macro-regime v2: exempt-low-frequency enforces hypothesis budget <= 5 and records stage2OptionTwinStatus
    const macro = evaluateGate({
      bars,
      costBps: 2,
      definition: momentum,
      inSample,
      ledger: ledger(3),
      optionTwin: {
        comboStress: { accountNlvDollars: 100_000, trades: twinTrades(100) },
      },
      seed: "macro-ap",
      strategyFamily: "macro-regime",
    });
    expect(macro.strategyFamily).toBe("macro-regime");
    expect(macro.stage2OptionTwinStatus).toBe("passed");
    expect(macro.passed).toBe(true);
    expect(macro.checks.find((c) => c.id === "forwardFolds")?.threshold).toBe(
      ">= 2 of 3"
    );
    expect(
      macro.checks.find((c) => c.id === "deflatedSharpe")?.threshold
    ).toContain("<= 5");
    expect(macro.checks.find((c) => c.id === "fdr")?.passed).toBe(true);

    // Macro-regime fails closed when ledger.total > 5 (prevents 2000-trial DSR bypass) and handles null FDR
    const macroOverBudget = evaluateGate({
      bars,
      costBps: 2,
      definition: momentum,
      inSample,
      ledger: ledger(20),
      seed: "macro-over",
      strategyFamily: "macro-regime",
    });
    expect(macroOverBudget.stage2OptionTwinStatus).toBe("not-evaluated");
    expect(
      macroOverBudget.checks.find((c) => c.id === "deflatedSharpe")?.passed
    ).toBe(false);
    const macroIdle = evaluateGate({
      bars,
      costBps: 2,
      definition: never,
      inSample: evaluateInSample(bars, never, 2),
      ledger: ledger(1),
      seed: "macro-idle",
      strategyFamily: "macro-regime",
    });
    expect(macroIdle.fdr).toBeNull();
    expect(macroIdle.checks.find((c) => c.id === "fdr")?.passed).toBe(true);

    // Trend-following includes PF >= 1.25 and Win/Loss >= 1.5
    const trend = evaluateGate({
      bars,
      costBps: 2,
      definition: momentum,
      inSample,
      ledger: ledger(1),
      optionTwin: {
        comboStress: { accountNlvDollars: 100_000, trades: twinTrades(1) },
      },
      seed: "trend-ap",
      strategyFamily: "trend-following",
    });
    expect(trend.strategyFamily).toBe("trend-following");
    expect(trend.stage2OptionTwinStatus).toBe("failed");
    expect(trend.checks.find((c) => c.id === "costs")?.passed).toBe(false);
    expect(trend.checks.find((c) => c.id === "oosSharpe")?.threshold).toContain(
      "Win/Loss >= 1.5"
    );

    // Swing mean-reversion v2 profile
    const mr = evaluateGate({
      bars,
      costBps: 2,
      definition: momentum,
      inSample,
      ledger: ledger(1),
      optionTwin: {
        comboStress: { accountNlvDollars: 100_000, trades: twinTrades(100) },
        liquidityGateV2Passed: true,
      },
      seed: "mr-ap",
      strategyFamily: "swing-mean-reversion",
    });
    expect(mr.strategyFamily).toBe("swing-mean-reversion");
    expect(mr.stage2OptionTwinStatus).toBe("passed");
    expect(mr.checks.find((c) => c.id === "oosSharpe")?.threshold).toBe(
      ">= 0.6 (DD >= -15%, PF >= 1.25)"
    );

    // Intraday non-0DTE (resolved from legacy alias "intraday-momentum")
    const intraday = evaluateGate({
      bars,
      costBps: 2,
      definition: momentum,
      inSample,
      ledger: ledger(1),
      seed: "intraday-ap",
      strategyFamily: "intraday-momentum",
    });
    expect(intraday.strategyFamily).toBe("intraday-non-0dte");
    expect(intraday.checks.find((c) => c.id === "oosSharpe")?.threshold).toBe(
      ">= 0.75 (DD >= -15%, PF >= 1.2)"
    );
    // finalP5/finalP50 are signed net returns (equity - 1), not equity multipliers (+1.0 offset)
    expect(macro.monteCarlo?.finalP50).toBeLessThan(1);
    expect(macro.monteCarlo?.finalP5).toBeLessThan(
      macro.monteCarlo?.finalP50 ?? 0
    );

    // Zero OOS trades under a bar-based family yields null block-bootstrap summary and fails closed
    const idleTrend = evaluateGate({
      bars,
      costBps: 2,
      definition: never,
      inSample: evaluateInSample(bars, never, 2),
      ledger: ledger(1),
      seed: "idle-trend",
      strategyFamily: "trend-following",
    });
    expect(idleTrend.monteCarlo).toBeNull();
    expect(idleTrend.passed).toBe(false);

    // Strictly monotonic rising bars: 0 drawdown + positive CAGR + 1-2 OOS winning trades (0 loss -> PF = Infinity, block bootstrap <3 -> null)
    const smoothCloses = Float64Array.from(
      { length: 1000 },
      (_, index) => 100 * Math.exp(0.001 * index)
    );
    const smoothOpens = Float64Array.from(smoothCloses, (close, index) =>
      index === 0 ? close : (smoothCloses[index - 1] as number)
    );
    const smoothBars: BarColumns = {
      c: smoothCloses,
      h: Float64Array.from(smoothCloses, (close) => close + 0.1),
      l: Float64Array.from(smoothOpens, (open) => open - 0.1),
      o: smoothOpens,
      t: bars.t,
    };
    const buyHold: StrategyDefinition = genomeDefinition(
      {
        entry: [{ block: "trendEma", params: [20] }],
        exit: [{ block: "exitBelowSma", params: [200] }],
        stop: null,
        target: null,
      },
      "AP smooth"
    );
    const smoothReport = evaluateGate({
      bars: smoothBars,
      costBps: 2,
      definition: buyHold,
      inSample: evaluateInSample(smoothBars, buyHold, 2),
      ledger: ledger(1),
      seed: "smooth-zero-dd",
      strategyFamily: "trend-following",
    });
    expect(
      smoothReport.checks.find((c) => c.id === "oosSharpe")?.detail
    ).toContain("zero-DD positive CAGR");

    // 1-2 OOS winning trades with zero losing trades hits tradeProfitFactor grossLoss===0 && grossProfit>0 and block===null
    const rareBars = trending(1000);
    // Construct a gentle rising series with exactly 2 OOS dips so rareWinner makes 1-2 OOS trades
    const twoDipCloses = Float64Array.from({ length: 1000 }, (_, i) => {
      const base = 100 * Math.exp(0.0012 * i);
      if (i >= 700 && i <= 708) return base * 0.94;
      return base;
    });
    const twoDipBars: BarColumns = {
      ...rareBars,
      c: twoDipCloses,
      h: Float64Array.from(twoDipCloses, (v) => v + 0.2),
      l: Float64Array.from(twoDipCloses, (v) => v - 0.2),
      o: Float64Array.from(twoDipCloses, (v, i) =>
        i === 0 ? v : (twoDipCloses[i - 1] as number)
      ),
    };
    const fewOos = evaluateGate({
      bars: twoDipBars,
      costBps: 2,
      definition: momentum,
      inSample: evaluateInSample(twoDipBars, momentum, 2),
      ledger: ledger(1),
      seed: "few-oos",
      strategyFamily: "trend-following",
    });
    expect(fewOos.monteCarlo).toBeNull();
    expect(fewOos.oos.trades).toBeLessThan(3);
  });
});
