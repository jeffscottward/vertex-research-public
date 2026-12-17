# Goldfish Annotated Review Report

**Target:** `docs/vertex-rebuild/designs/fom-macro-sentiment-sources/plan.md` (`lines 1-296`, split: FeatureRange `1-183`, DetailedRange `184-296`)
**Mode:** Consolidated report with all review rubrics (standing owner decision 2026-11-15 / 2026-11-18)
**Resolution:** Auto accept all `PROPOSE FIX` findings (standing owner decision 2026-11-13). `ESCALATE` count: `0`.

## Summary Counts

- **Reviewers run:** `egm-comprehension`, `egm-zoom-out`, `egm-inventive-catalyst`, `egm-design`, `egm-implementation-readiness`, `egm-codebase-details`
- **Consolidated unique findings:** 18
  - `PROPOSE FIX`: 16 (all auto-accepted and applied to `plan.md` and `before-after.svg`)
  - `CONTEST`: 1 (keeping optional NAAIM dispersion series from the same HTML table row, while fixing `formatMacroValue` for million/billion USD units)
  - `DECLINE`: 1 (minor prose/anti-weeds Nit)
  - `ESCALATE`: 0

## Prioritized Findings & Resolutions

### [Issue 1] [`egm-codebase-details`, `egm-implementation-readiness`] - Severity: Blocker

- **Affected Scope:** `plan.md:248-256` (`packages/api/src/agent-viewer.test.ts`)
- **Discrepancy Description:** Adding `GET /macro-sentiment` without adding `"macroSentiment.get"` to `REVIEWED_READS` in `packages/api/src/agent-viewer.test.ts` breaks `bun run test:unit` and `verify:prepush`.
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Added `packages/api/src/agent-viewer.test.ts` to Step 2 and the Target Scope & File Boundary manifest.

### [Issue 2] [`egm-codebase-details`, `egm-implementation-readiness`] - Severity: Blocker

- **Affected Scope:** `plan.md:269-286` (`apps/web/src/app/(portal)/markets/route-files.test.tsx`)
- **Discrepancy Description:** Mounting `<MacroSentimentCard />` in `/markets` without `data-workspace="macro-sentiment"` and updating `route-files.test.tsx` breaks the ordered `[data-workspace]` direct-child test.
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Specified `data-workspace="macro-sentiment"` on `MacroSentimentCard` and added `apps/web/src/app/(portal)/markets/route-files.test.tsx` to Step 3 and the file manifest.

### [Issue 3] [`egm-inventive-catalyst`, `egm-design`] - Severity: Blocker

- **Affected Scope:** `plan.md:33-58, 113-134, 159-162` (Staleness thresholds)
- **Discrepancy Description:** Static thresholds (`UMCSENT > 75d`, Buffett/`DRCCLACBS > 210d`, `REVOLSL > 90d`) are shorter than normal FRED publication lag + inter-release cycles (UMCSENT is already 77d old on 2026-12-17).
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Recalibrated thresholds to publication lag + cadence + buffer (`Buffett/DRCCLACBS > 275d`, `UMCSENT/REVOLSL > 110d`, `UNRATE > 75d`, `DPSACBW027SBOG > 30d`, `T10Y2Y/T10Y3M > 10d`, `NAAIM > 115d`) and added `ingestUpdatedAt` from `openbb_macro_series.updatedAt`.

### [Issue 4] [`egm-implementation-readiness`] - Severity: Blocker

- **Affected Scope:** `plan.md:239-242` (`packages/api/src/contracts/macro-sentiment.ts`)
- **Discrepancy Description:** Exact JSON contract shapes, top-level keys, units, nullability, and error map were not specified for the five Zod schemas.
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Added exact TypeScript/Zod contract shapes, error map, and fixed operator-safe unavailable reasons to `plan.md`.

### [Issue 5] [`egm-design`] - Severity: Blocker

- **Affected Scope:** `plan.md:77-96, 163-183` (Missing Alternatives Considered & Risks/Mitigations)
- **Discrepancy Description:** Missing mandatory Alternatives Considered and Risks & Mitigations sections (including 2 MB NAAIM HTML size cap, deploy-order overdue alerting sequence, and stage-2 FRED burst mitigation).
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Added both sections with concrete trade-offs and mitigations.

### [Issue 6] [`egm-comprehension`, `egm-design`, `egm-zoom-out`, `egm-inventive-catalyst`, `egm-implementation-readiness`, `egm-codebase-details`] - Severity: Blocker

