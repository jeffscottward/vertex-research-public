# Stage 8: intermediate zoom out (egm-zoom-out)

## Stage 8: Intermediate Zoom Out of `design.md` (Skeptical Architect, REVIEW mode)

The objective is clear, so context is sufficient. The design passes the Zoom-Out Standard on root focus and project fit: it uses Postgres instead of JSON (AGENTS.md rule 13), adds no new unit or timer, keeps breadth out of strategy and alert code, and fixes SMA20, 65 sessions and the S&P 500 as constants.

Stages 5–7 raised two Blockers:

- Point-in-time history gets rewritten after a membership change.
- Insert-once rows freeze a bad first write.

They also proposed about 30 mitigations. Many of those would build more than the two Blockers need. This review sorts the mitigations into needed and over-built, and names the smallest set of edits that clears both Blockers.

I checked these claims in the code:

- `fetchDailyBars` fills an empty close from `meta.regularMarketPrice`, and drops the newest bar while `quoted < opened + 6.5 h` (`sector-rotation.ts:186–194`). Both are confirmed.
- Yahoo calls go through `fetchBoundedJson`. It sends every non-200 status other than 404/502/503/504 to `UPSTREAM_ERROR` and gives only a message (`research-lenses.ts:124–147`). Confirmed.
- These helpers exist: `isNyseTradingDay`, `previousNyseTradingDay`, `nyseCloseMinute` (`nyse-calendar.ts`); `nyseSessionsBehind` (`price-freshness.ts:108`); `sectorEtfFor` (`pick-list-screen.ts:201`).
- The tick already bounds its side requests with `AbortSignal.timeout(SIDE_REQUEST_TIMEOUT_MS)` (`tick.ts:85,162,187`), so a bound for the breadth call can follow the same pattern.

---

### Blocker 1 needs one population rule, not membership intervals or sealing - Severity: Blocker

- **Reviewer Lens:** Skeptical Architect. Root Problem Focus and YAGNI, applied to the fixes proposed for the history-rewrite Blocker (zoom-out Blocker, comprehension Blocker, critic and catalyst Majors).
- **Affected Scope:** Data flow step e (L104); Metric (L125–128); Storage, `sector_breadth_members` (L171) and the `backfill` rule (L178); Alternative D (L263).
- **Discrepancy Description:**
  - The root cause is the definition at L125–126: `members` is today's active list, while `eligible` and `above` count every stored row for (s, d). Every symptom follows from it:
    - past cells are rewritten after an index addition;
    - `eligible > members` becomes possible;

    - the `backfill` label is wrong for post-launch sessions.
  - The fixes proposed so far go further than this root cause needs:
    - A `valid_from`/`valid_to` interval table, or a fifth table (catalyst). Over-built: `first_seen_on` and `last_seen_on` already store the one interval per member the rule needs.
    - Hot/sealed session segmentation (catalyst). Over-built: once the population is defined by session, a later insert can only add rows from members of that session. That is a coverage repair, not a rewrite, so nothing needs sealing. Sealing would also freeze cells as low-coverage for good, which is a new defect.
    - Writing rows only from `first_seen_on` onward (zoom-out, critic). This is optional storage hygiene, because the read-side population rule already excludes those rows. Pick one place for the rule. The read side is the one that must exist.
- **Rationale & Recommendation:** Make one change to the Metric section, then remove what it makes unnecessary:
  1. **Population.** `population(s, d)` = members of `s` with `effective_from ≤ d` and (`active` or `last_seen_on ≥ d`).
     - `effective_from` = `first_seen_on`.
     - Members of the first accepted list are the exception: their `effective_from` is unbounded, so they cover the launch backfill.
     - `members`, `eligible` and `above` count only rows of this population.
     - State one accepted limitation: a symbol removed and later re-added appears as a member during its gap.
  2. **Backfill.** Define `backfill(d)` as `d < launch session`, where the launch session is the minimum `first_seen_on`. It is derived, so drop the `backfill` columns from both tables and delete the "two newest sessions of that fetch" rule.
  3. **Check constraint.** Add `eligible ≤ members` if counts stay stored (see the stored-counts finding below).
  4. **Alternative D and the "History" decision row.** Keep them. They are now true.

