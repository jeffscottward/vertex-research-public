# Sealed Final Holdout Ledger Guard

The Sealed Final Holdout ledger guard (`sealed_holdout_ledger` + `agentOps.sealedHoldout.*`) enforces a **one-shot, tamper-resistant final holdout lock** across both PostgreSQL and the oRPC API. It prevents holdout peeking during strategy iteration, retroactive sealing of already-tested dates, bound result tampering, and post-evaluation holdout re-testing for sealed strategies and tasks.

All records and verdicts are **research-only**. Passing a sealed final holdout never authorizes a live order, arming change, or risk-cap change.

## Lifecycle and invariants

A strategy (`scope = "strategy"`, keyed by `strategy_id`) or standalone ledger task (`scope = "task"`, keyed by `task_id`) may register **at most one** sealed final holdout row — ever (`UNIQUE (scope, scope_key)`).

```text
  [research iteration on dates < holdout_start]
                        │
          agentOps.sealedHoldout.seal
                        ▼
               status = "sealed"
   (anti-retroactive check: 0 prior overlapping
    backtest_results or backtest_runs allowed;
    new overlapping dev runs/results blocked)
                        │
        agentOps.sealedHoldout.consume
     (advisory-locked; captures spec_hash +
      exact trial_count_at_consume)
                        ▼
              status = "consumed"
       (one-way ratchet; re-consume blocked;
        raw backtests.record still blocked)
              ╱                    ╲
   recordResult                    abandon
 (atomic TX + GUC)            (no result row)
        ▼                            ▼
 status = "completed"        status = "completed"
 verdict: passed | failed    verdict: abandoned
          | inconclusive     result_backtest_id: null
 result_backtest_id: <id>
   (terminal immutable state; bound backtest row
    is immutable; holdout dates permanently blocked)
```

## Database enforcement (`0108_sealed_holdout_ledger.sql`)

All guards are enforced inside PostgreSQL trigger functions pinned to `SET search_path = pg_catalog, public` (blocking `pg_temp` function shadowing) and fire for every role, including the table owner (matching `0104_jev_verdict_log_append_only.sql`). The migration also grants `SELECT, INSERT, UPDATE` (never `DELETE` or `TRUNCATE`) to the `vertex_research` app role when present.

| Guard | Mechanism | What it blocks |
| --- | --- | --- |
| One holdout per scope | `UNIQUE (scope, scope_key)` | Sealing a second holdout window for the same strategy or task |
| Anti-retroactive sealing | `sealed_holdout_ledger_insert_guard` (`BEFORE INSERT`) + advisory lock | Sealing dates already overlapped by prior `backtest_results` or `backtest_runs` (`23514` / `sealed_holdout_contaminated`) |
| Strict monotonic state machine, binding validation & immutability | `sealed_holdout_ledger_immutable` (`BEFORE UPDATE OR DELETE`) + `sealed_holdout_ledger_no_truncate` (`BEFORE TRUNCATE`) | Editing seal/window/consumption metadata, reverting `consumed → sealed`, binding an unrelated or non-overlapping `result_backtest_id` (`23514` / `sealed_holdout_result_mismatch`), mutating `completed`, deleting or truncating rows (`23514` / `sealed_holdout_immutable`) |
| `backtest_results` firewall & holdout-row immutability | `backtest_results_sealed_holdout_guard` (`BEFORE INSERT OR UPDATE OR DELETE`) + deterministic advisory locks (`strategy` keys ASC, then `task` keys ASC) | Deleting or modifying any `backtest_results` row bound to or overlapping a sealed holdout (except `paper_id -> NULL` from `research_papers ON DELETE SET NULL`); inserting or updating any backtest overlapping a holdout unless `status = 'consumed'`, `result_backtest_id IS NULL`, zero prior overlapping rows exist, and transaction-local `vertex.sealed_holdout_id` matches (token self-destructs on first row; `23505` / `sealed_holdout_retest_blocked`) |
| `backtest_runs` firewall (fail closed) | `backtest_runs_sealed_holdout_guard` (`BEFORE INSERT OR UPDATE`) | Queueing or altering a strategy `backtest_runs` job whose `[spec.from, spec.to]` is missing, malformed, inverted, or overlaps a sealed, consumed, or completed holdout (`23505` / `sealed_holdout_retest_blocked`) |
| Result retention | `FOREIGN KEY (result_backtest_id) REFERENCES backtest_results(id) ON DELETE RESTRICT` | Deleting the bound holdout `backtest_results` row |

## Scope and trust boundary

The guard enforces holdout integrity per sealed `strategy_id` (and per `task_id` for task-scoped holdouts):

- **Enforced:** Every `backtest_results` write linked to a sealed `strategy_id` or `task_id` (`agentOps.backtests.record`, `agentOps.sealedHoldout.recordResult`, or direct SQL) and every `backtest_runs` write linked to a sealed `strategy_id` (`backtestRuns.submit` or direct SQL).
- **Out of scope for the scope lock:** Unscoped ad-hoc runs that omit `strategyId` (inline rules on `backtestRuns.submit`, `backtestRuns.sweep`, `backtestRuns.validations.submit`, `instantBacktest.run`) or `agentOps.backtests.record` writes with `strategyId: null` under a separate unsealed `taskId` are not tied to the sealed strategy's identity and therefore do not trigger its strategy-scope lock. Research workflows must link runs to their canonical `strategyId` (or seal the active `taskId`) to stay inside the guard.

## oRPC procedures (`agentOps.sealedHoldout.*`)

Mounted under `agentOps.sealedHoldout` in `packages/api/src/contract.ts` and `packages/api/src/server/router.ts`. All procedures require `requireOperator`:

- **Write (operator session or write-access agent API key):**
  - `agentOps.sealedHoldout.seal` (`POST /agent-ops/sealed-holdout/seal`)
  - `agentOps.sealedHoldout.consume` (`POST /agent-ops/sealed-holdout/{id}/consume`)
  - `agentOps.sealedHoldout.recordResult` (`POST /agent-ops/sealed-holdout/{id}/result`)
  - `agentOps.sealedHoldout.abandon` (`POST /agent-ops/sealed-holdout/{id}/abandon`)
- **Read (operator session, read-access agent API key, or read-only agent viewer):**
  - `agentOps.sealedHoldout.get` (`GET /agent-ops/sealed-holdout/{id}`)
  - `agentOps.sealedHoldout.getByScope` (`GET /agent-ops/sealed-holdout/scope/{scope}/{scopeKey}`)
  - `agentOps.sealedHoldout.list` (`GET /agent-ops/sealed-holdout`)
  - `agentOps.sealedHoldout.checkWindow` (`GET /agent-ops/sealed-holdout/check-window`)

`backtestRuns.submit` also performs a preflight `sealedHoldout.checkWindow` check and maps any concurrent DB trigger race (`sealed_holdout_retest_blocked`) to `VALIDATION_ERROR`. `agentOps.backtests.record` maps `sealed_holdout_retest_blocked` to `409 CONFLICT` with a descriptive holdout message.

## Rollback

`packages/db/rollback/0108_sealed_holdout_ledger.down.sql` is a guarded reversal script: it takes an `ACCESS EXCLUSIVE` lock on `sealed_holdout_ledger` and refuses to drop the table or triggers while any holdout row exists.
