# Design Plan: Step-Level Checkpoints, Resume Tokens, Turn Idempotency, and `agent_model_runs` Stale-Run Reaper

![Before vs After: Step-Level Checkpoints and Stale-Run Reaper](./before-after.svg)

## Problem Statement

Vertex research agents currently execute multi-step loops without step-level crash recovery or liveness reaping:

1. **In-app assistant (`runAssistantTurn` + `assistant.send`)**: Tool-loop state lives only in memory. A server crash, request drop, or transient upstream failure after step 2 loses all prior step progress; a client retry appends a duplicate user message and replays every tool and model call from scratch.
2. **Tracked runs (`agent_model_runs`)**: Rows store `started_at`, `updated_at`, and `finished_at`, with no heartbeat timestamp (`heartbeat_at`) and no stale-run reaper (`reaped_at`). A crashed worker leaves its run permanently stuck in `queued` or `running`, so polling readers and dashboards cannot distinguish a live run from an abandoned one.
3. **Python research runners (`ResearchOrchestrator` in `services/research/agents/orchestrator.py` and `ApprovedChatConsumer` in `services/research/adapters/chat_consumer.py`)**: Neither runner supports durable step checkpoints or verified resume tokens across crashes, and `VertexRunRecorder` has no `heartbeat` or `reap_stale` methods.

This card (`vertex-agent-step-checkpoints-reaper`) is the follow-up from `vertex-agent-assurances-dot2ngir3ka`.

## Goals and Non-Goals

- **Goals:**
  1. Add Postgres schema + migration `0115_agent_step_checkpoints_reaper.sql` (with guarded rollback and `vertex_research` app-role grants) introducing `assistant_turn_checkpoints` plus `heartbeat_at` and `reaped_at` columns on `agent_model_runs`.
  2. Add durable per-step checkpoints with monotonic `lease_epoch` fencing, server-issued `resumeToken`, and client `idempotencyKey` deduplication/replay to `assistant.send`, `runAssistantTurn`, and `assistant-client.ts` / `assistant-workspace.tsx`.
  3. Add `agentModelRuns.heartbeat` and atomic `agentModelRuns.reapStale` (using `FOR UPDATE SKIP LOCKED`), refresh `heartbeat_at` on active `record`/`update`/`appendEvents`, and expose them through oRPC, MCP, and Python `RunRecorder` / `VertexRunRecorder`.
  4. Add fail-closed, digest-bound per-step checkpoints and `resume_token` recovery to Python `ResearchOrchestrator` and `ApprovedChatConsumer` (and `run_research_chat`), preserving 100% backwards compatibility when no checkpoint store is injected and strictly preserving `ChatTransportUnknown` no-retry safety.
- **Non-Goals:**
  - Changing live trading orders, arming, risk caps, sizing, IBKR recovery, or execution-kernel code.
  - Automatic retries of unknown external model dispatches (`ChatTransportUnknown`).
  - Storing checkpoints in JSON files on disk (all durable TypeScript storage lives in PostgreSQL per AGENTS.md Golden Rule 13).
  - Adding a background reaper daemon in this PR (the reaper is an idempotent oRPC procedure + DB repository method callable by timers/operators).

## Requirement Classification

- **Core:** Strict Zod oRPC contracts (`packages/api/src/contracts/assistant.ts`, `packages/api/src/contracts/agent-model-runs.ts`), OpenAPI parity (`packages/api/openapi.json`), explicit XState v5 lifecycle machine (`packages/state/src/assistant-turn-checkpoint-lifecycle.ts`), PostgreSQL Drizzle schema + migration (`packages/db/migrations/0115_agent_step_checkpoints_reaper.sql`) + guarded rollback (`packages/db/rollback/0115_agent_step_checkpoints_reaper.down.sql`) + `vertex_research` grants, and 100% test coverage on all new TS source files without lowering any baseline minimum.
- **Convention:** Keep `packages/db` free of `@darkfactory/api` and `@darkfactory/observability` imports; run `scrubSecretText` / `containsCredential` in `packages/api`; reuse `agentModelRunLifecycleMachine` for state transitions; never log secrets or message contents; never run network/LLM/tool I/O inside a Postgres transaction.
- **Implementation:** Constants/types in `packages/db/src/schema/assistant-checkpoints.ts` (zero imports from `./index.ts`), `assistantTurnCheckpoints` table in `packages/db/src/schema/index.ts`, repository in `packages/db/src/server/assistant-checkpoints.ts` wired in `packages/db/src/server/repositories.ts`; unified generic `CheckpointStore[T]` in `services/research/agents/ports.py`.

