# Goldfish Annotated Review Report

**Status:** resolved (Auto accept applied per standing owner rule 2026-11-13)  
**Target:** `docs/specs/research/bearish-options-sleeve.md` (`full file`)

## Resolution Summary

- **PROPOSE FIX (applied):** 15 items (F1–F9, F11–F16, plus F17 Nits folded cleanly)
- **CONTEST (documented with codebase evidence):** 1 item (F10 partial — keep `qc_ports/*` and `backtesting/optimizer.py` read-only in this PR while composing directly with their functions, because sibling cards `vertex-dsr-neff-calibration` and `vertex-golive-gate-deadlock-fix` are concurrently active in this repository and `fm board --stack vertex` confirms parallel work; creating no edit conflict avoids races while still reusing `indicators.core`, `nautilus_backtest.signals.iv_rank_series`, `qc_ports.options`, `qc_ports.book`, `qc_ports.calendar`, `qc_ports.data`, `qc_ports.ledger`, `qc_ports.nautilus_runner`, `qc_ports.allocation`, and `qc_ports.metrics` directly)
- **ESCALATE:** 0 items
- **DECLINE:** 0 items (all Nits addressed)

## Itemized Dispositions

### [F1] [`egm-structural`, `egm-design`] - Severity: Blocker

- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Added dedicated `Goals & Non-Goals`, `Proposed Architecture`, `Alternatives Considered` (5 rejected alternatives with trade-offs), and `Risks & Limits` sections to FeatureRange.

### [F2] [`egm-design`] - Severity: Blocker

- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Updated `RB-BCALL-*` and `BASE-BCALL-45` from `0.25 / 0.10 Δ` (`credit >= 0.20 * width`) to `0.30 / 0.15 Δ` with `credit >= 0.15 * width` AND net positive credit after round-trip entry + worst-case exit fees, preventing silent high-IV filtering on `QQQ` and crisis `SPY`.

### [F3] [`egm-design`, `egm-inventive-catalyst`, `egm-implementation-readiness`] - Severity: Blocker

- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Locked canonical price basis: all signal indicators (`EMA10`, `EMA20`, `SMA50`, `SMA200`) use `adj_close` and `adj_high = high * (adj_close / close)` (guarding `close > 0`), while unadjusted `close` is passed strictly to BSM strike/option pricing.

### [F4] [`egm-zoom-out`, `egm-design`, `egm-inventive-catalyst`, `egm-comprehension`, `egm-implementation-readiness`] - Severity: Blocker

- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Segmented the primary matrix cleanly into **`K = 7` `SPY`/`QQQ` candidates** over full `2007-01-03..2026-12-14` (preserving 2008 GFC in `N_eff` `R`, `Var[SR]`, and `G8`) with exact DTE/structure-matched baselines (`BASE-PUT-45`, `BASE-BCALL-45`, `BASE-PUT-60`), plus an isolated **`FUNNEL-M6-3ETF-GLD`** comparison arm starting `2009-06-02` (after full 252-day `GVZ` `IVR` warmup) with its own `BASE-3ETF-60` baseline, `G8` over `{2018 Q4, 2020 Shock, 2022 Bear}` (`2008 GFC: N/A`), and a secondary `K = 8` aligned `2009-06-02..2026-12-14` `N_eff` DSR row.

### [F5] [`egm-codebase-details`, `egm-implementation-readiness`, `egm-design`] - Severity: Blocker

- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Implemented continuous `expected_max_sharpe` (`max(0.0, sqrt(var) * ((1 - gamma)*Phi^-1(1 - 1/n_eff) + gamma*Phi^-1(1 - 1/(n_eff*e))))` for `n_eff > 1.0`, `0.0` for `n_eff <= 1.0`) inside `validation.py` (no cliff at `2.0`, no float rejection in `optimizer.py`), excluding zero-variance trials from `R`, pinning daily per-observation `Var[SR]` (`ddof=1`) and raw kurtosis, and disclosing cumulative prior bearish trials (`N_prior = 2`).

### [F6] [`egm-codebase-details`, `egm-design`, `egm-implementation-readiness`, `egm-inventive-catalyst`] - Severity: Blocker

- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Specified custom `trading_days_to_expiry(calendar, day, expiry)` (`count(d in (day, expiry] where cal.is_trading_day(d))`), first-bar check when `td <= 3` (`ownerLoserCut`), custom `pin_risk_expiry_close_fee` (`intrinsic > 0` OR `abs(spot - K) / K <= 0.01`, `exit_reason = "expiry"`), net-of-cost profit-take formula against gross max profit (`width * 100 - entry_price` for both debits and collateralized credits), exact same-bar exit precedence (`expiry > stale-iv > ownerLoserCut > profitTake > end`), and immediate slot release on `exit_date`.

