import type { SafeAuthSession } from "@darkfactory/auth/server";
import type {
  OrderIntentRepository,
  OrderQuoteRow,
  Repositories,
} from "@darkfactory/db/server";
import type { SemanticEvent } from "@darkfactory/observability/port";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import type {
  VertexComboInput,
  VertexOrderInput,
} from "./contracts/vertex-orders.ts";
import { createApiContext } from "./server/context.ts";
import type { FinalGateNetDriftInput } from "./server/final-order-gate.ts";
import { handleApiRequest } from "./server/handler.ts";
import {
  clearOrderQuotesForTesting,
  rememberOrderQuotes,
} from "./server/order-quote-book.ts";
import { setVertexOrdersDependenciesForTesting } from "./server/vertex-orders.ts";
import { createMockOrderGateway } from "./server/vertex-orders-gateway.ts";

// The quote capture of vertexOrders.submit and comboSubmit (docs/order-costs.md): it stores the
// quote the server had, and no failure of it changes the order. Fictional values only; the order
// bridge is a stub and nothing can reach IBKR.

const AT = new Date("2026-10-22T15:00:00.000Z");
const QUOTE_AT = new Date("2026-10-22T14:59:30.000Z");
const LIVE = {
  bridgeToken: "b".repeat(40),
  bridgeUrl: "http://127.0.0.1:3470",
  confirmSecret: "t".repeat(40),
  enabled: true,
  submission: "enabled",
};

const owner: SafeAuthSession = {
  principal: { role: "member", status: "active", userId: "operator" },
  session: {
    createdAt: AT,
    expiresAt: new Date("2026-10-23T12:00:00.000Z"),
    id: "session-operator",
    ipAddress: null,
    updatedAt: AT,
    userAgent: null,
    userId: "operator",
  },
  user: {
    createdAt: AT,
    email: "operator@domain.test",
    emailVerified: true,
    id: "operator",
    image: null,
    name: "operator",
    role: "member",
    status: "active",
    updatedAt: AT,
  },
};

const ORDER: VertexOrderInput = {
  expiry: "20280121",
  limitPrice: 10,
  orderType: "LMT",
  quantity: 1,
  right: "C",
  secType: "OPT",
  side: "BUY",
  strike: 100,
  symbol: "MOCKD",
};
const COMBO: VertexComboInput = {
  legs: [
    { expiry: "20280121", ratio: 1, right: "P", side: "BUY", strike: 100 },
    { expiry: "20280121", ratio: 1, right: "P", side: "SELL", strike: 90 },
  ],
  limitPrice: 0.8,
  quantity: 1,
  symbol: "MOCKS",
};
const HELD = [
  ["OPT", "20280121", "P", 100, -1],
  ["OPT", "20280121", "P", 90, 1],
  ["STK", "", "", 0, 100],
].map(([secType, expiry, right, strike, quantity]) => ({
  expiry,
  premium: 0,
  quantity,
  right,
  secType,
  strike,
  symbol: "MOCKS",
}));

type Bridge = "submitted" | "unconfirmed" | "aborted" | "engine_refused" | null;