## Architecture and Design

### 1. Database Schema, Lifecycle State Machine & Migration (`packages/state`, `packages/db`)

#### 1a. `agent_model_runs` Heartbeat & Reaping Columns (`packages/db/src/schema/index.ts`)

Add two nullable server-managed columns to `agentModelRuns`:

- `heartbeatAt: utcTimestamp("heartbeat_at")` — last liveness timestamp; `null` allowed for legacy rows and newly queued runs.
- `reapedAt: utcTimestamp("reaped_at")` — set only when the stale-run reaper transitions an abandoned `queued`/`running` run to `failed`.

Add check constraint and partial index:

- Check `agent_model_runs_reaped_check`:
  `reaped_at is null or (status = 'failed' and finished_at is not null)`
- Partial index `agent_model_runs_active_heartbeat_idx` on `(status, heartbeat_at, updated_at)` where `status in ('queued', 'running')`.

#### 1b. `assistant_turn_checkpoints` Table & State Machine

- **Lifecycle machine (`packages/state/src/assistant-turn-checkpoint-lifecycle.ts`, exported from `packages/state`):**
  - States: `running`, `completed`, `failed`, `stopped`.
  - Transitions:
    - `running` -> `completed` (`COMPLETE`), `failed` (`FAIL`), `stopped` (`STOP`), `running` (`RECLAIM_STALE`).
    - `failed` -> `running` (`RESUME`).
    - `completed` and `stopped` are terminal (already persisted final assistant reply + confirm cards; replay-only, never resumed).
- **Schema types (`packages/db/src/schema/assistant-checkpoints.ts`, zero imports from `./index.ts` to avoid ESM cycles):**
  - `ASSISTANT_TURN_CHECKPOINT_STATUSES = ["running", "completed", "failed", "stopped"] as const`
  - `AssistantTurnCheckpointStatus`, `AssistantCheckpointStopReason`, `AssistantTurnCheckpointMessage`, `AssistantTurnCheckpointProposal`, `AssistantTurnCheckpointState` (`schemaVersion: 1`, `messages`, `trace`, `proposals`, `drawingNumber`, `artifactBytesUsed`).
- **Table `assistantTurnCheckpoints` in `packages/db/src/schema/index.ts` (next to `assistantActions`):**
  - `id: text("id").primaryKey()`
  - `threadId: text("thread_id").notNull().references(() => assistantThreads.id, { onDelete: "cascade" })`
  - `userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" })`
  - `userMessageId: text("user_message_id").notNull().references(() => assistantMessages.id, { onDelete: "cascade" })`
  - `replyMessageId: text("reply_message_id").references(() => assistantMessages.id, { onDelete: "set null" })`
  - `idempotencyKey: text("idempotency_key")` (nullable)
  - `resumeToken: text("resume_token").notNull()`
  - `mode: text("mode").$type<AssistantMode>().notNull()`
  - `status: text("status").$type<AssistantTurnCheckpointStatus>().notNull().default("running")`
  - `leaseEpoch: integer("lease_epoch").default(1).notNull()` — monotonic fencing counter incremented on every `claimForResume` to prevent zombie-worker split-brain writes.
  - `step: integer("step").default(0).notNull()`
  - `modelCalls: integer("model_calls").default(0).notNull()`
  - `inputTokens: integer("input_tokens").default(0).notNull()`
  - `outputTokens: integer("output_tokens").default(0).notNull()`
  - `stopReason: text("stop_reason").$type<AssistantCheckpointStopReason | null>()`
  - `requestHash: text("request_hash").notNull()`
  - `state: jsonb("state").$type<AssistantTurnCheckpointState>().notNull()`
  - `heartbeatAt: utcTimestamp("heartbeat_at").defaultNow().notNull()`
  - `createdAt: utcTimestamp("created_at").defaultNow().notNull()`
  - `updatedAt: utcTimestamp("updated_at").defaultNow().notNull()`
  - `finishedAt: utcTimestamp("finished_at")`
