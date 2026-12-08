# H.M. Gartley 222 Backtest (IG Reel `Deg-6emjIAF`)

Historical causal backtest of the **H.M. Gartley 222** pattern (*Profits in the Stock Market*, 1935, page 222, Figure 27; Dr. David Paul's 3-wave pullback and Wyckoff comparison) across Vertex's Core 7 ETFs (`SPY, QQQ, DIA, IWM, GLD, SLV, USO`) on real IBKR 5-minute RTH `TRADES` bars resampled causally to Daily (`1D`) and Hourly (`H1`) bars (2004–2026) with measured IBKR `BID_ASK` spreads.

Research only: this study places no orders, writes nothing to PostgreSQL, and grants no trading or deployment authority.

## Strategy Arms and Ablations

- **Variant A (`A_gartley_cont` / `A_gartley_strict`):** Strictly causal impulse thrust `X -> A` (`>= 2.0 ATR`) followed by a 3-wave corrective pullback `A -> B -> C -> D` staying inside `X -> A` (Long and symmetric Short). Entry strictly at `confirm_idx + 1` open after pivot `D` confirms. Stop beyond `X` (or `D` in ablation); target `2R`, `3R`, or prior extreme `A`.
- **Variant B (`B_fig27_rev`):** Exact Figure 27 bearish reversal (`SELL SHORT` with stops above `B`) and symmetric bullish mirror: trend `A -> B`, sharp break `B -> C`, and a 3-wave secondary counter-trend rally/pullback `r1 -> r2 -> r3` failing strictly before `B`.
- **Variant C1 (`C1_one_wave`):** Single-wave pullback ablation (`X -> A -> B`, no 3-wave ABC filter) to test whether the 3-wave requirement adds out-of-sample expectancy.
- **Variant C2 (`C2_wyckoff`):** Causal Wyckoff spring (Long) and upthrust (Short) sweeping a prior confirmed swing extreme and closing back inside within 1–3 bars.

## Causality and Cost Rules

- Online bar-by-bar pivot stream (`CausalPivotStream`) with proven prefix invariance across both non-repainting fractal (`k=3` Daily, `k=5` H1) and ATR-reversal (`1.5x` / `2.0x ATR(14)`) modes.
- Conservative intrabar ordering: stop-loss checked strictly before take-profit; overnight gaps beyond stop fill at the worse bar open (`sl_gap`).
- Split discontinuity protection (`IWM` 2005-06-10 unadjusted 2:1 split): resets ATR and pivot state and exits open positions prior to the split.
- Measured per-ticker IBKR `BID_ASK` spread + `0.25 bps/side` slippage (stressed at `1x`, `2x`, `3x`).
- Defined-risk options-twin translation under standing owner rules (options-only, `<= 2% NLV` max loss, losers closed at `3 DTE`, modeled Black-Scholes with prior-day historical IV indices, put skew, per-ticker option half-spreads, and `$0.65`/contract IBKR Pro commission).

## Verdict (2004–2026 IBKR History, OOS 2017–2026)

**REJECT.** All six preregistered Vertex promotion gates fail:

- Daily `A_gartley_cont` (Both, `2R`): OOS Sharpe `-0.08`, PF `0.92`, `N=80`, WF folds `PF > 1` = `33.3%`, DSR `0.1%`.
- Hourly `A_gartley_cont` (Both, `2R`): OOS Sharpe `-0.20`, PF `0.94`, `N=385`, WF folds `PF > 1` = `38.9%`, DSR `0.0%`.
- Figure 27 Bearish Reversal (`B_fig27_short_2R`): Daily OOS Sharpe `-0.15` (2024–2026 `-1.34`), Hourly OOS Sharpe `-0.57` (6/7 markets negative).
- The 3-wave filter cuts Daily Long trade count by 83% (`292 -> 50`) and degrades OOS Sharpe (`+1.01 -> +0.10`), while long-only gains trace to secular 2017–2026 beta (IS 2004–2016 was `-0.15` Sharpe).
- Wyckoff ablation (`C2_wyckoff`): Daily OOS Sharpe `-0.60`, Hourly `-0.24`.
- Defined-risk options-twin fails across two-sided Daily (`-0.23` Sharpe at `1x` spread, `-0.41` at `2x`), Figure 27 Short (`-0.35`), and Hourly 14-DTE (`-1.40` Sharpe, `12.7%` friction of debit).

## Commands

```bash
uv run --project services/research --extra test pytest research/backtests/gartley-222/test_backtest.py -v
uv run --project services/research python research/backtests/gartley-222/backtest.py
```
