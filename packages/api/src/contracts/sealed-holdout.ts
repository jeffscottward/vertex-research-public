import { oc } from "@orpc/contract";
import { z } from "zod";

import { BacktestRecordInputSchema } from "./agent-ops.ts";

// Sealed Final Holdout ledger guard (agentOps.sealedHoldout.*).
// One-shot, tamper-resistant guard preventing holdout peeking during research and
// holdout re-testing after evaluation. Operator-only through requireOperator; read
// keys and read-only agent viewers may call get, getByScope, list and checkWindow.
// Research only: a holdout verdict never authorizes a trade, live order or risk change.

export const SEALED_HOLDOUT_SCOPE_VALUES = ["strategy", "task"] as const;
export const SEALED_HOLDOUT_STATUS_VALUES = [
  "sealed",
  "consumed",
  "completed",
] as const;
export const SEALED_HOLDOUT_VERDICT_VALUES = [
  "passed",
  "failed",
  "inconclusive",
  "abandoned",
] as const;
export const SEALED_HOLDOUT_RESULT_VERDICT_VALUES = [
  "passed",
  "failed",
  "inconclusive",
] as const;
export const SEALED_HOLDOUT_WINDOW_REASON_VALUES = [
  "no_holdout",
  "disjoint_window",
  "sealed_window_blocked",
  "consumed_requires_holdout_record",
  "completed_retest_blocked",
] as const;

export const SEALED_HOLDOUT_LIST_MAX = 200;

const SEALED_HOLDOUT_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SEALED_HOLDOUT_SHA256_PATTERN = /^[0-9a-f]{64}$/;

const isRealCalendarDate = (value: string): boolean => {
  if (value.startsWith("0000-")) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
};

const IdSchema = z.string().trim().min(1).max(128);
const IsoDateSchema = z
  .string()
  .regex(SEALED_HOLDOUT_DATE_PATTERN, { message: "Expected YYYY-MM-DD" })
  .refine(isRealCalendarDate, { message: "Invalid calendar date" });
const Sha256HexSchema = z.string().regex(SEALED_HOLDOUT_SHA256_PATTERN, {
  message: "Expected 64-character lowercase SHA-256 hex digest",
});
const OptionalNotesSchema = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .nullable()
  .optional();

export const SealedHoldoutScopeSchema = z.enum(SEALED_HOLDOUT_SCOPE_VALUES);
export const SealedHoldoutStatusSchema = z.enum(SEALED_HOLDOUT_STATUS_VALUES);
export const SealedHoldoutVerdictSchema = z.enum(SEALED_HOLDOUT_VERDICT_VALUES);
export const SealedHoldoutResultVerdictSchema = z.enum(
  SEALED_HOLDOUT_RESULT_VERDICT_VALUES
);
export const SealedHoldoutWindowReasonSchema = z.enum(
  SEALED_HOLDOUT_WINDOW_REASON_VALUES
);

export const SealedHoldoutSchema = z.object({
  id: z.string().min(1),
  scope: SealedHoldoutScopeSchema,
  scopeKey: z.string().min(1),
  strategyId: z.string().nullable(),
  taskId: z.string().nullable(),
  instruments: z.string().min(1),
  dataSource: z.string().min(1),
  holdoutStart: z.string(),
  holdoutEnd: z.string(),
  status: SealedHoldoutStatusSchema,
  sealedAt: z.date(),
  sealedBy: z.string().min(1),
  sealNotes: z.string().nullable(),
  specHash: z.string().nullable(),
  trialCountAtConsume: z.number().int().nonnegative().nullable(),
  consumedAt: z.date().nullable(),
  consumedBy: z.string().nullable(),
  consumedByTaskId: z.string().nullable(),
  consumeNotes: z.string().nullable(),
  resultBacktestId: z.string().nullable(),
  verdict: SealedHoldoutVerdictSchema.nullable(),
  verdictSummary: z.string().nullable(),
  completedAt: z.date().nullable(),
});

