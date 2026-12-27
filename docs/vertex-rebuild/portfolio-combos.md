# Portfolio combos

Updated: 2026-10-23. Research and paper use only. Nothing in this feature creates, routes or simulates broker orders. A combination is a screening result; it does not authorize a trade.

## Purpose

An operator combines up to 12 finished backtest runs on one shared deposit. Each run is a slot with a weight (0 to 1; the weights may add up to at most 1). The page shows the combined equity curve, CAGR, Sharpe, maximal drawdown, drawdown overlap, the return correlation matrix, a diversification check and a verdict per slot.

## Parts

| Part | File |
| --- | --- |
| oRPC procedure `backtestRuns.combine` (operator-only, not callable by read keys) | `packages/api/src/contracts/backtest-runs.ts`, `packages/api/src/server/backtest-runs.ts` |
| Calculation (pure) | `packages/api/src/portfolio-combination.ts`, `packages/api/src/portfolio-edge.ts` |
| Page `/portfolio-combos` | `apps/web/src/app/(portal)/portfolio-combos/`, `apps/web/src/components/portal/portfolio-combos-workspace.tsx` |

Nothing is stored. The procedure reads the runs and calculates the result for each request.

## Revision pin

A backtest run is immutable after it finishes: its spec, strategy snapshot, strategy revision (SHA-256) and report do not change. Each slot can send `expectedRevision`. When it differs from the run's `strategyRevision`, the procedure rejects the request (`BAD_REQUEST`). The page always sends the revision that it listed. Each result slot returns `runId`, `strategyRevision`, `engineVersion` and the bar `seriesSha256`, so a result names exactly what it combined. Only runs with status `succeeded` can be combined.

## Calculation

- Slot money: allocation = deposit x weight. Cash = deposit - sum of allocations; cash does not change.
- Slot path: the run's equity divided by the run's initial capital (a ratio that starts at 1). The time axis is the union of all slot equity points (the stored chart series, at most 2,000 points per run). Before its first point a slot stays at ratio 1; after its last point it keeps its last ratio.
- Combined equity at each time = cash + sum of (allocation x slot ratio). Slot P&L = allocation x (final ratio - 1), so final combined equity = deposit + sum of slot P&L.
- Slot statistics (full period and recent window) use only that run's own equity points. Correlation and pairwise drawdown overlap use only the dates both runs of the pair cover (no correlation and 0 overlap when they share no dates). Combined statistics and the joint drawdown share use the shared time axis.
- CAGR uses calendar time (365.25-day years). Sharpe is annualized from per-point returns with risk-free rate 0: mean / sample standard deviation x sqrt(returns per year). Maximal drawdown is the largest fall from a running peak, in percent of that peak.
- Correlation: Pearson correlation of returns for each pair of slots, on the time grid of the next section. The answer also has the number of returns behind each cell. A flat slot has no correlation; the cell states why.
- Drawdown overlap: for each pair, the share of time points where both slots are below their own running peak. The joint drawdown share is the share of time points where two or more slots are below their peak at the same time.
- Diversification check, on the invested part only (cash removed): volatility ratio = weighted average of slot volatilities / volatility of the invested sum. The combination is "diversified" when it has two or more slots, the volatility ratio is above 1, and the maximal drawdown of the invested sum is not larger than the weighted average of the slot maximal drawdowns.

## Time grid for comparisons

A run stores at most 2,000 equity points. Two long runs that stored different days never move on the same row when their dates are merged, so their correlation would read near 0. `packages/api/src/portfolio-edge.ts` therefore puts the runs on one grid first:

| Grid | When | Precision |
| --- | --- | --- |
| Shared times (`shared-dates`) | The runs share at least 90% of the times of the run with the fewest points | Exact |
| Month ends (`month-end`) | Otherwise. Fewer than 12 monthly returns give no correlation, combined Sharpe ratio or volatility ratio. | Each value is the last one known at the month end, so it can be some days old. SPY against itself, stored as in the 11 strategy runs of 2026-12-25, reads 0.88 to 1.00 instead of 1. |

A run of more than 2,000 daily bars stores the last bar of each UTC week (Monday to Sunday) since 2026-12-25 (`equityIndexes` in `packages/api/src/backtest-run-report.ts`). Such runs share their days. Older long runs stored every n-th bar from their own start; run the backtest again to compare them exactly.

When two slots of a combination do not share days, the combined Sharpe ratio and the volatility ratio also use month-end values. When all slots share times, both numbers use the times that every running slot stored, so a weekly and a daily run are compared weekly. Equity, drawdown and P&L always use all points.

## What each run adds

A run is worth adding only when its return is different from the market and from the other runs. The page answers this with least squares regressions of the run's returns:

| Column | Meaning |
| --- | --- |
| Beta to SPY | How much the run moves when SPY, an S&P 500 fund, moves by 1 |
| Alpha per year against SPY | Return per year that SPY does not explain, with its t-statistic |
| Alpha per year beyond SPY and the other runs | The same with SPY and the rest in one regression. The rest is the weighted sum of the other slots with a weight above 0 (buy and hold). |
| Mean return in the worst 10% of SPY periods | The run's mean return, and SPY's own, in the periods with the lowest SPY returns |

The result uses the regression on SPY and the rest together. A run that is only a blend of the two can have alpha against each alone. Without another weighted slot, the result uses the regression on SPY. The first rule that applies counts:

| Result | Rule |
| --- | --- |
| Not enough data | No SPY prices, different stored days, fewer than 60 returns or 3 years, or a series that never moves |
| No edge | Alpha is 0 or below |
| Passes screen | Alpha is above 0 and t is at least 3 |
| Unproven | Alpha is above 0 and t is below 3 |

- The bar is t of 3, not the usual 2, because strategies are picked from many trials ([Harvey, Liu and Zhu, 2016](https://doi.org/10.1093/rfs/hhv059)). Earlier trials are not counted; the deflated Sharpe ratio on the backtest page does that.
- Month-end values lower the beta to the other runs and move the missing part into alpha. A copy of another run would then look like new return, so there is no result on that grid.
- Set a weight to 0 to test a run as a candidate against the current mix.
- Two runs that are nearly the same both read "No edge" or "Unproven", because each explains the other. Remove one and read the other again.
- SPY closes leave dividends out, like the engine bars, and the risk-free rate is 0. For a run that is fully invested in shares or bonds, missing dividends and interest can move alpha by a few percentage points per year.
- The backtest detail pages show the comparison with SPY alone for one run ([backtest-runs.md](backtest-runs.md#against-spy)).
- "Strategy runs" selects the newest finished run of each strategy, at most 12.

## Verdict per slot

The recent window is the last 25% of the run's own equity points. Each slot's recent-window Sharpe and maximal drawdown are compared with its full-period values.

| Verdict | Rule |
| --- | --- |
| Insufficient | Fewer than 10 returns in the recent window. |
| Degrading | Full-period Sharpe is positive and the recent Sharpe is missing or below 0.5 x the full-period Sharpe; or the full-period Sharpe is not positive and the recent return is negative; or the recent maximal drawdown is above 1.5 x the full-period maximal drawdown. |
| Robust | None of the degrading conditions apply. |

The page shows the reason as text below the verdict, and the first 12 characters of the pinned revision below the slot name. The correlation and overlap matrix uses the slot numbers of the Slots table.

## Limits

- The equity series of a run has at most 2,000 points, so statistics are on that sampled series, not every bar. A run of more than 2,000 daily bars has weekly points.
- Slots with different bar timeframes are combined on the union time axis with forward fill; this lowers the measured volatility of the coarser slot.
- No rebalancing: each slot keeps its allocation for the whole period.
