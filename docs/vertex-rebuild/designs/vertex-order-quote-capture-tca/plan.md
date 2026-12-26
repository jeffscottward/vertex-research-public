# Save the option quote at order time and measure fill costs

Card `vertex-order-quote-capture-tca`. The owner was asked on 2026-12-25 whether to build ticket warnings only, or also save the quote at order time to measure fill costs. He chose both (owner Discord message, private). This plan is the second part. Because it adds lines to the order submit code, the owner decides again before the merge.

![Before and after: today the bid and ask are gone after the order; after this change a filled order with a saved quote has a known cost](before-after.svg)

## Part 1: Feature spec

### Problem

Vertex sends an option order and keeps the order, but not the bid and ask at that moment. The owner cannot see what a fill cost compared with the market. IBKR gives Vertex the fills of the current day only, and Vertex does not store them.

### Terms

|Term|Meaning|
|---|---|
|Order|A live option order that the owner sends from Vertex: one contract, or a combo of 2 to 6 legs|
|Order bridge|The service on QuantVPS that passes Vertex orders to IBKR|
|Quote book|The last live bid and ask that the web server read for each contract, kept in memory|
|Fill|One IBKR execution. An order can have several|
|Structure|The type of the order: single call, single put, vertical, calendar or other combo|
|Markout|How far the price of the contract is from the fill price some time after the fill|
|Margin check|The existing job that reads the IBKR portfolio every 5 minutes on weekdays from 09:00 to 16:55 New York time|

### Goals

1. A sent order stores the bid and ask that the server already had for each leg. When the server had none, the order is counted as an order without a quote.
2. IBKR fills of these orders are stored and joined to that quote.
3. A read-only report shows effective spread, share of the quoted spread paid, slippage, cost and markout per symbol and structure, with the sample size, the quote age and the number of fills that have no usable quote.

Success means that every order with a stored quote and fill has its cost in the report, and that the order result, its records and its response time are the same as before.

### Not in scope

Order rules, sizes, caps, gates, the kill switch, arming, the order bridge and engine code do not change. Share orders, simulated orders and commissions are not measured. Card `vertex-order-ticket-market-checks` ("the ticket card" below) owns the price suggestions and the live quote read of the order ticket.

### How it works

![Data flow: the quote is copied from memory before the send and stored after the order is finished](flow.svg)

1. Pages of Vertex already read live IBKR option quotes. Each reader puts what it saw into the quote book.
2. When an order is sent, the server copies the quotes of its legs from the book. It asks nobody for a quote.
3. After the order is finished, the server stores the copy.
4. The margin check already reads all IBKR fills of the day. The server stores the fills that belong to Vertex orders, and later the IBKR mark of the filled contracts.
5. The report joins the three and shows averages.

### Rules

1. **The order comes first.** Before the order is finished, the capture only reads memory. The database write starts after the order result and all order records are done. The response does not wait for it. A capture that fails or hangs changes nothing in the order result.
2. **Only the quote the server had.** The capture never asks for a new quote. A missing quote stays missing. A stored quote is never changed.
3. **Usable quote.** An order is measured only when every leg has a live IBKR quote that is at most 120 seconds old when the order is sent. (Go-live drafts already use this age limit.) Bid and ask must both be above 0, and the ask must not be below the bid. Otherwise the order is counted under the first reason that fits, in this order:
   - `missing`: no stored quote, or a leg without one;
   - `stale`: a leg quote older than 120 seconds;
   - `one-sided`: a leg without a bid or without an ask;
   - `crossed`: a leg with the bid above the ask.
4. **Fills prove the order.** Only orders with a stored IBKR fill are measured. An order that was cancelled after a partial fill is measured on the filled part. An order with an unknown outcome is measured when its fill arrives. An order with a stored quote and no fill is counted as "no fill stored": it is open, cancelled, expired, not taken by IBKR, or its fill was not read. An order that the bridge refused before IBKR stores nothing. A sent order without any quote still gets a row, so it can be counted.
5. **A combo is one order.** Its legs are added with their sign and ratio. A combo whose legs are not filled in the ratio of the order is counted as `uneven-legs` and is not measured.
6. **No account data.** No account number, net liquidation or user id is stored in the new tables or shown in the report. The report is open to the same people as the portfolio monitor: the operator and the read-only viewer. Agent keys are refused.

