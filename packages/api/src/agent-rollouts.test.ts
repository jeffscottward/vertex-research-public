import { describe, expect, it } from "vitest";

import {
  assignRolloutVariant,
  compareRolloutVariants,
  fnv1a32Utf8,
  ROLLOUT_MAX_OVERRIDES,
  ROLLOUT_MAX_VARIANTS,
  type RolloutExperimentConfig,
  validateRolloutConfig,
} from "./agent-rollouts.ts";

const EXPERIMENT: RolloutExperimentConfig = {
  experimentKey: "prompt-v2-canary",
  optInOverrides: {
    "operator-qa": "dogfood",
  },
  status: "active",
  variants: [
    { name: "control", promptVersion: "v1", weightBps: 8000 },
    { name: "candidate", promptVersion: "v2", weightBps: 2000 },
    { name: "dogfood", promptVersion: "v3", weightBps: 0 },
  ],
};

describe("agent-rollouts", () => {
  it("validates variant counts, names, duplicates, weights, positive arms, and opt-in overrides", () => {
    expect(
      validateRolloutConfig(EXPERIMENT.variants, EXPERIMENT.optInOverrides)
    ).toBeNull();
    expect(validateRolloutConfig([], {})).toContain("between 1 and");
    expect(
      validateRolloutConfig(
        Array.from({ length: ROLLOUT_MAX_VARIANTS + 1 }, (_, i) => ({
          name: `v${i}`,
          weightBps: i === 0 ? 10_000 : 0,
        })),
        {}
      )
    ).toContain("between 1 and");
    expect(
      validateRolloutConfig([{ name: "Bad Name!", weightBps: 10_000 }], {})
    ).toContain("Invalid variant name");
    expect(
      validateRolloutConfig(
        [
          { name: "dup", weightBps: 5000 },
          { name: "dup", weightBps: 5000 },
        ],
        {}
      )
    ).toContain("Duplicate variant name");
    expect(
      validateRolloutConfig([{ name: "control", weightBps: -1 }], {})
    ).toContain("integer between 0 and");
    expect(
      validateRolloutConfig([{ name: "control", weightBps: 9999 }], {})
    ).toContain("must sum to 10000");

    const tooManyOverrides: Record<string, string> = {};
    for (let i = 0; i <= ROLLOUT_MAX_OVERRIDES; i += 1) {
      tooManyOverrides[`sub-${i}`] = "control";
    }
    expect(
      validateRolloutConfig(EXPERIMENT.variants, tooManyOverrides)
    ).toContain("At most");
    expect(
      validateRolloutConfig(EXPERIMENT.variants, { constructor: "control" })
    ).toContain("Invalid opt-in subject id");
    expect(
      validateRolloutConfig(EXPERIMENT.variants, { "sub-1": "missing" })
    ).toContain("undeclared variant");
  });

  it("hashes UTF-8 deterministically and routes subjects with opt-in overrides and prototype-pollution guards", () => {
    expect(fnv1a32Utf8("prompt-v2-canary:subject-1")).toBe(
      fnv1a32Utf8("prompt-v2-canary:subject-1")
    );
    expect(fnv1a32Utf8("a")).not.toBe(fnv1a32Utf8("b"));

    const overridden = assignRolloutVariant(EXPERIMENT, "operator-qa");
    expect(overridden.matchedOverride).toBe(true);
    expect(overridden.variant.name).toBe("dogfood");
    expect(overridden.experimentStatus).toBe("active");

    const counts: Record<string, number> = {
      candidate: 0,
      control: 0,
      dogfood: 0,
    };
    for (let i = 0; i < 400; i += 1) {
      const assigned = assignRolloutVariant(EXPERIMENT, `subject-${i}`);
      expect(assigned.matchedOverride).toBe(false);
      expect(assigned.bucket).toBeGreaterThanOrEqual(0);
      expect(assigned.bucket).toBeLessThan(10_000);
      counts[assigned.variant.name] = (counts[assigned.variant.name] ?? 0) + 1;
    }
    expect(counts["control"]).toBeGreaterThan(250);
    expect(counts["candidate"]).toBeGreaterThan(40);
    expect(counts["dogfood"]).toBe(0);

    expect(() => assignRolloutVariant(EXPERIMENT, "__proto__")).toThrow(
      RangeError
    );
    expect(() => assignRolloutVariant(EXPERIMENT, "constructor")).toThrow(
      RangeError
    );
    expect(() => assignRolloutVariant(EXPERIMENT, "bad subject!")).toThrow(
      RangeError
    );
    expect(() =>
      assignRolloutVariant(
        { ...EXPERIMENT, variants: [{ name: "a", weightBps: 500 }] },
        "subject-1"
      )
    ).toThrow(RangeError);
  });

  it("compares per-variant runs with p95 latency, mean cost, and delta vs baseline", () => {
    const summary = compareRolloutVariants(EXPERIMENT, [
      {
        costUsd: 0.1,
        durationMs: 1000,
        status: "succeeded",
        variant: "control",
      },
      { costUsd: 0.2, durationMs: 3000, status: "failed", variant: "control" },
      {
        costUsd: 0.15,
        durationMs: 800,
        status: "succeeded",
        variant: "candidate",
      },
      {
        costUsd: -1,
        durationMs: null,
        status: "succeeded",
        variant: "candidate",
      },
      {
        costUsd: 99,
        durationMs: 9999,
        status: "running",
        variant: "candidate",
      },
      { costUsd: 0.05, durationMs: 500, status: "succeeded", variant: null },
      {
        costUsd: 0.05,
        durationMs: 500,
        status: "succeeded",
        variant: "unknown",
      },
    ]);
    expect(summary).toEqual([
      {
        deltaSuccessRateVsBaseline: 0,
        failedRuns: 1,
        meanCostUsd: 0.15,
        p95LatencyMs: 3000,
        succeededRuns: 1,
        successRate: 0.5,
        totalRuns: 2,
        variant: "control",
        weightBps: 8000,
      },
      {
        deltaSuccessRateVsBaseline: 0.5,
        failedRuns: 0,
        meanCostUsd: 0.075,
        p95LatencyMs: 800,
        succeededRuns: 2,
        successRate: 1,
        totalRuns: 2,
        variant: "candidate",
        weightBps: 2000,
      },
      {
        deltaSuccessRateVsBaseline: null,
        failedRuns: 0,
        meanCostUsd: null,
        p95LatencyMs: null,
        succeededRuns: 0,
        successRate: null,
        totalRuns: 0,
        variant: "dogfood",
        weightBps: 0,
      },
    ]);

    const emptyBaseline = compareRolloutVariants(EXPERIMENT, [
      {
        costUsd: 0.1,
        durationMs: 500,
        status: "succeeded",
        variant: "candidate",
      },
    ]);
    expect(emptyBaseline[0]?.deltaSuccessRateVsBaseline).toBeNull();
    expect(emptyBaseline[1]?.deltaSuccessRateVsBaseline).toBeNull();
  });
});
