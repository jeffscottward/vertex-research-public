import { describe, expect, it } from "vitest";

import { COST_PROFILE_PRESETS, ZERO_COST_PROFILE } from "../backtest-costs.ts";
import { StressAuditResultSchema } from "../contracts/stress-audit.ts";
import {
  type BarColumns,
  InstantBacktestInputError,
} from "../instant-backtest-engine.ts";
import {
  evaluateStressScorecard,
  runInstantRuleStressAudit,
  runStrategyStressAudit,
  runStressAudit,
} from "./quant-stress-audit.ts";
import { StrategyDefinitionSchema } from "../strategy-dsl.ts";

const DAY_MS = 86_400_000;
const BASE_T = Date.UTC(2024, 0, 2);

const makeBars = (
  rows: readonly (readonly [number, number, number, number])[]
): BarColumns => {
  const n = rows.length;
  const t = new Float64Array(n);
  const o = new Float64Array(n);
  const h = new Float64Array(n);
  const l = new Float64Array(n);
  const c = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const [open, high, low, close] = rows[i] as readonly [
      number,
      number,
      number,
      number,
    ];
    t[i] = BASE_T + i * DAY_MS;
    o[i] = open;
    h[i] = high;
    l[i] = low;
    c[i] = close;
  }
  return { c, h, l, o, t };
};

// Repeating 6-bar rising-wave cycle: entry signal at cycle bar 0 -> enters at bar 1 open (100),
// holds steadily rising bars 1..4 (100 -> 104 -> 108 -> 112), exit signal at bar 3 -> exits at bar 4 open (112).
// With 1-bar delay: enters at bar 2 open (104), still exits at bar 4 open (112) => still profitable!
const steadyWaveData = (cycles: number) => {
  const rows: [number, number, number, number][] = [];
  const signals: number[] = [];
  for (let cycle = 0; cycle < cycles; cycle += 1) {
    rows.push(
      [99.5, 100, 99, 99.8], // 0: entry signal
      [100, 101.2, 99.8, 101], // 1: baseline entry open = 100
      [101, 102.2, 100.8, 102], // 2: +1-bar delayed entry open = 101
      [102, 103.2, 101.8, 103], // 3: exit signal
      [103, 103.5, 100.5, 101], // 4: exit open = 103 (+3% base, +1.98% +1-bar delay)
      [100, 100.5, 99.5, 99.8] // 5: flat reset
    );
    signals.push(1, 0, 0, -1, 0, 0);
  }
  return {
    bars: makeBars(rows),
    signals: Int8Array.from(signals),
  };
};

// Repeating 5-bar spike cycle: signal at bar 0 -> bar 1 opens at 100 and jumps to 110 by bar 2 open,
// then reverts back to 98 by bar 3 open. Baseline (enters bar 1 @ 100, exits bar 3 @ 108) wins;
// +1-bar delay (enters bar 2 @ 112, exits bar 3 @ 108) loses every trade!
const latencySensitiveData = (cycles: number) => {
  const rows: [number, number, number, number][] = [];
  const signals: number[] = [];
  for (let cycle = 0; cycle < cycles; cycle += 1) {
    rows.push(
      [100, 101, 99, 100], // 0: entry signal
      [100, 113, 99.5, 112], // 1: baseline entry open = 100, jumps to 112
      [112, 113, 107, 108], // 2: delayed entry open = 112, exit signal
      [106, 107, 100, 101], // 3: exit open = 106 (baseline +6%, delay -5.36%)
      [100, 101, 99, 100] // 4: flat reset
    );
    signals.push(1, 0, -1, 0, 0);
  }
  return {
    bars: makeBars(rows),
    signals: Int8Array.from(signals),
  };
};

