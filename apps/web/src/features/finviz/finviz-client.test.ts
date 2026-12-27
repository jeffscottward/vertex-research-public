// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createBrowserFinvizGateway,
  FINVIZ_BUSY_RETRIES,
  FINVIZ_BUSY_RETRY_MS,
  loadFinviz,
} from "./finviz-client.ts";

const busy = () => Object.assign(new Error("Another read"), { code: "BUSY" });

describe("loadFinviz", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("stops asking when the server stays busy", async () => {
    const read = vi.fn(async () => {
      throw busy();
    });
    const result = loadFinviz(read, new AbortController().signal).catch(
      (error: unknown) => error
    );
    await vi.advanceTimersByTimeAsync(
      FINVIZ_BUSY_RETRIES * FINVIZ_BUSY_RETRY_MS
    );
    expect(await result).toMatchObject({ code: "BUSY" });
    expect(read).toHaveBeenCalledTimes(FINVIZ_BUSY_RETRIES + 1);
  });

  it("calls each procedure on the page origin", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        Response.json({ json: {} }, { status: 503 })
      );
    const gateway = createBrowserFinvizGateway();
    await gateway.list({ list: "upgrades" }).catch(() => undefined);
    await gateway.industries().catch(() => undefined);
    const urls = fetchSpy.mock.calls.map(([input]) =>
      input instanceof Request ? input.url : String(input)
    );
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("finviz/list");
    expect(urls[1]).toContain("finviz/industries");
  });
});
