# Goldfish Annotated Review Report

- **Status:** resolved (standing Auto-Accept rule applied; 0 ESCALATE items)
- **Target:** `docs/vertex-rebuild/designs/leveraged-etf-spreads-cboe-fallback/plan.md` (full file)
- **Counts:** 20 PROPOSE FIX (all applied to `plan.md`), 2 CONTEST, 0 ESCALATE, 1 DECLINE

## Prioritized Findings & Resolutions

### Issue 1 [Codebase Details / Impl Readiness / Design / Comprehension] — Severity: Blocker

- **Discrepancy:** Conflicting `yahoo_contracts` signature/call order and undefined `yahoo_fact_measure`.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Build `stored = yahoo_snapshot(chain, expiry_text, fetched_at, underlying=resolved_underlying)` before calling 2-argument `spread_gate.yahoo_contracts(stored, symbol)`. Remove `yahoo_fact_measure`.

### Issue 2 [Impl Readiness / Design] — Severity: Blocker

- **Discrepancy:** Acceptance Criterion 3 contradicts `outsideSession is False` guards in `gate_v2.py` and `scan_of_the_day`.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Split Acceptance Criterion 3: live `--outside-session` smoke test verifies `run.json` (`chainSource: "yahoo"`, `complete: true`, `cboeControlError`) and `yahoo/<SYM>.json` fields; `gate_v2.py` build and `scan_of_the_day` candidate reuse are verified via unit tests and a temporary copy with `outsideSession: false`.

### Issue 3 [Design Critic] — Severity: Blocker

- **Discrepancy:** Failed Run 1 could cause Run 3 (`14:45` ET) to run a full 458-fund Yahoo scan into `vertex-option-chain.timer` (`15:30` ET).
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Add a wall-clock cutoff for Yahoo fallback runs (`not outside_session`): stop new Yahoo requests 15 minutes before the next `vertex-option-chain.timer` slot (`12:15` ET for runs starting before `12:30` ET; `15:15` ET for runs starting before `15:30` ET) or after `RUN_BUDGET_SECONDS` (2,400 s), whichever comes first. Do not retry permanent no-options responses (`expirations == []` with valid `underlying` quote).

### Issue 4 [Impl Readiness] — Severity: Blocker

- **Discrepancy:** `yahoo_snapshot` only reads `chain.underlying`, ignoring `first.underlying` fallback.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Add optional `underlying` override to `yahoo_snapshot` populated via per-key fallback (`chain.underlying` then `first.underlying`).

### Issue 5 [Impl Readiness / Design] — Severity: Blocker

- **Discrepancy:** `gate_v2.py` Yahoo-candidate re-measurement violates `FundFacts` invariants when `stored["expiry"] != expiry.isoformat()`, accepts empty `std_contracts`, and lacks strict `fundPrice` validation.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Require finite positive non-bool `fundPrice` and valid `fundPriceTime`; raise `ValueError` (`UNREADABLE`) when `std_contracts` is empty; when `stored["expiry"] != expiry.isoformat()`, set `has_expiry=False` and `band_open_interest=None` (preserving the `FundFacts` invariant) and document the single-expiry re-measurement limit.

### Issue 6 [Impl Readiness / Design / Codebase Details / Zoom Out] — Severity: Blocker

- **Discrepancy:** Asymmetric `counts` keys (`yahooNoFile`) and undocumented test updates for exact-dict assertions and Cboe-control-failure test.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Always emit `"yahooNoFile"` in `counts_of` (0 in Cboe mode) for uniform `counts` schema across both modes; keep `"contractSymbol"` and `"openInterest"` emitted on `yahoo_snapshot` rows when available (and update existing exact-dict tests intentionally); clarify that dual-source failure (Cboe + Yahoo unavailable) still reads 0 funds (`complete: False, funds: {}`).

### Issue 7 [Impl Readiness] — Severity: Blocker

- **Discrepancy:** `read_yahoo_chain` Case A/B fall-throughs, `fileTimestamp` type mismatch, return contract, and mid-attempt budget accounting.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Specify clean helper boundary (`fetch_yahoo_initial`), exhaustive Case A/B/C rules, `utc_text(price_time)` string formatting everywhere in `run.json`, explicit `past_budget()` checks before sleeps and retries, and return tuple `(fact, stored, candidate, rate_limited, out_of_time)`.

