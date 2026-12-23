# Portfolio risk report

Card `vertex-quants-md-risk-report`, 2026-12-23. The Portfolio page has a **Risk** tab (`/portfolio?tab=risk`, operators only). It shows one read-only risk report of the IBKR positions that the other Portfolio tabs show.

The report is research only. It never places, changes or cancels an order, and it never reads or changes an arming state or a risk setting (size, cap, gate, kill switch).

## What it shows

|Part|Rule|
|---|---|
|Summary|Exactly three lines: VaR and ES; stress and net Greeks; flags|
|VaR and ES|1-day historical simulation at 95% and 99%. Each of the last 250 or fewer daily returns of every name is replayed on today's positions. Options are repriced one day closer to expiry. Losses are positive|
|Concentration|Market value and dollar delta per underlying against net liquidation. A name over 10% on either measure is flagged|
|Correlation|Pearson correlation of daily returns for every pair of names with 60 or more common days. A pair above 0.8 is flagged; the report counts all of them and lists the strongest 200. All names share one date grid, so 500 names take about half a second|
|Stress|SPY falls 5%, 10% and 20%. Each name moves by its daily-return beta to SPY times that move (a price never falls below 1% of today's). Options are repriced at the same volatility and expiry. Names without a beta are left out. The table lists up to five losing names|
|Net Greeks|Dollar delta, SPY-beta weighted dollar delta (names without a beta count as 0), gamma (dollar delta change per 1% move), vega per volatility point, theta per day|
|Coverage|Positions not modelled (futures, cash, unreadable or expired options, options without a mark or an underlying price) and names without enough daily history, each with its reason|

Options are priced with Black-Scholes, a 4% rate and no dividends. The volatility is implied from each option's IBKR mark. A mark outside the model range (for example below intrinsic value) uses the 1% or 500% bound and the report says so.

## Data path

```text
Risk tab -> ibkrMonitor.riskReport (oRPC, GET /ibkr-monitor/risk-report, operator only)
  -> ibkr-monitor snapshot (IBKR_MONITOR_URL, read only)
  -> daily closes, 1 year, per name plus SPY (VERTEX_HISTORY_URL)
     through loadDailyCloses in packages/api/src/server/basket-history.ts
  -> buildPortfolioRiskReport (packages/api/src/portfolio-risk/, pure function)
```

The history service allows only a few requests per minute. The loader shares its cache with baskets, makes one request at a time and stops starting new requests after 15 seconds. A cold portfolio therefore fills in over a few refreshes; names still missing are listed under coverage and left out of VaR, beta and stress until their closes arrive. Without `VERTEX_HISTORY_URL` every name is listed as missing and only concentration and Greeks are computed.

## Files

|File|Role|
|---|---|
|`packages/api/src/contracts/portfolio-risk.ts`|Output schema and limits (10%, 0.8, shocks, observation counts)|
|`packages/api/src/portfolio-risk/portfolio-risk-math.ts`|Returns, correlation, beta, tail risk, option repricing and implied volatility|
|`packages/api/src/portfolio-risk/portfolio-risk-report.ts`|The report and its summary lines|
|`packages/api/src/server/portfolio-risk.ts`|Loads closes and builds the report for the procedure|
|`apps/web/src/components/portal/portfolio-risk-report.tsx`|The Risk tab|
