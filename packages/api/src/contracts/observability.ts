import { oc } from "@orpc/contract";
import { z } from "zod";

// Observability inspection (observability.snapshot): what this server process measured since it
// started. Procedure stats come from the oRPC telemetry interceptor (call count, errors, latency);
// chat traces come from the assistant chat tracer (spans for the prompt build, model calls, tool
// steps and tool calls, with token counts and timing). Metadata only: no prompt, tool argument,
// tool result or reply text is ever recorded, and attribute values pass secret and account
// redaction. In-memory and per process (each Worker isolate or Node process has its own); nothing
// is stored in Postgres. Operator-only; agent viewers and API keys are refused.

export const OBSERVABILITY_TRACE_LIMIT_MAX = 50;
export const OBSERVABILITY_TRACE_LIMIT_DEFAULT = 20;

export const OBSERVABILITY_API_ERRORS = {
  FORBIDDEN: { message: "Forbidden", status: 403 },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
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

export const ChatTraceSchema = z.object({
  traceId: z.string(),
  name: z.string(),
  requestId: z.string().nullable(),
  model: z.string().nullable(),
  startedAt: z.string(),
  durationMs: z.number().nonnegative().nullable(),
  status: z.enum(["ok", "error", "open"]),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  errorCode: z.string().nullable(),
  droppedSpans: z.number().int().nonnegative(),
  attributes: AttributesSchema,
  spans: z.array(ChatSpanSchema),
});
export type ChatTraceOutput = z.infer<typeof ChatTraceSchema>;

export const ObservabilitySnapshotSchema = z.object({
  generatedAt: z.string(),
  procedures: z.array(ProcedureStatsSchema),
  chatTraces: z.array(ChatTraceSchema),
});
export type ObservabilitySnapshot = z.infer<typeof ObservabilitySnapshotSchema>;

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

export const observabilityContract = { snapshot };
