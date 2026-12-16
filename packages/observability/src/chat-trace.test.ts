import { describe, expect, it } from "vitest";

import { chatAttributes, createChatTracer } from "./chat-trace.ts";

const fixedNow = (): Date => new Date("2026-11-29T12:00:00.000Z");

const counterIds = (): (() => string) => {
  let next = 0;
  return () => {
    next += 1;
    return `id-${next}`;
  };
};

const manualClock = (): Readonly<{
  clock: () => number;
  advance: (ms: number) => void;
}> => {
  let now = 1000;
  return {
    advance: (ms) => {
      now += ms;
    },
    clock: () => now,
  };
};

describe("chatAttributes", () => {
  it("keeps short redacted primitives and drops nested payloads", () => {
    const attributes = chatAttributes({
      apiKey: "sk-or-v1-0123456789abcdef0123",
      flag: true,
      long: "x".repeat(500),
      messages: 4,
      nested: { prompt: "SECRET PROMPT" },
      none: null,
      note: "line\nbreak U1234567",
      list: ["SECRET"],
    });
    expect(attributes).toEqual({
      apiKey: "[REDACTED]",
      flag: true,
      long: "x".repeat(120),
      messages: 4,
      note: "line break [REDACTED_ACCOUNT]",
    });
    expect(chatAttributes(undefined)).toEqual({});
  });

  it("keeps at most 16 keys", () => {
    const many = Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [`k${index}`, index])
    );
    expect(Object.keys(chatAttributes(many))).toHaveLength(16);
  });
});

