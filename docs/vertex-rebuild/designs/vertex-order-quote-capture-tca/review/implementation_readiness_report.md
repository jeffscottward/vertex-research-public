# Implementation readiness and codebase details report

Target: `docs/vertex-rebuild/designs/vertex-order-quote-capture-tca/plan.md`, Part 2 (lines 85-161). Part 1 was read as context only.
Standard: `implementation-readiness-standard.md` (zero-decision rule, phases, file boundary, steps, tests).
Method: static reading of the plan and the code at `4306b945`. No test was run.
Persona tags: [IR] implementation readiness, [CD] codebase details.

Verdict: the plan does not pass the standard yet. 1 Blocker, 14 Major, 5 Nit. The order path design (memory copy before the send, write in an outer middleware) fits the code. Findings 1 to 4 are the ways in which the capture can still change what the owner sees after an order, or store a wrong measurement of it.

## A. Order path

### 1. Blocker [IR, CD]: a scheduler that throws turns a sent order into an error

- Scope: plan lines 108-112 ("It is wrapped in try/catch" covers only `captureOrderQuote`; `storeQuoteAfterOrder` "hands the write to `context.scheduleDatabaseTask` and returns the result at once").
- Code: `packages/db/src/server/request-scope.ts`, `openRequestScope` > `schedule`: it throws `TypeError("Request background task lifecycle is closing")` in the phase "closing", and it calls `scheduleExternal(tracked)` without a catch, so a throwing `waitUntil` also throws here. The same file documents "No execution context (waitUntil throws)".
- Problem: the call is synchronous and runs after IBKR has the order. A throw replaces the order result with a 500, and in a `finally` it also replaces the typed order error. The owner can then think that nothing was sent. The production shim (`infra/quant-vps/web/run-server.mjs`, `waitUntil`) does not throw today, and `submit` does not release the database scope today, so this is a gap in the guarantee and not a live fault. It breaks Rule 1 ("A capture that throws, fails or hangs changes nothing in the order result"), and the plan's tests do not cover it.
- Edit, replace the `storeQuoteAfterOrder` bullet with: "Everything after `next()` settles (reading the holder, building the promise, calling `scheduleDatabaseTask`) is in one try/catch that never rethrows. The middleware returns the exact value of `next()` or rethrows the exact error of `next()`. The task passed to the scheduler never rejects." Add the test "`scheduleDatabaseTask` throws synchronously: same result, same error, same outcome row".

### 2. Major [IR, CD]: a refused go-live send can lend its old quote to a later fill

- Scope: plan line 116 ("The newest row of a ref is the one that is measured").
- Code: `vertex-orders.ts`, `comboSubmit`: `engine_refused` calls `release()`, and the same `goLiveOrderRef` is sent again later.
- Problem: send 1 is refused and its quote row is stored. Send 2 is filled, but its quote write fails or is abandoned after 5 seconds. The newest row is now send 1. Its quote was fresh at its own `submitted_at`, so the 120-second rule passes and the fill is measured against the wrong quote. The report shows a wrong cost without a warning.
- Edit: "The middleware writes no row when the bridge state maps to `refused` or `not-taken` (`bridgeOutcome`). It writes for `placed`, for `unknown` and for a thrown gateway call." Add the test "refused send, then a filled resend whose quote write fails: counted as `missing`".

### 3. Major [IR]: orders that never reached IBKR are counted as "sent, no fill stored"

- Scope: plan lines 110-116 and 136 ("orders sent with no stored fill"); test row "refused order" (line 148) has no expected result.
- Code: `vertex-orders.ts`, `bridgeOutcome`: `engine_refused` and any other state such as `aborted` are not placed orders. The table has no outcome column, so the report cannot separate them.
- Problem: the coverage count is wrong, and the implementer must decide what "refused order" asserts.
- Edit: the rule in finding 2 also fixes this. State the source of the count: "live rows of `vertex_order_quotes` in the period whose `order_ref` has no row in `vertex_order_fills`". State the test result: "refused by review: no capture and no row; refused by the bridge: no row".

### 4. Major [CD]: the write without a scheduler contradicts the context contract, and MCP is a wrong example

