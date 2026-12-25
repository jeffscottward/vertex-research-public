# Model and Gap columns on the options chain (card `vertex-option-model-gap-chain`)

- **Author:** agent job `vertex-option-model-gap-chain` for Jeff Scott Ward
- **Date:** 2026-12-24
- **Source:** the owner's request of 2026-12-24 about a public video reel on option pricing.
- **Scope:** research display only. Nothing here places, changes or cancels an order, creates a broker draft, arms trading or changes a risk setting.

![Figure 1. The method of the video feeds the model its own answer; this design prices each strike from the other strikes](before-after.png)

![Figure 2. Simplified: from the quotes to the columns, and the historical test](flow.png)

## Overview

The options chain on `/stock/<symbol>` gets two read-only columns per contract. **Model** is the price that the other strikes of the same expiry imply. **Gap** is Model minus the market mid (the middle of bid and ask).

A historical test measured if trades on large gaps earn money after costs. No variant passed. The page says "not proven" and suggests no trade. A passed test would lead only to a separate proposal to the owner.

## The Problem

A public video shows an option chain with the columns Market, Model and Diff. Its code sets the volatility of the model to the contract's own implied volatility and then adds 0.02 to that volatility. An implied volatility is the volatility at which the model returns the market price. So Diff contains solver noise and the price effect of the added 0.02, and no information about the contract.

Vertex trades options only, and only with a defined maximum loss. Its chain shows bid and ask, but nothing shows whether a quote is out of line with its neighbours.

### Current system

- `optionsChain.chain` returns one expiry. It merges Quant Data (analytics), IBKR (live quotes of the 12 strikes nearest the money, in the regular session) and Yahoo Finance (quotes of all strikes, delayed by 15 minutes or more). Each contract names the source of its quote.
- The expected move and the spread endpoint read the same merged chain.
- The Quant lab page has a Cox-Ross-Rubinstein price tree for its calculator.
- Pull request 696 (merged) added `checkArbitrage`, which finds option prices that no consistent market can have.

## Goals

1. Show a model price that does not depend on the quotes of the strike being judged.
2. Measure on stored history if large gaps close, and if a defined-risk structure on them earns money after bid, ask and commissions.
3. Say on the page that the gap is not proven as a trading edge, with the test result in one sentence.

## Non-Goals

- No trade suggestion, no flag and no cost on the page. Structures, costs and flags exist only in the research script.
- No new data source for the page, no paid data, no database table and no migration.
- No fit across expiries. Each expiry is judged alone.
- No change to the existing Greeks, the implied volatility column, the expected move or the spread endpoint.

## Critical User Journeys (CUJs)

### CUJ 1: Read the chain

The owner opens `/stock/AAPL`, tab Options. Each contract shows Bid, Ask, Model and Gap. A line under the table says what the two columns mean and that the gap is not proven. On a phone the four columns come first after the strike.

### CUJ 2: A contract without a model price

A strike at the edge of the chain, or an expiry with fewer than six usable quotes at other strikes, shows "no model". The cell title names what a model price needs. A contract with a model price and no usable quote of its own shows "no gap".

### CUJ 3: Repeat the test

An agent downloads the public chains once, runs the commands of the [report](../../../../research/backtests/option-model-gap/README.md) and gets the same tables from the same files.

## Technical Plan (Architecture)

### The model price of one contract

For the strike K that is judged, both quotes at K (call and put) are left out first. All later steps use the other strikes only.

|Step|Rule|
|---|---|
|Usable quotes|Bid above 0, ask above bid, spread at most 50 % of the mid, last trade at most 7 calendar days old when the source sends its time (not used for live IBKR quotes).|
|Forward price|The price for delivery at expiry that call and put prices imply (put-call parity): the median over the five strikes where call and put cost nearly the same. Without such a pair it comes from the spot price. If it differs by more than 10 % from a known spot price, the strike gets no model.|
|Volatility per strike|The out-of-the-money quote of each strike (put below the forward, call above), solved from its mid.|
|Arbitrage check|`checkArbitrage` in `packages/api/src/server/iv-arbitrage.ts` removes quotes that cost more than their neighbours allow. It gets the forward in place of the spot, because it calculates with a zero rate.|
|Smile|A curve of volatility against ln(strike / forward). A point weighs 1 / error². Its error is half of its bid-ask spread in volatility, at least 0.2 points. K must lie inside the fitted strikes.|
|Price|Black-Scholes at the curve's volatility, plus the early-exercise premium: American minus European price of the same 50-step tree. The step error of the tree mostly cancels in that difference.|

