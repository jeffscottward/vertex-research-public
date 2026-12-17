import { readFileSync } from "node:fs";
import {
  alphaTrend,
  chandelierExit,
  supertrend,
} from "@darkfactory/shared/indicators";
import { describe, expect, it } from "vitest";
import { COST_PROFILE_PRESETS } from "./backtest-costs.ts";

import {
  type BarColumns,
  InstantBacktestInputError,
  runInstantBacktest,
  runSignalBacktest,
} from "./instant-backtest-engine.ts";
import {
  STRATEGY_CALENDAR_INTRADAY_REFUSAL,
  STRATEGY_INTRADAY_DAILY_UNSUPPORTED,
  STRATEGY_INTRADAY_GRID_MISALIGNED,
  STRATEGY_INTRADAY_INDICATORS_REFUSAL,
  STRATEGY_OPTIONS_REFUSAL,
  STRATEGY_OPTIONS_TIMEFRAME_REFUSAL,
  STRATEGY_TEMPLATES,
  type StrategyDefinition,
  type StrategyDefinitionInput,
  StrategyDefinitionSchema,
  type StrategyExprInput,
  StrategyExprSchema,
  type StrategyIndicatorExpr,
  type StrategyTrendIndicatorExpr,
  strategyIntradayGridRefusal,
} from "./strategy-dsl.ts";
import {
  assertServerRunnable,
  averageDirectionalIndex,
  averageTrueRange,
  compileStrategy,
  evaluateStrategyExpression,
  exponentialMean,
  intradayIndicatorSeries,
  intradaySessions,
  isNyseTradingDay,
  ivRankSeries,
  NYSE_SPECIAL_CLOSURES,
  nyseHolidays,
  nyseSession,
  REALIZED_VOL_PERIODS_PER_YEAR,
  realizedVolatility,
  relativeStrength,
  relativeVolumeAtTime,
  rollingZScore,
  runStrategyDefinition,
  SectorQuadrantDataError,
  type SectorQuadrantPoint,
  STRATEGY_SERIES_MAX_FILL_DAYS,
  type StrategySeriesContext,
  StrategySeriesDataError,
  StrategyUnsupportedError,
  sessionIndicatorSeries,
  volTargetLeverage,
} from "./strategy-dsl-compile.ts";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const wave = (size: number, step = DAY_MS): BarColumns => {
  const c = Float64Array.from(
    { length: size },
    (_, index) => 100 + index * 0.05 + 10 * Math.sin(index / 20)
  );
  const o = Float64Array.from(c, (close, index) =>
    index === 0 ? close : (c[index - 1] as number)
  );
  return {
    c,
    h: Float64Array.from(
      c,
      (close, index) => Math.max(close, o[index] as number) + 0.2
    ),
    l: Float64Array.from(
      c,
      (close, index) => Math.min(close, o[index] as number) - 0.2
    ),
    o,
    t: Float64Array.from(c, (_, index) => index * step),
  };
};

const define = (input: StrategyDefinitionInput): StrategyDefinition =>
  StrategyDefinitionSchema.parse(input);

const nanToNull = (values: Float64Array) =>
  Array.from(values, (value) =>
    Number.isNaN(value) ? null : Math.round(value * 1e6) / 1e6
  );

const sma = (length: number) =>
  ({ length, name: "sma", type: "indicator" }) as const;

const smaCross = (fast: number, slow: number) =>
  define({
    entry: { all: [{ left: sma(fast), op: "crossesAbove", right: sma(slow) }] },
    exit: { any: [{ left: sma(fast), op: "<=", right: sma(slow) }] },
    name: "SMA cross",
    version: 1,
  });

describe("compile parity with the golden rules", () => {
  const bars = wave(1500);

  it.each([
    [10, 40],
    [20, 50],
    [5, 6],
  ])("SMA cross %i/%i equals the golden smaCross result", (fast, slow) => {
    for (const costBps of [0, 7]) {
      const golden = runInstantBacktest(bars, {
        costBps,
        rule: { fast, kind: "smaCross", slow },
        stopLossPct: 5,
        takeProfitPct: 12,
      });
      const compiled = runStrategyDefinition(
        bars,
        {
          ...smaCross(fast, slow),
          stopLoss: { kind: "pct", pct: 5 },
          takeProfit: { kind: "pct", pct: 12 },
        },
        costBps
      );
      expect(compiled.trades).toEqual(golden.trades);
      expect(Array.from(compiled.equity)).toEqual(Array.from(golden.equity));
      expect(compiled.stats).toEqual(golden.stats);
      expect(golden.trades.length).toBeGreaterThan(3);
    }
  });

  it("the SMA cross template equals the golden 20/50 result", () => {
    const template = define(STRATEGY_TEMPLATES.smaCross);
    const golden = runInstantBacktest(bars, {
      costBps: 0,
      rule: { fast: 20, kind: "smaCross", slow: 50 },
      stopLossPct: 0,
      takeProfitPct: 0,
    });
    expect(runStrategyDefinition(bars, template, 0)).toEqual(golden);
  });

  it("the Donchian template equals the golden breakout without a trend filter", () => {
    const template = define(STRATEGY_TEMPLATES.donchianBreakout);
    const golden = runInstantBacktest(bars, {
      costBps: 3,
      rule: {
        entryLookback: 20,
        exitLookback: 10,
        kind: "breakout",
        trendSma: 0,
      },
      stopLossPct: 0,
      takeProfitPct: 0,
    });
    expect(runStrategyDefinition(bars, template, 3)).toEqual(golden);
  });

  it("every non-options template runs and trades on the synthetic series", () => {
    for (const template of Object.values(STRATEGY_TEMPLATES)) {
      if (template.options !== undefined) continue;
      const result = runStrategyDefinition(bars, define(template), 5);
      expect(result.trades.length).toBeGreaterThan(0);
      expect(result.equity.every(Number.isFinite)).toBe(true);
    }
  });

  it("holyGrail compiles signal arrays, triggers on rising-ADX 20-EMA pullback reclaim, rejects downtrends, and is refused by the equity runner", () => {
    const def = define(STRATEGY_TEMPLATES.holyGrail);
    expect(() => runStrategyDefinition(bars, def, 5)).toThrow(
      /STRATEGY_OPTIONS_UNSUPPORTED/u
    );

    // Choppy base (bars 0..19) -> accelerating uptrend (bars 20..36, ADX > 30 & rising) ->
    // 20-EMA pullback touch (bar 38) -> reclaim above prior high below 10-bar peak (bar 39) ->
    // breakout exit above prior 10-bar high (bar 41).
    const count = 45;
    const t = new Float64Array(count);
    const o = new Float64Array(count);
    const h = new Float64Array(count);
    const l = new Float64Array(count);
    const c = new Float64Array(count);
    const v = new Float64Array(count);
    for (let i = 0; i < count; i += 1) {
      t[i] = Date.UTC(2026, 0, 2 + i);
      const base = i < 20 ? 100 + (i % 2 === 0 ? 3 : -3) : 100 + (i - 19) * 3.5;
      o[i] = base - 0.5;
      h[i] = base + 1.5;
      l[i] = base - 1.5;
      c[i] = base;
      v[i] = 1_000_000;
    }
    // Bar 36: swing peak high so bar 39 reclaim stays below the prior 10-bar highest high
    h[36] = 182;
    c[36] = 165;
    // Bar 37: mild pause
    o[37] = 164;
    h[37] = 166;
    l[37] = 148;
    c[37] = 162;
    // Bar 38: pullback low touches/dips below EMA(20) while EMA(20) still rises and ADX > 30
    o[38] = 161;
    h[38] = 162;
    l[38] = 137;
    c[38] = 158;
    // Bar 39: reclaim above bar 38 high (162) and close above EMA(20), still below 10-bar high (182)
    o[39] = 160;
    h[39] = 180;
    l[39] = 159;
    c[39] = 178;
    // Bar 40: hold
    o[40] = 170;
    h[40] = 175;
    l[40] = 168;
    c[40] = 173;
    // Bar 41: close above prior 10-bar high (182) -> exit trigger
    o[41] = 175;
    h[41] = 188;
    l[41] = 174;
    c[41] = 186;
    const upCompiled = compileStrategy({ c, h, l, o, t, v }, def);
    expect(upCompiled.options).toEqual(def.options);
    expect(upCompiled.signals[39]).toBe(1);
    expect(upCompiled.exits[41]).toBe(1);
    expect(upCompiled.signals.slice(0, 28).every((flag) => flag !== 1)).toBe(
      true
    );

    // Strong downtrend (high ADX > 30, falling EMA(20)): must never trigger long entry
    const dt = new Float64Array(count);
    const do_ = new Float64Array(count);
    const dh = new Float64Array(count);
    const dl = new Float64Array(count);
    const dc = new Float64Array(count);
    const dv = new Float64Array(count);
    for (let i = 0; i < count; i += 1) {
      dt[i] = Date.UTC(2026, 0, 2 + i);
      const base = 250 - i * 3;
      do_[i] = base + 0.5;
      dh[i] = base + 1.5;
      dl[i] = base - 1.5;
      dc[i] = base;
      dv[i] = 1_000_000;
    }
    // Attempt a bounce above prior bar high inside the downtrend
    const prevDownHigh = dh[38] as number;
    dh[39] = prevDownHigh + 25;
    dc[39] = prevDownHigh + 20;
    const downCompiled = compileStrategy(
      { c: dc, h: dh, l: dl, o: do_, t: dt, v: dv },
      def
    );
    expect(downCompiled.signals.every((flag) => flag !== 1)).toBe(true);
  });
});

describe("indicators", () => {
  it("exponentialMean seeds with the simple average", () => {
    expect(nanToNull(exponentialMean(Float64Array.of(1, 2, 3, 4), 2))).toEqual([
      null,
      1.5,
      2.5 / 1 - 0,
      3.5,
    ]);
    expect(nanToNull(exponentialMean(Float64Array.of(1), 2))).toEqual([null]);
  });

  it("relativeStrength is 100 without losses and 0 without gains", () => {
    expect(nanToNull(relativeStrength(Float64Array.of(1, 2, 3, 4), 2))).toEqual(
      [null, null, 100, 100]
    );
    expect(nanToNull(relativeStrength(Float64Array.of(4, 3, 2, 1), 2))).toEqual(
      [null, null, 0, 0]
    );
    expect(nanToNull(relativeStrength(Float64Array.of(1, 2), 2))).toEqual([
      null,
      null,
    ]);
    expect(nanToNull(relativeStrength(Float64Array.of(1, 2, 1, 2), 2))).toEqual(
      [null, null, 50, 75]
    );
  });

  it("averageTrueRange uses gaps against the previous close", () => {
    const bars: BarColumns = {
      c: Float64Array.of(10, 10, 10),
      h: Float64Array.of(11, 14, 11),
      l: Float64Array.of(9, 12, 6),
      o: Float64Array.of(10, 13, 10),
      t: Float64Array.of(0, 1, 2),
    };
    // True ranges: 2, 4 (14 - 10), 5 (11 - 6).
    expect(nanToNull(averageTrueRange(bars, 2))).toEqual([null, 3, 4]);
  });
});

describe("compileStrategy", () => {
  const rows = (closes: number[], step = DAY_MS): BarColumns => ({
    c: Float64Array.from(closes),
    h: Float64Array.from(closes, (close) => close + 1),
    l: Float64Array.from(closes, (close) => close - 1),
    o: Float64Array.from(closes),
    t: Float64Array.from(closes, (_, index) => index * step),
  });
  const price = (field: "open" | "high" | "low" | "close") =>
    ({ field, type: "price" }) as const;
  const value = (number: number) => ({ type: "const", value: number }) as const;

  it.each([
    [">", [0, 0, 1, 1, 0]],
    [">=", [0, 1, 1, 1, 0]],
    ["<", [1, 0, 0, 0, 1]],
    ["<=", [1, 1, 0, 0, 1]],
    ["crossesAbove", [0, 0, 1, 0, 0]],
    ["crossesBelow", [1, 0, 0, 0, 1]],
  ] as const)("operator %s", (op, expected) => {
    const compiled = compileStrategy(
      rows([1, 2, 3, 3, 1]),
      define({
        entry: { all: [{ left: price("close"), op, right: value(2) }] },
        name: "op",
        version: 1,
      })
    );
    expect(Array.from(compiled.signals)).toEqual(expected);
  });

  it("exits an open position when the entry conditions still hold", () => {
    const definition = define({
      entry: { all: [{ left: price("close"), op: ">", right: value(0) }] },
      exit: { any: [{ left: price("close"), op: ">", right: value(4) }] },
      name: "exit while entry holds",
      version: 1,
    });
    const bars = rows([1, 2, 5, 2, 2]);
    expect(Array.from(compileStrategy(bars, definition).exits)).toEqual([
      0, 0, 1, 0, 0,
    ]);
    const result = runStrategyDefinition(bars, definition, 0);
    expect(result.trades[0]).toMatchObject({
      entryIndex: 1,
      exitIndex: 3,
      exitReason: "signal",
    });
  });

  it("entry wins over exit and exit fires when entry does not", () => {
    const compiled = compileStrategy(
      rows([1, 5, 2]),
      define({
        entry: { all: [{ left: price("high"), op: ">", right: value(5) }] },
        exit: { any: [{ left: price("low"), op: "<", right: value(4) }] },
        name: "both",
        version: 1,
      })
    );
    expect(Array.from(compiled.signals)).toEqual([-1, 1, -1]);
  });

  it("compares against an exponential average", () => {
    const compiled = compileStrategy(
      rows([1, 2, 3, 4]),
      define({
        entry: {
          all: [
            {
              left: price("close"),
              op: ">",
              right: { length: 2, name: "ema", type: "indicator" },
            },
          ],
        },
        name: "ema",
        version: 1,
      })
    );
    expect(Array.from(compiled.signals)).toEqual([0, 1, 1, 1]);
  });

  it("uses open prices, highest and lowest of prior bars", () => {
    const compiled = compileStrategy(
      rows([1, 3, 2, 5, 4]),
      define({
        entry: {
          all: [
            {
              left: price("open"),
              op: ">",
              right: {
                length: 2,
                name: "highest",
                source: "close",
                type: "indicator",
              },
            },
          ],
        },
        exit: {
          any: [
            {
              left: price("close"),
              op: "<",
              right: {
                length: 2,
                name: "lowest",
                source: "close",
                type: "indicator",
              },
            },
          ],
        },
        name: "channel",
        version: 1,
      })
    );
    expect(Array.from(compiled.signals)).toEqual([0, 0, 0, 1, 0]);
  });

  it("limits entries to the UTC session, including sessions past midnight", () => {
    const bars = rows([5, 5, 5, 5, 5, 5], 4 * HOUR_MS); // 00, 04, 08, 12, 16, 20 UTC
    const entry: StrategyDefinitionInput["entry"] = {
      all: [{ left: price("close"), op: ">", right: value(1) }],
    };
    const day = compileStrategy(
      bars,
      define({
        entry,
        name: "day",
        session: { endUtc: "16:00", startUtc: "08:00" },
        version: 1,
      })
    );
    expect(Array.from(day.signals)).toEqual([0, 0, 1, 1, 0, 0]);
    const night = compileStrategy(
      bars,
      define({
        entry,
        name: "night",
        session: { endUtc: "04:00", startUtc: "20:00" },
        version: 1,
      })
    );
    expect(Array.from(night.signals)).toEqual([1, 0, 0, 0, 0, 1]);
  });

  it("returns ATR distances for ATR stops and targets", () => {
    const compiled = compileStrategy(
      rows([1, 2, 3]),
      define({
        entry: { all: [{ left: price("close"), op: ">", right: value(0) }] },
        name: "atr",
        stopLoss: { kind: "atr", length: 1, multiple: 2 },
        takeProfit: { kind: "atr", length: 1, multiple: 3 },
        version: 1,
      })
    );
    expect(Array.from(compiled.stopDistance ?? [])).toEqual([4, 4, 4]);
    expect(Array.from(compiled.targetDistance ?? [])).toEqual([6, 6, 6]);
  });

  it("rejects an indicator longer than the series", () => {
    expect(() => compileStrategy(rows([1, 2]), smaCross(1, 3))).toThrow(
      InstantBacktestInputError
    );
  });
});

