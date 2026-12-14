# critic report

Target: plan.md (first draft, 217 lines). Goldfish reviewers ran in fresh contexts (OMP task, egm-* agents), 2026-12-14.

## Reviewer: DesignCritic

Fix first: add an `## Alternatives Considered` section to `plan.md` (F1). The standard treats its absence as an automatic fail.

Review of lines 1–144 of `docs/vertex-rebuild/designs/fom-cross-asset-series/plan.md`, checked against `feature-spec-standard.md`. Result: 2 Blockers, 10 Majors, 6 Nits.

---

### F1 · 🔴 Blocker · No "Alternatives Considered" section (whole FeatureRange)

**Problem:** The standard's Alternatives Rule fails any spec that proposes one path without rejected alternatives. The plan justifies small choices along the way (BTC kind at lines 68–69, `adj_close` null at lines 71–74), but it never weighs other designs. Obvious candidates it skips:

- extend `daily-prices` (`OPENBB_PRICE_SERIES_KINDS`), which already has seam checks, instead of adding a new job;
- use FRED (SP500, dollar index) or IBKR instead of Yahoo for some series;
- store weekly closes or precomputed readouts instead of daily rows;
- keep computing from live Yahoo reads, as `market-health.ts` and `/sector-rotation` do today.

**Fix:** Add `## Alternatives Considered`. Give each rejected option one concrete trade-off, for example: "daily-prices: its 2 % seam check and append-only rule block the 10-day Yahoo correction we want; its IBKR path has pacing limits."

### F2 · 🔴 Blocker · The week rule closes weeks before their data exists (lines 109–113, readouts #7, #9, #13)

**Problem:** A week counts as finished from Saturday (New York). The data for that week arrives later:

- **Equities and gold:** Friday's rows land only with the Saturday 00:30–06:00 run. GC=F can lag further, because `daily-prices` runs its units 20 minutes apart and can refuse a unit on the seam check until a manual repair.
- **BTC:** the collector runs Tuesday to Saturday only (line 93). The Saturday and Sunday UTC rows of BTC-USD are first stored on Tuesday.

So between Saturday and Tuesday the "finished" week's BTC weekly close is Friday's UTC close. On Tuesday it silently becomes Sunday's close. `roc4`, the newest cross and the exit-trigger low can flip for a week already shown as final. The same happens to SPX/HGX/DBC weeks whenever Friday is not yet stored. The readout cannot be repeated, and its cross flag can be wrong.

**Fix:** Pick one of these:

- (a) Define the weekly close of every series, BTC included, as the last row dated on or before the week's last NYSE session (Friday, or Thursday in a holiday week). This also matches gold's Friday close.
- (b) Keep Monday-to-Sunday weeks, but count a week as finished only when each paired input has a row dated on or after that week's last expected date (Friday for NYSE series, Sunday for BTC). Otherwise drop the week and report `unavailable` or `pending`.

State the rule in the doc and add a test for the Saturday-before-ingest case.

### F3 · 🟡 Major · Splits break the stored close history (lines 71–74, 83–84)

**Problem:** The plan explains why `adj_close` stays null (Yahoo rescales history after dividends). Yahoo's chart `close` is split-adjusted, so a split causes the same problem. The 10-day window rewrites only recent rows, which leaves older stored rows on the old scale. This universe has had splits before (SOXX 3:1 in 2024, USO 1:8 in 2020). After a forward split of KWEB, `kwebNewLow` fires falsely, #11 and #12 correlations are invalid for 20 or 60 days, and the stored history stays wrong for good.

#### Fix

- State that `close` is split-adjusted.
- Request `events=split` (the same endpoint as `yahoo-dividends`) or check the ratio between the stored and fetched close on the oldest overlapping day.
- When a split shows up, re-fetch that series from 2000 and replace it, or fail it with a warning that names the repair command.

### F4 · 🟡 Major · Ingest ownership is not tied to the job (lines 95–99)

