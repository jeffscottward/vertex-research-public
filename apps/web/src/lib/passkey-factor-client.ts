// What: Browser-side WebAuthn adapter wrapping @simplewebauthn/browser for passkey factor checks.
// Used by: apps/web/src/components/portal/use-order-step-up.ts, apps/web/src/components/auth/passkey-sign-in-panel.tsx.
import {
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";

export type PasskeyFactorVerifyResult =
  | Readonly<{ ok: true; verifiedAt: string }>
  | Readonly<{ ok: false; code: string; message: string }>;

export type RedeemEnrollmentCodeResult =
  | Readonly<{ ok: true; registrationAllowedUntil: string }>
  | Readonly<{ ok: false; code: string; message: string }>;

export type RegisterPasskeyResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; code: string; message: string }>;

export type PasskeyFactorStatusResult =
  | Readonly<{ ok: true; hasPasskey: boolean; enrolledCount: number }>
  | Readonly<{
      ok: false;
      code: string;
      message: string;
      unauthorized?: boolean;
    }>;
const parseJsonSafe = async (
  response: Response
): Promise<Record<string, unknown>> => {
  try {
    const data: unknown = await response.json();
    return typeof data === "object" && data !== null && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

export const getPasskeyFactorStatus = async (
  fetchImpl: typeof fetch = fetch
): Promise<PasskeyFactorStatusResult> => {
  let response: Response;
  try {
    response = await fetchImpl("/api/auth/passkey-factor/status", {
      credentials: "include",
      method: "GET",
    });
  } catch {
    return {
      code: "STATUS_FAILED",
      message: "Could not check passkey status. Try again.",
      ok: false,
    };
  }

  const body = await parseJsonSafe(response);
  if (response.status === 401) {
    return {
      code: typeof body["code"] === "string" ? body["code"] : "AUTH_REQUIRED",
      message:
        typeof body["message"] === "string"
          ? body["message"]
          : "Sign in to continue.",
      ok: false,
      unauthorized: true,
    };
  }

  if (
    !response.ok ||
    typeof body["hasPasskey"] !== "boolean" ||
    typeof body["enrolledCount"] !== "number"
  ) {
    return {
      code: typeof body["code"] === "string" ? body["code"] : "STATUS_FAILED",
      message:
        typeof body["message"] === "string"
          ? body["message"]
          : "Could not check passkey status. Try again.",
      ok: false,
    };
  }

  return {
    enrolledCount: body["enrolledCount"],
    hasPasskey: body["hasPasskey"],
    ok: true,
  };
};

export const runPasskeyFactorCheck = async (
  fetchImpl: typeof fetch = fetch
): Promise<PasskeyFactorVerifyResult> => {
  const optionsResponse = await fetchImpl("/api/auth/passkey-factor/options", {
    body: "{}",
    credentials: "include",
    headers: { "content-type": "application/json" },
    method: "POST",
  });

  if (!optionsResponse.ok) {
    const body = await parseJsonSafe(optionsResponse);
    return {
      code: typeof body["code"] === "string" ? body["code"] : "OPTIONS_FAILED",
      message:
        typeof body["message"] === "string"
          ? body["message"]
          : "Passkey check failed. Try again.",
      ok: false,
    };
  }

  const options =
    (await optionsResponse.json()) as PublicKeyCredentialRequestOptionsJSON;

  let assertion: Awaited<ReturnType<typeof startAuthentication>>;
  try {
    assertion = await startAuthentication({ optionsJSON: options });
  } catch {
    return {
      code: "PASSKEY_CANCELLED",
      message: "Passkey check cancelled. Try again.",
      ok: false,
    };
  }

  const verifyResponse = await fetchImpl("/api/auth/passkey-factor/verify", {
    body: JSON.stringify({ response: assertion }),
    credentials: "include",
    headers: { "content-type": "application/json" },
    method: "POST",
  });

  const verifyBody = await parseJsonSafe(verifyResponse);
  if (!verifyResponse.ok || typeof verifyBody["verifiedAt"] !== "string") {
    return {
      code:
        typeof verifyBody["code"] === "string"
          ? verifyBody["code"]
          : "PASSKEY_CHECK_FAILED",
      message:
        typeof verifyBody["message"] === "string"
          ? verifyBody["message"]
          : "Passkey check failed. Try again.",
      ok: false,
    };
  }

  return { ok: true, verifiedAt: verifyBody["verifiedAt"] };
};

export const redeemPasskeyEnrollmentCode = async (
  code: string,
  fetchImpl: typeof fetch = fetch
): Promise<RedeemEnrollmentCodeResult> => {
  const response = await fetchImpl("/api/auth/passkey-factor/redeem-code", {
    body: JSON.stringify({ code }),
    credentials: "include",
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  const body = await parseJsonSafe(response);
  if (!response.ok || typeof body["registrationAllowedUntil"] !== "string") {
    return {
      code:
        typeof body["code"] === "string"
          ? body["code"]
          : "ENROLLMENT_CODE_INVALID",
      message:
        typeof body["message"] === "string"
          ? body["message"]
          : "Enrollment code is invalid or expired.",
      ok: false,
    };
  }
  return {
    ok: true,
    registrationAllowedUntil: body["registrationAllowedUntil"],
  };
};

export const registerPasskey = async (
  name?: string,
  fetchImpl: typeof fetch = fetch
): Promise<RegisterPasskeyResult> => {
  const query = name ? `?name=${encodeURIComponent(name)}` : "";
  const optionsResponse = await fetchImpl(
    `/api/auth/passkey/generate-register-options${query}`,
    { credentials: "include", method: "GET" }
  );
  if (!optionsResponse.ok) {
    const body = await parseJsonSafe(optionsResponse);
    return {
      code:
        typeof body["code"] === "string"
          ? body["code"]
          : "PASSKEY_REGISTRATION_NOT_ALLOWED",
      message:
        typeof body["message"] === "string"
          ? body["message"]
          : "Passkey registration is not allowed.",
      ok: false,
    };
  }
  const options =
    (await optionsResponse.json()) as PublicKeyCredentialCreationOptionsJSON;
  let attestation: Awaited<ReturnType<typeof startRegistration>>;
  try {
    attestation = await startRegistration({ optionsJSON: options });
  } catch {
    return {
      code: "PASSKEY_CANCELLED",
      message: "Passkey registration cancelled. Try again.",
      ok: false,
    };
  }
  const verifyResponse = await fetchImpl(
    "/api/auth/passkey/verify-registration",
    {
      body: JSON.stringify({ name, response: attestation }),
      credentials: "include",
      headers: { "content-type": "application/json" },
      method: "POST",
    }
  );
  if (!verifyResponse.ok) {
    const body = await parseJsonSafe(verifyResponse);
    return {
      code:
        typeof body["code"] === "string"
          ? body["code"]
          : "PASSKEY_REGISTRATION_FAILED",
      message:
        typeof body["message"] === "string"
          ? body["message"]
          : "Passkey registration failed. Try again.",
      ok: false,
    };
  }
  return { ok: true };
};
