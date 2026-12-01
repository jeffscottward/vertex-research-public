# Stage 6: comprehension test (egm-comprehension)

## What this proposes

The design adds a "Sector breadth heat calendar" card to `/sector-rotation`, under the rotation map. The card is a grid of 11 GICS sectors by the newest 65 NYSE sessions. Each cell shows the percentage of that sector's S&P 500 members whose daily close is above their own 20-session SMA. A cell shows a number only when at least 90% of the sector's members have a usable SMA; otherwise it shows "—" with a dashed outline. The header shows the data date, a freshness badge (`current`, `pending`, `stale`) and the membership date.

To feed it, the existing sector-rotation scheduler tick on QuantVPS gets one more step. That step calls a new server procedure, `sectorBreadth.collect`, after the existing collect has finished. It runs on a time budget and can never change the tick's exit code. The procedure:

1. Refreshes the S&P 500 member list from Wikipedia at most once a day, behind sanity gates.
2. Fetches Yahoo daily closes for members that have no row yet for the target session.
3. Writes insert-once per-member-per-session rows (close, SMA20, above).
4. Recomputes per-sector count rows.

The page reads those counts through `sectorBreadth.calendar`. Breadth is display-only, and a boundary test stops strategy or alert code from importing it.

## How the existing system works, per this document

`/sector-rotation` shows 11 sector ETFs against SPY. Its data comes from a QuantVPS systemd timer (16:50 and 18:40 ET) that runs `scripts/sector-rotation/tick.ts`. That script calls `sectorRotation.collect`, which apparently uses IBKR and Yahoo, and then delivers alerts. The tick's exit code reflects that collect.

Yahoo daily bars are fetched by `fetchDailyBars` inside `sector-rotation.ts`, which drops the still-open bar. NYSE trading days and close times come from `nyse-calendar.ts`. Bounded JSON fetches go through `fetchBoundedJson` in `research-lenses.ts`.

Vertex stores no per-stock closes for index members today. There is a separate "rig" job that computes a rotation matrix into JSON files, which an "owner rule 13" forbids reusing as a data path. Procedures are oRPC contracts reachable by browser sessions and by agent API keys, which come in read and write variants.

---

### Point-in-time history contradicts how points are recomputed after membership changes - Severity: Blocker

- **Reviewer Lens**: Comprehension Goldfish, internal consistency.

