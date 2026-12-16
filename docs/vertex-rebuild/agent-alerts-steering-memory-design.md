# Agent Production Alerting, A/B Rollout Config UI, Roster Enablement, Steering, and Memory

| Field | Value |
| --- | --- |
| Status | Version 2 (resolved after 5-reviewer EGM Goldfish review, 2026-12-15) |
| Card | `vertex-agent-alerts-steering-memory` (follow-up from `vertex-agent-assurances-dot2ngir3ka`, owner Discord message (private), 2026-12-15) |
| Requirement Class | Capability (`packages/db`, `packages/api`, `apps/web`, `services/research`) and Implementation (Postgres tables, oRPC contracts, portal UI, Python ports & HTTP adapters) |
| Trading / Risk Boundary | Read-only research and operational control plane only. Zero changes to live orders, arming, risk limits, sizing, QuantVPS execution units, or equity share bans. |

![Before and after architecture for agent production alerting, A/B rollout config UI, Research Chat roster enablement, parent-to-child steering, context-isolated subagents, and accessible long-term memory](agent-alerts-steering-memory-flow.svg)

## 0 Glossary and Repository Context

- **Vertex Research**: Research-first trading platform built downstream of the DarkFactory monorepo template (`@darkfactory/*`).
- **EGM Goldfish review**: Elephant-Goldfish Model fresh-context multi-persona design audit (`egm-codebase-details`, `egm-zoom-out`, `egm-design`, `egm-implementation-readiness`, `egm-comprehension`) required by repository flow before implementing full-flow features.
- **Baseline audit (`doT2Ngir3KA`)**: Cole Medin's production-agent reliability checklist (`https://youtu.be/doT2Ngir3KA`) audited in sibling card `vertex-agent-assurances-dot2ngir3ka`.
- **Basis point (`bps`)**: One hundredth of one percent (`10,000 bps = 100.00%`). Deterministic A/B rollout splits use integer basis points summing to `10,000` so sub-1% canaries and `0 bps` opt-in dogfood arms work without rounding drift.
- **No JSON data files**: Repository Golden Rule 13 (`AGENTS.md`, enforced by `bun run test:json-data`). Application data lives in Postgres via Drizzle and oRPC, never in JSON files.
- **Arming / equity share bans / QuantVPS**: Vertex trading safety boundaries (`AGENTS.md`). Live execution requires a human-signed arm record; Vertex never opens or adds to equity shares; QuantVPS hosts execution engines. None of those paths are touched here.
- **Agno SDK / `/tokenize` metering**: Python research agents invoke a pinned vLLM host through `services/research/adapters/agno.py`, which requires `AgnoCall.memory_enabled = False` and meters exact serialized prompt payloads before disclosure. Benchmarks in `services/research/agents/framework_types.py` require `memory: Literal[False] = False`. Both invariants stay untouched.
- **Untrusted data envelope**: Structured fields inside `ModelRequest` and `AgnoCall.untrusted_user_data` (`task`, `evidence`, `steering`, `memories`) kept strictly separate from `SYSTEM_INSTRUCTION` and incapable of granting tools, scopes, or execution authority.
- **First Mate & Research Chat governance**: Research Chat (`packages/api/src/server/vertex-research-chat.ts`) has 17 configured corpus-based expert perspectives plus an advisory `first-mate` entry. Model dispatch always requires governed preparation, review pins, and model-privacy review.
- **Sibling separation**: Active sibling `vertex-agent-assurances-dot2ngir3ka` owns `packages/observability/**`, `packages/api/src/server/assistant*`, and `packages/api/src/server/observability.ts`. Active sibling `vertex-agent-step-checkpoints-reaper` owns step checkpoints and stale-run reaping. This change avoids modifying those files.

## 1 Problem Statement

Four cross-stack gaps remained after `vertex-agent-assurances-dot2ngir3ka`:

1. **No production agent alerting**: Operators cannot configure Postgres alert rules for error-rate spikes, p95 latency regressions, or outcome-score drops over `agent_model_runs`, nor dispatch redacted operational pushes via `@darkfactory/notifications/server`.
2. **No Postgres A/B rollout config, live assign endpoint, or `/agents` UI**: `agent_model_runs` records `framework`, `purpose`, and `variant`, and `agentModelRuns.benchmark`/`breakdown` already analyze recorded runs, but operators lack a Postgres store, live deterministic assignment endpoint, and `/agents` config UI for basis-point traffic splits and opt-in overrides.
3. **Hardcoded Research Chat expert roster and no dynamic parent-to-child steering**: `getResearchChatRoster()` hardcodes all 17 experts to `availability: "unavailable"` even when the execution runtime holds valid, non-expired expert configurations with verified `reviewPins`. Active child runs also lack a monotonic parent-to-child steering bus (`focus | constrain | reprioritize | pause | cancel`).
4. **No context-isolated research subagents or accessible long-term agent memory store**: Python `ResearchOrchestrator` runs in a single context with no bounded subagent coordinator and no inspectable, opt-in, policy-guarded long-term memory store or TS<->Python bridge.

