# Bearish / Downtrend Defined-Risk Options Sleeve Backtest

**Status:** Design resolved via EGM Goldfish review (`Status: resolved`) · **Card:** `vertex-bearish-options-sleeve-backtest` · **Date:** 2026-12-15  
**Owner trigger:** Owner replied "Do the fixes" to the `vertex-green-plays-roundup` report (2026-12-15, private owner Discord message), which requested three fixes: live gate deadlocks, `G5` `N_eff`-aware DSR calibration, and a dedicated bearish/downtrend defined-risk options sleeve on liquid `SPY`/`QQQ` chains (this card covers the bearish options sleeve).  
**Scope:** Historical research backtest only. No live orders, arming, risk-setting edits, or share positions.

![Bearish Options Sleeve Architecture](bearish-options-sleeve-flow.svg)

![Measured Half-Spreads and Walk-Forward Timeline](bearish-options-sleeve-spreads.svg)

---

## 1. Problem Statement, Goals, Non-Goals, and Data Scope

Vertex currently allocates capital in Go-Live only to three bullish options sleeves (`SPY`/`QQQ` call debit, top-1 call debit, and `SPY` put credit) and has zero validated bearish or downtrend sleeves. Earlier bearish studies either showed no edge (`bearish-put-spread`, `-1.1 pp` vs baseline) or remained un-gated event replays (`nautilus-bear-replay-202612`). In the measured options-forms rerun (`~/Documents/reports/web/vertex-options-forms-measured-rerun/work/results-measured-all.json`), a `16.7%` median ETF half-spread eliminated directional option edge on 32 of 41 tested forms.

### Goals

1. Build and backtest a pre-registered family of `K = 7` defined-risk bearish/downtrend vertical option strategies on liquid `SPY` and `QQQ` daily bars through `2026-12-14`, covering the `2008` GFC, `2018 Q4`, `2022` bear market, and `2026 Q4` downtrend regimes.
2. Compare three bearish approaches head-to-head on identical data, costs, and exits: (a) relief-bounce put debit verticals, (b) relief-bounce defined-width bear call credit verticals, and (c) the 5-ETF Core Options Funnel Stage A M6 + Gate 3 volatility-routed put debit proxy (`M6-VOL-*`), plus an isolated 3-ETF defensive `+GLD` comparison arm (`FUNNEL-M6-3ETF-GLD`).
3. Verify every candidate with `nautilus-trader==1.227.0` parity (`<= 1e-6` relative equity error), chronological OOS holdouts, Monte Carlo resampling, `2x` transaction-cost stress (including floor scaling), a `16.7%` thin-spread counterfactual, and both raw and `N_eff`-aware Deflated Sharpe Ratios (`DSR`).
4. Publish a dark mobile report at `/reports/vertex-bearish-options-sleeve/` with charts and pass/fail verdicts against Vertex gates `G3`–`G8`.

### Non-Goals

- No live orders, paper-broker connections, arming changes, or risk-limit edits.
- No share positions (long or short) and no naked short options.
- No multi-year historical OPRA option-chain ingestion (this study uses synthetic Black-Scholes-Merton pricing calibrated to 20-day measured option-chain half-spreads and wing skews).
- No edits to `qc_ports/*` or `services/research/backtesting/optimizer.py` (kept read-only to avoid conflicts with concurrent cards `vertex-dsr-neff-calibration` and `vertex-golive-gate-deadlock-fix`).

### Data Scope and Valuation Model

No multi-year historical option chains exist on disk. Daily ETF bars, volatility indices, and risk-free rates are loaded from `~/.local/share/vertex/golive-data/` (`date,open,high,low,close,adj_close` for ETFs; `date,close` for indices) via `qc_ports.data` (`load_bars`, `load_series`, `align` with `max_fill = 5`). Option prices and deltas are valued synthetically with European Black-Scholes-Merton (`qc_ports.options`: `bs_price`, `bs_delta`, `atm_iv`, `smile_iv`, `term_atm_iv`) using 20-day measured median half-spreads and asymmetric wing skew slopes (`IV(K) = ATM * max(0.5, 1 + slope * clamp(ln(K/S) / (ATM * sqrt(T)), -3, 3))`, calibrated `2026-11-11` to `2026-12-09` from Yahoo snapshots). For `SPY` 45–60 DTE options, ATM IV interpolates `VIX` (30d) and `VIX3M` (93d) linearly in total variance via `options.term_atm_iv`; `QQQ` uses `VXN` and `GLD` uses `GVZ`.

