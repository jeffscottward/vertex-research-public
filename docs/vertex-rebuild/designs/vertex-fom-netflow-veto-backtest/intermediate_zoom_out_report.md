# Stage 8: Intermediate Zoom Out (and the stage 9 style reviewer)

EGM re-audit of the revised `design.md` (270 lines), card `vertex-fom-netflow-veto-backtest`, 2026-12-14. Fresh-context subagents, direct dispatch.

## Reviewer: egm-zoom-out (stage 8)

Start with ZO2-1: in §7, lines 179–180 call reporting a "mitigation", but nothing in the pass rule reacts to it. Either relabel those two rows or add a direction-only check (fixes below).

### Stage 8 Zoom-Out review of `design.md` (270 lines, full file)

**Verdict:** The revision dealt with every finding from the earlier zoom-out (ZO-1 to ZO-10) and the critic Blocker. Each is either applied in the text or contested or declined with a reason. The new additions mostly stay at the right altitude. What remains: **2 🟡 Major, 5 🟢 Nit, no Blocker.** None of them needs a redesign. All the edits together take about 25 minutes of writing.

#### How the earlier findings were handled

| Earlier finding | Status in this revision |
| --- | --- |
| ZO-1 / critic F2: nothing enforced the freeze | Done. Design hash, clean tree, one run, commit and data hash recorded (lines 48–49, 182, 247–254). |
| ZO-2: live order gate not mentioned | Done (lines 25–28). The optional extra cell was declined, which is fine. |
| ZO-3: session loading rebuilt | Done. Uses `candidate_days`, `is_early_close` and `read_ticker` (lines 74–77, 246–248). |
| ZO-4: duplicate permutation test | Contested, and the copy is acceptable. Part of the stated reason is weak (see ZO2-4). |
| ZO-5 / critic F1: Holm took power from the primary cell | Done. One confirmatory cell at α 0.05; Holm on the other 15 cells is reported only. The verdict now has three words. |
| ZO-6: G2 gated a horizon the claim does not make | Done. Next-close is reported only. |
| ZO-7 to ZO-10 (Nits) | Done. |
| Critic F3: relative vs absolute claim | Done. The claim is restated as relative (lines 57–58). |
| Critic F6: dip time differs between groups | Declined. The answer is a disclosure, not a control (see ZO2-1). |

#### Findings

##### ZO2-1 🟡 Major: two risk rows list a report as the mitigation, and the verdict ignores both

- **Lines:** 179–180, 164–170 (verdict words), 172 (report list)
- **Discrepancy:** Two risks are "mitigated" only by numbers that appear in the report:
  - Timing risk: "A lift can come from timing" → mean dip minute and medians.
  - Derived-totals risk: signs of `C` and `P` can be wrong → missing-minutes count and a sensitivity row.

  No gate or verdict word reacts to either number. A **supported** verdict can therefore come from timing alone:
  - Building cumulative put premium takes time, so vetoed dips probably happen later in the day.
  - A later dip leaves a shorter to-close window, so its returns sit closer to zero.
  - If dips tend to recover, the earlier "other" dips show a larger positive mean. Lift > 0 then comes from the clock, not from the flow.
- **Rationale:** This is a root-problem gap: the design can give a confident answer to the wrong question. The decline of critic F6 ("strata are too small") only rules out stratified tests. A fix that needs no strata is still available. The table also says "mitigated" where the honest word is "disclosed", and a reader will trust it more than it deserves.
- **Fix:** pick one.
  1. **Cheapest, honest (5 min):** rename the column header to "Mitigation or disclosure". In rows 179–180, write "disclosed only; the verdict does not adjust for it".
  2. **Closes the gap (10 min):** add one direction-only condition to **supported**. The primary cell's lift must also be > 0 on the missing-minutes sensitivity row and on time-scaled returns (`to_close / sqrt(386 − (m+1))`). This needs no strata, no extra p-value and no new parameter.

##### ZO2-2 🟡 Major: the one-run guard leaves no route for fixing a bug found after the run

