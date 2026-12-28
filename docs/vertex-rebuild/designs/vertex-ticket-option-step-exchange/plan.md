# Order ticket: use the price step of the option exchanges

![Before and after: a $4.15 limit on a CASY option](before-after.png)

Card: vertex-ticket-option-step-exchange. Bug fix, 2026-12-28. Base commit `fa060a95d`.

## Problem

The order ticket shows a note when a limit price does not fit the price step of the contract. For options this note did
not appear in any class we read. A limit of $4.15 on an option that its exchanges quote in $0.10 steps gets no note, and
the ticket can suggest such a price itself. IBKR sends an in-between price only as a [discretionary
order](https://www.interactivebrokers.com/support/faq/content/submit-penny-increment-price-option-40363789), and only
when that order attribute is selected. The ticket does not select it. No refused order is on record.

## Cause

`GET /order-market` in `infra/quant-vps/history/vertex_history.py` reads the price rule of the venue `SMART`. A contract
has one market rule id for each venue (`marketRuleIds` has the order of `validExchanges`). A read-only probe of the live
gateway on 2026-12-28 (contract details and market rules, no market data, no orders) shows what IBKR reports:

|Class|`SMART`, `NASDAQOM`, `IBUSOPT`|Every other venue|
|---|---|---|
|SPY, QQQ, IWM|$0.01 (rule 32)|$0.01 (rule 32)|
|AAPL, NVDA, TSLA, F, KO, SOFI|$0.01 (rule 32)|$0.01 below $3, $0.05 from $3 (rule 109), 19 venues|
|CASY, WING, DECK, POOL, CHE, MUSA, AZO|$0.01 (rule 32)|$0.05 below $3, $0.10 from $3 (rule 110), 13 to 19 venues|

`SMART` is IBKR's order router and `IBUSOPT` is IBKR's own price improvement venue. No exchange lists options there.

## Fix

Only the lookup in the service changes. The response schema, the API and the ticket stay the same.

1. For an option leg, read the rules of **all** venues of the contract. The rules are the same for thousands of contracts
   and are kept for 24 hours, so a class needs at most two or three `reqMarketRule` calls per day.
2. Merge them into one rule: at each price, the **largest** step. A price that fits the largest step fits every venue.
3. The step is unknown (`null`, and the ticket says "Price step unknown") when:
   - the two lists have different lengths, or `SMART` is missing;
   - one venue has no usable rule id, or IBKR does not send one of the rules;
   - the contract has no venue other than `SMART` and `IBUSOPT`;
   - a smaller step does not divide the largest one, for example $0.02 and $0.05.
4. A share order keeps the rule of `SMART`, as today.

The service version becomes 1.14.0. Version 1.13.0 belongs to the card vertex-options-chain-unlisted-strikes.

### Effects in the ticket

- Single option: the note "$4.15 does not fit the $0.10 price step" with the two nearest prices. The suggested prices are
  multiples of the exchange step.
- Combo: the suggestions use the largest step of the legs. That step is now $0.05 or $0.10 for most classes, not $0.01.
  The ticket already says "The exchange can take finer net prices". A typed combo price still gets no note.
- The panel is advice only. No order rule, cap, gate, button or default price depends on it. This change sends no order.

## Alternatives

|Alternative|Why not|
|---|---|
|The rule that most venues report|A price can then fail at the other venues. With the data above the result is the same|
|The rule of one named exchange, for example CBOE|Not every class lists there, and `NASDAQOM` shows that one exchange can report $0.01|
|A fixed list of $0.05/$0.10 classes|The list changes, and IBKR already sends the current rule|
|Merge the rules in the API|The service then has to send all rules. That is a schema change without a second user|

## Risks

|Risk|Mitigation|
|---|---|
|One venue reports a larger step than the others, so the note appears for a price that most venues accept|The note says "can refuse" and never blocks. No such class was found in 16 classes|
|A price on `NASDAQOM` could really trade at $0.01|Same: advice only, on the safe side|
|More rule calls in the 9 s lookup budget|Three rules exist in the probe. All 12 reads of the changed code together took under 7 s|
|IBKR adds a venue without a rule id|The step becomes unknown for that class. The ticket says so|

## Files

- `infra/quant-vps/history/vertex_history.py`: `venue_market_rules`, `order_market_rules` and `coarsest_increments` replace
  `smart_market_rule`; `_price_increments` uses them. Test: `infra/quant-vps/history/test_vertex_history.py`.
- `apps/web/src/components/portal/order-market-check.test.tsx`: the note for a $0.05/$0.10 class. No ticket code changes.
- Docs: `docs/vertex-rebuild/quantvps-status-endpoint.md`, `docs/vertex-orders.md` and the design doc
  `docs/vertex-rebuild/designs/vertex-order-ticket-market-checks/design.md`.

## Acceptance checks

1. Service test: the venue lists of SPY, AAPL and CASY give $0.01, $0.01/$0.05 and $0.05/$0.10. The test fails on the base.
2. Service test: each unknown case of step 3 gives `null`. A share order reads only the `SMART` rule.
3. Ticket test: $2.02 and $4.15 on a $0.05/$0.10 class show "does not fit" and the two nearest prices.
4. Live read of the changed code against the gateway (read-only, 2026-12-28): SPY $0.01; AAPL, NVDA, TSLA, F and KO
   $0.01/$0.05; CASY, WING, DECK, POOL, CHE and AZO $0.05/$0.10; KO shares $0.01. Passed.
5. The pull request is green, and one owner question is open. The owner decides on the merge.

## Rollout and revert

This job does not merge and does not deploy. After the owner's approval: merge, then a normal `vertex-history` release in
a QuantVPS install window. The ticket shows the new step after that release; the web app needs no release. To revert,
install the previous service version or revert the commit. No stored data changes.
