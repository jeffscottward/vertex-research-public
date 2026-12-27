import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
} from "@darkfactory/auth/types";
import { call } from "@orpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OrderMarketInstrument } from "./contracts/order-market.ts";
import type { ApiContext } from "./server/context.ts";
import type {
  OrderMarketPort,
  OrderMarketRead,
} from "./server/order-market.ts";
import {
  setVertexOrdersDependenciesForTesting,
  vertexOrdersRouter,
} from "./server/vertex-orders.ts";
import { createMockOrderGateway } from "./server/vertex-orders-gateway.ts";

// Fictional values only.
const NOW = new Date("2026-12-09T18:31:00Z");
const SESSION = {
  principal: {
    role: "admin" as const,
    status: "active" as const,
    userId: "user-1",
  },
  session: {
    createdAt: NOW,
    expiresAt: new Date("2026-12-10T00:00:00Z"),
    id: "sess-1",
    ipAddress: null,
    updatedAt: NOW,
    userAgent: null,
    userId: "user-1",
  },
  user: {
    createdAt: NOW,
    email: "ops@example.test",
    emailVerified: true,
    id: "user-1",
    image: null,
    name: "Ops",
    role: "admin" as const,
    status: "active" as const,
    updatedAt: NOW,
  },
};
const ORDER = {
  legs: [{ expiry: "20280121", right: "C" as const, strike: 100 }],
  symbol: "MOCKD",
};
const INSTRUMENT: OrderMarketInstrument = {
  bands: [{ from: 0, increment: 0.05 }],
  bandsReason: null,
  quote: { ask: 1.2, bid: 1.1 },
  quoteReason: null,
};
const READ: OrderMarketRead = {
  asOf: new Date(NOW.getTime() - 4000),
  halt: { kind: null, reason: null, state: "not-halted" },
  legs: [INSTRUMENT],
  underlying: INSTRUMENT,
};

const portOf = (read: OrderMarketRead) => ({
  read: vi.fn<OrderMarketPort["read"]>(async () => read),
});
const contextWith = (overrides: Partial<ApiContext> = {}): ApiContext =>
  ({
    capabilities: {} as ApiContext["capabilities"],
    operatorEmails: ["ops@example.test"],
    repositories: {} as ApiContext["repositories"],
    requestId: "req-market-check",
    requireRole: vi.fn(async () => SESSION),
    requireSession: vi.fn(async () => SESSION),
    waitUntil: () => undefined,
    ...overrides,
  }) as ApiContext;
const check = (context: ApiContext, input: unknown = ORDER) =>
  call(vertexOrdersRouter.marketCheck, input as typeof ORDER, { context });

const bridgeFetch = vi.fn(async () => Response.json({}));
beforeEach(() => {
  bridgeFetch.mockClear();
  setVertexOrdersDependenciesForTesting({
    bridgeFetch,
    mock: createMockOrderGateway(),
    now: () => NOW,
  });
});
afterEach(() => setVertexOrdersDependenciesForTesting(undefined));

describe("vertexOrders.marketCheck", () => {
  it("answers the read with its age, in live mode without any bridge call", async () => {
    const orderMarket = portOf(READ);
    const context = contextWith({
      orderMarket,
      vertexOrders: {
        bridgeToken: "t".repeat(40),
        bridgeUrl: "http://127.0.0.1:3470",
        confirmSecret: "s".repeat(40),
        enabled: true,
        submission: "enabled",
      },
    });
    await expect(
      check(context, { ...ORDER, symbol: " mockd " })
    ).resolves.toEqual({
      ageMs: 4000,
      halt: READ.halt,
      legs: [INSTRUMENT],
      underlying: INSTRUMENT,
    });
    expect(orderMarket.read).toHaveBeenCalledExactlyOnceWith(ORDER);
    expect(bridgeFetch).not.toHaveBeenCalled();
  });

  it("has no age when nothing live was read, and never a negative one", async () => {
    await expect(
      check(contextWith({ orderMarket: portOf({ ...READ, asOf: null }) }))
    ).resolves.toMatchObject({ ageMs: null });
    const ahead = { ...READ, asOf: new Date(NOW.getTime() + 900) };
    await expect(
      check(contextWith({ orderMarket: portOf(ahead) }))
    ).resolves.toMatchObject({ ageMs: 0 });
  });

  it("is unknown without a data service", async () => {
    await expect(check(contextWith())).resolves.toEqual({
      ageMs: null,
      halt: { kind: null, reason: "not-configured", state: "unconfirmed" },
      legs: [
        {
          bands: null,
          bandsReason: "not-configured",
          quote: null,
          quoteReason: "not-configured",
        },
      ],
      underlying: {
        bands: null,
        bandsReason: "not-configured",
        quote: null,
        quoteReason: "not-configured",
      },
    });
  });

  it("refuses everyone but the owner before it reads", async () => {
    const orderMarket = portOf(READ);
    await expect(
      check(
        contextWith({
          orderMarket,
          requireRole: vi.fn(async () => {
            throw new AuthAuthorizationError(
              AUTHORIZATION_ERROR_CODES.FORBIDDEN,
              403
            );
          }),
        })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      check(contextWith({ operatorEmails: [], orderMarket }))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(orderMarket.read).not.toHaveBeenCalled();
  });

  it("refuses more than 6 legs, a bad leg and extra fields", async () => {
    const context = contextWith({ orderMarket: portOf(READ) });
    const [leg] = ORDER.legs;
    for (const input of [
      { ...ORDER, legs: Array.from({ length: 7 }, () => leg) },
      { ...ORDER, legs: [{ ...leg, strike: 0 }] },
      { ...ORDER, limitPrice: 1 },
      { ...ORDER, symbol: "NO/PE" },
    ])
      await expect(check(context, input)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
  });

  it("allows 30 reads per minute and does not use up the previews", async () => {
    const context = contextWith({
      orderMarket: portOf(READ),
      vertexOrders: {
        bridgeUrl: null,
        confirmSecret: "s".repeat(40),
        enabled: false,
        submission: "disabled",
      },
    });
    for (let index = 0; index < 30; index += 1) await check(context);
    await expect(check(context)).rejects.toMatchObject({
      code: "RATE_LIMITED",
      message: "Too many order requests: at most 30 per minute",
    });
    const order = {
      expiry: "20280121",
      limitPrice: 1,
      orderType: "LMT",
      quantity: 1,
      right: "C" as const,
      secType: "OPT",
      side: "BUY" as const,
      strike: 100,
      symbol: "MOCKD",
    };
    await expect(
      call(vertexOrdersRouter.preview, order, { context })
    ).resolves.toMatchObject({ review: { order } });
  });

  it("counts the rate, then releases the database slot, then reads", async () => {
    const steps: string[] = [];
    const context = contextWith({
      orderMarket: {
        read: async () => {
          steps.push("read");
          return READ;
        },
      },
      releaseDatabaseScope: async () => {
        steps.push("release");
      },
      vertexOrders: {
        bridgeUrl: null,
        confirmSecret: "",
        consumeRateLimit: async (key) => {
          steps.push(key);
          return { allowed: true, retryAfter: null };
        },
        enabled: false,
        submission: "disabled",
      },
    });
    await check(context);
    expect(steps).toEqual([
      "vertex-orders:user-1:marketCheck",
      "release",
      "read",
    ]);
  });
});
