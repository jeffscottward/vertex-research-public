# Observability, structured logging and agent chat tracing

![Before and after: tagged logs, procedure latency, chat trace spans and the operator snapshot](observability-tracing-flow.svg)

Status: implemented (card vertex-gauntlet-observability-tracing, 2026-11-29). Classification: **Capability** (the `@darkfactory/observability` brick) plus one **Convention** (the log line syntax). The in-memory stores are an **Implementation** and may be replaced by an exporter later.

## Audit (before this change)

|Area|What existed|Gap|
|---|---|---|
|Request telemetry|`runWithRequestTelemetry` wraps each `/api/orpc` request in one OTel span (`orpc.request`) when an OTLP endpoint is configured|No per-procedure latency or error count; nothing to read when no exporter is configured|
|Semantic events|evlog sink and analytics fan-out with `redactSemanticEvent`|Business events only; not a log line format|
|Logs|Four `console.*` calls in `apps/web` and `packages/api`; the assistant wrote `console.info(JSON.stringify(entry))`|No module or operation tag, no request id, no shared redaction|
|Agent chat|`runAssistantTurn` keeps a per-turn tool trace (tool name, ok, duration) and one turn log line|No model-call span, no token count per call, no step grouping, no way to inspect recent turns|
|Research chat|The Vertex research chat worker runtime has its own durable state machine and evidence records|Out of scope here (see "Not in scope")|

## Design

### 1. Structured logger (`@darkfactory/observability/logger`)

- Every line starts with the turbo console tag `[module:op]`, for example `[orpc:todos.list]` or `[assistant:turn]`.
- `createLogger({ module, op?, mode?, minLevel?, correlation?, now?, write? })` returns `debug`, `info`, `warn`, `error`, `withOp(op)` and `withCorrelation({ requestId, traceId, spanId })`.
- Modes: `json` (default; one JSON object per line with `time`, `level`, `tag`, `module`, `op`, `message`, `correlation`, `fields`) and `pretty` (`<time> <LEVEL> [module:op] message req=… trace=… {fields}`). `logModeFrom` and `logLevelFrom` parse configuration text when a caller has it.
- Redaction: top-level token counts (finite numbers under names such as `inputTokens`, `outputTokens` or `tokens`) are kept as metrics. All other fields pass the existing `redact` (secret key names, bearer tokens, credential values, size limits), then a logger pass that removes broker account ids (`U1234567`, `DU1234567`, `F1234567`), text values of any field whose name contains `account`, and provider keys (`sk-…`). The message passes `scrubSecretText` and the same pass. Ids are cut to 128 characters and cannot contain spaces.
- Writing never throws into the caller.

### 2. Telemetry hooks (`@darkfactory/observability/telemetry-hooks`)

- `createTelemetryRecorder()` keeps count, errors, total, average, p50, p95 and max latency, last error code and last-seen time per operation name.
- Memory is bounded: 512 names (the contract has about 275 procedures); the rest count under `other` and a 200-sample latency window per name.
- `procedureTelemetryInterceptor` (`packages/api/src/server/observability.ts`) is the first client interceptor on both the RPC and the OpenAPI handler, so it also measures calls that the API key and agent viewer interceptors refuse. It records the typed oRPC error code (or `INTERNAL`), never the error message. A server failure (5xx or untyped) logs `[orpc:<procedure>] procedure failed` at error level; a client outcome (401, 403, 404, input errors) logs `procedure refused` at info level; a success slower than 1000 ms logs `slow procedure` at warn level. The call's result or error passes through unchanged.
- Streaming procedures (`assistant.send`) resolve when the stream starts, so their recorded latency is time to stream. The turn's own timing and outcome are in its chat trace.

### 3. Agent chat tracing (`@darkfactory/observability/chat-trace`)

- `createChatTracer()` keeps the 50 newest traces in memory, at most 200 spans each (extra spans count in `droppedSpans`).
- Each trace tracks session and parent lineage (`sessionId`, `parentTraceId`), configuration versions (`promptVersion`, `toolsetVersion`, `variant`), and a non-binary `outcome` (`status: "pending" | "scored" | "expired"`, `score` in `[0, 1]`, redacted `reason`, `updatedAt`). `setOutcome(traceId, input)` updates a trace's outcome and `listBySession(sessionId, limit?)` returns traces for one session newest first.
- `runAssistantTurn` takes optional `tracer`, `requestId`, `sessionId`, `parentTraceId`, `variant`, and `recordMetric`. When present it records:
  - the trace `assistant.turn` (session id, model, prompt/toolset versions, variant, mode, teach, request id, stop reason, steps, model calls, retries, total tokens, status and error code; a budget refusal is `BUDGET_EXCEEDED`, and an unexpected failure such as a budget store error closes the trace as `INTERNAL`);
  - `prompt.build` (message count, user message length);
  - `model.call.<n>` (tool choice, retries, input and output tokens, reply length, number of tool calls, latency, error code on failure);
  - `step.<n>` (number of tool calls) with one child `tool.<name>` span per tool call (result length, `tool_error` on failure);
  - domain-neutral OTel metrics (`agent.turn_duration_ms`, `agent.step_count` histograms; `agent.tokens`, `agent.tool_calls`, `agent.retries` counters).
