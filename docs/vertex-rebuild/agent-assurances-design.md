# Production-Agent Assurances in Vertex Research

| Field | Value |
| --- | --- |
| Status | Version 2 (resolved after 8-reviewer EGM Goldfish review, 2026-12-15) |
| Card | `vertex-agent-assurances-dot2ngir3ka` (owner Discord message (private), 2026-12-15) |
| Capability | `@darkfactory/observability` (`agent-assurances.ts`, `chat-trace.ts` lineage and outcome fields, `otel.ts` histograms and `agent.*` metrics) |
| Implementation | `packages/api` OpenRouter bounded retry, per-process lease concurrency guard, `observability.recordOutcome`, and live assistant metric/trace wiring |
| Convention | `.agents/skills/agent-assurances/SKILL.md` for live outcome attachment, trajectory triage, and A/B rollout evaluation |

## 0 Glossary and Repository Context

- **DarkFactory vs. Vertex Research**: Vertex Research is a research-first trading platform built downstream of the reusable DarkFactory monorepo template (`@darkfactory/*` workspace packages). Domain-neutral bricks such as `@darkfactory/observability` stay free of Vertex-specific names.
- **No shares ever / arming**: Vertex Research trading safety rules (`AGENTS.md`). The platform never opens or adds to equity share positions, and live execution requires an explicit human-signed arm record. This design touches zero trading, order, arming, or risk-gate paths.
- **No JSON data files**: Repository rule (`AGENTS.md`, Golden Rule 13) enforced by `bun run test:json-data`: runtime application data never lives in JSON files.
- **Worker isolate**: A short-lived V8 execution instance on Cloudflare Workers (or a single Node process on QuantVPS). Process-local RAM is isolated per instance and resets on restart.
- **Follow-up card**: Tracked work item created via the workspace tracker (`fm add ... --why-not-fixed "<kind>: <why>"`) for items too large for one PR or gated on an owner decision.

## 1 Problem and Audit Summary

We audited Vertex Research across TypeScript (`packages/ai`, `packages/api`, `packages/db`, `packages/jobs`, `packages/observability`, `packages/operator`, `tests/`) and Python (`services/research`, `services/host`, `services/vibe-trading`). The baseline is the 12 production-agent assurances from Cole Medin's interview with Inngest founder Tony Holdstock-Brown ([YouTube video `doT2Ngir3KA`](https://youtu.be/doT2Ngir3KA)).

| # | Production-Agent Assurance | Current Status | Key Existing Anchor | Main Gap |
| --- | --- | --- | --- | --- |
| 1 | Durable step-level execution and resumability | Partial | `packages/jobs/src/server/workflow-repository/effects.ts` | `createOpenRouterClient` runs zero retries; `runAssistantTurn` and Python runners (`services/research/agents/orchestrator.py`, `services/research/adapters/chat_consumer.py`) lack step checkpoints |
| 2 | Multi-instance / multi-tenant isolation and fair concurrency/rate caps | Partial | `packages/jobs/src/server/workflow-repository/runs.ts` | `assistant.send` allows unlimited parallel turns per user; process-local trace and telemetry stores diverge across isolates |
| 3 | Inter-agent orchestration and steering | Partial | `packages/db/src/schema/vertex-research-chat-debate.ts` | Research Chat roster experts (`packages/api/src/server/vertex-research-chat.ts`) are unavailable; no dynamic parent-to-child steering bus |
| 4 | Context-isolated subagent research and accessible memory | Partial | `packages/api/src/server/mcp.ts` response presenters | No context-isolated research subagents; no durable agent memory store |
| 5 | Token-efficient orchestrator-side progress monitoring | Partial | `packages/jobs/src/server/workflow-worker.ts` heartbeats | No parent-side child timeout aggregator; `agent_model_runs` lacks a stale-run reaper |
| 6 | Orchestration-level observability and lineage | Partial | `packages/observability/src/chat-trace.ts`, `agent_model_run_events` | `ChatTrace` lacks `sessionId`, `parentTraceId`, version tags, and non-binary outcomes; traces live in RAM only |
| 7 | Session-level and per-agent non-binary outcome scoring (`0..1` + `pending`) | Missing | `packages/api/src/agent-model-benchmark.ts` (offline ratings only) | Only binary `ok`/`error` status exists on chat traces and workflow runs |
| 8 | Deferred event-driven outcome watching with timeouts and decay | Missing | `packages/db/src/schema/index.ts` (`outbox_events`) | No deferred event-driven outcome watcher, absent-signal timeout, or time-decay function |
| 9 | Production metrics, histograms, and alerting beyond offline evals | Partial | `packages/observability/src/server/otel.ts` | OTel allowlist permits only 1 counter (`darkfactory.semantic_event`) and zero histograms; no agent metrics emitted or alerted |
| 10 | Live adaptation, prompt/model/tool versioning, and A/B rollouts | Partial | `packages/db/src/schema/index.ts` (`agent_model_runs.variant`) | Assistant prompt and toolset carry no version tags; no deterministic traffic-splitting router |
| 11 | Online golden and failure dataset curation from production trajectories | Missing | `tests/integration/semantic-layer/` (offline fixtures only) | No online trajectory classifier or Postgres curation dataset |
| 12 | Self-improvement skills and agent-readable diagnostics | Partial | `packages/api/src/server/mcp.ts` (`model_runs_*` tools) | No repository skill documenting outcome attachment, trajectory triage, or A/B rollouts |