### Blocker 2 needs three write-time rules, not a provisional/final state machine - Severity: Blocker

- **Reviewer Lens:** Skeptical Architect. Workarounds vs Structural Fixes, applied to the insert-once Blocker (critic Blocker, catalyst Major, comprehension Major).
- **Affected Scope:** Why rows are frozen (L133–135); Target session and fetch range (L139–143); Storage (L173, L179); Detailed items 1 and 3 (`fetchRangeFor`).
- **Discrepancy Description:** Three different defects become permanent through insert-once:
  - **Quote-filled closes.** The shared fetch fills an empty newest close from the live quote. The 16:50 run can therefore freeze a price that is not a close, which also breaks the "never mixed" claim at L116.
  - **Short windows.** A `1mo` range can return 20 bars, which gives a null `sma20` that is frozen for good.
  - **No repair path.** Nothing can fix a bad row after it is written.

  The proposed fixes are larger than these defects need:
  - **A `provisional`/`final` flag with one allowed overwrite (critic, catalyst).** Over-built: it needs a conditional upsert, a state per row and boundary tests. Not writing the row at all gives the same result, because a member with no row for `T` stays due and the 18:40 run or the next session fetches it again.

  - **A write-key `collect` option to refetch named symbols, plus a `DELETE` grant (critic).** Over-built for a research display.
  - **A one-way upgrade from null `sma20` (catalyst).** This is a second write path on an insert-once table.
- **Rationale & Recommendation:** Clear the Blocker with three rules and one restatement:
  1. **No quote fills.** The shared Yahoo function gets a flag to turn off the quote fill; breadth uses it. A bar without a chart close produces no row, and the member stays due.
  2. **No null-SMA rows.**
     - Write a row only when `sma20` is defined. `sma20` and `above` become `NOT NULL`.
     - A member with fewer than 20 closes (a spin-off) produces no row and is retried each run. That costs a handful of requests.
     - This also corrects the size estimate: about 54k rows, as the comprehension and critic reports noted.
  3. **One fixed fetch range.** Use one range for every fetch: `6mo`, or `3mo` if payload size matters. This deletes the `1mo`/`6mo` branch, `fetchRangeFor` and the whole class of short-window bugs, and a gap shorter than the range repairs itself.
  4. **Restate the limitation in "Why rows are frozen".** The first non-empty chart close is kept, and later Yahoo corrections are not picked up. Manual repair is a documented SQL delete under the database owner role, after which the next run refills the row. This goes in the runbook, not the API.

### Stored sector counts are a cache that causes two of the defects - Severity: Major

- **Reviewer Lens:** Skeptical Architect. Premature Optimization and Minimalist Data Flow.
- **Affected Scope:** Data flow step e (L104); Storage, `sector_breadth_points` (L174); Read cost (L277); Detailed items 3 (`sectorPoint`), 5, 6 and 7 (`upsertPoints`, `listPoints`, `latestSessions`).
- **Discrepancy Description:**
  - The points table and its "recompute touched sessions" step cause the critic's Major (an interrupted call leaves points stale for good, and overlapping calls race) and half of Blocker 1.
  - The critic's fix is to recompute all 715 window points on each call and add an advisory lock. That works, but it turns the table into a cache of 715 rows that has to be refreshed on every call.
  - The display reads at most about 65 × 503 ≈ 33k rows, which one indexed `GROUP BY` handles in milliseconds for one operator. No bottleneck has been shown.
  - `sector_rotation_points` is a precedent, but that table stores multi-step derived series. A breadth point is a plain count.
- **Rationale & Recommendation:**
  - Preferred: drop `sector_breadth_points`. Have `calendar` compute counts with one grouped query over `sector_breadth_member_days` joined to the population rule.
  - This removes a table, step e, three repository methods, the race and the advisory-lock proposal, and the Goal 4 hand check becomes the same query.
  - Acceptable fallback: keep the table, but recompute the whole 65-session window on every call from rows only. Do not add an advisory lock in either case: insert-once rows are idempotent, and membership acceptance is a single transaction.

