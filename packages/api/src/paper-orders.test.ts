import { readFileSync } from "node:fs";
import type { SafeAuthSession } from "@darkfactory/auth/server";
import {
  DatabaseConflictError,
  type PaperAccountRecord,
  type PaperFillRecord,
  type PaperLedgerState,
  PaperOrderNotFoundError,
  type PaperOrderRecord,
  PaperOrderStateError,
  type PaperOrdersRepository,
  type PaperPositionRecord,
  type Repositories,
} from "@darkfactory/db/server";
import type { SemanticEvent } from "@darkfactory/observability/port";
import { ORPCError } from "@orpc/client";
import { createRouterClient } from "@orpc/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { JevVerdictOutput } from "./contracts/jev-verdict.ts";
import type {
  VertexComboInput,
  VertexOrderInput,
} from "./contracts/vertex-orders.ts";
import { createApiContext } from "./server/context.ts";
import { setPaperOrdersDependenciesForTesting } from "./server/paper-orders.ts";
import { appRouter } from "./server/router.ts";
import { issueConfirmToken } from "./server/vertex-orders-confirm.ts";

const NOW = new Date("2026-11-25T16:00:00.000Z");
const SECRET = "test-secret-with-at-least-32-characters-000000";

const makeSession = (
  userId: string,
  email: string,
  role: "admin" | "member" = "admin"
): SafeAuthSession => ({
  user: {
    id: userId,
    name: userId,
    email,
    emailVerified: true,
    image: null,
    createdAt: NOW,
    updatedAt: NOW,
    role,
    status: "active",
  },
  session: {
    id: `sess-${userId}`,
    userId,
    expiresAt: new Date(NOW.getTime() + 86_400_000),
    createdAt: NOW,
    updatedAt: NOW,
    ipAddress: null,
    userAgent: null,
  },
  principal: { userId, role, status: "active" },
});

