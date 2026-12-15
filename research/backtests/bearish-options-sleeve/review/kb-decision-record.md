# Trading KB Decision Record — Bearish / Downtrend Defined-Risk Options Sleeve

**Date:** 2026-12-15  
**Card:** `vertex-bearish-options-sleeve-backtest`  
**Method:** Neutral research consultation against live `kb-chat` trading agents (`127.0.0.1:8787`) plus local `_master-rules/rules.jsonl` and `kwaant` / `5etf-core-options-funnel` references. KB answers are research context only and never authorize a trade.

## Neutral Question Asked

> We are designing a defined-risk bearish/downtrend options sleeve on liquid SPY and QQQ chains (put debit verticals vs defined-width bear call spreads; <=2% max loss; losers closed 3 trading days before expiry; winners closed by expiry day). Compare: (1) entering on relief bounces toward the 10-20 EMA inside a downtrend (below 50/200 SMA) vs (2) systematic macro-regime + vol-zone debit vertical funnel vs (3) profit-taking at 50-65% of max gain vs holding winners to expiry. What entry trigger, DTE, delta/width, profit-take rule, and N_eff-aware DSR / validation gates do your sources support?

## Recorded KB Answers & Sources

| KB / Source | Key Sourced Guidance | Gaps Noted by KB | Design Decision Taken |
| --- | --- | --- | --- |
| `DefineYourRisk Instagram` (`kb-define-your-risk-instagram-df06816f4d05`, `normalized/De4151GNHfD.md`) | Decide in strict order: (1) view (direction, vol vs realized movement, timeframe), (2) max dollar loss, (3) defined-risk strategy; "no trade" is a valid result. Also (`DYAX4wcxfBQ.md`): avoid inefficient 70-delta long options. | No specific rule on 10–20 EMA bounce, 50–65% profit-take, or DSR. | Size strictly from `<= 2%` defined max loss first; compare put debit (`0.50/0.25 Δ`) vs bear call credit (`0.25/0.10 Δ`) by vol regime; accept 0-pass / no-trade verdict if gates fail. |
| `Breadth Washouts, Dealer Gamma, and Inverted IV` (`kb-breadth-gamma-iv-5739f784fddf`, `inverted-iv.md`, `breadth-washouts.md`) | Use debit verticals instead of single-leg options, especially when `VIX/VIX3M > 1.0`, to cut vega/IV-crush risk and lower breakeven; never sell naked short vol into inverted vol; 60–90 DTE cuts retest timing risk; check exact indicator formulas before comparing hit rates. | No specific rule on EMA bounce, bear call spread, or `N_eff`. | Use two-leg defined-risk verticals only; include both 45 DTE (relief-bounce) and 60 DTE (Funnel Stage A) arms; tighten short delta (`0.35 Δ`) and cap heat at `4%` when `VIX/VIX3M >= 1.0`. |
| `Kwaant` (`kb-kwaant-24c01c9c128f`, `raw/ig-DfDRSlupUui.md`, `concepts/costs-fills-and-data.md`, `concepts/overfitting-and-luck-statistics.md`) | Costs erase reported edges (overnight S&P went `+717%` gross to `-32%` after spread crossing); touch fills are optimistic; near-duplicate variants are correlated so effective trials `N_eff < N_raw`; deflated Sharpe, nearby stability, and unseen OOS tests matter more than win rate. | No options-specific EMA bounce or 50–65% rule. | Model per-leg measured half-spreads + commissions on entry and early/ITM exits, run 2x cost stress + `16.7%` thin-spread counterfactual, compute both `N_eff` (eigenvalue participation ratio) and raw DSR, and require 3 non-overlapping anchored OOS folds. |
| `_master-rules/rules.jsonl` (`bridgingcycles-instagram:options_structure:4`, `matteo-conti:regime:2`, `imre-gams:regime:6`, `lars-schmeldtenkopf:risk:4`) | Express capped-upside views with defined-risk sold calls (negative delta, positive theta, negative vega) rather than bought puts that require a crash; hold separate downtrend strategies instead of forcing bull sleeves; play downside only below 20/50/200 SMAs (a bare 200-SMA break alone is weak R/R). | — | Test relief-bounce bear call credit spreads alongside relief-bounce put debit spreads and Funnel Stage A put debits on liquid `SPY`/`QQQ`. |

## Pathway to Proving the Strategy

1. **Historical Research Gate (this job):** Pass all 6 quantitative gates (`G3` trades `>= 30`, `G4` full & OOS Sharpe `>= 0.50`, `G5` `N_eff` DSR `>= 0.95`, `G6` MC `P(profit) >= 0.80` & `drawdownP5 >= -35%`, `G7` MaxDD `>= -25%` & Sharpe `>` always-on baseline, `G8` 2x cost stress Sharpe `> 0` & positive in `>= 2/3` major bear regimes) with NautilusTrader `1e-6` parity.
2. **Evidence Still Missing After Modeled Backtest:** Multi-year historical OPRA option-chain replay (current backtest uses BSM + 20-day measured spreads & wing skews) and paper-forward rehearsal on live IBKR quotes.
3. **Owner Gate Before Live:** Explicit owner arming and risk-budget decision after real-chain & paper verification.
