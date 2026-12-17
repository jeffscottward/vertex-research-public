// What: Runtime-neutral oRPC sub-contracts and Zod schemas for durable PostgreSQL agent
// trajectories, spans, outbox-backed deferred outcome watchers, and redacted golden/failure
// eval datasets. Merged into observabilityContract.
// Research and observability metadata only; zero trading or order routes.
// Used by: packages/api/src/contracts/observability.ts, packages/api/src/server/observability-durable.ts.
// See: docs/vertex-rebuild/durable-agent-outcomes-design.md.
import { oc } from "@orpc/contract";
import { z } from "zod";

export const DURABLE_API_LIST_LIMIT_MAX = 200;
export const DURABLE_API_DRAIN_LIMIT_MAX = 100;
export const DURABLE_API_TIMEOUT_MAX_MS = 30 * 24 * 60 * 60 * 1000;

export const OBSERVABILITY_DURABLE_ERRORS = {
  CONFLICT: { message: "Conflicting durable outcome state", status: 409 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  NOT_FOUND: {
    message: "Durable trace or dataset entry not found",
    status: 404,
  },
  STORAGE_ERROR: {
    message: "Durable agent outcome database query failed",
    status: 503,
  },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
  VALIDATION_ERROR: { message: "Invalid input", status: 400 },
} as const;

const DurableAttributesSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()])
);

export const DurableChatSpanSchema = z.object({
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
  attributes: DurableAttributesSchema,
});

export const DurableOutcomeStatusSchema = z.enum([
  "pending",
  "scored",
  "expired",
]);

export const DurableChatTraceOutcomeSchema = z.object({
  status: DurableOutcomeStatusSchema,
  score: z.number().min(0).max(1).nullable(),
  reason: z.string().nullable(),
  updatedAt: z.string().nullable(),
});

export const DurableChatTraceSchema = z.object({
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
  outcome: DurableChatTraceOutcomeSchema,
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  errorCode: z.string().nullable(),
  droppedSpans: z.number().int().nonnegative(),
  attributes: DurableAttributesSchema,
  spans: z.array(DurableChatSpanSchema),
});
export type DurableChatTraceOutput = z.infer<typeof DurableChatTraceSchema>;

export const DurableTrajectorySummarySchema = z.object({
  golden: z.number().int().nonnegative(),
  failure: z.number().int().nonnegative(),
  middling: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});

export const DurableVariantSummarySchema = z.object({
  variant: z.string(),
  total: z.number().int().nonnegative(),
  scored: z.number().int().nonnegative(),
  expired: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  meanScore: z.number().min(0).max(1).nullable(),
  minScore: z.number().min(0).max(1).nullable(),
  maxScore: z.number().min(0).max(1).nullable(),
});

export const DurableTracesListInputSchema = z
  .object({
    sessionId: z.string().trim().min(1).max(96).optional(),
    variant: z.string().trim().min(1).max(96).optional(),
    outcomeStatus: DurableOutcomeStatusSchema.optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(DURABLE_API_LIST_LIMIT_MAX)
      .optional(),
  })
  .strict();

export const DurableTracesListOutputSchema = z.object({
  traces: z.array(DurableChatTraceSchema),
  trajectorySummary: DurableTrajectorySummarySchema,
  variantSummaries: z.array(DurableVariantSummarySchema),
});

export const DurableTraceGetInputSchema = z
  .object({
    traceId: z.string().trim().min(1).max(128),
  })
  .strict();

export const DurableTraceGetOutputSchema = z.object({
  trace: DurableChatTraceSchema,
});

export const DurableWatcherStatusSchema = z.enum([
  "open",
  "resolved",
  "expired",
]);

export const DurableWatcherOutputSchema = z.object({
  watcherId: z.string(),
  traceId: z.string(),
  eventType: z.string(),
  registeredAt: z.string(),
  expiresAt: z.string(),
  decayHalfLifeMs: z.number().positive().nullable(),
  absentScore: z.number().min(0).max(1),
  status: DurableWatcherStatusSchema,
  resolvedAt: z.string().nullable(),
  finalScore: z.number().min(0).max(1).nullable(),
  reason: z.string().nullable(),
  outboxEventId: z.string(),
});
export type DurableWatcherOutput = z.infer<typeof DurableWatcherOutputSchema>;

export const DurableWatcherRegisterInputSchema = z
  .object({
    traceId: z.string().trim().min(1).max(128),
    eventType: z.string().trim().min(1).max(96),
    matchKey: z.string().trim().min(1).max(160),
    timeoutMs: z.number().int().min(1).max(DURABLE_API_TIMEOUT_MAX_MS),
    decayHalfLifeMs: z.number().positive().nullable().optional(),
    absentScore: z.number().min(0).max(1).optional(),
    reason: z.string().max(120).nullable().optional(),
  })
  .strict();

export const DurableWatcherRegisterOutputSchema = z.object({
  watcher: DurableWatcherOutputSchema,
});

export const DurableWatchersListInputSchema = z
  .object({
    status: DurableWatcherStatusSchema.optional(),
    traceId: z.string().trim().min(1).max(128).optional(),
    eventType: z.string().trim().min(1).max(96).optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(DURABLE_API_LIST_LIMIT_MAX)
      .optional(),
  })
  .strict();

export const DurableWatchersListOutputSchema = z.object({
  watchers: z.array(DurableWatcherOutputSchema),
});

export const DurableWatcherReceiveEventInputSchema = z
  .object({
    eventType: z.string().trim().min(1).max(96),
    matchKey: z.string().trim().min(1).max(160),
    rawScore: z.number().min(0).max(1),
    occurredAt: z.iso.datetime().optional(),
    reason: z.string().max(120).nullable().optional(),
  })
  .strict();

