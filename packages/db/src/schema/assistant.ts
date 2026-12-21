// What: operator research assistant threads, messages, usage, pending actions, and durable turn checkpoints.
// Used by: packages/db/src/schema/index.ts, packages/db/src/server/.
import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type {
  AssistantCheckpointStopReason,
  AssistantTurnCheckpointState,
  AssistantTurnCheckpointStatus,
} from "./assistant-checkpoints.ts";
import { users } from "./auth-core.ts";
import { utcTimestamp } from "./timestamp.ts";

// Operator research assistant (portal /assistant). Threads belong to one user; messages keep the
// text, a tool-call trace summary (tool name, short argument summary, ok/error, duration) and token
// usage. assistant_usage is the per-user, per-UTC-day model budget ledger: requests counts model
// calls, admitted atomically before each call. Nothing here authorizes trading or deployment.
export const ASSISTANT_MESSAGE_ROLES = ["user", "assistant"] as const;

export const ASSISTANT_MODES = ["plan", "act"] as const;

export type AssistantMessageRole = (typeof ASSISTANT_MESSAGE_ROLES)[number];

export type AssistantMode = (typeof ASSISTANT_MODES)[number];

export interface AssistantToolTraceEntry {
  tool: string;
  args: string;
  ok: boolean;
  error: string | null;
  durationMs: number;
  // A chart tool's display artifact (drawings, a script, a teach walkthrough), validated by the
  // api contract on read; the runtime caps artifact bytes per turn so the row stays under its check.
  artifact?: Record<string, unknown>;
}

export const assistantThreads = pgTable(
  "assistant_threads",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("assistant_threads_user_idx").on(
      table.userId,
      table.updatedAt.desc()
    ),
    check(
      "assistant_threads_title_check",
      sql`char_length(trim(${table.title})) between 1 and 120`
    ),
  ]
);

export const assistantMessages = pgTable(
  "assistant_messages",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => assistantThreads.id, { onDelete: "cascade" }),
    role: text("role").$type<AssistantMessageRole>().notNull(),
    mode: text("mode").$type<AssistantMode>().notNull(),
    content: text("content").notNull(),
    toolCalls: jsonb("tool_calls")
      .$type<AssistantToolTraceEntry[]>()
      .default([])
      .notNull(),
    model: text("model"),
    inputTokens: integer("input_tokens").default(0).notNull(),
    outputTokens: integer("output_tokens").default(0).notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("assistant_messages_thread_idx").on(table.threadId, table.createdAt),
    check(
      "assistant_messages_role_check",
      sql`${table.role} in ('user', 'assistant')`
    ),
    check(
      "assistant_messages_mode_check",
      sql`${table.mode} in ('plan', 'act')`
    ),
    check(
      "assistant_messages_content_check",
      sql`char_length(${table.content}) <= 32000 and (${table.role} = 'assistant' or char_length(trim(${table.content})) >= 1)`
    ),
    check(
      "assistant_messages_tool_calls_check",
      sql`jsonb_typeof(${table.toolCalls}) = 'array' and jsonb_array_length(${table.toolCalls}) <= 64 and octet_length(${table.toolCalls}::text) <= 65536`
    ),
    check(
      "assistant_messages_tokens_check",
      sql`${table.inputTokens} >= 0 and ${table.outputTokens} >= 0`
    ),
  ]
);

export const assistantUsage = pgTable(
  "assistant_usage",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    requests: integer("requests").default(0).notNull(),
    inputTokens: integer("input_tokens").default(0).notNull(),
    outputTokens: integer("output_tokens").default(0).notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      name: "assistant_usage_pk",
      columns: [table.userId, table.day],
    }),
    check(
      "assistant_usage_counts_check",
      sql`${table.requests} >= 0 and ${table.inputTokens} >= 0 and ${table.outputTokens} >= 0`
    ),
  ]
);

export type AssistantThread = typeof assistantThreads.$inferSelect;

export type AssistantMessage = typeof assistantMessages.$inferSelect;

export type AssistantUsage = typeof assistantUsage.$inferSelect;

// Assistant actions waiting for the operator: a mutating research tool call proposed by the
// assistant is stored here as a confirm card and runs only after the operator approves it in the
// portal. Statuses: pending -> running -> executed | failed, or pending -> rejected.
export const ASSISTANT_ACTION_STATUSES = [
  "pending",
  "running",
  "executed",
  "failed",
  "rejected",
] as const;

export type AssistantActionStatus = (typeof ASSISTANT_ACTION_STATUSES)[number];