- Attribute values are numbers, booleans or strings up to 120 characters, at most 16 keys, and pass the logger redaction. Top-level lineage, version, and outcome strings pass `scrubLogText(scrubSecretText(...))`. Prompt text, history, tool arguments, tool results and reply text are never recorded; a test checks this with marker strings.
- `assistant.send` passes the process tracer, the oRPC request id, `sessionId = thread.id`, and `context.span.recordMetric`.

### 4. Inspection, durable persistence, and outcome endpoints

- `observability.snapshot` (`GET /observability/snapshot`, input `traceLimit` 1-50, default 20) returns `generatedAt`, the procedure stats (slowest average first), the newest in-process chat traces, and `trajectorySummary` counts (`golden`, `failure`, `middling`, `pending`, `total`).
- `observability.recordOutcome` (`POST /observability/outcomes`) attaches a `pending`, `scored` (`[0, 1]`), or `expired` outcome (defaulting `expired` to score `0` when omitted) to a trace. When `repositories.agentDurableOutcomes` is configured, PostgreSQL is the primary store (settling any open watcher and outbox timeout row and syncing `agent_eval_dataset_entries`), then mirrors into `processChatTracer` and records the `agent.outcome_score` OTel histogram when a numeric score is present.
- Durable PostgreSQL endpoints (card `vertex-agent-durable-outcomes-db`, [durable-agent-outcomes-design.md](durable-agent-outcomes-design.md)):
  - `observability.traces.list` (`GET /observability/traces`) and `observability.traces.get` (`GET /observability/traces/{traceId}`): query redacted traces, ordered spans, trajectory bucket counts, and per-variant outcome summaries from `agent_chat_traces` and `agent_chat_spans`.
  - `observability.watchers.register` (`POST /observability/watchers`), `observability.watchers.list` (`GET /observability/watchers`), `observability.watchers.receiveEvent` (`POST /observability/watchers/events`), and `observability.watchers.drainDue` (`POST /observability/watchers/drain`): manage outbox-backed deferred outcome watchers (`agent_outcome_watchers` + `outbox_events`) with exponential time decay, SHA-256 hashed match keys, and fenced `FOR UPDATE SKIP LOCKED` timeout sweeps.
  - `observability.evalDataset.list` (`GET /observability/eval-dataset`) and `observability.evalDataset.annotate` (`POST /observability/eval-dataset/annotate`): inspect and annotate curated `golden` and `failure` trajectories in `agent_eval_dataset_entries` without duplicating trace/span blobs or writing JSON files.
- Cross-isolate concurrency leases and write-through persistence in `assistant.send`: when `repositories.agentDurableOutcomes` is configured (and no test limiter override is injected), `assistant.send` acquires a PostgreSQL advisory-locked lease in `agent_concurrency_leases` (failing closed with `STORAGE_ERROR` on DB outage and returning `RATE_LIMITED` at the per-user cap), persists the finished redacted `ChatTrace` best-effort at turn completion (including failed turns), and releases the lease via hard delete in `finally`.
- Scheduled maintenance CLI: `bun run vertex:agent-outcomes:tick` (`scripts/vertex-agent-outcomes-tick.ts`) drains due watcher timeout outbox rows and prunes expired leases, old settled watchers, and non-curated traces older than the retention window (default 90 days) while preserving curated eval traces.
- Access: operators only. `requireOperator` runs first; every `observability.*` handler then refuses read-only agent viewers (`callerCanWrite` false), because chat traces describe the operator's own turns. API keys are refused by the key scope interceptor (the `observability` root is not on the key list).

## Limits and trade-offs

- Procedure stats and `observability.snapshot` remain per-process diagnostic views; durable cross-isolate traces, outcomes, deferred watchers, concurrency leases, and golden/failure eval datasets live in PostgreSQL (`packages/db/src/schema/agent-durable-outcomes.ts`).
- No JSON data files are written (golden rules 6 and 13 hold).
- No new dependency, no new external queue service, and zero changes to trading execution, arming, or risk paths.

## Not in scope

- The Vertex research chat worker (`vertex-research-chat-*`): it has its own durable run records and privacy rules; tracing it needs its own design.
- A portal page for the snapshot. The endpoint is the inspection view for now.
- Migrating the two remaining `console.error` calls in `apps/web` (`academy-lessons.ts`, `server-session.ts`).

## Review

A fresh-context review of this design and of the code diff was run before the PR; its findings and their resolutions are in the PR description. The Elephant-Goldfish Model plugin is not installed on the Boat worker, so the review used a fresh-context reviewer subagent with this document and the diff only.

## Verification

- `pnpm exec vitest run --config vitest.config.ts --project unit packages/observability packages/api`
- New files at 100% lines, branches, functions and statements: `logger.ts`, `telemetry-hooks.ts`, `chat-trace.ts`, `packages/api/src/server/observability.ts`, `packages/api/src/contracts/observability.ts`.
