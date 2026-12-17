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

export type SendEnrollmentCodeResult =
  | Readonly<{ ok: true; expiresAt: string; expiresInMinutes: number }>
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
      forbidden?: boolean;
      unauthorized?: boolean;
    }>;

const safeFetch = async (
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit
): Promise<Response | null> => {
  try {
    return await fetchImpl(url, init);
  } catch {
    return null;
  }
};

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

const readErrorField = (
  body: Record<string, unknown>,
  field: "code" | "message",
  fallback: string
): string => (typeof body[field] === "string" ? body[field] : fallback);

export const getPasskeyFactorStatus = async (
  fetchImpl: typeof fetch = fetch
): Promise<PasskeyFactorStatusResult> => {
  const response = await safeFetch(
    fetchImpl,
    "/api/auth/passkey-factor/status",
    {
      cache: "no-store",
      credentials: "include",
      method: "GET",
    }
  );
  if (!response) {
    return {
      code: "STATUS_FAILED",
      message: "Could not check passkey status. Try again.",
      ok: false,
    };
  }

  const body = await parseJsonSafe(response);
  if (response.status === 401) {
    return {
      code: readErrorField(body, "code", "AUTH_REQUIRED"),
      message: readErrorField(body, "message", "Sign in to continue."),
      ok: false,
      unauthorized: true,
    };
  }

  if (response.status === 403) {
    return {
      code: readErrorField(body, "code", "FORBIDDEN"),
      forbidden: true,
      message: readErrorField(
        body,
        "message",
        "Passkey management is restricted for read-only viewer sessions."
      ),
      ok: false,
    };
  }

  if (
    !response.ok ||
    typeof body["hasPasskey"] !== "boolean" ||
    typeof body["enrolledCount"] !== "number"
  ) {
    return {
      code: readErrorField(body, "code", "STATUS_FAILED"),
      message: readErrorField(
        body,
        "message",
        "Could not check passkey status. Try again."
      ),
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
  const optionsResponse = await safeFetch(
    fetchImpl,
    "/api/auth/passkey-factor/options",
    {
      body: "{}",
      credentials: "include",
      headers: { "content-type": "application/json" },
      method: "POST",
    }
  );
  if (!optionsResponse) {
    return {
      code: "OPTIONS_FAILED",
      message: "Passkey check failed. Try again.",
      ok: false,
    };
  }

  if (!optionsResponse.ok) {
    const body = await parseJsonSafe(optionsResponse);
    const isUnauthorized = optionsResponse.status === 401;
    return {
      code: readErrorField(
        body,
        "code",
        isUnauthorized ? "AUTH_REQUIRED" : "OPTIONS_FAILED"
      ),
      message: readErrorField(
        body,
        "message",
        isUnauthorized
          ? "Sign in to continue."
          : "Passkey check failed. Try again."
      ),
      ok: false,
    };
  }

  let options: PublicKeyCredentialRequestOptionsJSON;
  try {
    options =
      (await optionsResponse.json()) as PublicKeyCredentialRequestOptionsJSON;
  } catch {
    return {
      code: "OPTIONS_FAILED",
      message: "Passkey check failed. Try again.",
      ok: false,
    };
  }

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

  const verifyResponse = await safeFetch(
    fetchImpl,
    "/api/auth/passkey-factor/verify",
    {
      body: JSON.stringify({ response: assertion }),
      credentials: "include",
      headers: { "content-type": "application/json" },
      method: "POST",
    }
  );
  if (!verifyResponse) {
    return {
      code: "PASSKEY_CHECK_FAILED",
      message: "Passkey check failed. Try again.",
      ok: false,
    };
  }

  const verifyBody = await parseJsonSafe(verifyResponse);
  if (!verifyResponse.ok || typeof verifyBody["verifiedAt"] !== "string") {
    return {
      code: readErrorField(verifyBody, "code", "PASSKEY_CHECK_FAILED"),
      message: readErrorField(
        verifyBody,
        "message",
        "Passkey check failed. Try again."
      ),
      ok: false,
    };
  }

  return { ok: true, verifiedAt: verifyBody["verifiedAt"] };
};

export const redeemPasskeyEnrollmentCode = async (
  code: string,
  fetchImpl: typeof fetch = fetch
): Promise<RedeemEnrollmentCodeResult> => {
  const response = await safeFetch(
    fetchImpl,
    "/api/auth/passkey-factor/redeem-code",
    {
      body: JSON.stringify({ code }),
      credentials: "include",
      headers: { "content-type": "application/json" },
      method: "POST",
    }
  );
  if (!response) {
    return {
      code: "ENROLLMENT_REDEEM_FAILED",
      message: "Could not redeem enrollment code. Try again.",
      ok: false,
    };
  }

  const body = await parseJsonSafe(response);
  if (response.status === 401) {
    return {
      code: readErrorField(body, "code", "AUTH_REQUIRED"),
      message: readErrorField(body, "message", "Sign in to continue."),
      ok: false,
    };
  }

  if (!response.ok || typeof body["registrationAllowedUntil"] !== "string") {
    const defaultCode =
      response.status === 429
        ? "RATE_LIMITED"
        : response.status === 400
          ? "ENROLLMENT_CODE_INVALID"
          : "ENROLLMENT_REDEEM_FAILED";
    const defaultMessage =
      response.status === 429
        ? "Too many attempts. Try again later."
        : response.status === 400
          ? "Enrollment code is invalid or expired."
          : "Could not redeem enrollment code. Try again.";
    return {
      code: readErrorField(body, "code", defaultCode),
      message: readErrorField(body, "message", defaultMessage),
      ok: false,
    };
  }
  return {
    ok: true,
    registrationAllowedUntil: body["registrationAllowedUntil"],
  };
};

export const sendPasskeyEnrollmentCode = async (
  fetchImpl: typeof fetch = fetch
): Promise<SendEnrollmentCodeResult> => {
  const response = await safeFetch(
    fetchImpl,
    "/api/auth/passkey-factor/send-enrollment-code",
    {
      body: "{}",
      cache: "no-store",
      credentials: "include",
      headers: { "content-type": "application/json" },
      method: "POST",
    }
  );
  if (!response) {
    return {
      code: "ENROLLMENT_EMAIL_FAILED",
      message: "Could not send enrollment code email. Try again.",
      ok: false,
    };
  }

  const body = await parseJsonSafe(response);
  if (response.status === 401) {
    return {
      code: readErrorField(body, "code", "AUTH_REQUIRED"),
      message: readErrorField(body, "message", "Sign in to continue."),
      ok: false,
    };
  }

  if (
    !response.ok ||
    typeof body["expiresAt"] !== "string" ||
    typeof body["expiresInMinutes"] !== "number"
  ) {
    const defaultCode =
      response.status === 409
        ? "PASSKEY_ALREADY_ENROLLED"
        : response.status === 429
          ? "RATE_LIMITED"
          : "ENROLLMENT_EMAIL_FAILED";
    const defaultMessage =
      response.status === 409
        ? "A passkey is already enrolled for this account."
        : response.status === 429
          ? "Too many requests. Try again later."
          : "Could not send enrollment code email. Try again.";
    return {
      code: readErrorField(body, "code", defaultCode),
      message: readErrorField(body, "message", defaultMessage),
      ok: false,
    };
  }

  return {
    expiresAt: body["expiresAt"],
    expiresInMinutes: body["expiresInMinutes"],
    ok: true,
  };
};

export const registerPasskey = async (
  name?: string,
  fetchImpl: typeof fetch = fetch
): Promise<RegisterPasskeyResult> => {
  const query = name ? `?name=${encodeURIComponent(name)}` : "";
  const optionsResponse = await safeFetch(
    fetchImpl,
    `/api/auth/passkey/generate-register-options${query}`,
    { credentials: "include", method: "GET" }
  );
  if (!optionsResponse) {
    return {
      code: "PASSKEY_REGISTRATION_FAILED",
      message: "Passkey registration failed. Try again.",
      ok: false,
    };
  }
  if (!optionsResponse.ok) {
    const body = await parseJsonSafe(optionsResponse);
    const isUnauthorized = optionsResponse.status === 401;
    return {
      code: readErrorField(
        body,
        "code",
        isUnauthorized ? "AUTH_REQUIRED" : "PASSKEY_REGISTRATION_NOT_ALLOWED"
      ),
      message: readErrorField(
        body,
        "message",
        isUnauthorized
          ? "Sign in to continue."
          : "Passkey registration is not allowed."
      ),
      ok: false,
    };
  }
  let options: PublicKeyCredentialCreationOptionsJSON;
  try {
    options =
      (await optionsResponse.json()) as PublicKeyCredentialCreationOptionsJSON;
  } catch {
    return {
      code: "PASSKEY_REGISTRATION_FAILED",
      message: "Passkey registration failed. Try again.",
      ok: false,
    };
  }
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
  const verifyResponse = await safeFetch(
    fetchImpl,
    "/api/auth/passkey/verify-registration",
    {
      body: JSON.stringify({ name, response: attestation }),
      credentials: "include",
      headers: { "content-type": "application/json" },
      method: "POST",
    }
  );
  if (!verifyResponse) {
    return {
      code: "PASSKEY_REGISTRATION_FAILED",
      message: "Passkey registration failed. Try again.",
      ok: false,
    };
  }
  if (!verifyResponse.ok) {
    const body = await parseJsonSafe(verifyResponse);
    const isUnauthorized = verifyResponse.status === 401;
    return {
      code: readErrorField(
        body,
        "code",
        isUnauthorized ? "AUTH_REQUIRED" : "PASSKEY_REGISTRATION_FAILED"
      ),
      message: readErrorField(
        body,
        "message",
        isUnauthorized
          ? "Sign in to continue."
          : "Passkey registration failed. Try again."
      ),
      ok: false,
    };
  }
  return { ok: true };
};
