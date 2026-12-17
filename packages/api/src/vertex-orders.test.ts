import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import {
  createInMemoryOrderConfirmNonceRepository,
  type FlowGexRecord,
  type FlowNetDriftRecord,
  type FlowRepository,
  type FlowWindowRows,
  type OrderIntent,
  type OrderIntentRepository,
  type OrderSendState,
  type Repositories,
} from "@darkfactory/db/server";
import type {
  SemanticEvent,
  SpanHandle,
} from "@darkfactory/observability/port";
import { ORPCError } from "@orpc/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import { FLOW_FILTER_PROFILE } from "./contracts/flow.ts";
import type { JevVerdictOutput } from "./contracts/jev-verdict.ts";
import type {
  VertexComboInput,
  VertexOrderInput,
} from "./contracts/vertex-orders.ts";
import { createApiContext } from "./server/context.ts";
import type { FinalGateNetDriftInput } from "./server/final-order-gate.ts";
import { goLiveOrderRef } from "./server/golive-order-ref.ts";
import {
  AGENT_API_KEY_PROCEDURE_ROOTS,
  handleApiRequest,
} from "./server/handler.ts";
import { setJevVerdictForTesting } from "./server/jev-verdict.ts";
import { MCP_TOOLS } from "./server/mcp.ts";
import {
  setVertexOrdersDependenciesForTesting as setOrdersDependencies,
  type VertexOrdersConfig,
} from "./server/vertex-orders.ts";
import {
  createMockOrderGateway,
  OrderGatewayError,
  type OrderGatewayPort,
} from "./server/vertex-orders-gateway.ts";
import type { OrderAccount } from "./server/vertex-orders-rules.ts";

// The final JEV order gate runs on the mock gateway. These tests cover the order rules, so they
// see a fresh NEUTRAL verdict (never opposes); final-order-gate tests cover the JEV rules.
const neutralJev = (symbol: string): JevVerdictOutput => ({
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
});
// Fresh neutral net drift for tests covering non-drift order rules; dedicated tests below cover
// the live/stored flow repository path and fail-closed rules without this default.
const neutralNetDrift = async (
  _context: unknown,
  _symbol: string,
  now: Date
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
});

const setVertexOrdersDependenciesForTesting = (
  next: Parameters<typeof setOrdersDependencies>[0]
): void =>
  setOrdersDependencies(
    next === undefined
      ? undefined
      : { jevVerdict: neutralJev, netDrift: neutralNetDrift, ...next }
  );

// Fictional values only. No test here can reach IBKR: the bridge fetch is a spy.
const at = new Date("2026-10-22T15:00:00.000Z");
const SECRET = "t".repeat(40);
const OFF: VertexOrdersConfig = {
  bridgeToken: "b".repeat(40),
  bridgeUrl: "http://127.0.0.1:3470",
  confirmSecret: SECRET,
  enabled: false,
  submission: "disabled",
};

const session = (userId: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId },
  session: {
    createdAt: at,
    expiresAt: new Date("2026-10-23T12:00:00.000Z"),
    id: `session-${userId}`,
    ipAddress: null,
    updatedAt: at,
    userAgent: null,
    userId,
  },
  user: {
    createdAt: at,
    email: `${userId}@domain.test`,
    emailVerified: true,
    id: userId,
    image: null,
    name: userId,
    role: "member",
    status: "active",
    updatedAt: at,
  },
});

type Options = Readonly<{
  user?: string | null;
  config?: VertexOrdersConfig;
  // null => no event port (audit unavailable).
  events?: SemanticEvent[] | null;
  emitFails?: boolean;
  sinkFailed?: boolean;
  span?: SpanHandle;
  intents?: OrderIntentRepository;
  goLiveDrafts?: unknown;
  flow?: FlowRepository;
  jev?: Readonly<{ apiKey: string; model: string }> | null;
  marketHistory?: Readonly<{ token: string; url: string }> | null;
}>;

const clientFor = ({
  user = "operator",
  config = OFF,
  events = [],
  emitFails = false,
  sinkFailed = false,
  span,
  intents,
  goLiveDrafts,
  flow,
  jev,
  marketHistory,
}: Options = {}) => {
  const fetch = async (request: Request): Promise<Response> => {
    const denied = () =>
      new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED, 401);
    const context = createApiContext(request, {
      capabilities: {
        ai: false,
        analytics: false,
        emailDelivery: false,
        telemetryExport: false,
      },
      jev: jev ?? null,
      marketHistory: marketHistory ?? null,
      operatorEmails: ["operator@domain.test", "member-op@domain.test"],
      repositories: {
        ...(intents === undefined ? {} : { orderIntents: intents }),
        ...(goLiveDrafts === undefined ? {} : { goLiveDrafts }),
        ...(flow === undefined ? {} : { flow }),
      } as unknown as Repositories,
      requestId: "request-1",
      // Owner = operator allow-list AND admin role; "member-op" is an operator without admin.
      requireRole: async () => {
        if (user !== "operator") throw denied();
        return session(user);
      },
      requireSession: async () => {
        if (user === null) throw denied();
        return session(user);
      },
      vertexOrders: config,
      ...(span === undefined ? {} : { span }),
      ...(events === null
        ? {}
        : {
            semanticEvents: {
              emit: async (event: SemanticEvent) => {
                events.push(event);
                if (emitFails) throw new Error("sink down");
                return {
                  analytics: "skipped" as const,
                  span: "skipped" as const,
                  structuredEvent: sinkFailed
                    ? ("failed" as const)
                    : ("emitted" as const),
                };
              },
            },
          }),
    });
    return handleApiRequest(request, context);
  };
  return createApiClient({ baseUrl: "https://darkfactory.localhost", fetch });
};

const expectCode = async (
  promise: Promise<unknown>,
  code: string,
  status: number
) => {
  try {
    await promise;
    throw new Error("Expected the oRPC call to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(ORPCError);
    expect(error).toMatchObject({ code, status });
  }
};

const order = (
  overrides: Partial<VertexOrderInput> = {}
): VertexOrderInput => ({
  expiry: "20280121",
  limitPrice: 10,
  orderType: "LMT",
  quantity: 2,
  right: "C",
  secType: "OPT",
  side: "BUY",
  strike: 100,
  symbol: "MOCKD",
  ...overrides,
});

// In-memory order intent store with the repository's "last outcome" rule.
const intentStore = () => {
  const intents: OrderIntent[] = [];
  const outcomes = new Map<string, string>();
  const rows: string[] = [];
  const claimedElsewhere = new Set<string>();
  const store: OrderIntentRepository = {
    hasIntent: async (orderRef) =>
      intents.some((i) => i.orderRef === orderRef) || outcomes.has(orderRef),
    recordIntent: async ({ intent }) => {
      intents.push({ ...intent, createdAt: clock });
      rows.push(`intent ${intent.orderRef}`);
    },
    // The claim rule of the repository: a ref already sent, or one another process holds
    // (claimedElsewhere), gets false and nothing is written.
    recordIntentOnce: async ({ intent }) => {
      const sent =
        intents.some((i) => i.orderRef === intent.orderRef) &&
        outcomes.get(intent.orderRef) !== "refused";
      if (sent || claimedElsewhere.has(intent.orderRef)) return false;
      outcomes.delete(intent.orderRef);
      intents.push({ ...intent, createdAt: clock });
      rows.push(`intent once ${intent.orderRef}`);
      return true;
    },
    recordOutcome: async ({ action, orderRef, outcome }) => {
      outcomes.set(orderRef, outcome);
      rows.push(`${action} ${outcome}`);
    },
    refused: async (orderRef) => outcomes.get(orderRef) === "refused",
    sendStates: async (refs) =>
      new Map(
        refs.map((ref) => [
          ref,
          {
            createdAt: null,
            state: (outcomes.get(ref) ??
              (intents.some((i) => i.orderRef === ref)
                ? "pending"
                : "none")) as OrderSendState,
          },
        ])
      ),
    unresolved: async () =>
      intents.filter((i) => {
        const outcome = outcomes.get(i.orderRef);
        return outcome === undefined || outcome === "unknown";
      }),
  };
  return { claimedElsewhere, intents, rows, store };
};

// A promise the test settles by hand (the tsconfig lib has no Promise.withResolvers).
const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve: () => resolve() };
};

let clock = new Date("2026-10-22T15:00:00.000Z");

let bridgeFetch: ReturnType<
  typeof vi.fn<(input: string, init?: RequestInit) => Promise<Response>>
>;
let mock: OrderGatewayPort;

beforeEach(() => {
  bridgeFetch = vi.fn(async (input: string) =>
    Response.json(
      input.endsWith("/account")
        ? {
            caps: { leapsMinDays: 365, leapsPct: 2, shortPct: 2 },
            gates: { killSwitch: false, optionsOnly: true },
            netLiquidation: 200_000,
            openOrders: [],
            positions: [],
          }
        : { message: "bridge", permId: 42, state: "submitted" }
    )
  );
  mock = createMockOrderGateway(() => at);
  setVertexOrdersDependenciesForTesting({ bridgeFetch, mock, now: () => at });
});

afterEach(() => setVertexOrdersDependenciesForTesting(undefined));