| Symbol / Series | Coverage (`golive-data`) | IV Index | 20d Measured Half-Spread | Put / Call Wing Slope | Dividend Yield (`q`) | Role in Study |
| --- | --- | --- | --- | --- | --- | --- |
| `SPY` | `1993-01-29` .. `2026-12-14` | `VIX`, `VIX3M` | `0.45%` | `-0.293` / `-0.236` | `1.5%` | Primary liquid bearish sleeve |
| `QQQ` | `1999-03-10` .. `2026-12-14` | `VXN` | `0.48%` | `-0.235` / `-0.178` | `0.7%` | Primary liquid bearish sleeve |
| `GLD` | `2004-11-18` .. `2026-12-14` | `GVZ` (`2008-06-03`+) | `1.86%` | `-0.103` / `-0.001` | `0.0%` (`DIVIDEND_YIELD.get`) | Isolated `+GLD` defensive comparison arm |
| `IRX` | `1990-01-02` .. `2026-12-14` | — | — | — | — | Risk-free rate (`IRX / 100`) for BSM |
| `TLT` | Absent from `golive-data` (other local caches end `2026-11-24`, no `VXTLT`) | Missing | `2.48%` (3d only) | `-0.021` / `+0.062` | — | Excluded (data & spread audit) |
| `SMH` | Absent from `golive-data` (only 374 bars `2025-06-02`..`2026-11-24`) | Missing | Unmeasured (`0` snapshots) | Unmeasured | — | Excluded (data & spread audit) |

- **Primary `SPY`/`QQQ` window (`K = 7` candidates):** `2007-01-03` .. `2026-12-14` (20 years, after `VIX3M` starts `2006-07-17` and 200-session SMA warmup).
- **Isolated 3-ETF `+GLD` comparison window:** `2009-06-02` .. `2026-12-14` (starts on the 252nd NYSE trading day of `GVZ` so `GLD` 252-day `IVR` has full causal warmup).

---

## 2. Standing Owner Rules

1. **No shares ever (2026-12-10, private owner Discord message):** Every trade is a defined-risk two-leg vertical (`putDebitVertical`, `callCreditVertical`, or `callDebitVertical` for defensive `GLD`). Zero share positions, zero naked short options.
2. **Hard 2% max-loss gate (2026-11-02):** Every trade sizes contracts via `qc_ports.book.contracts_for(equity, cash, max_loss_pct=2.0, max_loss=effective_max_loss, unit_cost=entry_price + entry_fee)` (percent units, floored to whole contracts, never rounded up).
   - For debit verticals: `entry_value = (long_mid - short_mid) * 100`.
   - For credit verticals (`callCreditVertical`): `entry_value = (width - (short_mid - long_mid)) * 100` (collateralized instrument value matching `qc_ports/book.py`).
   - In both cases: `max_loss = round(entry_value + entry_fee + worst_exit_cost, 2)` where `worst_exit_cost = round(2 * leg_cost(symbol, width), 2)`.