## 2 Scope, Goals, and Non-Goals

### 2.1 Goals

1. **Agent production alerting (`agent_alert_rules`, `agent_alert_events`)**:
   - Store operator-defined alert rules scoped to `targetFramework` (nullable = all frameworks, matching `agent_model_runs.framework`) and `purpose` (`"live" | "backtest" | "benchmark" | "imported" | "all"`, default `"live"`).
   - Evaluate rules deterministically against Postgres `agent_model_runs` over `COALESCE(finished_at, created_at)` within `windowMinutes` using metric-specific `sampleCount`, reusing `percentile(values, 95)` from `@darkfactory/observability`.
   - Enforce atomic cooldown claims via `UNIQUE (rule_id, fired_window_bucket)` and `deliveryStatus: "pending"` before dispatching fixed numeric operational alerts outside the DB transaction through `sendPriceAlertsNtfy` (extended with optional `purpose` and `recipientKey`).
2. **Postgres A/B rollout configuration, live assignment, and `/agents` UI (`agent_rollout_experiments`)**:
   - Store A/B rollout experiments (`draft | active | paused | archived`) with a partial unique index `UNIQUE (target_framework) WHERE status = 'active'`.
   - Expose deterministic UTF-8 FNV-1a 32-bit assignment (`rollouts.assign` for active routing, `rollouts.previewAssignment` for dry-run preview) and a lightweight per-arm summary (`rollouts.compare`, linking to `/agents/benchmark` for deep paired sign-test statistics).
   - Render an accessible, responsive **Agent production controls** section on `/agents` (`apps/web/src/components/portal/agent-production-section.tsx`) following `design-system/darkfactory/MASTER.md` and `.impeccable.md`.
3. **Research Chat roster enablement and dynamic parent-to-child steering (`agent_steering_directives` + `SteeringPort` + `HttpSteeringPort`)**:
   - Add `readExpertRosterAvailability(principal, scope)` on `createResearchChatExecutionOperations`, validating exact expert configuration format, active policy selection, and all `reviewPins` against Postgres authoritative accepted evidence + reviewer/derive rights without raw blob fan-out inside the roster read transaction.
   - Store per-child steering directives in Postgres with advisory-locked monotonic `seq` per `parentRunId`, conditional `WHERE status = 'pending'` transitions, and both `InMemorySteeringBus` and injected-transport `HttpSteeringPort` in Python wired optionally into `ResearchOrchestrator`.
4. **Context-isolated research subagents and accessible long-term memory (`agent_memory_entries` + `subagents.py` + `memory.py`)**:
   - Add `SubagentCoordinator` enforcing `type(depth) is int and depth == 1`, `MAX_SUBAGENTS_PER_RUN = 6`, strict scope/tool subsetting, cumulative `usd_units()`/token/tool/attempt/retry budget slicing, unique child `run_id`, isolated sequential execution, steering forwarding, and compact `SubagentResult` (`summary_text` <= 2000 chars + `admitted_evidence`).
   - Add Postgres `agent_memory_entries` + oRPC `agentProduction.memory.*` + Python `MemoryPolicy` (default `enabled=False, allow_writes=False, allow_external_disclosure=False`), `PolicyGuardedMemoryPort`, `InMemoryMemoryStore`, and `HttpMemoryPort`. Keep `AgnoCall.memory_enabled = False` and benchmark `memory = False`.

### 2.2 Non-Goals

- Zero edits to sibling-claimed files (`packages/observability/**`, `packages/api/src/server/assistant*`, `packages/api/src/server/observability.ts`).
- Zero edits to trading, orders, arming, risk limits, sizing, or equity share bans.
- Zero relaxation of Research Chat's governed prepare/approve/model-privacy review flow.
- Zero background cron daemon inside the Vinext server; external schedulers call `POST /api/openapi/agent-production/alerts/evaluate` with an operator write `x-api-key`.
- Zero caller-supplied runtime metric spoofing on HTTP `evaluateNow`; evaluation always reads authoritative Postgres `agent_model_runs`.

