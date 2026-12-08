# Sell the Double Options Exit Rule — 12 Blue-Chip Backtest

Research only. Never places orders, arms trading, or changes risk settings.

## Overview

Causal historical backtest (`2011–2026`) evaluating the **Sell the Double** options exit rule (sell 50% of contracts at `+100%` unrealized gain to recover 100% of initial premium; hold remaining 50% under Vertex's standing options exit rule: winners run to expiry closeout, losers close 3 trading days before expiry) against Vertex's baseline full-hold exit, full exit at `+100%`, `-50%` stop loss, and partial-trim sensitivities across 12 liquid blue-chip stocks:

- **Tech (6):** `AAPL`, `MSFT`, `NVDA`, `META`, `GOOGL`, `AVGO`
- **Non-Tech (6):** `DIS`, `JPM`, `UNH`, `XOM`, `COST`, `CAT`

Option marks use Vertex's `services/research/strategies/qc_ports/options.py` Black-Scholes-Merton engine with a strictly causal realized/VIX-anchored IV surface calibrated to single-stock option-chain bid/ask half-spreads observed on `2026-12-07`, plus `0×`, `1×`, `2×` spread stress and `−15%` post-entry IV-crush tests. Multi-year single-stock historical option chains are not stored in public Vertex archives; all multi-year results are model-priced.

## Headline Verdicts (2011–2026, 1× Observed Spreads + $0.65/contract)

- **Short-Dated Tech Blue Chips (`49–90 DTE`, `2%` NLV cap):** **Keep (exit rule).** On 50-day uptrend breakouts (`N=322`), Sell the Double matches Vertex Baseline return (`+0.210R` vs `+0.212R`), raises Sharpe `+0.43 → +0.58`, cuts Max Drawdown `-26.7% → -23.0%`, stays positive across `4/4` chronological folds and `6/6` Tech tickers, and survives `2×` spread stress (`+0.179R`, Sharpe `+0.50`) and `−15%` IV crush (`+0.178R`, Sharpe `+0.48`). On 49 DTE, Full Exit at `+100%` (`+0.223R`, Sharpe `+0.67`) or a `35%` runner trailing stop (`+0.222R`, Sharpe `+0.61`) outperform leaving an unmanaged runner because 49-DTE post-double runner forward expectancy averages `-24.1%` (52w base) to `+1.0%` (50d breakout).
- **Short-Dated Non-Tech Blue Chips (`49 DTE`, `2%` NLV cap):** **Conditional (exit modifier) / Reject (standalone).** Sell the Double beats Vertex Baseline in `4/4` folds on both 52-week base (`+0.105R`, `P=0.97`) and 50-day breakouts (`+0.039R`, MDD `-51.4% → -35.7%`), but standalone Non-Tech 49-DTE calls fail promotion: 52-week base breakouts are `-0.236R` (negative in `4/4` folds), and 50-day breakouts fade to `+0.013R` under `2×` spreads and `-0.010R` ex-top-5 trades due to `2×` wider spreads (`2.94%` median vs `1.42%` Tech).
- **LEAPS (`365 DTE`, `6%` NLV cap, Tech & Non-Tech):** **Reject Sell the Double.** Post-double runners compound `+37.3%` to `+67.7%`; trimming 50% at `+100%` sacrifices `-0.369R` to `-0.449R` in Tech (`90% CI` strictly negative) and `-0.206R` in Non-Tech. Keep Vertex Baseline (Hold 100%) on LEAPS.
- **`-50%` Stop Loss (`D1`):** **Reject everywhere.** Whipsaws out of winners before they double (`double rate` drops `43.3% → 29.8%`) and produces the worst return and drawdown in every cohort.

## Files

| File | Purpose |
| --- | --- |
| `backtest.py` | Strictly causal options backtest engine, contract math, walk-forward folds, stress tests, and paired circular block bootstrap |
| `test_backtest.py` | Unit tests verifying zero look-ahead, even-lot contract rounding, capital recovery floor, right-tail convexity identity, Vertex `T−3` loser exit, stop/trail triggers, and bootstrap determinism |

## Running Tests & Backtest

```bash
PYTHONPATH=research/backtests/sell-the-double ~/.local/share/vertex/nautilus-venv/bin/python -m pytest -v research/backtests/sell-the-double/test_backtest.py
```

Data bars (Yahoo Finance daily OHLCV for the 12 tickers plus `VIX` and `IRX`) are stored outside the repository at runtime (never committed as JSON/CSV data files).
