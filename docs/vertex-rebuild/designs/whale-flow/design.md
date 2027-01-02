# Whale view of the option tape

![Three filters on one day of sweeps, then the next-day open interest result](rules.svg)

Card `vertex-whale-flow-filter`, base `2f131f8be`. On 2026-12-06 the owner asked to add the rules of a
third-party guide on large option flow (owner Discord message, private). This document and the page
state those rules in our own words. The guide itself is not in the repository.

## Problem

The option tape on `/flow` lists stored prints, one row per print. It cannot answer two questions:

- Which contracts got large, urgent buying or selling over a whole day, in several prints?
- Was the added open interest still there on the next trading day?

## Goals

- The tape gets a **Whale** choice. It lists the contract days that pass the rules below.
- Each row shows the next-day open interest result **where that open interest is known**. In the saved
  history it was known for 83 of 316 finished cases (see Limits). Since card `vertex-whale-oi-store`
  the flow collector also stores the daily open interest of each whale contract
  ([design](../whale-oi-store/design.md)).
- The normal tape filters get `$1M+` and `30–365D`. They test single prints among the newest 200 that
  the tape loads, not day totals.

## Non-goals

This is a research view. It places no order, makes no order draft, arms nothing and changes no size,
cap or risk setting. No strategy reads it. The page says that a whale print can be a hedge and that
the view is no trade advice.

## Existing system