### Calendar columns and `current` freshness: take the cheap fix - Severity: Major

- **Reviewer Lens:** Skeptical Architect. Leverage Existing.
- **Affected Scope:** `calendar` output (L193–197); freshness rule (L208); the `missing` cell rule (L209).
- **Discrepancy Description:** Two findings from the prior stages are both needed, and both are small:
  - Columns built from stored data hide sessions that have no data at all.
  - `current` is reached as soon as any single point exists.

  Two of the proposed additions go too far:
  - A new `partial` freshness state, or the critic's per-cell reason enum (Yahoo failure, new member, skipped run). Over-built: a per-cell reason requires recording a failure for each member. Coverage counts plus the run-level state already explain a cell.
  - A new CUJ for "a hole mid-window". Adding a sentence to CUJ 3 is enough.
- **Rationale & Recommendation:**
  - Generate the 65 columns from `isNyseTradingDay`/`previousNyseTradingDay`, ending at `T`.
  - Define `asOf` as the newest session where all 11 cells are `ok`. A partial `T` then shows `pending` or `stale` while its cells still render.
  - `targetSession` and `freshnessOf` should be thin wrappers over `nyse-calendar.ts` and `nyseSessionsBehind`.
  - Anchor `pending` to the last scheduler slot, for example 19:30 ET, instead of close + 3 h. This also fixes the early-close stale window the critic found.

### The early-close drop rule is a real bug, so fix it in the shared module - Severity: Major

- **Reviewer Lens:** Skeptical Architect. Workarounds vs Structural Fixes, and Right Placement.
- **Affected Scope:** Shared Yahoo daily closes (L222–224); L142; Detailed item 1 (L301–304).
- **Discrepancy Description:**
  - The critic's claim is confirmed: `quoted < opened + REGULAR_SESSION_SECONDS` drops the final bar on 13:00 early closes all evening. Sector rotation already has this bug.
  - Detailed item 1 renames the function, changes its signature, adds `status` and moves `displayName`, yet the Technical Plan calls it "structure-only" (comprehension Major).
- **Rationale & Recommendation:**
  - Fix the bug at the root: base the drop rule on `nyseCloseMinute`. Do not add a breadth-specific workaround.
  - Split the work into two commits:
    1. a pure move;

    2. a behaviour commit with the early-close rule, the quote-fill flag from Blocker 2 and the typed failure status.
  - Leave `displayName` in `sector-rotation.ts`; it is a sector-label helper, not a Yahoo concern.
  - Do not merge `pick-lists.ts`' `fetchDailyOhlcv` now. Name it in the design as a known second Yahoo fetcher.

### Throttle handling: widen the breaker, defer the process-wide cool-down - Severity: Major

- **Reviewer Lens:** Skeptical Architect. YAGNI against a real shared-IP risk.
- **Affected Scope:** Circuit breaker (L149); Detailed items 1–2 (L304, L309); Future Improvements (L291).
- **Discrepancy Description:**
  - **Needed (critic):** the breaker cannot see a 429 or 403 today, because the status is lost in `ResearchLensError`. It also ignores consent redirects, non-JSON answers and runs of timeouts.
  - **Over-built for this change (catalyst):** a process-wide "Yahoo cool-down" variable.
    - It is global mutable state inside a generic helper (`fetchBoundedJson` serves non-Yahoo lenses too).
    - It changes what other consumers do.
    - It misses `pick-lists.ts`, which has its own fetcher.
    - It is the deferred process-wide budget under another name.
- **Rationale & Recommendation:**
  - Add `status` to `ResearchLensError` (item 2), and map it to a small typed failure kind in the shared closes function (item 1). Say that the breaker reads only that kind. The comprehension report asked which `status` field the breaker uses.
  - Trip the breaker on 429/403, 3xx, non-JSON, or 3 consecutive timeouts or 5xx.
  - Name the shared-IP risk in a short risks table, and leave the cool-down in Future Improvements.