- **Affected Scope:** `plan.md:135-149, 240-270` (Yield-curve timing unification, window bounds, truncation flag, hysteresis, state enum)
- **Discrepancy Description:** Yield-curve timing was duplicated across server (`T10Y2Y`/`T10Y3M`) and `/quant-lab` (`UST*` over 380d) with inconsistent missing-state literals (`"missing"` vs `"no_reading"`), no `windowTruncated` flag, and 1-day crossing noise.
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Unified on one exported `computeYieldCurveTiming` helper from `@darkfactory/api`, canonical enum `"inverted" | "uninverted_recently" | "normal" | "no_reading"`, `windowTruncated: boolean`, `>= 5`-observation inversion persistence for un-inversion detection, 5-year server window (`1825d`), and preserved 380-day `/quant-lab` window with aligned tenor dates.

### [Issue 7] [`egm-comprehension`] - Severity: Blocker

- **Affected Scope:** `plan.md:10, 63-65, 175-176, 188-228` (System ingestion flow & glossary)
- **Discrepancy Description:** Did not explain how Python stdout JSON (`openbb-batch.v1`) flows through `scripts/openbb/tick.ts` -> `openbb.ingest` -> `upsertMacroPoints` to populate both `openbb_macro_series` and `openbb_macro_points`, nor define domain acronyms (`NAAIM`, `FRED`, `Fed Z.1`, `BEA`, `BLS`, `pp`, NAAIM `-200%..+200%` scale).
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Added concise System Context & Glossary section defining the ingestion pipeline, acronyms, and NAAIM scale.

### [Issue 8] [`egm-inventive-catalyst`] - Severity: Major

- **Affected Scope:** `plan.md:63-65, 93-102, 201-235` (Job boundary: FRED vs NAAIM)
- **Discrepancy Description:** Bundling reliable FRED CSVs and fragile `index.naaim.org` HTML scraping into one job hides persistent NAAIM failures under `status: "partial"` (bypassing `openbb.checkSourceOverdue` and `blocked_upstream` backoff).
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Split into two dedicated stage-2 OpenBB jobs: `macro-sentiment` (7 FRED series) and `naaim-exposure` (NAAIM HTML table), both implemented cleanly in `services/openbb/vertex_openbb/jobs/macro_sentiment.py` with independent `OPENBB_JOBS` / `OPENBB_JOB_METADATA` / fixtures.

### [Issue 9] [`egm-zoom-out`, `egm-inventive-catalyst`, `egm-design`] - Severity: Major

- **Affected Scope:** `plan.md:98-101, 202-203, 241-246` (Daily write amplification & 1947 full-history scan)
- **Discrepancy Description:** Daily 26-year consumer-stress backfill (~2,500 rows) and single `1947-01-01` server query across all 13 series waste DB I/O and JS filter work.
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Bounded consumer-stress default collection to `ctx.start(550)` (~18 months; `--since` supports deeper backfill) while keeping `1950-01-01` for quarterly Buffett series (~620 rows), and split `macroSentiment.get` into two parallel `Promise.all` reads (`["NCBEILQ027S", "GDP"]` from `1950-01-01`, remaining 11 series from `addDays(asOf, -1825)`).

### [Issue 10] [`egm-design`] - Severity: Major

- **Affected Scope:** `plan.md:33-39, 103-112` (Buffett Fed Z.1 proxy divergence)
- **Discrepancy Description:** `NCBEILQ027S` (nonfinancial corporate equities including closely-held equity, excluding financials) runs ~30–50 pp above Wilshire 5000 / GDP.
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Documented the Z.1 proxy methodology explicitly in `plan.md` and added a concise `proxyNote` field rendered in the Buffett readout.

### [Issue 11] [`egm-design`, `egm-implementation-readiness`, `egm-inventive-catalyst`] - Severity: Major

- **Affected Scope:** `plan.md:169-175, 205-210` (`parse_naaim_table` edge cases)
- **Discrepancy Description:** `--since` filtering vs empty-parse `ValueError`, missing `<tbody>`, `%` stripping, duplicate dates, HTTP 404 (`None`), and missing optional dispersion column warnings were underspecified.
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Specified all six behaviors explicitly: 2 MB size cap, accept `<tr>` with or without `<tbody>`, strip `%`, check `parsed_count > 0` before applying `first` filter, last-row-wins deduplication, handle `None` from `http_text`, and emit `ctx.warn(...)` on missing optional dispersion headers.

### [Issue 12] [`egm-design`, `egm-implementation-readiness`, `egm-comprehension`] - Severity: Major

