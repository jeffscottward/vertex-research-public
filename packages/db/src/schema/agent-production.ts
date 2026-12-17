import { sql } from "drizzle-orm";
import {
  boolean,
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

// Agent production controls (docs/vertex-rebuild/agent-alerts-steering-memory-design.md):
// 1. agent_alert_rules & agent_alert_events: operator-configured production alerting rules and fired
//    events for agent error spikes, p95 latency regressions, and outcome-score drops.
// 2. agent_rollout_experiments: Postgres-backed A/B rollout configs with basis-point weights and
//    opt-in subject overrides (at most one active experiment per framework).
// 3. agent_steering_directives: parent-to-child steering directives with advisory-locked monotonic
//    sequence numbers per parent run.
// 4. agent_memory_entries: operator-inspectable, redacted long-term agent memory entries.
// Research/control-plane only: zero live orders, arming, risk limits, or equity share paths.

const utcTimestamp = (name: string) =>
  timestamp(name, { mode: "date", withTimezone: true });

export const AGENT_ALERT_METRICS = [
  "error_rate",
  "p95_latency_ms",
  "outcome_score",
] as const;
export type AgentAlertMetric = (typeof AGENT_ALERT_METRICS)[number];

export const AGENT_ALERT_COMPARATORS = ["gte", "lte"] as const;
export type AgentAlertComparator = (typeof AGENT_ALERT_COMPARATORS)[number];

export const AGENT_ALERT_PURPOSES = [
  "live",
  "backtest",
  "benchmark",
  "imported",
  "all",
] as const;
export type AgentAlertPurpose = (typeof AGENT_ALERT_PURPOSES)[number];

export const AGENT_ALERT_DELIVERY_STATUSES = [
  "pending",
  "sent",
  "not-configured",
  "failed",
  "skipped",
] as const;
export type AgentAlertDeliveryStatus =
  (typeof AGENT_ALERT_DELIVERY_STATUSES)[number];

export const AGENT_ROLLOUT_STATUSES = [
  "draft",
  "active",
  "paused",
  "archived",
] as const;
export type AgentRolloutStatus = (typeof AGENT_ROLLOUT_STATUSES)[number];

export const AGENT_STEERING_KINDS = [
  "focus",
  "constrain",
  "reprioritize",
  "pause",
  "cancel",
] as const;
export type AgentSteeringKind = (typeof AGENT_STEERING_KINDS)[number];

export const AGENT_STEERING_STATUSES = [
  "pending",
  "acknowledged",
  "superseded",
] as const;
export type AgentSteeringStatus = (typeof AGENT_STEERING_STATUSES)[number];

export const AGENT_MEMORY_STATUSES = ["active", "archived"] as const;
export type AgentMemoryStatus = (typeof AGENT_MEMORY_STATUSES)[number];

export interface AgentRolloutVariantRecord {
  readonly model?: string | null | undefined;
  readonly name: string;
  readonly promptVersion?: string | null | undefined;
  readonly toolsetVersion?: string | null | undefined;
  readonly weightBps: number;
}

export const agentAlertRules = pgTable(
  "agent_alert_rules",
  {
    comparator: text("comparator").$type<AgentAlertComparator>().notNull(),
    cooldownMinutes: integer("cooldown_minutes").default(60).notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    id: text("id").primaryKey(),
    lastEvaluatedAt: utcTimestamp("last_evaluated_at"),
    lastTriggeredAt: utcTimestamp("last_triggered_at"),
    metric: text("metric").$type<AgentAlertMetric>().notNull(),
    minSamples: integer("min_samples").default(5).notNull(),
    name: text("name").notNull(),
    notifyPhone: boolean("notify_phone").default(true).notNull(),
    purpose: text("purpose")
      .$type<AgentAlertPurpose>()
      .default("live")
      .notNull(),
    targetFramework: text("target_framework"),
    threshold: doublePrecision("threshold").notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
    windowMinutes: integer("window_minutes").default(60).notNull(),
  },
  (table) => [
    index("agent_alert_rules_enabled_idx").on(
      table.enabled,
      table.updatedAt.desc()
    ),
    check(
      "agent_alert_rules_text_check",
      sql`${table.id} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and char_length(trim(${table.name})) between 1 and 120 and (${table.targetFramework} is null or ${table.targetFramework} ~ '^[a-z][a-z0-9_-]{0,39}$')`
    ),
    check(
      "agent_alert_rules_enum_threshold_check",
      sql`${table.purpose} in ('live', 'backtest', 'benchmark', 'imported', 'all') and ${table.threshold} <> 'NaN'::double precision and ${table.threshold} <> 'Infinity'::double precision and ${table.threshold} <> '-Infinity'::double precision and ((${table.metric} = 'error_rate' and ${table.comparator} = 'gte' and ${table.threshold} > 0 and ${table.threshold} <= 1) or (${table.metric} = 'p95_latency_ms' and ${table.comparator} = 'gte' and ${table.threshold} > 0 and ${table.threshold} <= 3600000) or (${table.metric} = 'outcome_score' and ${table.comparator} = 'lte' and ${table.threshold} >= 0 and ${table.threshold} < 1))`
    ),
    check(
      "agent_alert_rules_bounds_check",
      sql`${table.windowMinutes} between 5 and 10080 and ${table.minSamples} between 1 and 1000 and ${table.cooldownMinutes} between 1 and 1440`
    ),
  ]
);

export type AgentAlertRuleRow = typeof agentAlertRules.$inferSelect;

export const agentAlertEvents = pgTable(
  "agent_alert_events",
  {
    acknowledgedAt: utcTimestamp("acknowledged_at"),
    deliveryStatus: text("delivery_status")
      .$type<AgentAlertDeliveryStatus>()
      .notNull(),
    firedAt: utcTimestamp("fired_at").defaultNow().notNull(),
    firedWindowBucket: integer("fired_window_bucket").notNull(),
    id: text("id").primaryKey(),
    metric: text("metric").$type<AgentAlertMetric>().notNull(),
    observedValue: doublePrecision("observed_value").notNull(),
    ruleId: text("rule_id").references(() => agentAlertRules.id, {
      onDelete: "set null",
    }),
    ruleName: text("rule_name").notNull(),
    sampleCount: integer("sample_count").notNull(),
    summary: text("summary").notNull(),
    targetFramework: text("target_framework"),
    threshold: doublePrecision("threshold").notNull(),
    windowMinutes: integer("window_minutes").notNull(),
  },
  (table) => [
    uniqueIndex("agent_alert_events_rule_bucket_idx")
      .on(table.ruleId, table.firedWindowBucket)
      .where(sql`${table.ruleId} is not null`),
    index("agent_alert_events_fired_idx").on(
      table.firedAt.desc(),
      table.id.desc()
    ),
    check(
      "agent_alert_events_check",
      sql`${table.id} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and char_length(trim(${table.ruleName})) between 1 and 120 and (${table.targetFramework} is null or ${table.targetFramework} ~ '^[a-z][a-z0-9_-]{0,39}$') and ${table.metric} in ('error_rate', 'p95_latency_ms', 'outcome_score') and ${table.deliveryStatus} in ('pending', 'sent', 'not-configured', 'failed', 'skipped') and ${table.sampleCount} >= 1 and ${table.windowMinutes} between 5 and 10080 and ${table.firedWindowBucket} >= 0 and ${table.observedValue} <> 'NaN'::double precision and ${table.threshold} <> 'NaN'::double precision and char_length(trim(${table.summary})) between 1 and 500`
    ),
  ]
);

export type AgentAlertEventRow = typeof agentAlertEvents.$inferSelect;

export const agentRolloutExperiments = pgTable(
  "agent_rollout_experiments",
  {
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    experimentKey: text("experiment_key").notNull(),
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    notes: text("notes"),
    optInOverrides: jsonb("opt_in_overrides")
      .$type<Record<string, string>>()
      .default({})
      .notNull(),
    status: text("status")
      .$type<AgentRolloutStatus>()
      .default("draft")
      .notNull(),
    targetFramework: text("target_framework").notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
    variants: jsonb("variants").$type<AgentRolloutVariantRecord[]>().notNull(),
  },
  (table) => [
    uniqueIndex("agent_rollout_experiments_key_idx").on(table.experimentKey),
    uniqueIndex("agent_rollout_active_framework_idx")
      .on(table.targetFramework)
      .where(sql`${table.status} = 'active'`),
    index("agent_rollout_experiments_framework_status_idx").on(
      table.targetFramework,
      table.status
    ),
    check(
      "agent_rollout_experiments_text_check",
      sql`${table.id} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and ${table.experimentKey} ~ '^[a-z0-9][a-z0-9._-]{0,63}$' and char_length(trim(${table.name})) between 1 and 120 and ${table.targetFramework} ~ '^[a-z][a-z0-9_-]{0,39}$' and ${table.status} in ('draft', 'active', 'paused', 'archived') and (${table.notes} is null or char_length(${table.notes}) <= 1000)`
    ),
    check(
      "agent_rollout_experiments_json_check",
      sql`jsonb_typeof(${table.variants}) = 'array' and jsonb_array_length(${table.variants}) between 1 and 10 and octet_length(${table.variants}::text) <= 8192 and jsonb_typeof(${table.optInOverrides}) = 'object' and octet_length(${table.optInOverrides}::text) <= 8192`
    ),
  ]
);

export type AgentRolloutExperimentRow =
  typeof agentRolloutExperiments.$inferSelect;

export const agentSteeringDirectives = pgTable(
  "agent_steering_directives",
  {
    acknowledgedAt: utcTimestamp("acknowledged_at"),
    acknowledgedBy: text("acknowledged_by"),
    childRunId: text("child_run_id").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    expiresAt: utcTimestamp("expires_at"),
    id: text("id").primaryKey(),
    instruction: text("instruction").notNull(),
    issuedBy: text("issued_by").notNull(),
    kind: text("kind").$type<AgentSteeringKind>().notNull(),
    parentRunId: text("parent_run_id").notNull(),
    seq: integer("seq").notNull(),
    status: text("status")
      .$type<AgentSteeringStatus>()
      .default("pending")
      .notNull(),
  },
  (table) => [
    uniqueIndex("agent_steering_parent_seq_idx").on(
      table.parentRunId,
      table.seq
    ),
    index("agent_steering_poll_idx").on(
      table.parentRunId,
      table.childRunId,
      table.status,
      table.seq
    ),
    check(
      "agent_steering_directives_check",
      sql`${table.id} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and ${table.parentRunId} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and ${table.childRunId} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and ${table.seq} >= 1 and ${table.kind} in ('focus', 'constrain', 'reprioritize', 'pause', 'cancel') and ${table.status} in ('pending', 'acknowledged', 'superseded') and char_length(trim(${table.instruction})) between 1 and 1000 and char_length(trim(${table.issuedBy})) between 1 and 128 and ((${table.status} = 'acknowledged' and ${table.acknowledgedAt} is not null and ${table.acknowledgedBy} is not null and char_length(trim(${table.acknowledgedBy})) between 1 and 128) or (${table.status} <> 'acknowledged' and ${table.acknowledgedAt} is null and ${table.acknowledgedBy} is null))`
    ),
  ]
);

export type AgentSteeringDirectiveRow =
  typeof agentSteeringDirectives.$inferSelect;

export const agentMemoryEntries = pgTable(
  "agent_memory_entries",
  {
    confidence: doublePrecision("confidence").default(1).notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    createdBy: text("created_by").notNull(),
    entryKey: text("entry_key").notNull(),
    expiresAt: utcTimestamp("expires_at"),
    id: text("id").primaryKey(),
    namespace: text("namespace").notNull(),
    scopeKey: text("scope_key").notNull(),
    sourceRunId: text("source_run_id"),
    status: text("status")
      .$type<AgentMemoryStatus>()
      .default("active")
      .notNull(),
    summary: text("summary").notNull(),
    tags: jsonb("tags").$type<string[]>().default([]).notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("agent_memory_entries_key_idx").on(
      table.namespace,
      table.scopeKey,
      table.entryKey
    ),
    index("agent_memory_entries_ns_status_idx").on(
      table.namespace,
      table.status,
      table.updatedAt.desc()
    ),
    index("agent_memory_entries_tags_idx").using("gin", table.tags),
    check(
      "agent_memory_entries_check",
      sql`${table.id} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and ${table.namespace} ~ '^[a-z0-9][a-z0-9._-]{0,63}$' and ${table.scopeKey} ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$' and ${table.entryKey} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and char_length(trim(${table.summary})) between 1 and 2000 and (${table.sourceRunId} is null or ${table.sourceRunId} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$') and ${table.confidence} <> 'NaN'::double precision and ${table.confidence} >= 0 and ${table.confidence} <= 1 and ${table.status} in ('active', 'archived') and char_length(trim(${table.createdBy})) between 1 and 128 and jsonb_typeof(${table.tags}) = 'array' and jsonb_array_length(${table.tags}) <= 12 and not jsonb_path_exists(${table.tags}, '$[*] ? (@.type() != "string")') and octet_length(${table.tags}::text) <= 1024`
    ),
  ]
);

export type AgentMemoryEntryRow = typeof agentMemoryEntries.$inferSelect;