- **Lines:** 182, 201, 252–253; step 4 at line 266
- **Discrepancy:**
  - The runner refuses to run if `results.json` already exists.
  - The text above §8 "does not change after" the run.
  - The doc does not say what happens if a bug turns up after the single run. Critic F2 item 5 (inventive) asked for this. The resolution report does not apply it and does not decline it.
- **Rationale:** This is an architectural dead end. The only ways forward are to delete `results.json` quietly, which defeats the guard, or to leave a known-wrong result in place. A guard with a predictable workaround protects less than one with a documented exit.
- **Fix:** add one sentence to §8 above the placeholder line. Because it sits above line 201, it is part of the hashed text. Wording: "If a defect is found after the run, the original `results.json` is kept, the fix is committed, a re-run writes to a new folder, and §8 reports both, marked as a deviation." No code change beyond what the runner already does.

##### ZO2-3 🟢 Nit: the clean-tree check covers less than the code that produces the result

- **Lines:** 252–253
- **Discrepancy:** The dirty check covers only `fom_netflow_veto/`, `run.py` and the design file. The result also depends on:
  - `flow_control/data.py` and `control.py`
  - `imom/data.py` (`is_closed`, `is_early_close`)
  - `flow_control/download.py` (`outside_repository`)

  An uncommitted edit in any of these would run under a commit hash that does not describe it.
- **Fix:** refuse any dirty tracked file (`git status --porcelain` with no path filter). This is simpler than a path list and stronger. The sibling runner's `WATCHED` list (`flow-control-continuation/run.py:62`) shows the pattern; the full tree is the minimal version of it.

##### ZO2-4 🟢 Nit: half of the reason for not importing `permutation_test` applies to code the study already imports

- **Lines:** 196–197
- **Discrepancy:** "An edit there could change this frozen result" is just as true of `flow_control.control`, which `study.py` imports (line 210), and of `flow_control.data`, which `run.py` imports. The valid reason is the heavy import chain: `delta_filter.py` imports `noise_band`, `flow_control.stability`, `flow_control.study` and `order_flow_amt` internals. The recorded commit is what protects the frozen result.
- **Fix:** shorten the reason to "rejected; it pulls the `order_flow_amt` import chain into a standard-library study". Delete the second clause. The decision to copy is fine.

##### ZO2-5 🟢 Nit: the Architecture section disagrees with the Files table and leaves out reused helpers

- **Lines:** 85–86 vs 210; algorithm steps 2, 4 and 5 (lines 245–248)
- **Discrepancy:**
  - Line 86 says `study.py` is "standard library only". Line 210 says "standard library plus `DriftMinute`".
  - The existing-code bullet names only `data.py`. `run.py` also reuses `imom.data.is_early_close` / `is_closed` and `flow_control.download.outside_repository`.
- **Fix:** on line 86, write "standard library plus `DriftMinute`". On line 85, add `imom.data.is_closed`, `is_early_close` and `download.outside_repository` to the reused list.

##### ZO2-6 🟢 Nit: the doc never says why the primary cell uses the simple rule when Silva says "rises sharply"

- **Lines:** 128–129, 141
- **Discrepancy:** Line 129 justifies `P > 0`. Nothing justifies choosing the any-rise rule as primary over the strict Q80 rule. Critic F4 part 2 asked for this, and the gap remains. A **not supported** verdict on the simple rule does not refute "rises sharply".
- **Fix:** add one sentence on line 141, for example: "Simple rule is primary because the strict rule yields too few vetoed dips for G1 (<N>); the strict rule is reported." Use the real feasibility count for `<N>`.

##### ZO2-7 🟢 Nit: a broken link, and the data-hash inputs are not named

- **Lines:** 4 and 250
- **Discrepancy:**
  - Line 4 links `consolidated_review_report.md`, which is not in the folder.
  - The dry run and `results.json` record a "data hash", but the doc does not say which files feed `data_manifest`. `read_ticker` does not return file paths.
