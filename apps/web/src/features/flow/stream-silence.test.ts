import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { withSilenceLimit } from "./stream-silence.ts";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const never = <T>() => new Promise<T>(() => undefined);

describe("withSilenceLimit", () => {
  it("passes every event through, then closes the connection", async () => {
    let connection: AbortSignal | null = null;
    const stream = withSilenceLimit(
      async (signal) => {
        connection = signal;
        return (async function* () {
          yield 1;
          yield 2;
        })();
      },
      10_000,
      new AbortController().signal
    );
    const seen: number[] = [];
    for await (const value of stream) seen.push(value);
    expect(seen).toEqual([1, 2]);
    expect(connection).toMatchObject({ aborted: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("throws when the request or the next event takes longer than the limit", async () => {
    const outer = new AbortController();
    const silentRequest = withSilenceLimit<number>(
      () => never(),
      10_000,
      outer.signal
    ).next();
    const failedRequest = expect(silentRequest).rejects.toThrow(
      "No stream event for 10 s"
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await failedRequest;

    const signals: AbortSignal[] = [];
    const stream = withSilenceLimit(
      async (signal) => {
        signals.push(signal);
        return (async function* () {
          yield 1;
          await never();
        })();
      },
      10_000,
      outer.signal
    );
    expect(await stream.next()).toEqual({ done: false, value: 1 });
    // Time between two reads of the consumer does not count.
    await vi.advanceTimersByTimeAsync(60_000);
    const second = stream.next();
    const failedEvent = expect(second).rejects.toThrow("No stream event");
    await vi.advanceTimersByTimeAsync(9999);
    expect(signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await failedEvent;
    expect(signals[0]?.aborted).toBe(true);
    expect(outer.signal.aborted).toBe(false);
  });

  it("closes the connection when the caller aborts and passes stream errors on", async () => {
    const outer = new AbortController();
    const signals: AbortSignal[] = [];
    const stream = withSilenceLimit<number>(
      (signal) => {
        signals.push(signal);
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("closed")));
        });
      },
      10_000,
      outer.signal
    );
    const failed = expect(stream.next()).rejects.toThrow("closed");
    outer.abort();
    await failed;
    expect(signals[0]?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
