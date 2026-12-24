# Failed-break markers on the NQ liquidity view (card vertex-qliquidity-orderbook-signal)

- **Author:** Jeff Scott Ward (written by an agent)
- **Result:** the study is finished. Verdict **NO EDGE**, see the
  [results](../../../specs/strategies/failed-break-reversion-nq.md#results). The page shows it next to the markers.
- **Status:** reviewed (EGM consolidated review of 2026-12-23; fixes applied, see
  [goldfish_review_report.md](goldfish_review_report.md))
- **Date:** 2026-12-23
- **Baseline commit:** `62ae077c4` on `vertex/rebuild-darkfactory-20260921`; branch `ws/qliquidity`
- **Source:** owner request of 2026-12-23, owner Discord message (private), about the Instagram reel `DhRxvb-gzXw`

Research view only. Nothing here places, drafts, changes or cancels an order, opens a position, arms trading or changes a
risk setting.

![Before and after, mock data: the NQ liquidity heatmap gains read-only failed-break markers](before-after-mock.svg)

![Data flow: one frozen rule set feeds the live markers and the study report](data-flow.svg)

## Overview

The reel advertises "QLiquidity", a paid system that fades failed breaks of session highs and lows on Nasdaq-100 futures
(NQ). This work does two things:

1. A study tests the public description of that rule on historical NQ data, after costs. The rules, windows and pass/fail
   test are frozen in the [study spec](../../../specs/strategies/failed-break-reversion-nq.md) before the first run.
2. The `/flow` page marks each failed break of the current NQ session on the existing liquidity heatmap, and shows the
   study verdict next to the markers.

### Terms

- **Level:** previous-day high or low (`PDH`, `PDL`), overnight high or low (`ONH`, `ONL`), or the high or low of today's
  regular session so far (`SH`, `SL`).
- **Failed break:** price trades at least one tick beyond a level, then a 5-minute candle closes back inside within
  3 candles. The spec holds the exact rule.
- **Bracket:** a stop and a target placed at the entry. Here both are fractions of D, the mean daily range of the last 14
  sessions.
- **Bias gate:** a rule that allows only longs or only shorts on a day. The study tests three: `sma20`, `prevday`, `mom5`.
- **Wall filter:** keep a failed break only when a resting level of at least 3 times the usual size stood behind it.
- **Grades:** `EDGE`, `WEAK`, `NO EDGE`, `NOT PROVEN`, as defined in the spec section "Pass/fail rule".
- **Rig and QuantVPS:** the rig is the owner's workstation, where studies run. QuantVPS is the production server.
- **`flow_minutes`:** the existing Postgres table with one row per symbol and minute (open, high, low, close, volume,
  covered seconds), written by the flow collector from the streamed futures tape. NQ rows exist from 2026-11-16, around
  the clock.
- **`flow_tape_seconds`:** the existing table that also names the futures contract (for example `NQH7`) of each minute.
- **Liquidity heatmap:** the existing `/flow` panel that draws the recorded order book of ES and NQ.
- **L2 and MBO:** L2 is size per price level; MBO is every single order. IBKR gives Vertex L2 only.

## The Problem

The owner wants the idea of the reel inside Vertex. Two facts stand in the way of a direct copy. The vendor's entry logic
is proprietary, and no evidence of its results is available except its own marketing. Also, `/flow` shows resting depth and
prints, but nothing marks when price swept a level and came back.

## Goals

1. Give a graded answer: does the rebuilt rule earn money after costs, with and without a daily bias gate, on two years of
   NQ data and 22 years of QQQ bars?
2. Test the order-book wall filter on every session that Vertex has recorded, and state plainly if the sample is too small.
3. Show the failed breaks of the current NQ session on `/flow` as read-only markers and a table.
4. Show the study verdict beside the markers, so that a marker is never read as a tested edge.
5. Keep the live signal function and the studied one identical, proven by one shared test file. Session and level assembly
   exist twice, because the inputs differ. They follow the same rules, and a comparison on real sessions checks them.

## Non-Goals

1. No order, draft, alert, arming or risk-setting change. No futures position: a new Vertex position is a defined-risk
   option structure.
2. No new data purchase, vendor trial, table, migration or collector.
3. No live bias gate, bracket, wall filter or per-signal profit figure on the page. Only the marker rule runs live. The
   verdict line states the study's mean result.
4. No ES markers. The study covers NQ only.
5. No change to `apps/web/src/features/charts/*`. A separate card owns the sweep studies there.

## Technical Plan

### Study (rig, Python)

- `services/research/strategies/failed_break.py`: pure rules, bracket simulator, wall filter, bootstrap and grade.
- `services/research/strategies/failed_break_run.py`: loads files, builds sessions, runs every variant, writes one result
  file on the rig. It stops without a result when a trading day has no bars or when the old contract has no regular bars on
  the day before a contract roll, and it ignores sessions after 2026-12-22. Market data stays out of the repository.
- Data: IBKR 1-minute TRADES bars of each front NQ contract, all hours, about 2 years (the oldest that IBKR serves for
  expired contracts), fetched once by a read-only historical-data client on QuantVPS; IBKR 5-minute QQQ bars from
  2004-12 that are already on the rig; and a copy of all recorded NQ book rows.

### Live endpoint

`flow.failedBreaks`, `GET /flow/failed-breaks`. An operator session is required. The read-only agent viewer can call it like
every `GET` procedure. It is **not** on the guest list: guest access is an owner decision. Agent API keys do not get it.

- **Input:** `{ symbol: "NQ" }`, strict, in the same form as the other `flow.*` calls.
- **Output:** `flow-failed-breaks.v1` (`packages/api/src/contracts/flow-failed-breaks.ts`):

| Field | Meaning |
| --- | --- |
| `schemaVersion`, `symbol` | `flow-failed-breaks.v1`, `NQ` |
| `session` | New York date of the newest weekday whose regular hours had started at the newest stored minute, or null when nothing is stored |
| `asOf` | end of the newest stored minute of the session that the rules may use, or null |
| `state` | see the table below |
| `laterSession` | the newest NYSE session that started at least 11 minutes ago (from 09:41 New York) by the server clock, when it is later than `session`; else null. The tape stopped before it |
| `minutes` | `recorded` and `expected` regular-session minutes; `expected` runs to the server clock |
| `levels` | `pdh`, `pdl`, `onh`, `onl`, each a price or null |
| `priorSession` | date behind `pdh` and `pdl`, or null |
| `levelNotes` | every reason why a level is missing: `prior_incomplete`, `contract_not_stored`, `contract_roll`, `night_incomplete`; empty when none is missing |
| `signals` | at most 83 rows, one per candle, so the list is never cut: `t` (end of the confirmation candle), `side` (`long`: back above a low, `short`: back below a high), `levels` (all confirmed names), `level` (the price nearest to the extreme), `extreme`, `extremeAt` (start of its minute), `close`, `provisional` |
| `rulesVersion` | `flow-failed-break-rules.v1`; the verdict belongs to exactly this version |

| `state`, first match wins | When | Signals |
| --- | --- | --- |
| `empty` | no NQ minute is stored | none |
| `not_a_full_session` | the session is an NYSE holiday or an early close; the study skips those days | none |
| `partial` | a level is missing, more than 10 regular minutes are missing, under 95% of the night is stored, or `laterSession` is set | yes |
| `ok` | everything else | yes |

- **Session choice:** the page keeps the finished session until the next 09:30, so its signals stay readable.

| Newest stored minute (New York) | `session` |
| --- | --- |
| Tuesday 11:00, 16:30 or 20:00 | Tuesday |
| Wednesday 08:00 | Tuesday (before 09:30 always the previous NYSE trading day) |
| Friday 16:59 to Monday 09:29 | Friday |
| Holiday Monday 11:00 | that Monday, `not_a_full_session` |
| Tuesday 08:00 after a holiday Monday | Friday |

- **Reads** (`packages/api/src/server/flow/flow-failed-breaks.ts`), all through the existing repository: `newestMinuteAt`,
  `readMinutes` for 18:00 of the evening before to 17:00 of the session, `readMinutes` for 09:30-16:00 of the previous NYSE
  trading day, and `readTapeSeconds` for the first and last 5 stored minutes of the session and the last 5 of the previous
  day. Calendar and clock helpers are reused: `nyse-calendar.ts`, `newYorkClock`, `newYorkTime`.
- **Contract roll:** levels are used only when their contract equals the newest contract. After a roll the older prices sit
  about 1% away. The bare name `NQ` means that IBKR did not name the contract, so it counts as not stored. The same holds when none of those 5
  minutes has a contract row.
- **Rules** (`packages/api/src/flow/flow-failed-break-rules.ts`): pure twin of the Python `find_signals`. Both read
  `packages/api/src/fixtures/flow-failed-break/session.json` (synthetic bars with gaps and a second sweep after 16:00).
- **Forming candle:** the collector may still update the newest stored minute, so that minute is never used. A candle counts
  only when it ends at or before the start of the newest minute. A marker appears about 1 to 2 minutes after the close.
- **Missing minutes:** the collector can fill gaps later, and that can add, change or remove a signal. Each signal after the
  first missing minute from 09:30 on, also after 16:00, carries `provisional: true`, and the page shows it. A minute with
  fewer than 55 covered seconds counts as missing here (the reason for 55 and the limits that stay are in the
  [plan of the review fixes](../vertex-failed-break-review-p3/plan.md)). It still counts as stored in `minutes.recorded` and
  for the levels.
- **Stopped tape:** `expected` shows a stop inside the session. After a stop, the finished session stays on the page; from
  09:41 of the next NYSE session on, `laterSession` names the session without data, and `ok` becomes `partial`.
- **Limits for levels:** the previous day may miss at most 10 minutes (of 390, or of the 210 before 13:00 on a half-day), and the night needs
  95% of its 930 minutes. The study is looser for the previous day (200 minutes), but its bars have no such gaps. The study
  skips sessions with more than 10 missing minutes; the page still shows their signals, marked.

### Page

- `flow-workspace.tsx` loads `flow.failedBreaks` when NQ or QQQ is selected (both show the NQ heatmap), on the same refresh
  timer. The usual guard drops answers of an older request. The document is cleared when the index group changes and kept
  when only the window changes. A forbidden answer (a guest) hides the feature and does not affect the page. Any other
  failure shows one line and leaves the heatmap as it is.
- `flow-liquidity-heatmap-panel.tsx` gets a toggle "Failed breaks: On/Off" (NQ only, on by default). "Off" hides
  the markers, the table, the status and the verdict; the page still loads the data. An up triangle marks a
  close back above a swept low, a down triangle a close back below a swept high, at the confirmation close. A dashed line at
  the level runs from the extreme to the confirmation. Provisional markers are hollow. A marker outside the time window or
  the drawn price range is not drawn; a line is cut at the left edge and is left out when only its level is outside. The section appears once the
  heatmap itself has loaded.
- Below the chart: a "Failed breaks" table of the whole session, newest first (time, pattern, level, level price, sweep extreme, close),
  a line with the session date, `asOf` and any gap or missing level, and the verdict line.
- **Words:** "Back above low" and "Back below high". The page never says buy, sell, long or short.
- **Verdict line:** a constant in the view-model with the primary grade, both periods, trade counts, means and intervals. It
  names one `rulesVersion`; for another version the line says that there is no study result. A test compares its numbers with the results table in the spec. It also says that the study traded one position at a time and that the page shows every signal.

### Alternatives considered

| Option | Why not chosen |
| --- | --- |
| Put the signals into the heatmap document | The heatmap is also read by the day-trading page and refreshes with the book. A fault in the signal reads would remove the heatmap. |
| Compute in the browser from the heatmap | The heatmap window is at most 390 minutes and holds quotes, not traded highs and lows. Overnight and previous-day levels are missing. |
| Store signals in a new table | They can be recomputed from stored minutes in one request. A table adds a migration and a collector step for no gain. |
| Store the study in `research_studies` | That document needs CAGR, Sharpe ratio and monthly equity on a capital base. A points-per-contract study has none, and inventing a base would add false precision. |
| Ship nothing when the study fails | The owner asked for the idea inside Vertex. A marker with a visible negative verdict informs; a hidden result does not. |

### Risks

| Risk | Handling |
| --- | --- |
| A reader treats a marker as a trade call | Verdict line, neutral words, no price target, no stop, no per-signal profit figure. |
| Live and studied rules drift apart | Shared fixture tested in both languages. |
| The recorded book is too short for the wall filter | The report says "not proven" and gives the dates and count. No wall claim on the page. |
| The live tape and the IBKR bars differ | The study runner compares both sources (`--live`). Result: the same 60 signals in 16 sessions. |
| Different roll days | The study picks the contract by volume, the stream by IBKR's continuous contract. In roll week the levels can differ; the page drops levels across a roll. |
| New read access | Operator session only. No guest or API-key access is added. |
| Extra database load | About 1,800 indexed rows per refresh, only while NQ or QQQ is selected. |

## Detailed Implementation Plan

1. **Study code:** `failed_break.py`, `failed_break_run.py`, `services/research/tests/test_failed_break.py` (listed in
   `services/research/tests/ci-suites.txt`), and the shared fixture.
2. **Study run on the rig** (from `services/research`), only after the review findings are fixed:
   `python -m strategies.failed_break_run --nq <bars> --book <book.csv.gz> --live <minutes.csv.gz> --qqq <QQQ.csv.gz> --ndx <ndx.json>
   --qqq-daily <qqq.json> --out <results.json>`. Write the results table into the spec.
3. **Rules in TypeScript:** `flow-failed-break-rules.ts` and its test with the shared fixture.
4. **Endpoint, in one commit:** `contracts/flow-failed-breaks.ts`; route and `flowContract` entry in `contracts/flow.ts`;
   export in `packages/api/src/index.ts`; `server/flow/flow-failed-breaks.ts` with tests; handler and `flowRouter` entry in
   `server/flow.ts` with a test in `server/flow.test.ts`; the exact procedure lists in
   `flow/flow-tape-speed.contract.test.ts` and `agent-viewer.test.ts`; `bun run openapi:generate`.
5. **Web:** `features/flow/failed-break-view-model.ts` (an exported coordinate helper from
   `liquidity-heatmap-view-model.ts`, marker geometry with explicit range checks, table rows, status and verdict lines) with
   `failed-break-view-model.test.ts`; a `flow-failed-breaks-section.tsx` component; the panel; `FlowGateway`,
   `createBrowserFlowGateway` and state in `flow-workspace.tsx`; the lab fixture and entry.
6. **Docs:** a subsection under the liquidity heatmap in `docs/vertex-rebuild/flow-pipeline.md`, `CHANGELOG.md`, and the
   report on the rig.
7. **Verify:** 100% coverage on new files; `bun run verify:prepush`; lab page in headless Chrome (dark, 1440 and 375 px);
   live-against-study comparison; drift report; fresh-context code review; CI; `scripts/merge-pr`; deploy with
   `infra/quant-vps/web/stage-release.sh` and `restart-when-idle.sh --deploy <sha>` outside 07:00-16:00 New York; live check
   with the read-only agent viewer account.

### Acceptance checks

- The spec holds results for the primary rule, three bias gates, the wall filter, every variant, and the QQQ check.
- `findFailedBreaks` returns the same signals as the Python rules on the shared fixture.
- On the live site the NQ heatmap shows the toggle, the table and the verdict line, in dark mode at desktop and 375 px.

### Rollback

Revert the PR and redeploy the previous web release. No data or schema change needs undoing.
