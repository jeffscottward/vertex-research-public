# Next-day open interest of whale contracts

![Before: 83 of 316 whale contracts had a next-day count. After: each contract is asked by name](before-after.svg)

Card `vertex-whale-oi-store`, built on the Whale view ([whale-flow/design.md](../whale-flow/design.md)).
Terms, rules and states are defined there.

## Problem

The Whale view says whether a large position is still there on the next trading day. In the saved
history, 233 of 316 finished whale contracts had no answer. Most whale contracts do not print again
on the next day, and the stored chain snapshots hold a few expirations only. The prints are deleted
after 14 days, so older results are lost.

## Goals

- Each new whale contract of the six option tickers gets a next-day count when the vendor has one.
- Graded rows stay in the database.
- The history test can use them.

Not in this card: orders, arming, sizes or risk settings; new paid data; whale contracts without a
reported open interest on the trade day; the test at 100 dates (see Limits).

## Decision

The flow collector gets a source `whale_oi`. It stores the whale contracts of each finished day in
`flow_whale_contracts` and asks Quant Data for the daily open interest of each contract. Behavior,
timing and failure rules: [flow-pipeline.md](../../flow-pipeline.md#whale-open-interest).

The endpoint is
[`open-interest-over-time`](https://quantdata.us/api/docs/endpoints/open-interest-over-time), part of
the Quant Data plan that the collector already uses. With a ticker, an expiration and a strike it returns
the call and put open interest of that contract for every session.

|Option for the count|Why, or why not|
|---|---|
|**Quant Data `open-interest-over-time`, per contract**|Chosen. One request gives the trade day and the next day, also for past days and for SPX and NDX. The trade-day count shows whether the history and the prints count the same day|
|Quant Data `open-interest-by-strike` per expiration and session|Needs two requests per expiration, one for each day, and has the same limits|
|Nasdaq chain (`OptionsOpenInterestSource`)|Shows the present count only, without a date. A missed morning is lost, an old value cannot be seen, and index options are not covered|
|More expirations in the chain collector|Stores whole chains to read a few contracts|

Other choices:

- **In `flow.collect`, no new service.** The timer, the key, the request budget and the failure alerts
  exist. At most 4 requests per run keep the worst minute at 36 of 48 collector requests.
- **Both history counts are stored**, also when the prints already have the answer. So the history can
  be compared with the prints.
- **The page calculates the result from the counts** with the same function as the collector, so the
  two cannot use different rules.

## Limits

- **Not tested against the live endpoint.** The build machine has no Quant Data key. Request and answer
  follow the vendor's reference, and an answer with another shape is refused. The deploy steps start
  with a dry run that shows the first live answers. The coverage after the change is not measured yet.
- **The 24 saved sessions keep their result for now.** The first run can only build the last 13 days
  from stored prints.
- **The test at 100 dates must wait.** 24 sessions are saved; the 100th is 2027-04-22.
  It also needs all large prints of those days, which come from database backups, and not
  only the stored whale rows.
- **0 means not reported**, as in the Whale view. A contract that was closed completely ends as
  "No data".
- **A day without whale contracts** is read again on each run until it is 13 days old. That costs a
  few short queries per ticker.

## Acceptance check

|Check|Evidence|
|---|---|
|Prints become stored whales, the history grades them, the view shows the result, a graded row does not change, wrong rows are refused, the rollback works|`tests/integration/database/flow-whale-contracts.test.ts` on real Postgres|
|Other base, unchanged count, missing count, give-up, each kind of failure, budget, dry run, prints of a day that are not complete|`packages/api/src/server/flow/flow-whale-oi-collect.test.ts`|
|Order of prints, history and chain|`packages/api/src/flow/flow-whale-rules.test.ts`|
|Request and answer as in the vendor's reference|`packages/api/src/flow/flow-contract-open-interest.test.ts`|
|The history test uses the stored counts|`research/backtests/whale-flow/test_run.py`|
|Most whale contracts get a result|The query in [flow-pipeline.md](../../flow-pipeline.md#whale-open-interest) after the deploy|

To undo the change, deploy the previous app. The table can stay.
