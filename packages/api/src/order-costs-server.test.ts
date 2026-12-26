import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
} from "@darkfactory/auth/types";
import type {
  OrderCostsRepository,
  OrderFillInput,
  OrderFillRow,
  OrderQuoteRow,
  Repositories,
} from "@darkfactory/db/server";
import type { SemanticEvent } from "@darkfactory/observability/port";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import type { PortfolioMonitorOutput } from "./contracts/portfolio-monitor.ts";
import { createApiContext } from "./server/context.ts";
import { handleApiRequest } from "./server/handler.ts";
import { setMarginAlertOptionsForTesting } from "./server/margin-alert.ts";
import { recordOrderFills } from "./server/order-fill-recorder.ts";

// Fill recorder, its hook in marginAlert.check, and orderCosts.report. Fictional values only.

// Tuesday 10:30 New York, the regular session is open.
const NOW = new Date("2026-12-22T15:30:00.000Z");
const minutesAgo = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000);
const HOUR = 60;

/** The repository in memory. */
const memoryStore = (rows: OrderFillRow[] = []) => {
  const store = {
    fills: new Map(rows.map((row) => [row.execId, row])),
    quotes: [] as OrderQuoteRow[],
  };
  const repository: OrderCostsRepository = {
    fillsAwaitingMark: vi.fn(async (since: Date) =>
      [...store.fills.values()].filter(
        (row) => row.executedAt !== null && row.executedAt >= since
      )
    ),
    readSince: vi.fn(async () => ({
      fills: [...store.fills.values()],
      quotes: store.quotes,
    })),
    recordFills: vi.fn(async (fills: readonly OrderFillInput[]) => {
      for (const fill of fills)
        if (!store.fills.has(fill.execId))
          store.fills.set(fill.execId, {
            ...fill,
            mark1d: null,
            mark1dAt: null,
            mark30m: null,
            mark30mAt: null,
          });
    }),
    recordMark: vi.fn(async ({ execId, horizon, mark, markedAt }) => {
      const row = store.fills.get(execId);
      if (row === undefined) return;
      store.fills.set(
        execId,
        horizon === "30m"
          ? { ...row, mark30m: mark, mark30mAt: markedAt }
          : { ...row, mark1d: mark, mark1dAt: markedAt }
      );
    }),
    recordQuote: vi.fn(async (quote: OrderQuoteRow) => {
      store.quotes.push(quote);
    }),
  };
  return { repository, store };
};

const execution = {
  avgPrice: 2.15,
  commission: 1,
  exchange: "SMART",
  execId: "0001.01.01",
  localSymbol: "MOCKA 270115C00100000",
  orderRef: "vertex-a",
  permId: 7,
  price: 2.15,
  realized: null,
  secType: "OPT",
  shares: 5,
  side: "BOT",
  symbol: "MOCKA",
  time: "20261222 10:20:00 US/Eastern",
};
const position = {
  id: "1",
  last: 2.3,
  option: { expiry: "20270115", right: "C", strike: 100 },
  secType: "OPT",
  symbol: "MOCKA",
};
const snapshotOf = (
  fields: Readonly<{
    connected?: boolean;
    marginAsOf?: Date | null;
    executions?: readonly Partial<typeof execution>[];
    mode?: "live" | "paper";
    positions?: readonly object[];
  }> = {}
) =>
  ({
    account: { mode: fields.mode ?? "live" },
    executions: (fields.executions ?? [{}]).map((row) => ({
      ...execution,
      ...row,
    })),
    positions: fields.positions ?? [position],
    status: {
      connected: fields.connected ?? true,
      generatedAt: NOW.toISOString(),
      marginAsOf:
        fields.marginAsOf === null
          ? null
          : (fields.marginAsOf ?? minutesAgo(1)).toISOString(),
    },
    summary: { equityWithLoanValue: 50_000, maintMarginReq: 5000 },
  }) as unknown as PortfolioMonitorOutput;

const fillRow = (fields: Partial<OrderFillRow> = {}): OrderFillRow => ({
  execId: "old.01",
  executedAt: minutesAgo(45),
  expiry: "20270115",
  mark1d: null,
  mark1dAt: null,
  mark30m: null,
  mark30mAt: null,
  orderRef: "vertex-a",
  price: 2.15,
  quantity: 5,
  recordedAt: minutesAgo(40),
  right: "C",
  side: "BUY",
  strike: 100,
  symbol: "MOCKA",
  ...fields,
});