describe("vertexOrders procedures", () => {
  it("are operator-only and unreachable with agent keys or MCP", async () => {
    await expectCode(
      clientFor({ user: null }).vertexOrders.status({}),
      "UNAUTHORIZED",
      401
    );
    await expectCode(
      clientFor({ user: "outsider" }).vertexOrders.preview(order()),
      "FORBIDDEN",
      403
    );
    expect(AGENT_API_KEY_PROCEDURE_ROOTS).not.toContain("vertexOrders");
    expect(
      MCP_TOOLS.some((tool) => tool.procedure.startsWith("vertexOrders"))
    ).toBe(false);
  });

  it("flag off: uses the mock gateway only and never calls the bridge", async () => {
    const client = clientFor();
    const status = await client.vertexOrders.status({});
    expect(status.gates).toEqual({
      killSwitch: false,
      mode: "simulated",
      optionsOnly: true,
      ordersEnabled: false,
    });
    expect(status.openOrders.map((o) => o.cancellable)).toEqual([
      true,
      false,
      true,
    ]);
    const preview = await client.vertexOrders.preview(order());
    expect(preview.review.accepted).toBe(true);
    const result = await client.vertexOrders.submit({
      confirm: true,
      confirmToken: preview.confirmToken ?? "",
      order: order(),
    });
    expect(result).toMatchObject({ mode: "simulated", state: "submitted" });
    expect(result.orderRef).toMatch(/^vertex-/);
    expect(bridgeFetch).not.toHaveBeenCalled();
  });

  it("requires the preview confirm token for every submit and refuses replays", async () => {
    const events: SemanticEvent[] = [];
    const client = clientFor({ events });
    await expectCode(
      client.vertexOrders.submit({
        confirm: true,
        confirmToken: "x".repeat(20),
        order: order(),
      }),
      "CONFIRM_INVALID",
      409
    );
    const preview = await client.vertexOrders.preview(order());
    const token = preview.confirmToken ?? "";
    await expectCode(
      client.vertexOrders.submit({
        confirm: true,
        confirmToken: token,
        order: order({ quantity: 3 }),
      }),
      "CONFIRM_INVALID",
      409
    );
    // The mismatched attempt above did not consume the token.
    await client.vertexOrders.submit({
      confirm: true,
      confirmToken: token,
      order: order(),
    });
    await expectCode(
      client.vertexOrders.submit({
        confirm: true,
        confirmToken: token,
        order: order(),
      }),
      "CONFIRM_INVALID",
      409
    );
    await expect(
      client.vertexOrders.submit({
        confirm: false as true,
        confirmToken: token,
        order: order(),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(events.map((e) => `${e.name}:${e.outcome}`)).toEqual([
      "vertex.orders.submit:failure",
      "vertex.orders.preview:success",
      "vertex.orders.submit:failure",
      "vertex.orders.submitIntent:success",
      "vertex.orders.submit:success",
      "vertex.orders.submit:failure",
    ]);
    expect(events[4]?.attributes).toMatchObject({
      contract: "MOCKD 20280121 100 call",
      userId: "operator",
    });
  });

  it("places one order at a time, refuses a parallel submit, and keeps the per-name cap", async () => {
    // Each order is $3,500 (below the 2% max loss); the MOCKD LEAPS cap is
    // 6% of $200,000 = $12,000, so only three of four may be placed.
    const base = createMockOrderGateway(() => at);
    const entered = deferred();
    const release = deferred();
    let placeCalls = 0;
    setVertexOrdersDependenciesForTesting({
      mock: {
        ...base,
        place: async (candidate, orderRef) => {
          placeCalls += 1;
          if (placeCalls === 1) {
            entered.resolve();
            await release.promise;
          }
          return await base.place(candidate, orderRef);
        },
      },
      now: () => at,
    });
    const client = clientFor();
    const orders = [100, 105, 110, 115].map((strike) =>
      order({ limitPrice: 35, quantity: 1, strike })
    );
    const tokens: string[] = [];
    for (const candidate of orders) {
      const preview = await client.vertexOrders.preview(candidate);
      expect(preview.review.accepted).toBe(true);
      tokens.push(preview.confirmToken ?? "");
    }
    const submitAt = (index: number) =>
      client.vertexOrders.submit({
        confirm: true,
        confirmToken: tokens[index] ?? "",
        order: orders[index] ?? order(),
      });

    const first = submitAt(0);
    await entered.promise;
    const parallel = await Promise.allSettled([1, 2, 3].map(submitAt));
    release.resolve();
    await first;

    for (const refused of parallel)
      expect(refused).toMatchObject({
        reason: { code: "RATE_LIMITED" },
        status: "rejected",
      });
    // A refused submit did not use its confirm token: one at a time, the
    // per-name cap admits two more and refuses the fourth.
    await submitAt(1);
    await submitAt(2);
    return await expectCode(submitAt(3), "ORDER_REJECTED", 422);
  });

  it("lets a placement that never finishes block new placements only until its lease ends", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const base = createMockOrderGateway(() => at);
      const entered = deferred();
      let placeCalls = 0;
      setVertexOrdersDependenciesForTesting({
        mock: {
          ...base,
          place: (candidate, orderRef) => {
            placeCalls += 1;
            if (placeCalls > 1) return base.place(candidate, orderRef);
            // The first call never settles, like a request whose client went away.
            entered.resolve();
            return new Promise<never>(() => undefined);
          },
        },
        now: () => at,
      });
      const client = clientFor();
      const first = order({ strike: 100 });
      const second = order({ strike: 105 });
      const firstToken =
        (await client.vertexOrders.preview(first)).confirmToken ?? "";
      const secondToken =
        (await client.vertexOrders.preview(second)).confirmToken ?? "";
      const submitSecond = () =>
        client.vertexOrders.submit({
          confirm: true,
          confirmToken: secondToken,
          order: second,
        });

      void client.vertexOrders
        .submit({ confirm: true, confirmToken: firstToken, order: first })
        .catch(() => undefined);
      await entered.promise;

      await expectCode(submitSecond(), "RATE_LIMITED", 429);
      vi.setSystemTime(Date.now() + 10 * 60_000);
      return await expect(submitSecond()).resolves.toMatchObject({
        state: "submitted",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a newer lease when an expired placement finishes late", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const base = createMockOrderGateway(() => at);
      const holds = [deferred(), deferred()];
      const entered = [deferred(), deferred()];
      let placeCalls = 0;
      setVertexOrdersDependenciesForTesting({
        mock: {
          ...base,
          place: async (candidate, orderRef) => {
            const call = placeCalls;
            placeCalls += 1;
            const hold = holds[call];
            if (hold !== undefined) {
              entered[call]?.resolve();
              await hold.promise;
            }
            return await base.place(candidate, orderRef);
          },
        },
        now: () => at,
      });
      const client = clientFor();
      const orders = [100, 105, 110].map((strike) => order({ strike }));
      const tokens: string[] = [];
      for (const candidate of orders)
        tokens.push(
          (await client.vertexOrders.preview(candidate)).confirmToken ?? ""
        );
      const submitAt = (index: number) =>
        client.vertexOrders.submit({
          confirm: true,
          confirmToken: tokens[index] ?? "",
          order: orders[index] ?? order(),
        });

      const first = submitAt(0);
      await entered[0]?.promise;
      vi.setSystemTime(Date.now() + 10 * 60_000);
      const second = submitAt(1);
      await entered[1]?.promise;
      holds[0]?.resolve();
      await first;

      // The first placement ended after its lease expired; the second still holds the newer lease.
      await expectCode(submitAt(2), "RATE_LIMITED", 429);
      holds[1]?.resolve();
      await second;
      return await expect(submitAt(2)).resolves.toMatchObject({
        state: "submitted",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects share orders and over-cap orders without a token", async () => {
    const client = clientFor();
    const shares = await client.vertexOrders.preview(order({ secType: "STK" }));
    expect(shares).toMatchObject({ confirmToken: null, expiresAt: null });
    expect(shares.review.reasons[0]).toContain(
      "options only for new positions"
    );
    const big = await client.vertexOrders.preview(order({ quantity: 20 }));
    expect(big.review.accepted).toBe(false);
  });

  it("re-checks the rules at submit time (kill switch turned on after preview)", async () => {
    let killSwitch = false;
    const gated: OrderGatewayPort = {
      ...mock,
      account: async (): Promise<OrderAccount> => ({
        ...(await mock.account()),
        gates: { killSwitch, optionsOnly: true },
      }),
    };
    setVertexOrdersDependenciesForTesting({ mock: gated, now: () => at });
    const client = clientFor({ events: [] });
    const preview = await client.vertexOrders.preview(order());
    killSwitch = true;
    await expectCode(
      client.vertexOrders.submit({
        confirm: true,
        confirmToken: preview.confirmToken ?? "",
        order: order(),
      }),
      "ORDER_REJECTED",
      422
    );
  });

  it("VERTEX_ORDERS_ENABLED alone stays simulated while VERTEX_ORDER_SUBMISSION is disabled", async () => {
    const client = clientFor({ config: { ...OFF, enabled: true } });
    const status = await client.vertexOrders.status({});
    expect(status.gates).toMatchObject({
      mode: "simulated",
      ordersEnabled: false,
    });
    const preview = await client.vertexOrders.preview(order());
    await client.vertexOrders.submit({
      confirm: true,
      confirmToken: preview.confirmToken ?? "",
      order: order(),
    });
    expect(bridgeFetch).not.toHaveBeenCalled();
  });

  it("both gates open: uses the loopback bridge, and fails closed without config", async () => {
    const on = { ...OFF, enabled: true, submission: "enabled" };
    const { store, rows } = intentStore();
    const client = clientFor({ config: on, intents: store });
    expect((await client.vertexOrders.status({})).gates.mode).toBe("live");
    const preview = await client.vertexOrders.preview(order());
    const result = await client.vertexOrders.submit({
      confirm: true,
      confirmToken: preview.confirmToken ?? "",
      order: order(),
    });
    expect(result).toMatchObject({ mode: "live", permId: 42 });
    expect(bridgeFetch.mock.calls.map(([url]) => url)).toContain(
      "http://127.0.0.1:3470/orders"
    );
    expect(rows).toEqual([
      expect.stringMatching(/^intent vertex-/u),
      "vertex.order.result placed",
    ]);
    await expectCode(
      clientFor({ config: on }).vertexOrders.preview(order()),
      "AUDIT_UNAVAILABLE",
      503
    );
    await expectCode(
      clientFor({ config: { ...on, bridgeUrl: null } }).vertexOrders.status({}),
      "NOT_CONFIGURED",
      503
    );
    await expectCode(
      clientFor({
        config: { ...OFF, confirmSecret: "short" },
      }).vertexOrders.preview(order()),
      "NOT_CONFIGURED",
      503
    );
  });

  it("covers the go-live gate's failure paths: store, node, intent read, audit release, second token", async () => {
    clock = new Date("2026-11-13T15:00:00.000Z");
    const placeCombo = vi.fn<OrderGatewayPort["placeCombo"]>(async () => ({
      message: "ok",
      permId: 80,
      state: "submitted",
    }));
    const spread: VertexComboInput = {
      legs: [
        { expiry: "20280121", ratio: 1, right: "C", side: "BUY", strike: 100 },
        { expiry: "20280121", ratio: 1, right: "C", side: "SELL", strike: 105 },
      ],
      limitPrice: 1.25,
      quantity: 1,
      symbol: "MOCKS",
    };
    const draftRow = (id: string, state: string) => ({
      approvedOrder: state === "approved" ? spread : null,
      expiry: "20280121",
      id,
      kind: "entry",
      longStrike: 100,
      planId: "pie",
      shortStrike: 105,
      state,
      structure: "callDebitVertical",
      symbol: "MOCKS",
      tradingDay: "2026-11-13",
    });
    const goLiveDrafts = {
      listDrafts: async () => [
        draftRow("d-2", "approved"),
        draftRow("d-3", "proposed"),
      ],
      planInForce: async () => ({
        id: "pie",
        limits: {
          maxPositions: 4,
          nameRiskCapPct: 2,
          openRiskCapPct: 4,
          positionRiskPct: 1,
        },
        sleeves: [{ symbols: ["MOCKS"] }],
        status: "approved",
      }),
    };
    const base = {
      mock: {
        ...mock,
        account: async () => {
          const account = await mock.account();
          // A bridge that runs engine policy v3 + ARM on openings (market-watch-bot vertexbridge).
          return {
            ...account,
            gates: {
              ...account.gates,
              orderPolicy: "options_only_defined_risk_v3",
            },
            openOrders: [],
            positions: [],
          };
        },
        placeCombo,
      },
      now: () => clock,
    };
    const preview = (client: ReturnType<typeof clientFor>) =>
      client.vertexOrders.comboPreview({ ...spread, goLiveDraftId: "d-2" });
    const submit = (client: ReturnType<typeof clientFor>, token: string) =>
      client.vertexOrders.comboSubmit({
        confirm: true,
        confirmToken: token,
        goLiveDraftId: "d-2",
        order: spread,
      });

    // The store cannot be read; the node reader is the default (no node answers here).
    setVertexOrdersDependenciesForTesting(base);
    const broken = clientFor({
      goLiveDrafts: {
        listDrafts: () => Promise.reject(new Error("db down")),
        planInForce: async () => null,
      },
    });
    expect((await preview(broken)).review.reasons).toContain(
      "GO-LIVE STORE_UNAVAILABLE: the go-live drafts could not be read"
    );
    const noNode = clientFor({ goLiveDrafts });
    expect((await preview(noNode)).review.reasons).toEqual([
      expect.stringMatching(/^GO-LIVE ENGINE_DISARMED: /u),
    ]);

    setVertexOrdersDependenciesForTesting({
      ...base,
      goLiveNode: async () => ({
        arm: null,
        badge: "running-armed",
        checkedAt: "T",
      }),
    });
    // The intent store cannot answer: the draft counts as already sent.
    const { store } = intentStore();
    const unsure = clientFor({
      goLiveDrafts,
      intents: { ...store, hasIntent: () => Promise.reject(new Error("x")) },
    });
    const unsureReview = (await preview(unsure)).review;
    expect(unsureReview.accepted).toBe(false);
    expect(unsureReview.reasons).toContainEqual(
      expect.stringMatching(
        /^GO-LIVE DRAFT_ALREADY_SENT: order intent store read failed at 15:00 UTC, so draft order vertex-gl[0-9a-f]+ counts as sent · nothing is sent · retry the preview$/u
      )
    );
    // The store says sent: still refused, with the check time.
    const sentReview = (
      await preview(
        clientFor({
          goLiveDrafts,
          intents: {
            ...store,
            hasIntent: async () => true,
            refused: async () => false,
          },
        })
      )
    ).review;
    expect(sentReview.accepted).toBe(false);
    expect(sentReview.reasons).toContainEqual(
      expect.stringMatching(
        /^GO-LIVE DRAFT_ALREADY_SENT: draft order vertex-gl[0-9a-f]+ already sent \(the order intent store has its send, checked 15:00 UTC\) · never sent twice · check open orders and positions$/u
      )
    );

    // The audit sink is down at submit: nothing is sent and the reservation is freed.
    const first = await preview(clientFor({ goLiveDrafts, intents: store }));
    await expectCode(
      submit(
        clientFor({ events: null, goLiveDrafts, intents: store }),
        first.confirmToken ?? ""
      ),
      "AUDIT_UNAVAILABLE",
      503
    );
    expect(placeCombo).not.toHaveBeenCalled();

    // Two tokens for the same draft: the first sends, the second is refused at submit.
    const client = clientFor({ goLiveDrafts, intents: store });
    const a = await preview(client);
    const b = await preview(client);
    expect(await submit(client, a.confirmToken ?? "")).toMatchObject({
      state: "submitted",
    });
    await expectCode(
      submit(client, b.confirmToken ?? ""),
      "ORDER_REJECTED",
      422
    );
    expect(placeCombo).toHaveBeenCalledTimes(1);
  });

  it("refuses every go-live send by name when the gateway does not report engine policy v3 (mock)", async () => {
    clock = new Date("2026-11-13T15:00:00.000Z");
    const placeCombo = vi.fn<OrderGatewayPort["placeCombo"]>();
    setVertexOrdersDependenciesForTesting({
      goLiveNode: async () => ({
        arm: null,
        badge: "running-armed",
        checkedAt: "T",
      }),
      mock: { ...mock, placeCombo },
      now: () => clock,
    });
    const client = clientFor({
      goLiveDrafts: {
        listDrafts: async () => [],
        planInForce: async () => null,
      },
      intents: intentStore().store,
    });
    const preview = await client.vertexOrders.comboPreview({
      goLiveDraftId: "d-9",
      legs: [
        { expiry: "20280121", ratio: 1, right: "C", side: "BUY", strike: 100 },
        { expiry: "20280121", ratio: 1, right: "C", side: "SELL", strike: 105 },
      ],
      limitPrice: 1.25,
      quantity: 1,
      symbol: "MOCKS",
    });
    expect(preview.confirmToken).toBeNull();
    expect(preview.review.reasons).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^GO-LIVE V3_NOT_ON_LIVE_PATH/u),
      ])
    );
    expect(placeCombo).not.toHaveBeenCalled();
  });

  it("a bridge that reports engine policy v3 on openings lifts V3_NOT_ON_LIVE_PATH", async () => {
    clock = new Date("2026-11-13T15:00:00.000Z");
    const placeCombo = vi.fn<OrderGatewayPort["placeCombo"]>();
    setVertexOrdersDependenciesForTesting({
      goLiveNode: async () => ({
        arm: null,
        badge: "running-armed",
        checkedAt: "T",
      }),
      mock: {
        ...mock,
        account: async () => {
          const account = await mock.account();
          return {
            ...account,
            gates: {
              ...account.gates,
              orderPolicy: "options_only_defined_risk_v3",
            },
          };
        },
        placeCombo,
      },
      now: () => clock,
    });
    const client = clientFor({
      goLiveDrafts: {
        listDrafts: async () => [],
        planInForce: async () => null,
      },
      intents: intentStore().store,
    });
    const preview = await client.vertexOrders.comboPreview({
      goLiveDraftId: "d-9",
      legs: [
        { expiry: "20280121", ratio: 1, right: "C", side: "BUY", strike: 100 },
        { expiry: "20280121", ratio: 1, right: "C", side: "SELL", strike: 105 },
      ],
      limitPrice: 1.25,
      quantity: 1,
      symbol: "MOCKS",
    });
    expect(preview.confirmToken).toBeNull();
    expect(
      preview.review.reasons.some((r) => r.includes("V3_NOT_ON_LIVE_PATH"))
    ).toBe(false);
    expect(preview.review.reasons).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^GO-LIVE DRAFT_NOT_FOUND/u),
      ])
    );
    expect(placeCombo).not.toHaveBeenCalled();
  });

  it("refuses a go-live entry that touches a held contract (the bridge would read it as a close)", async () => {
    clock = new Date("2026-11-13T15:00:00.000Z");
    const placeCombo = vi.fn<OrderGatewayPort["placeCombo"]>();
    setVertexOrdersDependenciesForTesting({
      goLiveNode: async () => ({
        arm: null,
        badge: "running-armed",
        checkedAt: "T",
      }),
      mock: {
        ...mock,
        account: async () => {
          const account = await mock.account();
          return {
            ...account,
            gates: {
              ...account.gates,
              orderPolicy: "options_only_defined_risk_v3",
            },
            positions: [
              {
                expiry: "20280121",
                premium: 100,
                quantity: -1,
                right: "C",
                secType: "OPT",
                strike: 105,
                symbol: "MOCKS",
              },
            ],
          };
        },
        placeCombo,
      },
      now: () => clock,
    });
    const client = clientFor({
      goLiveDrafts: {
        listDrafts: async () => [],
        planInForce: async () => null,
      },
      intents: intentStore().store,
    });
    const preview = await client.vertexOrders.comboPreview({
      goLiveDraftId: "d-9",
      legs: [
        { expiry: "20280121", ratio: 1, right: "C", side: "BUY", strike: 100 },
        { expiry: "20280121", ratio: 1, right: "C", side: "SELL", strike: 105 },
      ],
      limitPrice: 1.25,
      quantity: 1,
      symbol: "MOCKS",
    });
    expect(preview.confirmToken).toBeNull();
    expect(preview.review.reasons).toEqual(
      expect.arrayContaining([
        "GO-LIVE NOT_AN_OPENING: MOCKS 20280121 105C is held; a go-live entry opens a new spread only",
      ])
    );
    expect(placeCombo).not.toHaveBeenCalled();
  });

  it("sends an approved go-live draft once, armed, and refuses a second send of it", async () => {
    clock = new Date("2026-11-13T15:00:00.000Z");
    const placeCombo = vi.fn<OrderGatewayPort["placeCombo"]>(async () => ({
      message: "ok",
      permId: 79,
      state: "submitted",
    }));
    const spread: VertexComboInput = {
      legs: [
        { expiry: "20280121", ratio: 1, right: "C", side: "BUY", strike: 100 },
        { expiry: "20280121", ratio: 1, right: "C", side: "SELL", strike: 105 },
      ],
      limitPrice: 1.25,
      quantity: 1,
      symbol: "MOCKS",
    };
    const goLiveDrafts = {
      listDrafts: async () => [
        {
          approvedOrder: spread,
          expiry: "20280121",
          id: "d-1",
          kind: "entry",
          longStrike: 100,
          planId: "pie",
          shortStrike: 105,
          state: "approved",
          structure: "callDebitVertical",
          symbol: "MOCKS",
          tradingDay: "2026-11-13",
        },
      ],
      planInForce: async () => ({
        id: "pie",
        limits: {
          maxPositions: 4,
          nameRiskCapPct: 2,
          openRiskCapPct: 4,
          positionRiskPct: 1,
        },
        sleeves: [{ symbols: ["MOCKS"] }],
        status: "approved",
      }),
    };
    let badge: "running-armed" | "running-disarmed" = "running-disarmed";
    setVertexOrdersDependenciesForTesting({
      goLiveNode: async () => ({ arm: null, badge, checkedAt: "T" }),
      mock: {
        ...mock,
        account: async () => {
          const account = await mock.account();
          // A bridge that runs engine policy v3 + ARM on openings (market-watch-bot vertexbridge).
          return {
            ...account,
            gates: {
              ...account.gates,
              orderPolicy: "options_only_defined_risk_v3",
            },
            openOrders: [],
            positions: [],
          };
        },
        placeCombo,
      },
      now: () => clock,
    });
    const { claimedElsewhere, store, rows } = intentStore();
    const client = clientFor({ goLiveDrafts, intents: store });
    const send = async () => {
      const preview = await client.vertexOrders.comboPreview({
        ...spread,
        goLiveDraftId: "d-1",
      });
      if (preview.confirmToken === null) return preview.review.reasons;
      return await client.vertexOrders.comboSubmit({
        confirm: true,
        confirmToken: preview.confirmToken,
        goLiveDraftId: "d-1",
        order: spread,
      });
    };
    // Disarmed: nothing is sent and the reason is named.
    expect(await send()).toEqual([
      expect.stringMatching(
        /^GO-LIVE ENGINE_DISARMED: approved, engine running-disarmed/u
      ),
    ]);
    badge = "running-armed";
    // Another web process holds the claim on this draft's ref (it is sending it now): this submit
    // is refused by name and nothing reaches the gateway; the in-process mark is freed again.
    const ref = await goLiveOrderRef("d-1");
    claimedElsewhere.add(ref);
    await expect(send()).rejects.toMatchObject({
      code: "ORDER_REJECTED",
      message: `GO-LIVE DRAFT_ALREADY_SENT: draft order ${ref} was already sent, or another send of it holds its claim (claim refused at 15:00 UTC) · nothing was sent now · never sent twice · check open orders and positions`,
      status: 422,
    });
    expect(placeCombo).not.toHaveBeenCalled();
    expect(rows).toEqual([]);
    claimedElsewhere.delete(ref);
    const first = await send();
    expect(first).toMatchObject({ permId: 79, state: "submitted" });
    expect((first as { orderRef: string }).orderRef).toBe(ref);
    expect((first as { orderRef: string }).orderRef).toMatch(
      /^vertex-gl[0-9a-f]{30}$/u
    );
    expect(rows[0]).toBe(
      `intent once ${(first as { orderRef: string }).orderRef}`
    );
    // Second send of the same draft: refused at preview, nothing reaches the gateway again.
    expect(await send()).toContain(
      `GO-LIVE DRAFT_ALREADY_SENT: a send of draft order ${ref} started on this server at 15:00 UTC · never sent twice · check open orders and positions`
    );
    expect(placeCombo).toHaveBeenCalledTimes(1);
  });

  it("an engine refusal at the bridge frees the draft: nothing reached IBKR, so it can be sent again", async () => {
    clock = new Date("2026-11-13T15:00:00.000Z");
    const placeCombo = vi
      .fn<OrderGatewayPort["placeCombo"]>()
      .mockResolvedValueOnce({
        message:
          "Engine refused the opening: OPENING_NOT_IN_SNAPSHOT: send again in about a minute",
        permId: null,
        state: "engine_refused",
      })
      .mockResolvedValue({ message: "ok", permId: 79, state: "submitted" });
    const spread: VertexComboInput = {
      legs: [
        { expiry: "20280121", ratio: 1, right: "C", side: "BUY", strike: 100 },
        { expiry: "20280121", ratio: 1, right: "C", side: "SELL", strike: 105 },
      ],
      limitPrice: 1.25,
      quantity: 1,
      symbol: "MOCKS",
    };
    const goLiveDrafts = {
      listDrafts: async () => [
        {
          approvedOrder: spread,
          expiry: "20280121",
          id: "d-1",
          kind: "entry",
          longStrike: 100,
          planId: "pie",
          shortStrike: 105,
          state: "approved",
          structure: "callDebitVertical",
          symbol: "MOCKS",
          tradingDay: "2026-11-13",
        },
      ],
      planInForce: async () => ({
        id: "pie",
        limits: {
          maxPositions: 4,
          nameRiskCapPct: 2,
          openRiskCapPct: 4,
          positionRiskPct: 1,
        },
        sleeves: [{ symbols: ["MOCKS"] }],
        status: "approved",
      }),
    };
    let badge: "running-armed" | "running-disarmed" = "running-disarmed";
    setVertexOrdersDependenciesForTesting({
      goLiveNode: async () => ({ arm: null, badge, checkedAt: "T" }),
      mock: {
        ...mock,
        account: async () => {
          const account = await mock.account();
          // A bridge that runs engine policy v3 + ARM on openings (market-watch-bot vertexbridge).
          return {
            ...account,
            gates: {
              ...account.gates,
              orderPolicy: "options_only_defined_risk_v3",
            },
            openOrders: [],
            positions: [],
          };
        },
        placeCombo,
      },
      now: () => clock,
    });
    const { store, rows } = intentStore();
    const client = clientFor({ goLiveDrafts, intents: store });
    const send = async () => {
      const preview = await client.vertexOrders.comboPreview({
        ...spread,
        goLiveDraftId: "d-1",
      });
      if (preview.confirmToken === null) return preview.review.reasons;
      return await client.vertexOrders.comboSubmit({
        confirm: true,
        confirmToken: preview.confirmToken,
        goLiveDraftId: "d-1",
        order: spread,
      });
    };
    badge = "running-armed";
    const refused = await send();
    expect(refused).toMatchObject({ permId: null, state: "engine_refused" });
    expect(rows.at(-1)).toBe("vertex.order.result refused");
    // The same draft again: the bridge sent nothing, so the draft is not "already sent".
    expect(await send()).toMatchObject({ permId: 79, state: "submitted" });
    expect(await send()).toContain(
      `GO-LIVE DRAFT_ALREADY_SENT: a send of draft order ${await goLiveOrderRef("d-1")} started on this server at 15:00 UTC · never sent twice · check open orders and positions`
    );
    expect(placeCombo).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["aborted", "not-taken"],
    ["error", "not-taken"],
    ["unknown", "unknown"],
  ] as const)(
    "a bridge answer %s on a go-live send is stored as %s and the draft is never sent again",
    async (state, outcome) => {
      clock = new Date("2026-11-13T15:00:00.000Z");
      const placeCombo = vi
        .fn<OrderGatewayPort["placeCombo"]>()
        .mockResolvedValue({ message: "not placed", permId: null, state });
      const spread: VertexComboInput = {
        legs: [
          {
            expiry: "20280121",
            ratio: 1,
            right: "C",
            side: "BUY",
            strike: 100,
          },
          {
            expiry: "20280121",
            ratio: 1,
            right: "C",
            side: "SELL",
            strike: 105,
          },
        ],
        limitPrice: 1.25,
        quantity: 1,
        symbol: "MOCKS",
      };
      const goLiveDrafts = {
        listDrafts: async () => [
          {
            approvedOrder: spread,
            expiry: "20280121",
            id: "d-1",
            kind: "entry",
            longStrike: 100,
            planId: "pie",
            shortStrike: 105,
            state: "approved",
            structure: "callDebitVertical",
            symbol: "MOCKS",
            tradingDay: "2026-11-13",
          },
        ],
        planInForce: async () => ({
          id: "pie",
          limits: {
            maxPositions: 4,
            nameRiskCapPct: 2,
            openRiskCapPct: 4,
            positionRiskPct: 1,
          },
          sleeves: [{ symbols: ["MOCKS"] }],
          status: "approved",
        }),
      };
      let badge: "running-armed" | "running-disarmed" = "running-disarmed";
      const configure = () =>
        setVertexOrdersDependenciesForTesting({
          goLiveNode: async () => ({ arm: null, badge, checkedAt: "T" }),
          mock: {
            ...mock,
            account: async () => {
              const account = await mock.account();
              // A bridge that runs engine policy v3 + ARM on openings (market-watch-bot vertexbridge).
              return {
                ...account,
                gates: {
                  ...account.gates,
                  orderPolicy: "options_only_defined_risk_v3",
                },
                openOrders: [],
                positions: [],
              };
            },
            placeCombo,
          },
          now: () => clock,
        });
      configure();
      const { store, rows } = intentStore();
      const client = clientFor({ goLiveDrafts, intents: store });
      const send = async () => {
        const preview = await client.vertexOrders.comboPreview({
          ...spread,
          goLiveDraftId: "d-1",
        });
        if (preview.confirmToken === null) return preview.review.reasons;
        return await client.vertexOrders.comboSubmit({
          confirm: true,
          confirmToken: preview.confirmToken,
          goLiveDraftId: "d-1",
          order: spread,
        });
      };
      badge = "running-armed";
      expect(await send()).toMatchObject({ permId: null, state });
      expect(rows.at(-1)).toBe(`vertex.order.result ${outcome}`);
      // Not placed is no proof that nothing reached IBKR: the draft stays sent.
      const ref = await goLiveOrderRef("d-1");
      expect(await send()).toContain(
        `GO-LIVE DRAFT_ALREADY_SENT: a send of draft order ${ref} started on this server at 15:00 UTC · never sent twice · check open orders and positions`
      );
      // A restarted server (empty process memory) reads the intent store: still refused, and the
      // text names the store as the source and the check time.
      configure();
      expect(await send()).toContain(
        `GO-LIVE DRAFT_ALREADY_SENT: draft order ${ref} already sent (the order intent store has its send, checked 15:00 UTC) · never sent twice · check open orders and positions`
      );
      expect(placeCombo).toHaveBeenCalledTimes(1);
    }
  );

  it("binds a go-live draft id to the confirm token and refuses by name when the draft store is missing", async () => {
    clock = new Date(at);
    const placeCombo = vi.fn<OrderGatewayPort["placeCombo"]>(async () => ({
      message: "ok",
      permId: 78,
      state: "submitted",
    }));
    setVertexOrdersDependenciesForTesting({
      mock: { ...mock, placeCombo },
      now: () => clock,
    });
    const client = clientFor({ intents: intentStore().store });
    const spread: VertexComboInput = {
      legs: [
        { expiry: "20280121", ratio: 1, right: "C", side: "BUY", strike: 100 },
        { expiry: "20280121", ratio: 1, right: "C", side: "SELL", strike: 105 },
      ],
      limitPrice: 1.25,
      quantity: 1,
      symbol: "MOCKS",
    };
    const preview = await client.vertexOrders.comboPreview({
      ...spread,
      goLiveDraftId: "d-1",
    });
    expect(preview.review.accepted).toBe(false);
    expect(preview.review.reasons).toContain(
      "GO-LIVE STORE_UNAVAILABLE: the go-live draft store is not configured"
    );
    expect(preview.confirmToken).toBeNull();
    // A token issued for the plain order does not send it as a go-live draft, and the reverse.
    const plain = await client.vertexOrders.comboPreview(spread);
    if (plain.confirmToken !== null)
      await expectCode(
        client.vertexOrders.comboSubmit({
          confirm: true,
          confirmToken: plain.confirmToken,
          goLiveDraftId: "d-1",
          order: spread,
        }),
        "CONFIRM_INVALID",
        409
      );
    expect(placeCombo).not.toHaveBeenCalled();
  });

  it("closes a spread as one combo: preview, confirm, submit, refusals and unknown outcome", async () => {
    clock = new Date(at);
    const spreadAccount = async (): Promise<OrderAccount> => ({
      ...(await mock.account()),
      openOrders: [],
      positions: [
        {
          expiry: "20280121",
          premium: 2000,
          quantity: 2,
          right: "C",
          secType: "OPT",
          strike: 100,
          symbol: "MOCKS",
        },
        {
          expiry: "20280121",
          premium: 0,
          quantity: -2,
          right: "C",
          secType: "OPT",
          strike: 120,
          symbol: "MOCKS",
        },
      ],
    });
    const combo = (over: Partial<VertexComboInput> = {}): VertexComboInput => ({
      legs: [
        { expiry: "20280121", ratio: 1, right: "C", side: "SELL", strike: 100 },
        { expiry: "20280121", ratio: 1, right: "C", side: "BUY", strike: 120 },
      ],
      limitPrice: -3.5,
      quantity: 2,
      symbol: "MOCKS",
      ...over,
    });
    let placeCombo: OrderGatewayPort["placeCombo"] = async () => ({
      message: "ok",
      permId: 77,
      state: "submitted",
    });
    setVertexOrdersDependenciesForTesting({
      mock: {
        ...mock,
        account: spreadAccount,
        placeCombo: (o, ref) => placeCombo(o, ref),
      },
      now: () => clock,
    });
    const { store, rows } = intentStore();
    const events: SemanticEvent[] = [];
    const client = clientFor({ events, intents: store });
    const send = async (input = combo()) => {
      const preview = await client.vertexOrders.comboPreview(input);
      return await client.vertexOrders.comboSubmit({
        confirm: true,
        confirmToken: preview.confirmToken ?? "",
        order: input,
      });
    };

    const preview = await client.vertexOrders.comboPreview(combo());
    expect(preview.review).toMatchObject({
      accepted: true,
      label: "MOCKS combo x2: SELL 20280121 100C / BUY 20280121 120C",
      netAmount: -700,
    });
    expect(await send()).toMatchObject({ permId: 77, state: "submitted" });
    expect(rows.slice(-2)).toEqual([
      expect.stringMatching(/^intent vertex-/u),
      "vertex.order.result placed",
    ]);
    // A partial close (legging out) gets no confirm token.
    const partial = await client.vertexOrders.comboPreview(
      combo({ quantity: 1 })
    );
    expect(partial.confirmToken).toBeNull();
    // A token for another combo is refused.
    await expectCode(
      client.vertexOrders.comboSubmit({
        confirm: true,
        confirmToken: preview.confirmToken ?? "",
        order: combo({ limitPrice: -1 }),
      }),
      "CONFIRM_INVALID",
      409
    );
    // Unconfirmed by IBKR: kept as unknown.
    placeCombo = async () => ({
      message: "pending",
      permId: null,
      state: "unconfirmed",
    });
    await send(combo({ limitPrice: -3.4 }));
    expect(rows.at(-1)).toBe("vertex.order.result unknown");
    clock = new Date(at.getTime() + 10 * 60_000);
    // Gateway failure: outcome unknown, typed error.
    placeCombo = () =>
      Promise.reject(new OrderGatewayError("UPSTREAM_ERROR", "down"));
    await expect(send(combo({ limitPrice: -3.3 }))).rejects.toMatchObject({
      code: "UPSTREAM_ERROR",
      message: expect.stringMatching(
        /^Order vertex-[0-9a-f]+ sent 15:10 UTC, outcome not confirmed by IBKR \(down\) · it may still reach IBKR · the next preview checks open orders and positions first$/u
      ),
      status: 502,
    });
    expect(rows.at(-1)).toBe("vertex.order.result unknown");
    clock = new Date(at.getTime() + 20 * 60_000);
    placeCombo = () => Promise.reject(new Error("bug"));
    await expectCode(
      send(combo({ limitPrice: -3.2 })),
      "INTERNAL_SERVER_ERROR",
      500
    );
    expect(
      events.some(
        (e) => e.name === "vertex.orders.comboSubmit" && e.outcome === "failure"
      )
    ).toBe(true);
  });

  it("refuses a combo submit when the account changed or the intent store fails", async () => {
    clock = new Date(at);
    let held = 2;
    const account = async (): Promise<OrderAccount> => ({
      ...(await mock.account()),
      openOrders: [],
      positions: [
        {
          expiry: "20280121",
          premium: 2000,
          quantity: held,
          right: "C",
          secType: "OPT",
          strike: 100,
          symbol: "MOCKS",
        },
        {
          expiry: "20280121",
          premium: 0,
          quantity: -held,
          right: "C",
          secType: "OPT",
          strike: 120,
          symbol: "MOCKS",
        },
      ],
    });
    setVertexOrdersDependenciesForTesting({
      mock: { ...mock, account },
      now: () => clock,
    });
    const order = {
      legs: [
        {
          expiry: "20280121",
          ratio: 1,
          right: "C" as const,
          side: "SELL" as const,
          strike: 100,
        },
        {
          expiry: "20280121",
          ratio: 1,
          right: "C" as const,
          side: "BUY" as const,
          strike: 120,
        },
      ],
      limitPrice: 1.25,
      quantity: 2,
      symbol: "MOCKS",
    };
    const client = clientFor({
      intents: {
        ...intentStore().store,
        recordIntent: () => Promise.reject(new Error("db down")),
      },
    });
    const first = await client.vertexOrders.comboPreview(order);
    await expectCode(
      client.vertexOrders.comboSubmit({
        confirm: true,
        confirmToken: first.confirmToken ?? "",
        order,
      }),
      "AUDIT_UNAVAILABLE",
      503
    );
    const second = await client.vertexOrders.comboPreview(order);
    held = 1;
    await expectCode(
      client.vertexOrders.comboSubmit({
        confirm: true,
        confirmToken: second.confirmToken ?? "",
        order,
      }),
      "ORDER_REJECTED",
      422
    );
    // Simulated default mock: the combo is accepted only with a matching spread.
    const fresh = createMockOrderGateway(() => at);
    expect((await fresh.placeCombo(order, "vertex-c")).state).toBe("submitted");
    expect((await fresh.placeCombo(order, "vertex-c")).state).toBe("aborted");
  });

  it("live: no bridge token fails closed; an unconfirmed single order stays unknown", async () => {
    clock = new Date(at);
    const on = { ...OFF, enabled: true, submission: "enabled" };
    const { bridgeToken: _unused, ...noToken } = on;
    await expectCode(
      clientFor({ config: noToken }).vertexOrders.status({}),
      "NOT_CONFIGURED",
      503
    );
    bridgeFetch.mockImplementation(async (input: string) =>
      Response.json(
        input.endsWith("/account")
          ? {
              caps: { leapsMinDays: 365, leapsPct: 6, shortPct: 2 },
              gates: { killSwitch: false, optionsOnly: true },
              netLiquidation: 200_000,
              openOrders: [],
              positions: [],
            }
          : { message: "pending", permId: null, state: "unconfirmed" }
      )
    );
    // Live with no intent store wired: refused as before, and named as a deployment state.
    await expect(
      clientFor({ config: on }).vertexOrders.preview(order({ quantity: 1 }))
    ).rejects.toMatchObject({
      code: "AUDIT_UNAVAILABLE",
      message:
        "Order intent store is not configured on this deployment: live orders are blocked, nothing was sent · wire the order intent store (database) for this deployment",
      status: 503,
    });
    const { store, rows } = intentStore();
    const client = clientFor({ config: on, intents: store });
    const preview = await client.vertexOrders.preview(order({ quantity: 1 }));
    await client.vertexOrders.submit({
      confirm: true,
      confirmToken: preview.confirmToken ?? "",
      order: order({ quantity: 1 }),
    });
    expect(rows.at(-1)).toBe("vertex.order.result unknown");
  });

  it.each([
    ["submitted", "placed"],
    ["unconfirmed", "unknown"],
    ["unknown", "unknown"],
    ["aborted", "not-taken"],
    ["engine_refused", "refused"],
  ] as const)(
    "live: a single-order bridge answer %s is stored as %s, like a combo",
    async (state, outcome) => {
      clock = new Date(at);
      const on = { ...OFF, enabled: true, submission: "enabled" };
      bridgeFetch.mockImplementation(async (input: string) =>
        Response.json(
          input.endsWith("/account")
            ? {
                caps: { leapsMinDays: 365, leapsPct: 6, shortPct: 2 },
                gates: { killSwitch: false, optionsOnly: true },
                netLiquidation: 200_000,
                openOrders: [],
                positions: [],
              }
            : { message: "bridge", permId: null, state }
        )
      );
      const { store, rows } = intentStore();
      const client = clientFor({ config: on, intents: store });
      const preview = await client.vertexOrders.preview(order({ quantity: 1 }));
      await client.vertexOrders.submit({
        confirm: true,
        confirmToken: preview.confirmToken ?? "",
        order: order({ quantity: 1 }),
      });
      expect(rows.at(-1)).toBe(`vertex.order.result ${outcome}`);
    }
  );

  it("live combo goes to the bridge /combos route", async () => {
    clock = new Date(at);
    bridgeFetch.mockImplementation(async (input: string) =>
      Response.json(
        input.endsWith("/account")
          ? {
              caps: { leapsMinDays: 365, leapsPct: 2, shortPct: 2 },
              gates: { killSwitch: false, optionsOnly: true },
              netLiquidation: 200_000,
              openOrders: [],
              positions: [
                {
                  expiry: "20280121",
                  premium: 0,
                  quantity: -1,
                  right: "P",
                  secType: "OPT",
                  strike: 100,
                  symbol: "MOCKS",
                },
                {
                  expiry: "20280121",
                  premium: 500,
                  quantity: 1,
                  right: "P",
                  secType: "OPT",
                  strike: 90,
                  symbol: "MOCKS",
                },
              ],
            }
          : { message: "bridge", permId: 44, state: "submitted" }
      )
    );
    const on = { ...OFF, enabled: true, submission: "enabled" };
    const client = clientFor({ config: on, intents: intentStore().store });
    const order = {
      legs: [
        {
          expiry: "20280121",
          ratio: 1,
          right: "P" as const,
          side: "BUY" as const,
          strike: 100,
        },
        {
          expiry: "20280121",
          ratio: 1,
          right: "P" as const,
          side: "SELL" as const,
          strike: 90,
        },
      ],
      limitPrice: 0.8,
      quantity: 1,
      symbol: "MOCKS",
    };
    const preview = await client.vertexOrders.comboPreview(order);
    expect(preview.gates.mode).toBe("live");
    expect(
      await client.vertexOrders.comboSubmit({
        confirm: true,
        confirmToken: preview.confirmToken ?? "",
        order,
      })
    ).toMatchObject({ mode: "live", permId: 44 });
    expect(bridgeFetch.mock.calls.map(([url]) => url)).toContain(
      "http://127.0.0.1:3470/combos"
    );
  });

  it("uses a disabled default config and the default mock when nothing is injected", async () => {
    setVertexOrdersDependenciesForTesting(undefined);
    const fetch = async (request: Request) =>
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
          repositories: {} as unknown as Repositories,
          requireRole: async () => session("operator"),
          requireSession: async () => session("operator"),
        })
      );
    const client = createApiClient({
      baseUrl: "https://darkfactory.localhost",
      fetch,
    });
    expect((await client.vertexOrders.status({})).gates.ordersEnabled).toBe(
      false
    );
    await expectCode(
      client.vertexOrders.preview(order()),
      "NOT_CONFIGURED",
      503
    );
  });

  it("rate-limits mutating calls per user", async () => {
    const client = clientFor();
    for (let index = 0; index < 20; index++)
      await client.vertexOrders.preview(order({ secType: "STK" }));
    await expectCode(client.vertexOrders.preview(order()), "RATE_LIMITED", 429);
    for (let index = 0; index < 5; index++)
      await expectCode(
        client.vertexOrders.cancelSubmit({
          confirm: true,
          confirmToken: "x".repeat(20),
          permId: 1,
        }),
        "CONFIRM_INVALID",
        409
      );
    await expectCode(
      client.vertexOrders.cancelSubmit({
        confirm: true,
        confirmToken: "x".repeat(20),
        permId: 1,
      }),
      "RATE_LIMITED",
      429
    );
  });

  it("cancels one option order at a time after a confirm, never share stops", async () => {
    const events: SemanticEvent[] = [];
    const span = {
      correlation: { spanId: "b".repeat(16), traceId: "a".repeat(32) },
    } as unknown as SpanHandle;
    const client = clientFor({ events, span });
    const { openOrders } = await client.vertexOrders.status({});
    const [option, stop] = openOrders;
    await expectCode(
      client.vertexOrders.cancelPreview({ permId: stop?.permId ?? 0 }),
      "NOT_FOUND",
      404
    );
    await expectCode(
      client.vertexOrders.cancelPreview({ permId: 123 }),
      "NOT_FOUND",
      404
    );
    const preview = await client.vertexOrders.cancelPreview({
      permId: option?.permId ?? 0,
    });
    expect(preview.order.symbol).toBe("MOCKB");
    await expectCode(
      client.vertexOrders.cancelSubmit({
        confirm: true,
        confirmToken: preview.confirmToken,
        permId: (option?.permId ?? 0) + 1,
      }),
      "CONFIRM_INVALID",
      409
    );
    const done = await client.vertexOrders.cancelSubmit({
      confirm: true,
      confirmToken: preview.confirmToken,
      permId: option?.permId ?? 0,
    });
    expect(done).toMatchObject({
      mode: "simulated",
      orderRef: "mock-seed",
      state: "cancelled",
    });
    expect((await client.vertexOrders.status({})).openOrders).toHaveLength(2);
    expect(events.at(-1)?.correlation).toMatchObject({
      traceId: "a".repeat(32),
    });
  });

  it("maps gateway failures to typed errors and rethrows unknown ones", async () => {
    const failing = (error: Error): OrderGatewayPort => ({
      ...mock,
      account: async () => {
        throw error;
      },
    });
    setVertexOrdersDependenciesForTesting({
      mock: failing(new OrderGatewayError("UPSTREAM_ERROR", "down")),
      now: () => at,
    });
    await expectCode(
      clientFor().vertexOrders.status({}),
      "UPSTREAM_ERROR",
      502
    );
    setVertexOrdersDependenciesForTesting({
      mock: failing(new Error("bug")),
      now: () => at,
    });
    await expectCode(
      clientFor().vertexOrders.status({}),
      "INTERNAL_SERVER_ERROR",
      500
    );
  });

  it("audits submit and cancel failures from the gateway and refuses a reused orderRef", async () => {
    const events: SemanticEvent[] = [];
    const broken: OrderGatewayPort = {
      ...mock,
      cancel: () => Promise.reject(new Error("bug")),
      place: () =>
        Promise.reject(new OrderGatewayError("UPSTREAM_ERROR", "bridge down")),
    };
    setVertexOrdersDependenciesForTesting({ mock: broken, now: () => at });
    const client = clientFor({ events });
    const preview = await client.vertexOrders.preview(order());
    await expectCode(
      client.vertexOrders.submit({
        confirm: true,
        confirmToken: preview.confirmToken ?? "",
        order: order(),
      }),
      "UPSTREAM_ERROR",
      502
    );
    const [option] = (await client.vertexOrders.status({})).openOrders;
    const cancel = await client.vertexOrders.cancelPreview({
      permId: option?.permId ?? 0,
    });
    await expectCode(
      client.vertexOrders.cancelSubmit({
        confirm: true,
        confirmToken: cancel.confirmToken,
        permId: option?.permId ?? 0,
      }),
      "INTERNAL_SERVER_ERROR",
      500
    );
    const failures = events
      .filter((e) => e.outcome === "failure")
      .map((e) => [e.name, e.attributes?.["result"]]);
    expect(failures).toEqual([
      ["vertex.orders.submit", "outcome unknown: bridge down"],
      ["vertex.orders.cancel", "gateway error"],
    ]);
    const fresh = createMockOrderGateway(() => at);
    expect((await fresh.place(order(), "vertex-same")).state).toBe("submitted");
    await fresh.cancel((await fresh.account()).openOrders.at(-1)?.permId ?? 0);
    expect(await fresh.place(order(), "vertex-same")).toMatchObject({
      permId: null,
      state: "aborted",
    });
  });

  it("keeps a timed-out order as unknown and reconciles it before a new preview", async () => {
    clock = new Date(at);
    const now = () => clock;
    const late: OrderGatewayPort = {
      ...mock,
      // The bridge timed out, but the order reached IBKR.
      place: async (o, ref) => {
        await mock.place(o, ref);
        throw new OrderGatewayError(
          "UPSTREAM_ERROR",
          "Order bridge did not answer"
        );
      },
    };
    const lost: OrderGatewayPort = {
      ...mock,
      place: () =>
        Promise.reject(
          new OrderGatewayError("UPSTREAM_ERROR", "Order bridge did not answer")
        ),
    };
    const { store, rows } = intentStore();
    const events: SemanticEvent[] = [];
    const client = clientFor({ events, intents: store });
    const submit = async (input = order()) => {
      const preview = await client.vertexOrders.preview(input);
      return await client.vertexOrders.submit({
        confirm: true,
        confirmToken: preview.confirmToken ?? "",
        order: input,
      });
    };

    setVertexOrdersDependenciesForTesting({ mock: late, now });
    const error = await submit().catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "UPSTREAM_ERROR", status: 502 });
    expect((error as Error).message).toMatch(
      /^Order vertex-[0-9a-f]+ sent 15:00 UTC, outcome not confirmed by IBKR \(Order bridge did not answer\) · it may still reach IBKR · the next preview checks open orders and positions first$/u
    );
    expect(rows.at(-1)).toBe("vertex.order.result unknown");
    // The order shows in open orders: reconciled, and the next preview is accepted.
    const next = await client.vertexOrders.preview(order({ strike: 120 }));
    expect(next.review.accepted).toBe(true);
    expect(rows.at(-1)).toBe("vertex.order.reconciled open");
    expect(events.some((e) => e.name === "vertex.orders.reconcile")).toBe(true);

    // The order never arrived: every preview is refused until the settle time passes.
    setVertexOrdersDependenciesForTesting({ mock: lost, now });
    await expectCode(submit(order({ strike: 110 })), "UPSTREAM_ERROR", 502);
    const blocked = await client.vertexOrders.preview(order({ strike: 130 }));
    expect(blocked.review.accepted).toBe(false);
    expect(blocked.confirmToken).toBeNull();
    expect(blocked.review.reasons.at(-1)).toMatch(
      /^Earlier order vertex-[0-9a-f]+ \(.+\) sent 15:00 UTC, outcome not confirmed by IBKR · it may still reach IBKR · no new order until it shows in open orders, or until positions decide it at 15:10 UTC · retry the preview then$/u
    );
    clock = new Date(at.getTime() + 10 * 60_000);
    const settled = await client.vertexOrders.preview(order({ strike: 130 }));
    expect(settled.review.accepted).toBe(true);
    return expect(rows.at(-1)).toBe("vertex.order.reconciled not-found");
  });

  it("reconciles an unknown order by a position change", async () => {
    clock = new Date(at);
    const { store, intents, rows } = intentStore();
    const [held] = (await mock.account()).positions;
    intents.push({
      contract: "MOCKA call",
      createdAt: new Date(at.getTime() - 10 * 60_000),
      expiry: held?.expiry ?? "",
      heldBefore: 0,
      orderRef: "leaps-vertex-x",
      right: "C",
      strike: held?.strike ?? 0,
      symbol: held?.symbol ?? "",
    });
    const preview = await clientFor({ intents: store }).vertexOrders.preview(
      order()
    );
    expect(preview.review.accepted).toBe(true);
    return expect(rows).toEqual(["vertex.order.reconciled position-changed"]);
  });

  it("rethrows an unexpected place error and survives a failed result row", async () => {
    clock = new Date(at);
    const { store, intents } = intentStore();
    setVertexOrdersDependenciesForTesting({
      mock: { ...mock, place: () => Promise.reject(new Error("bug")) },
      now: () => clock,
    });
    const client = clientFor({
      intents: {
        ...store,
        recordOutcome: () => Promise.reject(new Error("db down")),
      },
    });
    const preview = await client.vertexOrders.preview(order());
    await expectCode(
      client.vertexOrders.submit({
        confirm: true,
        confirmToken: preview.confirmToken ?? "",
        order: order(),
      }),
      "INTERNAL_SERVER_ERROR",
      500
    );
    expect(intents).toHaveLength(1);
    // The account read fails at submit: audited with the gateway message, nothing placed.
    let reads = 0;
    const events: SemanticEvent[] = [];
    setVertexOrdersDependenciesForTesting({
      mock: {
        ...mock,
        account: () => {
          reads += 1;
          return reads > 1
            ? Promise.reject(new OrderGatewayError("UPSTREAM_ERROR", "down"))
            : mock.account();
        },
      },
      now: () => clock,
    });
    const second = clientFor({ events, intents: intentStore().store });
    const again = await second.vertexOrders.preview(order({ strike: 140 }));
    await expectCode(
      second.vertexOrders.submit({
        confirm: true,
        confirmToken: again.confirmToken ?? "",
        order: order({ strike: 140 }),
      }),
      "UPSTREAM_ERROR",
      502
    );
    return expect(events.at(-1)?.attributes?.["result"]).toBe("down");
  });

  it("fails closed when the intent store fails", async () => {
    clock = new Date(at);
    const place = vi.spyOn(mock, "place");
    const { store, intents } = intentStore();
    const client = clientFor({
      intents: {
        ...store,
        recordIntent: () => Promise.reject(new Error("db down")),
      },
    });
    const preview = await client.vertexOrders.preview(order());
    await expect(
      client.vertexOrders.submit({
        confirm: true,
        confirmToken: preview.confirmToken ?? "",
        order: order(),
      })
    ).rejects.toMatchObject({
      code: "AUDIT_UNAVAILABLE",
      message:
        "Order intent could not be recorded at 15:00 UTC (store write failed): nothing was sent · retry",
      status: 503,
    });
    expect(place).not.toHaveBeenCalled();
    const unreadable = await clientFor({
      intents: { ...store, unresolved: () => Promise.reject(new Error("x")) },
    }).vertexOrders.preview(order());
    expect(unreadable.review.accepted).toBe(false);
    expect(unreadable.confirmToken).toBeNull();
    expect(unreadable.review.reasons.at(-1)).toBe(
      "Order intent store read failed at 15:00 UTC: earlier orders cannot be checked, so no new order · retry the preview"
    );
    intents.push({
      contract: "OTHER",
      createdAt: new Date(at.getTime() - 60 * 60_000),
      expiry: "20280121",
      heldBefore: 0,
      orderRef: "leaps-vertex-y",
      right: "C",
      strike: 5,
      symbol: "OTHER",
    });
    const stuck = await clientFor({
      intents: {
        ...store,
        recordOutcome: () => Promise.reject(new Error("db down")),
      },
    }).vertexOrders.preview(order());
    expect(stuck.review.accepted).toBe(false);
    return expect(stuck.review.reasons.at(-1)).toBe(
      "Earlier order leaps-vertex-y (OTHER) checked at 15:00 UTC: not found at IBKR (not in open orders, position unchanged), but that result could not be recorded (store write failed) · no new order · retry the preview"
    );
  });

  it.each([
    ["open", "in IBKR open orders"],
    ["position-changed", "its position changed (filled)"],
    ["not-found", "not found at IBKR (not in open orders, position unchanged)"],
  ] as const)(
    "a reconcile result %s that cannot be recorded refuses the preview and names what was found",
    async (found, words) => {
      const base = await mock.account();
      const [held] = base.positions;
      setVertexOrdersDependenciesForTesting({
        mock: {
          ...mock,
          account: async () => ({
            ...base,
            openOrders: base.openOrders.map((o, i) =>
              i === 0 && found === "open" ? { ...o, orderRef: "vertex-r" } : o
            ),
          }),
        },
        now: () => at,
      });
      const { store, intents } = intentStore();
      // position-changed: the held contract, held 0 before; otherwise a contract never held.
      intents.push(
        found === "position-changed"
          ? {
              contract: "HELD",
              createdAt: new Date(at.getTime() - 60 * 60_000),
              expiry: held?.expiry ?? "",
              heldBefore: 0,
              orderRef: "vertex-r",
              right: held?.right ?? "",
              strike: held?.strike ?? 0,
              symbol: held?.symbol ?? "",
            }
          : {
              contract: "HELD",
              createdAt: new Date(at.getTime() - 60 * 60_000),
              expiry: "20280121",
              heldBefore: 0,
              orderRef: "vertex-r",
              right: "C",
              strike: 5,
              symbol: "OTHER",
            }
      );
      const review = (
        await clientFor({
          intents: {
            ...store,
            recordOutcome: () => Promise.reject(new Error("db down")),
          },
        }).vertexOrders.preview(order())
      ).review;
      expect(review.accepted).toBe(false);
      expect(review.reasons).toContain(
        `Earlier order vertex-r (HELD) checked at 15:00 UTC: ${words}, but that result could not be recorded (store write failed) · no new order · retry the preview`
      );
    }
  );

  it("audits a cancel for an order that is gone", async () => {
    const events: SemanticEvent[] = [];
    const client = clientFor({ events });
    const [option] = (await client.vertexOrders.status({})).openOrders;
    const cancel = await client.vertexOrders.cancelPreview({
      permId: option?.permId ?? 0,
    });
    await mock.cancel(option?.permId ?? 0);
    await expectCode(
      client.vertexOrders.cancelSubmit({
        confirm: true,
        confirmToken: cancel.confirmToken,
        permId: option?.permId ?? 0,
      }),
      "NOT_FOUND",
      404
    );
    expect(events.at(-1)).toMatchObject({
      name: "vertex.orders.cancel",
      outcome: "failure",
    });
  });

  it("is owner-only: an operator without the admin role is refused", async () => {
    await expectCode(
      clientFor({ user: "member-op" }).vertexOrders.status({}),
      "FORBIDDEN",
      403
    );
  });

  it("refuses submit and cancel when the audit record cannot be written", async () => {
    const place = vi.spyOn(mock, "place");
    const cancelSpy = vi.spyOn(mock, "cancel");
    for (const options of [
      { events: null },
      { emitFails: true },
      { sinkFailed: true },
    ]) {
      setVertexOrdersDependenciesForTesting({ mock, now: () => at });
      const client = clientFor(options);
      const preview = await client.vertexOrders.preview(order());
      await expectCode(
        client.vertexOrders.submit({
          confirm: true,
          confirmToken: preview.confirmToken ?? "",
          order: order(),
        }),
        "AUDIT_UNAVAILABLE",
        503
      );
      const [option] = (await client.vertexOrders.status({})).openOrders;
      const cancel = await client.vertexOrders.cancelPreview({
        permId: option?.permId ?? 0,
      });
      await expectCode(
        client.vertexOrders.cancelSubmit({
          confirm: true,
          confirmToken: cancel.confirmToken,
          permId: option?.permId ?? 0,
        }),
        "AUDIT_UNAVAILABLE",
        503
      );
    }
    expect(place).not.toHaveBeenCalled();
    expect(cancelSpy).not.toHaveBeenCalled();
  });
});