### Formulas

All prices are per share. One contract is 100 shares.

|Symbol|Meaning|
|---|---|
|`s`|+1 for a leg that is bought, −1 for a leg that is sold|
|`r`|leg ratio (1 for a single option)|
|`b`, `a`, `m`|bid, ask and midpoint `(a + b) / 2` of the leg at order time|
|`p`|average fill price of the leg, weighted by contracts|
|`u`|filled units: contracts for a single option, combos for a combo|

Net prices are cash paid per unit. A debit is positive, a credit is negative. A single sell therefore has a negative net price.

- Fill `P = Σ s·r·p`
- Midpoint `M = Σ s·r·m`
- Far side `T = Σ s·r·(a if bought, b if sold)`: the price of an immediate fill at the quote
- **Quoted spread** `= Σ r·(a − b)`
- **Effective spread** `= 2 × (P − M)`: 0 at the midpoint, equal to the quoted spread at the far side
- **Share of the quoted spread paid** `= effective spread / quoted spread`. It compares cheap and expensive options.
- **Slippage** `= P − T`: 0 at the far side, negative when the fill was better than the quote, positive when it was worse
- **Cost** in dollars `= (P − M) × u × 100`
- **Markout** after a time `h` `= Σ over fills of s·q·(mark after h − fill price) / u`, where `q` is the contracts of that fill

A positive spread, slippage or cost means that the order paid more than the midpoint or the quote. A positive markout means that the contract was worth more than its fill price for a buy, or less for a sell. Markout starts from the fill price, so it includes the spread that was paid: an unchanged market gives a small negative markout.

A group (symbol and structure) shows averages weighted by units, the sum of the cost, the number of orders and fills, the average quote age per order (of a combo: its oldest leg quote), and for each markout the number of orders behind it. The share of the quoted spread is the group effective spread divided by the group quoted spread. A group with fewer than 10 orders is marked "small sample".

![One worked example for a buy: bid 2.00, ask 2.20, fill 2.15](worked-example.svg)

|Case|Quote at order time|Fills|Quoted spread|Effective spread|Slippage|Cost|Mark after 30 min|Markout|
|---|---|---|---|---|---|---|---|---|
|Buy|2.00 / 2.20|5 at 2.15|0.20|0.10|−0.05|$25|2.30|+0.15 ($75)|
|Sell|2.00 / 2.20|3 at 2.05|0.20|0.10|−0.05|$15|2.00|+0.05 ($15)|
|Buy 10, partly filled|2.00 / 2.20|2 at 2.10, 4 at 2.20|0.20|0.1333|−0.0333|$40|2.30|+0.1333 ($80)|
|Combo, 2 units: buy the 100 call, sell the 110 call|5.00 / 5.20 and 2.00 / 2.10|5.15 and 2.04|0.30|0.12|−0.09|$12|5.40 and 2.10|+0.19 ($38)|

### Markout times

- **30 minutes:** the first mark from 30 to 60 minutes after the fill.
- **1 day:** the first mark from 24 to 120 hours after the fill. The long window covers weekends and holidays.

Marks are stored only during the US regular session, at the 5-minute margin check, and only while the account values from IBKR are fresh (the same test as the margin alert). A fill in about the last 35 minutes of the session has no 30-minute markout. An order has a markout only when every one of its fills has a mark.

The mark is the IBKR position mark, so no new market data request is needed. IBKR reports it only for contracts that are still held. **An order that closes the whole position has no markout, and neither has a position that was fully closed before the mark time.** The markout therefore describes contracts that were still held: opening orders and partial closes. The report shows how many orders each markout covers.

### Structures