3. **Short-DTE premium cap (2026-10-22):** Shorter-dated options (`DTE < 365`) stay `<= 2.0%` of NLV per underlying. For debit verticals, `entry_value < max_loss <= 2.0%` NLV holds automatically; for credit verticals, sizing passes `effective_max_loss = max(max_loss, round(credit_dollars + entry_fee + worst_exit_cost, 2))` so neither collateral max loss nor net credit ever breaches `2.0%` NLV while preserving exact `run_ledger` / `run_nautilus` parity.
4. **Options exit rule (2026-11-03):**
   - **Loser cut (`ownerLoserCut`):** Evaluated at the close of the first bar where `trading_days_to_expiry(calendar, bar_date, expiry) <= 3` (exact count of NYSE trading days in `(bar_date, expiry]` via `TradingCalendar.is_trading_day`). If unrealized net P&L after closing costs is negative (`value - entry_price - entry_fee - exit_fee < 0`), close at that bar's close.
   - **Expiry-day pin-risk close:** On `bar_date == expiry`, if any leg is ITM (`intrinsic > 0`) OR within `1.0%` of strike (`abs(spot - K) / K <= 0.01`), close the package paying scaled `leg_cost` (capped at `worst_exit_cost`) with `exit_reason = "expiry"`. Both-OTM verticals outside `1.0%` of both strikes expire worthless at `$0` exit cost.
   - **Same-bar exit precedence:** `expiry` > `stale-iv` > `ownerLoserCut` > `profitTake` > `end`.
   - **Slot release:** A symbol slot frees immediately on `exit_date` so the next signal bar may enter on `exit_date + 1`.
5. **Options selling exclusions (2026-12-12, private owner Discord message):** Bear call credit verticals run only on `SPY` and `QQQ` (broad unlevered index ETFs; non-3x; zero single-stock earnings weeks).
6. **Strict causality and price basis:**
   - All rolling indicators (`EMA10`, `EMA20`, `SMA50`, `SMA200`) are computed on total-return `adj_close` using bars `<= t` (reusing `services/research/indicators/core.py` `sma`/`ema` and `nautilus_backtest.signals.iv_rank_series`, which returns `None` if `< 252` valid points or `max == min`).
   - Relief-bounce high touch uses `adj_high = high * (adj_close / close)` (guarding `close > 0`) so 20 years of `SPY` dividends cannot corrupt `adj_high >= EMA10`.
   - Option strikes, BSM valuation, and intrinsic payoff use unadjusted `close`.
   - Entry signal at bar `t` close executes at bar `t + 1` close; exits (`expiry`, `stale-iv`, `ownerLoserCut`, `profitTake`, `end`) execute at the bar close where the exit condition is observed (`book.py` convention).

---

## 3. Proposed Architecture and Pre-Registered Candidate Matrix

### Proposed Architecture

`study.py` loads `golive-data` via `qc_ports.data` -> `signals.py` produces causal daily signal flags in adjusted price space -> `pricing.py` selects standard monthly expiries (`dte_min <= dte <= dte_max`, nearest `dte_target`, tie -> shorter DTE) and two-delta grid strikes (nearest `|delta|`, tie -> nearer spot then lower strike; skip if `width <= 0`), prices daily marks with `qc_ports.options` + `CostModel`, applies the owner exit rule and profit-take targets, and filters concurrent positions through a deterministic portfolio heat gate (1 open trade per symbol; `<= 4.0%` equity-beta cap on `{SPY, QQQ}`; for 3-ETF `+GLD`, `<= 6.0%` normal / `<= 4.0%` when `VIX/VIX3M >= 1.0`, deterministic same-day priority `SPY`, `QQQ`, `GLD`) -> `qc_ports.ledger.run_ledger` and `qc_ports.nautilus_runner.run_nautilus` execute sized books on `$100,000` normalized capital -> `validation.py` computes sub-period holdouts, regime attribution, Monte Carlo, `2x` & crisis cost stress, `16.7%` thin-spread counterfactual, `N_eff` + raw DSR, and `G3`–`G8` verdicts.

### KB Consultation Summary

Full record in `research/backtests/bearish-options-sleeve/review/kb-decision-record.md`:

- Order of decisions: view -> max dollar loss -> defined-risk structure (`DefineYourRisk Instagram`, `De4151GNHfD.md`).
- Debit verticals reduce vega/IV-crush risk relative to single-leg puts when `VIX/VIX3M >= 1.0`; never sell naked vol (`breadth-gamma-iv`, `inverted-iv.md`).
- Defined-risk bear call credit spreads express capped-upside views with positive theta and negative vega (`bridgingcycles-instagram:options_structure:4`).
- Hold separate downtrend strategies instead of forcing bull sleeves (`matteo-conti:regime:2`); play downside below moving averages (`imre-gams:regime:6`).
- Model per-leg spreads realistically and account for correlated trials via `N_eff` (`Kwaant`, `DfDRSlupUui.md`, `overfitting-and-luck-statistics.md`).