describe("createChatTracer", () => {
  it("records a turn with prompt, model, step and tool spans", () => {
    const time = manualClock();
    const tracer = createChatTracer({
      clock: time.clock,
      createId: counterIds(),
      now: fixedNow,
    });
    const trace = tracer.start({
      attributes: { mode: "plan" },
      model: "test/model",
      name: "assistant.turn",
      requestId: "req-1",
    });
    expect(trace.traceId).toBe("id-1");
    const prompt = trace.span({
      attributes: { messages: 3 },
      kind: "prompt",
      name: "prompt.build",
    });
    prompt.end();
    time.advance(5);
    const model = trace.span({ kind: "model", name: "model.call" });
    time.advance(40);
    model.end({ usage: { inputTokens: 100.7, outputTokens: -3 } });
    model.end({ status: "error" });
    const step = trace.span({ kind: "step", name: "step.1" });
    const tool = trace.span({
      kind: "tool",
      name: "tool.tasks_list",
      parentSpanId: step.spanId,
    });
    time.advance(10);
    tool.end({
      attributes: { resultChars: 20 },
      errorCode: "Tool call failed",
      status: "error",
    });
    step.end();
    const openSpan = trace.span({ kind: "model", name: "never.ended" });
    expect(openSpan.spanId).toBe("id-6");
    trace.end({ attributes: { stopReason: "completed" } });
    trace.end({ status: "error" });

    const recorded = tracer.get("id-1");
    expect(recorded).toMatchObject({
      attributes: { mode: "plan", stopReason: "completed" },
      droppedSpans: 0,
      durationMs: 55,
      errorCode: null,
      inputTokens: 100,
      model: "test/model",
      name: "assistant.turn",
      outputTokens: 0,
      requestId: "req-1",
      startedAt: "2026-11-29T12:00:00.000Z",
      status: "ok",
    });
    expect(
      recorded?.spans.map((span) => [
        span.kind,
        span.name,
        span.status,
        span.startOffsetMs,
        span.durationMs,
        span.parentSpanId,
      ])
    ).toEqual([
      ["prompt", "prompt.build", "ok", 0, 0, null],
      ["model", "model.call", "ok", 5, 40, null],
      ["step", "step.1", "ok", 45, 10, null],
      ["tool", "tool.tasks_list", "error", 45, 10, "id-4"],
      ["model", "never.ended", "open", 55, null, null],
    ]);
    expect(recorded?.spans[3]).toMatchObject({
      attributes: { resultChars: 20 },
      errorCode: "Tool call failed",
    });
    expect(Object.isFrozen(recorded)).toBe(true);
    expect(tracer.get("missing")).toBeNull();
  });

  it("lets the turn total replace the span sum and records failures", () => {
    const tracer = createChatTracer({ createId: counterIds() });
    const trace = tracer.start({ name: "assistant.turn" });
    trace
      .span({ kind: "model", name: "model.call" })
      .end({ usage: { inputTokens: 10, outputTokens: 5 } });
    trace.end({
      errorCode: "UPSTREAM_ERROR",
      status: "error",
      usage: { inputTokens: 12, outputTokens: 7 },
    });
    expect(tracer.list()[0]).toMatchObject({
      errorCode: "UPSTREAM_ERROR",
      inputTokens: 12,
      model: null,
      outputTokens: 7,
      requestId: null,
      status: "error",
    });
  });

  it("keeps the newest traces and caps spans per trace", () => {
    const tracer = createChatTracer({
      capacity: 2,
      createId: counterIds(),
      maxSpansPerTrace: 1,
    });
    const first = tracer.start({ name: "one" });
    tracer.start({ name: "two" });
    const third = tracer.start({ name: "three" });
    expect(tracer.list().map((trace) => trace.name)).toEqual(["three", "two"]);
    expect(tracer.list(1).map((trace) => trace.name)).toEqual(["three"]);
    expect(tracer.list(0)).toHaveLength(2);
    expect(tracer.get(first.traceId)).toBeNull();
    third.span({ kind: "tool", name: "kept" }).end();
    const dropped = third.span({ kind: "tool", name: "dropped" });
    dropped.end({ status: "error" });
    const stored = tracer.get(third.traceId);
    expect(stored?.spans).toHaveLength(1);
    expect(stored?.droppedSpans).toBe(1);
    tracer.reset();
    expect(tracer.list()).toEqual([]);
  });

  it("falls back to the default limits for invalid options", () => {
    const tracer = createChatTracer({ capacity: 0, maxSpansPerTrace: -1 });
    for (let index = 0; index < 60; index += 1)
      tracer.start({ name: `t${index}` });
    expect(tracer.list()).toHaveLength(50);
    const trace = tracer.start({ name: "spans" });
    for (let index = 0; index < 210; index += 1)
      trace.span({ kind: "tool", name: "s" });
    expect(tracer.get(trace.traceId)?.droppedSpans).toBe(10);
  });

  it("tracks session lineage, versions, sanitized metadata, and non-binary outcomes", () => {
    let tick = 1000;
    const tracer = createChatTracer({
      createId: counterIds(),
      now: () => new Date(tick),
    });
    const parent = tracer.start({
      name: "assistant.turn",
      sessionId: "thread-1",
      promptVersion: "assistant-prompt-v1",
      toolsetVersion: "assistant-tools-v1",
      variant: "canary-a",
    });
    parent.end({ status: "ok" });

    tick = 2000;
    const child = tracer.start({
      name: "subagent.research",
      sessionId: "thread-1",
      parentTraceId: parent.traceId,
      variant: "  sk-secret12345678901234567890123456  ",
    });
    child.end({ status: "ok" });

    const other = tracer.start({
      name: "assistant.turn",
      sessionId: "thread-2",
    });
    other.end({ status: "ok" });

    const initial = tracer.get(parent.traceId);
    expect(initial).toMatchObject({
      sessionId: "thread-1",
      parentTraceId: null,
      promptVersion: "assistant-prompt-v1",
      toolsetVersion: "assistant-tools-v1",
      variant: "canary-a",
      outcome: {
        status: "pending",
        score: null,
        reason: null,
        updatedAt: null,
      },
    });
    expect(Object.isFrozen(initial?.outcome)).toBe(true);

    const childTrace = tracer.get(child.traceId);
    expect(childTrace?.parentTraceId).toBe(parent.traceId);
    expect(childTrace?.variant).not.toContain("sk-secret");

    expect(tracer.listBySession("thread-1").map((t) => t.traceId)).toEqual([
      child.traceId,
      parent.traceId,
    ]);
    expect(tracer.listBySession("thread-1", 1).map((t) => t.traceId)).toEqual([
      child.traceId,
    ]);
    expect(tracer.listBySession("thread-1", 0)).toHaveLength(2);
    expect(tracer.listBySession("   ")).toEqual([]);

    expect(tracer.setOutcome("missing", { status: "scored", score: 0.9 })).toBe(
      false
    );
    expect(() =>
      tracer.setOutcome(parent.traceId, { status: "scored" })
    ).toThrow(RangeError);
    expect(() =>
      tracer.setOutcome(parent.traceId, { status: "scored", score: Number.NaN })
    ).toThrow(RangeError);

    tick = 3000;
    expect(
      tracer.setOutcome(parent.traceId, {
        status: "scored",
        score: 1.4,
        reason: "Accepted by U1234567 with Bearer secret_token_12345",
      })
    ).toBe(true);
    expect(tracer.get(parent.traceId)?.outcome).toEqual({
      status: "scored",
      score: 1,
      reason: expect.not.stringContaining("U1234567"),
      updatedAt: "1970-01-01T00:00:03.000Z",
    });
    expect(tracer.get(parent.traceId)?.outcome.reason).not.toContain(
      "secret_token_12345"
    );

    expect(
      tracer.setOutcome(parent.traceId, {
        status: "scored",
        score: -0.5,
        reason: "   ",
      })
    ).toBe(true);
    expect(tracer.get(parent.traceId)?.outcome).toMatchObject({
      status: "scored",
      score: 0,
      reason: null,
    });

    expect(tracer.setOutcome(child.traceId, { status: "expired" })).toBe(true);
    expect(tracer.get(child.traceId)?.outcome).toMatchObject({
      status: "expired",
      score: null,
    });

    expect(
      tracer.setOutcome(child.traceId, { status: "expired", score: 0.25 })
    ).toBe(true);
    expect(tracer.get(child.traceId)?.outcome).toMatchObject({
      status: "expired",
      score: 0.25,
    });

    expect(
      tracer.setOutcome(child.traceId, { status: "pending", score: 0.8 })
    ).toBe(true);
    expect(tracer.get(child.traceId)?.outcome).toMatchObject({
      status: "pending",
      score: null,
    });
  });
});