## 2 Scope, Goals, and Non-Goals

### 2.1 Goals for This Change

1. Reduce transient OpenRouter failures in the research assistant (`createOpenRouterClient` via `createAssistantRuntime`) using bounded, jittered, abort-safe exponential backoff retries with a hard total wall-clock cap, retrying only transient errors before any text or tool-call delta is emitted.
2. Cap concurrent assistant turns per user within each server process (`ASSISTANT_MAX_CONCURRENT_TURNS_PER_USER = 2`) using an injected lease-based concurrency limiter so one operator cannot exhaust per-process memory or stall slots indefinitely.
3. Add browser-safe, zero-dependency production-agent assurance primitives in `@darkfactory/observability/agent-assurances`:
   - Continuous `[0, 1]` score clamping and exponential time-decay scoring.
   - Bounded deferred event-driven outcome watcher (`createOutcomeWatcher`) with lazy pull-on-read expiry, explicit `expireDue` sweep, and direct outcome sink updates.
   - Deterministic Park-Miller modular basis-point variant routing (`assignVariant`, supporting 0% opt-in canary arms and sub-1% weights) and variant summary aggregation (`summarizeVariants`).
   - Four-bucket redacted trajectory classification (`classifyTrajectory`: `golden`, `failure`, `middling`, `pending`).
4. Upgrade `ChatTracer` (`packages/observability/src/chat-trace.ts`) as the single in-process trace and outcome store (`sessionId`, `parentTraceId`, `promptVersion`, `toolsetVersion`, `variant`, `outcome`), wire `sessionId = thread.id`, `promptVersion`, `toolsetVersion`, and `variant` in `assistant.send`/`runAssistantTurn`, expose `observability.recordOutcome` (`POST /observability/outcomes`), and include classified trajectory summaries in `observability.snapshot`.
5. Add OpenTelemetry histogram support (`kind?: "counter" | "histogram"`), span-independent `recordMetric` on `TelemetryPort`, and domain-neutral `agent.*` production metrics in `packages/observability/src/server/otel.ts`, wired live in `runAssistantTurn` and `observability.recordOutcome`.
6. Add `.agents/skills/agent-assurances/SKILL.md` documenting the live, executable workflow using `observability.snapshot`, `observability.recordOutcome`, `model_runs_*` MCP tools, and `@darkfactory/observability/agent-assurances`.

### 2.2 Non-Goals and Deferred Follow-Up Cards

These items require schema migrations across multiple subsystems or belong in separate focused PRs. Each receives a follow-up card filed with `--why-not-fixed`:

1. **Durable Postgres persistence**: tables and `outbox_events` worker for persistent trajectories, cross-isolate concurrency leases, durable outcome scores, deferred outcome watchers, and golden/failure eval datasets.
2. **Step-level checkpointing and stale-run reaper**: Postgres step checkpoints for `runAssistantTurn`, Python checkpointing for `ResearchOrchestrator` and `ApprovedChatConsumer`, and a stale-run reaper on `agent_model_runs`.
3. **Production agent alerting and rollout UI**: threshold alerts for error spikes, p95 latency regressions, and outcome drops routed to `ntfy`/Discord, plus a Postgres-backed A/B rollout config screen.
4. **Multi-agent steering and accessible memory**: dynamic parent-to-child steering bus, context-isolated research subagents, and a durable agent memory store.
5. **Unused adapter retries**: `packages/ai/src/server/groq.ts` currently has zero production callers in Vertex Research and stays unchanged until a real caller uses it.
6. **Trading and semantic-layer isolation**: zero edits to live trading, orders, arming, risk limits, or the assistant MCP tool catalogue (preserving `tests/integration/semantic-layer/eval-replay.test.ts`).

## 3 Proposed Architecture

![Before and after: bounded LLM retries, per-user concurrency guard, session lineage, 0..1 outcome scoring, deferred watchers, OTel histograms, and A/B rollout routing](agent-assurances-flow.svg)

Component boundaries and live request flow:

1. **Ingress and Per-Process Concurrency Guard (`packages/api/src/server/assistant.ts`)**: `assistant.send` verifies operator auth, configuration, thread ownership, and daily DB budget (`assistant_usage`), then acquires a leased concurrency slot from an injected `ConcurrencyLimiter` (`ASSISTANT_MAX_CONCURRENT_TURNS_PER_USER = 2`, `leaseTtlMs = 600_000`) before persisting the user message. A rejected acquire returns `RATE_LIMITED` (`429`) without writing an orphaned user row. The slot releases inside `runTurn`'s `finally` block (before `stream.end()`), and any pre-`runTurn` DB error releases the slot in a `try/catch`.
2. **Bounded Retry Model Client (`packages/api/src/server/assistant-runtime.ts`)**: `createAssistantRuntime` constructs `createOpenRouterClient` with `maxRetries: 2` (direct callers of `createOpenRouterClient` keep `maxRetries: 0` by default). Each attempt uses a fresh `AbortController` bounded by both per-attempt `timeoutMs` and an overall `totalTimeoutMs` (`90_000` ms). Only errors with `retryable === true` (HTTP `408`, `429`, `500–599`, network failure, per-attempt timeout, or pre-delta stream cut) retry, and only while no text or tool-call delta has been emitted (`emittedAnyDelta === false`).
3. **Single-Source Trace, Outcome, and Metrics Pipeline (`packages/observability` + `packages/api`)**:
   - `runAssistantTurn` starts a `ChatTrace` carrying `sessionId` (`thread.id`), `parentTraceId` (`null` for top-level turns), `promptVersion`, `toolsetVersion`, `variant` (`"control"` by default), and default `outcome: { status: "pending", score: null, reason: null, updatedAt: null }`.
   - On turn exit, `runAssistantTurn` emits domain-neutral OTel metrics via an optional `recordMetric` hook (`agent.turn_duration_ms`, `agent.step_count` histograms; `agent.tokens`, `agent.tool_calls`, `agent.retries` counters).
   - Operators and agent tools record post-turn non-binary outcomes via `observability.recordOutcome` (`POST /observability/outcomes`), which updates the trace in `processChatTracer` and emits the `agent.outcome_score` histogram.
   - `observability.snapshot` (`GET /observability/snapshot`) returns procedure stats, upgraded `chatTraces`, and computed `trajectorySummary` counts (`golden`, `failure`, `middling`, `pending`).
   - `@darkfactory/observability/agent-assurances` provides `createOutcomeWatcher`, `assignVariant`, `summarizeVariants`, and `classifyTrajectory`, delegating outcome writes directly to `ChatTracer.setOutcome` (or any callback sink) so there is zero split-brain state.

## 4 Alternatives Considered

| Decision | Chosen Approach | Rejected Alternative | Reason for Rejection |
| --- | --- | --- | --- |
| Concurrency guard scope | Injected per-process `ConcurrencyLimiter` with self-expiring leases; cross-isolate quota remains in Postgres `assistant_usage` | New Postgres lock table or Durable Object in this PR | Requires DB migrations and Cloudflare DO binding changes; deferred to follow-up card 1 while delivering immediate per-process backstop |
| Groq adapter retries | Leave `packages/ai/src/server/groq.ts` untouched | Add retry loop with `maxRetries: 0` default | Zero production callers in Vertex Research today; violates YAGNI |
| A/B variant bucketing | Pure deterministic Park-Miller modular basis-point bucketing (`0..9999`) | PostHog feature flags | PostHog is an optional capability gated by analytics consent and unavailable offline or in deterministic unit tests |
| Outcome storage in this PR | Single in-process `ChatTracer` store + callback-wired `createOutcomeWatcher` | Separate in-memory `OutcomeStore` map alongside `ChatTracer` | Two disconnected maps with different capacities (500 vs 50) cause split-brain state drift |
| OTel metric naming | Domain-neutral `agent.*` metrics inside `@darkfactory/observability` | Hardcoded `vertex.agent.*` names inside `@darkfactory/observability` | Couples the generic DarkFactory `product` brick to Vertex-specific domain naming |

## 5 Risks, Limits, and Mitigations

