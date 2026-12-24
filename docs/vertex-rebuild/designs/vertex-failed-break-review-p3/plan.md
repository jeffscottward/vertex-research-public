# Plan: three review fixes for the NQ failed-break markers

![Before and after: a partly recorded minute makes later markers provisional, a stopped tape is partial the next day, and a hole at a contract roll names the contract and the day](before-after.svg)

Card `vertex-failed-break-review-p3`. Follow-up of the [failed-break design](../nq-failed-break/design.md) (PR #687), which defines the states `ok`, `partial` and `not_a_full_session`. Research only. No failed-break rule, level, threshold or study verdict changes, and no order, arming, sizing or risk path is touched. There is no new database read, access right or dependency. Deploy is not part of this card.

## Problem

The page `/flow` marks failed breaks: moves through a known price level that closed back inside. The server finds these signals in one-minute rows (`flow_minutes`); a marker is a signal drawn on the page. A collector writes the rows once per minute from the tape, the live trade stream that the service `vertex-history` keeps in memory. All three findings are confirmed at `0ce2028e`.

1. **Partly recorded minutes look final.** A signal is `provisional` when a minute between 09:30 and the signal has no row. A row that holds only a part of its minute does not count. Its high, low or close can be wrong. Mostly it stays wrong, because prints that were missed while the feed was down never come back. The collector can also replace it: it normally reads each minute twice, and it catches up ranges that it skipped. Then a marker can change or vanish without a warning.
2. **A stopped tape reports `ok` the next day.** The session comes from the newest stored minute. If the collector stops on Tuesday at 16:59, the page shows a complete Tuesday and the state `ok` on Wednesday at 14:00.
3. **The study crashes without a readable message.** The offline Python study (`failed_break_run.py`) tested the same rules on historical bars; the page does not use it. At a contract roll it reads the last regular bar (09:30 to 16:00) of the old contract. If that contract has none on that day, Python raises `KeyError` or `IndexError`.

## Change

1. **A minute under 55 covered seconds counts as a gap**, like a missing row. `covered_seconds` (0 to 60) says how much of the minute the collector saw. The limit is `FLOW_FUTURES_RULES.minCoveredSeconds`, the existing [definition of a covered minute](../flow-streaming-tape/plan.md) (a start value, not a measured limit). No second number is added.
   - Why not 60: the service ends a covered interval at each out-of-order print and starts the next one after a later print. By its rules, a print that is one second late costs a complete minute 2 to 4 seconds. The row holds that print, but its coverage never comes back. With a limit of 60, one such print after 09:30 would make every later marker of the day provisional.
   - Why not lower: each second less lets a longer real outage pass as complete.
   - How often: not measured. The one stored sample (Friday 2026-11-20, [brief](../vertex-viz-tape-speed/concepts_brief.md)) has 3 uncovered seconds with prints for NQ in about 130 covered minutes; it does not count uncovered seconds without prints. `flow_minutes` holds the data for a count of minutes under 55 per session, but this job has no access to the production database.
   - The page says "Provisional rows follow a missing or partly recorded minute. They can be wrong, and they can change if that minute is filled later."
2. **New field `laterSession`** (a date or null) in `flow-failed-breaks.v1`: the newest NYSE session that has started by the server clock, or null when that session is not later than the shown one.
   - When it is set, `ok` becomes `partial`, and the page adds "No regular minutes are stored for the later session 2026-12-16." The page adds the sentence to `partial` and `not_a_full_session` too; those states do not change. With no stored minute at all the state stays `empty` and the field is null.
   - A session counts as started from 09:41 New York. The state already tolerates 10 missing minutes inside a session (`MAX_MISSING_MINUTES`). Without this, the page would show `partial` each morning until the first minute is stored.
   - Weekends, NYSE holidays and the time before 09:41 start no session, so the last finished session keeps its state.
3. **A readable error in the study.** `build_nq_days` raises `MissingBarsError` (a `ValueError`) with the old contract and the day without bars. The command line prints it like its other missing-data message and stops.

## Limits that stay

- A row with 55 or more covered seconds can still change without a warning, for example when a late print arrives. An outage of up to 5 seconds in a minute is not flagged.
- Two or more out-of-order prints in one minute can push a complete row under 55 and make later markers provisional.
- Partly recorded minutes still count as stored in `minutes.recorded` (the count in the answer) and in the checks for the previous-day and overnight levels. The levels are out of scope.
- A tape that stops at about 15:50 or later does not change the state until 09:41 of the next NYSE session. This includes holidays with futures trading.
- An old contract with only a part of its regular bars at a roll is not detected. The price shift for the bias gates can then be wrong.

## Alternatives considered

| Option | Why not chosen |
| --- | --- |
| State the limit on the page only (finding 1) | The coverage is stored, so the server can mark the affected signals instead of every reader checking them. |
| Return `partial` without a field (finding 2) | The page could not say why: the shown session is complete. |
| Check the age of the newest minute (finding 2) | It warns sooner, but a finished session would be `partial` every weekend and in each daily break. |
| Switch to the new session without data (finding 2) | The signals of the finished session would disappear. The design keeps them until a minute from 09:30 of a later session is stored. |
| Skip the price shift at the roll (finding 3) | The bias gates would mix closes of two price scales without notice. |

## Acceptance

- `packages/api/src/server/flow/flow-failed-breaks.test.ts`: a minute with 54 covered seconds makes later signals provisional, and one with 55 does not.
- Same file: a complete Tuesday is `partial` on Wednesday at 09:41 and 14:00, and `ok` at 09:40. The last session before a holiday and a weekend stays `ok` through both and before 09:30 of the next session.
- `apps/web/src/features/flow/failed-break-view-model.test.ts`: both page sentences, in every state that can show them.
- `services/research/tests/test_failed_break.py`: a missing day and a day without regular bars at a roll both name the contract and the day; the command line stops with that message.
- Each new test fails on the old code. The existing tests of both languages pass, and the required checks pass on the reviewed PR head.

## Risks

| Risk | Handling |
| --- | --- |
| One partly recorded minute makes the rest of the day provisional | Intended: the session high and low depend on every earlier minute. The markers stay visible (drawn hollow). |
| Old page code reads the new field, or new page code reads an old answer | The browser client does not validate answers. Old code ignores the field; new code shows the sentence only when the field holds a date. |

Rollback: revert the commits. There is no migration and no stored state.

## Detailed Implementation Plan

All files are modified; none is created or deleted. Write each test first and record its failure.

**Commit A, page and server** (one commit, because the required field breaks the type check in between):

1. `packages/api/src/contracts/flow-failed-breaks.ts`: add `laterSession: z.iso.date().nullable()`. The comment of `provisional` also names a partly recorded minute; the comment of `minutes` says that a tape that stopped before a later session shows in `laterSession`. Run `bun run openapi:generate` (`packages/api/openapi.json`).
2. `packages/api/src/server/flow/flow-failed-breaks.ts`:
   - `firstGap` treats a row under the limit as missing. The bars for the rules do not change.
   - `laterSession` is `flowSessionDate(now - 11 minutes)` when it is later than the shown session. Set it with or without a full session; `complete` also requires null. The schema gets no cross-field rule.
3. `apps/web/src/features/flow/failed-break-view-model.ts`: append the later-session sentence to every result of `failedBreakStatusLine`, and change the provisional sentence. `apps/web/src/lab/fixtures/flow.ts`: `laterSession: null`.
4. `docs/vertex-rebuild/designs/nq-failed-break/design.md` (field, state table, the sentence about partly covered minutes, the study stop at a roll), `docs/vertex-rebuild/flow-pipeline.md` and `CHANGELOG.md`.

**Commit B, study:** in `services/research/strategies/failed_break_run.py`, read the regular bars of the old contract on the previous day before the shift, raise `MissingBarsError` when there are none, and pass its text to `ap.error` in `main`.

**Verify:** the affected Vitest and pytest files, `bun run verify:prepush`, dark screenshots of the lab entry `flow` (symbol NQ, 1440 and 375 px; one with a temporary `laterSession`), and a fresh-context review of the diff.
