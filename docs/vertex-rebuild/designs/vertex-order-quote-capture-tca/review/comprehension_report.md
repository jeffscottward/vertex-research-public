# Comprehension Goldfish report

File reviewed: `docs/vertex-rebuild/designs/vertex-order-quote-capture-tca/plan.md` (all 161 lines) and the text labels in its three embedded SVG pictures. No other repository file was read. `plan.md` below means this file.

## What this proposes

When Vertex sends an option order to IBKR, it will copy the last live bid and ask of each leg from an in-process memory map (the "quote book"). It saves that copy to Postgres only after the order call has finished, so the order never waits. A margin check that already runs every 5 minutes will also store the IBKR fills of those orders, plus one later price ("mark") per fill at about 30 minutes and at about 1 day. A read-only "Fill costs" panel on `/journal` then shows effective spread, slippage, dollar cost and markout per symbol and structure. It also shows how many orders and fills could not be measured, and why. No order rule or engine code changes.

## How the existing system works, per this document

The web app is one process on QuantVPS. It sends option orders through a gateway (`place` for a single option, `placeCombo` for a combo), one placement at a time, and writes an audit record keyed by `orderRef`. It does not keep the bid and ask. IBKR fills appear only in a portfolio snapshot that covers the current day, and no table stores them. The margin check reads that snapshot every 5 minutes from 09:00 to 16:55 New York time on weekdays. Live option quotes already pass through the server (options chain, go-live draft spread quotes, and soon the order ticket), but nothing remembers them.

Every section could be paraphrased, so there is no Blocker. I recalculated the four worked examples and they match the formulas.

## Major findings

### 1. Major: who can read the report is stated in two ways

- **Affected scope:** `plan.md` (line 34, Rules, rule 6; line 135, Report; line 151, Tests)
- **Problem:** Rule 6 allows "the operator (and the read-only viewer that already sees the portfolio)". Part 2 names only `requireOperator`, and the Access test covers only "Operator reads". "Operator" and "read-only viewer" are not defined. A reader cannot tell if the guard admits the viewer, or if a "guest" is the viewer.
- **Suggested edit:** In line 135 write: "Guard `requireOperator`. It admits the operator (the owner's signed-in account) and the read-only portfolio viewer; it refuses agent keys, guests and signed-out users." If the guard does not admit the viewer, correct rule 6. Add "read-only viewer reads" to line 151.

### 2. Major: markout is undefined when only some marks exist

- **Affected scope:** `plan.md` (line 57, Formulas; line 79, Markout times; line 130)
- **Problem:** Markout sums over all fills and divides by all filled units `u`, but marks are stored per fill. An order can have fills at 15:28 and 15:35, or a combo leg with no position mark. The document does not say if the order then has no markout, or a partial one. If the sum skips a fill but still divides by the full `u`, the result is wrong.
- **Suggested edit:** After line 57 add: "An order has a markout for `h` only when every one of its fills has a mark for `h`. Otherwise it is left out of the average and out of the number of orders behind that markout." Add this case to Tests.

### 3. Major: the missing markouts are explained only for closing orders

- **Affected scope:** `plan.md` (line 79, Markout times)
- **Problem:** The text says that "an order that closes the whole position has no markout". By the same rule, an opening order has no markout if the position is closed before the mark time. So the 1-day figure covers only positions still held a day later. The reader is not told that this is a biased sample.
- **Suggested edit:** Add: "An opening order also has no markout when the position is closed before the mark time. The 1-day markout therefore describes only positions held for at least a day." Repeat it under Known limits.

### 4. Major: orders with no quote row have no stated treatment

- **Affected scope:** `plan.md` (lines 31-32, Rules 3 and 4; lines 110-111, Capture; line 136, Report output)
- **Problem:** A failed capture "gives null and later 'missing'", and a write is "abandoned after 5 seconds". Both can leave a fill with no row in `vertex_order_quotes`. Orders sent before the deploy also have no row. The document does not say how the report gets the structure and ratios of such an order, or which table "orders sent with no stored fill" is counted from (`vertex_order_quotes` or `audit_records`). If it is the quote table, failed captures disappear from that count.
- **Suggested edit:** In Report add: "A filled order with no quote row is counted as `missing` in coverage and is in no group. 'Orders sent with no stored fill' counts <source table> rows with mode `live`." Fill in the source.

### 5. Major: refused orders are not explained in the "sent, no fill stored" count

- **Affected scope:** `plan.md` (line 32, rule 4; line 111; line 116; line 148, Tests "refused order")
- **Problem:** The quote is written on "result or error", and line 116 says a draft refused by the bridge can be sent again. So refused orders have rows. Rule 4 lists cancelled, unknown and unfilled orders, but not refused ones. A refused order would appear as "sent, no fill stored", although it never reached the market.
- **Suggested edit:** Add to rule 4 either "A refused order also counts as 'sent, no fill stored'" or "A refused order is not counted", and say how the report recognizes it.

### 6. Major: the exclusion reasons are not defined and can overlap