The flow collector reads option prints from Quant Data during option hours and stores them in
`flow_option_prints` for 14 days
([live option-print tickers](../../flow-pipeline.md#live-option-print-tickers-migration-0095)). It covers SPY, SPX, QQQ,
NDX, IWM and NVDA, and prints of $10,000 or more. A second collector stores chain snapshots with open
interest (`option_chain_snapshots`): three times a day for SPY, QQQ and IWM, twice a day for NVDA. It
reads up to three monthly expirations at a time: the next ones, and one of about a year.

Quant Data's own flags `opening` and `volume_over_oi` describe one print. The unusual activity list
groups flagged prints over a rolling window. Neither gives a sweep total per trade day, and neither
looks at the next day.

![Stored prints and chain snapshots feed the Whale view; there is no order path](data-flow.svg)

## Terms

- **Premium:** dollars paid. **Size:** number of contracts.
- **Open interest:** the number of open contracts, counted once a day. The value seen during a day
  describes the positions before that day's trades. The value 0 means "not reported", because Quant
  Data also sends 0 for contracts that hold positions.
- **Sweep:** an order that is filled on several exchanges at once. Prints with the Quant Data label
  `sweep` or golden sweep count as sweeps.
- **Contract day:** all stored prints of one option contract on one New York calendar day.
- **Base (`B`):** the largest open interest above 0 on the prints of the contract day.
- **Next day:** the first NYSE trading day after the trade day.
- **Direction:** the larger of bullish and bearish sweep premium, by the sentiment label of Quant
  Data. Equal is "Mixed". It is an estimate of the vendor and does not show intent.

## Rules

The limits and the next-day result are pure functions in `packages/api/src/flow/flow-whale-rules.ts`.
The SQL read adds up the sweeps and applies the same premium and time limits first. A unit test checks
that the history test uses the same limits.

|Rule|Condition|First failing value|
|---|---|---|
|Print type|Only sweeps count for premium and size|Blocks, splits and single prints; `otherPremium` carries their premium|
|Premium|Sweep premium of the contract day is $1,000,000 or more|$999,999|
|Time|30 to 365 calendar days from the trade day to expiration|29 and 366|
|Size above open interest|Sweep size is above `B`|Size equal to `B`|

The last rule is the guide's test for a new position: a trade larger than all open contracts cannot
only close them. It is an inference, not proof. Several closing trades of one day can pass it.

A contract day that passes the first three rules, but has no base, stays in the list. The page counts
it as "Not checked" and not as a whale contract.

From 180 days to expiration (6 months) the row says that the position can lose before it gains
(`early`).

### Next-day result

`S` is the sweep size and `N` is the next-day open interest. The first matching line applies:

|Result|State|Condition|
|---|---|---|
|No data|`no_data`|`B` is not known|
|Waiting|`waiting`|`N` is not known, and the option session of the next day has not closed|
|No data|`no_data`|`N` is not known after that close|
|Still open|`still_open`|`N >= B + S`|
|Gone|`gone`|`N <= B`|
|Partly open|`partly_open`|Every value between; the row shows `(N - B) / S` as a whole percent from 1% to 99%|

These names describe total open interest. They do not prove what the original buyer or seller did.

`N` comes from the contract's own prints of the next day (the largest value above 0). If they report
none, it comes from the stored daily history of the contract (`flow_whale_contracts`, card
`vertex-whale-oi-store`), if the history shows `B` on the trade day. Otherwise it comes from the newest
chain snapshot of that day with a value above 0, under one condition:
the chain value of the trade day equals `B`, and the next-day value differs from `B`. Otherwise `N` is
not known.

The condition is necessary because the chain snapshots often hold an old value. Where the prints show
a change, the chain still held the value of the day before on 659 of 4,595 contract days, and on 140 of
206 on 2026-12-24. Such a value would read as "Gone". The condition costs little: open interest stayed
the same on 924 of 32,774 contract days with more than 100 stored contracts traded (2.8%). Both counts are in `results.md`.

## Method decisions

On 2027-01-01 one neutral question went to six trading knowledge bases of the local `kb-chat` service.
All six said that their sources do not cover this method, so their answers are reasoning and not
evidence. [kb-answers.md](kb-answers.md) has the question and the answers.

|Question|Decision|Reason|
|---|---|---|
|Open interest between "still open" and "gone"|A separate result with the share that is left|The guide gives no rule. All six answers propose a partial state; no answer has a source for a fixed cut|
|Do blocks and splits count?|No; their premium is shown apart|Blocks are often negotiated or hedged. Four answers agree, one proposes to test both, one has no view|
|Horizons of the history test|1, 5 and 20 trading days|All six name them|
|Control group|Same ticker and day: all other large prints, and sweeps that only fail the open interest rule|The second group has the same premium limit and the same 30 to 365 day limits. All six answers compare with prints below the rule|
|Number of cases|No verdict below 100 dates|Our own minimum, at the low end of the answers (about 100 to several hundred)|

## Alternatives considered

|Option|Why not|
|---|---|
|Filter the loaded tape in the browser|The tape loads the newest 200 prints, so day totals and the next day are missing|
|Store graded whale rows in a table|It needs a migration and a daily job. Reading on demand is enough for 14 days. The follow-up card added it: [whale-oi-store](../whale-oi-store/design.md)|
|Use prints only for the next day|Loses 13 of 83 known results. The task asks to reuse the chain snapshots. Look at this again when the follow-up card lands|
|Ask a vendor for open interest on each page view|Limited to saved data by the task|
|A premium limit per ticker instead of $1,000,000|The guide gives a fixed limit; a second limit has no source|

## Interface

`flow.optionWhales` (`GET /flow/option-whales`, schema `flow-option-whales.v1`). Signed-in operators, the
read-only viewer account and active guest accounts can call it, like `flow.optionBubbles`. The
owner opened the flow reads to guests on 2026-12-20; this read adds sweep totals of 13 days, which the
other guest reads do not show. API keys cannot call it.

Input: `ticker`, one of SPY, SPX, QQQ, NDX, IWM, NVDA (default SPY). `FlowOptionWhalesSchema` in
`packages/api/src/contracts/flow.ts` is the full output contract. The fields that need an explanation:

|Field|Meaning|
|---|---|
|`fromDay`|First trade day of the read: today minus 13 calendar days. The store deletes prints after 14 days, so an older day would be incomplete|
|`incompleteDays`|Trading days with print ranges that the collector has not read yet (`flow_option_gaps`). Totals of these days can be too small, and the page says so|
|`withinOpenInterest`|Number of contract days that only failed the open interest rule|
|`truncated`|More than 200 rows matched, or the read reached 5,000 candidates|
|`whales[].openInterest`|`B`, or null when it is not reported|
|`whales[].nextDay`|`day`, `state`, `openInterest` (`N`), `source` (`prints`, `history` or `chain`) and `keptShare`, null without `B` or `N`|

Rows are sorted by trade day (newest first), then by sweep premium. A failed read returns the usual
error of the flow procedures. Without a chain repository the result uses prints only.

### Files

|Part|Files|
|---|---|
|Rules|`packages/api/src/flow/flow-whale-rules.ts`, `packages/api/src/nyse-calendar.ts` (`nextNyseTradingDay`), `packages/api/src/flow/flow-options.ts` (`dominantSentiment`, moved from the smart money code)|
|Reads|`packages/db/src/server/flow.ts` (types), `packages/db/src/server/flow/options.ts` (`readWhaleCandidates`, `readOptionDayOpenInterest`), `packages/db/src/server/option-chain-snapshots.ts` (`readOpenInterest`)|
|API|`packages/api/src/contracts/flow.ts`, `packages/api/src/server/flow/flow-option-whales.ts`, `packages/api/src/server/flow.ts`, `packages/api/src/server/guest-access.ts`|
|Page|`apps/web/src/components/portal/flow/flow-option-whales.tsx`, `apps/web/src/components/portal/flow/flow-option-tape-panel.tsx`, `apps/web/src/features/flow/option-whales-view-model.ts`, `apps/web/src/features/flow/use-option-whales.ts`, `apps/web/src/features/flow/option-tape-view-model.ts`|
|History test|`research/backtests/whale-flow/run.py`. It repeats the rules in SQL and prints the rules version|

This card has no migration and no new vendor request. Both came with
[whale-oi-store](../whale-oi-store/design.md).

## Limits

- **Next-day coverage.** 233 of 316 finished whale cases have no next-day value, and 97 more contract
  days have no base. Together that is 330 of 413 (80%). The known results are no random sample, so
  their shares are no rates for all whales. The cause: a whale contract often does not print again the
  next day, and the chain collector stores a few monthly expirations only, no weekly ones, and no SPX
  or NDX. The GEX read cannot help, because it has open interest per strike, summed over all
  expirations. Card `vertex-whale-oi-store` closes this gap for new days: the flow collector reads the
  daily open interest history of each whale contract ([design](../whale-oi-store/design.md)).
- **Small prints.** The collector stores prints of $10,000 or more. Smaller fills of a sweep are not in
  the totals.
- **No SPX whales in the stored data.** None of the 278,020 SPX prints from 2026-11-06 to 2026-12-31 is a sweep, because SPX
  options trade only at Cboe. The page says so.
- **Net number.** Open interest joins the trades of everyone. Contracts that open and close on the same
  day never show in it.
- **Spreads and rolls.** One leg looks like a one-sided trade. Size adds bullish and bearish sweeps.
- **True zero.** A contract with no open positions also reports 0, so a new contract cannot be checked
  and a fully closed one shows "No data".
- **NDX on a third Friday.** NDX and NDXP contracts can share strike and expiration. The prints do not
  tell them apart, so their totals can be joined.

## History test

![Next-day results, and the difference to all other large prints](history.svg)

Method, written before the first run:
[README.md](../../../../research/backtests/whale-flow/README.md). Two reviews found faults in the first
version; the README lists each fix. All numbers:
[results.md](../../../../research/backtests/whale-flow/results.md).

The test covers 24 sessions from 2026-11-27 to 2026-12-31, 875,652 prints and 332 whale contracts.
Older prints came from saved database backups. The table gives the return of the underlying in the
trade direction without the average drift of the ticker, whales minus control on the same ticker and
day, averaged per date. Here the direction uses only the sweeps up to the print that completed the
rules; the page uses the whole day.

|Horizon|Control|Whale cases|Dates|Difference|95% interval|
|---|---|---|---|---|---|
|1 day|All other large prints|304|23|-0.15%|-0.60% to +0.27%|
|1 day|Size within open interest|302|23|-0.11%|-0.63% to +0.40%|
|5 days|All other large prints|275|19|-0.60%|-1.60% to +0.34%|
|5 days|Size within open interest|273|19|-0.40%|-1.58% to +0.69%|
|20 days|All other large prints|40|4|-1.45%|-2.54% to -0.58%|
|20 days|Size within open interest|38|4|-1.11%|-2.07% to -0.28%|

One day after the signal the underlying was ahead of its drift in the trade direction in 46% of the
cases. Every 1-day and 5-day interval includes zero. The 20-day rows are below zero, but they rest on
4 dates with almost the same 20 days, so they prove nothing. The verdict is **too few cases**: 23
dates, and the rule needs 100. The view shows no proven signal, and the page says so.

## Acceptance check

|Check|Evidence|
|---|---|
|$999,999 and $1,000,000; 29, 30, 365 and 366 days; size equal to and above open interest; next-day values at, above, between and below the two limits; open interest missing; old chain values; early close|`packages/api/src/flow/flow-whale-rules.test.ts`|
|Several sweeps that add up, blocks left out, New York day limits, open interest 0|`tests/integration/database/flow-option-whales.test.ts` on real Postgres|
|Assembly, unread ranges, truncation, no chain repository|`packages/api/src/server/flow/flow-option-whales.test.ts`|
|Page states and texts|`apps/web/src/components/portal/flow/flow-option-whales.test.tsx`, `apps/web/src/features/flow/option-whales-view-model.test.ts`|
|Dark screenshots with saved data, desktop width and 375 px|Job report outside the repository, because the rows are vendor data|
|History report with the number of cases|`research/backtests/whale-flow/results.md`|

The pull request is merged with green CI. This card deploys nothing.

## Risks

|Risk|Mitigation|
|---|---|
|The view reads like a trade signal|The caution above the list says that the history test found no proven signal|
|Slow read|With 240,919 prints of all tickers stored, the SQL totals of SPY take 45 ms on the production database (`EXPLAIN ANALYZE`, read-only, 2027-01-01)|
|An old chain value reads as "Gone"|The chain condition above, with tests|
|A missing print range hides a whale|`incompleteDays` on the page|

To undo the change, revert the merge commit. No data changes are needed.