describe("final JEV order gate on the simulated gateway (merge plan P6)", () => {
  const vertical = (
    over: Partial<VertexComboInput> = {}
  ): VertexComboInput => ({
    legs: [
      { expiry: "20280121", ratio: 1, right: "C", side: "BUY", strike: 100 },
      { expiry: "20280121", ratio: 1, right: "C", side: "SELL", strike: 110 },
    ],
    limitPrice: 4,
    quantity: 2,
    symbol: "MOCKV",
    ...over,
  });

  it("shows the gate verdict and denies an order without a fresh JEV verdict", async () => {
    setOrdersDependencies({ mock, now: () => at });
    const preview = await clientFor().vertexOrders.preview(order());
    expect(preview.review.accepted).toBe(false);
    expect(preview.review.finalGate).toMatchObject({
      decision: "deny",
      jevState: "none",
      structure: "long-option",
    });
    expect(preview.review.reasons.join(" ")).toMatch(/Final gate: JEV/);
    expect(preview.confirmToken).toBeNull();
  });

  it("denies a long option that opposes the JEV stance", async () => {
    setOrdersDependencies({
      jevVerdict: (symbol) => {
        const base = neutralJev(symbol);
        return base.verdict === null
          ? base
          : { ...base, verdict: { ...base.verdict, stance: "BEARISH" } };
      },
      mock,
      now: () => at,
    });
    const preview = await clientFor().vertexOrders.preview(order());
    expect(preview.review.finalGate?.reasons.join(" ")).toMatch(/opposes/);
    expect(preview.review.accepted).toBe(false);
  });

  it("opens a debit vertical as one combo and places it on the mock", async () => {
    const client = clientFor();
    const preview = await client.vertexOrders.comboPreview(vertical());
    expect(preview.review.accepted).toBe(true);
    expect(preview.review.finalGate).toMatchObject({
      decision: "allow",
      maxLoss: 800,
      structure: "debit-vertical",
    });
    const result = await client.vertexOrders.comboSubmit({
      confirm: true,
      confirmToken: preview.confirmToken ?? "",
      order: vertical(),
    });
    expect(result).toMatchObject({ mode: "simulated", state: "submitted" });
    expect(bridgeFetch).not.toHaveBeenCalled();
  });

  it("denies a vertical whose max loss is above 2% of account value, and a naked ratio leg", async () => {
    const client = clientFor();
    const big = await client.vertexOrders.comboPreview(
      vertical({ quantity: 20 })
    );
    expect(big.review.accepted).toBe(false);
    expect(big.review.reasons.join(" ")).toMatch(/2% of account value/);
    const ratio = await client.vertexOrders.comboPreview(
      vertical({
        legs: [
          {
            expiry: "20280121",
            ratio: 1,
            right: "C",
            side: "BUY",
            strike: 100,
          },
          {
            expiry: "20280121",
            ratio: 2,
            right: "C",
            side: "SELL",
            strike: 110,
          },
        ],
      })
    );
    expect(ratio.review.finalGate?.structure).toBe("rejected");
    expect(ratio.review.accepted).toBe(false);
  });

  it("refuses opening combos that break the account gates", async () => {
    const gated = {
      ...mock,
      account: async () => ({
        ...(await mock.account()),
        gates: { killSwitch: true, optionsOnly: false },
        openOrders: [
          {
            expiry: "20280121",
            limitPrice: 1,
            orderRef: "x",
            orderType: "LMT",
            permId: 5,
            quantity: 1,
            right: "C",
            secType: "OPT",
            side: "BUY",
            status: "Submitted",
            strike: 100,
            symbol: "MOCKV",
          },
          {
            expiry: null,
            limitPrice: 1,
            orderRef: "y",
            orderType: "LMT",
            permId: 6,
            quantity: 1,
            right: null,
            secType: "BAG",
            side: "BUY",
            status: "Submitted",
            strike: null,
            symbol: "MOCKV",
          },
        ],
      }),
    };
    setVertexOrdersDependenciesForTesting({ mock: gated, now: () => at });
    const preview = await clientFor().vertexOrders.comboPreview(
      vertical({
        legs: [
          {
            expiry: "20221021",
            ratio: 1,
            right: "C",
            side: "BUY",
            strike: 100,
          },
          {
            expiry: "20221021",
            ratio: 1,
            right: "C",
            side: "SELL",
            strike: 110,
          },
        ],
      })
    );
    const text = preview.review.reasons.join(" ");
    expect(text).toMatch(/Kill switch/);
    expect(text).toMatch(/OPTIONS_ONLY/);
    expect(text).toMatch(/combo order on MOCKV/);
    expect(text).toMatch(/expiry must be after today/);
    const resting = await clientFor().vertexOrders.comboPreview(vertical());
    expect(resting.review.reasons.join(" ")).toMatch(/open order rests/);
  });

  it("live mode runs the final gate, accepts an opening vertical and keeps the env gates", async () => {
    const on = { ...OFF, enabled: true, submission: "enabled" };
    const { store } = intentStore();
    const client = clientFor({ config: on, intents: store });
    const preview = await client.vertexOrders.preview(order({ right: "P" }));
    expect(preview.gates.mode).toBe("live");
    expect(preview.review.finalGate).toMatchObject({
      decision: "allow",
      structure: "long-option",
    });
    // The live order tail accepts defined-risk opening verticals (market-watch-bot PR #36).
    const combo = await client.vertexOrders.comboPreview(vertical());
    expect(combo.review.reasons.join(" ")).not.toMatch(/close-only/);
    expect(combo.review.finalGate).toMatchObject({
      decision: "allow",
      structure: "debit-vertical",
    });
    expect(combo.review.accepted).toBe(true);
    expect(combo.confirmToken).not.toBeNull();
    // VERTEX_ORDER_SUBMISSION disabled: the mock is used, never the bridge.
    bridgeFetch.mockClear();
    const off = clientFor({ config: { ...on, submission: "disabled" } });
    expect((await off.vertexOrders.comboPreview(vertical())).gates.mode).toBe(
      "simulated"
    );
    expect(bridgeFetch).not.toHaveBeenCalled();
  });

  it("on live, denies a new position without a JEV verdict or with the kill switch on, but lets a close through", async () => {
    const on = { ...OFF, enabled: true, submission: "enabled" };
    const { store } = intentStore();
    setOrdersDependencies({ bridgeFetch, mock, now: () => at });
    const client = clientFor({ config: on, intents: store });
    const nojev = await client.vertexOrders.preview(order());
    expect(nojev.review.finalGate).toMatchObject({
      decision: "deny",
      jevState: "none",
    });
    expect(nojev.confirmToken).toBeNull();
    bridgeFetch.mockImplementation(async (url: string) =>
      Response.json(
        url.endsWith("/account")
          ? {
              caps: { leapsMinDays: 365, leapsPct: 6, shortPct: 2 },
              gates: { killSwitch: true, optionsOnly: true },
              netLiquidation: 100_000,
              openOrders: [],
              positions: [
                {
                  expiry: "20280121",
                  premium: 2000,
                  quantity: 2,
                  right: "C",
                  secType: "OPT",
                  strike: 100,
                  symbol: "MOCKD",
                },
              ],
            }
          : { message: "bridge", permId: 42, state: "submitted" }
      )
    );
    const open = await client.vertexOrders.preview(order({ quantity: 1 }));
    expect(open.review.accepted).toBe(false);
    const close = await client.vertexOrders.preview(order({ side: "SELL" }));
    expect(close.review.finalGate).toMatchObject({
      decision: "allow",
      jevState: "none",
      structure: "risk-reducing",
    });
    expect(close.confirmToken).not.toBeNull();
  });

  it("audits a refused (aborted) placement as a failure", async () => {
    const events: SemanticEvent[] = [];
    setVertexOrdersDependenciesForTesting({
      mock: {
        ...mock,
        place: async () => ({
          message: "refused",
          permId: null,
          state: "aborted",
        }),
      },
      now: () => at,
    });
    const client = clientFor({ events });
    const preview = await client.vertexOrders.preview(order());
    const result = await client.vertexOrders.submit({
      confirm: true,
      confirmToken: preview.confirmToken ?? "",
      order: order(),
    });
    expect(result.state).toBe("aborted");
    const last = events.at(-1);
    expect(JSON.stringify(last)).toContain("failure");
    setVertexOrdersDependenciesForTesting({
      mock: {
        ...mock,
        placeCombo: async () => ({
          message: "refused",
          permId: null,
          state: "aborted",
        }),
      },
      now: () => at,
    });
    const combo = await client.vertexOrders.comboPreview(vertical());
    const comboResult = await client.vertexOrders.comboSubmit({
      confirm: true,
      confirmToken: combo.confirmToken ?? "",
      order: vertical(),
    });
    expect(comboResult.state).toBe("aborted");
    expect(JSON.stringify(events.at(-1))).toContain("failure");
  });

  it("lets a share close through as risk-reducing and logs the gate in the audit", async () => {
    const events: SemanticEvent[] = [];
    const client = clientFor({ events });
    const close = order({
      expiry: "",
      limitPrice: 90,
      quantity: 100,
      right: "",
      secType: "STK",
      side: "SELL",
      strike: 0,
      symbol: "MOCKA",
    });
    const preview = await client.vertexOrders.preview(close);
    expect(preview.review.accepted).toBe(true);
    expect(preview.review.finalGate).toMatchObject({
      decision: "allow",
      jevState: "fresh",
      structure: "risk-reducing",
    });
    expect(JSON.stringify(events)).toContain("allow risk-reducing jev=fresh");
  });

  it("counts premium already open in the name for an opening debit vertical", async () => {
    const heavy = {
      ...mock,
      account: async () => ({
        ...(await mock.account()),
        positions: [
          {
            expiry: "20280121",
            premium: 11_000,
            quantity: 1,
            right: "C",
            secType: "OPT",
            strike: 90,
            symbol: "MOCKV",
          },
          {
            expiry: "20261218",
            premium: 3000,
            quantity: 1,
            right: "C",
            secType: "OPT",
            strike: 90,
            symbol: "MOCKS",
          },
        ],
      }),
    };
    setVertexOrdersDependenciesForTesting({ mock: heavy, now: () => at });
    const client = clientFor();
    const leaps = await client.vertexOrders.comboPreview(
      vertical({ limitPrice: 8 })
    );
    expect(leaps.review.reasons.join(" ")).toMatch(/per-name maximum is 6%/);
    const short = await client.vertexOrders.comboPreview(
      vertical({
        legs: [
          {
            expiry: "20261218",
            ratio: 1,
            right: "C",
            side: "BUY",
            strike: 100,
          },
          {
            expiry: "20261218",
            ratio: 1,
            right: "C",
            side: "SELL",
            strike: 110,
          },
        ],
        limitPrice: 8,
        symbol: "MOCKS",
      })
    );
    expect(short.review.reasons.join(" ")).toMatch(
      /short-dated premium; the cap is 2%/
    );
    const credit = await client.vertexOrders.comboPreview(
      vertical({
        legs: [
          {
            expiry: "20280121",
            ratio: 1,
            right: "C",
            side: "SELL",
            strike: 100,
          },
          {
            expiry: "20280121",
            ratio: 1,
            right: "C",
            side: "BUY",
            strike: 110,
          },
        ],
        limitPrice: -3,
      })
    );
    expect(credit.review.reasons.join(" ")).not.toMatch(/Premium cap/);
    const badDate = await client.vertexOrders.comboPreview(
      vertical({
        legs: [
          {
            expiry: "20281399",
            ratio: 1,
            right: "C",
            side: "BUY",
            strike: 100,
          },
          {
            expiry: "20281399",
            ratio: 1,
            right: "C",
            side: "SELL",
            strike: 110,
          },
        ],
      })
    );
    expect(badDate.review.reasons.join(" ")).toMatch(
      /expiry must be after today/
    );
  });
});

