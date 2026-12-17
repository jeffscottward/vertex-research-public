# zoom out report

Target: plan.md (first draft, 217 lines). Goldfish reviewers ran in fresh contexts (OMP task, egm-* agents), 2026-12-14.

## Reviewer: ZoomOut

**Verdict: the design passes the Zoom-Out review with changes. It has 0 blockers, 6 major findings and 3 nits.** Start with ZO-1: the plan never says why the collector reads Yahoo only, against the project's documented IBKR-first rule.

The basic shape is right and as small as it can be. One collector job feeds existing tables. One read-only procedure computes the readouts, and one card shows them. There is no migration and no new table. Using a new job instead of extending `daily-prices` is justified: `daily-prices` only appends, checks the seam, and refuses series that do not exist yet. Most of the findings are about reusing code that already exists and about how ownership of the stored series is checked.

## Findings

### ZO-1 🟡 Major: Yahoo-only collector goes against the documented source order

- **Where:** "Data: the collector" (lines 76–101, "No key, no IBKR"); Phase 1 step 2; Phase 4 step 1.
- **Problem:**
  - `docs/data-sources-and-platform-roles.md` (lines 38 and 41) sets the order for price history and index series as IBKR → Yahoo. It names `^GSPC` and points to `ibkr_history.merged_daily` / `index_daily`. The owner decision "vertex-yahoo-terms-decision" makes Yahoo a fallback only.
  - `services/openbb/vertex_openbb/jobs/daily_prices.py` already does IBKR first, then Yahoo, inside the openbb package: `fetch_unit` (line 276) and `yahoo_rows` (line 264).
  - The plan writes a third Yahoo daily parser (`parse_chart`) and gives no reason for leaving the documented order.
- **Fix:** choose one and write it in the plan.
  - (a) Reuse `daily_prices.fetch_unit` (with `adjust="none"`), or call `ih.merged_daily` / `index_daily` directly. Then add a Risks line about IBKR pacing: `daily-prices` runs in the same `tue-sat@00:30-06:00` window, and IBKR allows 6 requests per 120 s.
  - (b) Keep Yahoo-only, but state the reason (for example the pacing budget, or that BTC-USD, DX-Y.NYB and ^HGX are not available on IBKR). Then add a row for these 19 series to `docs/data-sources-and-platform-roles.md` in Phase 4 (AGENTS.md rule 10).

### ZO-2 🟡 Major: new correlation and weekly-close helpers duplicate existing code

- **Where:** "Readouts", the week rule (lines 107–112); Phase 2 step 3 (`weeklyCloses`, `pairByKey`, `pearson`).
- **Problem:**
  - `packages/api/src/portfolio-combination.ts:182` already exports `pearson(left, right): number | null`. It returns `null` when variance is zero, which is exactly the plan's "zero variance → unavailable" rule.
  - `packages/api/src/sector-rotation.ts:91-117` already exports `isoWeekStart`, `toWeekly` (last close of each Monday–Sunday week) and `isWeekComplete`. That is the same week rule the plan defines.
  - The proposed name `weeklyCloses` already exists in `packages/api/src/research-report-technicals.ts:591` with different behaviour. That version keys weeks by their Friday, so Saturday and Sunday BTC rows would fall into the following week. Two functions with the same name and different rules will get mixed up.
- **Fix:** import `pearson`, `isoWeekStart` and `toWeekly`, and drop the three new helpers from Phase 2 step 3. If they need a neutral home, move them to a shared module in this same change instead of copying them.

### ZO-3 🟡 Major: series ownership becomes a third hard-coded branch, and the job check is missed

- **Where:** "Data: the collector", last paragraph (lines 96–101); Phase 2 steps 1–2.
- **Problem:**
  - `ingest` (`packages/api/src/server/openbb.ts:315-328`) handles `daily_series` with a two-way rule: price series vs `"cboe"`. The plan adds a third case and four new exports: `…_KINDS`, `…_IDS`, `…_SOURCE` and `openbbIsCrossAssetSeriesId`.
  - The plan never mentions `jobWritesSeries` (`packages/api/src/contracts/openbb.ts:1143-1150`). Today that check only says "price series ⇔ `daily-prices`". With the plan as written, `cboe-vol-indices` could write `SPX`, and `cross-asset-prices` could write `VIX`. Both writes would pass, and `createIfMissing` would create the series under the wrong source.
- **Fix:** replace the branches with one table: series id → owning job, kind, source, createIfMissing. Use it in both `ingest` and `jobWritesSeries`. That is one change in the component that owns the rule, it replaces the four new exports, and it closes the cross-job write hole. Add tests that reject a batch from the wrong job.

### ZO-4 🟡 Major: every request loads 26 years of data the readouts never use

