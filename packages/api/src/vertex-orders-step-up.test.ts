import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
} from "@darkfactory/auth/types";
import { createInMemoryOrderConfirmNonceRepository } from "@darkfactory/db/server";
import { call } from "@orpc/server";
import { describe, expect, it } from "vitest";
import { agentViewerReadOnlyInterceptor } from "./server/agent-viewer.ts";
import { createApiContext } from "./server/context.ts";
import { appRouter } from "./server/router.ts";
import {
  consumeConfirmNonce,
  issueConfirmToken,
  verifyConfirmToken,
} from "./server/vertex-orders-confirm.ts";

const SECRET = "test-secret-for-vertex-orders-confirm-32-chars";

describe("vertex-orders confirm token sessionId and Postgres nonce repository", () => {
  it("binds sessionId in confirm tokens and verifies without consuming", async () => {
    const token = await issueConfirmToken(SECRET, {
      action: "submit:AAPL",
      expiresAt: 2000,
      nonce: "nonce-1",
      sessionId: "sess-1",
      userId: "user-1",
    });

    const first = await verifyConfirmToken(
      SECRET,
      token,
      { action: "submit:AAPL", userId: "user-1" },
      1000
    );
    expect(first?.sessionId).toBe("sess-1");

    // Pure verification does not consume the nonce.
    const second = await verifyConfirmToken(
      SECRET,
      token,
      { action: "submit:AAPL", userId: "user-1" },
      1000
    );
    expect(second?.nonce).toBe("nonce-1");

    // Consuming through the nonce repository allows exactly once.
    const repo = createInMemoryOrderConfirmNonceRepository();
    if (!first) throw new Error("expected claims");
    expect(await consumeConfirmNonce(repo, first)).toBe(true);
    expect(await consumeConfirmNonce(repo, first)).toBe(false);
  });

  it("rejects unverified factorRequired sessions in requireAuthenticated", async () => {
    const now = new Date();
    await expect(
      call(
        appRouter.dashboard.summary,
        {},
        {
          context: {
            requestId: "req-step-up-1",
            requireSession: async () => ({
              factor: null,
              factorRequired: true,
              principal: { role: "admin", status: "active", userId: "u1" },
              session: {
                createdAt: now,
                expiresAt: new Date(now.getTime() + 60_000),
                id: "s1",
                ipAddress: null,
                updatedAt: now,
                userAgent: null,
                userId: "u1",
              },
              user: {
                createdAt: now,
                email: "owner@example.test",
                emailVerified: true,
                id: "u1",
                image: null,
                name: "Owner",
                role: "admin",
                status: "active",
                updatedAt: now,
              },
            }),
          } as never,
        }
      )
    ).rejects.toMatchObject({
      code: "SECOND_FACTOR_REQUIRED",
      status: 403,
    });
  });

  it("rejects unverified factorRequired sessions in requireOperator", async () => {
    const now = new Date();
    await expect(
      call(
        appRouter.agentApiKeys.list,
        {},
        {
          context: {
            operatorEmails: ["owner@example.test"],
            requestId: "req-step-up-2",
            requireSession: async () => ({
              factor: null,
              factorRequired: true,
              principal: { role: "admin", status: "active", userId: "u1" },
              session: {
                createdAt: now,
                expiresAt: new Date(now.getTime() + 60_000),
                id: "s1",
                ipAddress: null,
                updatedAt: now,
                userAgent: null,
                userId: "u1",
              },
              user: {
                createdAt: now,
                email: "owner@example.test",
                emailVerified: true,
                id: "u1",
                image: null,
                name: "Owner",
                role: "admin",
                status: "active",
                updatedAt: now,
              },
            }),
          } as never,
        }
      )
    ).rejects.toMatchObject({
      code: "SECOND_FACTOR_REQUIRED",
      status: 403,
    });
  });

  it("rejects unverified factorRequired sessions centrally in createApiContext requireSession (todos/watchlist/clickLog)", async () => {
    const now = new Date();
    const ctx = createApiContext(new Request("https://example.test/api/orpc"), {
      capabilities: {
        ai: false,
        analytics: false,
        emailDelivery: false,
        telemetryExport: false,
      },
      repositories: {} as never,
      requestId: "req-ctx-2fa",
      requireRole: async () => {
        throw new Error("unused");
      },
      requireSession: async () => ({
        factor: null,
        factorRequired: true,
        principal: { role: "admin", status: "active", userId: "u1" },
        session: {
          createdAt: now,
          expiresAt: new Date(now.getTime() + 60_000),
          id: "s1",
          ipAddress: null,
          updatedAt: now,
          userAgent: null,
          userId: "u1",
        },
        user: {
          createdAt: now,
          email: "owner@example.test",
          emailVerified: true,
          id: "u1",
          image: null,
          name: "Owner",
          role: "admin",
          status: "active",
          updatedAt: now,
        },
      }),
    });
    await expect(
      call(appRouter.todos.list, {}, { context: ctx })
    ).rejects.toMatchObject({
      code: "SECOND_FACTOR_REQUIRED",
      status: 403,
    });

    await expect(
      agentViewerReadOnlyInterceptor({
        context: { ...ctx, agentViewerEmails: ["viewer@example.test"] },
        next: async () => "unreachable",
        path: ["todos", "create"],
      })
    ).rejects.toMatchObject({
      code: "SECOND_FACTOR_REQUIRED",
      status: 403,
    });

    await expect(
      call(
        appRouter.admin.users.list,
        {},
        {
          context: {
            requestId: "req-admin-2fa",
            requireRole: async () => {
              throw new AuthAuthorizationError(
                AUTHORIZATION_ERROR_CODES.SECOND_FACTOR_REQUIRED,
                403
              );
            },
          } as never,
        }
      )
    ).rejects.toMatchObject({
      code: "SECOND_FACTOR_REQUIRED",
      status: 403,
    });
  });
});