- Scope: plan line 111 ("Without a scheduler (tests, MCP) the write runs detached with its errors caught").
- Code: `context.ts`, comment on `scheduleDatabaseTask`: "Absent => callers run the work before responding"; `jev-verdict.ts` and `assistant.ts` await in that case. MCP tool calls go through `apps/web/src/app/api/mcp/route.ts` > `dispatchInternalOrpcRequest` > `handleOrpcRuntimeRequest`, which sets `scheduleDatabaseTask: scope.schedule`. `vertexOrders` is also closed to agent keys.
- Problem: MCP is not a caller without a scheduler and cannot place an order. A detached write is correct for the order (it must not wait), but it is a new exception to a documented rule, and it can use a connection that is already closed.
- Edit: "Without a scheduler (tests only; every web request has one) the write runs detached, unlike other callers of `scheduleDatabaseTask`, because an order response must not wait. The comment in `context.ts` names this exception."

### 5. Nit [CD]: the 5-second limit stops the wait, not the query

- Scope: plan line 111 ("The write is abandoned after 5 seconds").
- Code: `REQUEST_QUERY_TIMEOUT_MILLISECONDS` is 10,000 (`request-database-shared.ts`). With the pool (`VERTEX_WEB_DB_POOL=1`, 12 connections by default) the query keeps its connection until it ends. In the per-request client mode, the request keeps one of 8 slots until the drain and the close end.
- Problem: the current order is not affected. During a database stall, abandoned writes still hold connections that the next request needs, and an abandoned insert can still commit.
- Edit: "After 5 seconds the task stops waiting. The insert can still finish or fail at the 10-second query timeout; both results are accepted. At most one insert per order is open."

## B. Quote book

### 6. Major [IR, CD]: the key has no canonical format, and the two sources use different ones

- Scope: plan line 100 (key `symbol|expiry|right|strike`).
- Code: `options-chain-ibkr.ts` returns expiry `YYYY-MM-DD` and right `call` / `put`. `golive-live-quotes.ts` and the order contract (`contracts/vertex-orders.ts`) use `YYYYMMDD` and `C` / `P`.
- Problem: a direct implementation never finds a chain quote for an order. Every such order is counted as `missing`, and no error shows it.
- Edit: "Key: upper-case symbol, expiry `YYYYMMDD`, right `C` or `P`, `String(strike)`. The chain writer converts its expiry and right before the call." Add a test that goes from a chain read to the capture of an order on the same contract.

### 7. Major [IR, CD]: the writers cannot see one-sided or crossed quotes at the adapter output

- Scope: plan lines 102-106 (entries allow null `bid` and `ask`; "Only quotes that IBKR marked live are remembered").
- Code: the chain adapter's `flatMap` drops rows with a null side, `ask <= 0` or `ask < bid`. In `golive-live-quotes.ts`, `usable()` also drops `bid <= 0`, and one bad leg drops the whole spread.
- Problem: if the hook is on the adapter output, `crossed` never occurs, `one-sided` occurs only for a chain bid of 0, and a good leg of a half-usable spread is lost. The plan does not give the hook position.
- Edit: "Chain: call `rememberOrderQuotes` in `read`, on `document.quotes` after the schema parse, for rows with `dataType === "live"` and `error === null`, only when `cache.stale` is false; `quoteAt = fetchedAt`. Bridge: call it in `read`, on `parsed.data.legs` with `dataType === "live"`, before `spreadQuote`; take the symbol from the requested leg and check that expiry, right and strike match; `quoteAt = asOf`."

### 8. Nit [IR]: the eviction rule is not exact

- Scope: plan line 102 ("the oldest entry goes first").
- Problem: "oldest" can mean `quoteAt` or insertion order. A search by `quoteAt` on each insert scans up to 5,000 entries for each quote of a chain (up to 120), on the same event loop that serves orders.
- Edit: "On each write, delete and set the key again; when the map is above 5,000, delete the first key." (`options-chain.ts` `readChain` uses the same pattern.)

## C. Fills and marks

### 9. Major [CD]: the age of a position mark is not limited or visible

- Scope: plan line 130 ("the position mark of the same contract is stored"). It implements the Part 1 statement that the mark is at most 10 minutes old.
- Code: `portfolio-monitor.ts`, `derivePortfolioPositions`: the 600-second limit applies only to `pnlValue`. Otherwise `last` falls back to `acctMarketValue` or `acctMarketPrice`, which have no age check. The output does not say which one was used.
- Problem: an older account-update price can be stored as the 30-minute mark, and "the first mark wins" makes it permanent.
- Edit: choose one and write it down. Either (a) "`PortfolioMonitorPosition` gets the optional field `markAsOf` (from `pnlT`, null for the fallback); the recorder stores a mark only when `markAsOf` is at most 10 minutes old", with the contract file in the file list; or (b) keep the fallback and correct the statement to "the age of the mark is not known when IBKR sends no fresh P&L value". Also name the source field (`last`, already per share), skip null, and define `marked_at`.

