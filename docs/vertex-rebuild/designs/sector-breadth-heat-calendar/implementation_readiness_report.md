# Stage 9: implementation readiness (egm-implementation-readiness, egm-codebase-details, egm-style)

## Implementation Readiness Review (Stage 9): `sector-breadth-heat-calendar/design.md`, DetailedRange lines 297–403

**Standard applied:** `resources/document_standards/implementation-readiness-standard.md` (Zero-Decision Rule, Phasing & Checkpoints, File Boundary, Actionable Steps, Test Plan).

**Repository checks:** I checked the file paths and APIs against the worktree. These match the plan:

- `fetchDailyBars`, `BarsResult`, `DailyBars`, `REGULAR_SESSION_SECONDS` and `displayName` exist in `packages/api/src/server/sector-rotation.ts`.
- `fetchBoundedJson` and `ResearchLensError` are in `research-lenses.ts`. `isNyseTradingDay` and `nyseCloseMinute(day, regularCloseMinute)` are in `nyse-calendar.ts`.
- `0047_sector_rotation.sql` has the grants block the plan cites.
- `AGENT_API_KEY_PROCEDURE_PATHS` is in `handler.ts`, and `context.repositories.sectorRotation` is wired through `packages/db/src/server/repositories.ts`.
- These scripts exist: `pnpm db:generate`, `pnpm db:renumber`, `bun run openapi:generate`, `verify:prepush` and `verify:coverage`.
- `SECTOR_ROTATION_SECTORS` is in `contracts/sector-rotation.ts`. The `--color-success`, `--color-warning`, `--color-destructive` and `--color-muted` tokens exist.

The findings below are gaps or mismatches against the actual code.

---

### Status-language guard fails on the planned UI copy and on the structure-only move - Severity: Blocker

- **Reviewer Lens**: Implementation Readiness: File Boundary / Zero-Decision Rule
- **Affected Scope**:
  - Item 1 (lines 301–304), item 15 (375–378) and item 3 (311–320).
  - Technical Plan "The card" (226–239) and CUJ 2 (65–69).
- **Discrepancy Description**:
  - The repository enforces owner rule `vertex-no-unknown-status` through `scripts/lib/status-language.ts`. Two tests apply it:
    - `apps/web/src/status-language.test.ts`, with its allowlist in `apps/web/src/status-language-allowlist.ts`.
    - `packages/api/src/status-language.test.ts`, with its allowlist in `packages/api/src/status-language-allowlist.ts`.

  - The scanner flags any displayed string with the word "unknown" (regex `VAGUE_WORD`) and any bare `—`, `–` or `-` (regex `VAGUE_MARK`). It fails on new unlisted texts and on stale entries (`expect(stale).toEqual([])`).
  - The planned card copy breaks this rule:
    - Unknown cells render "—".
    - The cell title starts with "Unknown: 17 of 21 members have prices (needs 19)".
    - The legend swatch reads "— not enough members with prices".
  - The structure-only move in item 1 also breaks the API guard. It moves the literal `"-"` in `symbol.replace(/[./]/gu, "-")` out of `server/sector-rotation.ts`. That file has an allowlist entry for it (count 1), which becomes stale. The new `server/yahoo-daily-closes.ts` gets an unlisted `"-"`. The `.`/`/`→`-` normalization in `sector-breadth.ts` adds another.
  - As a result, `bun run verify:prepush` fails at the first commit. Neither allowlist file is in the file list.
- **Rationale & Recommendation**:
  - Decide the unknown-cell wording against the owner rule, for example "Not enough prices: 17 of 21 members (needs 19)" plus a non-dash mark or an aria-labelled empty cell. Alternatively, record that the dash is allowlisted and give the exact reason text.
  - Add both allowlist files to the file list with the exact entries to add and to remove:
    - API: move the `server/sector-rotation.ts` `"-"` entry to `server/yahoo-daily-closes.ts`, and add `sector-breadth.ts`.
    - Web: add the new card texts, or none if they are reworded.
  - State that item 1's commit includes the API allowlist change.

### Read-key access needs `operator-access.ts`, which is not in the file list - Severity: Major

- **Reviewer Lens**: Implementation Readiness: File Boundary
- **Affected Scope**: Item 9 (lines 347–350); Procedures table (182–187).
- **Discrepancy Description**:
  - `handler.ts` `AGENT_API_KEY_PROCEDURE_PATHS` is only a flat path allowlist. Read keys are restricted separately by `AGENT_API_KEY_READ_PROCEDURES` in `packages/api/src/server/operator-access.ts`, which rejects them with "This API key is read-only".
  - Existing peers appear in that set: `sectorRotation.snapshot` (line 60) and `breadth90.get` (line 97).
  - Without the change, `sectorBreadth.calendar` with a read key returns `FORBIDDEN`, which contradicts "read or write key". Item 9's own test would fail.
  - `docs/vertex-rebuild/breadth-90.md:104` already documents that both lists must change together.
- **Rationale & Recommendation**:
  - Add `packages/api/src/server/operator-access.ts` (modify: add `"sectorBreadth.calendar"` to `AGENT_API_KEY_READ_PROCEDURES`).
  - Make item 8 name the collect gate exactly: `.use(requireOperator)` plus the `context.agentApiKeyPresented !== true → FORBIDDEN` check copied from `sectorRotation.collect` (server/sector-rotation.ts:551–558).

### The moved Yahoo fetch cannot supply the `basis` column - Severity: Major

- **Reviewer Lens**: Implementation Readiness: Actionable Steps
- **Affected Scope**: Item 1 (301–304) against the Storage table (167–180) and Metric (112–131).
- **Discrepancy Description**:
  - `sector_breadth_member_days.basis` (`adjclose` | `close`) must be written per row.
  - `DailyBars` is `{ closes, name }`, and the move is declared "structure-only", adding only `status?`. The fetch picks `adjclose ?? close` internally and discards which one it used.
  - It also fills an empty newest close with `regularMarketPrice`, which is neither series.
  - The implementer must decide whether to extend `DailyBars` in a "structure-only" commit, or which basis to record for the quote-filled bar.
- **Rationale & Recommendation**:
  - Specify the new return shape. For example, `DailyBars` gains `basis: "adjclose" | "close"`, added in a second, non-structural commit after the pure move.
  - State the basis recorded for a quote-filled newest bar.
  - Add a test case for each basis.

### A `1mo` fetch can freeze null-SMA rows permanently - Severity: Major

