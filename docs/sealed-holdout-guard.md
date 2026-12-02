# Sealed Final Holdout Ledger Guard

The Sealed Final Holdout ledger guard (`sealed_holdout_ledger` + `agentOps.sealedHoldout.*`) enforces a **one-shot, tamper-resistant final holdout lock** across both PostgreSQL and the oRPC API. It prevents holdout peeking during strategy iteration, retroactive sealing of already-tested dates, and post-evaluation holdout re-testing.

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
     (captures spec_hash + trial_count_at_consume)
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
   (terminal immutable state; holdout dates
    permanently blocked from re-testing)
```

## Database enforcement (`0108_sealed_holdout_ledger.sql`)

All guards are enforced inside PostgreSQL triggers that fire for every role, including the table owner (matching `0104_jev_verdict_log_append_only.sql`):

| Guard | Mechanism | What it blocks |
| --- | --- | --- |
| One holdout per scope | `UNIQUE (scope, scope_key)` | Sealing a second holdout window for the same strategy or task |
| Anti-retroactive sealing | `sealed_holdout_ledger_insert_guard` (`BEFORE INSERT`) + advisory lock | Sealing dates already overlapped by prior `backtest_results` or `backtest_runs` (`23514` / `sealed_holdout_contaminated`) |
| Strict monotonic state machine & immutability | `sealed_holdout_ledger_immutable` (`BEFORE UPDATE OR DELETE`) + `sealed_holdout_ledger_no_truncate` (`BEFORE TRUNCATE`) | Editing seal/window/consumption metadata, reverting `consumed → sealed`, mutating `completed`, deleting or truncating rows (`23514` / `sealed_holdout_immutable`) |
| `backtest_results` firewall | `backtest_results_sealed_holdout_guard` (`BEFORE INSERT OR UPDATE`) + advisory locks (`strategy` then `task`) | Inserting or updating any backtest overlapping a holdout unless `status = 'consumed'`, `result_backtest_id IS NULL`, and transaction-local `vertex.sealed_holdout_id` matches (token self-destructs on the first inserted row; `23505` / `sealed_holdout_retest_blocked`) |
| `backtest_runs` firewall | `backtest_runs_sealed_holdout_guard` (`BEFORE INSERT OR UPDATE`) | Queueing or altering a strategy `backtest_runs` job whose `[spec.from, spec.to]` overlaps a sealed, consumed, or completed holdout (`23505` / `sealed_holdout_retest_blocked`) |
| Result retention | `FOREIGN KEY (result_backtest_id) REFERENCES backtest_results(id) ON DELETE RESTRICT` | Deleting the bound holdout `backtest_results` row |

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

`backtestRuns.submit` also performs a preflight `sealedHoldout.checkWindow` check and maps any concurrent DB trigger race (`sealed_holdout_retest_blocked`) to `VALIDATION_ERROR`.

## Rollback

`packages/db/rollback/0108_sealed_holdout_ledger.down.sql` is a guarded reversal script: it takes an `ACCESS EXCLUSIVE` lock on `sealed_holdout_ledger` and refuses to drop the table or triggers while any holdout row exists.
