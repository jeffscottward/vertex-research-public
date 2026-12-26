# Design Critic report (Mode: REVIEW)

Scope: `docs/vertex-rebuild/designs/vertex-order-quote-capture-tca/plan.md` lines 11-83 (Part 1). Part 2 and the code were read as context only.

Arithmetic check: every number in the 4 worked examples (lines 69-72) was recomputed from the formulas and is correct. The sign rules for `P`, `M`, `T`, effective spread, slippage and cost are consistent for buys, sells and combos. The problems below are about what the numbers mean, not about the arithmetic.

## Blocker

### D1. No evaluation of alternatives

- **Affected scope:** plan.md lines 11-83 (all of Part 1); whole design.
- **Finding:** The standard makes this mandatory: a spec "fails this standard if it proposes a single path without proving that other viable designs were considered". Part 1 has no such section. One reason (a submit-time read shares the IBKR lock with the order) is only in Part 2, line 96. The slippage note (line 63) covers one formula, not the design.
- **Edit:** Add `## Alternatives considered` to Part 1, one line and one concrete reason each:
  - read a fresh quote at submit (makes the order wait for the shared IBKR client lock);
  - read a fresh quote right after the send (not the price at send time, and it uses the same lock);
  - let the order bridge or engine record the quote (needs an engine deploy);
  - send the quote that the browser displayed (client data, can be old or altered);
  - buy or read historical option quotes later (cost, availability);
  - a separate fill collector instead of the margin check (one more unit to run, but no shared failure).

## Major

### D2. A limit order that rests is measured against an old quote

- **Affected scope:** lines 32 (rule 4), 54-56 (Formulas); measurement model.
- **Finding:** The order screen sends limit day orders (`apps/web/src/components/portal/vertex-orders.tsx:116`). A fill can therefore come hours after the send, but `M` and `T` always use the quote at send time. Example: send a buy at 2.05 with the quote at 2.00 / 2.20. It fills four hours later, when the market is 1.90 / 2.05. The report shows effective spread 2 × (2.05 − 2.10) = −0.10 and a cost of −$5 per contract. The fill really paid the full ask: 2 × (2.05 − 1.975) = +0.15. The spec never says that the values include market movement, and never says what a negative effective spread means.
- **Edit:** Add a rule: "All cost values compare the fill with the quote at send time. For a fill long after the send they include the market move." Show the send-to-fill time, and split the groups (for example filled within 60 seconds / later), or exclude late fills with the reason `late-fill`. State that a negative effective spread means a fill better than the send-time midpoint. Add a worked example of a resting order.

### D3. "Positive means that the price moved in favor of the order after the fill" is false

- **Affected scope:** line 58 (Markout), example rows at lines 69-72, and the picture text "moved your way after 30 min".
- **Finding:** Markout is mark minus **fill price**, so it includes the spread already paid. With the "Buy" example and a mark still at the 2.10 midpoint, nothing moved, but markout is −0.05 (−$25). A fill better than the midpoint shows a positive markout with no movement. The reader also cannot add cost and markout: the $25 cost is already inside the $75.
- **Edit:** Replace with: "Positive means the position is worth more at the mark than was paid for it. It already includes the spread cost. Price move since the send = markout + (P − M)." In the Buy example this is 0.15 + 0.05 = 0.20 (2.10 to 2.30). Or define markout against `M` if the pure move is wanted. Add a "no move" example row.

### D4. Markout has a built-in selection bias against closing orders

- **Affected scope:** line 79 (Markout times), line 60 (group averages).
- **Finding:** The spec says an order that closes the whole position has no markout, and presents it as an edge case. It is structural. A combo close must reverse the held size of every leg exactly (`packages/api/src/server/vertex-orders-rules.ts:455-460`), so a completely filled combo close never has a markout. A single SELL only closes held contracts (same file, line 338), so only partial sales can have one. The 1-day value also drops every position closed or expired within a day. The averages thus describe mostly opened positions that were kept, but sit beside cost averages of all orders.
- **Edit:** Split each group into opening and closing orders, or label the column "Markout (positions still held)". State the combo rule and the 1-day survivor effect in the text. Say in the Sell example that it is a partial sale.

### D5. The 120-second quote rule is not justified for cost measurement

