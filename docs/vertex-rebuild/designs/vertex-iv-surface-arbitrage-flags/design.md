# Arbitrage flags in the IV views (card `vertex-iv-surface-arbitrage-flags`)

- **Date:** 2026-12-23
- **Source:** the Algo-Trading-Skills audit (card `vertex-quants-md-algo-infra-audit`).
- **Scope:** research view only. Nothing here places, changes or cancels an order, arms trading or changes a risk setting.

![Figure 1. The XOM smile of one expiry before and after the check, and the share of flagged contracts by width of the real quote](before-after.png)

![Figure 2. The implied volatility section with the check, 1280 px and 375 px (MOCK data)](ui-mock.png)

## Problem

The skew, the IV surface and the ATM term structure in Options analytics (`/charts` and `/stock/<symbol>`) take the IV of single contracts. A contract without a real market still has an IV, and that IV looked like skew. In Figure 1 the +10 delta cell showed 73.6 %. The next contract that holds the limits has 26.6 %.

## Acceptance check

1. A contract that breaks a butterfly or calendar limit is flagged, with the limit and the size of the break.
2. The skew, the surface and the term structure do not use a flagged contract. A cell whose contract was flagged and that has no other contract says `flagged`, not `no IV` or `no contract`.
3. A clean surface with rates, dividends, a steep skew or an inverted term structure gives no flag.
4. On real chains the flags fall on contracts with bad quotes, measured with bid and ask, which the check does not see.
5. The GEX estimate and the stored GEX history do not change.

## The check (`packages/api/src/server/iv-arbitrage.ts`)

The QuantData chain has an IV and a delta per contract, and no bid or ask. Each IV becomes a Black-Scholes call price with zero rate and dividend, as in the GEX estimate.

|Limit|Rule|
|---|---|
|Butterfly|In one expiry, the call price is convex in the strike: a price may not lie above the straight line between its neighbours. Strike 0 (worth the spot price) and a worthless call close the two ends.|
|Calendar|At one strike, IV² × time may not fall from one expiry to the next.|

- **Which contract is wrong.** A break names two or three contracts. The check keeps the largest set of contracts that holds the limit and flags the rest. When two sets have the same size, the butterfly check flags the strike further from the money, and the calendar check flags the side further from its own smile. When the sides of a calendar break fit their smiles equally well, or a contract has no smile to compare with, every side is flagged.
- **Long runs.** Up to 24 wrong contracts in a row are recognised between good ones. Past that, the check can flag the good ones instead.
- **Stand-in contracts.** A view takes the next contract that is close enough: 2.5 % of the target strike for the surface, 18 delta points for the skew, and for the term structure 5 % of spot or the strike nearest spot.
- **Tolerance.** A break must be larger than $0.01 per share and larger than 1 IV point. Smaller breaks come from IV rounding, the zero rate or the dividend.
- **Not checked.** The expiry day (its time to expiry changes by the minute, and QuantData does not say which time it uses), contracts deep in the money (more than 5 % of spot, |delta| above 0.6 and past the second in-the-money strike), a contract with no other to compare it with, and every contract when there is no spot price. The page says when the check did not run.
- **What stays the same.** The GEX estimate, the GEX context, the Greek heatmap and the options chain still use every IV. Flow collection stores GEX values as a history, and that history must keep one definition.

## Validation study (2026-12-23)

**Clean surfaces.** Six SSVI surfaces, which have no static arbitrage, with rates and dividend yields from -3 % to +4 % that the check does not know, IVs rounded to 0.1 point, and 1 to 730 days to expiry: 0 flags on 34,314 contracts.

**Injected errors.** One IV moved by 5 or 10 points, on five of these surfaces:

|Size of the error|Found|Good contracts flagged|
|---|---|---|
|$0.05 per share or more|1,253 of 1,264 (99.1 %)|22 in 1,264 runs|
|Less than $0.05 per share|71 of 358 (19.8 %)|19 in 358 runs|

An error worth less than a few cents cannot be told from rounding. This is the main limit of the check: a wrong IV on a very cheap contract can still show.

**Real chains.** 24 end-of-day chains from the public DoltHub database `post-no-preference/options` (SPY, AAPL, TSLA, KO, XOM, GME, F and NVDA on 2025-04-08, 2026-10-14 and 2026-12-21), 2,272 contracts. The check used only IV, strike, expiry and spot (from put-call parity). Bid and ask were used afterwards to judge the flags.

The table has the 2,216 of them that are out of the money or at most 5 % in the money.

|Quoted spread / mid|Flagged|
|---|---|
|Below 10 %|7 of 972 (0.7 %)|
|10-25 %|22 of 401 (5.5 %)|
|25-50 %|46 of 255 (18.0 %)|
|50-100 %|62 of 205 (30.2 %)|
|Above 100 %|103 of 228 (45.2 %)|
|No bid|98 of 155 (63.2 %)|

- Median spread: 143 % of mid for flagged contracts, 10 % for the others.
- 284 flags are butterfly breaks and 61 are calendar breaks.
- Of 519 skew cells, 51 now show another contract (34 of them moved by more than 5 IV points) and 13 say `flagged`.

**Speed.** On an index chain of 26,638 rows, all three views take about 0.05 s when it is clean, 0.1 s with 2 % wrong IVs and 0.15 s with 10 % (wrong = 0.5 to 2 times the true IV; 8-core cloud sandbox).

**Not tested:** a live QuantData chain. The study data has the same fields, but its IVs come from another provider and its strikes are further apart. The flag rate on QuantData can differ; the page shows the count for each symbol.

## Rollback

Revert the pull request. There is no migration and no stored data.