## 3 Architecture and Contracts

### 3.1 Five New Postgres Tables (`packages/db/src/schema/agent-production.ts`)

Exported from `packages/db/src/schema/index.ts` and registered via generated Drizzle migration `0114_*.sql`:

1. **`agent_alert_rules`**:
   - `id` (text PK, `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`), `name` (text, trimmed length 1..120), `enabled` (boolean default true), `targetFramework` (text nullable, `^[a-z][a-z0-9_-]{0,39}$`, null = all frameworks), `purpose` (`"live" | "backtest" | "benchmark" | "imported" | "all"`, default `"live"`), `metric` (`"error_rate" | "p95_latency_ms" | "outcome_score"`), `comparator` (`"gte" | "lte"`), `threshold` (doublePrecision), `windowMinutes` (integer 5..10080), `minSamples` (integer 1..1000, default 5), `cooldownMinutes` (integer 1..1440, default 60), `notifyPhone` (boolean default true), `lastEvaluatedAt` (utcTimestamp nullable), `lastTriggeredAt` (utcTimestamp nullable), `createdAt`, `updatedAt`.
   - SQL `CHECK` constraints: non-NaN finite threshold; metric/comparator pairing locked (`(metric = 'error_rate' and comparator = 'gte' and threshold > 0 and threshold <= 1) or (metric = 'p95_latency_ms' and comparator = 'gte' and threshold > 0 and threshold <= 3600000) or (metric = 'outcome_score' and comparator = 'lte' and threshold >= 0 and threshold < 1)`); valid `purpose`, `windowMinutes`, `minSamples`, `cooldownMinutes`, `name`, `targetFramework`.
2. **`agent_alert_events`**:
   - `id` (text PK), `ruleId` (text nullable FK `agent_alert_rules.id` `onDelete: "set null"` so deleting a rule preserves audit history), `ruleName` (text 1..120), `targetFramework` (text nullable), `metric` (`"error_rate" | "p95_latency_ms" | "outcome_score"`), `observedValue` (doublePrecision), `threshold` (doublePrecision), `sampleCount` (integer >= 1), `windowMinutes` (integer 5..10080), `firedWindowBucket` (integer >= 0), `summary` (text 1..500), `deliveryStatus` (`"pending" | "sent" | "not-configured" | "failed" | "skipped"`), `firedAt` (utcTimestamp), `acknowledgedAt` (utcTimestamp nullable).
   - Indexes: unique `(ruleId, firedWindowBucket)` (partial `WHERE rule_id IS NOT NULL`), `(firedAt desc, id desc)`.
   - SQL `CHECK` constraints on `metric`, `deliveryStatus`, `sampleCount >= 1`, `windowMinutes between 5 and 10080`, `firedWindowBucket >= 0`, finite `observedValue`/`threshold`, `summary` trimmed length 1..500.
3. **`agent_rollout_experiments`**:
   - `id` (text PK), `experimentKey` (text unique, `^[a-z0-9][a-z0-9._-]{0,63}$`), `name` (text 1..120), `targetFramework` (text, `^[a-z][a-z0-9_-]{0,39}$`), `status` (`"draft" | "active" | "paused" | "archived"`), `variants` (jsonb `AgentRolloutVariant[]`, 1..10 items, `octet_length <= 8192`), `optInOverrides` (jsonb `Record<string, string>`, `octet_length <= 8192`), `notes` (text nullable, `<= 1000`), `createdAt`, `updatedAt`.
   - Indexes: unique `(experimentKey)`, partial unique `agent_rollout_active_framework_idx` on `(targetFramework) WHERE status = 'active'`, index `(targetFramework, status)`.
   - SQL `CHECK` constraints on `experimentKey`, `name`, `targetFramework`, `status`, `jsonb_typeof(variants) = 'array'`, `jsonb_array_length(variants) between 1 and 10`, `jsonb_typeof(opt_in_overrides) = 'object'`, `notes` length `<= 1000`.