- **Affected scope:** line 31 (rule 3).
- **Finding:** The only reason given is that drafts use the same limit. That limit decides whether a draft can be sized. Here the measured effect is a few cents, and an option midpoint can move more than that in 120 seconds. Each leg is also checked alone, so two legs of a combo can be almost 120 seconds apart and `M` is then a price that never existed. Neither problem is visible in the report.
- **Edit:** Justify the limit or lower it. Add a maximum time gap between the legs of one combo. Show the median quote age per group (`quoteAt` and `submitted_at` are already stored).

### D6. The markout claims a mark age that nothing enforces

- **Affected scope:** line 79 ("The mark can be up to 10 minutes old").
- **Finding:** In `packages/api/src/server/portfolio-monitor.ts:281-290` the 10 minutes (`PORTFOLIO_PNL_FRESH_SECONDS = 600`, line 31) apply only to the P&L value. When that value is older, the code falls back to `acctMarketValue`, which has no age check. A stalled feed therefore gives a mark of any age, and "the first mark wins" makes it permanent. Even at 10 minutes, a "30 minute" markout can hold a 20-minute price. `marked_at` does not reveal this unless it is the time of the price.
- **Edit:** Add a rule: "A mark is stored only when its price time is known and at most N minutes old; otherwise the next check in the window tries again." If the source cannot give the price time, say so and remove the 10-minute claim.

### D7. The counters cannot separate "not filled" from "data lost"

- **Affected scope:** lines 31-32 (rules 3 and 4).
- **Finding:** The capture row is made immediately before the gateway call (line 110), and the quote table has no outcome column (line 116). "Sent, no fill stored" therefore mixes orders that the bridge refused (never sent), orders that expired or were cancelled, and filled orders whose fill was never recorded. `missing` in the same way mixes "no quote in memory", a capture error, a write abandoned after 5 seconds, a server restart, and orders from before the rollout. The owner cannot tell a normal unfilled order from a broken recorder.
- **Edit:** Join the stored order outcome, and count `refused`, `not filled` and `filled, fill not stored` separately. Split `missing` into `no-live-quote` and `no-capture-row`, and start the report at the rollout date.

### D8. No risks section; the largest data-loss risk is not stated

- **Affected scope:** lines 11-83; fill recording and order path.
- **Finding:** The standard requires failure modes, security, scalability limits and mitigations. Part 1 has none, and "Known limits" in Part 2 (lines 158-161) covers two small points. Not stated:
  - Fills exist at IBKR for the current day only, and the only recorder is the 5-minute margin check. If the timer, the web app or the portfolio reader is down from a fill until the end of the day, that fill is lost for good.
  - "Not in scope" (line 25) says that order rules, bridge and engine do not change, but does not say that the order submit handler does (Part 2, line 112). The owner needs this for the merge decision.
  - A restart empties the in-memory quotes.
  - Table growth and retention.
- **Edit:** Add `## Risks and limits` as a table (risk, effect, mitigation). For lost fills, show "days with recorder gaps" in the report, or define a manual import. In "Not in scope" add: "The submit handler gets one capture line before each gateway call and one step after the result; nothing else in it changes."

### D9. No success measure, and coverage is not estimated

- **Affected scope:** lines 17-21 (Goal), 30-31 (rules 2 and 3).
- **Finding:** The feature is useful only if most orders have a quote at most 120 seconds old in memory. The spec gives no estimate. The IBKR chain read accepts only plain US stock tickers, only in the regular session, and asks for the 60 strikes nearest the money (`packages/api/src/server/options-chain-ibkr.ts:39`STRIKES`, 165-176`). Its result is then cached for 60 seconds (`options-chain.ts:69`), which uses up to half of the 120 seconds before the owner reviews and confirms. Index options and far strikes can be excluded always. The main remedy is a sibling card that is not merged.
- **Edit:** Add a target such as "at least X% of filled orders have a usable quote after 20 orders; below that, do Y". List the orders that can never be measured. State whether this card is worth merging before the ticket quote card.

### D10. Group averages in dollars per share mix prices that cannot be compared

- **Affected scope:** line 60.
- **Finding:** A 0.10 effective spread is 20% of a 0.50 option and 0.2% of a 50.00 option. One group (symbol and structure) can hold both, and combos with different ratios. The unit-weighted average then depends on which contracts were traded, not on how good the fills were. The report cannot answer the Problem statement ("what a fill cost compared with the market") across symbols.
- **Edit:** Add one relative value per group: "share of the quoted spread paid = Σ(effective spread × u) / Σ(quoted spread × u)". The Buy example gives 0.10 / 0.20 = 50%. Say how a zero quoted spread is handled. Also state that markout averages use only the units of orders with a markout.