**Problem:** `jobWritesSeries` in `contracts/openbb.ts` only separates daily-prices ids from all other ids. Under the plan, any other job (for example `cboe-vol-indices`) could post SPX or BTC-USD rows and `ingest` would write them under the cross-asset source. The design leans on source ownership ("a series this source owns is upserted by date"), but never says which job may write these ids.

**Fix:** Extend `jobWritesSeries` so the cross-asset ids are accepted only from `cross-asset-prices`, and the job writes only those ids, never GC=F or USO. Add a refine test.

### F5 · 🟡 Major · Readouts can be stale while looking current (lines 103–107, 119–120, 137–138)

**Problem:** #11 needs "20 shared dates within the last 30 USO rows". If USO is stuck (a refused seam keeps it stale until a manual repair), the window slides back to old dates and still returns `ok`. The same applies to #12, and to #7 with a stale GC=F. The Risks section's line "stale data is visible" holds only if the reader compares input dates by hand.

#### Fix

- Anchor every window to the expected last session (NYSE calendar: `previousNyseTradingDay` already exists; calendar day for BTC), not to the rows that happen to be stored.
- Return `status: "stale"` or `unavailable` when any input lags by more than N sessions (suggest 2, matching `OPENBB_PRICE_FRESHNESS_MAX_SESSIONS`).

### F6 · 🟡 Major · No per-series freshness monitoring (lines 90–94, Risks)

**Problem:** A symbol that fails every night leaves the run `partial`. `OPENBB_JOB_METADATA` counts a partial run as usable, so the job never goes overdue and HGX (for example) can rot unnoticed. `price-freshness` checks only `OPENBB_VOL_INDEX_IDS` and `OPENBB_PRICE_SERIES_IDS`, so none of the 19 new ids is covered. The plan also gives no `maxAgeHours` or schedule for the new job.

#### Fix

- State the `OPENBB_JOB_METADATA` entry (for example `trading-day`, 30 h).
- Either add the 19 ids to freshness monitoring (BTC on a calendar-day rule) or add a "failed symbol for 2 or more nights" warning or alert.
- Add this as a row in Risks.

### F7 · 🟡 Major · Bad Yahoo values are written unchecked (lines 88–89, 139–140)

**Problem:** `daily-prices` has a 2 % seam check. This job writes whatever Yahoo returns. Yahoo occasionally returns a zero, a spike or a frozen value for indices like ^HGX or DX-Y.NYB. The "next run overwrites" mitigation works only if Yahoo corrects itself within 10 days. Bad rows already in the backfill stay forever, and they can set the #10 five-year peak.

#### Fix

- Before writing, check: close > 0, low ≤ close ≤ high when present, and a daily move above a per-kind limit (for example 25 % for ETFs and indices, 40 % for BTC) gives a warning and skips the row or series.
- Name the repair command (backfill with `--since <date>`).

### F8 · 🟡 Major · Each request loads 26 years of data with no cache (lines 104–106, UI line ~131)

**Problem:** Every request loads 21 series from 2000-01-01: about 120–130k rows × 6 columns. That happens per open `/markets` tab every 5 minutes, plus agent reads, while the data changes once a night. Only #13 needs 2012 onward, #10 needs about 5 years, and the rest need under 2 years. `market-regime.ts` already uses a lookback range.

#### Fix

- Load each series with its own `from`: SPX/DBC from 2011-12-01, HGX/SPX about 6 years back, the others about 400 days.
- Or keep the 2012–2021 fit as constants, refit only when the stored series checksum (`source_sha256`) changes, and memoise the response on the newest `imported_at`.
- Raise the UI refresh to 30–60 minutes.

### F9 · 🟡 Major · Dividends do matter for #13 (lines 71–74, 121)

**Problem:** The "few thousandths" argument covers 20-day correlations only. #13 compares a 10-year price-only level against a fitted trend. DBC pays a December distribution each year (large in 2022–2023 as T-bill yields rose), so a price-only series drifts down by the sum of those payouts. That can move the distance-from-trend by several percent and can flip `above`/`below`. #7's ROC on GC=F has a related problem: continuous-futures roll jumps.