4. **`agent_steering_directives`**:
   - `id` (text PK), `parentRunId` (text, `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`), `childRunId` (text NOT NULL, same regex — explicit per-child targeting prevents shared-row broadcast ack corruption), `seq` (integer >= 1), `kind` (`"focus" | "constrain" | "reprioritize" | "pause" | "cancel"`), `instruction` (text, trimmed length 1..1000), `status` (`"pending" | "acknowledged" | "superseded"`), `issuedBy` (text 1..128), `acknowledgedBy` (text nullable 1..128), `acknowledgedAt` (utcTimestamp nullable), `expiresAt` (utcTimestamp nullable), `createdAt` (utcTimestamp).
   - Indexes: unique `(parentRunId, seq)`, `(parentRunId, childRunId, status, seq)`.
   - SQL `CHECK` constraints: `seq >= 1`, valid `kind` and `status`, `(status = 'acknowledged') = (acknowledged_at is not null and acknowledged_by is not null)`.
   - Concurrency: `send` runs inside a transaction with `SELECT pg_advisory_xact_lock(hashtextextended($parentRunId, 0))` before `SELECT COALESCE(MAX(seq), 0) + 1`, guaranteeing strict monotonic commit order with zero MVCC skip gaps.
5. **`agent_memory_entries`**:
   - `id` (text PK), `namespace` (text, `^[a-z0-9][a-z0-9._-]{0,63}$`, e.g. `research-findings`, `regime-notes`), `scopeKey` (text, `^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$`, e.g. `global`, `SPY`, framework name), `entryKey` (text, `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`), `summary` (text, trimmed length 1..2000), `tags` (jsonb `string[]`, 0..12 items, each 1..48 chars, `octet_length <= 1024`), `sourceRunId` (text nullable, `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`), `confidence` (doublePrecision in `[0, 1]`, default `1.0`), `status` (`"active" | "archived"`), `expiresAt` (utcTimestamp nullable), `createdBy` (text 1..128), `createdAt`, `updatedAt`.
   - Indexes: unique `(namespace, scopeKey, entryKey)`, `(namespace, status, updatedAt desc)`, GIN on `tags`.
   - SQL `CHECK` constraints on regexes, `confidence` finite and between `0` and `1`, `status`, `tags` array/element types, `summary` trimmed length 1..2000.
   - Upsert semantics: on `(namespace, scopeKey, entryKey)` conflict, updates `summary`, `tags`, `sourceRunId`, `confidence`, `expiresAt`, sets `status = 'active'` (reactivating archived entries), sets `updatedAt = now`, and preserves original `id`, `createdAt`, and `createdBy`.

### 3.2 oRPC Contract, Auth Matrix, and Error Map (`packages/api/src/contracts/agent-production.ts`)

- **Error map (`AGENT_PRODUCTION_API_ERRORS`)**:
  - `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT` (409 — duplicate `experimentKey`, second active experiment on same framework, non-pending steering transition), `VALIDATION_ERROR` (422 — invalid weight sum, illegal comparator/threshold, secret/PII/control-char rejected), `STORAGE_ERROR` (503 — unconfigured/failing database).
- **Caller Auth Matrix** (`requireOperator` + explicit `if (context.callerIsAgentViewer) throw errors.FORBIDDEN({ message: "Operator access required" })`):
  - **Operator browser session**: all 22 procedures allowed.
  - **Read-only agent viewer (`VERTEX_AGENT_VIEWER_EMAILS`)**: refused (`403 FORBIDDEN`) on ALL `agentProduction.*` procedures; UI displays `<OperatorAccessRequired feature="agent-runs" />`.
  - **Operator read API key (`x-api-key` read)**: allowed on `AGENT_API_KEY_READ_PROCEDURES` (`agentProduction.alerts.listRules`, `agentProduction.alerts.listEvents`, `agentProduction.rollouts.list`, `agentProduction.rollouts.compare`, `agentProduction.steering.list`, `agentProduction.memory.list`).
  - **Operator write API key (`x-api-key` write)**: allowed via `AGENT_API_KEY_PROCEDURE_PATHS` in `packages/api/src/server/handler.ts` on those 6 read procedures PLUS `agentProduction.alerts.evaluateNow`, `agentProduction.rollouts.assign`, `agentProduction.steering.send`, `agentProduction.steering.acknowledge`, `agentProduction.steering.supersede`, and `agentProduction.memory.upsert`. Destructive deletes and rollout/alert rule mutations (`createRule`, `updateRule`, `deleteRule`, `rollouts.create/update/delete`, `memory.archive/delete`) remain operator-session-only.
