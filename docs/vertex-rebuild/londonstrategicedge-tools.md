# London Strategic Edge tools in Vertex (Quant lab)

![Before and after: 23 LSE tools now in the Quant lab, 17 on existing pages, 5 data gaps, 1 glossary not copied](londonstrategicedge-tools.svg)

Card `vertex-londonstrategicedge-tools`, 2026-11-28. Owner request: scrape londonstrategicedge.com (LSE) and build its tools into Vertex ("Build it all", owner 2026-11-10).

## Scope and safety

- **Research only.** Every Quant lab calculator runs in the browser on numbers the user types. The one data panel, the US Treasury curve, reads stored public Federal Reserve yields through the existing read-only `openbb.macro` procedure. Nothing reads account, position, order, broker or engine data, and nothing changes a risk setting. Position-sizing output is research math; engine caps stay as they are.
- **Untrusted source.** Scraped HTML, JavaScript and text were treated as data. Only tool names, paths and the standard methods they name are recorded. No LSE code, copy, credentials or paywalled data were used.
- **No new data system.** No database table, oRPC procedure or provider is added. Existing OpenBB feeds were checked first (`packages/api/src/contracts/openbb.ts`, `docs/vertex-rebuild/openbb.md`); tools that need a feed Vertex does not have are recorded as data gaps.

## Scrape method

1. `GET /sitemap.xml`: 233 URLs (131 API docs pages, 30 machine-learning pages, options course, charts, dashboards, legal pages). `robots.txt` was respected (login-gated paths such as `/arbitrage`, `/desk` and `/backtests` were not opened).
2. Each non-docs URL was fetched once; its title, meta description and server-rendered `<noscript>` text were read. The site is a single-page app, so the inventory comes from that text, not from running its scripts.
3. Education pages (options course, ML theory) were grouped under the tool they teach. Legal, affiliate, broker-review and company pages are not tools.

## Inventory and where each tool lives

The source of truth is `LSE_TOOLS` in `apps/web/src/features/quant-lab/inventory.ts` (46 rows). The Quant lab page renders it as the "London Strategic Edge coverage" table.

|LSE tool|Vertex home|
|---|---|
|Monte Carlo VaR; VaR and Expected Shortfall|Quant lab: Value at Risk (historical, parametric, seeded Monte Carlo, ES)|
|Drawdown analysis|Quant lab: Drawdown (max, peak/trough, recovery, time under water)|
|Risk-adjusted returns|Quant lab: Sharpe, Sortino, Calmar, information ratio|
|Position sizing|Quant lab: Kelly, fractional Kelly, fixed-fractional, volatility target|
|Correlation matrix, correlation, correlation (quant); correlation and portfolio risk|Quant lab: Pearson matrix|
|Efficient frontier; Modern Portfolio Theory|Quant lab: long-only sampled frontier, min-variance and max-Sharpe|
|Risk parity|Quant lab: inverse volatility and equal risk contribution (convex coordinate descent; works with hedging assets)|
|Kalman filter|Quant lab: local-level filter|
|ARIMA and GARCH|Quant lab: AR(1) by least squares; GARCH(1,1) by grid likelihood, flagged when the fit is on any grid edge|
|Stationarity|Quant lab: Dickey-Fuller with MacKinnon (2010) finite-sample critical values|
|Walk-forward analysis|Quant lab: anchored or sliding fold plan|
|Moneyness, intrinsic and time value|Quant lab: Black-Scholes-Merton prices and greeks|
|Put-call parity|Quant lab: parity gap, conversion or reversal (before costs)|
|Gamma scalping|Quant lab: straddle theta breakeven move and expected daily P&L|
|Model visualisation (Heston stochastic volatility, volatility surfaces)|Quant lab: Heston (1993) prices by Fourier integration and their Black-Scholes implied-volatility surface, Feller check|
|Government bond yields|Quant lab: US Treasury curve (1M-30Y, latest vs a year earlier, 2s10s and 3m10y) from the OpenBB `fed-rates` series; other countries are a data gap|
|Avellaneda-Stoikov market making|Quant lab: reservation price and optimal spread|
|Model evaluation|Quant lab: accuracy, precision, recall, F1, specificity, MCC|
|Backtesting, free backtest metrics|`/backtests`, `/instant-backtest`|
|Live charts, stock pages, options analysis|`/charts`|
|Markets overview, cross-asset dashboard, macro dashboard|`/markets` (the Macro regime panel shows the OpenBB Fed and Treasury rates, FRED spreads and OECD CLI)|
|Economic calendar; news|`/calendar`; `/news`|
|Stock screener; insider trading|`/deep-value`; `/insider-clusters`|
|Order book, L2 order flow and live depth|`/flow`|
|Machine-learning signals and education; options course|`/academy`|
|Research articles|`/papers`|
|Financial statements, dividend history, global economic heatmap, ship tracking, LSE databank/API|Data gap; see below|
|Market microstructure glossary|Not rebuilt: a text glossary; LSE's wording is not copied|

## Design