describe("runSignalBacktest sizing and distance exits", () => {
  const flat = (rows: [number, number, number, number][]): BarColumns => ({
    c: Float64Array.from(rows, (row) => row[3]),
    h: Float64Array.from(rows, (row) => row[1]),
    l: Float64Array.from(rows, (row) => row[2]),
    o: Float64Array.from(rows, (row) => row[0]),
    t: Float64Array.from(rows, (_, index) => index * DAY_MS),
  });

  it("sizes by risk percent and keeps the rest in cash", () => {
    const bars = flat([
      [100, 100, 100, 100],
      [100, 101, 99, 100],
      [100, 100, 89, 95],
    ]);
    const result = runSignalBacktest(bars, Int8Array.of(1, 0, 0), {
      costBps: 0,
      riskPct: 1,
      stopLossPct: 10,
      takeProfitPct: 0,
    });
    // Risk 0.01 over a 10-point stop: 0.001 units, 0.1 of the cash.
    expect(result.trades[0]?.units).toBeCloseTo(0.001, 12);
    expect(result.trades[0]?.exitReason).toBe("stop");
    expect(result.equity[2]).toBeCloseTo(0.99, 12);
    expect(result.trades[0]?.netReturn).toBeCloseTo(-0.1, 12);
  });

  it("caps risk sizing at the available cash", () => {
    const bars = flat([
      [100, 100, 100, 100],
      [100, 101, 99, 100],
      [100, 101, 99, 100],
    ]);
    const result = runSignalBacktest(bars, Int8Array.of(1, 0, 0), {
      costBps: 0,
      riskPct: 50,
      stopLossPct: 1,
      takeProfitPct: 0,
    });
    expect(result.trades[0]?.units).toBeCloseTo(0.01, 12);
  });

  it("uses distance stops and targets read at the signal bar", () => {
    const bars = flat([
      [100, 100, 100, 100],
      [100, 106, 99, 105],
      [100, 100, 100, 100],
    ]);
    const result = runSignalBacktest(bars, Int8Array.of(1, 0, 0), {
      costBps: 0,
      stopDistance: Float64Array.of(2, 0, 0),
      stopLossPct: 0,
      takeProfitPct: 0,
      targetDistance: Float64Array.of(5, 0, 0),
    });
    expect(result.trades[0]).toMatchObject({
      exitPrice: 105,
      exitReason: "target",
    });
  });

  it("skips a risk-sized entry without a stop", () => {
    const bars = flat([
      [100, 100, 100, 100],
      [100, 101, 99, 100],
      [100, 101, 99, 100],
    ]);
    const result = runSignalBacktest(bars, Int8Array.of(1, 0, 0), {
      costBps: 0,
      riskPct: 1,
      stopLossPct: 0,
      takeProfitPct: 0,
    });
    expect(result.trades).toEqual([]);
  });

  it("skips an entry while a configured distance level is not available", () => {
    const bars = flat([
      [100, 100, 100, 100],
      [100, 101, 99, 100],
      [100, 101, 99, 100],
    ]);
    const options = { costBps: 0, stopLossPct: 0, takeProfitPct: 0 };
    for (const level of ["stopDistance", "targetDistance"] as const) {
      const skipped = runSignalBacktest(bars, Int8Array.of(1, 0, 0), {
        ...options,
        [level]: Float64Array.of(Number.NaN, 1, 1),
      });
      expect(skipped.trades).toEqual([]);
      const taken = runSignalBacktest(bars, Int8Array.of(0, 1, 0), {
        ...options,
        [level]: Float64Array.of(Number.NaN, 5, 5),
      });
      expect(taken.trades).toHaveLength(1);
    }
  });

  it("exits on the exit mask even when the signal says enter", () => {
    const bars = flat([
      [100, 100, 100, 100],
      [100, 100, 100, 100],
      [100, 100, 100, 100],
      [100, 100, 100, 100],
    ]);
    const result = runSignalBacktest(bars, Int8Array.of(1, 1, 1, 0), {
      costBps: 0,
      exits: Uint8Array.of(0, 1, 0, 0),
      stopLossPct: 0,
      takeProfitPct: 0,
    });
    expect(result.trades[0]).toMatchObject({
      entryIndex: 1,
      exitIndex: 2,
      exitReason: "signal",
    });
  });

  it("exits at the next open after the maximum hold", () => {
    const bars = flat([
      [100, 100, 100, 100],
      [101, 101, 101, 101],
      [102, 102, 102, 102],
      [103, 103, 103, 103],
      [104, 104, 104, 104],
    ]);
    const result = runSignalBacktest(bars, Int8Array.of(1, 0, 0, 0, 0), {
      costBps: 0,
      maxHoldBars: 2,
      stopLossPct: 0,
      takeProfitPct: 0,
    });
    // Fill at the open of bar 1, held bars 1 and 2, exit at the open of bar 3.
    expect(result.trades).toEqual([
      expect.objectContaining({
        entryIndex: 1,
        entryPrice: 101,
        exitIndex: 3,
        exitPrice: 103,
        exitReason: "signal",
      }),
    ]);
  });

  it("rejects bad signal input", () => {
    const bars = flat([
      [1, 1, 1, 1],
      [1, 1, 1, 1],
    ]);
    const options = { costBps: 0, stopLossPct: 0, takeProfitPct: 0 };
    expect(() => runSignalBacktest(bars, Int8Array.of(1), options)).toThrow(
      "Signals must match the bar count"
    );
    for (const riskPct of [0, 101, Number.NaN]) {
      expect(() =>
        runSignalBacktest(bars, Int8Array.of(0, 0), { ...options, riskPct })
      ).toThrow("riskPct must be above 0 and at most 100");
    }
    for (const maxHoldBars of [0, 1.5, Number.NaN]) {
      expect(() =>
        runSignalBacktest(bars, Int8Array.of(0, 0), {
          ...options,
          maxHoldBars,
        })
      ).toThrow("maxHoldBars must be a whole number of at least 1");
    }
  });
});

type ReferenceLine = readonly (number | null)[];
const reference = JSON.parse(
  readFileSync(
    new URL(
      "../../../services/research/tests/fixtures/indicator-reference.json",
      import.meta.url
    ),
    "utf8"
  )
) as {
  bars: Readonly<Record<"high" | "low" | "close", readonly number[]>>;
  expected: Readonly<{ adx_14: Readonly<{ adx: ReferenceLine }> }>;
};

const gsQuantReference = JSON.parse(
  readFileSync(
    new URL(
      "../../../services/research/tests/fixtures/gs-quant-reference.json",
      import.meta.url
    ),
    "utf8"
  )
) as { expected: Readonly<Record<string, ReferenceLine>> };

describe("zscore and realizedVol (gs-quant conventions)", () => {
  it("match gs-quant 2.2.4 zscores and volatility on every defined bar", () => {
    const close = Float64Array.from(reference.bars.close);
    for (const length of [5, 20]) {
      const cases = [
        [rollingZScore(close, length), `zscore_${length}`],
        [realizedVolatility(close, length), `realized_vol_${length}`],
      ] as const;
      for (const [actual, key] of cases) {
        const expected = gsQuantReference.expected[key] ?? [];
        expect(
          expected.filter((value) => value !== null).length
        ).toBeGreaterThan(0);
        for (const [index, value] of expected.entries()) {
          if (value === null)
            expect(actual[index], `${key} ${index}`).toBeNaN();
          else expect(actual[index], `${key} ${index}`).toBeCloseTo(value, 9);
        }
      }
    }
  });

  it("match a two-pass brute force with gaps, flat stretches and long windows", () => {
    // Deterministic noise with a non-finite gap and a flat stretch after a volatile one.
    let state = 7;
    const noise = () => {
      state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
      return state / 2 ** 31 - 0.5;
    };
    const values = Float64Array.from({ length: 3000 }, (_, index) => {
      if (index >= 1200 && index < 1203) return Number.NaN;
      if (index >= 2000 && index < 2300) return 123.456;
      return 100 + 40 * noise();
    });
    const exact = (end: number, length: number) => {
      const window = Array.from(values.subarray(end - length + 1, end + 1));
      if (window.some((value) => !Number.isFinite(value)))
        return { deviation: Number.NaN, mean: Number.NaN };
      const mean = window.reduce((sum, value) => sum + value, 0) / length;
      const squares = window.reduce(
        (sum, value) => sum + (value - mean) ** 2,
        0
      );
      return { deviation: Math.sqrt(squares / (length - 1)), mean };
    };
    for (const length of [2, 7, 50, 1000]) {
      const z = rollingZScore(values, length);
      for (let index = 0; index < values.length; index += 1) {
        if (index < length - 1) {
          expect(z[index]).toBeNaN();
          continue;
        }
        const { mean, deviation } = exact(index, length);
        const flat = values
          .subarray(index - length + 1, index + 1)
          .every((value) => value === values[index]);
        if (Number.isNaN(deviation) || flat)
          expect(z[index], `${length} ${index}`).toBeNaN();
        else
          expect(z[index], `${length} ${index}`).toBeCloseTo(
            ((values[index] as number) - mean) / deviation,
            8
          );
      }
    }
  });

  it("match hand cases, flat windows and non-positive prices", () => {
    // Windows [1, 2, 4] and [2, 4, 8]: (x - mean) / sample deviation.
    const z = rollingZScore(Float64Array.of(1, 2, 4, 8), 3);
    expect(nanToNull(z.slice(0, 2))).toEqual([null, null]);
    expect(z[2]).toBeCloseTo(5 / Math.sqrt(21), 12);
    expect(z[3]).toBeCloseTo(10 / Math.sqrt(84), 12);
    const flat = rollingZScore(Float64Array.of(5, 5, 5, 6), 2);
    expect(nanToNull(flat.slice(0, 3))).toEqual([null, null, null]);
    expect(flat[3]).toBeCloseTo(Math.SQRT1_2, 12);
    const vol = realizedVolatility(Float64Array.of(100, 110, 99, 99), 2);
    const scale = 100 * Math.sqrt(REALIZED_VOL_PERIODS_PER_YEAR);
    expect(nanToNull(vol.slice(0, 2))).toEqual([null, null]);
    expect(vol[2]).toBeCloseTo(scale * Math.sqrt(0.02), 9);
    expect(vol[3]).toBeCloseTo(scale * Math.sqrt(0.005), 9);
    expect(
      nanToNull(realizedVolatility(Float64Array.of(7, 7, 7, 7), 2))
    ).toEqual([null, null, 0, 0]);
    expect(
      nanToNull(realizedVolatility(Float64Array.of(1, 2, 0, 2, 4, 8), 2))
    ).toEqual([null, null, null, null, null, 0]);
    // Too few bars for one full window: nothing is available.
    expect(nanToNull(realizedVolatility(Float64Array.of(1, 2, 3), 3))).toEqual([
      null,
      null,
      null,
    ]);
    expect(nanToNull(rollingZScore(Float64Array.of(1, 2), 3))).toEqual([
      null,
      null,
    ]);
  });
});

describe("adx", () => {
  it("matches the TA-Lib ADX 14 reference on every defined bar", () => {
    const { high, low, close } = reference.bars;
    const actual = averageDirectionalIndex(
      {
        c: Float64Array.from(close),
        h: Float64Array.from(high),
        l: Float64Array.from(low),
        o: Float64Array.from(close),
        t: Float64Array.from(close, (_, index) => index * DAY_MS),
      },
      14
    );
    const expected = reference.expected.adx_14.adx;
    expect(expected.filter((value) => value !== null).length).toBeGreaterThan(
      0
    );
    for (const [index, value] of expected.entries()) {
      if (value === null) expect(actual[index], `bar ${index}`).toBeNaN();
      else expect(actual[index], `bar ${index}`).toBeCloseTo(value, 9);
    }
  });

  it("is 0 on flat bars and matches a hand case", () => {
    const flat = Float64Array.of(5, 5, 5);
    expect(
      nanToNull(
        averageDirectionalIndex(
          { c: flat, h: flat, l: flat, o: flat, t: Float64Array.of(0, 1, 2) },
          1
        )
      )
    ).toEqual([null, 0, 0]);
    const bars = {
      c: Float64Array.of(9, 11, 12, 11, 13),
      h: Float64Array.of(10, 12, 13, 12, 14),
      l: Float64Array.of(8, 9, 11, 10, 11),
      o: Float64Array.of(9, 11, 12, 11, 13),
      t: Float64Array.of(0, 1, 2, 3, 4),
    };
    // Same bars as the chart hand case: ADX(2) = [-, -, -, 50, (50 + 200/3) / 2].
    expect(nanToNull(averageDirectionalIndex(bars, 2))).toEqual([
      null,
      null,
      null,
      50,
      Math.round(((50 + 200 / 3) / 2) * 1e6) / 1e6,
    ]);
  });
});

describe("rvol", () => {
  // January dates: New York is UTC-5, so 09:30 New York is 14:30 UTC.
  const at = (day: number, hour: number, minute: number) =>
    Date.UTC(2024, 0, day, hour, minute);

  it("matches the shared intraday hand case", () => {
    const t = Float64Array.of(
      at(2, 14, 30),
      at(2, 14, 35),
      at(3, 14, 30),
      at(3, 14, 35),
      at(4, 14, 30),
      at(4, 14, 35)
    );
    const v = Float64Array.of(10, 20, 30, 10, 20, 40);
    expect(nanToNull(relativeVolumeAtTime(t, v, 2))).toEqual([
      null,
      null,
      null,
      null,
      1,
      Math.round((60 / 35) * 1e6) / 1e6,
    ]);
  });

  it("uses the last earlier slot, 0 before any bar, and NaN on a zero mean", () => {
    const t = Float64Array.of(
      at(2, 14, 30),
      at(2, 14, 35),
      at(3, 14, 30),
      at(3, 14, 35),
      at(4, 14, 25),
      at(4, 14, 32)
    );
    const v = Float64Array.of(10, 20, 30, 10, 5, 15);
    // 09:25 has no earlier bar in D1 or D2 (mean 0); 09:32 uses the 09:30 totals (10, 30).
    expect(nanToNull(relativeVolumeAtTime(t, v, 2))).toEqual([
      null,
      null,
      null,
      null,
      null,
      1,
    ]);
  });

  it("keeps one New York date together across UTC midnight", () => {
    // 23:30 and 00:30 UTC are 18:30 and 19:30 on the same New York date.
    const t = Float64Array.of(
      at(2, 23, 30),
      at(3, 0, 30),
      at(3, 23, 30),
      at(4, 0, 30),
      at(4, 23, 30),
      at(5, 0, 30)
    );
    const v = Float64Array.of(10, 20, 30, 10, 20, 40);
    expect(nanToNull(relativeVolumeAtTime(t, v, 2))).toEqual([
      null,
      null,
      null,
      null,
      1,
      Math.round((60 / 35) * 1e6) / 1e6,
    ]);
  });

  it("equals volume over the mean of previous volumes on daily bars", () => {
    const t = Float64Array.from({ length: 4 }, (_, index) =>
      at(2 + index, 0, 0)
    );
    expect(
      nanToNull(relativeVolumeAtTime(t, Float64Array.of(10, 30, 20, 50), 2))
    ).toEqual([null, null, 1, 2]);
  });

  it("follows daylight saving time in New York on intraday bars", () => {
    // 2024-03-10 New York moves to UTC-4: 09:30 is 14:30 UTC before and 13:30 UTC after.
    const t = Float64Array.of(
      Date.UTC(2024, 2, 8, 14, 30),
      Date.UTC(2024, 2, 8, 15, 30),
      Date.UTC(2024, 2, 11, 13, 30),
      Date.UTC(2024, 2, 11, 14, 30)
    );
    expect(
      nanToNull(relativeVolumeAtTime(t, Float64Array.of(10, 10, 30, 10), 1))
    ).toEqual([null, null, 3, 2]);
  });

  it.each([
    ["UTC midnight", 0],
    ["21:00 UTC", 21],
  ])(
    "is 1 on constant-volume daily bars at %s across the November change",
    (_, hour) => {
      const t = Float64Array.from({ length: 60 }, (_, index) =>
        Date.UTC(2024, 9, 1 + index, hour)
      );
      const values = nanToNull(
        relativeVolumeAtTime(t, new Float64Array(60).fill(500), 20)
      );
      expect(values.slice(0, 20)).toEqual(new Array(20).fill(null));
      expect(values.slice(20)).toEqual(new Array(40).fill(1));
    }
  );
});

describe("runStrategyDefinition costs", () => {
  it("passes a cost profile to the engine", () => {
    const profile = Object.values(COST_PROFILE_PRESETS)[0];
    if (profile === undefined) throw new Error("no cost profile");
    const result = runStrategyDefinition(wave(300), smaCross(10, 30), 0, {
      capital: 100_000,
      profile,
    });
    expect(result.trades.length).toBeGreaterThan(0);
    expect(result.trades[0]?.costs).toBeDefined();
  });
});

