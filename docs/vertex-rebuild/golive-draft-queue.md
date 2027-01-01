# Go-live draft queue

Updated: 2026-11-12. The go-live draft queue lists the defined-risk vertical orders that the allocation plan in force wants for one trading day. Vertex computes each draft; the owner approves or rejects it.

## Records, and the send through the order route

The queue stores decisions. Approve on an entry draft also sends that exact order, only through the checks in "Placing an approved order".

- The API has four procedures: `goLiveDrafts.queue`, `goLiveDrafts.collect`, `goLiveDrafts.approve` and `goLiveDrafts.reject`. The `goLiveDrafts` router has no send route: the draft page sends through `vertexOrders.comboPreview` and `comboSubmit` with `goLiveDraftId`.
- The service (`packages/api/src/server/golive-drafts.ts`), its sizing rules (`golive-drafts-sizing.ts`) and the store (`packages/db/src/server/golive-drafts.ts`) import no order route, no order gateway and no confirm module. A test reads the three sources. It fails on such an import, on a dynamic `import(...)`, on a module name written as a template literal, and on a name of the order path (`vertexOrders`, `orderGateway`, `orderBridge`, `confirmToken`). The test reads these three files only, not the files they import.
- An approval is a stored owner decision: the exact order that was approved (`approvedOrder`) and the node badge read at that moment. The draft page sends it through the order route with `goLiveDraftId` (see "Placing an approved order").
- Every queue answer carries `sendsOrders: false`.

## Placing an approved order

Approve on an approved entry draft sends that exact order to IBKR as one combo limit order (GO-LIVE 4: `vertexOrders.comboPreview` and `comboSubmit` with `goLiveDraftId`; the gate is `packages/api/src/server/golive-send-gate.ts`). Each refusal is named:

- `V3_NOT_ON_LIVE_PATH` unless the order gateway is the order bridge and its account reports `gates.orderPolicy: "options_only_defined_risk_v3"`. The simulated gateway and an older bridge never report it (owner 2026-11-12, card vertex-golive-exec-intake).
- `ENGINE_DISARMED` unless the node badge is exactly `running-armed`; the order must be the exact approved order, inside the caps of the approved plan the draft belongs to (`limits.openRiskCapPct` total, `nameRiskCapPct` per name, `positionRiskPct` per position), and not sent before.

The order bridge (market-watch-bot `market_watch/vertexbridge.py`) then runs the exec node's own `arm_gate` on the opening: engine order policy v3 (`preview_order`) on the node's account snapshot, close reservations and open-risk ledger, and the node ARM record (`ArmGate.status()`: the signed arm record in `/opt/vertex-exec-node/arm/` with its void marks, so the bridge needs the `arm/` and `arm-state/` paths), once at the check and again right before the order run. A refusal returns `state: "engine_refused"` and nothing reaches IBKR.

### Once only, also across web processes

A draft's order carries a fixed `orderRef` (`vertex-gl` + 30 hex of SHA-256 of `golive:<draft id>`, `packages/api/src/server/golive-order-ref.ts`). Submit writes the intent row of that ref only through `orderIntents.recordIntentOnce`: one transaction reads the ref's rows, refuses a ref already sent (its last row is not a bridge refusal), and claims `(order_ref, attempt)` in `vertex_order_send_claims` (migration `0071_vertex_order_send_claims`) before it writes the intent row. `attempt` is the number of earlier sends of the ref the order bridge refused, so of two concurrent sends of one draft (two web processes) the primary key lets exactly one through, and a resend after a refusal claims the next attempt. The loser is refused as `GO-LIVE DRAFT_ALREADY_SENT` and sends nothing. The in-process mark still covers the simulated gateway, which has no intent store.

### Send approved order

The queue answer gives each approved entry draft `send`, read from the intent rows of its ref: `not_sent` (no send reached the order bridge; a send the web checks refused writes no row), `refused` (the bridge refused the last send before IBKR), `sent` (the bridge answered `submitted`, or the order was found open or as a position change), `not_taken` (the bridge answered another state, for example `aborted`: not placed, but no proof that nothing reached IBKR, since `aborted` also covers an `orderRef` IBKR already has), `unknown` (in flight, `unconfirmed`, or the bridge answered `unknown`), `not_found` (an unknown outcome a later check did not find; not sent again here) or `unavailable` (no store, or the read failed). Exit drafts, other states and API keys get `null`.