- **Indexes & structural check constraints:**
  - Unique index `assistant_turn_checkpoints_resume_token_idx` on `(resume_token)`.
  - Partial unique index `assistant_turn_checkpoints_idempotency_idx` on `(user_id, thread_id, idempotency_key)` where `idempotency_key is not null`.
  - Index `assistant_turn_checkpoints_thread_idx` on `(thread_id, created_at desc)`.
  - Partial index `assistant_turn_checkpoints_active_idx` on `(status, heartbeat_at)` where `status = 'running'`.
  - `assistant_turn_checkpoints_status_check`: `status in ('running', 'completed', 'failed', 'stopped') and mode in ('plan', 'act') and (stop_reason is null or stop_reason in ('completed', 'step_limit', 'budget', 'stopped'))`
  - `assistant_turn_checkpoints_counts_check`: `lease_epoch >= 1 and step >= 0 and step <= 64 and model_calls >= 0 and input_tokens >= 0 and output_tokens >= 0`
  - `assistant_turn_checkpoints_state_check`: `jsonb_typeof(state) = 'object' and octet_length(state::text) <= 524288`
  - `assistant_turn_checkpoints_finished_check`: `((status = 'running') = (finished_at is null)) and (status <> 'running' or (stop_reason is null and reply_message_id is null)) and (status <> 'completed' or (stop_reason is not null and reply_message_id is not null)) and (status <> 'stopped' or (stop_reason = 'stopped' and reply_message_id is not null))`

#### 1c. Migration `0115_agent_step_checkpoints_reaper.sql` and Guarded Rollback

- Generate DDL via `pnpm db:generate`, then append `--> statement-breakpoint` followed by the guarded app-role grant block:
  `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN GRANT SELECT, INSERT, UPDATE ON TABLE "assistant_turn_checkpoints" TO "vertex_research"; END IF; END $$;`
- Guarded rollback `packages/db/rollback/0115_agent_step_checkpoints_reaper.down.sql` following `0113` + `0054`:
  - `BEGIN; SET LOCAL search_path = pg_catalog, public; SET LOCAL row_security = off;`
  - `LOCK TABLE "public"."agent_model_runs", "public"."assistant_turn_checkpoints" IN ACCESS EXCLUSIVE MODE;`
  - Refuse with `RAISE EXCEPTION` if any row exists in `assistant_turn_checkpoints` or any `agent_model_runs` row has `heartbeat_at IS NOT NULL OR reaped_at IS NOT NULL` (commenting how operators clear those columns intentionally if rolling back after traffic).
  - Owner-checked `REVOKE SELECT, INSERT, UPDATE ON TABLE "assistant_turn_checkpoints" FROM "vertex_research";`
  - Explicit non-cascading `DROP CONSTRAINT`, `DROP INDEX`, `DROP COLUMN`, `DROP TABLE`, `COMMIT;`.

#### 1d. Repositories (`packages/db/src/server/`)

- **`packages/db/src/server/assistant-checkpoints.ts`** (exported from `packages/db/src/server/index.ts` and wired onto `Repositories.assistantCheckpoints` in `packages/db/src/server/repositories.ts`; update `packages/db/src/server/repositories.test.ts` key list):
  - Constant: `ASSISTANT_CHECKPOINT_STALE_AFTER_MS = 180_000` (3× `ASSISTANT_MODEL_TIMEOUT_MS`).
  - Transaction invariant: every method runs local SQL only; no LLM or RPC I/O ever executes inside a transaction.
  - `createOrFind({ threadId, userId, mode, messageContent, idempotencyKey, resumeToken, requestHash, initialState })`: single Postgres transaction. When `idempotencyKey` is provided, acquires `pg_advisory_xact_lock(hashtextextended('assistant_idem:' || userId || ':' || threadId || ':' || idempotencyKey, 0))`, checks for an existing row on `(userId, threadId, idempotencyKey)`, and if found returns `{ created: false, checkpoint, userMessage }` (fetching `userMessage` by `checkpoint.userMessageId`). Otherwise inserts `assistant_messages` (user row via `normalizeAssistantMode`/`normalizeAssistantContent`), bumps `assistant_threads.updated_at`, and inserts `assistant_turn_checkpoints` (`leaseEpoch = 1`), returning `{ created: true, checkpoint, userMessage }`. Zero duplicate user messages under concurrent retries.
  - `getByResumeToken({ resumeToken, userId, threadId })`: owner + thread scoped lookup.
  - `getMessagesByIds({ threadId, ids })`: fetches exact `AssistantMessage` rows by ID for idempotent replay even on threads with > 40 messages.
  - `claimForResume({ id, userId, threadId, staleAfterMs })`: atomic conditional `UPDATE` setting `status = 'running'`, `lease_epoch = lease_epoch + 1`, `finished_at = null`, `stop_reason = null`, `heartbeat_at = now`, `updated_at = now` WHERE `id = $id AND user_id = $userId AND thread_id = $threadId AND reply_message_id IS NULL AND (status = 'failed' OR (status = 'running' AND heartbeat_at < cutoff))` RETURNING `*`. Returns `null` if actively running with fresh heartbeat or already completed/stopped.
  - `heartbeat({ id, leaseEpoch })`: conditional `UPDATE` setting `heartbeat_at = now, updated_at = now` WHERE `id = $id AND status = 'running' AND lease_epoch = $leaseEpoch` RETURNING `id`. Returns `boolean` (false if lease lost).
  - `saveStep({ id, leaseEpoch, step, modelCalls, inputTokens, outputTokens, state })`: fenced conditional `UPDATE` WHERE `id = $id AND status = 'running' AND lease_epoch = $leaseEpoch AND step < $step` setting `step`, counters, `state`, `heartbeat_at = now`, `updated_at = now` RETURNING `*`. Returns `null` if lease was lost.
  - `markFailed({ id, leaseEpoch, step, modelCalls, inputTokens, outputTokens, state })`: fenced `UPDATE` setting `status = 'failed'`, `stop_reason = null`, `finished_at = now`, `updated_at = now` WHERE `id = $id AND status = 'running' AND lease_epoch = $leaseEpoch` RETURNING `*` (leaves `reply_message_id = null` so the failed turn remains cleanly resumable without duplicate replies).
  - `commitTurnCompletion({ id, leaseEpoch, threadId, userId, mode, replyContent, toolCalls, model, inputTokens, outputTokens, proposals, stopReason, step, modelCalls, state })`: ONE Postgres transaction that inserts the assistant reply in `assistant_messages`, bumps `assistant_threads.updated_at`, inserts all `proposals` into `assistant_actions`, and executes the fenced checkpoint update (`status = stopReason === 'stopped' ? 'stopped' : 'completed'`, `stop_reason = stopReason`, `reply_message_id = reply.id`, `finished_at = now`, `updated_at = now` WHERE `id = $id AND status = 'running' AND lease_epoch = $leaseEpoch`). If the checkpoint update matches 0 rows, throws `AssistantCheckpointLeaseLostError` to roll back the entire transaction—guaranteeing zero duplicate replies or duplicate confirm cards.
