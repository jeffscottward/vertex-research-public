import { z } from "zod";

import type {
  VertexComboInput,
  VertexOrderInput,
} from "../contracts/vertex-orders.ts";
import type {
  GatewayOpenOrder,
  OrderAccount,
  PremiumCaps,
} from "./vertex-orders-rules.ts";

// Mock only. Mirrors market_watch/premium_caps.py (LEAPS_MIN_DTE, LEAPS_PREMIUM_PCT,
// SHORT_PREMIUM_PCT, commit b218d58). Live caps always come from the bridge.
const MOCK_PREMIUM_CAPS: PremiumCaps = {
  leapsMinDays: 365,
  leapsPct: 6,
  shortPct: 2,
};

// Order gateway port for the owner order screen, with two adapters:
// - mock: in-memory account for development, tests and every run while VERTEX_ORDERS_ENABLED is
//   off. It never opens a network connection.
// - bridge: the loopback order bridge on the Vertex host (VERTEX_ORDER_BRIDGE_URL), which wraps the
//   market-watch-bot IBKR gateway (ops/ibkr_reentry_gateway.py place_option/cancel) and reports
//   the bot's kill switch and OPTIONS_ONLY gates. Used only when the flag is on.

export type PlaceOrderResult = Readonly<{
  state: string;
  permId: number | null;
  message: string;
}>;

export interface OrderGatewayPort {
  readonly account: (
    options?: Readonly<{ timeoutMs?: number }>
  ) => Promise<OrderAccount>;
  readonly cancel: (permId: number) => Promise<PlaceOrderResult>;
  readonly mode: "simulated" | "live";
  readonly place: (
    order: VertexOrderInput,
    orderRef: string
  ) => Promise<PlaceOrderResult>;
  // One combo (BAG) order that closes a spread; the bridge refuses anything that is not an exact close.
  readonly placeCombo: (
    order: VertexComboInput,
    orderRef: string
  ) => Promise<PlaceOrderResult>;
}

export class OrderGatewayError extends Error {
  readonly code: "NOT_CONFIGURED" | "UPSTREAM_ERROR";
  constructor(code: "NOT_CONFIGURED" | "UPSTREAM_ERROR", message: string) {
    super(message);
    this.name = "OrderGatewayError";
    this.code = code;
  }
}

const DAY_MS = 86_400_000;
const yyyymmdd = (date: Date): string =>
  date.toISOString().slice(0, 10).replaceAll("-", "");

// Fictional mock account. Values are visibly round and not tied to any real account.
export const createMockOrderGateway = (
  now: () => Date = () => new Date()
): OrderGatewayPort => {
  const start = now().getTime();
  const leapsExpiry = yyyymmdd(new Date(start + 500 * DAY_MS));
  const shortExpiry = yyyymmdd(new Date(start + 60 * DAY_MS));
  let nextPermId = 900_001;
  const usedRefs = new Set<string>();
  const positions = [
    {
      expiry: leapsExpiry,
      premium: 4000,
      quantity: 2,
      right: "C",
      secType: "OPT",
      strike: 100,
      symbol: "MOCKA",
    },
    // A share position: never counted as option premium.
    {
      expiry: "",
      premium: 9000,
      quantity: 100,
      right: "",
      secType: "STK",
      strike: 0,
      symbol: "MOCKA",
    },
  ];
  const openOrders: GatewayOpenOrder[] = [
    {
      expiry: shortExpiry,
      limitPrice: 2.5,
      orderRef: "mock-seed",
      orderType: "LMT",
      permId: nextPermId++,
      quantity: 1,
      right: "C",
      secType: "OPT",
      side: "BUY",
      status: "Submitted",
      strike: 50,
      symbol: "MOCKB",
    },
    {
      expiry: null,
      limitPrice: null,
      orderRef: "mock-stop",
      orderType: "STP",
      permId: nextPermId++,
      quantity: 10,
      right: null,
      secType: "STK",
      side: "SELL",
      status: "PreSubmitted",
      strike: null,
      symbol: "MOCKC",
    },
    // A second resting option order, so more than one cancel flow can run against one mock.
    {
      expiry: shortExpiry,
      limitPrice: 1.5,
      orderRef: "mock-seed-2",
      orderType: "LMT",
      permId: nextPermId++,
      quantity: 1,
      right: "P",
      secType: "OPT",
      side: "BUY",
      status: "Submitted",
      strike: 45,
      symbol: "MOCKB",
    },
  ];
  return {
    account: () =>
      Promise.resolve({
        caps: MOCK_PREMIUM_CAPS,
        gates: { killSwitch: false, optionsOnly: true },
        netLiquidation: 200_000,
        openOrders: openOrders.map((o) => ({ ...o })),
        positions: positions.map((p) => ({ ...p })),
      }),
    cancel: (permId) => {
      const index = openOrders.findIndex((o) => o.permId === permId);
      if (index >= 0) openOrders.splice(index, 1);
      return Promise.resolve({
        message: "Simulated cancel: mock gateway, nothing sent to IBKR.",
        permId,
        state: index >= 0 ? "cancelled" : "not-found",
      });
    },
    mode: "simulated",
    place: (order, orderRef) => {
      // Same rule as the IBKR gateway: an orderRef is used once (replay guard across processes).
      if (
        openOrders.some((o) => o.orderRef === orderRef) ||
        usedRefs.has(orderRef)
      )
        return Promise.resolve({
          message: `orderRef ${orderRef} already used`,
          permId: null,
          state: "aborted",
        });
      usedRefs.add(orderRef);
      const permId = nextPermId++;
      openOrders.push({
        expiry: order.expiry,
        limitPrice: order.limitPrice,
        orderRef,
        orderType: "LMT",
        permId,
        quantity: order.quantity,
        right: order.right,
        secType: order.secType,
        side: order.side,
        status: "Submitted",
        strike: order.strike,
        symbol: order.symbol,
      });
      return Promise.resolve({
        message: "Simulated order: mock gateway, nothing sent to IBKR.",
        permId,
        state: "submitted",
      });
    },
    placeCombo: (order, orderRef) => {
      if (usedRefs.has(orderRef))
        return Promise.resolve({
          message: `orderRef ${orderRef} already used`,
          permId: null,
          state: "aborted",
        });
      usedRefs.add(orderRef);
      return Promise.resolve({
        message: `Simulated combo close (${order.legs.length} legs): mock gateway, nothing sent to IBKR.`,
        permId: nextPermId++,
        state: "submitted",
      });
    },
  };
};

