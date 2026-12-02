# 03 — Monte Carlo, Drawdowns & Quit Rules

A backtest max drawdown is only one historical ordering of trades. Live trading will experience different sequences, volatility clusters, and losing streaks.

## 1. Three Monte Carlo Methods

| Method | How It Works | What It Tests | Limitation |
| --- | --- | --- | --- |
| **Trade reshuffling** | Randomly permute trade P&L 1,000–10,000 times without replacement | Sequence risk and drawdown distribution under i.i.d. trades | Breaks autocorrelation and volatility clustering |
| **Block / Stationary bootstrap** | Resample contiguous blocks of returns (geometric block length `round(n^(1/3))`, Politis & Romano 1994) | Preserves losing streaks and volatility clustering | Cannot detect look-ahead or parameter overfitting |
| **Perturbation Monte Carlo** | Add small noise to entry/exit prices and nudge parameter settings across runs | Tests fragility to fills and parameter cliffs | Requires re-running strategy logic, not just trade lists |

Always size a strategy for the **95th percentile Monte Carlo drawdown**, not the single historical backtest drawdown. In typical reshuffles, the 95th percentile drawdown can be roughly 2x the historical backtest drawdown.

## 2. Drawdown Depth, Duration & Quality Ratios

- **Peak-to-trough definition**: always measure drawdown from the running equity peak (`(peak - trough) / peak`), not from starting capital.
- **Duration under water**: two strategies with identical +93% return and 15% max drawdown can have very different livability if one recovers in 2 weeks and the other stays underwater for 9 months.
- **Ulcer Index**: measures both drawdown depth and time spent below the prior equity peak (`sqrt(mean(D_t^2))` where `D_t` is percent drawdown at bar `t`). Lower is better.
- **Calmar Ratio**: `CAGR / MaxDrawdown`. Always use compound annual growth rate (CAGR), never simple average annual return, because volatility drag reduces compounding (for example, `+60%, -30%, +40%, -20%` averages `+12.5%` but compounds at `+5.83%`).

## 3. Expected Losing Streaks

Normal variance produces long losing streaks even for profitable strategies:

- A 40% win-rate, 2R strategy routinely experiences 9 consecutive losses in a typical year.
- A 60% win-rate strategy has roughly a 70% probability of hitting 6 consecutive losses within 500 trades.

Compute the expected maximum losing streak distribution from Monte Carlo before deploying so normal variance is not mistaken for a broken edge.

## 4. Pre-Committed Live Quit Rules

Define stop-trading thresholds **before** going live, anchored to the Monte Carlo drawdown distribution:

1. **Warning threshold (p95 drawdown)**: trigger a full diagnostic review (split losses by regime, time of day, and fill slippage) before altering rules.
2. **Hard stop / pause-new-risk threshold (p99 drawdown)**: pause new risk when live drawdown breaches the 99th percentile simulated drawdown, as this strongly indicates regime shift or edge decay.
3. **Crash stress testing**: replay historical market crashes in-sample and reserve at least one crash period unseen to verify tail survival.
4. **Diversification check**: combining two uncorrelated strategies at half size each can cut portfolio max drawdown roughly in half compared to running one at full size.

## Vertex Implementation Status

- **Live today**: Politis-Romano stationary bootstrap (1,000 resamples), trade-level reshuffle/block-bootstrap `maxDrawdown.p95` and `riskOfRuin`, `longestUnderwaterMs` / `avgRecoveryMs`, and `calmar` in `packages/api/src/backtest-analytics.ts`; rolling `max_drawdown` in `services/research/analytics/ports.py`.
- **Planned**: `p99` drawdown percentile, Ulcer Index, simulated underwater-duration percentiles, and pre-committed quit-rule output (tracked in [kwaant-validation-score-re.md](../../specs/research/kwaant-validation-score-re.md)).
