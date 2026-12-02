# Vertex Research Guides: Strategy Validation (Kwaant Corpus)

These guides distill practical strategy-validation rules extracted from the public `@kwaant` educational corpus (131 public posts captured 2026-11-29) and map each rule to Vertex Research's existing statistical engine and standing risk controls.

All numeric examples from `@kwaant` are educational illustrations, not verified live results or trading advice. Research output never authorizes a live order, arming change, or risk-cap change.

## Guides

| Guide | Topic | Primary Vertex Mapping |
| --- | --- | --- |
| [01 — Strategy Testing Ladder](01-strategy-testing-ladder.md) | Exact rules, OOS splits, walk-forward efficiency, sealed 2-year final test | `docs/backtest-statistics.md`, `services/research/backtesting/optimizer.py` |
| [02 — Overfitting & Luck Statistics](02-overfitting-and-luck-statistics.md) | DSR, PSR, PBO, trial-count haircutting, parameter plateaus, sample size | `packages/api/src/backtest-analytics.ts`, `packages/db/src/server/repositories.ts` (`trialLedger`) |
| [03 — Monte Carlo, Drawdowns & Quit Rules](03-monte-carlo-drawdowns-and-quit-rules.md) | Trade reshuffling, block bootstrap, p95/p99 drawdowns, Ulcer, Calmar, live quit rules | `packages/api/src/backtest-analytics.ts` (stationary bootstrap), `services/research/analytics/ports.py` |
| [04 — Execution Costs, Fills & Data Pitfalls](04-execution-costs-fills-and-data.md) | Cost stress (1.5x/2x), trade-through limit fills, look-ahead, 1-bar delay, concentration | `packages/api/src/agent-rating-placebo.ts`, `docs/golden-battery/README.md` |
| [05 — Position Sizing, Ruin & Regimes](05-position-sizing-ruin-and-regimes.md) | Fractional Kelly, risk of ruin, forced flows, regime splits, Vertex options-only caps | Standing Vertex risk gates (options-only defined risk, 2% max loss, 6% LEAPS / 2% shorter cap) |

## Related Specifications

- [Reverse-Engineered Kwaant Validation Score Specification](../../specs/research/kwaant-validation-score-re.md): transparent mathematical reconstruction of composite robustness grading, PBO, plateau scoring, and ruin/pass-odds estimation, mapped to Vertex ports.
- [Backtest Statistics](../../backtest-statistics.md): live Vertex implementation of Student t-test, Politis-Romano stationary bootstrap, DSR, Benjamini-Hochberg FDR, Ljung-Box, GARCH(1,1), and shuffled-rating placebo.
