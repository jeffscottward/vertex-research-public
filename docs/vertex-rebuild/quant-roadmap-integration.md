# Quantitative Finance Roadmap integration in Vertex Research

Card `vertex-quant-roadmap-ebook-integration`, 2026-12-20. Integrates the 25 core topics across 7 areas and the multi-sleeve portfolio risk report capstone from the Quantitative Finance Roadmap into Vertex Research (`/quant-lab` and `@darkfactory/api`).

## Scope and safety

- **Research math only.** Every calculator in `/quant-lab` runs locally in the browser on user-supplied numbers. The new operator-only oRPC endpoint `quantLab.roadmapRiskReport` (`POST /quant-lab/roadmap-risk-report`) performs stateless deterministic math and does not write to Postgres.
- **No shares ever.** Portfolio and risk-budgeting tools model defined-risk option sleeves only. Nothing reads broker accounts, opens share positions, places orders, or modifies live risk caps.
- **Public repository hygiene.** The reference eBook PDF stays outside Git. All mathematical formulas, sample series, and UI copy are original implementations of standard quantitative finance methods.

## What was added

### 1. oRPC contract and engine (`packages/api`)

- `quantLab.roadmapRiskReport` (`POST /quant-lab/roadmap-risk-report`): Zod-validated, operator-only endpoint in `packages/api/src/contracts/quant-lab.ts` and `packages/api/src/server/quant-lab.ts`.
- `packages/api/src/quant-lab/quant-roadmap-report.ts`: deterministic multi-sleeve analyzer computing per-sleeve annualized mean with 95% confidence intervals, geometric CAGR, volatility drag, t-statistic, two-sided Student-t p-value, beta, skewness, excess kurtosis, pairwise correlation matrix, capped-weight Markowitz frontier (`projectCappedSimplex`), and multivariate Student-t Monte Carlo VaR/ES fan trajectories.

### 2. Quant Lab engines (`apps/web/src/features/quant-lab/`)

- `roadmap-foundations.ts`: simple vs log returns, time value of money & Fisher real rates, expected value & Law of Large Numbers convergence, random walk & square-root-of-time cone, volatility drag, and normal vs Student-t fat-tail diagnostics.
- `roadmap-inference.ts`: N-asset diversification systematic risk floor, CAPM & OLS linear regression, multi-horizon Monte Carlo simulator (normal and Student-t shocks), confidence intervals & hypothesis testing (including `t = 2` and `t = 3` required track record), autocorrelation correlogram & Ornstein-Uhlenbeck half-life, and Bailey–López de Prado Deflated Sharpe Ratio overfitting check.
- `roadmap-pricing.ts`: fixed-rate bond pricing, Macaulay/Modified duration, convexity, DV01, forward no-arbitrage parity & term structure, and Cox-Ross-Rubinstein binomial option tree (European/American pricing and Black-Scholes convergence).
- `roadmap-inventory.ts`: 26-row coverage table mapping all 25 chapters plus the capstone project to their interactive Quant Lab tools, charts, and companion Vertex pages.

### 3. Interactive SVG charts (`apps/web/src/components/portal/`)

- `quant-lab-charts.tsx` and `features/quant-lab/chart-models.ts`: theme-token SVG charts (`multi-line`, `fan`, `distribution`, `scatter`, `bars`, `heatmap`, and `binomial-tree`) covering all 33 Quant Lab calculators.
- `quant-lab-yield-curve.tsx`: US Treasury term-structure SVG chart comparing latest yields against one year earlier.
- `quant-lab-workspace.tsx`: 5 sidebar categories, instant calculator filter input, interactive chart panel, and the Quant Roadmap coverage reference view.

## Verification status

- New and touched source files are measured under Vitest with the repository 100% coverage ratchet (`scripts/ci/coverage-baseline.json`).
- Hosted CI `ci-gate` and dark-mode headless Chrome visual checks are recorded on the PR and worker receipt once observed on the exact reviewed head commit.
