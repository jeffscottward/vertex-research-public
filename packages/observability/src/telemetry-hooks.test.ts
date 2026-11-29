import { describe, expect, it } from "vitest";

import {
  createTelemetryRecorder,
  OTHER_OPERATION,
  percentile,
} from "./telemetry-hooks.ts";

const fixedNow = (): Date => new Date("2026-11-29T12:00:00.000Z");

const steppingClock = (steps: readonly number[]): (() => number) => {
  let index = 0;
  return () => {
    const value = steps[index] ?? 0;
    index += 1;
    return value;
  };
};

describe("percentile", () => {
  it("uses the nearest rank and handles empty samples", () => {
    expect(percentile([], 50)).toBe(0);
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
    expect(percentile([7], 0)).toBe(7);
  });
});

describe("createTelemetryRecorder", () => {
  it("counts calls, errors and latency per operation", () => {
    const recorder = createTelemetryRecorder({ now: fixedNow });
    recorder.record({ name: "todos.list", durationMs: 10, outcome: "success" });
    recorder.record({ name: "todos.list", durationMs: 30, outcome: "success" });
    recorder.record({
      name: "todos.list",
      durationMs: 20.123_45,
      outcome: "failure",
      errorCode: "NOT_FOUND",
    });
    recorder.record({ name: "slow", durationMs: 500, outcome: "failure" });
    recorder.record({
      name: "bad",
      durationMs: Number.NaN,
      outcome: "success",
    });
    recorder.record({ name: "", durationMs: -4, outcome: "success" });
    const [slow, todos, ...rest] = recorder.snapshot();
    expect(slow).toMatchObject({
      name: "slow",
      errors: 1,
      lastErrorCode: "error",
    });
    expect(todos).toEqual({
      avgMs: 20.041,
      count: 3,
      errors: 1,
      lastErrorCode: "NOT_FOUND",
      lastSeenAt: "2026-11-29T12:00:00.000Z",
      maxMs: 30,
      name: "todos.list",
      p50Ms: 20.123,
      p95Ms: 30,
      totalMs: 60.123,
    });
    expect(rest.map((stats) => [stats.name, stats.maxMs])).toEqual([
      ["bad", 0],
      [OTHER_OPERATION, 0],
    ]);
  });

  it("bounds the operation names and the latency window", () => {
    const recorder = createTelemetryRecorder({
      latencyWindow: 2,
      maxOperations: 2,
    });
    recorder.record({ name: "a", durationMs: 100, outcome: "success" });
    recorder.record({ name: "a", durationMs: 1, outcome: "success" });
    recorder.record({ name: "a", durationMs: 1, outcome: "success" });
    recorder.record({ name: "b", durationMs: 1, outcome: "success" });
    recorder.record({ name: "c", durationMs: 1, outcome: "success" });
    recorder.record({ name: "d", durationMs: 1, outcome: "success" });
    recorder.record({ name: "b", durationMs: 1, outcome: "success" });
    const names = recorder.snapshot().map((stats) => [stats.name, stats.count]);
    expect(names).toEqual([
      ["a", 3],
      ["b", 2],
      [OTHER_OPERATION, 2],
    ]);
    const first = recorder.snapshot()[0];
    expect(first?.p95Ms).toBe(1);
    expect(first?.maxMs).toBe(100);
    recorder.reset();
    expect(recorder.snapshot()).toEqual([]);
  });

  it("falls back to the defaults for invalid limits", () => {
    const recorder = createTelemetryRecorder({
      latencyWindow: 0,
      maxOperations: 1.5,
    });
    for (let index = 0; index < 3; index += 1)
      recorder.record({ name: `n${index}`, durationMs: 1, outcome: "success" });
    expect(recorder.snapshot()).toHaveLength(3);
  });

  it("times successful and failing work", async () => {
    const recorder = createTelemetryRecorder({
      clock: steppingClock([0, 5, 10, 25, 30, 31]),
    });
    await expect(recorder.time("ok", () => "value")).resolves.toBe("value");
    await expect(
      recorder.time(
        "fail",
        async () => {
          await Promise.resolve();
          throw new Error("boom");
        },
        () => "UPSTREAM"
      )
    ).rejects.toThrow("boom");
    await expect(
      recorder.time("plain", () => {
        throw new Error("plain");
      })
    ).rejects.toThrow("plain");
    const byName = new Map(
      recorder.snapshot().map((stats) => [stats.name, stats])
    );
    expect(byName.get("ok")).toMatchObject({ count: 1, errors: 0, maxMs: 5 });
    expect(byName.get("fail")).toMatchObject({
      errors: 1,
      lastErrorCode: "UPSTREAM",
      maxMs: 15,
    });
    expect(byName.get("plain")).toMatchObject({
      errors: 1,
      lastErrorCode: "error",
    });
    const timed = createTelemetryRecorder();
    await timed.time("default-clock", () => undefined);
    expect(timed.snapshot()[0]?.count).toBe(1);
  });
});
