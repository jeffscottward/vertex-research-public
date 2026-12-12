# Goldfish Annotated Review Report

**Target:** `docs/vertex-rebuild/designs/nautilus-forward-paper-runner/plan.md` (`1-184`)
**Review Mode:** Consolidated report with all review rubrics (standing rule 2026-11-15/18)
**Resolution Mode:** Auto accept (standing rule 2026-11-13: apply every `PROPOSE FIX`; retain `CONTEST` and `DECLINE`; 0 `ESCALATE` findings)
**Reviewers Run:** `egm-zoom-out`, `egm-comprehension`, `egm-design`, `egm-implementation-readiness` (`egm-codebase-details` cancelled after 8m stall; codebase verification covered by `egm-zoom-out`, `egm-design`, and `egm-implementation-readiness`)

## Summary Counts

- **PROPOSE FIX (applied):** 14 consolidated findings
- **CONTEST (recorded, not applied):** 3 findings (with explicit task/claim evidence)
- **DECLINE:** 0 findings
- **ESCALATE:** 0 findings

## Prioritized Findings & AI Suggestions

### [Issue 1] [`egm-zoom-out`, `egm-design`, `egm-implementation-readiness`] - Severity: Blocker

- **Affected Scope:** `plan.md:103-115, 143-145, 163` (`PaperPath` / `SimulatedPaperVenue` / `PaperRequest` resume boundary)
- **Discrepancy Description:** `PaperPath` uses `__slots__` with no public restore API; `PaperRequest` has no `to_record()`; `PaperFill.to_json()` omits `order: ComboOrder`; and `SimulatedPaperVenue._sequence` resets to `0` on resume, breaking `submission_key` and `simulator_state_hash` determinism.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid. Adding narrow public restore/serialization methods (`PaperPath.restore_position`, `PaperPath.restore_opened_intent`, `PaperRequest.to_record`, `SimulatedPaperVenue.sequence` / `restore_sequence`) and persisting `open_order_payload` keeps encapsulation and guarantees exact replay determinism.

### [Issue 2] [`egm-comprehension`, `egm-design`, `egm-implementation-readiness`] - Severity: Blocker

- **Affected Scope:** `plan.md:46, 153, 161, 167` (`--quotes` format, `MarketSnapshot`, `OptionChainQuote`, quote feed interface)
- **Discrepancy Description:** `--quotes <path>` format/schema and `MarketSnapshot` / `OptionChainQuote` dataclass fields were unspecified, and no quote-feed interface existed in `ForwardPaperRunner`.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid. Define exact dataclasses, JSON/TOML `--quotes` schema, `load_market_snapshots(path)`, and `run_feed(feed)` contract while avoiding hardcoded `.json` filenames in runtime code.

### [Issue 3] [`egm-comprehension`, `egm-design`, `egm-implementation-readiness`] - Severity: Blocker

- **Affected Scope:** `plan.md:25, 56-61, 70-78, 106-110, 154-162` (Three-layer accounting equations & risk-cap parity)
- **Discrepancy Description:** Missing closed-form accounting equations (`overlay_cash`, `overlay_fees` non-double-counting, `SpreadMark.close_value`, `combined_nlv`, `high_water_nlv`, `drawdown_usd`/`drawdown_pct`, `current_nlv`); risk cap had LEAPS+short-DTE bypass, credit-spread negative `entry_cost` bug, ignored baseline short/unknown options, and omitted portfolio-wide open-risk cap.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid. Specify exact closed-form `Decimal` formulas, measure exposure via positive `max_loss_total`, enforce both `<= 2%` short-DTE AND `<= 6%` all-expiries per name plus `<= 10%` portfolio total open risk, and fail closed on unknown/unpaired baseline short option risk.

### [Issue 4] [`egm-design`, `egm-implementation-readiness`] - Severity: Blocker

- **Affected Scope:** `plan.md:63-78, 154-157` (`ForwardRiskPolicy` vs `PolicyPort` / `ComboOrder`)
- **Discrepancy Description:** `PolicyPort` takes only `(order: ComboOrder) -> PolicyDecision`, while `ComboOrder.__post_init__` rejects shares/naked shorts earlier and does not carry `current_nlv`, `as_of_date`, or open/baseline exposure.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid. Split into explicit `validate_defined_risk_option_candidate(candidate)` (for `RawOrderCandidate` share/naked-short refusal codes) and immutable `RiskContext` bound into `ForwardRiskPolicy` per step.