`unknown`, `not_found`, `not_taken` and `sent` are never offered a send, and the server refuses them too (`GO-LIVE DRAFT_ALREADY_SENT`). `unknown` means the order may still reach IBKR (a bridge timeout or failure, an unconfirmed order, or a send still in flight), and a second order with the same `orderRef` could fill twice. `not_found` is not proof that nothing was sent: the reconciliation only sees open orders and the position of the first leg, so an order IBKR filled and closed, or cancelled, also reads as not found. Only `refused` (the bridge says nothing reached IBKR) frees the draft for another send. When the bridge refused but the refusal row could not be written, the ref stays `unknown` (blocked); the notice therefore says that the row shows whether the order can be sent again.

For `not_sent` and `refused` the owner's row shows **Send approved order**. It opens a dialog that repeats the stored order and the room its approval holds; **Send order** sends that stored order through the same preview and submit (with `goLiveDraftId`), so every rule above runs again. It records no decision. The notice says what the order path did, and the queue is read again.

The notice at the top of the page names the caps of the plan the queue read (for an approved plan; otherwise it says nothing is sent without an approved plan).

The "Vertex orders" tab of the Portfolio page (`/portfolio`) still takes single option orders only in live mode: its vertical ticket is shown only in simulated mode (`apps/web/src/components/portal/vertex-orders.tsx`). Placing a vertical by hand at IBKR is outside Vertex and its checks.

The page says this in its notice. A test reads the source of the order screen and fails when the vertical ticket is offered in live mode, so the notice is rewritten in the same change.

## Access

| Procedure | Who |
| --- | --- |
| `queue` | An operator session, an agent viewer session, or an agent API key (read or write). A key does not see the account value. |
| `collect` | An operator's agent API key with write access (the rig generator). A session is refused. |
| `approve`, `reject` | The owner in a browser session: on the operator list and with the admin role. Agent API keys are refused. |

An agent API key never learns the account value. For a key caller the queue does not read the account: `account.netLiquidation` is empty with the reason `account value is not shown to API keys`, every draft has the sizing reason `nlv_unavailable`, and no budget, limit, max loss or order is returned.

A key caller also gets no approved order and no approved room: `approvedOrder` and `approvedRoom` are empty for a key, also on an approved draft. The quantity of an approved order was sized from the account value, and a key sees the plan's risk percentages, so quantity × limit would bound the account value. Sessions (owner, operator and agent viewer) see the full queue, with the approved order.

`canDecide` in the queue answer tells the caller whether it may approve and reject. It is true only for the owner in a browser session. It is false for an operator without the admin role, for an agent viewer and for every agent API key. The value comes from the same check that `approve` and `reject` run. It is information for the page; `approve` and `reject` run the check again on every call.

No procedure approves a plan. The plan record is written by the seed script.

The plan's two links are checked again when the queue is read: the owner link must be a Discord message link and the evidence link must start with the text `https://`. The seed script checks this before it writes. If a stored plan still fails the check, `queue` answers `STORAGE_ERROR` and names the plan, its version and the failing fields, without the stored value. It does not return the plan, so a bad link never reaches the page. `approve` refuses in the same way and stores nothing. `reject` still works. To repair, write the plan again with the seed script (`scripts/golive/seed-plan.ts`).

## Trading day

A draft belongs to the session in which its order would be placed:

- today's New York date, when today is an NYSE trading day and the New York time is before 16:00;
- otherwise the next NYSE trading day (weekends and NYSE holidays are skipped).

`queue` uses this day when no `tradingDay` is given. `collect` accepts only this day and refuses any other with the accepted day in the message, because a late run for a past day would bring that day's expired drafts back. `approve` finds a draft only in the queue of this day.

Limit: on a half-day the exchange closes at 13:00, and the rule still uses 16:00.

## States

```text
proposed -> approved
proposed -> rejected
proposed -> expired
expired  -> proposed   (same trading day, wanted again by a later run)
```

`collect` creates proposed drafts and expires proposed drafts that the generator no longer wants. A later run of the same trading day gives a draft without a decision its new quote, facts and entry basis (see Later runs of the day). `approve` and `reject` decide a proposed draft once. Approved and rejected drafts never change. An expired draft of an earlier trading day never changes.

`reject` needs a note. The note is trimmed first, so blanks alone are refused.

## Approved order

`approve` stores the approved order with the decision, in the same database statement that moves the draft from proposed to approved. The stored order is the order the server sized at that moment: symbol, quantity, limit and legs. The order in the request is only compared with it (see Why a draft cannot be approved). `reject` stores no order. The table check `golive_drafts_approved_order_check` requires an order on an approved draft and allows none on any other draft.