### D11. Markout is undefined when only some fills have a mark

- **Affected scope:** line 58, line 60 ("the number of orders behind it").
- **Finding:** The formula sums over fills and divides by all units `u`. If an order fills at 14:00 and at 15:50, only the first fill can have a 30-minute mark. Dividing by all units makes the value too small. For a combo, a missing mark on one leg gives a value for half of the structure. No rule chooses.
- **Edit:** Add: "An order has a markout only when every fill of every leg has a mark; otherwise it is not counted for that time." Add this case to the examples.

## Nit

### D12. The 15:30 cutoff is wrong by about 5 minutes and ignores early closes

- **Affected scope:** line 79.
- **Finding:** Marks are taken by a timer that runs every 5 minutes with up to 30 seconds of delay (`infra/quant-vps/margin-alert/vertex-margin-alert.timer`). The last run before 16:00 is about 15:55, so fills after about 15:25 have no 30-minute markout. On a 13:00 close the limit is about 12:25.
- **Edit:** "A fill in about the last 35 minutes of the session has no 30-minute markout."

### D13. The reason for the slippage definition also applies to the chosen definition

- **Affected scope:** line 63.
- **Finding:** `T − M` is half of the quoted spread, so slippage = (effective spread − quoted spread) / 2. All examples agree: Buy (0.10 − 0.20) / 2 = −0.05; Combo (0.12 − 0.30) / 2 = −0.09. It adds no information once the quoted spread is shown. The far-side base is also not the usual meaning: many readers expect slippage against the midpoint.
- **Edit:** State the identity, give the real reason (it answers "better or worse than an immediate fill"), and add a quoted spread column to the examples (0.20, 0.20, 0.20, 0.30), because that formula has no example today.

### D14. The combo quote is synthetic

- **Affected scope:** lines 33, 54-55.
- **Finding:** `T` and the quoted spread add the leg quotes. Combos trade in their own book, often inside the sum of the legs, so combo slippage will be negative most of the time. This says little about fill quality.
- **Edit:** Add: "For a combo, the quote is the sum of the leg quotes, not the quote of the combo itself. Do not compare combo slippage with single-option slippage."

### D15. The structure definitions put other structures in the wrong group

- **Affected scope:** line 83.
- **Finding:** By the text, a diagonal (different expiry and strike) is a `calendar`, and a 1:2 ratio spread or two bought calls of the same expiry is a `vertical`.
- **Edit:** Vertical: one bought and one sold leg, ratio 1:1, same expiry and right, different strike. Calendar: the same, but same strike and different expiry. Everything else is `other combo`.

### D16. Goal 1 promises more than rules 1 to 3 deliver

- **Affected scope:** line 19 against lines 29-31.
- **Finding:** "Each owner option order stores the bid and ask of each leg" is not true when no quote is in memory, when the write is abandoned, or when the server restarts first.
- **Edit:** "Each owner option order stores, when possible, the last live bid and ask that the server already had for each leg; a gap is counted."

### D17. "Hangs" cannot be guaranteed for the in-memory step

- **Affected scope:** line 29 (rule 1).
- **Finding:** The capture before the send runs in the same thread as the order. A try/catch contains an error, but not a slow or endless loop. Only the later database write can hang without an effect on the order result.
- **Edit:** "A capture that throws, or a database write that fails or hangs, changes nothing in the order result. The capture before the send is at most 6 map lookups with no waiting."

### D18. Part 1 does not describe the data flow

- **Affected scope:** lines 11-83.
- **Finding:** The standard asks for components and data flow. In Part 1 a reader learns the rules, but not where quotes come from, what records fills, or where the report is. This is only in the picture above Part 1 and in Part 2.
- **Edit:** Add 4 lines under Goal: quotes from the options chain and draft reads stay in memory; the send copies them and stores them after the result; the 5-minute margin check stores fills and marks; the "Fill costs" panel on `/journal` shows the report.

---

## Structural and Style review

File: `docs/vertex-rebuild/designs/vertex-order-quote-capture-tca/plan.md` (all line numbers refer to it unless a code path is given). Mode: REVIEW, full file.
Checked without a finding: the arithmetic of the 4 worked examples, table syntax, image targets exist, heading levels do not skip.