describe("passkey step-up, Postgres nonces, and atomic rate limit", () => {
  const makeStepUpClient = (opts: {
    secondFactorEnforced?: boolean;
    factorAgeSeconds?: number | null;
    requireRoleSecondFactor?: boolean;
    consumeRateLimit?: (
      key: string,
      limit: { max: number; window: number }
    ) => Promise<{ allowed: boolean; remaining: number }>;
    nonces?: ReturnType<typeof createInMemoryOrderConfirmNonceRepository>;
    sessionId?: string;
  }) => {
    const now = new Date("2026-11-13T15:00:00.000Z");
    const baseSession: SafeAuthSession = {
      ...(opts.factorAgeSeconds === undefined
        ? {}
        : {
            factor:
              opts.factorAgeSeconds === null
                ? null
                : {
                    ageSeconds: opts.factorAgeSeconds,
                    verifiedAt: new Date(
                      now.getTime() - opts.factorAgeSeconds * 1000
                    ),
                  },
            factorRequired: true,
          }),
      principal: { role: "admin", status: "active", userId: "u-owner" },
      session: {
        createdAt: now,
        expiresAt: new Date(now.getTime() + 3_600_000),
        id: opts.sessionId ?? "sess-owner-1",
        ipAddress: null,
        updatedAt: now,
        userAgent: null,
        userId: "u-owner",
      },
      user: {
        createdAt: now,
        email: "operator@domain.test",
        emailVerified: true,
        id: "u-owner",
        image: null,
        name: "Owner",
        role: "admin",
        status: "active",
        updatedAt: now,
      },
    };
    const fetch = async (request: Request): Promise<Response> => {
      const context = createApiContext(request, {
        capabilities: {
          ai: false,
          analytics: false,
          emailDelivery: false,
          telemetryExport: false,
        },
        operatorEmails: ["operator@domain.test"],
        repositories: {
          orderIntents: intentStore().store,
          ...(opts.nonces === undefined
            ? {}
            : { orderConfirmNonces: opts.nonces }),
        } as unknown as Repositories,
        requestId: "req-step-up",
        requireRole: async () => {
          if (opts.requireRoleSecondFactor) {
            throw new AuthAuthorizationError(
              AUTHORIZATION_ERROR_CODES.SECOND_FACTOR_REQUIRED,
              403
            );
          }
          return baseSession;
        },
        requireSession: async () => baseSession,
        semanticEvents: {
          emit: async () => ({
            analytics: "skipped" as const,
            span: "skipped" as const,
            structuredEvent: "emitted" as const,
          }),
        },
        vertexOrders: {
          ...OFF,
          ...(opts.consumeRateLimit === undefined
            ? {}
            : { consumeRateLimit: opts.consumeRateLimit }),
          secondFactorEnforced: opts.secondFactorEnforced ?? false,
          submission: "enabled",
        },
      });
      return handleApiRequest(request, context);
    };
    return createApiClient({ baseUrl: "https://darkfactory.localhost", fetch });
  };

  it("maps AuthAuthorizationError SECOND_FACTOR_REQUIRED in requireOwner", async () => {
    const client = makeStepUpClient({ requireRoleSecondFactor: true });
    await expectCode(
      client.vertexOrders.status({}),
      "SECOND_FACTOR_REQUIRED",
      403
    );
  });

  it("uses consumeRateLimit when provided", async () => {
    const deny = makeStepUpClient({
      consumeRateLimit: async () => ({ allowed: false, remaining: 0 }),
    });
    await expectCode(deny.vertexOrders.preview(order()), "RATE_LIMITED", 429);
  });

  it("enforces fresh passkey step-up and Postgres confirm nonces across preview, comboPreview, cancelPreview, and submit", async () => {
    const nonces = createInMemoryOrderConfirmNonceRepository();

    // Stale factor fails with STEP_UP_REQUIRED on submit
    const staleClient = makeStepUpClient({
      factorAgeSeconds: 1000,
      nonces,
      secondFactorEnforced: true,
    });
    const p1 = await staleClient.vertexOrders.preview(order());
    expect(p1.confirmToken).toBeTruthy();
    if (!p1.confirmToken) throw new Error("expected token");
    await expectCode(
      staleClient.vertexOrders.submit({
        confirm: true,
        confirmToken: p1.confirmToken,
        order: order(),
      }),
      "STEP_UP_REQUIRED",
      403
    );

    // Fresh factor succeeds once, then replay is rejected by Postgres nonce repo
    const freshClient = makeStepUpClient({
      factorAgeSeconds: 5,
      nonces,
      secondFactorEnforced: true,
    });
    const p2 = await freshClient.vertexOrders.preview(order());
    if (!p2.confirmToken) throw new Error("expected token");
    const sub = await freshClient.vertexOrders.submit({
      confirm: true,
      confirmToken: p2.confirmToken,
      order: order(),
    });
    expect(sub.state).toBe("submitted");
    await expectCode(
      freshClient.vertexOrders.submit({
        confirm: true,
        confirmToken: p2.confirmToken,
        order: order(),
      }),
      "CONFIRM_INVALID",
      409
    );

    // comboPreview & cancelPreview also bind sessionId when secondFactorEnforced
    const cp = await freshClient.vertexOrders.comboPreview({
      legs: [
        { expiry: "20280121", ratio: 1, right: "C", side: "BUY", strike: 100 },
        { expiry: "20280121", ratio: 1, right: "C", side: "SELL", strike: 105 },
      ],
      limitPrice: 1.5,
      quantity: 1,
      symbol: "MOCKS",
    });
    expect(cp.confirmToken).toBeTruthy();
    const cancelP = await freshClient.vertexOrders.cancelPreview({
      permId: sub.permId ?? 0,
    });
    expect(cancelP.confirmToken).toBeTruthy();
  });
});