### Primary `SPY`/`QQQ` Candidate Matrix (`K = 7`, `2007-01-03` .. `2026-12-14`)

Baseline 1x transaction cost: `$0.65` commission per contract per leg per side plus `max($0.01, HALF_SPREAD_PCT[symbol] * mid) * 100`. Profit-take thresholds (`TP50`, `TP65`) close net of closing costs when `value - entry_price - entry_fee - exit_fee >= pct * (width * 100 - entry_price)`.

| ID | Family | Entry Signal (Causal Close `t`, Adjusted Space) | Structure, DTE Window & Strikes | Exit Rule | Matching `G7` Baseline |
| --- | --- | --- | --- | --- | --- |
| `RB-PUT-HOLD` | Relief-Bounce | `adj_close < SMA200` AND `EMA20 < SMA50` AND (`adj_high >= EMA10` OR `adj_close >= 0.99 * EMA20`) AND `adj_close < prev_adj_close` AND `VIX/VIX3M < 1.15` | `putDebitVertical`, 45 DTE `[30, 60]`, `0.50 / 0.25 Δ`, debit `<= 0.55 * width` | Owner exit rule | `BASE-PUT-45` |
| `RB-PUT-TP65` | Relief-Bounce | Same as `RB-PUT-HOLD` | Same as `RB-PUT-HOLD` | Owner exit + `65%` max-profit take | `BASE-PUT-45` |
| `RB-PUT-TP50` | Relief-Bounce | Same as `RB-PUT-HOLD` | Same as `RB-PUT-HOLD` | Owner exit + `50%` max-profit take | `BASE-PUT-45` |
| `RB-BCALL-HOLD` | Relief-Bounce | Same downtrend + relief bounce rejection as `RB-PUT-HOLD`, without `VIX/VIX3M` ceiling (fails closed if `VIX`/`VIX3M` missing) | `callCreditVertical`, 45 DTE `[30, 60]`, `0.30 / 0.15 Δ`, credit `>= 0.15 * width` AND net credit after round-trip fees `> 0` | Owner exit rule | `BASE-BCALL-45` |
| `RB-BCALL-TP50` | Relief-Bounce | Same as `RB-BCALL-HOLD` | Same as `RB-BCALL-HOLD` | Owner exit + `50%` max-credit take | `BASE-BCALL-45` |
| `M6-VOL-PUT-HOLD` | Funnel Stage A Proxy (`M6` + Gate 3) | `adj_close < SMA50 < SMA200` AND `NOT (abs(adj_close - SMA50)/SMA50 <= 0.025 AND abs(SMA50 - SMA200)/SMA200 <= 0.025)` | `putDebitVertical`, 60 DTE `[45, 90]`, binary vol routing (`SPY->VIX`, `QQQ->VXN` 252d `IVR`): `standard` (`0.55 / 0.30 Δ`, debit `<= 0.55 * width`) if `VIX/VIX3M < 1.0` & `IVR <= 50`; else `tight` (`0.55 / 0.35 Δ`, debit `<= 0.50 * width`) | Owner exit rule | `BASE-PUT-60` |
| `M6-VOL-PUT-TP50` | Funnel Stage A Proxy (`M6` + Gate 3) | Same as `M6-VOL-PUT-HOLD` | Same as `M6-VOL-PUT-HOLD` | Owner exit + `50%` max-profit take | `BASE-PUT-60` |

*Note on Funnel Stage A Proxy:* Gate 2 macro series `M2–M5` (`HYG`, `IEF`, `UUP`, `DGS10`, `DGS2`, `DFII10`) are absent from `golive-data`, so `M6-VOL-*` tests the Stage A `M6` downtrend filter and Gate 3 volatility-routed contract selector directly on liquid `SPY`/`QQQ`.

### Isolated 3-ETF Defensive Comparison Arm (`2009-06-02` .. `2026-12-14`)

