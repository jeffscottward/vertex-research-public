import type { DatabaseExecutor } from "@darkfactory/db/server";
import type { StructuredEventSink } from "@darkfactory/observability/port";
import { describe, expect, it, vi } from "vitest";
import { createPasskeyFactorPlugin } from "./passkey-factor.ts";

const getSessionMock = vi.fn();
const generateOptionsMock = vi.fn();
const verifyAssertionMock = vi.fn();

vi.mock("better-auth/api", () => ({
  APIError: class MockAPIError extends Error {
    status: string;
    body: unknown;
    constructor(status: string, body?: unknown) {
      super(
        typeof body === "object" && body !== null && "message" in body
          ? String((body as { message: unknown }).message)
          : status
      );
      this.status = status;
      this.body = body;
    }
  },
  createAuthEndpoint: (_path: string, _opts: unknown, handler: unknown) =>
    handler,
  createAuthMiddleware: (handler: unknown) => handler,
  getSessionFromCtx: (...args: unknown[]) => getSessionMock(...args),
}));

vi.mock("./webauthn.ts", () => ({
  generateFactorOptions: (...args: unknown[]) => generateOptionsMock(...args),
  verifyFactorAssertion: (...args: unknown[]) => verifyAssertionMock(...args),
}));

const makeDb = (config: {
  selectQueue?: unknown[];
  deleteReturningQueue?: unknown[];
}) => {
  const selectQueue = [...(config.selectQueue ?? [])];
  const deleteReturningQueue = [...(config.deleteReturningQueue ?? [])];
  const inserted: unknown[] = [];
  const updated: unknown[] = [];

  const db = {
    delete: vi.fn(() => ({
      where: vi.fn(() =>
        Object.assign(Promise.resolve([]), {
          returning: vi.fn(async () => deleteReturningQueue.shift() ?? []),
        })
      ),
    })),
    insert: vi.fn(() => ({
      values: vi.fn(async (vals: unknown) => {
        inserted.push(vals);
      }),
    })),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => {
          const next = selectQueue.shift() ?? [];
          return Object.assign(Promise.resolve(next), {
            limit: vi.fn(async () => next),
          });
        }),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn((vals: unknown) => ({
        where: vi.fn(async () => {
          updated.push(vals);
        }),
      })),
    })),
  } as unknown as DatabaseExecutor;

  return { db, inserted, updated };
};

const activeSession = {
  session: { id: "s1" },
  user: { email: "owner@example.test", id: "u1", role: "admin" },
};

const makeCtx = (body?: unknown) => {
  const headers = new Map<string, string>();
  return {
    body,
    headers,
    json: (data: unknown) => data,
    setHeader: (name: string, value: string) => {
      headers.set(name.toLowerCase(), value);
    },
  };
};

const fixedNow = new Date("2026-12-03T12:00:00.000Z");

