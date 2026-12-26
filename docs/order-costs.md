# Fill costs of option orders

Vertex saves the bid and ask that it had when it sent an option order, joins the IBKR fills to it, and shows what the fills cost. The report is the panel "Fill costs" on `/journal`. It is measurement only: nothing in the order path reads it, and it cannot place, change or cancel an order. Design: [plan](vertex-rebuild/designs/vertex-order-quote-capture-tca/plan.md).

## Where the data comes from

|Data|Source|Code|
|---|---|---|
|Quote at the send|The last live IBKR quote that the web server read for each leg: options chain page, go-live draft quotes, market check of the order ticket. In memory only, empty after a restart. The chain read takes up to 14 seconds and gives all its quotes the end time, so a quote can be that much older than its age says. No quote is requested for an order|`packages/api/src/server/order-quote-book.ts`, `order-quote-capture.ts`; table `vertex_order_quotes`|
|Fills|IBKR executions with an order ref that starts with `vertex-`, stored after each margin check (every 5 minutes on weekdays from 09:00 to 16:55 New York time)|`packages/api/src/server/order-fill-recorder.ts`; table `vertex_order_fills`|
|Marks|IBKR position mark of the filled contract, stored at the same check|columns `mark_30m` and `mark_1d`|
|Report|`orderCosts.report`, `GET /order-costs/report?days=90`, operator and read-only viewer sessions only|`packages/api/src/order-costs.ts`|

IBKR sends the fills of the current day only. When `vertex-margin-alert.timer` does not run until the end of a day, the fills of that day are lost and the orders show as "no fill stored".

A new reader of live option quotes calls `rememberOrderQuotes` with the rows that IBKR marked live. That is all it needs to do for its quotes to be used.

## Orders that are not measured

Only an order with a usable quote is measured. The report counts the others by the first reason that fits:

|Reason|Meaning|
|---|---|
|`missing`|No quote stored, or a leg without one|
|`stale`|A leg quote was older than 120 seconds at the send|
|`oneSided`|A leg had no bid or no ask|
|`crossed`|A leg had the bid above the ask|
|`unevenLegs`|The legs of a combo are not filled in the ratio of the order|

Share orders and simulated orders are not stored. An order that the bridge refused before IBKR is not stored. An aborted order is stored, because it can still be at IBKR; without a fill it counts as "no fill stored".

## Formulas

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

![One worked example for a buy: bid 2.00, ask 2.20, fill 2.15](vertex-rebuild/designs/vertex-order-quote-capture-tca/worked-example.svg)

|Case|Quote at order time|Fills|Quoted spread|Effective spread|Slippage|Cost|Mark after 30 min|Markout|
|---|---|---|---|---|---|---|---|---|
|Buy|2.00 / 2.20|5 at 2.15|0.20|0.10|−0.05|$25|2.30|+0.15 ($75)|
|Sell|2.00 / 2.20|3 at 2.05|0.20|0.10|−0.05|$15|2.00|+0.05 ($15)|
|Buy 10, partly filled|2.00 / 2.20|2 at 2.10, 4 at 2.20|0.20|0.1333|−0.0333|$40|2.30|+0.1333 ($80)|
|Combo, 2 units: buy the 100 call, sell the 110 call|5.00 / 5.20 and 2.00 / 2.10|5.15 and 2.04|0.30|0.12|−0.09|$12|5.40 and 2.10|+0.19 ($38)|

## Markout times

- **30 minutes:** the first mark from 30 to 60 minutes after the fill.
- **1 day:** the first mark from 24 to 120 hours after the fill. The long window covers weekends and holidays.

Marks are stored only during the US regular session, at the 5-minute margin check, and only while the account values from IBKR are fresh (the same test as the margin alert). A fill in about the last 35 minutes of the session has no 30-minute markout. An order has a markout only when every one of its fills has a mark.

The mark is the IBKR position mark, so no new market data request is needed. IBKR reports it only for contracts that are still held. **An order that closes the whole position has no markout, and neither has a position that was fully closed before the mark time.** The markout therefore describes contracts that were still held: opening orders and partial closes. The report shows how many orders each markout covers.

## Structures

|Structure|Rule|
|---|---|
|Single call, single put|One leg|
|Vertical|Two legs, one bought and one sold, ratio 1 each, same expiry and right, different strikes|
|Calendar|Two legs, one bought and one sold, ratio 1 each, same strike and right, different expiries|
|Other combo|Everything else, also diagonals, ratio spreads and iron butterflies|

## When something looks wrong

|Sign|Check|
|---|---|
|No fills stored|`systemctl status vertex-margin-alert.timer` on QuantVPS; the account mode must be `live`; look for the event `vertex.orderCosts.recordFills` with outcome `failure`. After a deploy: migration `0130_vertex_order_costs` and `infra/quant-vps/web/web-db-role.sql` must have run|
|All orders `missing`|The page with the order did not read live quotes before the send, or the event `vertex.orderCosts.quoteCapture` shows failed writes|
|A filled index option (for example monthly SPX) shows as "combo filled unevenly"|IBKR can write the last trading day in one place and the settlement day in another; compare the expiry in `vertex_order_fills` with the order|
|A combo shows as "no fill stored" but it filled|The IBKR leg rows may have no order ref; compare with the fills on `/journal`|