The queue returns the stored order as `approvedOrder`. It is empty for a proposed, rejected or expired draft, and for an agent API key caller (see Access). The page shows it as the approved order.

`sizing` and `order` are still computed at every read, also for an approved draft. They are the current indicative sizing. They can differ from `approvedOrder` later, for example when the account value has changed. The approved order does not change.

Every draft has a `revision`. It is 1 when the draft is stored, and every later write to the draft adds 1 in the same database statement: a refresh by a later run, an expiry, a return from expired, and a decision.

`approve` names the revision of the draft the owner read. The server refuses with `CONFLICT` ("The draft changed after the queue was read (a later generator run); reload the queue") and stores nothing when the draft has another revision. This also holds when the later run left the order the same and changed only the facts: the owner approves what the owner read, not only the order. The store repeats the condition in its statement (`revision` equal and state proposed), so a run that lands between the server's read and its write is refused too. A draft that was decided or expired in between is refused with that cause (`DRAFT_NOT_PROPOSED`), not with this text.

`reject` names no revision. A rejection does not depend on what the draft holds, so rejecting a draft that changed is harmless.

An approved draft holds the room of its stored order, whatever the account value is later (see Sizing). The queue returns this room as `approvedRoom`:

- `maxLoss`: the approved quantity × the max loss per spread at the approved limit. It does not change with the account value.
- `maxLossPctNlv`: that amount as a share of the account value now. It is empty when the account value is unavailable.

`approvedRoom` is empty for a draft that is not approved, and for an agent API key caller. Example: a draft approved as 6 × 147 has `approvedRoom.maxLoss` 882. At NLV 10,000 its `sizing` reads 1 spread and 147, and the room it holds is still 882 (8.82%).

If an approved draft has no stored order, a stored value that is not an order, or an order that is not the order of that draft (another symbol, other legs, a limit outside the strike width or not in whole cents, a quantity no order can hold), `queue` answers `STORAGE_ERROR` and names the draft. `approve` refuses in the same way. The room of an approved draft is computed from its stored order, so no draft of that trading day is sized until the row is corrected. The table check and the service prevent this, so it can only follow a manual change of the row.

## What a batch must hold

`collect` refuses the whole batch when one candidate fails a check. Nothing is stored and nothing is expired.

- The trading day is the order session day (see Trading day).
- The plan id and version are those of the plan in force.
- The sleeve is in the plan, the symbol belongs to the sleeve, and the structure is the sleeve's structure.
- The strikes are the right way round for the structure. A call debit vertical and a put credit vertical buy the lower strike and sell the higher one. A put debit vertical and a call credit vertical buy the higher strike and sell the lower one.
- The expiry is a real calendar day (`20261399` is refused) and is after the trading day.
- No quote carries the label `ibkr_live` (see Live quotes do not exist yet).
- No quote is dated more than 60 seconds after the server clock. A quote dated ahead would count as live later without being read again. 60 seconds is the clock difference the approval rule allows.
- Every time (`generatedAt` and the `asOf` of a quote) is ISO-8601 date-time text with `Z` or a numeric offset, for example `2026-11-11T20:45:02Z`. Nothing is coerced: `null`, `true`, a number and a time without an offset are refused.
- Every opening candidate carries a 4-part Top-Down Pre-Trade Thesis (`topDownThesis`) in macro-first order (`macroTopDown`, `portfolioVolatilityTarget`, `ideaDriver`, `systematicProcess`), each a non-empty trimmed string of at most 1,000 characters (`packages/api/src/contracts/top-down-thesis.ts`). Closing/risk-reducing drafts (`kind: "exit"`) are exempt and store `topDownThesis: null`. Pre-migration opening drafts without a thesis are flagged `MISSING_TOP_DOWN_THESIS` and cannot be approved until refreshed with all four answers.
- The trading day holds at most 200 drafts after the run (`GOLIVE_DRAFT_LIST_MAX`), counting every state. A batch that would go above it is refused, so the queue always lists every draft of the day.

The strike rule exists because the limit and the max loss use the strike width without its sign. A call debit vertical with swapped strikes is really a call credit vertical with another max loss, and it would be sized as the position it is not.

