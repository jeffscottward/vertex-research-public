import { describe, expect, it, vi } from "vitest";
import {
  isStepUpRequiredError,
  runWithOrderStepUp,
} from "./use-order-step-up.ts";

describe("use-order-step-up", () => {
  it("identifies STEP_UP_REQUIRED errors", () => {
    expect(isStepUpRequiredError({ code: "STEP_UP_REQUIRED" })).toBe(true);
    expect(isStepUpRequiredError({ code: "FORBIDDEN" })).toBe(false);
    expect(isStepUpRequiredError(null)).toBe(false);
    expect(isStepUpRequiredError("boom")).toBe(false);
  });

  it("returns action result directly when no step-up is required", async () => {
    const verify = vi.fn();
    expect(await runWithOrderStepUp(async () => "ok", verify)).toBe("ok");
    expect(verify).not.toHaveBeenCalled();
  });

  it("runs passkey factor check and retries action once on STEP_UP_REQUIRED", async () => {
    const action = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce({ code: "STEP_UP_REQUIRED" })
      .mockResolvedValueOnce("sent");
    const verify = vi.fn(async () => ({
      ok: true as const,
      verifiedAt: "2026-12-03T12:00:00.000Z",
    }));

    expect(await runWithOrderStepUp(action, verify)).toBe("sent");
    expect(verify).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("throws factor error message if passkey check fails and rethrows non-step-up errors", async () => {
    const verifyFail = vi.fn(async () => ({
      code: "PASSKEY_CANCELLED",
      message: "Passkey check cancelled. Try again.",
      ok: false as const,
    }));
    await expect(
      runWithOrderStepUp(async () => {
        throw { code: "STEP_UP_REQUIRED" };
      }, verifyFail)
    ).rejects.toThrow("Passkey check cancelled. Try again.");

    await expect(
      runWithOrderStepUp(async () => {
        throw new Error("other error");
      }, verifyFail)
    ).rejects.toThrow("other error");
  });
});
