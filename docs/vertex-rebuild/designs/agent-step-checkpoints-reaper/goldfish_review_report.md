# Goldfish Review Report — `agent-step-checkpoints-reaper`

**Review mode:** Consolidated report with all review rubrics (standing EGM rule 2026-11-18).
**Resolution mode:** Auto-accept all `PROPOSE FIX` findings; zero `ESCALATE` findings (standing EGM rule 2026-11-13).

## Reviewers Run (Fresh-Context Subagents)

1. `egm-design` (`EgmDesignReview`): 7 Blockers, 5 Majors, 2 Nits (all `PROPOSE FIX`)
2. `egm-codebase-details` (`EgmCodebaseDetailsReview`): 1 Blocker, 4 Majors, 1 Nit (all `PROPOSE FIX`)
3. `egm-implementation-readiness` (`EgmImplReadinessReview`): 6 Blockers, 9 Majors, 1 Nit (all `PROPOSE FIX`)
4. `egm-zoom-out` (`EgmZoomOutReview`): 3 Majors, 2 Nits (all `PROPOSE FIX`)

## Consolidated Deduplicated Findings & Resolutions

| # | Severity | Area | Finding | Resolution Applied in `plan.md` |
| --- | --- | --- | --- | --- |
| 1 | Blocker | Assistant checkpoints | Split-brain race on `claimForResume` vs `saveStep`/`finish` without fencing token; non-atomic reply+action+checkpoint write | Added `lease_epoch` monotonic fencing on `claimForResume`, `saveStep`, `heartbeat`, `markFailed`, and single-transaction `commitTurnCompletion`; heartbeat before each model call; `staleAfterMs = 180_000` |
| 2 | Blocker | Assistant idempotency | Concurrent `createOrFind` race commits orphan duplicate user message; missing `getMessagesByIds` for replay on threads > 40 messages | Serialized inside one transaction with `pg_advisory_xact_lock` inserting `assistant_messages` + `assistant_turn_checkpoints` atomically; added `getMessagesByIds` |
| 3 | Blocker | `agent_model_runs.update` | Unconditional `heartbeatAt = now` flips `restricted = true` and breaks terminal label (`rating`/`flags`) updates; `input.heartbeatAt` missing from oRPC schemas | Kept `heartbeatAt` server-managed and out of `TERMINAL_EDITABLE`; used conditional SQL `case when status in ('queued','running') then now else heartbeat_at end` so `is(value, SQL)` keeps terminal updates valid |
| 4 | Blocker | `agent_model_runs.reapStale` | `coalesce(heartbeat_at, started_at, updated_at, created_at)` misclassifies active legacy runs with old `started_at`; missing 1024-byte cap guard on `flags` | Switched predicate & ordering to `coalesce(heartbeat_at, updated_at, created_at)`; added `octet_length((flags \|\| '["stale_reaped"]'::jsonb)::text) <= 1024`; explicit `appendEvents` heartbeat update |
| 5 | Blocker | `assistant-runtime.ts` & `assistant.ts` | `maxSteps` bypass on resume; mid-step Stop corrupts OpenRouter tool_calls history; `budgetLeft` blocks completed replay; 512 KB state overflow; `scrubSecretText` brick violation & key corruption; duplicate reply/cards on `stopped`/`failed` resume | Checked `steps >= maxSteps` before `callModel("auto")`; skip checkpoint on mid-step Stop; replay before `budgetLeft`/`runtime.configured`; scrub only free-text leaves in `packages/api` & compact < 480 KB; `stopped` terminal/replay-only; `failed` leaves `reply_message_id = null` |
| 6 | Blocker | Circular ESM import | Defining `assistantTurnCheckpoints` table in separate file importing from `schema/index.ts` creates ESM cycle | Placed constants/types in `schema/assistant-checkpoints.ts` (no `./index.ts` imports) and `pgTable` in `schema/index.ts` |
| 7 | Blocker | Python `ResearchOrchestrator` | `RunAdmission.claim` deadlocks resume; mid-invoke crash refunds budget; `started` reset rewinds freshness clock; missing `_SAFE_CODES`; `event_sequence` reset; `RunHeartbeat` method contradiction | Added pre-invoke reservation checkpoint; persisted `started_ns`, full `AttemptRecord`s, `breached`, `event_sequence`; added `verify_resume` support; added checkpoint `_SAFE_CODES`; dropped duplicate `RunHeartbeat` protocol in favor of optional `on_heartbeat` callback; unified generic `CheckpointStore[T]` |
| 8 | Blocker | Python `ApprovedChatConsumer` | Missing lease/fence binding; skipped current review receipt check on `"completed"` resume; `save` failure after dispatch downgraded to `"failed"`; `NativeEvidenceConsumer` `TypeError`; masked `chat-checkpoint-invalid`; missing `resumeToken` return contract | Bound `ChatStepCheckpoint` to `(job_id, lease_id, lease_epoch, selection_id, selection_sha256, deadline_at)`; load/verify before `admit_private_research` preserving `chat-checkpoint-invalid`; re-run `_refresh(self.complete)` on `"completed"` resume; never downgrade verified dispatch on `save` error; guard `NativeEvidenceConsumer` with `chat-checkpoint-unsupported`; include `"resumeToken"` only when `checkpoint_store is not None` and `status != "unknown"` |
| 9 | Major | Lifecycle & dead code | Missing XState lifecycle machine for checkpoints; uncalled `assistantCheckpoints.reapStale` & `'reaped'` status; loose `finished_check` | Added `packages/state/src/assistant-turn-checkpoint-lifecycle.ts`; dropped dead `reapStale`/`'reaped'`; tightened `finished_check`; derived reapable model-run states from `agentModelRunLifecycleMachine` |
| 10 | Major | Portal client (`apps/web`) | Per-attempt UUID defeats retry dedup; volatile chart telemetry breaks `requestHash`; `setTranscript` duplicates messages/actions on replay | Ref-scoped `idempotencyKey` per unchanged draft; excluded volatile chart bars/prices from `requestHash`; deduplicated `messages`/`actions` by `id` in `setTranscript` |
| 11 | Major | Migration & fixtures | Missing `--> statement-breakpoint` before grant block; rollback lacked `LOCK TABLE` and owner-checked `REVOKE`; downstream fixtures & `RunRecorder` fakes | Added `--> statement-breakpoint`, `0113`+`0054` rollback template, and enumerated all fixture + `test_framework_bench.py` updates |
| 12 | Nit | Contract & SVG | Simultaneous `idempotencyKey` + `resumeToken` unspecified; SVG said "Signed/Digest-Bound" | Added Zod `.refine` rejecting both together; updated SVG label to "Digest-Bound" |

## Counts

- **PROPOSE FIX accepted and applied:** 12 consolidated items (covering all 35 raw findings across 4 Goldfish reviewers)
- **CONTEST:** 0
- **DECLINE:** 0
- **ESCALATE:** 0
