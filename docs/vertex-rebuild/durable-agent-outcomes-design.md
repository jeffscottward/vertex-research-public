# Durable PostgreSQL Persistence for Agent Assurances

| Field | Value |
| --- | --- |
| Status | Version 2 (resolved after 10-reviewer EGM Goldfish review across Stages 5–9, 2026-12-15) |
| Card | `vertex-agent-durable-outcomes-db` (follow-up from `vertex-agent-assurances-dot2ngir3ka`) |
| Requirement Class | Core PostgreSQL persistence (`@darkfactory/db`), product oRPC API (`@darkfactory/api`), and scheduled tick CLI (`scripts/`) |
| Safety Scope | Research and observability metadata only; zero changes to trading execution, live orders, arming, risk limits, or equity share guards |

## 0 Glossary and Repository Context

- **Product brick**: A workspace package marked `"brick": "product"` in its `package.json` (`docs/generated/package-graph.md`), subject to `scripts/import-boundaries.ts` dependency checks.
- **Execution isolate**: One ephemeral Cloudflare Worker V8 isolate or one Node server process (such as the QuantVPS Node web server). Process-local RAM resets on restart or eviction and is not shared across isolates.
- **QuantVPS Node**: The single always-on Linux host running Vertex's Node web server and scheduled maintenance tasks outside Cloudflare Workers.
- **IBKR**: Interactive Brokers; broker account identifiers (`U\d{6,9}`, `DU\d{6,9}`) are sensitive and scrubbed from observability strings.
- **ChatTrace**: Redacted turn execution trace containing timing, token counts, lineage (`sessionId`, `parentTraceId`), version metadata (`promptVersion`, `toolsetVersion`, `variant`), non-binary `[0, 1]` outcome state, and spans. Prompt text, tool arguments, tool results, and reply text are omitted by schema design.
- **Deferred outcome watcher**: A registration tying one trace to a future event `(eventType, matchKey)` with a timeout deadline, optional exponential decay half-life, and an absent-signal timeout score (`absentScore`).
- **Outbox event (`outbox_events`)**: Existing PostgreSQL table (`packages/db/src/schema/index.ts`) supporting scheduled delivery (`available_at`), handler routing (`handler`), leased worker claims (`lease_owner`, `lease_expires_at`, `fence`), retry tracking (`attempt_count`, `last_error`), and dead-lettering (`dead_at`).
- **Eval dataset entry**: A curated PostgreSQL reference (`agent_eval_dataset_entries`) marking a persisted golden or failure trajectory for regression testing and variant comparison.
- **`context.callerCanWrite`**: Boolean set by `requireOperator` (`packages/api/src/server/operator-access.ts`): `true` for a signed-in operator session or write-access agent key, `false` for a read-only agent viewer or read-access key.
- **Predecessor dependency**: `vertex-agent-assurances-dot2ngir3ka` (currently awaiting push/CI merge) introduces in-process `ChatTrace` lineage/outcomes, `@darkfactory/observability/agent-assurances` primitives, `observability.recordOutcome`, and per-process concurrency limiting (`ASSISTANT_MAX_CONCURRENT_TURNS_PER_USER`, `ASSISTANT_CONCURRENCY_LEASE_TTL_MS`) in `packages/api/src/server/assistant.ts`. This change upgrades those in-process primitives to durable PostgreSQL persistence once the predecessor merges.

## 1 Problem Statement

The in-process production-agent assurances introduced by predecessor PR `vertex-agent-assurances-dot2ngir3ka` (not yet merged) keep all state in per-isolate RAM:

1. **Ephemeral trajectories and outcomes**: `processChatTracer` keeps at most 50 traces in process memory. An isolate restart erases trace history, and `observability.recordOutcome` returns `404` when the scoring request lands on a different isolate than the one that ran the assistant turn.
2. **Per-isolate concurrency gap**: In-memory `ConcurrencyLimiter` caps 2 concurrent assistant turns per user inside one isolate, allowing `2 × N` concurrent turns across `N` Cloudflare Worker isolates.
3. **Unscheduled deferred watchers**: In-memory `createOutcomeWatcher` loses pending registrations on isolate eviction and relies on lazy reads instead of durable background timeout processing.
4. **No persistent golden/failure datasets**: `classifyTrajectory` computes bucket counts in RAM only; operators and eval suites cannot query curated golden or failure trajectories across restarts or variants.

## 2 Goals and Non-Goals

### 2.1 Goals

1. **Durable traces, spans, and `[0, 1]` outcomes**: Persist redacted `ChatTrace` records, ordered spans, lineage (`sessionId`, `parentTraceId`), version tags (`promptVersion`, `toolsetVersion`, `variant`), and `[0, 1]` outcomes in PostgreSQL (`agent_chat_traces`, `agent_chat_spans`).
2. **Outbox-backed deferred outcome watchers**: Persist watcher registrations in `agent_outcome_watchers` (at most one open watcher per trace) and schedule timeout rows atomically in `outbox_events`. Score pre-timeout events with exponential time decay, and run a two-phase fenced `FOR UPDATE SKIP LOCKED` outbox worker with retry backoff and dead-lettering to expire timed-out watchers across restarts.
3. **Cross-isolate concurrency leases**: Persist active per-scope concurrency leases in `agent_concurrency_leases`, serialized per scope key via namespaced transaction-scoped PostgreSQL advisory locks, enforcing the 2-concurrent-turn cap across all isolates with automatic TTL expiry and idempotent hard-delete release.
4. **Redacted golden and failure eval datasets**: Maintain a minimal `agent_eval_dataset_entries` table synced transactionally with trace outcomes, omitting prompt, tool, and reply bodies by schema design and scrubbing matched secret/account-ID patterns from metadata.
5. **Unified `observability.*` oRPC API, OpenAPI spec, and live wiring**: Extend `observabilityContract` and `observabilityRouter` with durable trace, watcher, and eval-dataset procedures, regenerate `packages/api/openapi.json`, wire `assistant.send` to acquire PostgreSQL concurrency leases and persist completed turns, and upgrade `observability.recordOutcome` to use PostgreSQL as the primary store.

### 2.2 Non-Goals

1. **Trading safety isolation**: Zero changes to live trading execution, live orders, arming switches, risk limits, or equity share guards.
2. **Portal UI screens**: Zero web UI pages in this PR (covered by a separate frontend rollout PR).
3. **Workspace dependency stability**: Zero changes to `packages/db/package.json` or `pnpm-lock.yaml`; `@darkfactory/db` stays independent of `@darkfactory/observability`.
4. **No JSON data files**: Zero runtime trace or eval dataset data stored in JSON files on disk (`AGENTS.md` Golden Rule 13).

## 3 Proposed Architecture

![Before and after architecture moving agent assurances from ephemeral per-isolate memory to shared PostgreSQL persistence](durable-agent-outcomes-flow.svg)