describe("createPasskeyFactorPlugin", () => {
  it("GET /passkey-factor/status requires session and returns enrollment counts without secrets", async () => {
    const { db } = makeDb({
      selectQueue: [[], [{ id: "pk1" }, { id: "pk2" }]],
    });
    const plugin = createPasskeyFactorPlugin({
      database: db,
      isFactorRequired: () => true,
      origin: "https://darkfactory.localhost",
      rpID: "darkfactory.localhost",
    });
    const handler = plugin.endpoints?.["passkeyFactorStatus"] as (
      ctx: unknown
    ) => Promise<unknown>;

    getSessionMock.mockResolvedValueOnce(null);
    await expect(handler(makeCtx())).rejects.toMatchObject({
      body: { code: "AUTH_REQUIRED", message: "Authentication required" },
      status: "UNAUTHORIZED",
    });

    const emptyCtx = makeCtx();
    getSessionMock.mockResolvedValueOnce(activeSession);
    await expect(handler(emptyCtx)).resolves.toEqual({
      enrolledCount: 0,
      hasPasskey: false,
    });
    expect(emptyCtx.headers.get("cache-control")).toBe("no-store");

    const enrolledCtx = makeCtx();
    getSessionMock.mockResolvedValueOnce(activeSession);
    await expect(handler(enrolledCtx)).resolves.toEqual({
      enrolledCount: 2,
      hasPasskey: true,
    });
    expect(enrolledCtx.headers.get("cache-control")).toBe("no-store");
  });
  it("POST /passkey-factor/options requires session and enrolled passkey, then stores challenge", async () => {
    const { db, inserted } = makeDb({
      selectQueue: [
        [],
        [
          {
            counter: 0,
            credentialID: "cred-1",
            id: "pk1",
            publicKey: "AA==",
            transports: null,
          },
        ],
      ],
    });
    const plugin = createPasskeyFactorPlugin({
      database: db,
      isFactorRequired: () => true,
      origin: "https://darkfactory.localhost",
      rpID: "darkfactory.localhost",
    });
    const handler = plugin.endpoints?.["passkeyFactorOptions"] as (
      ctx: unknown
    ) => Promise<unknown>;

    getSessionMock.mockResolvedValueOnce(null);
    await expect(handler(makeCtx())).rejects.toThrow("Authentication required");

    getSessionMock.mockResolvedValueOnce(activeSession);
    await expect(handler(makeCtx())).rejects.toThrow("No passkey enrolled");

    getSessionMock.mockResolvedValueOnce(activeSession);
    generateOptionsMock.mockResolvedValueOnce({ challenge: "ch-123" });
    const res = await handler(makeCtx());
    expect(res).toEqual({ challenge: "ch-123" });
    expect(inserted).toHaveLength(1);
  });

  it("POST /passkey-factor/verify handles all failure reasons and success path with sink", async () => {
    const sink: StructuredEventSink = {
      emit: vi.fn().mockRejectedValueOnce(new Error("sink down")),
    };
    const validBody = {
      response: {
        id: "cred-1",
        rawId: "cred-1",
        response: { signature: "sig" },
        type: "public-key",
      },
    };
    const { db, updated } = makeDb({
      deleteReturningQueue: [
        [],
        [{ value: "ch-1" }],
        [{ value: "ch-2" }],
        [{ value: "ch-3" }],
        [{ value: "ch-4" }],
      ],
      selectQueue: [
        [],
        [
          {
            counter: 0,
            credentialID: "cred-1",
            id: "pk1",
            publicKey: "AA==",
            transports: null,
            userId: "other-user",
          },
        ],
        [
          {
            counter: 1,
            credentialID: "cred-1",
            id: "pk1",
            publicKey: "AA==",
            transports: null,
            userId: "u1",
          },
        ],
        [
          {
            counter: 1,
            credentialID: "cred-1",
            id: "pk1",
            publicKey: "AA==",
            transports: null,
            userId: "u1",
          },
        ],
      ],
    });
    const plugin = createPasskeyFactorPlugin({
      database: db,
      isFactorRequired: () => true,
      now: () => fixedNow,
      observability: { requestId: "req-1", sink },
      origin: "https://darkfactory.localhost",
      rpID: "darkfactory.localhost",
    });
    const handler = plugin.endpoints?.["passkeyFactorVerify"] as (
      ctx: unknown
    ) => Promise<unknown>;

    // No session
    getSessionMock.mockResolvedValueOnce(null);
    await expect(handler(makeCtx(validBody))).rejects.toThrow(
      "Authentication required"
    );

    // Invalid payload
    getSessionMock.mockResolvedValueOnce(activeSession);
    await expect(handler(makeCtx({ response: {} }))).rejects.toThrow(
      "Invalid passkey assertion payload"
    );

    // No challenge
    getSessionMock.mockResolvedValueOnce(activeSession);
    await expect(handler(makeCtx(validBody))).rejects.toThrow(
      "Passkey check failed"
    );

    // Unknown credential
    getSessionMock.mockResolvedValueOnce(activeSession);
    await expect(handler(makeCtx(validBody))).rejects.toThrow(
      "Passkey check failed"
    );

    // Wrong user
    getSessionMock.mockResolvedValueOnce(activeSession);
    await expect(handler(makeCtx(validBody))).rejects.toThrow(
      "Passkey check failed"
    );

    // Assertion failed
    getSessionMock.mockResolvedValueOnce(activeSession);
    verifyAssertionMock.mockResolvedValueOnce({
      ok: false,
      reason: "uv-missing",
    });
    await expect(handler(makeCtx(validBody))).rejects.toThrow(
      "Passkey check failed"
    );

    // Success
    getSessionMock.mockResolvedValueOnce(activeSession);
    verifyAssertionMock.mockResolvedValueOnce({ newCounter: 2, ok: true });
    const okRes = await handler(makeCtx(validBody));
    expect(okRes).toEqual({ verifiedAt: fixedNow.toISOString() });
    expect(updated).toHaveLength(2);
    expect(sink.emit).toHaveBeenCalled();
  });

  it("POST /passkey-factor/redeem-code enforces factor-required, validates code, and sets registration window", async () => {
    const { db, updated } = makeDb({
      deleteReturningQueue: [[], [{ id: "v1" }]],
    });
    const isFactorRequired = vi.fn(() => true);
    const plugin = createPasskeyFactorPlugin({
      database: db,
      isFactorRequired,
      now: () => fixedNow,
      origin: "https://darkfactory.localhost",
      rpID: "darkfactory.localhost",
    });
    const handler = plugin.endpoints?.["passkeyFactorRedeemCode"] as (
      ctx: unknown
    ) => Promise<unknown>;

    getSessionMock.mockResolvedValueOnce(null);
    await expect(handler(makeCtx({ code: "A".repeat(20) }))).rejects.toThrow(
      "Authentication required"
    );

    getSessionMock.mockResolvedValueOnce(activeSession);
    isFactorRequired.mockReturnValueOnce(false);
    await expect(handler(makeCtx({ code: "A".repeat(20) }))).rejects.toThrow(
      "not enabled"
    );

    getSessionMock.mockResolvedValueOnce(activeSession);
    await expect(handler(makeCtx({ code: "bad" }))).rejects.toThrow(
      "invalid or expired"
    );

    getSessionMock.mockResolvedValueOnce(activeSession);
    await expect(handler(makeCtx({ code: "A".repeat(20) }))).rejects.toThrow(
      "invalid or expired"
    );

    getSessionMock.mockResolvedValueOnce(activeSession);
    const res = await handler(makeCtx({ code: "A".repeat(20) }));
    expect(res).toEqual({
      registrationAllowedUntil: "2026-12-03T12:10:00.000Z",
    });
    expect(updated).toHaveLength(1);
  });

  it("hooks block disabled passkey routes, gate registration, and clear registrationAllowedUntil after verify-registration", async () => {
    const { db, updated, inserted } = makeDb({
      selectQueue: [
        [{ factorVerifiedAt: null, registrationAllowedUntil: null }],
        [
          {
            factorVerifiedAt: null,
            registrationAllowedUntil: new Date("2026-12-03T12:05:00.000Z"),
          },
        ],
        [
          {
            factorVerifiedAt: new Date("2026-12-03T11:55:00.000Z"),
            registrationAllowedUntil: null,
          },
        ],
      ],
    });
    const isFactorRequired = vi.fn(() => true);
    const plugin = createPasskeyFactorPlugin({
      database: db,
      isFactorRequired,
      now: () => fixedNow,
      origin: "https://darkfactory.localhost",
      rpID: "darkfactory.localhost",
    });

    const beforeDisabled = plugin.hooks?.before?.[0];
    const beforeRegister = plugin.hooks?.before?.[1];
    const afterRegister = plugin.hooks?.after?.[0];

    expect(
      beforeDisabled?.matcher({ path: "/passkey/delete-passkey" } as never)
    ).toBe(true);
    expect(
      beforeDisabled?.matcher({ path: "/passkey/list-user-passkeys" } as never)
    ).toBe(false);
    const disabledHandler = beforeDisabled?.handler as
      | ((ctx: unknown) => unknown)
      | undefined;
    expect(() => disabledHandler?.(makeCtx())).toThrow("Not found");
    expect(
      beforeRegister?.matcher({ path: "/passkey/verify-registration" } as never)
    ).toBe(true);
    const regHandler = beforeRegister?.handler as (
      ctx: unknown
    ) => Promise<void>;

    getSessionMock.mockResolvedValueOnce(null);
    await expect(regHandler(makeCtx())).rejects.toMatchObject({
      body: { code: "AUTH_REQUIRED", message: "Authentication required" },
      status: "UNAUTHORIZED",
    });

    getSessionMock.mockResolvedValueOnce(activeSession);
    isFactorRequired.mockReturnValueOnce(false);
    await expect(regHandler(makeCtx())).rejects.toMatchObject({
      body: { code: "PASSKEY_REGISTRATION_NOT_ALLOWED" },
      status: "FORBIDDEN",
    });
    getSessionMock.mockResolvedValueOnce(activeSession);
    await expect(regHandler(makeCtx())).rejects.toThrow(
      "Redeem an enrollment code"
    );

    // Allowed via registration window
    getSessionMock.mockResolvedValueOnce(activeSession);
    await expect(regHandler(makeCtx())).resolves.toBeUndefined();

    // Allowed via fresh factor
    getSessionMock.mockResolvedValueOnce(activeSession);
    await expect(regHandler(makeCtx())).resolves.toBeUndefined();

    // After verify-registration clears registrationAllowedUntil and audits
    expect(
      afterRegister?.matcher({ path: "/passkey/verify-registration" } as never)
    ).toBe(true);
    const afterHandler = afterRegister?.handler as (
      ctx: unknown
    ) => Promise<void>;
    await afterHandler({ context: {} });
    expect(updated).toHaveLength(0);

    getSessionMock.mockResolvedValueOnce(null);
    await afterHandler({ context: { returned: { id: "pk1" } } });
    expect(updated).toHaveLength(0);

    getSessionMock.mockResolvedValueOnce(activeSession);
    await afterHandler({ context: { returned: { id: "pk1" } } });
    expect(updated).toHaveLength(1);
    expect(inserted).toHaveLength(1);
  });

  it("rejects malformed verify and redeemCode payloads", async () => {
    const plugin = createPasskeyFactorPlugin({
      database: {} as never,
      isFactorRequired: () => true,
      origin: "https://example.test",
      rpID: "example.test",
    });
    const verify = plugin.endpoints?.["passkeyFactorVerify"] as (
      ctx: unknown
    ) => Promise<unknown>;
    const redeem = plugin.endpoints?.["passkeyFactorRedeemCode"] as (
      ctx: unknown
    ) => Promise<unknown>;

    getSessionMock.mockResolvedValueOnce(activeSession);
    await expect(verify(makeCtx({}))).rejects.toThrow(
      "Invalid passkey assertion payload"
    );

    getSessionMock.mockResolvedValueOnce(activeSession);
    await expect(redeem(makeCtx({}))).rejects.toThrow(
      "Enrollment code is invalid"
    );
  });
});
