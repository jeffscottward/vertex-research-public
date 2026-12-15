// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { settleAfterTeardown } from "./settle-after-teardown.ts";

describe("settleAfterTeardown", () => {
  it("captures unhandled rejections emitted after window teardown and restores window without unstubbing other globals", async () => {
    const customFetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal("fetch", customFetch);
    const page = window;
    const unmounted = vi.fn(async () => undefined);
    const boom = new Error("late setState boom");

    const unhandled = await settleAfterTeardown(unmounted, [
      () => {
        expect(globalThis.window).toBeUndefined();
        void Promise.reject(boom);
      },
    ]);

    expect(unmounted).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([boom]);
    expect(window).toBe(page);
    expect(globalThis.fetch).toBe(customFetch);
    vi.unstubAllGlobals();
  });
});