/** One client with a log of everything that happens, in order. */
const harness = (
  options: Readonly<{
    bridge?: Bridge;
    config?: Partial<typeof LIVE>;
    recordQuote?: ((row: OrderQuoteRow) => Promise<void>) | null;
    schedule?: ((task: Promise<unknown>) => void) | null;
  }> = {}
) => {
  const log: string[] = [];
  const quotes: OrderQuoteRow[] = [];
  const events: SemanticEvent[] = [];
  const tasks: Promise<unknown>[] = [];
  const bridge = options.bridge === undefined ? "submitted" : options.bridge;
  setVertexOrdersDependenciesForTesting({
    bridgeFetch: vi.fn(async (input: string) => {
      if (input.endsWith("/account"))
        return Response.json({
          caps: { leapsMinDays: 365, leapsPct: 6, shortPct: 2 },
          gates: { killSwitch: false, optionsOnly: true },
          netLiquidation: 200_000,
          openOrders: [],
          positions: HELD,
        });
      log.push("send");
      if (bridge === null) throw new Error("timeout");
      return Response.json({ message: "bridge", permId: 42, state: bridge });
    }),
    jevVerdict: (symbol) => ({
      configured: true,
      lastFailure: null,
      minIntervalSeconds: 1800,
      nextRefreshAt: null,
      notes: [],
      refreshed: false,
      staleAfterSeconds: 3600,
      state: "fresh",
      symbol,
      throttled: false,
      verdict: {
        choice: "NEUTRAL",
        dataAsOf: "2026-10-21",
        decidedAt: "2026-10-22T14:50:00.000Z",
        factors: [],
        model: "test",
        probabilities: { BEARISH: 0.2, BULLISH: 0.2, NEUTRAL: 0.6 },
        reason: "test",
        sentFields: [],
        stance: "NEUTRAL",
      },
    }),
    mock: createMockOrderGateway(() => AT),
    netDrift: async (
      _context,
      _symbol,
      now
    ): Promise<FinalGateNetDriftInput> => ({
      drift: {
        kind: "series",
        points: Array.from({ length: 16 }, (_, index) => ({
          minute: new Date(now.getTime() - (17 - index) * 60_000).toISOString(),
          total: {
            netCallPremiumUsd: index * 100_000,
            netPutPremiumUsd: index * 100_000,
          },
          underlyingPrice: 605,
        })),
        ticker: "SPY",
      },
      levels: {
        at: new Date(now.getTime() - 5 * 60_000).toISOString(),
        callWall: 610,
        flip: 590,
        kind: "levels",
        putWall: 600,
        source: "flow_gex",
        spot: 605,
        ticker: "SPY",
      },
    }),
    now: () => AT,
  });
  const orderIntents: OrderIntentRepository = {
    acquirePlacementLease: async () => {
      log.push("lease");
      return true;
    },
    hasIntent: async () => false,
    recordIntent: async () => {
      log.push("intent");
    },
    recordIntentOnce: async () => true,
    recordOutcome: async ({ outcome }) => {
      log.push(`outcome ${outcome}`);
    },
    refused: async () => false,
    releasePlacementLease: async () => {
      log.push("release");
    },
    sendStates: async () => new Map(),
    unresolved: async () => [],
  };
  const recordQuote =
    options.recordQuote ??
    (async (row: OrderQuoteRow) => {
      log.push("quote");
      quotes.push(row);
    });
  const schedule =
    options.schedule ??
    ((task: Promise<unknown>) => {
      tasks.push(task);
    });
  const client = createApiClient({
    baseUrl: "https://darkfactory.localhost",
    fetch: async (request) =>
      handleApiRequest(
        request,
        createApiContext(request, {
          capabilities: {
            ai: false,
            analytics: false,
            emailDelivery: false,
            telemetryExport: false,
          },
          operatorEmails: ["operator@domain.test"],
          repositories: {
            orderIntents,
            ...(options.recordQuote === null
              ? {}
              : { orderCosts: { recordQuote } }),
          } as unknown as Repositories,
          requestId: "request-1",
          requireRole: async () => owner,
          requireSession: async () => owner,
          semanticEvents: {
            emit: async (event: SemanticEvent) => {
              events.push(event);
              return {
                analytics: "skipped" as const,
                span: "skipped" as const,
                structuredEvent: "emitted" as const,
              };
            },
          },
          vertexOrders: { ...LIVE, ...options.config },
          ...(options.schedule === null
            ? {}
            : { scheduleDatabaseTask: schedule }),
        })
      ),
  });
  const submit = async (order: VertexOrderInput = ORDER) => {
    const { confirmToken, review } = await client.vertexOrders.preview(order);
    expect(review.reasons).toEqual([]);
    return await client.vertexOrders.submit({
      confirm: true,
      confirmToken: confirmToken ?? "",
      order,
    });
  };
  const submitCombo = async () => {
    const { confirmToken, review } =
      await client.vertexOrders.comboPreview(COMBO);
    expect(review.reasons).toEqual([]);
    return await client.vertexOrders.comboSubmit({
      confirm: true,
      confirmToken: confirmToken ?? "",
      order: COMBO,
    });
  };
  return { events, log, quotes, submit, submitCombo, tasks };
};

type Seen = Parameters<typeof rememberOrderQuotes>[0][number];
const seen = (fields: Partial<Seen> = {}) =>
  rememberOrderQuotes([
    {
      ask: 10.2,
      askSize: 7,
      bid: 9.8,
      bidSize: 3,
      expiry: "2028-01-21",
      quoteAt: QUOTE_AT,
      right: "call",
      source: "ibkr-chain",
      strike: 100,
      symbol: "MOCKD",
      ...fields,
    },
  ]);

beforeEach(clearOrderQuotesForTesting);
afterEach(() => setVertexOrdersDependenciesForTesting(undefined));