afterEach(() => {
  setMarginAlertOptionsForTesting();
  vi.useRealTimers();
});

describe("recordOrderFills", () => {
  it("stores the option fills of Vertex orders and nothing about the account", async () => {
    const { repository, store } = memoryStore();
    await recordOrderFills(
      repository,
      snapshotOf({
        executions: [
          {},
          {
            execId: "0002.01.01",
            localSymbol: "MOCKA 270115P00090000",
            side: "SLD",
          },
          // Not a leg fill, not a Vertex order, not an option, not readable.
          { execId: "bag", localSymbol: "", secType: "BAG" },
          { execId: "leaps", orderRef: "leaps-vertex-a" },
          { execId: "stock", secType: "STK" },
          { execId: "name", localSymbol: "MOCKA" },
          { execId: "side", side: "?" },
          { execId: "" },
          { execId: "price", price: null as unknown as number },
          { execId: "negative", price: -1 },
          { execId: "shares", shares: null as unknown as number },
          { execId: "zero", shares: 0 },
        ],
        positions: [],
      }),
      NOW
    );
    expect(store.fills.size).toBe(2);
    expect(store.fills.get("0001.01.01")).toEqual({
      execId: "0001.01.01",
      executedAt: minutesAgo(10),
      expiry: "20270115",
      mark1d: null,
      mark1dAt: null,
      mark30m: null,
      mark30mAt: null,
      orderRef: "vertex-a",
      price: 2.15,
      quantity: 5,
      recordedAt: NOW,
      right: "C",
      side: "BUY",
      strike: 100,
      symbol: "MOCKA",
    });
    expect(store.fills.get("0002.01.01")).toMatchObject({
      right: "P",
      side: "SELL",
      strike: 90,
    });
  });

  it.each([
    ["unreadable", "soon"],
    ["in the future", "20261222 15:20:00 US/Eastern"],
    ["older than 7 days", "20261214 10:20:00 US/Eastern"],
  ])(
    "keeps a fill with a time that is %s, without the time",
    async (_name, time) => {
      const { repository, store } = memoryStore();
      await recordOrderFills(
        repository,
        snapshotOf({ executions: [{ time }] }),
        NOW
      );
      expect(store.fills.get("0001.01.01")?.executedAt).toBeNull();
      expect(repository.recordMark).not.toHaveBeenCalled();
    }
  );

  it("reads the UTC form of an IBKR time", async () => {
    const { repository, store } = memoryStore();
    await recordOrderFills(
      repository,
      snapshotOf({ executions: [{ time: "20261222-15:20:00" }] }),
      NOW
    );
    expect(store.fills.get("0001.01.01")?.executedAt).toEqual(minutesAgo(10));
  });

  it("stores fills but no mark while IBKR sends no new account values", async () => {
    for (const marginAsOf of [minutesAgo(30), null]) {
      const { repository, store } = memoryStore([fillRow()]);
      await recordOrderFills(repository, snapshotOf({ marginAsOf }), NOW);
      expect(store.fills.size).toBe(2);
      expect(repository.recordMark).not.toHaveBeenCalled();
    }
  });

  it("does nothing for a disconnected reader or a paper account", async () => {
    const { repository } = memoryStore([fillRow()]);
    await recordOrderFills(repository, snapshotOf({ connected: false }), NOW);
    await recordOrderFills(repository, snapshotOf({ mode: "paper" }), NOW);
    expect(repository.recordFills).not.toHaveBeenCalled();
    expect(repository.recordMark).not.toHaveBeenCalled();
  });

  it.each([
    [29.9, null, null],
    [30, 2.3, null],
    [60, 2.3, null],
    [60.1, null, null],
    [24 * HOUR - 0.1, null, null],
    [24 * HOUR, null, 2.3],
    [120 * HOUR, null, 2.3],
    [120 * HOUR + 0.1, null, null],
  ])(
    "marks a fill of %s minutes ago: 30m %s, 1d %s",
    async (age, half, day) => {
      const { repository, store } = memoryStore([
        fillRow({ executedAt: minutesAgo(age) }),
      ]);
      await recordOrderFills(repository, snapshotOf({ executions: [] }), NOW);
      expect(store.fills.get("old.01")).toMatchObject({
        mark1d: day,
        mark1dAt: day === null ? null : NOW,
        mark30m: half,
        mark30mAt: half === null ? null : NOW,
      });
    }
  );

  it("keeps the first mark, and marks only contracts that are held with a price", async () => {
    const { repository, store } = memoryStore([
      fillRow({ mark30m: 2.2, mark30mAt: minutesAgo(5) }),
      fillRow({ execId: "closed.01", strike: 105 }),
      fillRow({ execId: "no-price.01", strike: 110 }),
      fillRow({ execId: "no-time.01", executedAt: null }),
    ]);
    await recordOrderFills(
      repository,
      snapshotOf({
        executions: [],
        positions: [
          position,
          {
            ...position,
            last: null,
            option: { ...position.option, strike: 110 },
          },
          { ...position, option: undefined, secType: "STK" },
        ],
      }),
      NOW
    );
    expect(repository.recordMark).not.toHaveBeenCalled();
    expect(store.fills.get("old.01")?.mark30m).toBe(2.2);
  });

  it.each([
    ["before the open", "2026-12-22T14:20:00.000Z"],
    ["after the close", "2026-12-22T21:10:00.000Z"],
    ["on a holiday", "2026-12-25T15:30:00.000Z"],
  ])("stores no mark %s", async (_name, time) => {
    const now = new Date(time);
    const { repository } = memoryStore([
      fillRow({ executedAt: new Date(now.getTime() - 45 * 60_000) }),
    ]);
    await recordOrderFills(repository, snapshotOf({ executions: [] }), now);
    expect(repository.recordMark).not.toHaveBeenCalled();
  });
});

