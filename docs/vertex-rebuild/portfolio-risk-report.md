# Portfolio risk report

Card `vertex-quants-md-risk-report`, 2026-12-23. The Portfolio page has a **Risk** tab (`/portfolio?tab=risk`, operators only). It shows one read-only risk report of the IBKR positions that the other Portfolio tabs show.

The report is research only. It never places, changes or cancels an order, and it never reads or changes an arming state or a risk setting (size, cap, gate, kill switch).

## What it shows

|Part|Rule|
|---|---|
|Summary|Exactly three lines: VaR and ES; stress and net Greeks; flags|
|Options that can turn into shares|Each short stock or fund option and each such option close to expiry, with a status, the reasons, and the shares that an exercise creates. See [below](#options-that-can-turn-into-shares)|
|VaR and ES|1-day historical simulation at 95% and 99%. Each of the last 250 or fewer daily returns of every name is replayed on today's positions. Options are repriced one day closer to expiry. Losses are positive|
|Concentration|Market value and dollar delta per underlying against net liquidation. A name over 10% on either measure is flagged|
|Correlation|Pearson correlation of daily returns for every pair of names with 60 or more common days. A pair above 0.8 is flagged; the report counts all of them and lists the strongest 200. All names share one date grid, so 500 names take about half a second|
|Stress|SPY falls 5%, 10% and 20%. Each name moves by its daily-return beta to SPY times that move (a price never falls below 1% of today's). Options are repriced at the same volatility and expiry. Names without a beta are left out. The table lists up to five losing names|
|Net Greeks|Dollar delta, SPY-beta weighted dollar delta (names without a beta count as 0), gamma (dollar delta change per 1% move), vega per volatility point, theta per day|
|Coverage|Positions not modelled (futures, cash, unreadable or expired options, options without a mark or an underlying price) and names without enough daily history, each with its reason|

Options are priced with Black-Scholes, a 4% rate and no dividends. The volatility is implied from each option's IBKR mark. A mark outside the model range (for example below intrinsic value) uses the 1% or 500% bound and the report says so.

## Options that can turn into shares

Card `vertex-quants-md-algo-infra-audit`, from the [Algo-Trading-Skills audit](algo-trading-skills-audit.md). Vertex never holds shares (owner rule). But a holder can exercise a short American option at any time, and an option in the money at expiry is exercised automatically. The table shows these options before that happens.

|Check|Rule|Status|
|---|---|---|
|Expiry today|In the money, or within 1% of the strike|At risk now|
|Expiry today, further out of the money|Every option, so expiry day is never clear|Watch|
|Expiry in the next 3 NYSE sessions|In the money, or at most 5% of the strike away from it|Watch|
|After the last trade|IBKR still lists the option. In the money or within 1%: at risk now. Else: not fully checked, because the exercise result is not confirmed|At risk now, or not fully checked|
|Time value (short options in the money)|Mark minus intrinsic value is at most $0.05 or 0.05% of the strike|At risk now|
|Low time value (short options in the money)|At most 5% of the mark. A holder sells at the bid, and the bid can be this much below the mark|Watch|
|Dividend (short calls in the money)|The usual dividend is worth at least the time value, and its ex-date can come before the option expires|At risk now when the ex-date can come within 14 days, else watch|
|Large dividend (short calls in the money)|As above, but only a dividend up to 1.5 times the largest one of two years is worth more|Not fully checked|
|Missing or old input|No price, no current quote, no option mark or value, a mark that does not fit the price, no estimate of the next dividend, or old IBKR data|Not fully checked. The row lists the reason also when another check warns|

- A short option always has a row. A long option has one only when it needs attention: near expiry, or when an input is missing then.
- **Net shares at expiry** adds up every held option of the same underlying and expiry that is in the money now. Zero means that the legs cancel each other, or that none is in the money now. The page shows no sum with old data, or while a leg is within 1% of its strike, has a mark that does not fit the price, or cannot be read.
- **Next ex-dividend date** is the earliest date that fits the last two years: the last ex-date plus the shortest gap between dividends, minus seven days. Yahoo lists past dividends only. The amount is the largest of the last four without unusual ones (more than twice the median). In a [replay of 2,009 real ex-dates](algo-trading-skills-audit.md#method) the date was too late for 0.9%, nearly all special dividends or a changed schedule. So check the announced dividend before you keep a short call in the money.
- **Prices and age**: one Yahoo chart request per underlying gives the price and the dividends. During the session, the price and the IBKR data can be five minutes old. Outside it, both must be from the last half hour of the last session or later. If there is no current quote, the row uses the held stock row or the last daily close and is never clear.
- Index options that settle in cash (SPX, XSP, NDX, RUT, VIX and similar) create no shares. The page counts them and does not check them. It also counts and names futures options and contracts that it cannot read, for example a symbol with a space (BRK B).
- The page shows no probability: the clearing house and the broker choose who is assigned.

Limits:

- IBKR sends the mark, not the bid. "Clear" means that the mark shows no sign of early exercise.
- An adjusted contract is found only when its value is not 100 times its mark, or when its mark does not fit the price.
- Options of some funds trade until 16:15 and before the open. Their mark can then be newer than the share price.
- News after the close can move the price before the exercise deadline (17:30 New York).

## Data path

```text
Risk tab -> ibkrMonitor.riskReport (oRPC, GET /ibkr-monitor/risk-report, operator only)
  -> ibkr-monitor snapshot (IBKR_MONITOR_URL, read only)
  -> daily closes, 1 year, per name plus SPY (VERTEX_HISTORY_URL)
     through loadDailyCloses in packages/api/src/server/basket-history.ts
  -> Yahoo chart, 2 years, with dividends: one request per underlying of a short or expiring
     option, five at a time, no new request after 9 seconds
  -> buildPortfolioRiskReport (packages/api/src/portfolio-risk/, pure function)
```

The history service allows only a few requests per minute. The loader shares its cache with baskets, makes one request at a time and stops starting new requests after 15 seconds. A cold portfolio therefore fills in over a few refreshes; names still missing are listed under coverage and left out of VaR, beta and stress until their closes arrive. Without `VERTEX_HISTORY_URL` every name is listed as missing and only concentration and Greeks are computed.

## Files

|File|Role|
|---|---|
|`packages/api/src/contracts/portfolio-risk.ts`|Output schema and limits (10%, 0.8, shocks, observation counts)|
|`packages/api/src/portfolio-risk/portfolio-risk-math.ts`|Returns, correlation, beta, tail risk, option repricing and implied volatility|
|`packages/api/src/portfolio-risk/portfolio-risk-report.ts`|The report and its summary lines|
|`packages/api/src/portfolio-risk/share-risk.ts`|Options that can turn into shares|
|`packages/api/src/portfolio-risk/underlying-quote.ts`|Yahoo quote with dividends, and the next ex-dividend estimate|
|`packages/api/src/server/portfolio-risk.ts`|Loads closes and quotes and builds the report for the procedure|
|`apps/web/src/components/portal/portfolio-risk-report.tsx`|The Risk tab|
