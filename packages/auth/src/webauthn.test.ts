import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { describe, expect, it, vi } from "vitest";
import {
  generateFactorOptions,
  type StoredPasskeyCredential,
  verifyFactorAssertion,
} from "./webauthn.ts";

const verifyMock = vi.fn();

vi.mock("@simplewebauthn/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@simplewebauthn/server")>();
  return {
    ...actual,
    verifyAuthenticationResponse: (...args: unknown[]) => verifyMock(...args),
  };
});

const baseCred: StoredPasskeyCredential = {
  counter: 0,
  credentialID: "cred-base64url-id",
  id: "pk-1",
  publicKey: Buffer.from("test-cose-key").toString("base64"),
  transports: "internal, hybrid",
};

const dummyResponse = {
  clientExtensionResults: {},
  id: "cred-base64url-id",
  rawId: "cred-base64url-id",
  response: {
    authenticatorData: "AA",
    clientDataJSON: "AA",
    signature: "AA",
  },
  type: "public-key",
} as unknown as AuthenticationResponseJSON;

describe("webauthn adapter", () => {
  it("generates authentication options with userVerification=required and parsed transports", async () => {
    const opts = await generateFactorOptions({
      credentials: [
        baseCred,
        { ...baseCred, credentialID: "cred-2", id: "pk-2", transports: null },
        { ...baseCred, credentialID: "cred-3", id: "pk-3", transports: " , " },
      ],
      rpID: "darkfactory.localhost",
    });
    expect(opts.rpId).toBe("darkfactory.localhost");
    expect(opts.userVerification).toBe("required");
    expect(opts.allowCredentials).toHaveLength(3);
    expect(opts.allowCredentials?.[0]?.transports).toEqual([
      "internal",
      "hybrid",
    ]);
    expect(opts.allowCredentials?.[1]?.transports).toBeUndefined();
    expect(opts.allowCredentials?.[2]?.transports).toBeUndefined();
  });

  it("allows synced passkey with counter 0 -> 0", async () => {
    verifyMock.mockResolvedValueOnce({
      authenticationInfo: { newCounter: 0, userVerified: true },
      verified: true,
    });
    const res = await verifyFactorAssertion({
      credential: baseCred,
      expectedChallenge: "ch-1",
      expectedOrigin: "https://darkfactory.localhost",
      expectedRPID: "darkfactory.localhost",
      response: dummyResponse,
    });
    expect(res).toEqual({ newCounter: 0, ok: true });
  });

  it("rejects counter regression when storedCounter > 0 and newCounter <= storedCounter", async () => {
    verifyMock.mockResolvedValueOnce({
      authenticationInfo: { newCounter: 5, userVerified: true },
      verified: true,
    });
    const res = await verifyFactorAssertion({
      credential: { ...baseCred, counter: 5, transports: null },
      expectedChallenge: "ch-1",
      expectedOrigin: "https://darkfactory.localhost",
      expectedRPID: "darkfactory.localhost",
      response: dummyResponse,
    });
    expect(res).toEqual({ ok: false, reason: "counter-regression" });
  });

  it("rejects uv-missing when userVerified is false", async () => {
    verifyMock.mockResolvedValueOnce({
      authenticationInfo: { newCounter: 1, userVerified: false },
      verified: true,
    });
    const res = await verifyFactorAssertion({
      credential: baseCred,
      expectedChallenge: "ch-1",
      expectedOrigin: "https://darkfactory.localhost",
      expectedRPID: "darkfactory.localhost",
      response: dummyResponse,
    });
    expect(res).toEqual({ ok: false, reason: "uv-missing" });
  });

  it("rejects signature-invalid when verified is false", async () => {
    verifyMock.mockResolvedValueOnce({
      authenticationInfo: { newCounter: 0, userVerified: true },
      verified: false,
    });
    const res = await verifyFactorAssertion({
      credential: baseCred,
      expectedChallenge: "ch-1",
      expectedOrigin: "https://darkfactory.localhost",
      expectedRPID: "darkfactory.localhost",
      response: dummyResponse,
    });
    expect(res).toEqual({ ok: false, reason: "signature-invalid" });
  });

  it("maps thrown errors to uv-missing, counter-regression, or signature-invalid", async () => {
    verifyMock.mockRejectedValueOnce(new Error("User verification required"));
    expect(
      await verifyFactorAssertion({
        credential: baseCred,
        expectedChallenge: "ch-1",
        expectedOrigin: "https://darkfactory.localhost",
        expectedRPID: "darkfactory.localhost",
        response: dummyResponse,
      })
    ).toEqual({ ok: false, reason: "uv-missing" });

    verifyMock.mockRejectedValueOnce(new Error("Counter mismatch"));
    expect(
      await verifyFactorAssertion({
        credential: baseCred,
        expectedChallenge: "ch-1",
        expectedOrigin: "https://darkfactory.localhost",
        expectedRPID: "darkfactory.localhost",
        response: dummyResponse,
      })
    ).toEqual({ ok: false, reason: "counter-regression" });

    verifyMock.mockRejectedValueOnce("non-error");
    expect(
      await verifyFactorAssertion({
        credential: baseCred,
        expectedChallenge: "ch-1",
        expectedOrigin: "https://darkfactory.localhost",
        expectedRPID: "darkfactory.localhost",
        response: dummyResponse,
      })
    ).toEqual({ ok: false, reason: "signature-invalid" });
  });
});
