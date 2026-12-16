import { oc } from "@orpc/contract";
import { z } from "zod";

import {
  expectedComparatorForMetric,
  isValidThresholdForMetric,
} from "../agent-production-alerts.ts";
import {
  ROLLOUT_MAX_OVERRIDES,
  ROLLOUT_MAX_VARIANTS,
  ROLLOUT_TOTAL_WEIGHT_BPS,
  validateRolloutConfig,
} from "../agent-rollouts.ts";

// Operator control-plane contract for agent production alerting, Postgres A/B rollouts,
// parent-to-child steering directives, and accessible long-term agent memory.
// Research/control-plane only: zero live orders, arming, risk limits, or equity share paths.

export const AGENT_ALERT_METRIC_VALUES = [
  "error_rate",
  "p95_latency_ms",
  "outcome_score",
] as const;
export const AGENT_ALERT_COMPARATOR_VALUES = ["gte", "lte"] as const;
export const AGENT_ALERT_PURPOSE_VALUES = [
  "live",
  "backtest",
  "benchmark",
  "imported",
  "all",
] as const;
export const AGENT_ALERT_DELIVERY_STATUS_VALUES = [
  "pending",
  "sent",
  "not-configured",
  "failed",
  "skipped",
] as const;
export const AGENT_ROLLOUT_STATUS_VALUES = [
  "draft",
  "active",
  "paused",
  "archived",
] as const;
export const AGENT_STEERING_KIND_VALUES = [
  "focus",
  "constrain",
  "reprioritize",
  "pause",
  "cancel",
] as const;
export const AGENT_STEERING_STATUS_VALUES = [
  "pending",
  "acknowledged",
  "superseded",
] as const;
export const AGENT_MEMORY_STATUS_VALUES = ["active", "archived"] as const;

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const FRAMEWORK_PATTERN = /^[a-z][a-z0-9_-]{0,39}$/;
const SLUG_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SCOPE_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/;

const IdSchema = z.string().trim().regex(ID_PATTERN);
const FrameworkSchema = z.string().trim().regex(FRAMEWORK_PATTERN);
const SlugSchema = z.string().trim().regex(SLUG_PATTERN);
const ScopeKeySchema = z.string().trim().regex(SCOPE_KEY_PATTERN);

export const AGENT_PRODUCTION_API_ERRORS = {
  CONFLICT: {
    message: "Agent production state conflict",
    status: 409,
  },
  FORBIDDEN: {
    message: "Operator access required",
    status: 403,
  },
  NOT_FOUND: {
    message: "Agent production record not found",
    status: 404,
  },
  STORAGE_ERROR: {
    message:
      "Agent production database query failed; retry after checking PostgreSQL connectivity",
    status: 503,
  },
  UNAUTHORIZED: {
    message: "Authentication required",
    status: 401,
  },
  VALIDATION_ERROR: {
    message: "Invalid agent production input",
    status: 422,
  },
} as const;

export const AgentAlertMetricSchema = z.enum(AGENT_ALERT_METRIC_VALUES);
export const AgentAlertComparatorSchema = z.enum(AGENT_ALERT_COMPARATOR_VALUES);
export const AgentAlertPurposeSchema = z.enum(AGENT_ALERT_PURPOSE_VALUES);
export const AgentAlertDeliveryStatusSchema = z.enum(
  AGENT_ALERT_DELIVERY_STATUS_VALUES
);
export const AgentRolloutStatusSchema = z.enum(AGENT_ROLLOUT_STATUS_VALUES);
export const AgentSteeringKindSchema = z.enum(AGENT_STEERING_KIND_VALUES);
export const AgentSteeringStatusSchema = z.enum(AGENT_STEERING_STATUS_VALUES);
export const AgentMemoryStatusSchema = z.enum(AGENT_MEMORY_STATUS_VALUES);

export const AgentAlertRuleSchema = z.object({
  comparator: AgentAlertComparatorSchema,
  cooldownMinutes: z.number().int(),
  createdAt: z.date(),
  enabled: z.boolean(),
  id: z.string(),
  lastEvaluatedAt: z.date().nullable(),
  lastTriggeredAt: z.date().nullable(),
  metric: AgentAlertMetricSchema,
  minSamples: z.number().int(),
  name: z.string(),
  notifyPhone: z.boolean(),
  purpose: AgentAlertPurposeSchema,
  targetFramework: z.string().nullable(),
  threshold: z.number(),
  updatedAt: z.date(),
  windowMinutes: z.number().int(),
});
export type AgentAlertRuleOutput = z.infer<typeof AgentAlertRuleSchema>;

