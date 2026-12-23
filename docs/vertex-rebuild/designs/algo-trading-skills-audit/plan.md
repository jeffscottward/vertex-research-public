# Plan: Algo-Trading-Skills audit and the share check

![Before: a warning text only. After: each option that can turn into shares, with status, reason and share count.](before-after.svg)

Card `vertex-quants-md-algo-infra-audit`, 2026-12-23. Written before the code and changed once after a fresh-context review.

## Goal

1. Compare the options and execution-quality modules of [Algo-Trading-Skills](https://github.com/HimanshuJ16/Algo-Trading-Skills) (Apache-2.0, commit `925e831b`) with Vertex and record one verdict for each module.
2. Close the most valuable gap that is safe to close in this job.

## Acceptance check

- [x] Each of the 103 modules in scope has one verdict, and each cited file and function exists (checked by script).
- [x] The Risk tab lists each held option that can turn into shares, with status, reasons and shares.
- [x] Known cases give the correct status: expiry today, expiry in three sessions, after the close, no time value, dividend worth more than the time value, spread legs that cancel each other, adjusted contract, cash-settled index option.
- [x] Missing or old data never shows as clear.
- [x] No order, arming, risk cap or risk gate changes.

## The gap

The owner rule is "no shares ever". Verticals and calendars have a short American option. When its holder exercises, the account holds shares. An option in the money at expiry is also exercised automatically.

|Code before this change|What it does|What was missing|
|---|---|---|
|`services/execution/vertex_execution/paper_deploy/exit_rule.py`|Closes held paper spreads in the money at 15:45 on expiry day|Real positions, early exercise|
|`infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py`|Adds "the short leg can be assigned early" to an order check|A fixed text; no check of the held option|
|`services/execution/vertex_execution/settlement.py`|Classifies one exercise or settlement event|Only tests call it|
|`services/research/strategies/wheel.py` `early_exercise_review`|Reviews one wheel position|Research only; needs supplied quotes|

## Design

`ibkrMonitor.riskReport` returns one more section, `shareRisk`. The Risk tab shows it as a table. `packages/api/src/portfolio-risk/share-risk.ts` is a pure function. The rules, their limits and the data path are in [portfolio-risk-report.md](../../portfolio-risk-report.md#options-that-can-turn-into-shares).

Decisions:

- **One source for price and dividends.** One Yahoo chart request gives both. The stored `openbb_corporate_actions` rows cover 17 names only, and the request database closes before the positions are known.
- **Price age follows the session.** During the session the quote and the IBKR data can be five minutes old. Outside it both must be from the last close or later.
- **Early and large.** The dividend check takes the shortest gap and the largest recent amount of two years. A warning too many is better than one too few.
- **Long options are in the table near expiry only.** Their holder decides about early exercise, but automatic exercise at expiry also creates shares.
- **No probability.** The clearing house and the broker choose who is assigned.

## Plan review

A fresh-context reviewer read the first plan and reported 12 findings. All are resolved:

|Finding|Result|
|---|---|
|Old or missing IBKR data, old quotes, missing dividends could show as clear (1, 2, 4)|Feed, quote and dividend checks give "not fully checked"|
|No rule after the close and on later days (3)|"Expired" rows ask for the exercise result; NYSE calendar with early closes|
|Two dividend sources; one query could lose names (5)|One source: Yahoo|
|Ex-date on expiry day was not counted; tolerance not defined (6)|The earliest possible ex-date counts up to and on the expiry day|
|Legs of a spread shown alone (7)|Long legs near expiry and net shares per expiry|
|Adjusted contracts (8)|Unknown when the value is not 100 times the mark; the remaining limit is documented|
|Short options could disappear (9)|Each one has a status or is counted|
|Cash-settled list not exact (10)|One exact list|
|Table of existing code incomplete; delivery steps missing (11, 12)|Corrected above; OpenAPI and docs are part of the change|

One part of finding 2 is not followed: outside the session a price from the last close can give "clear", because the option mark is then also from about that time. Some fund options trade 15 minutes longer and before the open; the page documents this limit.

## Code and document review

Two fresh-context reviewers read the full diff at `9472e506`. All findings are resolved:

|Finding|Result|
|---|---|
|The dividend estimate was too late or too small for uneven payers (QQQ, KO, DIA, NVO, RIO, BHP, VXUS)|Earliest date and largest amount of two years, a "not fully checked" band up to 1.5 times the largest dividend, and a replay on 2,009 real ex-dates|
|Long options that cannot be read were not counted|Counted, and the net shares are then not shown|
|An option 1.1% out of the money was clear on expiry day|Expiry day is never clear; within three sessions the band is 5%|
|100 shares per contract was assumed without proof|The share count is known only when value and mark prove it; a mark that does not fit the price is reported|
|A 20-minute-old quote against a newer mark; IBKR times in the future|Five minutes in the session, last half hour outside it, no future times|
|The third summary line could be longer than its limit and fail the report|Limit raised, with a test at the largest input|
|Net shares of 0 near a strike looked safe|No sum while a leg is within 1% of its strike|
|The mark hides a low bid|A watch below 5% of the mark; limit documented|
|Distance to the strike was a share of the price, not of the strike|Corrected|
|Four inexact rows in the audit; one verdict too high|Corrected: 17 covered, 21 partial|

A second round at `92e538e8` found four minor points, all resolved: no net shares with old data, the 5% band measured from the strike, the names of options that cannot be read, and one audit row with an old rule. A third round at `de42fe7e` found three minor points, all resolved: no net shares when a mark does not fit the price, texts that still said 16:00 after the early-close fix, and the gamma context, which the early-close fix did not change.

## Not built here

Effective spread and real slippage need the quote at order submit, which Vertex does not store. That changes the submit path: card `vertex-order-quote-capture-tca`.

## Test and revert

Unit tests for each rule and limit, procedure tests for the data path, component tests for the table and an E2E page test with mock data. There is no migration. Revert the merge commit.
