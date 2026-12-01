# 5-ETF Core Universe and 4-Step Defined-Risk Options Selection Funnel

- **Status:** Research specification only. No live orders, no paper orders, no arming, no broker changes, and no risk-setting changes. A specification or backtest result never authorizes a trade.
- **Card:** `vertex-5etf-core-funnel-spec`
- **Date:** 2026-12-01
- **Knowledge-base decision record:** [kb-decision-record.md](../../vertex-rebuild/designs/5etf-core-options-funnel/kb-decision-record.md)
- **EGM review record:** [consolidated_review_report.md](../../vertex-rebuild/designs/5etf-core-options-funnel/consolidated_review_report.md)

![Figure 1: Before vs after and the 4-step defined-risk options funnel for SPY, QQQ, TLT, GLD, and SMH](5etf-core-options-funnel-flow.svg)

Figure 1. Before-and-after architecture, locked 5-ETF universe, 4-step fail-closed funnel (with Gate 1a feed pre-screen and Gate 1b leg liquidity check), and current execution-engine reality (`arm_gate.py` v3).

![Figure 2: Gate 3 volatility-structure decision plane, DTE and delta windows, and Gate 4 portfolio heat caps](5etf-core-options-funnel-vol-matrix.svg)

Figure 2. Disjoint Gate 3 routing across 252-day IV Rank and `VIX/VIX3M`, contract tenor windows, and Gate 4 position, cluster, and portfolio heat limits.

--------------------------------------------------------------------------------

## Overview

This specification defines a deterministic, testable research pipeline for the IBKR and Vertex Research stack. It locks the initial options-trading research universe to five liquid exchange-traded funds (`SPY`, `QQQ`, `TLT`, `GLD`, `SMH`) and routes every trade candidate through four sequential, fail-closed gates:

1. **Gate 1 — Option liquidity and quote hygiene (two-phase, no circularity):**
   - **Gate 1a (Pre-Screen, runs first):** Validates that the symbol is in the locked 5-ETF universe, the evaluation timestamp is inside the regular trading window (`09:45–15:30 ET` live/paper, or end-of-day bar mode in backtests), the underlying/option-chain feed is fresh, and `NLV > 0`.
   - **Gate 1b (Candidate-Leg Liquidity & Order Policy, runs immediately after Gate 3 selects legs):** Rejects any candidate structure if any leg fails bid-ask spread, open interest, daily contract volume, or limit `BAG` order rules.
2. **Gate 2 — Macro regime filter:** Classifies daily market conditions into four deterministic states (`Systemic Stress`, `Reflation / Sticky Inflation`, `Deflationary Slowdown`, `Goldilocks / Risk-On`) and restricts each ETF to macro-consistent directions.
3. **Gate 3 — Volatility-structure and contract selector:** Uses 252-day Implied Volatility Rank (`IVR`) and `VIX/VIX3M` to route Stage A directional debit verticals (and, in the deferred Stage B research track, single-name term ratio `TR_sym = IV_far / IV_near` for long calendars and diagonals) or emit a deterministic `no-trade` code.
4. **Gate 4 — Hard 2% max-loss, per-name premium, correlation cluster, and portfolio heat caps:** Enforces every owner risk invariant (account-wide and funnel-wide) and prevents stacked equity-beta or cross-asset correlated drawdowns across `SPY`, `QQQ`, `SMH`, `TLT`, and `GLD`.

Every candidate fails closed if any required price series, macro series, quote, IV series, or Net Liquidation Value (`NLV`) snapshot is missing, invalid, or stale.

### Basis Codes

Every threshold and rule carries a basis code:

- `O` — Owner hard rule (non-negotiable invariant).
- `K` — Trading knowledge-base or master-rule source (see [kb-decision-record.md](../../vertex-rebuild/designs/5etf-core-options-funnel/kb-decision-record.md)).
- `R` — Existing repository constant, study, or execution-gate constraint.
- `A` — Vertex research default frozen before the first backtest run.

## Terms

- **NLV:** Net Liquidation Value of the account, read from a fresh broker account snapshot in live or paper runs, or current mark-to-market equity in backtests. Missing or `<= 0` `NLV` blocks every opening entry (`g1_unknown_nlv`).
- **QuantVPS / Nautilus:** QuantVPS is the dedicated execution host running the NautilusTrader execution node ([arm_gate.py](../../../infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py)), which owns live order submission, risk checks, and broker reconciliation.
- **IVR (252-day):** Implied Volatility Rank over the inclusive trailing 252 trading sessions `[t-251 .. t]`: `100 * (IV_t - min(IV[t-251..t])) / (max(IV[t-251..t]) - min(IV[t-251..t]))`, clamped to `[0, 100]`. If fewer than `252` valid sessions exist or `max == min`, fail closed (`g3_invalid_ivr`).
- **IVP (252-day):** Implied Volatility Percentile over `[t-251 .. t]`: `100 * count(IV_k < IV_t for k in [t-251..t]) / 252`. Logged alongside `IVR` for diagnostics.
- **TR_sym:** Single-name ATM implied-volatility term ratio `IV_far / IV_near`, measured at the ATM strikes of the candidate far and near expirations. Required only by **Stage B** two-expiry structures; Stage A single-expiry verticals do not require `TR_sym`.
- **Package (BAG) order:** One atomic multi-leg combo limit (`LMT`) order. Vertex never legs into or out of a spread with separate single-leg orders ([docs/vertex-orders.md](../../vertex-orders.md)).
- **Stage A:** Directional debit verticals (same-expiry call debit spreads and put debit spreads). Policy-compatible with the Nautilus execution gate (`ORDER_POLICY = "options_only_defined_risk_v3"` in [arm_gate.py](../../../infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py)), behind `NAUTILUS_ORDER_POLICY_ALLOW_DEFINED_RISK_SPREADS` (code default off; verified enabled on QuantVPS on 2026-11-14 per [single-long-option-proxy.md](../../vertex-rebuild/single-long-option-proxy.md)), once all research, paper, and owner gates pass.
- **Stage B (Deferred Research Track):** Two-expiry structures (long calendar spreads and long diagonal spreads). Research-only. Currently **refused** by [arm_gate.py](../../../infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py) line 2381 (`"both legs must have one expiry (calendar and diagonal spreads are not yet supported)"`). Stage B stays isolated from Phase 1–2 Stage A validation and requires real-chain backtest proof plus an explicit owner decision to extend `ORDER_POLICY` to v4.
- **PBO:** Probability of Backtest Overfitting (combinatorial symmetric cross-validation diagnostic).
- **Always-on baseline (study gate G7):** A continuous roll of the same defined-risk option structure held at all times on the same underlying under the same owner exit rule (`H5`), defined in [allocation.py](../../../services/research/strategies/qc_ports/allocation.py).
- **JEX / `vertex-market-note`:** JEX is dealer gamma-exposure wall mapping from options flow; `vertex-market-note` is the local CLI storing owner-submitted market commentary and per-claim verification tallies (`supported`, `contradicted`, `cannot-check`, `unverified`) as non-binding research context.

## Non-Goals

- No live or paper order submission, arming, broker mutation, or QuantVPS deployment.
- No changes to [arm_gate.py](../../../infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py), [vertex-orders-rules.ts](../../../packages/api/src/server/vertex-orders-rules.ts), risk limits, or capital allocation.
- No share positions (long or short), no futures orders, no naked short options, and no uncovered short legs.
- No credit-spread sleeve in this funnel. Selling defined-width credit spreads when `IVR >= 50` is a separate research track (see [qc-iv-rank-gate.md](../strategies/qc-iv-rank-gate.md)) and is listed under Alternatives Considered.

## Owner Hard Rules (Non-Negotiable Invariants)

Every candidate, backtest configuration, paper rehearsal, and future engine adapter must enforce all six invariants without exception:

| # | Invariant | Exact Rule | Basis | Enforcement Point |
| --- | --- | --- | --- | --- |
| H1 | Options only | Never open a new long or short share (`STK`) or futures (`FUT`) position. Closing existing held positions remains allowed. | `O` (2026-10-16, 2026-11-04) | Gate 3, [arm_gate.py](../../../infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py), [vertex-orders-rules.ts](../../../packages/api/src/server/vertex-orders-rules.ts) |
| H2 | Defined risk always | Every new position is a defined-risk option structure (debit vertical in Stage A; net-debit calendar/diagonal in Stage B research). No naked short options. The cash-secured-put exception (`strike * 100 - credit <= 2% NLV` on low-priced names, owner 2026-11-10) does not apply to `SPY`, `QQQ`, `TLT`, `GLD`, or `SMH`. | `O` (2026-11-04, 2026-11-10) | Gate 3, Gate 4, [arm_gate.py](../../../infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py) |
| H3 | Hard 2% NLV max-loss cap | Worst-case loss of any single new position (`M_c * contracts`) is at most `2.0%` of `NLV`. Never rely on a stop-loss to satisfy this cap. | `O` (2026-11-02) | Gate 4, [arm_gate.py](../../../infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py) (`MAX_LOSS_PCT_CEILING = 2.0`), [book.py](../../../services/research/strategies/qc_ports/book.py) |
| H4 | Per-name premium caps (account-wide) | Across ALL open positions and resting BUY orders on one symbol (funnel + non-funnel): total shorter-dated (`DTE < 365` at entry) option premium is at most `2.0% NLV`, total LEAPS (`DTE >= 365` at entry) option premium is at most `6.0% NLV`, and combined shorter + LEAPS premium is at most `6.0% NLV`. Each single new LEAPS entry still obeys H3 (`<= 2.0% NLV`), so reaching `6.0%` requires at least 3 separate tranches. Mixed-expiry combos with any leg `< 365 DTE` classify as shorter-dated (`<= 2.0%`) per [vertex-orders-rules.ts](../../../packages/api/src/server/vertex-orders-rules.ts) line 455. | `O` (2026-10-22) | Gate 4, [vertex-orders-rules.ts](../../../packages/api/src/server/vertex-orders-rules.ts), [arm_gate.py](../../../infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py) |
| H5 | Options exit rule | Winners may run to expiry day; any open position with an ITM leg or pin risk closes as a package by `15:45 ET` on expiry day (never exercise). Any position at a net loss after closing costs `3` NYSE trading days before expiry closes as a package (`ownerLoserCut`). Note: [allocation.py](../../../services/research/strategies/qc_ports/allocation.py) (`OWNER_LOSER_EXIT_DTE = 3`) approximates this in calendar days; the funnel evaluator counts `3` NYSE trading sessions via `TradingCalendar`. For Stage B two-expiry spreads, expiry means the near leg's expiry. | `O` (2026-11-03) | Exit engine, [allocation.py](../../../services/research/strategies/qc_ports/allocation.py) |
| H6 | No legging out and limit orders only | Multi-leg positions enter and exit as one `BAG` combo `LMT` order. Single-leg closes against an open spread are forbidden. Account-wide total open risk also obeys [arm_gate.py](../../../infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py) lines 1494 and 1544–1550 (`TOTAL_RISK_PCT_ENV` / `_CAPS["total_open_risk"] = 10.0%`). | `O` / `R` | Gate 1b, [vertex-orders-rules.ts](../../../packages/api/src/server/vertex-orders-rules.ts), [arm_gate.py](../../../infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py) |

## Locked 5-ETF Core Universe

The funnel locks its initial universe to five ETFs spanning broad US equities, tech/growth, high-beta semiconductors, long-duration US Treasuries, and gold.

| Symbol | Asset Class / Role | Risk Cluster | Current Repo Data ([data.py](../../../services/research/strategies/qc_ports/data.py) / [options.py](../../../services/research/strategies/qc_ports/options.py)) | Phase 2 Frozen Modeled Constants (`HALF_SPREAD_PCT`, `SKEW`, `q`) | IV Series & Required Phase 1 / Phase 3 Additions |
| --- | --- | --- | --- | --- | --- |
| `SPY` | US large-cap equities | Equity / Tech Beta | Present (`HALF_SPREAD_PCT = 0.01`, `SKEW = -0.30`, `q = 0.015`) | Existing `options.py` values | `VIX` (30d), `VIX3M` (93d), `VIX6M` (182d) present. Phase 3: real historical option chain. |
| `QQQ` | Nasdaq-100 growth equities | Equity / Tech Beta | Present (`HALF_SPREAD_PCT = 0.015`, `SKEW = -0.25`, `q = 0.007`) | Existing `options.py` values | `VXN` (30d) present. Phase 3: real historical option chain + multi-tenor IV for Stage B. |
| `SMH` | VanEck Semiconductor ETF | Equity / Tech Beta | **Missing** from `data.py` and `options.py` | Frozen Phase 2 constants if real IV series ingested: `HALF_SPREAD_PCT = 0.03`, `SKEW = -0.20`, `q = 0.006` (Basis `A`) | **No public CBOE 30d IV index.** Phase 1 adds `SMH` daily bars; do **not** mix uncalibrated realized vol into `IVR` buckets. `SMH` runs in Phase 2 only if a historical 30d ATM IV series is ingested; otherwise `SMH` enters in Phase 3 real-chain testing. |
| `TLT` | 20+ Year US Treasury Bond ETF | Macro Diversifier (dynamic merge via C5) | **Missing** from `data.py` and `options.py` | Frozen Phase 2 constants: `HALF_SPREAD_PCT = 0.02`, `SKEW = 0.00`, `q = 0.038`, `ATM_FACTOR["VXTLT"] = 0.95` (Basis `A`) | Phase 1 adds `TLT` daily bars and `VXTLT` (30d Treasury ETF IV index, CBOE) to `data.py` and `options.py`. Phase 3: real historical option chain. |
| `GLD` | SPDR Gold Shares | Macro Diversifier (dynamic merge via C5) | Present (`HALF_SPREAD_PCT = 0.025`, `SKEW = +0.05`, `q = 0.000`) | Existing `options.py` values | `GVZ` (30d) present. Phase 3: real historical option chain + multi-tenor IV for Stage B. |

Note on universe scope: [packages/shared/src/universes/index.ts](../../../packages/shared/src/universes/index.ts) retains `core7-futures` and `core7-etf-twins` as global backtest lab defaults (owner decision 2026-11-03). This specification defines a dedicated `5etf-core-options` research universe for the 4-step options funnel without changing Core 7 defaults.

## Data Sources and Indicator Formulas

To prevent look-ahead bias and cross-language ambiguity (Python vs TypeScript), all daily inputs follow these frozen conventions:

- **ETF total-return series:** All daily ETF returns, moving averages, realized volatilities, and correlations (`SPY`, `QQQ`, `TLT`, `GLD`, `SMH`, `HYG`, `IEF`, `UUP`) use split- and dividend-adjusted closes (`adj_close`), because `HYG`, `IEF`, and `TLT` distribute monthly dividends. Option strike pricing and moneyness (`Spot`, `K`) use unadjusted spot `close` on the valuation date.
- **Macro series required in Phase 1 (6 additions to [data.py](../../../services/research/strategies/qc_ports/data.py)):**
  - `HYG` (iShares High Yield Corporate Bond ETF) and `IEF` (iShares 7–10 Year Treasury Bond ETF) — daily `adj_close` from IBKR/Yahoo.
  - `UUP` (Invesco DB US Dollar Index Bullish Fund) — daily `adj_close` from IBKR/Yahoo.
  - `DGS10` (10-Year Treasury Constant Maturity yield, percentage points, e.g., `4.25`), `DGS2` (2-Year Treasury yield, percentage points), and `DFII10` (10-Year TIPS real yield, percentage points) — daily FRED series.
- **Holiday alignment and FRED publication lag:** On US bond-market holidays when NYSE is open, FRED yield series carry forward at most `MAX_FILL_DAYS = 5` trading sessions (matching `data.py`); beyond `5` sessions, fail closed (`g2_missing_macro_series`). In historical backtests, FRED yield series are lagged by `1` trading session (`bar t` reads FRED values published on or before `t` close) so no same-day post-close FRED release leaks into bar `t` signals.
- **Exact indicator formulas (bar `t` uses `t - n` lag):**
  - Simple `n`-session return: `R_n(X) = (X_t / X_{t-n}) - 1`.
  - Yield change over `n` sessions (percentage points): `Δ_n(Y) = Y_t - Y_{t-n}`.
  - 63-session relative strength vs `SPY`: `RS63(i) = R63(i) - R63(SPY)`.
  - 20-session annualized realized volatility (`RV20_i`): sample standard deviation (`ddof = 1`) of the 20 trailing daily log returns `ln(adj_close_k / adj_close_{k-1})` for `k in [t-19 .. t]`, multiplied by `sqrt(252)`. Require `>= 21` bars and `RV20_i > 0` (`g4_invalid_rv`).