describe("offset and new indicators in definitions", () => {
  const rows = (closes: number[], volumes?: number[]): BarColumns => ({
    c: Float64Array.from(closes),
    h: Float64Array.from(closes, (close) => close + 1),
    l: Float64Array.from(closes, (close) => close - 1),
    o: Float64Array.from(closes),
    t: Float64Array.from(closes, (_, index) => index * DAY_MS),
    ...(volumes === undefined ? {} : { v: Float64Array.from(volumes) }),
  });
  const signals = (bars: BarColumns, input: StrategyDefinitionInput["entry"]) =>
    Array.from(
      compileStrategy(bars, define({ entry: input, name: "x", version: 1 }))
        .signals
    );

  it("reads a price series bars ago and caches by offset", () => {
    const close = { field: "close", type: "price" } as const;
    const ago = { field: "close", offset: 1, type: "price" } as const;
    expect(
      signals(rows([1, 2, 3, 2, 4]), {
        all: [
          { left: close, op: ">", right: ago },
          { left: close, op: ">=", right: ago },
        ],
      })
    ).toEqual([0, 1, 1, 0, 1]);
    expect(
      signals(rows([1, 2, 3, 2, 4]), {
        all: [
          { left: close, op: "crossesAbove", right: ago },
          {
            left: close,
            op: ">",
            right: { field: "close", offset: 1000, type: "price" },
          },
        ],
      })
    ).toEqual([0, 0, 0, 0, 0]);
    expect(
      signals(rows([1, 2, 3, 2, 4]), {
        all: [{ left: close, op: "crossesAbove", right: ago }],
      })
    ).toEqual([0, 1, 0, 0, 1]);
  });

  it("expresses ADX above a level and ADX falling over bars", () => {
    const bars = wave(200);
    const adx = { length: 14, name: "adx", type: "indicator" } as const;
    const adxAgo = { ...adx, offset: 5 } as const;
    const series = averageDirectionalIndex(bars, 14);
    const above = signals(bars, {
      all: [{ left: adx, op: ">", right: { type: "const", value: 20 } }],
    });
    expect(above).toEqual(Array.from(series, (value) => (value > 20 ? 1 : 0)));
    const falling = signals(bars, {
      all: [
        { left: adx, op: "<", right: adxAgo },
        { left: adxAgo, op: ">", right: { type: "const", value: 0 } },
      ],
    });
    expect(falling).toEqual(
      Array.from(series, (value, index) =>
        index >= 5 && value < (series[index - 5] as number) ? 1 : 0
      )
    );
    expect(falling.some((value) => value === 1)).toBe(true);
  });

  it("expresses a z-score stretch and a volatility ceiling", () => {
    const bars = wave(200);
    const z = { length: 20, name: "zscore", type: "indicator" } as const;
    const vol = { length: 10, name: "realizedVol", type: "indicator" } as const;
    const zSeries = rollingZScore(bars.c, 20);
    const volSeries = realizedVolatility(bars.c, 10);
    const entry = signals(bars, {
      all: [
        { left: z, op: "<", right: { type: "const", value: -1 } },
        { left: vol, op: "<", right: { type: "const", value: 50 } },
      ],
    });
    expect(entry).toEqual(
      Array.from(zSeries, (value, index) =>
        value < -1 && (volSeries[index] as number) < 50 ? 1 : 0
      )
    );
    expect(entry.some((value) => value === 1)).toBe(true);
  });

  it("runs rvol from bar volume and rejects bars without volume", () => {
    const rvol = { length: 2, name: "rvol", type: "indicator" } as const;
    const entry: StrategyDefinitionInput["entry"] = {
      all: [{ left: rvol, op: ">=", right: { type: "const", value: 1 } }],
    };
    expect(signals(rows([1, 1, 1, 1], [10, 30, 20, 50]), entry)).toEqual([
      0, 0, 1, 1,
    ]);
    expect(() => signals(rows([1, 1, 1, 1]), entry)).toThrow(
      InstantBacktestInputError
    );
  });
});

describe("sector quadrant filters", () => {
  // Entry on every bar with close > 0; no exit, so the first allowed bar is the only entry.
  const filtered = (timeframe: "daily" | "weekly" = "weekly") =>
    define({
      entry: {
        all: [
          {
            left: { field: "close", type: "price" },
            op: ">",
            right: { type: "const", value: 0 },
          },
        ],
      },
      filters: [
        {
          quadrants: ["leading", "improving"],
          sector: "XLK",
          timeframe,
          type: "sectorQuadrant",
        },
      ],
      name: "Filtered",
      version: 1,
    });
  const daily = wave(10); // 1970-01-01 to 1970-01-10
  const signalsOf = (
    bars: BarColumns,
    points: readonly SectorQuadrantPoint[]
  ) =>
    Array.from(
      compileStrategy(bars, filtered(), { "XLK:weekly": points }).signals
    );

  it("blocks entries on a lagging week and allows them on a leading week, as of each bar", () => {
    expect(
      signalsOf(daily, [
        { date: "1970-01-02", quadrant: "lagging" },
        { date: "1970-01-05", quadrant: "leading" },
        { date: "1970-01-08", quadrant: "weakening" },
      ])
    ).toEqual([0, 0, 0, 0, 1, 1, 1, 0, 0, 0]);
  });

  it("ignores points dated after the bar (no lookahead) and fails closed before any point", () => {
    expect(
      signalsOf(daily, [{ date: "1970-01-20", quadrant: "leading" }])
    ).toEqual(Array.from({ length: 10 }, () => 0));
  });

  it("uses only earlier dates for intraday bars", () => {
    const hourly = wave(30, HOUR_MS); // 1970-01-01 00:00 to 1970-01-02 05:00
    const signals = signalsOf(hourly, [
      { date: "1970-01-01", quadrant: "leading" },
    ]);
    expect(signals.slice(0, 24).every((value) => value === 0)).toBe(true);
    expect(signals.slice(24).every((value) => value === 1)).toBe(true);
  });

  it("does not block exits", () => {
    const definition = define({
      ...filtered(),
      exit: {
        any: [
          {
            left: { field: "close", type: "price" },
            op: ">",
            right: { type: "const", value: 0 },
          },
        ],
      },
    });
    const compiled = compileStrategy(daily, definition, {
      "XLK:weekly": [{ date: "1970-01-01", quadrant: "lagging" }],
    });
    expect(Array.from(compiled.signals)).toEqual(
      Array.from({ length: 10 }, () => -1)
    );
  });

  it("throws a typed error when the series is missing", () => {
    expect(() => runStrategyDefinition(daily, filtered("daily"), 0)).toThrow(
      new SectorQuadrantDataError("XLK", "daily")
    );
    expect(() => compileStrategy(daily, filtered(), {})).toThrow(
      "Sector quadrant series for XLK (weekly) was not loaded; check the sector or reload the data"
    );
    try {
      compileStrategy(daily, filtered(), {});
    } catch (error) {
      expect(error).toBeInstanceOf(InstantBacktestInputError);
      expect(error).toBeInstanceOf(SectorQuadrantDataError);
    }
  });

  it("runs a filtered definition with series", () => {
    const run = runStrategyDefinition(daily, filtered(), 0, undefined, {
      "XLK:weekly": [{ date: "1970-01-03", quadrant: "improving" }],
    });
    expect(run.trades.length).toBe(1);
  });
});

/** Weekday YYYY-MM-DD dates from `from` to `to`, inclusive, without `skip`. */
const weekdayDates = (
  from: string,
  to: string,
  skip: readonly string[] = []
): string[] => {
  const dates: string[] = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= end; t += DAY_MS) {
    const date = new Date(t).toISOString().slice(0, 10);
    const day = new Date(t).getUTCDay();
    if (day !== 0 && day !== 6 && !skip.includes(date)) dates.push(date);
  }
  return dates;
};

/** Daily bars dated `dates` (close 100, 101, ...), or `hours` bars on each date. */
const barsOn = (dates: readonly string[], hours = 0): BarColumns => {
  const t = Float64Array.from(
    dates.flatMap((date) =>
      hours === 0
        ? [Date.parse(`${date}T00:00:00Z`)]
        : Array.from(
            { length: hours },
            (_, hour) => Date.parse(`${date}T00:00:00Z`) + hour * HOUR_MS
          )
    )
  );
  const c = Float64Array.from(t, (_, index) => 100 + index);
  return {
    c,
    h: c.map((value) => value + 1),
    l: c.map((value) => value - 1),
    o: c,
    t,
  };
};

const closeAbove = (value: number) => ({
  left: { field: "close" as const, type: "price" as const },
  op: ">" as const,
  right: { type: "const" as const, value },
});

/** Entry on every bar, so the signals are the filter mask. */
const filtered = (...filters: unknown[]): StrategyDefinition =>
  define({
    entry: { all: [closeAbove(0)] },
    filters,
    name: "Filtered",
    version: 1,
  } as StrategyDefinitionInput);

const maskOf = (
  bars: BarColumns,
  filter: unknown,
  context?: StrategySeriesContext,
  symbol?: string
): number[] =>
  Array.from(
    compileStrategy(
      bars,
      filtered(filter),
      undefined,
      context === undefined
        ? undefined
        : { context, ...(symbol === undefined ? {} : { symbol }) }
    ).signals
  );

const ones = (size: number, at: readonly number[]): number[] =>
  Array.from({ length: size }, (_, index) => (at.includes(index) ? 1 : 0));

const byDate = (
  dates: readonly string[],
  values: readonly number[]
): Record<string, number> =>
  Object.fromEntries(
    dates.map((date, index) => [date, values[index] as number])
  );

describe("ivRank filter", () => {
  it("ranks each value in the window ending at it, NaN when flat", () => {
    expect(
      nanToNull(ivRankSeries(Float64Array.from([1, 3, 2, 2, 2, 2, 5]), 3))
    ).toEqual([null, null, 50, 0, null, null, 100]);
  });

  // VXN (the QQQ index) rises 0..21, then 10, 5, 30. Rank over 20 values: 100 at 19 to 21,
  // 38.9 at 22, 5.9 at 23, 100 at 24. The bars skip date 20.
  const dates = weekdayDates("2024-01-01", "2024-02-02");
  const vxn = byDate(dates, [
    ...Array.from({ length: 22 }, (_, index) => index),
    10,
    5,
    30,
  ]);
  const bars = barsOn(dates.filter((_, index) => index !== 20));

  it("passes on bars whose index rank is inside the bounds", () => {
    expect(dates.length).toBe(25);
    expect(
      maskOf(bars, { length: 20, min: 50, type: "ivRank" }, { VXN: vxn }, "QQQ")
    ).toEqual(ones(24, [19, 20, 23]));
    expect(
      maskOf(bars, { length: 20, max: 10, type: "ivRank" }, { VXN: vxn }, "QQQ")
    ).toEqual(ones(24, [22]));
    expect(
      maskOf(
        bars,
        { length: 20, max: 40, min: 30, type: "ivRank" },
        { VXN: vxn },
        "QQQ"
      )
    ).toEqual(ones(24, [21]));
  });

  it("uses the previous date's rank for intraday bars", () => {
    const hourly = barsOn([dates[21] as string, dates[24] as string], 24);
    expect(
      maskOf(
        hourly,
        { length: 20, max: 10, type: "ivRank" },
        { VXN: vxn },
        "QQQ"
      )
    ).toEqual([...ones(24, []), ...Array.from({ length: 24 }, () => 1)]);
  });

  it("needs the traded symbol, its index and the index series", () => {
    const filter = { length: 20, min: 50, type: "ivRank" };
    expect(() => maskOf(bars, filter)).toThrow(
      "ivRank needs the traded symbol"
    );
    expect(() => maskOf(bars, filter, {}, "toString")).toThrow(
      "ivRank has no implied-volatility index for toString"
    );
    expect(() => maskOf(bars, filter, { VXN: vxn }, "SPY")).toThrow(
      new StrategySeriesDataError("VIX")
    );
    const error = new StrategySeriesDataError("VIX");
    expect(error).toBeInstanceOf(InstantBacktestInputError);
    expect(error.name).toBe("StrategySeriesDataError");
  });
});

describe("vixTermStructure and volRegime filters", () => {
  const dates = weekdayDates("2024-01-01", "2024-01-08");
  const [d0, d1, d2, d3, d4, d5] = dates as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const bars = barsOn(dates);
  // Ratios: d0 1, d1 0.9, d3 1.2. None on d2 (VIX3M 0), d4 (no VIX3M) and d5 (no VIX).
  const context: StrategySeriesContext = {
    VIX: { [d0]: 20, [d1]: 18, [d2]: 15, [d3]: 30, [d4]: 16 },
    VIX3M: {
      "2023-12-29": 10,
      [d0]: 20,
      [d1]: 20,
      [d2]: 0,
      [d3]: 25,
      [d4]: Number.NaN,
      [d5]: 20,
    },
  };

  it("passes on bar dates whose VIX / VIX3M is inside the bounds, without carrying values", () => {
    expect(
      maskOf(bars, { maxRatio: 1, type: "vixTermStructure" }, context)
    ).toEqual([1, 1, 0, 0, 0, 0]);
    expect(
      maskOf(bars, { minRatio: 1.1, type: "vixTermStructure" }, context)
    ).toEqual([0, 0, 0, 1, 0, 0]);
    expect(() =>
      maskOf(bars, { maxRatio: 1, type: "vixTermStructure" }, { VIX: {} })
    ).toThrow(
      "Series VIX3M was not loaded; check the symbol or reload the data"
    );
  });

  it("needs VIX, the term ratio and the SPY trend together", () => {
    // SPY 10 11 12 11 13 14: above its 3-day average on d2, d4 and d5.
    const regime: StrategySeriesContext = {
      SPY: byDate(dates, [10, 11, 12, 11, 13, 14]),
      VIX: byDate(dates, [15, 15, 15, 15, 15, 25]),
      VIX3M: byDate(dates, [16, 16, 16, 16, 14, 16]),
    };
    expect(
      maskOf(
        bars,
        { maxTermRatio: 1, maxVix: 20, trendLength: 3, type: "volRegime" },
        regime
      )
    ).toEqual([0, 0, 1, 0, 0, 0]);
    expect(
      maskOf(bars, { maxTermRatio: 1, maxVix: 20, type: "volRegime" }, regime)
    ).toEqual([0, 0, 0, 0, 0, 0]);
    expect(() =>
      maskOf(
        bars,
        { maxTermRatio: 1, maxVix: 20, type: "volRegime" },
        { VIX: { [d0]: 15 }, VIX3M: {} }
      )
    ).toThrow("Series SPY was not loaded; check the symbol or reload the data");
  });
});

describe("calendarWindow filter", () => {
  // Spring 2019 from 6 March: Good Friday on the April expiration (19 April) and Memorial Day.
  const dates = weekdayDates("2019-03-06", "2019-05-30", [
    "2019-04-19",
    "2019-05-27",
  ]);
  const bars = barsOn(dates);
  const passing = (filter: unknown, on = bars, list = dates) =>
    maskOf(on, filter)
      .map((value, index) => (value === 1 ? list[index] : undefined))
      .filter((date) => date !== undefined);

  it("passes the last and first trading days around each month end", () => {
    // 6 March is the 4th trading day of March (1, 4 and 5 March have no bars but are weekdays
    // before the first bar); 31 May (after the last bar) counts as a trading day.
    expect(
      passing({
        fromDay: -2,
        toDay: 3,
        type: "calendarWindow",
        window: "turnOfMonth",
      })
    ).toEqual([
      "2019-03-28",
      "2019-03-29",
      "2019-04-01",
      "2019-04-02",
      "2019-04-03",
      "2019-04-29",
      "2019-04-30",
      "2019-05-01",
      "2019-05-02",
      "2019-05-03",
      "2019-05-30",
    ]);
  });

  it("passes the opex week from the prior trading day, with a holiday expiration moved earlier", () => {
    expect(passing({ type: "calendarWindow", window: "opexWeek" })).toEqual([
      "2019-03-08",
      "2019-03-11",
      "2019-03-12",
      "2019-03-13",
      "2019-03-14",
      "2019-03-15",
      "2019-04-12",
      "2019-04-15",
      "2019-04-16",
      "2019-04-17",
      "2019-04-18",
      "2019-05-10",
      "2019-05-13",
      "2019-05-14",
      "2019-05-15",
      "2019-05-16",
      "2019-05-17",
    ]);
    // Bars from Tuesday of the opex week: the window opens on Friday 8 March, before the bars.
    const late = weekdayDates("2019-03-12", "2019-03-20");
    expect(
      passing(
        { type: "calendarWindow", window: "opexWeek" },
        barsOn(late),
        late
      )
    ).toEqual(["2019-03-12", "2019-03-13", "2019-03-14", "2019-03-15"]);
  });

  it("passes listed months and works on intraday bars", () => {
    const april = passing({
      months: [4],
      type: "calendarWindow",
      window: "months",
    });
    expect(april.length).toBe(21);
    expect(april.every((date) => date?.startsWith("2019-04"))).toBe(true);
    // Intraday bars are refused, whatever the window: the UTC date is not the session.
    const hourly = barsOn(["2019-03-29", "2019-04-01"], 2);
    for (const window of ["months", "opexWeek"] as const) {
      const filter =
        window === "months"
          ? { months: [4], type: "calendarWindow", window }
          : { type: "calendarWindow", window };
      expect(() => maskOf(hourly, filter)).toThrow(
        new StrategyUnsupportedError(STRATEGY_CALENDAR_INTRADAY_REFUSAL)
      );
    }
  });

  it("takes trading days from the NYSE holiday rules, not from the bars", () => {
    // No bars on 1, 4 and 5 March or around the holiday: the rules still count them. A bar on a
    // Saturday or on Good Friday is outside the turn-of-month and opex windows.
    const sparse = ["2019-04-15", "2019-04-18", "2019-04-19", "2019-04-20"];
    expect(
      maskOf(barsOn(sparse), { type: "calendarWindow", window: "opexWeek" })
    ).toEqual([1, 1, 0, 0]);
    const monthEnd = ["2019-03-29", "2019-03-30", "2019-04-01", "2019-04-02"];
    expect(
      maskOf(barsOn(monthEnd), {
        fromDay: -1,
        toDay: 1,
        type: "calendarWindow",
        window: "turnOfMonth",
      })
    ).toEqual([1, 0, 1, 0]);
  });

  it("knows the NYSE holiday rules", () => {
    const iso = (year: number) =>
      [...nyseHolidays(year)]
        .sort((a, b) => a - b)
        .map((day) => new Date(day * DAY_MS).toISOString().slice(0, 10));
    // 2021: New Year on a Friday; 2022 New Year is a Saturday, so 31 Dec 2021 trades.
    expect(iso(2021)).toEqual([
      "2021-01-01",
      "2021-01-18",
      "2021-02-15",
      "2021-04-02",
      "2021-05-31",
      "2021-07-05",
      "2021-09-06",
      "2021-11-25",
      "2021-12-24",
    ]);
    expect(iso(2022)).toContain("2022-06-20");
    expect(iso(2022)).not.toContain("2021-12-31");
    expect(iso(2023)).toContain("2023-01-02");
    expect(iso(2027)).toContain("2027-06-18");
    expect(nyseHolidays(2021)).toBe(nyseHolidays(2021));
    expect(isNyseTradingDay(Date.parse("2021-12-31") / DAY_MS)).toBe(true);
    expect(isNyseTradingDay(Date.parse("2021-07-05") / DAY_MS)).toBe(false);
    expect(isNyseTradingDay(Date.parse("2021-07-03") / DAY_MS)).toBe(false);
    // Special closures: September 11, Sandy, days of mourning.
    for (const date of NYSE_SPECIAL_CLOSURES)
      expect(isNyseTradingDay(Date.parse(date) / DAY_MS)).toBe(false);
    expect(iso(2012)).toEqual(
      expect.arrayContaining(["2012-10-29", "2012-10-30"])
    );
    expect(iso(2001).filter((date) => date.startsWith("2001-09"))).toEqual([
      "2001-09-03",
      "2001-09-11",
      "2001-09-12",
      "2001-09-13",
      "2001-09-14",
    ]);
    expect(isNyseTradingDay(Date.parse("2018-12-04") / DAY_MS)).toBe(true);
  });
});