A stored draft with its strikes the wrong way round gets no size and no order. No sizing reason says "wrong strikes", so the sizing fails on it instead of giving a reason that is not true. `queue` and `approve` answer `STORAGE_ERROR` and name the draft. No draft of that trading day is listed until the row is corrected in the database, also when the draft is rejected or expired. `reject` stores the rejection and then answers the same error with the words "The rejection of draft ... was stored". The rule in `collect` prevents such a row, so it can only be older than the rule or changed by hand.

## Later runs of the day

The generator runs three times on a trading day. A draft has the same id in every run of the day (plan, plan version, trading day, sleeve, symbol, structure, expiry and strikes), so a later run adds no second draft. For a candidate whose id is stored:

- The draft is proposed, and its quote, its facts, its entry basis or its top-down thesis differ from the candidate: the fields are replaced and the draft gets the next revision (see Approved order). A draft first sent as `signal_today` and later sent as `model_holds_account_does_not` is a late entry from then on, and cannot be approved.
- The draft was expired by an earlier run of the same trading day: it goes back to proposed, with the content of this run.
- The draft is proposed and nothing differs: nothing is written.
- The draft is approved or rejected: nothing is written, whatever the run sends.

The answer of `collect` counts every candidate once, and separately the drafts the run expired:

| Counter | Meaning |
| --- | --- |
| `created` | The id was new. A proposed draft was stored. |
| `updated` | A stored draft got the new quote, facts or entry basis, or came back from expired. |
| `unchanged` | Nothing was written: the stored draft is the same, or it is approved or rejected. |
| `expired` | Stored proposed drafts that this run expired: drafts of earlier trading days, and entries of this trading day that the run does not send. |

## Limit price

The limit comes from the mid prices of the two legs of the stored quote.

- Debit vertical: long mid minus short mid, rounded down to a cent. The limit is never above the mid.
- Credit vertical: short mid minus long mid, rounded up to a cent, stored as a negative number. The credit asked is never below the mid.
- No limit (and so no size) when a bid or ask is missing, when a bid is 0 (nobody bids, so the mid is not a price), when a bid is above its ask, or when the rounded limit is not at least one cent above 0 and one cent below the strike width.
- No limit when one leg is a wide market: its ask minus its bid is more than half of its mid (`GOLIVE_QUOTE_MAX_SPREAD_SHARE` = 0.5) and also more than 5 cents (`GOLIVE_QUOTE_SPREAD_FLOOR` = 0.05). Nobody trades at such a mid. Example: long 0.01/5.00 and short 0.01/0.05 give no limit and the sizing reason `no_quote`, because of the long leg. A leg quoted at exactly half of its mid (0.75/1.25) is still used. A leg at most 5 cents wide is always used: one tick is the tightest market a cheap option has (0.05/0.10, 0.01/0.02), and 0.01/0.07 is not used.

## Sizing

Quantity, limit and max loss are computed when the queue is read, from the account value (NLV) of the portfolio monitor. They are not stored. The one stored order is the order of an approval (see Approved order).

```text
budget              = positionRiskPct% × NLV, rounded down to the cent
max loss per spread = limit × 100                    (debit)
                    = (width − credit) × 100         (credit)
quantity            = floor(budget ÷ max loss per spread)
```

Money is counted in whole cents. The budget and every cap are rounded down to the cent, and a max loss is compared with them without a tolerance. So a max loss is never a cent above its budget or a cap. A percentage is read to six decimals.

The max loss arithmetic is the arithmetic of the web final order gate (`final-order-gate.ts`); a test checks that both agree.

One order holds at most 10,000 spreads (the quantity limit of the combo order; the code reads the number from that rule). When the budget buys more, the draft gets quantity 0 and the reason `quantity_above_order_limit`. It is not reduced.

Cap room is given in two steps.

- First, every approved draft holds one position and the max loss of its stored order: the approved quantity × the max loss per spread at the approved limit. It holds this in its sleeve, in its name and in the open risk, whatever the account value and the quote are now. Example: a draft approved at NLV 50,000 as 6 × 147 = 882 still counts 882 at NLV 10,000, and still holds its position at NLV 7,000, where one spread costs more than the budget. No cap is checked for an approved draft: the owner approved it.
- Then the proposed drafts with the entry basis `signal_today` are taken by sleeve order in the plan, then by symbol, then by id. Each must pass the four caps below, in this fixed order.

The caps:

1. Sleeve budget: the max loss in one sleeve stays at or below `budgetPct`% of NLV.
2. Name cap: the max loss in one symbol stays at or below `nameRiskCapPct`% of NLV.
3. Open risk cap: the total max loss stays at or below `openRiskCapPct`% of NLV.
4. Max positions: the number of approved drafts plus sized proposed drafts stays at or below `maxPositions`.