export const AgentAlertRuleCreateInputSchema = z
  .object({
    comparator: AgentAlertComparatorSchema.optional(),
    cooldownMinutes: z.number().int().min(1).max(1440).default(60),
    enabled: z.boolean().default(true),
    metric: AgentAlertMetricSchema,
    minSamples: z.number().int().min(1).max(1000).default(5),
    name: z.string().trim().min(1).max(120),
    notifyPhone: z.boolean().default(true),
    purpose: AgentAlertPurposeSchema.default("live"),
    targetFramework: FrameworkSchema.nullable().default(null),
    threshold: z.number().finite(),
    windowMinutes: z.number().int().min(5).max(10_080).default(60),
  })
  .strict()
  .superRefine((value, ctx) => {
    const expected = expectedComparatorForMetric(value.metric);
    if (value.comparator !== undefined && value.comparator !== expected) {
      ctx.addIssue({
        code: "custom",
        message: `${value.metric} requires comparator ${expected}`,
        path: ["comparator"],
      });
    }
    if (!isValidThresholdForMetric(value.metric, value.threshold)) {
      ctx.addIssue({
        code: "custom",
        message: `Threshold ${value.threshold} is out of range for ${value.metric}`,
        path: ["threshold"],
      });
    }
  });

export const AgentAlertRuleUpdateInputSchema = z
  .object({
    cooldownMinutes: z.number().int().min(1).max(1440).optional(),
    enabled: z.boolean().optional(),
    id: IdSchema,
    minSamples: z.number().int().min(1).max(1000).optional(),
    name: z.string().trim().min(1).max(120).optional(),
    notifyPhone: z.boolean().optional(),
    purpose: AgentAlertPurposeSchema.optional(),
    targetFramework: FrameworkSchema.nullable().optional(),
    threshold: z.number().finite().optional(),
    windowMinutes: z.number().int().min(5).max(10_080).optional(),
  })
  .strict();

export const AgentAlertEventSchema = z.object({
  acknowledgedAt: z.date().nullable(),
  deliveryStatus: AgentAlertDeliveryStatusSchema,
  firedAt: z.date(),
  firedWindowBucket: z.number().int(),
  id: z.string(),
  metric: AgentAlertMetricSchema,
  observedValue: z.number(),
  ruleId: z.string().nullable(),
  ruleName: z.string(),
  sampleCount: z.number().int(),
  summary: z.string(),
  targetFramework: z.string().nullable(),
  threshold: z.number(),
  windowMinutes: z.number().int(),
});
export type AgentAlertEventOutput = z.infer<typeof AgentAlertEventSchema>;

export const AgentAlertEvaluateResultSchema = z.object({
  evaluatedAt: z.date(),
  evaluatedRules: z.number().int().min(0),
  skippedRules: z.array(
    z.object({
      observedValue: z.number().nullable(),
      reason: z.enum([
        "disabled",
        "insufficient-samples",
        "cooldown",
        "below-threshold",
        "duplicate-window",
      ]),
      ruleId: z.string(),
      sampleCount: z.number().int().min(0),
    })
  ),
  triggeredEvents: z.array(AgentAlertEventSchema),
});
export type AgentAlertEvaluateOutput = z.infer<
  typeof AgentAlertEvaluateResultSchema
>;

export const AgentRolloutVariantSchema = z
  .object({
    model: z.string().trim().min(1).max(200).nullable().optional(),
    name: SlugSchema,
    promptVersion: z.string().trim().min(1).max(64).nullable().optional(),
    toolsetVersion: z.string().trim().min(1).max(64).nullable().optional(),
    weightBps: z.number().int().min(0).max(ROLLOUT_TOTAL_WEIGHT_BPS),
  })
  .strict();
export type AgentRolloutVariantOutput = z.infer<
  typeof AgentRolloutVariantSchema
>;

export const AgentRolloutExperimentSchema = z.object({
  createdAt: z.date(),
  experimentKey: z.string(),
  id: z.string(),
  name: z.string(),
  notes: z.string().nullable(),
  optInOverrides: z.record(z.string(), z.string()),
  status: AgentRolloutStatusSchema,
  targetFramework: z.string(),
  updatedAt: z.date(),
  variants: z.array(AgentRolloutVariantSchema),
});
export type AgentRolloutExperimentOutput = z.infer<
  typeof AgentRolloutExperimentSchema
