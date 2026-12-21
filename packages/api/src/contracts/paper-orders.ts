import { oc } from "@orpc/contract";
import { z } from "zod";

import {
  VertexComboInputSchema,
  VertexComboLegSchema,
  VertexComboReviewSchema,
  VertexOrderInputSchema,
  VertexOrderReviewSchema,
} from "./vertex-orders.ts";

// Isolated paper-only options trading contract (LuxAlgo gap P7).
// Reuses the exact Vertex option/combo input and review schemas while enforcing a strict
// identity: "paper" boundary with zero coupling to the live IBKR bridge or nautilusArm.

export const PAPER_ORDERS_ERRORS = {
  AUDIT_UNAVAILABLE: {
    message: "Paper order audit record could not be written; nothing was saved",
    status: 503,
  },
  CONFIRM_INVALID: {
    message: "Confirmation is missing, expired or does not match the order",
    status: 409,
  },
  CONFLICT: {
    message: "Paper order state conflict or duplicate reference",
    status: 409,
  },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  NOT_CONFIGURED: {
    message: "Paper order service is not configured",
    status: 503,
  },
  NOT_FOUND: { message: "Paper order not found", status: 404 },
  ORDER_REJECTED: { message: "Order rejected by the order rules", status: 422 },
  RATE_LIMITED: { message: "Too many paper order requests", status: 429 },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

export const PaperJevAdvisorySchema = z.object({
  stance: z.enum(["BULLISH", "NEUTRAL", "BEARISH"]).nullable(),
  state: z.enum(["fresh", "stale", "none"]),
});
export type PaperJevAdvisory = z.infer<typeof PaperJevAdvisorySchema>;

export const PaperAccountSummarySchema = z.object({
  buyingPower: z.number(),
  cash: z.number(),
  identity: z.literal("paper"),
  netLiquidation: z.number(),
  openPositionValue: z.number(),
  realizedPnl: z.number(),
  reservedCollateral: z.number(),
  resetCount: z.number().int().min(0),
  startingCash: z.number(),
  valuationNote: z.string(),
});
export type PaperAccountSummary = z.infer<typeof PaperAccountSummarySchema>;

export const PaperOrderRecordSchema = z.object({
  collateralDelta: z.number(),
  createdAt: z.string(),
  fillPrice: z.number().nullable(),
  id: z.string(),
  identity: z.literal("paper"),
  kind: z.enum(["single", "combo"]),
  legs: z.array(VertexComboLegSchema),
  limitPrice: z.number(),
  maxLoss: z.number().nullable(),
  orderRef: z.string(),
  quantity: z.number().int().positive(),
  side: z.enum(["BUY", "SELL", "COMBO"]),
  status: z.enum(["working", "filled", "cancelled"]),
  structure: z.string(),
  symbol: z.string(),
  updatedAt: z.string(),
});
export type PaperOrderRecordOutput = z.infer<typeof PaperOrderRecordSchema>;

export const PaperPositionRecordSchema = z.object({
  avgPrice: z.number().positive(),
  expiry: z.string(),
  id: z.string(),
  identity: z.literal("paper"),
  markValue: z.number(),
  quantity: z.number().int(),
  right: z.enum(["C", "P"]),
  strike: z.number().positive(),
  symbol: z.string(),
  updatedAt: z.string(),
});
export type PaperPositionRecordOutput = z.infer<
  typeof PaperPositionRecordSchema
>;

export const PaperFillRecordSchema = z.object({
  filledAt: z.string(),
  fillPrice: z.number(),
  id: z.string(),
  identity: z.literal("paper"),
  kind: z.enum(["single", "combo"]),
  label: z.string(),
  netCashDelta: z.number(),
  orderId: z.string(),
  quantity: z.number().int().positive(),
  realizedPnl: z.number().nullable(),
  symbol: z.string(),
});
export type PaperFillRecordOutput = z.infer<typeof PaperFillRecordSchema>;

export const PaperOrdersStatusSchema = z.object({
  account: PaperAccountSummarySchema,
  fills: z.array(PaperFillRecordSchema),
  identity: z.literal("paper"),
  orders: z.array(PaperOrderRecordSchema),
  positions: z.array(PaperPositionRecordSchema),
});
export type PaperOrdersStatus = z.infer<typeof PaperOrdersStatusSchema>;

const confirmToken = z.string().min(16).max(4096);

export const PaperSinglePreviewOutputSchema = z.object({
  confirmToken: z.string().nullable(),
  expiresAt: z.string().nullable(),
  identity: z.literal("paper"),
  jevAdvisory: PaperJevAdvisorySchema,
  maxLoss: z.number().nullable(),
  maxLossPct: z.number().nullable(),
  review: VertexOrderReviewSchema,
  structure: z.enum([
    "long-option",
    "debit-vertical",
    "credit-vertical",
    "debit-calendar",
    "iron-butterfly",
    "risk-reducing",
    "rejected",
  ]),
});
export type PaperSinglePreviewOutput = z.infer<
  typeof PaperSinglePreviewOutputSchema
>;

export const PaperSingleSubmitInputSchema = z
  .object({
    confirm: z.literal(true),
    confirmToken,
    fillImmediately: z.boolean().default(true),
    order: VertexOrderInputSchema,
  })
  .strict();
export type PaperSingleSubmitInput = z.infer<
  typeof PaperSingleSubmitInputSchema
>;

export const PaperComboPreviewOutputSchema = z.object({
  confirmToken: z.string().nullable(),
  expiresAt: z.string().nullable(),
  identity: z.literal("paper"),
  jevAdvisory: PaperJevAdvisorySchema,
  maxLoss: z.number().nullable(),
  maxLossPct: z.number().nullable(),
  review: VertexComboReviewSchema,
  structure: z.enum([
    "long-option",
    "debit-vertical",
    "credit-vertical",
    "debit-calendar",
    "iron-butterfly",
    "risk-reducing",
    "rejected",
  ]),
});
export type PaperComboPreviewOutput = z.infer<
  typeof PaperComboPreviewOutputSchema
>;

export const PaperComboSubmitInputSchema = z
  .object({
    confirm: z.literal(true),
    confirmToken,
    fillImmediately: z.boolean().default(true),
    order: VertexComboInputSchema,
  })
  .strict();
export type PaperComboSubmitInput = z.infer<typeof PaperComboSubmitInputSchema>;

export const PaperSubmitResultSchema = z.object({
  fill: PaperFillRecordSchema.nullable(),
  identity: z.literal("paper"),
  message: z.string(),
  order: PaperOrderRecordSchema,
});
export type PaperSubmitResult = z.infer<typeof PaperSubmitResultSchema>;

export const PaperFillInputSchema = z
  .object({
    fillPrice: z.number().finite().min(-100_000).max(100_000).optional(),
    orderId: z.string().min(1).max(80),
  })
  .strict();
export type PaperFillInput = z.infer<typeof PaperFillInputSchema>;

export const PaperCancelInputSchema = z
  .object({
    orderId: z.string().min(1).max(80),
  })
  .strict();
export type PaperCancelInput = z.infer<typeof PaperCancelInputSchema>;

export const PaperCancelResultSchema = z.object({
  identity: z.literal("paper"),
  message: z.string(),
  order: PaperOrderRecordSchema,
});
export type PaperCancelResult = z.infer<typeof PaperCancelResultSchema>;

export const PaperResetInputSchema = z
  .object({
    confirm: z.literal(true),
    startingCash: z
      .number()
      .finite()
      .min(1000)
      .max(10_000_000)
      .default(100_000),
  })
  .strict();
export type PaperResetInput = z.infer<typeof PaperResetInputSchema>;

export const PaperResetResultSchema = z.object({
  account: PaperAccountSummarySchema,
  identity: z.literal("paper"),
  message: z.string(),
});
export type PaperResetResult = z.infer<typeof PaperResetResultSchema>;

const paper = oc.errors(PAPER_ORDERS_ERRORS);
const tags = ["Paper Orders"];

const status = paper
  .route({
    method: "GET",
    operationId: "paperOrders.status",
    path: "/paper-orders/status",
    summary:
      "Read-only snapshot of the isolated paper account, orders, positions and fills",
    tags,
  })
  .input(z.object({}).strict())
  .output(PaperOrdersStatusSchema);

const preview = paper
  .route({
    method: "POST",
    operationId: "paperOrders.preview",
    path: "/paper-orders/preview",
    summary:
      "Check one paper option order against defined-risk rules and issue a paper confirm token",
    tags,
  })
  .input(VertexOrderInputSchema)
  .output(PaperSinglePreviewOutputSchema);

const submit = paper
  .route({
    method: "POST",
    operationId: "paperOrders.submit",
    path: "/paper-orders/submit",
    summary:
      "Record one confirmed single-leg paper option order (optionally filled at limit)",
    tags,
  })
  .input(PaperSingleSubmitInputSchema)
  .output(PaperSubmitResultSchema);

const comboPreview = paper
  .route({
    method: "POST",
    operationId: "paperOrders.comboPreview",
    path: "/paper-orders/combo-preview",
    summary:
      "Check one paper vertical spread open or close and issue a paper confirm token",
    tags,
  })
  .input(VertexComboInputSchema)
  .output(PaperComboPreviewOutputSchema);

const comboSubmit = paper
  .route({
    method: "POST",
    operationId: "paperOrders.comboSubmit",
    path: "/paper-orders/combo-submit",
    summary:
      "Record one confirmed paper vertical spread order (optionally filled at limit)",
    tags,
  })
  .input(PaperComboSubmitInputSchema)
  .output(PaperSubmitResultSchema);

const fill = paper
  .route({
    method: "POST",
    operationId: "paperOrders.fill",
    path: "/paper-orders/fill",
    summary:
      "Simulate filling one working paper order in the PostgreSQL ledger",
    tags,
  })
  .input(PaperFillInputSchema)
  .output(PaperSubmitResultSchema);

const cancel = paper
  .route({
    method: "POST",
    operationId: "paperOrders.cancel",
    path: "/paper-orders/cancel",
    summary: "Cancel one working paper order in the PostgreSQL ledger",
    tags,
  })
  .input(PaperCancelInputSchema)
  .output(PaperCancelResultSchema);

const reset = paper
  .route({
    method: "POST",
    operationId: "paperOrders.reset",
    path: "/paper-orders/reset",
    summary:
      "Reset the user's isolated paper ledger to a clean starting cash balance",
    tags,
  })
  .input(PaperResetInputSchema)
  .output(PaperResetResultSchema);

export const paperOrdersContract = {
  cancel,
  comboPreview,
  comboSubmit,
  fill,
  preview,
  reset,
  status,
  submit,
};