A draft that does not fit whole gets quantity 0 and the reason of the first cap it breaks. It is not reduced to a smaller size.

| Sizing reason | Meaning |
| --- | --- |
| `sized` | Quantity is above 0. |
| `budget_below_one_spread` | One spread costs more than the position budget. Also used when no plan is in force (budget 0). |
| `quantity_above_order_limit` | The budget buys more spreads than one order may hold. Quantity 0. |
| `nlv_unavailable` | The portfolio monitor did not give a fresh account value. Every money field is empty, never 0. |
| `no_quote` | No usable quote (see Limit price). |
| `sleeve_budget_used` | Cap 1. Also used for a sleeve that is not in the plan in force. |
| `name_cap_reached` | Cap 2. |
| `open_risk_cap_reached` | Cap 3. |
| `max_positions_reached` | Cap 4. |

The account value is used only when the portfolio monitor is connected, its data time is at most 15 minutes old and its NLV is above 0. This is the rule of the Academy sizing.

Limits of this version:

- Positions already held in the account are not counted against the four caps. Only the drafts of the trading day are.
- Rejected and expired drafts are sized on the position budget alone, to show what was proposed. They use no cap room.
- A late entry (`model_holds_account_does_not`) is sized on the position budget alone and uses no cap room. It can never be approved (`LATE_ENTRY_NOT_TESTED`) and the account does not hold it, so it must not take a sleeve, name, open-risk or position room from a `signal_today` draft.
- The `sizing` and `order` of an approved draft show what the position budget would buy today. No cap is applied to these two figures, because the draft already holds its approved room. They can be 0 while the draft still holds its room. The room itself is in `approvedRoom` (see Approved order).
- Exit drafts are not derived yet. The sizing treats every draft as an entry.

## Why a draft cannot be approved

`approve` refuses a draft while its `notApprovable` list is not empty, and names the reasons.

| Reason | Cause |
| --- | --- |
| `PLAN_NOT_APPROVED` | No plan is in force, the plan is not approved, or the draft belongs to another plan or plan version. |
| `LATE_ENTRY_NOT_TESTED` | The backtest model holds the position and the account does not. A late entry is not in the backtest. |
| `NO_LIVE_IBKR_QUOTE` | The quote is missing, is not from `ibkr_live`, is older than 120 seconds, or is dated more than 60 seconds in the future. |
| `NLV_UNAVAILABLE` | No fresh account value. |
| `SIZED_TO_ZERO` | Quantity is 0 (see the sizing reason). |
| `PRECHECK_DENIED` | The web final order gate denies the sized order. |
| `DRAFT_NOT_PROPOSED` | The draft is approved, rejected or expired. |
| `DRAFT_EXPIRED` | The draft is expired. |
| `MISSING_TOP_DOWN_THESIS` | Opening draft (`kind: "entry"`) is missing any of the four required macro-first top-down pre-trade thesis answers. Closing/exit drafts (`kind: "exit"`) are exempt. |

`approve` also refuses when the order in the request is not exactly the order the server sized: same symbol, quantity, limit and legs. One cent or one contract of difference refuses. The owner must have seen the exact order.

## Live quotes do not exist yet

No code reads option quotes from IBKR. The rig generator sends delayed indicative quotes (`yahoo_delayed_snapshot`). Such a draft is listed with its indicative limit and size, and carries `NO_LIVE_IBKR_QUOTE`. So no draft can be approved until a live IBKR option quote source exists.

`approve` trusts the label `ibkr_live` on a stored quote. In this version nothing can give that label truthfully, so `collect` refuses a batch in which a quote carries it (`BAD_REQUEST`). Nothing is stored and nothing is expired. The refusal is a default in the server code, not an environment setting. It is to be lifted in the same change that adds a live IBKR option quote source.

## Rig generator and collect script

The drafts of a day are computed on the rig and stored through `collect`. Three units in `infra/golive-drafts/` run the wrapper `vertex-golive-drafts-run` on weekdays at 07:15, 12:40 and 15:40 New York time.

