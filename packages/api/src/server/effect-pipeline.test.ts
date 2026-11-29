import { Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import {
  fetchWithSignalEffect,
  isolateStepEffect,
  PipelineInvalidJsonError,
  PipelineResponseTooLargeError,
  PipelineTimeoutError,
  PipelineTransportError,
  parseJsonEffect,
  readCappedBodyEffect,
  withAbortTimeoutEffect,
} from "./effect-pipeline.ts";

describe("effect-pipeline", () => {
  it("cleans up abort timers on normal completion and aborts on timeout", async () => {
    const value = await Effect.runPromise(
      withAbortTimeoutEffect(500, (signal) =>
        Effect.sync(() => (signal.aborted ? "aborted" : "ok"))
      )
    );
    expect(value).toBe("ok");

    const timedOut = await Effect.runPromise(
      withAbortTimeoutEffect(5, (signal) =>
        fetchWithSignalEffect(
          (_url, init) =>
            new Promise<Response>((_resolve, reject) => {
              init.signal?.addEventListener("abort", () =>
                reject(new Error("aborted"))
              );
            }),
          "https://example.test/slow",
          { method: "GET" },
          signal
        ).pipe(Effect.flip)
      )
    );
    expect(timedOut).toBeInstanceOf(PipelineTimeoutError);

    // External fiber interruption aborts the scoped AbortController cleanly
    let observedSignal: AbortSignal | null = null;
    const fiber = Effect.runFork(
      withAbortTimeoutEffect(60_000, (signal) => {
        observedSignal = signal;
        return Effect.never;
      })
    );
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(observedSignal).not.toBeNull();
    expect((observedSignal as unknown as AbortSignal).aborted).toBe(true);
  });

  it("maps transport failures distinct from abort timeouts", async () => {
    const controller = new AbortController();
    const err = await Effect.runPromise(
      fetchWithSignalEffect(
        async () => {
          throw new Error("socket closed");
        },
        "https://example.test/fail",
        { method: "GET" },
        controller.signal
      ).pipe(Effect.flip)
    );
    expect(err).toBeInstanceOf(PipelineTransportError);
  });

  it("reads capped response bodies, handles empty bodies, caps oversized bodies, and maps stream failures", async () => {
    // Empty body (null)
    const empty = await Effect.runPromise(
      readCappedBodyEffect(new Response(null), 64)
    );
    expect(empty).toBe("");

    // Normal multi-chunk body
    const encoder = new TextEncoder();
    const multiChunk = new Response(
      new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(encoder.encode("hello "));
          ctrl.enqueue(encoder.encode("world"));
          ctrl.close();
        },
      })
    );
    expect(await Effect.runPromise(readCappedBodyEffect(multiChunk, 64))).toBe(
      "hello world"
    );

    // Oversized body triggers reader.cancel() and PipelineResponseTooLargeError
    let cancelled = false;
    const oversized = new Response(
      new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true;
        },
        start(ctrl) {
          ctrl.enqueue(encoder.encode("0123456789"));
        },
      })
    );
    const tooLarge = await Effect.runPromise(
      readCappedBodyEffect(oversized, 4).pipe(Effect.flip)
    );
    expect(tooLarge).toBeInstanceOf(PipelineResponseTooLargeError);
    expect(cancelled).toBe(true);

    // Oversized body where reader.cancel() rejects still fails with PipelineResponseTooLargeError
    const failingCancel = {
      body: {
        getReader: () => ({
          cancel: async () => {
            throw new Error("cancel failed");
          },
          read: async () => ({
            done: false,
            value: encoder.encode("0123456789"),
          }),
        }),
      },
    } as unknown as Response;
    const tooLargeAfterCancelFail = await Effect.runPromise(
      readCappedBodyEffect(failingCancel, 4).pipe(Effect.flip)
    );
    expect(tooLargeAfterCancelFail).toBeInstanceOf(
      PipelineResponseTooLargeError
    );

    // Stream read transport error vs timeout error
    const brokenStream = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull() {
            return Promise.reject(new Error("stream reset"));
          },
        })
      );
    const transportErr = await Effect.runPromise(
      readCappedBodyEffect(brokenStream(), 64).pipe(Effect.flip)
    );
    expect(transportErr).toBeInstanceOf(PipelineTransportError);

    const abortedController = new AbortController();
    abortedController.abort();
    const timeoutErr = await Effect.runPromise(
      readCappedBodyEffect(brokenStream(), 64, abortedController.signal).pipe(
        Effect.flip
      )
    );
    expect(timeoutErr).toBeInstanceOf(PipelineTimeoutError);

    // Locked ReadableStream (synchronous getReader throw) maps to PipelineTransportError
    const locked = new Response("already consumed");
    locked.body?.getReader();
    const lockedErr = await Effect.runPromise(
      readCappedBodyEffect(locked, 64).pipe(Effect.flip)
    );
    expect(lockedErr).toBeInstanceOf(PipelineTransportError);
  });
  it("parses valid JSON and fails with PipelineInvalidJsonError on invalid JSON", async () => {
    expect(await Effect.runPromise(parseJsonEffect('{"ok":true}'))).toEqual({
      ok: true,
    });
    const invalid = await Effect.runPromise(
      parseJsonEffect("{bad").pipe(Effect.flip)
    );
    expect(invalid).toBeInstanceOf(PipelineInvalidJsonError);
  });

  it("isolates failing steps without throwing", async () => {
    expect(
      await Effect.runPromise(
        isolateStepEffect(
          async () => "done",
          () => "fallback"
        )
      )
    ).toBe("done");
    expect(
      await Effect.runPromise(
        isolateStepEffect(
          async () => {
            throw new Error("boom");
          },
          (err) => (err instanceof Error ? err.message : "unknown")
        )
      )
    ).toBe("boom");
  });
});