- **Affected scope:** `plan.md` (line 31, rule 3; line 33, rule 5; line 103)
- **Problem:** The four reasons are listed without definitions. It is unclear if a bid of 0 is `one-sided`, or which reason wins when one leg is stale and another is missing. Also, `lastOrderQuote` returns null after 15 minutes, so a 20-minute-old quote is shown as `missing`, not `stale`. Rule 3 does not say this. `uneven-legs` has no exact test either.
- **Suggested edit:** Put a small table in rule 3: `missing` = no live quote from the last 15 minutes; `stale` = older than 120 seconds, up to 15 minutes; `one-sided` = bid or ask absent, or bid 0; `crossed` = ask below bid; `uneven-legs` = filled contracts divided by ratio differ between legs. Add: "An order with several reasons is counted once, under the first one in this table."

### 7. Major: a fill with an unreadable time has no defined behavior

- **Affected scope:** `plan.md` (line 118, `executed_at`; line 130, Marks; line 135, `days`)
- **Problem:** `executed_at` can be null, but the mark windows start at the fill time. The document does not say that such a fill gets no mark. It also does not say which time the `days` input filters on: order time, fill time or `recorded_at`.
- **Suggested edit:** Add to line 130: "A fill with no `executed_at` gets no mark; its order is still measured for spread, slippage and cost." Add to line 135: "`days` filters on <column>."

### 8. Major: the correction rule contradicts itself, and marks are not covered

- **Affected scope:** `plan.md` (line 129, corrected fills; lines 118-120)
- **Problem:** "Corrects a fill with the same `execId` and a higher number after the last dot" says that the id is the same and different. `exec_id` is also the primary key, so a truly identical id could not be stored twice. Marks point to one `exec_id`, so a correction that arrives after the 30-minute mark was stored may have no mark. The document does not say if the old mark carries over.
- **Suggested edit:** "A corrected fill has the same `execId` up to the last dot and a higher number after it. All rows are stored; the report uses the highest one, with the marks of any row that has the same id before the last dot." If marks do not carry over, say so.

### 9. Major: the order-path terms that carry rule 1 are not defined

- **Affected scope:** `plan.md` (line 29, rule 1; lines 91-96; lines 110-112)
- **Problem:** The safety claim depends on "outcome row", "audit record", "placement lease", `onePlacementAtATime`, "order bridge", "go-live draft" and `context.scheduleDatabaseTask`. None is defined or linked. A new reader cannot check that the write happens after the order is finished.
- **Suggested edit:** Add a short "Terms" list before Rules, one line each. Also add the order of steps to Capture: copy quote, call gateway, write outcome row and audit record, release lease, schedule quote write, return result.

### 10. Major: "The merge changes nothing live" needs its reason

- **Affected scope:** `plan.md` (line 3, header; line 156, Rollout and revert)
- **Problem:** The header says that the merge needs a second owner decision, but does not say why or what the owner is asked. Line 156 says that the merge changes nothing live, and then that "the report" needs a deploy. That deploy also puts the new capture code on the live order path, which this section does not say.
- **Suggested edit:** Line 156: "The merge alone changes nothing live, because `vertex-web` is deployed separately. That deploy turns on the report and also the capture step in the order path." Line 3: add the reason for the second decision and the exact question.

## Nits

### 11. Nit: the quoted decision "Both" has no question

- **Affected scope:** `plan.md` (line 3, header)
- **Problem:** The reader does not know which two things were approved.
- **Suggested edit:** Write "The owner approved both parts: <first> and <second>."

### 12. Nit: "sibling card" is not tied to a name

- **Affected scope:** `plan.md` (line 94, line 160; line 106 "both cards")
- **Problem:** The card is named only in line 25 and is never called the sibling there.
- **Suggested edit:** In line 25 add "(the sibling card below)".

### 13. Nit: "simulated" orders are not explained

- **Affected scope:** `plan.md` (line 32, rule 4; line 116, `mode`)
- **Problem:** It is unclear what a simulated order is, or why its quote is stored if it is never counted.
- **Suggested edit:** Define it in one sentence and give the reason for storing the row, or do not store it.

### 14. Nit: structure names do not cover all two-leg cases

- **Affected scope:** `plan.md` (line 83, Structures)
- **Problem:** By the text, a 1x2 ratio spread is a `vertical`, and a spread with different strikes and expiries is a `calendar`. Traders use other names for both.
- **Suggested edit:** Require one buy and one sell with ratio 1:1 and different strikes for `vertical`. State if `calendar` includes different strikes.

### 15. Nit: the Known limits line on late fills hides the result

- **Affected scope:** `plan.md` (line 161, Known limits)
- **Problem:** The next check after 16:55 is at 09:00 on the next weekday, and IBKR reports the current day only (line 15). By the document's own facts, such a fill is normally lost.
- **Suggested edit:** "A fill after 16:55 is normally not stored, because the next check is on the next weekday and IBKR reports the current day only."

### 16. Nit: the age of a mark is not explained

- **Affected scope:** `plan.md` (line 79, "up to 10 minutes old"; line 120, `marked_at`)
- **Problem:** The source of the 10 minutes is not given. It is also unclear if `marked_at` is the time of the mark or of the check that read it, and which one the 30-to-60-minute window uses.
- **Suggested edit:** State where the 10 minutes come from, and define `marked_at` in the table description.

### 17. Nit: the placement path "MCP" appears once without context

- **Affected scope:** `plan.md` (line 111, "Without a scheduler (tests, MCP)")
- **Problem:** The reader learns here that orders may also arrive through MCP. The goal speaks only of "owner option orders", so it is unclear if these orders are captured and measured.
- **Suggested edit:** In Goal 1 define "owner option order" by its entry points (`submit`, `comboSubmit`) and say if calls through MCP count.
