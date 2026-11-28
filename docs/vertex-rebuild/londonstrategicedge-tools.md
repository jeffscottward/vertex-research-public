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
|Risk parity|Quant lab: inverse volatility and equal risk contribution (convex coordinate descent; works with hedging assets)|
|Kalman filter|Quant lab: local-level filter|
|ARIMA and GARCH|Quant lab: AR(1) by least squares; GARCH(1,1) by grid likelihood, flagged when the fit is on any grid edge|
|Stationarity|Quant lab: Dickey-Fuller with MacKinnon (2010) finite-sample critical values|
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

- **Route:** `/quant-lab` in the portal. In the sidebar it shares a collapsible "Risk and quant tools" entry with the risk allocator (Markets & Research), so the sidebar still fits a 1440x900 window. It also has a UI lab entry.
- **Math:** pure functions in `apps/web/src/features/quant-lab/` (`stats`, `risk`, `portfolio`, `timeseries`, `options`, `models`). Each validates input and throws `RangeError` with a plain message.
- **Registry:** `calculators.ts` binds each section to its fields, defaults (fictional sample data) and result rows. `runCalculator` turns input errors into a status message; any other error still throws.
- **UI:** `components/portal/quant-lab-workspace.tsx`, one `Panel` per calculator with labelled fields and linked hints, an always-present `role="status"` region for input errors, anchor navigation, and the coverage table. Design-system tokens only; light, dark and system themes.
- **Randomness:** simulations use a seeded generator, so results repeat for the same inputs.
- **Bounds:** results recompute on every keystroke, so loop sizes are capped: 100,000 Monte Carlo paths, 20,000 sampled portfolios, 250 forecast steps and 500 walk-forward folds. A larger value shows a message instead of freezing the tab.

## Data gaps

These LSE tools need a feed Vertex does not have. Adding one is a provider decision (cost and licence), so each is recorded here and was not built with fake data:

- Financial statements and dividend history: a fundamentals provider adapter.
- Government bond yields and the global economic heatmap: sovereign yield and cross-country macro series.
- Ship tracking: an AIS vessel-position feed.
- LSE's own databank and API: a third-party archive; Vertex keeps its own providers.

## Review

The EGM plugin is not installed in the Boat sandbox that ran this card, so the plan and diff review followed the EGM rubric by hand (scope, safety, correctness, tests, docs) with a fresh-context reviewer agent instead of the `egm-review` skill.

Round 1 found 2 major, 4 minor and 2 nit findings. All 8 were fixed:

1. The equal-risk-contribution loop failed when an asset hedges the others (the default sample does). It now uses convex coordinate descent and throws if it does not converge.
2. Unbounded loop sizes could freeze the tab. They are now capped (see Design).
3. Import order in the UI lab entry.
4. Dickey-Fuller used asymptotic critical values on short series. It now uses MacKinnon (2010) finite-sample values.
5. Hints are linked with `aria-describedby`; input errors use `role="status"`, and the results list is no longer a live region.
6. Walk-forward ranges are shown inclusive.
7. The GARCH grid now starts at 0 and flags a fit on its edge.
8. This document now says how AR(1) is fitted and records the review.

Round 2 reviewed only the new diff and found 2 P2 and 3 P3 findings. All 5 were fixed: the Dickey-Fuller values now include MacKinnon's 1/T³ term, the GARCH flag covers every grid edge, the risk-parity sweep cap accepts any number, the status region is always present so screen readers announce the first error, and the UI lines above match the code.

## Verification

- `pnpm exec vitest run apps/web/src/features/quant-lab apps/web/src/components/portal/quant-lab-workspace.test.tsx "apps/web/src/app/(portal)/quant-lab" apps/web/src/lab` passes; the new files are at 100% statements, branches, functions and lines.
- Reference values are checked in tests: BSM at-the-money call 10.4506 and put 5.5735, normal quantiles, Kelly 25% at p = 0.55 and b = 1.5, Dickey-Fuller rejects white noise and keeps a random walk, ERC risk shares are 1/3 each with a hedging asset.
- Rendered in dark mode from the UI lab (`/lab/quant-lab`, demo bindings, headless Chrome) at 1440 px and 375 px, with no horizontal overflow:

![Quant lab at 1440 px, dark](londonstrategicedge-quant-lab-desktop.png)

![Quant lab at 375 px, dark](londonstrategicedge-quant-lab-mobile-top.png)

![Risk parity panel: equal risk shares with a hedging asset](londonstrategicedge-risk-parity-desktop.png)
