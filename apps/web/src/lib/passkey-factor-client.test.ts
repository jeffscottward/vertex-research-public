import { describe, expect, it, vi } from "vitest";
import {
  redeemPasskeyEnrollmentCode,
  registerPasskey,
  runPasskeyFactorCheck,
} from "./passkey-factor-client.ts";

const startAuthMock = vi.fn();
const startRegMock = vi.fn();

vi.mock("@simplewebauthn/browser", () => ({
  startAuthentication: (...args: unknown[]) => startAuthMock(...args),
  startRegistration: (...args: unknown[]) => startRegMock(...args),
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

  it("registers a passkey and handles options, cancel, and verify errors", async () => {
    startRegMock.mockResolvedValueOnce({ id: "pk-new" });
    const fetchOk = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ challenge: "reg-1" }))
      .mockResolvedValueOnce(jsonResponse({ id: "pk-new" }));
    expect(await registerPasskey("My Key", fetchOk)).toEqual({ ok: true });

    const fetchForbidden = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          { code: "PASSKEY_REGISTRATION_NOT_ALLOWED", message: "No window" },
          403
        )
      );
    expect(await registerPasskey(undefined, fetchForbidden)).toEqual({
      code: "PASSKEY_REGISTRATION_NOT_ALLOWED",
      message: "No window",
      ok: false,
    });

    startRegMock.mockRejectedValueOnce(new Error("AbortError"));
    const fetchCancel = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ challenge: "reg-2" }));
    const cancelRes = await registerPasskey("My Key", fetchCancel);
    expect(cancelRes.ok).toBe(false);
    if (!cancelRes.ok) expect(cancelRes.code).toBe("PASSKEY_CANCELLED");

    startRegMock.mockResolvedValueOnce({ id: "pk-bad" });
    const fetchVerifyFail = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ challenge: "reg-3" }))
      .mockResolvedValueOnce(
        jsonResponse({ code: "BAD", message: "Failed" }, 400)
      );
    expect(await registerPasskey("My Key", fetchVerifyFail)).toEqual({
      code: "BAD",
      message: "Failed",
      ok: false,
    });

    const fetchOptionsNonJson = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("err", { status: 403 }));
    expect(await registerPasskey(undefined, fetchOptionsNonJson)).toEqual({
      code: "PASSKEY_REGISTRATION_NOT_ALLOWED",
      message: "Passkey registration is not allowed.",
      ok: false,
    });

    startRegMock.mockResolvedValueOnce({ id: "pk-bad-2" });
    const fetchVerifyNonJson = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ challenge: "reg-4" }))
      .mockResolvedValueOnce(new Response("err", { status: 500 }));
    expect(await registerPasskey("My Key", fetchVerifyNonJson)).toEqual({
      code: "PASSKEY_REGISTRATION_FAILED",
      message: "Passkey registration failed. Try again.",
      ok: false,
    });
  });
});