describe("series filter", () => {
  const dates = weekdayDates("2024-01-08", "2024-01-15");
  const [d0, d1, d2, d3, d4] = dates as [
    string,
    string,
    string,
    string,
    string,
  ];
  const bars = barsOn(dates);
  const seriesFilter = (condition: unknown, series = "GC=F") => ({
    condition,
    series,
    type: "series",
  });

  it("carries a value at most five trading days (bar dates), daily and intraday", () => {
    const days = weekdayDates("2024-01-08", "2024-01-22");
    const above = seriesFilter(closeAbove(100));
    const context = {
      "GC=F": { [days[0] as string]: 101, [days[8] as string]: 102 },
    };
    expect(STRATEGY_SERIES_MAX_FILL_DAYS).toBe(5);
    expect(maskOf(barsOn(days), above, context)).toEqual([
      1, 1, 1, 1, 1, 1, 0, 0, 1, 1, 1,
    ]);
    // Intraday: the value of day 0 is usable from day 1 on, for 5 more bar dates.
    expect(maskOf(barsOn(days.slice(0, 8), 2), above, context)).toEqual([
      0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0,
    ]);
  });

  it("compares the latest series value on or before each bar date", () => {
    // No value on d1 (d0 carries) and a Saturday value for Monday d5.
    const context = {
      "GC=F": {
        "2024-01-05": 101,
        "2024-01-13": 103,
        [d0]: 99,
        [d2]: 102,
      },
    };
    expect(maskOf(bars, seriesFilter(closeAbove(100)), context)).toEqual([
      0, 0, 1, 1, 1, 1,
    ]);
    expect(
      maskOf(bars, seriesFilter(closeAbove(100)), { "GC=F": { [d2]: 101 } })
    ).toEqual([0, 0, 1, 1, 1, 1]);
  });

  it("evaluates indicators on the series dates and crosses on the bars", () => {
    const context = {
      "ES=F": byDate([d0, d1, d2, d3, d4], [99, 101, 102, 99, 101]),
    };
    expect(
      maskOf(
        bars,
        seriesFilter({ ...closeAbove(100), op: "crossesAbove" }, "ES=F"),
        context
      )
    ).toEqual([0, 1, 0, 0, 1, 0]);
    // sma(2) of 99 101 102 99 101 = -, 100, 101.5, 100.5, 100.
    expect(
      maskOf(
        bars,
        seriesFilter(
          {
            left: { length: 2, name: "sma", type: "indicator" },
            op: ">=",
            right: { type: "const", value: 100.5 },
          },
          "ES=F"
        ),
        context
      )
    ).toEqual([0, 0, 1, 1, 0, 0]);
  });

  it("uses only earlier dates for intraday bars", () => {
    expect(
      maskOf(barsOn([d1, d2], 2), seriesFilter(closeAbove(100)), {
        "GC=F": { [d0]: 101, [d1]: 99 },
      })
    ).toEqual([1, 1, 0, 0]);
  });

  it("blocks every entry when the series has no values, and rejects bad input", () => {
    const sma = seriesFilter({
      left: { length: 50, name: "sma", type: "indicator" },
      op: ">",
      right: { type: "const", value: 0 },
    });
    expect(maskOf(bars, sma, { "GC=F": { [d0]: Number.NaN } })).toEqual(
      ones(6, [])
    );
    expect(() => maskOf(bars, sma, { "GC=F": { [d0]: 1 } })).toThrow(
      "sma length 50 is longer than the 1 bars"
    );
    expect(() =>
      maskOf(bars, seriesFilter(closeAbove(1)), { "GC=F": { "2024-1-8": 1 } })
    ).toThrow("Series GC=F has a date that is not YYYY-MM-DD: 2024-1-8");
    expect(() => maskOf(bars, seriesFilter(closeAbove(1)), {})).toThrow(
      new StrategySeriesDataError("GC=F")
    );
    expect(() =>
      compileStrategy(bars, filtered(seriesFilter(closeAbove(1))))
    ).toThrow(new StrategySeriesDataError("GC=F"));
  });
});

describe("filters with exits, runs and the options block", () => {
  const dates = weekdayDates("2024-01-01", "2024-01-12");
  const bars = barsOn(dates);
  const options = {
    dte: { min: 21, target: 45 },
    maxLossPct: 2,
    shortDelta: 0.2,
    structure: "putCreditVertical" as const,
    widthSigma: 0.5,
  };
  const definition = define({
    entry: { all: [closeAbove(0)] },
    exit: { any: [closeAbove(104)] },
    filters: [
      { months: [2], type: "calendarWindow", window: "months" },
      {
        condition: closeAbove(0),
        series: "VIX",
        type: "series",
      },
    ],
    name: "Options",
    options,
    version: 1,
  });

  it("never blocks exits and hands the options block to the runner unchanged", () => {
    const compiled = compileStrategy(bars, definition, undefined, {
      context: {
        VIX: byDate(
          dates,
          dates.map(() => 15)
        ),
      },
    });
    expect(Array.from(compiled.signals)).toEqual([
      0, 0, 0, 0, 0, -1, -1, -1, -1, -1,
    ]);
    expect(compiled.options).toBe(definition.options);
    expect(compiled.options).toEqual(options);
    expect(
      "options" in
        compileStrategy(wave(60), define(STRATEGY_TEMPLATES.smaCross))
    ).toBe(false);
  });

  it("runs calendar filters on the server engine and refuses series filters there", () => {
    const run = runStrategyDefinition(
      bars,
      filtered({ months: [1], type: "calendarWindow", window: "months" }),
      0
    );
    expect(run.trades.length).toBe(1);
    const series = filtered({
      condition: closeAbove(14),
      series: "VIX",
      type: "series",
    });
    // A known timeframe is checked too: daily bars run as 1d and are refused as 1m.
    const calendar = filtered({
      type: "calendarWindow",
      window: "opexWeek",
    });
    expect(
      runStrategyDefinition(bars, calendar, 0, undefined, undefined, "1d")
        .equity
    ).toHaveLength(bars.c.length);
    expect(() =>
      runStrategyDefinition(bars, calendar, 0, undefined, undefined, "1m")
    ).toThrow(new StrategyUnsupportedError(STRATEGY_CALENDAR_INTRADAY_REFUSAL));
    expect(() => runStrategyDefinition(bars, series, 0)).toThrow(
      "STRATEGY_SERIES_FILTERS_UNSUPPORTED: the series filters need daily series"
    );
    // Research runners compile it with their context.
    expect(
      Array.from(
        compileStrategy(bars, series, undefined, {
          context: {
            VIX: byDate(
              dates,
              dates.map(() => 15)
            ),
          },
        }).signals
      )
    ).toEqual(dates.map(() => 1));
  });
});

describe("engine refusals", () => {
  const options = {
    dte: { min: 21, target: 45 },
    maxLossPct: 2,
    structure: "putCreditVertical" as const,
    widthSigma: 0.5,
  };

  it("never runs an options block as an equity strategy, but still compiles it", () => {
    const definition = define({ ...STRATEGY_TEMPLATES.smaCross, options });
    expect(() => runStrategyDefinition(wave(60), definition, 0)).toThrow(
      new StrategyUnsupportedError(STRATEGY_OPTIONS_REFUSAL)
    );
    try {
      runStrategyDefinition(wave(60), definition, 0);
    } catch (error) {
      expect(error).toBeInstanceOf(InstantBacktestInputError);
      expect((error as StrategyUnsupportedError).code).toBe(
        "STRATEGY_OPTIONS_UNSUPPORTED"
      );
      expect((error as Error).name).toBe("StrategyUnsupportedError");
    }
    expect(compileStrategy(wave(60), definition).options).toEqual(options);
  });

  it("asserts that the server engines can run a definition", () => {
    expect(() =>
      assertServerRunnable({
        filters: [{ type: "calendarWindow", window: "opexWeek" }],
      })
    ).not.toThrow();
    expect(() =>
      assertServerRunnable({
        filters: [
          { maxTermRatio: 1, maxVix: 20, trendLength: 200, type: "volRegime" },
        ],
      })
    ).toThrow(
      "STRATEGY_SERIES_FILTERS_UNSUPPORTED: the volRegime filters need daily series"
    );
    expect(() => assertServerRunnable({ options })).toThrow(
      STRATEGY_OPTIONS_REFUSAL.message
    );
  });
});

describe("indicator timeframe 1d", () => {
  // Five session days (17:00 New York, 22:00 UTC in January) of three bars each: 22:00 UTC the
  // evening before, 10:00 UTC and 21:00 UTC.
  const dayHigh = [12, 15, 11, 14, 13];
  const dayLow = [8, 9, 7, 10, 6];
  const dayClose = [10, 14, 8, 12, 9];
  const dailyBars = (volume = false): BarColumns => {
    const t: number[] = [];
    const o: number[] = [];
    const h: number[] = [];
    const l: number[] = [];
    const c: number[] = [];
    for (let day = 0; day < 5; day += 1) {
      const date = Date.UTC(2024, 0, 2 + day);
      const high = dayHigh[day] as number;
      const low = dayLow[day] as number;
      const close = dayClose[day] as number;
      t.push(date - 2 * HOUR_MS, date + 10 * HOUR_MS, date + 21 * HOUR_MS);
      o.push(close, close, close);
      h.push(high - 1, high, high - 1);
      l.push(low + 1, low + 1, low);
      c.push(low + 1, high - 1, close);
    }
    return {
      c: Float64Array.from(c),
      h: Float64Array.from(h),
      l: Float64Array.from(l),
      o: Float64Array.from(o),
      t: Float64Array.from(t),
      ...(volume ? { v: new Float64Array(t.length).fill(100) } : {}),
    };
  };
  const perBar = (perDay: readonly number[]) =>
    perDay.flatMap((value) => [value, value, value]);

  /**
   * Bars where `expr` equals `expected` (NaN: not available). The open column carries the expected
   * values; the daily indicators below do not read the open.
   */
  const equalBars = (
    bars: BarColumns,
    expr: Record<string, unknown>,
    expected: readonly number[]
  ) => {
    const probe = {
      ...bars,
      o: Float64Array.from(expected, (value) =>
        Number.isNaN(value) ? -1 : value
      ),
    };
    const open = { field: "open", type: "price" } as const;
    const { signals } = compileStrategy(
      probe,
      define({
        entry: {
          all: [
            { left: expr, op: ">=", right: open },
            { left: expr, op: "<=", right: open },
          ],
        },
        name: "probe",
        version: 1,
      } as StrategyDefinitionInput)
    );
    return Array.from(signals);
  };
  const availableAt = (expected: readonly number[]) =>
    expected.map((value) => (Number.isNaN(value) ? 0 : 1));
  const daily = (name: string, length: number, extra: object = {}) => ({
    length,
    name,
    timeframe: "1d",
    type: "indicator",
    ...extra,
  });

  it("reads highest and lowest at day D over the days before D", () => {
    const highest = perBar([Number.NaN, Number.NaN, 15, 15, 14]);
    const lowest = perBar([Number.NaN, Number.NaN, 8, 7, 7]);
    expect(
      equalBars(dailyBars(), daily("highest", 2, { source: "high" }), highest)
    ).toEqual(availableAt(highest));
    expect(
      equalBars(dailyBars(true), daily("lowest", 2, { source: "low" }), lowest)
    ).toEqual(availableAt(lowest));
  });

  it("reads every other indicator at day D - 1, NaN on the first day", () => {
    const previousClose = perBar([Number.NaN, 10, 14, 8, 12]);
    const mean = perBar([Number.NaN, Number.NaN, 12, 11, 10]);
    expect(equalBars(dailyBars(), daily("sma", 1), previousClose)).toEqual(
      availableAt(previousClose)
    );
    expect(equalBars(dailyBars(), daily("sma", 2), mean)).toEqual(
      availableAt(mean)
    );
  });

  it("applies the offset in signal bars after the daily mapping", () => {
    const shifted = [Number.NaN, ...perBar([Number.NaN, 10, 14, 8, 12])].slice(
      0,
      15
    );
    expect(
      equalBars(dailyBars(), daily("sma", 1, { offset: 1 }), shifted)
    ).toEqual(availableAt(shifted));
  });

  it("reuses the daily bars and one series per indicator across conditions", () => {
    const bars = dailyBars();
    const expr = daily("sma", 1);
    const { signals } = compileStrategy(
      bars,
      define({
        entry: {
          all: [
            { left: expr, op: ">", right: { type: "const", value: 9 } },
            { left: expr, op: "<", right: { type: "const", value: 13 } },
            {
              left: daily("highest", 1, { source: "high" }),
              op: ">",
              right: { type: "const", value: 0 },
            },
          ],
        },
        name: "twice",
        version: 1,
      } as StrategyDefinitionInput)
    );
    expect(Array.from(signals)).toEqual(perBar([0, 1, 0, 0, 1]));
  });

  it("starts a session day at 17:00 New York in summer and winter", () => {
    const pair = (date: number): BarColumns => ({
      c: Float64Array.from([5, 6]),
      h: Float64Array.from([5, 6]),
      l: Float64Array.from([5, 6]),
      o: Float64Array.from([5, 6]),
      t: Float64Array.from([date + 20 * HOUR_MS, date + 21 * HOUR_MS]),
    });
    // 21:00 UTC is 17:00 New York in July (a new day) and 16:00 in January (the same day).
    expect(
      equalBars(pair(Date.UTC(2024, 6, 1)), daily("sma", 1), [Number.NaN, 5])
    ).toEqual([0, 1]);
    expect(
      equalBars(pair(Date.UTC(2024, 0, 2)), daily("sma", 1), [
        Number.NaN,
        Number.NaN,
      ])
    ).toEqual([0, 0]);
  });

  it("checks the length against the daily bars, not the signal bars", () => {
    expect(() => equalBars(dailyBars(), daily("sma", 6), [])).toThrow(
      new InstantBacktestInputError(
        "sma length 6 is longer than the 5 daily bars"
      )
    );
  });
});

describe("breaks, oncePerLevel and entry.any", () => {
  const columnsOf = (open: readonly number[], close: readonly number[]) => ({
    c: Float64Array.from(close),
    h: Float64Array.from(close, (value, index) =>
      Math.max(value, open[index] as number)
    ),
    l: Float64Array.from(close, (value, index) =>
      Math.min(value, open[index] as number)
    ),
    o: Float64Array.from(open),
    t: Float64Array.from(close, (_, index) => index * DAY_MS),
  });
  const close = { field: "close", type: "price" } as const;
  const open = { field: "open", type: "price" } as const;
  const signalsOf = (bars: BarColumns, entry: object) =>
    Array.from(
      compileStrategy(
        bars,
        define({ entry, name: "events", version: 1 } as StrategyDefinitionInput)
      ).signals
    );
  const one = (condition: object) => ({ all: [condition] });

  // Close against open: the previous close is compared with the current open for breaks and with
  // the previous open for crosses.
  const levels = columnsOf([11, 9, 11, 13, 10, 9], [10, 10, 12, 12, 9, 8]);

  it("breaksAbove compares the previous left with the current right", () => {
    expect(
      signalsOf(levels, one({ left: close, op: "breaksAbove", right: open }))
    ).toEqual([0, 0, 1, 0, 0, 0]);
    expect(
      signalsOf(levels, one({ left: close, op: "crossesAbove", right: open }))
    ).toEqual([0, 1, 0, 0, 0, 0]);
  });

  it("breaksBelow mirrors it and never holds at bar 0", () => {
    expect(
      signalsOf(levels, one({ left: close, op: "breaksBelow", right: open }))
    ).toEqual([0, 0, 0, 0, 1, 1]);
  });

  it("never breaks on a NaN value", () => {
    const rising = columnsOf([1, 2, 3, 4], [1, 2, 3, 4]);
    const zero = { type: "const", value: 0 };
    // sma(2) is NaN at bar 0, so bar 1 has no previous value; the right side NaN blocks bar 1.
    expect(
      signalsOf(rising, one({ left: sma(2), op: "breaksAbove", right: zero }))
    ).toEqual([0, 0, 0, 0]);
    expect(
      signalsOf(rising, one({ left: close, op: "breaksBelow", right: sma(3) }))
    ).toEqual([0, 0, 0, 0]);
    expect(
      signalsOf(rising, one({ left: zero, op: "breaksBelow", right: sma(2) }))
    ).toEqual([0, 0, 0, 0]);
  });

  it("oncePerLevel drops a repeat at the same right value", () => {
    const bars = columnsOf(
      [10, 10, 10, 10, 12, 12, 12, 12],
      [9, 11, 9, 11, 9, 13, 9, 13]
    );
    const cross = { left: close, op: "crossesAbove", right: open };
    expect(signalsOf(bars, one(cross))).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
    expect(signalsOf(bars, one({ ...cross, oncePerLevel: true }))).toEqual([
      0, 1, 0, 0, 0, 1, 0, 0,
    ]);
    expect(
      signalsOf(bars, one({ ...cross, oncePerLevel: false, op: "breaksAbove" }))
    ).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
  });

  const ramp = columnsOf([1, 2, 3, 4, 5], [1, 2, 3, 4, 5]);
  const above = (value: number) => ({
    left: close,
    op: ">",
    right: { type: "const", value },
  });
  const below = (value: number) => ({
    left: close,
    op: "<",
    right: { type: "const", value },
  });

  it("entry.any holds when one of its conditions holds", () => {
    expect(signalsOf(ramp, { all: [], any: [above(3.5), below(1.5)] })).toEqual(
      [1, 0, 0, 1, 1]
    );
  });

  it("entry.any combines with entry.all", () => {
    expect(
      signalsOf(ramp, { all: [above(1.5)], any: [above(3.5), below(1.5)] })
    ).toEqual([0, 0, 0, 1, 1]);
    expect(signalsOf(ramp, { all: [above(1.5)], any: [] })).toEqual([
      0, 1, 1, 1, 1,
    ]);
  });
});

