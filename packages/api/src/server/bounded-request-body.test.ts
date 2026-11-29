import { describe, expect, it, vi } from "vitest";

import { bufferBoundedRequest } from "./bounded-request-body.ts";

const URL_UNDER_TEST = "http://vertex.localhost/api/example";
const LIMIT = 8;

const chunkedBody = (
  chunks: readonly string[],
  onCancel: () => void = () => undefined
): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    cancel: onCancel,
    pull: (controller) => {
      const chunk = chunks[index];
      index += 1;
      if (chunk === undefined) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(chunk));
    },
  });
};

const streamed = (
  body: ReadableStream<Uint8Array>,
  headers: Record<string, string> = {}
): Request =>
  new Request(URL_UNDER_TEST, {
    body,
    duplex: "half",
    headers,
    method: "POST",
  } as RequestInit);

describe("bufferBoundedRequest", () => {
  it("returns the same request when there is no body", async () => {
    const request = new Request(URL_UNDER_TEST, { method: "POST" });
    const bounded = await bufferBoundedRequest(request, LIMIT);
    expect(bounded.tooLarge).toBe(false);
    return expect(bounded.request).toBe(request);
  });

  it("buffers a chunked body within the limit and sets content-length to the byte count", async () => {
    const bounded = await bufferBoundedRequest(
      streamed(chunkedBody(["abcd", "efgh"])),
      LIMIT
    );
    expect(bounded.tooLarge).toBe(false);
    expect(bounded.request.method).toBe("POST");
    expect(bounded.request.url).toBe(URL_UNDER_TEST);
    expect(bounded.request.headers.get("content-length")).toBe("8");
    return expect(await bounded.request.text()).toBe("abcdefgh");
  });

  it("counts bytes, not characters", async () => {
    // Four characters, twelve UTF-8 bytes.
    const bounded = await bufferBoundedRequest(
      streamed(chunkedBody(["€€€€"])),
      LIMIT
    );
    return expect(bounded.tooLarge).toBe(true);
  });

  it("stops reading and cancels the stream once a chunked body without content-length passes the limit", async () => {
    const onCancel = vi.fn();
    const request = streamed(
      chunkedBody(["abcd", "efgh", "i", "never read"], onCancel)
    );
    expect(request.headers.has("content-length")).toBe(false);
    const bounded = await bufferBoundedRequest(request, LIMIT);
    expect(bounded.tooLarge).toBe(true);
    return expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("reports too large when cancelling the over-limit stream fails", async () => {
    const bounded = await bufferBoundedRequest(
      streamed(
        chunkedBody(["abcdefghi"], () => {
          throw new Error("cancel failed");
        })
      ),
      LIMIT
    );
    return expect(bounded.tooLarge).toBe(true);
  });

  it("answers a declared over-limit length without reading the body", async () => {
    const onCancel = vi.fn();
    const bounded = await bufferBoundedRequest(
      streamed(chunkedBody(["ab"], onCancel), { "content-length": "9" }),
      LIMIT
    );
    expect(bounded.tooLarge).toBe(true);
    return expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("answers a declared over-limit length when the body is absent or its cancel fails", async () => {
    const absent = await bufferBoundedRequest(
      new Request(URL_UNDER_TEST, {
        headers: { "content-length": "9" },
        method: "POST",
      }),
      LIMIT
    );
    const failing = await bufferBoundedRequest(
      streamed(
        chunkedBody(["ab"], () => {
          throw new Error("cancel failed");
        }),
        { "content-length": "9" }
      ),
      LIMIT
    );
    return expect([absent.tooLarge, failing.tooLarge]).toEqual([true, true]);
  });

  it.each(["8", "1e9", "-9", "9.5", "0x10", ""])(
    "measures the real body when content-length is %j",
    async (declared) => {
      const bounded = await bufferBoundedRequest(
        streamed(chunkedBody(["abcd"]), { "content-length": declared }),
        LIMIT
      );
      expect(bounded.tooLarge).toBe(false);
      return expect(await bounded.request.text()).toBe("abcd");
    }
  );

  return it.each(["1e9", "-9", "9.5"])(
    "enforces the limit on the real body when content-length is %j",
    async (declared) => {
      const bounded = await bufferBoundedRequest(
        streamed(chunkedBody(["abcdefghi"]), { "content-length": declared }),
        LIMIT
      );
      return expect(bounded.tooLarge).toBe(true);
    }
  );
});