### 3.1 Brick Boundaries and Ecosystem Integration

- **`@darkfactory/db` (product brick)**: Owns the five Drizzle tables in `packages/db/src/schema/agent-durable-outcomes.ts`, the generated SQL migration, repository-level text scrubbing and score/decay/classification helpers, and `createAgentDurableOutcomesRepository` in `packages/db/src/server/agent-durable-outcomes.ts` (wired into `createRepositories`).
- **`@darkfactory/api` (product brick)**: Owns the durable oRPC sub-contract (`packages/api/src/contracts/observability-durable.ts`) and handlers (`packages/api/src/server/observability-durable.ts`) merged into `observability.*`, the regenerated `packages/api/openapi.json`, live cross-isolate lease + trace persistence wiring in `packages/api/src/server/assistant.ts`, and PostgreSQL-primary outcome persistence in `packages/api/src/server/observability.ts`.
- **`scripts/`**: Owns the scheduled tick CLI (`scripts/agent-outcomes/tick.ts` + `scripts/vertex-agent-outcomes-tick.ts`) run on QuantVPS Node (systemd timer or cron every 60 seconds) to drain due `outbox_events` timeouts and prune expired leases and old non-curated traces. Cloudflare Workers cannot execute Node CLI scripts directly; when an operator or scheduled Worker trigger needs an on-demand drain, it calls `observability.watchers.drainDue`.

### 3.2 Data Model and Relationship to Existing Tables

- **`agent_chat_traces`**: Stores one redacted trace per turn (`trace_id` PK), optional `session_id` (matching `assistant_threads.id` for assistant turns without a hard FK so non-assistant agent traces can also be persisted and thread deletion does not silently destroy curated eval traces), optional non-self `parent_trace_id`, version tags (`prompt_version`, `toolset_version`, `variant`), token/timing counters, status (`open | ok | error`), outcome (`pending | scored | expired`, score in `[0, 1]`, mandatory score for `scored` and `expired`, null score for `pending`), and scrubbed primitive attributes.
- **`agent_chat_spans`**: Stores ordered spans per trace (`(trace_id, span_id)` PK, FK cascade to `agent_chat_traces`, bounded span count) covering `prompt | model | step | tool` spans. Unlike `assistant_messages.tool_calls` (which keeps user-facing chat tool summaries), `agent_chat_spans` captures prompt-build, model-call retry, step, and tool timing spans across all agents.
- **`agent_outcome_watchers`**: Stores deferred outcome watchers (`watcher_id` PK, FK cascade to `agent_chat_traces`) with a partial unique index enforcing at most one `open` watcher per `trace_id`. Stores a SHA-256 hash of `(eventType, matchKey)` (`match_key_hash`) instead of raw `match_key` so sensitive identifiers never persist unredacted in watcher rows or outbox payloads.
- **`agent_concurrency_leases`**: Stores active cross-isolate leases (`lease_id` PK, `scope_key`, `holder_id`, `acquired_at`, `expires_at`). Released leases are hard-deleted immediately so no tombstones accumulate.
- **`agent_eval_dataset_entries`**: Minimal curation table (`id` PK, `trace_id` unique FK cascade to `agent_chat_traces`, `bucket` in `golden | failure`, optional scrubbed `curated_note`, timestamps). It duplicates zero trace or span blobs; reads join `agent_chat_traces` and batch-load `agent_chat_spans`. Classification matches `@darkfactory/observability/agent-assurances`: `error` or `expired` or `score <= 0.4` -> `failure`; `open` or `pending` -> `pending` (no eval row); `score >= 0.85` -> `golden`; otherwise `middling` (no eval row).

### 3.3 Write-Through, Eval Sync, and Outbox Watcher Lifecycles

All mutating transactions acquire locks in one canonical order—`agent_chat_traces` (`trace_id ASC`) -> `agent_outcome_watchers` (`watcher_id ASC`) -> `outbox_events` (`id ASC`)—preventing AB-BA deadlocks (`40P01`).

1. **Assistant turn execution (`assistant.send`)**:
   - Acquires a cross-isolate PostgreSQL lease via `acquireConcurrencyLease` (failing closed with `STORAGE_ERROR` on DB outage, consistent with existing thread/budget DB calls in `assistant.ts`; falling back to in-memory `ConcurrencyLimiter` only when `repositories.agentDurableOutcomes` is absent in unit mocks or an explicit `runtime.concurrencyLimiter` is injected).
   - Releases the lease via hard `DELETE` inside pre-stream setup `catch` and inside `runTurn`'s `finally` block (logging any release DB error without failing the completed turn).
   - Persists the finished redacted `ChatTrace` and spans best-effort at the end of `runTurn` (logging DB errors without aborting the stream).
2. **Manual outcome scoring (`observability.recordOutcome`)**:
   - Operator-only (`requireOperator` + `context.callerCanWrite === true`).
   - When `repositories.agentDurableOutcomes` is configured, PostgreSQL is the single source of truth: the transaction locks the trace, updates its outcome, settles any open watcher (and marks its `outbox_events` row published with cleared lease fields), and syncs `agent_eval_dataset_entries` (preserving `curated_note` if the row remains in `golden` or `failure`, deleting the row if `middling` or `pending`).
   - After PostgreSQL commits, updates `processChatTracer` if the trace is still in local RAM and emits the `agent.outcome_score` histogram.
3. **Registering a deferred watcher (`observability.watchers.register`)**:
   - Used by operators and automated eval harnesses when a trace's outcome depends on a delayed downstream signal (e.g., user follow-up feedback, backtest completion, or post-turn verification).
   - Inside one transaction: locks `agent_chat_traces`, verifies no `open` watcher already exists for that `trace_id` (else throws `CONFLICT`), inserts the scheduled `outbox_events` row (`available_at = expires_at`), inserts `agent_outcome_watchers` referencing `outbox_event_id`, sets trace outcome to `pending`, and deletes any stale eval dataset entry.
4. **Delivering a deferred event (`observability.watchers.receiveEvent`)**:
   - Used by downstream event producers and eval jobs when the watched signal occurs.
   - Resolves matching open watcher `trace_id`s by `(event_type, match_key_hash)`, sorts `trace_id`s ascending, then locks `agent_chat_traces` -> `agent_outcome_watchers` -> `outbox_events`.
   - Overdue watchers (`expires_at <= occurred_at`) expire lazily with `absent_score` and `outcome_timeout`. Live watchers (`expires_at > occurred_at`) compute exponential decay from elapsed time, transition to `resolved`, update `agent_chat_traces` to `scored`, settle their `outbox_events` row (`published_at = now()`, `lease_owner = NULL`, `lease_expires_at = NULL`), and sync `agent_eval_dataset_entries`.