## 4-Step Sequential Selection Funnel

Execution flow resolves leg liquidity without circularity:

`Gate 1a (Feed/Universe/Window Pre-Screen) -> Gate 2 (Macro Regime & Trend) -> Gate 3 (Vol Structure & Candidate Legs) -> Gate 1b (Candidate-Leg Liquidity & Order Policy) -> Gate 4 (Sizing, Caps & Heat)`

Every failed candidate logs its exact deterministic rejection code (see Rejection Code Registry) and halts immediately.

**Canonical evaluation timing (zero look-ahead):**

- Daily macro (`M1–M5`), ETF trend (`M6`), `IVR`, `RV20`, and 60-day correlation signals are computed strictly from bar `t` end-of-day closes (with `1`-session FRED lag).
- In **Phase 3 real-chain backtests** and **Phase 4 paper rehearsal**, candidate selection (`Gate 3`), leg liquidity (`Gate 1b`), pricing (`mid`, `net_debit`), and sizing (`Gate 4`) execute once on session `t + 1` at **`09:45 ET`** (or the first valid RTH snapshot inside `09:45–15:30 ET`, skipping the opening 15 minutes and final 30 minutes of RTH). Unfilled entry `BAG` `LMT` orders cancel at `15:30 ET` (`DAY` TIF).
- In **Phase 2 modeled backtests** ([book.py](../../../services/research/strategies/qc_ports/book.py)), trades execute on bar `t + 1` close at Black-Scholes modeled prices; see Phase 2 Modeled-Backtest Mode below.

### Gate 1: Option Liquidity and Quote Hygiene (1a Pre-Screen + 1b Leg Check)

#### Gate 1a: Pre-Screen (Before Gate 2)

| Check ID | Metric | Hard Pass Rule | Basis | Rejection Code |
| --- | --- | --- | --- | --- |
| G1a.1 | Universe membership | `symbol in {"SPY", "QQQ", "TLT", "GLD", "SMH"}` | `O` / `A` | `g1_symbol_out_of_universe` |
| G1a.2 | Account NLV validity | `NLV` snapshot present, fresh (`<= 60 s` live/paper), and `NLV > 0` | `O` | `g1_unknown_nlv` |
| G1a.3 | Session window | Live/paper timestamp within `09:45–15:30 ET` on an NYSE trading day (backtest mode exempt) | `A` | `g1_outside_rth_window` |
| G1a.4 | Feed / IV freshness | Live/paper chain snapshot age `<= 60 s`; historical IV index carry `<= 5` trading days (`MAX_FILL_DAYS = 5` in `data.py`) | `R` (`data.py`), `A` | `g1_stale_quote` |

#### Gate 1b: Candidate-Leg Liquidity and Order Policy (Immediately After Gate 3)

Applied to **every leg** of the candidate structure selected by Gate 3. If the nearest-delta strike fails `G1b.1–G1b.4`, fail closed immediately (no arbitrary strike-hunting outside target delta). Quality-tier flags are logged as per-check booleans (`{q_spread, q_oi, q_vol, q_age}`) without blocking entry.

| Check ID | Metric | Hard Threshold (Pass) | Logged Quality Boolean | Basis | Rejection Code |
| --- | --- | --- | --- | --- | --- |
| G1b.1 | Positive two-sided quote | `bid > 0` and `ask > bid` on every leg | `bid >= $0.10` | `A` | `g1_invalid_quote` |
| G1b.2 | Relative bid-ask spread per leg | `(ask - bid) / mid <= 0.10` (`<= 10%` of mid, where `mid = (bid + ask) / 2`) | `<= 0.05` (`SPY`, `QQQ`); `<= 0.08` (`TLT`, `GLD`, `SMH`) | `R` ([pick-list-portfolio-construction.md](../../vertex-rebuild/pick-list-portfolio-construction.md)), `A` | `g1_wide_spread` |
| G1b.3 | Open interest per leg | `OI >= 500` contracts | `OI >= 1,000` contracts | `R` ([pick-list-portfolio-construction.md](../../vertex-rebuild/pick-list-portfolio-construction.md)) | `g1_low_oi` |
| G1b.4 | Daily contract volume per leg | `max(prior_session_volume, current_rth_volume) >= 100` contracts | `>= 250` contracts | `A` | `g1_low_volume` |
| G1b.5 | Entry order execution mechanics | `LMT` order only, single atomic `BAG` combo; entry limit price `limit_price = package_mid + min(0.25 * package_spread, 0.25 * sum_leg_spreads)` (never market orders; never leg in) | Fill `<= package_mid` | `O` / `K` (`define-your-risk-instagram:entry:5`, `trading-fraternity:entry:3`, `arm_gate.py`) | `g1_order_policy` |

**Phase 2 Modeled-Backtest Fallback:** Because Phase 2 uses Black-Scholes modeled prices ([options.py](../../../services/research/strategies/qc_ports/options.py), [book.py](../../../services/research/strategies/qc_ports/book.py)) before historical option chains exist, `G1b.1–G1b.4` are bypassed in `modeled-proxy` mode while `G1a.1`, `G1a.2`, `G1a.4` (`MAX_FILL_DAYS = 5`), and `options.py` `HALF_SPREAD_PCT` costs remain active. Phase 2 results therefore do **not** constitute real-chain liquidity proof; full `G1b.1–G1b.4` enforcement starts in Phase 3.

### Gate 2: Macro Regime Classifier

Evaluated once per trading day from bar `t` closes. Missing macro series or `< 200` warmup sessions fail closed (`g2_missing_macro_series`).

| Input ID | Series | Formula / State Rule | Basis |
| --- | --- | --- | --- |
| M1 | Vol term stress (`VIX / VIX3M`) | `normal < 1.00`, `stressed [1.00, 1.10)`, `severe >= 1.10` | `K` (`breadth-gamma-iv:regime:5`), `R` ([qc-vix-term-gate.md](../strategies/qc-vix-term-gate.md)) |
| M2 | Credit spread proxy (`HYG / IEF`, `adj_close`) | `R20(HYG/IEF) < -0.02` sets `credit_stress = true` | `R` ([nicholascrown-sox-macro-checklist.md](../strategies/nicholascrown-sox-macro-checklist.md)) |
| M3 | 10-year yield rate shock (`DGS10`, FRED) | `Δ20(DGS10) > +0.25` pp sets `rate_shock_up = true` | `K` (`jay-medrow/concepts/rates-yield-curve.md`), `R` ([nicholascrown-sox-macro-checklist.md](../strategies/nicholascrown-sox-macro-checklist.md)) |
| M4 | 2-year yield & curve (`DGS2`, `DGS10 - DGS2`, FRED) | `Δ20(DGS2) <= -0.25` pp, OR curve un-inversion latch: let `u <= t` be the most recent bar where `DGS10 - DGS2 > 0` on `u` and `<= 0` on `u - 1`, preceded by `>= 10` consecutive sessions `< -0.10` pp inside `[u - 126 .. u - 1]`; set `recession_shift = true` while `t - u < 126` AND `DGS10 - DGS2 > 0` on `t` (resets on re-inversion). | `K` (`jay-medrow/concepts/rates-yield-curve.md`, `lifegoalinvestments:regime:4`), `A` |
| M5 | Gold macro headwind (`UUP` `adj_close`, `DFII10` FRED) | `R20(UUP) > +0.02` AND `Δ20(DFII10) > +0.20` pp sets `gold_headwind = true` | `K` (`nicholas-crown:indicator:2`, `jan-smolen:exit:1`), `A` |
| M6 | Per-ETF trend & range (`adj_close` `SMA50`, `SMA200`) | Strictly mutually exclusive precedence: (1) if `abs(Close - SMA50) / SMA50 <= 0.025` AND `abs(SMA50 - SMA200) / SMA200 <= 0.025` -> `range`; (2) else if `Close > SMA50` AND `SMA50 > SMA200` -> `bullish`; (3) else if `Close < SMA50` AND `SMA50 < SMA200` -> `bearish`; (4) else -> `mixed` (`g2_trend_mixed`). | `K` (`nicholas-crown:indicator:3`), `A` |

#### Deterministic 4-State Regime Precedence

Checked in strict top-down order so every bar `t` maps to exactly one state:

1. **Systemic Stress:** `VIX/VIX3M >= 1.10`, OR (`VIX/VIX3M >= 1.00` AND `credit_stress == true`).
2. **Reflation / Sticky Inflation:** Not State 1, AND `rate_shock_up == true` (bear steepener or inflation-driven yield spike; equities and bonds risk falling together per `jay-medrow`).
3. **Deflationary Slowdown:** Not States 1–2, AND (`recession_shift == true` OR (`credit_stress == true` AND `SPY adj_close < SMA200`)).
4. **Goldilocks / Risk-On:** Strict `else` fallthrough when States 1–3 are false. Note: two mild-caution edge cases (`1.00 <= VIX/VIX3M < 1.10` without `credit_stress`, or isolated `credit_stress` while `VIX/VIX3M < 1.00` and `SPY >= SMA200`) intentionally fall through to State 4; mild VIX inversion is throttled downstream by Gate 3 `Z3b` and Gate 4 `C6` (`<= 4.0%` stressed total heat cap).

#### Regime × ETF Allowed Direction Matrix

If an ETF's `M6` state is `mixed`, reject with `g2_trend_mixed`. If its `M6` state is not allowed in the active macro regime, reject with `g2_regime_blocked`.

| Macro Regime | `SPY` | `QQQ` | `SMH` | `TLT` | `GLD` |
| --- | --- | --- | --- | --- | --- |
| **Goldilocks / Risk-On** | `bullish`, `range` | `bullish`, `range` | `bullish`, `range` | `range` only | `bullish` (if not `gold_headwind`), `range` |
| **Reflation / Sticky Inflation** | `range`, `bearish` | `range`, `bearish` | `bearish` only | **Blocked** (`jay-medrow`: avoid long `TLT` in bear steepener) | `bullish` (if not `gold_headwind`), `range` |
| **Deflationary Slowdown** | `bearish` | `bearish` | `bearish` | `bullish`, `range` | `bullish` (if not `gold_headwind`), `range` |
| **Systemic Stress** | `bearish` only | `bearish` only | `bearish` only | `bullish` (only if `rate_shock_up == false`) | `bullish` (if not `gold_headwind`) |

### Gate 3: Volatility Structure and Contract Selector

Gate 3 maps every `(VIX/VIX3M, IVR, M6)` tuple to an exhaustive, disjoint routing zone. **Stage A** runs directional debit verticals only and never requires `TR_sym`. **Stage B** (calendars and diagonals) is isolated in the Deferred Stage B Research Track below.

#### Exhaustive Structure Routing Table

| Zone | Volatility Condition (Disjoint & Exhaustive) | M6 State | Stage A Action | Stage B Research Action (Deferred) | Rejection Code (if blocked) |
| --- | --- | --- | --- | --- | --- |
| **Z1a** | `VIX/VIX3M < 1.00` AND `IVR < 35` | `bullish` or `bearish` | **Standard Debit Vertical** (`0.55 / 0.30 Δ`, debit `<= 0.55 * width`) | Optional arm: **Long Diagonal** or **Config C OTM Calendar** (only if `TR_sym <= 1.10`) | Stage A never blocked by `TR_sym`; Stage B skips if `TR_sym > 1.10` (`g3_term_too_steep`) |
| **Z1b** | `VIX/VIX3M < 1.00` AND `IVR < 35` | `range` | **No Trade** (Stage B disabled) | **Long ATM Call Calendar** (`0.50 Δ`, only if `TR_sym <= 1.10`) | Stage A: `g3_stage_b_disabled` (checked before `TR_sym`). Stage B: `g3_term_too_steep` if `TR_sym > 1.10`. |
| **Z2** | `VIX/VIX3M < 1.00` AND `35 <= IVR <= 50` | `bullish` or `bearish` | **Standard Debit Vertical** (`0.55 / 0.30 Δ`, debit `<= 0.55 * width`) | Same as Stage A | `range` -> `g3_no_structure_range_mid_iv` |
| **Z3a** | `VIX/VIX3M < 1.00` AND `IVR > 50` | `bullish` or `bearish` | **Tight Debit Vertical** (`0.55 / 0.35 Δ`, debit `<= 0.50 * width`) | Same as Stage A | `range` -> `g3_blocked_high_iv_range` |
| **Z3b** | `1.00 <= VIX/VIX3M < 1.10` (mild inversion) | `bullish` or `bearish` | **Tight Debit Vertical** (`0.55 / 0.35 Δ`, debit `<= 0.50 * width`; subject to Gate 4 `C6` `4.0%` stressed heat cap) | Same as Stage A (no calendars/diagonals) | `range` -> `g3_blocked_stress_range` |
| **Z3c** | `VIX/VIX3M >= 1.10` (severe stress) | `bearish` (`SPY`/`QQQ`/`SMH`) or `bullish` (`TLT`/`GLD`) | **Tight Debit Vertical** (`0.55 / 0.35 Δ`, debit `<= 0.50 * width`; subject to Gate 4 `C6` `4.0%` stressed heat cap) | Same as Stage A (no calendars/diagonals) | Bullish equities or `range` -> `g3_severe_stress_block` (defense-in-depth behind Gate 2) |

#### Stage A Frozen Contract Selection Parameters (Directional Debit Verticals)

All DTE windows use **calendar days**. Option right is `call` for `bullish` and `put` for `bearish`.

| Parameter | Standard Debit Vertical (`Z1a`, `Z2`) | Tight Debit Vertical (`Z3a`, `Z3b`, `Z3c`) | Basis |
| --- | --- | --- | --- |
| **Target expiry** | Standard monthly expiration nearest `60` calendar DTE inside `[45, 90]` calendar DTE (tie -> shorter DTE; if none exists -> `g3_no_eligible_expiry`). | Same (`60` target, `[45, 90]` calendar DTE). | `K` (`breadth-gamma-iv:options_structure:2`), `R` (`book.py`) |
| **Long leg strike (`abs(delta)`)** | Nearest grid strike to `0.55` inside `[0.50, 0.65]` (tie -> closer to spot; empty window -> `g3_no_eligible_strike`). | Same (`0.55` target, `[0.50, 0.65]`). | `K` / `R` ([pick-list-portfolio-construction.md](../../vertex-rebuild/pick-list-portfolio-construction.md)) |
| **Short leg strike (`abs(delta)`)** | Nearest grid strike to `0.30` inside `[0.25, 0.35]`, strictly OTM of long leg by at least `1` strike step (`g3_no_eligible_strike` if collided/empty). | Nearest grid strike to `0.35` inside `[0.30, 0.40]` (narrower width offsets elevated vega), strictly OTM of long leg by `>= 1` strike step. | `K` (`define-your-risk-instagram:options_structure:2`), `A` |
| **Debit-to-width ceiling** | Package `mid` per-share net debit `<= 0.55 * strike_width` (ensures `>= 0.818:1` / `~0.82:1` max reward-to-risk before costs). Reject: `g3_debit_too_rich`. | Package `mid` per-share net debit `<= 0.50 * strike_width` (ensures `>= 1.00:1` max reward-to-risk in elevated IV). Reject: `g3_debit_too_rich`. | `A` |
| **Delta source & `book.py` note** | Phase 3/4 use broker/vendor Greeks (or BSM with `IRX` rate and symbol `q`). Phase 1 extends [book.py](../../../services/research/strategies/qc_ports/book.py) (which currently derives width via `widthSigma`) to support explicit two-delta targeting (`longDelta`, `shortDelta`). | Same. | `R` (`book.py`), `A` |
| **Scheduled macro events** | Record FOMC, CPI, and NFP dates within `5` sessions as metadata; do not hard-block 60 DTE verticals without backtest proof. | Same. | `R` ([calendar-spread-entry-checklist.md](../strategies/calendar-spread-entry-checklist.md)) |

### Gate 4: Hard 2% Max-Loss, Correlation Cluster, and Portfolio Heat Caps

#### Per-Contract Max Loss and Sizing Formula

1. **Per-leg transaction cost (`leg_cost`):**
   `leg_cost(symbol, leg) = $0.65 + 100 * half_spread_leg`
   where `half_spread_leg = 0.5 * (ask - bid)` in Phase 3/4 real-chain/live mode, and `max(0.01, HALF_SPREAD_PCT[symbol] * leg_mid)` in Phase 2 modeled mode (matching [options.py](../../../services/research/strategies/qc_ports/options.py)).