- **Affected Scope**: Lines 104, 125–128 (Metric), 135 ("Why rows are frozen"), 178 (`backfill`), 257 (Alternative D's rejection reason).
- **Discrepancy Description**: The document presents frozen rows and point-in-time history as a key property; it rejects Alternative D because "past cells change silently after every membership change". A careful reader cannot reconcile that with the mechanics as written:
  - **Members uses today's list.** `members` = "active members of s when the point is computed" (line 125), while `eligible`/`above` count all stored rows for (s, d), whatever the member's current status.
  - **New members rewrite history.** A newly added member gets a `6mo` fetch (line 141). Its rows are inserted for about 100 past sessions, and step (e) then recomputes the points for every session that got new rows (line 104). Past cells therefore change after a membership change, which is the behaviour the design rejected.
  - **Counts can contradict.** A removed member's old rows still count toward `eligible`, while `members` drops it. After one add plus one remove, a past cell can read "22 of 22 eligible; 21 members". No check constraint (line 177) relates `eligible` to `members`.
  - **The backfill label becomes wrong.** Those rewritten past sessions become `backfill`, so the card's label "member list of <launch date> applied" (line 178) becomes false: the list applied is today's, not the launch list.
- **Rationale & Recommendation**: I could not paraphrase what a past cell means after a quarterly rebalance. Say explicitly:
  - whether rows are written for sessions before a member's `first_seen_on`;
  - whether removed members' rows still count;
  - whether past points are ever recomputed, and if so with which `members` value;
  - what `backfill` means for rows written after launch.

  If past cells may change, drop the "no point-in-time history" argument against Alternative D, or qualify it.

### Membership daily gate references a column that does not exist - Severity: Major

- **Reviewer Lens**: Comprehension Goldfish, definition consistency.
- **Affected Scope**: Line 156 (membership read rule) against line 172 (`sector_breadth_membership` columns) and line 162 ("the fetch time").
- **Discrepancy Description**:
  - **The column is missing.** The once-per-day rule keys on "the stored `fetched_at`", but the membership table has no `fetched_at`; it has `accepted_at` and `last_attempt_at`. `fetched_at` exists only on `sector_breadth_member_days`.
  - **The stored field is unnamed.** Line 162 says "the fetch time" is recorded but not which column holds it.
  - **The retry rule is unclear.** A reader cannot tell whether a rejected or failed fetch at 16:50 is retried at 18:40 the same day. That depends on which timestamp the gate reads.
- **Rationale & Recommendation**: Name the exact column the daily gate reads. State whether failed or rejected attempts block a same-day retry.

### "Structure-only move" also renames the function and changes its result type - Severity: Major

- **Reviewer Lens**: Comprehension Goldfish, internal consistency.

- **Affected Scope**: Line 224 (Shared Yahoo daily closes) against lines 302–304 (Detailed item 1).
- **Discrepancy Description**: The Feature section says `fetchDailyBars` "moves" in a structure-only commit. Detailed item 1 instead:
  - renames it to `fetchYahooDailyCloses`;
  - changes its signature to an options object;
  - adds `status?: number` to `BarsResult` failures;
  - moves `displayName` (a sector-name helper) into a Yahoo module.

  None of these is structure-only.
- **Rationale & Recommendation**: Reconcile the two sections. Either split the change into a pure move commit and a follow-up behaviour commit, or drop "structure-only". Say why `displayName` belongs in a Yahoo-closes module.

### Unclear which error carries the Yahoo HTTP status for the circuit breaker - Severity: Major

- **Reviewer Lens**: Comprehension Goldfish, vague explanation.
- **Affected Scope**: Line 148 (circuit breaker), lines 304 and 309 (Detailed items 1 and 2).
- **Discrepancy Description**: The circuit breaker reacts to Yahoo 429/403 answers. Item 1 adds `status` to `BarsResult` for Yahoo. Item 2 also adds `status` to `ResearchLensError`, "so the breadth circuit breaker does not parse message text". The document never says whether Yahoo fetches go through `fetchBoundedJson`/`ResearchLensError`, or whether that error is only used for the MediaWiki fetch. A reader cannot tell which of the two status fields the breaker reads, or why both are needed.
- **Rationale & Recommendation**: State which call path the breaker inspects. Say what each `status` field is used for.

### Frozen rows with a null SMA20 can leave a cell unknown permanently - Severity: Major

- **Reviewer Lens**: Comprehension Goldfish, assumed knowledge and hand-waving.
- **Affected Scope**: Line 141 ("`1mo` (about 21 sessions, enough for SMA20 of the newest 2 sessions)"), line 119 (null SMA with fewer than 20 closes), line 139 (member is due only when it has no row for `T`).
- **Discrepancy Description**:
  - **"About 21" may be too few.** A calendar month with holidays (for example late November) can hold 19–20 sessions. That is not enough for an SMA20 on `T`.
  - **The null row is permanent.** The `T` row would be written with `sma20 = null`. It is insert-once, and the member is no longer "due" because it has a row for `T`.
  - **The cell may stay unknown.** The document does not say whether such a member is ever refetched. If it is not, the cell could stay low-coverage forever.
- **Rationale & Recommendation**:
  - Replace "about 21" with a guaranteed condition, such as a minimum number of closes, or fall back to a longer range.

  - Say whether a row with a null SMA counts as "done" for the due-member rule.

### "Recomputed by hand from stored rows" holds only partly - Severity: Major

- **Reviewer Lens**: Comprehension Goldfish, assumed knowledge.
- **Affected Scope**: Line 31 (Goal 4), line 135, line 398 (Verification: "and SMA20 from the stored closes for backfilled sessions").
- **Discrepancy Description**:
  - **Only counts are rebuildable for live sessions.** Goal 4 says a cell's value can be recomputed by hand from stored rows. The verification plan limits SMA20 recomputation to backfilled sessions without saying why.
  - **The reason is implicit.** A reader must work it out from line 135: for live sessions, the stored closes of earlier sessions came from older fetches with different adjustment bases. For those sessions only `above`/`eligible`/value can be rebuilt from rows, not the SMA itself.
- **Rationale & Recommendation**: State this limit in Goal 4 or in the frozen-rows section, so the acceptance hand check is not misread as a full SMA20 audit.

### `current` freshness does not mean the session is covered - Severity: Major

- **Reviewer Lens**: Comprehension Goldfish, vague explanation.
- **Affected Scope**: Line 193 (`asOf` = "newest session with any point"), line 208 (freshness rule), CUJ 1 (lines 59–63).
- **Discrepancy Description**:
  - **One point is enough.** `asOf` advances as soon as any sector has a point for `T`. A throttled or partial run that reached only a handful of members therefore produces `current`, even if most cells for `T` are "—".
  - **CUJ 1 implies more.** CUJ 1 makes `current` look like full coverage (its Given requires ≥90% of every sector). The contract does not require that.
- **Rationale & Recommendation**: Define what `current` promises. Either `T` exists, or `T` exists with coverage. Add a CUJ for a partial or throttled run so the expected badge is unambiguous.

### Unexplained times and numbers in CUJs and the budget - Severity: Nit

- **Reviewer Lens**: Comprehension Goldfish, assumed knowledge.
- **Affected Scope**: Line 62 ("after 19:30"), line 150 ("540 s"), line 368 (`TimeoutStartSec=600`).
- **Discrepancy Description**:
  - **19:30 is derived but not explained.** 19:30 comes from 16:00 close + 30 min + the 3 h pending window (line 208). The derivation is not stated, and once `T` is stored the badge is `current` at any time, so the 19:30 condition in CUJ 1 looks arbitrary.
  - **540 s is unexplained in the Feature range.** Its origin (the unit's 600 s start timeout minus a 60 s margin) appears only implicitly, in Detailed item 13.
  - **The tick's HTTP timeout is unstated.** The document does not say how it relates to `budgetMs`. The server finishes in-flight requests and stores after the budget runs out, so the client must wait longer than `budgetMs`.

- **Rationale & Recommendation**:
  - Show the 19:30 derivation, or remove the 19:30 condition from CUJ 1.
  - Tie 540 s to `TimeoutStartSec`.
  - State the tick's request timeout.

### Overloaded word "session" - Severity: Nit

- **Reviewer Lens**: Comprehension Goldfish, terminology.
- **Affected Scope**: Line 131 ("A session is a date…"), lines 184–187 (procedure table column "Session operator"), line 275 ("sessions get `FORBIDDEN`"), line 17 ("once per session").
- **Discrepancy Description**: "Session" means an NYSE trading day almost everywhere. In the procedures table and the NFRs it means a logged-in browser user. Line 17's "reads once per session" is also imprecise: there are two runs per day, and membership is read once per day.
- **Rationale & Recommendation**: Use "operator (browser login)" for the auth column. Keep "session" for trading days only.

### Project-specific terms used without definition or link - Severity: Nit

- **Reviewer Lens**: Comprehension Goldfish, undefined terms.
- **Affected Scope**: "QuantVPS" (lines 73, 94); "rig" (lines 241, 244, 399); "owner rule 13" (line 244); "Autopilot" (line 37); "research screen", "QuantConnect idea ports" (line 22); "job channel", "owner-type questions" (line 47); "agent API key", "read or write key" (lines 184–187); "the runbook" (line 165); "workspace order" (line 200); "IBKR budget" of collect (line 150).
- **Discrepancy Description**: None of these is defined inline or linked. Two of them carry design weight:
  - "owner rule 13" is a stated reason for rejecting Alternative A.
  - "the runbook" is the only place the membership override procedure is documented.
- **Rationale & Recommendation**: Add one-line definitions or links. A glossary under Overview would cover most of them. Link the runbook, which is apparently the "Sector breadth" section planned for `sector-rotation.md` in item 18.

### Naming and wording drift - Severity: Nit

- **Reviewer Lens**: Comprehension Goldfish, consistency.
- **Affected Scope**: Lines 63/198 against 160/176; line 69 against line 126; line 364 against line 46; lines 178 and 236.
- **Discrepancy Description**:
  - **Sector names.** The GICS name is "Information Technology", but the contract and CUJ show "Technology". The source of the display name is not stated.
  - **"Have prices" against "eligible".** The CUJ 2 title says "17 of 21 members have prices". Eligibility means "SMA20 not null", so a member with prices but fewer than 20 closes is not eligible.

  - **Two names for one step.** The tick plan says "after the collect and chat step", while the decision table says "after alert delivery". Line 364 adds that breadth runs "even when collect failed", which the data-flow diagram does not show.
  - **Two backfill wordings.** "Member list of <launch date> applied" (line 178) and "Sessions before <first live session> use the member list of that date" (line 236) refer to different dates. In line 236, "that date" is ambiguous.
- **Rationale & Recommendation**: Use one sector-name rule, one eligibility wording, one name for the alert/chat step, and one backfill sentence.

### Test cases and constants named without explanation - Severity: Nit

- **Reviewer Lens**: Comprehension Goldfish, vague explanation.
- **Affected Scope**: Line 320 ("the EMCOR-style inline row"), line 359 (`sector-quadrant-series.ts` in the boundary test), line 180 ("about 54 000 member-day rows").
- **Discrepancy Description**:
  - **"EMCOR-style inline row"** is a parser edge case that a new implementer cannot reproduce from the text.
  - **`sector-quadrant-series.ts`** appears in the boundary list, but the Non-Goals mention only the strategy DSL and alert modules.
  - **54 000 rows** matches only if the first 19 warm-up sessions of a `6mo` fetch, which have a null SMA, are not written. Line 119 implies they are written with null, which would give about 63 000 rows.
- **Rationale & Recommendation**:
  - Describe the EMCOR row shape.
  - Say why the quadrant series is guarded.
  - State whether rows with a null SMA are stored for warm-up sessions.

### "At least 60" against a fixed 65 sessions - Severity: Nit

- **Reviewer Lens**: Comprehension Goldfish, consistency.
- **Affected Scope**: Line 15, line 28 (Goal 1), line 36 (65 is a constant).
- **Discrepancy Description**: The session count is a fixed constant (65), yet the Overview and Goal 1 say "at least 60" without saying when fewer than 65 columns appear. The `6mo` backfill yields about 100 or more eligible sessions.
- **Rationale & Recommendation**: State the condition under which fewer than 65 columns appear, or drop "at least 60".
