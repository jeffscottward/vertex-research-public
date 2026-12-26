# Design Plan: Correct Correlations and an Edge Test on Portfolio Combos

![Before and after: two samples of the same S&P 500 series read as unrelated before, and as nearly identical after](./before-after.svg)

- **Card:** `vertex-reel-dhyxbn0jxxx`
- **Date:** 2026-12-25
- **Status:** implemented; review findings are in [goldfish_review_report.md](./goldfish_review_report.md)
- **Source:** public Instagram reel `DhYxbn0JxXx` (Odds on Open, "The real value of uncorrelated returns")

## Problem Statement

The reel makes one practical point. A strategy that makes money is not enough. Its return must differ from the market return that the owner can buy cheaply (beta), and from the strategies that the owner already runs.

Portfolio Combos (`/portfolio-combos`) is the Vertex page that compares finished backtest runs. It has two problems with this question:

1. **The correlation is wrong for long runs.** A stored run keeps at most 2,000 equity points. A run of 33 years therefore keeps about one point per five trading days. Two runs with different start dates keep different days. The page puts both runs on the union of their dates and fills the gaps with the last value. The two series then almost never move on the same row, so the correlation goes toward 0.
2. **The page does not compare a run with the S&P 500 or with the rest of the combination.** It cannot answer "is this only beta?" or "does this add anything?".

Measured on the 11 finished strategy runs in production (2026-12-25, read-only query, 185 to 405 months per pair):

| Check | Page today | Month-end returns |
| --- | --- | --- |
| S&P 500 fund SPY against itself, on the sample days of two different runs (the true answer is 1) | -0.003 (worst pair) | 0.88 (worst pair) |
| 10-month trend against momentum rotation | 0.00 | 0.72 |
| Mean of the 55 pairs | 0.10 | 0.31 |

The page therefore shows "uncorrelated" for strategies that move together.

## Terms

| Term | Meaning |
| --- | --- |
| Run, slot | A run is one finished backtest. A slot is a run with a weight in a combination. |
| SPY | An S&P 500 fund. It is the benchmark. |
| Beta | How much a run moves when SPY moves by 1. |
| Alpha | The part of the return that the regression does not explain, per year. |
| The rest | The weighted sum of the other slots with a weight above 0. |
| Edge result | The new label per slot. The existing robust or degrading verdict compares a run with its own past and does not change. |

## Goals and Non-Goals

### Goals

- Show a correlation that is correct within the limits of the stored data, with the number of returns behind it.
- Show, for each run in a combination, its beta and alpha against SPY, and its alpha beyond SPY and the rest together.
- Show how each run did in the worst periods for SPY.
- Make the finished strategy runs selectable in one action.

### Non-Goals

- No order, arming, sizing, cap, gate or allocation change. The result is a research readout.
- No new table, service or stored result. No change to reports that are already stored.
- No change to the Autopilot gate.

## Method Decisions

Six trading knowledge bases answered one neutral question ([decision record](./kb-decision-record.md)).