**The early-exercise premium** needs a volatility, and the volatility needs the premium. The solver starts with a premium of zero, solves the volatility, calculates the premium at it, and repeats: at most three rounds, or until the premium changes by less than $0.0005. The forward is calculated twice: first from the raw mids, then without the premiums at that first forward.

The inputs per use:

|Input|Page|Data A|Data B|
|---|---|---|---|
|Rate|4 % (`assumptions.riskFreeRate`)|4 %|4 %|
|Dividend yield|`assumptions.dividendYield`|0|0|
|Spot|Merged spot|`summary.json` of the run|None (parity only)|
|Time|Now to the New York close of the expiry|Time of the run|New York close of the day|
|Last trade|Yahoo|Yahoo|None|

The parity forward carries the main effect of a dividend, so a yield of 0 changes only the early-exercise premium.

**Why the forward replaces the quoted spot.** The spot and the option quotes can be minutes apart. A spot that is too high makes calls look cheap and puts look expensive. A spot that is too low does the opposite.

**Why both quotes at K are left out.** Put-call parity ties the call and the put of one strike. If the put stayed in, a wrong quote at K could still reach the call's model price.

**Why live and delayed quotes never mix.** The stock moves between a live and a delayed quote. In one smile that move would look like a gap. The page fits one smile to the live IBKR quotes and one to all delayed Yahoo quotes. A contract gets the model price of the source that it shows.

**The expiry day** gets no model: the arbitrage check does not run on it, and minutes decide the volatility. The day is the UTC day, so the model already stops in the evening before.

### The three candidate curves

|Name|Curve|Fewest points|Expected weakness|
|---|---|---|---|
|`quadratic`|One parabola through all strikes|5|Too stiff for an expiry with hundreds of strikes.|
|`svi`|Variance = a + d(x - m) + c√((x - m)² + s²), with c ≥ \|d\|. For one m and s the rest is a least-squares problem; m and s come from a 5 x 5 grid that narrows twice. A flat line is the fallback.|8|Can miss a sharp short-dated smile.|
|`local`|A parabola through the six nearest strikes, with weights that fall with the distance|6|A run of wrong quotes can pull it.|

**Choice rule, fixed before the test:** the page uses the curve whose model price lies inside bid and ask most often, counted only on contracts that all three curves can price. The choice uses quotes only and no trade result. In a tie, the simpler curve wins (`quadratic`, then `local`, then `svi`). Only a pass of the page's own curve could change the words on the page. The choice is the constant `CHAIN_SMILE_FIT` in `options-chain-model.ts`.

### Gap, cost and flag (research script only)

- **Gap of a contract** = model price minus market mid, in dollars per share.
- **Structures around a contract:** a vertical (buy 1 of the contract, sell 1 at the next usable strike further out of the money) and a butterfly (buy 2 of the contract, sell 1 at the nearest usable strike on each side at equal distance). Both have a fixed maximum loss, also when every sign is turned around.
- **Gap of a structure** = the sum of quantity x gap over its legs. A gap that all legs share is no edge.
- **Cost of a structure** = for each contract its full bid-ask spread (half to open, half to close) plus $0.0065 per share each way ($0.65 per contract of 100 shares). Exchange and regulatory fees are not included, so real costs are a little higher.
- **Flag** = the absolute gap of the structure is larger than the cost of that same structure.

### API and page

`optionsChain.chain` adds one optional field to each contract:

```text
model?: { price: number (>= 0), gap: number | null }
```

`model` is absent when the contract has no model price. `gap` is null when the contract has no usable quote of its own. Only this endpoint sends the field. The handler keeps the prices with the cached chain read (60 seconds), so the calculation runs once per read.

The page adds Model (two decimals) and Gap (two decimals with a sign) after Ask in both column sets. The note under the table says what they mean, "Not proven", and the test result. It never says "buy" or "sell".

### The historical test

