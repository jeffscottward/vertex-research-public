# Reverse-Engineered Technical Specification: Kwaant Validation & Robustness Scoring

- **Status**: Research specification (read-only analytics design; does not authorize orders, arming, or risk-cap changes)
- **Source corpus**: 131 public `@kwaant` educational posts (captured 2026-11-29)
- **Epistemic boundary**: This specification **never** claims access to closed proprietary Kwaant source code. Every item explicitly separates **(A) Public `@kwaant` claim** from **(B) Transparent mathematical reconstruction** derived from first principles and peer-reviewed quantitative finance literature.

## 1. Inventory of Publicly Described Kwaant Product Features

Across the 131 public posts, `@kwaant` describes an automated strategy-validation pipeline ("8 tests designed to catch luck" plus "Prop Firm Mode") with the following user-facing diagnostics:

| # | Publicly Described Feature / Diagnostic | Public `@kwaant` Claim (A) | Mathematical Reconstruction (B) |
| --- | --- | --- | --- |
| 1 | **Overfitting & Luck Score (DSR / PSR / PBO)** | Measures Sharpe, PSR (0–1), DSR adjusted for trial count, and PBO across 16 chunks (12,870 splits). | Bailey & López de Prado (2014) PSR/DSR + Bailey et al. (2015) CSCV PBO over the full trial matrix. |
| 2 | **Parameter Stability Plateau Score** | Nudges settings around the candidate; flags lone spikes vs. plateaus; judges the median neighbor, not the peak. | Local grid perturbation (`±10%`, `±20%` per numeric parameter) scored by `plateau_ratio` (fraction profitable) and `median_to_peak_ratio`. |
| 3 | **Monte Carlo Drawdown & Quit-Rule Engine** | Runs 1,000–10,000 trade reshuffles and block bootstraps; outputs 95th/99th percentile drawdowns, Ulcer Index, Calmar, and pre-committed quit rules. | Politis-Romano (1994) stationary bootstrap + trade-order permutation; empirical `p95`/`p99` max drawdown, max underwater duration, and Ulcer Index. |
| 4 | **Cost & Execution Stress Suite** | Tests `1.5x` and `2.0x` costs, trade-through limit fills, and 1-bar execution delay. | Deterministic replay multipliers (`cost_mult in {1.0, 1.5, 2.0}`), `entry_lag = +1` bar, and strict `price < limit` (long) / `price > limit` (short) fill rule. |
| 5 | **Market Regime & Session Decomposition** | Splits performance across six core regimes (trend/range × volatility) and time-of-day / day-of-week buckets; keeps filters only if OOS improves. | Regime classifier (trend strength + realized vol quantiles) + hourly/session expectancy attribution + OOS filter delta check. |
| 6 | **Concentration & Directional Symmetry Flags** | Flags when top 5 trades drive >100% of net profit or when one direction (long/short) carries the entire strategy. | Top-`k` (`k=5` or top 5%) profit-share ratio and long/short net expectancy decomposition. |
| 7 | **Monkey-Test Entry Randomizer** | Keeps stops, targets, filters, and trade count fixed; randomizes entries 1,000 times; bar is beating 950/1,000 (`>= 95th` percentile). | Fixed-exit, fixed-count random-entry permutation test (`B = 1,000` seeded draws) reporting empirical percentile. |
| 8 | **Sealed Final Holdout Gate** | Locks the final 2 years before tuning and opens it exactly once at the end. | Immutable holdout timestamp partition in the trial ledger with a one-time unlock receipt; any subsequent run flags `holdout_contaminated = true`. |
| 9 | **Prop-Firm Pass-Odds / Trailing-DD Estimator** | Simulates 50,000 evaluations under firm rules (profit target, intraday vs. EOD trailing drawdown) to output pass probability and optimal risk per trade. | Block-bootstrap path simulator over trade R-multiples enforcing target-hit before trailing-DD breach (`EOD` vs. `intraday` high-water mark). |

## 2. Reconstructed Mathematical Formulations

### 2.1 Probabilistic & Deflated Sharpe Ratio (PSR / DSR)

*Reference*: Bailey & López de Prado (2014), *The Deflated Sharpe Ratio: Correcting for Selection Bias, Backtest Overfitting and Non-Normality*.

- **PSR against benchmark `SR_0`**:
  `PSR(SR_0) = Phi( ((SR_hat - SR_0) * sqrt(T - 1)) / sqrt(1 - gamma_3 * SR_hat + ((gamma_4 - 1) / 4) * SR_hat^2) )`
  where `T` is the number of return observations, `gamma_3` is skewness, `gamma_4` is kurtosis (normal = 3), and `Phi` is the standard normal CDF.