describe("runStressAudit", () => {
  it("passes a resilient, well-distributed strategy across 1.5x/2.0x costs, 1-bar delay, and top-5 concentration", () => {
    const { bars, signals } = steadyWaveData(15);
    const result = StressAuditResultSchema.parse(
      runStressAudit({
        bars,
        minTrades: 5,
        options: { costBps: 10, stopLossPct: 0, takeProfitPct: 0 },
        signals,
      })
    );
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;

    expect(result.researchOnly).toBe(true);
    expect(result.zeroCostBaseline).toBe(false);
    expect(result.passed).toBe(true);
    expect(result.baseline.trades).toBe(15);
    expect(result.baseline.totalReturn).toBeGreaterThan(0);

    // 1.5x and 2.0x cost stress strictly reduce return monotonically
    expect(result.cost1_5x.costMultiplier).toBe(1.5);
    expect(result.cost1_5x.costBps).toBe(15);
    expect(result.cost1_5x.passed).toBe(true);
    expect(result.cost1_5x.metrics.totalReturn).toBeLessThan(
      result.baseline.totalReturn
    );
    expect(result.cost2_0x.costMultiplier).toBe(2);
    expect(result.cost2_0x.costBps).toBe(20);
    expect(result.cost2_0x.passed).toBe(true);
    expect(result.cost2_0x.metrics.totalReturn).toBeLessThan(
      result.cost1_5x.metrics.totalReturn
    );

    // 1-bar delay still positive
    expect(result.delay1Bar.entryDelayBars).toBe(1);
    expect(result.delay1Bar.passed).toBe(true);
    expect(result.delay1Bar.metrics.totalReturn).toBeLessThan(
      result.baseline.totalReturn
    );

    // Broad profit across 15 equal-return compounding trades (top-5 < 50%)
    expect(result.concentration.status).toBe("pass");
    expect(result.concentration.hardFail).toBe(false);
    expect(result.concentration.passesStrictThreshold).toBe(true);
    expect(result.scorecard.costDelayScore).toBe(100);
    expect(result.scorecard.hardFails).toEqual([]);
    expect(result.scorecard.warnings).toEqual([]);
    expect(result.summary).toContain("PASS:");
  });

  it("catches thin-edge strategies that fail 1.5x/2.0x cost stress", () => {
    // Each trade gains ~0.4% gross (100 -> 100.4), so 15 bps/side (30 bps RT) keeps 1.0x positive (+0.1%/trade),
    // 1.5x (45 bps RT) turns negative, and 2.0x (60 bps RT) turns more negative.
    const rows: [number, number, number, number][] = [];
    const signals: number[] = [];
    for (let i = 0; i < 15; i += 1) {
      rows.push(
        [100, 100.5, 99.5, 100],
        [100, 100.5, 99.8, 100.2],
        [100.2, 100.6, 100, 100.4],
        [100.4, 100.5, 99.8, 100]
      );
      signals.push(1, 0, -1, 0);
    }
    const result = StressAuditResultSchema.parse(
      runStressAudit({
        bars: makeBars(rows),
        options: { costBps: 15, stopLossPct: 0, takeProfitPct: 0 },
        signals: Int8Array.from(signals),
      })
    );
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;

    expect(result.baseline.totalReturn).toBeGreaterThan(0);
    expect(result.cost1_5x.passed).toBe(false);
    expect(result.cost2_0x.passed).toBe(false);
    expect(result.passed).toBe(false);
    expect(result.scorecard.hardFails).toContain("cost_1_5x_non_positive");
    expect(result.scorecard.warnings).toContain("cost_2_0x_non_positive");
    expect(result.summary).toContain("FAIL (cost_1_5x_non_positive");
  });

  it("catches latency-sensitive strategies whose edge evaporates on a 1-bar entry delay", () => {
    const { bars, signals } = latencySensitiveData(12);
    const result = StressAuditResultSchema.parse(
      runStressAudit({
        bars,
        options: { costBps: 10, stopLossPct: 0, takeProfitPct: 0 },
        signals,
      })
    );
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;

    expect(result.baseline.totalReturn).toBeGreaterThan(0);
    expect(result.cost1_5x.passed).toBe(true);
    expect(result.delay1Bar.passed).toBe(false);
    expect(result.delay1Bar.metrics.totalReturn).toBeLessThan(0);
    expect(result.scorecard.warnings).toContain("delay_1bar_non_positive");
    expect(result.scorecard.costDelayScore).toBe(75);
  });

  it("fails closed when baseline cost is zero without a non-zero CostProfile", () => {
    const { bars, signals } = steadyWaveData(12);
    const result = StressAuditResultSchema.parse(
      runStressAudit({
        bars,
        options: {
          costBps: 0,
          costs: { capital: 100_000, profile: ZERO_COST_PROFILE },
          stopLossPct: 0,
          takeProfitPct: 0,
        },
        signals,
      })
    );
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;

    expect(result.zeroCostBaseline).toBe(true);
    expect(result.cost1_5x.passed).toBe(false);
    expect(result.cost2_0x.passed).toBe(false);
    expect(result.passed).toBe(false);
    expect(result.scorecard.hardFails).toContain("zero_cost_baseline");
    expect(result.scorecard.costDelayScore).toBe(25);
  });

  it("scales a real CostProfile at 1.5x and 2.0x even when flat costBps is 0", () => {
    const { bars, signals } = steadyWaveData(12);
    const result = StressAuditResultSchema.parse(
      runStressAudit({
        bars,
        options: {
          costBps: 0,
          costs: {
            capital: 100_000,
            profile: COST_PROFILE_PRESETS["ibkr-pro-fixed-us-stock"],
          },
          stopLossPct: 0,
          takeProfitPct: 0,
        },
        signals,
      })
    );
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;

    expect(result.zeroCostBaseline).toBe(false);
    expect(result.baseline.totalCostDrag).not.toBeNull();
    expect(result.cost1_5x.metrics.totalCostDrag).toBeGreaterThan(
      result.baseline.totalCostDrag as number
    );
    expect(result.cost2_0x.metrics.totalCostDrag).toBeGreaterThan(
      result.cost1_5x.metrics.totalCostDrag as number
    );
    expect(result.passed).toBe(true);
  });

  it("flags top-5 concentration hard fail and caution statuses", () => {
    // 5 big winning trades (+10%) and 10 losing trades (-2%): net positive, top-5 > 100% of net profit.
    const rows: [number, number, number, number][] = [];
    const signals: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      rows.push(
        [100, 101, 99, 100],
        [100, 111, 99, 110],
        [110, 111, 108, 109],
        [110, 111, 99, 100]
      );
      signals.push(1, 0, -1, 0);
    }
    for (let i = 0; i < 10; i += 1) {
      rows.push(
        [100, 101, 99, 100],
        [100, 100.5, 97.5, 98],
        [98, 99, 97, 98],
        [98, 100, 97.5, 100]
      );
      signals.push(1, 0, -1, 0);
    }
    const failRes = StressAuditResultSchema.parse(
      runStressAudit({
        bars: makeBars(rows),
        options: { costBps: 5, stopLossPct: 0, takeProfitPct: 0 },
        signals: Int8Array.from(signals),
      })
    );
    expect(failRes.status).toBe("ready");
    if (failRes.status !== "ready") return;
    expect(failRes.concentration.status).toBe("fail");
    expect(failRes.scorecard.hardFails).toContain(
      "top5_concentration_gte_100pct"
    );
    expect(failRes.passed).toBe(false);

    // 7 equal waves -> top 5 of 7 > 50% and < 100% -> caution.
    const seven = steadyWaveData(7);
    const cautionRes = StressAuditResultSchema.parse(
      runStressAudit({
        bars: seven.bars,
        options: { costBps: 5, stopLossPct: 0, takeProfitPct: 0 },
        signals: seven.signals,
      })
    );
    expect(cautionRes.status).toBe("ready");
    if (cautionRes.status !== "ready") return;
    expect(cautionRes.concentration.status).toBe("caution");
    expect(cautionRes.scorecard.warnings).toContain(
      "top5_concentration_caution"
    );
    expect(cautionRes.passed).toBe(true);
  });

  it("handles startIndex slicing across all optional option arrays and returns insufficient states cleanly", () => {
    const { bars, signals } = steadyWaveData(12);
    const n = bars.c.length;
    const sliced = StressAuditResultSchema.parse(
      runStressAudit({
        bars,
        minTrades: 5,
        options: {
          closeAt: new Uint8Array(n),
          costBps: 10,
          exits: new Uint8Array(n),
          leverage: new Float64Array(n).fill(1),
          management: {
            breakevenR: 2,
            trail: {
              activateR: 3,
              atr: new Float64Array(n).fill(2),
              multiple: 2,
            },
          },
          stopDistance: new Float64Array(n).fill(50),
          stopLossPct: 0,
          takeProfitPct: 0,
          targetDistance: new Float64Array(n).fill(50),
        },
        signals,
        startIndex: 12,
      })
    );
    expect(sliced.status).toBe("ready");
    if (sliced.status !== "ready") return;
    expect(sliced.evalBars).toBe(n - 12);
    expect(sliced.baseline.trades).toBe(10);

    // Management without breakevenR or trail when startIndex > 0
    const bareMgmt = StressAuditResultSchema.parse(
      runStressAudit({
        bars,
        minTrades: 5,
        options: {
          costBps: 10,
          management: {},
          stopLossPct: 0,
          takeProfitPct: 0,
        },
        signals,
        startIndex: 6,
      })
    );
    expect(bareMgmt.status).toBe("ready");

    // Too few bars after startIndex
    const fewBars = StressAuditResultSchema.parse(
      runStressAudit({
        bars,
        options: { costBps: 10, stopLossPct: 0, takeProfitPct: 0 },
        signals,
        startIndex: n - 2,
      })
    );
    expect(fewBars.status).toBe("insufficient");
    if (fewBars.status === "insufficient") {
      expect(fewBars.reason).toBe("tooFewBars");
      expect(fewBars.passed).toBe(false);
    }

    // Too few trades
    const fewTrades = StressAuditResultSchema.parse(
      runStressAudit({
        bars,
        minTrades: 50,
        options: { costBps: 10, stopLossPct: 0, takeProfitPct: 0 },
        signals,
      })
    );
    expect(fewTrades.status).toBe("insufficient");
    if (fewTrades.status === "insufficient") {
      expect(fewTrades.reason).toBe("tooFewTrades");
      expect(fewTrades.observedTrades).toBe(12);
    }
  });

  it("handles unprofitable baseline and null Sharpe/Calmar metrics cleanly", () => {
    // Always losing flat-to-down bars
    const rows: [number, number, number, number][] = [];
    const signals: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      rows.push(
        [100, 100, 100, 100],
        [100, 100, 95, 95],
        [95, 95, 94, 94],
        [94, 100, 94, 100]
      );
      signals.push(1, 0, -1, 0);
    }
    const res = StressAuditResultSchema.parse(
      runStressAudit({
        bars: makeBars(rows),
        options: { costBps: 20, stopLossPct: 0, takeProfitPct: 0 },
        signals: Int8Array.from(signals),
      })
    );
    expect(res.status).toBe("ready");
    if (res.status !== "ready") return;
    expect(res.passed).toBe(false);
    expect(res.scorecard.hardFails).toContain("baseline_unprofitable");
    expect(res.scorecard.warnings).toContain("cost_2_0x_catastrophic");
    expect(res.summary).toContain("top-5 share unprofitable (net <= 0)");

    // Zero-return bars where sharpe is null -> deltaVsBaseline.sharpe is null and delay has 0 trades when cancelled
    const flatRows: [number, number, number, number][] = Array.from(
      { length: 24 },
      () => [100, 100, 100, 100]
    );
    const pulseCancel = Int8Array.from(
      Array.from({ length: 24 }, (_, idx) => {
        const mod = idx % 3;
        if (mod === 0) return 1;
        if (mod === 1) return -1;
        return 0;
      })
    );
    const flatRes = StressAuditResultSchema.parse(
      runStressAudit({
        bars: makeBars(flatRows),
        options: { costBps: 0, stopLossPct: 0, takeProfitPct: 0 },
        signals: pulseCancel,
      })
    );
    expect(flatRes.status).toBe("ready");
    if (flatRes.status !== "ready") return;
    expect(flatRes.baseline.sharpe).toBeNull();
    expect(flatRes.baseline.calmar).toBeNull();
    expect(flatRes.delay1Bar.metrics.trades).toBe(0);
    expect(flatRes.delay1Bar.metrics.expectancy).toBeNull();
    expect(flatRes.delay1Bar.deltaVsBaseline.sharpe).toBeNull();
  });

  it("validates costBps ceiling, minTrades, and startIndex", () => {
    const { bars, signals } = steadyWaveData(6);
    expect(() =>
      runStressAudit({
        bars,
        options: { costBps: 251, stopLossPct: 0, takeProfitPct: 0 },
        signals,
      })
    ).toThrow(InstantBacktestInputError);

    expect(() =>
      runStressAudit({
        bars,
        minTrades: 0,
        options: { costBps: 10, stopLossPct: 0, takeProfitPct: 0 },
        signals,
      })
    ).toThrow(InstantBacktestInputError);

    expect(() =>
      runStressAudit({
        bars,
        options: { costBps: 10, stopLossPct: 0, takeProfitPct: 0 },
        signals,
        startIndex: -1,
      })
    ).toThrow(InstantBacktestInputError);

    expect(() =>
      runStressAudit({
        bars,
        options: { costBps: 10, stopLossPct: 0, takeProfitPct: 0 },
        signals,
        startIndex: bars.c.length,
      })
    ).toThrow(InstantBacktestInputError);
  });
});