- **Endpoints (22 total)**:
  - `agentProduction.alerts`: `listRules`, `createRule`, `updateRule`, `deleteRule`, `listEvents` (`limit` 1..100, optional `ruleId`, `unacknowledgedOnly`), `acknowledgeEvent`, `evaluateNow` (optional `{ ruleId?: string }`, always reads Postgres `agent_model_runs`).
  - `agentProduction.rollouts`: `list` (optional `targetFramework`, `status`), `create`, `update`, `delete`, `previewAssignment` (`{ id, subjectId }`), `assign` (`{ targetFramework, subjectId }` — live active-experiment router returning `null` if no active experiment exists), `compare` (`{ id, purpose? }`).
  - `agentProduction.steering`: `list` (`{ parentRunId, childRunId?, status?, afterSeq?, includeExpired?, limit? }`), `send` (`{ parentRunId, childRunId, kind, instruction, expiresAt? }`), `acknowledge` (`{ id, acknowledgedBy? }`), `supersede` (`{ id }`).
  - `agentProduction.memory`: `list` (`{ namespace?, scopeKey?, tag?, q?, includeArchived?, includeExpired?, limit? }`), `upsert` (`{ namespace, scopeKey, entryKey, summary, tags?, sourceRunId?, confidence?, expiresAt? }`), `archive` (`{ id }`), `delete` (`{ id }`).

### 3.3 Alert Evaluation, Secret Validation, and ntfy Dispatch

- **Redaction / Sensitive-text rejection (`packages/api/src/agent-production-alerts.ts`)**:
  - `containsDisallowedAgentText(value: string): boolean` checks: `containsCredential(value)` (`@darkfactory/observability/redaction`), IBKR accounts (`/\b(?:DU|DF|U|F)\d{5,9}\b/i`), email addresses (`/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i`), JWTs (`/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/`), URL userinfo (`/:\/\/[^/\s@]+:[^/\s@]+@/`), tailnet hostnames (`/\.ts\.net\b/i`), and C0/C1/bidi-override control characters (`[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]`).
  - Unlike `containsSecretText`, this avoids false positives on benign research prose containing `prompt:` or `body:`. Applied to ALL persisted free-text/key fields (`rule.name`, `rollout.name/notes/optInOverrides`, `steering.instruction`, `memory.summary/tags/entryKey/scopeKey`).
- **Metric computation (`computeAgentMetricWindow`)**:
  - Considers only terminal `agent_model_runs` (`status IN ('succeeded', 'failed')`) whose `COALESCE(finishedAt, createdAt)` falls inside `[windowStart, now]` matching `rule.targetFramework` (if non-null) and `rule.purpose` (unless `"all"`).
  - Metric-specific `sampleCount`:
    - `error_rate`: count of terminal runs; `value = failed / total`.
    - `p95_latency_ms`: count of terminal runs with finite `durationMs >= 0`; `value = percentile(durations, 95)` imported from `@darkfactory/observability/telemetry-hooks`.
    - `outcome_score`: count of terminal runs; deterministic structured outcome yield (`succeeded` with `rating !== null` = `1.0`, `succeeded` with `rating === null` = `0.5`, `failed` = `0.0`); `value = mean`.
- **Atomic alert firing & ntfy dispatch**:
  - `firedWindowBucket = Math.floor(now.getTime() / (rule.cooldownMinutes * 60_000))`.
  - Repository `claimAlertTrigger(...)` atomically updates `lastTriggeredAt` (guarded by cooldown cutoff) and inserts `agent_alert_events` (`ON CONFLICT DO NOTHING`) with `deliveryStatus = !rule.notifyPhone ? "skipped" : ntfyConfig === null ? "not-configured" : "pending"`.
  - Outside the DB transaction, when `deliveryStatus === "pending"`, calls `sendPriceAlertsNtfy` (extended with optional `purpose: "operational-alert"` and `recipientKey: "agent-operational-alerts"`) using a fixed numeric message with zero free-text fields (`title: "Vertex agent alert: <metric>"`, `body: "framework=<targetFramework|all> observed=<value> threshold=<threshold> samples=<n> window=<m>m"`), then calls `updateAlertEventDelivery(eventId, "sent" | "failed")`.
  - Test seam: `setAgentProductionOptionsForTesting({ notify, now })` matching `signal-alerts.ts`.

### 3.4 Deterministic A/B Rollout Router (`packages/api/src/agent-rollouts.ts`)