>;

const utf8JsonByteLength = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;

const QueryBooleanSchema = z.union([
  z.boolean(),
  z.enum(["true", "false"]).transform((value) => value === "true"),
]);

const RolloutOverridesSchema = z
  .record(z.string(), SlugSchema)
  .refine(
    (record) =>
      Object.keys(record).length <= ROLLOUT_MAX_OVERRIDES &&
      utf8JsonByteLength(record) <= 8192,
    {
      message: `At most ${ROLLOUT_MAX_OVERRIDES} opt-in overrides and 8192 JSON bytes`,
    }
  );

export const AgentRolloutCreateInputSchema = z
  .object({
    experimentKey: SlugSchema,
    name: z.string().trim().min(1).max(120),
    notes: z.string().trim().max(1000).nullable().optional(),
    optInOverrides: RolloutOverridesSchema.default({}),
    status: AgentRolloutStatusSchema.default("draft"),
    targetFramework: FrameworkSchema,
    variants: z
      .array(AgentRolloutVariantSchema)
      .min(1)
      .max(ROLLOUT_MAX_VARIANTS),
  })
  .strict()
  .superRefine((value, ctx) => {
    const err = validateRolloutConfig(value.variants, value.optInOverrides);
    if (err !== null) {
      ctx.addIssue({
        code: "custom",
        message: err,
        path: ["variants"],
      });
    }
  });

export const AgentRolloutUpdateInputSchema = z
  .object({
    id: IdSchema,
    name: z.string().trim().min(1).max(120).optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    optInOverrides: RolloutOverridesSchema.optional(),
    status: AgentRolloutStatusSchema.optional(),
    variants: z
      .array(AgentRolloutVariantSchema)
      .min(1)
      .max(ROLLOUT_MAX_VARIANTS)
      .optional(),
  })
  .strict();

export const AgentRolloutAssignmentSchema = z.object({
  bucket: z
    .number()
    .int()
    .min(0)
    .max(ROLLOUT_TOTAL_WEIGHT_BPS - 1),
  experimentKey: z.string(),
  experimentStatus: AgentRolloutStatusSchema,
  matchedOverride: z.boolean(),
  subjectId: z.string(),
  variant: AgentRolloutVariantSchema,
});
export type AgentRolloutAssignmentOutput = z.infer<
  typeof AgentRolloutAssignmentSchema
>;

export const AgentRolloutArmSummarySchema = z.object({
  deltaSuccessRateVsBaseline: z.number().nullable(),
  failedRuns: z.number().int().min(0),
  meanCostUsd: z.number().nullable(),
  p95LatencyMs: z.number().nullable(),
  succeededRuns: z.number().int().min(0),
  successRate: z.number().nullable(),
  totalRuns: z.number().int().min(0),
  variant: z.string(),
  weightBps: z.number().int(),
});
export type AgentRolloutArmSummaryOutput = z.infer<
  typeof AgentRolloutArmSummarySchema
>;

export const AgentSteeringDirectiveSchema = z.object({
  acknowledgedAt: z.date().nullable(),
  acknowledgedBy: z.string().nullable(),
  childRunId: z.string(),
  createdAt: z.date(),
  expiresAt: z.date().nullable(),
  id: z.string(),
  instruction: z.string(),
  issuedBy: z.string(),
  kind: AgentSteeringKindSchema,
  parentRunId: z.string(),
  seq: z.number().int().min(1),
  status: AgentSteeringStatusSchema,
});
export type AgentSteeringDirectiveOutput = z.infer<
  typeof AgentSteeringDirectiveSchema
>;

export const AgentMemoryEntrySchema = z.object({
  confidence: z.number().min(0).max(1),
  createdAt: z.date(),
  createdBy: z.string(),
  entryKey: z.string(),
  expiresAt: z.date().nullable(),
  id: z.string(),
  namespace: z.string(),
  scopeKey: z.string(),
  sourceRunId: z.string().nullable(),
  status: AgentMemoryStatusSchema,
  summary: z.string(),
  tags: z.array(z.string()),
  updatedAt: z.date(),
});
export type AgentMemoryEntryOutput = z.infer<typeof AgentMemoryEntrySchema>;

const base = oc.errors(AGENT_PRODUCTION_API_ERRORS);