- **DSR across `N` trials**:
  Compute expected maximum Sharpe under the null:
  `SR_0_star = sqrt(V[SR_n]) * ((1 - gamma_euler) * Phi^-1(1 - 1/N) + gamma_euler * Phi^-1(1 - 1/(N * e)))`
  where `gamma_euler ≈ 0.5772156649` and `V[SR_n]` is the cross-trial variance of Sharpe ratios. Then `DSR = PSR(SR_0_star)`.
- **Effective trials adjustment**: when trials are correlated (e.g., adjacent moving-average lengths), `N_eff <= N` may be estimated from the eigenvalue spectrum of the trial-return correlation matrix; using raw `N` is strictly conservative.

### 2.2 Probability of Backtest Overfitting (PBO via CSCV)

*Reference*: Bailey, Borwein, López de Prado & Zhu (2015), *The Probability of Backtest Overfitting*.

1. Form the `T × N` return matrix `M` of all `N` strategy variants over `T` periods.
2. Partition `M` into `S = 16` equal-length contiguous time blocks (giving `C(16, 8) = 12,870` balanced train/test combinations; for speed, deterministic stratified sampling of `K = 1,000` combinations is allowed when documented).
3. For each split `c`, select the in-sample best variant `n*(c) = argmax_n SR_IS(n, c)`.
4. Compute its out-of-sample relative rank `w_c = rank_OOS(n*(c)) / (N + 1) in (0, 1)` and logit `lambda_c = ln(w_c / (1 - w_c))`.
5. `PBO = (1 / K) * sum( I(lambda_c <= 0) )`, the fraction of splits where the in-sample winner ranks at or below the out-of-sample median.
6. **Thresholds**: `PBO <= 0.25` (pass), `0.25 < PBO <= 0.50` (caution), `PBO > 0.50` (overfit fail).

### 2.3 Parameter Stability Plateau Score (Reconstructed)

*Reconstruction from first principles*:

1. For each tunable numeric parameter `theta_j` of the candidate `theta*`, evaluate neighbors at `theta_j * (1 + delta)` for `delta in {-0.20, -0.10, +0.10, +0.20}` (one-at-a-time or low-discrepancy local grid of `G` neighbors).
2. Compute:
   - `plateau_fraction = (1 / G) * sum( I(SR_neighbor > 0) )`
   - `median_retention = median(SR_neighbors) / max(SR_peak, eps)`
   - `cliff_flag = (min(SR_neighbors) < 0) and (SR_peak > 1.0)`
3. **Composite Plateau Score (`0` to `1`)**:
   `S_plateau = 0.5 * plateau_fraction + 0.5 * clip(median_retention, 0, 1)`.
   - Pass bar: `S_plateau >= 0.70` and `median(SR_neighbors) > 0`.

### 2.4 Monte Carlo Drawdown, Ulcer Index & Quit Rules

*References*: Politis & Romano (1994) stationary bootstrap; Martin & McCann (1989) Ulcer Index.

1. Run `B = 2,000` (minimum `1,000`) seeded stationary-bootstrap resamples of the equity return series (expected block length `L = round(n^(1/3))`) plus `B = 2,000` trade-order permutations.
2. For each path `b`, record:
   - Peak-to-trough max drawdown `MDD_b = max_t ((Peak_t - Equity_t) / Peak_t)`
   - Max underwater duration `Dur_b` (bars from peak to new high)
   - Ulcer Index `UI_b = sqrt( (1 / T) * sum_t (100 * DD_t)^2 )`
3. Take the conservative envelope across stationary-bootstrap and trade-permutation distributions:
   - **Size-for drawdown**: `DD_p95 = percentile_95(MDD)`
   - **Pre-committed live quit rule**: `DD_warn = DD_p95`, `DD_quit = percentile_99(MDD)`.

### 2.5 Composite Robustness Grade (Reconstructed `0–100` Scorecard)

Because `@kwaant` does not publish proprietary weights, Vertex defines a transparent, auditable `0–100` composite **Research Robustness Score** (informational only; never replaces individual hard gates):

