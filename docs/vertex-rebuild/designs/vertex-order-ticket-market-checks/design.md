# Order ticket market checks: halt warning, price step, suggested limits

![Before and after (MOCK)](before-after.png)

![Data flow](data-flow.svg)

Card `vertex-order-ticket-market-checks`. On 2026-12-25 the owner approved the start of two order features (owner
Discord message (private)): these ticket checks, and storing the quote at submit (card
`vertex-order-quote-capture-tca`). This document covers the first one only.

## Terms

|Term|Meaning|
|---|---|
|Ticket|The places where the owner enters a limit price: Portfolio > Orders, the vertical spread form, and the Close, Buy and Sell dialogs on positions|
|Order path|Ticket, then `vertexOrders.preview` (rules and confirm token), then `submit`, then the order bridge on QuantVPS, then Interactive Brokers (IBKR). See [vertex-orders.md](../../../vertex-orders.md)|
|`vertex-history`|The read-only IBKR market data service on QuantVPS (`infra/quant-vps/history/vertex_history.py`). It cannot place orders. It shares the IBKR gateway, and so its market data lines, with the live trading engine|
|Price step|The smallest price change that the exchange takes for a contract. It can change with the price: each part is a band, for example $0.01 below $3.00 and $0.05 from $3.00|
|Snapshot wave|One group of one-shot IBKR market data requests that run at the same time|
|Tick 49|IBKR's "Halted" value: `-1` not available, `0` not halted, `1` general halt, `2` volatility halt|

## Problem

The ticket takes any limit price. It does not say that the stock is halted, that a price does not fit the price step
(IBKR then refuses the order with error 110), or what the live bid and ask are. The owner looks these up elsewhere.
The dialogs make it worse: they fill in the mark ± 5% rounded to one cent, which often does not fit a $0.05 step.

## Goals

1. Warn when IBKR reports that the underlying stock is halted (US regular session).
2. Say when the limit in the field of a single order, typed or filled in, does not fit the price step, and name the two
   nearest prices that fit.
3. Suggest limit prices from the live bid and ask. Each suggestion fits the price step.

## Non-goals and fixed limits

- No change to order sizes, caps, gates, the kill switch, the confirm token, arming, the order bridge or engine code.
- The checks are advice. They never change a price by themselves, never send, and never enable, disable or delay a
  button. `preview`, `submit`, `comboPreview` and `comboSubmit` do not change.
- Missing or old data is "unknown" with its age, never "not halted" and never a suggested price.
- The filled-in default prices stay as they are. Changing them changes orders, so it needs its own decision.
- No database storage. The service keeps an answer for 5 s in its cache. The quote-capture card can reuse the read
  (`context.orderMarket`); it decides its own timing.

## What the system has today (checked 2026-12-25)