const makeMemoryRepo = (
  initial?: Partial<PaperLedgerState>
): { repo: PaperOrdersRepository; state: PaperLedgerState } => {
  let seq = 0;
  let account: PaperAccountRecord = initial?.account ?? {
    userId: "owner-1",
    accountMode: "paper",
    startingCash: 100_000,
    cash: 100_000,
    reservedCollateral: 0,
    resetCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
  };
  let orders: PaperOrderRecord[] = [...(initial?.orders ?? [])];
  let positions: PaperPositionRecord[] = [...(initial?.positions ?? [])];
  let fills: PaperFillRecord[] = [...(initial?.fills ?? [])];

  const snapshot = (): PaperLedgerState => ({
    account,
    orders,
    positions,
    fills,
  });

  const repo: PaperOrdersRepository = {
    getState: async () => snapshot(),
    createOrder: async (input) => {
      if (orders.some((o) => o.orderRef === input.orderRef)) {
        throw new DatabaseConflictError("paper order");
      }
      const order: PaperOrderRecord = {
        id: `ord-${++seq}`,
        userId: input.userId,
        accountMode: "paper",
        orderRef: input.orderRef,
        kind: input.kind,
        symbol: input.symbol,
        structure: input.structure,
        side: input.side,
        quantity: input.quantity,
        limitPrice: input.limitPrice,
        legs: input.legs,
        status: input.fillImmediately ? "filled" : "working",
        fillPrice: input.fillImmediately ? input.limitPrice : null,
        maxLoss: input.maxLoss,
        collateralDelta: input.collateralDelta,
        createdAt: NOW,
        updatedAt: NOW,
      };
      orders = [order, ...orders];
      if (!input.fillImmediately) {
        return { order, fill: null };
      }
      const fill: PaperFillRecord = {
        id: `fill-${++seq}`,
        userId: input.userId,
        orderId: order.id,
        accountMode: "paper",
        symbol: input.symbol,
        label: input.label,
        kind: input.kind,
        quantity: input.quantity,
        fillPrice: input.limitPrice,
        netCashDelta: -input.limitPrice * input.quantity * 100,
        realizedPnl: input.structure === "risk-reducing" ? 50 : null,
        filledAt: NOW,
      };
      fills = [fill, ...fills];
      account = {
        ...account,
        cash: account.cash + fill.netCashDelta,
        reservedCollateral: Math.max(
          0,
          account.reservedCollateral + input.collateralDelta
        ),
      };
      return { order, fill };
    },
    fillOrder: async ({ orderId, fillPrice }) => {
      const target = orders.find((o) => o.id === orderId);
      if (target === undefined) {
        throw new PaperOrderNotFoundError("Paper order not found.");
      }
      if (target.status !== "working") {
        throw new PaperOrderStateError("Order is not working.");
      }
      const px = fillPrice ?? target.limitPrice;
      const updated: PaperOrderRecord = {
        ...target,
        status: "filled",
        fillPrice: px,
      };
      orders = orders.map((o) => (o.id === orderId ? updated : o));
      const fill: PaperFillRecord = {
        id: `fill-${++seq}`,
        userId: target.userId,
        orderId: target.id,
        accountMode: "paper",
        symbol: target.symbol,
        label: target.symbol,
        kind: target.kind,
        quantity: target.quantity,
        fillPrice: px,
        netCashDelta: -px * target.quantity * 100,
        realizedPnl: null,
        filledAt: NOW,
      };
      fills = [fill, ...fills];
      return { order: updated, fill };
    },
    cancelOrder: async (_userId, orderId) => {
      const target = orders.find((o) => o.id === orderId);
      if (target === undefined) {
        throw new PaperOrderNotFoundError("Paper order not found.");
      }
      if (target.status !== "working") {
        throw new PaperOrderStateError("Order is not working.");
      }
      const updated: PaperOrderRecord = { ...target, status: "cancelled" };
      orders = orders.map((o) => (o.id === orderId ? updated : o));
      return updated;
    },
    resetAccount: async (_userId, startingCash) => {
      orders = [];
      positions = [];
      fills = [];
      account = {
        ...account,
        startingCash,
        cash: startingCash,
        reservedCollateral: 0,
        resetCount: account.resetCount + 1,
      };
      return account;
    },
  };

  return { repo, state: snapshot() };
};

const makeClient = (
  options: Readonly<{
    repo?: PaperOrdersRepository | undefined;
    secret?: string | undefined;
    session?: SafeAuthSession;
    agentApiKeyPresented?: boolean;
    agentViewer?: boolean;
    auditResult?: "emitted" | "dropped" | "throw" | "omit";
    events?: SemanticEvent[];
  }> = {}
) => {
  const session =
    options.session ?? makeSession("owner-1", "owner@example.test");
  const events = options.events ?? [];
  const semanticEvents =
    options.auditResult === "omit"
      ? undefined
      : {
          emit: async (event: SemanticEvent) => {
            if (options.auditResult === "throw") throw new Error("sink down");
            events.push(event);
            return {
              analytics: "skipped",
              span: "skipped",
              structuredEvent:
                options.auditResult === "dropped" ? "failed" : "emitted",
            } as const;
          },
        };
  const repositories = {
    ...(options.repo === undefined ? {} : { paperOrders: options.repo }),
  } as unknown as Repositories;

  const request = new Request("https://paper.test/api/orpc/paper-orders", {
    headers: options.agentApiKeyPresented ? { "x-api-key": "test-key" } : {},
  });
  const context = createApiContext(request, {
    capabilities: {
      ai: false,
      analytics: false,
      emailDelivery: false,
      telemetryExport: false,
    },
    requireRole: async () => session,
    ...(options.agentApiKeyPresented
      ? {
          agentApiKeys: {
            authenticate: async () => ({
              access: "write" as const,
              email: "owner@example.test",
              emailVerified: true,
              apiKeyId: "k1",
              role: "admin" as const,
              status: "active" as const,
              userId: "owner-1",
            }),
            create: async () => {
              throw new Error("unused");
            },
            list: async () => [],
            revoke: async () => false,
          },
        }
      : {}),
    agentViewerEmails: options.agentViewer ? [session.user.email] : [],
    operatorEmails: options.agentViewer ? [] : [session.user.email],
    ...(options.secret === undefined
      ? {}
      : { paperOrdersConfirmSecret: options.secret }),
    repositories,
    requestId: "req-paper-1",
    requireSession: async () => session,
    ...(semanticEvents === undefined ? {} : { semanticEvents }),
  });

  return {
    client: createRouterClient(appRouter, { context }),
    events,
  };
};

