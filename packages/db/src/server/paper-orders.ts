import { and, desc, eq } from "drizzle-orm";

import {
  PAPER_ACCOUNT_DEFAULT_CASH,
  PAPER_ACCOUNT_MAX_CASH,
  PAPER_ACCOUNT_MIN_CASH,
  type PaperOrderKind,
  type PaperOrderLegRow,
  type PaperOrderSide,
  type PaperOrderStatus,
  type VertexPaperAccountRow,
  type VertexPaperFillRow,
  type VertexPaperOrderRow,
  type VertexPaperPositionRow,
  vertexPaperAccounts,
  vertexPaperFills,
  vertexPaperOrders,
  vertexPaperPositions,
} from "../schema/index.ts";
import { type DatabaseExecutor, withTransaction } from "./client.ts";
import {
  DatabaseConflictError,
  databaseErrorDetails,
  InvalidRepositoryInputError,
  type RepositoryDependencies,
  requireNonBlank,
} from "./repository-errors.ts";

const CONTRACT_MULTIPLIER = 100;
const HISTORY_LIMIT = 100;
const BUYING_POWER_EPSILON = 1e-6;

const round2 = (value: number): number => Math.round(value * 100) / 100;
const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

export class PaperOrderNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaperOrderNotFoundError";
  }
}

export class PaperOrderStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaperOrderStateError";
  }
}