| Risk / Limit | Impact | Mitigation |
| --- | --- | --- |
| Multi-isolate state isolation on Cloudflare Workers | Per-process concurrency cap (`2`), `ChatTracer` (50 traces), and in-memory watchers do not coordinate across isolates and reset on isolate eviction | Documented explicitly as per-isolate diagnostics and memory backstop; Postgres `assistant_usage` enforces cross-isolate daily budgets; durable Postgres store is tracked in follow-up card 1 |
| Retry latency and DB connection hold time | Naive retries across 60 s timeouts could pin a request-scope DB connection for 180+ s | Hard `totalTimeoutMs` wall-clock cap (`90_000` ms) across attempts; retries skip if remaining budget is under `1_000` ms; jitter + capped `Retry-After` prevent synchronized storms |
| Hung internal MCP tool holding a concurrency slot | Two hung tools could exhaust a user's `2` slots until process restart | Lease TTL (`leaseTtlMs = 600_000` ms) auto-reclaims expired slots on `acquire()` |
| Secret or account-ID leakage in new trace fields and outcome reasons | Raw credentials or broker account IDs could appear in `observability.snapshot` or OTel metrics | All new `ChatTrace` strings and `outcome.reason` pass `scrubLogText(scrubSecretText(v))`; OTel agent metric attributes allow only fixed enum values plus bounded 64-char scrubbed strings; prompt/tool/reply payloads remain excluded |
| HTTP `429` code distinction (`BUDGET_EXCEEDED` vs `RATE_LIMITED`) | Both map to HTTP `429` | Distinct typed oRPC error codes (`BUDGET_EXCEEDED` vs `RATE_LIMITED`) with clear messages; existing clients checking `error.code` stay unaffected |
| OTel metric flush in Workers `waitUntil` | `PeriodicExportingMetricReader` buffers histograms for 60 s | Existing request-scope telemetry lifecycle handles `forceFlush` at request end; documented as a limit for post-response streaming tasks until Worker flush hook lands in follow-up card 1 |
| Single-tenant operator visibility in `observability.snapshot` | Any write-capable operator sees process-wide traces (including `sessionId` = `thread.id`) | Matches existing operator-only access policy (`observability.ts`); read-only viewers and API keys remain refused |

## 6 Detailed Implementation Plan

### Target File Allowlist

- **Modify**: `packages/observability/package.json`
- **Modify**: `packages/observability/src/index.ts`
- **Modify**: `packages/observability/src/port.ts`
- **Modify**: `packages/observability/src/chat-trace.ts`
- **Modify**: `packages/observability/src/chat-trace.test.ts`
- **Create**: `packages/observability/src/agent-assurances.ts`
- **Create**: `packages/observability/src/agent-assurances.test.ts`
- **Modify**: `packages/observability/src/server/otel.ts`
- **Modify**: `packages/observability/src/server/otel.test.ts`
- **Modify**: `packages/observability/src/server/otel.export.test.ts`
- **Modify**: `packages/observability/src/server/boundary.test.ts`
- **Modify**: `packages/api/src/contracts/observability.ts`
- **Modify**: `packages/api/src/server/observability.ts`
- **Modify**: `packages/api/src/observability.test.ts`
- **Modify**: `packages/api/src/contracts/assistant.ts`
- **Modify**: `packages/api/src/server/assistant-runtime.ts`
- **Modify**: `packages/api/src/server/assistant.ts`
- **Modify**: `packages/api/src/assistant.test.ts`
- **Modify**: `packages/api/openapi.json` (generated via `bun run openapi:generate`)
- **Create**: `.agents/skills/agent-assurances/SKILL.md`
- **Modify**: `docs/vertex-rebuild/observability-tracing.md`

### Step 1: OTel Histogram Support, Span-Independent `recordMetric`, and `agent.*` Metric Allowlist

- **`packages/observability/src/port.ts` (Modify)**:
  - Add `export type MetricKind = "counter" | "histogram";` and optional `kind?: MetricKind` to `MetricObservation` (default `"counter"`).
  - Add optional `recordMetric?: (metric: MetricObservation) => void` to `TelemetryPort` so async/post-span callers can emit metrics without synthetic spans while existing mocks stay valid.
- **`packages/observability/src/server/otel.ts` (Modify)**:
  - Import `type Histogram` from `@opentelemetry/api` and `scrubLogText` from `../logger.ts` plus `scrubSecretText` from `../redaction.ts`.
  - Define two strict metric allowlists:
    - Counters: `"darkfactory.semantic_event"`, `"agent.tokens"`, `"agent.tool_calls"`, `"agent.retries"`.
    - Histograms: `"agent.turn_duration_ms"`, `"agent.step_count"`, `"agent.outcome_score"`.
  - Keep `semanticMetricAttributes` unchanged exclusively for `"darkfactory.semantic_event"`.
  - Add `agentMetricAttributes` using Proxy-safe `Object.getOwnPropertyDescriptor` inside `try/catch`, accepting only non-empty strings on allowlisted keys:
    - Fixed enum sets: `mode` (`"plan" | "act"`), `stopReason` (`"completed" | "step_limit" | "budget" | "stopped" | "error"`), `outcomeStatus` (`"pending" | "scored" | "expired"`).
    - Bounded scrubbed identifiers (max 64 chars, whitespace-collapsed, trimmed, `scrubLogText(scrubSecretText(v))`): `agent`, `variant`.
  - Implement shared `recordMetric(metric)` on the runtime (and delegate `SpanHandle.recordMetric` to it):
    - Reject non-finite or `< 0` values, reject `value > 1` for `"agent.outcome_score"`, and require strict kind match (`(metric.kind ?? "counter") === "histogram"` for histogram names, `"counter"` for counter names).
    - Lazily create and cache `meter.createCounter` / `meter.createHistogram`.
  - Expose no-op `recordMetric` on `createInactiveRuntime`.