|Part|Rule|
|---|---|
|Data A|Stored Yahoo chain snapshots (`~/.local/share/vertex/option-chain` on `omarchy-rig`), 2026-11-11 to 2026-12-23, one to five runs a day per symbol. Up to three expiries: two monthly and one long-dated (the first days have fewer). 7 funds from the first day; 24 more funds and 98 large stocks only from 2026-12-07 (13 trading days).|
|Data B|Public DoltHub end-of-day chains of the 8 symbols that pull request 696 used (SPY, AAPL, TSLA, KO, XOM, GME, F, NVDA). Its three single days are extended to whole windows, because a gap can only close on a later day. Four windows decide: 2025-04-08 to 05-02, 2026-05-01 to 05-29, 2026-08-03 to 08-28 and 2026-10-14 to 11-06. A fifth window, 2026-11-23 to 12-22, overlaps data A and is only a cross-check. The database repeats the last chain on some holidays; those days are left out.|
|Signal|A flagged structure at run t.|
|Entry|The next stored run of the same symbol, at most three trading days later, at its real quotes: buy at the ask, sell at the bid. Entry at run t itself is a best case and does not count, because delayed quotes cannot be traded.|
|Exit|The first run that quotes every leg, 1, 5 or 10 trading days after the entry (at most three days late), at the opposite side of the real quotes. The owner's exit rule can close it earlier: a position that loses at executable prices closes 3 trading days before expiry.|
|No exit quote|Runs exist on the exit days, but none quotes every leg: counted, not scored. When the data has no run on those days, the trade counts as still open.|
|Direction|Structure gap above 0: buy the structure. Below 0: sell it.|
|Result|Profit or loss as a share of the maximum loss, never below -100 %, because holding to expiry cannot lose more.|
|Excluded|3x leveraged ETFs; any entry whose holding period (with three days for a late exit) touches a calendar week with an earnings date of that stock, because every structure has a short leg; stocks without a date in the DoltHub earnings calendar; and any entry whose planned exit day reaches the expiry, because the data has no price of the stock to settle it.|
|Size|One structure with a maximum loss of $10 to $2,000 (2 % of a $100,000 example account). The owner's premium caps per name count all open positions of that name. The test does not model them.|
|Overlap|One open position per contract and variant.|
|Variants|3 curves x 2 structures x 3 holding periods = 18, all reported.|

**Pass rule.** A variant passes only if all of these hold in data A and in the deciding windows of data B separately:

1. At least 100 trades in at least 10 blocks. A block is a group of consecutive entry days as long as the holding period, because trades of one block share their market moves.
2. The mean of the block means is above 0.
3. Its t-statistic is above the one-sided limit of the t-distribution for a 5 % chance of one false pass over 18 variants (Bonferroni; 3.6 with 10 blocks, 3.1 with 20).
4. More than half of the structure gaps become at least half as small. A gap that turns around and stays large does not count.
5. At most 10 % of the trades have no exit quote.

**What these samples can decide.** Data A has 30 trading days: at most 29 blocks for 1 day, 6 for 5 days and 3 for 10 days. So data A can pass only 1-day variants. A variant with too few trades or blocks is "too few", and its numbers are shown anyway.

**History of the rule.** The first rule had a fixed t-limit of 3 over entry days and flagged a contract by its own gap. The review of this document showed that neighbouring days overlap and that the other legs have gaps too. The rule was changed after a first run on data A, where all 18 variants lost money. Every change makes a pass harder or the result of a single trade better for the trade; none turns a loss into a pass.

The report also shows the median, the result at mid prices without costs (the opposite trade has minus that result) and the share of closed gaps. A later claim that a variant works would also need a comparison with similar structures that were not flagged.

### Result (2026-12-24)

![Figure 3. Mean result of all 18 variants on data A, at mid prices and after costs](result.png)

- **Curve:** `local`. Its model price lies inside bid and ask for 92.8 % of the contracts of data A (`svi` 85.4 %, `quadratic` 74.0 %), and it is also first in data B.
- **Verdict:** no variant passes. With `local`, 81 % of the vertical gaps and 85 % of the butterfly gaps of data A are at least half as small after one day, but the vertical loses 26.6 % and the butterfly 63.5 % of the maximum loss after costs.
- **Page:** "Not proven", and no structure is suggested. All numbers and limits are in the [report](../../../../research/backtests/option-model-gap/README.md).

## Alternatives Considered

### Alternative A: Copy the video's method

Rejected: the contract's own implied volatility returns the contract's own price.

### Alternative B: Use the implied volatility column of the chain

Rejected: the providers' values disagree between the call and the put of one strike, and their method is unknown. The volatility is solved from bid and ask instead.

### Alternative C: Fit one surface over all expiries

Rejected for now: the page reads one expiry per request. A surface needs every expiry of the symbol from the provider for each view.

### Alternative D: A separate endpoint for the model

Rejected: the page would need a second request, and the model could belong to another cached quote than the row beside it.

### Alternative E: Show a flag on the page

Rejected: the test does not support it. A mark on a contract reads as advice.

### Alternative F: A trained pricing model

Rejected: six weeks of stored chains are too few to train and test it.

### Evidence for the method choices

Five trading knowledge bases (`quantfinancetogo`, `spreadstrader`, `kwaant`, `tom-vorwald`, `quantstackai`) got one neutral question on 2026-12-24. None has a source on smile fits, quote filters or gap thresholds. Their sources support counting real costs and testing on more than one market. The other choices were made from first principles and from the review of this document.

