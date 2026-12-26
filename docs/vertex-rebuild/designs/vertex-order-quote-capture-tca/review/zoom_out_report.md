# Zoom Out review: vertex-order-quote-capture-tca/plan.md

Mode: REVIEW, full file. Plan = `docs/vertex-rebuild/designs/vertex-order-quote-capture-tca/plan.md`.
Context sufficiency: passes. The objective and the reason are clear from "Problem" and "Goal".
Result: 0 Blockers, 4 Majors, 5 Nits. All code citations were read in the repository.

## Major

### M1. The quote write needs no new table, middleware, holder, background task or timeout

- **Scope:** plan lines 108-116 ("Capture", `vertex_order_quotes`), Rule 1 (line 29).
- **Evidence:**
  - Both submit paths already write and await an intent row just before the gateway call: `packages/api/src/server/vertex-orders.ts` `submit` (`store?.recordIntent`, then `gateway.place`) and `comboSubmit` (`writeIntent`, then `gateway.placeCombo`).
  - That row goes to `audit_records`, whose `metadata` is `jsonb` typed as `Record<string, JsonValue>` (`packages/db/src/schema/auth-core.ts:81,588`), keyed by `orderRef` and indexed on `(entity_type, entity_id)`.
  - `packages/db/src/server/order-intents.ts` says this choice was made to avoid a migration ("Rows go to the generic audit_records table (no migration)"). A go-live resend already writes a new intent row, so "newest row of a ref" already works.
  - No code in the repository deletes `audit_records`.
- **Problem:** the plan adds a second record of the same event, at the same moment, with the same key. It then needs a middleware outside `onePlacementAtATime`, a holder, a scheduled task, a detached fallback and a 5-second timeout to keep that second write away from the order. The plan does not say why the existing row is not enough; its table only says "Unchanged".
- **Suggested edit:** replace `storeQuoteAfterOrder` and `vertex_order_quotes` with: "`captureOrderQuote` returns the legs and quotes from memory, or nothing if it throws. They are added as an optional `quote` field to the metadata of the `vertex.order.intent` row that submit already writes before the send. There is no extra database call." Reword Rule 1: "The capture adds no network call and no database call to the order." Drop the "repository throws / never answers / same lease release" tests for the capture.
- **Trade-offs to state:** the intent insert must succeed for an order to be sent, so the field may hold only plain finite numbers and short strings, and capture errors must be caught before the insert. The metadata type of `insert` in `order-intents.ts` must accept an array. The audit row already holds a user id, so Rule 6 becomes "the report never selects it".
- **If the separate table stays:** add one sentence that says why the intent row was rejected.

### M2. Fill storage is attached to the margin alert, which has the opposite reliability need

- **Scope:** plan lines 93 and 124-126 ("Fill and mark recording"), "Rollout and revert" (line 156).
- **Evidence:**
  - `infra/quant-vps/margin-alert/vertex-margin-alert.timer:2` says "No Persistent: a missed check has no value later". For fills this is false: the plan says IBKR gives only the fills of the current day, so a day with no successful check after a fill loses that fill for good.
  - `docs/vertex-rebuild/margin-alert.md` ("Deploy") gives the rollback `systemctl disable --now vertex-margin-alert.timer`. That would also stop fill capture, with no sign of it.
  - `packages/api/src/server/margin-alert.ts` describes itself as "No order, arming or risk path".
- **Problem:** two unrelated jobs share one lifecycle. Pausing or changing a safety alert silently ends the cost data. The report cannot show the gap: "sent, no fill stored" looks the same as an order that never filled.
- **Suggested edit:** add a small write-key procedure `orderCosts.collect` that reads `fetchPortfolioMonitor` and stores fills and marks, called by its own timer. This is the usual pattern here (`flow.collect`, `breadth90.collect`, `sectorBreadth.collect` in `packages/api/src/server/handler.ts`). It costs one entry in `AGENT_API_KEY_PROCEDURE_PATHS`, one timer unit, and an install step in "Rollout".
- **Minimum if the reuse stays:** (a) state the dependency in `docs/vertex-rebuild/margin-alert.md`, including its rollback line; (b) add "confirm that `vertex-margin-alert.timer` is active" to "Rollout"; (c) return the time of the last successful fill read in the report output and show it in the coverage line.

### M3. Several stored fields and states have no reader

- **Scope:** plan lines 104 and 116, Rules 3 and 4 (lines 31-32), "Tests" row "Quotes".
- **Evidence and problem:**
  - `bidSize`, `askSize`: the plan says "no reader reports sizes today". No formula uses them.
  - `mode` and simulated rows: Rule 4 says simulated orders "never have fills and are not counted". They are stored only to be filtered out.
  - `limit_price`, order `quantity` and per-leg `source`: no formula, coverage count or output field uses them. `u` is *filled* units.
  - `crossed`: neither current reader can produce it. `options-chain-ibkr.ts` drops quotes with `ask < bid`, and `usable` in `golive-live-quotes.ts` drops crossed quotes and quotes with bid 0.