const SINGLE_CALL: VertexOrderInput = {
  expiry: "20270115",
  limitPrice: 2.5,
  orderType: "LMT",
  quantity: 1,
  right: "C",
  secType: "OPT",
  side: "BUY",
  strike: 500,
  symbol: "SPY",
};

const CREDIT_SPREAD: VertexComboInput = {
  legs: [
    { expiry: "20270115", ratio: 1, right: "P", side: "SELL", strike: 500 },
    { expiry: "20270115", ratio: 1, right: "P", side: "BUY", strike: 490 },
  ],
  limitPrice: -2.0,
  quantity: 1,
  symbol: "SPY",
};

const DEBIT_SPREAD: VertexComboInput = {
  legs: [
    { expiry: "20270115", ratio: 1, right: "C", side: "BUY", strike: 500 },
    { expiry: "20270115", ratio: 1, right: "C", side: "SELL", strike: 510 },
  ],
  limitPrice: 3.0,
  quantity: 1,
  symbol: "SPY",
};

const cachedBullishJev = (symbol: string): JevVerdictOutput => ({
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
    choice: "BULLISH",
    dataAsOf: "2026-11-25",
    decidedAt: "2026-11-25T15:00:00.000Z",
    factors: [],
    model: "test",
    probabilities: { BEARISH: 0.1, BULLISH: 0.7, NEUTRAL: 0.2 },
    reason: "test",
    sentFields: [],
    stance: "BULLISH",
  },
});

describe("paperOrders isolation boundary", () => {
  it("contains zero imports or references to live IBKR bridge, nautilusArm, or live order env vars", () => {
    const source = readFileSync(
      new URL("./server/paper-orders.ts", import.meta.url),
      "utf8"
    );
    const forbidden = [
      "createBridgeOrderGateway",
      "vertex-orders-gateway",
      "nautilusArm",
      "nautilus-arm",
      "VERTEX_ORDER_BRIDGE_URL",
      "VERTEX_ORDER_BRIDGE_TOKEN",
      "VERTEX_ORDERS_ENABLED",
      "VERTEX_ORDER_SUBMISSION",
    ];
    for (const token of forbidden) {
      expect(source).not.toContain(token);
    }
  });
});