- **`FUNNEL-M6-3ETF-GLD`**: Combines `M6-VOL-PUT-HOLD` on `SPY`/`QQQ` with defensive bullish `GLD` `callDebitVertical` (`60 DTE [45, 90]`, `GLD` `adj_close > SMA50 > SMA200` outside `2.5%` range band, `SPY adj_close < SPY_SMA200`, Gate 3 binary vol routing using `VIX/VIX3M` + `GVZ` 252d `IVR`, `1.86%` half-spread, `q = 0.0`), dynamic portfolio heat cap `<= 6.0%` normal / `<= 4.0%` when `VIX/VIX3M >= 1.0` (priority `SPY`, `QQQ`, `GLD`). Benchmarked against `BASE-3ETF-60` (`2009-06-02`..`2026-12-14`).

### Always-On Baselines (Roll Immediately When Symbol Slot Is Flat)

- **`BASE-PUT-45`**: Always-on `SPY`/`QQQ` `putDebitVertical`, 45 DTE `[30, 60]`, `0.50 / 0.25 Δ`, owner exit.
- **`BASE-BCALL-45`**: Always-on `SPY`/`QQQ` `callCreditVertical`, 45 DTE `[30, 60]`, `0.30 / 0.15 Δ`, owner exit.
- **`BASE-PUT-60`**: Always-on `SPY`/`QQQ` `putDebitVertical`, 60 DTE `[45, 90]`, `0.55 / 0.30 Δ`, owner exit.
- **`BASE-3ETF-60`**: Always-on `SPY`/`QQQ` `putDebitVertical` + `GLD` `callDebitVertical`, 60 DTE `[45, 90]`, `0.55 / 0.30 Δ`, `2009-06-02`..`2026-12-14`.

---

## 4. Validation, Cost Stress, `N_eff`-Aware DSR, and Gate Criteria

1. **NautilusTrader Parity:** Every candidate executes on both `qc_ports.ledger.run_ledger` and `qc_ports.nautilus_runner.run_nautilus` (`nautilus-trader==1.227.0`), asserting max relative daily equity difference `<= 1e-6` and identical trade count/entries/exits.
2. **Chronological OOS Holdout Windows & Regime Breakdown:**
   - Because all 7+1 candidates use fixed pre-registered rules (no per-fold parameter refitting), we evaluate three non-overlapping chronological holdout windows (`allocation.window_metrics`, continuous equity with `base = equity[first - 1]` so boundary-spanning trades are never artificially truncated):
     - **Window 1:** `2017-01-03` .. `2019-12-31` (covers **2018 Q4** bear regime)
     - **Window 2:** `2020-01-02` .. `2023-12-29` (covers **2020 shock** & **2022 bear market**)
     - **Window 3:** `2024-01-02` .. `2026-12-14` (covers **2026 Q4**; note Nov–Dec 2026 spread calibration overlap)
   - Plus **Autopilot 60/40 OOS Sharpe** (`allocation.out_of_sample_sharpe`, last 40% of run days) and explicit crisis attribution: **2008 GFC** (`2008-01-02`..`2009-03-09`), **2018 Q4** (`2018-10-01`..`2018-12-31`), **2020 Shock** (`2020-02-19`..`2020-03-23`), **2022 Bear** (`2022-01-03`..`2022-10-14`), and **2026 Q4** (`2026-10-01`..`2026-12-14`), counting trades overlapping each window (`entryDate <= end and exitDate >= start`).
3. **Monte Carlo Resampling:**
   - Primary (`G6`): `allocation.monte_carlo([t["pnl"] for t in result.trades], capital=100_000.0, paths=1000, seed=20261215)` (additive trade-P&L bootstrap with replacement; `drawdownP5` is the 5th-percentile worst path drawdown).
   - Diagnostic: Multiplicative return-on-risk bootstrap (date-clustered by `entryDate` so simultaneous `SPY`/`QQQ` entries resample together).