| Component | Weight | Sub-score Formula (`0–100`) | Hard Fail Gate |
| --- | --- | --- | --- |
| **Statistical Significance (DSR)** | 25% | `100 * DSR` | `DSR < 0.80` |
| **Overfitting Resistance (1 - PBO)** | 20% | `100 * (1 - PBO)` | `PBO > 0.50` |
| **Parameter Plateau (`S_plateau`)** | 15% | `100 * S_plateau` | `median(SR_neighbors) <= 0` |
| **Cost & Delay Resilience** | 15% | `50 * I(Net_1.5x > 0) + 25 * I(Net_2.0x > 0) + 25 * I(Net_delay1 > 0)` | `Net_1.5x <= 0` |
| **Drawdown & Concentration Quality** | 15% | `50 * clip(Calmar / 2.0, 0, 1) + 50 * I(top5_share < 0.50)` | `top5_share >= 1.00` |
| **Sealed Holdout Confirmation** | 10% | `100 * I(OOS_sealed_SR > 0 and WFE >= 0.50)` | Sealed holdout negative or contaminated |

- **Grade bands**: `A` (`>= 85`, zero hard fails), `B` (`70–84`, zero hard fails), `C` (`55–69`), `F` (`< 55` or any hard fail).
- **Important**: A high composite score is research evidence only. It never authorizes live trading, arming, or sizing changes.

## 3. Vertex Port Mapping & Gap Analysis

| Reconstructed Module | Existing Vertex Location | Status | Follow-Up Action |
| --- | --- | --- | --- |
| Student t-test & Stationary Bootstrap | `packages/api/src/backtest-analytics.ts` | **Live** | Keep; already matches Politis-Romano (1994). |
| PSR, DSR & Benjamini-Hochberg FDR | `packages/api/src/backtest-analytics.ts`, `packages/db/src/server/repositories.ts` (`trialLedger`), `services/research/backtesting/optimizer.py` | **Live** | Keep; add optional `N_eff` note when trials are correlated. |
| Ljung-Box & GARCH(1,1) | `packages/api/src/backtest-analytics.ts` | **Live** | Keep. |
| Shuffled-Rating Placebo | `packages/api/src/agent-rating-placebo.ts` | **Live** | Keep; serves as Vertex's rating-timing placebo. |
| Rolling Vol, Beta, Correlation, Max DD, IC | `services/research/analytics/ports.py`, `services/research/analytics/ml4t_backend.py` | **Live** | Keep. |
| **CSCV / PBO (`S=16` trial-matrix splits)** | `services/research/backtesting/optimizer.py` (`MAX_PBO_PARTITIONS = 16`, `probability_of_backtest_overfitting()`) + `packages/api/src/contracts/optimizations.ts` | **Live** | Keep; already implemented. |
| **Parameter Stability Plateau Evaluator** | `packages/api/src/backtest-sweep-grid.ts` (plateau ranking & isolated-spike flagging) | **Live** | Keep; already implemented. |
| **Monte Carlo DD Percentiles, Ulcer & Quit Rules** | Partial (`backtest-analytics.ts` already computes trade-level reshuffle/block-bootstrap `maxDrawdown.p95`, `riskOfRuin`, `longestUnderwaterMs`, `avgRecoveryMs`, `calmar`, and `sortino`; missing `p99` DD, Ulcer Index, simulated underwater-duration percentiles, and pre-committed quit-rule output) | **Gap** | File backlog card (`vertex-kwaant-mc-quit-rules`). |
| **Cost/Delay Stress & Concentration Audit** | `packages/api/src/quant-lab/quant-stress-audit.ts`, `packages/api/src/quant-lab/quant-concentration.ts`, `packages/api/src/contracts/stress-audit.ts`, `packages/api/src/server/stress-audit.ts` (`POST /stress-audit/run`, [docs/stress-audit.md](../../stress-audit.md)), plus `concentration` in `packages/api/src/backtest-analytics.ts` | **Live** | Keep; automated `1.5x`/`2.0x` cost stress, `+1`-bar entry delay, and top-5/top-5% concentration & directional symmetry audit. |
| **Sealed Final Holdout Ledger Guard** | Not yet built | **Gap** | File backlog card (`vertex-kwaant-sealed-holdout-guard`). |
| **Monkey-Test Entry Randomizer** | `packages/api/src/quant-lab/quant-monkey-test.ts`, `packages/api/src/contracts/monkey-test.ts`, `packages/api/src/server/monkey-test.ts` (`POST /monkey-test/run`, [docs/monkey-test.md](../../monkey-test.md)) | **Live** | Keep; 1,000-draw seeded entry randomizer (`sameExits` and `matchedHold` modes, default `passPercentile = 0.95`). |
| **Market Regime Decomposition** | `packages/api/src/backtest-analytics.ts` (`regimeRows`) | **Live** | Keep; extend with session/hour attribution when needed. |
| **Prop-Firm Pass-Odds / Trailing-DD Simulator** | Not applicable (Vertex trades governed accounts, not retail prop challenges) | **Reference only** | Out of scope for Vertex execution; formulas kept in Section 1 for drawdown-budget reference. |
