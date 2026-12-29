# Order ticket: use the price step of the option exchanges

![Before and after: a $4.15 limit on a CASY option](before-after.png)

![Suggested prices of one call spread, before and after](combo-suggestions.png)

Card: vertex-ticket-option-step-exchange. Bug fix, 2026-12-28. Base commit `fa060a95d`. Status: built and tested; waits
for the owner's decision on the merge.

Data path: ticket (web app) → API → `vertex-history` service on the QuantVPS server → IBKR gateway. The trading engine is
separate. Terms and the ticket panel: [market checks design](../vertex-order-ticket-market-checks/design.md).

## Problem

The "Market check" panel of the order ticket shows a note when the limit price of a single order does not fit the price
step of the contract. For the 16 standard option classes that we read, the panel uses a $0.01 step, so every whole-cent
price fits. A limit of $4.15 gets no note on an option that most of its exchanges quote in $0.10 steps. The panel can also
suggest such a price.

IBKR documents one route for an in-between price: a
[discretionary order](https://www.interactivebrokers.com/support/faq/content/submit-penny-increment-price-option-40363789).
Our engine refuses orders with that attribute (`discretionary_refused` in
`infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py`). What IBKR does with a plain in-between price was not tested,
because a test needs an order. No refused order is on record.

**Goal:** the correct step in the note and in the suggested prices of a single option order.
**Not changed:** share orders, order rules, default prices, typed combo prices and the ticket code.

## Cause

`GET /order-market` in `infra/quant-vps/history/vertex_history.py` reads only the price rule of the venue `SMART`. IBKR
gives one rule id for each venue (`marketRuleIds` has the order of `validExchanges`). A read-only probe of the live
gateway on 2026-12-28 (one call per class; contract details and market rules; no market data, no orders) shows:

|Class|`SMART`, `NASDAQOM`, `IBUSOPT`|Every other venue|
|---|---|---|
|SPY, QQQ, IWM|$0.01 (rule 32)|$0.01 (rule 32)|
|AAPL, NVDA, TSLA, F, KO, SOFI|$0.01 (rule 32)|$0.01 below $3, $0.05 from $3 (rule 109), 19 venues|
|CASY, WING, DECK, POOL, CHE, MUSA, AZO|$0.01 (rule 32)|$0.05 below $3, $0.10 from $3 (rule 110), 13 to 19 venues|

`SMART` is IBKR's order router. `IBUSOPT` is an IBKR venue, not an exchange. `NASDAQOM` is an exchange; we do not know why
it reports $0.01. The probe also returned the adjusted class 2NVDA with rule 109 on `SMART`; the ticket never uses
adjusted classes.

## Fix

Only the lookup in the service changes. The response schema, the API and the ticket code stay the same.

1. For an option leg, read the rules of **all** venues of the contract. Many contracts share the same few rules. The
   existing cache keeps each rule for 24 hours.
2. Merge them into one rule. Its bands start at every band start of the rules. In each band the step is the **largest**
   step of the rules. Neighbour bands with the same step become one. Steps are compared as whole millionths of a dollar,
   because `0.05 % 0.01` is not 0 in Python. A price that fits the result fits every venue.
3. The step of the whole contract is unknown (`increments` is `null`) when:
   - `validExchanges` and `marketRuleIds` have different lengths, or a venue has no name or is there twice;
   - `SMART`, where the order goes, is not in the list;
   - one venue has no usable rule id, or IBKR does not send one of the rules;
   - the contract has only `SMART` and `IBUSOPT`, so no exchange confirms the step;
   - a smaller step does not divide the largest one in any band, for example $0.02 and $0.05.
4. A share order keeps the rule of `SMART`, as today.

An unknown step writes a log line with the symbol, and with the venue and rule lists or, after a failed request, the error
kind. For a single order the panel then says "Price step unknown". For a single order and for a combo with such a leg it
suggests no prices. The reason it gives for the step is "IBKR sent no value", also when the steps do not divide. No such
class was found, so the text stays.

### Effects in the ticket

- **Single option.** $4.15 on a $0.10 step shows "$4.15 does not fit the $0.10 price step. IBKR can refuse it. Nearest
  prices that fit: $4.10 and $4.20." The suggested prices are multiples of the step.
- **More notes at the start.** The Close dialog fills in the mark ± 5%, and the Buy and Sell dialogs fill in the mark, each
  rounded to one cent. That price often does not fit a $0.05 or $0.10 step, so the note often shows when a dialog opens.
  The dialog does not change the price.
- **Combo.** The suggestions use the largest leg step, each at the ask of that leg. The market checks design chose this
  rule ("Price rules", "Combos"). Until now it had no effect, because each step was $0.01. Example, a call spread with
  legs at 3.10/3.20 and 2.55/2.60 (net 0.50 to 0.65):

  |Suggestion|Step $0.01 (today)|Step $0.05 (AAPL)|Step $0.10 (CASY)|
  |---|---|---|---|
  |Wait|0.50|0.50|0.50|
  |Middle|0.57|0.55|none (same as Wait)|
  |Fill sooner|0.65|0.65|0.70|

  At a $0.10 step "Fill sooner" can be up to $0.09 above the net ask, and small nets can lose a suggestion. A typed combo
  price still gets no note, and the panel still says "The exchange can take finer net prices".
- **Advice only.** No order rule, cap, gate, or send, review or close button depends on the step. This change sends no order.

## Owner decision

May this pull request merge, and may `vertex-history` 1.14.0 then be released on QuantVPS? The ticket changes only with the
release. The choices:

1. **Yes, as built (recommended).** It follows the combo rule of the market checks design. The dialogs often show the note
   for their own default price; rounding that default to the step would be a separate change.
2. **Yes, but keep $0.01 steps for combo suggestions.** The panel says that exchanges can take finer net prices, but we did
   not test $0.01 nets. This needs one more ticket change, and a web app release before the service release.
3. **No.** The ticket keeps its $0.01 step and shows no note for prices such as $4.15.

## Alternatives

|Alternative|Why not|
|---|---|
|The rule that most venues report|A price can then fail at the other venues. With the data above the result is the same|
|The rule of one named exchange, for example CBOE|One exchange can report $0.01, as `NASDAQOM` does, and does not list every class|
|A fixed list of $0.05/$0.10 classes|The list changes, and IBKR already sends the current rule|
|Merge the rules in the API|The service then has to send all rules: a schema change that no other client needs|

## Risks

|Risk|Mitigation|
|---|---|
|The note appears for a price that `NASDAQOM` or another venue with a small step accepts|The note says "can refuse" and blocks nothing. A missed note can cost a refused order; an extra note costs one look|
|IBKR never answers one of the rules|The step is unknown, never wrong. The wait ends with the existing 9 s lookup budget, as today for the `SMART` rule; 5 s stay reserved for the quotes and the halt status. All legs of an order have the same class, so a shorter limit per rule would not save another leg|
|More rule calls take too long|Measured 2026-12-28: 0.7 s for an order with 6 legs and an empty cache, including the connect|
|IBKR adds a venue without a rule id, or changes a step|Unknown until IBKR sends it (log line), or the old step for at most 48 hours (a 24 h cache of the rule, then one of the contract; both exist today)|

## Files

1. `infra/quant-vps/history/vertex_history.py` (modify):
   - `order_market_rules(details, option)` gives the list of rule ids to read, or `None`. It replaces `smart_market_rule`.
   - `coarsest_increments(rules)` merges band lists, or gives `None`.
   - `_price_increments` stays the only caller of `_market_rule` (a static test checks this).
   - `VERSION` 1.14.0 and its docstring entry. 1.13.0 is reserved for the card vertex-options-chain-unlisted-strikes. The two
     changes do not depend on each other.
2. `infra/quant-vps/history/test_vertex_history.py` (modify): `order_market_service` gets the venues and rules of AAPL as
   default, the rule call counts become 2 and 4, three version checks change, and the new cases below are added.
3. `apps/web/src/components/portal/order-market-check.test.tsx` (modify): the note for a $0.05/$0.10 class.
   `packages/api/src/order-market-prices.test.ts` (modify): the combo example above.
4. `docs/vertex-rebuild/quantvps-status-endpoint.md`, `docs/vertex-orders.md` and
   `docs/vertex-rebuild/designs/vertex-order-ticket-market-checks/design.md` (modify): all venues instead of `SMART`, and
   the effect of the combo rule on "Fill sooner".

## Acceptance checks

1. `python3 infra/quant-vps/history/test_vertex_history.py`: the rules of SPY, AAPL and CASY give $0.01, $0.01/$0.05 and
   $0.05/$0.10. The AAPL and CASY cases fail on the base. Each unknown case above gives `null`. A share order reads only the
   `SMART` rule.
2. `pnpm exec vitest run apps/web/src/components/portal/order-market-check.test.tsx`: on a $0.05/$0.10 class $2.02 shows
   "does not fit" with $2.00 and $2.05, and $4.15 with $4.10 and $4.20.
3. Read-only run of the changed code against the live gateway, `live=0`. Result on 2026-12-28, passed: SPY and QQQ $0.01;
   AAPL, NVDA, TSLA, F and KO $0.01/$0.05; CASY (call and put), WING, DECK, POOL, CHE and AZO $0.05/$0.10; KO shares $0.01.
4. All required checks of the pull request pass, and the owner decision above is asked.

## Rollout and revert

This job does not merge and does not deploy before the owner decides. After the owner's approval: merge the pull request, then release
`vertex-history` as described in [quantvps-status-endpoint.md](../../quantvps-status-endpoint.md), outside the
[deploy blackout](../../../../infra/quant-vps/web/README.md#deploy-blackout). The ticket uses the new step after that
release; the web app needs no release. To revert, install the service version that ran before the release. A revert of the
commit alone changes nothing on the server. No stored data changes.
