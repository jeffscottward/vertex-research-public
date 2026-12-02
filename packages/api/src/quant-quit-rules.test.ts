import { describe, expect, it } from "vitest";
import {
  durationPercentiles,
  evaluateQuitRules,
  type PreCommittedQuitRules,
  preCommittedQuitRules,
  type QuitRuleMonteCarloInput,
  tailCountPercentiles,
  ulcerIndexOf,
  ulcerPerformanceIndex,
} from "./quant-quit-rules.ts";

describe("ulcerIndexOf and ulcerPerformanceIndex", () => {
  it("returns 0 for empty, flat, rising or non-positive-peak curves", () => {
    expect(ulcerIndexOf([])).toBe(0);
    expect(ulcerIndexOf([100, 100, 100])).toBe(0);
    expect(ulcerIndexOf([100, 110, 125, 140])).toBe(0);
    expect(ulcerIndexOf([0, 0, -5])).toBe(0);
  });

  it("matches exact root-mean-square percentage drawdown from running peak", () => {
    // Drawdowns: [0, -0.1, -0.1, 0] -> mean squared = 0.02 / 4 = 0.005
    const ui = ulcerIndexOf([100, 90, 90, 100]);
    expect(ui).toBeCloseTo(Math.sqrt(0.005), 12);
    expect(ui).toBeGreaterThan(0);
    expect(ui).toBeLessThanOrEqual(0.1);
  });

  it("increases with both drawdown depth and time spent underwater", () => {
    const brief = ulcerIndexOf([100, 90, 100, 100, 100]);
    const prolonged = ulcerIndexOf([100, 90, 90, 90, 100]);
    const deeper = ulcerIndexOf([100, 80, 100, 100, 100]);
    expect(prolonged).toBeGreaterThan(brief);
    expect(deeper).toBeGreaterThan(brief);
  });

  it("computes Ulcer Performance Index (Martin ratio, rf=0) and returns null at zero UI", () => {
    expect(ulcerPerformanceIndex(0.2, 0)).toBeNull();
    expect(ulcerPerformanceIndex(0.2, 0.05)).toBeCloseTo(4, 12);
    expect(ulcerPerformanceIndex(-0.1, 0.05)).toBeCloseTo(-2, 12);
  });
});

describe("durationPercentiles and tailCountPercentiles", () => {
  it("returns null for empty duration samples and exact type-7 quantiles otherwise", () => {
    expect(durationPercentiles([])).toBeNull();
    expect(durationPercentiles([42])).toEqual({
      p50: 42,
      p75: 42,
      p90: 42,
      p95: 42,
      p99: 42,
    });
    const values = Array.from({ length: 101 }, (_, i) => i);
    expect(durationPercentiles(values)).toEqual({
      p50: 50,
      p75: 75,
      p90: 90,
      p95: 95,
      p99: 99,
    });
  });

  it("handles empty and populated discrete streak arrays with worst = max", () => {
    expect(tailCountPercentiles([])).toEqual({
      p50: 0,
      p75: 0,
      p90: 0,
      p95: 0,
      p99: 0,
      worst: 0,
    });
    const sample = tailCountPercentiles([3, 1, 5, 2, 4, 10, 0]);
    expect(sample.p50).toBe(3);
    expect(sample.p95).toBeLessThanOrEqual(sample.p99);
    expect(sample.p99).toBeLessThanOrEqual(sample.worst);
    expect(sample.worst).toBe(10);
  });
});

const sampleMcInput = (
  overrides?: Partial<QuitRuleMonteCarloInput>
): QuitRuleMonteCarloInput => ({
  paths: 1000,
  seed: 42,
  pnlSource: "trades",
  reshuffle: {
    drawdownP5: -0.14,
    drawdownP99: -0.22,
    worstMaxDrawdown: -0.26,
    riskOfRuin: 0,
    maxUnderwaterSteps: {
      p50: 4,
      p75: 6,
      p90: 8,
      p95: 9.2,
      p99: 13.4,
      worst: 17,
    },
    maxConsecutiveLosses: {
      p50: 3,
      p75: 4,
      p90: 5,
      p95: 6.1,
      p99: 8.3,
      worst: 11,
    },
  },
  bootstrap: {
    drawdownP5: -0.18,
    drawdownP99: -0.28,
    worstMaxDrawdown: -0.35,
    riskOfRuin: 0.005,
    maxUnderwaterSteps: {
      p50: 5,
      p75: 7,
      p90: 10,
      p95: 12.1,
      p99: 16.2,
      worst: 22,
    },
    maxConsecutiveLosses: {
      p50: 3,
      p75: 5,
      p90: 6,
      p95: 7.4,
      p99: 9.2,
      worst: 13,
    },
  },
  ...overrides,
});

