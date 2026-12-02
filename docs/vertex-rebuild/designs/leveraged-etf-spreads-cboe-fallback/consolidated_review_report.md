# Consolidated EGM Goldfish Review Report

- **Target:** `docs/vertex-rebuild/designs/leveraged-etf-spreads-cboe-fallback/plan.md` (full file)
- **Date:** 2026-12-01
- **Review mode:** Consolidated report with all review rubrics (standing rule)
- **Reviewers (8 fresh-context Goldfish subagents):**
  - `egm-zoom-out` (7 findings: 5 Major, 2 Nit)
  - `egm-inventive-catalyst` (3 findings: 2 Major, 1 Nit)
  - `egm-comprehension` (8 findings: 5 Major, 3 Nit)
  - `egm-design` (11 findings: 4 Blocker, 6 Major, 1 Nit)
  - `egm-structural` (5 findings: 2 Major, 3 Nit)
  - `egm-style` (9 findings: 2 Major, 7 Nit)
  - `egm-implementation-readiness` (16 findings: 7 Blocker, 6 Major, 3 Nit)
  - `egm-codebase-details` (7 findings: 1 Blocker, 4 Major, 2 Nit)

## Deduplicated Summary of Findings

### Blockers

1. **B1 (`egm-codebase-details`, `egm-implementation-readiness`, `egm-design`, `egm-comprehension`):** `spread_gate.yahoo_contracts` has conflicting signatures and call order (3-arg `yahoo_contracts(stored_or_chain, symbol, expiry)` called before `yahoo_snapshot` vs 2-arg `yahoo_contracts(snapshot, symbol)`), and `yahoo_fact_measure` is named without definition.
2. **B2 (`egm-implementation-readiness`, `egm-design`):** Acceptance Criterion 3 expects `--outside-session` to produce `gate_v2.py` facts/sessions and trigger `cboeScope: "candidates"` on a second run, violating `outsideSession is False` guards in both `gate_v2.py` and `scan_of_the_day`.
3. **B3 (`egm-design`):** A failed Run 1 (`10:45` ET) causes Run 3 (`14:45` ET) to re-run a full 458-fund Yahoo scan up to `15:25–15:35` ET, colliding with `vertex-option-chain.timer` (`15:30` ET) on the same rig IP. Needs a hard wall-clock cutoff before `vertex-option-chain` slots and no retries on permanent no-options responses.
4. **B4 (`egm-implementation-readiness`):** `yahoo_snapshot(chain, ...)` ignores `first.underlying` fallback, risking null `fundPrice`/`fundPriceTime` in `yahoo/<SYM>.json` when `chain.underlying` is incomplete.
5. **B5 (`egm-implementation-readiness`, `egm-design`):** `gate_v2.py` Yahoo-candidate re-measurement violates `FundFacts` invariants when `stored["expiry"] != expiry.isoformat()` (`band_open_interest` must be `None` when `has_expiry` is `False`), silently accepts empty `std_contracts` instead of raising `UNREADABLE`, and omits strict `fundPrice` type/finiteness validation.
6. **B6 (`egm-implementation-readiness`, `egm-design`, `egm-codebase-details`, `egm-zoom-out`):** Schema additions (`yahooNoFile`, `chainSource`, `cboeControlError`, `facts.source`, `runs[].chainSource`, `usedRunsByChainSource`, `contractSymbol`/`openInterest`) and fallback activation on Cboe failure break existing exact-equality tests and leave `counts` asymmetric unless standardized and explicitly documented.
7. **B7 (`egm-implementation-readiness`):** `read_yahoo_chain` leaves Case A/B fall-throughs, `fileTimestamp` string vs datetime type mismatch, return contract, and mid-attempt `past_budget()` accounting unspecified.
8. **B8 (`egm-implementation-readiness`, `egm-design`):** `yahoo_snapshot` vs `yahoo_contracts` conflict on negative `openInterest` validation and `contractSymbol` presence check (key-presence vs non-null snapshot check).

### Majors

1. **M1 (`egm-codebase-details`):** Appending `"yahoo-rate-limited"` in the loop duplicates `finish()`'s append in `spread_reads.py:396-397`.
2. **M2 (`egm-codebase-details`, `egm-implementation-readiness`):** `gate_v2.py:counts_of(funds)` has no access to `runs`; needs signature change and `Run.chain_source`. Also specify `runs[].chainSource` on skipped/`UNREADABLE` runs, `SCHEMA_REVISION`, and `gate-v2.md` layout.
3. **M3 (`egm-zoom-out`, `egm-inventive-catalyst`):** Isolate `yfinance` private attribute fallback (`_underlying`) inside one narrow adapter; use public `ticker.options` after non-empty `option_chain()`.
4. **M4 (`egm-zoom-out`, `egm-design`, `egm-implementation-readiness`):** Drop YAGNI second HTTP call in Case B; unify adjusted-only status (`"no-expiry"` vs `"no-standard-contract"`), verify reused `first` chain expiry via parsed OCC dates, and raise retryable error on empty `first` when `expirations` is non-empty.
5. **M5 (`egm-zoom-out`, `egm-design`):** Document `regularMarketTime` vs Cboe `file_timestamp` semantic difference for `stale-chain` in `Risks & Mitigations`.
6. **M6 (`egm-implementation-readiness`, `egm-design`):** `scan_of_the_day` must reject `"yahoo-time-budget"` in `incompleteReasons` and unknown `chainSource` values.
7. **M7 (`egm-implementation-readiness`, `egm-design`):** Specify `--outside-session` Yahoo control failure fields, dual-source failure `cboeControlError`, startup `run.json` rewrite upon activating fallback, and `cboe.status="not-requested"` / `out/"cboe"` directory handling.
8. **M8 (`egm-implementation-readiness`, `egm-design`):** Pass `symbol=symbol` to `yahoo_observation` in both Cboe-primary and Yahoo-fallback paths so adjusted contracts are filtered uniformly.
9. **M9 (`egm-design`):** Validate non-candidate `yahoo` facts strictly in `gate_v2.py` (non-negative int `bandOpenInterest`, bool `hasExpiry`, positive finite `spot`), and check standard-contract expiry against `price_time` NY date (matching Cboe).
10. **M10 (`egm-style`, `egm-comprehension`, `egm-structural`):** Remove draft self-corrections (`"Wait: ..."`) and calibrate absolute claims (`"100%"`); align subsection symmetry (`####` headings across all three Design components) and mark `Create`/`Modify` on `Target Files`.
11. **M11 (`egm-comprehension`):** Define `sessionExpiry`, `cboeScope`, `seen` Cboe deduplication, `liquidity.py` path/role, and internal terms/links.
12. **M12 (`egm-inventive-catalyst`):** Merging partial `"all"` scans across runs and storing `yahoo/<SYM>.json` for all `hasExpiry=True` funds (evaluated in `goldfish_review_report.md`).

### Nits

1. **N1 (`egm-zoom-out`):** Add public `parse_occ` helper in `liquidity.py` instead of reaching into `liquidity._OCC`.
2. **N2 (`egm-implementation-readiness`, `egm-design`):** Decouple Yahoo `sleep` from Cboe's `Pace.wait` so a Cboe 429 on SPY control does not stall Yahoo fallback.
3. **N3 (`egm-design`, `egm-style`, `egm-structural`, `egm-comprehension`, `egm-codebase-details`):** Update summary log line to print `chainSource`; override `LEVERAGED_ETF_SPREADS_UNIVERSE` to a subset for post-merge smoke test; strip exclamation marks/ALL-CAPS; split bundled Target File #7; document `cboe.status="not-requested"` and `record["schema"] == SCHEMA`.
