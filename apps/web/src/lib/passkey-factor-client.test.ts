import { describe, expect, it, vi } from "vitest";
import {
  redeemPasskeyEnrollmentCode,
  runPasskeyFactorCheck,
} from "./passkey-factor-client.ts";

const startAuthMock = vi.fn();

vi.mock("@simplewebauthn/browser", () => ({
  startAuthentication: (...args: unknown[]) => startAuthMock(...args),
}));

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });

describe("passkey-factor-client", () => {
  it("completes options -> startAuthentication -> verify flow", async () => {
    startAuthMock.mockResolvedValueOnce({ id: "cred-1", type: "public-key" });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ challenge: "ch-1", rpId: "localhost" })
      )
      .mockResolvedValueOnce(
        jsonResponse({ verifiedAt: "2026-12-03T12:00:00.000Z" })
      );

    const res = await runPasskeyFactorCheck(fetchMock);
    expect(res).toEqual({ ok: true, verifiedAt: "2026-12-03T12:00:00.000Z" });
  });

  it("returns error when options request fails", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          { code: "NO_PASSKEY_ENROLLED", message: "No passkey" },
          409
        )
      );
    expect(await runPasskeyFactorCheck(fetchMock)).toEqual({
      code: "NO_PASSKEY_ENROLLED",
      message: "No passkey",
      ok: false,
    });
  });

  it("returns PASSKEY_CANCELLED when browser ceremony throws", async () => {
    startAuthMock.mockRejectedValueOnce(new Error("AbortError"));
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ challenge: "ch-1" }));
    const res = await runPasskeyFactorCheck(fetchMock);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("PASSKEY_CANCELLED");
  });

  it("returns error when verify fails with invalid JSON", async () => {
    startAuthMock.mockResolvedValueOnce({ id: "cred-1" });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ challenge: "ch-1" }))
      .mockResolvedValueOnce(new Response("not-json", { status: 401 }));
    const res = await runPasskeyFactorCheck(fetchMock);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("PASSKEY_CHECK_FAILED");
  });

  it("redeems enrollment code and handles invalid code", async () => {
    const fetchOk = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ registrationAllowedUntil: "2026-12-03T12:10:00.000Z" })
      );
    expect(await redeemPasskeyEnrollmentCode("A".repeat(20), fetchOk)).toEqual({
      ok: true,
      registrationAllowedUntil: "2026-12-03T12:10:00.000Z",
    });

    const fetchFail = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          { code: "ENROLLMENT_CODE_INVALID", message: "Bad code" },
          400
        )
      );
    expect(
      await redeemPasskeyEnrollmentCode("B".repeat(20), fetchFail)
    ).toEqual({
      code: "ENROLLMENT_CODE_INVALID",
      message: "Bad code",
      ok: false,
    });
  });
});