### Tick bound: needed, and it follows an existing pattern - Severity: Major

- **Reviewer Lens:** Skeptical Architect. Pattern Consistency.
- **Affected Scope:** Budget (L150); Detailed item 12 (L361–364).
- **Discrepancy Description:**
  - Breadth's HTTP call has no client-side bound. A server hang would let systemd kill the unit at 600 s, which breaks Goal 5 in substance.
  - The data-flow diagram does not show that breadth runs even when collect failed; only item 12 says so.

  - Running breadth concurrently with collect (catalyst Nit) adds interleaved logs and overlapping Yahoo load to fix a coupling that rarely bites.
- **Rationale & Recommendation:**
  - Wrap the breadth call in `AbortSignal.timeout(budget + margin)` sized to fit inside `TimeoutStartSec=600`, in the same way as the existing `SIDE_REQUEST_TIMEOUT_MS` calls.
  - Catch every error, log it and continue.
  - Show "runs whether or not step 1 succeeded" in the diagram.
  - Keep the steps serial.

### Membership: count sector moves and narrow the override; skip quarantine - Severity: Major

- **Reviewer Lens:** Skeptical Architect. Simplicity.
- **Affected Scope:** Membership gates and override (L158–165); `collect` input (L211).
- **Discrepancy Description:**
  - **Needed (critic):** sector reassignments are not gated, and the override does not say which gates it bypasses.
  - **Over-built (catalyst):** quarantine plus automatic promotion after N identical daily `sha256` reads. That is a new state, new storage and new tests built alongside the manual override, not instead of it.
- **Rationale & Recommendation:**
  - Count additions, removals and sector moves together in the change budget.
  - Make `acceptMembershipChanges` bypass only that budget, and pin it with `expectedRevisionId`.
  - Log the diff with the rejection.
  - If quarterly toil is a concern, choose one mechanism, override or auto-promotion, and delete the other. Do not build both.
  - Map the GICS names with `sectorEtfFor`, or add a `gics` field to `SECTOR_ROTATION_SECTORS`. Do not create a third mapping constant.

### Touch and keyboard access: reuse the planned "Latest session" list, not popovers - Severity: Major

- **Reviewer Lens:** Skeptical Architect. Code Minimization.
- **Affected Scope:** The card (L231, L235); CUJ 1, 2 and 4; Detailed items 14–15.
- **Discrepancy Description:**
  - The zoom-out report says to drop the "Latest session" list.

  - The critic notes that native `title` is the only route to counts on touch, and proposes popovers and focusable cells.
  - Both have a point: a `title`-only design fails Goal 2 on a phone (CUJ 4), and a popover is a new interaction component.
- **Rationale & Recommendation:**
  - Keep the list, renamed "Selected session". It defaults to the newest session.
  - Tapping, clicking or keyboard-selecting a column header or cell switches the list to that session. Each cell gets an `aria-label`.
  - This uses the planned component and the planned `latestRows` view-model, and adds no popover or per-cell reason field.
  - Drop the constant `rules` and `source` fields from the contract, as the zoom-out report says.

### Run-outcome columns, repair API, contrast test suite: not needed now - Severity: Nit

- **Reviewer Lens:** Skeptical Architect. YAGNI.
- **Affected Scope:** Catalyst and critic recommendations for `last_collect_*` columns; a per-palette contrast test; full alternatives for the counting unit and coverage threshold.
- **Discrepancy Description:**
  - **`last_collect_*` columns.** These are useful, but the owner can read the tick log line, and freshness already flags the gap. If they are added, limit them to `last_collect_at` and `last_collect_status` on the existing singleton, with no extra UI beyond the stale badge's text.
  - **Contrast tests across every palette.** The `options-heatmap` `color-mix` precedent already exists. Narrow the claim to its mechanism and record one manual check.
  - **Full alternatives for the counting unit and coverage threshold.** A rationale column in the decision table meets the standard.