- **Where:** Goals 1; "Readouts", first paragraph (line 103: "from 2000-01-01 with one `loadSeries` call"); Phase 2 step 5.
- **Problem:**
  - Each call reads about 21 series × about 6,700 rows, roughly 140k points, and the card asks again every 5 minutes.
  - The furthest back any readout reaches is #13's trend window, which starts 2012-01-01. #10 needs 1260 rows (about 5 years). The others need less than 60 weeks.
  - `market-regime.ts:103` already loads with a bounded lookback (`nyDateOffset(now, -TREND_LOOKBACK_DAYS)`).
- **Fix:** add one named constant, `READOUT_FROM = "2011-12-26"` (the Monday before #13's window), and use it in `loadSeries`. Keeping the backfill from 2000 is fine because it is a one-time job, but give the reason in one line or start the backfill at 2011 as well.

### ZO-5 🟡 Major: the week-completion rule changes #7's value over the weekend

- **Where:** "Readouts", the week rule (lines 107–112: "dropped when … before Saturday").
- **Problem:**
  - Only rows before today (New York) are stored, and BTC trades every day.
  - On Saturday, the week's BTC close is Friday's. On Sunday it becomes Saturday's. On Monday it becomes Sunday's.
  - So #7's `roc4` for the same week changes three times, and an up or down cross can appear and then disappear. The Risks section names this effect but does not fix it.
- **Fix:** use one rule for every series: a week counts only when the request date falls in a later ISO week, i.e. `isoWeekStart(weekDate) < isoWeekStart(today)`. This is simpler, stable, and uses the existing helper from ZO-2.

### ZO-6 🟡 Major: two of the six readouts may not be worth shipping

- **Where:** Problem (lines 30–34); Goals 2–3.
- **Problem:**
  - The project's own research grades #7 "not supported" (p 0.556) and #9 "weak". #10 to #13 have no grade yet; they wait on `vertex-fom-checks-batch2`.
  - Even so, the plan adds a permanent readout on `/markets` for #7. Storing the series is cheap and useful. A main-page row for a signal the research rejects is a feature built ahead of any proof it helps.
- **Fix:** either drop the #7 readout and keep storing `BTC-USD`, or add one sentence to Goals saying why a rejected signal still gets a row on the main page (for example "owner wants to watch it").

### ZO-7 🟢 Nit: the plan's "if" conditions can be settled now

- **Where:** Phase 1 steps 4–5; Phase 2 step 6.
- **Problem and fix:**
  - `services/research/tests/ci-suites-openbb.txt` says every `test_*.py` file under services/openbb must be listed, and the script checks it. Make adding the test file there an unconditional step.
  - `install.test.ts:109` adds up the largest timeout per stage. Stage 1's largest is already 420 (`cboe-option-iv`), so a new 330 s step changes nothing. Remove the `TimeoutStartSec` condition.
  - The OpenAPI command is `bun run openapi:generate` (`packages/api/package.json:56`). Drop "or the repo's script".

### ZO-8 🟢 Nit: stage 1 is chosen, but the reason given points to stage 2

- **Where:** "Data: the collector", Schedule (lines 91–93); Phase 1 step 5.
- **Problem:** the plan says "the same window as `daily-prices`", but `daily-prices` and `yahoo-dividends` (which uses the same Yahoo endpoint) both run in stage 2. The plan puts the new job in stage 1 with the Cboe jobs.
- **Fix:** move it to stage 2 next to `yahoo-dividends`, or write one line saying why stage 1.

### ZO-9 🟢 Nit: freshness setting for the new job is missing

- **Where:** Phase 2 step 1.
- **Problem:** a new name in `OPENBB_JOBS` also needs an `OPENBB_JOB_METADATA` entry (label, `maxAgeHours`, schedule). `openbb.status` uses that entry to flag stale data, and the plan's Risks section counts on stale data being visible.
- **Fix:** list the entry in Phase 2, for example `{ label: "Cross-asset prices", maxAgeHours: 30, schedule: "trading-day" }`.

## Checked and fine

- No conflict with stored series: none of the 19 ids is in the `vertex:series:import` lists or `OPENBB_PRICE_SERIES_KINDS`. `GC=F` and `USO` are already stored.
- The page and readout structure follows existing patterns: `breadth-90-card.tsx` for the card, and `sector-rotation.ts` as a pure module in `packages/api/src`.
- No early caching, no queues, and the right level of detail. The formula table in the feature section is the spec itself, so it is not a level-of-detail problem.

The fastest fixes are ZO-2 (swap in the three existing imports) and ZO-7 (delete three "if" clauses), about 10 minutes of plan edits together. ZO-1 and ZO-3 each need a decision from the plan owner, about 30 minutes each.

---

## Reviewer: Catalyst

**Next action:** fix F1 and F2 first. They are the only findings that change the data path. The rest are small edits to the plan text.

The design's base is sound. It stores data in the existing table (no migration), computes on the server and isolates failures per readout. Six findings: 5 🟡 Major, 1 🟢 Nit. No 🔴 Blocker.

---

### F1 🟡 Major: the Yahoo-only collector breaks the IBKR-first source policy

- **Location:** `## Data: the collector`, line 82 ("No key, no IBKR"). Also Phase 1 step 2 (lines 150–175).
- **False compromise:** the plan treats Yahoo-only as the only way to keep the job simple and stay out of `daily-prices`. But the owner decision of 2026-11-10 (card `vertex-yahoo-terms-decision`) and `docs/data-sources-and-platform-roles.md` both say Yahoo is "Gap filler, last in the source order. IBKR … wins wherever both exist." IBKR already serves `^GSPC`→SPX (`ibkr_history.INDICES`) and all 13 ETFs as STK. The plan also writes a fourth Yahoo chart parser, next to `dividends.py`, `daily_prices.yahoo_rows` and `merged-bars.ts`.
- **Proposed resolution (Intermediary + reuse):** fetch each unit through the existing `ibkr_history.merged_daily` (`adjust="none"`), the same way `daily_prices.fetch_unit` does. This gives IBKR first and Yahoo for the gaps. Ids with no IBKR contract (`^HGX`, `DX-Y.NYB`, `BTC-USD` if no mapping is added) fall through to Yahoo automatically. `DXY` Yahoo-only already has a precedent in `market-health`. Keep the job's own source and its upsert by date. Do not touch the `daily-prices` seam rules. If Yahoo-only is a deliberate choice, write the reason in the plan and add a row to the data-sources doc.
- **Secondary liabilities:**
  - IBKR pacing is 6 requests per 120 s and is shared with the flow collector and the web server. 19 units need about 6.5 min, which is more than the 330 s timeout. A paced unit has to wait for the next hourly tick, and the window allows about 5 ticks.
  - A stored series can mix IBKR and Yahoo rows, with a small seam at the switch date.
  - `market_daily_points` has no per-row `source` column, so you cannot see later which vendor wrote a row.

### F2 🟡 Major: BTC's 7-day week runs on a 5-day schedule, so finished weekly values change later

- **Location:** `## Data: the collector` "Schedule" (line 92), plus the "Week rule" (lines 109–112) and readout #7.
- **Problem:** the step window is `tue-sat@00:30-06:00`. BTC's Saturday, Sunday and Monday UTC rows are first written on Tuesday at 00:30 New York time. But the week rule treats the current week as finished from Saturday (New York). So from Saturday to Monday, BTC's weekly close is its Friday close. On Tuesday it becomes the Sunday close. That week's `roc4`, the side of 0 and the up/down cross can all flip after the card has shown them as final. This hits Silva's exit trigger (#7) directly. The "BTC weekly close differs from Silva's chart" risk (line 139) only mentions the time-zone part.
- **Contradiction:** one shared schedule for equities and a 24/7 asset, versus correct weekly values for that asset.
- **Proposed resolution:**
  - (a) **Segmentation:** add a second step line for the same job, `cross-asset-prices --symbols BTC-USD`, with a daily window such as `mon-sun@00:30-06:00`. Equities keep `tue-sat`.
  - (b) **Self-Service (preferred, together with a):** decide whether a week is finished from the stored rows, not from the clock. A week counts for a pair only when each series has a row dated on or after that series' last session of the week (Sunday UTC for BTC, Friday for `GC=F`). If not, the readout uses the previous week.
- **Secondary liabilities:**
  - (a) adds one more step line and one more rig test case.
  - (b) adds per-series calendar logic to the pure readout module and needs tests for holiday weeks, where Friday has no session.

### F3 🟡 Major: stale or misaligned inputs still return `status: "ok"`

- **Location:** `## Risks`, "Yahoo stops or changes the chart API" (line 137), and `## Readouts` #9, #10, #13.
- **Problem:** the only response to a failed collector is that the date is visible. `^HGX` and `DX-Y.NYB` are the Yahoo symbols most likely to stop updating. The readouts keep reporting values built from inputs with different dates:
  - #10 compares HGX "to its newest close" with SPX "to its newest close". If HGX stalls, those are different days, and the divergence count is wrong without any warning.
  - #9 and #13 pair by week, so a stalled series silently pairs older weeks.
  - Only #11 has an alignment guard ("20 shared dates within the last 30 USO rows").
- **Proposed resolution (Beforehand Cushioning):**
  - Give every readout an `asOf` equal to the newest date that all of its inputs share. Compute the readout at that date.
  - Add a third status, `stale`. Use it when any input's newest date is more than N sessions behind the newest stored `SPX` date. Suggested N: 3 sessions for daily readouts, 1 week for weekly ones. The value is still shown, with the reason text.
  - The card renders `stale` like `unavailable`, but keeps the number visible.
- **Secondary liabilities:**
  - One more status branch in the Zod union, the UI and the tests.
  - The threshold N has to be tuned for exchange holidays, or the readout can briefly show `stale` after a long weekend.

### F4 🟡 Major: the grades the safety claim depends on are not in the API contract

- **Location:** `## Problem` lines 29–30, `## UI` line 130, and Phase 2 step 4 (line 189). The output schema lists no grade field.
- **Problem:** the risk "A readout looks like a trade signal" (line 142) relies on "the card, the API note and the grades". But the Detailed Implementation Plan never says where the grades live. They will end up as constants in the UI. Then the research agent read key, which is allowed on `crossAsset.get` (line 102), receives bare values with no grade. Separately, card `vertex-fom-checks-batch2` will re-grade #11 to #13 and would have to find and edit UI code.
- **Proposed resolution (Extraction):**
  - Put one exported constant `CROSS_ASSET_GRADES` in `packages/api/src/cross-asset-readouts.ts`. Each entry holds: grade, event count, p-value, and source path research/backtests/fom-signals/README.md (gap-analysis PR).
  - Return the grade in every readout, both `ok` and `unavailable`, plus a fixed `note: "Research context only. Not a trade signal."` in the response.
  - The UI only renders what it receives.
- **Secondary liabilities:**
  - Every re-grade is a code change plus a regenerated `openapi.json`.
  - The response is slightly larger.

### F5 🟡 Major: series ownership comes from the id, not from the job that sends it

- **Location:** `## Data: the collector` lines 96–99, and Phase 2 steps 1–2 (lines 180–183).
- **Problem:** `jobWritesSeries` in `packages/api/src/contracts/openbb.ts` (around line 1144) is binary: `openbbIsPriceSeriesId(id) === (job === "daily-prices")`. The cross-asset ids are not price ids. So any non-`daily-prices` job, such as `cboe-vol-indices`, would pass validation when it sends `SPX` rows. The ingest would then stamp those rows with the cross-asset source, because the source is chosen by id. The reverse also passes: `cross-asset-prices` could send `VIX` rows. The "this source owns the series, so corrections replace" guarantee (line 98) therefore rests on convention only. The plan never mentions this function.
- **Proposed resolution (Intermediary, explicit routing table):** replace the binary check with a job → id-set map, for example `{ "daily-prices": PRICE_IDS, "cboe-vol-indices": VOL_IDS, "cross-asset-prices": CROSS_ASSET_IDS }`. Reject any `daily_series` row whose id is not in its job's set. Add this as Phase 2 step 1b, with a test in `openbb-server.test.ts`.
- **Secondary liabilities:**
  - Every future `daily_series` job must register its id set.
  - Some existing ingest tests may need fixture updates.

### F6 🟢 Nit: every 5-minute poll reloads full history for a nightly dataset

- **Location:** `## Readouts` line 105, and Phase 2 step 5 (line 193): `loadSeries(..., { from: "2000-01-01" })`. Also `## UI` line 132.
- **Problem:** each request loads about 21 × 6,500 rows (≈140k rows × 6 columns), per open tab, every 5 minutes. The data changes once a night. The oldest date any readout uses is 2012-01-01 (#13). Every other readout needs at most about 5 years: #10 uses 1,260 rows, #7 uses 52 + 4 weeks. `market-regime.ts` uses a 400-day lookback for the same kind of read.
- **Proposed resolution:**
  - First, and simplest (not an optimization): load from `2011-12-01`, or make two calls (`SPX` and `DBC` from 2011-12, the rest from today minus 6 years). That cuts the rows read by about 40–75%.
  - Optional, **Preliminary Action**: memoize `computeCrossAssetReadouts` in process, keyed by `latestPoints(ids)` (one cheap query), so it only recomputes after the nightly ingest.
  - Keep the 2000-01-01 backfill. Storage is cheap.
- **Secondary liabilities:**
  - A hard-coded earliest date becomes wrong if someone later widens a readout's window. Derive it from the readout constants.
  - The memo is per process: it needs a size limit of 1 and a test-reset seam like `setMarketRegimeOptionsForTesting`.
- **Also fix:** line 24 says sector ETF closes are "read live from Yahoo by `/sector-rotation`". `sector-rotation.ts` actually reads through `merged-bars.ts`, which is IBKR first and Yahoo for the gaps. Correct that sentence.

---

**Smallest next step (about 2 minutes):** open `plan.md` line 92 and add the BTC daily step line from F2(a).