- **Reviewer Lens**: Implementation Readiness: Zero-Decision Rule (edge case)
- **Affected Scope**: Item 3 `fetchRangeFor` / `memberDays` (311–320); Target session and fetch range (137–143); Why rows are frozen (133–135).
- **Discrepancy Description**:
  - The plan assumes `1mo` gives "about 21 sessions, enough for SMA20 of the newest 2 sessions". A one-calendar-month window holding a holiday, or a February window, can hold only 19–20 sessions.
  - Rows are insert-once. A row written with `sma20 = null` therefore stays ineligible forever. Concretely: T-1 is missing, T-2 is present (so `1mo` is chosen), and T-1 has fewer than 20 prior closes in the fetch.
  - That member then never counts for that session, and the cell can stay "unknown" permanently.
  - Nothing states whether a short fetch may insert null-SMA rows.
- **Rationale & Recommendation**: Decide the rule explicitly. Options:
  - Use `3mo` instead of `1mo`.
  - Or never insert a row with a null SMA20 unless the fetch was `6mo` and Yahoo's series starts within it (a genuine new listing).

  Add a `memberDays` and `fetchRangeFor` test for a 19-session `1mo` window.

### Pure-function signatures and types are underspecified - Severity: Major

- **Reviewer Lens**: Implementation Readiness: Actionable Steps
- **Affected Scope**: Item 3 (311–320).
- **Discrepancy Description**:
  - `memberDays(closes, { tradingDay, newestKeep })`: `newestKeep` is undefined, and the `MemberDay` fields are not listed.
  - The backfill rule (a `6mo` fetch, sessions older than the fetch's two newest) needs the fetch range as input, which the signature does not take.
  - `sectorPoint(rows, members)`, `cellOf(point)` and `freshnessOf(asOf, now)` have no parameter or return types.
  - `checkMembership` does not say whether a GICS reclassification of an existing symbol counts toward the 10-change gate.
  - SMA20 over closes the fetch dropped (non-positive or missing values) is not defined: does the window skip the gap or yield null?
- **Rationale & Recommendation**: Give full TypeScript signatures and the `MemberDay` / `SectorPoint` / `Cell` types. Pass `range: "1mo" | "6mo"` into `memberDays`. Define the reclassification and gap rules, and add a test for each.

### Storage schema leaves column types, foreign keys and a column name to the implementer - Severity: Major

- **Reviewer Lens**: Implementation Readiness: Data schema
- **Affected Scope**: Items 5–7 (327–340); Storage table (167–180); Membership (153–165).
- **Discrepancy Description**:
  - No Postgres or Drizzle column types are given:
    - `close` and `sma20`: numeric or double precision.
    - `session`: date or text.
    - `revision_id`: bigint or int.
    - counts.
  - No foreign keys are given, yet the rollback drops "in dependency order", which implies there are some.
  - The membership "read at most once per day" rule tests a stored `fetched_at`, but the singleton row has only `accepted_at` and `last_attempt_at`. Which one gates the refetch changes behaviour: on a rejected day, the `acceptMembershipChanges` override does or does not refetch the same day.

  - `latestSessions(limit)` does not say whether sessions come from `sector_breadth_points` or `sector_breadth_member_days`.
  - Repository method return types are not given.
- **Rationale & Recommendation**:
  - Give a column/type/nullability/FK table per table. Rename `fetched_at` to the actual gating column, and state that the override always refetches.
  - Say `latestSessions` reads distinct `session` from `sector_breadth_points`, newest first.
  - Give each repository method's return type.

### Rollback file contradicts the repository's guarded-rollback convention - Severity: Major

- **Reviewer Lens**: Implementation Readiness: Migration and rollback steps
- **Affected Scope**: Item 6 (332–335); Non-Functional Requirements / Rollback (279).
- **Discrepancy Description**:
  - The existing `rollback/0047_sector_rotation.down.sql` is a guarded reversal:
    - `BEGIN`, `SET LOCAL`, `LOCK TABLE ... ACCESS EXCLUSIVE`.
    - It refuses when non-derived history exists.
    - It drops indexes explicitly and uses no cascading or conditional drops.
  - The plan says only "drops the four tables in dependency order". Yet `sector_breadth_member_days` holds point-in-time history that the design itself calls not rebuildable.
- **Rationale & Recommendation**:
  - Specify the guard: refuse when `sector_breadth_member_days` is non-empty, or accept the drop explicitly.
  - Specify the lock order, the explicit `DROP INDEX` for the `session` index, and the drop order.
  - Follow the 0047 header text.

### Tick budget and timeout have no clock seam, no client timeout and a missing entrypoint file - Severity: Major

- **Reviewer Lens**: Implementation Readiness: File Boundary / Actionable Steps
- **Affected Scope**: Item 12 (361–364); Budget and throttling (145–151).
- **Discrepancy Description**:

  - `SectorRotationTickIo` has no clock, so `min(240 s, 540 s − time already used)` cannot be tested deterministically. The implementer must choose between adding `now` to the IO type or using fake timers.
  - Adding it to the IO type changes `scripts/vertex-sector-rotation-tick.ts`, the bundled entrypoint that builds the IO object. That file is not listed.
  - "Time already used" has no defined start point.
  - No client-side abort timeout is given for the breadth call. With e + budget = 540 s, the timeout margin must stay under 60 s, or systemd's `TimeoutStartSec=600` kills the unit and the exit code changes. That breaks Goal 5.
  - `callApi` hard-codes `/api/orpc/sectorRotation/${procedure}`. The plan does not say how it is generalized.
  - The Zod shape that the tick validates (for the "bad shape" test) is not given.
- **Rationale & Recommendation**:
  - Add `scripts/vertex-sector-rotation-tick.ts` to the file list.
  - Specify `now: () => number` in the IO type, with elapsed time measured from the start of `runSectorRotationTick`.
  - Specify a breadth request timeout of `budgetMs + 30 000` ms.
  - Specify a namespace parameter on `callApi`.
  - Give the exact response schema the tick parses.

### Off-switch location is unspecified, and unit tests forbid `Environment=` - Severity: Major

- **Reviewer Lens**: Implementation Readiness: Actionable Steps (operations)
- **Affected Scope**: Item 13 (366–368); Budget and throttling (151).
- **Discrepancy Description**:
  - `infra/sector-rotation/quant-vps/install.test.ts` asserts that no `Environment=` directive appears in the service, timer or drop-ins. The service reads `/etc/vertex-autopilot/autopilot.env`, which is shared with Autopilot, plus drop-ins `/etc/vertex-sector-rotation/alert.env` and `agent-key.env`.
  - The plan does not name the file where an operator sets `VERTEX_SECTOR_BREADTH=off`.
  - Item 13's "(Modify if the unit text is asserted)" is conditional. The test does assert unit text, but only directives, so the comment-only edit needs no test change.
- **Rationale & Recommendation**:
  - Name the env file, for example `/etc/vertex-sector-rotation/alert.env` or a new drop-in. If a new drop-in is used, list it and its `install.sh` and `install.test.ts` changes.
  - Replace the conditional with "install.test.ts: no change".

### No phase partition or checkpoints - Severity: Major

- **Reviewer Lens**: Implementation Readiness: Phasing & Checkpoints
- **Affected Scope**: Lines 299–390 as a whole.
- **Discrepancy Description**: The standard requires incremental phases, each leaving the codebase buildable and testable. The plan is a flat list of 18 file groups. Only item 1 is called "own commit". There is no stated order or per-phase gate. For example, items 4/5/7/8 depend on each other for typecheck, and the web items depend on the contract.
- **Rationale & Recommendation**: Group the items into numbered phases, each with its gate command. A suggested split:
  1. Yahoo move, plus the API allowlist.
  2. Pure module.
  3. Schema, migration, rollback and repository, plus the integration test.
  4. Contract, procedures, access lists and OpenAPI.
  5. Tick and unit.
  6. Web view-model, card and workspace.
  7. Docs.

### Boundary test targets are ambiguous and the direction is incomplete - Severity: Major

- **Reviewer Lens**: Implementation Readiness: Test Plan
- **Affected Scope**: Item 11 (356–359); Non-Goals (35).
- **Discrepancy Description**:
  - The names match several files:
    - `signal-alerts.ts` exists at `packages/api/src/`, `packages/api/src/server/`, `packages/api/src/contracts/` and `packages/db/src/server/`.
    - `price-alerts*.ts` matches 7 files across api, db and web.
    - "any `autopilot*` module" matches 11 files in 5 directories.
  - The existing pattern (`market-notes.boundaries.test.ts`) uses an explicit path list and also checks the forward direction: research modules import no order-side module. The plan omits that direction for the new breadth modules.
- **Rationale & Recommendation**: Enumerate exact repository-relative paths, or a defined glob plus root directories, and add the forward-direction check with the existing `FORBIDDEN_IMPORT` regex.

### Colour-band boundaries and fill percentages are undefined - Severity: Major

- **Reviewer Lens**: Implementation Readiness: Zero-Decision Rule

- **Affected Scope**: Item 14 (370–373); The card (233).
- **Discrepancy Description**:
  - Bands "0–20, 20–40, …" do not say which band 20, 40, 60 or 80 belongs to.
  - "light success" and "neutral muted" are not tied to a token and mix percentage. Only "45% or less" is given.
  - `cellFill(band)` tests need exact strings, for example `color-mix(in oklab, var(--color-success) 42%, transparent)` as in `options-heatmap/view-model.test.ts`.
- **Rationale & Recommendation**: Give the constant table: half-open ranges plus token plus percent per band, for example `[0,20)→destructive 40%`, …, `[80,100]→success 45%`. Also give the unknown-cell CSS.

### Concurrent collect calls can leave stale points - Severity: Nit

- **Reviewer Lens**: Implementation Readiness: Edge case
- **Affected Scope**: Item 8 (342–345); Membership override (165).
- **Discrepancy Description**:
  - A manual `acceptMembershipChanges` call that overlaps a timer run can compute a point before the other run's inserts, then upsert last. Points are recomputed only for sessions that get new rows, so the stale count can persist.
  - Run leases are a non-goal, and no alternative is specified.
- **Rationale & Recommendation**: Specify `pg_advisory_xact_lock` around point recompute, or have the runbook require the timer to be stopped during an override.

### Conditional "Modify if …" items and unnamed paths - Severity: Nit

- **Reviewer Lens**: Implementation Readiness: File Boundary
- **Affected Scope**: Items 1, 4, 8, 10, 17 (301–386).
- **Discrepancy Description**:
  - Conditionals that the repository already answers:
    - `packages/api/src/index.ts` does re-export contracts (line 175), so the item is a definite modify.
    - `context.ts` needs no change because it uses the db `Repositories` type.
    - `tests/e2e/helpers/database.ts` lists no tables, so no change.
  - Paths that are not given:
    - The directory of `sector-breadth.contract.test.ts`; the peer is `packages/api/src/sector-rotation.contract.test.ts`.

    - The directory of `yahoo-daily-closes.test.ts`.
    - The existing sector-rotation test that must stay green (`packages/api/src/sector-rotation-server.test.ts`).
    - The location of the Wikipedia wikitext fixture (the EMCOR row).
  - The OpenAPI step should name `bun run openapi:generate`.
- **Rationale & Recommendation**: Replace the conditionals with definite actions and give full repository-relative paths.

### Small helper and API choices left open - Severity: Nit

- **Reviewer Lens**: Implementation Readiness: Zero-Decision Rule
- **Affected Scope**: Items 3 and 8; Membership (155).
- **Discrepancy Description**:
  - The New York time helper is not chosen. Candidates: `newYorkParts` in `server/gex-context.ts`, `newYorkTime` in `merged-bars.ts`, `newYorkClock` in `signal-alerts.ts`.
  - The User-Agent should reuse `researchUserAgent(tool)` from `server/research-contact.ts`, which already includes the contact email.
  - The Zod schema of the MediaWiki response (`parse.revid`, `parse.wikitext`) and its HTTP-200 `{error}` form are not given.
  - Item 2 does not state the new `ResearchLensError` constructor signature, or that `status` is set for every non-200 code path, including 404 and 502–504.
- **Rationale & Recommendation**: Name each helper and schema.

### Early-close days show `stale` before the 16:50 run - Severity: Nit

- **Reviewer Lens**: Implementation Readiness: Test Plan
- **Affected Scope**: Item 3 `freshnessOf` and item 8 tests (342–345); freshness rule (210).
- **Discrepancy Description**:
  - "Pending" lasts 3 h after T's close threshold. On a 13:00 early close that ends at 16:30, which is before the 16:50 run, so the card shows `stale` for about 20 minutes or more.
  - "T's close threshold" does not say whether it means close or close + 30 min.
  - The item-1 "early-close day" test for a structure-only move does not state the expected assertion. The fixed 6.5-hour `REGULAR_SESSION_SECONDS` rule drops the bar until 16:00 New York time.
- **Rationale & Recommendation**: Define the threshold (close + 30 min) and the early-close pending window, and list the exact expected outputs for the early-close freshness and fetch tests.

## Stage 9: Implementation readiness of `design.md` lines 297–403 (Detailed Implementation Plan)

I checked every named file, function, script, table and reuse claim against the repository. The Feature Range (lines 1–296) was read for context. The plan is not implementation-ready: there are 3 Blockers, 14 Majors and 5 Nits.

Claims that hold up:

- All named existing files exist, except `sector-quadrant-series.ts`, which is in `packages/api/src/server/` (Nit 1).
- These names exist with the stated behaviour: `fetchDailyBars`, `displayName`, `BarsResult`, `DailyBars`, `REGULAR_SESSION_SECONDS`, `fetchBoundedJson`, `ResearchLensError`, `isNyseTradingDay`, `nyseCloseMinute`, `SECTOR_ROTATION_SECTORS`, `setSectorRotationOptionsForTesting`, and the `0047_sector_rotation.sql` grants.
- These scripts exist: `db:generate`, `db:renumber`, `verify:prepush`, `verify:coverage`, `openapi:generate`, `check`.
- These patterns exist: split schema files, the `VERTEX_PRIMARY_KEYS` map, the `Repositories` registration, and the `color-mix` theme tokens.

---

### Yahoo shared closes drop the target bar on every NYSE early-close day - Severity: Blocker

- **Reviewer Lens:** Contradicts the code / Zero-Decision Rule
- **Affected Scope:** Item 1 (lines 301–304); Technical Plan lines 137–142; CUJ 1 (lines 59–63)
- **Discrepancy Description:**
  - `fetchDailyBars` (`packages/api/src/server/sector-rotation.ts:186-194`) drops the newest bar when `regularMarketTime < barOpen + REGULAR_SESSION_SECONDS`. That constant is a fixed 6.5 h.
  - On an early-close day, the last regular trade is at 13:00 but the open + 6.5 h threshold is 16:00. The bar is therefore dropped for the whole day, including the 16:50 and 18:40 runs.
  - The design sets `T` with `nyseCloseMinute` (13:00 + 30 min) and relies on "the same rule as `fetchDailyBars` today" (line 142). Every member then stays due for `T`, and both evening runs refetch about 503 members for nothing. The `T` column only fills on the next session.
  - The CUJ 1 example date, 2026-11-27, is itself an early-close day (the day after Thanksgiving).
  - Item 1 contradicts itself. It calls the move "structure-only" while also renaming the function, adding an options parameter and a `status` field, and requiring a test that "covers … an early-close day". The test's expected outcome (keep or drop the bar) is left to the implementer.
- **Rationale & Recommendation:**
  - Split item 1 into two commits: a pure move with the old name kept, then a behaviour change.
  - In the behaviour change, specify the end-of-session rule as `nyseCloseMinute(day, 960)` in New York time, not open + 6.5 h. State the expected result for early-close days in the tests of both `sector-rotation` and `yahoo-daily-closes`.
  - Note that this also changes `sectorRotation.collect` and `map` on early-close days, and add that to the changelog.

### Read-key access to `sectorBreadth.calendar` needs `operator-access.ts`, which is outside the file list - Severity: Blocker

- **Reviewer Lens:** Target Scope & File Boundary
- **Affected Scope:** Item 9 (lines 347–350); Procedures table (line 186)
- **Discrepancy Description:**
  - `handler.ts` `AGENT_API_KEY_PROCEDURE_PATHS` is a flat allowlist with no read or write marker.
  - The read-versus-write rule is enforced in `packages/api/src/server/operator-access.ts`. In `agentKeyOwner`, a key whose access is not `write` gets `FORBIDDEN "This API key is read-only"` unless the path is in `AGENT_API_KEY_READ_PROCEDURES`. `sectorRotation.snapshot` is listed there.
  - Item 9's "(write)/(read)" annotations have no place to live in `handler.ts`. Following items 8 and 9 exactly, a read key gets 403, which contradicts "read or write key" on line 186.
- **Rationale & Recommendation:**
  - Add `packages/api/src/server/operator-access.ts` (Modify) and put `"sectorBreadth.calendar"` in `AGENT_API_KEY_READ_PROCEDURES`.
  - In `agent-api-keys.test.ts`, assert `AGENT_API_KEY_READ_PROCEDURES.has("sectorBreadth.calendar")` and that the set does not contain `sectorBreadth.collect`.
  - State that both procedures use `.use(requireOperator)`, and that `collect` throws `FORBIDDEN` when `context.agentApiKeyPresented !== true` (the pattern at `sector-rotation.ts:546-552`).

### Exact-list tests and a typed lab gateway break unless more files change - Severity: Blocker

- **Reviewer Lens:** Target Scope & File Boundary / Test Infrastructure Neglect
- **Affected Scope:** Items 7, 8 and 16 (lines 337–346, 380–382); Verification Plan line 394
- **Discrepancy Description:** The planned changes fail `verify:prepush` in files missing from the allowlist:
  - `packages/api/src/agent-viewer.test.ts:388-393` asserts `REVIEWED_READS` equals every GET procedure. The new GET `/sector-breadth/calendar` is picked up automatically by `collectGetProcedures` (`agent-viewer.ts:47-65`), so the exact list fails.
  - `packages/db/src/server/repositories.test.ts` lines ~1095-1137 asserts the exact list of repository keys. Adding `sectorBreadth` fails it.
  - `apps/web/src/lab/entries/lenses.tsx:64-67` declares `labSectorRotationGateway: SectorRotationGateway` with only `map` and `universes`. Adding a required `breadth()` (item 16) fails `typecheck`. A lab calendar fixture would also be needed in `apps/web/src/lab/fixtures/lenses.ts`.
- **Rationale & Recommendation:**
  - Add these files as Modify, with the exact change for each:
    - `packages/api/src/agent-viewer.test.ts`: insert `"sectorBreadth.calendar"` into `REVIEWED_READS` in alphabetical order.
    - `packages/db/src/server/repositories.test.ts`: add `"sectorBreadth"` after `"sectorRotation"`.
    - `apps/web/src/lab/entries/lenses.tsx`: add `breadth: () => Promise.resolve(labSectorBreadthCalendar())`.

    - `apps/web/src/lab/fixtures/lenses.ts`: create `labSectorBreadthCalendar`, and cover it in `fixtures.test.ts` if that test enumerates exports.
  - Also state the `Repositories` key name (`sectorBreadth?: SectorBreadthRepository`) and the `STORAGE_ERROR` behaviour when the key is undefined (the `repositoryFor` pattern).

### E2E sector-rotation spec fails once the card calls a 404 procedure - Severity: Major

- **Reviewer Lens:** Test Infrastructure Neglect
- **Affected Scope:** Item 17 (lines 384–386); item 15
- **Discrepancy Description:**
  - The e2e database seeds sector-rotation rows only (`tests/e2e/helpers/database.ts` `seedSectorRotation`), so `calendar` answers `NOT_FOUND` (HTTP 404).
  - `tests/e2e/sector-rotation.spec.ts` allows only `POST /api/orpc/sectorRotation/map` 404s through `browserErrors.allowHttpError`. The `browserErrors` fixture (`tests/e2e/fixtures.ts:150`) will fail the run on the new 404.
  - The spec also asserts `getByRole("alert")` contains the rotation text and later has count 0. A second alert from the breadth card breaks strict mode and the count.
  - Item 17's second file is a no-op: `helpers/database.ts` does not list tables, and `packages/db/src/reset.ts` `RESET_TABLES` omits sector tables. The file that actually needs editing is the spec.
- **Rationale & Recommendation:**
  - Add `tests/e2e/sector-rotation.spec.ts` (Modify). Allow the calendar 404 with the exact method and path; the RPC link's method for a GET-routed procedure must be stated.
  - Either decide that the not-collected card state is not `role="alert"`, or update the assertions to scope the existing ones to the rotation panel.
  - Optionally seed breadth points so CUJ 4 (375 px, newest column visible) is covered.

### `basis` column cannot be filled from the planned shared function - Severity: Major

- **Reviewer Lens:** Missing Logic Detail
- **Affected Scope:** Item 1 (line 304); item 3 `memberDays`; Storage table (line 173)
- **Discrepancy Description:**
  - `sector_breadth_member_days.basis` must record `adjclose` or `close`.
  - The current function picks `adjclose ?? close` internally (`sector-rotation.ts:173-176`) and returns only `{ closes, name }`. Item 1's new signature adds only `status?` to failures.
  - It also fills an empty newest close with `regularMarketPrice`, which is unadjusted, into the adjclose series (`:192-194`).
- **Rationale & Recommendation:**
  - Specify `DailyBars` gaining `basis: "adjclose" | "close"`.

  - Specify whether a `regularMarketPrice`-filled bar is allowed in an `adjclose` fetch, and how it is labelled.
  - Add a test for each basis.

### Insert-once rows with null SMA20 are frozen permanently, and `1mo` can be too short - Severity: Major

- **Reviewer Lens:** Undocumented Edge Cases / Zero-Decision Rule
- **Affected Scope:** Item 3 `memberDays`/`fetchRangeFor` (lines 316–318); Technical Plan lines 117–119 and 141
- **Discrepancy Description:**
  - `memberDays` writes rows "for every session of that one fetch", and `sma20` is null with fewer than 20 closes.
  - Rows are `ON CONFLICT DO NOTHING`, so a null row inserted for a session that a later, longer fetch could compute blocks that session forever. Example: a member gap in the early part of a `1mo` fetch.
  - A `1mo` range ("about 21 sessions") gives SMA20 for `T-1` only with at least 21 bars. Holiday months can give 20, which freezes `T-1` as ineligible.
  - `fetchDailyBars` also silently drops null or zero values (`:180-183`), so an SMA window can span a dropped session with nothing marking it.
- **Rationale & Recommendation:** Decide and document one of:
  - (a) never insert a row whose `sma20` is null unless the fetch starts before the first stored session; or
  - (b) use `3mo` for the daily pass; or
  - (c) escalate to `6mo` when the fetch has fewer than `20 + sessions needed` closes.
  - In every case, add tests for a 20-bar `1mo` fetch and a mid-series null bar.

### Recomputing old sessions with today's membership contradicts the point-in-time claim - Severity: Major

- **Reviewer Lens:** Missing Logic Detail / Undocumented Edge Cases
- **Affected Scope:** Item 8 ("point recompute for touched sessions", line 345); Metric lines 124–128; Storage line 178
- **Discrepancy Description:**
  - A newly added member, or one with a gap, gets a `6mo` fetch. That inserts rows for up to about 126 older sessions, and those sessions are then "touched" and recomputed.
  - The recompute uses `members` = the current active count, and `eligible` and `above` from all rows of (s, d), including removed members' rows.
  - Result: launch-era cells silently change and flip to `backfill` after each membership change. `eligible > members` becomes possible, and no check constraint covers it.
  - This contradicts lines 289/279 ("point-in-time history since launch") and Alternative D's rejection reason ("past cells change silently").

- **Rationale & Recommendation:** Specify one of:
  - insert rows for a member only for sessions on or after its `first_seen_on`; or
  - make points for non-target sessions insert-once; or
  - snapshot `members` per point and recount only rows of members active on that session.
  - Add `eligible ≤ members` to the check list, or document why it may be exceeded.

### Membership singleton has no `fetched_at`, so the once-per-day rule is ambiguous - Severity: Major

- **Reviewer Lens:** Contradiction inside the document / Zero-Decision Rule
- **Affected Scope:** Line 156 vs Storage line 172; item 7 `getMembership`/`recordMembershipAttempt`
- **Discrepancy Description:**
  - Line 156 keys the daily read on "the stored `fetched_at`". The `sector_breadth_membership` columns are `revision_id, sha256, member_count, accepted_at, last_attempt_at, last_attempt_status, last_attempt_reason`, and none is named `fetched_at`.
  - Line 163 records "the fetch time" without naming a column.
  - Keying on `last_attempt_at` means a failed 16:50 fetch is not retried at 18:40. Keying on `accepted_at` means a rejected list is refetched on every run. The behaviour differs, and it is the implementer's guess.
- **Rationale & Recommendation:** Name the column and state the retry semantics for `failed` and for `rejected`. Add tests for "failed at 16:50 then retried at 18:40" (or not).

### The ≤10-change gate ignores GICS sector reclassifications - Severity: Major

- **Reviewer Lens:** Undocumented Edge Cases
- **Affected Scope:** Item 3 `checkMembership` (line 315); gates (lines 158–163); item 7 `acceptMembership`
- **Discrepancy Description:**
  - The gate counts "added plus removed symbols". A symbol whose sector changes is neither, so a vandalized sector column (or a real reclassification wave) passes with an unlimited number of moves.
  - The upsert then rewrites `sector_breadth_members.sector`.
  - The concepts brief (M2, line 188) asked for a logged diff of adds, removes and sector changes. The plan's collect output has no such diff.
- **Rationale & Recommendation:**
  - Decide whether sector changes count toward the limit; recommended: count them.
  - State the `checkMembership` return as `{ added, removed, moved }`.

  - Specify how a moved member's existing rows (which keep their old `sector`) are treated.
  - Add a gate test.

### Schema column types, nullability and keys are not specified - Severity: Major

- **Reviewer Lens:** Zero-Decision Rule
- **Affected Scope:** Item 5 (lines 327–330); Storage table (lines 169–176); item 6 rollback (line 335)
- **Discrepancy Description:**
  - The plan gives column names only. These are left to the implementer:
    - SQL types: `date` vs text for `session`, `doublePrecision` vs numeric for `close`/`sma20`, integer widths, `utcTimestamp`;
    - the type of `revision_id`;
    - nullability of `accepted_at`, `revision_id`, `sha256` and `member_count` before the first acceptance;
    - a length bound on `last_attempt_reason`;
    - whether any foreign keys exist.
  - The rollback "drops the four tables in dependency order", which implies foreign keys that are never declared.
  - The precedent in `packages/db/src/schema/index.ts:2968-2997` (`date(..., {mode:"string"})`, `doublePrecision`, `utcTimestamp`, named check constraints) is not cited.
- **Rationale & Recommendation:** Give a full column table (type, null, default, check name) per table. State "no foreign keys", or name each one. Name the check constraints.

### Tick client changes leave the clock, timeout and routing to the implementer - Severity: Major

- **Reviewer Lens:** Zero-Decision Rule / Target Scope
- **Affected Scope:** Item 12 (lines 361–364); budget rule line 150
- **Discrepancy Description:**
  - `SectorRotationTickIo` (`scripts/sector-rotation/tick.ts:17-23`) has no clock. "540 s − time already used" needs one, and the plan does not say to add `now` to the IO type. Adding it also requires modifying the entry `scripts/vertex-sector-rotation-tick.ts`, which is not listed.
  - The HTTP timeout for the breadth call is unspecified (it must exceed `budgetMs` plus the in-flight margin), yet "timeout" is a required test.
  - `callApi` hard-codes `/api/orpc/sectorRotation/${procedure}`.
  - The client-side response schema for "bad shape" is unstated.

  - `runSectorRotationTick` returns from its `catch` before any later step. The restructure needed so "breadth runs even when collect failed" (and after a chat-forward failure) is not described.
- **Rationale & Recommendation:** Specify:
  - the IO `now` field and the entry-file change;
  - the client timeout, e.g. `budgetMs + 30 000`;
  - a generalised `callApi(namespace, procedure)`;
  - the Zod schema of the parsed fields;
  - the control flow: compute the collect exit code first, then always run breadth unless skipped, then return the collect code.

### Colour band edges, fill strengths and view-model tests are undefined - Severity: Major

- **Reviewer Lens:** Zero-Decision Rule / Test Plan
- **Affected Scope:** Item 14 (lines 370–373); Technical Plan line 232
- **Discrepancy Description:**
  - The bands are "0–20, 20–40, …" with shared edges, so which band a value of exactly 20, 40, 60 or 80 belongs to is undefined.
  - "Light success" vs "success" and "neutral muted" are not mapped to tokens or mix percentages. Only "≤ 45%" is given.
  - Item 14 lists functions but no test cases.
- **Rationale & Recommendation:**
  - Give the `SECTOR_BREADTH_BANDS` constant literally, as `{min, maxExclusive, token, mixPercent, label}` ×5. The tokens `--color-destructive`, `--color-warning`, `--color-muted`, `--color-success` exist in `packages/ui/src/styles.css`.
  - List the tests: each edge value, null → unknown, `monthSpans` across a year boundary, freshness labels, and the backfill note.

### The boundary test's scope and method are ambiguous - Severity: Major

- **Reviewer Lens:** Zero-Decision Rule
- **Affected Scope:** Item 11 (lines 356–359)
- **Discrepancy Description:**
  - The named targets are basenames, and the files sit in several directories:
    - `strategy-dsl.ts`, and possibly `strategy-dsl-compile.ts`;

    - `server/sector-quadrant-series.ts`;
    - `signal-alerts.ts`, which exists at the root, under `server/`, and under `contracts/`;
    - `price-alerts*.ts`, at the root, under `server/` (including `price-alerts-ntfy.ts`), and under `contracts/`;
    - `autopilot*`, which also includes `scripts/vertex-autopilot-tick.ts`.
  - The plan does not say whether the check is direct-import only (the `server/market-notes.boundaries.test.ts` pattern) or transitive (the `autopilot-isolation.test.ts` pattern).
  - The reverse direction (breadth modules must not import order-side modules, as market-notes enforces) is not addressed.
- **Rationale & Recommendation:** Name the template file, the exact repo-relative source list, the forbidden-specifier regex (`/sector-breadth/u`), direct vs transitive, and the self-test sample lines.

### No phases or checkpoints - Severity: Major

- **Reviewer Lens:** Phasing & Checkpoints
- **Affected Scope:** Lines 297–403 overall
- **Discrepancy Description:**
  - The standard requires incremental phases that each build and test.
  - The plan is an unordered 18-item file list. Only item 1 is marked as its own commit.
  - The dependencies are implicit: contract (4) before server (8) and web (16); schema (5) before migration (6) before repository (7). The rollout order on line 278 covers deployment, not development.
- **Rationale & Recommendation:** Define phases with a check command each, for example:
  - P1: Yahoo move and the early-close fix;
  - P2: pure module;
  - P3: contract, schema, migration and repository;
  - P4: server, access lists, OpenAPI and boundary test;
  - P5: tick and unit;
  - P6: view-model, card, workspace and lab;
  - P7: docs.

### Conditional file markers and missing test paths - Severity: Major

- **Reviewer Lens:** Target Scope & File Boundary
- **Affected Scope:** Items 1, 4, 8, 13, 17
- **Discrepancy Description:** Several markers are written as "Modify if …" when the repository already settles the question:
  - `packages/api/src/index.ts` does re-export contracts (`:124`, `:175`), so it must be Modify.
  - `packages/api/src/server/context.ts` only holds `repositories: Repositories`, so it needs no change.
  - the install test under `infra/` asserts directives only, so a comment line needs no change.
  - `tests/e2e/helpers/database.ts` lists no tables, so it needs no change.
  
  Two test paths are also missing:
  - `sector-breadth.contract.test.ts` has no directory. The convention is `packages/api/src/*.contract.test.ts`.
  - `yahoo-daily-closes.test.ts` has no directory. Both `packages/api/src/` and `packages/api/src/server/` hold tests.
- **Rationale & Recommendation:** Replace each condition with a definite Create, Modify or no-change, and give full repo-relative paths for every test file.

### The descriptive Wikipedia User-Agent has an existing helper, and its environment variable is not named - Severity: Major

- **Reviewer Lens:** Existing library reuse / Unstated Assumptions
- **Affected Scope:** Technical Plan line 155; item 8
- **Discrepancy Description:**
  - `researchUserAgent(tool)` in `packages/api/src/server/research-contact.ts` already builds the "descriptive User-Agent with contact email" that MediaWiki asks for.
  - It reads `VERTEX_RESEARCH_CONTACT_EMAIL` (server config) and falls back to `owner@example.com`.
  - The plan names neither, so an implementer may hand-roll a header or commit an address.
- **Rationale & Recommendation:** Specify `researchUserAgent("sector-breadth")` and document the environment variable in the runbook (item 18).

---

### Generator commands lack exact names - Severity: Nit

- **Reviewer Lens:** Actionable Steps
- **Affected Scope:** Items 6 and 10
- **Discrepancy Description:**
  - `pnpm db:generate` without `--name sector_breadth` produces a random drizzle-kit name, not `NNNN_sector_breadth.sql`.
  - Item 10 says "the repository's OpenAPI script"; the script is `bun run openapi:generate`, checked by `openapi:check`.
  - The integration verification needs `bun run db:test:up` and `bun run test:integration`.
- **Rationale & Recommendation:** Write the exact commands.

### Smaller reuse opportunities - Severity: Nit

- **Reviewer Lens:** Existing library reuse
- **Affected Scope:** Items 3, 15 and 16
- **Discrepancy Description:** The plan does not name these existing helpers:
  - `newYorkClock` (`signal-alerts.ts:116`), `previousNyseTradingDay` and `utcDayOfIso` (`nyse-calendar.ts`), for `targetSession` and `freshnessOf`;
  - `isNotYetCollected` (`load-failure-next-step.ts`), which already matches "Sector breadth not yet collected";
  - the `TableScroll` used by the workspace table, for the horizontal-scroll grid.
- **Rationale & Recommendation:** Name them so the implementer does not duplicate time or error logic.

### Yahoo consent redirects never trip the circuit breaker - Severity: Nit

- **Reviewer Lens:** Undocumented Edge Cases
- **Affected Scope:** Budget and throttling (lines 148–149); item 2
- **Discrepancy Description:**
  - `fetchBoundedJson` uses `redirect: "manual"`, so a consent-wall 302 becomes `UPSTREAM_ERROR`, not 429 or 403. The breaker never trips, and all about 503 requests fail each run.
  - The concepts brief asked for a breaker after a few consecutive 5xx or non-JSON replies.
- **Rationale & Recommendation:** Either include 3xx and non-JSON in the breaker rule, or record that they are excluded.

### Shared Yahoo User-Agent is labelled for sector rotation - Severity: Nit

- **Reviewer Lens:** Unstated Assumptions
- **Affected Scope:** Item 1
- **Discrepancy Description:** Moving `YAHOO_USER_AGENT` (`vertex-research/sector-rotation`) into the shared module tags breadth's 503 requests as sector rotation.
- **Rationale & Recommendation:** Pass a per-caller label in the options.

### Undefined parameters and missing operational counters - Severity: Nit

- **Reviewer Lens:** Missing Logic Detail
- **Affected Scope:** Item 3 `memberDays(closes, { tradingDay, newestKeep })`; item 4 `calendar` input; item 8 output
- **Discrepancy Description:**
  - The semantics of `newestKeep` are not defined.
  - The `calendar` input schema (presumably `z.object({})`) is unstated.
  - The concepts brief asked for 429/timeout counts and the sectors below the coverage threshold in the run log, and the `collect` output omits them. That is triage friction for on-call.
- **Rationale & Recommendation:** Define the parameter, state the input schema, and add `throttled`, `timeouts` and `lowCoverageSectors` to the `collect` output and the tick's log line.
The 18-file implementation plan (lines 297-403) is usable, but it has style and calibration problems a fresh implementer would trip on. Four file entries are conditional although the repo already answers the condition, some shorthand is only defined elsewhere or not at all, and two verification steps have no pass criteria. I checked the hedged claims against the repository (`package.json` scripts, `packages/api/src/index.ts`, `packages/api/src/server/context.ts`, `install.test.ts`, the e2e helper). I edited no files.

### Conditional file entries the repository already resolves - Severity: Major

- **Reviewer Lens**: Style — Defensive Caveats & Uncalibrated Claims (**CALIBRATE**)
- **Affected Scope**: Line 322 (`packages/api/src/index.ts` "Modify if contracts are re-exported there"), line 342 (`context.ts` "Modify only if the repository type is listed there"), line 366 (`install.test.ts` "Modify if the unit text is asserted"), line 384 (`tests/e2e/helpers/database.ts` "Modify if it lists tables"), and line 386 ("any truncation list").
- **Discrepancy Description**: Each conditional sends a check back to the implementer that the author can do now. The repository already answers each one:
  - `packages/api/src/index.ts` re-exports every contract (lines 114 onward: `export * from "./contracts/...ts"`), so it is a definite Modify.
  - `packages/api/src/server/context.ts` contains no repository type references, so it is a definite no-change.
  - `install.test.ts` only checks named directives (`directives(service, "ExecStart")` and `"WorkingDirectory"`), so the comment line added in line 368 does not touch it.
  - `tests/e2e/helpers/database.ts` truncates through `resetDevelopment`, not through a table list.
- **Rationale & Recommendation**: The Implementation Readiness Standard requires an exact file boundary that can serve as a write allowlist. Replace every "Modify if…" with "Modify" or remove the entry. Replace "any truncation list" with the exact list, or with "none".

### "Budget rule" and "chat step" do not name defined parts - Severity: Major

- **Reviewer Lens**: Style — Jargon & Terminology Consistency
- **Affected Scope**: Line 364.
- **Discrepancy Description**: "With the budget rule" points back at line 150 (`min(240 s, 540 s − time already used)`, skip below 60 s) without naming it. "The collect and chat step" uses a term that appears nowhere else in the design. Line 96 calls the same step "sectorRotation.collect + alert delivery", and line 53 says "after alert delivery".
- **Rationale & Recommendation**: An implementer has to work out both phrases. State the formula inline: `budgetMs = min(240 000, 540 000 − elapsed ms)`; skip with the logged line when less than 60 000 ms remain. Use the established term "after `sectorRotation.collect` and alert delivery".

### Parameter and type names with no meaning given - Severity: Major

- **Reviewer Lens**: Style — Precision / Wordiness of compressed notation
- **Affected Scope**: Line 318 (`memberDays(closes, { tradingDay, newestKeep })`, "backfill per fetch") and line 319 (`cellOf`, `freshnessOf`, `fetchRangeFor` with no return types).
- **Discrepancy Description**: The name `newestKeep` does not say what it holds. Line 178 implies it is the count of newest sessions per fetch that are not marked `backfill` (2), but the plan never links the two. "(SMA20, above, backfill per fetch)" is a noun list, not a description of behaviour. `MemberDay` is not defined in the plan. Line 317 gives return shapes for its functions, line 319 does not, so the signature notation is inconsistent.
- **Rationale & Recommendation**: Rename the parameter to say what it is (for example `liveSessionCount: 2`) or define it in one clause. Point `MemberDay` at the line 173 row shape. Give each function on line 319 its return type, as line 317 does.

### Test cases named with labels defined only outside the design - Severity: Nit

- **Reviewer Lens**: Style — Terminology Consistency / Jargon
- **Affected Scope**: Line 320 ("EMCOR-style inline row", "dual tickers").
- **Discrepancy Description**: "EMCOR-style inline row" is explained only in `concepts_brief.md` (lines 176 and 418). "Dual tickers" differs from the brief's "dual-class pairs" (GOOGL/GOOG, FOXA/FOX, NWSA/NWS).
- **Rationale & Recommendation**: Describe the case directly: "a row whose `||` cell separator follows the company name on the same line". Use "dual-class pairs" and name the three pairs.

### "Error map" and "the card described in the Technical Plan" are vague cross-references - Severity: Nit

- **Reviewer Lens**: Style — Precision
- **Affected Scope**: Line 325 ("Schemas and routes from the Technical Plan; error map") and line 378 ("The card described in the Technical Plan", "error (retry)").
- **Discrepancy Description**: "Error map" lists no codes; the only code the design names is `UNAVAILABLE` (line 164). "The Technical Plan" spans lines 89-240, while the card itself is described in lines 226-240.
- **Rationale & Recommendation**: List the error codes. Name the subsection being referenced (for example "UI, lines 226-240"). Write "error state with a Retry button" instead of "error (retry)".

### "Additive" OpenAPI change is stated as fact - Severity: Nit

- **Reviewer Lens**: Style — Uncalibrated Claims (**CALIBRATE**)
- **Affected Scope**: Line 354.
- **Discrepancy Description**: "The repository's OpenAPI script" leaves the command unnamed; the root `package.json` defines `openapi:generate` and `openapi:check`. "Additive" is a prediction, not a verified result.
- **Rationale & Recommendation**: Write: "Regenerate with `bun run openapi:generate`; the diff must contain only added `sectorBreadth` paths and schemas (`bun run openapi:check` passes)."

### Coverage target includes files it cannot apply to - Severity: Nit

- **Reviewer Lens**: Style — Uncalibrated Claims (**CALIBRATE**)
- **Affected Scope**: Line 396.
- **Discrepancy Description**: "100% … on every new file" literally includes generated SQL, migration meta files (line 332) and test files. `verify:coverage` exists, but whether it enforces 100% per new file is not shown; the CI scripts include a ratchet and a baseline guard.
- **Rationale & Recommendation**: Limit the claim to "every new non-test TypeScript source file listed in items 1-15". Name the mechanism that enforces it, or say it is a manual check against the coverage report.

### Real-data check has no pass condition - Severity: Major

- **Reviewer Lens**: Style — Objectivity / Measurability

- **Affected Scope**: Line 398.
- **Discrepancy Description**: "Compare with the page" has no stated result. It does not say the values must be equal after `round()`, how the 2 sectors and 2 sessions are chosen, or what "(backfill)" means as a parenthetical.
- **Rationale & Recommendation**: State the pass condition: "`above` and `eligible` equal; the value equals `round(100 × above ÷ eligible)`". Choose one backfilled and one live session. Replace "(backfill)" with "(the first call writes the 6-month backfill)".

### Browser check uses an unexplained host name and has no pass criteria - Severity: Nit

- **Reviewer Lens**: Style — Jargon & Objectivity
- **Affected Scope**: Line 399.
- **Discrepancy Description**: "The rig" is the retired host (line 244 contrasts the rig with QuantVPS, and `sector-rotation.md` lists "Rig user units (retired)"). Taking screenshots is an action, not a result.
- **Rationale & Recommendation**: Name the host as a defined term. State what must be true in the screenshots, for example: no horizontal page overflow, the newest column visible after load, legend present.

### Inconsistent entry template - Severity: Nit

- **Reviewer Lens**: Style — Structural consistency
- **Affected Scope**: Items 10, 13, 16, 17 and 18 (lines 352, 366, 380, 384, 388).
- **Discrepancy Description**: These items leave out the **Type / Scope** bullet that the other items have. Item 16 also lists "and their tests" without naming the test files.
- **Rationale & Recommendation**: Add **Type / Scope** to every item. Name each test file in item 16.

### Wording that slows reading - Severity: Nit

- **Reviewer Lens**: Style — Filler, Jargon, Clarity
- **Affected Scope**:
  - Line 304: "the Yahoo constants" are not listed, and "Its tests keep their assertions" has an unclear antecedent for "Its".
  - Line 340: "the query double pattern" is in-house jargon.
  - Line 359: "any `autopilot*` module" gives no directory, although matches exist in `apps/web`, `packages/api`, `packages/db` and `infra`.
  - Line 368: "No new unit" could mean a systemd unit or a unit test.
  - Line 390: "parts rows" and "procedures and access rows" use section names without saying they are table rows; "A changelog line" gives no text.
- **Rationale & Recommendation**:

  - Name the moved constants and write "`sector-rotation.test.ts` keeps its assertions".
  - Name the helper in `sector-rotation.test.ts`.
  - Give a path glob.
  - Write "No new systemd unit".
  - Write "rows in the Parts and Procedures and access tables" and supply the changelog text.

### Wording to keep - Severity: Nit

- **Reviewer Lens**: Style — Claim calibration
- **Affected Scope**: Lines 303, 309, 335-336 and 394-395.
- **Discrepancy Description**: These lines are precise and backed by the repository; they are listed so they are not edited by mistake. "Structure-only move (own commit)", the reason for `status` ("so the breadth circuit breaker does not parse message text"), and "Number assigned at merge (`pnpm db:renumber`)" are precise. The `bun run check`, `bun run verify:prepush`, `pnpm db:generate` and `pnpm exec vitest run` commands all exist in the root `package.json`, so mixing `bun` and `pnpm` matches the repository.
- **Rationale & Recommendation**: No change.