export const DurableWatcherReceiveEventOutputSchema = z.object({
  resolved: z.array(DurableWatcherOutputSchema),
  expired: z.array(DurableWatcherOutputSchema),
});

export const DurableWatcherDrainInputSchema = z
  .object({
    limit: z.number().int().min(1).max(DURABLE_API_DRAIN_LIMIT_MAX).optional(),
    leaseOwner: z.string().trim().min(1).max(128).optional(),
  })
  .strict();

export const DurableWatcherDrainOutputSchema = z.object({
  claimed: z.number().int().nonnegative(),
  expired: z.number().int().nonnegative(),
  alreadySettled: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  leaseLost: z.number().int().nonnegative(),
});

export const DurableEvalBucketSchema = z.enum(["golden", "failure"]);

export const DurableEvalDatasetEntryOutputSchema = z.object({
  id: z.string(),
  traceId: z.string(),
  bucket: DurableEvalBucketSchema,
  curatedNote: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  trace: DurableChatTraceSchema,
});
export type DurableEvalDatasetEntryOutput = z.infer<
  typeof DurableEvalDatasetEntryOutputSchema
>;

export const DurableEvalDatasetListInputSchema = z
  .object({
    bucket: DurableEvalBucketSchema.optional(),
    agentName: z.string().trim().min(1).max(96).optional(),
    variant: z.string().trim().min(1).max(96).optional(),
    promptVersion: z.string().trim().min(1).max(96).optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(DURABLE_API_LIST_LIMIT_MAX)
      .optional(),
  })
  .strict();

export const DurableEvalDatasetListOutputSchema = z.object({
  entries: z.array(DurableEvalDatasetEntryOutputSchema),
  counts: z.object({
    golden: z.number().int().nonnegative(),
    failure: z.number().int().nonnegative(),
  }),
});

export const DurableEvalDatasetAnnotateInputSchema = z
  .object({
    traceId: z.string().trim().min(1).max(128),
    curatedNote: z.string().max(500).nullable(),
  })
  .strict();

export const DurableEvalDatasetAnnotateOutputSchema = z.object({
  entry: DurableEvalDatasetEntryOutputSchema,
});

export const observabilityDurableContract = {
  traces: {
    list: oc
      .errors(OBSERVABILITY_DURABLE_ERRORS)
      .route({
        method: "GET",
        operationId: "observability.traces.list",
        path: "/observability/traces",
        summary: "List durable PostgreSQL agent traces and outcome summaries",
        tags: ["Observability"],
      })
      .input(DurableTracesListInputSchema)
      .output(DurableTracesListOutputSchema),
    get: oc
      .errors(OBSERVABILITY_DURABLE_ERRORS)
      .route({
        method: "GET",
        operationId: "observability.traces.get",
        path: "/observability/traces/{traceId}",
        summary:
          "Get one durable PostgreSQL agent trace with its ordered spans",
        tags: ["Observability"],
      })
      .input(DurableTraceGetInputSchema)
      .output(DurableTraceGetOutputSchema),
  },
  watchers: {
    register: oc
      .errors(OBSERVABILITY_DURABLE_ERRORS)
      .route({
        method: "POST",
        operationId: "observability.watchers.register",
        path: "/observability/watchers",
        summary:
          "Register an outbox-backed deferred outcome watcher for a durable trace",
        tags: ["Observability"],
      })
      .input(DurableWatcherRegisterInputSchema)
      .output(DurableWatcherRegisterOutputSchema),
    list: oc
      .errors(OBSERVABILITY_DURABLE_ERRORS)
      .route({
        method: "GET",
        operationId: "observability.watchers.list",
        path: "/observability/watchers",
        summary: "List durable deferred outcome watchers",
        tags: ["Observability"],
      })
      .input(DurableWatchersListInputSchema)
      .output(DurableWatchersListOutputSchema),
    receiveEvent: oc
      .errors(OBSERVABILITY_DURABLE_ERRORS)
      .route({
        method: "POST",
        operationId: "observability.watchers.receiveEvent",
        path: "/observability/watchers/events",
        summary:
          "Deliver a deferred outcome event to score matching open watchers with decay",
        tags: ["Observability"],
      })
      .input(DurableWatcherReceiveEventInputSchema)
      .output(DurableWatcherReceiveEventOutputSchema),
    drainDue: oc
      .errors(OBSERVABILITY_DURABLE_ERRORS)
      .route({
        method: "POST",
        operationId: "observability.watchers.drainDue",
        path: "/observability/watchers/drain",
        summary:
          "Run one fenced outbox worker sweep expiring due deferred outcome watchers",
        tags: ["Observability"],
      })
      .input(DurableWatcherDrainInputSchema)
      .output(DurableWatcherDrainOutputSchema),
  },
  evalDataset: {
    list: oc
      .errors(OBSERVABILITY_DURABLE_ERRORS)
      .route({
        method: "GET",
        operationId: "observability.evalDataset.list",
        path: "/observability/eval-dataset",
        summary:
          "List curated golden and failure agent evaluation trajectories",
        tags: ["Observability"],
      })
      .input(DurableEvalDatasetListInputSchema)
      .output(DurableEvalDatasetListOutputSchema),
    annotate: oc
      .errors(OBSERVABILITY_DURABLE_ERRORS)
      .route({
        method: "POST",
        operationId: "observability.evalDataset.annotate",
        path: "/observability/eval-dataset/annotate",
        summary: "Attach or clear a scrubbed curation note on an eval entry",
        tags: ["Observability"],
      })
      .input(DurableEvalDatasetAnnotateInputSchema)
      .output(DurableEvalDatasetAnnotateOutputSchema),
  },
};
