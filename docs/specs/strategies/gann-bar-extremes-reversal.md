# Gann Bar-Extremes Reversal (Highest-Bar Low / Lowest-Bar High)

- **Slug:** `gann-bar-extremes-reversal`
- **Status:** `rejected` (research only; never armed, never live-order enabled)
- **Origin:** Owner request (owner Discord message (private)) evaluating Instagram reel `De9W58xtMNw` (`@tailwindtrades`: short on close below the lowest tick of the highest bar, plus symmetric long on close above the highest tick of the lowest bar) across Vertex Research's canonical Core 7 markets.
- **Full Study & Reproducible Runner:** `research/backtests/gann-bar-extremes/results.md`, `research/backtests/gann-bar-extremes/report.html`, and `research/backtests/gann-bar-extremes/run.py` (using `services/research/strategies/gann_bar_extremes/`).

## Verdict: REJECT (Fails Underlying, Intraday, Multiple-Testing & Options-Twin Gates)

- **Headline short setup (`lowest tick of highest bar`):** **Fails on 7/7 markets.** Across 26 years of daily Core 7 continuous futures (`ES=F, NQ=F, YM=F, RTY=F, GC=F, SI=F, CL=F`, 2,103 trades, fixed 1:3 RR, 2 bps/side friction), Short averages **-0.111 R** expectancy and **-0.25 Sharpe** (IS **-0.22** / OOS **-0.31**; prior-swing TP **-0.30 Sharpe**). On Core 7 ETF twins (`SPY, QQQ, DIA, IWM, GLD, SLV, USO`), Short averages **-0.32 Sharpe**; on 60m intraday futures (730d, 3,696 trades), **-0.93 Sharpe**.
- **Combined (short + long) setup:** Averages **+0.01 Sharpe** on daily futures (`fixed_3r`; **-0.05** `prior_swing`), **-0.10 Sharpe** on daily ETF twins, **+0.12 Sharpe** in anchored 4-fold walk-forward OOS (with causal warmup), and **-0.84 Sharpe** on 60m intraday futures.
- **Symmetric long-only residual (`highest tick of lowest bar`):** Positive on daily futures (**+0.32 Sharpe**, **+0.153 R** across 1,779 trades; anchored 4-fold WF OOS **+0.24 Sharpe**), but behaves as weak secular upward drift rather than timing alpha: ETF daily spot drops to **+0.16 Sharpe** (trailing passive Core 7 ETF Buy-and-Hold at **+0.40 Sharpe**), 60m intraday Long turns **negative (-0.07 Sharpe)**, and adding a +1-bar entry delay actually raises ETF Long Sharpe (**+0.16 -> +0.27**).
- **Multiple-testing haircut (same-frequency families):** Computed strictly within matched bar-frequency families, the highest Bailey & Lopez de Prado (2014) Deflated Sharpe Ratio is **51.1%** across 84 daily trials and **18.4%** across 21 60m intraday trials (Vertex gate: **>= 95%**).
- **Defined-risk options-twin translation (Core 7 ETFs, MODELED Black-Scholes, daily MTM):** Under standing owner rules (options-only, hard `<= 2% NLV` max-loss gate, losers closed 3 trading days before contractual expiry, no naked shorts), Long-only 50Δ/25Δ vertical debit spreads average **-1.68% CAGR / -0.44 Sharpe / -39.8% MaxDD** (16.1% average round-trip friction on entry debit), Long-only 60Δ ITM options average **-0.81% CAGR / -0.18 Sharpe / -30.4% MaxDD** (162 trades skipped by the 2% single-contract cap), and Combined debit spreads average **-0.75 Sharpe**.

## Causal Rules Tested

1. **Universe:** Core 7 canonical futures (`ES=F, NQ=F, YM=F, RTY=F, GC=F, SI=F, CL=F`) and Core 7 ETF twins (`SPY, QQQ, DIA, IWM, GLD, SLV, USO`) from `packages/shared/src/universes/index.ts`.
2. **Short trigger:** Identify highest-high bar `h_idx` in strictly backward window `[t - 10, t - 1]` with `close[h_idx] > SMA(20)[h_idx]`, mark `trigger = low[h_idx]`, require all intermediate bars `(h_idx, t)` to close `>= trigger`, and trigger on the **first** bar `t` with `close[t] < trigger` (wicks ignored). Enter short at `open[t + 1]`; stop at `high[h_idx] + 5 bps`.
3. **Symmetric long trigger:** Exact mirror around lowest-low bar `l_idx` (`close[l_idx] < SMA(20)[l_idx]`, `trigger = high[l_idx]`, first `close[t] > trigger`, enter long at `open[t + 1]`, stop at `low[l_idx] - 5 bps`).
4. **Exits:** Compared both `fixed_3r` (reel chart graphic `RR 1:3`) and causal `prior_swing` (prior 20-bar low/high strictly before the extreme bar), with `max_hold_bars = 20` base plus `{10, 20, 40, None}` sensitivity, causal warmup on OOS splits, and conservative same-bar stop-before-TP tie-breaking.

## Pathway to Proof (Required to Revisit)

1. Isolate a non-beta directional hypothesis (positive OOS Sharpe `>= 0.50` net of 2x costs on ETF twins AND positive detrended/intraday alpha; drop the structurally negative short leg).
2. Clear Bailey & Lopez de Prado DSR `>= 0.95` and Benjamini-Hochberg `q <= 0.05` across all tested variants, plus anchored walk-forward OOS stability.
3. Replay on measured historical OPRA option chains under the hard `<= 2% NLV` cap and 3-DTE loser exit rule.
4. Complete 30+ trading days of paper-forward validation before any owner arming discussion.
