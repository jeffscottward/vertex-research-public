# Sector breadth heat calendar

- **Author:** Jeff Ward
- **Status:** Approved (EGM review resolved by auto accept, 2026-11-29)
- **Date:** 2026-11-29
- **Card:** vertex-sector-breadth-heat-calendar
- **Predecessor:** [concepts_brief.md](concepts_brief.md)
- **Review:** [consolidated_review_report.md](consolidated_review_report.md), [goldfish_review_report.md](goldfish_review_report.md)

![Before: the sector rotation page shows only the 11 sector ETFs against SPY. After: a heat grid of 11 sectors by 65 trading days shows the share of each sector's stocks above their 20-day average (mock layout)](infographic.png)

--------------------------------------------------------------------------------

## Overview

The sector rotation page (`/sector-rotation`) shows how each of the 11 Select Sector SPDR ETFs moves against SPY. It does not show how many stocks inside each sector take part in a move. This design adds a "Sector breadth heat calendar" card under the rotation map.

For each of the 11 GICS sectors and each of the newest 65 NYSE trading days, a cell shows the share of the sector's S&P 500 members whose adjusted daily close is above their own 20-day simple moving average (SMA20). A covered cell has a colour band and a number. A cell without enough data has no number, a hatched outline and a text that says how many members have prices. The card also shows the data date, the member-list date and a freshness state.

The data comes from two free public sources: the Wikipedia list of S&P 500 companies (members and GICS sector) and Yahoo daily charts (closes). Once per trading day, the existing QuantVPS sector-rotation scheduler calls a new server procedure. The procedure stores one frozen row per member and trading day in Postgres. The card reads counts that one grouped query computes from those rows. This is a research display. It has no order, arming, risk or trading-engine path.

### Glossary

| Term | Meaning |
| --- | --- |
| Session | One NYSE trading day (`isNyseTradingDay` in `packages/api/src/nyse-calendar.ts`). Never a browser login in this document. |
| Signed-in operator | A browser user signed in to the portal and listed in `VERTEX_OPERATOR_EMAILS`. |
| Agent API key (read or write) | A server-issued key for scripts and agents; read keys may call only the procedures in `AGENT_API_KEY_READ_PROCEDURES`. |
| QuantVPS | The production host. It runs the web app (`vertex-web.service`) and the sector-rotation scheduler (`vertex-sector-rotation.{service,timer}`). |
| Rig | The development workstation (omarchy-rig). It runs research-lens jobs and the headless Chrome used for page checks. |
| T (target session) | The newest session whose close plus 30 minutes has passed in New York time. |
| Launch session | The date of the first accepted member list. Sessions before it are "backfilled". |
| Population of (sector, session) | The members of that sector that were in the index on that session (rule in [Metric](#metric)). |

## The Problem

- The owner asked for this view on 2026-11-29 (owner Discord message (private), with a reel screenshot as inspiration).
- Vertex stores no per-stock closes for index members. `market_bar_series` holds the backtest page's symbols, `market_daily_series` holds the QuantConnect idea ports, and `research_screen_bars` holds bars for research-screen catalog reports only.
- Sector ETF prices alone hide breadth: a sector ETF can rise on a few large members while most members fall.
- A cell built from partial data must not look like a confident number, and missing data must never look like 0%.
- Proposed solution: store one row per member and session from Yahoo closes, count above-SMA20 members per sector at read time, and draw the counts as a heat grid with explicit gaps.

## Goals

1. The card shows 11 sector rows by 65 session columns (the 65 NYSE sessions ending at T). Fewer columns never appear; sessions without data show as gaps.
2. Every cell is one of: a number with its colour band (`ok`), or a hatched gap with a text that gives the counts (`low-coverage` or `no-data`).
3. The card shows the data date, the member-list date and a freshness state (`current`, `pending`, `stale`), and the last run's status.
4. A cell's `above`, `eligible` and value can be recomputed by hand from stored rows with the same population rule. SMA20 itself can be recomputed from stored closes only for launch-backfill sessions, from the 20th stored session on, because later rows come from different fetches (see [Why rows are frozen](#why-rows-are-frozen)).
5. The daily data path makes at most one Yahoo request per due member per run, and its outcome never changes the exit code of the sector-rotation scheduler run.
6. 100% line, branch, function and statement coverage on every new non-test TypeScript source file, and every gate of `bun run verify:prepush`.

## Non-Goals

- No order, signal, alert, strategy filter or Autopilot input uses breadth. A boundary test enforces it.
- No configurable SMA window, universe or column count. SMA20, the S&P 500 and 65 sessions are constants.
- No new systemd unit or timer, no run-lease table, no cached count table.
- No point-in-time membership before the launch session. Backfilled sessions use the launch list and carry a label.
- No IBKR history reads (6 requests per 120 s cannot serve 503 members).
- No TradingView source and no `INDEX:S5TW` cross-check in this change (see [Future Improvements](#future-improvements)).
- No new paid data source.

## Open Questions

None.

## Decisions

The brainstorm's five owner-type questions were decided on 2026-11-29 under the standing auto-decider rule and posted as decision records in the job's chat channel (owner Discord, private; not linked here by repository rule). The rationale is technical and stands on its own:

| Question | Decision | Rationale | Rejected option |
| --- | --- | --- | --- |
| Counting unit | One vote per listed symbol (503 lines; GOOGL and GOOG count as 2) | Matches how S&P counts index lines and how published whole-index breadth series count; simplest to test | One vote per company: needs a share-class map; only 3 pairs differ, all in Communication Services |
| Coverage rule | A cell has a value only when `eligible ≥ ceil(0.9 × members)` | Energy has 21 members, so one missing member moves a cell by about 4.8 points; 90% allows at most 2 missing in the smallest sectors | Any eligible member: shows confident numbers from a few members |
| Scheduling | One more step in the existing scheduler run, after `sectorRotation.collect` and alert delivery, with its own time budget | Insert-once rows make a rerun fill only gaps, so the two evening slots give the recovery that a lease would give | Own unit, timer and run table (Alternative B) |
| History | Frozen rows per member and session; counts from one population rule; launch backfill labelled | Yahoo restates adjusted closes; frozen rows stay self-consistent and point-in-time from launch | Recompute everything each run with today's list (Alternative D) |
| TradingView check | Not before the build | See Alternative F | Search first |

## Critical User Journeys (CUJs)

### CUJ 1: Read sector breadth after the evening runs

- **Given**: The 16:50 New York run on session D stored rows for at least 90% of each sector's population.
- **When**: A signed-in operator opens `/sector-rotation`.
- **Then**: Under the rotation map, the card shows 11 rows by 65 columns ending at D, a number in every covered cell, month labels, the legend, "Data through D", the badge `Current` and "Last run 16:51 ET: complete". Hovering a cell shows "Technology, 2026-11-28: 64% above the 20-day average (49 of 76 eligible, 76 members)". The "Selected session" list below the grid shows the same counts for D for all 11 sectors.

### CUJ 2: Partial data

- **Given**: Yahoo failed for 4 of the 21 Energy members on session D.
- **When**: The operator opens the page.
- **Then**: The Energy cell for D has no number and a hatched outline. Its text (aria-label and title) is "Energy, D: not enough prices, 17 of 21 members (needs 19)". Other cells are unchanged. The data date stays at D−1 and the badge says `Pending` until 19:30 New York time, then `Stale`. After the 18:40 run fills the 4 members, the cell shows its number and the badge `Current`.

### CUJ 3: Scheduler stopped, or a hole in the window

- **Given**: No run stored session D (for example, the QuantVPS timer was disabled), and it is 10:00 New York time on the next session day. Separately, session D−30 also has no rows.
- **When**: The operator opens the page.
- **Then**: The grid still has 65 columns. The columns for D and D−30 show hatched gaps with the text "no stored prices". The header shows "Data through D−1", the badge `Stale` with "expected D", and the last run time and status. No gap is drawn as 0%.

### CUJ 4: Phone at 375 px

- **Given**: A 375 px wide viewport.
- **When**: The operator opens the page.
- **Then**: The sector column stays fixed at the left, the session columns scroll horizontally inside the card, the newest session is visible without scrolling, and the page has no horizontal overflow outside the card. The session picker (44 px high) switches the "Selected session" list.

### CUJ 5: Membership source breaks

- **Given**: The Wikipedia table is vandalized or restructured (for example 380 rows, or a 12th sector name).
- **When**: The scheduler runs.
- **Then**: The server keeps the last accepted list and records the rejection with its reason. The card footer shows "Members: Wikipedia S&P 500 list, revision 1384572480, accepted 2026-11-30 (503 members). Last check 2026-12-01: rejected (380 rows (expected 495 to 510))". The footer shows "Last check" only when the last check was not accepted. The run log line names the failed gate.

### CUJ 6: Quarterly rebalance larger than the change budget

- **Given**: The index changed 7 symbols (14 additions and removals), above the change budget of 10.
- **When**: The scheduler runs.
- **Then**: The list is rejected with the diff ("14 changes (budget 10): 7 added, 7 removed, 0 moved: +ABC, -XYZ, ..."; moved symbols carry `~`). An operator reviews revision R on Wikipedia and calls `sectorBreadth.collect` once with `acceptMembershipChanges: { revisionId: R }` and the write key (runbook). If the page still has revision R, the server accepts it; if the page changed, the call is rejected again.

### CUJ 7: Today pending

- **Given**: It is 16:40 New York time on a session day; the 16:50 run has not run yet.
- **When**: The operator opens the page.
- **Then**: T is today, the newest column is a gap, the data date is the previous session and the badge says "Pending: T is stored by 19:30 ET" (with T as a date).

## Technical Plan (Architecture)

### Data flow

```text
QuantVPS timer 16:50 / 18:40 New York time, weekdays (existing unit vertex-sector-rotation.service)
  └─ scripts/sector-rotation/tick.ts
       1. sectorRotation.collect + alert delivery            unchanged; decides the exit code
       2. sectorBreadth.collect { budgetMs }                 new; runs whether or not step 1 succeeded;
             │                                               logged; never changes the exit code
             ▼  web app on QuantVPS (packages/api/src/server/sector-breadth.ts)
       a. member list: at most one accepted or rejected Wikipedia read per New York day, gated
       b. T = newest session whose close + 30 min has passed (nyse-calendar.ts)
       c. due members = active members without a row for T; fetch each (Yahoo chart, 6mo)
       d. per member: rows for the 65 calendar sessions (from `first_seen_on` for a later member) with a chart close and a defined SMA20,
          inside the member's population window → insert-once
       e. status row: last run time, status and summary
             ▼
       Postgres (Drizzle): sector_breadth_members, sector_breadth_member_days, sector_breadth_status
             ▲
browser /sector-rotation ─ sectorBreadth.calendar ─ one grouped query → 11 × 65 cells
```

### Metric

For member `m` and session `d`, inside one Yahoo fetch of `m`:

```text
close_d = the chart's adjusted close of d; the chart's close when the chart has no adjusted series
          (the whole fetch uses one basis; the basis is stored)
sma20_d = mean of the 20 closes of the fetch ending at d       (no row when fewer than 20 exist)
above_d = close_d > sma20_d                                     (equal counts as not above)
```

Population and counts for sector `s` and session `d`:

```text
population(s, d) = members m with m.sector = s
                   and (m.first_seen_on ≤ d  or  m.first_seen_on = launch session)
                   and (m.active  or  m.last_seen_on ≥ d)
members  = |population(s, d)|
eligible = rows of (m, d) for m in population(s, d)            (every stored row has an SMA20)
above    = those rows with above = true
value    = Math.round(100 × above ÷ eligible)                    only when eligible ≥ ceil(0.9 × members)
```

- `eligible ≤ members` holds by construction.
- A member of the first accepted list counts for every earlier session (the launch backfill). A member added later counts from its `first_seen_on`.
- A sector change of an existing member (a GICS reclassification) moves the member. `countCells` groups by the member's current sector (`sector_breadth_members.sector`) and does not read the `sector` column of its stored rows, so the member counts in its current sector for every session, also for sessions before the move, and no longer counts in its old sector. Accepted limitation: reclassifications of S&P 500 members are rare and pass through the change budget. The stored row keeps the sector of its write for manual checks.
- Accepted limitation: a symbol removed and later re-added counts as a member during its gap.
- Backfill: a session is backfilled when it is before the launch session. It is derived, not stored.

### Why rows are frozen

Yahoo restates adjusted closes of all earlier bars after each dividend or split. Mixing closes from different fetches inside one SMA20 window would mix adjustment bases, so each row is computed from a single fetch and is insert-once (`ON CONFLICT DO NOTHING`). The first stored row of a member and session is kept: a correction Yahoo publishes after that write is not picked up. Three rules keep the first write sound:

1. No quote fill: a bar without a chart close produces no row; the member stays due and the next run tries again.
2. No row without an SMA20: a member with fewer than 20 closes (a new listing or spin-off) has no row and is not eligible.
3. One fetch range, `6mo` (about 126 sessions): enough for 65 columns plus the 19 warm-up sessions on the first run, and every gap shorter than the range repairs itself on the next fetch.

Manual repair of a wrong row is a runbook step: delete the rows of that symbol and session range with the database owner role; the next run refetches the member and writes them again.

### Target session and fetching

- `T` = the newest NYSE session whose close (`nyseCloseMinute`; 13:00 on early-close days) plus 30 minutes has passed in New York time (`newYorkClock`).
- A member is due when it is active and has no row for `T`. Due members are fetched in symbol order.
- The shared Yahoo function treats the newest bar as final once the chart's quote time (`meta.regularMarketTime`) has reached that day's NYSE close; before that the bar is dropped. This fixes early-close days for sector rotation too (today's rule, open + 6.5 h, drops the final bar of a 13:00 close all evening).
- When Yahoo has no final bar for `T` yet, the member's other sessions are still written and the member stays due.

### Budget and throttling

- `collect` input `budgetMs` (30 000 to 300 000, default 240 000). The server starts no new Yahoo request after `budgetMs − 15 000` ms (the Yahoo request timeout is 10 s), lets requests in flight finish, writes their rows, and returns `status: "partial"` with the number of due members not reached.
- Concurrency 4, the same as `sectorRotation.collect`.
- Circuit breaker: the shared function returns a typed failure kind. The breaker stops new requests for the rest of the call on the first `throttle` failure (HTTP 429, 403 or 3xx, or a non-JSON answer) or after 3 consecutive `timeout` or `server-error` (5xx) failures, and returns `status: "throttled"`.
- The scheduler gives breadth `budgetMs = min(240 000, 540 000 − elapsed)`, where `elapsed` is measured from the start of the run and 540 000 ms is the unit's `TimeoutStartSec=600` minus a 60 s margin. With less than 60 000 ms left it logs "sector breadth: skipped, 37 s left in this run" and the 18:40 run fills in. The breadth HTTP call has a client timeout of `budgetMs + 30 000` ms.
- Off switch: an operator-local override, `systemctl edit vertex-sector-rotation.service` with `Environment=VERTEX_SECTOR_BREADTH=off`, makes the scheduler skip the step. It is not part of the repository; the runbook documents it.

### Membership

- Read through `fetchBoundedJson` with `researchUserAgent("sector-breadth")` (descriptive User-Agent with the `VERTEX_RESEARCH_CONTACT_EMAIL` contact address, as the MediaWiki API policy asks).
- When: no list is stored, or the last attempt is `failed`, or the last attempt (`last_attempt_at`) is on an earlier New York date, or the call carries `acceptMembershipChanges`. So an accepted or rejected list is read once per New York day, a failed read is retried by the next run, and an override call always reads the page.
- Parse by header: find the columns `Symbol` and `GICS Sector` in the table's header row (parser details in the [plan](#phase-2-pure-module)).
- Gates (all must pass to accept a new list):
  - 495 to 510 rows;
  - exactly the 11 GICS sector names of `SECTOR_ROTATION_SECTORS[].gics`;
  - every symbol unique and well formed;
  - change budget: added + removed + moved (sector changed) ≤ 10 against the stored active list (no budget when nothing is stored).
- On acceptance: one transaction upserts members (`active = true`, `last_seen_on = today`, `first_seen_on` kept or set to today), sets `active = false` for members no longer listed, and writes the revision id, the sha256 of the sorted `symbol,sector` lines, the member count and the acceptance time to the status row.
- On a failed gate or a failed read: keep the stored list, record `rejected` or `failed`, the reason and the time. The reason of a change-budget rejection carries the counts and up to 20 symbols. With no stored list, the call fails with `UNAVAILABLE`.
- Override: `acceptMembershipChanges: { revisionId }` (write key only) skips only the change budget, and only when the page's current revision equals `revisionId`.
- Limit: the gates reject structural damage and large changes. A small, well-formed bad edit (for example 3 symbols moved to another sector) is accepted until a later revision corrects it.

### Storage (one additive migration, no foreign keys)

| Table | Key | Columns |
| --- | --- | --- |
| `sector_breadth_members` | `symbol` | `sector` (ETF key), `active`, `first_seen_on`, `last_seen_on`, `updated_at` |
| `sector_breadth_member_days` | `(symbol, session)` | `sector`, `close`, `sma20`, `above`, `basis`, `fetched_at` |
| `sector_breadth_status` | `id = 1` | membership: `revision_id`, `sha256`, `member_count`, `accepted_at`, `launch_session`, `last_attempt_at`, `last_attempt_status`, `last_attempt_reason`; last run: `last_collect_at`, `last_collect_status`, `last_collect_summary` |

- Sectors are stored by their Select Sector SPDR symbol (`XLK` for Information Technology), the keys of `SECTOR_ROTATION_SECTORS`. Display names come from the same constant.
- The migration grants `vertex_research` `SELECT, INSERT, UPDATE` on the three tables. Nothing is pruned or deleted by the app.
- Size: about 33 000 member-day rows after the first run (503 × 65 calendar sessions; a read builds rows only from the oldest calendar column), then about 503 a session (about 127 000 a year).

### Procedures (new namespace `sectorBreadth`)

| Procedure | Method, path | Signed-in operator | Agent API key |
| --- | --- | --- | --- |
| `sectorBreadth.calendar` | GET `/sector-breadth/calendar` | yes | read or write key |
| `sectorBreadth.collect` | POST `/sector-breadth/collect` | no (`FORBIDDEN`) | write key only (the scheduler) |

`calendar` input: `{}`. Output:

```ts
{
  asOf: string | null;            // newest session in the window whose 11 cells are all "ok"
  expectedSession: string;        // T at request time
  freshness: "current" | "pending" | "stale";
  sessions: string[];             // exactly 65 NYSE sessions ending at T, oldest first
  launchSession: string;          // sessions before it are backfilled (the calendar answers NOT_FOUND until a list is stored)
  sectors: Array<{                // 11, in SECTOR_ROTATION_SECTORS order
    symbol: string;               // "XLK"
    name: string;                 // "Technology"
    cells: Array<{                // one per session, same order
      session: string;
      status: "ok" | "low-coverage" | "no-data";
      value: number | null;       // integer 0..100 when status is "ok"
      above: number; eligible: number; members: number;
    }>;
  }>;
  membership: {
    revisionId: number; memberCount: number; acceptedAt: string;
    lastAttempt: { at: string; status: "accepted" | "rejected" | "failed"; reason: string | null };
  };
  lastRun: { at: string; status: "complete" | "partial" | "throttled"; summary: string } | null; // a call that throws records no run; the scheduler logs a warning
}
```

- `freshness`: `current` when `asOf ≥ T`; `pending` when T is today's session in New York and the time is before 19:30 (after the 18:40 run); otherwise `stale`.
- `no-data`: no stored row in the population for that session (also a session the scheduler never ran). `low-coverage`: rows exist but fewer than 90% of the population.
- With no accepted member list, the procedure returns `NOT_FOUND` ("Sector breadth not yet collected").

`collect` input: `{ budgetMs?: number; acceptMembershipChanges?: { revisionId: number } }`. Output:

```ts
{
  status: "complete" | "partial" | "throttled";
  targetSession: string;
  membership: { status: "kept" | "accepted" | "rejected" | "failed"; reason: string | null; memberCount: number };
  requested: number; fetched: number; failed: number; throttled: boolean; timeouts: number;
  notReached: number; rowsInserted: number;
  lowCoverageSectors: string[];   // sector keys below 90% for T after this run
  failures: Array<{ symbol: string; reason: string }>;   // at most 50
}
```

Errors (both procedures): `BAD_REQUEST`, `FORBIDDEN`, `NOT_FOUND`, `STORAGE_ERROR`, `UNAUTHORIZED`, `UNAVAILABLE` (no stored list, and the Wikipedia read failed or the read list failed a gate).

### Shared Yahoo daily closes

`fetchDailyBars` moves from `packages/api/src/server/sector-rotation.ts` to `packages/api/src/server/yahoo-daily-closes.ts` in a pure move (same name and behaviour). A second commit changes behaviour: the result carries `basis`; options `fillFromQuote` (sector rotation keeps `true`, breadth uses `false`) and `userAgent`; failures carry a typed `kind` built from the new `ResearchLensError.status` and its error code; and the early-close rule. `displayName` (the trimmed chart name) moves with it into `yahoo-daily-closes.ts`. `pick-lists.ts` `fetchDailyOhlcv` is a second Yahoo chart reader with unadjusted OHLCV; it is not merged in this change.

### The card

- `apps/web/src/components/portal/sector-rotation/sector-breadth-calendar.tsx`: `SectorBreadthCalendarCard`, a `Panel` titled "Sector breadth heat calendar", description "Share of each sector's S&P 500 members above their 20-day average, by trading day". It loads on its own (loading, error with a "Try again" button, not-yet-collected, ready), so a breadth failure never blocks the rotation map.
- Placement: in `SectorRotationWorkspace`, directly after the "Rotation map" panel and before the table panel.
- Grid: a `<table>` inside `TableScroll` with a caption, sticky sector row headers, one column per session (newest at the right), a month label row, fixed column widths, and the scroll position set to the newest column on first render.
- Cell (`ok`): the number on its band fill. Cell (`low-coverage`, `no-data`): no number, no fill, a hatched outline. Every cell has an `aria-label` and a `title` with the full text.
- Legend: the five bands and the hatched gap ("too few members with prices").
- Header: "Data through <asOf>", the freshness badge (`Current`, "Pending: <T> is stored by 19:30 ET", "Stale: expected <T>"), and "Last run <time>: <status>".
- "Selected session" list: a native session picker (default: newest session) and, for that session, one line per sector: value or gap text, `above / eligible / members`.
- Footer: "Prices: Yahoo daily adjusted closes (raw closes when Yahoo sends none). Members: Wikipedia S&P 500 list, revision <id>, accepted <date> (<count> members). Last check <date>: <status> (<reason>). Sessions before <launch session> use the member list of <launch session>. Research only." The "Last check" sentence appears only when the last check was not accepted, and the "Sessions before" sentence only when the oldest column is before the launch session.
- Colour bands and text contrast: theme-token fills mixed at 45% or less (the `options-heatmap` mechanism). The browser check records a manual contrast check in light and dark.

## Alternatives Considered

### Alternative A: The rig rotation-matrix job posts member rows over oRPC

- **Pros**: That job already reads Yahoo daily closes for about 3,000 names each evening from the rig's home IP, so the QuantVPS egress IP (shared with price and signal alerts) would see no new load.
- **Cons**: The job runs from an exported copy on the development workstation, which is not always on; it would need a write key on the rig and a new write procedure anyway; its sectors are Nasdaq's, so it would still need the Wikipedia list; its schedule (16:40, 18:30) and its JSON outputs belong to another lens.
- **Reason for Rejection**: Rejected by author: the production data path should run on the production host, next to the existing scheduler; the shared-IP risk is handled by the breaker and the low daily request count (see Risks).

### Alternative B: Own QuantVPS unit, timer and leased run table

- **Pros**: Full isolation from collect; resumable runs with a lease; a runs table for diagnosis.
- **Cons**: A new unit, timer, install-script branch, drop-ins and a table, for a step that takes about 40 to 130 s on a normal day (brainstorm estimate at concurrency 4).
- **Reason for Rejection**: Rejected by author: insert-once rows make a rerun fill only gaps, the two evening slots retry, and the status row keeps the last run outcome.

### Alternative C: Store a raw close series and recompute from it

- **Pros**: Any SMA window can be recomputed later.
- **Cons**: Adjusted closes are restated backwards; merged series mix adjustment bases.
- **Reason for Rejection**: Rejected by author: per-fetch frozen rows are consistent by construction.

### Alternative D: Recompute the whole window with today's member list on every run

- **Pros**: Simplest code.
- **Cons**: About 1,006 full requests a day, and past cells change after every membership change.
- **Reason for Rejection**: Rejected by author: higher Yahoo load and no point-in-time history.

### Alternative E: Membership from SPDR or iShares holdings files

- **Pros**: Issued by fund managers.
- **Cons**: The iShares CSV endpoint returned an HTML page on 2026-11-29; the SPDR files are XLSX and need a new parser dependency.
- **Reason for Rejection**: Rejected by author: the Wikipedia table parses with no new dependency; the gates reject structural damage; the parser is one small module that can be replaced.

### Alternative F: Read a published per-sector breadth series (TradingView)

- **Pros**: If per-sector "% above 20-day" symbols exist, the feature would shrink to a reader plus the card.
- **Cons**: Their existence was not checked; the TradingView websocket is an unofficial interface that only a rig job uses today; adding it to the web app is a new dependency with no service terms.
- **Reason for Rejection**: Rejected by author: not checked before the build by decision; the computed path uses sources the web app already reads. The whole-index `INDEX:S5TW` cross-check stays a future improvement.

--------------------------------------------------------------------------------

## Risks and Mitigations

| Risk | Failure mode | Mitigation | Residual or accepted |
| --- | --- | --- | --- |
| Shared Yahoo egress IP | Breadth requests get the QuantVPS IP throttled, which also hurts price and signal alerts | About 503 requests on the first run of a session and close to 0 on the second; concurrency 4; breaker on the first throttle answer; off switch | No process-wide cool-down yet (Future Improvements) |
| Wikipedia vandalism or layout change | Wrong members or sectors | Header parse; row-count, sector-name and change-budget gates; last good list kept; pinned override | A small well-formed bad edit is accepted until corrected |
| First write is wrong | A bad close or SMA stays frozen | No quote fill; no row without SMA20; final bar only after the NYSE close | Later Yahoo corrections are not picked up; manual SQL repair |
| Yahoo unofficial endpoint | Format change or blocking | Schema parse; typed failures; cells show gaps, never 0% | The card goes stale until fixed |
| Missing data | A session or member without prices | NYSE-calendar columns; `no-data` and `low-coverage` cells with counts; `Stale` badge | None |
| Long request during a web deploy | The breadth call is cut | Rows are written in batches as members finish; the next run fills gaps | A deploy during 16:50–17:00 ET loses at most that run's unwritten rows |
| Scheduler run too long | systemd kills the unit at 600 s | Budget from the remaining time; client timeout `budgetMs + 30 s`; skip below 60 s | None |

## Non-Functional Requirements

- **Security and privacy**: Public data only. `collect` accepts the agent write key only; signed-in operators get `FORBIDDEN`. The scheduler reads only its existing agent key from its environment and never prints or logs it. The server stores no secret.
- **Load**: Yahoo, see Risks. Wikipedia: at most one accepted or rejected read per New York day.
- **Read cost**: `calendar` runs one grouped query over at most about 65 × 503 rows.
- **Rollout**: migration, then web deploy, then the QuantVPS scheduler bundle (`infra/sector-rotation/quant-vps/install.sh`). A scheduler that meets a web app without the procedure logs the HTTP 404 and keeps its exit code.
- **Rollback**: reverse order. Reinstall the previous scheduler bundle (`*.prev`), revert the web change, then run the guarded rollback SQL. It refuses while `sector_breadth_member_days` holds rows, because those rows are the point-in-time history since launch and cannot be fetched again; export or delete them on purpose first.

## Additional Resources

- [sector-rotation.md](../../sector-rotation.md) (the runbook section "Sector breadth" is added there), [concepts_brief.md](concepts_brief.md)
- [AGENTS.md rule 13](../../../../AGENTS.md) (no JSON data files)
- `packages/api/src/server/research-lenses.ts` (`fetchBoundedJson`), `packages/api/src/nyse-calendar.ts`, `apps/web/src/features/options-heatmap/view-model.ts` (theme-token colour mixing)

## Future Improvements

- Compare the whole-index share computed from member rows with TradingView `INDEX:S5TW` and flag large gaps.
- A process-wide Yahoo request budget or cool-down shared by all server readers.
- Merge `pick-lists.ts` `fetchDailyOhlcv` into the shared Yahoo module.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

Every phase ends with its gate command. A phase leaves the repository buildable and green.

### Phase 1: Shared Yahoo module

#### 1.1 `packages/api/src/server/yahoo-daily-closes.ts` (Create), `packages/api/src/server/sector-rotation.ts` (Modify), `packages/api/src/status-language-allowlist.ts` (Modify)

- **Type / Scope**: Pure move, own commit (`refactor:`).
- **Proposed Changes**: Move `fetchDailyBars`, `BarsResult`, `DailyBars`, `REGULAR_SESSION_SECONDS`, `YAHOO_USER_AGENT`, `YAHOO_MAX_BYTES`, `YAHOO_TIMEOUT_MS` unchanged; export `fetchDailyBars(symbol, range, options: { fetch?: DeployStatusFetch })`. `sector-rotation.ts` passes `options.fetch`. Move the allowlist entry of the `"-"` literal from `server/sector-rotation.ts` to `server/yahoo-daily-closes.ts`. `packages/api/src/sector-rotation-server.test.ts` stays unchanged and green.

#### 1.2 Same files plus `packages/api/src/server/research-lenses.ts` (Modify), `packages/api/src/server/yahoo-daily-closes.test.ts` (Create), `CHANGELOG.md` (Modify)

- **Type / Scope**: Behaviour change, own commit (`fix:` for the early-close rule, `feat:` for the options).
- **Proposed Changes**:
  - `ResearchLensError` gains `readonly status: number | null` (constructor `(code, message, status = null)`); `fetchBoundedJson` sets it on every non-200 path (404, 502–504, other).
  - `DailyBars` gains `basis: "adjclose" | "close"`.
  - Options: `fillFromQuote?: boolean` (default `true`), `userAgent?: string` (default `SECTOR_ROTATION_USER_AGENT`, the former `YAHOO_USER_AGENT`). `REGULAR_SESSION_SECONDS` is removed with the early-close rule.
  - Failure result: `{ ok: false; reason: string; unknown: boolean; kind: "throttle" | "timeout" | "server-error" | "not-found" | "bad-document" }`; mapping: error code `NOT_FOUND` (HTTP 404) or no bars → `not-found`; status 429, 403 or 300–399, or the message "returned an unexpected content type" or "response is not valid JSON" → `throttle`; "request timed out" → `timeout`; error code `UNAVAILABLE`, status 500–599 or "request failed" → `server-error`; schema failure or any other error → `bad-document`.
  - Final-bar rule: keep the newest bar when `quoted ≥ close instant of that day` (`nyseCloseMinute(utcDayOfIso(day), 960)` minutes after New York midnight), else drop it.
  - Tests: each failure kind, both bases, `fillFromQuote` on and off, a normal close, a 13:00 early close (bar kept at 13:05 New York time, dropped at 12:55).
  - Changelog: "Sector rotation keeps the final bar of NYSE early-close days (it was dropped until the next session)."
- **Gate**: `pnpm exec vitest run packages/api/src/server/yahoo-daily-closes.test.ts packages/api/src/sector-rotation-server.test.ts packages/api/src/status-language.test.ts` and `bun run check`.

### Phase 2: Pure module

#### 2.1 `packages/api/src/contracts/sector-rotation.ts` (Modify)

- **Type / Scope**: Constant.
- **Proposed Changes**: Each `SECTOR_ROTATION_SECTORS` entry gains `gics` (exact GICS name: XLB "Materials", XLC "Communication Services", XLE "Energy", XLF "Financials", XLI "Industrials", XLK "Information Technology", XLP "Consumer Staples", XLRE "Real Estate", XLU "Utilities", XLV "Health Care", XLY "Consumer Discretionary").

#### 2.2 `packages/api/src/sector-breadth.ts` (Create), `packages/api/src/sector-breadth.test.ts` (Create) (the wikitext samples are inline in the test; no fixture file)

- **Type / Scope**: Pure functions and a test fixture.
- **Proposed Changes**:

```ts
// Module-private constants (not exported):
const SECTOR_BREADTH_SMA_WINDOW = 20;
const SECTOR_BREADTH_CHANGE_BUDGET = 10;
const SECTOR_BREADTH_ROWS = { min: 495, max: 510 } as const;
// The column count is SECTOR_BREADTH_CALENDAR_SESSIONS = 65 in contracts/sector-breadth.ts.
// The 90% coverage rule is sectorBreadthMinEligible(members) = ceil(0.9 × members) in
// contracts/sector-breadth.ts; cellOf and the web cell text both use it.

export type MembershipRow = { symbol: string; sector: SectorKey };   // SectorKey = SECTOR_ROTATION_SECTORS[number]["symbol"]
export const parseSp500Wikitext = (wikitext: string):
  { ok: true; rows: MembershipRow[] } | { ok: false; reason: string };
export type MembershipDiff = { added: string[]; removed: string[]; moved: string[] };
export const diffMembership = (next: readonly MembershipRow[], stored: readonly MembershipRow[]): MembershipDiff;
export const checkMembership = (rows: readonly MembershipRow[], stored: readonly MembershipRow[],
  options: { skipChangeBudget: boolean }): { ok: true; diff: MembershipDiff } | { ok: false; reason: string };
export const membershipSha256Input = (rows: readonly MembershipRow[]): string;   // sorted "SYMBOL,XLK" lines

export type MemberDay = { session: string; close: number; sma20: number; above: boolean };
export const memberDays = (closes: readonly ClosePoint[],                        // { date, close }
  window: { from: string | null; to: string }): MemberDay[];                    // the caller adds symbol, sector, basis, fetchedAt

export const targetSession = (now: Date): string;
export const calendarSessions = (target: string, count: number): string[];       // oldest first
export const cellOf = (counts: { above: number; eligible: number; members: number }):
  { status: "ok" | "low-coverage" | "no-data"; value: number | null };
export const freshnessOf = (asOf: string | null, target: string, now: Date): "current" | "pending" | "stale";
```

- `parseSp500Wikitext`: take the first `{| ... |}` table; the header row is the first row whose cells start with `!`; find the column indexes whose header text contains `Symbol` and `GICS Sector`; rows are split on lines that start with `|-`; cells are split on `||` and on new lines that start with `|`; the symbol comes from `{{NyseSymbol|X}}` or `{{NasdaqSymbol|X}}` or the plain text; `.` and `/` become `-`; a symbol must match `^[A-Z][A-Z0-9-]{0,9}$`; a sector must be one of the 11 `gics` names. Any failure returns `{ ok: false, reason }`.
- `checkMembership` applies the row-count, sector-name, uniqueness and change-budget gates; the reason text of a row-count failure is "380 rows (expected 495 to 510)", and of a budget failure "14 changes (budget 10): 7 added, 7 removed, 0 moved: +ABC, -XYZ, ~DEF, ..." with at most 20 symbols.
- `memberDays` keeps only sessions where `isNyseTradingDay` is true, `from === null || session ≥ from`, `session ≤ to`, and at least 20 closes of the fetch end at that session.
- `targetSession` and `freshnessOf` use `newYorkClock`, `isNyseTradingDay`, `previousNyseTradingDay`, `utcDayOfIso`, `isoDayOf` and `nyseCloseMinute` (close + 30 min; pending until 19:30 New York time on T's date).
- The fixture is a trimmed copy of revision 1384572480 with the case "a row whose `||` separator follows the company name on the same line" (the EMCOR row) and the dual-class pairs GOOGL/GOOG, FOXA/FOX, NWSA/NWS.
- Tests: each gate and its boundary (494, 495, 510, 511 rows; 10 and 11 changes; one move counted), the inline-separator row, dual-class pairs, `BRK.B` → `BRK-B`, a close equal to its SMA20 (not above), 19 and 20 closes, weekend timestamps, `from` bounds, early-close and normal `targetSession`, every `freshnessOf` state, `cellOf` at 18 and 19 of 21 members, 0 members (`no-data`).
- **Gate**: `pnpm exec vitest run packages/api/src/sector-breadth.test.ts`.

### Phase 3: Contract, schema, migration, repository

#### 3.1 `packages/api/src/contracts/sector-breadth.ts` (Create), `packages/api/src/contract.ts` (Modify), `packages/api/src/index.ts` (Modify), `packages/api/src/sector-breadth.contract.test.ts` (Create)

- **Type / Scope**: oRPC contract.
- **Proposed Changes**: Zod schemas for the inputs and outputs in [Procedures](#procedures-new-namespace-sectorbreadth) (strict inputs; `budgetMs` integer 30 000–300 000; `revisionId` positive integer; `value` integer 0–100 or null; `above ≤ eligible ≤ members` refined; sector keys from `SECTOR_ROTATION_SECTORS`); error map `SECTOR_BREADTH_API_ERRORS` with `NOT_FOUND` message "Sector breadth not yet collected"; routes `calendar` (GET `/sector-breadth/calendar`, tag "Sector breadth") and `collect` (POST `/sector-breadth/collect`). Register `sectorBreadth` in `appContract`; re-export from `index.ts`. The contract test parses a valid fixture and rejects a value above 100, `above > eligible`, an unknown sector key and 64 sessions.

#### 3.2 `packages/db/src/schema/sector-breadth.ts` (Create), `packages/db/src/schema/index.ts` (Modify)

- **Type / Scope**: Drizzle schema.

| Table, column | Type | Null | Check (name) |
| --- | --- | --- | --- |
| `sector_breadth_members.symbol` | `text` PK | no | `sector_breadth_members_check`: symbol `^[A-Z][A-Z0-9-]{0,9}$`, sector in the 11 keys, `first_seen_on ≤ last_seen_on` |
| `.sector` | `text` | no | |
| `.active` | `boolean` | no | |
| `.first_seen_on`, `.last_seen_on` | `date` (string mode) | no | |
| `.updated_at` | `utcTimestamp` | no | |
| `sector_breadth_member_days.symbol`, `.session` | `text`, `date`; PK `(symbol, session)` | no | `sector_breadth_member_days_check`: sector in the 11 keys, `close > 0`, `sma20 > 0`, both finite, basis in (`adjclose`, `close`) |
| `.sector`, `.basis` | `text` | no | |
| `.close`, `.sma20` | `doublePrecision` | no | |
| `.above` | `boolean` | no | |
| `.fetched_at` | `utcTimestamp` | no | |
| index `sector_breadth_member_days_session_idx` | on `(session, sector)` | | |
| `sector_breadth_status.id` | `integer` PK | no | `sector_breadth_status_check`: `id = 1`, statuses in their lists, reasons and summary at most 300 characters |
| `.revision_id` | `bigint` (number mode) | yes (until the first acceptance) | |
| `.sha256` | `text` | yes | `~ '^[0-9a-f]{64}$'` when not null |
| `.member_count` | `integer` | yes | |
| `.accepted_at`, `.last_attempt_at`, `.last_collect_at` | `utcTimestamp` | yes | |
| `.launch_session` | `date` | yes | |
| `.last_attempt_status`, `.last_attempt_reason`, `.last_collect_status`, `.last_collect_summary` | `text` | yes | |

#### 3.3 `packages/db/migrations/0107_sector_breadth.sql` and `packages/db/migrations/meta/*` (Generated), `packages/db/rollback/0107_sector_breadth.down.sql` (Create)

- **Proposed Changes**: `pnpm db:generate --name sector_breadth`; append the guarded grant block of `0047_sector_rotation.sql` for the three tables. The rollback follows the 0047 header and structure: `BEGIN`, `SET LOCAL search_path = pg_catalog, public`, `SET LOCAL row_security = off`, `LOCK TABLE` the three tables `ACCESS EXCLUSIVE`, refuse with an exception while `sector_breadth_member_days` has rows, `DROP INDEX sector_breadth_member_days_session_idx`, `DROP TABLE` status, member days, members, `COMMIT`. The number is assigned at merge (`pnpm db:renumber` on a conflict).

#### 3.4 `packages/db/src/server/sector-breadth.ts` (Create), `packages/db/src/server/sector-breadth.test.ts` (Create), `packages/db/src/server/repositories.ts`, `packages/db/src/server/index.ts`, `packages/db/src/server/repositories.test.ts` (Modify), `tests/integration/database/database.test.ts` (Modify)

- **Type / Scope**: Repository.
- **Proposed Changes**:

```ts
export type SectorBreadthRepository = Readonly<{
  getStatus: () => Promise<SectorBreadthStatusRecord | null>;
  listMembers: () => Promise<SectorBreadthMemberRecord[]>;                    // all, symbol order
  acceptMembership: (input: { rows: MembershipRow[]; revisionId: number; sha256: string;
    day: string; at: Date }) => Promise<void>;                                // one transaction
  recordMembershipAttempt: (input: { status: "rejected" | "failed"; reason: string; at: Date }) => Promise<void>;
  recordCollect: (input: { status: string; summary: string; at: Date }) => Promise<void>;
  symbolsWithRow: (session: string) => Promise<Set<string>>;
  insertMemberDays: (rows: SectorBreadthMemberDayRecord[]) => Promise<number>; // batches of 500, DO NOTHING
  countCells: (input: { sessions: string[]; launchSession: string }) =>
    Promise<Array<{ sector: string; session: string; members: number; eligible: number; above: number }>>;
}>;
```

  `countCells` is one SQL statement: the 65 calendar sessions arrive as one date-array parameter (`unnest`); the population join applies the [Metric](#metric) rule; it groups by sector and session. `Repositories` gains `sectorBreadth?: SectorBreadthRepository`; `repositories.test.ts` lists `"sectorBreadth"` after `"sectorRotation"`; the integration test's primary-key map gains the three tables. Repository tests use the chainable query double of `packages/db/src/server/sector-rotation.test.ts` and assert the SQL text of `countCells` with `PgDialect`.

- **Gate**: `pnpm exec vitest run packages/db/src/server/sector-breadth.test.ts packages/db/src/server/repositories.test.ts packages/api/src/sector-breadth.contract.test.ts`, `bun run check`; integration: `bun run db:test:up && bun run test:integration`.

### Phase 4: Server procedures and access

#### 4.1 `packages/api/src/server/sector-breadth.ts` (Create), `packages/api/src/sector-breadth-server.test.ts` (Create), `packages/api/src/server/router.ts` (Modify)

- **Proposed Changes**: Both procedures use `.use(requireOperator)`. `collect` throws `FORBIDDEN` when `context.agentApiKeyPresented !== true` (the `sectorRotation.collect` pattern). A missing repository gives `STORAGE_ERROR` (`repositoryFor` pattern). `collect` runs the membership step, then the budgeted fetch loop (concurrency 4, breaker, `fillFromQuote: false`, `userAgent: researchUserAgent("sector-breadth")`), inserts rows after each batch of 20 finished members, then records the run. `calendar` builds the 65 sessions, calls `countCells`, applies `cellOf`, `asOf` and `freshnessOf`, and maps the status row. Test seam `setSectorBreadthOptionsForTesting({ fetch, now })`. Tests: access (session `FORBIDDEN` for collect, read key allowed for calendar), every membership outcome (first list, kept, accepted, rejected budget, rejected rows, failed with and without a stored list, pinned override with matching and other revision), the daily read rule, partial by budget, throttled on 429 and on 3 timeouts, a member without a final bar for T, `NOT_FOUND`, every freshness state, and the summary text.

#### 4.2 `packages/api/src/server/handler.ts`, `packages/api/src/server/operator-access.ts`, `packages/api/src/agent-api-keys.test.ts`, `packages/api/src/agent-viewer.test.ts` (Modify)

- **Proposed Changes**: `AGENT_API_KEY_PROCEDURE_PATHS` gains `sectorBreadth.calendar` and `sectorBreadth.collect`; `AGENT_API_KEY_READ_PROCEDURES` gains `sectorBreadth.calendar` only; the key test asserts both sets; `REVIEWED_READS` gains `"sectorBreadth.calendar"` in alphabetical order.

#### 4.3 `packages/api/openapi.json` (Generated)

- **Proposed Changes**: `bun run openapi:generate`; `bun run openapi:check` passes and the diff adds only `sectorBreadth` paths and schemas.

#### 4.4 `packages/api/src/server/sector-breadth.boundaries.test.ts` (Create)

- **Proposed Changes**: Follows `packages/api/src/server/market-notes.boundaries.test.ts` (direct imports, `FORBIDDEN_IMPORT` style regex `/sector-breadth/u`). Sources that must not import breadth: `packages/api/src/strategy-dsl.ts`, `packages/api/src/strategy-dsl-compile.ts`, `packages/api/src/server/sector-quadrant-series.ts`, `packages/api/src/signal-alerts.ts`, `packages/api/src/server/signal-alerts.ts`, `packages/api/src/price-alerts.ts`, `packages/api/src/server/price-alerts.ts`, `packages/api/src/server/price-alerts-ntfy.ts` and every file matching `packages/api/src/**/autopilot*.ts`. Reverse direction: `sector-breadth.ts`, `server/sector-breadth.ts` and `contracts/sector-breadth.ts` import no module whose path contains `order`, `broker`, `arming`, `autopilot` or `execution`.
- **Gate**: `pnpm exec vitest run packages/api/src/sector-breadth-server.test.ts packages/api/src/server/sector-breadth.boundaries.test.ts packages/api/src/agent-api-keys.test.ts packages/api/src/agent-viewer.test.ts packages/api/src/status-language.test.ts`, `bun run openapi:check`, `bun run check`.

### Phase 5: Scheduler

#### 5.1 `scripts/sector-rotation/tick.ts`, `scripts/sector-rotation/tick.test.ts`, `scripts/vertex-sector-rotation-tick.ts` (Modify)

- **Proposed Changes**: `SectorRotationTickIo` gains an optional `now?: () => number` (default `Date.now`; the entry file passes nothing). `callApi(io, api, procedure, input, signal?, namespace = "sectorRotation")`. Control flow: record `start = now()`; run the existing collect and chat steps inside their own `try` and keep their exit code; then, unless `--dry-run` or `VERTEX_SECTOR_BREADTH=off`, compute `budgetMs` (rule in [Budget](#budget-and-throttling)) and call `sectorBreadth/collect` with `AbortSignal.timeout(budgetMs + 30 000)`; parse `{ json: { status, targetSession, requested, fetched, failed, throttled, timeouts, notReached, rowsInserted, membership: { status, reason } } }` with Zod; print `sector breadth: <json of those fields>`; on any error print `sector breadth: warning: <message>` to stderr; return the collect exit code. Tests: skipped (dry run, off switch, under 60 s), success, HTTP 404, abort timeout, bad shape, collect failed then breadth still runs, exit code unchanged in every case.
- **Gate**: `pnpm exec vitest run scripts/sector-rotation/tick.test.ts infra/sector-rotation/quantvps/install.test.ts`.
- `infra/sector-rotation/quantvps/*`: no change (`install.test.ts` asserts only directives; the off switch is an operator-local override).

### Phase 6: Web

#### 6.1 `apps/web/src/features/sector-breadth/view-model.ts` (Create), `apps/web/src/features/sector-breadth/view-model.test.ts` (Create)

- **Proposed Changes**:

```ts
export const SECTOR_BREADTH_BANDS = [
  { min: 0,  maxExclusive: 20,  token: "--color-destructive", mix: 45, label: "0 to 19%" },
  { min: 20, maxExclusive: 40,  token: "--color-warning",     mix: 40, label: "20 to 39%" },
  { min: 40, maxExclusive: 60,  token: "--color-muted-foreground", mix: 18, label: "40 to 59%" },
  { min: 60, maxExclusive: 80,  token: "--color-success",     mix: 28, label: "60 to 79%" },
  { min: 80, maxExclusive: 101, token: "--color-success",     mix: 45, label: "80 to 100%" },
] as const;
export const bandOf = (value: number): (typeof SECTOR_BREADTH_BANDS)[number];
export const bandFill = (band: SectorBreadthBand): string;  // `color-mix(in oklab, var(<token>) <mix>%, transparent)`
export const cellText = (sectorName: string, cell: Cell): string;   // aria-label and title
export const monthSpans = (sessions: readonly string[]): { label: string; span: number }[];
export const sessionRows = (calendar: SectorBreadthCalendar, session: string): SessionRow[];
export const freshnessBadge = (calendar: SectorBreadthCalendar): { label: string; tone: "success" | "neutral" | "warning" };
export const footerText = (calendar: SectorBreadthCalendar): string;
```

  Texts: `ok` "Technology, 2026-11-28: 64% above the 20-day average (49 of 76 eligible, 76 members)"; `low-coverage` "Energy, 2026-11-28: not enough prices, 17 of 21 members (needs 19)"; `no-data` "Energy, 2026-11-28: no stored prices". Tests: each band edge (19, 20, 39, 40, 59, 60, 79, 80, 100), each cell text, month spans across a year end, every badge, the footer with and without a rejected last check, and before and after the launch session.

#### 6.2 `apps/web/src/components/portal/sector-rotation/sector-breadth-calendar.tsx` (Create), `apps/web/src/components/portal/sector-rotation/sector-breadth-calendar.test.tsx` (Create), `apps/web/src/components/portal/sector-rotation/sector-breadth-client.ts` (Create), `apps/web/src/components/portal/sector-rotation/sector-breadth-calendar.test.tsx` (client tests included) (Create)

- **Proposed Changes**: `SectorBreadthGateway { calendar(): Promise<SectorBreadthCalendar> }` and `createBrowserSectorBreadthGateway()` (calls `sectorBreadth.calendar` through `createApiClient`). The card `SectorBreadthCalendarCard` from [The card](#the-card) takes an optional `gateway` (default `createBrowserSectorBreadthGateway()`, built in the card): states loading (fixed-height skeleton), error (inline message with a "Try again" button), not yet collected (`isNotYetCollected`: "No breadth data stored yet. The scheduler stores it after the US close.", a status line, not `role="alert"`), and ready. Tests (the client tests are in the card test): each state, a gap cell, the legend, the session picker, the scroll-to-newest effect (`scrollLeft` set to `scrollWidth`), the badge and the footer.

#### 6.3 `apps/web/src/components/portal/sector-rotation/sector-rotation-workspace.tsx`, `sector-rotation-workspace.test.tsx`, `sector-rotation-test-fixtures.ts`, `apps/web/src/lab/entries/lenses.tsx`, `apps/web/src/lab/entries/lenses.test.tsx`, `apps/web/src/lab/fixtures/lenses.ts`, `apps/web/src/status-language-allowlist.ts` (Modify)

- **Proposed Changes**: The workspace takes an optional `breadthGateway?: SectorBreadthGateway` and renders `<SectorBreadthCalendarCard gateway={breadthGateway} />` after the map panel; when it is absent the card builds the browser gateway. The workspace test passes a fake gateway that never resolves, so the card stays in its loading state; there is no separate calendar fixture in `sector-rotation-test-fixtures.ts`. The lab entry passes `labSectorBreadthGateway` built on `labSectorBreadthCalendar()`. The web allowlist changes only if a new text matches the scanner; the card texts above avoid dashes and "unknown".

#### 6.4 `tests/e2e/sector-rotation.spec.ts`, `tests/e2e/helpers/database.ts` (Modify)

- **Proposed Changes**: The seed adds 11 members (one per sector, launch session = the first seeded date), member-day rows for the seeded sessions and a status row. The spec checks the card heading, the legend and one cell's aria-label; existing alert assertions are scoped to the rotation map region.
- **Gate**: `pnpm exec vitest run apps/web/src/features/sector-breadth apps/web/src/components/portal/sector-rotation/sector-breadth-calendar.test.tsx apps/web/src/components/portal/sector-rotation-workspace.test.tsx apps/web/src/lab apps/web/src/status-language.test.ts`, `bun run check`.

### Phase 7: Documentation

#### 7.1 `docs/vertex-rebuild/sector-rotation.md`, `CHANGELOG.md` (Modify)

- **Proposed Changes**: A "Sector breadth" section: formula and population rule, coverage rule, sources and gates, schedule and budget, off switch (`systemctl edit` override), membership override (`acceptMembershipChanges.revisionId`), manual SQL repair, `VERTEX_RESEARCH_CONTACT_EMAIL`, rows in the Parts table and the Procedures and access table, rollback. Changelog: "Sector rotation page: sector breadth heat calendar (share of S&P 500 members above their 20-day average, 11 sectors by 65 sessions)."
- **Gate**: `bun run verify:prepush`.

### Verification Plan

- **Build and static checks**: `bun run check`; `bun run verify:prepush` (format, lint, typecheck, docs, OpenAPI, unit, contract and operations tests).
- **Coverage**: 100% on every new non-test TypeScript source file; the per-file gate of `bun run verify:coverage` (run by CI) enforces it for files outside `scripts/ci/coverage-baseline.json`.
- **Integration**: `bun run db:test:up && bun run test:integration` applies the migration to an isolated Postgres.
- **Real data (hand check)**: after deploy, one `sectorBreadth.collect` call with the write key (the first run writes the 65 calendar sessions). Choose 2 sectors and 2 sessions: one before and one on or after the launch session. For each, run the population query by hand on `sector_breadth_member_days` and `sector_breadth_members`. Pass: `above`, `eligible` and `members` equal the page's counts and the value equals `Math.round(100 × above ÷ eligible)`. For the backfilled session, recompute SMA20 for 3 members from their stored closes; pass: equal within 1e-9.
- **Browser**: headless Chrome on the rig against the deployed page, dark mode, 375, 768 and 1440 px. Pass: 65 columns; the newest column visible after load; no horizontal page overflow; legend and footer present; one gap cell (if any) has its aria-label; light and dark text on every band readable by a manual check recorded in the job receipt.

--------------------------------------------------------------------------------

Drafted with EGM.