export interface PaperAccountRecord {
  readonly userId: string;
  readonly accountMode: "paper";
  readonly startingCash: number;
  readonly cash: number;
  readonly reservedCollateral: number;
  readonly resetCount: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface PaperOrderRecord {
  readonly id: string;
  readonly userId: string;
  readonly accountMode: "paper";
  readonly orderRef: string;
  readonly kind: PaperOrderKind;
  readonly symbol: string;
  readonly structure: string;
  readonly side: PaperOrderSide;
  readonly quantity: number;
  readonly limitPrice: number;
  readonly legs: readonly PaperOrderLegRow[];
  readonly status: PaperOrderStatus;
  readonly fillPrice: number | null;
  readonly maxLoss: number | null;
  readonly collateralDelta: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface PaperPositionRecord {
  readonly id: string;
  readonly userId: string;
  readonly accountMode: "paper";
  readonly symbol: string;
  readonly expiry: string;
  readonly strike: number;
  readonly right: "C" | "P";
  readonly quantity: number;
  readonly avgPrice: number;
  readonly updatedAt: Date;
}

export interface PaperFillRecord {
  readonly id: string;
  readonly userId: string;
  readonly orderId: string;
  readonly accountMode: "paper";
  readonly symbol: string;
  readonly label: string;
  readonly kind: PaperOrderKind;
  readonly quantity: number;
  readonly fillPrice: number;
  readonly netCashDelta: number;
  readonly realizedPnl: number | null;
  readonly filledAt: Date;
}

export interface PaperLedgerState {
  readonly account: PaperAccountRecord;
  readonly orders: readonly PaperOrderRecord[];
  readonly positions: readonly PaperPositionRecord[];
  readonly fills: readonly PaperFillRecord[];
}

export interface CreatePaperOrderInput {
  readonly userId: string;
  readonly orderRef: string;
  readonly kind: PaperOrderKind;
  readonly symbol: string;
  readonly structure: string;
  readonly side: PaperOrderSide;
  readonly quantity: number;
  readonly limitPrice: number;
  readonly legs: readonly PaperOrderLegRow[];
  readonly label: string;
  readonly maxLoss: number | null;
  readonly collateralDelta: number;
  readonly fillImmediately: boolean;
}

export interface CreatePaperOrderResult {
  readonly order: PaperOrderRecord;
  readonly fill: PaperFillRecord | null;
}

export interface FillPaperOrderInput {
  readonly userId: string;
  readonly orderId: string;
  readonly fillPrice?: number;
  readonly label?: string;
}

export interface FillPaperOrderResult {
  readonly order: PaperOrderRecord;
  readonly fill: PaperFillRecord;
}

export interface PaperOrdersRepository {
  readonly getState: (userId: string) => Promise<PaperLedgerState>;
  readonly createOrder: (
    input: CreatePaperOrderInput
  ) => Promise<CreatePaperOrderResult>;
  readonly fillOrder: (
    input: FillPaperOrderInput
  ) => Promise<FillPaperOrderResult>;
  readonly cancelOrder: (
    userId: string,
    orderId: string
  ) => Promise<PaperOrderRecord>;
  readonly resetAccount: (
    userId: string,
    startingCash: number
  ) => Promise<PaperAccountRecord>;
}

const mapAccount = (row: VertexPaperAccountRow): PaperAccountRecord => ({
  userId: row.userId,
  accountMode: "paper",
  startingCash: row.startingCash,
  cash: row.cash,
  reservedCollateral: row.reservedCollateral,
  resetCount: row.resetCount,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const mapOrder = (row: VertexPaperOrderRow): PaperOrderRecord => ({
  id: row.id,
  userId: row.userId,
  accountMode: "paper",
  orderRef: row.orderRef,
  kind: row.kind,
  symbol: row.symbol,
  structure: row.structure,
  side: row.side,
  quantity: row.quantity,
  limitPrice: row.limitPrice,
  legs: row.legsJson,
  status: row.status,
  fillPrice: row.fillPrice,
  maxLoss: row.maxLoss,
  collateralDelta: row.collateralDelta,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const mapPosition = (row: VertexPaperPositionRow): PaperPositionRecord => ({
  id: row.id,
  userId: row.userId,
  accountMode: "paper",
  symbol: row.symbol,
  expiry: row.expiry,
  strike: row.strike,
  right: row.right,
  quantity: row.quantity,
  avgPrice: row.avgPrice,
  updatedAt: row.updatedAt,
});

const mapFill = (row: VertexPaperFillRow): PaperFillRecord => ({
  id: row.id,
  userId: row.userId,
  orderId: row.orderId,
  accountMode: "paper",
  symbol: row.symbol,
  label: row.label,
  kind: row.kind,
  quantity: row.quantity,
  fillPrice: row.fillPrice,
  netCashDelta: row.netCashDelta,
  realizedPnl: row.realizedPnl,
  filledAt: row.filledAt,
});

const defaultOrderLabel = (order: VertexPaperOrderRow): string => {
  const first = order.legsJson[0];
  if (order.kind === "single" && first !== undefined) {
    return `${order.symbol} ${first.expiry} ${first.strike}${first.right} ${order.side} x${order.quantity}`;
  }
  const legs = order.legsJson
    .map((l) => `${l.side} ${l.expiry} ${l.strike}${l.right}`)
    .join(" / ");
  return `${order.symbol} combo x${order.quantity}: ${legs}`;
};

// Allocates positive leg average prices for an opening combo (2-leg or balanced 4-leg) so that
// sum(signedLegQty * legPrice * 100) equals fillPrice * quantity * 100 (NLV-neutral at entry).
const openingLegPrice = (
  kind: PaperOrderKind,
  side: "BUY" | "SELL",
  fillPrice: number,
  legCount = 2
): number => {
  if (kind === "single") return round4(Math.abs(fillPrice));
  const pairs = Math.max(1, legCount / 2);
  const absNetPerPair = Math.abs(fillPrice) / pairs;
  const base = round4(Math.max(0.01, absNetPerPair * 0.25));
  if (fillPrice >= 0) {
    return side === "BUY" ? round4(base + absNetPerPair) : base;
  }
  return side === "SELL" ? round4(base + absNetPerPair) : base;
};

const validateFillPrice = (
  order: VertexPaperOrderRow,
  fillPrice: number
): void => {
  if (order.status !== "working") {
    throw new PaperOrderStateError(
      `Paper order ${order.id} is already ${order.status}.`
    );
  }
  if (!Number.isFinite(fillPrice)) {
    throw new InvalidRepositoryInputError("fillPrice must be finite");
  }
  if (order.kind === "single" && !(fillPrice > 0)) {
    throw new InvalidRepositoryInputError(
      "Single-leg fill price must be positive"
    );
  }
  if (order.kind === "combo" && fillPrice === 0) {
    throw new InvalidRepositoryInputError("Combo fill price must not be zero");
  }
};

const computeNetCashDelta = (
  order: VertexPaperOrderRow,
  fillPrice: number
): number =>
  order.kind === "single"
    ? round2(
        (order.side === "SELL" ? 1 : -1) *
          fillPrice *
          order.quantity *
          CONTRACT_MULTIPLIER
      )
    : round2(-fillPrice * order.quantity * CONTRACT_MULTIPLIER);

const findPositionForLeg = (
  rows: readonly VertexPaperPositionRow[],
  leg: PaperOrderLegRow
): VertexPaperPositionRow | undefined =>
  rows.find(
    (p) =>
      p.expiry === leg.expiry &&
      p.strike === leg.strike &&
      p.right === leg.right
  );

const isOrderFullyReducing = (
  order: VertexPaperOrderRow,
  existingRows: readonly VertexPaperPositionRow[]
): boolean =>
  order.legsJson.length > 0 &&
  order.legsJson.every((leg) => {
    const delta = (leg.side === "BUY" ? 1 : -1) * leg.ratio * order.quantity;
    const pos = findPositionForLeg(existingRows, leg);
    return (
      pos !== undefined &&
      Math.sign(pos.quantity) !== Math.sign(delta) &&
      Math.abs(delta) <= Math.abs(pos.quantity)
    );
  });

const applyReducingLeg = async (
  tx: DatabaseExecutor,
  existing: VertexPaperPositionRow,
  signedDelta: number,
  timestamp: Date
): Promise<number> => {
  const closedBasis = -signedDelta * existing.avgPrice * CONTRACT_MULTIPLIER;
  const nextQty = existing.quantity + signedDelta;
  if (nextQty === 0) {
    await tx
      .delete(vertexPaperPositions)
      .where(eq(vertexPaperPositions.id, existing.id));
  } else {
    await tx
      .update(vertexPaperPositions)
      .set({ quantity: nextQty, updatedAt: timestamp })
      .where(eq(vertexPaperPositions.id, existing.id));
  }
  return closedBasis;
};

const applyOpeningLeg = async (
  tx: DatabaseExecutor,
  params: Readonly<{
    existing: VertexPaperPositionRow | undefined;
    fillPrice: number;
    generateId: () => string;
    leg: PaperOrderLegRow;
    order: VertexPaperOrderRow;
    signedDelta: number;
    timestamp: Date;
    userId: string;
  }>
): Promise<void> => {
  const {
    existing,
    fillPrice,
    generateId,
    leg,
    order,
    signedDelta,
    timestamp,
    userId,
  } = params;
  const legPrice = openingLegPrice(
    order.kind,
    leg.side,
    fillPrice,
    order.legsJson.length
  );
  if (existing === undefined) {
    await tx.insert(vertexPaperPositions).values({
      id: generateId(),
      userId,
      accountMode: "paper",
      symbol: order.symbol,
      expiry: leg.expiry,
      strike: leg.strike,
      right: leg.right,
      quantity: signedDelta,
      avgPrice: legPrice,
      updatedAt: timestamp,
    });
    return;
  }
  if (Math.sign(existing.quantity) !== Math.sign(signedDelta)) {
    throw new PaperOrderStateError(
      "Order leg conflicts with an opposite held paper position."
    );
  }
  const nextQty = existing.quantity + signedDelta;
  const totalAbs = Math.abs(existing.quantity) + Math.abs(signedDelta);
  const weighted = round4(
    (Math.abs(existing.quantity) * existing.avgPrice +
      Math.abs(signedDelta) * legPrice) /
      totalAbs
  );
  await tx
    .update(vertexPaperPositions)
    .set({ quantity: nextQty, avgPrice: weighted, updatedAt: timestamp })
    .where(eq(vertexPaperPositions.id, existing.id));
};

const applyOrderLegsInTx = async (
  tx: DatabaseExecutor,
  params: Readonly<{
    allReducing: boolean;
    existingRows: readonly VertexPaperPositionRow[];
    fillPrice: number;
    generateId: () => string;
    order: VertexPaperOrderRow;
    timestamp: Date;
    userId: string;
  }>
): Promise<number> => {
  const {
    allReducing,
    existingRows,
    fillPrice,
    generateId,
    order,
    timestamp,
    userId,
  } = params;
  let closedSignedBasis = 0;
  for (const leg of order.legsJson) {
    const signedDelta =
      (leg.side === "BUY" ? 1 : -1) * leg.ratio * order.quantity;
    const existing = findPositionForLeg(existingRows, leg);
    if (allReducing && existing !== undefined) {
      closedSignedBasis += await applyReducingLeg(
        tx,
        existing,
        signedDelta,
        timestamp
      );
    } else {
      await applyOpeningLeg(tx, {
        existing,
        fillPrice,
        generateId,
        leg,
        order,
        signedDelta,
        timestamp,
        userId,
      });
    }
  }
  return closedSignedBasis;
};

export const createPaperOrdersRepository = (
  database: DatabaseExecutor,
  dependencies: RepositoryDependencies = {}
): PaperOrdersRepository => {
  const now = dependencies.now ?? (() => new Date());
  const generateId = dependencies.generateId ?? (() => crypto.randomUUID());

  const ensureAndLockAccount = async (
    tx: DatabaseExecutor,
    userId: string,
    timestamp: Date
  ): Promise<VertexPaperAccountRow> => {
    await tx
      .insert(vertexPaperAccounts)
      .values({
        userId,
        accountMode: "paper",
        startingCash: PAPER_ACCOUNT_DEFAULT_CASH,
        cash: PAPER_ACCOUNT_DEFAULT_CASH,
        reservedCollateral: 0,
        resetCount: 0,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .onConflictDoNothing();
    const [account] = await tx
      .select()
      .from(vertexPaperAccounts)
      .where(eq(vertexPaperAccounts.userId, userId))
      .for("update");
    if (account === undefined) {
      throw new PaperOrderStateError("Paper account could not be loaded.");
    }
    return account;
  };

  const executeFillInTx = async (
    tx: DatabaseExecutor,
    account: VertexPaperAccountRow,
    order: VertexPaperOrderRow,
    fillPrice: number,
    label: string,
    timestamp: Date
  ): Promise<FillPaperOrderResult> => {
    validateFillPrice(order, fillPrice);
    const netCashDelta = computeNetCashDelta(order, fillPrice);

    const existingRows = await tx
      .select()
      .from(vertexPaperPositions)
      .where(
        and(
          eq(vertexPaperPositions.userId, account.userId),
          eq(vertexPaperPositions.symbol, order.symbol)
        )
      );

    const allReducing = isOrderFullyReducing(order, existingRows);
    if (
      !allReducing &&
      ((order.kind === "single" && order.side === "SELL") ||
        order.structure === "risk-reducing")
    ) {
      throw new PaperOrderStateError(
        "Cannot fill closing order: held paper contracts are insufficient."
      );
    }

    const nextCash = round2(account.cash + netCashDelta);
    const nextReserved = Math.max(
      0,
      round2(account.reservedCollateral + order.collateralDelta)
    );
    if (
      !allReducing &&
      round2(nextCash - nextReserved) < -BUYING_POWER_EPSILON
    ) {
      throw new PaperOrderStateError(
        "Insufficient paper buying power to fill this order."
      );
    }

    const closedSignedBasis = await applyOrderLegsInTx(tx, {
      allReducing,
      existingRows,
      fillPrice,
      generateId,
      order,
      timestamp,
      userId: account.userId,
    });

    const realizedPnl = allReducing
      ? round2(netCashDelta - closedSignedBasis)
      : null;

    await tx
      .update(vertexPaperAccounts)
      .set({
        cash: nextCash,
        reservedCollateral: nextReserved,
        updatedAt: timestamp,
      })
      .where(eq(vertexPaperAccounts.userId, account.userId));

    const [updatedOrder] = await tx
      .update(vertexPaperOrders)
      .set({ status: "filled", fillPrice, updatedAt: timestamp })
      .where(eq(vertexPaperOrders.id, order.id))
      .returning();

    const [fillRow] = await tx
      .insert(vertexPaperFills)
      .values({
        id: generateId(),
        userId: account.userId,
        orderId: order.id,
        accountMode: "paper",
        symbol: order.symbol,
        label,
        kind: order.kind,
        quantity: order.quantity,
        fillPrice,
        netCashDelta,
        realizedPnl,
        filledAt: timestamp,
      })
      .returning();

    if (updatedOrder === undefined || fillRow === undefined) {
      throw new PaperOrderStateError("Paper fill could not be persisted.");
    }

    return { order: mapOrder(updatedOrder), fill: mapFill(fillRow) };
  };

  return {
    getState: async (userId) => {
      requireNonBlank(userId, "userId");
      const [accountRow] = await database
        .select()
        .from(vertexPaperAccounts)
        .where(eq(vertexPaperAccounts.userId, userId));
      if (accountRow === undefined) {
        const timestamp = now();
        return {
          account: {
            userId,
            accountMode: "paper",
            startingCash: PAPER_ACCOUNT_DEFAULT_CASH,
            cash: PAPER_ACCOUNT_DEFAULT_CASH,
            reservedCollateral: 0,
            resetCount: 0,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
          orders: [],
          positions: [],
          fills: [],
        };
      }
      const [orderRows, positionRows, fillRows] = await Promise.all([
        database
          .select()
          .from(vertexPaperOrders)
          .where(eq(vertexPaperOrders.userId, userId))
          .orderBy(desc(vertexPaperOrders.createdAt))
          .limit(HISTORY_LIMIT),
        database
          .select()
          .from(vertexPaperPositions)
          .where(eq(vertexPaperPositions.userId, userId)),
        database
          .select()
          .from(vertexPaperFills)
          .where(eq(vertexPaperFills.userId, userId))
          .orderBy(desc(vertexPaperFills.filledAt))
          .limit(HISTORY_LIMIT),
      ]);
      return {
        account: mapAccount(accountRow),
        orders: orderRows.map(mapOrder),
        positions: positionRows.map(mapPosition),
        fills: fillRows.map(mapFill),
      };
    },

    createOrder: async (input) => {
      requireNonBlank(input.userId, "userId");
      requireNonBlank(input.orderRef, "orderRef");
      requireNonBlank(input.symbol, "symbol");
      const timestamp = now();
      return await withTransaction(database, async (tx) => {
        const account = await ensureAndLockAccount(tx, input.userId, timestamp);
        let inserted: VertexPaperOrderRow | undefined;
        try {
          [inserted] = await tx
            .insert(vertexPaperOrders)
            .values({
              id: generateId(),
              userId: input.userId,
              accountMode: "paper",
              orderRef: input.orderRef,
              kind: input.kind,
              symbol: input.symbol,
              structure: input.structure,
              side: input.side,
              quantity: input.quantity,
              limitPrice: input.limitPrice,
              legsJson: input.legs,
              status: "working",
              fillPrice: null,
              maxLoss: input.maxLoss,
              collateralDelta: input.collateralDelta,
              createdAt: timestamp,
              updatedAt: timestamp,
            })
            .returning();
        } catch (error) {
          if (databaseErrorDetails(error).code === "23505") {
            throw new DatabaseConflictError("paper order");
          }
          throw error;
        }
        if (inserted === undefined) {
          throw new PaperOrderStateError("Paper order could not be created.");
        }
        if (!input.fillImmediately) {
          return { order: mapOrder(inserted), fill: null };
        }
        return await executeFillInTx(
          tx,
          account,
          inserted,
          input.limitPrice,
          input.label,
          timestamp
        );
      });
    },

    fillOrder: async (input) => {
      requireNonBlank(input.userId, "userId");
      requireNonBlank(input.orderId, "orderId");
      const timestamp = now();
      return await withTransaction(database, async (tx) => {
        const [account] = await tx
          .select()
          .from(vertexPaperAccounts)
          .where(eq(vertexPaperAccounts.userId, input.userId))
          .for("update");
        if (account === undefined) {
          throw new PaperOrderNotFoundError("Paper account not found.");
        }
        const [order] = await tx
          .select()
          .from(vertexPaperOrders)
          .where(
            and(
              eq(vertexPaperOrders.id, input.orderId),
              eq(vertexPaperOrders.userId, input.userId)
            )
          );
        if (order === undefined) {
          throw new PaperOrderNotFoundError("Paper order not found.");
        }
        return await executeFillInTx(
          tx,
          account,
          order,
          input.fillPrice ?? order.limitPrice,
          input.label ?? defaultOrderLabel(order),
          timestamp
        );
      });
    },

    cancelOrder: async (userId, orderId) => {
      requireNonBlank(userId, "userId");
      requireNonBlank(orderId, "orderId");
      const timestamp = now();
      return await withTransaction(database, async (tx) => {
        const [order] = await tx
          .select()
          .from(vertexPaperOrders)
          .where(
            and(
              eq(vertexPaperOrders.id, orderId),
              eq(vertexPaperOrders.userId, userId)
            )
          );
        if (order === undefined) {
          throw new PaperOrderNotFoundError("Paper order not found.");
        }
        if (order.status !== "working") {
          throw new PaperOrderStateError(
            `Paper order ${orderId} is already ${order.status}.`
          );
        }
        const [cancelled] = await tx
          .update(vertexPaperOrders)
          .set({ status: "cancelled", updatedAt: timestamp })
          .where(eq(vertexPaperOrders.id, orderId))
          .returning();
        if (cancelled === undefined) {
          throw new PaperOrderStateError("Paper order could not be cancelled.");
        }
        return mapOrder(cancelled);
      });
    },

    resetAccount: async (userId, startingCash) => {
      requireNonBlank(userId, "userId");
      if (
        !Number.isFinite(startingCash) ||
        startingCash < PAPER_ACCOUNT_MIN_CASH ||
        startingCash > PAPER_ACCOUNT_MAX_CASH
      ) {
        throw new InvalidRepositoryInputError(
          `startingCash must be between ${PAPER_ACCOUNT_MIN_CASH} and ${PAPER_ACCOUNT_MAX_CASH}`
        );
      }
      const timestamp = now();
      return await withTransaction(database, async (tx) => {
        const account = await ensureAndLockAccount(tx, userId, timestamp);
        await tx
          .delete(vertexPaperFills)
          .where(eq(vertexPaperFills.userId, userId));
        await tx
          .delete(vertexPaperPositions)
          .where(eq(vertexPaperPositions.userId, userId));
        await tx
          .delete(vertexPaperOrders)
          .where(eq(vertexPaperOrders.userId, userId));
        const [updated] = await tx
          .update(vertexPaperAccounts)
          .set({
            startingCash: round2(startingCash),
            cash: round2(startingCash),
            reservedCollateral: 0,
            resetCount: account.resetCount + 1,
            updatedAt: timestamp,
          })
          .where(eq(vertexPaperAccounts.userId, userId))
          .returning();
        if (updated === undefined) {
          throw new PaperOrderStateError("Paper account could not be reset.");
        }
        return mapAccount(updated);
      });
    },
  };
};