**Fix:** Either quantify the effect with the dry-run data, or derive a total-return close for DBC from Yahoo `adjclose` once at backfill and splice new rows with the seam ratio, as `daily-prices` does. State the GC=F roll effect on ROC(4) near 0 in Risks.

### F10 · 🟡 Major · Readouts may not match the research grades shown beside them (lines 23–28, 109–121)

**Problem:** The card shows "not supported (p 0.556)" and "weak (p 0.156)" next to values. Nothing confirms that the readout definitions match the definitions those grades were computed with: week boundary, gold source (GC=F vs spot), levels vs returns, 10-week window. If they differ, the grade describes a different signal.

**Fix:** For #7 and #9, cite the exact definition in research/backtests/fom-signals (gap-analysis PR) and state "same definition", or label the grade "graded on a different definition". Require `vertex-fom-checks-batch2` to grade #10–#13 on these exact definitions.

### F11 · 🟡 Major · Isolation stops at the fetch (lines 90–91)

**Problem:** The fetcher isolates failures per symbol, but the tick does not. `daily_series` is in `APPEND_TABLES`, so after one failed 2,000-row chunk the tick posts no later chunk of the table. One bad series (a `BAD_REQUEST` from validation) therefore blocks every later series in that run, nightly and during the about-60-chunk backfill. The append-only rule does not apply to source-owned upserts anyway.

**Fix:** Say so in the doc. Either post this job's rows per series (one series per chunk group) and continue after a failed series, or exempt source-owned upsert ids from the stop-after-failure rule.

### F12 · 🟡 Major · The #10 "peak" definition has no stated source (line 118, Problem line 18)

**Problem:** Silva's signal counts trading days the S&P keeps rising after an HGX peak, which reads like a recent local top. "Highest close in the last 1260 rows" can be years old, so the day count and SPX change become meaningless. 1260 rows equals 5 years only if Yahoo's ^HGX has no gaps.

#### Fix

- Cite the source definition (`concepts/signals.md`), or define the peak as a local top (for example the highest close with no higher close in the next N sessions, within the last 252 sessions).
- Use a calendar range instead of a row count.

### F13 · 🟢 Nit · Ambiguous terms in the readout table (lines 109–121)

#### Problem