|Structure|Rule|
|---|---|
|Single call, single put|One leg|
|Vertical|Two legs, one bought and one sold, ratio 1 each, same expiry and right, different strikes|
|Calendar|Two legs, one bought and one sold, ratio 1 each, same strike and right, different expiries|
|Other combo|Everything else, also diagonals, ratio spreads and iron butterflies|

### Alternatives considered

|Alternative|Why not|
|---|---|
|Ask IBKR for a quote when the order is sent|The bridge quote read uses the IBKR connection and lock of the order run, so the order would wait|
|Ask right after the order|It is a newer quote. The order itself may have moved it|
|Put the quote into the order intent record that is written before the send|It would remove one table and the write after the order. But the order is refused when that record cannot be written, so measurement data would become part of an order-critical write|
|A separate timer that collects fills|One more service to install and watch. The margin check already reads the same data at the right times|
|Slippage against the midpoint|It would be half of the effective spread. Against the far side it is `(effective spread − quoted spread) / 2`: the same data, read as better or worse than the price that was shown|
|Marks from new option chain requests|They would cover closed positions, but need new IBKR requests for each filled contract. Can be added later|

### Risks and limits

|Risk|What happens|
|---|---|
|The server has no fresh quote for the contract|The order is counted as `missing` or `stale`. Expect low coverage until the ticket card is live: today only the options chain page and the go-live draft page read live quotes, and the chain covers stock tickers and the 60 strikes nearest the price|
|The web server restarts|The quote book is empty until the pages read quotes again|
|A limit order rests and fills later|Its cost is measured against the quote at the send, so it includes the market move until the fill and can be negative. The report shows how many orders had a fill more than 5 minutes after the send (`restedOrders`)|
|The margin check does not run until the end of the day|The fills of that day are lost, because IBKR sends only the current day. The report shows the time of the last stored fill and the orders with no fill stored|
|Leg quotes of a combo have different times|Each is at most 120 seconds old. The report shows the average quote age. The combo quote is the sum of the legs, not the market of the combo itself|
|The options chain read takes up to 14 seconds and gives all its quotes the end time|A quote can be up to 14 seconds older than its age says. It is always from before the send|
|IBKR can write another expiry in the fill than in the order (index options that settle in the morning, for example monthly SPX; not checked on real data)|The order would show as `uneven-legs`. Stock and ETF options are not affected|
|The IBKR mark has no time of its own|IBKR renews account marks every few minutes. This is why there is no 5-minute markout|

## Part 2: Detailed implementation

### What exists

|Data|Today|
|---|---|
|Sent orders|`audit_records`, action `vertex.order.intent`, entity id = `orderRef`. Not changed|
|IBKR fills|`executions` in the portfolio snapshot (`fetchPortfolioMonitor` in `packages/api/src/server/portfolio-monitor.ts`), current day only. No table stores them. `vertex_receipt_fills` holds only a cumulative quantity of the native engine|
|Regular read of the snapshot|`marginAlert.check` (`packages/api/src/server/margin-alert.ts`)|
|Live option quotes|IBKR rows of the options chain (`options-chain-ibkr.ts`) and spread quotes of go-live drafts (`golive-live-quotes.ts`), both in `packages/api/src/server`|

### Files

