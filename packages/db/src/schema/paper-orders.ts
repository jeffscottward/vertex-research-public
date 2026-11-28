import { sql } from "drizzle-orm";
import {
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// Isolated paper-only options trading ledger (LuxAlgo gap P7, docs/vertex-rebuild/paper-trading-ticket.md).
// Every table enforces CHECK (account_mode = 'paper'). No table here connects to live IBKR routing,
// vertexOrders, or nautilusArm.

export const PAPER_ORDER_KINDS = ["single", "combo"] as const;
export type PaperOrderKind = (typeof PAPER_ORDER_KINDS)[number];

export const PAPER_ORDER_SIDES = ["BUY", "SELL", "COMBO"] as const;
export type PaperOrderSide = (typeof PAPER_ORDER_SIDES)[number];

export const PAPER_ORDER_STATUSES = ["working", "filled", "cancelled"] as const;
export type PaperOrderStatus = (typeof PAPER_ORDER_STATUSES)[number];

export const PAPER_OPTION_RIGHTS = ["C", "P"] as const;
export type PaperOptionRight = (typeof PAPER_OPTION_RIGHTS)[number];

export interface PaperOrderLegRow {
  readonly expiry: string;
  readonly ratio: number;
  readonly right: PaperOptionRight;
  readonly side: "BUY" | "SELL";
  readonly strike: number;
}

export const PAPER_ACCOUNT_DEFAULT_CASH = 100_000;
export const PAPER_ACCOUNT_MIN_CASH = 1000;
export const PAPER_ACCOUNT_MAX_CASH = 10_000_000;

export const vertexPaperAccounts = pgTable(
  "vertex_paper_accounts",
  {
    userId: text("user_id").primaryKey(),
    accountMode: text("account_mode").notNull().default("paper"),
    startingCash: doublePrecision("starting_cash")
      .notNull()
      .default(PAPER_ACCOUNT_DEFAULT_CASH),
    cash: doublePrecision("cash").notNull().default(PAPER_ACCOUNT_DEFAULT_CASH),
    reservedCollateral: doublePrecision("reserved_collateral")
      .notNull()
      .default(0),
    resetCount: integer("reset_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "vertex_paper_accounts_mode_check",
      sql`${table.accountMode} = 'paper'`
    ),
    check(
      "vertex_paper_accounts_bounds_check",
      sql`${table.startingCash} >= 1000 and ${table.startingCash} <= 10000000 and ${table.reservedCollateral} >= 0 and ${table.resetCount} >= 0`
    ),
  ]
);

export const vertexPaperOrders = pgTable(
  "vertex_paper_orders",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => vertexPaperAccounts.userId, { onDelete: "cascade" }),
    accountMode: text("account_mode").notNull().default("paper"),
    orderRef: text("order_ref").notNull().unique(),
    kind: text("kind").$type<PaperOrderKind>().notNull(),
    symbol: text("symbol").notNull(),
    structure: text("structure").notNull(),
    side: text("side").$type<PaperOrderSide>().notNull(),
    quantity: integer("quantity").notNull(),
    limitPrice: doublePrecision("limit_price").notNull(),
    legsJson: jsonb("legs_json").$type<readonly PaperOrderLegRow[]>().notNull(),
    status: text("status").$type<PaperOrderStatus>().notNull(),
    fillPrice: doublePrecision("fill_price"),
    maxLoss: doublePrecision("max_loss"),
    collateralDelta: doublePrecision("collateral_delta").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "vertex_paper_orders_mode_check",
      sql`${table.accountMode} = 'paper'`
    ),
    check(
      "vertex_paper_orders_fields_check",
      sql`${table.kind} in ('single', 'combo') and ${table.side} in ('BUY', 'SELL', 'COMBO') and ${table.status} in ('working', 'filled', 'cancelled') and ${table.quantity} > 0`
    ),
    index("vertex_paper_orders_user_created_idx").on(
      table.userId,
      table.createdAt
    ),
  ]
);

export const vertexPaperPositions = pgTable(
  "vertex_paper_positions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => vertexPaperAccounts.userId, { onDelete: "cascade" }),
    accountMode: text("account_mode").notNull().default("paper"),
    symbol: text("symbol").notNull(),
    expiry: text("expiry").notNull(),
    strike: doublePrecision("strike").notNull(),
    right: text("right").$type<PaperOptionRight>().notNull(),
    quantity: integer("quantity").notNull(),
    avgPrice: doublePrecision("avg_price").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "vertex_paper_positions_mode_check",
      sql`${table.accountMode} = 'paper'`
    ),
    check(
      "vertex_paper_positions_fields_check",
      sql`${table.right} in ('C', 'P') and ${table.strike} > 0 and ${table.quantity} <> 0 and ${table.avgPrice} > 0`
    ),
    uniqueIndex("vertex_paper_positions_contract_uidx").on(
      table.userId,
      table.symbol,
      table.expiry,
      table.strike,
      table.right
    ),
  ]
);

export const vertexPaperFills = pgTable(
  "vertex_paper_fills",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => vertexPaperAccounts.userId, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => vertexPaperOrders.id, { onDelete: "cascade" }),
    accountMode: text("account_mode").notNull().default("paper"),
    symbol: text("symbol").notNull(),
    label: text("label").notNull(),
    kind: text("kind").$type<PaperOrderKind>().notNull(),
    quantity: integer("quantity").notNull(),
    fillPrice: doublePrecision("fill_price").notNull(),
    netCashDelta: doublePrecision("net_cash_delta").notNull(),
    realizedPnl: doublePrecision("realized_pnl"),
    filledAt: timestamp("filled_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check("vertex_paper_fills_mode_check", sql`${table.accountMode} = 'paper'`),
    check(
      "vertex_paper_fills_fields_check",
      sql`${table.kind} in ('single', 'combo') and ${table.quantity} > 0`
    ),
    index("vertex_paper_fills_user_filled_idx").on(
      table.userId,
      table.filledAt
    ),
  ]
);

export type VertexPaperAccountRow = typeof vertexPaperAccounts.$inferSelect;
export type VertexPaperOrderRow = typeof vertexPaperOrders.$inferSelect;
export type VertexPaperPositionRow = typeof vertexPaperPositions.$inferSelect;
export type VertexPaperFillRow = typeof vertexPaperFills.$inferSelect;
