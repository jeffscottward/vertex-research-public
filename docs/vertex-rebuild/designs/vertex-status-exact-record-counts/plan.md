# Plan: exact record counts and fewer statements for the System Status page

![Before vs after: 82 to 26 statements, 56 to 41 ms, 100+ to an exact total](../../system-status-exact-counts-before-after.svg)

Card `vertex-status-exact-record-counts`. Follow-up of the [System Status page plan](../vertex-gauntlet-status-page/plan.md) (PR #517), its alternatives 5 and 6 and its load and correctness risks. Read-only: no order, arming, risk or execution path is touched.

## Problem

- Seven record types were read as lists with a row limit (100 rows, 500 for strategies). A type with more rows showed a lower bound (`100+`) and a `capped` flag.
- One request ran 82 SQL statements (measured, below). 24 read the recent flow samples one pair at a time, 20 counted the rows of every OpenBB table to read one date, and 10 read flow samples that the overdue rule of this page never reads.

## Change

1. Repository ports, one statement each, in `packages/db`:
   - `countByStatus(since)` on the strategy library, backtest runs (comparison runs left out, as in the list) and deployment requests; `countCampaignsByStatus(since)` on autopilot. Each returns, for every status, the count, the newest time and the count whose time is at or after `since`. The shared helper is `countRecordsByStatus` in `record-counts.ts`.
   - `totals()` on optimization runs: run count, stored trial count, newest creation time.
   - `countActive(operatorEmails)` on price alerts and signal alerts: the rules that `listActive` reads, without a row limit. The operator owner condition moved to `operator-owner.ts` (own commit, no behavior change).
   - `tableNewestDates(tables)` on OpenBB: the newest date of named tables, without a row count.
   - `flow.recentSamples` runs as one lateral statement over the primary key of every (symbol, source) pair, in the same order and with the same bound.
2. Probes in `packages/api/src/server/system-status.ts` call these methods with `since` = request time minus 24 hours. The go-live drafts of one session day are still read without a limit and counted on the server.
3. The OpenBB schedule probe passes `includeFlowSamples: false`: the samples only add rows to the source list of `openbb.status`, never to the monitored keys or the overdue list. `loadOpenbbSourceEvaluation` reads `tableNewestDates([short volume table])` when the caller gives no table list, so the scheduled `openbb.checkSourceOverdue` also stops counting the rows of 20 tables. `openbb.status` keeps its full table stats.
4. Contract: `capped` and `entityTotals.cappedTypes` are removed (strict objects refuse them). The page prints every total exactly and drops the row limit line and the plus signs. `packages/api/openapi.json` is regenerated.

## Measurement

The end-to-end server, a seeded database, Postgres with `log_statement=all`; one signed-in operator sends `POST /api/orpc/systemStatus/overview` six times, and the first (cold) run is left out. The statement count is the number of logged statements between the start and the end of one request, the 2 statements of the session check included.

| Run | Statements per request | Median response time | Response times (ms, warm) |
| --- | --- | --- | --- |
| Before (base `a82cd247`) | 82 (one run 81) | 56 ms | 52, 53, 56, 60, 64 |
| After (this change) | 26 | 41 ms | 40, 40, 41, 41, 45 |

Statements after, by source: session check 2, one `SELECT 1` of the request scope, flow samples 1, flow market premium 1, OpenBB runs 3, Form 4 index days 1, short volume date 1, alert state 2, price freshness series 2, agent summary 4, the seven count reads 7, go-live drafts 1. A seeded database is small; the gain on production is mostly the 56 statements that no longer wait on the one request connection.

## Acceptance

- Every record total is exact; `capped` and `cappedTypes` are gone: "reports every total exactly, without a row limit note" (`packages/api/src/system-status.test.ts`); "reports totals above the old row limits exactly, with failures of the window" (`packages/api/src/system-status-server.test.ts`); the contract test "refuses the removed and the malformed fields".
- The new SQL is right on real Postgres (window, comparison runs, operator owners, lateral order and bound, table filter): `tests/integration/database/record-status-counts.test.ts`.
- The query shape (one statement, no limit, `group by status`): `packages/db/src/server/record-counts.test.ts`.
- The OpenBB probe reads one table date and no second flow sample read: "reads the newest short volume date only, and no flow sample a second time".
- The page prints exact numbers: "prints Not read for a count that no query returned and every other count exactly" and "writes the summary cards with exact sums and the record types that the sums cover".
- `tests/e2e/system-status.spec.ts` passes on the rebuilt server; the measurement above.

## Risks

| Risk | Mitigation |
| --- | --- |
| A count reads every row of its table, where a list read stopped at 100 rows. | Control-record tables are small; the measured request is faster. The 12 s probe deadline still bounds the wait. |
| `recentSamples` serves `connectivity.health` and `connectivity.checkAlerts` too. | Same rows and order as before (integration test); one statement instead of 24 helps both. |
| `checkSourceOverdue` now reads one table date. | It read only that date of the stats before; the overdue result is the same (unit test checks the table list). |

Rollback: revert the commits; there is no migration and no stored state.