- **Route:** `/quant-lab` in the portal, the last item of Strategies & Backtests in the sidebar (Markets & Research is at its 1440x900 sidebar limit), with a UI lab entry.
- **Math:** pure functions in `apps/web/src/features/quant-lab/` (`stats`, `risk`, `portfolio`, `timeseries`, `options`, `models`). Each validates input and throws `RangeError` with a plain message.
- **Registry:** `calculators.ts` binds each section to its fields, defaults (fictional sample data) and result rows. `runCalculator` turns input errors into a status message; any other error still throws.
- **UI:** `components/portal/quant-lab-workspace.tsx`, one `Panel` per calculator with labelled fields and linked hints, an always-present `role="status"` region for input errors, anchor navigation, and the coverage table. Design-system tokens only; light, dark and system themes.
- **Randomness:** simulations use a seeded generator, so results repeat for the same inputs.
- **Yield curve:** `components/portal/quant-lab-yield-curve.tsx` reads `openbb.macro` for the eight `UST*` series (about 380 days) and shows loading, error (the read is operator-only), empty and ready states. `features/quant-lab/yield-curve.ts` builds the rows.
- **Heston:** characteristic function in the Albrecher et al. (2007) form, Simpson integration with step ≤ 0.1 up to u = max(200, 10/√(vT)), v = min(v₀, θ), so short expiries and low variance stay accurate; inputs that would need more than 20,000 steps (vT < 2.5·10⁻⁵) are rejected with a message. The characteristic-function grid is built once per expiry and shared by all strikes. Checked against Black-Scholes (vol of vol → 0, including a 1-day expiry) and a 100,000-path Monte Carlo (7.617 vs 7.616). A time value under 0.01% of spot shows no implied volatility, because the integration error is that large; repeated strikes or expiries are rejected.
- **Bounds:** results recompute on every keystroke, so loop sizes are capped: 100,000 Monte Carlo paths, 20,000 sampled portfolios, 250 forecast steps and 500 walk-forward folds. A larger value shows a message instead of freezing the tab.

## Data gaps

These LSE tools need data Vertex does not store. Each was checked against the OpenBB jobs first. Adding a feed is a provider decision (cost and licence), so each is recorded here and on card `vertex-lse-data-gap-feeds`, and none was built with fake data:

- Financial statements: the OpenBB `sec-filings` job stores the filing index (shown on stock pages), not statement line items. Needs a fundamentals provider.
- Dividend history: no stored dividend series.
- Global economic heatmap and non-US government yields: `oecd-cli` stores the USA only and `fed-rates` only US Treasuries. Needs more OECD or sovereign series.
- Ship tracking: an AIS vessel-position feed.
- LSE's own databank and API: subsequently audited via REA and integrated behind an optional operator-configured `LSE_API_KEY` adapter (`lseData.*`, 15 typed oRPC procedures including candles, Dataset Builder, options chain/flow, macro, 18 reference collections, stateless backtest, and local factor model); see [londonstrategicedge-rea-endpoints.md](londonstrategicedge-rea-endpoints.md).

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

After an inventory re-check (Model visualisation, correlation pages, glossary) and an OpenBB feed check, the Heston surface and the Treasury curve were added. Their review found 1 P2 (short expiries and low variance mis-priced by a fixed integration limit) and 1 P3 (repeated expiries, "—" wording). Both were fixed; the next review found 2 P3 (silent accuracy loss past the step cap, per-strike recomputation), also fixed. CI's status-language guard rejected bare "—" cells, which now name the missing state. CI's browser lane also showed that Markets & Research is at its 1440x900 sidebar limit, so the Quant lab link sits last in Strategies & Backtests.

## Verification

- `pnpm exec vitest run apps/web/src/features/quant-lab apps/web/src/components/portal/quant-lab-workspace.test.tsx "apps/web/src/app/(portal)/quant-lab" apps/web/src/lab` passes; the new files are at 100% statements, branches, functions and lines.
- Reference values are checked in tests: BSM at-the-money call 10.4506 and put 5.5735, normal quantiles, Kelly 25% at p = 0.55 and b = 1.5, Dickey-Fuller rejects white noise and keeps a random walk, ERC risk shares are 1/3 each with a hedging asset, Heston matches Black-Scholes in the limit and a Monte Carlo reference.
- Rendered in dark mode from the UI lab (`/lab/quant-lab`, demo bindings, headless Chrome) at 1440 px and 375 px, with no horizontal overflow:

![Quant lab at 1440 px, dark](londonstrategicedge-quant-lab-desktop.png)

![Quant lab at 375 px, dark](londonstrategicedge-quant-lab-mobile-top.png)

![Risk parity panel: equal risk shares with a hedging asset](londonstrategicedge-risk-parity-desktop.png)

![Heston volatility surface panel, 1440 px, dark](londonstrategicedge-heston-desktop.png)

![US Treasury yield curve panel with UI lab demo yields, 375 px, dark (MOCK data)](londonstrategicedge-yield-curve-mobile.png)