| Question | Decision | Reason |
| --- | --- | --- |
| Which test? | One regression on SPY and the rest together. The alpha against SPY alone is shown for information. | Four knowledge bases support alpha against the market or a marginal Sharpe test in part. In simulations of the reviewers, a 50/50 blend of SPY and the rest passed two separate tests in 76% to 80% of cases. |
| Which t-statistic? | Ordinary least squares, bar at 3 | The residuals of the 11 production runs have an autocorrelation between -0.08 and 0.03, so a correction is not needed. The bar of 3 allows for many trials ([Harvey, Liu and Zhu, 2016](https://doi.org/10.1093/rfs/hhv059)). |
| Minimum sample | 60 returns and 3 years | No knowledge base gives a number. The repository uses 60 returns. The 3 years are a convention. |
| Crisis behavior | Mean return in the worst 10% of SPY periods | A correlation that is computed only on falling periods is biased by the selection ([Longin and Solnik, 2001](https://doi.org/10.1111/0022-1082.00340)). The mean avoids that bias. |
| Benchmark return | SPY close without dividends, risk-free rate 0 | The engine bars are also without dividends. A run that always holds SPY then has beta 1 and alpha 0. |

## Alternatives Considered

| Option | Benefit | Decision |
| --- | --- | --- |
| Store the last bar of each week in new long reports | All long runs share days, so every comparison is exact | Chosen for new reports |
| Month-end values | Works for reports that are already stored | Chosen for old reports, for correlation only. It lowers beta and raises alpha, so it gives no edge result. |
| Hayashi-Yoshida estimator | Correct correlation for different days | Rejected: it needs a special standard error for alpha, and weekly samples remove the cause |
| Use shared days at any share | Exact values | Rejected: some pairs of the production runs share only the last day |
| Store every daily value | Most precise | Rejected: a report of 33 years becomes about five times larger |
| Pairwise correlation cutoff | Simple | Rejected: it ignores the Sharpe ratio and overlap with several runs together |
| `benchmarkStats` or `pairStats` | Existing code | Not extended: both take one regressor and give no t-statistic. The new function reuses the 60-return minimum and the SPY constant. |

## Architecture

Stored runs and the stored SPY closes go into `backtestRuns.combine`. The procedure puts the series on one time grid, runs the regressions and returns the combination with one edge result per slot. The page shows it. Nothing is stored and no other system reads it. The procedure stays operator-only.

## User-Visible Behavior

1. The correlation table states how the returns were aligned and the smallest number of returns in a cell.
2. The combined Sharpe ratio and the volatility ratio of old long runs change, because they use month-end values too.
3. A new table, "What each run adds", shows per run: result, beta to SPY, alpha against SPY, alpha beyond SPY and the rest, and the mean return in the worst SPY periods beside SPY's own. Each alpha has its t-statistic, number of returns and years.
4. A new button, "Strategy runs", selects the newest finished run of each strategy with equal weights, at most 12. The page states how many it leaves out.

The first rule that applies counts:

| Edge result | Rule |
| --- | --- |
| Not enough data | No SPY prices, different stored days, too few returns or years, or a series that never moves. The page names the reason. |
| No edge | Alpha is 0 or below. |
| Passes screen | Alpha is above 0 and t is at least 3. |
| Unproven | Alpha is above 0 and t is below 3. |

Without another weighted slot, the result uses the regression on SPY alone.

## Risks and Mitigations

| Risk | Handling |
| --- | --- |
| Correlations of old long runs are up to about 0.12 too close to 0. | The page names the method. The 11 strategy runs are run again after the deploy. |
| A reader takes "Passes screen" as approval. | The table says that it is a screening result and does not authorize a trade. |
| Two nearly equal runs hide each other. | The documentation says so; the correlation table shows the pair. |
| Missing dividends and interest move alpha of fully invested runs. | Stated on the page and in the documentation. |
| Each combination reads up to 8,500 SPY rows. | The read is limited to the days of the runs. 11 runs take less than one second. |

## Detailed Implementation Plan

| Order | File | Change |
| --- | --- | --- |
| 1 | `packages/api/src/contracts/backtest-runs.ts` | Optional output fields `alignment`, `benchmark`, `correlationObservations`, `slots[].edge`; list input `latestPerStrategy`; slot limit 12 |
| 2 | `packages/api/src/portfolio-edge.ts` (new) | `alignSeries`, `sampleMonthEnds`, `regress`, `edgesFor`; a leaf module without imports from the combination |
| 3 | `packages/api/src/portfolio-combination.ts` | Use the grid for correlation, combined Sharpe and volatility ratio |
| 4 | `packages/api/src/backtest-run-report.ts` | `equityIndexes`: weekly equity points for runs of more than 2,000 daily bars |
| 5 | `packages/api/src/server/backtest-runs.ts`, `packages/db/src/server/backtest-runs.ts` | Load SPY; list the newest succeeded run of each strategy |
| 5a | `packages/api/src/quant-lab/quant-drift-stats.ts` | No distribution check between a weekly baseline and daily forward returns |
| 6 | `apps/web/src/components/portal/portfolio-combos-edge.tsx` (new), `portfolio-combos-workspace.tsx` | Table, alignment text, button |
| 7 | `docs/vertex-rebuild/portfolio-combos.md` | Method and limits |

Exact rules:

- Series share times when at least 90% of the times of the sparsest one are in all of them. The window runs from the latest first time to the earliest last time.
- Periods per year are the number of returns divided by the years of the window.
- The worst periods are `ceil(0.1 n)` returns.
- An exact fit (residuals below 1e-18 of the variation) has no t-statistic, and an alpha below 1e-12 is 0.

| Test | Expected result |
| --- | --- |
| One series, stored on two 5-day offsets | Month-end grid, correlation above 0.8, no edge result |
| One series in two new reports with different start dates | Shared days, correlation 1, "No edge" |
| Small fixture | Alpha, betas and t match numpy least squares |
| Run equal to SPY | Beta 1, alpha 0, "No edge" |
| 50/50 blend of SPY and another run | Not "Passes screen", although it passes against SPY alone |
| Too few returns or years, flat run, no SPY prices | "Not enough data" with the reason |

Verification and rollout:

1. Run `bun run verify:prepush` and the database and browser tests of the feature.
2. Compare the module with an independent Python calculation on the 11 production runs. Alpha, beta and t must agree to the shown digits.
3. Merge after CI passes. Dispatch full CI on the deploy commit.
4. Deploy with `infra/quant-vps/web/restart-when-idle.sh` outside the blackout windows.
5. Run the 11 strategy backtests again and read the page.
6. To revert, revert the merge commit and deploy. New weekly reports stay valid.
