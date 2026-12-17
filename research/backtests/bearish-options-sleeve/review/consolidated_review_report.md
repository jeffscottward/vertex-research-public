# Consolidated EGM Goldfish Review Report

**Target:** `docs/specs/research/bearish-options-sleeve.md` (Initial draft: lines 1–148; FeatureRange 1–95, DetailedRange 96–148)  
**Mode:** Consolidated report with all review rubrics (standing owner rule 2026-11-15/18)  
**Reviewers Dispatched (Fresh Context):** `egm-zoom-out`, `egm-inventive-catalyst`, `egm-comprehension`, `egm-design`, `egm-structural`, `egm-style`, `egm-implementation-readiness`, `egm-codebase-details`

## Summary Counts (Deduplicated)

- **Blockers:** 10 consolidated items
- **Majors:** 11 consolidated items
- **Nits:** 6 consolidated items

## Consolidated Action Items (Traceability Matrix)

| ID | Severity | Personas | Issue Summary |
| --- | --- | --- | --- |
| F1 | Blocker | `egm-structural`, `egm-design` | Missing mandatory `Alternatives Considered`, `Risks & Limits`, `Goals & Non-Goals`, and `Proposed Architecture` sections in FeatureRange. |
| F2 | Blocker | `egm-design` | `RB-BCALL-*` `0.25/0.10 Δ` with `credit >= 0.20 * width` fails BSM on `QQQ` under elevated IV (`0.174–0.195`) and `SPY` at `VIX=50`. |
| F3 | Blocker | `egm-design`, `egm-inventive-catalyst`, `egm-implementation-readiness` | Unspecified `adj_close` vs unadjusted `high`/`close` creates ~30% dividend distortion in `High >= EMA10`. |
| F4 | Blocker | `egm-zoom-out`, `egm-design`, `egm-inventive-catalyst`, `egm-comprehension`, `egm-implementation-readiness` | `FUNNEL-A-3ETF-GLD` (`2009-04-01`) misses 2008 GFC (`G8`), falls 42 sessions short of 252d `GVZ` `IVR` warmup (`2009-06-02`), truncates 2008 from `N_eff` `R`, and lacks a matching `G7` baseline. |
| F5 | Blocker | `egm-codebase-details`, `egm-implementation-readiness`, `egm-design` | `optimizer.expected_max_sharpe` rejects float `N_eff`; PSR fallback at `N_eff < 2` creates a cliff at `2.0`; zero-variance trials inflate `N_eff`. |
| F6 | Blocker | `egm-codebase-details`, `egm-design`, `egm-implementation-readiness`, `egm-inventive-catalyst` | `allocation.expiry_close_fee` has no `1.0%` pin-risk check; `TradingCalendar` has no `trading_days_to_expiry`; loser-cut schedule, exit precedence, and profit-take denominator unspecified. |
| F7 | Blocker | `egm-codebase-details`, `egm-zoom-out`, `egm-inventive-catalyst`, `egm-implementation-readiness`, `egm-design` | `allocation.combine` cannot enforce dynamic `4%/8%` stressed heat or short-DTE premium cap; credit-spread `max_loss` & premium-cap semantics undefined; `GLD` missing from `DIVIDEND_YIELD`. |
| F8 | Blocker | `egm-comprehension`, `egm-inventive-catalyst`, `egm-design`, `egm-implementation-readiness` | `FUNNEL-A-*` silently omits Gate 2 `M2–M5` (`HYG/IEF/DGS10/DGS2/UUP/DFII10`); range band, binary vs 5-zone routing, and `GLD` `Z3c` undefined. |
| F9 | Blocker | `egm-comprehension`, `egm-implementation-readiness` | FeatureRange implies historical chains instead of BSM + 20d static spreads; two-delta strike/expiry tie-breaks, `[dte_min, dte_max]` closed bound, and strike-collision rules missing; `always_on_signals` cadence ambiguous. |
| F10 | Blocker | `egm-zoom-out` | Parallel pricer in `pricing.py` risks drifting from `qc_ports/book.py` invariants; must compose directly with `qc_ports` helpers without forking unrelated mechanics. |
| F11 | Major | `egm-zoom-out`, `egm-inventive-catalyst`, `egm-design`, `egm-comprehension` | Reusing existing stdlib indicators (`indicators.core`, `nautilus_backtest.signals.iv_rank_series`, `qc_ports.data/allocation/metrics`); remove unused `realized_vol_20d`; document `IRX` in Table 1. |
| F12 | Major | `egm-design`, `egm-inventive-catalyst`, `egm-implementation-readiness` | `2x` cost stress must also scale `MIN_HALF_SPREAD` (`$0.01 -> $0.02`) and `worst_exit_cost`; interpolate `VIX`/`VIX3M` via `term_atm_iv` for 45–60 DTE `SPY`; add vol-scaled crisis spread sensitivity & Fold 3 calibration overlap disclosure. |
| F13 | Major | `egm-zoom-out`, `egm-design`, `egm-inventive-catalyst`, `egm-comprehension` | Rename "Anchored Walk-Forward OOS Folds" to Chronological OOS Holdout Windows; add active-regime Sharpe diagnostic, `VIX/VIX3M >= 1.15` bear-call attribution, and return-on-risk MC diagnostic; specify G4 AND-semantics and boundary-spanning trade handling. |
| F14 | Major | `egm-design`, `egm-inventive-catalyst` | Document cum-dividend short-call early-assignment gap on `RB-BCALL-*` as mandatory paper/live blocker. |
| F15 | Major | `egm-implementation-readiness`, `egm-codebase-details` | Add explicit repo-relative `Create` / `Modify` / `Read-Only` File Boundary, Phasing & Checkpoints, and CLI/Output schema contract. |
| F16 | Major | `egm-style`, `egm-comprehension` | Calibrate overstated wording ("proved", "destroy", "Proves"), split dense KB citation line, define all acronyms/gates on first use, clarify G7 top-candidate ranking & cumulative prior bearish trials. |
| F17 | Nit | `egm-structural`, `egm-style`, `egm-zoom-out`, `egm-comprehension`, `egm-implementation-readiness` | Standardize heading numbering, metadata placement, nested parentheses, baseline matching per DTE/structure, `$0.65` per-leg commission disclosure, and expanded unit test cases. |
