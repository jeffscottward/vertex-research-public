# Intermediate Zoom Out review: plan.md, revision 2

Mode: REVIEW, full file and the three pictures. "Plan" is `docs/vertex-rebuild/designs/vertex-order-quote-capture-tca/plan.md`. Method: static reading of the plan and the code; no test was run.

**Result:** 0 Blockers, 5 Majors, 6 Nits. Context sufficiency passes. The four worked examples were recalculated and are correct. The pictures agree with the text.

**Scope since revision 1:** the design did not grow a new service, table or job; it lost one table and two time limits. The additions are report counts, one ratio, one event and one fallback. Most Majors below are places where an addition in one section did not reach another section.

**Earlier zoom-out findings:** M1 is contested with a stated reason, and N4 is declined; neither is raised again. N1, N3 and N5 are resolved, and so is the 15-minute rule of N2. M2, M3 and M4 are resolved in part (see 1, 2 and 9).

## Major

### 1. `ibkrInstant` is a second version of an existing parser

- **Scope:** plan line 155 ("Files"); decision A6.
- **Evidence:** `parseIbkrClock` in `apps/web/src/components/portal/trade-journal-autopsy.ts:239` already changes an IBKR time with a zone into a UTC instant, with US/Eastern aliases and daylight saving. A time without a zone counts as New York time. Implementation readiness finding 12 names this file, but A6 and the plan do not.
- **Problem:** the plan moves `latestExecutions` but writes the time conversion again. The trade journal and the new panel are on the same page and could give one fill two different times. The plan also does not say what happens to a time without a zone.
- **Suggested edit:** "New: `latestExecutions` and the time conversion of `parseIbkrClock`, both moved from the web trade journal. The web files import them from here. A time without a zone is New York time, as today." Add `trade-journal-model.ts` and `trade-journal-autopsy.ts` to the file table.

### 2. The margin alert document does not get the new dependency

- **Scope:** plan lines 148-165 ("Files") and 239 ("Rollout and revert"); decision A4.
- **Evidence:** `docs/vertex-rebuild/margin-alert.md:54` gives the rollback `systemctl disable --now vertex-margin-alert.timer`. `infra/quant-vps/margin-alert/vertex-margin-alert.timer:2` says "a missed check has no value later". The plan does not mention `margin-alert.md`.
- **Problem:** the plan accepts that fills depend on this timer (line 133), but only the plan says so. An operator who follows the margin alert document stops the fill storage and loses those days. AGENTS.md rule 10 asks for the document change in the same commit.
- **Suggested edit:** add a file row: "`docs/vertex-rebuild/margin-alert.md`: the check also stores fills; disabling the timer loses the fills of each day it is off."

### 3. The report output does not contain the count of late fills

- **Scope:** plan line 132 against line 208 ("Output"); decision A7.
- **Problem:** the risk table promises "how many orders filled more than 5 minutes after the send". The output list has no such field, and the test table has no case for it. This count is the only protection against reading a resting order as a cheap or expensive fill. It is also not defined for a fill whose time cannot be read.
- **Suggested edit:** add to `coverage`: "measured orders with a fill more than 5 minutes after the send". State how a null `executed_at` counts. Add one test.

### 4. The capture interface has no order ref

- **Scope:** plan lines 181-184 ("Capture") against line 190 (`order_ref` in the primary key).
- **Evidence:** in `packages/api/src/server/vertex-orders.ts`, `submit` and `comboSubmit` create `orderRef` inside the handler (lines 1027 and 1246). When the gateway call throws, the middleware sees only a typed error, with the ref inside its message text.
- **Problem:** `capture(symbol, legs)` and `sent()` do not give the ref to the middleware that writes the row. For a failed gateway call, which the plan says must be stored, the middleware cannot get it from the result.
- **Suggested edit:** "`capture(orderRef, symbol, legs)`".

### 5. The report period can separate a fill from its quote