- **`packages/db/src/server/agent-model-runs.ts`**:
  - Constants: `AGENT_MODEL_RUN_HEARTBEAT_STALE_DEFAULT_MS = 1_800_000` (30 min), `AGENT_MODEL_RUN_HEARTBEAT_STALE_MIN_MS = 60_000` (1 min), `AGENT_MODEL_RUN_HEARTBEAT_STALE_MAX_MS = 604_800_000` (7 days), `AGENT_MODEL_RUN_REAP_LIMIT_DEFAULT = 100`, `AGENT_MODEL_RUN_REAP_LIMIT_MAX = 500`, `AGENT_MODEL_RUN_STALE_FLAG = "stale_reaped"`, `AGENT_MODEL_RUN_STALE_REASON_DEFAULT = "Run timed out without heartbeat"`.
  - `record`: server-stamps `heartbeatAt: status === "running" ? now : null`, `reapedAt: null`.
  - `update`: keep `heartbeatAt` OUT of `TERMINAL_EDITABLE`. Whenever `!(input.status !== undefined && isTerminalModelRunStatus(input.status))`, set `changes["heartbeatAt"]` to a conditional Drizzle SQL `CASE` expression (`status in ('queued', 'running') ? now : heartbeat_at`) so `is(value, SQL)` preserves terminal label (`rating`/`ratingSource`/`flags`) updates while refreshing `heartbeat_at` on active rows.
  - `appendEvents`: inside the existing `FOR UPDATE` transaction, always `UPDATE agent_model_runs SET heartbeat_at = $now, updated_at = $now WHERE id = $runId` whenever `run.status === "queued" || run.status === "running"`.
  - `heartbeat(id)`: conditional `UPDATE` setting `heartbeat_at = now, updated_at = now` WHERE `id = $id AND status IN ('queued', 'running')` RETURNING `*` (keeps `queued` as `queued`). Returns `null` if missing; throws `AgentModelRunStateError(current.status, current.status, ...)` if terminal.
  - `reapStale({ staleAfterMs?, limit?, reason? })`: derives reapable active statuses from `agentModelRunLifecycleMachine` (`AGENT_MODEL_RUN_LIFECYCLE_STATES.filter((s) => !isTerminalAgentModelRunState(s) && canTransitionAgentModelRun(s, "failed"))`). Inside `database.transaction(...)`, runs a 2-step `SELECT id ... WHERE status IN (...) AND coalesce(heartbeat_at, updated_at, created_at) < $cutoff ORDER BY coalesce(heartbeat_at, updated_at, created_at) ASC, id ASC LIMIT $limit FOR UPDATE SKIP LOCKED`, then `UPDATE agent_model_runs SET status = 'failed', finished_at = $now, reaped_at = $now, updated_at = $now, error = coalesce(error, $reason), flags = case when not (flags @> '["stale_reaped"]'::jsonb) and jsonb_array_length(flags) < 16 and octet_length((flags || '["stale_reaped"]'::jsonb)::text) <= 1024 then flags || '["stale_reaped"]'::jsonb else flags end WHERE id IN (...) RETURNING *`. Returns `{ cutoff, reaped }`.

