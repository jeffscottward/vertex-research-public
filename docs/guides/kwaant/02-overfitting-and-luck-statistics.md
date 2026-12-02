# 02 — Overfitting & Luck Statistics

Testing many parameter combinations guarantees that some variants will look profitable by chance alone. Vertex evaluates every candidate against its full trial history, not its best-looking equity curve.

## 1. Multiple-Testing Haircuts

- **Trial-count inflation**: testing 200 to 500 random-entry variants over 4 years routinely produces a best Sharpe ratio near 1.5–1.7 by luck alone (`@kwaant` illustrative simulations).
- **Effective trials**: near-duplicate settings (for example, a 20-day vs. 21-day moving average) are correlated, so the effective number of independent trials `N_eff` is lower than the raw trial count `N`. Always log every variant tested so Vertex can compute conservative haircuts.
- **p-value trap**: a single-test `p = 0.01` is not strong evidence after 100 trials. Use Benjamini-Hochberg FDR (`q <= 0.05`) and Deflated Sharpe Ratio (DSR) across the full trial ledger.

## 2. Core Statistical Metrics

| Metric | What It Measures | Practical Threshold / Rule of Thumb | Vertex Status |
| --- | --- | --- | --- |
| **Sharpe Ratio** | Excess return per unit of total volatility | `< 1.0` weak; `1.0–2.0` realistic live; `> 3.0` in a backtest is suspicious and warrants a leakage audit | Live (`backtest-analytics.ts`) |
| **Sortino Ratio** | Excess return per unit of downside volatility | Distinguishes upside-skewed winners from downside-tail strategies with identical Sharpe | Live (`backtest-analytics.ts`) |
| **PSR** | Probability that true Sharpe exceeds benchmark `SR_0` (usually 0), adjusting for sample length, skew, and kurtosis | Range `0` to `1`; require `PSR >= 0.95` for single-trial confidence | Live (`N = 1` case of DSR) |
| **DSR** | Probability that true Sharpe exceeds the expected maximum Sharpe from `N` trials (Bailey & López de Prado, 2014) | Require `DSR >= 0.95` across all logged trials | Live (`backtest-analytics.ts` + `optimizer.py`) |
| **PBO (CSCV)** | Probability that the in-sample best variant ranks below the median out-of-sample across `S = 16` blocks (12,870 splits) | Require `PBO <= 0.25` (flag `> 0.50` as overfit) | Live (`services/research/backtesting/optimizer.py` + `optimizations.ts`) |
| **Student t-stat** | `t = (mean / std) * sqrt(n)` (trade P&L or per-period equity returns) | Compare alongside stationary bootstrap p-value because returns cluster | Live on per-period equity returns (`quant-significance.ts`) |
| **Monkey Test** | Randomize entry timestamps 1,000 times while keeping stops, targets, filters, and trade count fixed | Strategy must beat at least 950 of 1,000 random-entry runs (`>= 95th` percentile) | Live (`quant-monkey-test.ts` + `POST /monkey-test/run`; [monkey-test.md](../../monkey-test.md)) |

## 3. Parameter Stability Plateaus

A real edge sits on a **plateau** where nearby parameter values also remain profitable. A lone profitable spike surrounded by losing neighbors is curve-fit noise.

- **Judge the neighborhood median, not the peak**: evaluate the median Sharpe or expectancy across a ±10% to ±20% parameter grid around the candidate (live plateau ranking and isolated-spike flagging in `packages/api/src/backtest-sweep-grid.ts`).
- **Cross-market sanity check**: where applicable, test the same logic with volatility-scaled stops across related instruments to verify the edge is not an artifact of one symbol's history.
- **Start-date sensitivity**: shift the backtest start date by 1–3 months across multiple offsets. Large swings in total return indicate path-dependent luck rather than a stationary edge.

## 4. Minimum Sample Size

- Small samples mislead: over 50 trades, roughly 1 in 10 zero-edge strategies achieves a 60%+ win rate by chance.
- Required trade count scales inversely with squared effect size: detecting a small edge requires hundreds of trades, not dozens.
- Metric priority: rank candidates by **DSR**, **PBO**, **parameter plateau stability**, and **sealed out-of-sample holdout** — never by total profit, win rate, or profit factor alone.
