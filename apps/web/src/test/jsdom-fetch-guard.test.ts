// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

describe("jsdom fetch guard setup", () => {
  it("rejects unstubbed fetch immediately without issuing a network request and shares globalThis.fetch with window.fetch", async () => {
    expect(window.fetch).toBe(globalThis.fetch);
    await expect(
      fetch("http://localhost:3000/api/orpc/paperOrders/status")
    ).rejects.toThrow(
      "Unstubbed fetch in jsdom test: http://localhost:3000/api/orpc/paperOrders/status. Stub globalThis.fetch or inject a fake gateway."
    );
  });

  it("restores the guard after vi.stubGlobal and vi.unstubAllGlobals", async () => {
    const custom = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", custom);
    const res = await fetch("http://localhost:3000/custom");
    expect(await res.text()).toBe("ok");
    expect(custom).toHaveBeenCalledTimes(1);

    vi.unstubAllGlobals();
    await expect(fetch("http://localhost:3000/after-unstub")).rejects.toThrow(
      "Unstubbed fetch in jsdom test: http://localhost:3000/after-unstub."
    );
  });

  it("restores the guard after vi.spyOn and vi.restoreAllMocks", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("spied", { status: 200 }));
    const res = await fetch("http://localhost:3000/spied");
    expect(await res.text()).toBe("spied");
    expect(spy).toHaveBeenCalledTimes(1);

    vi.restoreAllMocks();
    await expect(fetch("http://localhost:3000/after-restore")).rejects.toThrow(
      "Unstubbed fetch in jsdom test: http://localhost:3000/after-restore."
    );
  });
});
