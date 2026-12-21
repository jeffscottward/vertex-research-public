import { describe, expect, it } from "vitest";

import {
  type VertexPaperAccountRow,
  type VertexPaperFillRow,
  type VertexPaperOrderRow,
  type VertexPaperPositionRow,
  vertexPaperAccounts,
  vertexPaperFills,
  vertexPaperOrders,
  vertexPaperPositions,
} from "../schema/index.ts";
import type { DatabaseExecutor } from "./client.ts";
import {
  createPaperOrdersRepository,
  PaperOrderNotFoundError,
  PaperOrderStateError,
} from "./paper-orders.ts";
import {
  DatabaseConflictError,
  InvalidRepositoryInputError,
} from "./repository-errors.ts";

// Minimal stateful fake matching the Drizzle queries used by paper-orders.ts.
interface FakeStore {
  accounts: VertexPaperAccountRow[];
  orders: VertexPaperOrderRow[];
  positions: VertexPaperPositionRow[];
  fills: VertexPaperFillRow[];
  failOrderInsertError?: Error;
  hideOrders?: boolean;
  suppressReturningOn?:
    | "account"
    | "orderInsert"
    | "orderFill"
    | "fillInsert"
    | "orderCancel"
    | "accountReset";
}

const createFakeDb = (initial?: Partial<FakeStore>) => {
  const store: FakeStore = {
    accounts: [],
    orders: [],
    positions: [],
    fills: [],
    ...initial,
  };

  const selectFor = (table: unknown) => {
    const read = (): unknown[] => {
      if (table === vertexPaperAccounts) {
        if (store.suppressReturningOn === "account") return [];
        return [...store.accounts];
      }
      if (table === vertexPaperOrders)
        return store.hideOrders ? [] : [...store.orders];
      if (table === vertexPaperPositions) return [...store.positions];
      if (table === vertexPaperFills) return [...store.fills];
      return [];
    };
    const makeChain = () => {
      const result = Promise.resolve(read());
      return Object.assign(result, {
        for: () => Promise.resolve(read()),
        orderBy: () => ({
          limit: () => Promise.resolve(read()),
        }),
      });
    };
    return {
      where: () => makeChain(),
    };
  };

  const db = {
    transaction: async <T>(fn: (tx: DatabaseExecutor) => Promise<T>) =>
      await fn(db as unknown as DatabaseExecutor),
    select: () => ({
      from: (table: unknown) => selectFor(table),
    }),
    insert: (table: unknown) => ({
      values: (row: Record<string, unknown>) => {
        if (table === vertexPaperAccounts) {
          const acc = row as unknown as VertexPaperAccountRow;
          const doInsert = () => {
            if (!store.accounts.some((a) => a.userId === acc.userId)) {
              store.accounts.push({ ...acc });
            }
          };
          return {
            onConflictDoNothing: async () => {
              doInsert();
            },
          };
        }
        if (table === vertexPaperOrders) {
          return {
            returning: async () => {
              if (store.failOrderInsertError !== undefined) {
                throw store.failOrderInsertError;
              }
              const order = row as unknown as VertexPaperOrderRow;
              if (store.orders.some((o) => o.orderRef === order.orderRef)) {
                const err = new Error("duplicate key") as Error & {
                  code?: string;
                };
                err.code = "23505";
                throw err;
              }
              if (store.suppressReturningOn === "orderInsert") return [];
              store.orders.unshift({ ...order });
              return [{ ...order }];
            },
          };
        }
        if (table === vertexPaperPositions) {
          const pos = row as unknown as VertexPaperPositionRow;
          store.positions.push({ ...pos });
          return Promise.resolve();
        }
        if (table === vertexPaperFills) {
          return {
            returning: async () => {
              if (store.suppressReturningOn === "fillInsert") return [];
              const fill = row as unknown as VertexPaperFillRow;
              store.fills.unshift({ ...fill });
              return [{ ...fill }];
            },
          };
        }
        return Promise.resolve();
      },
    }),
    update: (table: unknown) => ({
      set: (patch: Record<string, unknown>) => ({
        where: () => {
          const apply = () => {
            if (table === vertexPaperAccounts) {
              const first = store.accounts[0];
              if (first !== undefined) Object.assign(first, patch);
              if (
                store.suppressReturningOn === "accountReset" ||
                first === undefined
              )
                return [];
              return [{ ...first }];
            }
            if (table === vertexPaperOrders) {
              const target =
                store.orders.find((o) => o.status === "working") ??
                store.orders[0];
              if (target !== undefined) Object.assign(target, patch);
              if (
                store.suppressReturningOn === "orderFill" ||
                store.suppressReturningOn === "orderCancel"
              ) {
                return [];
              }
              return target === undefined ? [] : [{ ...target }];
            }
            if (table === vertexPaperPositions) {
              const first = store.positions[0];
              if (first !== undefined) Object.assign(first, patch);
              return first === undefined ? [] : [{ ...first }];
            }
            return [];
          };
          const out = apply();
          return Object.assign(Promise.resolve(out), {
            returning: async () => out,
          });
        },
      }),
    }),
    delete: (table: unknown) => ({
      where: async () => {
        if (table === vertexPaperFills) store.fills.length = 0;
        if (table === vertexPaperPositions) store.positions.shift();
        if (table === vertexPaperOrders) store.orders.length = 0;
      },
    }),
  };

  return { db: db as unknown as DatabaseExecutor, store };
};

