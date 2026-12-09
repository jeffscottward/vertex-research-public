import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  parseServerEnv: vi.fn((): Record<string, unknown> => ({})),
}));

vi.mock("@darkfactory/config/server", () => ({
  parseServerEnv: mocks.parseServerEnv,
}));

import { isIbkrRecoveryConfigured } from "./ibkr-recovery-config.ts";

const VALID_TOKEN = "a".repeat(32);
const VALID_URL = "https://vps.tailnet.ts.net:8443/vertex-ibkr-recovery/v1";

afterEach(() => {
  mocks.parseServerEnv.mockReset();
});

describe("isIbkrRecoveryConfigured", () => {
  it("returns true when both recovery URL and token are configured", () => {
    mocks.parseServerEnv.mockReturnValue({
      VERTEX_IBKR_RECOVERY_TOKEN: VALID_TOKEN,
      VERTEX_IBKR_RECOVERY_URL: VALID_URL,
    });
    const env = { NODE_ENV: "test" };
    expect(isIbkrRecoveryConfigured(env)).toBe(true);
    expect(mocks.parseServerEnv).toHaveBeenCalledWith(env);
  });

  it("returns false when recovery URL or token is missing", () => {
    mocks.parseServerEnv.mockReturnValue({});
    expect(isIbkrRecoveryConfigured({})).toBe(false);

    mocks.parseServerEnv.mockReturnValue({
      VERTEX_IBKR_RECOVERY_URL: VALID_URL,
    });
    expect(isIbkrRecoveryConfigured({})).toBe(false);

    mocks.parseServerEnv.mockReturnValue({
      VERTEX_IBKR_RECOVERY_TOKEN: VALID_TOKEN,
    });
    expect(isIbkrRecoveryConfigured({})).toBe(false);
  });

  it("returns false when server env parsing throws", () => {
    mocks.parseServerEnv.mockImplementation(() => {
      throw new Error("invalid env");
    });
    expect(isIbkrRecoveryConfigured({})).toBe(false);
  });

  it("reads from process.env by default", () => {
    mocks.parseServerEnv.mockReturnValue({});
    expect(isIbkrRecoveryConfigured()).toBe(false);
    expect(mocks.parseServerEnv).toHaveBeenCalledWith(process.env);
  });
});