5. **Background timeout expiration (`drainDueWatcherTimeouts` via tick CLI or `observability.watchers.drainDue`)**:
   - **Txn A (Claim)**: Selects due `outbox_events` rows ordered by `(available_at ASC, id ASC) LIMIT batchSize` with `FOR UPDATE SKIP LOCKED`, bumping `fence` and `attempt_count` and setting `lease_owner` + `lease_expires_at`.
   - **Txn B (Per-row fenced settlement)**: Locks `agent_chat_traces` -> `agent_outcome_watchers` -> `outbox_events` verifying `(id, lease_owner, fence, published_at IS NULL, dead_at IS NULL)`. If 0 outbox rows match (lease lost), rolls back cleanly without mutating the watcher or trace. Otherwise expires any still-open watcher (`absent_score`, `outcome_timeout`), updates the trace and eval dataset, and marks the outbox row published with null lease columns. On unexpected errors, clears lease columns, stores scrubbed `last_error`, backs off `available_at`, or sets `dead_at = now()` after `maxAttempts` (5).

### 3.4 Cross-Isolate Concurrency Lease Algorithm

1. **Lock and timeout guard**: Opens an explicit transaction, sets a short local lock timeout, and acquires a namespaced transaction-scoped advisory lock keyed to `scope_key`.
2. **Prune and enforce cap**: Deletes expired leases (`expires_at <= now()`) for that `scope_key`, counts remaining active rows, and returns `null` if `count >= maxConcurrent`.
3. **Insert and release**: Inserts a lease row with `expires_at = now() + leaseTtlMs` and commits. Release executes an idempotent hard `DELETE` by `lease_id`.

## 4 Alternatives Considered

| Decision | Chosen Approach | Rejected Alternative | Reason for Rejection |
| --- | --- | --- | --- |
| Deferred timeout scheduling | Reuse `outbox_events` with `handler = 'agent.outcome.watcher.timeout'` and `available_at = expires_at` | New bespoke scheduler table | Duplicates scheduling, leasing, and dead-letter infrastructure already provided by `outbox_events` |
| Deferred timeout queue technology | PostgreSQL `outbox_events` | External Redis or BullMQ queue | Violates Golden Rule 12 (Postgres first, no speculative external infrastructure) |
| Cross-isolate serialization | Transaction-scoped PostgreSQL advisory locks with `SET LOCAL lock_timeout` | Cloudflare Durable Objects | Adds new Cloudflare Worker bindings and diverges from QuantVPS Node deployments |
| Cross-isolate concurrency isolation | Advisory lock per `scope_key` | `SERIALIZABLE` isolation retries | Requires application-level retry loops under contention |
| Package dependency boundary | Keep `@darkfactory/db` free of `@darkfactory/observability`; test cross-package math parity in `@darkfactory/api` | Add `@darkfactory/observability` to `packages/db/package.json` | Modifies `pnpm-lock.yaml` and `docs/generated/package-graph.md`; consolidating shared helpers into `@darkfactory/shared` can follow once the predecessor PR merges |
| Eval dataset storage | Minimal `agent_eval_dataset_entries` referencing `agent_chat_traces` (`ON DELETE CASCADE`) | Duplicating 64 KB `redacted_spans` snapshots into eval table | Causes span-blob CHECK overflow, multi-write drift, and unnecessary storage amplification |
| Eval dataset format | PostgreSQL table queried via oRPC | Exported JSON files on disk | Violates Golden Rule 13 (no JSON data files) |
| Span storage | Normalized `agent_chat_spans` table | Inline JSONB array like `assistant_messages.tool_calls` | Card explicitly calls for durable Postgres trajectory spans/lineage and allows per-span constraints and ordered reads across all agent types |

## 5 Risks, Limits, and Mitigations

| Risk / Limit | Impact | Mitigation |
| --- | --- | --- |
| Secret or broker account-ID leakage into metadata | Unredacted credentials could be persisted in trace attributes, reasons, or notes | Schema omits prompt, tool, and reply bodies entirely; repository-level scrubbing redacts matched secret/token/IBKR patterns and secret-like attribute keys; `match_key` is stored as a SHA-256 hash rather than raw text |
| Unbounded PostgreSQL table growth (scalability limit) | High trace volume could grow `agent_chat_traces`, `agent_chat_spans`, and settled `agent_outcome_watchers` indefinitely | `scripts/vertex-agent-outcomes-tick.ts` runs retention pruning (`pruneRetention`, default 90 days) deleting expired concurrency leases, settled watchers, and non-curated traces older than the retention window while preserving curated `agent_eval_dataset_entries` traces |
| Hyperdrive connection pool contention on advisory locks (scalability limit) | Burst concurrency on one user's `scope_key` could stall pooled connections | `SET LOCAL lock_timeout = '3000ms'` bounds wait time; advisory lock key is namespaced with a dedicated non-zero seed; lease transactions execute 3 indexed SQL statements with zero external I/O |
| Outbox backlog spikes after an outage (scalability limit) | Thousands of overdue watcher timeouts could overload one tick | Claim query strictly applies `ORDER BY available_at ASC, id ASC LIMIT batchSize` (default `50`, max `100`) per tick; failed rows back off exponentially and dead-letter after 5 attempts |
| Worker isolate crash mid-turn | An unreleased concurrency lease stays active until TTL | Leases expire after `ASSISTANT_CONCURRENCY_LEASE_TTL_MS` (10 minutes, matching predecessor PR) and are reclaimed on the next `acquireConcurrencyLease` or periodic tick prune |
| Best-effort trace persistence failure in `assistant.send` | A transient DB failure after LLM completion means no durable trace row exists for downstream watchers/scoring | Reply stream still completes; failure is logged with `traceId` via structured logger; downstream `recordOutcome` and `watchers.register` return explicit `404 NOT_FOUND` rather than silently succeeding in RAM |
| PostgreSQL outage during `acquireConcurrencyLease` | Concurrent turn cap cannot be verified across isolates | `assistant.send` fails closed with `STORAGE_ERROR`, matching existing `getThread` / `usage` / `appendMessage` DB error behavior |
| Clock skew across Cloudflare Workers (`Date.now()` freeze) | JS timestamps may lag between I/O calls | All lease expiry, outbox due checks, and watcher expiration comparisons use PostgreSQL `now()` (with injectable clock only for deterministic unit tests) |

### Rollout Sequencing Note

- `packages/db/src/schema/agent-durable-outcomes.ts`, `packages/db/src/server/agent-durable-outcomes*`, `packages/api/src/contracts/observability-durable.ts`, `packages/api/src/server/observability-durable.ts`, and `scripts/agent-outcomes/` have zero overlap with in-flight predecessor PR `vertex-agent-assurances-dot2ngir3ka`.
- Wiring into `packages/api/src/server/assistant.ts`, `packages/api/src/server/observability.ts`, and `packages/api/src/contracts/observability.ts` runs after `vertex-agent-assurances-dot2ngir3ka` merges and releases its file claims. If another branch takes migration `0114`, run `pnpm db:renumber` after merging the latest base branch.