### Issue 8 [Impl Readiness / Design] — Severity: Blocker

- **Discrepancy:** `yahoo_snapshot` vs `yahoo_contracts` conflict on negative `openInterest` and `contractSymbol` presence filtering.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** `yahoo_snapshot` preserves integer `openInterest` (including negative values; `None` for null/NaN) and rejects non-integer/bool values; `yahoo_contracts` validates non-negative integer `openInterest` on standard OCC contracts (matching `liquidity.contracts_of`), parses expiry/strike/call from `contractSymbol` when snapshot-wide `any(row.get("contractSymbol") for row in rows)` is true, and falls back to `snapshot["expiry"]`/`row["strike"]`/`row["call"]` for legacy snapshots lacking `contractSymbol`.

### Issue 9 [Codebase Details] — Severity: Major

- **Discrepancy:** Appending `"yahoo-rate-limited"` inside the fallback loop duplicates `finish()`.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Set `yahoo_limited = True` only; let `finish()` append `"yahoo-rate-limited"` once.

### Issue 10 [Codebase Details / Impl Readiness / Design] — Severity: Major

- **Discrepancy:** `gate_v2.py` `counts_of` signature, `Run.chain_source`, `runs[].chainSource` on skipped/`UNREADABLE` entries, `SCHEMA_REVISION`, and `gate-v2.md` placement.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Add `Run.chain_source`, pass `used` runs to `counts_of(funds, used)`, validate `chainSource in ("cboe", "yahoo")` in `read_store` and reset `entry["chainSource"] = None` on `UNREADABLE` (invalid `chainSource` marks a run `unreadable`), keep `SCHEMA_REVISION = 2`, keep the 4-column `## Runs` table, and print `Used runs by chain source: cboe <N>, yahoo <M>` in `gate-v2.md` summary lines.

### Issue 11 [Zoom Out / Inventive Catalyst] — Severity: Major

- **Discrepancy:** Direct `yfinance` private attribute access (`_expirations`, `_underlying`) inside core loop.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Extract a narrow adapter `fetch_yahoo_initial(ticker)` that calls `ticker.option_chain()`, reads public `ticker.options` when `first` is non-empty, and isolates the single `_underlying` read for `empty_chain(first)` no-options detection. Update test fakes cleanly instead of adding test-fake branches in production logic.

### Issue 12 [Zoom Out / Design / Impl Readiness] — Severity: Major

- **Discrepancy:** YAGNI 2nd HTTP call in Case B, inconsistent adjusted-only status, unverified `first` expiry reuse, and empty `first` when `expirations` is non-empty.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Drop the 2nd HTTP call in Case B. Reuse `first` for `expiry_text` only when `first` is non-empty and parsed OCC contract expiries in `first` equal `expiry_text`. Raise a retryable error if `expirations` is non-empty but `first` has no rows. Use `"no-expiry"` consistently when standard contracts exist in `first` but not for `expiry_text`, and `"no-standard-contract"` when no standard contract exists.

### Issue 13 [Zoom Out / Design] — Severity: Major

- **Discrepancy:** Undocumented `regularMarketTime` vs Cboe `file_timestamp` semantic shift for `stale-chain`.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Document explicitly in `Design` and `Risks & Mitigations` that Yahoo `regularMarketTime` reflects the underlying ETF's last share print (not option-chain generation time), so an ETF with no equity print for >4 NY days fails `stale-chain` under fallback.

### Issue 14 [Impl Readiness / Design] — Severity: Major

- **Discrepancy:** `scan_of_the_day` misses `"yahoo-time-budget"` check and unknown `chainSource` rejection.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Require `chain_source in ("cboe", "yahoo")`, and for `"yahoo"` require `"yahoo-time-budget" not in record.get("incompleteReasons", [])` in addition to `yahooRateLimited is False`, `yahooNotRequested == 0`, and `yahooFailed <= 0.2 * len(funds)`.

### Issue 15 [Impl Readiness / Design] — Severity: Major

- **Discrepancy:** Unspecified `--outside-session` Yahoo control failure fields, startup `run.json` rewrite on fallback activation, `cboe.status="not-requested"`, and `out/"cboe"` creation.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Specify all fields explicitly: record `cboeControlError` on dual-source failure too; keep `probe.state = "skipped"` on `--outside-session`; omit creating `out / "cboe"` in Yahoo fallback mode; rewrite `run.json` immediately after switching to `"chainSource": "yahoo"` with `cboe.status="not-requested"` (`error: null`) and 7-key `yahoo` entries.

