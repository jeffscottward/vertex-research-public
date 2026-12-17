---
name: agent-assurances
description: Use when attaching non-binary [0, 1] outcomes to agent runs, inspecting session trajectories, classifying golden or failure runs, or evaluating controlled A/B rollouts in Vertex Research.
---

# Agent Assurances

Use this workflow to measure whether Vertex Research agents deliver real-world outcomes instead of relying only on HTTP 200 status or offline unit evals.

## 1. Attach Non-Binary Outcomes (`0..1` + `pending` / `expired`)

- Live in-process assistant traces start with `outcome.status = "pending"`.
- Record realized outcomes via the operator endpoint `observability.recordOutcome` (`POST /observability/outcomes`):
  - `status: "scored"` with `score` in `[0, 1]` and a short redacted `reason` (for example, whether the operator adopted the proposed research action or whether a backtest/check succeeded).
  - `status: "expired"` when a delayed real-world signal did not arrive within its timeout window (`score: 0` or an explicit absent-signal score).
- For deferred signals with time decay or explicit timeout expiration in TypeScript services, wire `createOutcomeWatcher` from `@darkfactory/observability/agent-assurances` directly to `tracer.setOutcome`:
  - Call `register({ traceId, eventType, matchKey, timeoutMs, decayHalfLifeMs, absentScore })` when an agent finishes a run with a delayed verification target.
  - Call `receiveEvent({ eventType, matchKey, rawScore, reason })` when the external signal arrives (no polling loop required).
  - Overdue watchers expire lazily on reads (`get`, `listOpen`, `receiveEvent`) and on explicit `expireDue()` sweeps.
- For offline/batch model benchmarks stored in Postgres, record and update runs via the MCP tools `model_runs_record`, `model_runs_update`, and `model_runs_append_events`.

## 2. Inspect Session Trajectories and Triage Failures

1. Query `observability.snapshot` (`GET /observability/snapshot`, operator session required) to inspect recent `chatTraces`, per-procedure latency (`p50Ms`, `p95Ms`, `errors`), and `trajectorySummary` (`golden`, `failure`, `middling`, `pending`).
2. Group multi-turn sessions by `sessionId` (`thread.id`) and child calls by `parentTraceId` (`tracer.listBySession(sessionId)`).
3. Classify individual traces with `classifyTrajectory` (`@darkfactory/observability/agent-assurances`):
   - `failure`: `trace.status === "error"`, `outcome.status === "expired"`, or `score <= 0.4`.
   - `golden`: `trace.status === "ok"` and `score >= 0.85`.
   - `middling`: scored between `0.4` and `0.85`.
   - `pending`: still open or awaiting deferred outcome signals.
4. Never copy raw prompt text, tool payloads, secrets, or broker account IDs into traces, outcome reasons, or evaluation reports.

## 3. Run Controlled A/B Rollouts

1. Define variant arms in basis points (`weightBps` summing to `10_000`, allowing `0` bps dogfood arms via `optInOverrides` and sub-1% canaries) and route subjects deterministically with `assignVariant(config, subjectId)` from `@darkfactory/observability/agent-assurances`.
2. Tag each run with `promptVersion`, `toolsetVersion`, and `variant` (assistant turns emit `ASSISTANT_PROMPT_VERSION`, `ASSISTANT_TOOLSET_VERSION`, and `variant` automatically on `ChatTrace`, structured logs, and `agent.*` OTel metrics).
3. Compare live outcomes across arms using `summarizeVariants(traces, "control")` and compare batch benchmark arms with `model_runs_benchmark`.
4. Promote a variant only when known-good (`golden`) outcomes do not regress and `failure` rates improve. Never use agent outcome scores to arm live trading, place orders, or alter risk limits.