## Detailed Implementation Plan

### Target File Allowlist

- **Create**: `packages/db/src/schema/agent-durable-outcomes.ts`
- **Modify**: `packages/db/src/schema/index.ts` (re-export `agent-durable-outcomes.ts`)
- **Create**: `packages/db/migrations/0114_*.sql` + journal/snapshot via `pnpm --filter @darkfactory/db exec bun run db:generate` (renumbered if base advances)
- **Create**: `packages/db/src/server/agent-durable-outcomes-normalize.ts`
- **Create**: `packages/db/src/server/agent-durable-outcomes.ts`
- **Create**: `packages/db/src/server/agent-durable-outcomes.test.ts`
- **Modify**: `packages/db/src/server/repositories.ts` (add `agentDurableOutcomes` to `Repositories` and `createRepositories`)
- **Modify**: `packages/db/src/server/index.ts` (re-export durable outcome types and factory)
- **Create**: `packages/api/src/contracts/observability-durable.ts`
- **Create**: `packages/api/src/server/observability-durable.ts`
- **Create**: `packages/api/src/observability-durable.test.ts` (contract, server, and cross-package math parity tests against `@darkfactory/observability`)
- **Modify** (after predecessor `vertex-agent-assurances-dot2ngir3ka` merges):
  - `packages/api/src/contracts/observability.ts` (merge durable sub-contracts onto `observabilityContract`)
  - `packages/api/src/server/observability.ts` (merge `observabilityDurableRouter` onto `observabilityRouter`; wire PostgreSQL-primary `recordOutcome`)
  - `packages/api/src/server/assistant.ts` (wire cross-isolate PostgreSQL concurrency leases and best-effort durable trace persistence)
  - `packages/api/src/assistant.test.ts` and `packages/api/src/observability.test.ts`
- **Modify**: `packages/api/openapi.json` (regenerated via `bun run openapi:generate`)
- **Create**: `scripts/agent-outcomes/tick.ts`
- **Create**: `scripts/agent-outcomes/tick.test.ts`
- **Create**: `scripts/vertex-agent-outcomes-tick.ts`
- **Modify**: `package.json` (add `"vertex:agent-outcomes:tick": "bun --no-env-file scripts/vertex-agent-outcomes-tick.ts"`)
- **Create**: `tests/integration/agent-durable-outcomes.test.ts`
- **Modify**: `docs/vertex-rebuild/observability-tracing.md`

### Step 1: Schema & Migration (`packages/db/src/schema/agent-durable-outcomes.ts`)

#### Constants and Union Types

- **Status/Kind unions**:
  - `DURABLE_CHAT_TRACE_STATUSES = ["open", "ok", "error"] as const`
  - `DURABLE_CHAT_SPAN_KINDS = ["prompt", "model", "step", "tool"] as const`
  - `DURABLE_OUTCOME_STATUSES = ["pending", "scored", "expired"] as const`
  - `DURABLE_WATCHER_STATUSES = ["open", "resolved", "expired"] as const`
  - `DURABLE_EVAL_BUCKETS = ["golden", "failure"] as const`
- **Outbox routing constants**:
  - `AGENT_OUTCOME_WATCHER_TIMEOUT_HANDLER = "agent.outcome.watcher.timeout"`
  - `AGENT_OUTCOME_WATCHER_EXPIRE_EVENT = "agent.outcome.watcher.expire"`
  - `AGENT_OUTCOME_WATCHER_AGGREGATE_TYPE = "agent_outcome_watcher"`
- **Numeric limits**:
  - `DURABLE_MAX_SPANS_PER_TRACE = 200`
  - `DURABLE_ATTRIBUTES_MAX_KEYS = 16`
  - `DURABLE_ATTRIBUTES_MAX_BYTES = 8192`
  - `DURABLE_CURATED_NOTE_MAX_LENGTH = 500`

#### Table 1: `agent_chat_traces`

| Column | Drizzle Type | Nullable / Default | Constraints / Notes |
| --- | --- | --- | --- |
| `trace_id` | `text` | `NOT NULL`, PK | `char_length(trim(trace_id)) between 1 and 128` |
| `session_id` | `text` | nullable | `session_id is null or char_length(trim(session_id)) between 1 and 96` |
| `parent_trace_id` | `text` | nullable | `parent_trace_id is null or (char_length(trim(parent_trace_id)) between 1 and 128 and parent_trace_id <> trace_id)` |
| `name` | `text` | `NOT NULL` | `char_length(trim(name)) between 1 and 96` |
| `request_id` | `text` | nullable | `request_id is null or char_length(trim(request_id)) between 1 and 96` |
| `model` | `text` | nullable | `model is null or char_length(trim(model)) between 1 and 96` |
| `prompt_version` | `text` | nullable | `prompt_version is null or char_length(trim(prompt_version)) between 1 and 96` |
| `toolset_version` | `text` | nullable | `toolset_version is null or char_length(trim(toolset_version)) between 1 and 96` |
| `variant` | `text` | nullable | `variant is null or char_length(trim(variant)) between 1 and 96` |
| `started_at` | `timestamp(..., precision: 3, withTimezone: true)` | `NOT NULL` | Turn start timestamp |
| `duration_ms` | `doublePrecision` | nullable | `duration_ms is null or duration_ms >= 0` |
| `status` | `text` | `NOT NULL` | `status in ('open', 'ok', 'error')` |
| `outcome_status` | `text` | `NOT NULL`, default `'pending'` | `outcome_status in ('pending', 'scored', 'expired')` |
| `outcome_score` | `doublePrecision` | nullable | `(outcome_score is null or (outcome_score >= 0 and outcome_score <= 1)) and ((outcome_status = 'pending' and outcome_score is null) or (outcome_status in ('scored', 'expired') and outcome_score is not null))` |
| `outcome_reason` | `text` | nullable | `outcome_reason is null or char_length(outcome_reason) <= 120` |
| `outcome_updated_at` | `timestamp(..., precision: 3, withTimezone: true)` | nullable | Updated on outcome writes |
| `input_tokens` | `integer` | `NOT NULL`, default `0` | `input_tokens >= 0` |
| `output_tokens` | `integer` | `NOT NULL`, default `0` | `output_tokens >= 0` |
| `error_code` | `text` | nullable | `error_code is null or char_length(error_code) <= 96` |
| `dropped_spans` | `integer` | `NOT NULL`, default `0` | `dropped_spans >= 0` |
| `attributes` | `jsonb` | `NOT NULL`, default `{}` | `jsonb_typeof(attributes) = 'object' and octet_length(attributes::text) <= 8192` |
| `created_at` | `timestamp(..., precision: 3, withTimezone: true)` | `NOT NULL`, default `now()` | Insert timestamp |
| `updated_at` | `timestamp(..., precision: 3, withTimezone: true)` | `NOT NULL`, default `now()` | Last mutation timestamp |

