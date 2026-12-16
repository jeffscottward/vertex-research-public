// What: Drizzle schema for durable agent trajectories, spans, non-binary [0, 1] outcome scores,
// outbox-backed deferred outcome watchers, cross-isolate concurrency leases, and redacted
// golden/failure eval dataset entries.
// Research and observability metadata only; zero trading execution, order, arming, or risk-gate
// tables or permissions.
// Used by: packages/db/src/schema/index.ts, packages/db/src/server/agent-durable-outcomes.ts.
// See: docs/vertex-rebuild/durable-agent-outcomes-design.md.
import { sql } from "drizzle-orm";
import {
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const DURABLE_CHAT_TRACE_STATUSES = ["open", "ok", "error"] as const;
export type DurableChatTraceStatus =
  (typeof DURABLE_CHAT_TRACE_STATUSES)[number];

export const DURABLE_CHAT_SPAN_KINDS = [
  "prompt",
  "model",
  "step",
  "tool",
] as const;
export type DurableChatSpanKind = (typeof DURABLE_CHAT_SPAN_KINDS)[number];

export const DURABLE_OUTCOME_STATUSES = [
  "pending",
  "scored",
  "expired",
] as const;
export type DurableOutcomeStatus = (typeof DURABLE_OUTCOME_STATUSES)[number];

export const DURABLE_WATCHER_STATUSES = [
  "open",
  "resolved",
  "expired",
] as const;
export type DurableWatcherStatus = (typeof DURABLE_WATCHER_STATUSES)[number];

export const DURABLE_EVAL_BUCKETS = ["golden", "failure"] as const;
export type DurableEvalBucket = (typeof DURABLE_EVAL_BUCKETS)[number];

export const AGENT_OUTCOME_WATCHER_TIMEOUT_HANDLER =
  "agent.outcome.watcher.timeout";
export const AGENT_OUTCOME_WATCHER_EXPIRE_EVENT =
  "agent.outcome.watcher.expire";
export const AGENT_OUTCOME_WATCHER_AGGREGATE_TYPE = "agent_outcome_watcher";

export const DURABLE_MAX_SPANS_PER_TRACE = 200;
export const DURABLE_ATTRIBUTES_MAX_KEYS = 16;
export const DURABLE_ATTRIBUTES_MAX_BYTES = 8192;
export const DURABLE_CURATED_NOTE_MAX_LENGTH = 500;

export type DurableChatAttributeValue = string | number | boolean;
export type DurableChatAttributes = Readonly<
  Record<string, DurableChatAttributeValue>
>;

const utcTimestampMs = (name: string) =>
  timestamp(name, { mode: "date", withTimezone: true, precision: 3 });

export const agentChatTraces = pgTable(
  "agent_chat_traces",
  {
    traceId: text("trace_id").primaryKey(),
    sessionId: text("session_id"),
    parentTraceId: text("parent_trace_id"),
    name: text("name").notNull(),
    requestId: text("request_id"),
    model: text("model"),
    promptVersion: text("prompt_version"),
    toolsetVersion: text("toolset_version"),
    variant: text("variant"),
    startedAt: utcTimestampMs("started_at").notNull(),
    durationMs: doublePrecision("duration_ms"),
    status: text("status").$type<DurableChatTraceStatus>().notNull(),
    outcomeStatus: text("outcome_status")
      .$type<DurableOutcomeStatus>()
      .default("pending")
      .notNull(),
    outcomeScore: doublePrecision("outcome_score"),
    outcomeReason: text("outcome_reason"),
    outcomeUpdatedAt: utcTimestampMs("outcome_updated_at"),
    inputTokens: integer("input_tokens").default(0).notNull(),
    outputTokens: integer("output_tokens").default(0).notNull(),
    errorCode: text("error_code"),
    droppedSpans: integer("dropped_spans").default(0).notNull(),
    attributes: jsonb("attributes")
      .$type<DurableChatAttributes>()
      .default({})
      .notNull(),
    createdAt: utcTimestampMs("created_at").defaultNow().notNull(),
    updatedAt: utcTimestampMs("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("agent_chat_traces_started_idx").on(
      table.startedAt.desc(),
      table.traceId.desc()
    ),
    index("agent_chat_traces_session_idx")
      .on(table.sessionId, table.startedAt.desc())
      .where(sql`${table.sessionId} is not null`),
    index("agent_chat_traces_parent_idx")
      .on(table.parentTraceId)
      .where(sql`${table.parentTraceId} is not null`),
    index("agent_chat_traces_variant_outcome_idx").on(
      table.variant,
      table.outcomeStatus,
      table.startedAt.desc()
    ),
    check(
      "agent_chat_traces_id_name_check",
      sql`char_length(trim(${table.traceId})) between 1 and 128 and char_length(trim(${table.name})) between 1 and 96`
    ),
    check(
      "agent_chat_traces_lineage_check",
      sql`(${table.sessionId} is null or char_length(trim(${table.sessionId})) between 1 and 96) and (${table.parentTraceId} is null or (char_length(trim(${table.parentTraceId})) between 1 and 128 and ${table.parentTraceId} <> ${table.traceId}))`
    ),
    check(
      "agent_chat_traces_metadata_check",
      sql`(${table.requestId} is null or char_length(trim(${table.requestId})) between 1 and 96) and (${table.model} is null or char_length(trim(${table.model})) between 1 and 96) and (${table.promptVersion} is null or char_length(trim(${table.promptVersion})) between 1 and 96) and (${table.toolsetVersion} is null or char_length(trim(${table.toolsetVersion})) between 1 and 96) and (${table.variant} is null or char_length(trim(${table.variant})) between 1 and 96) and (${table.errorCode} is null or char_length(${table.errorCode}) <= 96)`
    ),
    check(
      "agent_chat_traces_status_check",
      sql`${table.status} in ('open', 'ok', 'error') and ${table.outcomeStatus} in ('pending', 'scored', 'expired')`
    ),
    check(
      "agent_chat_traces_outcome_score_check",
      sql`(${table.outcomeScore} is null or (${table.outcomeScore} >= 0 and ${table.outcomeScore} <= 1)) and ((${table.outcomeStatus} = 'pending' and ${table.outcomeScore} is null) or (${table.outcomeStatus} in ('scored', 'expired') and ${table.outcomeScore} is not null)) and (${table.outcomeReason} is null or char_length(${table.outcomeReason}) <= 120)`
    ),
    check(
      "agent_chat_traces_counts_check",
      sql`(${table.durationMs} is null or ${table.durationMs} >= 0) and ${table.inputTokens} >= 0 and ${table.outputTokens} >= 0 and ${table.droppedSpans} >= 0`
    ),
    check(
      "agent_chat_traces_attributes_check",
      sql`jsonb_typeof(${table.attributes}) = 'object' and octet_length(${table.attributes}::text) <= 8192`
    ),
  ]
);

export const agentChatSpans = pgTable(
  "agent_chat_spans",
  {
    traceId: text("trace_id")
      .notNull()
      .references(() => agentChatTraces.traceId, { onDelete: "cascade" }),
    spanId: text("span_id").notNull(),
    spanOrder: integer("span_order").notNull(),
    parentSpanId: text("parent_span_id"),
    kind: text("kind").$type<DurableChatSpanKind>().notNull(),
    name: text("name").notNull(),
    startOffsetMs: doublePrecision("start_offset_ms").notNull(),
    durationMs: doublePrecision("duration_ms"),
    status: text("status").$type<DurableChatTraceStatus>().notNull(),
    inputTokens: integer("input_tokens").default(0).notNull(),
    outputTokens: integer("output_tokens").default(0).notNull(),
    errorCode: text("error_code"),
    attributes: jsonb("attributes")
      .$type<DurableChatAttributes>()
      .default({})
      .notNull(),
  },
  (table) => [
    primaryKey({
      name: "agent_chat_spans_pk",
      columns: [table.traceId, table.spanId],
    }),
    index("agent_chat_spans_trace_order_idx").on(
      table.traceId,
      table.spanOrder
    ),
    check(
      "agent_chat_spans_fields_check",
      sql`char_length(trim(${table.spanId})) between 1 and 128 and ${table.spanOrder} >= 0 and ${table.spanOrder} < 200 and (${table.parentSpanId} is null or ${table.parentSpanId} <> ${table.spanId}) and ${table.kind} in ('prompt', 'model', 'step', 'tool') and char_length(trim(${table.name})) between 1 and 96 and ${table.status} in ('open', 'ok', 'error') and (${table.errorCode} is null or char_length(${table.errorCode}) <= 96)`
    ),
    check(
      "agent_chat_spans_counts_check",
      sql`${table.startOffsetMs} >= 0 and (${table.durationMs} is null or ${table.durationMs} >= 0) and ${table.inputTokens} >= 0 and ${table.outputTokens} >= 0`
    ),
    check(
      "agent_chat_spans_attributes_check",
      sql`jsonb_typeof(${table.attributes}) = 'object' and octet_length(${table.attributes}::text) <= 8192`
    ),
  ]
);

export const agentOutcomeWatchers = pgTable(
  "agent_outcome_watchers",
  {
    watcherId: text("watcher_id").primaryKey(),
    traceId: text("trace_id")
      .notNull()
      .references(() => agentChatTraces.traceId, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(),
    matchKeyHash: text("match_key_hash").notNull(),
    registeredAt: utcTimestampMs("registered_at").notNull(),
    expiresAt: utcTimestampMs("expires_at").notNull(),
    decayHalfLifeMs: doublePrecision("decay_half_life_ms"),
    absentScore: doublePrecision("absent_score").default(0).notNull(),
    status: text("status")
      .$type<DurableWatcherStatus>()
      .default("open")
      .notNull(),
    resolvedAt: utcTimestampMs("resolved_at"),
    finalScore: doublePrecision("final_score"),
    reason: text("reason"),
    outboxEventId: text("outbox_event_id").notNull(),
    createdAt: utcTimestampMs("created_at").defaultNow().notNull(),
    updatedAt: utcTimestampMs("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("agent_outcome_watchers_one_open_per_trace_idx")
      .on(table.traceId)
      .where(sql`${table.status} = 'open'`),
    index("agent_outcome_watchers_open_match_idx")
      .on(table.eventType, table.matchKeyHash, table.expiresAt)
      .where(sql`${table.status} = 'open'`),
    index("agent_outcome_watchers_trace_idx").on(
      table.traceId,
      table.registeredAt.desc()
    ),
    index("agent_outcome_watchers_open_expires_idx")
      .on(table.expiresAt)
      .where(sql`${table.status} = 'open'`),
    check(
      "agent_outcome_watchers_id_keys_check",
      sql`char_length(trim(${table.watcherId})) between 1 and 128 and char_length(trim(${table.eventType})) between 1 and 96 and ${table.matchKeyHash} ~ '^[0-9a-f]{64}$' and char_length(trim(${table.outboxEventId})) >= 1`
    ),
    check(
      "agent_outcome_watchers_timing_check",
      sql`${table.expiresAt} > ${table.registeredAt} and (${table.decayHalfLifeMs} is null or ${table.decayHalfLifeMs} > 0) and ${table.absentScore} >= 0 and ${table.absentScore} <= 1`
    ),
    check(
      "agent_outcome_watchers_state_check",
      sql`${table.status} in ('open', 'resolved', 'expired') and (${table.finalScore} is null or (${table.finalScore} >= 0 and ${table.finalScore} <= 1)) and ((${table.status} = 'open' and ${table.resolvedAt} is null and ${table.finalScore} is null) or (${table.status} in ('resolved', 'expired') and ${table.resolvedAt} is not null and ${table.finalScore} is not null)) and (${table.reason} is null or char_length(${table.reason}) <= 120)`
    ),
  ]
);

export const agentConcurrencyLeases = pgTable(
  "agent_concurrency_leases",
  {
    leaseId: text("lease_id").primaryKey(),
    scopeKey: text("scope_key").notNull(),
    holderId: text("holder_id").notNull(),
    acquiredAt: utcTimestampMs("acquired_at").notNull(),
    expiresAt: utcTimestampMs("expires_at").notNull(),
  },
  (table) => [
    index("agent_concurrency_leases_scope_expires_idx").on(
      table.scopeKey,
      table.expiresAt
    ),
    index("agent_concurrency_leases_expires_idx").on(table.expiresAt),
    check(
      "agent_concurrency_leases_fields_check",
      sql`char_length(trim(${table.leaseId})) between 1 and 128 and char_length(trim(${table.scopeKey})) between 1 and 160 and char_length(trim(${table.holderId})) between 1 and 128 and ${table.expiresAt} > ${table.acquiredAt}`
    ),
  ]
);

export const agentEvalDatasetEntries = pgTable(
  "agent_eval_dataset_entries",
  {
    id: text("id").primaryKey(),
    traceId: text("trace_id")
      .notNull()
      .unique()
      .references(() => agentChatTraces.traceId, { onDelete: "cascade" }),
    bucket: text("bucket").$type<DurableEvalBucket>().notNull(),
    curatedNote: text("curated_note"),
    createdAt: utcTimestampMs("created_at").defaultNow().notNull(),
    updatedAt: utcTimestampMs("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("agent_eval_dataset_bucket_updated_idx").on(
      table.bucket,
      table.updatedAt.desc(),
      table.id.desc()
    ),
    check(
      "agent_eval_dataset_entries_check",
      sql`char_length(trim(${table.id})) between 1 and 128 and ${table.bucket} in ('golden', 'failure') and (${table.curatedNote} is null or char_length(${table.curatedNote}) <= 500)`
    ),
  ]
);

export type AgentChatTraceRow = typeof agentChatTraces.$inferSelect;
export type NewAgentChatTraceRow = typeof agentChatTraces.$inferInsert;
export type AgentChatSpanRow = typeof agentChatSpans.$inferSelect;
export type NewAgentChatSpanRow = typeof agentChatSpans.$inferInsert;
export type AgentOutcomeWatcherRow = typeof agentOutcomeWatchers.$inferSelect;
export type NewAgentOutcomeWatcherRow =
  typeof agentOutcomeWatchers.$inferInsert;
export type AgentConcurrencyLeaseRow =
  typeof agentConcurrencyLeases.$inferSelect;
export type NewAgentConcurrencyLeaseRow =
  typeof agentConcurrencyLeases.$inferInsert;
export type AgentEvalDatasetEntryRow =
  typeof agentEvalDatasetEntries.$inferSelect;
export type NewAgentEvalDatasetEntryRow =
  typeof agentEvalDatasetEntries.$inferInsert;