describe("preCommittedQuitRules", () => {
  it("derives conservative worst-method MC p95/p99 quit rules and 5-item checklist", () => {
    const DAY = 86_400_000;
    const rules = preCommittedQuitRules({
      monteCarlo: sampleMcInput(),
      ruinFraction: 0.5,
      historicalMaxDrawdown: -0.15,
      ulcerIndex: 0.042,
      historicalLongestUnderwaterMs: 20 * DAY,
      historicalUnderwaterPercentiles: {
        p50: 5 * DAY,
        p75: 10 * DAY,
        p90: 15 * DAY,
        p95: 18 * DAY,
        p99: 20 * DAY,
      },
      historicalMaxConsecutiveLosses: 5,
    });

    expect(rules.advisoryOnly).toBe(true);
    expect(rules.basis).toBe("mc_p99");
    expect(rules.pnlSource).toBe("trades");
    expect(rules.stepUnit).toBe("trades");
    expect(rules.drawdown).toEqual({
      warning: -0.18,
      quit: -0.28,
      mcWorst: -0.35,
      historicalMax: -0.15,
      ulcerIndex: 0.042,
    });
    expect(rules.underwater).toEqual({
      unit: "trades",
      warningSteps: 13,
      quitSteps: 17,
      mcWorstSteps: 22,
      historicalLongestMs: 20 * DAY,
      historicalP95Ms: 18 * DAY,
      historicalP99Ms: 20 * DAY,
      quitMs: 30 * DAY,
    });
    expect(rules.losingStreak).toEqual({
      unit: "trades",
      warning: 8,
      quit: 10,
      mcWorst: 13,
      historicalMax: 5,
    });
    expect(rules.riskOfRuin).toEqual({
      ruinFraction: 0.5,
      worstMethodProbability: 0.005,
      maxAcceptable: 0.01,
      exceeded: false,
    });
    expect(rules.checklist.map((item) => item.id)).toEqual([
      "drawdown",
      "underwater_steps",
      "underwater_duration",
      "losing_streak",
      "risk_of_ruin",
    ]);
  });

  it("uses bar units for equity-only simulations and omits calendar underwater rule when no drawdown history exists", () => {
    const rules = preCommittedQuitRules({
      monteCarlo: sampleMcInput({
        pnlSource: "equity",
        bootstrap: {
          ...sampleMcInput().bootstrap,
          riskOfRuin: 0.03,
        },
      }),
      ruinFraction: 0.5,
      historicalMaxDrawdown: null,
      ulcerIndex: null,
      historicalLongestUnderwaterMs: 0,
      historicalUnderwaterPercentiles: null,
      historicalMaxConsecutiveLosses: null,
    });

    expect(rules.stepUnit).toBe("bars");
    expect(rules.underwater.unit).toBe("bars");
    expect(rules.underwater.historicalLongestMs).toBeNull();
    expect(rules.underwater.quitMs).toBeNull();
    expect(rules.riskOfRuin.exceeded).toBe(true);
    expect(rules.checklist.map((item) => item.id)).toEqual([
      "drawdown",
      "underwater_steps",
      "losing_streak",
      "risk_of_ruin",
    ]);
  });
});