Indexes: `(started_at DESC, trace_id DESC)`; `(session_id, started_at DESC) WHERE session_id IS NOT NULL`; `(parent_trace_id) WHERE parent_trace_id IS NOT NULL`; `(variant, outcome_status, started_at DESC)`.

#### Table 2: `agent_chat_spans`

| Column | Drizzle Type | Nullable / Default | Constraints / Notes |
| --- | --- | --- | --- |
| `trace_id` | `text` | `NOT NULL`, PK part 1 | FK -> `agent_chat_traces.trace_id` `ON DELETE CASCADE` |
| `span_id` | `text` | `NOT NULL`, PK part 2 | `char_length(trim(span_id)) between 1 and 128` |
| `span_order` | `integer` | `NOT NULL` | `span_order >= 0 and span_order < 200` |
| `parent_span_id` | `text` | nullable | `parent_span_id is null or parent_span_id <> span_id` |
| `kind` | `text` | `NOT NULL` | `kind in ('prompt', 'model', 'step', 'tool')` |
| `name` | `text` | `NOT NULL` | `char_length(trim(name)) between 1 and 96` |
| `start_offset_ms` | `doublePrecision` | `NOT NULL` | `start_offset_ms >= 0` |
| `duration_ms` | `doublePrecision` | nullable | `duration_ms is null or duration_ms >= 0` |
| `status` | `text` | `NOT NULL` | `status in ('open', 'ok', 'error')` |
| `input_tokens` | `integer` | `NOT NULL`, default `0` | `input_tokens >= 0` |
| `output_tokens` | `integer` | `NOT NULL`, default `0` | `output_tokens >= 0` |
| `error_code` | `text` | nullable | `error_code is null or char_length(error_code) <= 96` |
| `attributes` | `jsonb` | `NOT NULL`, default `{}` | `jsonb_typeof(attributes) = 'object' and octet_length(attributes::text) <= 8192` |

Indexes: `(trace_id, span_order ASC)`.

#### Table 3: `agent_outcome_watchers`

| Column | Drizzle Type | Nullable / Default | Constraints / Notes |
| --- | --- | --- | --- |
| `watcher_id` | `text` | `NOT NULL`, PK | `char_length(trim(watcher_id)) between 1 and 128` |
| `trace_id` | `text` | `NOT NULL` | FK -> `agent_chat_traces.trace_id` `ON DELETE CASCADE` |
| `event_type` | `text` | `NOT NULL` | `char_length(trim(event_type)) between 1 and 96` |
| `match_key_hash` | `text` | `NOT NULL` | `match_key_hash ~ '^[0-9a-f]{64}$'` (SHA-256 of `eventType + "\0" + matchKey`) |
| `registered_at` | `timestamp(..., precision: 3, withTimezone: true)` | `NOT NULL` | Registration time |
| `expires_at` | `timestamp(..., precision: 3, withTimezone: true)` | `NOT NULL` | `expires_at > registered_at` |
| `decay_half_life_ms` | `doublePrecision` | nullable | `decay_half_life_ms is null or decay_half_life_ms > 0` |
| `absent_score` | `doublePrecision` | `NOT NULL`, default `0` | `absent_score >= 0 and absent_score <= 1` |
| `status` | `text` | `NOT NULL`, default `'open'` | `status in ('open', 'resolved', 'expired')` |
| `resolved_at` | `timestamp(..., precision: 3, withTimezone: true)` | nullable | `(status = 'open' and resolved_at is null and final_score is null) or (status in ('resolved', 'expired') and resolved_at is not null and final_score is not null)` |
| `final_score` | `doublePrecision` | nullable | `final_score is null or (final_score >= 0 and final_score <= 1)` |
| `reason` | `text` | nullable | `reason is null or char_length(reason) <= 120` |
| `outbox_event_id` | `text` | `NOT NULL` | Links to `outbox_events.id` |
| `created_at` | `timestamp(..., precision: 3, withTimezone: true)` | `NOT NULL`, default `now()` | Insert timestamp |
| `updated_at` | `timestamp(..., precision: 3, withTimezone: true)` | `NOT NULL`, default `now()` | Last mutation timestamp |

Indexes: `UNIQUE (trace_id) WHERE status = 'open'`; `(event_type, match_key_hash, expires_at) WHERE status = 'open'`; `(trace_id, registered_at DESC)`; `(expires_at) WHERE status = 'open'`.

#### Table 4: `agent_concurrency_leases`

| Column | Drizzle Type | Nullable / Default | Constraints / Notes |
| --- | --- | --- | --- |
| `lease_id` | `text` | `NOT NULL`, PK | `char_length(trim(lease_id)) between 1 and 128` |
| `scope_key` | `text` | `NOT NULL` | `char_length(trim(scope_key)) between 1 and 160` |
| `holder_id` | `text` | `NOT NULL` | `char_length(trim(holder_id)) between 1 and 128` |
| `acquired_at` | `timestamp(..., precision: 3, withTimezone: true)` | `NOT NULL` | Acquisition timestamp |
| `expires_at` | `timestamp(..., precision: 3, withTimezone: true)` | `NOT NULL` | `expires_at > acquired_at` |

Indexes: `(scope_key, expires_at)`; `(expires_at)`.

#### Table 5: `agent_eval_dataset_entries`

| Column | Drizzle Type | Nullable / Default | Constraints / Notes |
| --- | --- | --- | --- |
| `id` | `text` | `NOT NULL`, PK | `char_length(trim(id)) between 1 and 128` |
| `trace_id` | `text` | `NOT NULL`, UNIQUE | FK -> `agent_chat_traces.trace_id` `ON DELETE CASCADE` |
| `bucket` | `text` | `NOT NULL` | `bucket in ('golden', 'failure')` |
| `curated_note` | `text` | nullable | `curated_note is null or char_length(curated_note) <= 500` |
| `created_at` | `timestamp(..., precision: 3, withTimezone: true)` | `NOT NULL`, default `now()` | First curated timestamp |
| `updated_at` | `timestamp(..., precision: 3, withTimezone: true)` | `NOT NULL`, default `now()` | Last sync/annotation timestamp |

Indexes: `(bucket, updated_at DESC, id DESC)`.

### Step 2: Normalization, Scrubbing, Decay, and Classification (`packages/db/src/server/agent-durable-outcomes-normalize.ts`)