### Step 2: Lineage, Versioning, and Non-Binary Outcomes on `ChatTracer`

- **`packages/observability/src/chat-trace.ts` (Modify)**:
  - Import `scrubLogText` from `./logger.ts` and `scrubSecretText` from `./redaction.ts`.
  - Helper `sanitizeTraceText(value: string, max: number): string` applies `shortText(scrubLogText(scrubSecretText(value)), max)`.
  - Add types:
    - `ChatTraceOutcomeStatus = "pending" | "scored" | "expired"`
    - `ChatTraceOutcome = Readonly<{ status: ChatTraceOutcomeStatus; score: number | null; reason: string | null; updatedAt: string | null }>`
    - `ChatTraceOutcomeInput = Readonly<{ status: ChatTraceOutcomeStatus; score?: number | null; reason?: string | null }>`
  - Extend `ChatTraceStart` with optional `sessionId?: string`, `parentTraceId?: string`, `promptVersion?: string`, `toolsetVersion?: string`, `variant?: string`.
  - Extend `ChatTrace` with `sessionId: string | null`, `parentTraceId: string | null`, `promptVersion: string | null`, `toolsetVersion: string | null`, `variant: string | null`, and `outcome: ChatTraceOutcome` (initialized to `{ status: "pending", score: null, reason: null, updatedAt: null }`).
  - Freeze `{ ...rest.outcome }` inside `freezeTrace`.
  - Add methods on `ChatTracer`:
    - `setOutcome(traceId: string, input: ChatTraceOutcomeInput): boolean`: returns `false` if `traceId` is absent. For `status === "pending"`, sets `score = null`. For `status === "scored"`, requires a finite `input.score` (throws `RangeError` if omitted or non-finite) and clamps into `[0, 1]` rounded to 4 decimals. For `status === "expired"`, accepts optional finite `score` (clamped into `[0, 1]`, or `null` if omitted/null; throws `RangeError` if non-finite). Sanitizes `reason` via `sanitizeTraceText(reason, ATTRIBUTE_TEXT_MAX)` (empty -> `null`). Sets `updatedAt = now().toISOString()` and returns `true`.
    - `listBySession(sessionId: string, limit?: number): readonly ChatTrace[]`: returns matching traces newest-first; `limit === undefined || limit <= 0` returns all matches.

### Step 3: Agent Assurances Primitives (`packages/observability/src/agent-assurances.ts`)