## Structural

### S1. Blocker. No "Alternatives" section

- Scope: lines 11-83, Part 1.
- Problem: the standard makes an evaluation of alternatives mandatory, with a concrete rejection reason for each. Part 1 has none. Fragments are scattered: slippage base (line 63), position mark as mark source (line 79), no 5-minute markout (line 79), quote read at submit time (line 96, in Part 2).
- Edit: add `## Alternatives considered` after "Structures", as a table `Option | Why rejected`. Rows: (a) read a fresh quote at submit: shares the bridge lock, delays the order; (b) write the quote before the send: a database failure could affect the order; (c) take the quote from historical data later; (d) request market data for marks instead of the position mark; (e) slippage against the midpoint; (f) persist the quote book instead of process memory. State the author's real reason for (c), (d) and (f); the document does not give a full one today. Move line 63 and the reasons in lines 79 and 96 there.

### S2. Major. No "Risks and mitigations" section; limits are in the wrong part

- Scope: lines 11-83 and 158-161, "Known limits".
- Problem: the standard requires failure modes, security, scalability limits and mitigations in the feature spec. "Known limits" is the last section of Part 2 and has 2 items, no mitigations.
- Edit: add `## Risks and limits` to Part 1 with `Risk | Effect | Mitigation`, and move lines 160-161 into it. Include at least: a web restart empties the in-memory book; an abandoned write (line 111, 5 seconds) loses the quote for good; a missed margin check loses fills, because IBKR reports the current day only; markout covers only orders whose contracts are still held (selection bias); access to the report; table growth.

### S3. Major. Part 1 has no architecture overview

- Scope: lines 1-83.
- Problem: the standard asks for component layout and data flow. The only one is `flow.svg` (line 7), placed before Part 1 with no text. A Part 1 reader does not learn that fills come from the 5-minute margin check, which rule 4 and the markout windows depend on.
- Edit: add `## How it works` after "Not in scope", move `flow.svg` there, and add 3 steps: quote copied from memory at send; quote row written after the result; fills and marks taken from the snapshot of the 5-minute margin check.

### S4. Nit. Pictures are stacked before the problem statement

- Scope: lines 5-9.
- Problem: the pictures use "markout", "slippage" and "effective spread" before any definition, and no text refers to them.
- Edit: put `before-after.svg` under "Problem", `flow.svg` under "How it works" (S3) and `worked-example.svg` under "Worked examples", each with one lead-in sentence.

### S5. Nit. Three H1 headings

- Scope: lines 1, 11, 85.
- Problem: the parts are siblings of the document title, not children of it.
- Edit: if the review tool does not need the exact `# Part` headings, demote the parts to H2 and their sections to H3. Otherwise keep them.

### S6. Nit. References are not links and some have no path

- Scope: lines 92-94, 112, 126.
- Problem: `options-chain-ibkr.ts`, `golive-live-quotes.ts`, `vertex-orders.ts`, `fetchPortfolioMonitor` and `marginAlert.check` have no folder, while new files have full paths.
- Edit: give the full path at first use, for example `packages/api/src/server/vertex-orders.ts`.

## Style and claim calibration

### T1. Major. CALIBRATE: the picture text promises a cost per order

- Scope: line 5, alt text "after this change each filled order shows its cost".
- Problem: the view has "one row per symbol and structure" (line 140), so no single order shows its cost. Orders without a usable quote have no cost at all (line 31).
- Edit: "after this change the quote is saved, and the report shows fill costs per symbol and structure". Align any matching text in `before-after.svg`, or add a per-order list to the spec.

### T2. Major. CALIBRATE: goals 1 and 2 are absolute, the design is best effort

- Scope: lines 19-20.
- Problem: "Each owner option order stores the bid and ask of each leg" conflicts with null quotes (line 116) and the abandoned write (line 111). "Each IBKR fill of such an order is stored" conflicts with the weekday 09:00-16:55 read of current-day fills only (lines 92-93, 161).
- Edit: "1. For each owner option order, Vertex tries to store the bid and ask that the server already had for each leg. Missing quotes are counted. 2. Each fill that IBKR reports during a margin check is stored and joined to that quote."

### T3. Major. CALIBRATE: "The mark can be up to 10 minutes old"