const NOW = new Date("2026-11-25T16:00:00.000Z");

describe("createPaperOrdersRepository", () => {
  it("returns a virtual default paper account on getState without inserting into DB", async () => {
    const { db, store } = createFakeDb();
    const repo = createPaperOrdersRepository(db, {
      now: () => NOW,
      generateId: () => "id-1",
    });

    const state = await repo.getState("user-1");
    expect(state.account).toMatchObject({
      userId: "user-1",
      accountMode: "paper",
      startingCash: 100_000,
      cash: 100_000,
      reservedCollateral: 0,
      resetCount: 0,
    });
    expect(state.orders).toEqual([]);
    expect(state.positions).toEqual([]);
    expect(state.fills).toEqual([]);
    expect(store.accounts).toHaveLength(0);
  });

  it("supports default dependencies (now and generateId) and reads persisted state", async () => {
    const { db } = createFakeDb();
    const repo = createPaperOrdersRepository(db);
    const created = await repo.createOrder({
      userId: "user-1",
      orderRef: "ref-default-1",
      kind: "single",
      symbol: "SPY",
      structure: "long-option",
      side: "BUY",
      quantity: 1,
      limitPrice: 2.5,
      legs: [
        { expiry: "20270115", strike: 500, right: "C", side: "BUY", ratio: 1 },
      ],
      label: "SPY 20270115 500C BUY x1",
      maxLoss: 250,
      collateralDelta: 0,
      fillImmediately: false,
    });
    expect(created.order.status).toBe("working");
    expect(created.fill).toBeNull();

    const state = await repo.getState("user-1");
    expect(state.account.accountMode).toBe("paper");
    expect(state.orders).toHaveLength(1);
    expect(state.positions).toHaveLength(0);
  });

  it("handles single-leg open, weighted add, partial close, and full close with exact P&L", async () => {
    let seq = 0;
    const { db, store } = createFakeDb();
    const repo = createPaperOrdersRepository(db, {
      now: () => NOW,
      generateId: () => `id-${++seq}`,
    });

    // Open 1 call @ $2.00 ($200 debit)
    const open1 = await repo.createOrder({
      userId: "u1",
      orderRef: "ref-1",
      kind: "single",
      symbol: "AAPL",
      structure: "long-option",
      side: "BUY",
      quantity: 1,
      limitPrice: 2.0,
      legs: [
        { expiry: "20270115", strike: 200, right: "C", side: "BUY", ratio: 1 },
      ],
      label: "AAPL 20270115 200C BUY x1",
      maxLoss: 200,
      collateralDelta: 0,
      fillImmediately: true,
    });
    expect(open1.fill?.netCashDelta).toBe(-200);
    expect(open1.fill?.realizedPnl).toBeNull();
    expect(store.accounts[0]?.cash).toBe(99_800);
    expect(store.positions[0]).toMatchObject({ quantity: 1, avgPrice: 2 });
    const midState = await repo.getState("u1");
    expect(midState.positions).toHaveLength(1);
    expect(midState.fills).toHaveLength(1);

    // Add 1 call @ $4.00 -> weighted avgPrice = $3.00, qty = 2
    await repo.createOrder({
      userId: "u1",
      orderRef: "ref-2",
      kind: "single",
      symbol: "AAPL",
      structure: "long-option",
      side: "BUY",
      quantity: 1,
      limitPrice: 4.0,
      legs: [
        { expiry: "20270115", strike: 200, right: "C", side: "BUY", ratio: 1 },
      ],
      label: "AAPL 20270115 200C BUY x1",
      maxLoss: 400,
      collateralDelta: 0,
      fillImmediately: true,
    });
    expect(store.accounts[0]?.cash).toBe(99_400);
    expect(store.positions[0]).toMatchObject({ quantity: 2, avgPrice: 3 });

    // Partial close 1 call @ $5.00 -> +$500 cash, realized P&L = +$200, 1 left
    const partial = await repo.createOrder({
      userId: "u1",
      orderRef: "ref-3",
      kind: "single",
      symbol: "AAPL",
      structure: "risk-reducing",
      side: "SELL",
      quantity: 1,
      limitPrice: 5.0,
      legs: [
        { expiry: "20270115", strike: 200, right: "C", side: "SELL", ratio: 1 },
      ],
      label: "AAPL 20270115 200C SELL x1",
      maxLoss: null,
      collateralDelta: 0,
      fillImmediately: true,
    });
    expect(partial.fill?.netCashDelta).toBe(500);
    expect(partial.fill?.realizedPnl).toBe(200);
    expect(store.positions[0]?.quantity).toBe(1);

    // Full close remaining 1 call via working order + fillOrder (default label & price)
    const workingClose = await repo.createOrder({
      userId: "u1",
      orderRef: "ref-4",
      kind: "single",
      symbol: "AAPL",
      structure: "risk-reducing",
      side: "SELL",
      quantity: 1,
      limitPrice: 4.5,
      legs: [
        { expiry: "20270115", strike: 200, right: "C", side: "SELL", ratio: 1 },
      ],
      label: "AAPL close",
      maxLoss: null,
      collateralDelta: 0,
      fillImmediately: false,
    });
    const filled = await repo.fillOrder({
      userId: "u1",
      orderId: workingClose.order.id,
    });
    expect(filled.fill.realizedPnl).toBe(150);
    expect(filled.fill.label).toContain("AAPL 20270115 200C SELL x1");
    expect(store.positions).toHaveLength(0);
    expect(store.accounts[0]?.cash).toBe(100_350);
  });

  it("handles credit vertical collateral, NLV neutrality, and closing P&L accurately", async () => {
    let seq = 0;
    const { db, store } = createFakeDb();
    const repo = createPaperOrdersRepository(db, {
      now: () => NOW,
      generateId: () => `c-${++seq}`,
    });

    // Open $10-wide put credit vertical for $2.00 credit (limitPrice = -2, collateralDelta = +1000)
    const opened = await repo.createOrder({
      userId: "u1",
      orderRef: "credit-1",
      kind: "combo",
      symbol: "SPY",
      structure: "credit-vertical",
      side: "COMBO",
      quantity: 1,
      limitPrice: -2.0,
      legs: [
        { expiry: "20270115", strike: 500, right: "P", side: "SELL", ratio: 1 },
        { expiry: "20270115", strike: 490, right: "P", side: "BUY", ratio: 1 },
      ],
      label: "SPY credit vertical",
      maxLoss: 800,
      collateralDelta: 1000,
      fillImmediately: true,
    });
    expect(opened.fill?.netCashDelta).toBe(200);
    expect(store.accounts[0]?.cash).toBe(100_200);
    expect(store.accounts[0]?.reservedCollateral).toBe(1000);
    // Buying power dropped by exact max loss ($800)
    expect(
      (store.accounts[0]?.cash ?? 0) -
        (store.accounts[0]?.reservedCollateral ?? 0)
    ).toBe(99_200);
    // Signed open position value = -200 -> NLV = 100_200 - 200 = 100_000 (NLV-neutral)
    const openVal = store.positions.reduce(
      (sum, p) => sum + p.quantity * p.avgPrice * 100,
      0
    );
    expect(Math.round(openVal)).toBe(-200);

    // Close credit vertical for $0.50 debit -> realized P&L = +$150, collateral released
    const closing = await repo.createOrder({
      userId: "u1",
      orderRef: "credit-close-1",
      kind: "combo",
      symbol: "SPY",
      structure: "risk-reducing",
      side: "COMBO",
      quantity: 1,
      limitPrice: 0.5,
      legs: [
        { expiry: "20270115", strike: 500, right: "P", side: "BUY", ratio: 1 },
        { expiry: "20270115", strike: 490, right: "P", side: "SELL", ratio: 1 },
      ],
      label: "SPY credit close",
      maxLoss: null,
      collateralDelta: -1000,
      fillImmediately: false,
    });
    const closed = await repo.fillOrder({
      userId: "u1",
      orderId: closing.order.id,
      fillPrice: 0.5,
    });
    expect(closed.fill.netCashDelta).toBe(-50);
    expect(closed.fill.realizedPnl).toBe(150);
    expect(closed.fill.label).toContain("SPY combo x1:");
    expect(store.accounts[0]?.cash).toBe(100_150);
    expect(store.accounts[0]?.reservedCollateral).toBe(0);
    expect(store.positions).toHaveLength(0);
  });

  it("handles debit vertical open and fill validation errors", async () => {
    let seq = 0;
    const { db, store } = createFakeDb();
    const repo = createPaperOrdersRepository(db, {
      now: () => NOW,
      generateId: () => `d-${++seq}`,
    });

    const debit = await repo.createOrder({
      userId: "u1",
      orderRef: "debit-1",
      kind: "combo",
      symbol: "QQQ",
      structure: "debit-vertical",
      side: "COMBO",
      quantity: 1,
      limitPrice: 3.0,
      legs: [
        { expiry: "20270115", strike: 400, right: "C", side: "BUY", ratio: 1 },
        { expiry: "20270115", strike: 410, right: "C", side: "SELL", ratio: 1 },
      ],
      label: "QQQ debit vertical",
      maxLoss: 300,
      collateralDelta: 0,
      fillImmediately: true,
    });
    expect(debit.fill?.netCashDelta).toBe(-300);
    const openVal = store.positions.reduce(
      (sum, p) => sum + p.quantity * p.avgPrice * 100,
      0
    );
    expect(Math.round(openVal)).toBe(300);

    // Opposite leg conflict on opening order
    await expect(
      repo.createOrder({
        userId: "u1",
        orderRef: "conflict-leg",
        kind: "single",
        symbol: "QQQ",
        structure: "long-option",
        side: "BUY",
        quantity: 2,
        limitPrice: 1.0,
        legs: [
          {
            expiry: "20270115",
            strike: 410,
            right: "C",
            side: "BUY",
            ratio: 1,
          },
        ],
        label: "QQQ 410C BUY",
        maxLoss: 100,
        collateralDelta: 0,
        fillImmediately: true,
      })
    ).rejects.toThrow(PaperOrderStateError);
  });

  it("cancels working orders, resets account, and enforces all error guards", async () => {
    let seq = 0;
    const { db, store } = createFakeDb();
    const repo = createPaperOrdersRepository(db, {
      now: () => NOW,
      generateId: () => `e-${++seq}`,
    });

    // Fill missing account / missing order
    await expect(
      repo.fillOrder({ userId: "u1", orderId: "missing" })
    ).rejects.toThrow(PaperOrderNotFoundError);
    await expect(repo.cancelOrder("u1", "missing")).rejects.toThrow(
      PaperOrderNotFoundError
    );

    // Create working order and cancel it
    const w = await repo.createOrder({
      userId: "u1",
      orderRef: "dup-ref",
      kind: "single",
      symbol: "SPY",
      structure: "long-option",
      side: "BUY",
      quantity: 1,
      limitPrice: 2.0,
      legs: [
        { expiry: "20270115", strike: 500, right: "C", side: "BUY", ratio: 1 },
      ],
      label: "SPY working",
      maxLoss: 200,
      collateralDelta: 0,
      fillImmediately: false,
    });

    // Duplicate orderRef -> DatabaseConflictError
    await expect(
      repo.createOrder({
        userId: "u1",
        orderRef: "dup-ref",
        kind: "single",
        symbol: "SPY",
        structure: "long-option",
        side: "BUY",
        quantity: 1,
        limitPrice: 2.0,
        legs: [
          {
            expiry: "20270115",
            strike: 500,
            right: "C",
            side: "BUY",
            ratio: 1,
          },
        ],
        label: "SPY dup",
        maxLoss: 200,
        collateralDelta: 0,
        fillImmediately: false,
      })
    ).rejects.toThrow(DatabaseConflictError);

    // Fill order not found when account exists
    store.hideOrders = true;
    await expect(
      repo.fillOrder({ userId: "u1", orderId: "unknown-id" })
    ).rejects.toThrow(PaperOrderNotFoundError);
    store.hideOrders = false;

    // Invalid fill prices on working single & combo
    await expect(
      repo.fillOrder({
        userId: "u1",
        orderId: w.order.id,
        fillPrice: Number.NaN,
      })
    ).rejects.toThrow(InvalidRepositoryInputError);
    await expect(
      repo.fillOrder({ userId: "u1", orderId: w.order.id, fillPrice: 0 })
    ).rejects.toThrow(InvalidRepositoryInputError);

    // Cancel working order, then reject re-cancel and fill of cancelled order
    const cancelled = await repo.cancelOrder("u1", w.order.id);
    expect(cancelled.status).toBe("cancelled");
    await expect(repo.cancelOrder("u1", w.order.id)).rejects.toThrow(
      PaperOrderStateError
    );
    await expect(
      repo.fillOrder({ userId: "u1", orderId: w.order.id })
    ).rejects.toThrow(PaperOrderStateError);

    // Combo zero fill price error
    const wc = await repo.createOrder({
      userId: "u1",
      orderRef: "combo-zero",
      kind: "combo",
      symbol: "SPY",
      structure: "debit-vertical",
      side: "COMBO",
      quantity: 1,
      limitPrice: 1.0,
      legs: [
        { expiry: "20270115", strike: 500, right: "C", side: "BUY", ratio: 1 },
        { expiry: "20270115", strike: 505, right: "C", side: "SELL", ratio: 1 },
      ],
      label: "SPY combo",
      maxLoss: 100,
      collateralDelta: 0,
      fillImmediately: false,
    });
    await expect(
      repo.fillOrder({ userId: "u1", orderId: wc.order.id, fillPrice: 0 })
    ).rejects.toThrow(InvalidRepositoryInputError);

    // Insufficient buying power on fill
    await expect(
      repo.createOrder({
        userId: "u1",
        orderRef: "too-big",
        kind: "single",
        symbol: "SPY",
        structure: "long-option",
        side: "BUY",
        quantity: 2000,
        limitPrice: 1.0,
        legs: [
          {
            expiry: "20270115",
            strike: 500,
            right: "C",
            side: "BUY",
            ratio: 1,
          },
        ],
        label: "SPY huge",
        maxLoss: 200_000,
        collateralDelta: 0,
        fillImmediately: true,
      })
    ).rejects.toThrow(PaperOrderStateError);

    // Closing sell without held position
    await expect(
      repo.createOrder({
        userId: "u1",
        orderRef: "sell-unheld",
        kind: "single",
        symbol: "SPY",
        structure: "risk-reducing",
        side: "SELL",
        quantity: 1,
        limitPrice: 1.0,
        legs: [
          {
            expiry: "20270115",
            strike: 500,
            right: "C",
            side: "SELL",
            ratio: 1,
          },
        ],
        label: "SPY sell unheld",
        maxLoss: null,
        collateralDelta: 0,
        fillImmediately: true,
      })
    ).rejects.toThrow(PaperOrderStateError);

    // Closing combo without held legs
    await expect(
      repo.createOrder({
        userId: "u1",
        orderRef: "combo-close-unheld",
        kind: "combo",
        symbol: "SPY",
        structure: "risk-reducing",
        side: "COMBO",
        quantity: 1,
        limitPrice: 1.0,
        legs: [
          {
            expiry: "20270115",
            strike: 500,
            right: "C",
            side: "SELL",
            ratio: 1,
          },
          {
            expiry: "20270115",
            strike: 505,
            right: "C",
            side: "BUY",
            ratio: 1,
          },
        ],
        label: "SPY combo close unheld",
        maxLoss: null,
        collateralDelta: 0,
        fillImmediately: true,
      })
    ).rejects.toThrow(PaperOrderStateError);

    // Reset bounds validation and successful reset
    await expect(repo.resetAccount("u1", 500)).rejects.toThrow(
      InvalidRepositoryInputError
    );
    await expect(repo.resetAccount("u1", 20_000_000)).rejects.toThrow(
      InvalidRepositoryInputError
    );
    const reset = await repo.resetAccount("u1", 50_000);
    expect(reset.cash).toBe(50_000);
    expect(reset.startingCash).toBe(50_000);
    expect(reset.reservedCollateral).toBe(0);
    expect(reset.resetCount).toBe(1);
    expect(store.orders).toHaveLength(0);
    expect(store.positions).toHaveLength(0);
    expect(store.fills).toHaveLength(0);
  });

  it("handles unexpected non-23505 insert errors and missing returning rows", async () => {
    const boom = new Error("connection lost");
    const { db: dbErr } = createFakeDb({ failOrderInsertError: boom });
    await expect(
      createPaperOrdersRepository(dbErr).createOrder({
        userId: "u1",
        orderRef: "r1",
        kind: "single",
        symbol: "SPY",
        structure: "long-option",
        side: "BUY",
        quantity: 1,
        limitPrice: 1,
        legs: [
          {
            expiry: "20270115",
            strike: 500,
            right: "C",
            side: "BUY",
            ratio: 1,
          },
        ],
        label: "SPY",
        maxLoss: 100,
        collateralDelta: 0,
        fillImmediately: false,
      })
    ).rejects.toThrow("connection lost");

    for (const mode of [
      "account",
      "orderInsert",
      "orderFill",
      "fillInsert",
      "orderCancel",
      "accountReset",
    ] as const) {
      const fake = createFakeDb({
        suppressReturningOn: mode,
        accounts:
          mode === "account"
            ? []
            : [
                {
                  userId: "u1",
                  accountMode: "paper",
                  startingCash: 100_000,
                  cash: 100_000,
                  reservedCollateral: 0,
                  resetCount: 0,
                  createdAt: NOW,
                  updatedAt: NOW,
                },
              ],
        orders:
          mode === "orderCancel"
            ? [
                {
                  id: "o1",
                  userId: "u1",
                  accountMode: "paper",
                  orderRef: "r-o1",
                  kind: "single",
                  symbol: "SPY",
                  structure: "long-option",
                  side: "BUY",
                  quantity: 1,
                  limitPrice: 1,
                  legsJson: [
                    {
                      expiry: "20270115",
                      strike: 500,
                      right: "C",
                      side: "BUY",
                      ratio: 1,
                    },
                  ],
                  status: "working",
                  fillPrice: null,
                  maxLoss: 100,
                  collateralDelta: 0,
                  createdAt: NOW,
                  updatedAt: NOW,
                },
              ]
            : [],
      });
      const repo = createPaperOrdersRepository(fake.db, {
        now: () => NOW,
        generateId: () => "g1",
      });
      if (mode === "orderCancel") {
        await expect(repo.cancelOrder("u1", "o1")).rejects.toThrow(
          PaperOrderStateError
        );
      } else if (mode === "accountReset") {
        await expect(repo.resetAccount("u1", 100_000)).rejects.toThrow(
          PaperOrderStateError
        );
      } else {
        await expect(
          repo.createOrder({
            userId: "u1",
            orderRef: `r-${mode}`,
            kind: "single",
            symbol: "SPY",
            structure: "long-option",
            side: "BUY",
            quantity: 1,
            limitPrice: 1,
            legs: [
              {
                expiry: "20270115",
                strike: 500,
                right: "C",
                side: "BUY",
                ratio: 1,
              },
            ],
            label: "SPY",
            maxLoss: 100,
            collateralDelta: 0,
            fillImmediately: mode === "orderFill" || mode === "fillInsert",
          })
        ).rejects.toThrow(PaperOrderStateError);
      }
    }
  });

  it("opens a 4-leg iron butterfly NLV-neutrally and computes exact realized P&L on close", async () => {
    let seq = 0;
    const { db, store } = createFakeDb();
    const repo = createPaperOrdersRepository(db, {
      now: () => NOW,
      generateId: () => `fly-${++seq}`,
    });

    const openFly = await repo.createOrder({
      userId: "u1",
      orderRef: "ref-fly-open",
      kind: "combo",
      symbol: "SPX",
      structure: "iron-butterfly",
      side: "COMBO",
      quantity: 1,
      limitPrice: -10.0,
      legs: [
        {
          expiry: "20261221",
          strike: 6000,
          right: "P",
          side: "SELL",
          ratio: 1,
        },
        {
          expiry: "20261221",
          strike: 6000,
          right: "C",
          side: "SELL",
          ratio: 1,
        },
        { expiry: "20261221", strike: 5980, right: "P", side: "BUY", ratio: 1 },
        { expiry: "20261221", strike: 6020, right: "C", side: "BUY", ratio: 1 },
      ],
      label: "SPX 0DTE Fly20 open",
      maxLoss: 1000,
      collateralDelta: 2000,
      fillImmediately: true,
    });
    expect(openFly.fill?.netCashDelta).toBe(1000);
    const flyOpenValue = store.positions.reduce(
      (sum, p) => sum + p.quantity * p.avgPrice * 100,
      0
    );
    expect(flyOpenValue).toBe(-1000);

    const closeFly = await repo.createOrder({
      userId: "u1",
      orderRef: "ref-fly-close",
      kind: "combo",
      symbol: "SPX",
      structure: "risk-reducing",
      side: "COMBO",
      quantity: 1,
      limitPrice: 4.0,
      legs: [
        { expiry: "20261221", strike: 6000, right: "P", side: "BUY", ratio: 1 },
        { expiry: "20261221", strike: 6000, right: "C", side: "BUY", ratio: 1 },
        {
          expiry: "20261221",
          strike: 5980,
          right: "P",
          side: "SELL",
          ratio: 1,
        },
        {
          expiry: "20261221",
          strike: 6020,
          right: "C",
          side: "SELL",
          ratio: 1,
        },
      ],
      label: "SPX 0DTE Fly20 close",
      maxLoss: null,
      collateralDelta: -2000,
      fillImmediately: true,
    });
    expect(closeFly.fill?.netCashDelta).toBe(-400);
    expect(closeFly.fill?.realizedPnl).toBe(600);
    expect(store.positions).toHaveLength(0);
  });
});