type Access = "operator" | "viewer" | "outsider" | "key" | "none";

const clientFor = (
  access: Access,
  repositories: object,
  options: Readonly<{
    events?: SemanticEvent[];
    tasks?: Promise<unknown>[];
  }> = {}
) => {
  const email = `${access}@vertex.test`;
  const user = {
    email,
    emailVerified: true,
    role: "member",
    status: "active",
  };
  return createApiClient({
    baseUrl: "https://vertex.test",
    fetch: async (request) => {
      if (access === "key") request.headers.set("x-api-key", "vtx_test_key");
      return await handleApiRequest(
        request,
        createApiContext(request, {
          agentApiKeys: {
            authenticate: async () => ({
              ...user,
              access: "write",
              apiKeyId: "key-1",
              userId: "op-1",
            }),
          } as never,
          agentViewerEmails: ["viewer@vertex.test"],
          capabilities: {
            ai: false,
            analytics: false,
            emailDelivery: false,
            telemetryExport: false,
          },
          operatorEmails: ["operator@vertex.test", "key@vertex.test"],
          portfolioMonitor: {
            token: "t".repeat(32),
            url: "https://portfolio.test",
          },
          repositories: repositories as unknown as Repositories,
          requestId: "req-costs",
          requireRole: async () => {
            throw new Error("not used");
          },
          requireSession: async () => {
            if (access === "none" || access === "key")
              throw new AuthAuthorizationError(
                AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
                401
              );
            return {
              principal: { role: "member", status: "active", userId: "op-1" },
              user,
            } as never;
          },
          scheduleDatabaseTask: (task) => {
            options.tasks?.push(task);
          },
          semanticEvents: {
            emit: async (event: SemanticEvent) => {
              options.events?.push(event);
              throw new Error("sink down");
            },
          },
        })
      );
    },
  });
};