describe("management and maxLeverage", () => {
  const bars = wave(400);
  const base = {
    ...smaCross(5, 20),
    sizing: { mode: "riskPct", riskPct: 5 },
    stopLoss: { kind: "pct", pct: 2 },
  } as const;

  it("compiles breakevenR alone without a trail", () => {
    const compiled = compileStrategy(
      bars,
      define({ ...base, management: { breakevenR: 1.5 } })
    );
    expect(compiled.management).toStrictEqual({ breakevenR: 1.5 });
  });

  it("compiles a trail with the DSL ATR of the bars", () => {
    const compiled = compileStrategy(
      bars,
      define({
        ...base,
        management: { trail: { activateR: 1, length: 3, multiple: 2 } },
      })
    );
    expect(compiled.management).toStrictEqual({
      trail: { activateR: 1, atr: averageTrueRange(bars, 3), multiple: 2 },
    });
  });

  it("leaves management out without a management block", () => {
    expect("management" in compileStrategy(bars, define(base))).toBe(false);
  });

  it("runs the management and maxLeverage of the definition", () => {
    const definition = define({
      ...base,
      management: {
        breakevenR: 1,
        trail: { activateR: 0.5, length: 14, multiple: 1 },
      },
      sizing: { maxLeverage: 10, mode: "riskPct", riskPct: 5 },
    });
    const compiled = compileStrategy(bars, definition);
    const expected = runSignalBacktest(bars, compiled.signals, {
      costBps: 3,
      exits: compiled.exits,
      management: compiled.management as NonNullable<
        typeof compiled.management
      >,
      maxLeverage: 10,
      riskPct: 5,
      stopLossPct: 2,
      takeProfitPct: 0,
    });
    const result = runStrategyDefinition(bars, definition, 3);
    expect(result).toEqual(expected);
    expect(result.trades.length).toBeGreaterThan(0);
    const unmanaged = runStrategyDefinition(
      bars,
      define({ ...base, sizing: { mode: "riskPct", riskPct: 5 } }),
      3
    );
    expect(unmanaged.trades).not.toEqual(result.trades);
  });
});

describe("intraday sessions, session indicators, gates and volTarget", () => {
  const MINUTE_MS = 60_000;
  // Monday 2026-01-05 09:30 New York (EST, UTC-5).
  const NY_0930 = Date.UTC(2026, 0, 5, 14, 30);
  const intraday = {
    close: "11:30",
    entryFrom: "10:00",
    entryTo: "11:00",
    open: "09:30",
    timezone: "America/New_York",
  } as const;
  type Row = Readonly<{
    c: number;
    day: number;
    o?: number;
    slot: number;
    v?: number;
  }>;
  /** 30-minute bars: slot k of day d opens at 09:30 + 30k minutes; high/low = close ± 1. */
  const columns = (rows: readonly Row[], volume = true): BarColumns => {
    const c = Float64Array.from(rows, (row) => row.c);
    return {
      c,
      h: Float64Array.from(c, (close) => close + 1),
      l: Float64Array.from(c, (close) => close - 1),
      o: Float64Array.from(rows, (row) => row.o ?? row.c - 1),
      t: Float64Array.from(
        rows,
        (row) => NY_0930 + row.day * DAY_MS + row.slot * 30 * MINUTE_MS
      ),
      ...(volume ? { v: Float64Array.from(rows, (row) => row.v ?? 0) } : {}),
    };
  };
  /** Regular bars of one day from slot `from`, the first opening at `open`. */
  const sessionDay = (
    day: number,
    open: number,
    closes: readonly number[],
    slots: readonly number[] = closes.map((_, index) => index)
  ): Row[] =>
    closes.map((c, index) => ({
      c,
      day,
      slot: slots[index] as number,
      ...(index === 0 ? { o: open } : {}),
    }));
  const close = { field: "close", type: "price" } as const;
  const zero = { type: "const", value: 0 } as const;
  const vwap = { name: "vwap", type: "indicator" } as const;
  const near = (values: Float64Array | readonly number[]) =>
    Array.from(values, (value) =>
      Number.isNaN(value) ? null : Math.round(value * 1e9) / 1e9
    );
  const NaN4 = [Number.NaN, Number.NaN, Number.NaN, Number.NaN];

  // Day 2 has no 10:30 bar (slot 1).
  const fourDays = [
    ...sessionDay(0, 99, [100, 101, 102, 103]),
    ...sessionDay(1, 104, [105, 106, 107, 108]),
    ...sessionDay(2, 109, [110, 111, 112], [0, 2, 3]),
    ...sessionDay(3, 113, [114, 115, 116, 117]),
  ];

  describe("intradaySessions", () => {
    it("lays out regular bars, session days, last bars and day open/close", () => {
      const bars = columns([
        { c: 98, day: 0, slot: -1 },
        ...sessionDay(0, 99, [100, 101, 102, 103]),
        { c: 104, day: 0, slot: 4 },
        ...sessionDay(1, 109, [110, 111]),
      ]);
      const sessions = intradaySessions(bars, intraday);
      expect(sessions?.duration).toBe(30 * MINUTE_MS);
      expect(sessions?.openMs).toBe(570 * MINUTE_MS);
      // A bar closes 30 minutes after it opens (09:00 + 30 = 09:30).
      expect(Array.from(sessions?.closeMs ?? [])).toEqual(
        [570, 600, 630, 660, 690, 720, 600, 630].map((m) => m * MINUTE_MS)
      );
      // The 09:00 bar closes at 09:30 but opens before the session; the 11:30 bar closes after it.
      expect(Array.from(sessions?.session ?? [])).toEqual([
        -1, 0, 0, 0, 0, -1, 1, 1,
      ]);
      // Day 1 closes early (10:30): its last regular bar is the last bar of its session day.
      expect(Array.from(sessions?.last ?? [])).toEqual([
        0, 0, 0, 0, 1, 0, 0, 1,
      ]);
      expect(Array.from(sessions?.dayOpen ?? [])).toEqual([99, 109]);
      expect(Array.from(sessions?.dayClose ?? [])).toEqual([103, 111]);
    });

    it("takes the most common gap, the smaller on a tie, and ignores repeated times", () => {
      const tie = columns(sessionDay(0, 99, [100, 101, 102], [0, 1, 3]));
      expect(intradaySessions(tie, intraday)?.duration).toBe(30 * MINUTE_MS);
      const repeated = columns(
        sessionDay(0, 99, [100, 100, 101, 102], [0, 0, 2, 4])
      );
      expect(intradaySessions(repeated, intraday)?.duration).toBe(
        60 * MINUTE_MS
      );
    });

    it("has no session day when every bar is outside the session", () => {
      const sessions = intradaySessions(
        columns([
          { c: 100, day: 0, slot: 4 },
          { c: 101, day: 0, slot: 5 },
        ]),
        intraday
      );
      expect(Array.from(sessions?.session ?? [])).toEqual([-1, -1]);
      expect(Array.from(sessions?.last ?? [])).toEqual([0, 0]);
      expect(sessions?.dayOpen.length).toBe(0);
    });

    it("is undefined for daily bars (no two bars on one New York date)", () => {
      expect(intradaySessions(wave(5), intraday)).toBeUndefined();
    });
  });

  describe("vwap", () => {
    const rows: Row[] = [
      { c: 98, day: 0, slot: -1, v: 50 },
      { c: 100, day: 0, o: 99, slot: 0, v: 0 },
      { c: 101, day: 0, slot: 1, v: 10 },
      { c: 102, day: 0, slot: 2, v: 30 },
      { c: 103, day: 0, slot: 3, v: 0 },
      { c: 104, day: 0, slot: 4, v: 5 },
      { c: 110, day: 1, slot: 0, v: 5 },
    ];

    it("weights the typical price by volume from the first regular bar of each session day", () => {
      // Typical = (high + low + close) / 3 = close. Bar 1: no volume yet, the mean typical (100);
      // bar 2: 101 × 10 / 10; bar 3: (1010 + 102 × 30) / 40 = 101.75; bar 4 adds no volume.
      expect(
        near(sessionIndicatorSeries(columns(rows), intraday, vwap))
      ).toEqual([null, 100, 101, 101.75, 101.75, null, 110]);
    });

    it("is the running mean of the typical prices without volume", () => {
      expect(
        near(sessionIndicatorSeries(columns(rows, false), intraday, vwap))
      ).toEqual([null, 100, 100.5, 101, 101.5, null, 110]);
    });
  });

  describe("sessionReturn", () => {
    const series = (from: string, to: string) =>
      near(
        sessionIndicatorSeries(columns(fourDays), intraday, {
          from,
          name: "sessionReturn",
          to,
          type: "indicator",
        })
      );

    it("measures from the session open, NaN before `to` and on a day without the `to` bar", () => {
      expect(series("open", "10:30")).toEqual(
        near([
          Number.NaN,
          ...new Array<number>(3).fill(101 / 99 - 1),
          Number.NaN,
          ...new Array<number>(3).fill(106 / 104 - 1),
          Number.NaN,
          Number.NaN,
          Number.NaN,
          Number.NaN,
          ...new Array<number>(3).fill(115 / 113 - 1),
        ])
      );
    });

    it("measures from the previous session close (NaN on the first day)", () => {
      expect(series("prevClose", "10:30")).toEqual(
        near([
          ...NaN4,
          Number.NaN,
          ...new Array<number>(3).fill(106 / 103 - 1),
          Number.NaN,
          Number.NaN,
          Number.NaN,
          Number.NaN,
          ...new Array<number>(3).fill(115 / 112 - 1),
        ])
      );
    });

    it("measures between two bar closes, NaN on a day without the `from` bar", () => {
      expect(series("10:00", "11:00")).toEqual(
        near([
          Number.NaN,
          Number.NaN,
          102 / 100 - 1,
          102 / 100 - 1,
          Number.NaN,
          Number.NaN,
          107 / 105 - 1,
          107 / 105 - 1,
          Number.NaN,
          111 / 110 - 1,
          111 / 110 - 1,
          Number.NaN,
          Number.NaN,
          116 / 114 - 1,
          116 / 114 - 1,
        ])
      );
      expect(series("10:30", "11:30")).toEqual(
        near([
          Number.NaN,
          Number.NaN,
          Number.NaN,
          103 / 101 - 1,
          Number.NaN,
          Number.NaN,
          Number.NaN,
          108 / 106 - 1,
          Number.NaN,
          Number.NaN,
          Number.NaN,
          ...NaN4.slice(1),
          117 / 115 - 1,
        ])
      );
    });
  });

  describe("noiseBand", () => {
    const band = (
      bars: BarColumns,
      side: "upper" | "lower",
      length: number,
      multiple?: number
    ) =>
      sessionIndicatorSeries(bars, intraday, {
        band: side,
        length,
        name: "noiseBand",
        type: "indicator",
        ...(multiple === undefined ? {} : { multiple }),
      });

    it("scales max(open, previous close) by the mean move at the same slot of earlier days", () => {
      // Moves |close / open - 1|: day 0 k/99, day 1 k/104, day 2 (slots 0, 2, 3) 1/109, 2/109, 3/109.
      expect(near(band(columns(fourDays), "upper", 1))).toEqual(
        near([
          ...NaN4,
          104 * (1 + 1 / 99),
          104 * (1 + 2 / 99),
          104 * (1 + 3 / 99),
          104 * (1 + 4 / 99),
          109 * (1 + 1 / 104),
          109 * (1 + 3 / 104),
          109 * (1 + 4 / 104),
          113 * (1 + 1 / 109),
          // Day 2 has no slot 1: day 3 reads day 1's move there.
          113 * (1 + 2 / 104),
          113 * (1 + 2 / 109),
          113 * (1 + 3 / 109),
        ])
      );
    });

    it("scales min(open, previous close) down by multiple × the mean of `length` moves", () => {
      expect(near(band(columns(fourDays), "lower", 2, 2))).toEqual(
        near([
          ...NaN4,
          ...NaN4,
          108 * (1 - (1 / 99 + 1 / 104)),
          108 * (1 - (3 / 99 + 3 / 104)),
          108 * (1 - (4 / 99 + 4 / 104)),
          112 * (1 - (1 / 104 + 1 / 109)),
          112 * (1 - (2 / 99 + 2 / 104)),
          112 * (1 - (3 / 104 + 2 / 109)),
          112 * (1 - (4 / 104 + 3 / 109)),
        ])
      );
    });

    it("never reads the current day's moves", () => {
      const moved = fourDays.map((row) =>
        row.day === 1 && row.slot === 0 ? { ...row, c: 150 } : row
      );
      const before = band(columns(fourDays), "upper", 1, 3);
      const after = band(columns(moved), "upper", 1, 3);
      expect(near(after.subarray(0, 8))).toEqual(near(before.subarray(0, 8)));
      // Day 2 reads the changed slot-0 move of day 1: 150 / 104 - 1.
      expect(after[8]).toBeCloseTo(109 * (1 + (3 * 46) / 104), 9);
    });
  });

  it("leaves sessionReturn and noiseBand NaN outside the session", () => {
    const bars = columns([
      ...sessionDay(0, 99, [100, 101, 102, 103]),
      { c: 104, day: 0, slot: 4 },
      ...sessionDay(1, 104, [105, 106, 107, 108]),
    ]);
    const sessionReturn = near(
      sessionIndicatorSeries(bars, intraday, {
        from: "open",
        name: "sessionReturn",
        to: "11:30",
        type: "indicator",
      })
    );
    expect(sessionReturn).toEqual(
      near([
        ...NaN4.slice(1),
        103 / 99 - 1,
        Number.NaN,
        ...NaN4.slice(1),
        108 / 104 - 1,
      ])
    );
    const upper = near(
      sessionIndicatorSeries(bars, intraday, {
        band: "upper",
        length: 1,
        name: "noiseBand",
        type: "indicator",
      })
    );
    expect(upper.slice(0, 5)).toEqual([null, null, null, null, null]);
    expect(upper[5]).toBeCloseTo(104 * (1 + 1 / 99), 9);
  });

  describe("compileStrategy with an intraday block", () => {
    // 09:00 bar, 4 regular bars, 11:30 bar on day 0; day 1 closes early at 10:30.
    const bars = columns([
      { c: 100, day: 0, slot: -1 },
      ...sessionDay(0, 100, [100, 100, 100, 100]),
      { c: 100, day: 0, slot: 4 },
      ...sessionDay(1, 100, [100, 100]),
    ]);
    const always = (block: Record<string, unknown>) =>
      define({
        entry: { all: [{ left: close, op: ">", right: zero }] },
        exit: { any: [{ left: close, op: ">", right: zero }] },
        intraday: { ...intraday, ...block },
        name: "always",
        version: 1,
      });

    it("enters on regular bars closing in the entry window, never on the last bar of a day", () => {
      const compiled = compileStrategy(bars, always({}));
      expect(Array.from(compiled.signals)).toEqual([0, 1, 1, 1, -1, 0, 1, -1]);
      expect(Array.from(compiled.exits)).toEqual([0, 1, 1, 1, 1, 0, 1, 1]);
      expect(Array.from(compiled.closeAt ?? [])).toEqual([
        0, 0, 0, 0, 1, 0, 0, 1,
      ]);
      expect(compiled.leverage).toBeUndefined();
    });

    it("narrows entries to [entryFrom, entryTo]", () => {
      const compiled = compileStrategy(
        bars,
        always({ entryFrom: "10:30", entryTo: "10:30" })
      );
      // Day 1's 10:30 bar is its last bar: an exit, not an entry.
      expect(Array.from(compiled.signals)).toEqual([
        0, -1, 1, -1, -1, 0, -1, -1,
      ]);
    });

    it("decides entries and exits only on the decisionEvery grid", () => {
      const compiled = compileStrategy(bars, always({ decisionEvery: 60 }));
      // 60 and 120 minutes after 09:30: the bars closing at 10:30 and 11:30.
      expect(Array.from(compiled.signals)).toEqual([0, 0, 1, 0, -1, 0, 0, -1]);
      expect(Array.from(compiled.exits)).toEqual([0, 0, 1, 0, 1, 0, 0, 1]);
    });

    it("checks exits on the exitEvery grid and entries on the decisionEvery grid", () => {
      const compiled = compileStrategy(
        bars,
        always({ decisionEvery: 60, exitEvery: 30 })
      );
      // Entries as with decisionEvery 60 (the 10:30 bar); exits on every 30-minute regular bar.
      expect(Array.from(compiled.signals)).toEqual([
        0, -1, 1, -1, -1, 0, -1, -1,
      ]);
      expect(Array.from(compiled.exits)).toEqual([0, 1, 1, 1, 1, 0, 1, 1]);
    });

    it("checks exits on the exitEvery grid without a decision grid", () => {
      const compiled = compileStrategy(bars, always({ exitEvery: 60 }));
      // Entries on every regular bar but the last; exits 60 and 120 minutes after 09:30.
      expect(Array.from(compiled.signals)).toEqual([0, 1, 1, 1, -1, 0, 1, -1]);
      expect(Array.from(compiled.exits)).toEqual([0, 0, 1, 0, 1, 0, 0, 1]);
    });

    it("reuses one session indicator series across conditions", () => {
      const compiled = compileStrategy(
        bars,
        define({
          entry: {
            all: [
              { left: close, op: ">=", right: vwap },
              { left: vwap, op: ">", right: zero },
            ],
          },
          intraday,
          name: "vwap twice",
          version: 1,
        })
      );
      expect(Array.from(compiled.signals)).toEqual([0, 1, 1, 1, 0, 0, 1, 0]);
    });

    it("refuses an intraday block on daily bars (STRATEGY_INTRADAY_DAILY_UNSUPPORTED)", () => {
      const definition = always({});
      for (const run of [
        () => compileStrategy(wave(30), definition),
        () => sessionIndicatorSeries(wave(30), intraday, vwap),
        () => assertServerRunnable(definition, "1d"),
      ]) {
        expect(run).toThrow(StrategyUnsupportedError);
        try {
          run();
        } catch (error) {
          expect((error as StrategyUnsupportedError).code).toBe(
            STRATEGY_INTRADAY_DAILY_UNSUPPORTED
          );
        }
      }
      expect(() => assertServerRunnable(definition, "5m")).not.toThrow();
    });

    it("refuses intraday times off the bar grid (STRATEGY_INTRADAY_GRID_MISALIGNED)", () => {
      const refusal = (run: () => unknown): string => {
        try {
          run();
        } catch (error) {
          expect(error).toBeInstanceOf(StrategyUnsupportedError);
          expect((error as StrategyUnsupportedError).code).toBe(
            STRATEGY_INTRADAY_GRID_MISALIGNED
          );
          return (error as StrategyUnsupportedError).message;
        }
        throw new Error("expected a refusal");
      };
      // 30-minute bars: every time and decisionEvery must be a whole number of 30 minutes.
      for (const [block, field] of [
        [{ open: "09:45" }, "open 09:45"],
        [{ close: "15:50" }, "close 15:50"],
        [{ entryFrom: "10:15" }, "entryFrom 10:15"],
        [{ entryTo: "11:10" }, "entryTo 11:10"],
        [{ decisionEvery: 45 }, "decisionEvery 45"],
        [{ exitEvery: 45 }, "exitEvery 45"],
      ] as const) {
        expect(refusal(() => compileStrategy(bars, always(block)))).toBe(
          `${STRATEGY_INTRADAY_GRID_MISALIGNED}: intraday ${field} is not a whole multiple of the 30-minute bar duration; put every intraday time (minutes since midnight New York) and decisionEvery on the bar grid.`
        );
      }
      for (const [from, to, field] of [
        ["prevClose", "10:15", "sessionReturn to 10:15"],
        ["10:15", "11:00", "sessionReturn from 10:15"],
      ] as const) {
        const expr = {
          from,
          name: "sessionReturn",
          to,
          type: "indicator",
        } as const;
        expect(
          refusal(() => sessionIndicatorSeries(bars, intraday, expr))
        ).toContain(`intraday ${field} is not`);
        expect(
          refusal(() =>
            compileStrategy(
              bars,
              define({
                entry: { all: [{ left: expr, op: ">", right: zero }] },
                intraday,
                name: "off grid",
                version: 1,
              })
            )
          )
        ).toContain(field);
      }
      expect(() =>
        sessionIndicatorSeries(bars, intraday, {
          from: "10:00",
          name: "sessionReturn",
          to: "11:00",
          type: "indicator",
        })
      ).not.toThrow();
    });

    it("refuses a session indicator without an intraday block", () => {
      const definition = {
        ...define({
          entry: { all: [{ left: close, op: ">", right: zero }] },
          name: "no block",
          version: 1,
        }),
        entry: { all: [{ left: close, op: ">", right: vwap }] },
      } as StrategyDefinition;
      expect(() => compileStrategy(bars, definition)).toThrow(
        new InstantBacktestInputError(
          "vwap reads the intraday session; add an intraday block"
        )
      );
    });
  });

  describe("volTargetLeverage", () => {
    const sizing = { length: 2, maxLeverage: 5, targetPct: 10 } as const;
    // Returns +10%, -10%: sigma = sqrt(0.02); then -10%, 0: sigma = sqrt(0.005); then 0, 0: sigma 0.
    const first = 0.1 / Math.sqrt(0.02);
    const second = 0.1 / Math.sqrt(0.005);

    it("is min(maxLeverage, target / sample sigma of the last `length` day returns)", () => {
      const daily = {
        ...wave(5),
        c: Float64Array.from([100, 110, 99, 99, 99]),
      };
      expect(near(volTargetLeverage(daily, sizing))).toEqual(
        near([Number.NaN, Number.NaN, first, second, 5])
      );
      expect(first).toBeCloseTo(Math.SQRT1_2, 12);
      expect(second).toBeCloseTo(Math.SQRT2, 12);
    });

    it("steps at the last regular bar of each session day", () => {
      const bars = columns([
        ...sessionDay(0, 100, [100, 100]),
        ...sessionDay(1, 100, [100, 110]),
        ...sessionDay(2, 100, [100, 99]),
        { c: 90, day: 3, slot: -1 },
        ...sessionDay(3, 100, [100, 99]),
      ]);
      const sessions = intradaySessions(bars, intraday);
      const expected = near([...NaN4, Number.NaN, first, first, first, second]);
      expect(near(volTargetLeverage(bars, sizing, sessions))).toEqual(expected);
      const compiled = compileStrategy(
        bars,
        define({
          entry: { all: [{ left: close, op: ">", right: zero }] },
          intraday,
          name: "volTarget",
          sizing: { ...sizing, mode: "volTarget" },
          version: 1,
        })
      );
      expect(near(compiled.leverage ?? [])).toEqual(expected);
      // Without sessions every bar of a New York date counts: the 09:00 bar is not the day's last.
      expect(near(volTargetLeverage(bars, sizing))).toEqual(expected);
    });
  });

  it("runs a volTarget short to its market-on-close exit on an early-close day", () => {
    const bars = columns([
      ...sessionDay(0, 100, [100, 100, 100, 100]),
      ...sessionDay(1, 110, [110, 110, 110, 110]),
      ...sessionDay(2, 99, [99, 99, 99, 99]),
      // Day 3 closes early at 11:00.
      { c: 100, day: 3, o: 100, slot: 0 },
      { c: 100, day: 3, o: 100, slot: 1 },
      { c: 98, day: 3, o: 100, slot: 2 },
    ]);
    const definition = define({
      entry: { all: [{ left: close, op: ">", right: zero }] },
      intraday,
      name: "short volTarget",
      side: "short",
      sizing: { length: 2, maxLeverage: 5, mode: "volTarget", targetPct: 10 },
      version: 1,
    });
    const result = runStrategyDefinition(
      bars,
      definition,
      0,
      undefined,
      undefined,
      "30m"
    );
    // No leverage until day 2's last bar; day 3's 10:00 signal sells at the 10:00 open (100) with
    // leverage 0.1 / sqrt(0.02) and buys back at the 11:00 close (98).
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({
      entryIndex: 13,
      entryPrice: 100,
      exitIndex: 14,
      exitPrice: 98,
      exitReason: "sessionClose",
    });
    const leverage = 0.1 / Math.sqrt(0.02);
    expect(result.trades[0]?.pnl).toBeCloseTo(leverage * 0.02, 12);
    expect(result.equity[14]).toBeCloseTo(1 + leverage * 0.02, 12);
  });
});

