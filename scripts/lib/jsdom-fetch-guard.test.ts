import { describe, expect, it, vi } from "vitest";

import {
  type FetchGuardTarget,
  installJsdomFetchGuard,
} from "./jsdom-fetch-guard.ts";

describe("installJsdomFetchGuard", () => {
  it("leaves fetch untouched in Node environments where window is undefined", () => {
    const original = vi.fn<typeof globalThis.fetch>();
    const target: FetchGuardTarget = { fetch: original };

    expect(installJsdomFetchGuard(target)).toBe(false);
    expect(target.fetch).toBe(original);
    expect(installJsdomFetchGuard()).toBe(false);
  });

  it("installs a rejecting fetch guard when window is defined and formats string, URL, and Request inputs", async () => {
    const original = vi.fn<typeof globalThis.fetch>();
    const target: FetchGuardTarget = { fetch: original, window: {} };

    expect(installJsdomFetchGuard(target)).toBe(true);
    expect(target.fetch).not.toBe(original);
    const guarded = target.fetch;
    if (guarded === undefined) {
      throw new Error("Expected guarded fetch to be installed");
    }

    await expect(guarded("http://localhost:3000/api/orpc/x")).rejects.toThrow(
      "Unstubbed fetch in jsdom test: http://localhost:3000/api/orpc/x. Stub globalThis.fetch or inject a fake gateway."
    );
    await expect(
      guarded(new URL("http://localhost:3000/api/orpc/y"))
    ).rejects.toThrow(
      "Unstubbed fetch in jsdom test: http://localhost:3000/api/orpc/y. Stub globalThis.fetch or inject a fake gateway."
    );
    await expect(
      guarded(new Request("http://localhost:3000/api/orpc/z"))
    ).rejects.toThrow(
      "Unstubbed fetch in jsdom test: http://localhost:3000/api/orpc/z. Stub globalThis.fetch or inject a fake gateway."
    );
  });

  it("imports the setup module without throwing in Node", async () => {
    const before = globalThis.fetch;
    // Dynamic import exercises the setup module's top-level side effect inside this test case.
    await import("./jsdom-fetch-guard-setup.ts");
    expect(globalThis.fetch).toBe(before);
  });
});
