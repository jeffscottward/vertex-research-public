// What: domain constants and types for the one-shot Sealed Final Holdout ledger
// (`sealed_holdout_ledger`). A strategy or ledger task gets at most one sealed final
// holdout window; once consumed and completed (or abandoned), holdout re-testing is
// permanently blocked at both the database and API layers.
// Research only: nothing here places, changes or cancels an order, or authorizes a trade.
// Used by: packages/db/src/schema/index.ts, packages/db/src/server/sealed-holdout.ts,
// packages/api/src/contracts/sealed-holdout.ts.
// See: docs/sealed-holdout-guard.md.

import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { agentTasks, backtestResults, strategies } from "./research-ops.ts";
import { utcTimestamp } from "./timestamp.ts";

export const SEALED_HOLDOUT_SCOPES = ["strategy", "task"] as const;
export type SealedHoldoutScope = (typeof SEALED_HOLDOUT_SCOPES)[number];

export const SEALED_HOLDOUT_STATUSES = [
  "sealed",
  "consumed",
  "completed",
] as const;
export type SealedHoldoutStatus = (typeof SEALED_HOLDOUT_STATUSES)[number];

export const SEALED_HOLDOUT_VERDICTS = [
  "passed",
  "failed",
  "inconclusive",
  "abandoned",
] as const;
export type SealedHoldoutVerdict = (typeof SEALED_HOLDOUT_VERDICTS)[number];

export const SEALED_HOLDOUT_RESULT_VERDICTS = [
  "passed",
  "failed",
  "inconclusive",
] as const;
export type SealedHoldoutResultVerdict =
  (typeof SEALED_HOLDOUT_RESULT_VERDICTS)[number];

export const SEALED_HOLDOUT_INSTRUMENTS_MAX = 500;
export const SEALED_HOLDOUT_DATA_SOURCE_MAX = 300;
export const SEALED_HOLDOUT_ACTOR_MAX = 200;
export const SEALED_HOLDOUT_NOTES_MAX = 2000;
export const SEALED_HOLDOUT_LIST_MAX = 200;

// ---------------------------------------------------------------------------
// Sealed Final Holdout ledger: one-shot, tamper-resistant guard preventing
// holdout peeking during research and holdout re-testing after evaluation.
// Enforced by unique scope index, strict state-machine CHECKs and Postgres
// triggers (migration 0108_sealed_holdout_ledger). Research only.

export const sealedHoldoutLedger = pgTable(
  "sealed_holdout_ledger",
  {
    id: text("id").primaryKey(),
    scope: text("scope").$type<SealedHoldoutScope>().notNull(),
    scopeKey: text("scope_key").notNull(),
    strategyId: text("strategy_id").references(() => strategies.id, {
      onDelete: "restrict",
    }),
    taskId: text("task_id").references(() => agentTasks.id, {
      onDelete: "restrict",
    }),
    instruments: text("instruments").notNull(),
    dataSource: text("data_source").notNull(),
    holdoutStart: date("holdout_start", { mode: "string" }).notNull(),
    holdoutEnd: date("holdout_end", { mode: "string" }).notNull(),
    status: text("status")
      .$type<SealedHoldoutStatus>()
      .notNull()
      .default("sealed"),
    sealedAt: utcTimestamp("sealed_at").defaultNow().notNull(),
    sealedBy: text("sealed_by").notNull(),
    sealNotes: text("seal_notes"),
    specHash: text("spec_hash"),
    trialCountAtConsume: integer("trial_count_at_consume"),
    consumedAt: utcTimestamp("consumed_at"),
    consumedBy: text("consumed_by"),
    consumedByTaskId: text("consumed_by_task_id").references(
      () => agentTasks.id,
      { onDelete: "restrict" }
    ),
    consumeNotes: text("consume_notes"),
    resultBacktestId: text("result_backtest_id").references(
      () => backtestResults.id,
      { onDelete: "restrict" }
    ),
    verdict: text("verdict").$type<SealedHoldoutVerdict>(),
    verdictSummary: text("verdict_summary"),
    completedAt: utcTimestamp("completed_at"),
  },
  (table) => [
    // Strictly one sealed final holdout per strategy (or ledger task) — ever.
    uniqueIndex("sealed_holdout_ledger_scope_unique_idx").on(
      table.scope,
      table.scopeKey
    ),
    uniqueIndex("sealed_holdout_ledger_result_unique_idx").on(
      table.resultBacktestId
    ),
    index("sealed_holdout_ledger_status_idx").on(
      table.status,
      table.sealedAt.desc()
    ),
    index("sealed_holdout_ledger_strategy_idx").on(table.strategyId),
    check(
      "sealed_holdout_ledger_scope_check",
      sql`(${table.scope} = 'strategy' and ${table.strategyId} is not null and ${table.strategyId} = ${table.scopeKey} and ${table.taskId} is null) or (${table.scope} = 'task' and ${table.taskId} is not null and ${table.taskId} = ${table.scopeKey} and ${table.strategyId} is null)`
    ),
    check(
      "sealed_holdout_ledger_window_check",
      sql`${table.holdoutEnd} > ${table.holdoutStart} and char_length(trim(${table.instruments})) between 1 and 500 and char_length(trim(${table.dataSource})) between 1 and 300 and char_length(trim(${table.sealedBy})) between 1 and 200 and (${table.sealNotes} is null or (char_length(trim(${table.sealNotes})) >= 1 and char_length(${table.sealNotes}) <= 2000)) and (${table.consumeNotes} is null or (char_length(trim(${table.consumeNotes})) >= 1 and char_length(${table.consumeNotes}) <= 2000)) and (${table.verdictSummary} is null or (char_length(trim(${table.verdictSummary})) >= 1 and char_length(${table.verdictSummary}) <= 2000))`
    ),
    check(
      "sealed_holdout_ledger_state_check",
      sql`(${table.status} = 'sealed' and ${table.specHash} is null and ${table.trialCountAtConsume} is null and ${table.consumedAt} is null and ${table.consumedBy} is null and ${table.consumedByTaskId} is null and ${table.consumeNotes} is null and ${table.resultBacktestId} is null and ${table.verdict} is null and ${table.verdictSummary} is null and ${table.completedAt} is null) or (${table.status} = 'consumed' and ${table.specHash} ~ '^[0-9a-f]{64}$' and ${table.trialCountAtConsume} is not null and ${table.trialCountAtConsume} >= 0 and ${table.consumedAt} is not null and ${table.consumedBy} is not null and char_length(trim(${table.consumedBy})) between 1 and 200 and ${table.resultBacktestId} is null and ${table.verdict} is null and ${table.verdictSummary} is null and ${table.completedAt} is null) or (${table.status} = 'completed' and ${table.specHash} ~ '^[0-9a-f]{64}$' and ${table.trialCountAtConsume} is not null and ${table.trialCountAtConsume} >= 0 and ${table.consumedAt} is not null and ${table.consumedBy} is not null and char_length(trim(${table.consumedBy})) between 1 and 200 and ${table.verdict} in ('passed', 'failed', 'inconclusive', 'abandoned') and ${table.completedAt} is not null and ((${table.verdict} = 'abandoned' and ${table.resultBacktestId} is null and ${table.verdictSummary} is not null) or (${table.verdict} <> 'abandoned' and ${table.resultBacktestId} is not null)))`
    ),
  ]
);

export type SealedHoldoutRow = typeof sealedHoldoutLedger.$inferSelect;
