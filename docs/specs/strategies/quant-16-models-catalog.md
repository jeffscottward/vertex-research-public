# Quantfinance.ai 16 Quant Models Catalog (Research Only)

Research and strategy-library catalog entry specification for card `vertex-quant-16-models-catalog`. No order path, no arming, no risk settings, no backtest presets, and no deployment requests.

## Provenance

- **Source:** Instagram carousel by `quantfinance.ai` (2026-11-09), <https://www.instagram.com/p/DfhdwYLISKb/> ("How a Quant Thinks: 16 models: the formula, where each one breaks, and how it gets validated").
- **Owner request:** 2026-11-30, owner Discord message (private).
- **Market note on Vertex:** `b947ef4a-1183-4949-9968-c726005ccfd8` (theme: `quant-model-validation`).
- **Library fields:** every row is stored with `kind = "python"`, `status = "idea"`, `section = "Quant models"`, `sourceRef = "docs/specs/strategies/quant-16-models-catalog.md"`, `priority = "normal"`, `externalValidation = null`, and tags including `"instagram-carousel"`, `"research-only"`, and `"quant-model"`.
- **Deployment guard:** the `"research-only"` tag blocks paper deployment requests in both the portal (`StrategyDetail`) and the API (`deploymentRequests`), and no entry carries `"validated"`, `"backtest-study"`, `"quantconnect-idea"`, or `"failed"` because none of these 16 catalog entries has a Vertex backtest study yet.

## Write Paths

- **Documented repository write path (zero raw SQL):** `bun run vertex:strategy-library:seed-quant-16` (`scripts/vertex-quant-16-models-seed.ts` -> `scripts/strategy-library/quant-16-models.ts`), which validates every entry against the Strategy Library repository rules and inserts missing slugs idempotently through `createStrategyLibraryRepository(db).create(...)`. Supports `--dry-run`.
- **Drizzle data migration:** `packages/db/migrations/0109_strategy_catalog_quant_16_models.sql` (with guarded rollback `packages/db/rollback/0109_strategy_catalog_quant_16_models.down.sql`) seeds the exact same 16 rows with `ON CONFLICT ("slug") DO NOTHING` so every migrated database receives the catalog automatically.

## The 16 Models