- `scrubDurableText(value: string, maxLength: number): string`: throws `InvalidRepositoryInputError` if `maxLength <= 0`; strips control characters, collapses line breaks and tabs to spaces, replaces matched secret/token/broker-account patterns (`Bearer <token>`, `sk-*`, `or-*`, `ghp_*`, `AKIA*`, IBKR `U\d{6,9}` / `DU\d{6,9}`, `password=`/`token=`/`secret=`/`api_key=` values) with `"[REDACTED]"`, truncates to `maxLength`, and trims.
- `sanitizeDurableAttributes(input)`: keeps at most `16` primitive (`string | number | boolean`) entries; drops nested objects/arrays; normalizes each key by lowercasing and stripping `_`, `-`, and whitespace and checks exact/substring match against `["token", "secret", "password", "apikey", "authorization", "cookie", "credential", "privatekey", "accountid"]`, replacing matching values with `"[REDACTED]"`; scrubs remaining string values to max `120` chars.
- `clampDurableUnitScore(score: number): number`: throws `InvalidRepositoryInputError` on non-finite values; clamps into `[0, 1]`; rounds to 4 decimal places; converts `-0` to `0`.
- `computeDurableDecayedScore(rawScore: number, elapsedMs: number, decayHalfLifeMs?: number | null): number`: clamps `rawScore` first; throws `InvalidRepositoryInputError` if `elapsedMs` is non-finite; clamps `elapsedMs < 0` to `0`; returns clamped score when `decayHalfLifeMs == null`; throws `InvalidRepositoryInputError` when `decayHalfLifeMs <= 0` or non-finite; otherwise returns `clampDurableUnitScore(clampedRaw * 0.5 ** (effectiveElapsed / decayHalfLifeMs))`.
- `classifyDurableTrajectory(input: { status; outcomeStatus; outcomeScore }, thresholds?): "golden" | "failure" | "middling" | "pending"`: default `goldenMinScore = 0.85`, `failureMaxScore = 0.4`. Branch precedence (matching `@darkfactory/observability/agent-assurances`):
  1. `status === "error"` -> `"failure"`
  2. `outcomeStatus === "expired"` -> `"failure"`
  3. `outcomeScore !== null && outcomeScore <= failureMaxScore` -> `"failure"`
  4. `status === "open" || outcomeStatus === "pending"` -> `"pending"`
  5. `outcomeScore !== null && outcomeScore >= goldenMinScore` -> `"golden"`
  6. otherwise -> `"middling"`
- `hashWatcherMatchKey(eventType: string, matchKey: string): string`: returns lowercase 64-char SHA-256 hex of `${eventType.trim()}\u0000${matchKey.trim()}`.
- `truncateUtf8Bytes(value: string, maxBytes: number): string`: guarantees `Buffer.byteLength(out, "utf8") <= maxBytes` for `outbox_events.last_error` (`<= 4096` bytes).

### Step 3: Durable Repository & Outbox Worker (`packages/db/src/server/agent-durable-outcomes.ts`)

`createAgentDurableOutcomesRepository(database: DatabaseExecutor, dependencies?: { now?: () => Date; generateId?: () => string })` (defaults: `() => new Date()`, `() => crypto.randomUUID()`).

Error mapping: PostgreSQL `23505` -> `DatabaseConflictError`; `23514` / `22P02` -> `InvalidRepositoryInputError`; `23503` -> `null` (handled explicitly on missing trace) or `DatabasePersistenceError`; all other driver errors -> `DatabasePersistenceError`.

1. **Traces & Outcomes**:
   - `upsertTrace(input)`: transaction locks/upserts `agent_chat_traces`, deletes and inserts ordered `agent_chat_spans` (capped to 200 spans), and syncs `agent_eval_dataset_entries` (upserting `golden`/`failure` while preserving `curated_note`, or deleting if `middling`/`pending`).
   - `getTrace(traceId)`: loads trace + ordered spans (`null` if missing).
   - `listTraces(filters?)`: filters by optional `sessionId`, `variant`, `outcomeStatus`, `limit` (`1..200`, default `50`), newest-first, batch-loading spans for all returned trace IDs in one query.
   - `recordOutcome(input)`: transaction locks `agent_chat_traces` (`FOR UPDATE`), updates outcome columns, locks any `open` row in `agent_outcome_watchers` for `trace_id` (`FOR UPDATE`) and settles it (`status = 'resolved'`, `resolved_at = now`, `final_score = score ?? absent_score`, `reason = reason ?? 'manual_outcome'`), marks its `outbox_events` row (`published_at = now`, `lease_owner = NULL`, `lease_expires_at = NULL`), syncs `agent_eval_dataset_entries`, and returns the updated trace + spans (`null` if trace not found).
2. **Outbox-Backed Deferred Outcome Watchers**:
   - `outbox_events` insert shape on `registerWatcher`:
     - `id`: generated UUID (`outboxEventId`)
     - `handler`: `'agent.outcome.watcher.timeout'`
     - `eventType`: `'agent.outcome.watcher.expire'`
     - `aggregateType`: `'agent_outcome_watcher'`
     - `aggregateId`: `watcherId`
     - `payload`: `{ watcherId, traceId }` (zero raw `matchKey`!)
     - `availableAt`: `expiresAt`
     - `idempotencyKey`: `null`, `requestHash`: `null`
   - `registerWatcher(input)`: validates `timeoutMs` (`1..2_592_000_000` ms, max 30 days), optional `decayHalfLifeMs > 0`, `absentScore` in `[0, 1]`. Transaction locks `agent_chat_traces` (`FOR UPDATE`, returns `null` if missing), checks for existing `open` watcher (throws `DatabaseConflictError` if present), inserts `outbox_events` first, inserts `agent_outcome_watchers`, sets trace `outcome_status = 'pending', outcome_score = null, outcome_reason = scrubbedReason, outcome_updated_at = now`, and deletes any stale `agent_eval_dataset_entries` row.
   - `listWatchers(filters?)`: filters by `status`, `traceId`, `eventType`, `limit` (`1..200`, default `50`), newest-first.
   - `receiveOutcomeEvent(input)`: computes `matchKeyHash = hashWatcherMatchKey(eventType, matchKey)` and `occurredAt = input.occurredAt ?? now()`. Transaction queries candidate `open` watchers matching `(event_type, match_key_hash)`, collects and sorts distinct `trace_id`s ascending, then locks `agent_chat_traces` (`trace_id ASC`) -> `agent_outcome_watchers` (`watcher_id ASC`) -> `outbox_events` (`id ASC`). Overdue watchers (`expires_at <= occurredAt`) expire with `absent_score` and `'outcome_timeout'`; live watchers score via `computeDurableDecayedScore`. Updates traces, marks outbox rows published with cleared lease fields, syncs `agent_eval_dataset_entries`, and returns `{ resolved, expired }`.
   - `drainDueWatcherTimeouts(input?)`: defaults `leaseOwner = "agent-outcomes-worker"`, `limit = 50` (`1..100`), `leaseTtlMs = 30_000` (`1_000..300_000`), `maxAttempts = 5` (`1..20`).
     - **Txn A (Claim)**: `WITH due AS (SELECT id FROM outbox_events WHERE handler = 'agent.outcome.watcher.timeout' AND published_at IS NULL AND dead_at IS NULL AND available_at <= $now AND (lease_expires_at IS NULL OR lease_expires_at <= $now) ORDER BY available_at ASC, id ASC LIMIT $limit FOR UPDATE SKIP LOCKED) UPDATE outbox_events SET lease_owner = $leaseOwner, lease_expires_at = $leaseExpiresAt, fence = fence + 1, attempt_count = attempt_count + 1 FROM due WHERE outbox_events.id = due.id RETURNING id, aggregate_id, payload, fence, attempt_count`.
     - **Txn B (Fenced settlement per claimed row)**: locks `agent_chat_traces` (via `payload.traceId`) -> `agent_outcome_watchers` (`watcher_id = aggregate_id`) -> executes fenced `UPDATE outbox_events SET published_at = $now, lease_owner = NULL, lease_expires_at = NULL WHERE id = $id AND lease_owner = $leaseOwner AND fence = $fence AND published_at IS NULL AND dead_at IS NULL RETURNING id`. If 0 rows return, throws internal `LeaseLostError` to roll back Txn B (counts as `leaseLost`, not `failed`). If watcher is missing or non-open, commits as `alreadySettled`. If watcher is `open`, expires watcher + updates trace + syncs eval dataset and commits as `expired`.
     - **Failure handling**: On unexpected non-`LeaseLostError`, executes fenced update on `outbox_events` setting `lease_owner = NULL, lease_expires_at = NULL, last_error = truncateUtf8Bytes(scrubDurableText(errMsg, 4096), 4096)`, plus `dead_at = $now` when `attempt_count >= maxAttempts` else `available_at = $now + min(300_000, 1000 * 2 ** attempt_count) ms`, and increments `failed`.
     - Returns `{ claimed, expired, alreadySettled, failed, leaseLost }`.