describe("evaluateQuitRules", () => {
  const DAY = 86_400_000;
  const baseRules: PreCommittedQuitRules = preCommittedQuitRules({
    monteCarlo: sampleMcInput(),
    ruinFraction: 0.5,
    historicalMaxDrawdown: -0.15,
    ulcerIndex: 0.04,
    historicalLongestUnderwaterMs: 20 * DAY,
    historicalUnderwaterPercentiles: {
      p50: 5 * DAY,
      p75: 10 * DAY,
      p90: 15 * DAY,
      p95: 18 * DAY,
      p99: 20 * DAY,
    },
    historicalMaxConsecutiveLosses: 5,
  });

  it("reports ok when all observed metrics are inside thresholds", () => {
    expect(
      evaluateQuitRules(baseRules, {
        currentDrawdown: -0.05,
        underwaterSteps: 4,
        underwaterMs: 5 * DAY,
        consecutiveLosses: 2,
      })
    ).toEqual({ advisoryOnly: true, status: "ok", triggers: [] });
    expect(evaluateQuitRules(baseRules, {})).toEqual({
      advisoryOnly: true,
      status: "ok",
      triggers: [],
    });
  });

  it("reports warning when metrics breach p95 warning without hitting p99 quit", () => {
    const result = evaluateQuitRules(baseRules, {
      currentDrawdown: -0.2,
      underwaterSteps: 14,
      underwaterMs: 20 * DAY,
      consecutiveLosses: 8,
    });
    expect(result.status).toBe("warning");
    expect(result.triggers.map((t) => [t.ruleId, t.severity])).toEqual([
      ["drawdown", "warning"],
      ["underwater_steps", "warning"],
      ["underwater_duration", "warning"],
      ["losing_streak", "warning"],
    ]);
  });

  it("reports quit when metrics reach p99 quit thresholds", () => {
    const result = evaluateQuitRules(baseRules, {
      currentDrawdown: -0.28,
      underwaterSteps: 17,
      underwaterMs: 30 * DAY,
      consecutiveLosses: 10,
    });
    expect(result.status).toBe("quit");
    expect(result.triggers.map((t) => [t.ruleId, t.severity])).toEqual([
      ["drawdown", "quit"],
      ["underwater_steps", "quit"],
      ["underwater_duration", "quit"],
      ["losing_streak", "quit"],
    ]);
  });

  it("flags pre-live risk-of-ruin breach even with empty live observations", () => {
    const highRuin = preCommittedQuitRules({
      monteCarlo: sampleMcInput({
        bootstrap: { ...sampleMcInput().bootstrap, riskOfRuin: 0.05 },
      }),
      ruinFraction: 0.5,
      historicalMaxDrawdown: -0.2,
      ulcerIndex: 0.08,
      historicalLongestUnderwaterMs: null,
      historicalUnderwaterPercentiles: null,
      historicalMaxConsecutiveLosses: null,
    });
    const result = evaluateQuitRules(highRuin, {
      underwaterMs: 50 * DAY,
    });
    expect(result.status).toBe("quit");
    expect(result.triggers).toEqual([
      {
        ruleId: "risk_of_ruin",
        severity: "quit",
        observed: 0.05,
        threshold: 0.01,
        action: "reject_before_live",
      },
    ]);
  });

  it("handles zero-loss MC envelopes without false triggers at zero and triggers on any breach", () => {
    const zeroTail = {
      p50: 0,
      p75: 0,
      p90: 0,
      p95: 0,
      p99: 0,
      worst: 0,
    };
    const perfectRules = preCommittedQuitRules({
      monteCarlo: {
        paths: 1000,
        seed: 7,
        pnlSource: "trades",
        reshuffle: {
          drawdownP5: 0,
          drawdownP99: 0,
          worstMaxDrawdown: 0,
          riskOfRuin: 0,
          maxUnderwaterSteps: zeroTail,
          maxConsecutiveLosses: zeroTail,
        },
        bootstrap: {
          drawdownP5: 0,
          drawdownP99: 0,
          worstMaxDrawdown: 0,
          riskOfRuin: 0,
          maxUnderwaterSteps: zeroTail,
          maxConsecutiveLosses: zeroTail,
        },
      },
      ruinFraction: 0.5,
      historicalMaxDrawdown: 0,
      ulcerIndex: 0,
      historicalLongestUnderwaterMs: 0,
      historicalUnderwaterPercentiles: null,
      historicalMaxConsecutiveLosses: 0,
    });

    expect(
      evaluateQuitRules(perfectRules, {
        currentDrawdown: 0,
        underwaterSteps: 0,
        consecutiveLosses: 0,
      }).status
    ).toBe("ok");

    const breached = evaluateQuitRules(perfectRules, {
      currentDrawdown: -0.01,
      underwaterSteps: 1,
      consecutiveLosses: 1,
    });
    expect(breached.status).toBe("quit");
    expect(breached.triggers.map((t) => t.ruleId)).toEqual([
      "drawdown",
      "underwater_steps",
      "losing_streak",
    ]);
  });

  it("handles zero warning threshold alongside negative quit threshold cleanly", () => {
    const partialWarning = preCommittedQuitRules({
      monteCarlo: sampleMcInput({
        reshuffle: {
          ...sampleMcInput().reshuffle,
          drawdownP5: 0,
          drawdownP99: -0.1,
          maxUnderwaterSteps: {
            p50: 0,
            p75: 0,
            p90: 0,
            p95: 0,
            p99: 3,
            worst: 5,
          },
          maxConsecutiveLosses: {
            p50: 0,
            p75: 0,
            p90: 0,
            p95: 0,
            p99: 2,
            worst: 4,
          },
        },
        bootstrap: {
          ...sampleMcInput().bootstrap,
          drawdownP5: 0,
          drawdownP99: -0.1,
          maxUnderwaterSteps: {
            p50: 0,
            p75: 0,
            p90: 0,
            p95: 0,
            p99: 3,
            worst: 5,
          },
          maxConsecutiveLosses: {
            p50: 0,
            p75: 0,
            p90: 0,
            p95: 0,
            p99: 2,
            worst: 4,
          },
        },
      }),
      ruinFraction: 0.5,
      historicalMaxDrawdown: -0.05,
      ulcerIndex: 0.02,
      historicalLongestUnderwaterMs: 10 * DAY,
      historicalUnderwaterPercentiles: {
        p50: 0,
        p75: 0,
        p90: 0,
        p95: 0,
        p99: 10 * DAY,
      },
      historicalMaxConsecutiveLosses: 1,
    });

    expect(
      evaluateQuitRules(partialWarning, {
        currentDrawdown: -0.05,
        underwaterSteps: 2,
        underwaterMs: 5 * DAY,
        consecutiveLosses: 1,
      }).status
    ).toBe("ok");

    const noP95 = preCommittedQuitRules({
      monteCarlo: sampleMcInput(),
      ruinFraction: 0.5,
      historicalMaxDrawdown: -0.1,
      ulcerIndex: 0.03,
      historicalLongestUnderwaterMs: 10 * DAY,
      historicalUnderwaterPercentiles: null,
      historicalMaxConsecutiveLosses: 2,
    });
    expect(evaluateQuitRules(noP95, { underwaterMs: 12 * DAY }).status).toBe(
      "ok"
    );
    expect(evaluateQuitRules(noP95, { underwaterMs: 15 * DAY }).status).toBe(
      "quit"
    );
  });

  it("ignores non-finite observations and nulls calendar percentiles when longest duration is 0", () => {
    const degenerate = preCommittedQuitRules({
      monteCarlo: sampleMcInput(),
      ruinFraction: 0.5,
      historicalMaxDrawdown: -0.05,
      ulcerIndex: 0.01,
      historicalLongestUnderwaterMs: 0,
      historicalUnderwaterPercentiles: {
        p50: 0,
        p75: 0,
        p90: 0,
        p95: 0,
        p99: 0,
      },
      historicalMaxConsecutiveLosses: 1,
    });
    expect(degenerate.underwater.historicalP95Ms).toBeNull();
    expect(degenerate.underwater.historicalP99Ms).toBeNull();

    expect(
      evaluateQuitRules(baseRules, {
        currentDrawdown: Number.NaN,
        underwaterSteps: Number.POSITIVE_INFINITY,
        underwaterMs: Number.NaN,
        consecutiveLosses: Number.NEGATIVE_INFINITY,
      })
    ).toEqual({ advisoryOnly: true, status: "ok", triggers: [] });
  });
});