### 10. Major [CD]: fills of a paper account would be stored as real fills

- Scope: plan lines 126-130.
- Code: the snapshot has `account.mode` (`live`, `paper` or null, `toPortfolioAccount`). `withholdOnModeMismatch` clears the data only on a mismatch, not for a correctly configured paper account.
- Problem: AGENTS.md requires that paper and live identities stay isolated. The new tables have no account mode, so paper fills would mix into the live report.
- Edit: "The recorder does nothing unless `snapshot.account.mode === "live"`." Add the tests "paper" and "mode null: nothing stored".

### 11. Major [IR]: the way from the margin check to the recorder is not designed

- Scope: plan line 126 ("After `marginAlert.check` has its result ... `recordOrderFills(context, snapshot)` runs as a scheduled database task").
- Code: `margin-alert.ts`: the snapshot is local to `handleMarginAlertCheck`, which returns only `MarginAlertCheckOutput`. `readSnapshot` can return `{ failure }`. The check can throw `STORAGE_ERROR` after a good snapshot.
- Problem: the implementer must decide how the snapshot leaves the function, what happens when the check throws, and what happens without a scheduler or when the scheduler throws.
- Edit: "The `check` handler wraps `deps.readSnapshot` to keep the last good snapshot in a local variable. After `handleMarginAlertCheck` returns, and only when `dryRun` is false and a snapshot exists, it schedules `recordOrderFills` in a try/catch. When the check throws, nothing is recorded in that run; the next run reads the same executions again. Without a scheduler, the recorder is awaited with its errors caught."

### 12. Major [IR, CD]: the parsing rules for a fill are missing, and existing parsers are not named

- Scope: plan lines 118 and 128 ("readable OCC contract name", "null when the IBKR time cannot be read").
- Code: `packages/api/src/position-option-contract.ts` already parses OCC names (`parsePositionOptionContract`). IBKR times look like `20261009 10:30:00 US/Eastern`, sometimes with `-` and sometimes without a zone (`portfolio-monitor-model.ts`, `IBKR_TIME`). The conversion with time zones exists only in the web app (`trade-journal-autopsy.ts`), which `packages/api` cannot import. The execution `side` is unmapped IBKR text, while the table needs one fixed set of values.
- Problem: the zone rule, the side map and the null handling of `shares` and `price` (both nullable in the contract) are left to the implementer.
- Edit: "Contract: `parsePositionOptionContract({ secType, symbol, description: localSymbol })`. Side: `BOT` or `BUY` is `BUY`, `SLD` or `SELL` is `SELL`, any other value skips the row. Skip rows with a null `shares` or `price`. Time: move the zone conversion of `trade-journal-autopsy.ts` to `ibkr-time.ts` (in `packages/api/src`) and use it in both places; a time without a zone gives null." Join fills to legs by `order_ref`, expiry, right, strike and side, not by symbol text.

## D. Database, report and view

### 13. Major [IR, CD]: the migration does not say types, checks or the app role grant

- Scope: plan lines 114-122.
- Code: recent migrations that create tables (`0119`, `0123`, `0125`, `0127`) grant rights to the role `vertex_research` when it exists.
- Problem: columns have names but no types, null rules (except `executed_at`), indexes or checks, although the tests require that "checks refuse bad rows". If the grant is forgotten and the app role does not own the tables, every insert fails, and the plan catches these errors without a record.
- Edit: add a table with type, null rule and check per column, the two indexes that `readSince` needs, and: "The migration ends with the conditional grant block of `0125`: SELECT, INSERT on the three tables." Name the migration `0130_*` and the file in `packages/db/rollback/`. An untracked `packages/db/src/schema/order-costs.ts` is already in the worktree with types and checks; copy its decisions into the plan so that both agree.

### 14. Major [IR]: failed captures leave no trace

- Scope: plan lines 110-111 and 126 (errors are caught; no log or event is named).
- Code rule: AGENTS.md, "Events, observability, and errors": "Never swallow errors".
- Problem: a missing table, a missing grant or a timeout looks the same as "the server had no quote". Nobody can find the cause from the report.
- Edit: "A failed or abandoned quote write and a failed recorder run each emit one event (`vertex.order-costs.record`, outcome `failure`, error class, `orderRef`; no prices and no account data) from inside the background task. An event failure is ignored."