describe("expression trees (evaluateStrategyExpression)", () => {
  const close = { field: "close", type: "price" } as const;
  const series = (ref: string, offset?: number): StrategyExprInput =>
    ({
      series: ref,
      type: "series",
      ...(offset === undefined ? {} : { offset }),
    }) as StrategyExprInput;
  const dated = (
    dates: readonly string[],
    closes?: readonly number[]
  ): BarColumns => {
    const c = Float64Array.from(
      dates,
      (_, index) => closes?.[index] ?? 100 + index
    );
    return {
      c,
      h: c,
      l: c,
      o: c,
      t: Float64Array.from(dates, (date) => Date.parse(`${date}T00:00:00Z`)),
    };
  };
  const values = (
    bars: BarColumns,
    expr: StrategyExprInput,
    input?: Parameters<typeof evaluateStrategyExpression>[2]
  ) =>
    Array.from(
      evaluateStrategyExpression(bars, StrategyExprSchema.parse(expr), input),
      (value) => (Number.isNaN(value) ? null : value)
    );
  const weekdays = (from: string, count: number): string[] => {
    const out: string[] = [];
    for (
      let t = Date.parse(`${from}T00:00:00Z`);
      out.length < count;
      t += DAY_MS
    ) {
      const day = new Date(t).getUTCDay();
      if (day !== 0 && day !== 6)
        out.push(new Date(t).toISOString().slice(0, 10));
    }
    return out;
  };
  const days = weekdays("2024-01-01", 8);
  const bars = dated(days, [100, 102, 101, 104, 104, 108, 106, 110]);

  it("evaluates leaves like a condition side and returns a copy", () => {
    const out = evaluateStrategyExpression(
      bars,
      StrategyExprSchema.parse(close)
    );
    expect(Array.from(out)).toEqual(Array.from(bars.c));
    out[0] = -1;
    expect(bars.c[0]).toBe(100);
    expect(
      values(bars, { field: "close", offset: 2, type: "price" }).slice(0, 3)
    ).toEqual([null, null, 100]);
  });

  it("does math, NaN when the result is not finite", () => {
    const ratio = {
      left: close,
      op: "div",
      right: {
        left: close,
        op: "sub",
        right: { type: "const", value: 104 },
        type: "math",
      },
      type: "math",
    } as StrategyExprInput;
    expect(values(bars, ratio)).toEqual([
      -25,
      -51,
      -33.666_666_666_666_664,
      null,
      null,
      27,
      53,
      18.333_333_333_333_332,
    ]);
    expect(
      values(bars, {
        left: close,
        op: "add",
        right: { type: "const", value: 1 },
        type: "math",
      })[0]
    ).toBe(101);
    expect(
      values(bars, {
        left: close,
        op: "mul",
        right: { type: "const", value: 2 },
        type: "math",
      })[1]
    ).toBe(204);
    // 1e12 / 1e-300 overflows to Infinity: not finite, so NaN.
    expect(
      values(bars, {
        left: { type: "const", value: 1e12 },
        op: "div",
        right: { type: "const", value: 1e-300 },
        type: "math",
      })[0]
    ).toBeNull();
  });

  it("computes change with an offset and NaN for a zero base", () => {
    expect(values(bars, { length: 2, of: close, type: "change" })).toEqual([
      null,
      null,
      101 / 100 - 1,
      104 / 102 - 1,
      104 / 101 - 1,
      108 / 104 - 1,
      106 / 104 - 1,
      110 / 108 - 1,
    ]);
    expect(
      values(bars, { length: 1, of: close, offset: 5, type: "change" })
    ).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      102 / 100 - 1,
      101 / 102 - 1,
    ]);
    const zero = {
      left: close,
      op: "sub",
      right: close,
      type: "math",
    } as StrategyExprInput;
    expect(
      values(bars, { length: 1, of: zero, type: "change" }).every(
        (v) => v === null
      )
    ).toBe(true);
  });

  it("computes the sample deviation of simple returns", () => {
    const out = values(bars, { length: 3, of: close, type: "returnStdev" });
    expect(out.slice(0, 3)).toEqual([null, null, null]);
    const returns = [102 / 100 - 1, 101 / 102 - 1, 104 / 101 - 1];
    const mean = (returns[0]! + returns[1]! + returns[2]!) / 3;
    const deviation = Math.sqrt(
      returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / 2
    );
    expect(out[3]).toBeCloseTo(deviation, 14);
    // A flat price has no return deviation; a zero price has no return.
    const flat = dated(days, [5, 5, 5, 5, 0, 5, 5, 5]);
    // Returns 0, 0, 0, -1, then 5 / 0 (not finite), 0, 0.
    expect(values(flat, { length: 2, of: close, type: "returnStdev" })).toEqual(
      [null, null, 0, 0, Math.SQRT1_2, null, null, 0]
    );
  });

  it("fits a lagged regression and forecasts from the current x", () => {
    const x = dated(days, [1, 2, 3, 4, 5, 6, 7, 8]);
    // y[s] = 2 × x[s − 1] + 1, so the forecast is 2 × x[t] + 1.
    const y = {
      left: {
        left: { field: "close", offset: 1, type: "price" },
        op: "mul",
        right: { type: "const", value: 2 },
        type: "math",
      },
      op: "add",
      right: { type: "const", value: 1 },
      type: "math",
    } as StrategyExprInput;
    const out = values(x, {
      lag: 1,
      length: 3,
      type: "regression",
      x: close,
      y,
    });
    // y[0] is missing (no x before bar 0), so the first fit uses bars 1 to 3.
    expect(out.slice(0, 3)).toEqual([null, null, null]);
    expect(out[3]).toBeCloseTo(9, 12);
    expect(out[4]).toBeCloseTo(11, 12);
    expect(out[7]).toBeCloseTo(17, 12);
    // A flat x has no slope; a missing x[t] has no forecast.
    expect(
      values(x, {
        lag: 0,
        length: 3,
        type: "regression",
        x: { type: "const", value: 1 },
        y: close,
      }).every((v) => v === null)
    ).toBe(true);
    expect(
      values(x, {
        lag: 0,
        length: 3,
        type: "regression",
        x: { field: "close", offset: 6, type: "price" },
        y: close,
      })
    ).toEqual([null, null, null, null, null, null, null, null]);
  });

  it("averages the month ahead over this and earlier bars", () => {
    const monthEnds = [
      "2023-01-31",
      "2023-02-28",
      "2023-03-31",
      "2024-01-31",
      "2024-02-29",
      "2024-03-29",
    ];
    const monthly = dated(monthEnds, [1, 2, 3, 10, 20, 30]);
    expect(
      values(monthly, {
        minCount: 1,
        monthsAhead: 1,
        of: close,
        type: "seasonal",
      })
    ).toEqual([null, null, null, 2, 3, null]); // next month's values at earlier bars only
    expect(
      values(monthly, {
        minCount: 2,
        monthsAhead: 0,
        of: close,
        type: "seasonal",
      })
    ).toEqual([null, null, null, 5.5, 11, 16.5]);
    // December wraps to January; NaN values are skipped.
    const december = dated(
      ["2023-01-31", "2023-12-29", "2024-01-31"],
      [4, 7, Number.NaN]
    );
    const ahead = (monthsAhead: number) =>
      values(december, {
        minCount: 1,
        monthsAhead,
        of: close,
        type: "seasonal",
      });
    expect(ahead(1)).toEqual([null, 4, null]);
    expect(ahead(0)).toEqual([4, 7, 4]);
  });

  it("reads series and relative refs aligned like the series filter, then offsets them", () => {
    const context: StrategySeriesContext = {
      "ES=F": { [days[0]!]: 4000, [days[3]!]: 4100 },
      "SPY:TR": { [days[1]!]: 500, [days[2]!]: Number.NaN, [days[4]!]: 505 },
      VIX: { [days[0]!]: 12 },
    };
    expect(values(bars, series("$tr"), { context, symbol: "SPY" })).toEqual([
      null,
      500,
      500,
      500,
      505,
      505,
      505,
      505,
    ]);
    expect(
      values(bars, series("$future", 2), { context, symbol: "SPY" })
    ).toEqual([null, null, 4000, 4000, 4000, 4100, 4100, 4100]);
    // Carried at most 5 later dates.
    expect(values(bars, series("VIX"), { context })).toEqual([
      12,
      12,
      12,
      12,
      12,
      12,
      null,
      null,
    ]);
    expect(() => values(bars, series("$iv"), { context })).toThrow(
      new InstantBacktestInputError("$iv needs the traded symbol")
    );
    expect(() =>
      values(bars, series("$iv"), { context, symbol: "XLK" })
    ).toThrow("$iv has no series for XLK");
    expect(() =>
      values(bars, series("$iv"), { context, symbol: "QQQ" })
    ).toThrow(new StrategySeriesDataError("VXN"));
    expect(() => values(bars, series("VIX"))).toThrow(StrategySeriesDataError);
  });

  it("uses the series values before the bar date on intraday bars", () => {
    const hourly: BarColumns = {
      c: Float64Array.of(1, 1, 1),
      h: Float64Array.of(1, 1, 1),
      l: Float64Array.of(1, 1, 1),
      o: Float64Array.of(1, 1, 1),
      t: Float64Array.from(
        [
          "2024-01-02T15:00:00Z",
          "2024-01-02T16:00:00Z",
          "2024-01-03T15:00:00Z",
        ],
        (time) => Date.parse(time)
      ),
    };
    const context = { VIX: { "2024-01-02": 13, "2024-01-03": 14 } };
    expect(values(hourly, series("VIX"), { context })).toEqual([
      null,
      null,
      13,
    ]);
    expect(
      values(hourly, series("VIX"), {
        calendar: ["2024-01-02", "2024-01-03"],
        context,
      })
    ).toEqual([null, null, 13]);
  });

  it("aligns on the calendar and reads at the bar dates", () => {
    const calendar = weekdays("2024-01-01", 23);
    const monthEnds = dated([
      calendar[0]!,
      calendar[6]!,
      calendar[7]!,
      calendar[13]!,
    ]);
    const context = { VIX: { [calendar[0]!]: 10, [calendar[7]!]: 11 } };
    // On the bar dates the value is carried 5 bars; on the calendar 5 weekdays.
    expect(values(monthEnds, series("VIX"), { context })).toEqual([
      10, 10, 11, 11,
    ]);
    expect(values(monthEnds, series("VIX"), { calendar, context })).toEqual([
      10,
      null,
      11,
      null,
    ]);
    expect(values(monthEnds, series("VIX", 1), { calendar, context })).toEqual([
      null,
      10,
      null,
      11,
    ]);
    expect(() =>
      values(monthEnds, series("VIX"), {
        calendar: [calendar[1]!, calendar[0]!],
        context,
      })
    ).toThrow(
      `The calendar must hold ascending YYYY-MM-DD dates without repeats: ${calendar[0]}`
    );
    expect(() =>
      values(monthEnds, series("VIX"), {
        calendar: [calendar[0]!, calendar[0]!],
        context,
      })
    ).toThrow("without repeats");
    expect(() =>
      values(monthEnds, series("VIX"), { calendar: ["2024/01/01"], context })
    ).toThrow("dates without repeats: 2024/01/01");
    expect(() =>
      values(monthEnds, series("VIX"), {
        calendar: calendar.slice(0, 10),
        context,
      })
    ).toThrow(
      new InstantBacktestInputError(
        `Bar date ${calendar[13]} is not in the calendar`
      )
    );
  });

  it("aligns the filters on the calendar too", () => {
    const calendar = weekdays("2024-01-01", 23);
    const monthEnds = dated([
      calendar[0]!,
      calendar[6]!,
      calendar[7]!,
      calendar[13]!,
    ]);
    const context = {
      VIX: { [calendar[0]!]: 10, [calendar[7]!]: 11 },
      VIX3M: { [calendar[0]!]: 11, [calendar[7]!]: 12 },
    };
    const definition = define({
      entry: {
        all: [{ left: close, op: ">", right: { type: "const", value: 0 } }],
      },
      filters: [
        {
          condition: {
            left: close,
            op: "<",
            right: { type: "const", value: 20 },
          },
          series: "VIX",
          type: "series",
        },
      ],
      name: "Calendar filter",
      version: 1,
    });
    expect(
      Array.from(
        compileStrategy(monthEnds, definition, undefined, { context }).signals
      )
    ).toEqual([1, 1, 1, 1]);
    expect(
      Array.from(
        compileStrategy(monthEnds, definition, undefined, { calendar, context })
          .signals
      )
    ).toEqual([1, 0, 1, 0]);
    const term = define({
      entry: {
        all: [{ left: close, op: ">", right: { type: "const", value: 0 } }],
      },
      filters: [{ maxRatio: 1, type: "vixTermStructure" }],
      name: "Term",
      version: 1,
    });
    expect(
      Array.from(
        compileStrategy(monthEnds, term, undefined, { calendar, context })
          .signals
      )
    ).toEqual([1, 0, 1, 0]);
  });

  it("memoizes a repeated tree once per compile", () => {
    const tree = {
      length: 1,
      of: series("VIX"),
      type: "change",
    } as StrategyExprInput;
    const context = {
      VIX: Object.fromEntries(days.map((date, index) => [date, 10 + index])),
    };
    const definition = define({
      entry: {
        all: [{ left: tree, op: ">", right: { type: "const", value: 0 } }],
      },
      exit: {
        any: [{ left: tree, op: "<", right: { type: "const", value: 0 } }],
      },
      name: "Repeated",
      version: 1,
    });
    const compiled = compileStrategy(bars, definition, undefined, { context });
    expect(Array.from(compiled.signals)).toEqual([0, 1, 1, 1, 1, 1, 1, 1]);
  });

  it("reads a relative ref in a series filter", () => {
    const context = {
      VXN: Object.fromEntries(days.map((date, index) => [date, 20 - index])),
    };
    const definition = define({
      entry: {
        all: [{ left: close, op: ">", right: { type: "const", value: 0 } }],
      },
      filters: [
        {
          condition: {
            left: close,
            op: "<",
            right: { type: "const", value: 17 },
          },
          series: "$iv",
          type: "series",
        },
      ],
      name: "IV ref filter",
      version: 1,
    });
    expect(
      Array.from(
        compileStrategy(bars, definition, undefined, { context, symbol: "QQQ" })
          .signals
      )
    ).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
    expect(() =>
      compileStrategy(bars, definition, undefined, { context })
    ).toThrow("$iv needs the traded symbol");
  });
});

