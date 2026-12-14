# comprehension report

Target: plan.md (first draft, 217 lines). Goldfish reviewers ran in fresh contexts (OMP task, egm-* agents), 2026-12-14.

## Reviewer: Comprehension

## What the feature does (paraphrase)

Vertex wants to compute six of Michael Silva's "@figuringoutmoney" cross-asset signals (#7, #9, #10, #11, #12, #13). It can't today because their inputs are not stored. Bitcoin, sector ETF and DXY prices are only read live from Yahoo, and S&P 500, HGX, DBC and KWEB are not read at all. The feature stores daily price history for 19 public series from 2000 onward and computes six "readouts" from it:

- #7: BTC/gold 4-week rate of change.
- #9: SPX/HGX 10-week correlation.
- #10: HGX peak divergence.
- #11: USO correlation scan across 13 sector ETFs.
- #12: KWEB/DXY setup.
- #13: SPX/DBC ratio against its 2012–2021 trend line.

Each readout appears in one card on `/markets`, next to its research grade. The readouts are for research context only and never drive orders.

## How it is built (paraphrase)

A new Python job, `cross-asset-prices`, runs in the existing OpenBB service. Every hour between 00:30 and 06:00 (New York), Tuesday to Saturday, it pulls the last 10 days of daily bars from Yahoo's public chart API, dropping the bar for the session still in progress. It sends them as `daily_series` rows to the API's `openbb.ingest`, which upserts them into the existing `market_daily_series` / `market_daily_points` tables. No new table or migration is needed. A one-time manual run with `--since 2000-01-01` loads the history.

A new read-only oRPC procedure, `crossAsset.get`, loads all 21 inputs (the 19 new series plus the existing `GC=F` and `USO`) in one call. Pure TypeScript functions compute the six readouts. Each readout returns either `ok` with values or `unavailable` with a reason. A new React card polls this procedure every 5 minutes. The work runs in four phases, each with its own tests: collector, API, UI, then docs and a live backfill.

---

## Findings

No Blockers: every section could be paraphrased. 12 Majors, 12 Nits.

### 🟡 Majors

#### F1. The research grade has no source in the API contract

- **Where:** Goals 3 (L38–39); Readouts (L101–124); UI (L130); Phase 2.4 (L189–191).
- **Problem:** The card must show "research grade: not supported / weak / not graded". The readout response is never said to carry a grade. No step says where the grades live: API constants, UI constants, or a file. A reader can't tell which layer owns them or how #11–#13 get updated when card `vertex-fom-checks-batch2` grades them.
- **Fix:** Add a `grade` field (enum plus event count and p-value) to each readout in the Readouts section. Name the file holding the grade table in Phase 2.3 or 2.4. Say how a grade gets updated.

#### F2. "As-of date of each input" doesn't match "newest input date"