- **Browser/workerd constraint**: Web-standard APIs only; zero `node:*` imports. Use `import type { ChatTrace, ChatTraceOutcomeInput } from "./chat-trace.ts"` to prevent circular runtime imports.
- **Exports**: Register `"./agent-assurances"` in `packages/observability/package.json`, re-export from `packages/observability/src/index.ts`, and verify browser-safety in `packages/observability/src/server/boundary.test.ts`.
- **Exact APIs and edge-case rules**:
  1. `clampUnitScore(score: number): number`: throws `RangeError` if `!Number.isFinite(score)`; clamps to `[0, 1]`, rounds to 4 decimal places (`Math.round(clamped * 10_000) / 10_000`), normalizes `-0` to `0`.
  2. `computeDecayedScore(rawScore: number, elapsedMs: number, decayHalfLifeMs?: number): number`: clamps `rawScore` via `clampUnitScore` first; throws `RangeError` if `!Number.isFinite(elapsedMs)` or `elapsedMs < 0`; when `decayHalfLifeMs === undefined`, returns the clamped score; otherwise throws `RangeError` if `!Number.isFinite(decayHalfLifeMs) || decayHalfLifeMs <= 0`, and returns `clampUnitScore(base * 0.5 ** (elapsedMs / decayHalfLifeMs))`.
  3. `createOutcomeWatcher(options)`: bounded capacity (`capacity` default `500`, FIFO eviction of oldest entries when full), injectable `now?: () => number` (default `Date.now`), `createId?: () => string` (default `() => crypto.randomUUID()`), and `onOutcome: (traceId: string, outcome: ChatTraceOutcomeInput) => void` sink (connects directly to `tracer.setOutcome`).
     - `register(input)`: validates finite `timeoutMs > 0` and optional `decayHalfLifeMs > 0`, `absentScore` (default `0`, clamped via `clampUnitScore`), records `registeredAtMs = now()`, `expiresAtMs = registeredAtMs + timeoutMs`, status `"open"`, and calls `onOutcome(traceId, { status: "pending", score: null, reason: input.reason ?? null })`.
     - Lazy expiry helper `expireDue(nowMs = now())`: transitions every `"open"` watcher with `nowMs >= expiresAtMs` to `"expired"`, calls `onOutcome(traceId, { status: "expired", score: watcher.absentScore, reason: "outcome_timeout" })`, and returns the newly expired records. Invoked automatically at the start of `get`, `listOpen`, and `receiveEvent` so overdue watchers never read as open.
     - `receiveEvent(event)`: validates finite `occurredAtMs = event.occurredAtMs ?? now()`, runs `expireDue(occurredAtMs)` first, then resolves every remaining `"open"` watcher matching `(eventType, matchKey)` (strictly `occurredAtMs < expiresAtMs`), computes `decayedScore = computeDecayedScore(event.rawScore, Math.max(0, occurredAtMs - watcher.registeredAtMs), watcher.decayHalfLifeMs)`, marks watcher `"resolved"`, calls `onOutcome(traceId, { status: "scored", score: decayedScore, reason: event.reason ?? null })`, and returns resolved records.
     - `get(watcherId)` and `listOpen()`.
  4. `assignVariant(config, subjectId)`: validates non-empty `experimentId`, non-empty `subjectId`, non-empty `variants` with unique names, non-negative integer `weightBps` summing to `10_000` with at least one variant `> 0`, and validates any `optInOverrides` target exists in `variants` (throws `RangeError` on invalid config). Computes a deterministic Park-Miller modular hash (`48_271`, mod `2_147_483_647` with two avalanche rounds) over `${experimentId}:${subjectId}` mod `10_000` (`bucket` in `0..9999`). If trimmed `optInOverrides?.[subjectId]` matches a variant name, returns that variant (trimmed) with `matchedOverride: true`; otherwise walks cumulative `weightBps` boundaries and returns `matchedOverride: false`.
  5. `summarizeVariants(traces, controlVariant?)`: groups `ChatTrace` records by `trace.variant ?? "unassigned"`. Counts `total`, `scored`, `expired`, `pending`, `errors`; computes `meanScore`, `minScore`, `maxScore` over traces with non-null numeric `outcome.score` (`null` when zero numeric outcomes); computes `deltaVsControl` (rounded to 4 decimals, or `null` when `controlVariant` is absent or has `meanScore === null`).
  6. `classifyTrajectory(trace, options?)`: defaults `goldenMinScore = 0.85`, `failureMaxScore = 0.4`; throws `RangeError` if thresholds are non-finite or `!(0 <= failureMaxScore && failureMaxScore < goldenMinScore && goldenMinScore <= 1)`. Rules:
     - `trace.status === "error"` or `trace.outcome.status === "expired"` or `(trace.outcome.score !== null && trace.outcome.score <= failureMaxScore)` -> `"failure"`.
     - `trace.status === "open"` or `trace.outcome.status === "pending"` -> `"pending"`.
     - `trace.outcome.score !== null && trace.outcome.score >= goldenMinScore` -> `"golden"`.
     - Otherwise -> `"middling"`.
  7. `summarizeTrajectories(traces, options?)`: returns `{ golden, failure, middling, pending, total }` counts.

### Step 4: Observability Contract & Live `observability.recordOutcome` Procedure (`packages/api`)

- **`packages/api/src/contracts/observability.ts` (Modify)**:
  - Add `ChatTraceOutcomeSchema` and extend `ChatTraceSchema` with `sessionId`, `parentTraceId`, `promptVersion`, `toolsetVersion`, `variant`, and `outcome`.
  - Add `TrajectorySummarySchema` (`golden`, `failure`, `middling`, `pending`, `total`) to `ObservabilitySnapshotSchema`.
  - Add `ObservabilityRecordOutcomeInputSchema` (`traceId`, `status`, optional `score`, optional `reason`), `ObservabilityRecordOutcomeOutputSchema` (`recorded: boolean`, `trace: ChatTraceSchema`), and `NOT_FOUND: { message: "Trace not found", status: 404 }` to `OBSERVABILITY_API_ERRORS`.
  - Add `recordOutcome` (`POST /observability/outcomes`) to `observabilityContract`.
- **`packages/api/src/server/observability.ts` (Modify)**:
  - Clone `outcome: { ...trace.outcome }` in `observabilitySnapshot` and compute `trajectorySummary: summarizeTrajectories(chatTraces)`.
  - Implement operator-only (`requireOperator` + `context.callerCanWrite === true`) `recordOutcome` handler calling `processChatTracer.setOutcome(...)` (throwing `NOT_FOUND` when missing), emitting `agent.outcome_score` histogram via `context.telemetry?.recordMetric` when `score !== null`, and returning the updated `ChatTrace`.