### 2. oRPC Contracts, Services & Portal Client (`packages/api`, `apps/web`)

#### 2a. `packages/api/src/contracts/assistant.ts`, `assistant-runtime.ts`, `assistant.ts`, `apps/web`

- **Contract (`packages/api/src/contracts/assistant.ts`):**
  - `AssistantSendInputSchema`: add optional `idempotencyKey` (`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`) and optional `resumeToken` (`^[A-Za-z0-9][A-Za-z0-9._:-]{15,159}$`), plus `.refine((v) => !(v.idempotencyKey !== undefined && v.resumeToken !== undefined), { message: "Provide either idempotencyKey or resumeToken, not both" })`.
  - `AssistantSendEventSchema`:
    - Extend `"started"` with optional `resumeToken?: string` and `resumedFromStep?: number`.
    - Add `{ type: "checkpoint", step: z.number().int().positive(), resumeToken: z.string().min(1) }`.
  - `AssistantSendOutputSchema`: add optional `resumeToken?: string` and `resumedFromStep?: number`.
- **Runtime (`packages/api/src/server/assistant-runtime.ts`):**
  - Export `AssistantTurnCheckpointSnapshot`: `{ step, modelCalls, inputTokens, outputTokens, drawingNumber, artifactBytesUsed, messages, trace, proposals }`.
  - Export `AssistantCheckpointLeaseLostError`.
  - Extend `AssistantTurnEvent` with `{ type: "checkpoint"; step: number; resumeToken: string }`.
  - Extend `AssistantTurnInput` with optional `checkpoint?: AssistantTurnCheckpointSnapshot`, `resumeToken?: string`, `onCheckpoint?: (snapshot: AssistantTurnCheckpointSnapshot) => Promise<void> | void`, `onHeartbeat?: () => Promise<void> | void`.
  - On resume (`checkpoint !== undefined`): validate `checkpoint.messages.length > 0 && checkpoint.messages[0]?.role === "system"`, restore `messages`, `trace`, `proposals`, `steps = checkpoint.step`, `modelCalls = checkpoint.modelCalls`, `inputTokens`, `outputTokens`, `drawingNumber`, `artifactBytesUsed`.
  - **Step-limit guard on resume:** check `if (steps >= maxSteps && !stopRequested())` BEFORE `callModel("auto")` at the top of the loop so a checkpoint saved at `step === maxSteps` jumps straight to `callModel("none")`.
  - Call `await input.onHeartbeat?.()` before each `callModel(...)`.
  - After all `completion.toolCalls` in a step complete (ONLY when `!stopRequested()` broke mid-batch!), build an immutable `AssistantTurnCheckpointSnapshot`, `await input.onCheckpoint?.(snapshot)` first, and THEN emit `{ type: "checkpoint", step: steps, resumeToken }` when `resumeToken` is set.
  - Return `resumeToken` (when set) and `resumedFromStep: checkpoint?.step ?? 0` in `AssistantTurnResult`.
- **Service (`packages/api/src/server/assistant.ts`):**
  - `canonicalRequestHash`: SHA-256 hex digest of `JSON.stringify([input.mode, input.message, input.teach === true, input.page?.path ?? null, input.page?.title ?? null, input.page?.chart?.symbol ?? null])` (excludes volatile live chart bar counts/prices).
  - Helper `prepareStorableCheckpointState(snapshot)`: scrubs ONLY free-text leaf content strings (`messages[*].content`, `trace[*].args`, `trace[*].error`) with `scrubSecretText` (never JSON keys, `role`, `tool_call_id`, `tool`, or artifact keys) and compacts oldest tool-result contents when `jsonbTextBytes(state) > 480_000` so the 512 KB Postgres check never fails mid-turn.
  - Completed/stopped replay helper `replayFinishedCheckpoint(...)` runs BEFORE `budgetLeft(...)` and `runtime.configured`: fetches exact `userMessage` and `reply` via `getMessagesByIds`, loads `actions` for `[reply.id]`, emits `started` + `done` (with `resumeToken`, `resumedFromStep: checkpoint.step`), and ends the stream.
  - `resumeToken` path: owner+thread scoped lookup -> missing = `NOT_FOUND`, `mode` mismatch = `CONFLICT`, terminal (`completed`/`stopped`) = immediate replay, otherwise `claimForResume` (`null` -> `CONFLICT`).
  - `idempotencyKey` path: `createOrFind` -> if existing: `requestHash` mismatch = `CONFLICT`, terminal = immediate replay, otherwise `claimForResume` (`null` -> `CONFLICT`).
  - Active turn execution: runs `runAssistantTurn` with `turnId: userMessage.id`, `onHeartbeat`, `onCheckpoint` (fenced by `leaseEpoch`; `null` throws `AssistantCheckpointLeaseLostError` -> `CONFLICT`), finalizes via `commitTurnCompletion` (single atomic transaction for reply + actions + checkpoint) on `completed`/`stopped` or `markFailed` (no duplicate `"No reply"` message/actions) on `AssistantTurnError`/`AssistantBudgetError`.
  - Graceful fallback when `context.repositories.assistantCheckpoints === undefined` (minimal test contexts): preserves existing behavior, rejecting explicit `resumeToken` with `STORAGE_ERROR`.
