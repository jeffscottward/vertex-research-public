import { oc } from "@orpc/contract";
import { z } from "zod";

// Background collector jobs (collectorJobs.*): fast (<50 ms) async enqueue and status reads
// backed by Postgres collector_jobs. Replaces blocking 170-299 s web HTTP collector sweeps.
// Research only: no order path, no arming, no risk-gate mutations.

export const COLLECTOR_KINDS = [
  "sector_rotation",
  "sector_breadth",
  "flow",
] as const;
export type CollectorKind = (typeof COLLECTOR_KINDS)[number];

export const COLLECTOR_JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
] as const;
export type CollectorJobStatus = (typeof COLLECTOR_JOB_STATUSES)[number];

export const COLLECTOR_JOB_TRIGGERS = ["scheduled", "operator", "api"] as const;
export type CollectorJobTrigger = (typeof COLLECTOR_JOB_TRIGGERS)[number];

export const COLLECTOR_BREADTH_BUDGET_MIN_MS = 30_000;
export const COLLECTOR_BREADTH_BUDGET_MAX_MS = 300_000;

export const CollectorKindSchema = z.enum(COLLECTOR_KINDS);
export const CollectorJobStatusSchema = z.enum(COLLECTOR_JOB_STATUSES);
export const CollectorJobTriggerSchema = z.enum(COLLECTOR_JOB_TRIGGERS);

/** Strict per-collector enqueue input: disallows backfill/override flags over web RPC. */
export const CollectorJobEnqueueInputSchema = z.discriminatedUnion(
  "collector",
  [
    z
      .object({
        chainBreadth: z.boolean().optional(),
        collector: z.literal("sector_rotation"),
      })
      .strict(),
    z
      .object({
        budgetMs: z
          .number()
          .int()
          .min(COLLECTOR_BREADTH_BUDGET_MIN_MS)
          .max(COLLECTOR_BREADTH_BUDGET_MAX_MS)
          .optional(),
        collector: z.literal("sector_breadth"),
      })
      .strict(),
    z
      .object({
        collector: z.literal("flow"),
      })
      .strict(),
  ]
);

export const CollectorJobSchema = z.object({
  collector: CollectorKindSchema,
  createdAt: z.iso.datetime(),
  error: z.string().max(500).nullable(),
  finishedAt: z.iso.datetime().nullable(),
  id: z.string().min(1).max(128),
  requestedBy: z.string().max(200).nullable(),
  result: z.record(z.string(), z.unknown()).nullable(),
  startedAt: z.iso.datetime().nullable(),
  status: CollectorJobStatusSchema,
  trigger: CollectorJobTriggerSchema,
  updatedAt: z.iso.datetime(),
});

export const CollectorJobEnqueueOutputSchema = z.object({
  deduplicated: z.boolean(),
  job: CollectorJobSchema,
});

export const CollectorJobsLatestInputSchema = z
  .object({
    collectors: z
      .array(CollectorKindSchema)
      .min(1)
      .max(COLLECTOR_KINDS.length)
      .optional(),
  })
  .strict();

export const CollectorJobsLatestOutputSchema = z.object({
  jobs: z.object({
    flow: CollectorJobSchema.nullable(),
    sector_breadth: CollectorJobSchema.nullable(),
    sector_rotation: CollectorJobSchema.nullable(),
  }),
});

export const COLLECTOR_JOBS_API_ERRORS = {
  BAD_REQUEST: { message: "Invalid collector job request", status: 400 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  STORAGE_ERROR: {
    message: "Collector job storage request failed; retry",
    status: 503,
  },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

const collectorJobs = oc.errors(COLLECTOR_JOBS_API_ERRORS);
const tags = ["Collector jobs"];

const enqueue = collectorJobs
  .route({
    method: "POST",
    operationId: "collectorJobs.enqueue",
    path: "/collector-jobs/enqueue",
    summary:
      "Queue a background collector run (sector_rotation, sector_breadth, or flow)",
    tags,
  })
  .input(CollectorJobEnqueueInputSchema)
  .output(CollectorJobEnqueueOutputSchema);

const latest = collectorJobs
  .route({
    method: "GET",
    operationId: "collectorJobs.latest",
    path: "/collector-jobs/latest",
    summary:
      "Read the newest background collector job per collector (research only)",
    tags,
  })
  .input(CollectorJobsLatestInputSchema)
  .output(CollectorJobsLatestOutputSchema);

export const collectorJobsContract = {
  enqueue,
  latest,
};

export type CollectorJobEnqueueInput = z.input<
  typeof CollectorJobEnqueueInputSchema
>;
export type CollectorJobEnqueueOutput = z.infer<
  typeof CollectorJobEnqueueOutputSchema
>;
export type CollectorJob = z.infer<typeof CollectorJobSchema>;
export type CollectorJobsLatestInput = z.input<
  typeof CollectorJobsLatestInputSchema
>;
export type CollectorJobsLatestOutput = z.infer<
  typeof CollectorJobsLatestOutputSchema
>;
