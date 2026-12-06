import { describe, expect, it } from "vitest";
import { boundedCall, readBoundedJson } from "./safety.ts";

describe("notification safety helpers", () => {
  it("short-circuits boundedCall when parent signal is already aborted or aborts before microtask", async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    expect(
      await boundedCall(async () => "never", 50, preAborted.signal)
    ).toEqual({ ok: false });

    const racing = new AbortController();
    const pending = boundedCall(async () => "never", 50, racing.signal);
    racing.abort();
    expect(await pending).toEqual({ ok: false });
  });

  it("handles aborted signals, oversized bodies, null bodies, and rejecting cancels in readBoundedJson", async () => {
    const rejectingStream = () =>
      new ReadableStream<Uint8Array>({
        cancel: () => Promise.reject(new Error("cancel rejected")),
      });

    // Already aborted before reading
    const aborted = new AbortController();
    aborted.abort();
    expect(
      await readBoundedJson(new Response(rejectingStream()), aborted.signal)
    ).toBeUndefined();

    // Declared content-length over 8192 with rejecting cancel
    expect(
      await readBoundedJson(
        new Response(rejectingStream(), {
          headers: { "content-length": "99999" },
        }),
        new AbortController().signal
      )
    ).toBeUndefined();

    // Null body
    expect(
      await readBoundedJson(
        new Response(null, { status: 200 }),
        new AbortController().signal
      )
    ).toBeUndefined();

    // Streamed body exceeding 8192 whose finally reader.cancel() rejects
    expect(
      await readBoundedJson(
        new Response(
          new ReadableStream<Uint8Array>(
            {
              cancel: () => Promise.reject(new Error("finally cancel failed")),
              pull(controller) {
                controller.enqueue(new Uint8Array(9000));
              },
            },
            { highWaterMark: 0 }
          )
        ),
        new AbortController().signal
      )
    ).toBeUndefined();

    // Abort during pull() with rejecting reader.cancel()
    const pullAbort = new AbortController();
    expect(
      await readBoundedJson(
        new Response(
          new ReadableStream<Uint8Array>(
            {
              cancel: () => Promise.reject(new Error("abort cancel failed")),
              pull() {
                pullAbort.abort();
              },
            },
            { highWaterMark: 0 }
          )
        ),
        pullAbort.signal
      )
    ).toBeUndefined();
    await Promise.resolve();
  });
});