export const agentProductionContract = {
  alerts: {
    acknowledgeEvent: base
      .route({
        method: "POST",
        path: "/agent-production/alerts/events/{id}/acknowledge",
        summary: "Acknowledge a fired agent production alert event",
      })
      .input(z.object({ id: IdSchema }).strict())
      .output(z.object({ event: AgentAlertEventSchema })),
    createRule: base
      .route({
        method: "POST",
        path: "/agent-production/alerts/rules",
        summary: "Create an agent production alert rule",
      })
      .input(AgentAlertRuleCreateInputSchema)
      .output(z.object({ rule: AgentAlertRuleSchema })),
    deleteRule: base
      .route({
        method: "DELETE",
        path: "/agent-production/alerts/rules/{id}",
        summary: "Delete an agent production alert rule",
      })
      .input(z.object({ id: IdSchema }).strict())
      .output(z.object({ deleted: z.boolean() })),
    evaluateNow: base
      .route({
        method: "POST",
        path: "/agent-production/alerts/evaluate",
        summary:
          "Evaluate enabled agent alert rules against Postgres agent_model_runs",
      })
      .input(z.object({ ruleId: IdSchema.optional() }).strict().optional())
      .output(AgentAlertEvaluateResultSchema),
    listEvents: base
      .route({
        method: "GET",
        path: "/agent-production/alerts/events",
        summary: "List fired agent production alert events",
      })
      .input(
        z
          .object({
            limit: z.coerce.number().int().min(1).max(100).default(50),
            ruleId: IdSchema.optional(),
            unacknowledgedOnly: QueryBooleanSchema.optional(),
          })
          .strict()
          .optional()
      )
      .output(z.object({ events: z.array(AgentAlertEventSchema) })),
    listRules: base
      .route({
        method: "GET",
        path: "/agent-production/alerts/rules",
        summary: "List agent production alert rules",
      })
      .output(z.object({ rules: z.array(AgentAlertRuleSchema) })),
    updateRule: base
      .route({
        method: "PATCH",
        path: "/agent-production/alerts/rules/{id}",
        summary: "Update an agent production alert rule",
      })
      .input(AgentAlertRuleUpdateInputSchema)
      .output(z.object({ rule: AgentAlertRuleSchema })),
  },
  memory: {
    archive: base
      .route({
        method: "POST",
        path: "/agent-production/memory/{id}/archive",
        summary: "Archive a long-term agent memory entry",
      })
      .input(z.object({ id: IdSchema }).strict())
      .output(z.object({ entry: AgentMemoryEntrySchema })),
    delete: base
      .route({
        method: "DELETE",
        path: "/agent-production/memory/{id}",
        summary: "Delete a long-term agent memory entry",
      })
      .input(z.object({ id: IdSchema }).strict())
      .output(z.object({ deleted: z.boolean() })),
    list: base
      .route({
        method: "GET",
        path: "/agent-production/memory",
        summary: "Search accessible long-term agent memory entries",
      })
      .input(
        z
          .object({
            includeArchived: QueryBooleanSchema.optional(),
            includeExpired: QueryBooleanSchema.optional(),
            limit: z.coerce.number().int().min(1).max(200).default(50),
            namespace: SlugSchema.optional(),
            query: z.string().trim().max(200).optional(),
            scopeKey: ScopeKeySchema.optional(),
            tag: z.string().trim().min(1).max(48).optional(),
          })
          .strict()
          .optional()
      )
      .output(z.object({ entries: z.array(AgentMemoryEntrySchema) })),
    upsert: base
      .route({
        method: "POST",
        path: "/agent-production/memory",
        summary: "Create or update a redacted long-term agent memory entry",
      })
      .input(
        z
          .object({
            confidence: z.number().finite().min(0).max(1).default(1),
            entryKey: IdSchema,
            expiresAt: z.coerce.date().nullable().optional(),
            namespace: SlugSchema,
            scopeKey: ScopeKeySchema,
            sourceRunId: IdSchema.nullable().optional(),
            summary: z.string().trim().min(1).max(2000),
            tags: z
              .array(z.string().trim().min(1).max(48))
              .max(12)
              .refine((tags) => utf8JsonByteLength(tags) <= 1024, {
                message: "Tags JSON must be at most 1024 bytes",
              })
              .default([]),
          })
          .strict()
      )
      .output(z.object({ entry: AgentMemoryEntrySchema })),
  },
  rollouts: {
    assign: base
      .route({
        method: "POST",
        path: "/agent-production/rollouts/assign",
        summary:
          "Resolve active A/B rollout variant for a framework and subject",
      })
      .input(
        z
          .object({
            subjectId: IdSchema,
            targetFramework: FrameworkSchema,
          })
          .strict()
      )
      .output(
        z.object({ assignment: AgentRolloutAssignmentSchema.nullable() })
      ),
    compare: base
      .route({
        method: "GET",
        path: "/agent-production/rollouts/{id}/compare",
        summary:
          "Compare recorded agent_model_runs outcomes across rollout arms",
      })
      .input(
        z
          .object({
            id: IdSchema,
            purpose: AgentAlertPurposeSchema.default("live"),
          })
          .strict()
      )
      .output(
        z.object({
          arms: z.array(AgentRolloutArmSummarySchema),
          experiment: AgentRolloutExperimentSchema,
        })
      ),
    create: base
      .route({
        method: "POST",
        path: "/agent-production/rollouts",
        summary: "Create a Postgres A/B rollout experiment",
      })
      .input(AgentRolloutCreateInputSchema)
      .output(z.object({ experiment: AgentRolloutExperimentSchema })),
    delete: base
      .route({
        method: "DELETE",
        path: "/agent-production/rollouts/{id}",
        summary: "Delete a Postgres A/B rollout experiment",
      })
      .input(z.object({ id: IdSchema }).strict())
      .output(z.object({ deleted: z.boolean() })),
    list: base
      .route({
        method: "GET",
        path: "/agent-production/rollouts",
        summary: "List Postgres A/B rollout experiments",
      })
      .input(
        z
          .object({
            status: AgentRolloutStatusSchema.optional(),
            targetFramework: FrameworkSchema.optional(),
          })
          .strict()
          .optional()
      )
      .output(z.object({ experiments: z.array(AgentRolloutExperimentSchema) })),
    previewAssignment: base
      .route({
        method: "POST",
        path: "/agent-production/rollouts/{id}/preview",
        summary: "Preview deterministic A/B variant assignment for a subject",
      })
      .input(z.object({ id: IdSchema, subjectId: IdSchema }).strict())
      .output(z.object({ assignment: AgentRolloutAssignmentSchema })),
    update: base
      .route({
        method: "PATCH",
        path: "/agent-production/rollouts/{id}",
        summary: "Update a Postgres A/B rollout experiment",
      })
      .input(AgentRolloutUpdateInputSchema)
      .output(z.object({ experiment: AgentRolloutExperimentSchema })),
  },
  steering: {
    acknowledge: base
      .route({
        method: "POST",
        path: "/agent-production/steering/{id}/acknowledge",
        summary: "Acknowledge a pending steering directive",
      })
      .input(
        z
          .object({
            acknowledgedBy: z.string().trim().min(1).max(128).optional(),
            id: IdSchema,
          })
          .strict()
      )
      .output(z.object({ directive: AgentSteeringDirectiveSchema })),
    list: base
      .route({
        method: "GET",
        path: "/agent-production/steering",
        summary: "List parent-to-child steering directives",
      })
      .input(
        z
          .object({
            afterSeq: z.coerce.number().int().min(0).optional(),
            childRunId: IdSchema.optional(),
            includeExpired: QueryBooleanSchema.optional(),
            limit: z.coerce.number().int().min(1).max(200).default(50),
            parentRunId: IdSchema.optional(),
            status: AgentSteeringStatusSchema.optional(),
          })
          .strict()
          .optional()
      )
      .output(z.object({ directives: z.array(AgentSteeringDirectiveSchema) })),
    send: base
      .route({
        method: "POST",
        path: "/agent-production/steering",
        summary: "Send a targeted parent-to-child steering directive",
      })
      .input(
        z
          .object({
            childRunId: IdSchema,
            expiresAt: z.coerce.date().nullable().optional(),
            instruction: z.string().trim().min(1).max(1000),
            kind: AgentSteeringKindSchema,
            parentRunId: IdSchema,
          })
          .strict()
      )
      .output(z.object({ directive: AgentSteeringDirectiveSchema })),
    supersede: base
      .route({
        method: "POST",
        path: "/agent-production/steering/{id}/supersede",
        summary: "Supersede a pending steering directive",
      })
      .input(z.object({ id: IdSchema }).strict())
      .output(z.object({ directive: AgentSteeringDirectiveSchema })),
  },
};