2. **Entry cost and worst-case package exit cost:**
   - **Phase 2 modeled mode:** `entry_debit_dollars = package_mid * 100`, `entry_costs = leg_cost(symbol, long_leg) + leg_cost(symbol, short_leg)`, and `worst_exit_cost = round(2 * ($0.65 + 100 * max(0.01, HALF_SPREAD_PCT[symbol] * strike_width)), 2)` matching [book.py](../../../services/research/strategies/qc_ports/book.py) lines 341–346 (early-exit modeled fees are capped at `min(leg_cost(long_mid) + leg_cost(short_mid), worst_exit_cost)` per `book.py:431`).
   - **Phase 3/4 real-chain / live mode:** `entry_debit_dollars = limit_price * 100` (from `G1b.5`, which already includes entry spread concession), `entry_costs = 2 * $0.65` (commissions only, preventing double-counting entry slippage), and `worst_exit_cost = 2 * ($0.65 + 100 * max(0.01, HALF_SPREAD_PCT[symbol] * strike_width))` for verticals (or `2 * ($0.65 + 100 * max(0.01, HALF_SPREAD_PCT[symbol] * far_leg_entry_mid))` for Stage B two-expiry spreads).
   - **Worst-case contract max loss (`M_c`):**
     `M_c = entry_debit_dollars + entry_costs + worst_exit_cost`
     Note: `M_c` is strictly more conservative than [arm_gate.py](../../../infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py) line 2544 (`_vertical_max_loss`), which checks limit-price net debit without commission or closing spread cushions.
3. **Inverse-volatility position risk budget (`r_i`):**
   `r_i = clamp(0.015 * (RV20_SPY / RV20_i), 0.005, 0.020)`
   Fail closed (`g4_invalid_rv`) if `RV20_i` or `RV20_SPY` is missing or `<= 0`.
4. **Contract count and all-or-nothing cap policy:**
   `contracts = floor((r_i * NLV) / M_c)`
   If `contracts < 1`, reject (`g4_size_below_one_contract`). Never round up. **All-or-nothing policy:** `contracts` is never silently scaled down to squeeze into remaining `C2–C6` headroom; if `contracts * M_c` breaches any cap below, reject with that cap's exact rejection code.

#### Portfolio Caps (Checked Against Open Positions + Resting Orders + Candidate)

All risk percentages in `C1`, `C4`, `C5`, and `C6` sum worst-case `M_c * contracts / NLV`. Premium caps `C2` and `C3` sum entry debit cost basis (plus resting BUY limit debits) divided by `NLV` **account-wide** (funnel + any non-funnel positions).

| Cap ID | Scope | Limit (% of NLV) | Basis | Rejection Code |
| --- | --- | --- | --- | --- |
| C1 | Single new position max loss (`contracts * M_c / NLV`) — defense-in-depth invariant (checked on every candidate, including externally sized test inputs) | `<= 2.0% NLV` | `O` (2026-11-02) | `g4_pos_max_loss_exceeded` |
| C2 | Account-wide per-name shorter-dated option premium (`DTE < 365` at entry; any mixed-expiry combo with a leg `< 365 DTE` counts here per `vertex-orders-rules.ts:455`) | `<= 2.0% NLV` | `O` (2026-10-22), `R` | `g4_name_short_dte_cap_exceeded` |
| C3 | Account-wide per-name LEAPS option premium (`all legs DTE >= 365` at entry) and combined per-name total | `<= 6.0% NLV` (single entry still `<= 2.0%`) | `O` (2026-10-22, 2026-11-02) | `g4_name_leaps_cap_exceeded` |
| C4 | **Equity / Tech Beta Cluster** (`{SPY, QQQ, SMH}` same directional sign: `+1` bullish, `-1` bearish) | `<= 4.0% NLV` | `K` (`quantfinancetogo:sizing:5`), `A` | `g4_cluster_cap_exceeded` |
| C5 | **Dynamic Sign-Adjusted Cross-Cluster Correlation Merge** | Compute 60-session rolling Pearson correlation (`corr_60d`) on daily `adj_close` log returns across the 5 ETFs (fail closed `g4_insufficient_corr_history` if `< 60` sessions). Form an undirected risk graph over all directional open, resting, and candidate positions where edges connect (a) static `C4` same-direction pairs inside `{SPY, QQQ, SMH}`, and (b) any cross-cluster or `{TLT, GLD}` signed pair keyed on `(i, sign_i, j, sign_j)` whose hysteresis state is active (`s_ij = sign_i * sign_j * corr_60d(i, j) >= +0.50` activates; `< +0.40` deactivates; cold-start inside `[+0.40, +0.50)` fails closed as active). Cap the total risk of every connected component at `<= 4.0% NLV`. This catches both inflation-driven positive stock-bond correlation AND opposite-direction negative-correlation stacking (e.g., bearish `SPY` + bullish `TLT` when `corr_60d = -0.65`). | `K` (`jay-medrow/concepts/market-regime-macro.md`), `A` | `g4_dynamic_cluster_exceeded` |
| C6 | **Total 5-ETF Funnel Heat** (sum of `M_c * contracts / NLV` across all open + resting + candidate funnel positions) | `<= 8.0% NLV` when `VIX/VIX3M < 1.00`; steps down to `<= 4.0% NLV` when `VIX/VIX3M >= 1.00` (also subject to account-wide `10.0%` cap in `arm_gate.py:1494,1544–1550`) | `K` (`trading-verrillo-aleks:sizing:7`, `skydweller:sizing:3`), `R`, `A` | `g4_total_heat_exceeded` |
| C7 | Maximum concurrent positions per ETF | At most `1` active funnel structure per ETF (`5` max total across both Stage A and Deferred Stage B). `C3` (`<= 6.0% NLV`) remains enforced as the account-wide `H4` guard covering any non-funnel LEAPS positions on the same symbol. | `A` | `g4_slot_occupied` |

**Multi-candidate ranking (same-session contention for `C4`/`C5`/`C6`):** Rank competing candidates by descending `|RS63(i)|` (using `|R63(SPY)|` for `SPY` so `SPY` is not forced to zero; market-neutral Stage B calendars rank after directional candidates), breaking ties alphabetically (`GLD`, `QQQ`, `SMH`, `SPY`, `TLT`).

## Deferred Stage B Research Track (Two-Expiry Calendars and Diagonals)

Stage B is **strictly isolated from Phase 1–2 Stage A validation** so its rules do not inflate Stage A's DSR trial count or delay Stage A proof. Stage B enters testing only in **Phase 3 (real historical option chains)** and requires an explicit **owner decision** to extend `arm_gate.py` from `options_only_defined_risk_v3` to v4 before any live use.

| Parameter | Long Calendar Spread (Stage B) | Long Diagonal Spread (Stage B) | Basis |
| --- | --- | --- | --- |
| **Zone & M6 routing** | **Config A (neutral):** `Z1b` (`range`), ATM **call** calendar (`0.50` near-leg delta). **Config C parity (directional):** `Z1a` (`bullish` -> `0.30` OTM call calendar; `bearish` -> `0.30` OTM put calendar). | `Z1a` (`bullish` -> call diagonal; `bearish` -> put diagonal). | `K`, `R` ([long-calendar-spread.md](../strategies/long-calendar-spread.md)) |
| **Expirations (calendar DTE)** | **Config A:** near `[30, 45]` DTE (standard monthly preferred; weekly fallback if no monthly exists in `[30, 45]`, else `g3_no_eligible_expiry`), far `[60, 90]` DTE (`~2x` near). **Config C:** near `[90, 105]` DTE, far `[180, 210]` DTE. | Near short leg: `[30, 45]` DTE (same weekly fallback). Far long leg: `[120, 180]` DTE (standard) or `>= 365` DTE (LEAPS arm; note mixed-expiry combos still count under `C2 <= 2.0%` per `vertex-orders-rules.ts:455` until policy v4). | `K` (`spreadstrader:options_structure:2`, `inthemoneyadam:options_structure:7`), `R` |
| **Strikes (`abs(delta)`)** | Same strike on both legs: `0.50` delta (Config A) or `0.30` OTM delta (Config C). | Far long leg: deep ITM `0.80` delta primary (`[0.75, 0.85]`; pre-registered sensitivity tests `0.75` vs `0.85` to resolve `inthemoneyadam` 0.70 vs `define-your-risk` 95+ delta conflict). Near short leg: OTM `0.30` delta (`[0.25, 0.35]`). | `K`, `A` |
| **Term-structure & risk guards** | `TR_sym = IV_far / IV_near <= 1.10` (`g3_term_too_steep`). | `TR_sym <= 1.10` (`g3_term_too_steep`) AND **zero breakout loss after costs:** `(short_strike - long_strike) >= net_debit + round_trip_costs_per_share` (call diagonal) or `(long_strike - short_strike) >= net_debit + round_trip_costs_per_share` (put diagonal). Reject: `g3_diagonal_upside_risk`. | `K` / `R` ([long-calendar-spread.md](../strategies/long-calendar-spread.md)), `A` |
| **Near-event guard** | Reject (`g3_stage_b_event_window`) if near expiry falls within `2` trading sessions after a scheduled FOMC or CPI release AND `IV_near / IV_far >= 1.15` (elevated event crush risk). | Same. | `K` (`skydweller:time_filter:3`, `spreadstrader:risk:2`), `A` |
| **Cluster C4/C5 accounting** | Neutral Config A (`range`) calendars have sign `0` (excluded from directional `C4`/`C5`, counted in `C6` total heat). Directional Config C calendars use `+1`/`-1`. | Directional `+1`/`-1` in `C4`/`C5` and counted in `C6`. | `A` |