3. **Cross-Isolate Concurrency Leases**:
   - `acquireConcurrencyLease({ scopeKey, holderId, maxConcurrent, leaseTtlMs })`: validates `maxConcurrent` (`1..100`) and `leaseTtlMs` (`1_000..3_600_000` ms). Inside one transaction: `SET LOCAL lock_timeout = '3000ms'`, `SELECT pg_advisory_xact_lock(hashtextextended('agent_concurrency_lease:' || $scopeKey, 20261215))`, `DELETE FROM agent_concurrency_leases WHERE scope_key = $scopeKey AND expires_at <= $now`, counts remaining rows for `scope_key`, returns `null` if `count >= maxConcurrent`, else inserts new lease row and returns it.
   - `releaseConcurrencyLease(leaseId)`: executes `DELETE FROM agent_concurrency_leases WHERE lease_id = $leaseId RETURNING lease_id`; returns `deleted.length > 0`.
4. **Redacted Eval Dataset & Retention**:
   - `listEvalDataset(filters?)`: joins `agent_eval_dataset_entries` with `agent_chat_traces`, filters by optional `bucket`, `agentName`, `variant`, `promptVersion`, `limit` (`1..200`, default `50`), batch-loads `agent_chat_spans`, and returns `{ entries, counts: { golden, failure } }`.
   - `annotateEvalEntry({ traceId, curatedNote })`: updates scrubbed `curated_note` (or `null` to clear) on `agent_eval_dataset_entries` and returns updated entry + joined trace (`null` if not in eval dataset).
   - `pruneRetention({ retentionDays = 90 })`: deletes expired `agent_concurrency_leases` (`expires_at <= now`), settled `agent_outcome_watchers` older than cutoff, and `agent_chat_traces` older than cutoff that have no row in `agent_eval_dataset_entries` and no `open` watcher; returns `{ prunedLeases, prunedWatchers, prunedTraces }`.

### Step 4: Unified `observability.*` Contract, Router, and Live Wiring (`packages/api`)

1. **`packages/api/src/contracts/observability-durable.ts`** (runtime-neutral Zod `.strict()` schemas):
   - Errors: `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT` (409), `VALIDATION_ERROR` (400), `STORAGE_ERROR` (503).
   - `traces.list`: `GET /observability/traces`, input `{ sessionId?, variant?, outcomeStatus?, limit? (1..200) }`, output `{ traces: ChatTraceSchema[], trajectorySummary: TrajectorySummarySchema, variantSummaries: VariantSummarySchema[] }`.
   - `traces.get`: `GET /observability/traces/{traceId}`, input `{ traceId }`, output `{ trace: ChatTraceSchema }`.
   - `watchers.register`: `POST /observability/watchers`, input `{ traceId, eventType, matchKey, timeoutMs (1..2_592_000_000), decayHalfLifeMs?, absentScore? (0..1), reason? }`, output `{ watcher: DurableWatcherOutputSchema }`.
   - `watchers.list`: `GET /observability/watchers`, input `{ status?, traceId?, eventType?, limit? (1..200) }`, output `{ watchers: DurableWatcherOutputSchema[] }`.
   - `watchers.receiveEvent`: `POST /observability/watchers/events`, input `{ eventType, matchKey, rawScore (0..1), occurredAt?, reason? }`, output `{ resolved: DurableWatcherOutputSchema[], expired: DurableWatcherOutputSchema[] }`.
   - `watchers.drainDue`: `POST /observability/watchers/drain`, input `{ limit? (1..100), leaseOwner? }`, output `{ claimed, expired, alreadySettled, failed, leaseLost }`.
   - `evalDataset.list`: `GET /observability/eval-dataset`, input `{ bucket?, agentName?, variant?, promptVersion?, limit? (1..200) }`, output `{ entries: EvalDatasetEntryOutputSchema[], counts: { golden, failure } }`.
   - `evalDataset.annotate`: `POST /observability/eval-dataset/annotate`, input `{ traceId, curatedNote: string | null }`, output `{ entry: EvalDatasetEntryOutputSchema }`.
2. **`packages/api/src/server/observability-durable.ts`**:
   - Every procedure (including read procedures, to exclude read-only agent viewers and API keys) runs `requireOperator` and checks `context.callerCanWrite === true`.
   - Emits one `agent.outcome_score` histogram observation per settled watcher in `watchers.receiveEvent` (for both resolved and lazily expired watchers).