export const SealedHoldoutSealInputSchema = z
  .object({
    scope: SealedHoldoutScopeSchema,
    scopeKey: IdSchema,
    instruments: z.string().trim().min(1).max(500),
    dataSource: z.string().trim().min(1).max(300),
    holdoutStart: IsoDateSchema,
    holdoutEnd: IsoDateSchema,
    sealNotes: OptionalNotesSchema,
  })
  .strict()
  .refine((input) => input.holdoutEnd > input.holdoutStart, {
    message: "holdoutEnd must be strictly after holdoutStart",
    path: ["holdoutEnd"],
  });

export const SealedHoldoutConsumeInputSchema = z
  .object({
    id: IdSchema,
    specHash: Sha256HexSchema,
    consumedByTaskId: IdSchema.nullable().optional(),
    consumeNotes: OptionalNotesSchema,
  })
  .strict();

export const SealedHoldoutRecordResultInputSchema = z
  .object({
    id: IdSchema,
    verdict: SealedHoldoutResultVerdictSchema,
    verdictSummary: OptionalNotesSchema,
    backtest: BacktestRecordInputSchema,
  })
  .strict();

export const SealedHoldoutRecordResultOutputSchema = z.object({
  holdout: SealedHoldoutSchema,
  backtestId: z.string().min(1),
});

export const SealedHoldoutAbandonInputSchema = z
  .object({
    id: IdSchema,
    verdictSummary: z.string().trim().min(1).max(2000),
  })
  .strict();

export const SealedHoldoutGetInputSchema = z.object({ id: IdSchema }).strict();
export const SealedHoldoutGetOutputSchema = z.object({
  holdout: SealedHoldoutSchema,
});

export const SealedHoldoutGetByScopeInputSchema = z
  .object({
    scope: SealedHoldoutScopeSchema,
    scopeKey: IdSchema,
  })
  .strict();

export const SealedHoldoutGetByScopeOutputSchema = z.object({
  holdout: SealedHoldoutSchema.nullable(),
});

export const SealedHoldoutListInputSchema = z
  .object({
    scope: SealedHoldoutScopeSchema.optional(),
    status: SealedHoldoutStatusSchema.optional(),
    limit: z.number().int().min(1).max(SEALED_HOLDOUT_LIST_MAX).optional(),
  })
  .strict();

export const SealedHoldoutListOutputSchema = z.object({
  holdouts: z.array(SealedHoldoutSchema),
});

export const SealedHoldoutCheckWindowInputSchema = z
  .object({
    scope: SealedHoldoutScopeSchema,
    scopeKey: IdSchema,
    periodStart: IsoDateSchema,
    periodEnd: IsoDateSchema,
  })
  .strict()
  .refine((input) => input.periodEnd >= input.periodStart, {
    message: "periodEnd must not precede periodStart",
    path: ["periodEnd"],
  });

export const SealedHoldoutCheckWindowOutputSchema = z.object({
  allowed: z.boolean(),
  reason: SealedHoldoutWindowReasonSchema,
  holdout: SealedHoldoutSchema.nullable(),
});

export const SEALED_HOLDOUT_API_ERRORS = {
  UNAUTHORIZED: { status: 401, message: "Authentication required" },
  FORBIDDEN: { status: 403, message: "Operator access required" },
  NOT_FOUND: { status: 404, message: "Sealed holdout record not found" },
  VALIDATION_ERROR: { status: 422, message: "Invalid sealed holdout input" },
  HOLDOUT_ALREADY_SEALED: {
    status: 409,
    message: "A sealed final holdout already exists for this scope",
  },
  HOLDOUT_CONTAMINATED: {
    status: 409,
    message:
      "Cannot seal holdout window: prior backtests already overlap those dates",
  },
  HOLDOUT_ALREADY_CONSUMED: {
    status: 409,
    message:
      "Sealed final holdout has already been consumed and cannot be re-tested",
  },
  HOLDOUT_NOT_CONSUMED: {
    status: 409,
    message:
      "Sealed final holdout must be in consumed state before recording a final outcome",
  },
  HOLDOUT_WINDOW_BLOCKED: {
    status: 409,
    message: "Backtest window overlaps a sealed or completed final holdout",
  },
  STORAGE_ERROR: {
    status: 503,
    message: "Sealed holdout storage request failed",
  },
} as const;