- **Fix:**
  - Line 4: link the file only once it exists, or remove the link for now.
  - Algorithm step 6: add "data hash = `data_hash(data_manifest(...))` over the SPY and SPX part files (`bucket_path`) of the 463 loaded sessions".

#### Checked and left alone

- **Pseudocode in §6 (line 150) and the Q80 formula (line 131):** detail at code level, but correct for a pre-registration. The hash freezes the text, not the code, so the algorithm has to be pinned in the text.
- **Copied permutation test, `holm`, `q80`:** no shared module for these exists. `backtesting/event_stats.py` has bootstrap and t-test only, and `leveraged_etf.prices.percentile` interpolates. The copies are justified.
- **Welch interval:** `qc_ports/study.py:383 welch_t` returns a t-statistic, not a standard error. Reusing it would not save code.
- **Extra report outputs (grid, Holm, ablation, sensitivity, medians, CI):** none of them is a gate and each answers a recorded reviewer request. That is cheap, not YAGNI.
- **Next-close by calendar, not `candidate_days`:** the contest reason holds; with `candidate_days`, a return could span two sessions.
- **Detailed plan (`parents[3]`, coverage command):** low altitude, but it sits in the Detailed range, where that belongs.
- **No outcome has been computed yet:** the report folder `~/Documents/reports/web/vertex-fom-netflow-veto/` does not exist, so the freeze is still meaningful.

Next: choose fix option 1 or 2 for ZO2-1. Then add the §8 deviation sentence for ZO2-2. Both edits change hashed text, so update `DESIGN_SHA256` once after both.

## Reviewer: egm-style (stage 9, detailed plan)

**First fix:** edit `design.md:238` so the `events` key in `study()` output is defined as a count. Right now `results.json` could hold per-event rows, which conflicts with L80 ("aggregate numbers only").

I audited lines 203–270 for style, against the `agents/style.md` persona. I found 13 items: 0 🔴, 5 🟡, 8 🟢. I edited no file. The preset has no style standard, so only the persona's checks apply. I checked the referenced code: `data.py`, `download.py:97`, `control.py` and `flow_control/__init__.py` (empty).

### 🟡 Major

#### S1 · L238 (against L80)

- **Discrepancy:** `study()` returns a key `events`, and step 7 (L253) writes the `study` output straight to `results.json`. L80 says the outputs "hold only aggregate numbers". A reader can't tell whether `events` is a count or the list of `Event` rows (day, minute, returns).
- **Rationale:** This is a CALIBRATE item. The claim in L80 goes further than the contract supports.
- **Fix:** Rename the key to `eventCounts` (counts per cell and group), or state "`events`: int, total event count". Add to step 7: "`results.json` holds no per-event rows."

#### S2 · L234–235 (against L139–140 and L188)

- **Discrepancy:** Section 5 says missing flow minutes are "reported per group", and the risk table depends on that count. `Event` has `gaps`, but `summary()` has no gaps field, and `study()` lists only `sensitivity`.
- **Rationale:** This is a CALIBRATE item. A reported result has no slot in the output contract.
- **Fix:** Add `otherGaps` and `vetoedGaps` (mean missing minutes) to the `summary()` keys.

#### S3 · L225 and L229

- **Discrepancy:** `Event.rule` allows `"calls_only"`. `veto()` defines only two cases: `None` for simple and a number for strict. No function produces the calls-only ablation.
- **Rationale:** The term appears in the contract with no definition there. The reader has to guess how it is computed.
- **Fix:** Add `calls_only(C, m) -> bool` (`C[m] < 0`), or give `veto()` a `rule` argument. Name it at L229.

#### S4 · L250–251

- **Discrepancy:** "Expected: 463 sessions; any other count stops the run." A dry run stops anyway, so it's unclear which run is stopped.
- **Rationale:** The operator needs to know whether the real run (step 7) also enforces 463.
- **Fix:** "Both modes exit non-zero when the loaded-session count is not 463." Or, if only the dry run checks: "`--dry-run` exits non-zero when the count is not 463; do not run step 7 until it passes."

#### S5 · L264–266