3. **Live wiring (after `vertex-agent-assurances-dot2ngir3ka` merges)**:
   - **`packages/api/src/server/assistant.ts`**:
     - Constants `ASSISTANT_MAX_CONCURRENT_TURNS_PER_USER = 2` and `ASSISTANT_CONCURRENCY_LEASE_TTL_MS = 600_000` live in `packages/api/src/server/assistant-runtime.ts` (added by predecessor PR).
     - When `runtime.concurrencyLimiter === undefined` and `context.repositories.agentDurableOutcomes !== undefined`, `assistantSend` calls `acquireConcurrencyLease({ scopeKey: "assistant:" + userId, holderId: context.requestId, maxConcurrent: ASSISTANT_MAX_CONCURRENT_TURNS_PER_USER, leaseTtlMs: ASSISTANT_CONCURRENCY_LEASE_TTL_MS })`.
     - If `acquireConcurrencyLease` returns `null`, throws `RATE_LIMITED` (429). If it throws a DB error, maps via `mapStorageError` (`STORAGE_ERROR`).
     - Releases the lease via `releaseConcurrencyLease(lease.leaseId)` in pre-stream setup `catch` AND inside `runTurn`'s `finally` block (logging any release DB error without failing the turn).
     - At the end of `runTurn` (after `runAssistantTurn` finishes and `processChatTracer` closes the trace), looks up the completed trace by `traceId` and persists it via `upsertTrace` inside a best-effort `try/catch` (logging errors without failing the stream).
   - **`packages/api/src/server/observability.ts`**:
     - Merges `observabilityDurableRouter` onto `observabilityRouter`.
     - In `observability.recordOutcome`:
       - When `context.repositories.agentDurableOutcomes` is defined: calls `recordOutcome` in PostgreSQL first (returning `404 NOT_FOUND` if missing), then mirrors the updated outcome to `processChatTracer` if present in RAM, emits `agent.outcome_score`, and returns the PostgreSQL `ChatTrace` mapped to `ChatTraceSchema`.
       - When `context.repositories.agentDurableOutcomes` is undefined (in-memory unit tests): preserves existing `processChatTracer.setOutcome` behavior.

### Step 5: Scheduled Outbox Tick CLI (`scripts/`)

- **`scripts/agent-outcomes/tick.ts`**: dependency-injected runner `runAgentOutcomesTick({ env, createRepository?, stdout, stderr })`:
  - Env vars: `DATABASE_URL` (required), `AGENT_OUTCOMES_TICK_LIMIT` (default `50`, clamped `1..100`), `AGENT_OUTCOMES_LEASE_OWNER` (default `agent-outcomes-tick:<hostname>:<pid>`), `AGENT_OUTCOMES_RETENTION_DAYS` (default `90`, `0` skips pruning).
  - Opens a PostgreSQL pool (`createDatabaseClient`), runs `drainDueWatcherTimeouts` then `pruneRetention` (when `retentionDays > 0`), writes one-line JSON `{ ok: true, claimed, expired, alreadySettled, failed, leaseLost, prunedLeases, prunedWatchers, prunedTraces }` to `stdout`, closes the DB pool in `finally`, and returns exit code `0` (or writes error to `stderr` and returns `1` on config/DB failure).
- **`scripts/vertex-agent-outcomes-tick.ts`**: wires `process.env`, `process.stdout`, `process.stderr`, and assigns `process.exitCode`.
- **`package.json`**: adds `"vertex:agent-outcomes:tick": "bun --no-env-file scripts/vertex-agent-outcomes-tick.ts"`.

### Step 6: Verification & Acceptance Checks

1. **Unit tests (100% line/branch/function/statement coverage on all new files)**:
   - `packages/db/src/server/agent-durable-outcomes.test.ts`:
     - Trace/span upsert, span cap (200), redaction of secrets/IBKR accounts/secret keys, `[0, 1]` score clamping, decay math reference vectors, trajectory classifier precedence.
     - Watcher registration + `outbox_events` insert + single-open-watcher conflict (`DatabaseConflictError`).
     - `recordOutcome` settling open watcher + outbox row + preserving `curated_note`.
     - `receiveOutcomeEvent` pre-timeout decay scoring, late-event lazy expiry, sorted lock ordering, outbox settlement.
     - `drainDueWatcherTimeouts` Txn A claim, Txn B fenced settlement (`expired`, `alreadySettled`, `leaseLost` rollback), retry backoff, and dead-letter after `maxAttempts`.
     - `acquireConcurrencyLease` advisory lock + cap + TTL expiry + hard-delete `releaseConcurrencyLease`.
     - `listEvalDataset`, `annotateEvalEntry`, stale eval removal on re-score to `middling`/`pending`, and `pruneRetention`.
   - `packages/api/src/observability-durable.test.ts`: all 8 procedures, operator-write gating (refuses unauthenticated, read-only viewer, API key), validation/conflict/404 errors, `agent.outcome_score` metric emission per settled watcher, and cross-package math parity tests against `@darkfactory/observability/agent-assurances`.
   - `packages/api/src/assistant.test.ts` and `packages/api/src/observability.test.ts`: cross-isolate PostgreSQL lease acquisition/rejection/release/error handling, best-effort durable trace save, PostgreSQL-primary `observability.recordOutcome`.
   - `scripts/agent-outcomes/tick.test.ts`: success summary, retention skip (`0`), missing `DATABASE_URL`, and DB failure exit code `1` with pool cleanup.
2. **Real PostgreSQL integration tests**:
   - `tests/integration/agent-durable-outcomes.test.ts` run via `bun run test:integration` against an ephemeral `packages/testkit` Postgres database verifying all CHECK constraints, `UNIQUE (trace_id) WHERE status = 'open'`, `pg_advisory_xact_lock` under concurrent acquisitions, `FOR UPDATE SKIP LOCKED` fencing, and `ON DELETE CASCADE`.
3. **Repository lifecycle gates**:
   - `pnpm --filter @darkfactory/db exec bun run db:check`
   - `bun run openapi:generate && bun run openapi:check`
   - `bun run verify:core`
   - `bun run verify:prepush`
   - `bun run verify:coverage`
   - `bun run test:integration`
   - `pnpm exec vitest run --config vitest.config.ts --project acceptance scripts/init/init.acceptance.test.ts -t "renames a clone"` (verifies no repository owner name or template leak)
   - Run `egm-drift-report` (`read skill://egm-drift-report`) at final HEAD and fresh-context code review before marking the PR ready.

### Step 7: Rollback Plan

1. Stop any scheduled `vertex:agent-outcomes:tick` timer/cron on QuantVPS before reverting so it does not invoke removed scripts.
2. Revert the PR merge commit with `git revert -m 1 <merge-sha>`, restoring process-local `ChatTracer` and `ConcurrencyLimiter` in `assistant.ts` and `observability.ts` and removing the new `observability.*` sub-routes.
3. The migration only adds five new tables and does not alter existing tables, so reverting application code does not require dropping tables. Confirm any outbox-backlog alerting filters by `handler` (or mark any stranded `handler = 'agent.outcome.watcher.timeout'` rows `dead_at = now()` after rollback) so unpublished rows do not trigger false alerts.