### Issue 16 [Impl Readiness / Design] — Severity: Major

- **Discrepancy:** Cboe-primary `yahoo_observation` calls left without `symbol=symbol`.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Pass `symbol=symbol` to `yahoo_observation` in both `spread_reads.py` (`read_yahoo`) and `gate_v2.py` (`read_run`) for both Cboe-primary and Yahoo-fallback paths.

### Issue 17 [Design Critic] — Severity: Major

- **Discrepancy:** Non-candidate validation in `gate_v2.py` and standard-contract expiry date comparison.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Validate non-candidate `bandOpenInterest` (`None` or non-negative `int`, not `bool`), `hasExpiry` (`bool`), and `spot` (`None` or positive finite number, not `bool`) in `gate_v2.py`. Compare standard-contract expiry against `price_time.astimezone(NEW_YORK).date()` (matching `spread_gate.cboe_observation`).

### Issue 18 [Style / Comprehension / Structural] — Severity: Major

- **Discrepancy:** Draft self-debates (`"Wait: ..."`), uncalibrated `"100%"`, asymmetric Design subsections, missing `Create`/`Modify` labels in Target Files, informal punctuation.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Clean all prose to declarative simplified technical English, use uniform `####` subsections across all three Design sections, label every Target File with `(Create)` or `(Modify)`, split item 7 into one file per entry.

### Issue 19 [Comprehension] — Severity: Major

- **Discrepancy:** Undefined terms (`sessionExpiry`, `cboeScope`, `seen` deduplication, `liquidity.py` path, internal references).
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Define `sessionExpiry`, `cboeScope`, `seen`, `liquidity.py`, `UNREADABLE`, and linked project docs in `Terms` and inline.

### Issue 20 [Zoom Out / Impl Readiness / Design] — Severity: Nit

- **Discrepancy:** Public `parse_occ` in `liquidity.py`, decoupling Yahoo `sleep` from Cboe `Pace.wait`, updating summary log line with `chainSource`, and subset-universe env override for post-merge smoke test.
- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Add `liquidity.parse_occ`, pass a plain `yahoo_sleep` (`clock.sleep`) for Yahoo requests decoupled from Cboe `Pace.wait`, log `(chain source <src>, scope <scope>)`, and override `LEVERAGED_ETF_SPREADS_UNIVERSE` to a temp subset for the post-merge smoke check.

### Issue 21 [Inventive Catalyst] — Severity: Major

- **Discrepancy:** Merging partial `"all"` scans across same-day runs instead of disqualifying an incomplete `"all"` scan.
- **AI Suggestion:** `CONTEST`
- **Justification:** Merging partial scans across runs breaks the clean per-run `candidatesFrom` contract (`spread_reads.py:181-198`, `gate_v2.py:108`), introduces multi-hour skew inside a single candidate discovery set, and adds state-machine complexity for a fallback path whose normal `"all"` scan finishes in ~9 minutes (vs 35–40 min budget) and now has a hard wall-clock cutoff before `vertex-option-chain.timer` (Issue 3).

### Issue 22 [Inventive Catalyst] — Severity: Major

- **Discrepancy:** Persisting `yahoo/<SYM>.json` for every `hasExpiry=True` fund instead of candidates only.
- **AI Suggestion:** `CONTEST`
- **Justification:** In Cboe mode (`docs/specs/research/leveraged-etf-option-gate-v2.md:184, 192`), only candidate chains are stored on disk to bound store growth (~400 MB over 45 days) and I/O; non-candidates store only summary facts (`hasExpiry`, `bandOpenInterest`, `spot`) in `run.json`. Keeping candidate-only storage matches Cboe parity and avoids writing ~450 files per monthly scan; `plan.md` now explicitly states that re-measurement applies to candidate chains (tightening thresholds) and single-expiry Yahoo snapshots.

### Issue 23 [Zoom Out] — Severity: Nit

- **Discrepancy:** Process/workflow items (PR review, merge script) listed inside Acceptance Criteria 4–5.
- **AI Suggestion:** `DECLINE`
- **Justification:** Keeping deployment and review verification visible in Acceptance Criteria aligns with `flow.md` full-flow closeout requirements for this repository; trimmed to concise checkable items.