- `AgentRolloutVariant`: `{ name: /^[a-z0-9][a-z0-9._-]{0,63}$/, weightBps: int 0..10000, model?: string|null (<=200), promptVersion?: string|null (<=64), toolsetVersion?: string|null (<=64) }`.
- `optInOverrides`: keys validated against `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$` (disallowing `__proto__`, `constructor`, `prototype`, and `containsDisallowedAgentText`), max 64 entries, every value must match a defined variant `name`.
- `assignRolloutVariant(experiment, subjectId)`:
  - UTF-8 bytes (`new TextEncoder().encode(`${experiment.experimentKey}:${subjectId}`)`), FNV-1a 32-bit (`0x811c9dc5`, `Math.imul(h, 0x01000193) >>> 0`), `bucket = h % 10_000`.
  - Checks `Object.hasOwn(experiment.optInOverrides, subjectId)` first (`matchedOverride: true`), else walks variants in stored order selecting the first where `bucket < cumulative` (`matchedOverride: false`).
- `compareRolloutVariants(experiment, runs)`: filters terminal runs for `experiment.targetFramework` with `COALESCE(finishedAt, createdAt) >= experiment.createdAt`, computes per-arm `totalRuns`, `succeededRuns`, `failedRuns`, `successRate`, `p95LatencyMs` (via `@darkfactory/observability/telemetry-hooks` `percentile`), `meanCostUsd`, and `deltaSuccessRateVsBaseline` (`null` when baseline arm has 0 runs).

### 3.5 Research Chat Roster Enablement

- In `packages/db/src/server/vertex-research-chat-execution-store.ts`:
  - Export `ExpertRosterAvailability` type (`Readonly<{ availability: "ready" | "unavailable"; reasonCodes: readonly string[]; corpus: ... }>`).
  - Add `readExpertRosterAvailability(principal, rawScope)` returning `Readonly<Record<string, ExpertRosterAvailability>>`:
    1. Groups `options.experts` by `participantId`; any duplicate `participantId` or `"first-mate"` fails closed (`unavailable`).
    2. Inside `ctx.run(principal, scope, null, "research-chat", "read", ...)`:
       - Reads active read-only policy selection (`options.readSelection(tx, principal, scope)`), verifying `accountAlias`, `environment === "research"`, `time(selection["issuedAt"]) <= time(at)`, and `time(selection["expiresAt"]) > time(ctx.now())`. If invalid, returns all experts `unavailable`.
       - For each unique configured expert:
         - Reads & validates governed configuration pin (`readPin` + `validate("configuration", ...)`).
         - Requires `configuration["format"] === "vertex-research-chat-expert-configuration-v1"`, `participantId === entry.participantId`, `accountAlias === scope.accountAlias`, `environment === "research"`, `time(configuration["expiresAt"]) > time(ctx.now())`, matching `selection.research.taskContract` and `modelVersion`.
         - Verifies every pin in `configuration["reviewPins"]` (`1..16`, unique `evidenceId`, matching `collectionId`) via `queries.getAcceptedEvidence(...)`, checking `artifactId`, `artifactSha256`, `reviewId`, `reviewVersion`, `rights.policyId`, `rights.version`, `accepted.evidence["snapshotId"] === configuration["snapshotId"]`, reviewer `"review"` authorization, `"derive"` rights, and `ctx.hash(accepted.evidence) === accepted.artifact.artifactSha256`.
         - Derives canonical `snapshotSha256 = await ctx.hash({ collectionId, snapshotId, pins: sortedVerifiedPins })` and `reviewId = sortedVerifiedPins[0].reviewId`.
         - Re-checks `ctx.authorize(principal, scope, null, "research-chat", "read", ctx.now())` and `finalCurrent(at, configuration["expiresAt"])` / `finalCurrent(at, selection["expiresAt"])`.
         - Any failure for that expert returns `{ availability: "unavailable", reasonCodes: ["corpus-not-qualified"], corpus: { status: "incomplete", collectionId: null, snapshotSha256: null, reviewId: null } }`.
  - Exposes `readExpertRosterAvailability` on `createVertexResearchChatConversationRuntime` (`packages/api/src/server/vertex-research-chat-conversation-runtime.ts`) and merges it in `getResearchChatRoster()` (`packages/api/src/server/vertex-research-chat.ts`). First Mate behavior stays byte-identical.

### 3.6 Python Steering, Context-Isolated Subagents, Accessible Memory Policy, and HTTP Bridge