|File|Change|
|---|---|
|`packages/db/src/schema/order-costs.ts`, migration, rollback file|New tables|
|`packages/db/src/server/order-costs.ts`, `repositories.ts`, `index.ts`|New repository `orderCosts`|
|`packages/api/src/order-costs.ts`|New pure functions: quote issue, order measure, report|
|`packages/api/src/ibkr-executions.ts`|New: `latestExecutions` and `parseIbkrClock`, moved from the web trade journal|
|`packages/api/src/contracts/order-costs.ts`, `contract.ts`, `index.ts`|New contract `orderCosts.report`|
|`packages/api/src/server/order-quote-book.ts`|New quote book|
|`packages/api/src/server/order-quote-capture.ts`, `order-cost-task.ts`|New capture and the guarded background task|
|`packages/api/src/server/order-fill-recorder.ts`|New recorder of fills and marks|
|`packages/api/src/server/order-costs.ts`, `router.ts`|New report handler|
|`packages/api/src/server/vertex-orders.ts`|One middleware on `submit` and `comboSubmit`; one capture call before each gateway call; one line that drops the copy when the bridge refused the order|
|`packages/api/src/server/margin-alert.ts`|Schedules the recorder after a check that is not a dry run|
|`packages/api/src/server/golive-live-quotes.ts`, `options-chain-ibkr.ts`|One call each that reports the raw live quotes to the book|
|`apps/web/src/components/portal/order-costs.tsx`, `/journal` page|New panel|
|`docs/order-costs.md`|New operator doc|
|`docs/vertex-rebuild/margin-alert.md`|Warning: stopping the margin check timer also stops the fill storage|

### Quote book

In-process `Map`. The web app on QuantVPS is one process. Key: `SYMBOL|YYYYMMDD|C or P|strike`, built by one function from any of the formats in use (`YYYY-MM-DD`, `call`/`put`).

- `rememberOrderQuotes(quotes)` keeps the newest quote per contract by quote time, holds at most 5,000 contracts and drops the first inserted one. It never throws.
- `lastOrderQuote(leg, at)` returns the stored quote unless its time is after `at`.
- A quote has bid, ask, bid size and ask size (each a number or null), its time and its source (`ibkr-chain`, `ibkr-bridge`). The two readers report no sizes today, so sizes are null.

The readers call it with the parsed IBKR rows before they filter one-sided or crossed quotes, and only with rows that IBKR marked live. The ticket card adds its own call; whichever of the two PRs merges second does it.

### Capture

`withOrderQuoteCapture` runs as a middleware outside `onePlacementAtATime`. It has to be outside: a request has one database connection, so a write that starts earlier and hangs would hold back the outcome row and the lease release. It gives the handler two functions:

- `capture({ orderRef, symbol, legs, submittedAt })` runs directly before `gateway.place` or `gateway.placeCombo`. It copies the quotes from the book. Inside try/catch.
- `discard()` runs when the bridge refused the order before IBKR (outcome `refused`). A gateway call that failed and an aborted order (`not-taken`) keep the copy, because the order may have reached IBKR.

When the inner call has settled (result or error, placement lease released), the middleware hands the write to `context.scheduleDatabaseTask` and returns. This step is guarded, because the scheduler itself can throw. The write is bounded by the 10-second query timeout of the request connection. When there is no scheduler, nothing is stored: production always has one, and the order must not wait. A failed write emits the event `vertex.orderCosts.quoteCapture` with outcome `failure` and the order ref, without a price.

Share orders and simulated orders are skipped.

### Tables (one migration)

`vertex_order_quotes`: `order_ref`, `submitted_at`, `symbol`, `legs_json`. Primary key `(order_ref, submitted_at)`. `legs_json` holds 1 to 6 legs with contract, side, ratio, bid, ask, sizes, quote time and source. The newest row of a ref counts.

`vertex_order_fills`: `exec_id` (primary key), `order_ref`, `symbol`, `expiry`, `right`, `strike`, `side`, `quantity`, `price`, `executed_at` (null when the IBKR time text cannot be read), `recorded_at`, `mark_30m`, `mark_30m_at`, `mark_1d`, `mark_1d_at`. The quote source and the two mark times are not in the report; they are the evidence for a number that looks wrong.

Both have checks on every field and a grant for the app role (`SELECT, INSERT`, plus `UPDATE` on the fills for the marks). The rollback file refuses while rows exist, like the other rollback files.

### Recorder

Runs as a scheduled database task after the margin check has its answer, so it cannot delay or fail the check. It needs a connected snapshot with the account mode `live`.