4. **Transaction-Cost Stress & Thin-Spread Counterfactual:**
   - **`2x` Cost Stress (`G8`):** `CostModel(cost_scale=2.0)` scales `HALF_SPREAD_PCT`, `MIN_HALF_SPREAD` (`$0.01 -> $0.02`), `COMMISSION` (`$0.65 -> $1.30`), and `worst_exit_cost` together so cheap wings receive true `2x` stress.
   - **Vol-Scaled Crisis Spread Diagnostic:** `cost_scale = max(1.0, VIX / 20.0)` on each leg at entry/exit to test crisis bid-ask widening.
   - **`16.7%` Thin-Spread Counterfactual:** Re-price the top `G3`-eligible candidate (ranked by highest full-sample Sharpe; tie -> highest OOS Sharpe) with `override_half_spread=0.167` (`cost_scale=1.0`, mutually exclusive with `cost_scale != 1.0`).
5. **`N_eff`-Aware Deflated Sharpe Ratio (`G5`):**
   - Primary matrix: `K = 7` `SPY`/`QQQ` candidates aligned over full `2007-01-03..2026-12-14` (keeping 2008 GFC intact). Secondary matrix: `K = 8` (including `FUNNEL-M6-3ETF-GLD`) aligned over `2009-06-02..2026-12-14`.
   - Zero-variance candidates (0 trades or flat equity) are excluded from `R` before computing `N_eff = M^2 / sum_{i,j} R_{ij}^2` (strictly in `[1.0, M]`).
   - Continuous expected max Sharpe (eliminating any cliff at `N_eff = 2`):
     `E[max SR] = max(0.0, sqrt(Var[SR]) * ((1 - gamma) * Phi^-1(1 - 1 / N_eff) + gamma * Phi^-1(1 - 1 / (N_eff * e))))` for `N_eff > 1.0`, else `0.0`.
   - `Var[SR]` is sample variance (`ddof = 1`) of daily per-observation Sharpes across active trials on the exact same date window; skewness and raw (non-excess) kurtosis follow `qc_ports.metrics._moments`; if `radicand <= 0` or `std == 0`, DSR returns `None` (fails closed).
   - Report `DSR(N_eff)`, `DSR(N_raw = 7)` (via `backtesting.optimizer.deflated_sharpe_ratio`), and cumulative disclosure `DSR(N_raw + 2)` accounting for 2 prior bearish studies (`bearish-put-spread`, `nautilus-bear-replay-202612`).
6. **Vertex Validation Gates (`G3`–`G8` — `G1`/`G2` are upstream liquidity/data gates):**
   - `G3`: `trades >= 30`
   - `G4`: full Sharpe `>= 0.50` AND Autopilot 60/40 OOS Sharpe `>= 0.50` AND stitched 2017–2026 holdout OOS Sharpe `>= 0.50`
   - `G5`: `DSR(N_eff) >= 0.95`
   - `G6`: Monte Carlo `P(profit) >= 0.80` AND `drawdownP5 >= -35%`
   - `G7`: Max drawdown `>= -25%` AND full Sharpe `>` matching always-on baseline
   - `G8`: `2x` cost stress Sharpe `> 0.0` AND positive return in `>= 2` of `3` major bear regimes (`{2008 GFC, 2018 Q4, 2022 Bear}` for primary `K = 7`; `{2018 Q4, 2020 Shock, 2022 Bear}` for `FUNNEL-M6-3ETF-GLD` with `2008 GFC: N/A`)
   - **Non-gating diagnostics:** Active-regime Sharpe (days with open positions), `VIX/VIX3M >= 1.15` attribution for `RB-BCALL-*`, vol-scaled spread stress, and date-clustered RoR Monte Carlo.
   - **Pathway to proving:** Any candidate passing `G3`–`G8` advances to real historical OPRA chain replay and IBKR paper-forward rehearsal (with cum-dividend early-assignment guard for short calls); zero live orders without explicit owner arming. If 0 of 7+1 pass, report the failure verdict and exact failure drivers without post-hoc threshold tuning.

---

## 5. Alternatives Considered