### Step 5: OpenRouter Bounded Retries, Concurrency Limiter, and Live Assistant Wiring (`packages/api`)

- **`packages/api/src/contracts/assistant.ts` (Modify)**:
  - Add `RATE_LIMITED: { status: 429, message: "Too many concurrent assistant turns" }` to `ASSISTANT_API_ERRORS`.
- **`packages/api/src/server/assistant-runtime.ts` (Modify)**:
  - Export `ASSISTANT_PROMPT_VERSION = "assistant-prompt-v1"` and `ASSISTANT_TOOLSET_VERSION = "assistant-tools-v1"`.
  - Keep `AssistantModelErrorCode = "NOT_CONFIGURED" | "UPSTREAM_ERROR"`. Add `readonly retryable: boolean` (default `false`) and `readonly retries: number` (default `0`) plus optional `readonly retryAfterMs?: number` to `AssistantModelError`.
  - Exact retryability matrix:
    - **Retryable (`true`)**: HTTP `408`, `429`, `500–599`, network `doFetch` failure, per-attempt timeout, and stream read/cut-off errors while `emittedAnyDelta === false`.
    - **Non-retryable (`false`)**: `NOT_CONFIGURED`, HTTP `400`, `401`, `402`, `403`, `404`, `422`, `3xx`, `maxBytes` exceeded, invalid JSON, and provider in-body `error` objects.
  - Extend `OpenRouterClientOptions` with `maxRetries?: number` (default `0`, clamped `0..5`), `retryDelayMs?: number` (default `250`, clamped `0..5000`), `totalTimeoutMs?: number` (default `90_000`, clamped `1..300_000`), `sleep?: (ms: number, signal?: AbortSignal) => Promise<void>`, `random?: () => number`, and `clock?: () => number`.
  - Inside `complete`: fresh per-attempt `AbortController` + timeout capped to remaining `totalTimeoutMs` budget; track `emittedAnyDelta` (set true on any `onText` call OR any streamed `tool_calls` chunk); retry only when `error.retryable && !emittedAnyDelta && !stopped() && attempt < maxRetries` and remaining wall-clock budget `>= 1000` ms (or `remaining > 0` when `totalTimeoutMs < 1000`). Compute delay = `min(remainingBudget, retryAfterMs ?? jitteredBackoff)` where `jitteredBackoff = Math.round(retryDelayMs * 2 ** attempt * (0.5 + 0.5 * random()))`. If `stopSignal?.aborted` before or during sleep, return `{ ...nothingYet, retries: attempt }`.
  - Add optional `retries?: number` to `AssistantCompletion`.
  - Pass `maxRetries: dependencies.maxRetries ?? 2` (and optional `retryDelayMs`, `totalTimeoutMs`) in `createAssistantRuntime` (adding optional overrides to `AssistantDependencies` and `AssistantRuntime`).
  - Add optional `sessionId?: string`, `parentTraceId?: string`, `variant?: string`, and `recordMetric?: (metric: MetricObservation) => void` to `AssistantTurnInput`; add `promptVersion`, `toolsetVersion`, `sessionId?`, `variant?` to `AssistantLogEntry`.
  - Wire `sessionId`, `parentTraceId`, `promptVersion: ASSISTANT_PROMPT_VERSION`, `toolsetVersion: ASSISTANT_TOOLSET_VERSION`, `variant: input.variant ?? "control"` into `input.tracer?.start(...)`, record `retries` on both `ok` and `error` `model.call.<n>` spans, and emit `agent.turn_duration_ms`, `agent.step_count`, `agent.tokens`, `agent.tool_calls`, and `agent.retries` via `input.recordMetric` in `logTurn`.
- **`packages/api/src/server/assistant.ts` (Modify)**:
  - Export `ASSISTANT_MAX_CONCURRENT_TURNS_PER_USER = 2`, `ASSISTANT_CONCURRENCY_LEASE_TTL_MS = 10 * 60_000`, `createConcurrencyLimiter(maxPerKey, options?)` (returning `{ acquire(key): (() => void) | null, active(key): number, reset(): void }`, with self-expiring lease timestamps, idempotent single-use release, and deletion of zeroed keys), and `processAssistantTurnLimiter`.
  - Add `"RATE_LIMITED"` to `AssistantErrorCode`.
  - Inject `concurrencyLimiter?: ConcurrencyLimiter` on `AssistantRuntime` (defaulting to `processAssistantTurnLimiter`).
  - In `assistantSend`: acquire slot AFTER `configured`, `getThread`, and `budgetLeft` checks and BEFORE `listMessages` and `appendMessage`; throw `RATE_LIMITED` if `acquire` returns `null`; wrap pre-`runTurn` DB calls in `try/catch` to release on error; release inside `runTurn`'s `finally` block (before `stream.end()`). Pass `sessionId: thread.id` and `recordMetric: context.telemetry?.recordMetric` into `runAssistantTurn`.