- **Scope:** plan line 206 ("counted on `submitted_at` for quotes and `recorded_at` for fills").
- **Problem:** read literally, an order sent just before the start of the period and filled just after it loses its quote and is counted as `missing`, although the quote is stored. An order with fills on both sides of the start is measured on some of its fills.
- **Evidence:** the uncommitted repository code already does it correctly. The comment on `readSince` in `packages/db/src/server/order-costs.ts:27` says "Every fill of the orders with a fill stored since `since`, and the quotes of these orders and of the orders sent since then". The plan and the code disagree.
- **Suggested edit:** "The period selects orders: those with a fill stored in it, and those sent in it. All fills and the newest quote of a selected order are used, whatever their date."

## Nits

### 6. The middleware has no stated reason

- **Scope:** plan lines 179-184.
- **Evidence:** in production the database is a shared pool (`VERTEX_WEB_DB_POOL`, 12 connections by default, `packages/db/src/server/request-pool.ts:18`), so a scheduled insert does not hold up the lease release. `outcomeRecorder` (`vertex-orders.ts:558`) already runs at every point where an outcome is known, and it has the context and the order ref.
- **Problem:** a middleware plus an object with two methods is the largest addition to the order path. A reader cannot see why a guarded, scheduled write at the end of the two handlers is not enough.
- **Suggested edit:** use the guarded write in the handlers, or add one sentence with the reason. A valid one: the middleware is a single guarded place that runs after the lease release on both the result and the error path, and also when the pool is off and the request has one connection.

### 7. Rule 4 contradicts the capture of unknown outcomes

- **Scope:** plan line 56 against line 182.
- **Problem:** Rule 4 says "An order that IBKR never received stores nothing". Line 182 stores a row for `unknown` and for a failed gateway call, and such an order may never have reached IBKR. It then appears as "no fill stored", which Rule 4 explains only as open, cancelled, expired or not read.
- **Suggested edit:** "An order that was refused before IBKR stores nothing. An order with an unknown outcome is stored; without a fill it is counted as no fill stored." Also say that a sent order gets a row when no leg had a quote, with null quote fields; the schema file already says this.

### 8. The permanent id fallback is built for a case nobody has seen

- **Scope:** plan line 200 ("A leg row without an order ref takes the ref of a row with the same IBKR permanent id"); decision A30.
- **Problem:** A30 says the repository has no proof for either behavior. The fallback adds a rule and a test for a guess, and the plan still does not ask anyone to check a real combo fill.
- **Suggested edit:** remove the fallback and add to "Rollout": "After the first combo fill, check that its leg rows have the order ref." If it stays, limit it to rows with a known id, because the contract allows null.

### 9. Three stored fields still have no reader

- **Scope:** plan lines 173, 190 and 192; decision A5.
- **Problem:** no formula, count or output uses the quote `source`, `mark_30m_at` or `mark_1d_at`. A5 removed the other unread fields and gave a reason only for the sizes.
- **Suggested edit:** remove them, or give the reason in one sentence (for example, to check a strange result by hand).

### 10. Slippage follows from two numbers that the report already has

- **Scope:** plan lines 74-81 and 123; decision A14.
- **Problem:** by the plan's formulas, slippage `= (effective spread − quoted spread) / 2` in every case; all four examples confirm it. With "share of the quoted spread paid" added, the report shows the same comparison twice. Line 123 calls slippage "a separate question", which is not correct once both spreads are shown.
- **Suggested edit:** keep slippage, because Goal 3 names it. Add the identity to "Formulas" and use it as a test. Change line 123 to say that it shows the same comparison in dollars per share.

### 11. Goal 3 is behind the report

- **Scope:** plan line 29 against lines 31 and 86.
- **Problem:** Goal 3 lists effective spread, slippage and markout. The success condition is about "its cost", and the groups also show cost in dollars, the share of the quoted spread and the average quote age. The goal no longer sets the limit of the report.
- **Suggested edit:** "A read-only report shows effective spread (also as a share of the quoted spread), slippage, cost in dollars and markout per symbol and structure, with the sample size, the quote age and the number of fills that have no usable quote." Add no further measures in this card.