## Exit and Lifecycle Rules

In live/paper runs (Phase 4), exit checks #1, #2, and #4 execute **intraday at `15:45 ET`** so closing `BAG` `LMT` orders have a 15-minute window before the `16:00 ET` close.

**Closing `BAG` `LMT` pricing and escalation ladder (mandatory for Rules #1, #2, #4):** Anchor initial closing `BAG` `LMT` at `package_mid` with initial concession `0.25 * package_spread`. On expiry day (`DTE == 0`) or cum-dividend day (`ex_div - 1`), if unfilled at `15:50 ET`, reprice to natural bid/ask; if still unfilled at `15:55 ET`, reprice to the `5%` marketable limit cap ([docs/vertex-orders.md](../../vertex-orders.md)) so no position ever enters `16:00 ET` exercise or assignment risk.

| Priority | Trigger | Condition | Action | Basis |
| --- | --- | --- | --- | --- |
| 1a | **Stage A Expiry-Day Close** | Vertical `DTE == 0` at `15:45 ET` AND any leg is ITM or within `1.0%` of strike (`abs(Spot - K) / K <= 0.01`, pin risk) | Close entire package as one `BAG` `LMT` order via escalation ladder (`expiry_day_close`). Both-OTM verticals outside `1.0%` of every strike expire worthless at `$0` exit cost. | `O` (2026-11-03), `R` (`allocation.py`) |
| 1b | **Stage B Near-Expiry Package Close** | Two-expiry calendar or diagonal reaches near-leg `DTE == 0` at `15:45 ET` | **Unconditionally** close the entire package as one `BAG` `LMT` order regardless of moneyness (`stage_b_near_expiry_close`). Prevents leaving an unmanaged naked long far leg (matches `book.py:66` and `long-calendar-spread.md` Rules 5 & 7). | `O` (2026-11-03), `R` (`book.py`) |
| 2 | **Ex-Dividend Early-Assignment Guard** | Intraday at **`15:45 ET` on the cum-dividend day (`ex_div - 1`)** for `SPY`, `QQQ`, `TLT`, or `SMH`: short call is ITM AND `short_call_mid - max(0, Spot - K) < declared_dividend` | Close entire package as one `BAG` `LMT` order via escalation ladder (`ex_div_assignment_exit`) before overnight assignment occurs. Note: Phase 2 modeled backtests use continuous `q` (`book.py`) with no discrete ex-div dates; Phase 3/4 enforce discrete vendor/broker ex-dividend calendars. | `A` |
| 3 | **Stale Data Exit (Research Model)** | Required IV index or term value missing beyond `5` consecutive trading sessions | Close at modeled mark (`stale-iv`, preserving exact `book.py` code). | `R` (`book.py`) |
| 4 | **Owner Loser Cut** | At `15:45 ET` when `trading_days_to_expiry <= 3` (counted via NYSE `TradingCalendar`, near leg for Stage B) AND net mark-to-market P&L after live package closing costs `< 0` | Close entire package as one `BAG` `LMT` order (`ownerLoserCut`, preserving exact `allocation.py` exit code). Note: diverges intentionally from `allocation.py`'s 3-calendar-day proxy around market holidays. | `O` (2026-11-03), `R` (`allocation.py`) |
| 5 | **Macro Regime Invalidation (Sensitivity Arm)** | Gate 2 transitions to a regime that explicitly blocks the held ETF's direction | Off in primary config (lets winners run under `H5`); tested as a pre-registered sensitivity arm (`regime_exit = on` vs `off`, counted in DSR trials). | `A` |
| 6 | **Profit-Take Sensitivity (Research Arm Only)** | Primary rule holds winners under `H5` (`hold_options` in `allocation.py`). Sensitivity arm closes net of closing costs at `+50%` of max profit (debit verticals — requires custom check, not `book.py:416–417`'s `% of entry debit` `profitTakePct`) or `+35%` of entry debit (Stage B calendars and diagonals). | Pre-registered sensitivity arm only, counted in permanent DSR trial count. | `R` (`allocation.py`, `pick-list-portfolio-construction.md`), `A` |

## Deterministic Rejection Code Registry

Every fail-closed stop across Gates 1–4 emits one exact literal code from this frozen registry:

| Gate | Rejection Code | Trigger Condition |
| --- | --- | --- |
| 1a | `g1_symbol_out_of_universe` | Symbol not in `{SPY, QQQ, TLT, GLD, SMH}` |
| 1a | `g1_unknown_nlv` | Account `NLV` missing, stale (`> 60 s`), or `<= 0` |
| 1a | `g1_outside_rth_window` | Live/paper evaluation timestamp outside `09:45–15:30 ET` |
| 1a | `g1_stale_quote` | Live/paper chain quote age `> 60 s` or historical IV carry `> 5` sessions |
| 1b | `g1_invalid_quote` | Any leg `bid <= 0` or `ask <= bid` |
| 1b | `g1_wide_spread` | Any leg `(ask - bid) / mid > 0.10` |
| 1b | `g1_low_oi` | Any leg `OI < 500` |
| 1b | `g1_low_volume` | Any leg `max(prior_session_volume, current_rth_volume) < 100` |
| 1b | `g1_order_policy` | Order violates `BAG` `LMT` combo-only policy |
| 2 | `g2_missing_macro_series` | Any M1–M6 series missing, stale `> 5` sessions, or `< 200` warmup bars |
| 2 | `g2_trend_mixed` | ETF `M6` state is `mixed` |
| 2 | `g2_regime_blocked` | ETF `M6` direction not allowed in active Gate 2 macro regime |
| 3 | `g3_invalid_ivr` | Missing `IV_t`, `< 252` IV sessions, or `IV_max_252 == IV_min_252` |
| 3 | `g3_stage_b_disabled` | `Z1b` (`range`) candidate evaluated in Stage A mode |
| 3 | `g3_no_structure_range_mid_iv` | `Z2` (`35 <= IVR <= 50`) with `M6 == range` |
| 3 | `g3_blocked_high_iv_range` | `Z3a` (`IVR > 50`) with `M6 == range` |
| 3 | `g3_blocked_stress_range` | `Z3b` (`1.00 <= VIX/VIX3M < 1.10`) with `M6 == range` |
| 3 | `g3_severe_stress_block` | `Z3c` (`VIX/VIX3M >= 1.10`) with bullish equity or `range` |
| 3 | `g3_term_too_steep` | Stage B structure with missing `TR_sym` or `TR_sym > 1.10` |
| 3 | `g3_no_eligible_expiry` | No contract expiry inside target calendar-DTE window |
| 3 | `g3_no_eligible_strike` | No strike inside target delta window or long/short strikes collide |
| 3 | `g3_debit_too_rich` | Package `mid` net debit exceeds `0.55 * width` (`Z1a`/`Z2`) or `0.50 * width` (`Z3a–c`) |
| 3 | `g3_diagonal_upside_risk` | Stage B diagonal strike width `< net_debit + round_trip_costs_per_share` |
| 3 | `g3_stage_b_event_window` | Stage B near expiry `<= 2` sessions after FOMC/CPI with `IV_near / IV_far >= 1.15` |
| 4 | `g4_invalid_rv` | `RV20_i` or `RV20_SPY` missing or `<= 0` |
| 4 | `g4_insufficient_corr_history` | Fewer than `60` trailing sessions for C5 correlation matrix |
| 4 | `g4_size_below_one_contract` | `floor((r_i * NLV) / M_c) < 1` |
| 4 | `g4_pos_max_loss_exceeded` | `contracts * M_c > 0.02 * NLV` (C1) |
| 4 | `g4_name_short_dte_cap_exceeded` | Account-wide per-name `< 365 DTE` premium `> 0.02 * NLV` (C2) |
| 4 | `g4_name_leaps_cap_exceeded` | Account-wide per-name LEAPS or total premium `> 0.06 * NLV` (C3) |
| 4 | `g4_cluster_cap_exceeded` | `{SPY, QQQ, SMH}` same-direction risk `> 0.04 * NLV` (C4) |
| 4 | `g4_dynamic_cluster_exceeded` | Dynamically merged correlated cluster risk `> 0.04 * NLV` (C5) |
| 4 | `g4_total_heat_exceeded` | Total 5-ETF funnel heat `> 0.08 * NLV` (normal) or `> 0.04 * NLV` (stressed) (C6) |
| 4 | `g4_slot_occupied` | ETF slot cap reached (C7) |

## Active Owner Market Notes Context (2026-12-01)

Per Vertex research policy, `vertex-market-note list` was read on `2026-12-01T19:56:30Z` (`9` active notes). Market notes are **research context only**: no note sets a weight, gate, cap, or size.

| Date | Note ID (short) | Stance (Confidence) | Verification Status | Relevance to 5-ETF Funnel |
| --- | --- | --- | --- | --- |
| 2026-11-09 | `b947ef4a` | neutral (high) | `2 supported, 0 contradicted, 0 cannot check, 0 unverified` (all checked) | Reinforces Phase 2/3 proving gates (`G3–G7` in `allocation.py`) plus optional diagnostics (purged K-fold with embargo, PBO) and 2008/2020/2022 stress windows. |
| 2026-11-11 | `03705a52` | risk-off (medium) | `2 supported, 0 contradicted, 4 cannot check, 0 unverified` (all checked) | Hyperscaler negative free cash flow and debt/equity issuance (supported) highlight cyclical AI-capex risk in `SMH` and `QQQ`, supporting the `4%` Equity/Tech cluster cap and inverse-vol sizing. |
| 2026-11-25 | `60175ac3` | neutral (medium) | `2 supported, 0 contradicted, 0 cannot check, 1 unverified` (not fully checked) | Dealer gamma walls (`JEX`) and net premium drift are intraday microstructure inputs; excluded from daily Gate 2 because no point-in-time historical feed exists yet. |
| 2026-11-28 | `37a21a6e` | neutral (low) | `4 supported, 0 contradicted, 0 cannot check, 0 unverified` (all checked) | Long-horizon robotics thesis (2027); no impact on systematic 45–90 DTE funnel parameters. |
| 2026-11-29 | `2ce95d93` | risk-on (medium) | `0 supported, 0 contradicted, 4 cannot check, 0 unverified` (all checked) | Unverified discretionary call on AI infrastructure bottom and KOSPI; context only, ignored by systematic gates. |
| 2026-11-27 | `b6efb79d` | risk-on (low) | `2 supported, 0 contradicted, 2 cannot check, 5 unverified` (not fully checked) | Unverified social-media NVDA stake rumor; context only, not usable as a signal. |
| 2026-11-26 | `e7f79af8` | neutral (low) | `0 supported, 0 contradicted, 0 cannot check, 5 unverified` (not fully checked) | Same unverified NVDA rumor; context only. |
| 2026-11-14 | `cd366446` | neutral (high) | `0 supported, 0 contradicted, 2 cannot check, 5 unverified` (not fully checked) | Promotional reel for Supertrend/Ultimate MA/AlphaTrend on NQ futures; unverified, excluded. |
| 2026-09-28 | `3d89e9dd` | neutral (low) | `0 supported, 0 contradicted, 1 cannot check, 2 unverified` (not fully checked) | Promotional intraday futures continuation reel; unverified, excluded. |

## Risks, Opposing Views, and Mitigations

| Risk / Counter-Argument | Evidence | Mitigation in This Spec |
| --- | --- | --- |
| **Calendars have a weak prior record in Vertex and in options KBs** | [long-calendar-spread.md](../strategies/long-calendar-spread.md) returned `FAIL` across its 4-ETF test set (`SPY`, `QQQ`, `TQQQ`, `SOXL`; only Config C passed on `SPY`/`QQQ`, and missed the options-forms study gate). `define-your-risk-instagram:options_structure:15` warns calendars win in only 3 of 5 market scenarios. | Isolate calendars and diagonals into the **Deferred Stage B Research Track**. Stage A (directional debit verticals) is tested and proven independently so Stage B cannot delay Stage A or inflate its DSR trial count. |
| **Execution engine currently refuses calendars and diagonals** | [arm_gate.py](../../../infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py) line 2381 explicitly rejects two-expiry combos under `options_only_defined_risk_v3`. | Stage A uses only same-expiry debit verticals already supported by `arm_gate.py` v3. Stage B cannot leave research without real-chain proof and an explicit owner decision for policy v4. |
| **Missing universe, macro, and multi-tenor IV series in `data.py` / `options.py`** | [data.py](../../../services/research/strategies/qc_ports/data.py) lacks `TLT`, `SMH`, `VXTLT`, `HYG`, `IEF`, `DGS10`, `DGS2`, `UUP`, and `DFII10`, plus multi-tenor IV outside `SPY`. [options.py](../../../services/research/strategies/qc_ports/options.py) lacks `TLT` and `SMH` spread/skew/yield constants. | All 9 missing price/macro/IV series, FRED 1-session lag, and frozen Phase 2 `options.py` constants are explicit Phase 1 deliverables; `SMH` never uses uncalibrated realized vol as a fake `IVR`. |
| **Stock-bond correlation flipping positive (or opposite-direction stacking when negative)** | `jay-medrow/concepts/market-regime-macro.md` (`DY0xkGXjP_r`, `DYf538DC4lY`) and 2022 history show `TLT` can sell off with equities; conversely, bearish `SPY` + bullish `TLT` stacks risk when `corr < -0.50`. | Gate 2 blocks bullish `TLT` in `Reflation / Sticky Inflation`, and Gate 4 (`C5`) enforces sign-adjusted rolling correlation `sign_i * sign_j * corr_60d >= +0.50` across all pairs. |
| **Overfitting from multi-gate parameter tuning** | `kwaant` and `vince-quant` archives plus active note `b947ef4a` warn against optimizing thresholds in-sample. | All Gate 1–4 thresholds are frozen here before Phase 2. Every tested config and sensitivity arm increments the permanent DSR trial counter (`G5`). |
| **Early assignment on ITM short calls around ETF ex-dividend dates** | `SPY`, `QQQ`, `TLT`, and `SMH` pay periodic dividends; an ITM short call with extrinsic value below the dividend invites overnight early assignment. | Exit Rule #2 evaluates and submits a `BAG` `LMT` package close intraday by `15:45 ET` on `ex_div - 1` using the closing escalation ladder. |

## Alternatives Considered

1. **Include defined-width credit spreads when `IVR >= 50` inside Gate 3:** Deferred to a separate comparative study ([qc-iv-rank-gate.md](../strategies/qc-iv-rank-gate.md) already tests put credit verticals). Keeping this funnel scoped to debit verticals (Stage A) and deferred calendars/diagonals (Stage B) avoids mixing short-gamma credit behavior with long-debit defined-risk behavior.
2. **Use `Core 7 ETF twins` (`SPY`, `QQQ`, `DIA`, `IWM`, `GLD`, `SLV`, `USO`) instead of the 5-ETF core:** Rejected for this spec because the task locks the initial universe to `SPY`, `QQQ`, `TLT`, `GLD`, `SMH` to add long-duration Treasuries (`TLT`) and semiconductors (`SMH`) while dropping redundant equity indices (`DIA`, `IWM`) and thinner commodity chains (`SLV`, `USO`).
3. **Allow single-leg long calls and puts in Zone 1 (`IVR < 35`):** Rejected as default because [single-long-option-proxy.md](../../vertex-rebuild/single-long-option-proxy.md) tested long-option proxies on 2026-11-14 with outcome `no` (none reached the study Sharpe floors).
4. **Equal-dollar 2% sizing per ETF instead of inverse-volatility scaling:** Rejected because `SMH` carries roughly `2x` the realized volatility of `SPY`; equal dollar caps let `SMH` dominate portfolio variance (`quantfinancetogo:sizing:5`, `nicholas-crown:sizing:4`).

## Deterministic Test Specification

Any Python or TypeScript implementation of this funnel must pass all 15 deterministic unit tests before running Phase 2 backtests:

| Test ID | Scenario | Expected Deterministic Result |
| --- | --- | --- |
| T1a | Gate 1a: unknown symbol `IWM`, or live timestamp `09:35 ET`, or stale chain age `61 s` | Reject before Gate 2 with `g1_symbol_out_of_universe`, `g1_outside_rth_window`, or `g1_stale_quote`. |
| T1b | Gate 1b (after Gate 3 selects legs): leg with `bid = 0.90`, `ask = 1.05` (`spread/mid = 15.38% > 10%`), or `OI = 499`, or `max(prior_vol, rth_vol) = 99` | Reject before Gate 4 with `g1_wide_spread`, `g1_low_oi`, or `g1_low_volume` (no strike-hunting). |
| T2 | Gate 2: `VIX/VIX3M = 1.12` (Systemic Stress) on bullish `SPY`, `QQQ`, `SMH` | Reject all three with `g2_regime_blocked`. |
| T3a | Gate 2: `Δ20(DGS10) = +0.30` pp (`Reflation`) on bullish `TLT` vs bullish `GLD` (`gold_headwind = false`) | Reject `TLT` bullish with `g2_regime_blocked`; allow `GLD` bullish. |
| T3b | Gate 2 `M6` precedence overlap: `SMA200 = 100`, `SMA50 = 101`, `Close = 102` | Classify deterministically as `range` (Rule 1 precedes `bullish`), never `bullish`. |
| T4 | Gate 3: `VIX/VIX3M = 0.92`, `IVR = 25`, `TR_sym = None` (Stage A `QQQ` `bullish`) vs `M6 = range` (Stage A) | `QQQ bullish` passes into Standard Debit Vertical without needing `TR_sym`; `range` rejects with `g3_stage_b_disabled`. |
| T5 | Gate 3: `Z3a` (`IVR = 62`, `VIX/VIX3M = 0.95`) with package `mid` debit `0.52 * width`, and `Z3b` (`VIX/VIX3M = 1.04`) with `M6 = range` | `Z3a` rejects with `g3_debit_too_rich` (`0.52 > 0.50`); `Z3b range` rejects with `g3_blocked_stress_range`. |
| T6 | Deferred Stage B: call diagonal with `long_strike = 100`, `short_strike = 105`, `net_debit = 4.95`, `round_trip_costs_per_share = 0.10` | Reject with `g3_diagonal_upside_risk` (`5.00 < 5.05`). |
| T7 | Gate 1a / Gate 4: `NLV = None` or `NLV <= 0`, or `RV20_i = 0`, or `floor((r_i * NLV) / M_c) == 0` | Reject with `g1_unknown_nlv`, `g4_invalid_rv`, or `g4_size_below_one_contract` (never round up to 1). |
| T8 | Gate 4: `SPY` open `2.0%` bullish + `QQQ` open `2.0%` bullish + candidate `SMH` `1.0%` bullish (all-or-nothing) | Reject `SMH` with `g4_cluster_cap_exceeded` (`5.0% > 4.0%`). |
| T9 | Gate 4 C5 sign-adjusted merge: (a) `corr_60d(TLT, SPY) = +0.55` with `SPY 2.0%` + `QQQ 1.5%` bullish + `TLT 1.0%` bullish; (b) `corr_60d(TLT, SPY) = -0.65` with `SPY 2.0%` + `QQQ 1.5%` bearish + `TLT 1.0%` bullish | Reject `TLT` in BOTH cases with `g4_dynamic_cluster_exceeded` (`s_ij >= +0.50`, `4.5% > 4.0%`, no partial clamp-down). |
| T10 | Gate 4: `VIX/VIX3M = 1.04`, open total heat `3.2%`, candidate `1.2%` | Reject with `g4_total_heat_exceeded` (`4.4% > 4.0%` stressed cap). |
| T11 | Exit Rule #4 (`ownerLoserCut` + holiday week): Friday expiry with Wednesday holiday (`trading_days_to_expiry == 3` falls on Monday): losing vertical (`-$12` net) vs profitable vertical (`+$12` net) | Losing vertical triggers `ownerLoserCut` on Monday `15:45 ET`; profitable vertical holds to Friday `15:45 ET`. |
| T12 | Exit Rules #1b & #2: (a) Stage B calendar reaches near-leg `DTE == 0` with spot `5%` OTM; (b) short call ITM at `15:45 ET` on `ex_div - 1` with extrinsic `$0.30 < $1.75` dividend | (a) Unconditionally triggers `stage_b_near_expiry_close`; (b) triggers `ex_div_assignment_exit` on `ex_div - 1` at `15:45 ET`. |
| T13 | Owner cap invariants (C1/C2): externally sized candidate with `M_c * contracts > 0.02 * NLV`, or account-wide shorter-dated (`< 365 DTE`) premium on `SPY > 0.02 * NLV` | Reject with `g4_pos_max_loss_exceeded` or `g4_name_short_dte_cap_exceeded`. |

## Pathway to Proving the Strategy (Backtest and Paper Gates)

Research-validation gates `G3–G7` below are the quantitative promotion thresholds from [allocation.py](../../../services/research/strategies/qc_ports/allocation.py) (`GATE`, `gate_checks`; distinct from Funnel Gates 1–4 above). No stage advances without passing every required gate:

| Phase | Deliverable | Required Pass Gate | Blocker / Decision Owner |
| --- | --- | --- | --- |
| **Phase 1: Data & Stage A Unit Harness** | Add `TLT`, `SMH`, `VXTLT`, `HYG`, `IEF`, `UUP`, `DGS10`, `DGS2`, `DFII10` (with 1-session FRED lag) to `data.py`; add frozen `TLT`/`SMH` constants to `options.py`; extend `book.py` for explicit two-delta vertical targeting; implement Stage A funnel + unit tests `T1a–T13`. | All unit tests green; `100%` coverage on new source files; zero look-ahead verified. | Engineering job (no owner gate). |
| **Phase 2: Stage A Modeled Backtest** | Run Stage A (directional debit verticals only) in `modeled-proxy` Gate 1b mode under owner exit rule (`H5`) and `book.py` package-close costs. | Study gates in `allocation.py`: `trades >= 30` (`G3`); full Sharpe `>= 0.50` AND last-40% OOS Sharpe `>= 0.50` (`G4`); DSR `>= 0.95` over full trial count (`G5`); Monte Carlo `P(profit) >= 0.80` and DD p5 `>= -35%` (`G6`); MaxDD `>= -25%` and Sharpe `>` always-on baseline (`G7`); plus 2008 / 2020 / 2022 stress-window review. Optional diagnostics: purged K-fold with embargo and PBO. | Research job; if `FAIL`, stop and record hypothesis before any new trial. |
| **Phase 3: Real-Chain Verification (Stage A, then Deferred Stage B)** | Re-run Stage A (including `SMH`) with full `G1b.1–G1b.4` liquidity, real bid-ask spreads, and discrete ex-dividend exits (`ex_div - 1`). Only after Stage A finishes, run Deferred Stage B calendars/diagonals on real multi-tenor chains with separate trial accounting. | Must pass `G3–G7` after real bid-ask slippage, liquidity rejections, and ex-dividend exits. | **Owner decision (paid cost):** approve historical point-in-time option-chain data vendor. |
| **Phase 4: Paper Forward Rehearsal** | Build a live-IBKR-quote paper forward rehearsal runner (distinct from the offline historical replay in [deploy_rehearsal.py](../../../research/backtests/allocation/deploy_rehearsal.py)) and run at least `20` NYSE trading sessions on paper quotes. | Zero policy violations, actual `BAG` `LMT` fill slippage within modeled half-spread bounds, `100%` compliant `ownerLoserCut`, `ex_div - 1`, and `15:45 ET` closes. | Research / paper rehearsal; no live orders. |
| **Phase 5: Live Eligibility (Stage A / Stage B)** | Stage A requires explicit owner arming. Stage B additionally requires explicit owner approval to extend [arm_gate.py](../../../infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py) from `options_only_defined_risk_v3` to v4 (multi-expiry defined-risk combos). | Explicit recorded owner decision before any arming, risk-setting, or order-policy change. | **Owner decision only.** |