|Data|Today|Evidence|
|---|---|---|
|Live option bid and ask|Yes, two reads; neither fits the ticket|`vertex-history` `/option-chain`: only the strikes nearest the money, 30 s cache; switched on in production ([status](../../quantvps-status-endpoint.md), `option-quotes.conf`). Order bridge `POST /quotes`: exact legs, but `golive-live-quotes.ts` reads two-leg spreads only and one run can take 30 s|
|Halt status|No|Nothing reads tick 49. IBKR sends it without a special request ([tick types](https://interactivebrokers.github.io/tws-api/tick_types.html), read 2026-12-25)|
|Price step|No|Only `minTick` of stocks and futures is read. IBKR calls it "the smallest possible minimum increment encountered on any exchange or price"; the bands come from `marketRuleIds` and `reqMarketRule` ([price increments](https://interactivebrokers.github.io/tws-api/minimum_increment.html), read 2026-12-25)|

No order-bridge or gateway change is needed. The missing parts are read-only calls in `vertex-history`.

**Open point: tick 49 in a snapshot is not proved for any value.** IBKR says a snapshot can miss some ticks, and that
`0` "will only be returned if the contract is in a TWS watchlist". When the tick is missing the ticket says "Halt status
unknown", so it is never wrong, but it can be of little use. See the probe in "Rollout".

## Design

```text
ticket -> vertexOrders.marketCheck (oRPC, owner only) -> context.orderMarket (OrderMarketPort)
                                                           -> GET /vertex-history/v1/order-market -> IBKR (read only)
```

### 1. `vertex-history` 1.11.0: `GET /order-market`

Parameters: `symbol` (US stock), `legs` (0 to 6 of `YYYYMMDD:C|P:strike`; none = a share order), `live` (`1` or `0`).
Off with the existing switch `VERTEX_HISTORY_OPTION_QUOTES`. Budget: 14 s for the whole request.

1. **Contracts and price steps, without the option chain lock, at most 9 s.** The stock contract; the option chain
   definition, which fixes the trading class, so an adjusted option is never taken for the standard one; one
   `reqContractDetails` per leg (for a share order, for the stock); the rule id at the `SMART` place of
   `validExchanges` (for an option leg, since 1.14.0, the
   [rules of all venues](../vertex-ticket-option-step-exchange/plan.md)); then `reqMarketRule`. More than one match is "ambiguous". Kept 24 h; failures are not kept. The
   `marketRule` answer has no request id: it is matched by rule id to the one pending request. Without a rule the
   step is `null`; `minTick` is not a substitute.
2. **Quotes and halt, with the option chain lock** (`live=1`). One snapshot wave: the stock and each leg, at most 7
   requests. The lock, the message limit and the single `reqMktData` call are those of `/option-chain`, so this service
   never has more lines open than today (24). Waves are 2 s apart and last at most 4 s; the stock waits for tick 49.
3. A failure of step 2 (lock busy, timeout, gateway lost) keeps the price steps: the answer is 200 with `liveError` and
   empty live fields. A failure of step 1 is an error status. An old copy is never served.

`fetchedAt` is the time just before the wave, so the age is never understated. `live=0` skips step 2.

### 2. API

`OrderMarketPort.read({symbol, legs})` never throws. Each value has a reason when it is unknown
(`OrderMarketUnknownSchema` in `packages/api/src/contracts/order-market.ts`). A quote leaves the adapter only when IBKR
marks it `live` and `0 < bid <= ask`. `live=1` is asked only in the US regular session.

`vertexOrders.marketCheck` runs operator and owner checks like `preview`, then its own limit (30 per minute), then
releases the database slot, then reads. It answers `{ageMs, halt, underlying, legs}`. `ageMs` is counted by the server.
It also works while orders are disabled (simulated mode): it reads market data only, never an account.

### 3. Price rules (pure functions, `packages/api/src/order-market-prices.ts`)

- **Step.** The band with the highest start at or below the price. All arithmetic uses whole millionths of a dollar.
- **Fit** (single orders). Fits, or the nearest valid price below (none at 0) and above.
- **Net.** Buys count as +, sells as −: `net = sum(sign × ratio × price)`. A lower net is always better for the owner.

  |Suggestion|Buy leg uses|Sell leg uses|Rounded|
  |---|---|---|---|
  |Wait|bid|ask|toward the owner's side (net down)|
  |Middle|middle of both|middle of both|net down|
  |Fill sooner|ask|bid|net up|

  A single sell is the same with one minus sign: wait = ask rounded up, fill sooner = bid rounded down.
- **Combos.** IBKR reports no price step for a combo. Suggestions use the coarsest step of the legs, each taken at that
  leg's ask, when it is a whole multiple of the others. Exchanges can take finer net prices, and the
  ticket says so. "Fill sooner" can then be above the net ask by almost one step (up to $0.09 at a $0.10 step). For the
  same reason a typed combo price gets no "does not fit" note.
- Example, close of a call spread: sell 1 at 4.10 / 4.20 (step 0.05), buy 1 at 1.20 / 1.25 (step 0.01). Net: wait
  1.20 − 4.20 = −3.00, middle −2.925 → −2.95, fill sooner 1.25 − 4.10 = −2.85 (credits, as the ticket writes them).
- **Not suggested:** a price of 0; a net on the other side of 0 from the middle; the middle of a wide market (the rule
  of the go-live drafts: wider than 50% of the middle and $0.05).
- **No suggestion at all** while the stock is halted, when a quote is older than 30 s, missing, one-sided, crossed or
  not live, without a price step, and outside the regular session. The ticket names the reason. A combo leg without a
  bid (a nearly worthless option) also gives none.

### 4. Ticket

A hook reads when the contract is complete (600 ms after its last change; not on price, side or quantity changes), on
"Check again", and when the review opens and the last read is more than 10 s old. No polling. A changed contract clears
the old result at once; late answers are dropped. The age on screen is `ageMs` plus the time since the request was sent. Two
clocks measure it and the larger value counts, so neither a sleeping computer nor a clock that is set back makes old
data look new. A review checks the order that it shows, not the form behind it.

|State|Text|
|---|---|
|Halted|Red alert: trading is halted, the kind of halt, the age|
|Not halted|Plain line with the age|
|Unknown|"Halt status unknown", the reason, the age, and "it said halted" when the old data said so|
|Limit does not fit|The step, and buttons for the two nearest prices|
|Suggestions|Buttons: wait, middle, fill sooner|

A press on a price does what typing does: it fills the field and clears an existing review, so the old order cannot be
sent. The buttons are hidden while a review is shown, a request runs or the order is sent. A late answer does not move
the review and send buttons: in the forms and their reviews the panel is below them; in the dialogs the result and the buttons are outside the
scroll area, so they are always in view. That area holds five order-rule reasons without a scroll at 375x667. On the
Orders page the panel has reserved space for a wide market with a failed re-read, by the width of the panel (measured
from 309 px, a 375 px screen) and the font size, so a late answer does not move the "Cancel…" buttons of the open orders
below it.

The approve button of a go-live draft also uses `comboPreview`. It sends a stored, approved order in one step and has
no ticket and no price field, so it does not get the checks.

## Failure modes

|Case|Price step|Halt, quotes, suggestions|
|---|---|---|
|Not configured, switched off (403), older service (404), gateway lost|unknown|unknown|
|No US stock or option found (422), also index options such as SPX|unknown|unknown|
|Lock busy or snapshot timeout|shown|unknown|
|Outside the regular session|shown|unknown: market closed|
|Delayed or frozen data, or no market data permission|shown|unknown|
|Tick 49 missing or `-1`|shown|halt unknown; quotes and suggestions shown|
|No market rule|unknown|halt and quotes shown; no suggestions|

## Alternatives considered

|Alternative|Why not|
|---|---|
|Exact legs in `/option-chain`|Its answer, cache and strike selection serve the chain page; a second mode would complicate both|
|Order bridge `POST /quotes`|Needs an order-bridge deploy, which the task excludes; one run can take 30 s|
|Streaming request for tick 49|Holds a line that the engine shares and needs its own cancel path. Fallback if the probe fails|
|Nasdaq Trader halt feed|A second source with its own outage, age and terms. Fallback if the probe fails|
|Fixed rule ($0.01 or $0.05 below $3.00, $0.05 or $0.10 above)|Which options use which is a list that changes; IBKR has the current answer|
|Block a bad price in `preview`|Changes an order rule; the owner asked for advice|

## Risks and mitigations

|Risk|Mitigation|
|---|---|
|Market data lines shared with the live engine|One wave at a time under the existing lock; no polling; owner only; 30 reads per minute; existing off switch|
|The option chain page or its collector waits|A ticket wave holds the lock for at most about 6 s, and lookups do not hold it. The chain endpoint then answers with its own busy or stale rule, as today|
|Wrong contract|Trading class fixed; more than one match is unknown; the answer must repeat the legs that were asked|
|The owner trusts an old value|Age on screen, 30 s limit, new read at review|
|The old review is sent after a new price|A press clears the review, like typing|

## Files

- Service: `infra/quant-vps/history/vertex_history.py` and its test; `docs/vertex-rebuild/quantvps-status-endpoint.md`.
- API (`packages/api`): `src/contracts/order-market.ts`, `src/contracts/vertex-orders.ts`, `src/server/order-market.ts`,
  `src/server/vertex-orders.ts`, `src/server/context.ts`, `src/order-market-prices.ts`, `openapi.json`.
- Web (`apps/web/src`): the oRPC route (wiring), `components/portal/order-market-check.tsx`, `vertex-orders-client.ts`,
  `vertex-orders.tsx`, `vertical-ticket.tsx`, `position-actions.tsx`, `position-combo-dialog.tsx`.
- `docs/vertex-orders.md`.

## Tests (acceptance)

- Python: parameters, `SMART` rule for shares, merged venue rules for options, missing and broken rules, every tick 49
  value, prices kept without tick 49, no market data request with `live=0`, busy lock, budget, static allow list (one new IBKR call: `reqMarketRule`).
- API: each row of the failure table, quote problems, clock ahead, owner-only access, rate limit, database slot release.
- Prices: bands that change at $3.00, both sides, ratios, debit, credit, zero, wide markets, and a property test: every
  suggestion is a whole multiple of the step and lies between the rounded net bid and ask.
- Ticket: halted, not halted, unknown and stale (fake clock, no new request); a price never changes without a press; a
  press clears the review; the send and close buttons keep their state; contract change and late answers.
- The existing order rule tests pass unchanged.

## Rollout and revert

1. Ready PR, green checks, clean review. Then one question to the owner: "May the order ticket show halt warnings and
   suggested limit prices? Your orders and rules stay the same."
2. After the merge, a service deploy of `vertex-history` outside the
   [deploy blackout](../../../../infra/quant-vps/web/README.md#deploy-blackout).
3. **Probe, read-only, in a regular session:** `/order-market` for several liquid stocks, and for a halted stock when
   there is one. If tick 49 never arrives, choose a fallback above before the ticket is called useful for halts.
4. A service deploy of `vertex-web`. A web app without the endpoint shows "unknown".

Revert: revert the PR. There is no migration and no stored data.