1. **`services/research/agents/types.py`, `adapters.py`, `orchestrator.py`**:
   - Add optional `untrusted_steering: tuple[str, ...] = ()` and `untrusted_memories: tuple[Mapping[str, Any], ...] = ()` to `ModelRequest`.
   - In `AgnoAdvisoryAdapter.invoke()` (`adapters.py`), include `"steering": list(request.untrusted_steering)` and `"memories": [dict(m) for m in request.untrusted_memories]` inside `AgnoCall.untrusted_user_data` (keeping `AgnoCall.memory_enabled = False`, `execute_tools = False`, `external_retrieval_enabled = False`, and `SYSTEM_INSTRUCTION` unchanged).
   - Add `"steering-paused"`, `"subagent-depth-exceeded"`, `"subagent-budget-exceeded"`, `"subagent-scope-denied"`, `"memory-policy-denied"` to `_SAFE_CODES`, add `"steering-paused"` to the `"blocked"` status set in `orchestrator.py`, and map `"steering-applied"`, `"steering-paused"`, `"steering-cancelled"`, `"memory-admitted"` in `ExistingChatAdapter.events()`.
2. **`services/research/agents/steering.py`**:
   - `SteeringDirective`, `SteeringAck(status: Literal["acknowledged", "rejected"])`, `SteeringPort` (`poll`, `acknowledge`), `InMemorySteeringBus` (`send`, `poll`, `acknowledge`), and `HttpSteeringPort` (injected `HttpJsonTransport` calling `GET /api/openapi/agent-production/steering` and `POST /api/openapi/agent-production/steering/{id}/acknowledge`).
   - Polled in `ResearchOrchestrator.run()` before retrieval, before each phase/attempt, and before each tool call (`parent_run_id = self.parent_run_id or request.run_id`). Precedence in one poll batch: `"cancel"` -> `"pause"` -> `focus`/`constrain`/`reprioritize`. Directives `focus`/`constrain`/`reprioritize` apply mid-run without restarting; `"pause"` halts cleanly as `status="blocked"` for operator inspection or checkpoint resume.
3. **`services/research/agents/subagents.py`**:
   - `MAX_SUBAGENTS_PER_RUN = 6`, `MAX_SUBAGENT_DEPTH = 1`, `MAX_SUBAGENT_SUMMARY_CHARS = 2000`.
   - `SubagentBrief`, `SubagentResult` (`subagent_id`, `run_id`, `status`, `summary_text`, `claims`, `proposals`, `citation_ids`, `admitted_evidence`, `tokens_used`, `cost_usd`, `error_codes`, `acknowledged_steering_seqs`), `SubagentCoordinator`.
   - Enforces `type(brief.depth) is int and brief.depth == 1`, strict scope/tool subsetting, `deadline_ns <= parent.deadline_ns`, cumulative integer deduction (`usd_units()`, `tokens`, `max_tool_calls`, `max_attempts`, `max_retries`), unique child `run_id = f"{parent_run_id}::sub::{brief.subagent_id}"`, sequential isolated `ResearchOrchestrator` execution (no coordinator attached to children), and steering forwarding.
4. **`services/research/agents/memory.py`**:
   - `MemoryPolicy(enabled=False, allowed_namespaces=(), max_entries=8, max_total_chars=4000, allow_writes=False, allow_external_disclosure=False, require_redaction=True)`, `MemoryEntry`, `MemoryPort`, `PolicyGuardedMemoryPort`, `InMemoryMemoryStore`, `HttpMemoryPort` (injected `HttpJsonTransport` calling `agentProduction.memory.list`/`upsert`), and `HttpRolloutClient` (calling `agentProduction.rollouts.assign`).
   - Shared `contains_sensitive_text(value)` aligned 1:1 with TypeScript `containsDisallowedAgentText` (credentials, IBKR `DU|DF|U|F`, emails, JWTs, URL userinfo, `.ts.net`, C0/C1/bidi-override chars).
   - `PolicyGuardedMemoryPort.read_entries(...)` enforces `enabled`, `allow_external_disclosure` (for external model calls), namespace allowlist, non-expired TTL against logical `TimePort`, redaction check, deterministic sort `(-confidence, entry_id)`, `max_entries`, and `max_total_chars` (dropping tail items over budget).

### 3.7 Portal UI (`apps/web/src/components/portal/agent-production-section.tsx`)