### 15. Major [IR]: repository and report interfaces are names only

- Scope: plan lines 122 and 132-136.
- Problem: there are no signatures for `recordQuote`, `recordFills`, `fillsAwaitingMark`, `recordMarks` and `readSince`, no conflict rules, no output schema for `groups` and `coverage`, no contract errors, and no sort order. It is not defined which time puts an order in the `days` period, or what happens to a fill with a null `executed_at`.
- Edit: add the TypeScript signatures and the Zod output schema. Decide at least: inserts use "on conflict do nothing"; the period uses `coalesce(executed_at, recorded_at)` of the first fill and `submitted_at` for orders without a fill; `days` uses `z.coerce.number().int()` because GET values arrive as strings (`contracts/congress-trades.ts` does this); averages are null for an empty group; groups sort by total cost, highest first; errors are UNAUTHORIZED, FORBIDDEN and a storage error.

### 16. Nit [CD]: name the session helper

- Scope: plan line 130 ("the US regular session is open").
- Code: `lastUsSession(now).running` in `options-chain-ibkr.ts` already covers holidays and early closes.
- Edit: "Session open: `lastUsSession(now).running`."

### 17. Nit [IR]: the view has no file or component names

- Scope: plan lines 138-140.
- Edit: name the client, model and component files next to `apps/web/src/components/portal/trade-journal.tsx`, and give the exact text of the four states and of the sign line.

## E. Structure required by the standard

### 18. Major [IR, CD]: no file list with Create, Modify or Delete

- Scope: all of Part 2. The standard requires exact paths that can serve as a write allowlist.
- Files the plan does not name but the change needs, from the code: `packages/api/src/contract.ts`, `packages/api/src/index.ts`, `server/router.ts`, `server/margin-alert.ts`, `server/options-chain-ibkr.ts`, `server/golive-live-quotes.ts`, `server/context.ts` (comment), `packages/api/openapi.json`, `packages/api/src/agent-viewer.test.ts` (it lists the GET procedures), `packages/db/src/schema/index.ts`, `packages/db/src/server/index.ts`, `repositories.ts`, `repositories.test.ts`, the migration, its snapshot and `_journal.json`, the rollback file, the journal page, and all test files.
- Edit: add a table "File | Create or Modify | Change".

### 19. Major [IR]: no phases or checkpoints

- Scope: all of Part 2. The standard says that the plan must be split into phases that each build and pass tests.
- Edit: "1. Formulas and their tests. 2. Schema, migration, rollback, repository. 3. Quote book and its two writers. 4. Capture in `vertex-orders.ts` (own commit, full order-path review). 5. Recorder in the margin check. 6. Contract, report, OpenAPI. 7. Panel." Give the focused test command for each phase.

### 20. Nit [CD]: a combo assumption has no evidence

- Scope: plan line 128 ("IBKR also sends one `BAG` row per combo; it is ignored because the leg rows hold the same fill").
- Problem: the repository does not prove that the leg rows carry the `orderRef` of the combo. `vertex_portfolio.py` `execDetails` copies what IBKR sends. If the legs have no ref, no combo is ever measured.
- Edit: cite a recorded snapshot, or add to Known limits: "Not yet checked on a real combo fill", with a check after the first one.

## Claims checked and found correct

- `submit` and `comboSubmit` use `requireOperator`, `requireOwner`, `onePlacementAtATime`, in this order. A middleware placed just before `onePlacementAtATime` runs its code after the outcome row, the audit record and the lease release.
- A synchronous capture directly before `gateway.place` and `gateway.placeCombo` adds no await between the intent row and the send.
- The web request returns its response before it drains scheduled tasks (`withRequestScope` passes `finalize()` to `waitUntil`).
- Executions carry `execId`, `orderRef`, `secType` and `localSymbol` from `vertex_portfolio.py` to the snapshot output.
- The margin timer runs every 5 minutes from 09:00 to 16:55 New York time on weekdays.
- `audit_records` holds `vertex.order.intent` with the `orderRef` as entity id. `vertex_receipt_fills` holds only a cumulative quantity.
- Both `vertexOrders` order refs start with `vertex-`. A combo has 2 to 6 legs.
- A GET procedure with `requireOperator` is open to the read-only viewer and, when it is not added to the key lists in `handler.ts`, closed to agent keys.