- "UTC calendar date of the stored row": stored rows carry exchange-local dates, not UTC.
- `ratio_(w-4)`: the 4th paired row back, or 4 calendar weeks back?
- "week index" (#13): array position or calendar weeks?
- `dxyStretched` "20-row high": highest high or highest close?
- `kwebNewLow`: low compared with lows, or with closes?

**Fix:** Define each term:

- the stored date is the exchange-local trading date;
- `w-4` is 4 calendar weeks back, and missing means unavailable;
- week index counts calendar weeks from 2012-01-02;
- name the column for each comparison.

### F14 · 🟢 Nit · The DXY open from Yahoo may be unreliable (line 120)

**Problem:** DX-Y.NYB trades almost 24 hours. Yahoo's daily `open` for it is often the previous close or from a session boundary unrelated to NYSE, so `dxyRedBar` may not match Silva's chart.

**Fix:** Check 20 days of the dry run against a charting source and record the result, or define the red bar as close below the previous close.

### F15 · 🟢 Nit · Six identical runs a night (lines 92–94)

**Problem:** The job runs hourly from 00:30 to 06:00: up to 6 full runs of 19 Yahoo calls, each rewriting the same rows and recomputing every series checksum.

**Fix:** Skip a symbol whose stored last date already equals the expected session, as `daily-prices` does.

### F16 · 🟢 Nit · Yahoo rate limits are handled as plain errors (lines 81–82, Risks)

**Problem:** A 429 or 403 from Yahoo becomes `error`/`forbidden`, not `blocked`, so the blocked-streak backoff never applies. The rig's IP also hits Yahoo from `yahoo-dividends` and the Yahoo fallback in `daily-prices` in the same window.

**Fix:** Add spacing between requests (like `yahoo_chains.REQUEST_SPACING_S`). Add a Risks row on throttling and how a 429 is classified.

### F17 · 🟢 Nit · The stage choice conflicts with the steps-file comment (line 92)

**Problem:** The plan puts the job in "stage 1". The `vertex-openbb.steps` header says stage 1 is Cboe, CFTC and Fed, and stages are split to bound peak memory.

**Fix:** State why stage 1 (it avoids running Yahoo calls at the same time as stage-2 `daily-prices` and `yahoo-dividends`) and update the steps-file comment.

### F18 · 🟢 Nit · No storage or ingest sizing (Goals lines 32–37)

**Problem:** There are no numbers for storage or ingest volume.

**Fix:** Add one line: about 120k rows (about 15 MB) at backfill, about 60 ingest chunks, about 13 MB of fetcher stdout (cap 64 MB), and about 19 × 5 rows a night.

---

Next: add the `## Alternatives Considered` section (F1), then rewrite the week rule at lines 109–113 (F2). About 30 minutes for both.

---

## Reviewer: Structural

**Next action:** add a `## Alternatives considered` section between `## UI` (line 126) and `## Risks` (line 135). It is the only Blocker, because the standard's Alternatives Rule fails the spec without it.

### Structural review: `fom-cross-asset-series/plan.md`, lines 1–144

**Scope:** lines 1–144, checked against `feature-spec-standard.md`. I checked heading order, template sections, tables and symmetry. Supporting evidence: 36 of the 50 `designs/*/plan.md` files have an Alternatives section, and the two source files cited in the Problem section do not exist on this branch.

**Heading map:** H1 (line 1), then H2s at Problem 8, Goals 32, Non-goals 41, Data: the stored series 50, Data: the collector 76, Readouts 101, UI 126, Risks 135. No heading level is skipped, and there are no H3s in this range.

## Findings

### S1 · 🔴 Blocker · there is no Alternatives section anywhere in lines 1–144

- **Problem:** The standard says a spec fails if it proposes one path without showing that other designs were considered and rejected for stated reasons. Lines 68–74 contain two rejections as asides (no crypto kind, no adjusted close). Real alternatives are never weighed, for example:
  - keep the live Yahoo reads and cache them;
  - add the series to the existing `daily-prices` job instead of a new job;
  - use IBKR or another source instead of the Yahoo chart API;
  - compute the readouts in the collector and store them, instead of on every GET;
  - use a real CRB or BCOM series instead of DBC for #13.
- **Fix:** add `## Alternatives considered` after `## UI`. Give each alternative an H3 (`### Alternative A: …`), as `ci-runner-release-label/plan.md` does. Each one needs a short description and a concrete reason for rejection (cost, a needed migration, a rule-13 conflict, freshness, source licence). Move the reasoning from lines 68–74 there and leave one-line pointers behind.

### S2 · 🟡 Major · `## Risks` (lines 135–144) does not cover what the standard requires

- **Problem:** The standard asks for "Risks & Mitigations" covering failure modes, security and scalability. The four bullets are all data-quality or presentation risks, and the risk/mitigation split is inconsistent:
  - "BTC weekly close differs" (line 141) only says the readout states the week rule. It does not say what reduces the risk.
  - Security is missing: the endpoint is also exposed to the research-agent read key (line 104).
  - Scalability is missing: each GET loads 21 series from 2000-01-01, about 140k rows, and every open card repeats this every 5 minutes (line 131). No cache or bound is mentioned.
  - The one-time 26-year backfill against an unofficial Yahoo endpoint is not covered.
- **Fix:**
  1. Rename the heading to `## Risks & Mitigations`.
  2. Turn the bullets into a table with the columns `Risk | Impact | Detection | Mitigation`.
  3. Add rows for read-key exposure, the per-request load size and caching, and Yahoo rate limits during backfill.

### S3 · 🟡 Major · no "Proposed Architecture" container; design content is spread across four peer H2s

- **Problem:** "Data: the stored series", "Data: the collector", "Readouts" and "UI" are all H2s at the same level as Problem and Goals. Other problems:
  - Nothing names the end-to-end flow (Yahoo → fetcher → `openbb.ingest` → `market_daily_points` → `crossAsset.get` → card), even though it is the core architecture.
  - The `openbb.ingest` paragraph (lines 95–99) is API-side behaviour but sits under "the collector".
  - "Readouts" (lines 101–124) mixes the oRPC contract and access rules (103–107) with the maths definitions (109–124).
- **Fix:**
  1. Add `## Proposed architecture` with a 3–5 line data-flow paragraph or list.
  2. Demote the four sections to H3: `### Stored series`, `### Collector`, `### Ingest`, `### API: crossAsset.get`, `### Readout definitions`, `### UI`.
  3. Move lines 95–99 into `### Ingest`.

### S4 · 🟡 Major · the readouts table (lines 114–121) has asymmetric rows and leaves out each readout's "unavailable" rule

- **Problem:** Every row puts inputs, maths, outputs and thresholds into one Definition cell of 60–90 words.
  - Rows 7, 9, 10 and 13 say "Returns …". Row 11 says "Rows sorted…". Row 12 never states its output set.
  - Only #11 gives a minimum-data rule ("20 shared dates within the last 30 USO rows"). The others fall back on the generic "too few rows" (line 106), so an implementer has to guess:
    - #7: at least 5 finished weeks;
    - #9: at least 10 paired weeks;
    - #10: does it need the full 1260 rows?
    - #12: at least 60 shared dates;
    - #13: how many weeks inside 2012–2021?
- **Fix:** split the table into the columns `# | Readout | Inputs | Computation | Returned fields | Unavailable when | Grade`. Fill "Unavailable when" for every row, and keep each cell to one or two sentences.

### S5 · 🟡 Major · the research grade per readout is never shown in one place

- **Problem:** Goal 3 (line 38) and the UI section (line 129) require a grade next to each value. The grades are only in prose: line 27 gives #7 and #9, and line 29 says #10–#13 are ungraded. The UI section then adds a third label, "not graded".
- **Fix:** add a `Grade` column to the readouts table (`not supported`, `weak`, and `not graded` for #10–#13), with the source citation once in the table caption.

### S6 · 🟡 Major · the provenance references can't be opened from this document

- **Problem:** Line 10 cites docs/specs/research/figuringoutmoney-gap-analysis.md (gap-analysis PR) and "PR from `ws/figuringoutmoney-gaps`". Line 27 cites research/backtests/fom-signals/README.md (gap-analysis PR) "on the gap-analysis branch". Neither file exists in this worktree, and no PR number or URL is given. The table header (line 14) cites an external knowledge-base path, `trading/figuringoutmoney`, `concepts/signals.md`. The p-values and event counts behind the displayed grades can't be checked.
- **Fix:** replace "PR from `ws/…`" with the PR number and a link. Pin the two files to that PR's commit SHA, or say plainly that they arrive with that PR and that it must merge first.

### S7 · 🟢 Nit · the stored-series table (lines 54–63) is inconsistent

- **Problem:**
  - One id per row for rows 56–61, but grouped rows at 62–63, which use different separators (comma-separated vs space-separated).
  - The "Yahoo symbol" column says "same" instead of a value.
  - The "First Yahoo row" column mixes full dates (`2014-09-17`), bare years (`1970`), a pair (`2001, 2015`) and a value with exceptions in brackets (`1998 (XLC 2018, XLRE 2015)`).
  - Goal 1 says 19 series, but the table has 8 rows. The reader has to count, and Phase 1 step 1 ("in the order of the data table") depends on that order.
- **Fix:** one row per series id (19 rows), the explicit Yahoo symbol in every row, ISO dates throughout (or years throughout, with a note), and a "19 series" caption.

### S8 · 🟢 Nit · readout names don't match between the two six-row tables

- **Problem:**
  - #13 is "S&P 500 / commodity index ratio vs its 2012-2021 trend" at line 21 but "SPX / DBC ratio vs 2012-2021 line" at line 121.
  - #12 is "KWEB vs US dollar index (DXY) inverse correlation and daily reversal" at line 20 but "KWEB / DXY" at line 120.
  - The detailed plan then calls #13's function `spxCrbTrend`, a third name.
- **Fix:** pick one short name per signal and use it in both tables, the UI row labels and the function names. Or add a "Short name" column to the Problem table.

### S9 · 🟢 Nit · the numbering gap (#8) is not explained

- **Problem:** The title and both tables cover #7 and #9–#13. A reader can't tell whether #8 was left out on purpose or by mistake.
- **Fix:** add one sentence after the Problem table, for example "#8 is computable from stored data; see the gap analysis."

### S10 · 🟢 Nit · the before/after figure doesn't match the text

- **Problem:**
  - The BEFORE panel lists "HGX, SPX, DBC, KWEB, BTC: not stored". It leaves out DXY and the sector ETFs, which lines 23–25 also say are not stored.
  - The AFTER panel's storage box has no "Postgres" label, while the BEFORE box does. Storage in Postgres is Goal 1.
  - The `ingest` / oRPC step is missing from the AFTER flow.
  - The alt text (line 6) is just "Before and after".
  - The SVG has no `<title>` or `<desc>` element.
- **Fix:**
  1. Add "DXY, sector ETFs" to the BEFORE note.
  2. Label the AFTER store "Postgres (`market_daily_points`)" and show the `openbb.ingest` arrow.
  3. Use descriptive alt text, for example "Before: live Yahoo reads, six signals missing. After: nightly job stores 19 series in Postgres; crossAsset.get serves six readouts."
  4. Add `<title>` to the SVG.

### S11 · 🟢 Nit · the metadata (lines 3–4) is a run-on sentence

- **Problem:** Card id, date, base branch, SHA and flow are packed into one sentence. Sibling plans with an `## Overview` section, or a field list, are easier to scan.
- **Fix:** turn it into a field list: `- **Card:** …`, `- **Date:** …`, `- **Base:** … @ b76608684`, `- **Flow:** full`.

### S12 · 🟢 Nit · Goals and Non-goals use different list styles

- **Problem:** Goals (lines 34–38) is a numbered list; Non-goals (lines 43–48) is a bulleted list. The standard names a single "Goals & Non-Goals" area.
- **Fix:** use one list style for both. Optionally merge them into `## Goals & Non-goals` with H3 children, as `open-orders-refresh/plan.md` does.

### S13 · 🟢 Nit · no feature-level acceptance criteria

- **Problem:** Success is only defined procedurally, in Phase 4 of the detailed range (line ~209). Sibling plans (`charts-forex-cash`, `openbb-option-iv-second-source`) have an acceptance section in the spec itself. Without one, the Goals can't be checked before the detailed plan is read.
- **Fix:** add `## Acceptance criteria` after Risks with 4–6 checkable lines. Examples:
  - all 19 ids have rows from their first Yahoo date;
  - `crossAsset.get` returns six readouts with status `ok` on the real backfill;
  - the card shows the grade and as-of date for each readout;
  - one missing series makes only its own readout unavailable.

### S14 · 🟢 Nit · the "Week rule" paragraph (lines 109–112) floats between the contract prose and the table

- **Problem:** It applies to #7, #9 and #13 only, but sits as an unlabelled paragraph before the table.
- **Fix:** give it its own heading (`#### Week rule`, or `### Week rule` after S3), or make it a footnote of the table referenced from rows 7, 9 and 13.

## Count

There is 1 🔴 (S1), 5 🟡 (S2–S6) and 8 🟢 (S7–S14). S1 has to be fixed for the spec to pass the standard. S2–S5 are about 30–45 minutes of editing together: one new heading layer and two tables rebuilt.

---

## Reviewer: Style

**Next action:** fix S6 first (plan.md lines 212–214). The planned live check cannot pass as written. The 10-day fetch it uses has too few rows for any of the six readouts.

Review complete: plan.md lines 1–217, 6 Major and 15 Nit, no Blockers. I checked the claims against `cli.py`, `context.py`, `vertex-openbb.steps`, `install.test.ts`, `ci-suites-openbb.txt`, `packages/api/src/server/openbb.ts`, `package.json` and `AGENTS.md`.

## 🟡 Major

### S1 — Lines 109–112 (week rule)

- **Problem 1:** "(UTC calendar date of the stored row)" contradicts Phase 1, line 159. That step stores equity and index rows by their exchange time zone date, which is New York.
- **Problem 2:** "only finished weeks count" is wrong for BTC. On Saturday the current week counts as finished, but the Saturday and Sunday BTC rows are not stored yet. Readout #7 then changes on Monday. The risk at line 141 only covers Silva's time zone, not this. CALIBRATE.
- **Fix:** Write "a week is Monday to Sunday of the stored row date". Then either drop the newest week for #7 until its Sunday row exists, or state that "the BTC weekly close is the Friday close until the Sunday row arrives".

#### S2 — Line 143 (risk: readout looks like a trade signal)

- **Problem:** The fix it names depends on "the API note", but Phase 2 (lines 189–191) never adds a note or description to the contract.
- **Fix:** Add this to Phase 2, step 4: "Contract description: 'Research context only. Not a trade signal.'" Otherwise, remove "the API note".

#### S3 — Line 170

- **Problem:** "if that list names test files" hedges a fact you can check. The header of `ci-suites-openbb.txt` says every `test_*.py` under `services/openbb` must be listed, and the script checks this. CALIBRATE.
- **Fix:** "Add `../openbb/tests/test_cross_asset.py` to `services/research/tests/ci-suites-openbb.txt`."

#### S4 — Lines 173–174

- **Problem:** "update `TimeoutStartSec` … if `install.test.ts` requires it" is another hedge you can settle now. The test adds up the longest timeout of each stage plus 10 s. Stage 1 already has a 420 s step (`cboe-option-iv`), so a new 330 s step changes nothing. DROP.
- **Fix:** Remove the clause, or write "No `TimeoutStartSec` change: the stage 1 maximum stays 420 s."

#### S5 — Line 193

- **Problem:** `CROSS_ASSET_INPUT_IDS` is not defined anywhere. Line 179 defines only `OPENBB_CROSS_ASSET_SERIES_IDS`, which holds the 19 new ids. The read needs 21 ids, because line 104 adds `GC=F` and `USO`.
- **Fix:** Define it in Phase 2, step 3 or 5: "`CROSS_ASSET_INPUT_IDS` = the 19 ids plus `GC=F` and `USO`."

#### S6 — Lines 212–214 (verification)

- **Problem 1:** "a real dry run" is not a defined operation. The CLI has no dry-run flag.
- **Problem 2:** `--since <10 days>` is not a valid value, because `--since` takes `YYYY-MM-DD`. Ten days is already the default.
- **Problem 3:** "the readout function on real Yahoo rows from that dry run" cannot work. Ten days of rows give every readout the status `unavailable`: #9 needs 10 weekly closes, #11 needs 20 shared dates and #10 needs up to 1260 rows. CALIBRATE.
- **Fix:** Give the exact fetch-only command with no ingest. Run it with `--since 2011-01-01` or earlier, then run `computeCrossAssetReadouts` on those rows. Pass condition: rows for all 19 ids, and six readouts with `status: "ok"`.

#### S7 — Line 74

- **Problem:** "a dividend changes a 20-day correlation by a few thousandths at most" is a number with no source or measurement behind it. CALIBRATE.
- **Fix:** Cite a measurement, or narrow the claim: "A dividend changes one close by its yield (about 0.1–1%). The readouts accept this error."

## 🟢 Nit

### S8 — Line 197

- **Problem:** `server/operator-access.ts` and `server/handler.ts` break the rule at lines 147–148 that all paths start at the repository root.
- **Fix:** Use packages/api/src/server/….

#### S9 — Line 199

- **Problem:** "or the repo's script" hedges a fact you can check. `openapi:generate` exists in the root `package.json` (line 69). DROP.
- **Fix:** Keep only `bun run openapi:generate`.

#### S10 — Lines 47 and 71

- **Problem:** "`adj_close` null" appears twice: as a non-goal and in the Data section.
- **Fix:** Shorten the non-goal to "No total-return series." Keep the reason in the Data section.

#### S11 — Line 68

- **Problem:** "Kind `index` means 'a quoted level without an adjusted close'" is not defined in the code. The repository only checks `etf|future|index|derived`. It also does not tell kinds apart, because the ETF rows here also have a null adjusted close. CALIBRATE.
- **Fix:** "The repository accepts etf, future, index and derived. BTC uses `index` because there is no crypto kind."

#### S12 — Lines 86–87

- **Problem:** "the same rule keeps every finished UTC day before the New York date" says the rule again in harder words.
- **Fix:** "For `BTC-USD`, Yahoo dates rows in UTC. The same before-today rule applies to that UTC date."

#### S13 — Line 98

- **Problem:** "The repository rule then decides" does not name the rule.
- **Fix:** "`upsertPoints` replaces points by date when the stored series source equals this source. For a series another source owns, it only appends after the last date."

#### S14 — Line 116 (also lines 118 and 120)

- **Problem:** Some table cells run about 80 words over 4–5 sentences. They are hard to scan.
- **Fix:** Move the exit-trigger fields of #7 and the setup flags of #12 into short lists below the table.

#### S15 — Line 123

- **Problem:** "Every value is a finite number" is too broad. The readouts also return dates, sides, cross labels and booleans.
- **Fix:** "Every numeric value is finite and rounded to 4 decimals."

#### S16 — Lines 129–130

- **Problem:** The grade labels are inconsistent: only the first one has the "research grade:" prefix.
- **Fix:** List the exact strings: "research grade: not supported", "research grade: weak", "research grade: not graded".

#### S17 — Line 29

- **Problem:** "these grades" includes signals that have no grade yet.
- **Fix:** "#7 and #9 show their grade. #10 to #13 show 'not graded'."

#### S18 — Lines 10–12

- **Problem:** One sentence carries three parentheticals.
- **Fix:** Split it: "Card `…gap-analysis` reviewed the @figuringoutmoney signals (docs/specs/…). It found six cross-asset signals that Vertex cannot compute, because their inputs are not stored."

#### S19 — Line 147

- **Problem:** "Each phase has its own tests" is not true for Phase 4. It adds no tests; it runs them.
- **Fix:** "Phases 1 to 3 add tests."

#### S20 — Line 204

- **Problem:** "gateway pattern" is jargon with no definition here.
- **Fix:** "an optional `gateway` prop that defaults to a browser gateway, as in `breadth-90-card.tsx`."

#### S21 — Line 141

- **Problem:** "The readout states the week rule" names no place where it does. The UI section (lines 128–133) does not show it.
- **Fix:** Add the week rule to the card text or the contract description, and name that place here.

#### S22 — Lines 139–140

- **Problem:** "The next run overwrites the last 10 days" implies the wrong value gets fixed. It is only fixed if Yahoo corrects it. CALIBRATE.
- **Fix:** "If Yahoo corrects the value within 10 days, the next run replaces the stored row."

Fixing S1–S7 takes about 20 minutes; most are one-line edits. The 15 Nits take about 15 minutes.

Next: go to plan.md line 213 and replace `--since <10 days>` with `--since 2011-01-01` (S6).
