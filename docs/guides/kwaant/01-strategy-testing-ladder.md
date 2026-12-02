# 01 — Strategy Testing Ladder & Sealed Final Test

A backtest is the starting point of strategy review, not proof of an edge. Every Vertex research candidate must pass a fixed testing ladder before it is considered for paper or live evaluation.

## 1. Define Exact Rules Before Testing

Every strategy specification must state five explicit parts before any backtest runs:

1. **Entry**: exact trigger condition and bar timing (signal bar vs. execution bar).
2. **Stop**: exact invalidation or defined-risk option structure max loss.
3. **Target / Exit**: profit target, time exit, or expiry exit rule.
4. **Size**: fixed risk unit for signal validation, separate from compounding.
5. **No-trade filter**: explicit sessions, regimes, or conditions where the strategy stays flat.

If any rule is vague (for example, "enter after a strong candle"), write each concrete interpretation as a separate trial and record every trial in the Vertex trial ledger. Visual chart scrolling is not a test.

## 2. The Five-Step Validation Ladder

Run each stage in order. Expect reported return to shrink at every step.

| Step | Action | Failure Condition |
| --- | --- | --- |
| 1. Exact rules + multi-year history | Run the frozen specification across multiple market cycles at fixed size. | Insufficient trade count or negative gross expectancy. |
| 2. Real costs + cost stress | Apply realistic commissions, spread, and slippage; then stress at 1.5x and 2x costs. | Edge disappears at 1.5x–2x realistic costs. |
| 3. Out-of-sample & walk-forward | Tune on an in-sample window, test on the next unseen window, roll forward, and stitch only the unseen windows. | Walk-forward efficiency (`WFE = annualized OOS return / annualized IS return`) collapses or turns negative. |
| 4. Robustness & luck battery | Run DSR/PSR, PBO, parameter-stability plateau checks, Monte Carlo drawdowns, and regime splits. | Fails multiple-testing bar, sits on a parameter spike, or breaks in normal regimes. |
| 5. Sealed final test | Unlock the reserved final 2-year holdout window once and run the frozen ruleset a single time. | Fails unseen holdout; never tweak and retest on the sealed window. |

## 3. Separate Signal Validation from Risk Simulation

Run validation in two distinct phases:

1. **Signal validation (fixed size)**: test every trade at a constant dollar or R risk unit. This prevents compounding from hiding a decaying edge.
2. **Risk simulation (compounding & margin)**: apply position sizing, portfolio caps, and margin/collateral constraints only after the fixed-size signal passes the ladder.

## 4. Sealed Final Holdout Rule

Reserve the final 2 years of history before writing or tuning any rule.

- **One-shot unlock**: evaluate the frozen candidate on the sealed window exactly once.
- **No peeking**: if you inspect sealed-window losses, adjust a parameter, and rerun, that window becomes in-sample training data and is no longer a valid holdout.
- **Purged and embargoed splits**: when trades span multiple bars (such as multi-day options spreads), purge overlapping training observations around split boundaries and apply an embargo gap so label leakage does not inflate out-of-sample scores.

## 5. Hypothesis-Driven Iteration

Only add a filter when you can state a clear market mechanism for why the strategy loses in that condition, test the filter on unseen data, and verify that trade count remains large enough for statistical power. Stop iterating when improvements come only from cutting a few known historical losers.

## Vertex Implementation Status

- **Live today**: trial-ledger DSR (`packages/api/src/backtest-analytics.ts`), walk-forward fold trial counting (`services/research/backtesting/optimizer.py`), and deterministic seeded resampling (`docs/backtest-statistics.md`).
- **Planned**: cryptographic/audit-logged sealed-holdout guard in the trial ledger (tracked in [kwaant-validation-score-re.md](../../specs/research/kwaant-validation-score-re.md)).