const BridgeOrderSchema = z.object({
  expiry: z.string().max(12).nullable(),
  limitPrice: z.number().finite().nullable(),
  orderRef: z.string().max(80),
  orderType: z.string().max(24),
  permId: z.number().int(),
  quantity: z.number().finite(),
  right: z.string().max(2).nullable(),
  secType: z.string().max(12),
  side: z.string().max(8),
  status: z.string().max(40),
  strike: z.number().finite().nullable(),
  symbol: z.string().max(24),
});

const BridgeAccountSchema = z.object({
  // The gateway's effective caps; required, so a bridge without them fails closed.
  caps: z.object({
    leapsMinDays: z.number().int().positive(),
    leapsPct: z.number().positive().max(100),
    shortPct: z.number().positive().max(100),
  }),
  gates: z.object({
    killSwitch: z.boolean(),
    optionsOnly: z.boolean(),
    orderPolicy: z.string().max(64).nullable().optional(),
  }),
  netLiquidation: z.number().finite().nullable(),
  openOrders: z.array(BridgeOrderSchema).max(2000),
  positions: z
    .array(
      z.object({
        expiry: z.string().max(12),
        premium: z.number().finite(),
        quantity: z.number().finite(),
        right: z.string().max(2),
        secType: z.string().max(12),
        strike: z.number().finite(),
        symbol: z.string().max(24),
      })
    )
    .max(2000),
});

const BridgeResultSchema = z.object({
  message: z.string().max(400),
  permId: z.number().int().nullable(),
  state: z.string().max(40),
});

type BridgeFetch = (input: string, init?: RequestInit) => Promise<Response>;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
// One bridge order run makes two IBKR connections (account, then order) plus contract lookups for a
// combo; the bridge itself stops after 150 s. A timeout here is stored as an unknown outcome.
export const BRIDGE_TIMEOUT_MS = 160_000;
// Read-only GET /account status polls use a tight bounded timeout so stalled IBKR feeds never pile up.
export const BRIDGE_ACCOUNT_TIMEOUT_MS = 10_000;

// The bridge places live orders, so every call carries the shared bridge token
// (VERTEX_ORDER_BRIDGE_TOKEN, header X-Vertex-Bridge-Token). No token: fail closed.
export const createBridgeOrderGateway = (
  base: string | null,
  fetchImpl: BridgeFetch = (input, init) => fetch(input, init),
  token: string | null = null
): OrderGatewayPort => {
  const root = (): string => {
    const url = base === null ? null : URL.parse(base);
    if (
      url === null ||
      url.protocol !== "http:" ||
      !LOOPBACK_HOSTS.has(url.hostname)
    )
      throw new OrderGatewayError(
        "NOT_CONFIGURED",
        "Order bridge must be a loopback http URL (VERTEX_ORDER_BRIDGE_URL)"
      );
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  };
  const secret = (): string => {
    if (token === null || token.length < 32)
      throw new OrderGatewayError(
        "NOT_CONFIGURED",
        "Order bridge token is not configured (VERTEX_ORDER_BRIDGE_TOKEN)"
      );
    return token;
  };
  const call = async <T>(
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
    timeoutMs: number = BRIDGE_TIMEOUT_MS
  ): Promise<T> => {
    const url = `${root()}${path}`;
    const key = secret();
    let response: Response;
    try {
      response = await fetchImpl(url, {
        headers: {
          "content-type": "application/json",
          "x-vertex-bridge-token": key,
        },
        method: body === undefined ? "GET" : "POST",
        // workerd rejects redirect "error"; "manual" returns any 3xx as-is and we refuse it below.
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new OrderGatewayError(
        "UPSTREAM_ERROR",
        "Order bridge did not answer"
      );
    }
    const isRedirect = response.status >= 300 && response.status < 400;
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new OrderGatewayError(
        "UPSTREAM_ERROR",
        isRedirect
          ? `Order bridge redirected (HTTP ${response.status}); redirects are not followed`
          : `Order bridge returned an invalid response (HTTP ${response.status})`
      );
    }
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success)
      throw new OrderGatewayError(
        "UPSTREAM_ERROR",
        `Order bridge returned an invalid response (HTTP ${response.status})`
      );
    return parsed.data;
  };
  return {
    account: (options) =>
      call("/account", BridgeAccountSchema, undefined, options?.timeoutMs),
    cancel: (permId) => call("/cancel", BridgeResultSchema, { permId }),
    mode: "live",
    place: (order, orderRef) =>
      call("/orders", BridgeResultSchema, { ...order, orderRef }),
    placeCombo: (order, orderRef) =>
      call("/combos", BridgeResultSchema, { ...order, orderRef }),
  };
};