1. Data refresh. The wrapper fetches the daily data with `research/backtests/qc-ports/fetch_data.py` (public market data) into a work directory and moves the files into the data directory only after a complete fetch. The data directory is `GOLIVE_DATA_DIR`. Its default is the generator's own copy, `~/.local/share/vertex/golive-data`, not the shared research dataset, whose files pin the inputs of other backtests; do not point it there. The fetch runs without the write key, for at most 600 seconds. It always ends before today in New York, so today's unfinished bar is never fetched, and a run for a past trading day does not refresh. A failed refresh is reported and the collect still runs; the generator then decides on the data that is there. `GOLIVE_SKIP_REFRESH=1` skips the refresh.
2. Generator (`python -m golive` in `services/research`). It runs the signal code of the backtest (`strategies.qc_ports` and `funded_pie.sleeve_definitions`) and prints one JSON document. It has no network access and gets no key.
3. Collect (`scripts/golive/collect.ts`). It reads the plan in force, runs the generator, checks the document and posts it.

The generator refuses the run (exit 1, nothing printed) in these cases:

- The bars, or any series a sleeve reads (gates, signal inputs, the volatility index of each symbol, the rate), have no value dated the last data day itself. A carried-forward value does not count. A gap must never look like "the plan wants nothing today".
- One of those series, the bars of a traded ETF or the calendar's SPY bars lack a value on an older day that the data the plan was tested on has a value for, or their history starts later than it did. The model account is one path from its start: a sleeve that holds one spread at a time enters only after the last one closed, so a gap months back can move today's strikes or remove a spread. The holes of the tested data (data through 2026-11-11) are pinned in `services/research/golive/tested_gaps.py`; those are read as the backtest read them.
- The option-chain store or a chain file cannot be read.
- A candidate has no listed strikes (see below).
- A candidate breaks an output rule: strikes equal or the wrong way round for the structure, an expiry on or before the trading day, a number that is not finite, a quote label other than `yahoo_delayed_snapshot`.

A candidate names listed strikes. Each model strike moves to the nearest listed strike (the lower one on a tie) of the oldest chain snapshot that holds the chain of its symbol, expiry and side and was fetched on the last data day or later (New York day). A stored snapshot does not change, so every run of a trading day names the same strikes, and the draft id stays the same all day. That holds while the store only grows by new runs: a run with an earlier time that is added later (a restore, or a run made by hand) becomes the oldest one and can change the strikes. The quote comes from the newest such snapshot. The listed steps are the exchange's (5 dollars on SPY away from the money), so a listed strike can be several dollars from the model strike; the fact lines name both. The run is refused when no such chain exists, when a model strike is outside the listed strikes of that chain, or when both legs meet on one listed strike.

One exception, a rule on dates only: a snapshot keeps the monthly expiries 30 to 75 days after its own day (`DTE_RANGE` of `research/backtests/option-chain/snapshot.py`). A candidate whose expiry is fewer than 30 days after the last data day (a held spread near its expiry) or more than 75 days after the trading day (an entry further out than the store reaches) keeps the model's strikes and has no quote, and its fact lines say so. An expiry that only the trading day's own snapshots hold (75 days after the trading day, more after the last data day) is refused until the 12:30 snapshot of the day is stored. Every candidate carries fact lines with the dates of the values that set its strikes and gates.

The collect script posts nothing and ends with a non-zero exit in these cases:

- `VERTEX_ORIGIN` is not a plain `https:` origin: it has userinfo, a path, a query, or a host that the URL parser rewrites (`http:` is accepted only for a host written as `127.0.0.1`, `[::1]` or `localhost`, for tests). Or a request is answered with a redirect. The key is never sent to a second host, and it is replaced in every text the script prints before that text is cut.
- The generator prints more than 5 MB on stdout or on stderr.
- The generator exits non-zero, is killed, runs longer than 300 seconds, or writes to stderr together with an empty candidate list.
- The document fails `GoLiveCollectInputSchema`, or a quote label is not `yahoo_delayed_snapshot`.
- The answer of the server is not a `collect` answer (for example a 200 page of HTML). The message then says that the stored state is not known.

Limits:

- A refused run stores nothing. The page then shows "the generator has not reported" for that day, the same as before the first run. The journal of `vertex-golive-drafts.service` on the rig says which it is.
- One volatility index that stops being published, or one new hole on any older day of a series a sleeve reads, refuses every run until a refresh fills it, the plan changes, or the hole is checked and pinned. The backtest carried a value forward for up to 5 days and skipped a symbol without an index; the generator is stricter. This holds also for a series of an ETF the plan does not hold today (a hole in VXD refuses the run while the rotation holds USO): any older day can change the path of the model account. In the two years to 2026-11-11 no series the plan reads missed a trading day, except VXSLV before 2025-05-15, which is pinned.
- Pinning a hole (`cd services/research && python -m golive.pin --data <data directory> --out golive/tested_gaps.py`, then a PR) is a decision to trade on a history with that gap. Read the diff of `tested_gaps.py` before it is merged. A value that appears where the tested data had a hole is not refused.
- A candidate whose chain no snapshot holds by the date rule above names the model's strikes, which may not be listed contracts; its fact lines say the strikes were not checked. Today that is a held spread fewer than 30 days from expiry, or an entry more than 75 days out. A wider range of the chain store would remove this case.
- A day without a usable snapshot of the last data day or later refuses every run of the day until one is stored (the snapshot units run at 10:20, 12:30 and 15:30 New York time).

## Seed script

`scripts/golive/seed-plan.ts` is the only writer of a plan record. An approved plan always needs the owner message link and `--approved-by`. A plan approved by delegation also needs the evidence link. The real links are given as arguments at deploy time and are never committed.

- `--write` reads the plan in force first and prints what it retires and what it writes.
- When the plan in force is equal to the new document, nothing is written.
- An approved plan in force is replaced by a proposed one only with `--replace-approved`.
- Paper/forward promotion plans (`PAPER_ONLY_PLAN_IDS` / `GOLIVE_PAPER_ONLY_PLAN_IDS`, including `calendar-spread-c-paper`, `spx-0dte-regime-switch-mrr075-paper`, `spx-0dte-regime-switch-mrr090-paper`, and `spx-0dte-edge2-standalone-1545-paper`) stay `proposed` and are refused from retiring an approved plan in force even when `--replace-approved` is supplied; seed them only into an isolated paper database or dry-run print them.
- Every real write makes a new version. Proposed drafts of the retired version cannot be approved until the next collect. Drafts already approved under the retired version stay approved.
- Run one seed at a time: the read and the write are two database steps.

## Pre-check

`preCheck.webFinalGate` is the web final order gate run dry on the sized order. It is empty when the quantity is 0.

- The account value is the NLV used for sizing.
- The JEV verdict is refreshed automatically for active Go-Live draft symbols on operator queue loads (with single-flight coalescing; never for API keys or read-only agent viewers), on single-symbol approve and order-gate calls, and on a 45-minute weekday schedule (`infra/jev-verdict/`, `bun run vertex:jev:tick`, operator write API key on `jevVerdict.refresh`). Only public daily price features leave the server; without a fresh verdict the gate still denies.
- Net drift + GEX validation (`netDriftRead`) stays strictly fail-closed on collected index tickers (`SPY`, `SPX`, `QQQ`, `NDX`). Non-index symbols (`USO`, `TLT`, `GLD`, `XLF`, single stocks) have no dealer GEX/net-drift feed and return explicit `netDriftRead: "not-applicable"` without denying.
- Monthly-sleeve drafts in `services/research/golive/generator.py` re-evaluate entry rules, filters, and selection rank on `last_day` and roll eligible open positions into the current valid entry window (`signal_today`, fresh expiry `>= dteMin`, fresh strikes via `al.hold_options`). Spreads whose rules fail on `last_day` do not roll: they are omitted when at or past the 3-trading-day loser-close cutoff, and otherwise stay `model_holds_account_does_not` (`LATE_ENTRY_NOT_TESTED`).
- Two-expiry long calendar spreads (`callCalendar`, `putCalendar`, migration `0117_golive_calendar_spread`, `farExpiry > expiry`, equal strikes, max loss = debit) are supported for paper/forward promotion (`lib/long-calendar-spread-c`, `calendar-spread-c-paper`): `final-order-gate.ts` classifies them as `"debit-calendar"` (rejecting undefined-risk short calendars where `buy.expiry <= sell.expiry`), `paperOrders.comboPreview`/`comboSubmit` accepts them in isolated paper mode, and both live send paths remain fail-closed (`CALENDAR_NOT_ON_SEND_PATH` in `golive-send-gate.ts` and opening `"debit-calendar"` refusal in `vertex-orders.ts`).
- SPX 0DTE paper-test variants (`ironButterfly`, migration `0124_golive_iron_butterfly`, `long_strike < short_strike` symmetric wings, fixed `widthPoints`, `dteMin = dteTarget = 0`) are restricted strictly to isolated paper/forward promotion (`spx-0dte-regime-switch-mrr075-paper`, `spx-0dte-regime-switch-mrr090-paper`, `spx-0dte-edge2-standalone-1545-paper`): `final-order-gate.ts` rejects 4-leg iron butterflies by default (only `paperOrders` opts in via `allowIronButterfly: true` and `allowZeroDte: true`), `golive-drafts-sizing.ts` and `withLiveQuotes` fail closed on 2-leg quote lookup for `ironButterfly`, and live sends remain fail-closed via `IRON_BUTTERFLY_NOT_ON_SEND_PATH`, `ZERO_DTE_NOT_ON_SEND_PATH`, `PAPER_ONLY_PLAN_NOT_ON_SEND_PATH`, NY session-day `evaluateOpeningCombo`, and UI `canSendApproved`.
- Held positions are not read in the dry pre-check: `golive-send-gate.ts` enforces live held positions and plan caps at send time.
- The kill switch and the OPTIONS_ONLY setting are not read here. The order screen checks them when an order is sent.