describe("runInstantRuleStressAudit and runStrategyStressAudit", () => {
  const oscillatingBars = () => {
    const rows: [number, number, number, number][] = [];
    for (let i = 0; i < 160; i += 1) {
      const wave = 100 + 0.15 * i + 12 * Math.sin(i / 4);
      rows.push([wave, wave + 1.5, wave - 1.5, wave + 0.3]);
    }
    return makeBars(rows);
  };

  it("runs instantRule stress audit with optional costs, minTrades and startIndex", () => {
    const bars = oscillatingBars();
    const res = StressAuditResultSchema.parse(
      runInstantRuleStressAudit({
        bars,
        minTrades: 3,
        params: {
          costBps: 10,
          costs: {
            capital: 100_000,
            profile: COST_PROFILE_PRESETS["ibkr-pro-fixed-us-stock"],
          },
          rule: { fast: 3, kind: "smaCross", slow: 8 },
          stopLossPct: 0,
          takeProfitPct: 0,
        },
        startIndex: 20,
      })
    );
    expect(res.status).toBe("ready");

    const defaultRes = StressAuditResultSchema.parse(
      runInstantRuleStressAudit({
        bars,
        params: {
          costBps: 10,
          rule: {
            entryLookback: 4,
            exitLookback: 4,
            kind: "breakout",
            trendSma: 0,
          },
          stopLossPct: 5,
          takeProfitPct: 10,
        },
      })
    );
    expect(defaultRes.status).toBe("ready");
  });

  it("runs strategyDefinition stress audit across pct stops, ATR/riskPct sizing, short side, and support flags", () => {
    const bars = oscillatingBars();
    const pctDef = StrategyDefinitionSchema.parse({
      name: "SMA Cross Pct",
      entry: {
        all: [
          {
            left: {
              length: 3,
              name: "sma",
              source: "close",
              type: "indicator",
            },
            op: ">",
            right: {
              length: 8,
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
            left: {
              length: 3,
              name: "sma",
              source: "close",
              type: "indicator",
            },
            op: "<",
            right: {
              length: 8,
              name: "sma",
              source: "close",
              type: "indicator",
            },
          },
        ],
      },
      sizing: { mode: "allIn" },
      stopLoss: { kind: "pct", pct: 5 },
      takeProfit: { kind: "pct", pct: 10 },
      version: 1,
    });
    const res1 = StressAuditResultSchema.parse(
      runStrategyStressAudit({
        bars,
        costBps: 10,
        definition: pctDef,
        timeframe: "1d",
      })
    );
    expect(res1.status).toBe("ready");

    const atrRiskDef = StrategyDefinitionSchema.parse({
      name: "SMA Cross Short ATR",
      entry: {
        all: [
          {
            left: {
              length: 3,
              name: "sma",
              source: "close",
              type: "indicator",
            },
            op: "<",
            right: {
              length: 8,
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
            left: {
              length: 3,
              name: "sma",
              source: "close",
              type: "indicator",
            },
            op: ">",
            right: {
              length: 8,
              name: "sma",
              source: "close",
              type: "indicator",
            },
          },
        ],
      },
      side: "short",
      sizing: { maxLeverage: 2, mode: "riskPct", riskPct: 2 },
      stopLoss: { kind: "atr", length: 5, multiple: 2 },
      takeProfit: { kind: "atr", length: 5, multiple: 3 },
      version: 1,
    });
    const res2 = StressAuditResultSchema.parse(
      runStrategyStressAudit({
        bars,
        costBps: 10,
        costs: {
          capital: 100_000,
          profile: COST_PROFILE_PRESETS["ibkr-pro-tiered-us-stock"],
        },
        definition: atrRiskDef,
        maxHoldBars: 10,
        minTrades: 3,
        startIndex: 15,
        support: { intradayIndicators: false, series: true },
        timeframe: "1d",
      })
    );
    expect(res2.status).toBe("ready");
    if (res2.status === "ready") {
      expect(res2.concentration.directional.mode).toBe("short_only");
    }

    // Long strategy with management & volTarget leverage
    const managedDef = StrategyDefinitionSchema.parse({
      name: "SMA Cross VolTarget Managed",
      entry: pctDef.entry,
      exit: pctDef.exit,
      management: { breakevenR: 1.5 },
      sizing: {
        targetPct: 15,
        length: 10,
        maxLeverage: 2,
        mode: "volTarget",
      },
      stopLoss: { kind: "atr", length: 5, multiple: 2 },
      takeProfit: { kind: "none" },
      version: 1,
    });
    const res3 = StressAuditResultSchema.parse(
      runStrategyStressAudit({
        bars,
        costBps: 10,
        definition: managedDef,
        timeframe: "1d",
      })
    );
    expect(res3.status).toBe("ready");
  });

  it("handles intraday StrategyDefinition with closeAt session close", () => {
    // 3 New York regular sessions (09:30-16:00 ET, 5m spacing -> 12 bars per day)
    const n = 36;
    const t = new Float64Array(n);
    const o = new Float64Array(n);
    const h = new Float64Array(n);
    const l = new Float64Array(n);
    const c = new Float64Array(n);
    for (let day = 0; day < 3; day += 1) {
      const dayStart = Date.UTC(2024, 0, 2 + day, 14, 30);
      for (let bar = 0; bar < 12; bar += 1) {
        const idx = day * 12 + bar;
        const px = 100 + bar * 0.5;
        t[idx] = dayStart + bar * 5 * 60_000;
        o[idx] = px;
        h[idx] = px + 0.6;
        l[idx] = px - 0.3;
        c[idx] = px + 0.4;
      }
    }
    const intradayDef = StrategyDefinitionSchema.parse({
      entry: {
        all: [
          {
            left: { field: "close", type: "price" },
            op: ">",
            right: { field: "open", type: "price" },
          },
        ],
      },
      exit: { any: [] },
      intraday: {
        close: "16:00",
        entryFrom: "09:35",
        entryTo: "10:15",
        open: "09:30",
        timezone: "America/New_York",
      },
      name: "Intraday Session Close",
      sizing: { mode: "allIn" },
      stopLoss: { kind: "none" },
      takeProfit: { kind: "none" },
      version: 1,
    });
    const res = StressAuditResultSchema.parse(
      runStrategyStressAudit({
        bars: { c, h, l, o, t },
        costBps: 5,
        definition: intradayDef,
        minTrades: 2,
        timeframe: "1m",
      })
    );
    expect(res.status).toBe("ready");
  });
});

describe("evaluateStressScorecard", () => {
  it("flags directional_asymmetry and delay_1bar_sharpe_decay warnings accurately", () => {
    const metrics = (
      totalReturn: number,
      sharpe: number | null,
      calmar: number | null,
      maxDrawdown = -0.1
    ) => ({
      bars: 100,
      cagr: totalReturn,
      calmar,
      expectancy: totalReturn / 20,
      exposure: 0.5,
      maxDrawdown,
      netPnl: totalReturn,
      profitFactor: 1.5,
      sharpe,
      sortino: sharpe,
      totalCostDrag: null,
      totalReturn,
      trades: 20,
      winRate: 0.55,
    });
    const scenario = (
      totalReturn: number,
      sharpe: number | null,
      retentionSharpe: number | null,
      passed: boolean,
      maxDrawdown = -0.1
    ) => ({
      costBps: 15,
      costMultiplier: 1.5,
      deltaVsBaseline: {
        maxDrawdown: 0,
        sharpe: null,
        totalReturn: 0,
        trades: 0,
      },
      entryDelayBars: 0,
      label: "test",
      metrics: metrics(totalReturn, sharpe, 1, maxDrawdown),
      passed,
      retentionVsBaseline: {
        sharpe: retentionSharpe,
        totalReturn: 0.8,
      },
    });

    const card = evaluateStressScorecard(
      metrics(0.25, 1.8, 3.0),
      scenario(0.2, 1.5, 0.83, true),
      scenario(0.15, 1.2, 0.67, true),
      scenario(0.08, 0.5, 0.28, true), // sharpe retention 0.28 < 0.50 -> decay warning
      false,
      true,
      "pass",
      true, // directional asymmetry
      false
    );
    expect(card.passed).toBe(true);
    expect(card.costDelayScore).toBe(100);
    // calmar = 3.0 -> clipped at 2.0 => 50 + 50 = 100
    expect(card.drawdownConcentrationScore).toBe(100);
    expect(card.checks.directionalSymmetry).toBe(false);
    expect(card.warnings).toEqual([
      "delay_1bar_sharpe_decay",
      "directional_asymmetry",
    ]);
  });

  it("awards full Calmar credit for a zero-drawdown profitable strategy and flags zero realized cost drag", () => {
    const zeroDd = evaluateStressScorecard(
      {
        bars: 100,
        cagr: 0.25,
        calmar: null,
        expectancy: 0.01,
        exposure: 0.5,
        maxDrawdown: 0,
        netPnl: 0.25,
        profitFactor: null,
        sharpe: 3,
        sortino: null,
        totalCostDrag: null,
        totalReturn: 0.25,
        trades: 20,
        winRate: 1,
      },
      {
        costBps: 15,
        costMultiplier: 1.5,
        deltaVsBaseline: {
          maxDrawdown: 0,
          sharpe: 0,
          totalReturn: 0,
          trades: 0,
        },
        entryDelayBars: 0,
        label: "1.5x",
        metrics: {
          bars: 100,
          cagr: 0.2,
          calmar: null,
          expectancy: 0.01,
          exposure: 0.5,
          maxDrawdown: 0,
          netPnl: 0.2,
          profitFactor: null,
          sharpe: 2.5,
          sortino: null,
          totalCostDrag: null,
          totalReturn: 0.2,
          trades: 20,
          winRate: 1,
        },
        passed: true,
        retentionVsBaseline: { sharpe: 0.8, totalReturn: 0.8 },
      },
      {
        costBps: 20,
        costMultiplier: 2,
        deltaVsBaseline: {
          maxDrawdown: 0,
          sharpe: 0,
          totalReturn: 0,
          trades: 0,
        },
        entryDelayBars: 0,
        label: "2.0x",
        metrics: {
          bars: 100,
          cagr: 0.15,
          calmar: null,
          expectancy: 0.008,
          exposure: 0.5,
          maxDrawdown: 0,
          netPnl: 0.15,
          profitFactor: null,
          sharpe: 2,
          sortino: null,
          totalCostDrag: null,
          totalReturn: 0.15,
          trades: 20,
          winRate: 1,
        },
        passed: true,
        retentionVsBaseline: { sharpe: 0.7, totalReturn: 0.6 },
      },
      {
        costBps: 10,
        costMultiplier: 1,
        deltaVsBaseline: {
          maxDrawdown: 0,
          sharpe: 0,
          totalReturn: 0,
          trades: 0,
        },
        entryDelayBars: 1,
        label: "delay",
        metrics: {
          bars: 100,
          cagr: 0.15,
          calmar: null,
          expectancy: 0.008,
          exposure: 0.5,
          maxDrawdown: 0,
          netPnl: 0.15,
          profitFactor: null,
          sharpe: 2,
          sortino: null,
          totalCostDrag: null,
          totalReturn: 0.15,
          trades: 20,
          winRate: 1,
        },
        passed: true,
        retentionVsBaseline: { sharpe: 0.7, totalReturn: 0.6 },
      },
      false,
      true,
      "pass",
      false,
      false
    );
    expect(zeroDd.drawdownConcentrationScore).toBe(100);

    // Custom profile with only borrowFeeAnnualPct (never deducted by equity engine) -> totalCostDrag === 0 -> fails closed
    const { bars, signals } = steadyWaveData(12);
    const nonCharging = StressAuditResultSchema.parse(
      runStressAudit({
        bars,
        options: {
          costBps: 0,
          costs: {
            capital: 100_000,
            profile: { ...ZERO_COST_PROFILE, borrowFeeAnnualPct: 5 },
          },
          stopLossPct: 0,
          takeProfitPct: 0,
        },
        signals,
      })
    );
    expect(nonCharging.status).toBe("ready");
    if (nonCharging.status === "ready") {
      expect(nonCharging.zeroCostBaseline).toBe(true);
      expect(nonCharging.scorecard.hardFails).toContain("zero_cost_baseline");
    }
  });
});