- **Rationale & Recommendation:** Treat these three as optional or defer them. None affects a Blocker.

### Document fixes that cost nothing and are needed - Severity: Nit

- **Reviewer Lens:** Skeptical Architect. Context Sufficiency.
- **Affected Scope:** L156 (`fetched_at`); L15 and L28 (a number in every cell; 60 or 65); L31 and L398 (hand check); the auth meaning of "session" (L184–187, L275); "Technology" against "Information Technology"; Alternative A and the TradingView path; the missing Risks section.
- **Discrepancy Description:** These are correctness and standard-compliance edits. None adds build.
- **Rationale & Recommendation:**
  - Name the column the once-a-day membership rule reads (`last_attempt_at`), and state that a failed or rejected attempt is retried at 18:40.
  - Rewrite Goal 1 as "65 columns; a number in every covered cell".
  - Limit Goal 4 to counts and value. SMA20 can be recomputed from stored closes only for launch-backfill sessions.

  - Use "signed-in operator" for the auth meaning of "session".
  - State that display names come from `SECTOR_ROTATION_SECTORS`.
  - Reframe Alternative A as "the rig job posts rows over oRPC" and compare egress IPs honestly. Add a short TradingView entry. Explain an alternative; do not adopt it.
  - Add a short Risks table that collects the existing mitigations. It must not become a vehicle for new mechanisms.

---

## Triage of the proposed mitigations

| Proposed mitigation (source) | Verdict |
| --- | --- |
| Population by `first_seen_on`/`last_seen_on`; backfill derived from launch (zoom-out, critic) | **Needed** (Blocker 1) |
| `valid_from`/`valid_to` table, sealing hot/sealed sessions (catalyst) | Over-build |
| `eligible ≤ members` check (critic) | Needed if counts stay stored |
| Do not write quote-filled or null-SMA rows; one fixed fetch range (critic, comprehension) | **Needed** (Blocker 2) |
| Provisional/final rows with one overwrite (critic, catalyst); refetch API plus DELETE grant (critic) | Over-build; use a runbook SQL step instead |
| Recompute the full window each call, or drop the points table (critic, this review) | Needed (drop preferred); advisory lock not needed |
| NYSE-calendar columns; `asOf` = newest all-`ok` session | Needed |
| Early-close drop fix plus splitting move and behaviour commits | Needed |
| Typed failure status; breaker on throttle, consent, non-JSON and repeated timeouts | Needed |
| Process-wide Yahoo cool-down (catalyst) | Defer (Future Improvements) |
| Breadth call client timeout; runs after a failed collect | Needed |
| Breadth concurrent with collect (catalyst) | Over-build |
| Gate sector moves; override pinned and delta-only (critic) | Needed |
| Quarantine plus N-day auto-promotion (catalyst) | Over-build, unless it replaces the override |

| `aria-label` plus a tappable selected-session list | Needed |
| Popover; per-cell reason enum (critic) | Over-build |
| `last_collect_*` singleton columns | Optional |
| Contrast test per palette | Over-build; narrow the claim instead |

## Smallest set of changes that clears both Blockers

1. In the Metric section, define `population(s, d)` from `first_seen_on`/`last_seen_on`, with the launch list unbounded, and count `members`, `eligible` and `above` over it.
2. Make `backfill` the derived rule `d < launch session`. Delete the stored `backfill` columns and the "two newest sessions" rule.
3. Replace "recompute touched sessions" with counts computed at read time. The fallback is recomputing the 65-session window on each call.
4. Write a member-day row only when the bar has a chart close (no quote fill) and `sma20` is defined. Make `sma20` and `above` `NOT NULL`.
5. Use one fixed fetch range (`6mo`, or `3mo`) and delete `fetchRangeFor`.
6. Restate the frozen-row limitation accurately, and document a manual SQL repair in the runbook.

These six edits add no table, unit, flag, state machine or API input. The design gets smaller: one table and one fetch-range branch fewer, about four repository and helper functions fewer, and the `backfill` columns gone.