### [F7] [`egm-codebase-details`, `egm-zoom-out`, `egm-inventive-catalyst`, `egm-implementation-readiness`, `egm-design`] - Severity: Blocker

- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Clarified credit-spread collateral accounting (`entry_value = (width - (short_mid - long_mid)) * 100`, `max_loss = entry_value + entry_fee + worst_exit_cost`), confirmed short-DTE premium cap enforcement (`<= 2.0%` NLV for both debits and credit spreads via effective risk basis `max(max_loss, premium * 100)`), specified `DIVIDEND_YIELD.get(symbol, 0.0)` for `GLD`, and specified an explicit dynamic portfolio heat filter (`<= 6.0%` normal / `<= 4.0%` when `VIX/VIX3M >= 1.0`, deterministic priority `SPY > QQQ > GLD`, 1 open trade per symbol) rather than claiming `allocation.combine` performs dynamic heat switching.

### [F8] [`egm-comprehension`, `egm-inventive-catalyst`, `egm-design`, `egm-implementation-readiness`] - Severity: Blocker

- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Re-labeled Funnel arms transparently as **`M6-VOL-PUT-HOLD`**, **`M6-VOL-PUT-TP50`**, and **`FUNNEL-M6-3ETF-GLD`** (5-ETF Funnel Stage A M6 + Gate 3 Vol-Routed Proxy; `M2–M5` omitted because `HYG/IEF/UUP/DGS10/DGS2/DFII10` are absent from `golive-data`), simplified routing to binary `standard` vs `tight`, wrote exact M6 range-band negation formula (`NOT (|adj_close - SMA50|/SMA50 <= 0.025 AND |SMA50 - SMA200|/SMA200 <= 0.025)`), and defined per-symbol IV index mapping (`SPY -> VIX`, `QQQ -> VXN`, `GLD -> GVZ`) and `IVR` fail-closed handling (`< 252` valid points or `max == min` -> `None`).

### [F9] [`egm-comprehension`, `egm-implementation-readiness`] - Severity: Blocker

- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** Clarified synthetic BSM + 20-day measured spread/skew valuation upfront in Section 1; locked expiry selection (`dte_min <= dte <= dte_max`, nearest `dte_target`, tie -> shorter DTE), two-delta strike selection (nearest grid strike to target `|delta|`, tie -> nearer spot then lower strike; skip if `width <= 0`), and `always_on_signals` roll cadence (signal `True` on every bar; enters immediately when symbol slot is flat, matching `qc_ports` baselines).

### [F10] [`egm-zoom-out`] - Severity: Blocker (Partial Contest)

- **AI Suggestion:** `CONTEST` (partial) + `PROPOSE FIX` (composition)
- **Justification:** `qc_ports/*` and `backtesting/optimizer.py` are kept read-only in this PR to preserve strict file boundaries while sibling cards (`vertex-dsr-neff-calibration`, `vertex-golive-gate-deadlock-fix`) run concurrently on the same repository (`fm board --stack vertex`). Rather than duplicating logic, `pricing.py` composes directly with `qc_ports.options`, `qc_ports.book` (`instrument_value`, `choose_expiry`, `contracts_for`, `day_left`, `PricedTrade`), `qc_ports.calendar.TradingCalendar`, `qc_ports.ledger.run_ledger`, and `qc_ports.nautilus_runner.run_nautilus`, adding only the missing two-delta + `dte_max` + `CostModel` scaling + NYSE trading-day loser cut + `1%` pin-risk close helpers.

### [F11–F17] [`egm-zoom-out`, `egm-design`, `egm-inventive-catalyst`, `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`, `egm-structural`, `egm-comprehension`] - Severity: Major / Nit

- **AI Suggestion:** `PROPOSE FIX`
- **Resolution:** All addressed in `docs/specs/research/bearish-options-sleeve.md`: reused `indicators.core` (`sma`, `ema`), `nautilus_backtest.signals.iv_rank_series`, `qc_ports.data`, `qc_ports.allocation`, and `qc_ports.metrics`; removed unused `realized_vol_20d`; added `IRX` to Table 1; scaled `MIN_HALF_SPREAD` (`$0.01 -> $0.02`) and `worst_exit_cost` under `2x` stress; interpolated `SPY` 45–60 DTE ATM IV via `options.term_atm_iv` (`VIX`/`VIX3M`); added vol-scaled crisis spread sensitivity (`max(1.0, VIX/20)`), active-regime Sharpe diagnostic, `VIX/VIX3M >= 1.15` bear-call attribution, and return-on-risk MC diagnostic; renamed holdout windows cleanly; documented cum-dividend short-call assignment blocker and Fold 3 calibration overlap; added explicit `Create`/`Modify`/`Read-Only` File Boundary, Phasing & Checkpoints, CLI/JSON output schema, and calibrated wording throughout.