- **Portal (`apps/web/src/components/portal/assistant-client.ts`, `assistant-workspace.tsx`):**
  - Forward optional `idempotencyKey` and `resumeToken` in `AssistantSendRequest` / `createAssistantGateway`.
  - Add `resumeToken: string | null` and `checkpointStep: number` to `LiveTurn` / `EMPTY_LIVE_TURN` and update `applyLiveEvent` for `"started"` and `"checkpoint"`.
  - Maintain a ref-scoped `idempotencyKey` per logical `(threadId, mode, message)` draft submission (reused on retry of an unchanged failed message; cleared on `done`, thread switch, or draft text edit).
  - Deduplicate `messages` and `actions` by `id` inside `setTranscript` so idempotent replays after `openThread` never duplicate rows in UI state.

#### 2b. `packages/api/src/contracts/agent-model-runs.ts` & `packages/api/src/server/agent-model-runs.ts`

- Expose `heartbeatAt: z.date().nullable()` and `reapedAt: z.date().nullable()` on `AgentModelRunSchema` and `toAgentModelRunOutput`. CSV columns stay unchanged.
- Add `AgentModelRunHeartbeatInputSchema = z.object({ id: IdSchema }).strict()`.
- Add `AgentModelRunReapStaleInputSchema = z.object({ staleAfterMs: z.number().int().min(60_000).max(604_800_000).optional(), limit: z.number().int().min(1).max(500).optional(), reason: z.string().trim().min(1).max(240).optional() }).strict()`.
- Add `AgentModelRunReapStaleOutputSchema = z.object({ cutoff: z.date(), reapedCount: z.number().int().nonnegative(), reaped: z.array(AgentModelRunSchema) }).strict()`.
- Add `agentModelRuns.heartbeat` (`POST /agent-model-runs/{id}/heartbeat`) and `agentModelRuns.reapStale` (`POST /agent-model-runs/reap-stale`); neither is added to `AGENT_API_KEY_READ_PROCEDURES` or `READ_POST_PROCEDURES` (write operator/key only). Validate `reason` with `containsCredential` (reject with `VALIDATION_ERROR`) and `scrubSecretText`.
- Register `model_runs_heartbeat` (`agentModelRuns/heartbeat`) and `model_runs_reap_stale` (`agentModelRuns/reapStale`) in `packages/api/src/server/mcp.ts` (`readOnly: false`; NOT in `ASSISTANT_WRITE_TOOLS`, so assistant & semantic-layer evals stay unchanged).
- Update `AgentModelRun` / `AgentModelRunOutput` fixtures across `packages/db`, `packages/api`, and `apps/web` (`agent-model-run-detail.test.tsx`, `agent-model-runs-workspace.test.tsx`, `apps/web/src/lab/fixtures/automation.ts`, etc.).

### 3. Python Runners & Recorder (`services/research/`)

#### 3a. Unified `CheckpointStore[T]`, `ResearchOrchestrator` (`services/research/agents/`)

- Add unified generic `CheckpointStore[T]` protocol in `services/research/agents/ports.py`:
  - `save(self, checkpoint: T, *, deadline_ns: int, cancellation: Cancellation) -> str`
  - `load(self, *, run_id: str, resume_token: str, deadline_ns: int, cancellation: Cancellation) -> T | None`