- **Discrepancy:** "Branch coverage is checked locally" gives no threshold or decision. "Throwaway venv" is informal.
- **Rationale:** This is a CALIBRATE item. "Checked" implies a pass rule that doesn't exist.
- **Fix:** Either "Branch coverage of `strategies/fom_netflow_veto/` must be 100%" (or another number), or "Branch coverage is reported; no threshold." Replace "throwaway venv" with "a local venv not committed to the lock".

#### 🟢 Nit

#### S6 · L240 against L246

- **Discrepancy:** The signature is `design_sha256(path)`, but the call is `design_sha256()`.
- **Fix:** `design_sha256(path: Path = DESIGN_PATH) -> str`, and name `DESIGN_PATH`.

#### S7 · L245 and L247

- **Discrepancy:** Call qualification is inconsistent. L245 qualifies `data.data_root` and `data.candidate_days`, but `outside_repository` has no module (it lives in `strategies.flow_control.download`, not `data.py`). `read_ticker` is also unqualified. `imom.data` is used where the real module is `strategies.imom.data`.
- **Fix:** Add the imports to step 1: `from strategies.flow_control import data, download` and `from strategies.imom.data import is_closed, is_early_close`. Then use `download.outside_repository` and `data.read_ticker`.

#### S8 · L210 against L86

- **Discrepancy:** Section 3 says `study.py` is "standard library only". The Files table says "standard library plus `…DriftMinute`".
- **Rationale:** `control.py` and the package `__init__` import only the standard library, so there's no real dependency. The two statements still read as a contradiction.
- **Fix:** Section 3 is still unhashed, so make it "standard library only, plus the `DriftMinute` dataclass from `flow_control.control`".

#### S9 · L220

- **Discrepancy:** "Section 5 and 6 govern on any difference" has a grammar error ("Section 5 and 6"), and "on any difference" is vague.
- **Fix:** "If this contract differs from sections 5 and 6, sections 5 and 6 apply."

#### S10 · L225–226, L236–237

- **Discrepancy:** Several enumerations are missing:
  - `horizon` values for `Event.outcome(horizon)` and `cell()`.
  - The exact `verdict` strings. Section 1 uses "not supported" with a space; the JSON spelling is unstated.
  - The type of `Event.day`.
- **Fix:** Add `horizon: "to_close" | "next_close"`, `verdict: "supported" | "not_supported" | "inconclusive"` and `day: str`.

#### S11 · L230–231 and L234–235

- **Discrepancy:** "One event per loaded session with a dip of the size, per rule and flow ticker" is hard to parse. `otherMinute` and `vetoedMinute` don't say they are means.
- **Fix:** "One event per (loaded session, dip size, rule, flow ticker) where the session has a dip of that size." Rename the keys to `otherMeanMinute` and `vetoedMeanMinute`.

#### S12 · L259–263, L268

- **Discrepancy:**
  - Steps 1 and 2 have no verb: "Tests for each function…" and "`study.py` until the tests pass."
  - "Each verdict word" is informal.
  - "A permutation with fully separated groups" gives no expected value.
  - "Copy the verdict and tables" doesn't say which tables.
- **Fix:**
  - "Write tests…" and "Implement `study.py` until…".
  - "Each verdict value".
  - State the expected `p` for the separated case: `1/20001` when every shuffle falls below the observed lift.
  - "Copy the verdict, the gate table and the 16-cell grid table".

#### S13 · L215–216 (with L4)

- **Discrepancy:** The design and SVG row says only "Create.", with no purpose. The `*_report.md` glob hides which reports ship. L4 links `consolidated_review_report.md` and `goldfish_review_report.md`, but neither exists in the folder (it holds zoom_out, comprehension, critic and implementation_readiness reports).
- **Fix:** List the report file names explicitly. Either create the two files linked at L4 before merge, or change L4 to point at the files that exist.

No other material style issues remain in lines 203–270. The tone is dry and factual, with no hyperbole, buzzwords or quality judgments.

**Next:** apply S1 at L238. It's one line, about 2 minutes.