const sealedHoldout = oc.errors(SEALED_HOLDOUT_API_ERRORS);

const seal = sealedHoldout
  .route({
    method: "POST",
    path: "/agent-ops/sealed-holdout/seal",
    operationId: "agentOps.sealedHoldout.seal",
    summary:
      "Pre-register a one-shot Sealed Final Holdout window for a strategy or ledger task",
    tags: ["Agent operations"],
  })
  .input(SealedHoldoutSealInputSchema)
  .output(SealedHoldoutSchema);

const consume = sealedHoldout
  .route({
    method: "POST",
    path: "/agent-ops/sealed-holdout/{id}/consume",
    operationId: "agentOps.sealedHoldout.consume",
    summary:
      "Irreversibly consume a sealed final holdout once for a frozen strategy spec hash",
    tags: ["Agent operations"],
  })
  .input(SealedHoldoutConsumeInputSchema)
  .output(SealedHoldoutSchema);

const recordResult = sealedHoldout
  .route({
    method: "POST",
    path: "/agent-ops/sealed-holdout/{id}/result",
    operationId: "agentOps.sealedHoldout.recordResult",
    summary:
      "Atomically record the single final holdout backtest result and permanently close the holdout",
    tags: ["Agent operations"],
  })
  .input(SealedHoldoutRecordResultInputSchema)
  .output(SealedHoldoutRecordResultOutputSchema);

const abandon = sealedHoldout
  .route({
    method: "POST",
    path: "/agent-ops/sealed-holdout/{id}/abandon",
    operationId: "agentOps.sealedHoldout.abandon",
    summary:
      "Permanently close a consumed final holdout as abandoned when evaluation did not produce a valid result",
    tags: ["Agent operations"],
  })
  .input(SealedHoldoutAbandonInputSchema)
  .output(SealedHoldoutSchema);

const get = sealedHoldout
  .route({
    method: "GET",
    path: "/agent-ops/sealed-holdout/{id}",
    operationId: "agentOps.sealedHoldout.get",
    summary: "Read one sealed final holdout ledger record by id",
    tags: ["Agent operations"],
  })
  .input(SealedHoldoutGetInputSchema)
  .output(SealedHoldoutGetOutputSchema);

const getByScope = sealedHoldout
  .route({
    method: "GET",
    path: "/agent-ops/sealed-holdout/scope/{scope}/{scopeKey}",
    operationId: "agentOps.sealedHoldout.getByScope",
    summary:
      "Read the sealed final holdout record for a strategy or ledger task",
    tags: ["Agent operations"],
  })
  .input(SealedHoldoutGetByScopeInputSchema)
  .output(SealedHoldoutGetByScopeOutputSchema);

const list = sealedHoldout
  .route({
    method: "GET",
    path: "/agent-ops/sealed-holdout",
    operationId: "agentOps.sealedHoldout.list",
    summary: "List sealed final holdout ledger records",
    tags: ["Agent operations"],
  })
  .input(SealedHoldoutListInputSchema)
  .output(SealedHoldoutListOutputSchema);

const checkWindow = sealedHoldout
  .route({
    method: "GET",
    path: "/agent-ops/sealed-holdout/check-window",
    operationId: "agentOps.sealedHoldout.checkWindow",
    summary:
      "Preflight-check whether a candidate backtest date range is allowed under the sealed holdout ledger",
    tags: ["Agent operations"],
  })
  .input(SealedHoldoutCheckWindowInputSchema)
  .output(SealedHoldoutCheckWindowOutputSchema);

export const sealedHoldoutContract = {
  seal,
  consume,
  recordResult,
  abandon,
  get,
  getByScope,
  list,
  checkWindow,
};

export type SealedHoldoutOutput = z.infer<typeof SealedHoldoutSchema>;
export type SealedHoldoutCheckWindowOutput = z.infer<
  typeof SealedHoldoutCheckWindowOutputSchema
>;
