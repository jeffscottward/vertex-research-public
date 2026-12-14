# implementation readiness report

Target: plan.md (first draft, 217 lines). Goldfish reviewers ran in fresh contexts (OMP task, egm-* agents), 2026-12-14.

## Reviewer: Readiness

**Next action:** add a field-by-field `crossAsset.get` output schema under Phase 2 step 4 (plan.md L189). It is the only Blocker.

**Verdict:** lines 145-217 fail the Implementation Readiness Standard. There are 12 findings: 1 Blocker, 7 Major and 4 Nit. Each was checked against the code in this worktree. The worktree already holds uncommitted Phase 1 work (`jobs/cross_asset.py`, fixtures, `record.py`, `rows.py`, `cli.py`, steps file). It departs from the plan in places, which shows where the implementer had to make a choice the plan should have made.

---

### 🔴 B1: the readout response schema is not defined

- **Where:** Phase 2 step 4 (L189-191), with step 3 (L184-188).
- **Problem:** "Zod output schema (strict objects, discriminated by `status`)" leaves the whole API shape to the implementer. Not decided:
  - field names for each readout's `ok` payload;
  - whether "change" values are percent or a fraction;
  - nullability, for example #7 when there is no down-cross in 52 weeks;
  - the newest input date per input, which the UI must show (L131) but the API does not return;
  - where grades come from (API field or UI constant);
  - whether there is a research-only note field. Risks L143 mentions "the API note"; `MarketRegimeOutputSchema` uses `researchOnlyNote`;
  - the exact "fixed reason" strings;
  - the shape of the #11 per-ETF rows.
- **Fix:** add one table per readout listing field, type, unit, nullable and meaning. Add the top-level shape, for example `{ asOf, researchOnlyNote, readouts: { btcGoldRoc4, … } }`. List the reason-text constants. State that grades are API fields or UI constants.

### 🟡 M1: the job-to-series ownership rule is not updated

- **Where:** Phase 2 step 1 (L178-181) and step 2 (L182-183).
- **Problem:** `jobWritesSeries` (`contracts/openbb.ts:1141-1149`) only checks `openbbIsPriceSeriesId(id) === (job === "daily-prices")`. Adding ids to the enum alone has two effects:
  - `cboe-vol-indices` would accept `SPX`, and `cross-asset-prices` would accept `VIX`.
  - `daily-prices` would reject the cross-asset ids, but only by accident.

  The same rule checks the shared Python fixture through `OpenbbBatchDocumentSchema`.
- **Fix:** replace the rule with a three-way owner function, for example `openbbDailySeriesOwner(id) -> "daily-prices" | "cross-asset-prices" | "cboe-vol-indices"`. Require `owner === job`. Name the test cases in `openbb-server.test.ts`, next to the existing case at ~L876:
  - cross-asset id accepted for `cross-asset-prices`;
  - cross-asset id refused for `daily-prices` and `cboe-vol-indices`;
  - `VIX` refused for `cross-asset-prices`;
  - ingest passes kind from the map, source `OPENBB_CROSS_ASSET_SOURCE` and `createIfMissing: true`.

### 🟡 M2: required contract maps are missing, and their values are design choices

- **Where:** Phase 2 step 1 (L178-181).
- **Problem:** `OPENBB_JOB_METADATA` (`satisfies Record<OpenbbJob, …>`) and `OPENBB_JOB_TABLES` (`Record<OpenbbJob, …>`) both need a `cross-asset-prices` key, or typecheck fails. `openbb-overdue.test.ts:855` also checks every key. The metadata values (`label`, `maxAgeHours`, `schedule`, `smartMoney`) control overdue alerts, so the implementer must not pick them.
- **Fix:** state them exactly:
  - `OPENBB_JOB_TABLES["cross-asset-prices"] = ["daily_series"]`;
  - `OPENBB_JOB_METADATA["cross-asset-prices"] = { label: "Cross-asset prices", maxAgeHours: 30, schedule: "calendar", smartMoney: false }`. Use `"calendar"` if M4 is accepted, `"trading-day"` if the tue-sat window stays.

### 🟡 M3: Phase 1 does not leave a buildable, green state