### Step 6: Skill, Docs, and OpenAPI Regeneration

- **`.agents/skills/agent-assurances/SKILL.md` (Create)**: YAML frontmatter (`name: agent-assurances`, trigger `description`) + actionable steps referencing `observability.snapshot`, `observability.recordOutcome`, `model_runs_*` MCP tools, and `@darkfactory/observability/agent-assurances`.
- **`docs/vertex-rebuild/observability-tracing.md` (Modify)**: document new `ChatTrace` fields, `observability.recordOutcome`, `trajectorySummary`, and `agent.*` OTel histograms.
- Run `bun run openapi:generate` to update `packages/api/openapi.json`.

### Step 7: Concrete Test & Verification Plan

1. **OTel (`packages/observability/src/server/otel.test.ts`, `otel.export.test.ts`)**:
   - Counter and histogram export for all 7 allowlisted metrics; span-independent `runtime.recordMetric` works outside `withSpan`.
   - Unknown name, negative value, NaN/Infinity, kind mismatch, and `agent.outcome_score > 1` are silently dropped without throwing.
   - `agentMetricAttributes` accepts valid enums and scrubbed 64-char strings, drops unknown keys, strips secrets/account IDs, and resists throwing Proxy getters.
2. **ChatTracer (`packages/observability/src/chat-trace.test.ts`)**:
   - New lineage/version fields sanitized via `scrubLogText(scrubSecretText(...))`, default `pending` outcome frozen.
   - `setOutcome` returns `false` on missing trace, clamps `[0, 1]`, throws `RangeError` on invalid scored input, forces `score = null` for `pending`, redacts `reason`, updates `updatedAt`.
   - `listBySession` filters by `sessionId`, returns newest-first, honors positive `limit` and ignores `<= 0`.
3. **Agent assurances (`packages/observability/src/agent-assurances.test.ts`, `boundary.test.ts`)**:
   - `clampUnitScore` bounds, 4-decimal rounding, `-0 -> 0`, non-finite `RangeError`.
   - `computeDecayedScore` clamps `rawScore` first, half-life math, zero elapsed, invalid `elapsedMs`/`decayHalfLifeMs`.
   - `createOutcomeWatcher` registration calls sink with `pending`, `receiveEvent` applies decay and calls sink with `scored`, late/duplicate events ignored, lazy expiry on read and `expireDue` mark overdue watchers `expired` with `absentScore`, FIFO eviction at capacity.
   - `assignVariant` deterministic Park-Miller modular bucketing, 0% override-only arm, sub-1% canary weight, trimmed names/overrides, invalid weights/duplicate names/unknown override throw `RangeError`.
   - `summarizeVariants` arm counts, mean/min/max over scored+expired, `deltaVsControl` and `null` control cases.
   - `classifyTrajectory` & `summarizeTrajectories` across all 4 buckets (`golden`, `failure`, `middling`, `pending`) and invalid threshold `RangeError`.
   - `boundary.test.ts` confirms `@darkfactory/observability/agent-assurances` resolves safely in browser bundle conditions.
4. **Observability API (`packages/api/src/observability.test.ts`)**:
   - `observability.snapshot` returns upgraded `ChatTrace` fields and `trajectorySummary`.
   - `observability.recordOutcome` updates trace outcome, emits `agent.outcome_score` histogram, returns 404 on unknown trace, refuses read-only viewers and API keys.
5. **Assistant runtime & concurrency (`packages/api/src/assistant.test.ts`)**:
   - OpenRouter retries transient 429/500/503/network/timeout before first delta and records `retries` on `model.call.<n>` spans.
   - Zero retries on 400/401/402/404/422/3xx/maxBytes/invalid JSON or after first text or `tool_calls` delta.
   - Respects `totalTimeoutMs` deadline, `Retry-After` cap, and Stop-during-sleep clean return.
   - `runAssistantTurn` attaches `sessionId`, `promptVersion`, `toolsetVersion`, `variant`, and emits `agent.*` metrics.
   - Concurrency limiter admits 2 turns, rejects 3rd with `RATE_LIMITED` (429) without persisting user row, releases on success/error/Stop/pre-stream DB failure, and auto-reclaims expired leases.
6. **Commands** (`pnpm` runs workspace Vitest under Node; `bun run` runs repo lifecycle scripts per `AGENTS.md`):
   - `pnpm exec vitest run --config vitest.config.ts --project unit packages/observability packages/api/src/observability.test.ts packages/api/src/assistant.test.ts`
   - `bun run openapi:generate && bun run openapi:check && bun run docs:check`
   - `bun run verify:prepush`
   - `bun run graph:check` (update if built)
   - Fresh-context diff review at HEAD before marking PR ready.
