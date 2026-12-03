// What: WebAuthn server adapter wrapping @simplewebauthn/server for passkey factor checks.
// Used by: packages/auth/src/passkey-factor.ts (sole server-side @simplewebauthn/server importer).
import {
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
  generateAuthenticationOptions,
  type PublicKeyCredentialRequestOptionsJSON,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";

export type StoredPasskeyCredential = Readonly<{
  id: string;
  credentialID: string;
  publicKey: string;
  counter: number;
  transports: string | null;
}>;

export type GenerateFactorOptionsInput = Readonly<{
  rpID: string;
  credentials: readonly StoredPasskeyCredential[];
  timeoutMs?: number;
}>;

export type VerifyFactorAssertionInput = Readonly<{
  response: AuthenticationResponseJSON;
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRPID: string;
  credential: StoredPasskeyCredential;
}>;

export type VerifyFactorAssertionResult =
  | Readonly<{ ok: true; newCounter: number }>
  | Readonly<{
      ok: false;
      reason: "uv-missing" | "counter-regression" | "signature-invalid";
    }>;

const parseTransports = (
  transports: string | null
): AuthenticatorTransportFuture[] | undefined => {
  if (!transports) return undefined;
  const parts = transports
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.length > 0
    ? (parts as AuthenticatorTransportFuture[])
    : undefined;
};

const decodePublicKey = (encoded: string): Uint8Array<ArrayBuffer> => {
  const bytes = Buffer.from(encoded, "base64");
  return new Uint8Array(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  );
};

export const generateFactorOptions = (
  input: GenerateFactorOptionsInput
): Promise<PublicKeyCredentialRequestOptionsJSON> =>
  generateAuthenticationOptions({
    allowCredentials: input.credentials.map((cred) => {
      const transports = parseTransports(cred.transports);
      return transports === undefined
        ? { id: cred.credentialID }
        : { id: cred.credentialID, transports };
    }),
    rpID: input.rpID,
    timeout: input.timeoutMs ?? 300_000,
    userVerification: "required",
  });

export const verifyFactorAssertion = async (
  input: VerifyFactorAssertionInput
): Promise<VerifyFactorAssertionResult> => {
  try {
    const verification = await verifyAuthenticationResponse({
      credential: (() => {
        const transports = parseTransports(input.credential.transports);
        const base = {
          counter: input.credential.counter,
          id: input.credential.credentialID,
          publicKey: decodePublicKey(input.credential.publicKey),
        };
        return transports === undefined ? base : { ...base, transports };
      })(),
      expectedChallenge: input.expectedChallenge,
      expectedOrigin: input.expectedOrigin,
      expectedRPID: input.expectedRPID,
      requireUserVerification: true,
      response: input.response,
    });
    if (!verification.verified) {
      return { ok: false, reason: "signature-invalid" };
    }

    const { newCounter, userVerified } = verification.authenticationInfo;
    if (!userVerified) {
      return { ok: false, reason: "uv-missing" };
    }

    // Synced passkeys return counter = 0 on every assertion.
    if (
      input.credential.counter > 0 &&
      newCounter <= input.credential.counter
    ) {
      return { ok: false, reason: "counter-regression" };
    }

    return { newCounter, ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.toLowerCase().includes("user verification")) {
      return { ok: false, reason: "uv-missing" };
    }
    if (message.toLowerCase().includes("counter")) {
      return { ok: false, reason: "counter-regression" };
    }
    return { ok: false, reason: "signature-invalid" };
  }
};