## Risks and Mitigations

|Risk|Effect|Mitigation|
|---|---|---|
|A reader takes the gap as a trade signal|A trade that loses its costs|"Not proven" with the test result under the table; no flag, no order link|
|Wrong quotes at neighbouring strikes|Wrong model price|Quote rules, weights by spread, arbitrage check|
|Delayed quotes|The gap can be gone already|Live and delayed quotes stay apart; the existing note names the delay|
|A cash dividend before expiry|Calls just before the ex-dividend day are priced a little too low|Known limit; the forward carries most of the effect|
|Calculation time blocks other requests|Slow page|Once per cached read; measured below|
|Early assignment of a short leg|A loss outside the test|Named in the report as not modelled|
|Security|None: no new input, source, secret or stored data|The endpoint stays operator-only|

## Non-Functional Requirements

- **Speed** on `omarchy-rig`: 0.18 s for a SPY chain with 563 contracts, 0.05 s for a stock chain with 156 contracts.
- **Failure:** too few quotes, an expired chain, or a missing spot without any call-put pair give contracts without `model`. With a pair, the forward comes from parity and no spot is needed. The chain itself does not change.

## Additional Resources

- [Arbitrage flags in the IV views](../vertex-iv-surface-arbitrage-flags/design.md) (pull request 696)
- [Report of the historical test](../../../../research/backtests/option-model-gap/README.md)
- DoltHub databases `post-no-preference/options` and `post-no-preference/earnings`

### Future Improvements

- Repeat the test when data A has 100 trading days (about April 2027).

## Detailed Implementation Plan

Each phase builds and passes its tests before the next one starts.

|Phase|File|Change|
|---|---|---|
|1. Tree|`packages/api/src/options/binomial-tree.ts`, `binomial-tree.test.ts` (create)|`crrParams` and `priceCrr`, moved from the web calculator. The node prices are calculated once per tree.|
|1|`packages/api/src/index.ts`, `apps/web/src/features/quant-lab/roadmap-pricing.ts` (modify)|Export and import of the two functions only.|
|2. Model|`packages/api/src/options/option-smile.ts`, `option-smile.test.ts` (create)|`fitSmile(fit, points, x)` with the three curves.|
|2|`packages/api/src/options/option-model-gap.ts`, `option-model-gap.test.ts` (create)|`usableQuote` and `modelGaps(input, fit)`. Reuses `impliedVolatility` (`portfolio-risk-math.ts`, which has a fixed 4 % rate: spot and price are restated at that rate), `blackScholes`, `checkArbitrage` and `median`.|
|3. Test|`scripts/research/option-model-gap.ts`, `option-model-gap.test.ts`, `scripts/research-option-model-gap.ts` (create), `package.json` (modify)|`bun run research:option-model-gap`, commands `trades` and `report`. Reuses the NYSE calendar, `mean`, `stdev`, `median` and `studentTQuantile`. Output is CSV and Markdown.|
|3|`research/backtests/option-model-gap/fetch_dolthub.py`, `README.md` (create)|Download of the chains and the earnings dates; the report.|
|4. API|`packages/api/src/contracts/options-chain.ts`, `packages/api/src/server/options-chain.ts`, `packages/api/openapi.json` (modify)|The optional field, the handler and the generated interface file (`bun run openapi:generate`).|
|4|`packages/api/src/options/options-chain-model.ts`, `options-chain-model.test.ts` (create), `options-chain.test.ts` (modify)|`chainModelPrices` and `withModelPrices`: one smile per quote source.|
|5. Page|`apps/web/src/features/stock-detail/options-chain-table.tsx`, `options-chain-table.test.tsx`, `fake-gateways.ts` (modify)|The two columns, the note and the example data.|
|6. Docs|`CHANGELOG.md`, `docs/data-sources-and-platform-roles.md` (modify)|What changed, and where the values come from.|

### Verification Plan

1. Unit test: change the quotes of the judged strike far from their value, for each curve. Its model price stays exactly equal. The test must fail on two deliberately wrong versions: one that keeps the strike in the smile, and one that keeps it in the forward.
2. Unit test: on a chain made from a known smile, each model price is within two cents of the true American price, and a quote shifted by $0.40 gives a gap of $0.40 (within $0.05).
3. Unit tests of each quote rule, the forward, the structures, the costs, the exits and each step of the pass rule. New files have 100 % coverage.
4. Contract, handler and component tests of the new field and the two columns.
5. The historical test on both data sets. The report states dates, counts and all 18 variants.
6. Screenshots of the live page after deployment, dark, at desktop width and 375 px.

### Rollback

Revert the pull request. There is no migration and no stored data.