describe("order quote capture", () => {
  it("stores the quote the server had, after the order and its lease are done", async () => {
    seen();
    const { log, quotes, submit, tasks } = harness();
    const result = await submit();
    await Promise.all(tasks);
    expect(log).toEqual([
      "lease",
      "intent",
      "send",
      "outcome placed",
      "release",
      "quote",
    ]);
    expect(quotes).toEqual([
      {
        legs: [
          {
            ask: 10.2,
            askSize: 7,
            bid: 9.8,
            bidSize: 3,
            expiry: "20280121",
            quoteAt: QUOTE_AT.toISOString(),
            ratio: 1,
            right: "C",
            side: "BUY",
            source: "ibkr-chain",
            strike: 100,
          },
        ],
        orderRef: result.orderRef,
        submittedAt: AT,
        symbol: "MOCKD",
      },
    ]);
  });

  it("stores one row for a combo, with null for a leg the server had no quote for", async () => {
    seen({
      ask: null,
      askSize: null,
      bid: 2,
      bidSize: null,
      right: "P",
      source: "ibkr-bridge",
      strike: 90,
      symbol: "MOCKS",
    });
    const { quotes, submitCombo, tasks } = harness();
    const result = await submitCombo();
    await Promise.all(tasks);
    expect(quotes).toEqual([
      expect.objectContaining({ orderRef: result.orderRef, symbol: "MOCKS" }),
    ]);
    expect(quotes[0]?.legs).toEqual([
      expect.objectContaining({
        ask: null,
        bid: null,
        quoteAt: null,
        side: "BUY",
        source: null,
        strike: 100,
      }),
      expect.objectContaining({
        ask: null,
        askSize: null,
        bid: 2,
        bidSize: null,
        side: "SELL",
        source: "ibkr-bridge",
        strike: 90,
      }),
    ]);
  });

  it("never uses a quote from after the send", async () => {
    seen({ quoteAt: new Date(AT.getTime() + 1) });
    const { quotes, submit, tasks } = harness();
    await submit();
    await Promise.all(tasks);
    expect(quotes[0]?.legs[0]?.quoteAt).toBeNull();
  });

  it("stores the quote of an order with an unknown outcome", async () => {
    const unconfirmed = harness({ bridge: "unconfirmed" });
    await unconfirmed.submit();
    await Promise.all(unconfirmed.tasks);
    expect(unconfirmed.quotes).toHaveLength(1);

    for (const send of ["submit", "submitCombo"] as const) {
      const failed = harness({ bridge: null });
      await expect(failed[send]()).rejects.toMatchObject({
        code: "UPSTREAM_ERROR",
      });
      await Promise.all(failed.tasks);
      expect(failed.log.slice(-3)).toEqual([
        "outcome unknown",
        "release",
        "quote",
      ]);
    }
  });

  it("stores nothing for an order that the bridge refused before IBKR", async () => {
    const { log, submit, submitCombo, tasks } = harness({
      bridge: "engine_refused",
    });
    await submit();
    await submitCombo();
    expect(tasks).toEqual([]);
    expect(log).not.toContain("quote");
  });

  it("keeps the quote of an aborted order: it can still be at IBKR", async () => {
    const { log, quotes, submit, submitCombo, tasks } = harness({
      bridge: "aborted",
    });
    await submit();
    await submitCombo();
    await Promise.all(tasks);
    expect(log).toContain("outcome not-taken");
    expect(quotes).toHaveLength(2);
  });

  it("skips share orders and simulated orders", async () => {
    const shares = harness();
    await shares.submit({
      ...ORDER,
      expiry: "",
      quantity: 100,
      right: "",
      secType: "STK",
      side: "SELL",
      strike: 0,
      symbol: "MOCKS",
    });
    expect(shares.log).toContain("outcome placed");
    expect(shares.tasks).toEqual([]);
    const simulated = harness({ config: { enabled: false } });
    expect(await simulated.submit()).toMatchObject({ mode: "simulated" });
    expect(simulated.tasks).toEqual([]);
  });
});

describe.each(["submit", "submitCombo"] as const)(
  "%s behaves the same when the capture fails",
  (send) => {
    const ORDER_LOG = ["lease", "intent", "send", "outcome placed", "release"];
    const PLACED = { mode: "live", permId: 42, state: "submitted" };

    it("when the write is refused: only an event without a price", async () => {
      const { events, log, tasks, ...client } = harness({
        recordQuote: () => Promise.reject(new Error("db down")),
      });
      seen();
      const result = await client[send]();
      expect(result).toMatchObject(PLACED);
      await Promise.all(tasks);
      expect(log).toEqual(ORDER_LOG);
      expect(events.at(-1)).toMatchObject({
        attributes: { orderRef: result.orderRef },
        name: "vertex.orderCosts.quoteCapture",
        outcome: "failure",
      });
    });

    it("when the write never answers: the response and the next order do not wait", async () => {
      const { log, tasks, ...client } = harness({
        recordQuote: () => new Promise(() => undefined),
      });
      expect(await client[send]()).toMatchObject(PLACED);
      expect(await client[send]()).toMatchObject(PLACED);
      expect(log).toEqual([...ORDER_LOG, ...ORDER_LOG]);
      expect(tasks).toHaveLength(2);
    });

    it("when the scheduler throws, or there is none, or no store", async () => {
      const throwing = harness({
        schedule: () => {
          throw new TypeError("closing");
        },
      });
      expect(await throwing[send]()).toMatchObject(PLACED);
      const unscheduled = harness({ schedule: null });
      expect(await unscheduled[send]()).toMatchObject(PLACED);
      expect(unscheduled.quotes).toEqual([]);
      const storeless = harness({ recordQuote: null });
      expect(await storeless[send]()).toMatchObject(PLACED);
      expect(storeless.tasks).toEqual([]);
    });

    it("when the quote cannot be read from memory", async () => {
      // A broken entry: reading its time as text throws.
      const quoteAt = { getTime: () => 0, valueOf: () => 0 } as unknown as Date;
      seen({ quoteAt });
      seen({ quoteAt, right: "P", symbol: "MOCKS" });
      const { log, tasks, ...client } = harness();
      expect(await client[send]()).toMatchObject(PLACED);
      expect(log).toEqual(ORDER_LOG);
      expect(tasks).toEqual([]);
    });
  }
);