### [Issue 5] [`egm-comprehension`, `egm-design`, `egm-implementation-readiness`] - Severity: Blocker

- **Affected Scope:** `plan.md:29, 45, 116-120, 147-151` (`nautilus_ledger.py` API clarity & reconciliation)
- **Discrepancy Description:** Conflated `SandboxExecutionClientConfig` (in `nautilus_trader.adapters.sandbox.config`) with `BacktestEngine`, omitted starting cash, exact `FeeModel`, OTM expiry handling, and `resume()` replay.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid. Specify exact `nautilus_trader==1.227.0` architecture: validate `SandboxExecutionClientConfig` via `assert_nautilus_sandbox_only` (sandbox config check), mirror persisted fills into an offline `BacktestEngine` (`Venue("SIMPAPER")`, `OmsType.NETTING`, `AccountType.CASH`, `allow_cash_borrowing=True`, `USDX` 9-decimal currency, `starting_cash = seed_nlv`, custom exact `FeeModel`), skip OTM expiries (zero cash fill), and replay persisted fills on `resume()`.

### [Issue 6] [`egm-design`, `egm-implementation-readiness`] - Severity: Blocker

- **Affected Scope:** `plan.md:1-184` (Missing mandatory sections: Alternatives Considered, Risks & Limits, Target Scope & File Boundary, Phasing & Checkpoints)
- **Discrepancy Description:** Missing standard EGM sections required by `feature-spec-standard.md` and `implementation-readiness-standard.md`.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid. Add all four sections with concrete trade-offs, failure modes, exact repo-relative file table, and testable phase checkpoints.

### [Issue 7] [`egm-comprehension`, `egm-implementation-readiness`] - Severity: Blocker

- **Affected Scope:** `plan.md:103-115, 143-145` (SQLite DDL, transactions, missing persisted resume fields, `state_hash` spec)
- **Discrepancy Description:** Missing exact SQLite DDL (`TEXT` for `Decimal`), atomic transaction helper, `overlay_cash`/`high_water_nlv`/`sleeve_state`/`venue_sequence` in `runner_meta`, `PRAGMA foreign_keys = ON`, WAL `close()`, and canonical `state_hash` inputs.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid. Define complete DDL, `transaction()` context manager, `LoadedLedgerState`, `resume()` mismatch guards (`scenario_name` + `snapshot_sha256`), and exact canonical `state_hash` payload.

### [Issue 8] [`egm-design`, `egm-implementation-readiness`, `egm-comprehension`] - Severity: Major

- **Affected Scope:** `plan.md:40-46, 124-128` (`broker_guard.py` module checks and test isolation)
- **Discrepancy Description:** Proposed unit-test bypass flag weakened fail-closed guarantees; global `sys.modules` check lacked `None`-tombstone handling and exact prefix boundaries; `policy` check omitted in Section 3.1; `SandboxExecutionClientConfig` module path wrong.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid. Remove bypass flag; accept injectable `modules: Mapping[str, object] | None = None`; check `venue`, `policy`, `quote_feed`, `nautilus_ledger` with `inspect.getattr_static`; fix module path to `nautilus_trader.adapters.sandbox.config`.

### [Issue 9] [`egm-zoom-out`, `egm-design`, `egm-implementation-readiness`, `egm-comprehension`] - Severity: Major

- **Affected Scope:** `plan.md:48-61, 130-135` (`snapshot.py` privacy regex, `"partial"` rejection, option mark keys, currency check)
- **Discrepancy Description:** Account regex missed `DU1234567`/per-position accounts; `"partial"` `market_values_status` allowed null market values; option mark keys and non-USD currencies unspecified.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid. Reject `^(?:[UDFIQ]|D[UFI])[0-9]{4,12}$` recursively across top-level and `positions[]`, require `market_values_status == "complete"` and `currency == "USD"` when positions exist, define `SYMBOL:YYYYMMDD:C|P:STRIKE` option mark keys, and carry forward missing baseline marks with explicit stale-mark tracking.

