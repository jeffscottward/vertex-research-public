import { describe, expect, it } from "vitest";
import { ZERO_COST_PROFILE } from "./backtest-costs.ts";
import {
  MONKEY_TEST_DEFAULT_DRAWS,
  MONKEY_TEST_VERSION,
  MonkeyTestResultSchema,
} from "./contracts/monkey-test.ts";
import {
  type BarColumns,
  InstantBacktestInputError,
  runSignalBacktest,
  type SignalRunOptions,
} from "./instant-backtest-engine.ts";
import {
  extractMonkeyMetric,
  runInstantRuleMonkeyTest,
  runMonkeyTest,
  runStrategyMonkeyTest,
  sampleDistinctIndexes,
  sampleStarsAndBars,
} from "./quant-monkey-test.ts";
import {
  StrategyDefinitionSchema,
  type StrategyDefinition,
} from "./strategy-dsl.ts";
import { StrategyUnsupportedError } from "./strategy-dsl-compile.ts";

const DAY_MS = 86_400_000;

/**
 * Deterministic periodic cycle of `upBars` rising steps followed by `downBars` falling steps,
 * with optional constant upward drift per bar.
 */
const cycleBars = (
  size: number,
  options: Readonly<{
    period?: number;
    amplitude?: number;
    drift?: number;
  }> = {}
): BarColumns => {
  const period = options.period ?? 20;
  const amplitude = options.amplitude ?? 12;
  const drift = options.drift ?? 0;
  const t = new Float64Array(size);
  const o = new Float64Array(size);
  const h = new Float64Array(size);
  const l = new Float64Array(size);
  const c = new Float64Array(size);
  for (let index = 0; index < size; index += 1) {
    t[index] = Date.UTC(2020, 0, 2) + index * DAY_MS;
    const phase = (index % period) / period;
    // Piecewise linear sawtooth: rises smoothly on [0, 0.5), falls on [0.5, 1).
    const wave =
      phase < 0.5
        ? (phase * 2 - 0.5) * amplitude
        : (1.5 - phase * 2) * amplitude;
    const close = 100 + index * drift + wave;
    const open = index === 0 ? close : (c[index - 1] as number);
    o[index] = open;
    c[index] = close;
    h[index] = Math.max(open, close) + 0.5;
    l[index] = Math.min(open, close) - 0.5;
  }
  return { c, h, l, o, t };
};

/**
 * Pure monotonic upward drift with small deterministic oscillation (no real entry timing alpha).
 */
const driftBars = (size: number): BarColumns => {
  const t = new Float64Array(size);
  const o = new Float64Array(size);
  const h = new Float64Array(size);
  const l = new Float64Array(size);
  const c = new Float64Array(size);
  for (let index = 0; index < size; index += 1) {
    t[index] = Date.UTC(2020, 0, 2) + index * DAY_MS;
    const close = 100 * Math.exp(index * 0.0012) + Math.sin(index * 1.7) * 0.15;
    const open = index === 0 ? close : (c[index - 1] as number);
    o[index] = open;
    c[index] = close;
    h[index] = Math.max(open, close) + 0.25;
    l[index] = Math.min(open, close) - 0.25;
  }
  return { c, h, l, o, t };
};

const flatBars = (size: number): BarColumns => ({
  c: new Float64Array(size).fill(100),
  h: new Float64Array(size).fill(100),
  l: new Float64Array(size).fill(100),
  o: new Float64Array(size).fill(100),
  t: Float64Array.from(
    { length: size },
    (_, index) => Date.UTC(2020, 0, 2) + index * DAY_MS
  ),
});

const baseDefinition = (): StrategyDefinition =>
  StrategyDefinitionSchema.parse({
    entry: {
      all: [
        {
          left: { length: 5, name: "sma", source: "close", type: "indicator" },
          op: "crossesAbove",
          right: {
            length: 12,
            name: "sma",
            source: "close",
            type: "indicator",
          },
        },
      ],
    },
    exit: {
      any: [
        {
          left: { length: 5, name: "sma", source: "close", type: "indicator" },
          op: "crossesBelow",
          right: {
            length: 12,
            name: "sma",
            source: "close",
            type: "indicator",
          },
        },
      ],
    },
    name: "SMA Cross Test",
    sizing: { mode: "allIn" },
    stopLoss: { kind: "none" },
    takeProfit: { kind: "none" },
    version: 1,
  });