- **Where:** phase order (L147), Phase 1 step 5 (L171-174).
- **Problem:** after Phase 1 alone, three tests fail:
  - `infra/openbb/rig/install.test.ts:56-58` requires steps-file names to equal `OPENBB_JOBS`, which does not have the new job yet.
  - `openbb-server.test.ts:322-347` parses every Python fixture with `job: z.enum(OPENBB_JOBS)` and expects the job set to equal `OPENBB_JOBS`.
  - The new `fixtures/cross-asset-prices.json` therefore fails.

  This also breaks AGENTS.md rule 1 (contracts first).
- **Fix:** add a "Phase 0: contract" before the collector. It holds Phase 2 step 1 plus M1 and M2. Or move the steps-file change and fixtures into Phase 2.

### 🟡 M4: the schedule conflicts with the week rule for BTC

- **Where:** Phase 1 step 5 (L171-172). Same rule in the collector section, L91-92.
- **Problem:** with `tue-sat@00:30-06:00`, BTC Saturday and Sunday rows are not stored until Tuesday. Under the Mon-Sun week rule (L113-116):
  - from Saturday to Monday, #7 uses Friday's BTC close as the weekly close;
  - on Tuesday that value changes, so the published readout revises itself.

  Stage 1 also contradicts the steps-file header ("Stage 1 is Cboe, CFTC and Fed"; the Yahoo jobs are in stage 2). The in-progress worktree already changed both: `daily@00:30-06:00`, stage 2.
- **Fix:**
  1. Set the line to `cross-asset-prices 330 3600 2 ~/.local/bin/vertex-openbb-run cross-asset-prices --window daily@00:30-06:00`, plus a header comment line.
  2. State "TimeoutStartSec unchanged". The stage 2 maximum stays 345 (daily-prices).
  3. Restate the week rule: a week counts only when its Sunday is before the request date (New York).

  4. Correct L91-92 to match.

### 🟡 M5: files the change must touch are missing from the file list

- **Where:** Phases 1-3.
- **Problem:** the standard requires an exact file boundary. These files must change, or tests fail:
  - **Shared fixtures:** `services/openbb/tests/fixtures/upstream/cross-asset-prices.json` and `services/openbb/tests/fixtures/cross-asset-prices.json`. `test_jobs.py:48-51` requires both for every job.
  - **`services/openbb/tests/record.py`:** add an `ARGV` entry and add the job to `MADE_UP`.
  - **`services/openbb/tests/fixtures/invalid-rows.json`:** its first `daily_series` case uses `"SPX"` as an invalid `seriesId`. After step 1.1, `test_invalid_row_corpus_is_rejected` and the TypeScript parity test fail. The worktree switched it to `NDX`.
  - **Access tests:** `packages/api/src/agent-api-keys.test.ts:268-306` holds an exact-equality list of `AGENT_API_KEY_PROCEDURE_PATHS`. `packages/api/src/agent-viewer.test.ts` `REVIEWED_READS` (L228+) must list every GET procedure (`server/agent-viewer.ts:55`).
  - **`packages/api/src/server/handler.ts`:** the comment block at L64-65 documents each key path.
  - **`packages/api/src/index.ts`:** add `export * from "./contracts/cross-asset.ts";`. The card imports its types from `@darkfactory/api`, as `breadth-90.ts` does at index.ts:133.
  - **`apps/web/src/app/(portal)/markets/route-files.test.tsx`:** it mocks every child of the page (L15-29). Without a `vi.mock` for `cross-asset-card.tsx`, the real card fetches during the test.
- **Fix:** add these files to the steps of the matching phase, each with the exact edit.

### 🟡 M6: readout computation rules are ambiguous