The dry web gate is run without the account's positions and without the kill-switch and options-only gates, so a real order review can still refuse an order that the pre-check allowed. Approve sends a vertical only through the checks in "Placing an approved order". The pre-check is not a clearance to send.

`preCheck.enginePolicy` is always `not_evaluated_not_in_web_order_path` (a historical name): the engine policy (`arm_gate.py`, v3) is not run in this dry pre-check. At send (go-live sends are on only when the order bridge reports policy v3), the order bridge runs it on the node's snapshot with the ARM state before anything reaches IBKR (see "Placing an approved order").

## Node badge and the arm state

The queue shows the Nautilus node badge (`running-disarmed`, `running-armed`, `down`, `unknown`) through the read-only `nautilusArm.status` procedure. Any failure gives `unknown`. That procedure refuses agent API keys, so a key caller always sees `unknown`.

A go-live send needs the badge to be exactly `running-armed`, and the order bridge reads the Nautilus arm record itself on every opening combo. Single option orders on the order screen are checked against the kill switch only, so a disarmed node does not stop them.

## Exit rule

Every draft carries the owner's standing exit rule (`owner_standing_rule_v1`): winners may run to expiry, losers close 3 trading days before expiry, and open winners close at 15:45 New York time on the expiry day.

The backtest closes 3 calendar days before expiry. The two rules give the same day for a Friday expiry in a week without a holiday. They differ when a weekend or a holiday falls inside the three days; then the owner rule closes earlier. The backtest results do not include this difference.

## Market notes

This branch has no market-notes store. The queue answers `marketNotes: "feature_not_deployed"` and every draft has an empty `notes` list. The service has a small optional reader for notes, so they can be attached later.

## Deploy

Migration `0071_vertex_order_send_claims` is not applied by the web deploy: the steps in [infra/quant-vps/web/README.md](../../infra/quant-vps/web/README.md#deploy-a-new-web-build) copy `dist` and restart `vertex-web` only. Apply it by hand before the web build that sends go-live drafts is deployed, as [flow-pipeline.md](flow-pipeline.md#deploy) states: do not run `db:migrate` against the QuantVPS database (its Drizzle ledger is incomplete); apply `packages/db/migrations/0071_vertex_order_send_claims.sql` alone with `psql -v ON_ERROR_STOP=1 --single-transaction` in the `vertex-postgres` container, then check that the table `vertex_order_send_claims` exists and that `vertex_research` has SELECT and INSERT on it. Without the table every go-live send is refused before the gateway (`Order intent store unavailable; nothing was sent`); other orders are not affected.

The migration only creates the table and the grant and changes no existing table, so the running build is unaffected when it is applied first. QuantVPS runs one `vertex-web` process, and `restart-when-idle.sh` replaces it whole, so an old build that writes go-live intents without a claim never runs beside the new one.

Rollback: roll the web build back first, then `packages/db/rollback/0071_vertex_order_send_claims.down.sql` (`psql -v ON_ERROR_STOP=1`, without `--single-transaction`). It refuses while a claim has no result or reconciliation row at or after it (a send in flight, or one whose process stopped before its outcome). Within 7 days of the intent (the reconciliation lookback, `INTENT_LOOKBACK_MS`) such a claim clears without any manual write: the next order preview after the 10-minute settle window reconciles the intent (`open`, `position-changed` or `not-found`) and writes the reconciliation row. After 7 days nothing reconciles it; write a `vertex.order.reconciled` row for its `orderRef` by hand. The intent and outcome rows stay in `audit_records`. On QuantVPS the migration was applied by hand, so there is no Drizzle ledger row to remove; to re-apply, run the migration file with `psql` again.