- Scope: line 79.
- Problem: the code does not support this bound. `packages/api/src/server/portfolio-monitor.ts:30-31` ignores a per-position P&L value older than 600 seconds and then falls back to the account-update value (lines 284-289). The document gives no age limit for that fallback.
- Edit: "The mark is at most 10 minutes old when it comes from the P&L feed. Otherwise it is the last account-update value, whose age is not known." Then decide in the spec whether a fallback mark is accepted for the 30-minute markout.

### T4. Major. The owner decision has no readable meaning

- Scope: line 3, `"Both"` and "The merge needs a second owner decision."
- Problem: a fresh reader cannot tell what the two options were or what the second decision is about.
- Edit: "Owner start decision 2026-12-25 (owner Discord message (private)): build both <A> and <B>. Before the merge the owner must decide: <one plain question>." The author must fill in the options; the document does not contain them.

### T5. Major. The access rule names a guard that does not enforce it alone

- Scope: line 34 "Agent keys cannot." and line 135 "Guard `requireOperator`, same as `portfolioMonitor.snapshot`".
- Problem: `requireOperator` accepts a write-access agent key (`packages/api/src/server/operator-access.ts`, `agentKeyOwner`: only keys whose access is not `write` are checked against the read list). Keys are kept away from the portfolio by `AGENT_API_KEY_PROCEDURE_ROOTS` in `packages/api/src/server/handler.ts:19`.
- Edit: line 135: "Guard `requireOperator`. `orderCosts` is not added to `AGENT_API_KEY_PROCEDURE_ROOTS`, `AGENT_API_KEY_PROCEDURE_PATHS`, `AGENT_API_KEY_READ_PROCEDURES` or the MCP tools; this is what refuses agent keys." Line 151: test a read key and a write key.

### T6. Major. Exclusion reasons are ambiguous

- Scope: lines 31, 33, 103.
- Problem: an order has one reason, but its legs can have different ones (one `missing`, one `crossed`), and no order of precedence is given. The bounds of `one-sided` (bid 0? ask null?) are not stated. `uneven-legs` is defined in rule 5, outside the list in rule 3. A quote newer than the order or older than 15 minutes gives null (line 103), so it is counted as `missing`; the text does not say so.
- Edit: one table in rule 3, `Reason | Condition`, with all five reasons, and the sentence "The first matching reason in this order is counted."

### T7. Nit. CALIBRATE: the 15:30 cutoff

- Scope: line 79 "A fill after 15:30 New York time has no 30-minute markout."
- Problem: marks are taken every 5 minutes (line 93) and only in the open session (line 130). The last check before 16:00 is about 15:55, so a fill after about 15:25 already has none.
- Edit: "A fill after about 15:25 New York time has no 30-minute markout, because the last check in the session is at about 15:55."

### T8. Nit. Structure names are not exact

- Scope: line 83.
- Problem: `calendar` (same right, different expiry) also matches a diagonal with two strikes, and `vertical` also matches a 1:2 ratio or two bought legs.
- Edit: add "equal ratio, one leg bought and one sold" to both, and "same strike" to `calendar`; everything else is `other combo`.

### T9. Nit. Terms used before or without a definition

- Scope: "markout" and "effective spread" (line 21), "structure" (line 21), "owner option order" (line 19), "order bridge" (line 25), "OCC contract name" and "`BAG`" (line 128).
- Edit: add a one-line meaning at first use, or a short `## Terms` section before "Goal". For "owner option order", say which procedures count (`submit` and `comboSubmit` of the Vertex orders API) and whether paper orders are excluded.

### T10. Nit. Several names for one thing

- Scope: "process memory" / "quote book" / "in-memory book" (lines 29, 94, 98); "a time `h`" / "horizon" / "Markout times" (lines 57, 74, 120); "the sibling card" (lines 94, 160) for `vertex-order-ticket-market-checks` (line 25).
- Edit: use "quote book", "horizon" and the card name everywhere.

### T11. Nit. DROP or shorten the last limit

- Scope: line 161.
- Problem: it states a limit and then says that it affects no regular fill, so the reader has nothing to decide. The case with an effect is a failed or missed check.
- Edit: "If no margin check succeeds between a fill and the end of the IBKR trading day, that fill is not stored."

### T12. Nit. Judgment words for the sign rule

- Scope: line 59 "bad for the owner", "good".
- Edit: "Positive effective spread, slippage and cost mean that the owner paid more than the reference price. Positive markout means that the price moved in favor of the order." The markout sentence then repeats line 57; keep it in one place.
