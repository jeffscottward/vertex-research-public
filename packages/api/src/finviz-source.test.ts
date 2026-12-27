import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FINVIZ_TEST_CHALLENGE,
  finvizTestPage,
} from "./finviz/finviz-page.fixture.ts";
import {
  createFinvizPageSource,
  type FinvizFetch,
  finvizStockUrl,
} from "./server/finviz-source.ts";

const NOW = new Date("2026-12-28T15:00:00.000Z");
const HOUR = 3_600_000;

const readWith = async (answer: () => Response | Promise<Response>) => {
  const doFetch = vi.fn<FinvizFetch>(async () => answer());
  const result = await createFinvizPageSource(doFetch).read("ACME");
  expect(doFetch).toHaveBeenCalledTimes(1);
  return {
    init: doFetch.mock.calls[0]?.[1],
    result,
    url: doFetch.mock.calls[0]?.[0],
  };
};

const status = (code: number, headers: Record<string, string> = {}) =>
  readWith(() => new Response("no", { headers, status: code }));

describe("createFinvizPageSource", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sends one plain request that names Vertex, without a cookie", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const { init, result, url } = await readWith(
      () => new Response(finvizTestPage())
    );
    expect(url).toBe("https://finviz.com/stock?t=ACME");
    expect(init).toEqual({
      headers: {
        accept: "text/html",
        "user-agent": "VertexResearch/1.0 (personal research reader)",
      },
      redirect: "manual",
      signal: timeout.mock.results[0]?.value,
    });
    expect(timeout).toHaveBeenCalledExactlyOnceWith(10_000);
    expect(result).toMatchObject({
      detail: { name: "Acme Test & Sons" },
      type: "detail",
    });
  });

  it("uses the global fetch by default", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 404 }))
    );
    expect(await createFinvizPageSource().read("NONE")).toEqual({
      type: "not_covered",
    });
  });

  it.each([
    [undefined, HOUR],
    ["60", HOUR],
    ["7200", 2 * HOUR],
    ["999999", 24 * HOUR],
    ["Mon, 28 Dec 2026 18:00:00 GMT", 3 * HOUR],
    ["soon", HOUR],
  ])("pauses after HTTP 429 with Retry-After %s", async (header, pauseMs) => {
    const { result } = await status(
      429,
      header === undefined ? {} : { "retry-after": header }
    );
    expect(result).toEqual({
      pauseMs,
      reason: "Finviz refused the request (HTTP 429)",
      type: "refused",
    });
  });

  it.each([401, 403, 451])("pauses a day after HTTP %i", async (code) => {
    expect((await status(code)).result).toEqual({
      pauseMs: 24 * HOUR,
      reason: `Finviz refused the request (HTTP ${code})`,
      type: "refused",
    });
  });

  it.each([400, 500, 503])("pauses 10 minutes after HTTP %i", async (code) => {
    expect((await status(code)).result).toEqual({
      pauseMs: HOUR / 6,
      reason: `Finviz answered HTTP ${code}`,
      type: "refused",
    });
  });

  it("does not follow a redirect", async () => {
    const day = {
      pauseMs: 24 * HOUR,
      reason: "Finviz sent the reader to another page",
      type: "refused",
    };
    expect((await status(302, { location: "/login" })).result).toEqual(day);
    expect((await status(302)).result).toEqual(day);
    expect(
      (await status(301, { location: "https://evil.test/stock?t=X" })).result
    ).toEqual(day);
    expect((await status(301, { location: "http://[" })).result).toEqual(day);
    // A renamed ticker is a fact about one symbol.
    expect((await status(301, { location: "/stock?t=NEW" })).result).toEqual({
      type: "unreadable",
    });
  });

  it("pauses a day when the answer is a bot check", async () => {
    const { result } = await readWith(
      () => new Response(FINVIZ_TEST_CHALLENGE)
    );
    expect(result).toEqual({
      pauseMs: 24 * HOUR,
      reason: "Finviz did not send a stock page",
      type: "refused",
    });
  });

  it("does not read a page above the size limit or in another form", async () => {
    const big = await readWith(
      () => new Response("x", { headers: { "content-length": "3000000" } })
    );
    expect(big.result).toEqual({ type: "unreadable" });
    // No declared length: the body itself is counted.
    const streamed = await readWith(
      () =>
        new Response(
          new ReadableStream({
            pull: (controller) => {
              controller.enqueue(new Uint8Array(1024 * 1024));
            },
          })
        )
    );
    expect(streamed.result).toEqual({ type: "unreadable" });
    const other = await readWith(
      () => new Response(finvizTestPage({ ticker: "OTHER" }))
    );
    expect(other.result).toEqual({ type: "unreadable" });
  });

  it("keeps a refusal when the connection breaks after the status", async () => {
    const { result } = await readWith(
      () =>
        new Response(
          new ReadableStream({
            cancel: () => Promise.reject(new Error("reset")),
          }),
          { status: 403 }
        )
    );
    expect(result).toMatchObject({ pauseMs: 24 * HOUR, type: "refused" });
  });

  it("pauses 10 minutes when Finviz stops in the middle of the page", async () => {
    const { result } = await readWith(
      () =>
        new Response(
          new ReadableStream({
            pull: (controller) => {
              controller.error(new DOMException("time", "TimeoutError"));
            },
          })
        )
    );
    expect(result).toMatchObject({ pauseMs: HOUR / 6, type: "refused" });
  });

  it("pauses 10 minutes when Finviz does not answer", async () => {
    const { result } = await readWith(() =>
      Promise.reject(new TypeError("socket closed"))
    );
    expect(result).toEqual({
      pauseMs: HOUR / 6,
      reason: "Finviz did not answer",
      type: "refused",
    });
  });
});

describe("finvizStockUrl", () => {
  it("links the public page", () => {
    expect(finvizStockUrl("BRK-B")).toBe("https://finviz.com/stock?t=BRK-B");
  });
});