- **Fills:** rows with `secType` `OPT` whose order ref starts with `vertex-`. The contract comes from `parsePositionOptionContract`. Rows with an unreadable contract, side, price or quantity are skipped. IBKR also sends a `BAG` row per combo; it is ignored because the leg rows hold the same fill. A known `exec_id` is not written again.
- **Time:** `parseIbkrClock`; a time without a zone is New York time, except the IBKR form with a dash (`20261222-15:20:00`), which is UTC. IBKR sends the current day only, so a time in the future (more than 1 minute, for the clock difference) or older than 7 days was read in the wrong zone and is stored as null. Such a fill has a cost but no markout, and does not count as a late fill.
- **Corrections:** IBKR corrects a fill by sending a row whose execution id differs only in the number after the last dot. Both rows are stored; `latestExecutions` keeps the highest number when the report is built. A correction gets its own marks.
- **Marks:** only while `lastUsSession(now).running` and `assessMargin(snapshot, now).dataState` is `fresh`. The connection can be live while the account values stopped. Each stored fill of the last 120 hours that is inside a window and has no mark for it gets the position mark of its contract. The first mark stays.

### Report

`orderCosts.report`, `GET /order-costs/report`, input `days` (1 to 365, default 90). It selects orders with a fill stored in that time, with all their fills and quotes, and orders sent in that time. Guard `requireOperator`. Agent keys are refused by the allow-list in `packages/api/src/server/handler.ts`, because the path is not on it.

Groups are sorted by cost, highest first. Output: `asOf`, `since`, `lastFillStoredAt`, `coverage` (orders with fills, fills, measured orders, measured fills, fills without a usable quote, excluded orders by reason, orders with no fill stored) and `groups` (with `restedOrders`). Errors: `UNAUTHORIZED`, `FORBIDDEN`, `STORAGE_ERROR`.

### View

Panel "Fill costs" on `/journal`, below the trade journal. A coverage line, one table row per group, and a short explanation of the signs. States: loading, error with a retry button, "No fills stored yet" (with the number of sent orders without a fill), and "No filled order could be measured yet" with the reasons.

### Steps and checks

|Step|Done when|
|---|---|
|1. Schema, migration, repository|Migration applies and rolls back on a clean database; repository tests pass|
|2. Formulas|The 4 worked examples pass|
|3. Contract and handler|Access and output tests pass; OpenAPI is regenerated|
|4. Book, capture, order hooks|Existing order tests pass unchanged; new capture tests pass|
|5. Recorder and margin check hook|Existing margin tests pass unchanged; recorder tests pass|
|6. View|Component tests and screenshots at 375 and 1440 px, labelled MOCK|

### Tests

|Area|Cases|
|---|---|
|Formulas|The worked examples; group averages; uneven legs; corrected fill; several fills; one fill without a mark|
|Quotes|Missing row, missing leg, stale (120 s passes, 121 s fails), one-sided, crossed, quote after the send|
|Capture|Submit and combo submit store the quote. The write throws, the write never answers, the scheduler throws, there is no scheduler, the book throws: same result, same outcome row, lease released. Refused order stores nothing; aborted order and unknown outcome store the quote; share and simulated orders store nothing|
|Recorder|`OPT` and `BAG` rows, foreign order refs, unreadable time, both windows, closed session, disconnected snapshot, paper account, dry run; the margin result is unchanged when the recorder fails|
|Database|Migration and rollback; checks refuse bad rows; first mark stays; second write of a fill is ignored|
|Access|Operator and viewer read; agent key and signed-out user are refused|
|Web|All panel states|

### Rollout and revert

The merge deploys nothing. The next normal `vertex-web` deploy (separate card) turns the capture on. The deploy script does not apply migrations and stops while one is missing, so the order is: apply `0130_vertex_order_costs`, run `infra/quant-vps/web/web-db-role.sql` (it gives the web role the same rights on the new tables), then deploy. No order bridge or engine deploy. After the deploy, check that the margin check timer runs, and check on the first real combo fill that its leg rows carry the order ref (if not, the order shows as "no fill stored"). Revert: revert the PR and deploy; the tables can stay. The rollback file drops them when they are empty.