| # | Slug | Model | Core Formula / Rule | Where It Breaks | How to Validate | Params (Real Knobs) | Verified Vertex Academy Lessons |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `ols-factor-regression` | OLS / Factor Regression | `r_t = alpha + beta' f_t + eps_t` fit by ordinary least squares over a rolling window. | Outliers and regime shifts break betas. | OOS R^2, Newey-West t-stats, rolling beta stability. | `window_days`, `newey_west_lags` | `/academy/linear-regression-alpha-r2`, `/academy/fama-french-three-factor-model`, `/academy/market-beta` |
| 2 | `elastic-net` | Elastic Net | Penalized least squares minimizing MSE plus `lambda * (alpha * L1 + (1 - alpha)/2 * L2)`. | Shrinkage bias; lambda tuning can leak future info. | Nested purged walk-forward CV for lambda. | `l1_ratio`, `penalty_lambda`, `cv_folds` | none |
| 3 | `garch-1-1` | GARCH(1,1) | `sigma_t^2 = omega + alpha * eps_{t-1}^2 + beta * sigma_{t-1}^2` conditional variance recursion. | Slow after jumps; treats positive and negative shocks symmetrically. | Ljung-Box on residual squares, QLIKE loss, VaR exceedances. | `estimation_window`, `distribution` | `/academy/garch-volatility-clustering`, `/academy/gjr-garch-down-moves` |
| 4 | `kalman-filter` | Kalman Filter | Linear-Gaussian state-space recursion (`x_t = F x_{t-1} + w_t`, `y_t = H x_t + v_t`) updating latent states via Kalman gain. | `Q` and `R` need tuning; Gaussian noise only. | Innovations white-noise check, OOS residual stationarity. | `process_noise_q`, `observation_noise_r` | `/academy/kalman-filter-noise-fade` |
| 5 | `cointegration-pairs` | Cointegration Pairs | Stationary spread `s_t = y_t - beta x_t` traded on standardized z-score mean reversion. | The relationship can break permanently. | OOS ADF on the spread, stable half-life, multiple-testing correction. | `lookback_days`, `entry_z`, `exit_z` | `/academy/pairs-trading-spread-z-score`, `/academy/mean-reversion-half-life` |
| 6 | `hidden-markov-model` | Hidden Markov Model | Latent discrete Markov chain `P(s_t \| s_{t-1})` with state-conditional emissions inferred via the forward filter. | Lagging signals, unstable states. | Filtered probabilities only, OOS regime persistence. | `num_states`, `fit_window_days` | none |
| 7 | `pca` | PCA | Eigendecomposition `Sigma = Q Lambda Q'` of the return covariance or correlation matrix into orthogonal factors. | Unstable eigenvectors, hard to interpret. | Eigenvector stability across windows, OOS risk bias test. | `num_components`, `window_days` | none |
| 8 | `var-expected-shortfall` | VaR / Expected Shortfall | Tail quantile `VaR_alpha` and conditional tail mean `ES_alpha = -E[R \| R <= -VaR_alpha]`. | Underestimates tails; VaR ignores loss severity. | Kupiec and Christoffersen tests, exceedance count. | `confidence_level`, `horizon_days`, `window_days` | `/academy/value-at-risk-and-expected-shortfall`, `/academy/fat-tails-student-t` |
| 9 | `mean-variance` | Mean-Variance | Markowitz quadratic objective `max_w w' mu - (lambda / 2) w' Sigma w` subject to portfolio constraints. | Error maximizer, extreme weights. | Realized vs forecast vol, input sensitivity, turnover. | `risk_aversion`, `max_weight` | `/academy/efficient-frontier-markowitz` |
| 10 | `risk-parity-hrp` | Risk Parity / HRP | Equal marginal variance contributions `w_i (Sigma w)_i = sigma_p^2 / N` or hierarchical recursive bisection (HRP). | Needs leverage, interest-rate sensitivity. | Realized risk contributions vs target, stress drawdowns. | `method`, `vol_window_days` | `/academy/risk-parity-inverse-volatility` |
| 11 | `black-scholes` | Black-Scholes | Closed-form European option price `C = S N(d_1) - K e^{-rT} N(d_2)` under constant vol and continuous hedging. | Ignores smile, jumps, and costs. | Calibrate to the IV surface, put-call parity, hedging P&L attribution. | none (contract observables only) | `/academy/black-scholes-call-price`, `/academy/put-call-parity-call-minus-put`, `/academy/volatility-smile-and-skew`, `/academy/delta-hedging-a-short-call` |
| 12 | `monte-carlo-simulation` | Monte Carlo Simulation | Pathwise expectation `E[e^{-rT} f(S_T)]` averaged over `N` simulated stochastic trajectories. | Slow; error shrinks as `1/sqrt(N)`. | Standard-error check, analytic benchmark, variance reduction. | `num_paths`, `variance_reduction` | `/academy/monte-carlo-simulation`, `/academy/faster-monte-carlo` |
| 13 | `gradient-boosting` | Gradient Boosting | Additive tree ensemble `F_M(x) = sum_m eta * h_m(x)` sequentially fitting shallow trees to negative loss gradients. | Overfits low signal-to-noise data. | Purged K-fold + embargo, deflated Sharpe, stable feature importance. | `max_depth`, `learning_rate`, `n_estimators`, `embargo_pct` | none |
| 14 | `lstm-transformer` | LSTM / Transformer | Deep sequence models using gated recurrence or scaled dot-product self-attention over lagged feature windows. | Data hungry, overfits, opaque. | Walk-forward, multiple seeds, ablations, cost-adjusted P&L. | `sequence_length`, `num_seeds` | none |
| 15 | `reinforcement-learning` | Reinforcement Learning | Sequential policy optimization `max_pi E[sum_t gamma^t r(s_t, a_t)]` over trading or execution states. | Sim-to-real gap, unstable training. | Realistic LOB sim, shortfall vs TWAP/VWAP, unseen regimes. | `discount_gamma` | none |
| 16 | `almgren-chriss` | Almgren-Chriss | Optimal execution schedule minimizing `E[IS] + lambda * Var[IS]` under linear permanent and temporary impact. | Simple linear impact model. | Implementation shortfall vs arrival, recalibrate impact. | `horizon_minutes`, `risk_aversion` | none |

## Non-Goals and Constraints

- No backtest presets (`strategy_presets`), no research studies (`research_studies`), no backtest runs, and no deployment requests.
- Existing `hmm` (migration `0019`) and `pairs-trading-divergence` (migration `0032`) slugs stay untouched; all 16 slugs are distinct (`hidden-markov-model`, `cointegration-pairs`, etc.).
- Academy links point strictly to existing published lessons under `scripts/academy/lessons/quantfinancetogo/specs/`; no lessons are invented.