- Extend `RunRecorder` in `ports.py` with `heartbeat(self, run_id: str) -> Mapping[str, Any]` and `reap_stale(self, *, stale_after_ms: int | None = None, limit: int | None = None, reason: str | None = None) -> Mapping[str, Any]` (updating both test fakes in `services/research/tests/test_framework_bench.py`).
- Add `OrchestratorCheckpoint` frozen dataclass in `services/research/agents/types.py`:
  `schema_version`, `resume_token`, `run_id`, `trace_id`, `actor_id`, `request_digest`, `started_ns`, `step_index`, `next_phase_index`, `evidence`, `prior`, `tool_results`, `tool_ids`, `proposals`, `attempts` (`tuple[AttemptRecord, ...]`), `spent_tokens`, `spent_usd`, `tool_calls`, `breached`, `event_sequence`, `checkpoint_digest`.
- Extend `RunResult` with defaults `resume_token: str | None = None` and `resumed_from_step: int = 0`.
- Add `BudgetLedger.restore(budget, *, attempts, spent_tokens, spent_usd, tool_calls, breached)` in `services/research/agents/budget.py`, rebuilding `records` and `_closed_ids` and failing closed (`checkpoint-invalid` / `budget-exhausted`) if totals mismatch or exceed `Budget`.
- Update `ResearchOrchestrator` (`services/research/agents/orchestrator.py`):
  - Add `"checkpoint-not-found"`, `"checkpoint-invalid"`, `"checkpoint-save-failed"` to `_SAFE_CODES`.
  - Optional `checkpoint_store: CheckpointStore[OrchestratorCheckpoint] | None = None` and `on_heartbeat: Callable[[str, int], None] | None = None` in `__init__`; optional `resume_token: str | None = None` in `run(...)`.
  - Compute `checkpoint_digest` via `self.codec.digest(...)` over all canonical fields (excluding `checkpoint_digest` and `resume_token`).
  - **Pre-invoke reservation checkpoint**: before calling `self.model.invoke(...)`, persist a checkpoint with the reserved attempt counted in `spent_tokens`/`spent_usd`/`attempt_count` so a mid-invoke crash never grants a free retry! Also persist after initial retrieval (`step_index = 0`), after each completed tool batch, and after each completed phase, calling `on_heartbeat(request.run_id, step_index)` best-effort if provided.
  - **Resume path (`resume_token is not None`)**:
    - Fail closed (`ports-unavailable`) if `checkpoint_store is None`.
    - Load checkpoint (`checkpoint-not-found` if `None`), verify `schema_version`, `resume_token`, `(run_id, trace_id, actor_id, request_digest)`, and recomputed `checkpoint_digest` (`checkpoint-invalid`).
    - Verify admission on resume: if `self.admission` implements `verify_resume(...)`, require literal `True` (else `run-admission-denied`); otherwise rely on the verified `(run_id, trace_id, actor_id, request_digest, checkpoint_digest)` + restored `BudgetLedger` bounds.
    - Restore `started = checkpoint.started_ns`, verify `now >= started` (else `clock-regressed`), so `reference = request.reference_ns + (now - started)` never rewinds elapsed time!
    - Validate every restored `Evidence` item (untrusted flag, scope membership, `sha256(excerpt) == excerpt_digest`, positive revision, `len <= request.max_evidence`), run `check_freshness(...)`, validate all restored `prior` outputs and `proposals`, restore `BudgetLedger`, and offset `LifecycleEvent.sequence` from `checkpoint.event_sequence`.
    - Resume from `request.phases[checkpoint.next_phase_index:]`.
  - On `AgentFault`, include the latest durable `resume_token` in the returned `RunResult`.

#### 3b. `ApprovedChatConsumer` & `VertexRunRecorder` (`services/research/adapters/`)

- Add `ChatStepCheckpoint` frozen dataclass in `services/research/adapters/chat_consumer.py` bound to:
  `schema_version`, `stage` (`"tokenized" | "completed"`), `step_index` (`1 | 2`), `resume_token`, `run_id`, `trace_id`, `response_request_id`, `plan_id`, `plan_sha256`, `recipe_digest`, `job_id`, `lease_id`, `lease_epoch`, `selection_id`, `selection_sha256`, `deadline_at`, `measured_input_tokens`, `tokenize_request_sha256`, `completion_request`, `completion_response`, `completion_proof`, `output_tokens`, `completion_cost_usd`, `checkpoint_digest` (computed via `sha256(canonical_chat_input_bytes(...))`).
