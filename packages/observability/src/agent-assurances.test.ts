import { describe, expect, it } from "vitest";

import {
  assignVariant,
  clampUnitScore,
  classifyTrajectory,
  computeDecayedScore,
  createOutcomeWatcher,
  summarizeTrajectories,
  summarizeVariants,
  type VariantExperimentConfig,
} from "./agent-assurances.ts";
import { createChatTracer } from "./chat-trace.ts";

describe("clampUnitScore & computeDecayedScore", () => {
  it("clamps finite numbers to [0, 1], rounds to 4 decimals, and normalizes -0", () => {
    expect(clampUnitScore(-0.5)).toBe(0);
    expect(Object.is(clampUnitScore(-0), 0)).toBe(true);
    expect(clampUnitScore(1 / 3)).toBe(0.3333);
    expect(clampUnitScore(1.8)).toBe(1);
    expect(() => clampUnitScore(Number.NaN)).toThrow(RangeError);
    expect(() => clampUnitScore(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it("clamps rawScore first and applies exponential half-life decay", () => {
    expect(computeDecayedScore(2, 10_000, 10_000)).toBe(0.5);
    expect(computeDecayedScore(0.8, 0, 10_000)).toBe(0.8);
    expect(computeDecayedScore(0.8, 5000)).toBe(0.8);
    expect(computeDecayedScore(1, 20_000, 10_000)).toBe(0.25);
    expect(() => computeDecayedScore(0.8, -1, 10_000)).toThrow(RangeError);
    expect(() => computeDecayedScore(0.8, Number.NaN, 10_000)).toThrow(
      RangeError
    );
    expect(() => computeDecayedScore(0.8, 1000, 0)).toThrow(RangeError);
    expect(() =>
      computeDecayedScore(0.8, 1000, Number.POSITIVE_INFINITY)
    ).toThrow(RangeError);
  });
});

describe("createOutcomeWatcher", () => {
  it("registers pending watchers, resolves matching events with decay, and expires overdue watchers lazily", () => {
    let nowMs = 1_000_000;
    let idSeq = 0;
    const tracer = createChatTracer({
      createId: () => `t-${++idSeq}`,
      now: () => new Date(nowMs),
    });
    const traceA = tracer.start({ name: "assistant.turn", sessionId: "s1" });
    traceA.end({ status: "ok" });
    const traceB = tracer.start({ name: "assistant.turn", sessionId: "s1" });
    traceB.end({ status: "ok" });

    const watcher = createOutcomeWatcher({
      now: () => nowMs,
      createId: () => `w-${++idSeq}`,
      onOutcome: (traceId, outcome) => {
        tracer.setOutcome(traceId, outcome);
      },
    });

    const w1 = watcher.register({
      traceId: traceA.traceId,
      eventType: "pr.merged",
      matchKey: "pr#42",
      timeoutMs: 60_000,
      decayHalfLifeMs: 30_000,
      reason: "awaiting merge",
    });
    const w2 = watcher.register({
      traceId: traceB.traceId,
      eventType: "pr.merged",
      matchKey: "pr#99",
      timeoutMs: 20_000,
      absentScore: 0.1,
    });

    expect(tracer.get(traceA.traceId)?.outcome).toMatchObject({
      status: "pending",
      score: null,
      reason: "awaiting merge",
    });
    expect(watcher.listOpen()).toHaveLength(2);
    expect(watcher.get("missing")).toBeNull();

    // Advance 30s: w2 expires (timeout 20s), w1 resolves at half-life (score 1.0 -> 0.5).
    nowMs = 1_030_000;
    const resolved = watcher.receiveEvent({
      eventType: "pr.merged",
      matchKey: "pr#42",
      rawScore: 1,
      reason: "merged cleanly",
    });
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({
      watcherId: w1.watcherId,
      status: "resolved",
      finalScore: 0.5,
    });
    expect(tracer.get(traceA.traceId)?.outcome).toMatchObject({
      status: "scored",
      score: 0.5,
      reason: "merged cleanly",
    });
    expect(watcher.get(w2.watcherId)).toMatchObject({
      status: "expired",
      finalScore: 0.1,
    });
    expect(tracer.get(traceB.traceId)?.outcome).toMatchObject({
      status: "expired",
      score: 0.1,
      reason: "outcome_timeout",
    });

    // Duplicate event does nothing.
    expect(
      watcher.receiveEvent({
        eventType: "pr.merged",
        matchKey: "pr#42",
        rawScore: 0.2,
      })
    ).toEqual([]);
    expect(watcher.listOpen()).toEqual([]);

    watcher.reset();
    expect(watcher.get(w1.watcherId)).toBeNull();
  });

  it("evicts oldest watchers at capacity, supports default clock/id, and validates inputs", () => {
    const outcomes: unknown[] = [];
    const defaultWatcher = createOutcomeWatcher({
      onOutcome: (traceId, outcome) => outcomes.push({ traceId, outcome }),
    });
    const reg = defaultWatcher.register({
      traceId: "t-default",
      eventType: "feedback",
      matchKey: "m-1",
      timeoutMs: 100_000,
    });
    expect(reg.watcherId.length).toBeGreaterThan(0);
    expect(
      defaultWatcher.receiveEvent({
        eventType: "feedback",
        matchKey: "m-1",
        rawScore: 0.9,
      })
    ).toHaveLength(1);

    const capped = createOutcomeWatcher({
      capacity: 2,
      now: () => 1000,
      onOutcome: () => undefined,
    });
    const first = capped.register({
      traceId: "t1",
      eventType: "e",
      matchKey: "k1",
      timeoutMs: 5000,
    });
    capped.register({
      traceId: "t2",
      eventType: "e",
      matchKey: "k2",
      timeoutMs: 5000,
    });
    const third = capped.register({
      traceId: "t3",
      eventType: "e",
      matchKey: "k3",
      timeoutMs: 5000,
    });
    expect(capped.get(first.watcherId)).toBeNull();
    expect(capped.get(third.watcherId)?.status).toBe("open");

    // Event occurring before registration clamps elapsed to 0.
    const early = capped.receiveEvent({
      eventType: "e",
      matchKey: "k2",
      rawScore: 0.75,
      occurredAtMs: 500,
    });
    expect(early[0]?.finalScore).toBe(0.75);
    // Unmatched event returns empty.
    expect(
      capped.receiveEvent({
        eventType: "e",
        matchKey: "unmatched",
        rawScore: 0.5,
        occurredAtMs: 1200,
      })
    ).toEqual([]);

    // Explicit invalid inputs.
    expect(() =>
      capped.register({
        traceId: "   ",
        eventType: "e",
        matchKey: "k",
        timeoutMs: 1000,
      })
    ).toThrow(RangeError);
    expect(() =>
      capped.register({
        traceId: "t",
        eventType: "e",
        matchKey: "k",
        timeoutMs: 0,
      })
    ).toThrow(RangeError);
    expect(() =>
      capped.register({
        traceId: "t",
        eventType: "e",
        matchKey: "k",
        timeoutMs: 1000,
        decayHalfLifeMs: -5,
      })
    ).toThrow(RangeError);
    expect(() => capped.expireDue(Number.NaN)).toThrow(RangeError);
    expect(() =>
      capped.receiveEvent({
        eventType: "e",
        matchKey: "k3",
        rawScore: 0.5,
        occurredAtMs: Number.NaN,
      })
    ).toThrow(RangeError);
  });
});

describe("assignVariant & summarizeVariants", () => {
  const experiment: VariantExperimentConfig = {
    experimentId: "assistant-prompt-rollout",
    variants: [
      {
        name: "control",
        weightBps: 9500,
        promptVersion: "assistant-prompt-v1",
        toolsetVersion: "assistant-tools-v1",
        model: "model-a",
      },
      {
        name: "canary",
        weightBps: 500,
        promptVersion: "assistant-prompt-v2",
      },
      {
        name: "dogfood",
        weightBps: 0,
        promptVersion: "assistant-prompt-v3",
      },
    ],
    optInOverrides: {
      "owner-1": "dogfood",
    },
  };

  it("deterministically buckets subjects, honors 0% opt-in overrides, and rejects invalid configs", () => {
    const a1 = assignVariant(experiment, "user-alpha");
    const a2 = assignVariant(experiment, "user-alpha");
    expect(a1).toEqual(a2);
    expect(a1.matchedOverride).toBe(false);
    expect(a1.bucket).toBeGreaterThanOrEqual(0);
    expect(a1.bucket).toBeLessThan(10_000);

    // Find subjects landing in both control and canary arms.
    const seen = new Set<string>();
    for (let i = 0; i < 400; i += 1) {
      seen.add(assignVariant(experiment, `subject-${i}`).variant);
    }
    expect(seen.has("control")).toBe(true);
    expect(seen.has("canary")).toBe(true);
    expect(seen.has("dogfood")).toBe(false);

    const override = assignVariant(experiment, "owner-1");
    expect(override).toMatchObject({
      variant: "dogfood",
      matchedOverride: true,
      promptVersion: "assistant-prompt-v3",
      toolsetVersion: null,
      model: null,
    });

    const minimal = assignVariant(
      {
        experimentId: "minimal",
        variants: [{ name: "  only  ", weightBps: 10_000 }],
      },
      "user-1"
    );
    expect(minimal).toMatchObject({
      variant: "only",
      matchedOverride: false,
      promptVersion: null,
      toolsetVersion: null,
      model: null,
    });

    const trimmedOverride = assignVariant(
      {
        experimentId: "trim-exp",
        variants: [
          { name: "control", weightBps: 10_000 },
          { name: "  canary  ", weightBps: 0 },
        ],
        optInOverrides: { "user-1": "  canary  " },
      },
      "user-1"
    );
    expect(trimmedOverride).toMatchObject({
      variant: "canary",
      matchedOverride: true,
    });

    expect(() =>
      assignVariant({ experimentId: "x", variants: [] }, "u1")
    ).toThrow(RangeError);
    expect(() =>
      assignVariant(
        {
          experimentId: "x",
          variants: [
            { name: "a", weightBps: 5000 },
            { name: "a", weightBps: 5000 },
          ],
        },
        "u1"
      )
    ).toThrow(RangeError);
    expect(() =>
      assignVariant(
        {
          experimentId: "x",
          variants: [{ name: "a", weightBps: -1 }],
        },
        "u1"
      )
    ).toThrow(RangeError);
    expect(() =>
      assignVariant(
        {
          experimentId: "x",
          variants: [{ name: "a", weightBps: 5000 }],
        },
        "u1"
      )
    ).toThrow(RangeError);
    expect(() =>
      assignVariant(
        {
          experimentId: "x",
          variants: [{ name: "a", weightBps: 10_000 }],
          optInOverrides: { u1: "missing" },
        },
        "u1"
      )
    ).toThrow(RangeError);
  });

  it("summarizes variant outcomes with deltas vs control and handles unassigned/pending traces", () => {
    const tracer = createChatTracer();
    const c1 = tracer.start({ name: "t", variant: "control" });
    c1.end({ status: "ok" });
    tracer.setOutcome(c1.traceId, { status: "scored", score: 0.6 });

    const c2 = tracer.start({ name: "t", variant: "control" });
    c2.end({ status: "error", errorCode: "UPSTREAM_ERROR" });
    tracer.setOutcome(c2.traceId, { status: "expired", score: 0.2 });

    const v1 = tracer.start({ name: "t", variant: "canary" });
    v1.end({ status: "ok" });
    tracer.setOutcome(v1.traceId, { status: "scored", score: 0.9 });

    const u1 = tracer.start({ name: "t" });
    u1.end({ status: "ok" });

    const summaries = summarizeVariants(tracer.list(), "control");
    expect(summaries).toEqual([
      {
        variant: "canary",
        total: 1,
        scored: 1,
        expired: 0,
        pending: 0,
        errors: 0,
        meanScore: 0.9,
        minScore: 0.9,
        maxScore: 0.9,
        deltaVsControl: 0.5,
      },
      {
        variant: "control",
        total: 2,
        scored: 1,
        expired: 1,
        pending: 0,
        errors: 1,
        meanScore: 0.4,
        minScore: 0.2,
        maxScore: 0.6,
        deltaVsControl: 0,
      },
      {
        variant: "unassigned",
        total: 1,
        scored: 0,
        expired: 0,
        pending: 1,
        errors: 0,
        meanScore: null,
        minScore: null,
        maxScore: null,
        deltaVsControl: null,
      },
    ]);

    const noControl = summarizeVariants(tracer.list());
    expect(noControl.every((row) => row.deltaVsControl === null)).toBe(true);
  });
});

describe("classifyTrajectory & summarizeTrajectories", () => {
  it("classifies traces into golden, failure, middling, and pending buckets", () => {
    const tracer = createChatTracer();
    const golden = tracer.start({ name: "t", sessionId: "s1", variant: "v1" });
    golden.end({ status: "ok" });
    tracer.setOutcome(golden.traceId, { status: "scored", score: 0.9 });

    const middling = tracer.start({ name: "t", sessionId: "s1" });
    middling.end({ status: "ok" });
    tracer.setOutcome(middling.traceId, { status: "scored", score: 0.65 });

    const lowScore = tracer.start({ name: "t", sessionId: "s1" });
    lowScore.end({ status: "ok" });
    tracer.setOutcome(lowScore.traceId, { status: "scored", score: 0.3 });

    const expired = tracer.start({ name: "t", sessionId: "s1" });
    expired.end({ status: "ok" });
    tracer.setOutcome(expired.traceId, { status: "expired", score: 0 });

    const errored = tracer.start({ name: "t", sessionId: "s1" });
    errored.end({ status: "error", errorCode: "UPSTREAM_ERROR" });

    const pendingClosed = tracer.start({ name: "t", sessionId: "s1" });
    pendingClosed.end({ status: "ok" });

    const openTrace = tracer.start({ name: "t", sessionId: "s1" });

    const get = (id: string) => {
      const trace = tracer.get(id);
      if (trace === null) throw new Error("missing");
      return trace;
    };

    expect(classifyTrajectory(get(golden.traceId))).toMatchObject({
      bucket: "golden",
      reasons: ["score_meets_golden_threshold"],
    });
    expect(classifyTrajectory(get(middling.traceId))).toMatchObject({
      bucket: "middling",
      reasons: ["score_between_thresholds"],
    });
    expect(classifyTrajectory(get(lowScore.traceId))).toMatchObject({
      bucket: "failure",
      reasons: ["score_below_failure_threshold"],
    });
    expect(classifyTrajectory(get(expired.traceId))).toMatchObject({
      bucket: "failure",
      reasons: ["outcome_expired"],
    });
    expect(classifyTrajectory(get(errored.traceId))).toMatchObject({
      bucket: "failure",
      reasons: ["trace_error"],
    });
    expect(classifyTrajectory(get(pendingClosed.traceId))).toMatchObject({
      bucket: "pending",
      reasons: ["outcome_pending"],
    });
    expect(classifyTrajectory(get(openTrace.traceId))).toMatchObject({
      bucket: "pending",
      reasons: ["trace_open"],
    });

    expect(summarizeTrajectories(tracer.list())).toEqual({
      golden: 1,
      failure: 3,
      middling: 1,
      pending: 2,
      total: 7,
    });

    expect(() =>
      classifyTrajectory(get(golden.traceId), {
        failureMaxScore: 0.8,
        goldenMinScore: 0.7,
      })
    ).toThrow(RangeError);
    expect(() =>
      summarizeTrajectories([], {
        failureMaxScore: -0.1,
        goldenMinScore: 0.9,
      })
    ).toThrow(RangeError);
  });
});