| Alternative Rejected | Concrete Trade-Off & Rejection Rationale |
| --- | --- |
| **Include `TLT` and `SMH` in full 5-ETF backtest** | `SMH` has 0 option-chain snapshots and only 374 bars (`2025-06`..`2026-11`); `TLT` has 3 spread snapshots (`2.48%`) and no `VXTLT`. Including them requires unmeasured synthetic assumptions and truncates 2008/2018/2022 history. |
| **Use `qc_ports/book.py` `widthSigma` instead of two-delta targeting** | `5etf-core-options-funnel.md` and `RB-BCALL` specify explicit `(longDelta, shortDelta)` pairs (`0.55/0.30`, `0.55/0.35`, `0.30/0.15`). Keeping `book.py` read-only avoids merge collisions with sibling cards while `pricing.py` reuses `book.py`'s `PricedTrade`, `instrument_value`, `choose_expiry`, and `contracts_for`. |
| **Single-leg long puts or naked short calls** | Violates standing rules (naked short calls banned) and KB guidance (`breadth-gamma-iv`: single legs suffer severe vega/IV-crush when `VIX/VIX3M >= 1.0`). Two-leg defined-risk verticals bound loss and cut net vega. |
| **Modify `backtesting/optimizer.py` for float `N_eff`** | Sibling card `vertex-dsr-neff-calibration` is actively refactoring G5 DSR in shared code. Keeping `neff_deflated_sharpe` scoped to `bearish_options_sleeve/validation.py` prevents branch conflicts while remaining mathematically identical to Bailey & López de Prado (2014). |
| **Drop `FUNNEL-M6-3ETF-GLD` completely** | Task asks to evaluate the 5-ETF Funnel vs relief-bounce rules. Isolating `+GLD` in its own `2009-06-02..2026-12-14` table answers that question cleanly without corrupting the `K = 7` `2007–2026` `N_eff` matrix or `G8`. |

---

## 6. Risks and Limits

