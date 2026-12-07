# Drift report: sector breadth heat calendar (2026-11-29)

## design.md

- Metric (reclassification bullet): the design says a moved member's older rows "still count in the old sector". `countCells` in `packages/db/src/server/sector-breadth.ts` lines 196-209 groups by the member's current sector and never reads the row's `sector` column, so a reclassified member leaves its old sector for every session. Change the doc.
- Storage (size): the design estimates about 54 000 rows after the first run (503 × 107 sessions). `readMember` in `packages/api/src/server/sector-breadth.ts` builds rows only from the oldest of the 65 calendar columns, so the first run writes about 503 × 65 rows. Data flow step d and the Verification Plan already say 65. Change the doc.
- Phase 2.2 (pure module API): the code has no `SECTOR_BREADTH_SESSIONS` (it is `SECTOR_BREADTH_CALENDAR_SESSIONS` in `packages/api/src/contracts/sector-breadth.ts` line 13) and no `SECTOR_BREADTH_MIN_ELIGIBLE_SHARE`. `SECTOR_BREADTH_SMA_WINDOW`, `SECTOR_BREADTH_ROWS` and `SECTOR_BREADTH_CHANGE_BUDGET` are not exported (`packages/api/src/sector-breadth.ts` lines 17-21). `memberDays` and `MemberDay` have no `symbol` (lines 189 and 200). Change the doc.
- Coverage rule: the 90% share is hard-coded twice, in `minEligible` (`packages/api/src/sector-breadth.ts` line 254) and again in `cellText` (`apps/web/src/features/sector-breadth/view-model.ts` line 69). Change the code: share one constant or helper.
- Procedures, Errors: the design says `UNAVAILABLE` means "no stored list and the Wikipedia read failed". `packages/api/src/server/sector-breadth.ts` line 363 also throws it when the first list fails a gate. Change the doc.
- Membership (When): `membershipDue` (`packages/api/src/server/sector-breadth.ts` line 115) also forces a read whenever `acceptMembershipChanges` is supplied, which bypasses the once-a-day rule. Change the doc.
- CUJ 1 and The card (header): the design says "Last run 16:51 ET: complete". `lastRunText` (`apps/web/src/features/sector-breadth/view-model.ts` line 171) shows a UTC time and appends the summary. Change the code to New York time.
- CUJ 5, CUJ 6, CUJ 7 and The card (footer and badge texts): the footer adds "(raw closes when Yahoo sends none)" and "(N members)" and shows "Last check" only after a failed check (`apps/web/src/features/sector-breadth/view-model.ts` line 194). Gate reasons read "380 rows (expected 495 to 510)" and "N changes (budget 10): ..." (`packages/api/src/sector-breadth.ts` lines 154 and 177). The pending badge reads "Pending: T is stored by 19:30 ET" (view-model line 153). Change the doc.
- Phase 6.1 and 6.2 (names): `cellFill(value)` is `bandFill(band)` (view-model line 57). The card is `SectorBreadthCalendarCard`, it builds the default gateway itself, and its button says "Try again" rather than "Retry" (`apps/web/src/components/portal/sector-rotation/sector-breadth-calendar.tsx` lines 229, 233 and 283). Change the doc.
- Phase 6.3: `sector-rotation-test-fixtures.ts` has no `sectorBreadthCalendarFixture()`; the workspace test passes a never-resolving gateway. Change the doc.
- Phase 4.4 and 6.4 gates name test files that do not exist (packages/api/src/server/sector-breadth.test.ts and apps/web/src/components/portal/sector-breadth-client.test.ts). Change the doc.
- Phase 5.1: `now` is optional (`scripts/sector-rotation/tick.ts` line 28), the entry file does not pass `Date.now`, and `callApi` takes `namespace` last with a default (lines 93-99). Change the doc.
- Shared Yahoo daily closes and Phase 1.1: `displayName` moved into `packages/api/src/server/yahoo-daily-closes.ts` (line 171), although the design says it stays in sector-rotation.ts. `YAHOO_USER_AGENT` is now `SECTOR_ROTATION_USER_AGENT` (line 14), and `not-found` maps from the error code rather than status 404 (line 63). Change the doc.
- Phase 3.3 (rollback): the design asks for `SET LOCAL lock_timeout`. `packages/db/rollback/0107_sector_breadth.down.sql` lines 9-10 set `search_path` and `row_security`, as 0047 does. Change the doc.
- Phase 6.4 (E2E seed): the launch session should be the first seeded date. `tests/e2e/helpers/database.ts` line 173 accepts the list on today, so every older seeded session is backfilled. Change the code.
- Phase 6.4 (alert scoping): the existing alert assertions are not scoped to the Rotation map region (`tests/e2e/sector-rotation.spec.ts` lines 28 and 50). Change the code.

## Resolution

- Metric (reclassification): design.md updated.
- Storage (size): design.md updated.
- Phase 2.2 (pure module API): design.md updated.
- Coverage rule (90% share written twice): code fixed in this branch.
- Procedures, Errors (`UNAVAILABLE`): design.md updated.
- Membership (When): design.md updated.
- CUJ 1 and The card (last-run time): code fixed in this branch.
- CUJ 5, CUJ 6, CUJ 7 and The card (footer, reason and badge texts): design.md updated.
- Phase 6.1 and 6.2 (names): design.md updated.
- Phase 6.3 (fixture): design.md updated.
- Phase 4.4 and 6.4 gates (missing test files): design.md updated.
- Phase 5.1 (scheduler IO and `callApi`): design.md updated.
- Shared Yahoo daily closes and Phase 1.1: design.md updated.
- Phase 3.3 (rollback): design.md updated.
- Phase 6.4 (E2E seed launch session): code fixed in this branch.
- Phase 6.4 (alert scoping): code fixed in this branch.