- **Where:** step 3 (L184-188), which applies the Readouts table (L118-125).
- **Problem:** each of these leaves a choice to the implementer:
  - **#7:** is `ratio_(w-4)` four paired weeks back or four calendar weeks? Is "last 52 weeks" counted in paired or calendar weeks?
  - **#13:** is the week index counted in calendar weeks from a stated origin or in paired weeks? Extending the line needs calendar weeks. Does the week 2011-12-26 to 2012-01-01 count as "from 2012-01-01"?
  - **#11:** is an ETF with fewer than 20 shared dates dropped, or listed as unavailable? Is the rule per ETF?
  - **#12:** is "DXY 20-day change" 20 rows or 20 calendar days, percent or fraction? Is `kwebNewLow` compared against the last 20 lows or the last 20 closes?
  - **All readouts:** no minimum row or week counts for "too few rows", and no staleness rule (one input stopped updating weeks ago, the other is current).
- **Fix:** add one exact rule per bullet, and a column of minimum inputs per readout, for example "#7 needs ≥ 6 paired weeks".

### 🟡 M7: no clock source or test injection for `today`

- **Where:** step 5 (L192-198).
- **Problem:** `computeCrossAssetReadouts(series, today)` needs the New York date, but the plan does not say where it comes from or how tests fix it. `market-regime.ts` uses `regimeOptions.now`, and `openbb.ts` has `setOpenbbClockForTesting`. Without a fixed clock, the week-drop rule cannot be tested to the 100% coverage gate (AGENTS rule 4).
- **Fix:**
  1. Name the helper that converts a Date to a NY `YYYY-MM-DD`.
  2. Add `setCrossAssetClockForTesting(now: (() => Date) | null)`.
  3. Say where `CROSS_ASSET_INPUT_IDS` is defined, for example `cross-asset-readouts.ts`.
  4. List the server test cases: ok, missing repository, `loadSeries` throws, viewer and read-key access.

### 🟡 M8: UI rows are not specified

- **Where:** Phase 3 steps 1-2 (L203-206), with the UI section L129-133.
- **Problem:** only two text states are given as examples ("below 0", "setup: no"). Not decided:
  - the "main value" for each of the six readouts;
  - number formatting (decimals, % sign);
  - the state text for every case;
  - the grade source;
  - the refresh constant name;
  - handling of operator-denied reads, which the breadth card does with `isOperatorAccessDenied`.
- **Fix:** add a table with readout, main value plus format, the full set of state texts, and the grade text. Add `CROSS_ASSET_REFRESH_MS = 300_000`. Add a "denied" state to the test list.

### 🟡 M9: the verification steps cannot be run as written

- **Where:** Phase 4 step 2 (L212-214).
- **Problem:**
  - "`cross-asset-prices --since <10 days>`" has no full command and no environment.
  - "The readout function on real Yahoo rows from that dry run" has no tool behind it. Ten days of rows cannot satisfy any readout: #7 needs weeks, #13 needs 2012-2021.
  - The OpenBB suite runs in its own locked venv (`scripts/ci/research-python.sh`), so `uv run pytest` is not the documented route.
  - The run list leaves out the changed tests: `test_jobs.py`, `openbb-server.test.ts`, `install.test.ts`, `agent-api-keys.test.ts`, `agent-viewer.test.ts`, `route-files.test.tsx`, `openbb-overdue.test.ts`.
- **Fix:** write the exact commands, for example `cd services/openbb && python -I -m vertex_openbb cross-asset-prices --since <YYYY-MM-DD>` in the OpenBB venv. List every test file to run. Replace the readout check with an existing step: read `crossAsset.get` after the backfill (Phase 4 step 3). Or name a script for it.

### 🟢 N1: collector details the implementer had to decide

- **Where:** Phase 1 step 2 (L154-164).
- **Problem:** the worktree code had to choose all of these:
  - how `period1` and `period2` are computed; they must come from `ctx.today`, not the wall clock, or the replay fixture (keyed by URL) breaks;
  - the ±1 day margin for time zones;
  - `quote(symbol, safe="")` for `^GSPC`, `^HGX`, `DX-Y.NYB`;
  - `timestamp: null` returns `[]`;

  - duplicate dates in one answer: last wins;
  - a warning when a finished-session window returns no rows.

  "Unknown ids raise `ArgumentError`" also needs an explicit check: `ctx.symbol_list` does not validate ids. `cboe.vol_indices` (`cboe.py:67-70`) shows the pattern.
- **Fix:** state each rule.

### 🟢 N2: conditional and hedged wording