- Mounted on `apps/web/src/app/(portal)/agents/page.tsx` below `AgentModelRunsWorkspace`.
- Follows `design-system/darkfactory/MASTER.md` and `.impeccable.md`: neutral shadcn surfaces, Geist Sans/Mono, 44x44px interactive controls, visible `:focus-visible`, Lucide outline icons only, responsive 375/768/1024/1440px, fixed-height loading skeletons, empty/error states, `<OperatorAccessRequired feature="agent-runs" />` on `403`, and active-tab data loading across four tabs: **Rollouts**, **Alerts**, **Memory**, and **Steering**.
- Rollouts tab shows live `10,000 bps` sum feedback, variant editor, status controls, deterministic subject bucket previewer, per-arm run summary, and link to `/agents/benchmark`. Alerts tab shows rule form, `Evaluate now` button, and acknowledgeable alert event feed. Memory tab supports namespace/tag/text search, redacted upsert, archive, and delete. Steering tab supports parent-run filter, targeted child directive send, acknowledge, and supersede.

## 4 Target File Allowlist

- **Create**: `docs/vertex-rebuild/agent-alerts-steering-memory-design.md`, `docs/vertex-rebuild/agent-alerts-steering-memory-flow.svg`
- **Create**: `packages/db/src/schema/agent-production.ts`, `packages/db/src/server/agent-production-repository.ts`, `packages/db/src/server/agent-production-repository.test.ts`
- **Modify**: `packages/db/src/schema/index.ts`, `packages/db/src/server/repositories.ts`, `packages/db/src/server/index.ts`, `packages/db/src/server/vertex-research-chat-execution-store.ts`
- **Generate**: `packages/db/migrations/0114_*.sql`, `packages/db/migrations/meta/0114_snapshot.json`, `packages/db/migrations/meta/_journal.json`
- **Create**: `packages/api/src/contracts/agent-production.ts`, `packages/api/src/agent-production-alerts.ts`, `packages/api/src/agent-rollouts.ts`, `packages/api/src/server/agent-production.ts`
- **Modify**: `packages/api/src/contract.ts`, `packages/api/src/index.ts`, `packages/api/src/server/router.ts`, `packages/api/src/server/handler.ts`, `packages/api/src/server/operator-access.ts`, `packages/api/src/server/price-alerts-ntfy.ts`, `packages/api/src/server/vertex-research-chat-conversation-runtime.ts`, `packages/api/src/server/vertex-research-chat.ts`
- **Generate**: `packages/api/openapi.json`
- **Create**: `apps/web/src/components/portal/agent-production-client.ts`, `apps/web/src/components/portal/agent-production-section.tsx`, `apps/web/src/components/portal/agent-production-section.test.tsx`
- **Modify**: `apps/web/src/app/(portal)/agents/page.tsx`
- **Create**: `services/research/agents/steering.py`, `services/research/agents/subagents.py`, `services/research/agents/memory.py`, `services/research/tests/test_agent_steering_subagents_memory.py`
- **Modify**: `services/research/agents/types.py`, `services/research/agents/adapters.py`, `services/research/agents/orchestrator.py`, `services/research/agents/__init__.py`
- **Create Tests**: `packages/api/src/agent-production-alerts.test.ts`, `packages/api/src/agent-rollouts.test.ts`, `packages/api/src/agent-production-server.test.ts`, `packages/api/src/server/vertex-research-chat-roster-enablement.test.ts`

## 5 Acceptance Checks

1. All five Postgres tables and generated migration pass `pnpm db:generate` (no drift) and repository tests covering atomic alert cooldown claims, advisory-locked steering `seq`, rollout active-framework uniqueness, and memory upsert reactivation.
2. `agentProduction.*` oRPC contracts, router, `handler.ts`, and `operator-access.ts` enforce the exact 4-caller auth matrix, reject secrets/emails/IBKR IDs/control chars across all persisted fields, and dispatch fixed numeric operational ntfy pushes via `sendPriceAlertsNtfy` outside DB transactions.
3. `getResearchChatRoster()` returns `availability: "ready"` with deterministic verified `snapshotSha256` and `reviewId` when an expert's governed config and `reviewPins` pass verification, and fails closed otherwise while keeping all existing Research Chat tests green.
4. `/agents` renders **Agent production controls** (Rollouts, Alerts, Memory, Steering) passing jsdom tests across loading, empty, error, forbidden, and interactive mutations with zero unstubbed `fetch` calls.
5. Python `SteeringPort` / `HttpSteeringPort`, `SubagentCoordinator`, `PolicyGuardedMemoryPort` / `HttpMemoryPort`, and `HttpRolloutClient` pass `pytest` while keeping `AgnoCall.memory_enabled == False` and all existing Python tests green.
6. Every new TS file achieves 100% line, branch, function, and statement coverage, `bun run verify:prepush` passes, fresh-context review passes with zero open findings, and GitHub CI `ci-gate` is green before merge.