describe("net drift + gamma final order gate on vertexOrders", () => {
  const makeFlow = (
    options: Readonly<{
      callPerMinute?: number;
      putPerMinute?: number;
      price?: number;
      newestAgo?: number;
      gex?: FlowGexRecord | null;
    }> = {}
  ): FlowRepository => {
    const {
      callPerMinute = 300_000,
      putPerMinute = 0,
      price = 600.4,
      newestAgo = 1,
    } = options;
    const gex: FlowGexRecord | null =
      options.gex === undefined
        ? {
            at: new Date(at.getTime() - 5 * 60_000),
            basis: null,
            callWall: 610,
            flip: 590,
            ivRegime: "contango",
            kingNode: 605,
            maxPain: 605,
            netDex: 0,
            putWall: 600,
            regime: "positive",
            spot: price,
            symbol: "SPY",
            ticker: "SPY",
            totalGex: 1_000_000,
            zeroDteShare: 0.4,
          }
        : options.gex;
    const rows: FlowNetDriftRecord[] = Array.from({ length: 17 }, (_, i) => ({
      filterProfile: FLOW_FILTER_PROFILE,
      minute: new Date(at.getTime() - (newestAgo + 16 - i) * 60_000),
      netCallPremium: callPerMinute,
      netCallVolume: 50,
      netPutPremium: putPerMinute,
      netPutVolume: 10,
      part: "total",
      ticker: "SPY",
      underlyingPrice: price,
    }));
    const window: FlowWindowRows = {
      books: [],
      events: [],
      gex,
      minutes: [],
      prints: [],
    };
    return {
      readNetDrift: vi.fn(async () => rows),
      readWindow: vi.fn(async () => window),
    } as unknown as FlowRepository;
  };

  const spyCall = (): VertexOrderInput => ({
    expiry: "20261218",
    limitPrice: 2.5,
    orderType: "LMT",
    quantity: 1,
    right: "C",
    secType: "OPT",
    side: "BUY",
    strike: 600,
    symbol: "SPY",
  });

  const spyBullVertical = (): VertexComboInput => ({
    legs: [
      { expiry: "20261218", ratio: 1, right: "C", side: "BUY", strike: 600 },
      { expiry: "20261218", ratio: 1, right: "C", side: "SELL", strike: 610 },
    ],
    limitPrice: 3,
    quantity: 1,
    symbol: "SPY",
  });

  it("allows opening single and combo orders when flow storage holds fresh aligned hold-A net drift", async () => {
    setOrdersDependencies({
      jevVerdict: neutralJev,
      mock: createMockOrderGateway(),
      now: () => at,
    });
    const client = clientFor({ flow: makeFlow() });
    const single = await client.vertexOrders.preview(spyCall());
    expect(single.review.accepted).toBe(true);
    expect(single.review.finalGate).toMatchObject({
      decision: "allow",
      netDriftDirection: "bullish",
      netDriftRead: "hold-A",
    });
    const combo = await client.vertexOrders.comboPreview(spyBullVertical());
    expect(combo.review.accepted).toBe(true);
    expect(combo.review.finalGate).toMatchObject({
      decision: "allow",
      netDriftDirection: "bullish",
      netDriftRead: "hold-A",
    });
  });

  it("denies opening orders on break-risk, opposing drift, stale (>5 min), off-hours, or missing flow storage", async () => {
    setOrdersDependencies({
      jevVerdict: neutralJev,
      mock: createMockOrderGateway(),
      now: () => at,
    });
    const breakRisk = await clientFor({
      flow: makeFlow({ callPerMinute: 0, putPerMinute: 300_000 }),
    }).vertexOrders.comboPreview(spyBullVertical());
    expect(breakRisk.review.accepted).toBe(false);
    expect(breakRisk.review.finalGate).toMatchObject({
      decision: "deny",
      netDriftDirection: "bearish",
      netDriftRead: "break-risk",
    });
    expect(breakRisk.confirmToken).toBeNull();

    const stale = await clientFor({
      flow: makeFlow({ newestAgo: 7 }),
    }).vertexOrders.preview(spyCall());
    expect(stale.review.accepted).toBe(false);
    expect(stale.review.finalGate).toMatchObject({
      decision: "deny",
      netDriftRead: "no-data",
    });
    expect(stale.review.reasons.join(" ")).toMatch(/drift_stale/);

    const missingStore = await clientFor().vertexOrders.preview(spyCall());
    expect(missingStore.review.accepted).toBe(false);
    expect(missingStore.review.reasons.join(" ")).toMatch(
      /Flow storage is not configured/
    );

    const offHoursAt = new Date("2026-10-22T21:30:00.000Z");
    setOrdersDependencies({
      jevVerdict: neutralJev,
      mock: createMockOrderGateway(),
      now: () => offHoursAt,
    });
    const offHours = await clientFor({
      flow: makeFlow(),
    }).vertexOrders.preview(spyCall());
    expect(offHours.review.accepted).toBe(false);
    expect(offHours.review.reasons.join(" ")).toMatch(/off-hours/);
  });

  it("rejects submit and comboSubmit if net drift flips to break-risk after preview", async () => {
    let callPerMinute = 300_000;
    let putPerMinute = 0;
    const dynamicFlow = {
      readNetDrift: vi.fn(async () =>
        Array.from({ length: 17 }, (_, i) => ({
          filterProfile: FLOW_FILTER_PROFILE,
          minute: new Date(at.getTime() - (17 - i) * 60_000),
          netCallPremium: callPerMinute,
          netCallVolume: 50,
          netPutPremium: putPerMinute,
          netPutVolume: 10,
          part: "total" as const,
          ticker: "SPY" as const,
          underlyingPrice: 600.4,
        }))
      ),
      readWindow: vi.fn(async () => ({
        books: [],
        events: [],
        gex: {
          at: new Date(at.getTime() - 5 * 60_000),
          basis: null,
          callWall: 610,
          flip: 590,
          ivRegime: "contango" as const,
          kingNode: 605,
          maxPain: 605,
          netDex: 0,
          putWall: 600,
          regime: "positive" as const,
          spot: 600.4,
          symbol: "SPY" as const,
          ticker: "SPY" as const,
          totalGex: 1_000_000,
          zeroDteShare: 0.4,
        },
        minutes: [],
        prints: [],
      })),
    } as unknown as FlowRepository;

    setOrdersDependencies({
      jevVerdict: neutralJev,
      mock: createMockOrderGateway(),
      now: () => at,
    });
    const client = clientFor({ flow: dynamicFlow });
    const singlePreview = await client.vertexOrders.preview(spyCall());
    const comboPreview = await client.vertexOrders.comboPreview(
      spyBullVertical()
    );
    expect(singlePreview.confirmToken).not.toBeNull();
    expect(comboPreview.confirmToken).not.toBeNull();

    // Drift flips to bearish break-risk at the put wall before submit.
    callPerMinute = 0;
    putPerMinute = 300_000;
    await expectCode(
      client.vertexOrders.submit({
        confirm: true,
        confirmToken: singlePreview.confirmToken ?? "",
        order: spyCall(),
      }),
      "ORDER_REJECTED",
      422
    );
    await expectCode(
      client.vertexOrders.comboSubmit({
        confirm: true,
        confirmToken: comboPreview.confirmToken ?? "",
        order: spyBullVertical(),
      }),
      "ORDER_REJECTED",
      422
    );
  });

  it("allows risk-reducing closes even when flow storage is absent and skips flow DB reads", async () => {
    setOrdersDependencies({
      jevVerdict: neutralJev,
      mock: createMockOrderGateway(),
      now: () => at,
    });
    const close = await clientFor().vertexOrders.preview({
      expiry: "",
      limitPrice: 90,
      orderType: "LMT",
      quantity: 100,
      right: "",
      secType: "STK",
      side: "SELL",
      strike: 0,
      symbol: "MOCKA",
    });
    expect(close.review.accepted).toBe(true);
    expect(close.review.finalGate).toMatchObject({
      decision: "allow",
      netDriftDirection: null,
      netDriftRead: "skipped",
      structure: "risk-reducing",
    });
  });

  it("auto-refreshes a missing JEV verdict on opening order preview for non-index symbols without deadlocking", async () => {
    const barsFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            as_of: "2026-11-04T00:00:00Z",
            bars: [
              { c: 75, h: 76, l: 74, o: 74.5, t: 1_762_214_400, v: 1000 },
              { c: 76, h: 77, l: 75, o: 75.5, t: 1_762_300_800, v: 1200 },
            ],
            cache: {
              age_seconds: 1,
              hit: true,
              stale: false,
              ttl_seconds: 3600,
            },
            client_id: 77,
            contract: {
              conId: 1,
              currency: "USD",
              exchange: "SMART",
              lastTradeDateOrContractMonth: null,
              localSymbol: "USO",
              longName: null,
              matches: 1,
              multiplier: null,
              secType: "STK",
              timeZoneId: "US/Eastern",
            },
            count: 2,
            fetched_at: "2026-11-05T14:59:00Z",
            request: {
              barSize: "1 day",
              contractMonth: null,
              currency: "USD",
              duration: "1 Y",
              exchange: "SMART",
              secType: "STK",
              symbol: "USO",
              useRTH: true,
              whatToShow: "TRADES",
            },
            schema: "vertex-history-bars-v2",
            source: "ibkr-gateway",
            volume_unit: "shares",
          }),
          { headers: { "content-type": "application/json" }, status: 200 }
        )
    );
    const jevFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            answers: {
              decision: {
                choice: "BULLISH",
                probabilities: { BEARISH: 0.1, BULLISH: 0.8, NEUTRAL: 0.1 },
              },
            },
            model: "~typesafe/jev-latest",
          }),
          { headers: { "content-type": "application/json" }, status: 200 }
        )
    );
    setJevVerdictForTesting({
      bars: { fetch: barsFetch },
      jev: { fetch: jevFetch },
      now: () => at,
    });
    setOrdersDependencies({
      mock: createMockOrderGateway(),
      now: () => at,
    });
    const client = clientFor({
      jev: {
        apiKey: `fictional-jev-${"k".repeat(20)}`,
        model: "~typesafe/jev-latest",
      },
      marketHistory: {
        token: "h".repeat(43),
        url: "https://history.example/bars",
      },
    });
    const preview = await client.vertexOrders.preview({
      ...spyCall(),
      symbol: "USO",
    });
    expect(jevFetch).toHaveBeenCalledTimes(1);
    expect(preview.review.accepted).toBe(true);
    expect(preview.review.finalGate).toMatchObject({
      decision: "allow",
      jevStance: "BULLISH",
      jevState: "fresh",
      netDriftDirection: null,
      netDriftRead: "not-applicable",
    });
    setJevVerdictForTesting();
  });

  it("cancels an open BAG combo order through cancelPreview and cancelSubmit (TLA+ BagCancelNeverFailsNotFound)", async () => {
    const cancel = vi.fn(async () => ({
      message: "Cancelled",
      permId: 77,
      state: "cancelled" as const,
    }));
    const bagOrder = {
      expiry: null,
      limitPrice: 2.5,
      orderRef: "vertex-bag-77",
      orderType: "LMT" as const,
      permId: 77,
      quantity: 1,
      right: null,
      secType: "BAG" as const,
      side: "BUY" as const,
      status: "Submitted",
      strike: null,
      symbol: "SPY",
    };
    const mock: OrderGatewayPort = {
      ...createMockOrderGateway(() => at),
      account: async () => ({
        ...(await createMockOrderGateway(() => at).account()),
        openOrders: [bagOrder],
      }),
      cancel,
    };
    setVertexOrdersDependenciesForTesting({ mock, now: () => at });
    const client = clientFor();
    const preview = await client.vertexOrders.cancelPreview({ permId: 77 });
    expect(preview.order.cancellable).toBe(true);
    const done = await client.vertexOrders.cancelSubmit({
      confirm: true,
      confirmToken: preview.confirmToken,
      permId: 77,
    });
    expect(done).toMatchObject({
      mode: "simulated",
      orderRef: "vertex-bag-77",
      permId: 77,
      state: "cancelled",
    });
    expect(cancel).toHaveBeenCalledWith(77);
  });

  it("serializes concurrent submits across isolates with the DB placement lease (TLA+ RiskWithinCap)", async () => {
    const hold = deferred();
    const placed: string[] = [];
    const mock: OrderGatewayPort = {
      ...createMockOrderGateway(() => at),
      place: async (_order, orderRef) => {
        placed.push(orderRef);
        await hold.promise;
        return { message: "ok", permId: 11, state: "submitted" as const };
      },
    };
    setVertexOrdersDependenciesForTesting({ mock, now: () => at });

    // Shared cross-isolate lease store.
    const activeLeases = new Map<string, string>();
    let releaseShouldFail = false;
    const sharedBase = intentStore().store;
    const sharedStore: OrderIntentRepository = {
      ...sharedBase,
      acquirePlacementLease: async ({ leaseId, scope }) => {
        expect(leaseId.length).toBeLessThanOrEqual(128);
        if (activeLeases.has(scope)) return false;
        activeLeases.set(scope, leaseId);
        return true;
      },
      releasePlacementLease: async ({ leaseId, scope }) => {
        if (releaseShouldFail) throw new Error("release transient error");
        if (activeLeases.get(scope) === leaseId) activeLeases.delete(scope);
      },
    };
    const client = clientFor({ intents: sharedStore });
    const p1 = await client.vertexOrders.preview(order({ quantity: 1 }));
    const p2 = await client.vertexOrders.preview(order({ quantity: 1 }));

    const first = client.vertexOrders.submit({
      confirm: true,
      confirmToken: p1.confirmToken ?? "",
      order: order({ quantity: 1 }),
    });
    // Wait until Isolate 1 is inside gateway.place.
    await vi.waitFor(() => expect(placed).toHaveLength(1));

    // Simulate a second isolate where process-local placingUntil is 0.
    setVertexOrdersDependenciesForTesting({ mock, now: () => at });
    await expectCode(
      clientFor({ intents: sharedStore }).vertexOrders.submit({
        confirm: true,
        confirmToken: p2.confirmToken ?? "",
        order: order({ quantity: 1 }),
      }),
      "RATE_LIMITED",
      429
    );
    expect(placed).toHaveLength(1);

    // Release failure in finally must not mask the placed result.
    releaseShouldFail = true;
    hold.resolve();
    await expect(first).resolves.toMatchObject({ state: "submitted" });

    // Lease store error fails closed with AUDIT_UNAVAILABLE.
    const brokenStore: OrderIntentRepository = {
      ...sharedBase,
      acquirePlacementLease: async () => {
        throw new Error("db unavailable");
      },
    };
    const p3 = await clientFor({ intents: brokenStore }).vertexOrders.preview(
      order({ quantity: 1 })
    );
    await expectCode(
      clientFor({ intents: brokenStore }).vertexOrders.submit({
        confirm: true,
        confirmToken: p3.confirmToken ?? "",
        order: order({ quantity: 1 }),
      }),
      "AUDIT_UNAVAILABLE",
      503
    );
  });

  it("keeps goLiveSentRefs reserved when engine_refused outcome DB write fails (TLA+ NoDivergentPendingAfterRelease)", async () => {
    const draftId = "d-tla-1";
    const verticalOrder: VertexComboInput = {
      legs: [
        { expiry: "20280121", ratio: 1, right: "C", side: "BUY", strike: 100 },
        { expiry: "20280121", ratio: 1, right: "C", side: "SELL", strike: 105 },
      ],
      limitPrice: 1.25,
      quantity: 1,
      symbol: "MOCKS",
    };
    const baseMock = createMockOrderGateway(() => at);
    const mock: OrderGatewayPort = {
      ...baseMock,
      account: async () => {
        const account = await baseMock.account();
        return {
          ...account,
          gates: {
            ...account.gates,
            orderPolicy: "options_only_defined_risk_v3",
          },
          openOrders: [],
          positions: [],
        };
      },
      placeCombo: async () => ({
        message: "engine refused",
        permId: null,
        state: "engine_refused" as const,
      }),
    };
    setVertexOrdersDependenciesForTesting({
      goLiveNode: async () => ({
        arm: null,
        badge: "running-armed",
        checkedAt: "T",
      }),
      mock,
      now: () => at,
    });
    const base = intentStore();
    let hideDbIntent = false;
    const failingOutcomeStore: OrderIntentRepository = {
      ...base.store,
      hasIntent: async (orderRef) =>
        hideDbIntent ? false : await base.store.hasIntent(orderRef),
      recordOutcome: async () => {
        throw new Error("db write failed");
      },
    };
    const goLiveDrafts = {
      listDrafts: async () => [
        {
          approvedOrder: verticalOrder,
          expiry: "20280121",
          id: draftId,
          kind: "entry",
          longStrike: 100,
          planId: "pie",
          shortStrike: 105,
          state: "approved",
          structure: "callDebitVertical",
          symbol: "MOCKS",
          tradingDay: "2026-10-22",
        },
      ],
      planInForce: async () => ({
        id: "pie",
        limits: {
          maxPositions: 4,
          nameRiskCapPct: 2,
          openRiskCapPct: 4,
          positionRiskPct: 1,
        },
        sleeves: [{ symbols: ["MOCKS"] }],
        status: "approved",
      }),
    };
    const client = clientFor({
      goLiveDrafts: goLiveDrafts as never,
      intents: failingOutcomeStore,
    });
    const preview = await client.vertexOrders.comboPreview({
      ...verticalOrder,
      goLiveDraftId: draftId,
    });
    expect(preview.review.accepted).toBe(true);
    const first = await client.vertexOrders.comboSubmit({
      confirm: true,
      confirmToken: preview.confirmToken ?? "",
      goLiveDraftId: draftId,
      order: verticalOrder,
    });
    expect(first.state).toBe("engine_refused");

    // Even if DB visibility lags, goLiveSentRefs must stay reserved because
    // recordOutcome("refused") failed and left the DB intent pending.
    hideDbIntent = true;
    const secondPreview = await client.vertexOrders.comboPreview({
      ...verticalOrder,
      goLiveDraftId: draftId,
    });
    expect(secondPreview.review.accepted).toBe(false);
    expect(secondPreview.review.reasons.join(" ")).toContain(
      `GO-LIVE DRAFT_ALREADY_SENT: a send of draft order ${await goLiveOrderRef(draftId)} started on this server`
    );
  });
});