- **Where:** L170, L173-174, L199.
- **Problem and fix:** replace each hedge with the checked fact:
  - **L170:** `ci-suites-openbb.txt` does list test files and is checked (`require_listed`). Say "add the file".
  - **L173-174:** `TimeoutStartSec` needs no change. Say so.
  - **L199:** the script exists: `bun run openapi:generate`. Drop "or the repo's script".

### 🟢 N3: a series that already exists can block the backfill

- **Where:** Phase 4 step 3 (L215-217).
- **Problem:** if `SPX`, `DXY` or another id is already stored under another source (for example `vertex:series:import`), `selectUpsertWrites` only appends after `last_date`. The 2000 backfill would then be skipped without any error.
- **Fix:** add a check before the backfill with `listSeries`. If an id exists with a different source, stop.

### 🟢 N4: smaller gaps

- `loadSeries(…, { from: "2000-01-01" })` reads about 130k rows per GET, every 5 minutes per open tab. All six readouts need data only from late 2011 (#13 needs 2012-2021; #10 needs about 5 years). Use `from: "2011-12-26"`.
- Phase 2 puts the contract (step 4) after the pure functions (step 3). AGENTS rule 1 requires contract first; swap them.
- Give the exact `openbb.md` job-table row, and add the `crossAsset.get` access row.
- Add `bun run graph:update` (AGENTS.md L130). This is a new feature with a new contract.
- No test checks that the Python and TypeScript cross-asset id lists match. Add one.

---

Next: write the B1 schema table into plan.md at L189. That fix is about 30 minutes. Then fold in M1-M4, which are one-line contract and schedule decisions, about 20 minutes.

---

## Reviewer: CodebaseDetails

Next action: add the 14 missing files below to the Phase 2 and 3 file lists in `plan.md` (findings F2 to F7). Fixing F1 to F3 takes about 30 minutes and makes Phase 2 typecheck and pass its own tests.

**Verdict:** the plan fails the Implementation Readiness Standard. 3 🔴 Blockers, 12 🟡 Majors, 6 🟢 Nits. I checked every named file against the base commit `b76608684` and against the uncommitted Phase 1 work already in this worktree. That work had to touch `services/openbb/tests/record.py`, two fixture files and `ci-suites-openbb.txt`, and the plan names none of them for change.

## 🔴 Blockers

### F1. The rule that each job writes only its own series is not updated

- **Where:** lines 95-99, Phase 2 step 1 (line 178), Phase 2 step 2 (line 182).
- **Problem:** `jobWritesSeries` in `packages/api/src/contracts/openbb.ts:1142-1149` checks `openbbIsPriceSeriesId(id) === (job === "daily-prices")`. A cross-asset id counts as "not a price id", so after the plan:
  - `cboe-vol-indices` may post `SPX` rows.
  - `cross-asset-prices` may post `VIX` rows.

  This breaks the rule in `docs/vertex-rebuild/openbb.md:397` ("A job may send only its own ids"). The ingest ternary at `server/openbb.ts:315-328` (`price ? … : "cboe"`) also needs a third branch, and the plan does not spell it out.
- **Fix:** add a step that replaces `jobWritesSeries` with a three-way owner function:
  - price ids belong to `daily-prices`
  - `OPENBB_CROSS_ASSET_SERIES_IDS` belong to `cross-asset-prices`
  - vol ids belong to `cboe-vol-indices`

  Add tests in `openbb-server.test.ts` that refuse `cboe-vol-indices`+`SPX` and `cross-asset-prices`+`VIX`. Spell out the ingest branch as id kind → `{kind, source, createIfMissing}`.

#### F2. Two required contract maps get no entry

- **Where:** Phase 2 step 1 (lines 178-181).
- **Problem:** both maps below are typed as complete records over every job, so typecheck fails without a new entry:
  - `OPENBB_JOB_METADATA` (`contracts/openbb.ts:233`) needs `label`, `maxAgeHours`, `schedule` and `smartMoney`.
  - `OPENBB_JOB_TABLES` (`:400`) needs the job's table list.

  The metadata values drive the overdue alerts (`openbb-overdue.ts`). Leaving them out makes the implementer choose the alert policy. `openbb-overdue.test.ts:856` also asserts that the metadata keys equal `OPENBB_JOBS`.
- **Fix:** add these two entries:
  - `"cross-asset-prices": { label: "Cross-asset prices", maxAgeHours: 30, schedule: "trading-day", smartMoney: false }` (the same values as `daily-prices`), or other explicit values.
  - `"cross-asset-prices": ["daily_series"]`

#### F3. The readout output schema is not defined

- **Where:** lines 103-125, Phase 2 step 4 (line 189).
- **Problem:** "Zod output schema (strict objects, discriminated by `status`)" gives no field names. The plan does not say:
  - where the per-input as-of dates go
  - whether the grade is in the response or hard-coded in the UI
  - what the reason texts are
  - what the top-level shape is (array or keyed object)
  - whether there is a `researchOnlyNote` (`marketRegime` has one)
  - what the errors map, input schema and summary are

  `CROSS_ASSET_INPUT_IDS` (line 193) is used but never declared in any step. The implementer would have to design the API.
- **Fix:** write out the full Zod schema in the plan:
  - every field per readout
  - the `unavailable` reason enum or literal texts
  - the grade field (`"not supported" | "weak" | "not graded"`)
  - per-input `asOf` dates
  - `researchOnlyNote`
  - `CROSS_ASSET_API_ERRORS` (copied from `MARKET_REGIME_API_ERRORS`)
  - input `z.object({}).strict()`
  - summary text
  - the file and export that hold `CROSS_ASSET_INPUT_IDS`

## 🟡 Majors

### F4. Test files that will fail are not listed

- **Where:** Phase 2 step 5 (line 192), Phase 3 step 3 (line 207).
- **Problem:** each of these files holds an exact list or snapshot that must change:
  - `packages/api/src/agent-viewer.test.ts:228` `REVIEWED_READS`: a snapshot of every GET procedure. The new `crossAsset.get` breaks it.
  - `packages/api/src/agent-api-keys.test.ts:268`: an exact `toEqual` over `AGENT_API_KEY_PROCEDURE_PATHS`.

  - `apps/web/src/app/(portal)/markets/route-files.test.tsx:15,70`: asserts the children are exactly `["owner-market-notes", "breadth-90"]` and mocks each card.
- **Fix:** list all three as Modify:
  - add `"crossAsset.get"` to the two lists
  - add a `vi.mock` for `cross-asset-card.tsx` and expect `["owner-market-notes", "breadth-90", "cross-asset"]`
  - in `page.tsx`, say "inside the `belowHeader` fragment, after `<Breadth90Card />`"

#### F5. Phase 1 leaves out required fixture and recorder files

- **Where:** Phase 1 step 4 (lines 167-170).
- **Problem:** the CI tests need files the plan does not list:
  - `services/openbb/tests/test_jobs.py:48-51` (`test_every_job_has_fixtures`) needs `services/openbb/tests/fixtures/cross-asset-prices.json` and `services/openbb/tests/fixtures/upstream/cross-asset-prices.json`.
  - `services/openbb/tests/record.py` needs a `RECORD_ARGS` entry and a `MADE_UP` entry.
  - `packages/api/src/openbb-server.test.ts:346` parses every Python fixture and expects the job set to equal `OPENBB_JOBS`.

  The uncommitted Phase 1 work already had to add all of these.
- **Fix:** list the files as Create/Modify, and say the upstream fixture is hand-written in the recorded format, then `python tests/record.py --replay cross-asset-prices`.

#### F6. Three steps are conditional where the repo already answers them

- **Where:** lines 169-170, 174-175, 199.
- **Problem:**
  - `ci-suites-openbb.txt` does list test files, and `scripts/ci/test-invariants.test.ts:849` plus `research-python.sh:135` enforce it.
  - `TimeoutStartSec` does not change: stage 1's largest timeout is still 420 s (`cboe-option-iv`).
  - The OpenAPI script is exactly `bun run openapi:generate`.
- **Fix:** replace each "if …" or "or the repo's script" with the definite action.

#### F7. The new contract is not exported from the package index

- **Where:** Phase 2 step 4.
- **Problem:** the UI imports types from `@darkfactory/api`, which resolves to `packages/api/src/index.ts` (see `breadth-90-card.tsx:3-10`). The plan registers the contract only in `contract.ts`.
- **Fix:** Modify `packages/api/src/index.ts` and add `export * from "./contracts/cross-asset.ts";`.

#### F8. New helpers duplicate existing ones

- **Where:** Phase 2 step 3 (lines 184-188).
- **Problem:** AGENTS.md workflow step 5 says "reuse existing code; never create a second convention". These already exist:
  - `pearson(left, right): number | null` in `packages/api/src/portfolio-combination.ts:182`. It already returns null on zero variance (≤1e-24) and clamps to [-1, 1].
  - `isoWeekStart` and `toWeekly` in `packages/api/src/sector-rotation.ts:91-108`: last close per Monday-start week.
  - `newYorkDate(now)` in `packages/api/src/server/gex-context.ts:335`, for the "request date (New York)".
  - A `weeklyCloses` export already exists in `research-report-technicals.ts:591` with different rules (Friday keys, 21:00 UTC completeness). A second `weeklyCloses` invites a wrong import.
- **Fix:** import `pearson`, `isoWeekStart` and `toWeekly`, or move them to a shared pure module. Drop the new `pearson` and `weeklyCloses`, or rename them (for example `finishedWeeklyCloses`). Compute `today` with `newYorkDate`.

#### F9. Weekly BTC readout changes after the week is "finished"

- **Where:** line 92 (schedule), lines 109-112 (week rule), line 116 (#7).
- **Problem:** the window `tue-sat@00:30-06:00` means BTC's Saturday, Sunday and Monday UTC rows land on Tuesday. The week rule counts a Mon-Sun week as finished from Saturday. So the BTC weekly close, and with it `roc4` and the cross, changes between Saturday and Tuesday.
- **Fix:** pick one of these:
  - run this job on `mon-sun@00:30-06:00` and treat a BTC week as finished only from Monday (New York)
  - define the BTC weekly close as the Friday UTC close

  Also say that weekly pairing is an inner join on the week key.

#### F10. Readout definitions leave choices to the implementer

- **Where:** lines 116-121.
- **Problem:** these definitions are ambiguous:
  - "change" in #10, "DXY 20-day change" in #12 and "52-week change" in #13 do not say percent or points, or rows or calendar days.
  - #10 has no tie-break for equal peak closes.
  - #12 `kwebNewLow` does not say the low is compared against the lows or the closes of the 20 rows, or whether today is included.
  - #12 `dxyStretched` does not say "20-row high" means the high column or closes, or what applies when high is null.
  - #13 does not say "week index" is the calendar week number or the ordinal of paired weeks.
  - #11 does not say what happens to a sector that is unavailable (dropped, or a row with a reason).
  - #9 has no cap on the "consecutive weeks below 0" scan.
- **Fix:** state each choice as a formula.

#### F11. Each read loads about 120,000 rows

- **Where:** line 105, Phase 2 step 5 (line 193).
- **Problem:** `loadSeries(21 ids, { from: "2000-01-01" })` pulls about 21 × 6,000 rows every 5 minutes per open tab, inside a Worker. The earliest data any readout needs is 2012-01-01 (#13). #10 needs about 5 years.
- **Fix:** use `from: "2011-12-26"` (the Monday before 2012-01-01), or a per-readout range, and state the bound.

#### F12. Docs updates are incomplete

- **Where:** Phase 4 step 1 (line 211).
- **Problem:** these also describe behavior this change alters:
  - `docs/vertex-rebuild/openbb.md:175-181` (provenance rule: which ids are created and by which source)
  - `openbb.md:395-397` (ingest paragraph and the ownership rule)
  - `openbb.md` "Jobs and schedule" stage list
  - the header comment of `vertex-openbb.steps` ("Stage 1 is Cboe, CFTC and Fed")
  - the read-key comment block in `server/handler.ts:55-66`
- **Fix:** list each as Modify, with the sentence to add.

#### F13. Verification misses gates that CI runs

- **Where:** Phase 4 step 2 (lines 212-214).
- **Problem:** `bun run check` is only format, lint and typecheck. It skips:
  - `openapi:check`
  - `boundaries:check`
  - `docs:check`
  - `test:json-data`
  - `test:unit:root`, which runs `infra/openbb/rig/install.test.ts`
  - the `contract` vitest project
  - `graph:update`/`graph:check`/`graph:verify` (AGENTS.md workflow step 7)
  - the 100% coverage gate for new files (rule 4)

  Bare `pnpm exec vitest run` also lacks `--config ../../vitest.config.ts --project unit`. Python tests need the openbb venv (`PYTHONPATH=services/openbb`), not a bare `uv run pytest`.
- **Fix:** use `bun run verify:core`, plus `bun run test:unit:root` and the per-package `test:unit`. Add the graph commands and a 100% coverage check on the new files.

#### F14. The test plan misses contract and access cases

- **Where:** Phase 2 steps 2-5, Phase 3 step 2.
- **Problem:** missing tests:
  - no packages/api/src/cross-asset.contract.test.ts (proposed) (the pattern is `market-regime.contract.test.ts`: operationId, route, membership in the key lists)
  - no ingest ownership refusals (see F1)
  - no clock injection for the server test (`marketRegime` uses `regimeOptions.now`)
  - no UI tests for the `forbidden` state, or for "a refresh failure keeps the last data" (both are in the Breadth-90 pattern)
- **Fix:** add these cases, and name the `now` injection hook.

#### F15. No consolidated file list

- **Where:** the Detailed Implementation Plan as a whole.
- **Problem:** the standard asks for one explicit Create/Modify/Delete list for the write allowlist. Files are spread through the steps, and several are missing (F2, F4, F5, F7, F12).
- **Fix:** add a "Files" table with an action per path.

## 🟢 Nits

### F16. The text implies `symbol_list` checks ids; it does not

- **Where:** line 161.
- **Problem:** "`ctx.symbol_list(CROSS_ASSET_IDS)` (unknown ids raise `ArgumentError`)". `Context.symbol_list` only returns the list. The check is a separate step, as in `cboe.py:67-70`.
- **Fix:** write out the unknown-id check and its message.

#### F17. Paths not relative to the repo root

- **Where:** line 196.
- **Problem:** `server/operator-access.ts` and `server/handler.ts` are not repo-relative, though line 146 promises that all paths are.
- **Fix:** use packages/api/src/server/…. Also name `JOBS` and `JOB_TABLES` in line 165 instead of "job map" and "table tuple".

#### F18. The new step sits in stage 1, against the steps file's convention

- **Where:** line 92 / Phase 1 step 5.
- **Problem:** the steps file and `openbb.md` put the daily price jobs and `yahoo-dividends` in stage 2.
- **Fix:** use stage 2, or update the comment and docs to say why stage 1.

#### F19. The sector-rotation claim is inaccurate

- **Where:** lines 23-24.
- **Problem:** sector rotation reads IBKR first with Yahoo as fallback (`server/sector-rotation.ts:59-62`), and it stores derived points in `sector_rotation_points`. It is not a plain live Yahoo read.
- **Fix:** reword the sentence.

#### F20. Read-key access has no named consumer

- **Where:** lines 103-104.
- **Problem:** no MCP tool or script would call `crossAsset.get` with a key. AGENTS.md rule 12 forbids speculative infrastructure.
- **Fix:** name the consumer, or drop read-key access.

#### F21. The week rule's wording is wrong, and grades come from unmerged files

- **Where:** lines 26-29 and line 109.
- **Problems:**
  - "UTC calendar date of the stored row": stored rows hold plain dates with no time, so "UTC" does not apply.
  - The grade sources docs/specs/research/figuringoutmoney-gap-analysis.md (gap-analysis PR) and research/backtests/fom-signals/README.md (gap-analysis PR) are not on this base.
- **Fixes:**
  - say "the stored date"
  - pin the grade sources to a commit or PR number

Next: open `plan.md` at line 176 and add the `jobWritesSeries`, `OPENBB_JOB_METADATA` and `OPENBB_JOB_TABLES` steps (F1, F2).