describe("monkey-test sampling primitives", () => {
  it("samples k distinct indexes from [0, n) without replacement", () => {
    let state = 1;
    const random = () => {
      state = (state * 16_807) % 2_147_483_647;
      return state / 2_147_483_647;
    };
    const out = new Int32Array(5);
    sampleDistinctIndexes(10, 5, random, out);
    const unique = new Set(out);
    expect(unique.size).toBe(5);
    for (const value of out) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(10);
    }
  });

  it("samples exact weak compositions summing to slack via stars-and-bars", () => {
    let state = 7;
    const random = () => {
      state = (state * 16_807) % 2_147_483_647;
      return state / 2_147_483_647;
    };
    const gaps = new Int32Array(6);
    const cuts = new Int32Array(5);
    for (let trial = 0; trial < 50; trial += 1) {
      sampleStarsAndBars(23, 5, random, cuts, gaps);
      let total = 0;
      for (const gap of gaps) {
        expect(gap).toBeGreaterThanOrEqual(0);
        total += gap;
      }
      expect(total).toBe(23);
    }
    // Zero slack yields all zero gaps.
    sampleStarsAndBars(0, 5, random, cuts, gaps);
    expect([...gaps]).toEqual([0, 0, 0, 0, 0, 0]);
  });
});

describe("extractMonkeyMetric", () => {
  it("extracts sharpe, totalReturn, profitFactor, expectancy, and calmar", () => {
    const bars = cycleBars(240, { period: 20, amplitude: 10 });
    const signals = new Int8Array(240);
    const exits = new Uint8Array(240);
    for (let i = 0; i < 235; i += 20) {
      signals[i] = 1;
      exits[i + 8] = 1;
    }
    const run = runSignalBacktest(bars, signals, {
      costBps: 5,
      exits,
      stopLossPct: 0,
      takeProfitPct: 0,
    });
    expect(extractMonkeyMetric(run, "sharpe")).toBe(run.stats.sharpe);
    expect(extractMonkeyMetric(run, "totalReturn")).toBe(run.stats.totalReturn);
    expect(extractMonkeyMetric(run, "profitFactor")).toBe(
      run.stats.profitFactor
    );
    const expectancy = extractMonkeyMetric(run, "expectancy");
    expect(expectancy).not.toBeNull();
    expect(expectancy as number).toBeGreaterThan(0);

    // Calmar is null when maxDrawdown is 0 (no losing bar).
    const flatRun = runSignalBacktest(flatBars(30), new Int8Array(30), {
      costBps: 0,
      stopLossPct: 0,
      takeProfitPct: 0,
    });
    expect(extractMonkeyMetric(flatRun, "expectancy")).toBeNull();
    expect(extractMonkeyMetric(flatRun, "calmar")).toBeNull();
    expect(extractMonkeyMetric(flatRun, "sharpe")).toBeNull();
  });

  it("computes finite calmar when cagr is finite and maxDrawdown is strictly negative", () => {
    const bars = cycleBars(300, { period: 20, amplitude: 12, drift: 0.02 });
    const signals = new Int8Array(300);
    const exits = new Uint8Array(300);
    for (let i = 2; i < 290; i += 20) {
      signals[i] = 1;
      exits[i + 12] = 1;
    }
    const run = runSignalBacktest(bars, signals, {
      costBps: 2,
      exits,
      stopLossPct: 0,
      takeProfitPct: 0,
    });
    expect(run.stats.maxDrawdown).toBeLessThan(0);
    expect(run.stats.cagr).not.toBeNull();
    expect(extractMonkeyMetric(run, "calmar")).toBeCloseTo(
      (run.stats.cagr as number) / Math.abs(run.stats.maxDrawdown),
      10
    );
  });
});