describe("portfolio blocks and series support on the server paths", () => {
  const close = { field: "close", type: "price" } as const;
  const options = {
    dte: { min: 21, target: 45 },
    maxLossPct: 2,
    shortDelta: 0.2,
    structure: "putCreditVertical" as const,
    widthSigma: 0.5,
  };
  const bars = wave(300);
  const days = Array.from(bars.t, (t) =>
    new Date(t).toISOString().slice(0, 10)
  );
  const context = {
    "SPY:TR": Object.fromEntries(
      days.map((date, index) => [date, 100 + Math.sin(index / 9)])
    ),
  };
  const reads = define({
    entry: {
      all: [
        {
          left: { series: "$tr", type: "series" },
          op: ">",
          right: { offset: 1, series: "$tr", type: "series" },
        },
      ],
    },
    exit: {
      any: [
        {
          left: { series: "$tr", type: "series" },
          op: "<",
          right: { offset: 1, series: "$tr", type: "series" },
        },
      ],
    },
    name: "TR momentum",
    version: 1,
  });

  it("returns the portfolio block unchanged", () => {
    const definition = define({
      entry: {
        all: [{ left: close, op: ">", right: { type: "const", value: 0 } }],
      },
      name: "Portfolio",
      options,
      portfolio: { policy: "roll", symbols: ["SPY", "QQQ"] },
      version: 1,
    });
    const compiled = compileStrategy(bars, definition);
    expect(compiled.portfolio).toBe(definition.portfolio);
    expect(compiled.options).toBe(definition.options);
    expect(compileStrategy(bars, smaCross(5, 20)).portfolio).toBeUndefined();
  });

  it("refuses series without series support, and runs them with it", () => {
    expect(() => runStrategyDefinition(bars, reads, 0)).toThrow(
      StrategyUnsupportedError
    );
    expect(() =>
      assertServerRunnable(reads, "1d", { series: true })
    ).not.toThrow();
    const input = { context, symbol: "SPY" };
    const result = runStrategyDefinition(
      bars,
      reads,
      0,
      undefined,
      undefined,
      "1d",
      { series: true },
      input
    );
    const compiled = compileStrategy(bars, reads, undefined, input);
    expect(result).toEqual(
      runSignalBacktest(bars, compiled.signals, {
        costBps: 0,
        exits: compiled.exits,
        stopLossPct: 0,
        takeProfitPct: 0,
      })
    );
    expect(result.trades.length).toBeGreaterThan(0);
    // Without series support the input is not read: the refusal comes first.
    expect(() =>
      runStrategyDefinition(
        bars,
        reads,
        0,
        undefined,
        undefined,
        "1d",
        {},
        input
      )
    ).toThrow("series expressions need daily series");
  });

  it("refuses options on the equity engine whatever the support flags say", () => {
    const definition = define({ ...STRATEGY_TEMPLATES.smaCross, options });
    expect(() =>
      runStrategyDefinition(bars, definition, 0, undefined, undefined, "1d", {
        options: true,
        series: true,
      } as never)
    ).toThrow(new StrategyUnsupportedError(STRATEGY_OPTIONS_REFUSAL));
    expect(() =>
      assertServerRunnable(definition, "1d", { options: true })
    ).not.toThrow();
    expect(() =>
      assertServerRunnable(definition, "1h", { options: true })
    ).toThrow(STRATEGY_OPTIONS_TIMEFRAME_REFUSAL.message);
  });

  it("refuses trend indicators without intradayIndicators support, and runs them with it (as plan_run)", () => {
    const definition = define({
      entry: {
        all: [
          {
            left: {
              length: 10,
              multiple: 3,
              name: "supertrend",
              output: "direction",
              type: "indicator",
            },
            op: ">",
            right: { type: "const", value: 0 },
          },
        ],
      },
      name: "Trend",
      version: 1,
    });
    for (const support of [undefined, {}, { series: true }])
      expect(() =>
        runStrategyDefinition(
          bars,
          definition,
          0,
          undefined,
          undefined,
          "1d",
          support
        )
      ).toThrow(
        new StrategyUnsupportedError(STRATEGY_INTRADAY_INDICATORS_REFUSAL)
      );
    const result = runStrategyDefinition(
      bars,
      definition,
      0,
      undefined,
      undefined,
      "1d",
      { intradayIndicators: true }
    );
    const compiled = compileStrategy(bars, definition);
    expect(result).toEqual(
      runSignalBacktest(bars, compiled.signals, {
        costBps: 0,
        exits: compiled.exits,
        stopLossPct: 0,
        takeProfitPct: 0,
      })
    );
  });
});