export const assistantActions = pgTable(
  "assistant_actions",
  {
    args: jsonb("args").$type<Record<string, unknown>>().notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    decidedAt: utcTimestamp("decided_at"),
    error: text("error"),
    finishedAt: utcTimestamp("finished_at"),
    id: text("id").primaryKey(),
    messageId: text("message_id")
      .notNull()
      .references(() => assistantMessages.id, { onDelete: "cascade" }),
    result: text("result"),
    status: text("status")
      .$type<AssistantActionStatus>()
      .default("pending")
      .notNull(),
    summary: text("summary").notNull(),
    threadId: text("thread_id")
      .notNull()
      .references(() => assistantThreads.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("assistant_actions_thread_idx").on(table.threadId, table.createdAt),
    check(
      "assistant_actions_status_check",
      sql`${table.status} in ('pending', 'running', 'executed', 'failed', 'rejected')`
    ),
    check(
      "assistant_actions_tool_check",
      sql`${table.tool} ~ '^[a-z][a-z0-9_]{0,63}$'`
    ),
    check(
      "assistant_actions_text_check",
      sql`char_length(${table.summary}) between 1 and 500 and (${table.result} is null or char_length(${table.result}) <= 16000) and (${table.error} is null or char_length(${table.error}) between 1 and 500)`
    ),
    check(
      "assistant_actions_args_check",
      sql`jsonb_typeof(${table.args}) = 'object' and octet_length(${table.args}::text) <= 65536`
    ),
    check(
      "assistant_actions_decided_check",
      sql`(${table.status} = 'pending') = (${table.decidedAt} is null)`
    ),
  ]
);

export const assistantTurnCheckpoints = pgTable(
  "assistant_turn_checkpoints",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => assistantThreads.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    userMessageId: text("user_message_id")
      .notNull()
      .references(() => assistantMessages.id, { onDelete: "cascade" }),
    replyMessageId: text("reply_message_id").references(
      () => assistantMessages.id,
      { onDelete: "cascade" }
    ),
    idempotencyKey: text("idempotency_key"),
    resumeToken: text("resume_token").notNull(),
    mode: text("mode").$type<AssistantMode>().notNull(),
    status: text("status")
      .$type<AssistantTurnCheckpointStatus>()
      .default("running")
      .notNull(),
    leaseEpoch: integer("lease_epoch").default(1).notNull(),
    step: integer("step").default(0).notNull(),
    modelCalls: integer("model_calls").default(0).notNull(),
    inputTokens: integer("input_tokens").default(0).notNull(),
    outputTokens: integer("output_tokens").default(0).notNull(),
    stopReason: text("stop_reason").$type<AssistantCheckpointStopReason>(),
    requestHash: text("request_hash").notNull(),
    state: jsonb("state").$type<AssistantTurnCheckpointState>().notNull(),
    heartbeatAt: utcTimestamp("heartbeat_at").defaultNow().notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
    finishedAt: utcTimestamp("finished_at"),
  },
  (table) => [
    uniqueIndex("assistant_turn_checkpoints_resume_token_idx").on(
      table.resumeToken
    ),
    uniqueIndex("assistant_turn_checkpoints_idempotency_idx")
      .on(table.userId, table.threadId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    index("assistant_turn_checkpoints_thread_idx").on(
      table.threadId,
      table.createdAt.desc()
    ),
    index("assistant_turn_checkpoints_active_idx")
      .on(table.status, table.heartbeatAt)
      .where(sql`${table.status} = 'running'`),
    check(
      "assistant_turn_checkpoints_status_check",
      sql`${table.status} in ('running', 'completed', 'failed', 'stopped') and ${table.mode} in ('plan', 'act') and (${table.stopReason} is null or ${table.stopReason} in ('completed', 'step_limit', 'budget', 'stopped'))`
    ),
    check(
      "assistant_turn_checkpoints_counts_check",
      sql`${table.leaseEpoch} >= 1 and ${table.step} >= 0 and ${table.step} <= 64 and ${table.modelCalls} >= 0 and ${table.inputTokens} >= 0 and ${table.outputTokens} >= 0`
    ),
    check(
      "assistant_turn_checkpoints_state_check",
      sql`jsonb_typeof(${table.state}) = 'object' and octet_length(${table.state}::text) <= 524288`
    ),
    check(
      "assistant_turn_checkpoints_finished_check",
      sql`((${table.status} = 'running') = (${table.finishedAt} is null)) and (${table.status} <> 'running' or (${table.stopReason} is null and ${table.replyMessageId} is null)) and (${table.status} <> 'completed' or (${table.stopReason} is not null and ${table.replyMessageId} is not null)) and (${table.status} <> 'stopped' or (${table.stopReason} = 'stopped' and ${table.replyMessageId} is not null))`
    ),
  ]
);

export type AssistantAction = typeof assistantActions.$inferSelect;

export type AssistantTurnCheckpoint =
  typeof assistantTurnCheckpoints.$inferSelect;