- **Suggested edit:** store `order_ref`, `submitted_at`, `symbol` and legs with `expiry`, `right`, `strike`, `side`, `ratio`, `bid`, `ask`, `quoteAt`. Capture only when `gateway.mode === "live"`. Reduce the reasons to `missing`, `stale`, `no-market` (bid 0, no ask, or ask below bid) and `uneven-legs`. If the hooks are meant to run before the readers filter, say so in "Writers"; the text now says only "Each reader reports what it saw".

### M4. The recorder describes parsing and correction logic that already exists

- **Scope:** plan lines 128-130, line 31.
- **Evidence:**
  - Contract names: `parsePositionOptionContract` in `packages/api/src/position-option-contract.ts` parses the OCC form and the structured position fields into one `{symbol, expiry, strike, right}`. Its header calls it "One parser" for these uses.
  - Corrected fills: `latestExecutions` in `apps/web/src/components/portal/trade-journal-model.ts:52` implements exactly "same execId, higher number after the last dot", with tests.
  - IBKR times: `ibkrTimeKey` in `apps/web/src/components/portal/portfolio-monitor-model.ts:849` reads the execution time format. It returns a sortable text key, not an instant, so `executed_at` needs an extension of it.
  - 120-second limit: `GOLIVE_QUOTE_MAX_AGE_MS` in `packages/api/src/server/golive-drafts-sizing.ts:33`.
  - Regular session: `lastUsSession(now).running` in `packages/api/src/server/options-chain-ibkr.ts:135` covers holidays and early closes.
- **Problem:** the plan names none of these, so an implementer will write second versions. A second correction rule could make the journal and the new panel on the same page disagree about the same fills. `packages/api` cannot import from `apps/web`, so the reuse needs a planned move.
- **Suggested edit:** add a "Reuse" list with these five items. State that `latestExecutions` and the IBKR time pattern move to `packages/api/src` in their own structure-only commit, and that the web files import them from there.

## Nits

### N1. The marks table can be columns on the fill

- **Scope:** plan line 120 (`vertex_order_fill_marks`).
- **Problem:** there are exactly two fixed horizons and at most one mark for each. A child table with a horizon key is built for more horizons, which the plan does not want ("this is why there is no 5-minute markout").
- **Suggested edit:** put `mark_30m`, `marked_30m_at`, `mark_1d`, `marked_1d_at` (nullable) on `vertex_order_fills`. "First mark wins" becomes an update where the column is null. With M1, the feature then needs one new table instead of three.

### N2. The quote book has two age rules

- **Scope:** plan lines 102-103.
- **Problem:** the 15-minute limit exists only to choose between the labels `stale` and `missing`. The stored `quoteAt` already shows the age, and the 5,000-contract limit already bounds memory.
- **Suggested edit:** delete the 15-minute rule. `lastOrderQuote` returns the newest quote it has; Rule 3 alone decides. Also add one sentence on why the existing caches are not enough (`options-chain.ts` keeps a read for 60 s, `golive-live-quotes.ts` for 100 s, each with its own key and shape).

### N3. The no-scheduler and timeout behavior differs from the repository pattern

- **Scope:** plan line 111. This falls away if M1 is accepted.
- **Evidence:** `packages/api/src/server/context.ts` documents `scheduleDatabaseTask` as "Absent => callers run the work before responding", and `jev-verdict.ts`, `assistant.ts` and `backtest-runs.ts` handle the absent case themselves. Request queries already have a 10-second limit (`REQUEST_QUERY_TIMEOUT_MILLISECONDS`, `packages/db/src/server/request-database-shared.ts:37`).
- **Suggested edit:** remove the separate 5-second limit and rely on the query timeout. Give the reason if the detached fallback stays.

### N4. Some text is at the wrong altitude

- **Scope:** Rule 1 (line 29); plan lines 122 and 134.
- **Problem:** the feature spec names internals ("outcome row", "audit record", "placement lease"). Part 2 lists private helper and repository method names (`quoteIssue`, `measureOrder`, `fillsAwaitingMark`) that are not contracts.
- **Suggested edit:** in Rule 1 keep only the observable promise: "The capture never delays, blocks or changes an order." Move the ordering detail to "Capture". In "Report" and "Repository" name the module and its responsibility, not each function.

### N5. The dependency on the sibling card is not planned

- **Scope:** plan lines 106 and 160.
- **Problem:** the ticket quote read is a writer only "after both cards are merged", but no one owns adding that hook. Until then only orders whose contract was in a chain or go-live read in the last 120 seconds are measured, so the first report can be mostly `missing`.
- **Suggested edit:** in "Rollout and revert" state which card adds the `rememberOrderQuotes` call for the ticket read (the one that merges second), and say that low coverage is expected before it.