- **Where:** Goals 3 (L38) vs UI (L128–130); response shape (L101–124).
- **Problem:** Goals promise a date per input. The UI shows one "newest input date" per row. For two-input readouts (#7, #9, #12, #13), a single date can hide a stale input. The response fields carrying these dates are never listed.
- **Fix:** Pick one: either an `asOf` per input series, or one date per readout defined as the oldest of the newest input dates. List the field in the readout definition.

#### F3. The week rule and the collector schedule disagree for BTC

- **Where:** Week rule (L109–112); Finished sessions (L85–87); Schedule (L92–93).
- **Problem:** A week runs Monday to Sunday, and it counts as finished from Saturday onward. But BTC trades Saturday and Sunday, and the collector doesn't run on Sunday or Monday mornings (`tue-sat`). So on Saturday through Monday, the "finished" week's BTC close is Friday's. On Tuesday it silently becomes Sunday's, so #7 can change after it was shown as final. The Risks entry at L141 doesn't cover this.
- **Fix:** Pick one rule and state it:
  - End the BTC week on Friday's close, to match gold (`GC=F`).
  - Or treat a week as finished only once a row dated Sunday exists.

  Also say which day each weekly close falls on when BTC (Sunday) is paired with gold (Friday).

#### F4. Series ownership is undefined and collisions are unaddressed

- **Where:** L95–99 ("The repository rule then decides: a series this source owns…"); Non-goals L45.
- **Problem:** The plan never defines "owns", how a series gets an owner, or what happens when a different source writes to an owned series (rejected, ignored, or error). It also doesn't confirm that none of the 19 ids (for example `SPX`, `DXY`, `XLK`) already exists under `daily-prices` or another source. Either case could cause silently dropped writes.
- **Fix:** Give a one-sentence definition: ownership means a series' `source` equals the writer's source string, set on first create via `createIfMissing`. State the outcome for a non-owner write. Add a pre-check that the 19 ids are currently absent, or list which of them already exist.

#### F5. Several project terms are never defined

- **Where:** L45; L66; L78; L92; L171–174.
- **Problem:** Each term below appears without a definition:
  - "`daily-prices`"
  - "its seam rules"
  - "Core 7 / futures series"
  - "rig tick"
  - "stage 1 step"
  - the positional fields in `cross-asset-prices 330 3600 1 …` (timeout? interval? stage?)
  - the window format `tue-sat@00:30-06:00`, including whether it uses New York time

  A new reader can't check the non-goal or the schedule.
- **Fix:** Add a short glossary line for each, or link to `docs/vertex-rebuild/openbb.md` sections. Annotate the steps-file line field by field.

#### F6. The job context (`ctx`) API is used but not described

- **Where:** L90; L162–164.
- **Problem:** These are used as if already known: `ctx.start(10)`, `ctx.symbol_list`, `ctx.up.http_text`, `ctx.take`, `ctx.table`, `ctx.failed`, `ArgumentError`, and run status `partial`. Missing details:
  - what `start(10)` returns (a date? a since-window?)
  - what `take` does
  - when `http_text` returns `None`
- **Fix:** Add one line per call with its signature and behaviour, or name the existing job (with file path) to copy line for line.

#### F7. Access-control terms are undefined

- **Where:** L103–104; L192–197.
- **Problem:** The plan never defines these, so the reader can't judge who gains access:
  - "operator session"
  - "research agent read key"
  - `requireOperator`
  - "the read lists in `server/operator-access.ts` and `server/handler.ts`"
- **Fix:** In one or two sentences, define each principal and what being on a "read list" grants. Say why both files need the entry.

#### F8. `CROSS_ASSET_INPUT_IDS` is used but never created

- **Where:** L193.
- **Problem:** Phase 2.1 (L178–181) creates `OPENBB_CROSS_ASSET_SERIES_IDS` (19 ids). Phase 2.5 uses `CROSS_ASSET_INPUT_IDS`, which is presumably the 21 ids including `GC=F` and `USO`. No step creates it or says which file it lives in.
- **Fix:** Add it to Phase 2.3 or 2.1 with its contents (19 + `GC=F` + `USO`).

#### F9. The verification step can't exercise most readouts

- **Where:** Phase 4.2 (L212–214).
- **Problem:** The plan runs the readout function on rows from a 10-day dry run. Every readout needs more history than that:
  - #9 needs 10 weeks.
  - #11 and #12 need 20 to 60 rows.
  - #10 needs up to 1260 rows.
  - #13 needs 2012–2021.

  The step only proves the `unavailable` paths.
- **Fix:** Run the dry run with `--since 2000-01-01` (dry, no ingest), or state that this step only proves parsing. Add a post-backfill check in Phase 4.3 that all six readouts are `ok`.

#### F10. The deployment gate is undefined

- **Where:** L215 ("owner rule 2026-11-16").
- **Problem:** The rule gates when deployment may happen, but its content and location are not given.
- **Fix:** Quote the rule (for example "deploy only outside 09:30–16:00 ET") and link to where it is recorded.

#### F11. Unresolved conditionals in the plan

- **Where:** L170 ("if that list names test files"); L173–174 ("if `install.test.ts` requires it"); L199 ("or the repo's script").
- **Problem:** The author hasn't checked these, so the implementer must discover them during implementation.
- **Fix:** Check each and state the result: the exact file edits and the exact script name.

#### F12. "Text state" is undefined for #10 and #13

- **Where:** UI L128–130; table L118 and L121.
- **Problem:** The UI shows a text state per row, but #10 defines no state. #13 has only above/below. What counts as "divergence" for #10 is never stated.
- **Fix:** Define the state for each readout, for example #10: "diverging" when HGX is below its peak by more than X% and SPX is above its value at the peak date.

### 🟢 Nits

#### F13. Project workflow metadata is unexplained

- **Where:** L3–4.
- **Problem:** "Card", "Base", and "Flow: full" aren't defined.
- **Fix:** Add a one-line note or a link to the workflow document.

#### F14. Signal ids and the author are only partly introduced

- **Where:** L1, L12.
- **Problem:** Readers aren't told that @figuringoutmoney is Michael Silva, or why the numbers skip #8.
- **Fix:** Add one sentence: the numbers come from `concepts/signals.md`, and #8 is out of scope because of [reason].

#### F15. Tickers and acronyms are unexpanded

- **Where:** L16–21, L82.
- **Problem:** CRB, USO, KWEB, SOXX, JETS, SPDR and IBKR aren't expanded. The table also doesn't justify DBC as a stand-in for CRB.
- **Fix:** Give a parenthetical expansion for each. Add one line on why DBC is an acceptable CRB proxy and how its returns differ.

#### F16. Some references are unreachable from the base branch

- **Where:** L10–11, L27.
- **Problem:** research/backtests/fom-signals/README.md (gap-analysis PR) exists only "on the gap-analysis branch". "Events" and "p" are not explained.
- **Fix:** Name the commit or PR number. Say what the p-value tests.

#### F17. AGENTS.md rule 13 is not quoted

- **Where:** L44.
- **Fix:** Quote the rule in a few words.

#### F18. The BTC finished-day rule is hard to parse

- **Where:** L86–87.
- **Problem:** The phrase "keeps every finished UTC day before the New York date" takes several reads.
- **Fix:** Restate it as: keep BTC rows whose UTC date is less than today's New York date.

#### F19. "Change" has no unit

- **Where:** L118 (#10); L120 ("DXY 20-day change").
- **Problem:** Percent or points is not stated.
- **Fix:** State the unit and formula.

#### F20. #11 pairing is ambiguous

- **Where:** L119.
- **Problem:** It's unclear whether "last 20 closes paired by date" means the 20 most recent shared dates or each series' last 20 rows, then intersected.
- **Fix:** Write the pairing as a short algorithm.

#### F21. #13 details are missing

- **Where:** L121.
- **Problem:** Not specified:
  - the origin of the week index
  - that the line value is `exp(fit)`
  - how weeks missing DBC data are handled
- **Fix:** Add these three details.

#### F22. Undefined referenced items

- **Where:** L68–69 (`MARKET_DAILY_SERIES_KINDS`, `MarketDailyColumns` at L186); L128 and L203 ("Breadth-90 card", "gateway pattern").
- **Fix:** Add a one-line description or file path for each.

#### F23. Reason texts are not enumerated

- **Where:** L105–107, L124, L195.
- **Problem:** Calling a reason "fixed" implies a closed set, but the set is never listed.
- **Fix:** List the reason strings.

#### F24. The backfill run may exceed the job's timeout

- **Where:** L83–84 vs L93 (timeout 330 s).
- **Problem:** It isn't stated whether a backfill of 19 symbols from 2000 runs under the 330 s timeout or by hand outside it.
- **Fix:** State how the backfill is invoked and what limits apply.

Next: fix F1 and F3 first. F1 is a missing contract field; F3 can make readout #7 show a value as final and then change it.