### [Issue 10] [`egm-design`, `egm-implementation-readiness`, `egm-comprehension`] - Severity: Major

- **Affected Scope:** `plan.md:86-101, 137-141` (`scenario.py` YAML subset, sigma width, credit limit, tie-breakers, cooldown/cross latch, `SleeveSpec -> PaperRequest`)
- **Discrepancy Description:** Missing `max_orders_per_minute`/`daily_loss_limit` defaults, sigma width rule, credit spread `net_limit`, deterministic wing tie-breaker, `require_cross` latch & cooldown persistence, YAML grammar subset + 256 KB size cap, and literal example YAML values.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid. Specify all fields, formulas, tie-breakers, size caps, and exact `XLE`/`XLF`/`SPY` example scenario YAML values.

### [Issue 11] [`egm-comprehension`, `egm-implementation-readiness`] - Severity: Major

- **Affected Scope:** `plan.md:165-172` (CLI invocation, exit codes, stdout format, `--resume` mismatch behavior, `__all__` exports, Rule 13 docstring hygiene)
- **Discrepancy Description:** Missing exact CLI entrypoint (`python -m vertex_execution.paper_deploy`), exit codes (`0`/`1`/`2`), `--checkpoint` overwrite vs `--resume` fail-closed rule, exact `__all__` exports, and Rule 13 warning for docstrings/YAML.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid. Define complete CLI contract, exit codes, fail-closed checkpoint behavior, and Rule 13 zero-`.json`-literal discipline across code, docstrings, and example YAML.

### [Issue 12] [`egm-design`] - Severity: Nit

- **Affected Scope:** `before-after.svg:118-120`
- **Discrepancy Description:** Stage 2 pill labeled `SimulatedVenue` with `3-DTE • 15:45 ET`, which belongs to Stage 1 Risk & Exit Gate.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid. Update `before-after.svg` so Stage 1 shows `2% loss • 3-DTE • 15:45` and Stage 2 shows `PaperSimulator • Exact`.

### [Issue 13] [`egm-zoom-out`] - Severity: Blocker (CONTESTED)

- **Affected Scope:** `plan.md:1, 18, 29, 116-120` (Request to drop `nautilus_ledger.py` / `ForwardRiskPolicy` / `parse_simple_yaml` and move files out of `paper_deploy/`)
- **Discrepancy Description:** Suggested dropping `NautilusSandboxLedger`, dropping `ForwardRiskPolicy`, dropping YAML support, and creating a new sibling package `forward_paper/`.
- ***AI Suggestion:*** CONTEST
- ***Justification:*** Checkable task-contract evidence: the task specification (`nautilus-forward-paper-runner-task.md`) explicitly requires (1) Nautilus `SandboxExecutionClient` / offline ledger integration, (2) standing risk rules (`2%` max loss, `2%`/`6%` premium caps, share/naked-short rejection) enforced in the runner, (3) an example scenario YAML for `XLE`/`XLF`/`SPY`, and (4) file claim `file:vertex-research-public:services/execution/vertex_execution/paper_deploy/**`. Existing pure modules (`request.py`, `strategy.py`, `policy.py`, `venue.py`, `exit_rule.py`, `calendar.py`, `runner.py`) remain pure and signal-free.

### [Issue 14] [`egm-design`] - Severity: Major (CONTESTED)

- **Affected Scope:** `plan.md:36` (2026-11-12 owner-review stop-at-green-PR gate)
- **Discrepancy Description:** Flagged "stops at green CI for owner merge review" as contradicting `AGENTS.md` ("No merge waits for a person to read code").
- ***AI Suggestion:*** CONTEST
- ***Justification:*** Checkable task-contract evidence: `nautilus-forward-paper-runner-task.md` step 6 and Rules explicitly enforce the standing exception (2026-11-12, card `vertex-pr182-owner-review`): any PR that adds or changes an order path, execution/paper path, or risk/sizing policy MUST stop at a green PR (after fresh-context agent review + `Agent review: <SHA>`) and post an owner-approval ask menu instead of auto-merging. Clarified the wording in `plan.md` to explain both fresh-context agent code review AND the 2026-11-12 owner merge-approval gate for execution/paper paths.
