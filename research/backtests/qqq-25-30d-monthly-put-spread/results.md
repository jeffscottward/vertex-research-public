# Backtest Results: QQQ 25–30Δ Monthly Short Put vs. Defined-Risk Bull Put Credit Spread

- **Window:** 2006-01-20 to 2026-12-04 (251 monthly expiration cycles; 5,516 total Yahoo Finance daily bars fetched from 2005-01-03 including 1-year 200-SMA warmup; ~5,253 trading days in the 2006–2026 evaluation window).
- **Reproducible runner:** `research/backtests/qqq-25-30d-monthly-put-spread/backtest.py` (`python3 research/backtests/qqq-25-30d-monthly-put-spread/backtest.py`).
- **Data & Modeling Disclosure:** Underlying prices are real QQQ adjusted daily closes and ^VXN / ^VIX daily closes (Yahoo Finance). Option prices are **MODELED** (Black-Scholes with VXN-anchored ATM IV, static +0.35 vol pts per 1% OTM put skew, flat $0.05/share bid-ask friction per leg, flat 2.5% annualized risk-free carry applied to idle NLV cash). No historical OPRA option-chain quotes were used. Limitations: dividend-adjusted closes understate early-period nominal QQQ spot (slightly inflating flat $0.05/share friction in 2006–2015), flat 2.5% carry differs from historical `^IRX` T-bill rates across IS/OOS, and static skew/slippage understates crisis-day liquidity stress.
- **Crisis Windows:** 2008 GFC (`2007-10-01` to `2009-03-31`), 2020 COVID (`2020-02-01` to `2020-04-30`), 2022 Bear (`2022-01-01` to `2022-12-31`).
- **In-Sample / Out-of-Sample Split:** IS = 2006–2017; OOS = 2018–2026.

## Verdict: IDEA ONLY (MODELED)

The podcast claim that selling 25–30Δ monthly QQQ puts is the best 20-year options return is **refuted** (5.2% CAGR vs 6.6% for QQQ LEAPS calls at the owner-approved 6% NLV cap—live gateway currently enforces 2% NLV pending `mwb-push-redeploy`—and 15.1% for QQQ buy-and-hold). The compliant defined-risk 27.5Δ/10Δ bull put credit spread (2% max-loss gate, owner exit rule) achieves low drawdowns (-6.7% unfiltered, -2.9% regime-filtered) and positive OOS Sharpe (+0.76), but fails the full-sample Deflated Sharpe hurdle (DSR 7% across 8 evaluated rows; 6 strategy variants + 2 benchmarks).

## Summary Table

| Strategy Variant | CAGR | Ann Vol | Sharpe | Sortino | DSR | MaxDD | 2008 GFC | 2020 COVID | 2022 Bear | Win Rate | Profit Factor | Worst Month | IS / OOS Sharpe |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1. Raw 25–30Δ Short Put (CSP, Research Only) | 5.2% | 11.4% | 0.28 | 0.25 | 16% | -30.9% | -30.9% | -22.4% | -10.3% | 85% | 1.38 | -12.7% | 0.12 / 0.46 |
| 2. Defined-Risk 27.5Δ/10Δ Put Spread (2% Cap, Owner Exit) | 2.9% | 2.3% | 0.19 | 0.19 | 7% | -6.7% | -5.3% | -1.9% | -1.9% | 77% | 1.23 | -2.2% | -0.30 / 0.76 |
| 3. Defined-Risk 27.5Δ/15Δ Put Spread (2% Cap, Owner Exit) | 2.2% | 2.5% | -0.10 | -0.11 | 0% | -11.6% | -7.1% | -1.9% | -2.3% | 69% | 0.92 | -2.4% | -0.76 / 0.69 |
| 4. Defined-Risk 27.5Δ/5% Width Put Spread (2% Cap, Owner Exit) | 2.9% | 2.2% | 0.18 | 0.18 | 7% | -6.5% | -6.2% | -1.9% | -2.2% | 77% | 1.23 | -2.3% | -0.27 / 0.68 |
| 5. Defined-Risk 27.5Δ/10Δ Put Spread (21-DTE / 50% Profit) | -0.1% | 1.1% | -2.24 | -1.71 | 0% | -12.3% | -3.4% | -1.2% | -0.9% | 53% | 0.54 | -1.2% | -3.09 / -1.19 |
| 6. Regime-Filtered 27.5Δ/10Δ Put Spread (SMA200 & VXN<35) | 2.7% | 2.0% | 0.10 | 0.08 | 3% | -2.9% | -2.5% | -1.8% | -1.5% | 76% | 1.14 | -1.6% | -0.37 / 0.68 |
| 7. QQQ Buy-and-Hold (Reference Only) | 15.1% | 22.1% | 0.63 | 0.82 | 72% | -53.4% | -53.4% | -28.6% | -34.8% | 62% | 1.85 | -15.6% | 0.57 / 0.70 |
| 8. QQQ Long LEAPS Call (70Δ, 6% NLV Cap*) | 6.6% | 4.8% | 0.85 | 1.30 | 94% | -11.8% | -11.8% | -3.6% | -9.3% | 71% | 3.84 | -3.4% | 0.82 / 0.88 |

\*Owner-approved 6% NLV cap for LEAPS (>= 365 DTE); live gateway currently enforces 2% NLV pending `mwb-push-redeploy`.

## EGM Consolidated Review & Resolution

- Fresh-context EGM consolidated review (`egm-consolidated-review`) ran across all 6 rubrics: **11 PROPOSE FIX** (3 Blocker, 8 Major), **2 ESCALATE**, **2 CONTEST**, **3 DECLINE**.
- Auto-accept applied all blocker fixes (reconciled bar count & committed reproducible `backtest.py`, expanded `0111.down.sql` to all 8 FK tables, changed section to Title Case `'Options income'`, added Sortino/PF/Worst Month, and disclosed modeling/carry/LEAPS-cap nuances).
