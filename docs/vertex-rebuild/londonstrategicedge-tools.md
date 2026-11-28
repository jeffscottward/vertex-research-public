# London Strategic Edge tools in Vertex (Quant lab)

![Before and after: 19 LSE calculators now in the Quant lab, 14 on existing pages, 6 data gaps](londonstrategicedge-tools.svg)

Card `vertex-londonstrategicedge-tools`, 2026-11-28. Owner request: scrape londonstrategicedge.com (LSE) and build its tools into Vertex ("Build it all", owner 2026-11-10).

## Scope and safety

- **Research only.** Every Quant lab calculator runs in the browser on numbers the user types. It reads no account, position, order, broker or engine data, and changes no risk setting. Position-sizing output is research math; engine caps stay as they are.
- **Untrusted source.** Scraped HTML, JavaScript and text were treated as data. Only tool names, paths and the standard methods they name are recorded. No LSE code, copy, credentials or paywalled data were used.
- **No new data system.** The calculators need no database tables, oRPC procedures or providers. Tools that need a feed Vertex does not have are recorded as data gaps.

## Scrape method

1. `GET /sitemap.xml`: 233 URLs (131 API docs pages, 30 machine-learning pages, options course, charts, dashboards, legal pages). `robots.txt` was respected (login-gated paths such as `/arbitrage`, `/desk` and `/backtests` were not opened).
2. Each non-docs URL was fetched once; its title, meta description and server-rendered `<noscript>` text were read. The site is a single-page app, so the inventory comes from that text, not from running its scripts.
3. Education pages (options course, ML theory) were grouped under the tool they teach. Legal, affiliate, broker-review and company pages are not tools.

## Inventory and where each tool lives

The source of truth is `LSE_TOOLS` in `apps/web/src/features/quant-lab/inventory.ts` (39 rows). The Quant lab page renders it as the "London Strategic Edge coverage" table.

|LSE tool|Vertex home|
|---|---|
|Monte Carlo VaR; VaR and Expected Shortfall|Quant lab: Value at Risk (historical, parametric, seeded Monte Carlo, ES)|
|Drawdown analysis|Quant lab: Drawdown (max, peak/trough, recovery, time under water)|
|Risk-adjusted returns|Quant lab: Sharpe, Sortino, Calmar, information ratio|
|Position sizing|Quant lab: Kelly, fractional Kelly, fixed-fractional, volatility target|
|Correlation matrix; correlation and portfolio risk|Quant lab: Pearson matrix|
|Efficient frontier; Modern Portfolio Theory|Quant lab: long-only sampled frontier, min-variance and max-Sharpe|
|Risk parity|Quant lab: inverse volatility and equal risk contribution|
|Kalman filter|Quant lab: local-level filter|
|ARIMA and GARCH|Quant lab: AR(1) and GARCH(1,1) likelihood fit with forecasts|
|Stationarity|Quant lab: Dickey-Fuller with MacKinnon critical values|
|Walk-forward analysis|Quant lab: anchored or sliding fold plan|
|Moneyness, intrinsic and time value|Quant lab: Black-Scholes-Merton prices and greeks|
|Put-call parity|Quant lab: parity gap, conversion or reversal (before costs)|
|Gamma scalping|Quant lab: straddle theta breakeven move and expected daily P&L|
|Avellaneda-Stoikov market making|Quant lab: reservation price and optimal spread|
|Model evaluation|Quant lab: accuracy, precision, recall, F1, specificity, MCC|
|Backtesting, free backtest metrics|`/backtests`, `/instant-backtest`|
|Live charts, stock pages, options analysis|`/charts`|
|Markets overview, cross-asset dashboard, macro dashboard|`/markets`|
|Economic calendar; news|`/calendar`; `/news`|
|Stock screener; insider trading|`/deep-value`; `/insider-clusters`|
|Order book and L2 order flow|`/flow`|
|Machine-learning signals and education|`/academy`|
|Financial statements, dividend history, government yields, global economic heatmap, ship tracking, LSE databank/API|Data gap (no configured feed); see below|

## Design

- **Route:** `/quant-lab` in the portal, listed under Markets & Research next to the risk allocator, with a UI lab entry.
- **Math:** pure functions in `apps/web/src/features/quant-lab/` (`stats`, `risk`, `portfolio`, `timeseries`, `options`, `models`). Each validates input and throws `RangeError` with a plain message.
- **Registry:** `calculators.ts` binds each section to its fields, defaults (fictional sample data) and result rows. `runCalculator` turns input errors into an alert; any other error still throws.
- **UI:** `components/portal/quant-lab-workspace.tsx`, one `Panel` per calculator with labelled fields, live results (`aria-live`), anchor navigation, and the coverage table. Design-system tokens only; light, dark and system themes.
- **Randomness:** simulations use a seeded generator, so results repeat for the same inputs.

## Data gaps

These LSE tools need a feed Vertex does not have. Adding one is a provider decision (cost and licence), so each is recorded here and was not built with fake data:

- Financial statements and dividend history: a fundamentals provider adapter.
- Government bond yields and the global economic heatmap: sovereign yield and cross-country macro series.
- Ship tracking: an AIS vessel-position feed.
- LSE's own databank and API: a third-party archive; Vertex keeps its own providers.

## Review

A fresh-context reviewer read this plan and the diff. The EGM plugin is not installed in the Boat sandbox that ran this card, so the review followed the EGM rubric by hand (scope, safety, correctness, tests, docs) instead of the `egm-review` skill. Findings and fixes are in the PR.

## Verification

- `pnpm exec vitest run apps/web/src/features/quant-lab apps/web/src/components/portal/quant-lab-workspace.test.tsx "apps/web/src/app/(portal)/quant-lab" apps/web/src/lab` passes; the new files are at 100% statements, branches, functions and lines.
- Reference values are checked in tests: BSM at-the-money call 10.4506 and put 5.5735, normal quantiles, Kelly 25% at p = 0.55 and b = 1.5, Dickey-Fuller rejects white noise and keeps a random walk.