- Reuse generic `CheckpointStore[ChatStepCheckpoint]` from `agents.ports`.
- Optional `checkpoint_store` and `resume_token` on `ApprovedChatConsumer.__init__` and `run_research_chat`:
  - `run_research_chat` rejects non-None `checkpoint_store`/`resume_token` with `AdapterUnavailable("chat-checkpoint-unsupported")` for `NativeEvidenceConsumer` (or any consumer lacking checkpoint support), passes them ONLY when non-None, exposes `consumer.last_resume_token`, and adds `"resumeToken"` to its return dict ONLY when `checkpoint_store is not None` and `status != "unknown"`.
  - Load and verify `resume_token` BEFORE `admit_private_research` (preserving `AdapterUnavailable("chat-checkpoint-invalid")` in `consume()`'s `except` block; cross-lease resume fails closed!).
  - Capture `tokenize_exchange = self._request(self.tokenize, "tokenizeInput", None)` so `tokenize_request_sha256` is saved at `"tokenized"` and verified on resume against a rebuilt `self.requests.request(operation="model-tokenize", ...)`.
  - On `"completed"` resume: re-run `_load_inputs()` AND `_refresh(self.complete)` (re-verifying governed copies, current review receipts, and rights!), re-validate `ModelUseProof` (including `validUntil` and lease identity), token/cost bounds, and `_checked_advisory` against fresh `_evidence`, then return the verified `ChatTransportResult` directly to idempotent `publish_chat_output`.
  - **Unknown dispatch invariant**: NEVER write a checkpoint on `ChatTransportUnknown` or in-flight dispatch; after a verified dispatch, a `checkpoint_store.save` error is caught safely (never downgrading a completed dispatch into `status: "failed"`).
- `VertexRunRecorder` (`services/research/adapters/vertex_run_recorder.py`):
  - `heartbeat(run_id: str)`: validates non-empty `run_id`, calls `self._call("heartbeat", {"id": run_id})`, verifies returned `dict` has `id == run_id` (else `RecorderError(..., 0, "BAD_RESPONSE", ...)`).
  - `reap_stale(*, stale_after_ms: int | None = None, limit: int | None = None, reason: str | None = None)`: sends only non-`None` camelCase keys (`staleAfterMs`, `limit`, `reason`) to `reapStale`, verifies returned `dict` has int `reapedCount` and list `reaped`.

## Risks, Cutover, and Rollback

- **Deployment order:** Apply migration `0115_agent_step_checkpoints_reaper.sql` to Postgres before deploying `vertex-web` so `agent_model_runs.heartbeat_at`, `reaped_at`, and `assistant_turn_checkpoints` exist before new queries run.
- **Legacy compatibility:** Existing `agent_model_runs` rows with `heartbeat_at IS NULL` remain valid; `reapStale` uses `coalesce(heartbeat_at, updated_at, created_at)`. Existing assistant callers without `idempotencyKey`/`resumeToken` and existing Python callers without `checkpoint_store` work unchanged.
- **Rollback:** Revert merge commit (`git revert -m 1 <merge-sha>`). Guarded down script locks both tables and refuses to drop data while checkpoint or heartbeat/reaped rows exist.

## Acceptance Criteria

1. Migration `0115_agent_step_checkpoints_reaper.sql` and rollback pass migration + app-role grant tests (`agent-model-run-grants-migration.test.ts` and new migration test).
2. `assistant.send` with `idempotencyKey` deduplicates concurrent and sequential retries with zero duplicate user messages (replays completed/stopped turns even when daily budget is exhausted; rejects payload mismatch or active in-flight turn with `CONFLICT`; resumes failed/stale turns cleanly).
3. `runAssistantTurn` + `assistant.send` persist fenced per-step checkpoints (`lease_epoch`), refresh heartbeats before model calls, jump straight to `callModel("none")` when resuming at `step === maxSteps`, never corrupt history on mid-step Stop, and commit reply + confirm cards + checkpoint atomically.
4. `agentModelRuns.heartbeat` refreshes `heartbeat_at` (rejects terminal runs with `CONFLICT`, preserves terminal label updates); `agentModelRuns.reapStale` atomically fails stale active runs (`SKIP LOCKED`, `reaped_at` set, `"stale_reaped"` flag bounded by both count and 1024-byte cap).
5. Python `ResearchOrchestrator` and `ApprovedChatConsumer` save digest-bound checkpoints, resume cleanly across simulated crashes without re-running completed steps or refunding mid-invoke budget, re-check freshness/rights/proofs/leases, fail closed on tampered/mismatched checkpoints, and NEVER retry `ChatTransportUnknown`.
6. All TypeScript unit/contract tests pass with 100% coverage on new files and no baseline regressions, `pytest` passes on `services/research`, `bun run verify:prepush` passes, fresh-context code review passes, and PR CI (`ci-gate`) is green.