describe("orderCosts.report", () => {
  const stored = () => {
    const memory = memoryStore([fillRow({ mark30m: 2.3 })]);
    memory.store.quotes.push({
      legs: [
        {
          ask: 2.2,
          askSize: null,
          bid: 2,
          bidSize: null,
          expiry: "20270115",
          quoteAt: minutesAgo(46).toISOString(),
          ratio: 1,
          right: "C",
          side: "BUY",
          source: "ibkr-chain",
          strike: 100,
        },
      ],
      orderRef: "vertex-a",
      submittedAt: minutesAgo(45.5),
      symbol: "MOCKA",
    });
    return memory.repository;
  };

  it.each(["operator", "viewer"] as const)(
    "answers the %s for the asked days",
    async (access) => {
      vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
      const orderCosts = stored();
      const report = await clientFor(access, {
        orderCosts,
      }).orderCosts.report({ days: 30 });
      expect(orderCosts.readSince).toHaveBeenCalledWith(
        new Date("2026-11-22T15:30:00.000Z")
      );
      expect(report).toMatchObject({
        asOf: NOW.toISOString(),
        groups: [{ costUsd: 25, orders: 1, symbol: "MOCKA" }],
        since: "2026-11-22T15:30:00.000Z",
      });
      expect(JSON.stringify(report)).not.toMatch(/account|user|orderRef/iu);
    }
  );

  it("refuses everyone else, agent keys included", async () => {
    const orderCosts = stored();
    const call = (access: Access) =>
      clientFor(access, { orderCosts }).orderCosts.report({});
    await expect(call("none")).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(call("outsider")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(call("key")).rejects.toMatchObject({ status: 403 });
    expect(orderCosts.readSince).not.toHaveBeenCalled();
  });

  it("names a missing store and a failed read", async () => {
    await expect(
      clientFor("operator", {}).orderCosts.report({})
    ).rejects.toMatchObject({
      code: "STORAGE_ERROR",
      message: expect.stringContaining("not configured"),
    });
    await expect(
      clientFor("operator", {
        orderCosts: { readSince: () => Promise.reject(new Error("db down")) },
      }).orderCosts.report({})
    ).rejects.toMatchObject({
      code: "STORAGE_ERROR",
      message: "The stored order quotes and fills could not be read",
    });
  });
});

describe("marginAlert.check feeds the recorder", () => {
  const generated = NOW.getTime() / 1000;
  const upstream = {
    accountCount: 1,
    accountMode: "live",
    clientId: 78,
    completed: [],
    connected: true,
    dataAsOf: generated,
    errors: [],
    executions: [{ ...execution, clientId: 211, cumQty: 5, orderId: 1 }],
    generatedAt: generated,
    lastError: null,
    modeConfirmedAt: generated,
    modeError: null,
    modeSource: "confirmed",
    orders: [],
    ordersAsOf: generated,
    pnl: {},
    positions: [],
    schema: "vertex-portfolio-snapshot-v1",
    source: "ibkr-gateway",
    state: "live",
    stateSince: generated - 3600,
    summary: { EquityWithLoanValue: 50_000, MaintMarginReq: 5000 },
    summaryAsOf: generated,
    version: "1.3.0",
  };
  const check = async (
    orderCosts: OrderCostsRepository | undefined,
    options: Readonly<{
      body?: unknown;
      dryRun?: boolean;
      settle?: boolean;
    }> = {}
  ) => {
    setMarginAlertOptionsForTesting({
      clock: () => NOW,
      fetch: async () => Response.json(options.body ?? upstream),
    });
    const events: SemanticEvent[] = [];
    const tasks: Promise<unknown>[] = [];
    const openbbFreshness = {
      getFreshnessState: async () => null,
      stageFreshnessTransition: async (
        _monitor: string,
        decide: (state: null) => unknown
      ) => {
        decide(null);
        return { activeKeys: [], kind: "noop" };
      },
    };
    const output = await clientFor(
      "key",
      { openbbFreshness, orderCosts },
      { events, tasks }
    ).marginAlert.check({ dryRun: options.dryRun ?? false });
    if (options.settle !== false) await Promise.all(tasks);
    return { events, output, tasks };
  };

  it("stores the fills after a check", async () => {
    const { repository, store } = memoryStore();
    const { output } = await check(repository);
    expect(output.marginUsePct).toBe(10);
    expect([...store.fills.keys()]).toEqual(["0001.01.01"]);
  });

  it("answers the same when the store fails", async () => {
    const { repository } = memoryStore();
    const good = await check(repository);
    const failing = await check({
      ...repository,
      recordFills: () => Promise.reject(new Error("db down")),
    });
    expect(failing.output).toEqual(good.output);
    expect(failing.events).toEqual([
      expect.objectContaining({
        name: "vertex.orderCosts.recordFills",
        outcome: "failure",
      }),
    ]);
  });

  it("answers while the store never does", async () => {
    const { repository } = memoryStore();
    const hanging = {
      ...repository,
      recordFills: () => new Promise<void>(() => undefined),
    };
    expect((await check(hanging, { settle: false })).output.marginUsePct).toBe(
      10
    );
  });

  it("stores nothing in a dry run, without a store, or without a snapshot", async () => {
    const { repository } = memoryStore();
    expect((await check(repository, { dryRun: true })).tasks).toEqual([]);
    expect((await check(undefined)).tasks).toEqual([]);
    expect((await check(repository, { body: {} })).tasks).toEqual([]);
    expect(repository.recordFills).not.toHaveBeenCalled();
  });
});