describe("intraday indicator timeframes and trend indicators (PR 2)", () => {
  const MINUTE_MS = 60_000;
  const session = {
    close: "16:00",
    entryFrom: "09:35",
    entryTo: "15:55",
    open: "09:30",
    timezone: "America/New_York",
  } as const;
  /** UTC ms of hh:mm New York on `date`, `utcOffsetHours` = 5 (EST) or 4 (EDT). */
  const newYork = (date: string, hhmm: number, utcOffsetHours: number) =>
    Date.parse(`${date}T00:00:00Z`) +
    (Math.floor(hhmm / 100) + utcOffsetHours) * HOUR_MS +
    (hhmm % 100) * MINUTE_MS;
  type Day = Readonly<{
    date: string;
    utc: number;
    from: number;
    to: number;
    missing?: readonly number[];
  }>;
  /** Minutes hh:mm from `from` to `to` (inclusive) of a New York day. */
  const minutesOf = (from: number, to: number): number[] => {
    const out: number[] = [];
    for (let hhmm = from; hhmm <= to; ) {
      out.push(hhmm);
      hhmm = hhmm % 100 === 59 ? hhmm + 41 : hhmm + 1;
    }
    return out;
  };
  /** 1-minute bars; each close is `day × 10000 + hhmm` of the bar open, so a value names its bar. */
  const codedBars = (days: readonly Day[]): BarColumns => {
    const t: number[] = [];
    const c: number[] = [];
    days.forEach((day, index) => {
      for (const hhmm of minutesOf(day.from, day.to)) {
        if (day.missing?.includes(hhmm)) continue;
        t.push(newYork(day.date, hhmm, day.utc));
        c.push(index * 10_000 + hhmm);
      }
    });
    const close = Float64Array.from(c);
    return {
      c: close,
      h: Float64Array.from(c, (value) => value + 0.5),
      l: Float64Array.from(c, (value) => value - 0.5),
      o: Float64Array.from(c, (value) => value - 0.25),
      t: Float64Array.from(t),
      v: Float64Array.from(c, () => 100),
    };
  };
  // Thu 2026-03-05 ends at 13:00 (an early close), Fri 2026-03-06 has five pre-market bars from 09:25
  // (outside the buckets) and no 10:01 bar, Mon 2026-03-09
  // is the first session after the switch to daylight saving time (2026-03-08).
  const days: readonly Day[] = [
    { date: "2026-03-05", from: 930, to: 1259, utc: 5 },
    { date: "2026-03-06", from: 925, missing: [1001], to: 1559, utc: 5 },
    { date: "2026-03-09", from: 930, to: 1559, utc: 4 },
  ];
  const coded = codedBars(days);
  const at = (day: number, hhmm: number): number => {
    const index = coded.t.indexOf(
      newYork(days[day]?.date ?? "", hhmm, days[day]?.utc ?? 0)
    );
    expect(index).toBeGreaterThanOrEqual(0);
    return index;
  };
  const lastClose = (timeframe: "5m" | "15m", offset?: number) =>
    intradayIndicatorSeries(coded, session, {
      length: 1,
      name: "sma",
      ...(offset === undefined ? {} : { offset }),
      source: "close",
      timeframe,
      type: "indicator",
    });

  it("maps each bar to the newest bucket that ended at or before its close (the design timeline)", () => {
    const read = lastClose("5m");
    const value = (day: number, hhmm: number) => read[at(day, hhmm)];
    // No bucket has ended yet on the first bars.
    for (const hhmm of [930, 931, 932, 933]) expect(value(0, hhmm)).toBeNaN();
    // Pre-market bars and 09:30 ... 09:33: the last bucket of the previous session (12:55-13:00 of
    // the early close).
    for (const hhmm of [925, 929, 930, 931, 932, 933])
      expect(value(1, hhmm)).toBe(1259);
    // 09:34 closes at 09:35 and reads 09:30-09:35; so do 09:35 ... 09:38; 09:39 reads 09:35-09:40.
    for (const hhmm of [934, 935, 936, 937, 938])
      expect(value(1, hhmm)).toBe(10_934);
    expect(value(1, 939)).toBe(10_939);
    // 12:59 on the early-close day closes at 13:00 and reads 12:55-13:00, the session's last bucket.
    expect(value(0, 1259)).toBe(1259);
    expect(value(0, 1258)).toBe(1254);
    // 10:02 with 10:01 missing reads 09:55-10:00; bucket 10:00-10:05 (4 bars) ends at 10:05.
    expect(value(1, 1002)).toBe(10_959);
    expect(value(1, 1004)).toBe(11_004);
    // First session after the DST change: 09:34 New York reads 09:30-09:35 New York.
    expect(value(2, 933)).toBe(11_559);
    expect(value(2, 934)).toBe(20_934);
  });

  it("builds 15-minute buckets the same way", () => {
    const read = lastClose("15m");
    expect(read[at(1, 943)]).toBe(1259);
    expect(read[at(1, 944)]).toBe(10_944);
    expect(read[at(1, 958)]).toBe(10_944);
    expect(read[at(1, 959)]).toBe(10_959);
    expect(read[at(2, 944)]).toBe(20_944);
  });

  it("counts offset in buckets, before the mapping", () => {
    const one = lastClose("5m", 1);
    const two = lastClose("5m", 2);
    expect(one[at(1, 939)]).toBe(10_934);
    expect(one[at(1, 934)]).toBe(1259);
    expect(two[at(1, 939)]).toBe(1259);
    expect(one[at(0, 939)]).toBe(934);
    expect(one[at(0, 938)]).toBeNaN();
    // Offset 0 and offset 1 coexist in one compile (separate cache keys).
    const definition = define({
      entry: {
        all: [
          {
            left: {
              length: 1,
              name: "sma",
              timeframe: "5m",
              type: "indicator",
            },
            op: ">",
            right: {
              length: 1,
              name: "sma",
              offset: 1,
              timeframe: "5m",
              type: "indicator",
            },
          },
        ],
      },
      intraday: session,
      name: "5m rising",
      version: 1,
    });
    const { signals } = compileStrategy(coded, definition);
    expect(signals[at(0, 939)]).toBe(1);
    expect(signals[at(0, 938)]).toBe(0);
    expect(signals[at(1, 938)]).toBe(1);
  });

  it("includes the newest completed bucket in highest and lowest, as 1d includes the last day", () => {
    const extreme = (name: "highest" | "lowest") =>
      intradayIndicatorSeries(coded, session, {
        length: 2,
        name,
        source: "close",
        timeframe: "5m",
        type: "indicator",
      });
    const highest = extreme("highest");
    const lowest = extreme("lowest");
    expect(highest[at(1, 939)]).toBe(10_939);
    expect(lowest[at(1, 939)]).toBe(10_934);
    expect(highest[at(0, 938)]).toBeNaN();
    expect(highest[at(0, 939)]).toBe(939);
    expect(lowest[at(0, 939)]).toBe(934);
  });

  // Price path for the kernel comparisons: three regular sessions of 1-minute bars with volume.
  const waveDays: readonly Day[] = [
    { date: "2026-03-05", from: 930, to: 1559, utc: 5 },
    { date: "2026-03-06", from: 930, missing: [1001, 1347], to: 1559, utc: 5 },
    { date: "2026-03-09", from: 930, to: 1559, utc: 4 },
  ];
  const waveBars = ((): BarColumns => {
    const t = codedBars(waveDays).t;
    const c = Float64Array.from(
      t,
      (_, index) =>
        100 +
        4 * Math.sin(index / 37) +
        1.5 * Math.sin(index / 7) +
        index * 0.002
    );
    const o = Float64Array.from(c, (close, index) =>
      index === 0 ? close : (c[index - 1] as number)
    );
    return {
      c,
      h: Float64Array.from(
        c,
        (close, index) =>
          Math.max(close, o[index] as number) + 0.05 + 0.03 * (index % 5)
      ),
      l: Float64Array.from(
        c,
        (close, index) =>
          Math.min(close, o[index] as number) - 0.05 - 0.02 * (index % 3)
      ),
      o,
      t,
      v: Float64Array.from(c, (_, index) => 1000 + ((index * 37) % 400)),
    };
  })();
  /** Bucket bars and read indices, written separately from the compile (floor(t / period) keys). */
  const bucketsOf = (bars: BarColumns, minutes: number) => {
    const period = minutes * MINUTE_MS;
    const keys: number[] = [];
    const o: number[] = [];
    const h: number[] = [];
    const l: number[] = [];
    const c: number[] = [];
    const v: number[] = [];
    bars.t.forEach((time, index) => {
      const key = Math.floor(time / period);
      if (keys.at(-1) !== key) {
        keys.push(key);
        o.push(bars.o[index] as number);
        h.push(bars.h[index] as number);
        l.push(bars.l[index] as number);
        c.push(bars.c[index] as number);
        v.push(bars.v?.[index] as number);
        return;
      }
      const last = keys.length - 1;
      h[last] = Math.max(h[last] as number, bars.h[index] as number);
      l[last] = Math.min(l[last] as number, bars.l[index] as number);
      c[last] = bars.c[index] as number;
      v[last] = (v[last] as number) + (bars.v?.[index] as number);
    });
    const read = Array.from(bars.t, (time) => {
      let newest = -1;
      keys.forEach((key, index) => {
        if ((key + 1) * period <= time + MINUTE_MS) newest = index;
      });
      return newest;
    });
    return { c, h, l, o, read, v };
  };
  const mapped = (
    values: Float64Array,
    read: readonly number[],
    offset = 0
  ): (number | null)[] =>
    nanToNull(
      Float64Array.from(read, (index) =>
        index - offset < 0 ? Number.NaN : (values[index - offset] as number)
      )
    );
  const trend = (
    name: "supertrend" | "alphaTrend" | "chandelierExit",
    fields: Record<string, unknown>
  ) =>
    nanToNull(
      intradayIndicatorSeries(
        waveBars,
        session,
        StrategyExprSchema.parse({
          name,
          type: "indicator",
          ...fields,
        }) as StrategyTrendIndicatorExpr
      )
    );

  it("equals @darkfactory/shared on the bucket bars (SuperTrend, AlphaTrend, Chandelier Exit)", () => {
    const five = bucketsOf(waveBars, 5);
    const fifteen = bucketsOf(waveBars, 15);
    const st = supertrend(five.h, five.l, five.c, 10, 3);
    for (const output of ["line", "direction"] as const)
      expect(
        trend("supertrend", {
          length: 10,
          multiple: 3,
          output,
          timeframe: "5m",
        })
      ).toEqual(mapped(st[output], five.read));
    const twoMultiples = supertrend(five.h, five.l, five.c, 10, 1.5);
    expect(
      trend("supertrend", {
        length: 10,
        multiple: 1.5,
        output: "direction",
        timeframe: "5m",
      })
    ).toEqual(mapped(twoMultiples.direction, five.read));
    const atMfi = alphaTrend(
      fifteen.h,
      fifteen.l,
      fifteen.c,
      fifteen.v,
      14,
      1,
      "mfi"
    );
    expect(
      trend("alphaTrend", {
        length: 14,
        momentum: "mfi",
        multiple: 1,
        output: "line",
        timeframe: "15m",
      })
    ).toEqual(mapped(atMfi.line, fifteen.read));
    const atRsi = alphaTrend(five.h, five.l, five.c, five.v, 14, 1, "rsi");
    expect(
      trend("alphaTrend", {
        length: 14,
        momentum: "rsi",
        multiple: 1,
        output: "direction",
        timeframe: "5m",
      })
    ).toEqual(mapped(atRsi.direction, five.read));
    const ce = chandelierExit(five.h, five.l, five.c, 22, 3);
    for (const output of ["longStop", "shortStop", "direction"] as const)
      expect(
        trend("chandelierExit", {
          length: 22,
          multiple: 3,
          output,
          timeframe: "5m",
        })
      ).toEqual(mapped(ce[output], five.read));
    // Offset counts buckets.
    expect(
      trend("supertrend", {
        length: 10,
        multiple: 3,
        offset: 2,
        output: "line",
        timeframe: "5m",
      })
    ).toEqual(mapped(st.line, five.read, 2));
    // Sanity: the series is defined and switches direction on this path.
    const directions = new Set(
      trend("supertrend", {
        length: 10,
        multiple: 3,
        output: "direction",
        timeframe: "5m",
      })
    );
    expect(directions).toEqual(new Set([null, 1, -1]));
  });

  it("runs the trend indicators on the signal bars without a timeframe, offset in bars", () => {
    const { h, l, c } = waveBars;
    const ce = chandelierExit(h, l, c, 22, 3);
    expect(
      trend("chandelierExit", { length: 22, multiple: 3, output: "direction" })
    ).toEqual(nanToNull(ce.direction));
    const st = supertrend(h, l, c, 10, 3);
    const shifted = Float64Array.from(st.line, (_, index) =>
      index < 3 ? Number.NaN : (st.line[index - 3] as number)
    );
    expect(
      trend("supertrend", {
        length: 10,
        multiple: 3,
        offset: 3,
        output: "line",
      })
    ).toEqual(nanToNull(shifted));
    const atMfi = alphaTrend(h, l, c, waveBars.v ?? null, 14, 1, "mfi");
    expect(
      nanToNull(
        evaluateStrategyExpression(
          waveBars,
          StrategyExprSchema.parse({
            length: 14,
            momentum: "mfi",
            multiple: 1,
            name: "alphaTrend",
            output: "line",
            type: "indicator",
          })
        )
      )
    ).toEqual(nanToNull(atMfi.line));
  });

  it("runs the trend indicators on 1d like the other indicators (the last completed day)", () => {
    // Six hourly bars (10:00 ... 15:00 New York) on each of 30 consecutive January dates.
    const t: number[] = [];
    for (let day = 0; day < 30; day += 1)
      for (let hour = 10; hour <= 15; hour += 1)
        t.push(newYork("2026-01-05", hour * 100, 5) + day * DAY_MS);
    const hourly = wave(t.length);
    const bars = { ...hourly, t: Float64Array.from(t) };
    const days = Array.from({ length: 30 }, (_, day) => day * 6);
    const st = supertrend(
      Float64Array.from(days, (first) =>
        Math.max(...bars.h.subarray(first, first + 6))
      ),
      Float64Array.from(days, (first) =>
        Math.min(...bars.l.subarray(first, first + 6))
      ),
      Float64Array.from(days, (first) => bars.c[first + 5] as number),
      5,
      2
    );
    const expected = Float64Array.from(t, (_, index) => {
      const day = Math.floor(index / 6) - 1;
      return day < 0 ? Number.NaN : (st.direction[day] as number);
    });
    const direction = {
      length: 5,
      multiple: 2,
      name: "supertrend",
      output: "direction",
      timeframe: "1d",
      type: "indicator",
    } as const;
    expect(
      nanToNull(
        evaluateStrategyExpression(bars, StrategyExprSchema.parse(direction))
      )
    ).toEqual(nanToNull(expected));
    // Offset on 1d counts signal bars after the mapping, as for every other indicator.
    expect(
      nanToNull(
        evaluateStrategyExpression(
          bars,
          StrategyExprSchema.parse({ ...direction, offset: 2 })
        )
      )
    ).toEqual(
      nanToNull(
        Float64Array.from(expected, (_, index) =>
          index < 2 ? Number.NaN : (expected[index - 2] as number)
        )
      )
    );
  });

  it("compiles the CUJ 4 definition (5-minute SuperTrend direction on 1-minute bars)", () => {
    const definition = define({
      entry: {
        all: [
          {
            left: {
              length: 10,
              multiple: 3,
              name: "supertrend",
              output: "direction",
              timeframe: "5m",
              type: "indicator",
            },
            op: ">",
            right: { type: "const", value: 0 },
          },
        ],
      },
      exit: {
        any: [
          {
            left: {
              length: 10,
              multiple: 3,
              name: "supertrend",
              output: "direction",
              timeframe: "5m",
              type: "indicator",
            },
            op: "<",
            right: { type: "const", value: 0 },
          },
          {
            left: {
              length: 22,
              multiple: 3,
              name: "chandelierExit",
              output: "direction",
              type: "indicator",
            },
            op: "<",
            right: { type: "const", value: 0 },
          },
        ],
      },
      intraday: session,
      name: "CUJ 4",
      version: 1,
    });
    const five = bucketsOf(waveBars, 5);
    const direction = mapped(
      supertrend(five.h, five.l, five.c, 10, 3).direction,
      five.read
    );
    const { signals } = compileStrategy(waveBars, definition);
    const entries = Array.from(signals).flatMap((signal, index) =>
      signal === 1 ? [index] : []
    );
    expect(entries.length).toBeGreaterThan(0);
    for (const index of entries) expect(direction[index]).toBe(1);
  });

  it("refuses intraday timeframes without an intraday block, off the bar grid, or longer than the buckets", () => {
    const sma5m = StrategyExprSchema.parse({
      length: 2,
      name: "sma",
      timeframe: "5m",
      type: "indicator",
    });
    expect(() => evaluateStrategyExpression(coded, sma5m)).toThrow(
      new InstantBacktestInputError(
        "5m and 15m indicator timeframes need an intraday block"
      )
    );
    const quarterHours = {
      c: Float64Array.from([1, 2, 3, 4]),
      h: Float64Array.from([1, 2, 3, 4]),
      l: Float64Array.from([1, 2, 3, 4]),
      o: Float64Array.from([1, 2, 3, 4]),
      t: Float64Array.from([0, 1, 2, 3], (k) =>
        newYork("2026-03-05", 930 + 15 * k, 5)
      ),
    };
    expect(() =>
      intradayIndicatorSeries(
        quarterHours,
        { ...session, entryFrom: "09:45", entryTo: "15:45" },
        sma5m as StrategyIndicatorExpr
      )
    ).toThrow(
      new StrategyUnsupportedError(
        strategyIntradayGridRefusal("timeframe", "5m", 15 * MINUTE_MS)
      )
    );
    expect(() =>
      intradayIndicatorSeries(coded, session, {
        length: 400,
        name: "sma",
        source: "close",
        timeframe: "15m",
        type: "indicator",
      })
    ).toThrow(
      new InstantBacktestInputError(
        "sma length 400 is longer than the 66 15m bars"
      )
    );
    expect(() =>
      intradayIndicatorSeries(
        {
          ...coded,
          c: coded.c.subarray(0, 5),
          h: coded.h.subarray(0, 5),
          l: coded.l.subarray(0, 5),
          o: coded.o.subarray(0, 5),
          t: coded.t.subarray(0, 5),
        },
        session,
        StrategyExprSchema.parse({
          length: 10,
          multiple: 3,
          name: "supertrend",
          output: "line",
          type: "indicator",
        }) as StrategyTrendIndicatorExpr
      )
    ).toThrow(
      new InstantBacktestInputError(
        "supertrend length 10 is longer than the 5 bars"
      )
    );
    const { v: _volume, ...noVolume } = coded;
    const rsiLine = intradayIndicatorSeries(
      noVolume,
      session,
      StrategyExprSchema.parse({
        length: 3,
        momentum: "rsi",
        multiple: 1,
        name: "alphaTrend",
        output: "line",
        type: "indicator",
      }) as StrategyTrendIndicatorExpr
    );
    expect(nanToNull(rsiLine)).toEqual(
      nanToNull(alphaTrend(coded.h, coded.l, coded.c, null, 3, 1, "rsi").line)
    );
    expect(() =>
      intradayIndicatorSeries(
        noVolume,
        session,
        StrategyExprSchema.parse({
          length: 3,
          momentum: "mfi",
          multiple: 1,
          name: "alphaTrend",
          output: "line",
          timeframe: "5m",
          type: "indicator",
        }) as StrategyTrendIndicatorExpr
      )
    ).toThrow(
      new InstantBacktestInputError(
        "alphaTrend momentum mfi needs bar volume; use momentum rsi"
      )
    );
  });
});

describe("nyseSession", () => {
  const session = (date: string) => nyseSession(Date.parse(date) / DAY_MS);

  it("gives null on every NYSE holiday of 2026, 2027 and 2028", () => {
    const holidays = [
      "2026-01-01",
      "2026-01-19",
      "2026-02-16",
      "2026-04-03",
      "2026-05-25",
      "2026-06-19",
      "2026-07-03",
      "2026-09-07",
      "2026-11-26",
      "2026-12-25",
      "2027-01-01",
      "2027-01-18",
      "2027-02-15",
      "2027-03-26",
      "2027-05-31",
      "2027-06-18",
      "2027-07-05",
      "2027-09-06",
      "2027-11-25",
      "2027-12-24",
      "2028-01-17",
      "2028-02-21",
      "2028-04-14",
      "2028-05-29",
      "2028-06-19",
      "2028-07-04",
      "2028-09-04",
      "2028-11-23",
      "2028-12-25",
    ];
    for (const date of holidays) expect(session(date)).toBeNull();
    const closedWeekdays: string[] = [];
    const first = Date.parse("2026-01-01") / DAY_MS;
    const last = Date.parse("2028-12-31") / DAY_MS;
    for (let day = first; day <= last; day += 1) {
      const date = new Date(day * DAY_MS);
      const of = date.getUTCDay();
      if (of >= 1 && of <= 5 && nyseSession(day) === null)
        closedWeekdays.push(date.toISOString().slice(0, 10));
    }
    expect(closedWeekdays).toEqual(holidays);
  });

  it("gives null on a weekend, also on the unobserved Saturday New Year", () => {
    expect(session("2026-07-04")).toBeNull();
    expect(session("2026-07-05")).toBeNull();
    expect(session("2028-01-01")).toBeNull();
    expect(session("2027-12-31")?.earlyClose).toBe(false);
  });

  it("closes at 13:00 New York time on the early closes and on no other day", () => {
    const early: string[] = [];
    const first = Date.parse("2026-01-01") / DAY_MS;
    const last = Date.parse("2028-12-31") / DAY_MS;
    for (let day = first; day <= last; day += 1)
      if (nyseSession(day)?.earlyClose === true)
        early.push(new Date(day * DAY_MS).toISOString().slice(0, 10));
    expect(early).toEqual([
      "2026-11-27",
      "2026-12-24",
      "2027-11-26",
      "2028-07-03",
      "2028-11-24",
    ]);
    expect(session("2026-11-27")).toEqual({
      close: new Date("2026-11-27T18:00:00Z"),
      earlyClose: true,
      open: new Date("2026-11-27T14:30:00Z"),
    });
    expect(session("2026-12-24")?.close).toEqual(
      new Date("2026-12-24T18:00:00Z")
    );
    expect(session("2027-11-26")?.close).toEqual(
      new Date("2027-11-26T18:00:00Z")
    );
    expect(session("2028-07-03")).toEqual({
      close: new Date("2028-07-03T17:00:00Z"),
      earlyClose: true,
      open: new Date("2028-07-03T13:30:00Z"),
    });
    expect(session("2028-11-24")?.close).toEqual(
      new Date("2028-11-24T18:00:00Z")
    );
    expect(session("2026-07-02")?.close).toEqual(
      new Date("2026-07-02T20:00:00Z")
    );
    expect(session("2027-07-02")?.close).toEqual(
      new Date("2027-07-02T20:00:00Z")
    );
    expect(session("2027-12-23")?.close).toEqual(
      new Date("2027-12-23T21:00:00Z")
    );
  });

  it("gives the UTC instants in summer and winter time and across the clock changes", () => {
    expect(session("2026-07-01")).toEqual({
      close: new Date("2026-07-01T20:00:00Z"),
      earlyClose: false,
      open: new Date("2026-07-01T13:30:00Z"),
    });
    expect(session("2026-12-01")).toEqual({
      close: new Date("2026-12-01T21:00:00Z"),
      earlyClose: false,
      open: new Date("2026-12-01T14:30:00Z"),
    });
    expect(session("2026-03-06")?.open).toEqual(
      new Date("2026-03-06T14:30:00Z")
    );
    expect(session("2026-03-09")?.open).toEqual(
      new Date("2026-03-09T13:30:00Z")
    );
    expect(session("2026-10-30")?.close).toEqual(
      new Date("2026-10-30T20:00:00Z")
    );
    expect(session("2026-11-02")?.close).toEqual(
      new Date("2026-11-02T21:00:00Z")
    );
  });
});