- **Affected Scope:** `plan.md:116-163, 243-246` (Math, partial availability, YoY tolerances, tie-breakers)
- **Discrepancy Description:** Underspecified `#16` partial availability, `UNRATE` `min12m` window/min count, YoY tolerances + `prior > 0` guard, NAAIM 4-week tie-breaker + comparison dates, and `asOf` timezone (`America/New_York`).
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Specified per-indicator status/nullability inside `#16`, exact 12-observation trailing window for `UNRATE` (`null` if `< 12`), YoY tolerances (`45d` monthly/weekly, `100d` quarterly) with `prior > 0` guard, earlier-date tie-breaker + `priorDate` for NAAIM 4-week change, and `America/New_York` `asOf` date via `newYorkDate`.

### [Issue 13] [`egm-zoom-out`, `egm-codebase-details`] - Severity: Major

- **Affected Scope:** `plan.md:201-214, 251` (Shared FRED helper & minimal `packages/api/src/index.ts` exports)
- **Discrepancy Description:** Duplicated FRED fetch loop across Python jobs, redundant `--until` check already in `cli.py`, and over-exporting server-only helpers from `packages/api/src/index.ts` (risking `knip`).
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Extracted shared `fetch_fred_series` in `series.py`, relied on `cli.py` for `--until` (plus `_no_symbols` defensive check), and restricted `packages/api/src/index.ts` exports to `contracts/macro-sentiment.ts` and `computeYieldCurveTiming`.

### [Issue 14] [`egm-zoom-out`, `egm-design`, `egm-implementation-readiness`] - Severity: Major

- **Affected Scope:** `plan.md:236-286` (UI helper reuse, research grade, refresh behavior, badge semantics)
- **Discrepancy Description:** Did not specify `researchGrade: "not graded"`, reuse of `addDays`/`daysBetween`/`StatusBadge`/`OperatorAccessRequired`/`describeApiFailure`, polling vs manual refresh behavior, or badge tone mappings.
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Specified all shared helper reuse, `researchGrade: "not graded"`, 5-minute auto-refresh + manual refresh button with in-flight/error handling, and explicit `StatusBadge` tone mappings.

### [Issue 15] [`egm-implementation-readiness`] - Severity: Major

- **Affected Scope:** `plan.md:184-296` (Target Scope & File Boundary manifest)
- **Discrepancy Description:** No consolidated Create / Modify manifest listing every repository-relative path.
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Added explicit Target Scope & File Boundary manifest to `plan.md`.

### [Issue 16] [`egm-codebase-details`, `egm-comprehension`] - Severity: Nit

- **Affected Scope:** `plan.md:215-219, 285-296` (Venv Python for `record.py --replay`, JSON-data boundary note)
- **Discrepancy Description:** Did not name `~/.local/share/vertex-openbb/venv/bin/python` for `record.py --replay` (needed for `openbbVersion`) or clarify allowed test fixtures vs forbidden runtime JSON data files.
- ***AI Suggestion:*** `PROPOSE FIX` (Auto-accepted)
- ***Resolution:*** Named the venv Python interpreter explicitly and clarified Rule 13 (test fixtures and generated `openapi.json` are allowed; runtime app/collector data goes through Postgres).

### [Issue 17] [`egm-zoom-out`] - Severity: Major

- **Affected Scope:** `plan.md:63-65, 151-163, 188-200` (Optional NAAIM dispersion series & `OpenbbMarketsSection` unit formatting)
- **Discrepancy Description:** Suggests dropping `NAAIM_BEARISH`/`NAAIM_BULLISH`/`NAAIM_STDDEV` as YAGNI and warns that `formatMacroValue` in `apps/web/src/features/openbb/view-model.ts` renders `"millions of usd"` and `"billions of usd"` uncompacted.
- ***AI Suggestion:*** `CONTEST` (for dropping the 3 dispersion series) / `PROPOSE FIX` (for `formatMacroValue` compaction)
- ***Justification:*** All three dispersion metrics come from the exact same `index.naaim.org` table row with zero extra network calls (~396 extra rows total) and give operators essential polarization context on extreme readings (`Bearish = -50`, `Bullish = 200`, `Std Dev = 53.76`). However, the `formatMacroValue` catch is real and verified in `apps/web/src/features/openbb/view-model.ts:132-139` (`WALCL` and `RRP` already share those units too!); fixed by adding compact `$` formatting for `"millions of usd"` and `"billions of usd"` in `formatMacroValue` and updating `view-model.test.ts`.

### [Issue 18] [`egm-zoom-out`] - Severity: Nit

- **Affected Scope:** `plan.md:104-176, 285-296` (Anti-weeds detail level)
- **Discrepancy Description:** High-level sections contain field names and workflow boilerplate.
- ***AI Suggestion:*** `DECLINE`
- ***Justification:*** Keeping exact field names and Step 4 verification gates in the single design doc directly satisfies `egm-implementation-readiness` Zero-Decision requirements without creating a second spec file.
