import { describe, expect, it, vi } from "vitest";
import {
  getPasskeyFactorStatus,
  redeemPasskeyEnrollmentCode,
  registerPasskey,
  runPasskeyFactorCheck,
  sendPasskeyEnrollmentCode,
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

  it("handles options errors, 401 normalization, bad options JSON, and network errors", async () => {
    const fetchConflict = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          { code: "NO_PASSKEY_ENROLLED", message: "No passkey" },
          409
        )
      );
    expect(await runPasskeyFactorCheck(fetchConflict)).toEqual({
      code: "NO_PASSKEY_ENROLLED",
      message: "No passkey",
      ok: false,
    });

    const fetchUnauth = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("unauth", { status: 401 }));
    expect(await runPasskeyFactorCheck(fetchUnauth)).toEqual({
      code: "AUTH_REQUIRED",
      message: "Sign in to continue.",
      ok: false,
    });

    const fetchOptionsNetwork = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("offline"));
    expect(await runPasskeyFactorCheck(fetchOptionsNetwork)).toEqual({
      code: "OPTIONS_FAILED",
      message: "Passkey check failed. Try again.",
      ok: false,
    });

    const fetchOptionsBadJson = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("not-json", { status: 200 }));
    expect(await runPasskeyFactorCheck(fetchOptionsBadJson)).toEqual({
      code: "OPTIONS_FAILED",
      message: "Passkey check failed. Try again.",
      ok: false,
    });

    startAuthMock.mockResolvedValueOnce({ id: "cred-net" });
    const fetchVerifyNetwork = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ challenge: "ch-net" }))
      .mockRejectedValueOnce(new Error("offline"));
    expect(await runPasskeyFactorCheck(fetchVerifyNetwork)).toEqual({
      code: "PASSKEY_CHECK_FAILED",
      message: "Passkey check failed. Try again.",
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

  it("redeems enrollment code and classifies 400, 401, 429, 5xx, and network errors accurately", async () => {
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

    const fetchUnauth = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("unauth", { status: 401 }));
    expect(
      await redeemPasskeyEnrollmentCode("C".repeat(20), fetchUnauth)
    ).toEqual({
      code: "AUTH_REQUIRED",
      message: "Sign in to continue.",
      ok: false,
    });

    const fetchRateLimited = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ message: "Too many requests." }, 429)
      );
    expect(
      await redeemPasskeyEnrollmentCode("D".repeat(20), fetchRateLimited)
    ).toEqual({
      code: "RATE_LIMITED",
      message: "Too many requests.",
      ok: false,
    });

    const fetchRateLimitedNoBody = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("limit", { status: 429 }));
    expect(
      await redeemPasskeyEnrollmentCode("D".repeat(20), fetchRateLimitedNoBody)
    ).toEqual({
      code: "RATE_LIMITED",
      message: "Too many attempts. Try again later.",
      ok: false,
    });

    const fetchServerError = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("boom", { status: 503 }));
    expect(
      await redeemPasskeyEnrollmentCode("E".repeat(20), fetchServerError)
    ).toEqual({
      code: "ENROLLMENT_REDEEM_FAILED",
      message: "Could not redeem enrollment code. Try again.",
      ok: false,
    });

    const fetchNetwork = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("offline"));
    expect(
      await redeemPasskeyEnrollmentCode("F".repeat(20), fetchNetwork)
    ).toEqual({
      code: "ENROLLMENT_REDEEM_FAILED",
      message: "Could not redeem enrollment code. Try again.",
      ok: false,
    });
  });

  it("registers a passkey and handles options, 401, bad JSON, network, cancel, and verify errors", async () => {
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

    const fetchOptionsUnauth = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("unauth", { status: 401 }));
    expect(await registerPasskey("My Key", fetchOptionsUnauth)).toEqual({
      code: "AUTH_REQUIRED",
      message: "Sign in to continue.",
      ok: false,
    });

    const fetchOptionsNetwork = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("offline"));
    expect(await registerPasskey("My Key", fetchOptionsNetwork)).toEqual({
      code: "PASSKEY_REGISTRATION_FAILED",
      message: "Passkey registration failed. Try again.",
      ok: false,
    });

    const fetchOptionsBadJson = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("not-json", { status: 200 }));
    expect(await registerPasskey("My Key", fetchOptionsBadJson)).toEqual({
      code: "PASSKEY_REGISTRATION_FAILED",
      message: "Passkey registration failed. Try again.",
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

    startRegMock.mockResolvedValueOnce({ id: "pk-401" });
    const fetchVerifyUnauth = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ challenge: "reg-401" }))
      .mockResolvedValueOnce(new Response("unauth", { status: 401 }));
    expect(await registerPasskey("My Key", fetchVerifyUnauth)).toEqual({
      code: "AUTH_REQUIRED",
      message: "Sign in to continue.",
      ok: false,
    });

    startRegMock.mockResolvedValueOnce({ id: "pk-net" });
    const fetchVerifyNetwork = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ challenge: "reg-net" }))
      .mockRejectedValueOnce(new Error("offline"));
    expect(await registerPasskey("My Key", fetchVerifyNetwork)).toEqual({
      code: "PASSKEY_REGISTRATION_FAILED",
      message: "Passkey registration failed. Try again.",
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

  it("covers non-object JSON, fallback error messages, and default fetch", async () => {
    startAuthMock.mockResolvedValueOnce({ id: "cred-fallback" });
    const fetchVerifyFallback = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ challenge: "c-fb" }))
      .mockResolvedValueOnce(jsonResponse(["not-an-object"], 500));
    expect(await runPasskeyFactorCheck(fetchVerifyFallback)).toEqual({
      code: "PASSKEY_CHECK_FAILED",
      message: "Passkey check failed. Try again.",
      ok: false,
    });

    startAuthMock.mockResolvedValueOnce({ id: "cred-err" });
    const fetchVerifyJsonErr = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ challenge: "c-err" }))
      .mockResolvedValueOnce(
        jsonResponse({ code: "VERIFY_ERR", message: "Bad assertion" }, 403)
      );
    expect(await runPasskeyFactorCheck(fetchVerifyJsonErr)).toEqual({
      code: "VERIFY_ERR",
      message: "Bad assertion",
      ok: false,
    });
    const fetchRedeemFallback = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("err", { status: 400 }));
    expect(
      await redeemPasskeyEnrollmentCode("bad", fetchRedeemFallback)
    ).toEqual({
      code: "ENROLLMENT_CODE_INVALID",
      message: "Enrollment code is invalid or expired.",
      ok: false,
    });

    const globalFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("err", { status: 500 }))
      .mockResolvedValueOnce(new Response("err", { status: 400 }))
      .mockResolvedValueOnce(new Response("err", { status: 403 }));
    vi.stubGlobal("fetch", globalFetch);
    try {
      expect((await runPasskeyFactorCheck()).ok).toBe(false);
      expect((await redeemPasskeyEnrollmentCode("code")).ok).toBe(false);
      expect((await registerPasskey()).ok).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fetches passkey factor status with no-store for enrolled, unenrolled, unauthorized, malformed, and error states", async () => {
    const fetchEnrolled = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ enrolledCount: 2, hasPasskey: true })
      );
    expect(await getPasskeyFactorStatus(fetchEnrolled)).toEqual({
      enrolledCount: 2,
      hasPasskey: true,
      ok: true,
    });
    expect(fetchEnrolled).toHaveBeenCalledWith(
      "/api/auth/passkey-factor/status",
      {
        cache: "no-store",
        credentials: "include",
        method: "GET",
      }
    );

    const fetchEmpty = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ enrolledCount: 0, hasPasskey: false })
      );
    expect(await getPasskeyFactorStatus(fetchEmpty)).toEqual({
      enrolledCount: 0,
      hasPasskey: false,
      ok: true,
    });

    const fetchUnauthJson = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          { code: "AUTH_REQUIRED", message: "Authentication required" },
          401
        )
      );
    expect(await getPasskeyFactorStatus(fetchUnauthJson)).toEqual({
      code: "AUTH_REQUIRED",
      message: "Authentication required",
      ok: false,
      unauthorized: true,
    });

    const fetchUnauthFallback = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("unauth", { status: 401 }));
    expect(await getPasskeyFactorStatus(fetchUnauthFallback)).toEqual({
      code: "AUTH_REQUIRED",
      message: "Sign in to continue.",
      ok: false,
      unauthorized: true,
    });

    const fetchForbiddenJson = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ code: "FORBIDDEN", message: "Viewer restricted" }, 403)
      );
    expect(await getPasskeyFactorStatus(fetchForbiddenJson)).toEqual({
      code: "FORBIDDEN",
      forbidden: true,
      message: "Viewer restricted",
      ok: false,
    });

    const fetchForbiddenFallback = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("forbidden", { status: 403 }));
    expect(await getPasskeyFactorStatus(fetchForbiddenFallback)).toEqual({
      code: "FORBIDDEN",
      forbidden: true,
      message:
        "Passkey management is restricted for read-only viewer sessions.",
      ok: false,
    });

    const fetchServerJson = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ code: "RATE_LIMITED", message: "Slow down" }, 429)
      );
    expect(await getPasskeyFactorStatus(fetchServerJson)).toEqual({
      code: "RATE_LIMITED",
      message: "Slow down",
      ok: false,
    });

    const fetchBadHasPasskey = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ hasPasskey: "yes" }, 200));
    expect(await getPasskeyFactorStatus(fetchBadHasPasskey)).toEqual({
      code: "STATUS_FAILED",
      message: "Could not check passkey status. Try again.",
      ok: false,
    });

    const fetchMissingCount = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ hasPasskey: true }, 200));
    expect(await getPasskeyFactorStatus(fetchMissingCount)).toEqual({
      code: "STATUS_FAILED",
      message: "Could not check passkey status. Try again.",
      ok: false,
    });

    const fetchNetworkErr = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("offline"));
    expect(await getPasskeyFactorStatus(fetchNetworkErr)).toEqual({
      code: "STATUS_FAILED",
      message: "Could not check passkey status. Try again.",
      ok: false,
    });

    const globalFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ enrolledCount: 1, hasPasskey: true })
      );
    vi.stubGlobal("fetch", globalFetch);
    try {
      expect(await getPasskeyFactorStatus()).toEqual({
        enrolledCount: 1,
        hasPasskey: true,
        ok: true,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sends self-service passkey enrollment code and handles 200, 401, 409, 429, 503, malformed, and network errors", async () => {
    const fetchOk = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        expiresAt: "2026-12-05T12:15:00.000Z",
        expiresInMinutes: 15,
      })
    );
    expect(await sendPasskeyEnrollmentCode(fetchOk)).toEqual({
      expiresAt: "2026-12-05T12:15:00.000Z",
      expiresInMinutes: 15,
      ok: true,
    });
    expect(fetchOk).toHaveBeenCalledWith(
      "/api/auth/passkey-factor/send-enrollment-code",
      {
        body: "{}",
        cache: "no-store",
        credentials: "include",
        headers: { "content-type": "application/json" },
        method: "POST",
      }
    );

    const fetchNetErr = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("offline"));
    expect(await sendPasskeyEnrollmentCode(fetchNetErr)).toEqual({
      code: "ENROLLMENT_EMAIL_FAILED",
      message: "Could not send enrollment code email. Try again.",
      ok: false,
    });

    const fetchUnauth = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("no", { status: 401 }));
    expect(await sendPasskeyEnrollmentCode(fetchUnauth)).toEqual({
      code: "AUTH_REQUIRED",
      message: "Sign in to continue.",
      ok: false,
    });

    const fetchConflict = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("conflict", { status: 409 }));
    expect(await sendPasskeyEnrollmentCode(fetchConflict)).toEqual({
      code: "PASSKEY_ALREADY_ENROLLED",
      message: "A passkey is already enrolled for this account.",
      ok: false,
    });

    const fetchRateLimit = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("limit", { status: 429 }));
    expect(await sendPasskeyEnrollmentCode(fetchRateLimit)).toEqual({
      code: "RATE_LIMITED",
      message: "Too many requests. Try again later.",
      ok: false,
    });

    const fetchNotConfigured = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse(
        {
          code: "EMAIL_NOT_CONFIGURED",
          message: "Email delivery is not configured in this environment.",
        },
        503
      )
    );
    expect(await sendPasskeyEnrollmentCode(fetchNotConfigured)).toEqual({
      code: "EMAIL_NOT_CONFIGURED",
      message: "Email delivery is not configured in this environment.",
      ok: false,
    });

    const fetchMalformed = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ expiresAt: 123 }, 200));
    expect(await sendPasskeyEnrollmentCode(fetchMalformed)).toEqual({
      code: "ENROLLMENT_EMAIL_FAILED",
      message: "Could not send enrollment code email. Try again.",
      ok: false,
    });

    const globalFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        expiresAt: "2026-12-05T12:15:00.000Z",
        expiresInMinutes: 15,
      })
    );
    vi.stubGlobal("fetch", globalFetch);
    try {
      expect(await sendPasskeyEnrollmentCode()).toEqual({
        expiresAt: "2026-12-05T12:15:00.000Z",
        expiresInMinutes: 15,
        ok: true,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
