import { oc } from "@orpc/contract";
import { z } from "zod";

import {
  OBSERVABILITY_DURABLE_ERRORS,
  observabilityDurableContract,
} from "./observability-durable.ts";

// Observability inspection (observability.snapshot) and durable agent assurances
// (observability.recordOutcome, traces.*, watchers.*, evalDataset.*). Snapshot reports per-process
// procedure stats and in-memory chat traces; durable routes and recordOutcome persist redacted
// traces, spans, [0, 1] outcomes, outbox-backed deferred watchers, and curated golden/failure
// evaluation entries in PostgreSQL. Metadata only: no prompt, tool argument, tool result or reply
// text is ever recorded, and attribute values pass secret and account redaction. Operator-only;
// agent viewers and API keys are refused.

export const OBSERVABILITY_TRACE_LIMIT_MAX = 50;
export const OBSERVABILITY_TRACE_LIMIT_DEFAULT = 20;

export const OBSERVABILITY_API_ERRORS = {
  FORBIDDEN: { message: "Forbidden", status: 403 },
  NOT_FOUND: { message: "Trace not found", status: 404 },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

export const OBSERVABILITY_RECORD_OUTCOME_ERRORS = {
  ...OBSERVABILITY_API_ERRORS,
  CONFLICT: OBSERVABILITY_DURABLE_ERRORS.CONFLICT,
  STORAGE_ERROR: OBSERVABILITY_DURABLE_ERRORS.STORAGE_ERROR,
  VALIDATION_ERROR: OBSERVABILITY_DURABLE_ERRORS.VALIDATION_ERROR,
} as const;

export const ObservabilitySnapshotInputSchema = z
  .object({
    traceLimit: z.coerce
      .number()
      .int()
      .min(1)
      .max(OBSERVABILITY_TRACE_LIMIT_MAX)
      .optional(),
  })
  .strict();
export type ObservabilitySnapshotInput = z.infer<
  typeof ObservabilitySnapshotInputSchema
>;

const AttributesSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()])
);

export const ProcedureStatsSchema = z.object({
  name: z.string(),
  count: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  totalMs: z.number().nonnegative(),
  avgMs: z.number().nonnegative(),
  p50Ms: z.number().nonnegative(),
  p95Ms: z.number().nonnegative(),
  maxMs: z.number().nonnegative(),
  lastErrorCode: z.string().nullable(),
  lastSeenAt: z.string(),
});
export type ProcedureStats = z.infer<typeof ProcedureStatsSchema>;

export const ChatSpanSchema = z.object({
  spanId: z.string(),
  parentSpanId: z.string().nullable(),
  kind: z.enum(["prompt", "model", "step", "tool"]),
  name: z.string(),
  startOffsetMs: z.number().nonnegative(),
  durationMs: z.number().nonnegative().nullable(),
  status: z.enum(["ok", "error", "open"]),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  errorCode: z.string().nullable(),
  attributes: AttributesSchema,
});

export const ChatTraceOutcomeStatusSchema = z.enum([
  "pending",
  "scored",
  "expired",
]);

export const ChatTraceOutcomeSchema = z.object({
  status: ChatTraceOutcomeStatusSchema,
  score: z.number().min(0).max(1).nullable(),
  reason: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type ChatTraceOutcomeOutput = z.infer<typeof ChatTraceOutcomeSchema>;

export const ChatTraceSchema = z.object({
  traceId: z.string(),
  sessionId: z.string().nullable(),
  parentTraceId: z.string().nullable(),
  name: z.string(),
  requestId: z.string().nullable(),
  model: z.string().nullable(),
  promptVersion: z.string().nullable(),
  toolsetVersion: z.string().nullable(),
  variant: z.string().nullable(),
  startedAt: z.string(),
  durationMs: z.number().nonnegative().nullable(),
  status: z.enum(["ok", "error", "open"]),
  outcome: ChatTraceOutcomeSchema,
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  errorCode: z.string().nullable(),
  droppedSpans: z.number().int().nonnegative(),
  attributes: AttributesSchema,
  spans: z.array(ChatSpanSchema),
});
export type ChatTraceOutput = z.infer<typeof ChatTraceSchema>;

export const TrajectorySummarySchema = z.object({
  golden: z.number().int().nonnegative(),
  failure: z.number().int().nonnegative(),
  middling: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type TrajectorySummaryOutput = z.infer<typeof TrajectorySummarySchema>;

export const ObservabilitySnapshotSchema = z.object({
  generatedAt: z.string(),
  procedures: z.array(ProcedureStatsSchema),
  chatTraces: z.array(ChatTraceSchema),
  trajectorySummary: TrajectorySummarySchema,
});
export type ObservabilitySnapshot = z.infer<typeof ObservabilitySnapshotSchema>;

export const ObservabilityRecordOutcomeInputSchema = z
  .object({
    traceId: z.string().trim().min(1).max(128),
    status: ChatTraceOutcomeStatusSchema,
    score: z.number().min(0).max(1).nullable().optional(),
    reason: z.string().max(240).nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.status === "scored" &&
      (value.score === undefined || value.score === null)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Scored outcome requires a score between 0 and 1",
        path: ["score"],
      });
    }
  });
export type ObservabilityRecordOutcomeInput = z.infer<
  typeof ObservabilityRecordOutcomeInputSchema
>;

export const ObservabilityRecordOutcomeOutputSchema = z.object({
  recorded: z.literal(true),
  trace: ChatTraceSchema,
});
export type ObservabilityRecordOutcomeOutput = z.infer<
  typeof ObservabilityRecordOutcomeOutputSchema
>;

const snapshot = oc
  .errors(OBSERVABILITY_API_ERRORS)
  .route({
    method: "GET",
    operationId: "observability.snapshot",
    path: "/observability/snapshot",
    summary:
      "Procedure latency and error counts, and recent agent chat traces, measured by this server process (metadata only)",
    tags: ["Observability"],
  })
  .input(ObservabilitySnapshotInputSchema)
  .output(ObservabilitySnapshotSchema);

const recordOutcome = oc
  .errors(OBSERVABILITY_RECORD_OUTCOME_ERRORS)
  .route({
    method: "POST",
    operationId: "observability.recordOutcome",
    path: "/observability/outcomes",
    summary:
      "Attach a non-binary [0, 1] or pending/expired outcome score to an agent chat trace (PostgreSQL primary, mirrored in-process)",
    tags: ["Observability"],
  })
  .input(ObservabilityRecordOutcomeInputSchema)
  .output(ObservabilityRecordOutcomeOutputSchema);

export const observabilityContract = {
  snapshot,
  recordOutcome,
  ...observabilityDurableContract,
};