describe("paperOrders router", () => {
  beforeEach(() => {
    setPaperOrdersDependenciesForTesting({
      jevVerdict: () => null,
      now: () => NOW,
    });
  });

  afterEach(() => {
    setPaperOrdersDependenciesForTesting(undefined);
  });

  it("returns status for operators and read-only agent-viewer, and blocks viewer/API-key writes", async () => {
    const { repo } = makeMemoryRepo({
      positions: [
        {
          id: "pos-1",
          userId: "owner-1",
          accountMode: "paper",
          symbol: "SPY",
          expiry: "20270115",
          strike: 500,
          right: "C",
          quantity: 1,
          avgPrice: 2.5,
          updatedAt: NOW,
        },
        {
          id: "pos-short",
          userId: "owner-1",
          accountMode: "paper",
          symbol: "SPY",
          expiry: "20270115",
          strike: 510,
          right: "C",
          quantity: -1,
          avgPrice: 1.0,
          updatedAt: NOW,
        },
      ],
      orders: [
        {
          id: "ord-work-1",
          userId: "owner-1",
          accountMode: "paper",
          orderRef: "ref-work-1",
          kind: "single",
          symbol: "QQQ",
          structure: "long-option",
          side: "BUY",
          quantity: 1,
          limitPrice: 2.0,
          legs: [
            {
              expiry: "20270115",
              strike: 400,
              right: "C",
              side: "BUY",
              ratio: 1,
            },
          ],
          status: "working",
          fillPrice: null,
          maxLoss: 200,
          collateralDelta: 0,
          createdAt: NOW,
          updatedAt: NOW,
        },
        {
          id: "ord-work-2",
          userId: "owner-1",
          accountMode: "paper",
          orderRef: "ref-work-2",
          kind: "combo",
          symbol: "IWM",
          structure: "debit-vertical",
          side: "COMBO",
          quantity: 1,
          limitPrice: 1.5,
          legs: [
            {
              expiry: "20270115",
              strike: 200,
              right: "C",
              side: "BUY",
              ratio: 1,
            },
            {
              expiry: "20270115",
              strike: 205,
              right: "C",
              side: "SELL",
              ratio: 1,
            },
          ],
          status: "working",
          fillPrice: null,
          maxLoss: 150,
          collateralDelta: 0,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      fills: [
        {
          id: "fill-1",
          userId: "owner-1",
          orderId: "ord-0",
          accountMode: "paper",
          symbol: "SPY",
          label: "SPY fill",
          kind: "single",
          quantity: 1,
          fillPrice: 2.5,
          netCashDelta: -250,
          realizedPnl: null,
          filledAt: NOW,
        },
      ],
    });

    const viewer = makeClient({
      repo,
      secret: SECRET,
      agentViewer: true,
      session: makeSession("viewer-1", "viewer@example.test", "member"),
    });
    const st = await viewer.client.paperOrders.status({});
    expect(st.identity).toBe("paper");
    expect(st.account.openPositionValue).toBe(150);
    expect(st.account.netLiquidation).toBe(100_150);
    expect(st.orders).toHaveLength(2);
    expect(st.positions).toHaveLength(2);
    expect(st.fills).toHaveLength(1);
    const ownerWithWorking = makeClient({ repo, secret: SECRET });
    const workPrev =
      await ownerWithWorking.client.paperOrders.preview(SINGLE_CALL);
    expect(workPrev.identity).toBe("paper");

    await expect(
      viewer.client.paperOrders.preview(SINGLE_CALL)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const apiKeyClient = makeClient({
      repo,
      secret: SECRET,
      agentApiKeyPresented: true,
    });
    await expect(
      apiKeyClient.client.paperOrders.preview(SINGLE_CALL)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("previews, confirms, submits (immediate and working), fills, cancels, and resets single & combo paper orders", async () => {
    setPaperOrdersDependenciesForTesting({
      jevVerdict: cachedBullishJev,
      now: () => NOW,
    });
    const { repo } = makeMemoryRepo();
    const { client, events } = makeClient({ repo, secret: SECRET });

    // Single option preview + submit (immediate fill)
    const p1 = await client.paperOrders.preview(SINGLE_CALL);
    expect(p1.identity).toBe("paper");
    expect(p1.review.accepted).toBe(true);
    expect(p1.jevAdvisory).toEqual({ state: "fresh", stance: "BULLISH" });
    expect(p1.confirmToken).not.toBeNull();

    const s1 = await client.paperOrders.submit({
      confirm: true,
      confirmToken: p1.confirmToken as string,
      fillImmediately: true,
      order: SINGLE_CALL,
    });
    expect(s1.identity).toBe("paper");
    expect(s1.fill).not.toBeNull();
    expect(s1.message).toContain("filled");
    expect(events.some((e) => e.name === "vertex.paper_order.submit")).toBe(
      true
    );

    // Replaying the same confirmToken is rejected
    await expect(
      client.paperOrders.submit({
        confirm: true,
        confirmToken: p1.confirmToken as string,
        fillImmediately: true,
        order: SINGLE_CALL,
      })
    ).rejects.toMatchObject({ code: "CONFIRM_INVALID" });

    // Single working order -> simulate fill
    const p2 = await client.paperOrders.preview({
      ...SINGLE_CALL,
      right: "P",
      strike: 480,
    });
    const s2 = await client.paperOrders.submit({
      confirm: true,
      confirmToken: p2.confirmToken as string,
      fillImmediately: false,
      order: { ...SINGLE_CALL, right: "P", strike: 480 },
    });
    expect(s2.fill).toBeNull();
    expect(s2.order.status).toBe("working");

    const f2 = await client.paperOrders.fill({
      orderId: s2.order.id,
      fillPrice: 2.4,
    });
    expect(f2.order.status).toBe("filled");
    expect(f2.fill?.fillPrice).toBe(2.4);

    // Working order -> cancel
    const p3 = await client.paperOrders.preview({
      ...SINGLE_CALL,
      symbol: "QQQ",
    });
    const s3 = await client.paperOrders.submit({
      confirm: true,
      confirmToken: p3.confirmToken as string,
      fillImmediately: false,
      order: { ...SINGLE_CALL, symbol: "QQQ" },
    });
    const c3 = await client.paperOrders.cancel({ orderId: s3.order.id });
    expect(c3.order.status).toBe("cancelled");

    // Credit vertical preview + submit (immediate) + Debit vertical (working)
    const cp = await client.paperOrders.comboPreview(CREDIT_SPREAD);
    expect(cp.review.accepted).toBe(true);
    expect(cp.structure).toBe("credit-vertical");
    expect(cp.maxLoss).toBe(800);
    const cs = await client.paperOrders.comboSubmit({
      confirm: true,
      confirmToken: cp.confirmToken as string,
      fillImmediately: true,
      order: CREDIT_SPREAD,
    });
    expect(cs.order.collateralDelta).toBe(1000);
    expect(cs.fill).not.toBeNull();

    const dp = await client.paperOrders.comboPreview({
      ...DEBIT_SPREAD,
      symbol: "IWM",
    });
    expect(dp.review.accepted).toBe(true);
    expect(dp.structure).toBe("debit-vertical");
    const ds = await client.paperOrders.comboSubmit({
      confirm: true,
      confirmToken: dp.confirmToken as string,
      fillImmediately: false,
      order: { ...DEBIT_SPREAD, symbol: "IWM" },
    });
    expect(ds.fill).toBeNull();
    expect(ds.order.collateralDelta).toBe(0);

    // Fill with default limit price (no fillPrice override)
    const df = await client.paperOrders.fill({ orderId: ds.order.id });
    expect(df.order.status).toBe("filled");

    // Reset account
    const reset = await client.paperOrders.reset({
      confirm: true,
      startingCash: 75_000,
    });
    expect(reset.account.cash).toBe(75_000);
    expect(reset.account.resetCount).toBe(1);
  });

  it("enforces defined-risk rules, 2% max loss, buying power, risk-reducing closes, and domain-separated tokens", async () => {
    const { repo } = makeMemoryRepo({
      account: {
        userId: "owner-1",
        accountMode: "paper",
        startingCash: 100_000,
        cash: 100_000,
        reservedCollateral: 99_500,
        resetCount: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      positions: [
        {
          id: "held-call",
          userId: "owner-1",
          accountMode: "paper",
          symbol: "AAPL",
          expiry: "20270115",
          strike: 200,
          right: "C",
          quantity: 2,
          avgPrice: 3.0,
          updatedAt: NOW,
        },
        {
          id: "held-short-put",
          userId: "owner-1",
          accountMode: "paper",
          symbol: "SPY",
          expiry: "20270115",
          strike: 500,
          right: "P",
          quantity: -1,
          avgPrice: 3.0,
          updatedAt: NOW,
        },
        {
          id: "held-long-put",
          userId: "owner-1",
          accountMode: "paper",
          symbol: "SPY",
          expiry: "20270115",
          strike: 490,
          right: "P",
          quantity: 1,
          avgPrice: 1.0,
          updatedAt: NOW,
        },
      ],
    });
    const { client } = makeClient({
      repo,
      secret: SECRET,
      auditResult: "omit",
    });

    // Shares rejected
    const sharePreview = await client.paperOrders.preview({
      ...SINGLE_CALL,
      expiry: "",
      right: "",
      secType: "STK",
      strike: 0,
    });
    expect(sharePreview.review.accepted).toBe(false);
    expect(sharePreview.confirmToken).toBeNull();
    // Short shares rejected
    const shortSharePreview = await client.paperOrders.preview({
      ...SINGLE_CALL,
      expiry: "",
      right: "",
      secType: "STK",
      side: "SELL",
      strike: 0,
    });
    expect(shortSharePreview.review.accepted).toBe(false);
    expect(shortSharePreview.confirmToken).toBeNull();

    // Insufficient buying power ($500 available, order needs $1,000) & > 2% max loss ($3,000 > $2,008)
    const bpPreview = await client.paperOrders.preview({
      ...SINGLE_CALL,
      limitPrice: 30.0,
      quantity: 1,
    });
    expect(bpPreview.review.accepted).toBe(false);
    expect(bpPreview.review.reasons.join(" ")).toContain("limit is 2%");
    expect(bpPreview.review.reasons.join(" ")).toContain("buying power");

    // Risk-reducing single sell passes even with low buying power
    const closeSingle = await client.paperOrders.preview({
      expiry: "20270115",
      limitPrice: 4.0,
      orderType: "LMT",
      quantity: 1,
      right: "C",
      secType: "OPT",
      side: "SELL",
      strike: 200,
      symbol: "AAPL",
    });
    expect(closeSingle.review.accepted).toBe(true);
    expect(closeSingle.structure).toBe("risk-reducing");

    // Risk-reducing credit-vertical close computes negative collateralDelta (-1000)
    const closeCredit: VertexComboInput = {
      legs: [
        { expiry: "20270115", ratio: 1, right: "P", side: "BUY", strike: 500 },
        { expiry: "20270115", ratio: 1, right: "P", side: "SELL", strike: 490 },
      ],
      limitPrice: 0.5,
      quantity: 1,
      symbol: "SPY",
    };
    const closeComboPrev = await client.paperOrders.comboPreview(closeCredit);
    expect(closeComboPrev.review.accepted).toBe(true);
    expect(closeComboPrev.structure).toBe("risk-reducing");
    const closeComboSub = await client.paperOrders.comboSubmit({
      confirm: true,
      confirmToken: closeComboPrev.confirmToken as string,
      fillImmediately: true,
      order: closeCredit,
    });
    expect(closeComboSub.order.collateralDelta).toBe(-1000);

    // Closing a held debit vertical computes collateralDelta = 0
    const debitCloseRepo = makeMemoryRepo({
      positions: [
        {
          id: "d-long",
          userId: "owner-1",
          accountMode: "paper",
          symbol: "QQQ",
          expiry: "20270115",
          strike: 400,
          right: "C",
          quantity: 1,
          avgPrice: 4.0,
          updatedAt: NOW,
        },
        {
          id: "d-short",
          userId: "owner-1",
          accountMode: "paper",
          symbol: "QQQ",
          expiry: "20270115",
          strike: 410,
          right: "C",
          quantity: -1,
          avgPrice: 1.0,
          updatedAt: NOW,
        },
      ],
    }).repo;
    setPaperOrdersDependenciesForTesting({
      jevVerdict: (symbol) => ({
        ...cachedBullishJev(symbol),
        state: "none",
        verdict: null,
      }),
      now: () => NOW,
    });
    const dcClient = makeClient({
      repo: debitCloseRepo,
      secret: SECRET,
    }).client;
    const closeDebit: VertexComboInput = {
      legs: [
        { expiry: "20270115", ratio: 1, right: "C", side: "SELL", strike: 400 },
        { expiry: "20270115", ratio: 1, right: "C", side: "BUY", strike: 410 },
      ],
      limitPrice: -4.0,
      quantity: 1,
      symbol: "QQQ",
    };
    const dcPrev = await dcClient.paperOrders.comboPreview(closeDebit);
    expect(dcPrev.jevAdvisory).toEqual({ state: "none", stance: null });
    const dcSub = await dcClient.paperOrders.comboSubmit({
      confirm: true,
      confirmToken: dcPrev.confirmToken as string,
      fillImmediately: true,
      order: closeDebit,
    });
    expect(dcSub.order.collateralDelta).toBe(0);

    // Invalid combo preview rejected
    const badCombo = await client.paperOrders.comboPreview({
      legs: [
        { expiry: "20270115", ratio: 1, right: "C", side: "BUY", strike: 500 },
        { expiry: "20270115", ratio: 1, right: "C", side: "BUY", strike: 510 },
      ],
      limitPrice: 2.0,
      quantity: 1,
      symbol: "SPY",
    });
    expect(badCombo.review.accepted).toBe(false);
    expect(badCombo.confirmToken).toBeNull();

    // A token signed with the live vertexOrders secret/prefix is rejected by paperOrders
    const liveToken = await issueConfirmToken(
      `vertex-orders-confirm:${SECRET}`,
      {
        action: `order:${JSON.stringify(SINGLE_CALL)}`,
        expiresAt: NOW.getTime() + 60_000,
        nonce: "live-nonce-1",
        userId: "owner-1",
      }
    );
    await expect(
      client.paperOrders.submit({
        confirm: true,
        confirmToken: liveToken,
        fillImmediately: true,
        order: SINGLE_CALL,
      })
    ).rejects.toMatchObject({ code: "CONFIRM_INVALID" });

    // Invalid combo confirm token rejected
    await expect(
      client.paperOrders.comboSubmit({
        confirm: true,
        confirmToken: liveToken,
        fillImmediately: true,
        order: CREDIT_SPREAD,
      })
    ).rejects.toMatchObject({ code: "CONFIRM_INVALID" });
  });

  it("handles config errors, non-positive NLV, order-rejected on submit, repo errors, audit failures, and rate limits", async () => {
    // Missing repo -> NOT_CONFIGURED
    const noRepo = makeClient({ repo: undefined, secret: SECRET });
    await expect(noRepo.client.paperOrders.status({})).rejects.toMatchObject({
      code: "NOT_CONFIGURED",
    });

    // Missing/short secret -> NOT_CONFIGURED
    const { repo: baseRepo } = makeMemoryRepo();
    const missingSecret = makeClient({ repo: baseRepo, secret: undefined });
    await expect(
      missingSecret.client.paperOrders.preview(SINGLE_CALL)
    ).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
    const shortSecret = makeClient({ repo: baseRepo, secret: "too-short" });
    await expect(
      shortSecret.client.paperOrders.preview(SINGLE_CALL)
    ).rejects.toMatchObject({ code: "NOT_CONFIGURED" });

    // Non-positive NLV denies both single and combo opens
    const zeroRepo = makeMemoryRepo({
      account: {
        userId: "owner-1",
        accountMode: "paper",
        startingCash: 100_000,
        cash: 0,
        reservedCollateral: 0,
        resetCount: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
    }).repo;
    const zeroClient = makeClient({ repo: zeroRepo, secret: SECRET }).client;
    const zSingle = await zeroClient.paperOrders.preview(SINGLE_CALL);
    expect(zSingle.review.accepted).toBe(false);
    expect(zSingle.review.reasons.join(" ")).toContain("not positive");

    // Submit rejected if account changed between preview and submit
    const tokenSingle = await issueConfirmToken(
      `paper-orders-confirm:${SECRET}`,
      {
        action: `paper:order:${JSON.stringify(SINGLE_CALL)}`,
        expiresAt: NOW.getTime() + 60_000,
        nonce: "n-rej-single",
        userId: "owner-1",
      }
    );
    await expect(
      zeroClient.paperOrders.submit({
        confirm: true,
        confirmToken: tokenSingle,
        fillImmediately: true,
        order: SINGLE_CALL,
      })
    ).rejects.toMatchObject({ code: "ORDER_REJECTED" });

    const tokenCombo = await issueConfirmToken(
      `paper-orders-confirm:${SECRET}`,
      {
        action: `paper:combo:${JSON.stringify(CREDIT_SPREAD)}`,
        expiresAt: NOW.getTime() + 60_000,
        nonce: "n-rej-combo",
        userId: "owner-1",
      }
    );
    await expect(
      zeroClient.paperOrders.comboSubmit({
        confirm: true,
        confirmToken: tokenCombo,
        fillImmediately: true,
        order: CREDIT_SPREAD,
      })
    ).rejects.toMatchObject({ code: "ORDER_REJECTED" });

    // Audit failure -> AUDIT_UNAVAILABLE
    const droppedClient = makeClient({
      repo: baseRepo,
      secret: SECRET,
      auditResult: "dropped",
    }).client;
    await expect(
      droppedClient.paperOrders.reset({ confirm: true, startingCash: 100_000 })
    ).rejects.toMatchObject({ code: "AUDIT_UNAVAILABLE" });

    const throwAuditClient = makeClient({
      repo: baseRepo,
      secret: SECRET,
      auditResult: "throw",
    }).client;
    await expect(
      throwAuditClient.paperOrders.reset({
        confirm: true,
        startingCash: 100_000,
      })
    ).rejects.toMatchObject({ code: "AUDIT_UNAVAILABLE" });

    // Repository NotFound, Conflict, and unexpected errors mapped properly
    const okClient = makeClient({ repo: baseRepo, secret: SECRET }).client;
    await expect(
      okClient.paperOrders.fill({ orderId: "missing" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      okClient.paperOrders.cancel({ orderId: "missing" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Conflict from duplicate orderRef in createOrder (single & combo) + unexpected error passthrough
    const conflictRepo: PaperOrdersRepository = {
      ...baseRepo,
      createOrder: async () => {
        throw new DatabaseConflictError("paper order");
      },
      cancelOrder: async () => {
        throw new Error("unexpected boom");
      },
    };
    const conflictClient = makeClient({
      repo: conflictRepo,
      secret: SECRET,
    }).client;
    const pSingle = await conflictClient.paperOrders.preview(SINGLE_CALL);
    await expect(
      conflictClient.paperOrders.submit({
        confirm: true,
        confirmToken: pSingle.confirmToken as string,
        fillImmediately: true,
        order: SINGLE_CALL,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const pCombo = await conflictClient.paperOrders.comboPreview(CREDIT_SPREAD);
    await expect(
      conflictClient.paperOrders.comboSubmit({
        confirm: true,
        confirmToken: pCombo.confirmToken as string,
        fillImmediately: true,
        order: CREDIT_SPREAD,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });

    await expect(
      conflictClient.paperOrders.cancel({ orderId: "any" })
    ).rejects.toThrow("unexpected boom");

    // Rate limiting on submit (> 10 submits in 60s)
    setPaperOrdersDependenciesForTesting({
      jevVerdict: () => null,
      now: () => NOW,
    });
    const rlClient = makeClient({ repo: baseRepo, secret: SECRET }).client;
    for (let i = 0; i < 10; i++) {
      await rlClient.paperOrders.reset({
        confirm: true,
        startingCash: 100_000,
      });
    }
    await expect(
      rlClient.paperOrders.reset({ confirm: true, startingCash: 100_000 })
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ORPCError && err.code === "RATE_LIMITED"
    );

    // Default dependencies path (reset to undefined)
    setPaperOrdersDependenciesForTesting(undefined);
    const defaultClient = makeClient({ repo: baseRepo, secret: SECRET }).client;
    const dPrev = await defaultClient.paperOrders.preview(SINGLE_CALL);
    expect(dPrev.identity).toBe("paper");
  });
});