1. **Synthetic BSM vs Live Chain Drift:** Prices come from daily ETF closes + `VIX`/`VIX3M`/`VXN`/`GVZ` + static 20-day skew/spreads, not historical OPRA chains. Mitigated by `SPY` `VIX`/`VIX3M` term interpolation, `2x` floor-scaled cost stress, vol-scaled crisis spread sensitivity, and requiring real-chain replay before live eligibility.
2. **Nov–Dec 2026 Calibration Overlap with Holdout Window 3:** Measured half-spreads and wing slopes come from `2026-11-11..2026-12-09`, overlapping Window 3 (`2024–2026`). Disclosed explicitly in the report; Window 1 (`2017–2019`) and Window 2 (`2020–2023`) remain strictly outside calibration dates.
3. **Short-Call Ex-Dividend Early Assignment (`RB-BCALL-*`):** European BSM ignores American early exercise of ITM short calls on quarterly `SPY`/`QQQ` cum-dividend dates. Mandatory blocker before paper/live rehearsal: implement discrete ex-dividend cum-day close guard (`5etf-core-options-funnel.md` Exit Rule #2).
4. **Crisis Liquidity & Bear Squeeze Risk (`VIX/VIX3M >= 1.15`):** Bid-ask spreads widen 2x–5x during crashes and short-covering squeezes hit bear call spreads hard. Mitigated by vol-scaled spread diagnostics and explicit `VIX/VIX3M >= 1.15` attribution on `RB-BCALL-*`.
5. **Security & Operational Boundary:** Research code only; zero credentials, zero network calls, zero broker clients, and zero JSON data files committed inside the repository (outputs write to `~/Documents/reports/web/vertex-bearish-options-sleeve/work/`).

---

## Detailed Implementation Plan

### Target Scope and File Boundary

| Action | Repo-Relative Path | Purpose |
| --- | --- | --- |
| **Create** | `services/research/strategies/bearish_options_sleeve/__init__.py` | Public exports |
| **Create** | `services/research/strategies/bearish_options_sleeve/signals.py` | Causal adjusted-price indicators & signal generators (`RB-*`, `M6-VOL-*`, `GLD` defensive, `always_on`) |
| **Create** | `services/research/strategies/bearish_options_sleeve/pricing.py` | Two-delta vertical pricer, `CostModel`, NYSE 3-TD loser cut, `1%` pin-risk expiry close, net-of-cost TP, dynamic portfolio heat filter |
| **Create** | `services/research/strategies/bearish_options_sleeve/validation.py` | `N_eff` eigenvalue DSR, chronological holdouts, crisis regimes, MC + date-clustered RoR MC, `G3`–`G8` gates, Nautilus parity checker |
| **Create** | `services/research/strategies/bearish_options_sleeve/study.py` | End-to-end orchestration of `K = 7` primary + 1 isolated `+GLD` arm + 4 baselines + stress/counterfactual runs |
| **Create** | `research/backtests/bearish-options-sleeve/run.py` | CLI runner + pure-Python SVG chart generator writing JSON, markdown, and SVGs outside the repo |
| **Create** | `research/backtests/bearish-options-sleeve/README.md` | Reproduction commands |
| **Create** | `services/research/tests/test_bearish_options_sleeve.py` | Stdlib unit tests covering causality, pricing, caps, exits, `N_eff` DSR, stress, and holdouts |
| **Create** | `services/research/tests/test_bearish_options_sleeve_nautilus.py` | `nautilus-trader==1.227.0` parity tests (`needs_nautilus` guard) |
| **Modify** | `services/research/tests/ci-suites.txt` | Register `services/research/tests/test_bearish_options_sleeve.py` and `services/research/tests/test_bearish_options_sleeve_nautilus.py` |
| **Modify** | `services/research/tests/ci-suites-nautilus.txt` | Register `services/research/tests/test_bearish_options_sleeve_nautilus.py` |
| **Read-Only** | `services/research/strategies/qc_ports/*`, `services/research/backtesting/optimizer.py`, `services/research/indicators/core.py`, `services/research/nautilus_backtest/signals.py` | Reused directly without edits |

### CLI and Output Contract

- Command: `python research/backtests/bearish-options-sleeve/run.py --data ~/.local/share/vertex/golive-data --capital 100000 --out ~/Documents/reports/web/vertex-bearish-options-sleeve/work/results.json [--no-nautilus]` (`--nautilus` enabled by default when `nautilus-trader` is installed).
- Writes outside the repository:
  - `<out>` (`results.json`): keys `meta`, `dataCoverage`, `neffPrimary`, `neffAligned8`, `baselines`, `candidates`, `isolated3Etf`, `costStress2x`, `volScaledStress`, `thinSpread167`, `nautilusParity`.
  - `<out_dir>/report.md` and dark SVG charts (`equity-curves.svg`, `regime-heatmap.svg`, `spread-and-gates.svg`), published to `~/Documents/reports/web/vertex-bearish-options-sleeve/` via `report-page`.

### Phasing and Checkpoints

1. **Phase 1 — Package & Stdlib Unit Tests:** Implement `signals.py`, `pricing.py`, `validation.py`, `study.py`, and `test_bearish_options_sleeve.py` (testing causality, `adj_high` dividend invariance, credit-spread max loss & premium cap, NYSE 3-TD holiday loser cut, `1%` pin-risk expiry close, net-of-cost TP50/TP65, `2x` floor-scaled stress, M6 range-band exclusion, `N_eff` edge cases including `N_eff < 2` and zero-variance exclusion, and dynamic heat cap priority). Checkpoint: `pytest services/research/tests/test_bearish_options_sleeve.py` green.
2. **Phase 2 — Nautilus Parity & CLI Runner:** Implement `test_bearish_options_sleeve_nautilus.py` and `research/backtests/bearish-options-sleeve/run.py`; update `ci-suites.txt` and `ci-suites-nautilus.txt`. Checkpoint: `VERTEX_REQUIRE_NAUTILUS=1 ~/.local/share/vertex/nautilus-venv/bin/pytest services/research/tests/test_bearish_options_sleeve.py services/research/tests/test_bearish_options_sleeve_nautilus.py` green.
3. **Phase 3 — Full Backtest Run, Dark Report & Repository Gates:** Run `run.py` on `~/.local/share/vertex/golive-data`, publish `/reports/vertex-bearish-options-sleeve/` via `report-page`, verify HTTP 200 and dark desktop + 375 px mobile screenshots via headless Chrome, then complete standard repository pre-push, PR, fresh-context review, CI, and merge workflow (`AGENTS.md`).