describe("runMonkeyTest — statistical power and determinism", () => {
  it("passes a planted-alpha entry rule at >= 95th percentile over 1,000 draws in both modes", () => {
    const size = 400;
    const bars = cycleBars(size, { period: 20, amplitude: 14 });
    const signals = new Int8Array(size);
    const exits = new Uint8Array(size);
    // Enter right at the trough (bar % 20 === 0 -> fills at bar 1), exit at the peak (bar % 20 === 9).
    for (let i = 0; i < size - 1; i += 1) {
      if (i % 20 === 0) signals[i] = 1;
      if (i % 20 === 9) exits[i] = 1;
    }
    const options: SignalRunOptions = {
      costBps: 5,
      exits,
      stopLossPct: 0,
      takeProfitPct: 0,
    };
    const observed = runSignalBacktest(bars, signals, options);

    const sameExits = runMonkeyTest({
      bars,
      mode: "sameExits",
      observed,
      options,
      seed: "planted-alpha-same-exits",
    });
    expect(MonkeyTestResultSchema.parse(sameExits)).toEqual(sameExits);
    expect(sameExits.status).toBe("ready");
    if (sameExits.status !== "ready") throw new Error("expected ready");
    expect(sameExits.version).toBe(MONKEY_TEST_VERSION);
    expect(sameExits.researchOnly).toBe(true);
    expect(sameExits.requestedDraws).toBe(MONKEY_TEST_DEFAULT_DRAWS);
    expect(sameExits.draws).toBe(1000);
    expect(sameExits.cappedByBudget).toBe(false);
    expect(sameExits.passed).toBe(true);
    expect(sameExits.percentile).toBeGreaterThanOrEqual(0.95);
    expect(sameExits.pValue).toBeLessThanOrEqual(0.05);
    expect(sameExits.pValue).toBeGreaterThan(0);
    expect(sameExits.edgeOverMedian).toBeGreaterThan(0);
    expect(sameExits.zScore).not.toBeNull();
    expect(sameExits.zScore as number).toBeGreaterThan(2);
    expect(sameExits.histogram.reduce((sum, bin) => sum + bin.count, 0)).toBe(
      sameExits.validDraws
    );

    // Deterministic repeat with same seed is byte-identical.
    const repeated = runMonkeyTest({
      bars,
      mode: "sameExits",
      observed,
      options,
      seed: "planted-alpha-same-exits",
    });
    expect(repeated).toEqual(sameExits);

    // Matched-hold mode preserves exact trade count on every draw and also passes strongly.
    const matchedHold = runMonkeyTest({
      bars,
      mode: "matchedHold",
      observed,
      options,
      seed: "planted-alpha-matched-hold",
    });
    expect(MonkeyTestResultSchema.parse(matchedHold)).toEqual(matchedHold);
    expect(matchedHold.status).toBe("ready");
    if (matchedHold.status !== "ready") throw new Error("expected ready");
    expect(matchedHold.draws).toBe(1000);
    expect(matchedHold.meanRandomTrades).toBeCloseTo(observed.trades.length, 6);
    expect(matchedHold.passed).toBe(true);
    expect(matchedHold.percentile).toBeGreaterThanOrEqual(0.95);
    expect(matchedHold.pValue).toBeLessThanOrEqual(0.05);
  });

  it("rejects a drift-only periodic strategy that has no entry timing alpha", () => {
    const size = 360;
    const bars = driftBars(size);
    const signals = new Int8Array(size);
    for (let i = 0; i < size - 10; i += 18) signals[i] = 1;
    const options: SignalRunOptions = {
      costBps: 5,
      maxHoldBars: 6,
      stopLossPct: 0,
      takeProfitPct: 0,
    };
    const observed = runSignalBacktest(bars, signals, options);
    // In a rising market the strategy looks profitable on raw return...
    expect(observed.stats.totalReturn).toBeGreaterThan(0.05);
    // ...but random entries with the same 6-bar hold capture the same drift!
    const result = runMonkeyTest({
      bars,
      draws: 1000,
      metric: "totalReturn",
      mode: "matchedHold",
      observed,
      options,
      passPercentile: 0.9,
      seed: "drift-only-check",
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("expected ready");
    expect(result.passed).toBe(false);
    expect(result.percentile).toBeLessThan(0.9);
    expect(result.pValue).toBeGreaterThan(0.1);
  });

  it("ranks an anti-alpha (peak-buying) strategy near the bottom of the null distribution", () => {
    const size = 400;
    const bars = cycleBars(size, { period: 20, amplitude: 14 });
    const signals = new Int8Array(size);
    const exits = new Uint8Array(size);
    // Buy at the peak (bar % 20 === 10), exit at the trough (bar % 20 === 19).
    for (let i = 0; i < size - 1; i += 1) {
      if (i % 20 === 10) signals[i] = 1;
      if (i % 20 === 19) exits[i] = 1;
    }
    const options: SignalRunOptions = {
      costBps: 5,
      exits,
      stopLossPct: 0,
      takeProfitPct: 0,
    };
    const observed = runSignalBacktest(bars, signals, options);
    const result = runMonkeyTest({
      bars,
      draws: 200,
      mode: "sameExits",
      observed,
      options,
      seed: "anti-alpha-test",
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("expected ready");
    expect(result.passed).toBe(false);
    expect(result.percentile).toBeLessThanOrEqual(0.1);
    expect(result.pValue).toBeGreaterThanOrEqual(0.9);
  });

  it("evaluates an out-of-sample slice via startIndex without leaking in-sample bars", () => {
    const size = 500;
    const bars = cycleBars(size, { period: 20, amplitude: 14 });
    const signals = new Int8Array(size);
    const exits = new Uint8Array(size);
    for (let i = 0; i < size - 1; i += 1) {
      if (i % 20 === 0) signals[i] = 1;
      if (i % 20 === 9) exits[i] = 1;
    }
    const options: SignalRunOptions = {
      costBps: 5,
      exits,
      stopLossPct: 0,
      takeProfitPct: 0,
    };
    const observed = runSignalBacktest(bars, signals, options);
    const result = runMonkeyTest({
      bars,
      draws: 100,
      mode: "sameExits",
      observed,
      options,
      seed: "oos-slice-seed",
      startIndex: 250,
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("expected ready");
    expect(result.evalBars).toBe(250);
    expect(result.observedTrades).toBeGreaterThanOrEqual(10);
    expect(result.passed).toBe(true);
  });

  it("caps effective draws transparently when bars * draws exceeds maxSteps", () => {
    const bars = cycleBars(400, { period: 20, amplitude: 14 });
    const signals = new Int8Array(400);
    const exits = new Uint8Array(400);
    for (let i = 0; i < 399; i += 1) {
      if (i % 20 === 0) signals[i] = 1;
      if (i % 20 === 9) exits[i] = 1;
    }
    const options: SignalRunOptions = {
      costBps: 5,
      exits,
      stopLossPct: 0,
      takeProfitPct: 0,
    };
    const observed = runSignalBacktest(bars, signals, options);
    const result = runMonkeyTest({
      bars,
      draws: 1000,
      maxSteps: 10_000, // 10,000 / 400 = 25 draws
      mode: "sameExits",
      observed,
      options,
      seed: "budget-cap-seed",
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("expected ready");
    expect(result.requestedDraws).toBe(1000);
    expect(result.draws).toBe(25);
    expect(result.cappedByBudget).toBe(true);
  });

  it("handles degenerate zero-spread null distribution cleanly (zScore = null, single-bin histogram)", () => {
    const bars = flatBars(260);
    const signals = new Int8Array(260);
    for (let i = 0; i < 250; i += 20) signals[i] = 1;
    const options: SignalRunOptions = {
      costBps: 5,
      maxHoldBars: 5,
      stopLossPct: 0,
      takeProfitPct: 0,
    };
    const observed = runSignalBacktest(bars, signals, options);
    const result = runMonkeyTest({
      bars,
      draws: 30,
      metric: "totalReturn",
      mode: "matchedHold",
      observed,
      options,
      seed: "flat-null-seed",
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("expected ready");
    expect(result.zScore).toBeNull();
    expect(result.percentile).toBeCloseTo(0.5, 6);
    expect(result.histogram).toHaveLength(1);
    expect(result.histogram[0]?.count).toBe(30);
  });
});

describe("runMonkeyTest — fail-closed insufficient states and validation", () => {
  it("returns tooFewBars when the evaluated window has fewer than 4 bars", () => {
    const bars = cycleBars(3);
    const options: SignalRunOptions = {
      costBps: 5,
      maxHoldBars: 1,
      stopLossPct: 0,
      takeProfitPct: 0,
    };
    const observed = runSignalBacktest(bars, new Int8Array(3), options);
    const result = runMonkeyTest({
      bars,
      draws: 20,
      observed,
      options,
      seed: "tiny-bars",
    });
    expect(result.status).toBe("insufficient");
    if (result.status !== "insufficient")
      throw new Error("expected insufficient");
    expect(result.reason).toBe("tooFewBars");
    expect(result.passed).toBe(false);
  });

  it("returns tooFewTrades when observed trades are below minTrades", () => {
    const bars = cycleBars(100, { period: 20, amplitude: 10 });
    const signals = new Int8Array(100);
    signals[5] = 1;
    const options: SignalRunOptions = {
      costBps: 5,
      maxHoldBars: 5,
      stopLossPct: 0,
      takeProfitPct: 0,
    };
    const observed = runSignalBacktest(bars, signals, options);
    const result = runMonkeyTest({
      bars,
      draws: 20,
      minTrades: 10,
      observed,
      options,
      seed: "few-trades",
    });
    expect(result.status).toBe("insufficient");
    if (result.status !== "insufficient")
      throw new Error("expected insufficient");
    expect(result.reason).toBe("tooFewTrades");
    expect(result.observedTrades).toBe(1);
  });

  it("returns noExitMechanism in sameExits mode when no exit, stop, target, maxHoldBars, or closeAt exists", () => {
    const bars = cycleBars(240, { period: 20, amplitude: 10 });
    const signals = new Int8Array(240);
    for (let i = 0; i < 230; i += 20) {
      signals[i] = 1;
      signals[i + 8] = -1;
    }
    const options: SignalRunOptions = {
      costBps: 5,
      stopLossPct: 0,
      takeProfitPct: 0,
    };
    const observed = runSignalBacktest(bars, signals, options);
    const result = runMonkeyTest({
      bars,
      draws: 20,
      mode: "sameExits",
      observed,
      options,
      seed: "no-exit-mechanism",
    });
    expect(result.status).toBe("insufficient");
    if (result.status !== "insufficient")
      throw new Error("expected insufficient");
    expect(result.reason).toBe("noExitMechanism");
  });

  it("returns insufficientEligibleBars when an eligibleMask blocks nearly all bars", () => {
    const bars = cycleBars(240, { period: 20, amplitude: 10 });
    const signals = new Int8Array(240);
    for (let i = 0; i < 230; i += 20) signals[i] = 1;
    const options: SignalRunOptions = {
      costBps: 5,
      maxHoldBars: 5,
      stopLossPct: 0,
      takeProfitPct: 0,
    };
    const observed = runSignalBacktest(bars, signals, options);
    const result = runMonkeyTest({
      bars,
      draws: 20,
      eligibleMask: new Uint8Array(240),
      mode: "sameExits",
      observed,
      options,
      seed: "no-eligible-bars",
    });
    expect(result.status).toBe("insufficient");
    if (result.status !== "insufficient")
      throw new Error("expected insufficient");
    expect(result.reason).toBe("insufficientEligibleBars");
  });

  it("returns insufficientSlack in matchedHold mode when trades occupy almost every bar", () => {
    const bars = cycleBars(40, { period: 4, amplitude: 5 });
    const signals = new Int8Array(40);
    const exits = new Uint8Array(40);
    for (let i = 0; i < 38; i += 2) {
      signals[i] = 1;
      exits[i + 1] = 1;
    }
    const options: SignalRunOptions = {
      costBps: 1,
      exits,
      stopLossPct: 0,
      takeProfitPct: 0,
    };
    const observed = runSignalBacktest(bars, signals, options);
    // Construct a degenerate observed run with durations exceeding available bars.
    const packedObserved = {
      ...observed,
      trades: Array.from({ length: 12 }, (_, idx) => ({
        entryIndex: idx * 3 + 1,
        entryPrice: 100,
        exitIndex: idx * 3 + 5,
        exitPrice: 101,
        exitReason: "signal" as const,
        netReturn: 0.01,
        pnl: 0.01,
        units: 1,
      })),
    };
    const result = runMonkeyTest({
      bars,
      draws: 20,
      minTrades: 10,
      mode: "matchedHold",
      observed: packedObserved,
      options,
      seed: "no-slack",
    });
    expect(result.status).toBe("insufficient");
    if (result.status !== "insufficient")
      throw new Error("expected insufficient");
    expect(result.reason).toBe("insufficientSlack");
  });

  it("returns observedMetricUnavailable when the observed primary metric is null", () => {
    const bars = flatBars(260);
    const signals = new Int8Array(260);
    for (let i = 0; i < 250; i += 20) signals[i] = 1;
    const options: SignalRunOptions = {
      costBps: 0,
      maxHoldBars: 5,
      stopLossPct: 0,
      takeProfitPct: 0,
    };
    const observed = runSignalBacktest(bars, signals, options);
    const result = runMonkeyTest({
      bars,
      draws: 20,
      metric: "sharpe",
      mode: "matchedHold",
      observed,
      options,
      seed: "null-observed-metric",
    });
    expect(result.status).toBe("insufficient");
    if (result.status !== "insufficient")
      throw new Error("expected insufficient");
    expect(result.reason).toBe("observedMetricUnavailable");
  });

  it("returns insufficientValidDraws when budget or null draws drop validDraws below minimum", () => {
    const bars = cycleBars(260, { period: 20, amplitude: 10 });
    const signals = new Int8Array(260);
    for (let i = 0; i < 250; i += 20) signals[i] = 1;
    const options: SignalRunOptions = {
      costBps: 5,
      maxHoldBars: 5,
      stopLossPct: 0,
      takeProfitPct: 0,
    };
    const observed = runSignalBacktest(bars, signals, options);
    const result = runMonkeyTest({
      bars,
      draws: 100,
      maxSteps: 1000, // 1000 / 260 = 3 < MONKEY_TEST_MIN_DRAWS (10)
      mode: "matchedHold",
      observed,
      options,
      seed: "budget-too-small",
    });
    expect(result.status).toBe("insufficient");
    if (result.status !== "insufficient")
      throw new Error("expected insufficient");
    expect(result.reason).toBe("insufficientValidDraws");
  });

  it("rejects invalid configuration parameters with InstantBacktestInputError", () => {
    const bars = cycleBars(100);
    const options: SignalRunOptions = {
      costBps: 5,
      maxHoldBars: 5,
      stopLossPct: 0,
      takeProfitPct: 0,
    };
    const observed = runSignalBacktest(bars, new Int8Array(100), options);
    expect(() => runMonkeyTest({ bars, draws: 5, observed, options })).toThrow(
      InstantBacktestInputError
    );
    expect(() =>
      runMonkeyTest({ bars, passPercentile: 1, observed, options })
    ).toThrow(InstantBacktestInputError);
    expect(() =>
      runMonkeyTest({ bars, minTrades: 0, observed, options })
    ).toThrow(InstantBacktestInputError);
    expect(() =>
      runMonkeyTest({ bars, startIndex: -1, observed, options })
    ).toThrow(InstantBacktestInputError);
    expect(() =>
      runMonkeyTest({
        bars,
        eligibleMask: new Uint8Array(10),
        observed,
        options,
      })
    ).toThrow(InstantBacktestInputError);
    expect(() =>
      runMonkeyTest({ bars, maxSteps: 0, observed, options })
    ).toThrow(InstantBacktestInputError);
  });
});

describe("high-level StrategyDefinition and InstantRule Monkey-Test wrappers", () => {
  it("runs runInstantRuleMonkeyTest over smaCross and breakout rules", () => {
    const bars = cycleBars(500, { period: 24, amplitude: 14 });
    const smaResult = runInstantRuleMonkeyTest({
      bars,
      draws: 100,
      mode: "sameExits",
      params: {
        costBps: 5,
        rule: { fast: 4, kind: "smaCross", slow: 12 },
        stopLossPct: 0,
        takeProfitPct: 0,
      },
      seed: "instant-sma-seed",
    });
    expect(MonkeyTestResultSchema.parse(smaResult)).toEqual(smaResult);
    expect(smaResult.status).toBe("ready");

    const breakoutResult = runInstantRuleMonkeyTest({
      bars,
      draws: 100,
      mode: "matchedHold",
      params: {
        costBps: 5,
        rule: {
          entryLookback: 6,
          exitLookback: 4,
          kind: "breakout",
          trendSma: 0,
        },
        stopLossPct: 5,
        takeProfitPct: 10,
      },
      seed: "instant-breakout-seed",
    });
    expect(MonkeyTestResultSchema.parse(breakoutResult)).toEqual(
      breakoutResult
    );
    expect(breakoutResult.status).toBe("ready");
  });

  it("runs runStrategyMonkeyTest over StrategyDefinition with ATR stops, riskPct, management, and short side", () => {
    const bars = cycleBars(500, { period: 24, amplitude: 14 });
    const definition = StrategyDefinitionSchema.parse({
      ...baseDefinition(),
      management: {
        breakevenR: 1,
        trail: { activateR: 1.5, length: 10, multiple: 2 },
      },
      sizing: { maxLeverage: 2, mode: "riskPct", riskPct: 1 },
      stopLoss: { kind: "atr", length: 10, multiple: 1.5 },
      takeProfit: { kind: "atr", length: 10, multiple: 3 },
    });
    const result = runStrategyMonkeyTest({
      bars,
      costBps: 5,
      definition,
      draws: 80,
      mode: "sameExits",
      seed: "dsl-atr-seed",
      startIndex: 50,
    });
    expect(MonkeyTestResultSchema.parse(result)).toEqual(result);
    expect(result.status).toBe("ready");

    // Short side strategy with pct stop/target and maxHoldBars.
    const shortDefinition = StrategyDefinitionSchema.parse({
      ...baseDefinition(),
      side: "short",
      stopLoss: { kind: "pct", pct: 4 },
      takeProfit: { kind: "pct", pct: 8 },
    });
    const shortResult = runStrategyMonkeyTest({
      bars,
      costBps: 5,
      definition: shortDefinition,
      draws: 60,
      maxHoldBars: 8,
      mode: "matchedHold",
      seed: "dsl-short-seed",
    });
    expect(MonkeyTestResultSchema.parse(shortResult)).toEqual(shortResult);
    expect(shortResult.status).toBe("ready");
  });

  it("refuses options StrategyDefinition via StrategyUnsupportedError", () => {
    const bars = cycleBars(200);
    const optionsDefinition = StrategyDefinitionSchema.parse({
      ...baseDefinition(),
      options: {
        dte: { min: 20, target: 45 },
        longDelta: 0.5,
        maxLossPct: 2,
        structure: "callDebitVertical",
        widthSigma: 1,
      },
    });
    expect(() =>
      runStrategyMonkeyTest({
        bars,
        costBps: 5,
        definition: optionsDefinition,
        draws: 20,
      })
    ).toThrow(StrategyUnsupportedError);
  });

  it("covers calmar overflow, empty exit mask, filtered eligible bars, zero-loss draws, and volTarget/series support", () => {
    const bars = cycleBars(260, { period: 20, amplitude: 12 });
    const signals = new Int8Array(260);
    for (let i = 0; i < 250; i += 20) signals[i] = 1;
    const emptyExits = new Uint8Array(260);
    const obsNoExit = runSignalBacktest(bars, signals, {
      costBps: 5,
      maxHoldBars: 6,
      stopLossPct: 0,
      takeProfitPct: 0,
    });

    // Non-finite calmar overflow returns null.
    const overflowRun = {
      ...obsNoExit,
      stats: {
        ...obsNoExit.stats,
        cagr: Number.MAX_VALUE,
        maxDrawdown: -1e-300,
      },
    };
    expect(extractMonkeyMetric(overflowRun, "calmar")).toBeNull();

    // All-zero exit mask with no stop/target/maxHoldBars triggers noExitMechanism.
    const noExitRes = runMonkeyTest({
      bars,
      draws: 20,
      mode: "sameExits",
      observed: obsNoExit,
      options: {
        costBps: 5,
        exits: emptyExits,
        stopLossPct: 0,
        takeProfitPct: 0,
      },
      seed: "empty-exit-mask",
    });
    expect(noExitRes.status).toBe("insufficient");
    if (noExitRes.status !== "insufficient")
      throw new Error("expected insufficient");
    expect(noExitRes.reason).toBe("noExitMechanism");

    // Eligible bar filtering skips closeAt, non-positive stopDistance/targetDistance/leverage,
    // and startIndex > 0 slices all typed arrays cleanly.
    const closeAt = new Uint8Array(260);
    const stopDistance = new Float64Array(260).fill(5);
    const targetDistance = new Float64Array(260).fill(10);
    const leverage = new Float64Array(260).fill(1);
    for (let i = 0; i < 15; i += 1) {
      stopDistance[i] = Number.NaN;
      targetDistance[i] = Number.NaN;
      leverage[i] = Number.NaN;
    }
    closeAt[30] = 1;
    closeAt[90] = 1;
    const filteredOptions: SignalRunOptions = {
      closeAt,
      costBps: 2,
      leverage,
      maxHoldBars: 6,
      stopDistance,
      stopLossPct: 0,
      takeProfitPct: 0,
      targetDistance,
    };
    const obsFiltered = runSignalBacktest(bars, signals, filteredOptions);
    const filteredRes = runMonkeyTest({
      bars,
      draws: 20,
      mode: "sameExits",
      observed: obsFiltered,
      options: filteredOptions,
      seed: "filtered-bars-seed",
      startIndex: 10,
    });
    expect(filteredRes.status).toBe("ready");

    // Zero-loss monotonic rising series where random draws produce null calmar -> insufficientValidDraws.
    const mono = driftBars(240);
    for (let i = 0; i < 240; i += 1) {
      const price = 100 + i * 0.5;
      mono.o[i] = price;
      mono.c[i] = price + 0.4;
      mono.h[i] = price + 0.5;
      mono.l[i] = price;
    }
    const monoSignals = new Int8Array(240);
    for (let i = 0; i < 220; i += 18) monoSignals[i] = 1;
    const monoOptions: SignalRunOptions = {
      costBps: 0,
      maxHoldBars: 5,
      stopLossPct: 0,
      takeProfitPct: 0,
    };
    const monoObs = runSignalBacktest(mono, monoSignals, monoOptions);
    const fakeObservedWithCalmar = {
      ...monoObs,
      stats: { ...monoObs.stats, cagr: 0.2, maxDrawdown: -0.05 },
    };
    const zeroValidDraws = runMonkeyTest({
      bars: mono,
      draws: 20,
      metric: "calmar",
      mode: "matchedHold",
      observed: fakeObservedWithCalmar,
      options: monoOptions,
      seed: "zero-calmar-draws",
    });
    expect(zeroValidDraws.status).toBe("insufficient");
    if (zeroValidDraws.status !== "insufficient") {
      throw new Error("expected insufficient");
    }
    expect(zeroValidDraws.reason).toBe("insufficientValidDraws");

    // Flat series with costBps = 0 -> random draws have null sharpe/profitFactor/winRate;
    // totalReturn is still finite (0) so status is "ready" with secondary validDraws = 0.
    const flat = flatBars(260);
    const flatSignals = new Int8Array(260);
    for (let i = 0; i < 250; i += 20) flatSignals[i] = 1;
    const flatObs = runSignalBacktest(flat, flatSignals, {
      costBps: 0,
      maxHoldBars: 5,
      stopLossPct: 0,
      takeProfitPct: 0,
    });
    const flatNullSecondaries = runMonkeyTest({
      bars: flat,
      draws: 20,
      metric: "totalReturn",
      mode: "sameExits",
      observed: flatObs,
      options: {
        costBps: 0,
        maxHoldBars: 5,
        stopLossPct: 0,
        takeProfitPct: 0,
      },
      seed: "flat-zero-cost",
    });
    expect(flatNullSecondaries.status).toBe("ready");
    if (flatNullSecondaries.status !== "ready")
      throw new Error("expected ready");
    expect(flatNullSecondaries.secondary.sharpe.validDraws).toBe(0);
    expect(flatNullSecondaries.secondary.profitFactor.validDraws).toBe(0);

    // Management with breakevenR only (no trail) and startIndex > 0 slices cleanly.
    const beOnlyRes = runMonkeyTest({
      bars,
      draws: 20,
      mode: "sameExits",
      observed: obsNoExit,
      options: {
        costBps: 5,
        management: { breakevenR: 1 },
        maxHoldBars: 6,
        stopLossPct: 4,
        takeProfitPct: 0,
      },
      seed: "breakeven-only-slice",
      startIndex: 20,
    });
    expect(beOnlyRes.status).toBe("ready");

    // Cost profile whose minimum commission exceeds capital produces 0-trade draws (null winRate/expectancy).
    const zeroTradeDraws = runMonkeyTest({
      bars,
      draws: 20,
      metric: "totalReturn",
      mode: "sameExits",
      observed: obsNoExit,
      options: {
        costBps: 0,
        costs: {
          capital: 10,
          profile: {
            ...ZERO_COST_PROFILE,
            commission: {
              ...ZERO_COST_PROFILE.commission,
              minPerOrder: 100,
              perShare: 1,
            },
          },
        },
        maxHoldBars: 6,
        stopLossPct: 0,
        takeProfitPct: 0,
      },
      seed: "zero-trade-draws",
    });
    expect(zeroTradeDraws.status).toBe("ready");
    if (zeroTradeDraws.status !== "ready") throw new Error("expected ready");
    expect(zeroTradeDraws.secondary.winRate.validDraws).toBe(0);
    expect(zeroTradeDraws.secondary.expectancy.validDraws).toBe(0);

    // Pass series support flag through runStrategyMonkeyTest cleanly.
    const volTargetDef = StrategyDefinitionSchema.parse({
      ...baseDefinition(),
      sizing: { length: 10, maxLeverage: 2, mode: "volTarget", targetPct: 15 },
    });
    const volRes = runStrategyMonkeyTest({
      bars: cycleBars(400, { period: 24, amplitude: 14 }),
      costBps: 5,
      definition: volTargetDef,
      draws: 20,
      mode: "sameExits",
      seed: "vol-target-seed",
      support: { series: true },
    });
    expect(volRes.status).toBe("ready");
  });
});
