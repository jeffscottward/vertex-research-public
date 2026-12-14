# Stage 5: Initial Zoom Out

EGM review of `design.md` (first version, 181 lines), card `vertex-fom-netflow-veto-backtest`, 2026-12-14. Goldfish reviewers ran as fresh-context subagents (direct dispatch).

## Reviewer: egm-zoom-out

Start with ZO-1: add a SHA-256 freeze of the design text above `## 8. Results`, and make `run.py` refuse to run if the text has changed. The repo already does this for other studies.

### Zoom-Out review: `vertex-fom-netflow-veto-backtest/design.md` (lines 1–181)

**Verdict:** The goal and the reason for it are clear, and the context is enough to judge the design. The scope is appropriately narrow: research only, no new data, no UI. There are no Blockers. There are **6 🟡 Major** and **4 🟢 Nit** findings. Most of the Majors fall into three groups:

- **Existing code is not reused:** the loader, the permutation test and the freeze pattern already exist in the repo.
- **The live order gate is ignored:** an order gate that already reads net drift is not mentioned.
- **The pass rule tests more than the claim:** the Holm family and the next-close gate go beyond what the claim says.

#### Findings

##### ZO-1 🟡 Major: "pre-registered" has nothing in the code that enforces it

- **Lines:** 30, 181, 147, 174–177
- **Discrepancy:** Freezing the rules before any outcome is computed is the whole value of this study. Here the only guarantee is a sentence ("the definitions above do not change after it"). Nothing ties the single run to the frozen text, the commit or the data.
- **Rationale:** The repo already has a pattern for this, so the design should use it, not rely on a promise:
  - `order_flow_amt/rules.py:34,49` and `delta_filter.py:41,90` store `SPEC_SHA256` and a `spec_sha256()` function.
  - `research/backtests/order-flow-amt/run.py:53-58` refuses to run when the spec text above `## Results` differs from the stored hash.
  - Sibling runners record `commit`, `dirty` and `dataHash` in `results.json` (`order-flow-amt/run.py:151`, `flow-control-continuation/run.py:141`).
- **Fix:**
  1. Add a `SPEC_SHA256` over `design.md` up to `## 8. Results`. `run.py` refuses to run on a mismatch.
  2. Record `commit`, `dirty` and `dataHash` in `results.json`, using `flow_control.data.data_manifest` and `data_hash`.
  3. Print the data hash in `--dry-run`.

  This also makes step 5 safe: it edits section 8 after the run, and section 8 sits below the hashed text.

##### ZO-2 🟡 Major: the live order gate already reads the same tape and is not mentioned

- **Lines:** 15–16 (gap analysis says "veto not coded"), 33–40 (Non-goals), 129–135 (Alternatives)
- **Discrepancy:** The base commit (`b76608684`, PR #609) already ships a net-drift gate in the order path:
  - `packages/api/src/server/final-order-gate.ts:235-279` denies an opening order when the 15-minute net-drift direction opposes the structure.
  - `gexDriftDirection` in `gex-wall-drift-rules.ts:455-471` calls the window "bearish" when put drift leads by at least 0.30 of gross premium.

  That is a close cousin of Silva's "puts surging means don't buy" veto, and it was shipped without a backtest. The doc treats the veto as uncoded and never states how the two relate.
- **Rationale:** This is a root-problem gap. Suppose the result is "supported" and leads to a "separate card". That card would add a second, overlapping veto beside the live one. Nobody would know whether the live rule, the Silva rule or both have an edge.
- **Fix:**
  1. Add two sentences to section 1 that name the live gate.
  2. State that this study does not test or change that gate.
  3. Optional, and cheap: add one *ungated, descriptive* cell that labels the same dips with the live rule (15-minute window, `risingShare` 0.30). The data is already loaded, and this would tell the follow-up card whether the two rules differ.

##### ZO-3 🟡 Major: session loading rebuilds code that already exists

- **Lines:** 51–52, 85, 147
- **Discrepancy:** `run.py` "loads sessions with `read_ticker`". `read_ticker` does not filter weekends, holidays or early closes, and does not give the "next candidate NYSE session". The runner would have to recreate all of that.
- **Rationale:** `flow_control/data.py` already provides:
  - `candidate_days` (weekday plus `is_closed`).
  - `load_all`, which uses `is_early_close` and records skip reasons and counts.
  - `data_manifest` and `data_hash`.

  `load_all` requires all four tickers and this study needs only SPY and SPX. That is a reason to call `candidate_days` + `is_early_close` + `read_ticker`, not to write a new calendar.
- **Fix:**
  1. In the Files table, name `candidate_days`, `imom.data.is_early_close`, `data_manifest` and `data_hash` as the session source. The next session is the next element of `candidate_days`.
  2. In `--dry-run`, print the skip reasons per ticker. Section 2 only gives the SPY count (463); G1 depends on the SPY∩SPX count, so that count should come from the dry run.

##### ZO-4 🟡 Major: the permutation test duplicates an existing one

- **Lines:** 94–96, 144, 163–164
- **Discrepancy:** `order_flow_amt/delta_filter.py:282` `permutation_test` already does exactly what this design specifies:
  - one-sided test of `mean(kept) > mean(dropped)`
  - 20,000 permutations and a seeded `random.Random`
  - `p = (1 + k) / (1 + n)`
  - `None` when a group is empty

  The new `study.py` already reimplements it (`fom_netflow_veto/study.py:143`).
- **Rationale:** Two copies of the same statistic will drift apart. Importing across strategy packages is already normal here: `flow_control/data.py` imports from `strategies.imom.data`.
- **Fix:** Call `delta_filter.permutation_test(kept, vetoed, seed=20261214)` and read `pValue`. Alternatively, move it to a small shared stats module and have both studies import it. Keep only `holm` as new code; no Holm exists anywhere in `services/research`.

##### ZO-5 🟡 Major: the Holm family does not match a single pre-registered primary cell

- **Lines:** 88, 93, 97, 108, 165
- **Discrepancy:**
  - The verdict depends on one pre-registered primary cell, yet G3 judges it with a Holm adjustment over 16 tests.
  - 8 of those 16 are next-close tests, which G3 does not even gate on.
  - With Holm, if the primary cell's p is the smallest in the family, it must clear 0.05/16 ≈ 0.003. Section 6 says the sample is already near the G1 floor (about 35 and 44 events per half).
  - `None stays None` (line 165) leaves the family size undefined when a cell has an empty group (for example the 1.00% cell).
- **Rationale:** Naming one primary cell in advance already removes the multiplicity problem for the verdict. Adding Holm on top double-penalises it, and the outcome leans toward "not supported" by construction, not by evidence. The grid would then exist only to lower power, which is complexity that does not serve the question.
- **Fix:** Pick one design and write it down.
  - **(a) Simpler:** G3 = the primary cell's raw p < 0.05. Holm stays in the report as descriptive only.
  - **(b) Grid-based:** if the verdict really is about the grid, define it over the grid ("supported if any to-close cell passes after Holm over the 8 to-close tests"). Fix m = 8 even when a p is `None`.

  Either way, state the expected power from the feasibility counts in section 6.

##### ZO-6 🟡 Major: the G2 gate tests a horizon the claim does not make

- **Lines:** 62, 85–87, 107
- **Discrepancy:** The figuringoutmoney answer (line 62) says the horizon is "the same day toward the daily expected move". G2 still requires `lift > 0` on next-close as well, so the next session can turn the verdict into "not supported".
- **Rationale:** This is scope creep inside the pass rule. The design tests a stronger claim than Silva's and does not explain how it settled the conflict between knowledge bases (probably-profitable said "both horizons"; figuringoutmoney said same day).
- **Fix:** Use one of these:
  - Make G2 apply to to-close only and report next-close without a gate.
  - Keep next-close in G2, and add a sentence in section 3 explaining why the stronger claim is wanted.

##### ZO-7 🟢 Nit: the loader is described incorrectly

- **Lines:** 46, 48–49
- **Discrepancy:** `read_ticker` reads part `total` first. It sums `zero_dte` + `longer` only when `total` is missing, and only for minutes present in **both** parts (`data.py` `read_ticker`; `PARTS = ("total","zero_dte")`).
- **Rationale:** A minute present in only one part is dropped, so it adds 0 to the cumulative series. A reader cannot tell this from the doc.
- **Fix:** Reword the bullet to match `read_ticker`.

##### ZO-8 🟢 Nit: the rules are written in two places

- **Lines:** 78 vs 156, 80–82 vs 159–160
- **Discrepancy:** The dip window and the veto formulas appear in both section 4 and the data contract.
- **Rationale:** Two copies of a frozen rule invite them to diverge. If they do, it is unclear which one governs.
- **Fix:** In the data contract, say "as section 4" instead of restating the formulas, or add one line: "Section 4 governs on any difference."

##### ZO-9 🟢 Nit: the output-folder guard should reuse the existing helper

- **Lines:** 53, 147
- **Discrepancy:** `flow_control/download.py:97` `outside_repository(path, repo)` already refuses a folder inside the repository.
- **Fix:** Name it in the `run.py` row.

##### ZO-10 🟢 Nit: half of Silva's claim is dropped without saying so

- **Lines:** 13–14, 33–40
- **Discrepancy:** The claim has two parts: "don't buy the dip" and "the fall continues toward the daily expected move". Only the first part is tested.
- **Fix:** Add one Non-goals bullet: "The expected-move target is not tested; the study measures only whether vetoed dips return less."

#### Checked and left alone

- **Images:** both match the text.
- **Altitude:** sections 4–5 use formulas, which is correct for a pre-registration. The function list is limited to the Detailed section.
- **Output:** not importing into the research library (no `study.json`) is a reasonable choice and does not need to change.
- **Q80:** the existing `leveraged_etf.prices.percentile` uses linear interpolation, not nearest rank, so a new `q80` is justified.
- **CI:** the `ci-suites.txt` entry follows the existing convention.

Edits would take about 30–45 minutes: roughly 10 minutes of text for ZO-2, ZO-5, ZO-6 and the Nits, and about 20 minutes to rewrite the Files table and data section for ZO-1, ZO-3 and ZO-4.

Next: decide ZO-5 first, (a) or (b). The G3 row and the Holm line both depend on that choice.

## Reviewer: egm-inventive-catalyst

**Start with F1.** It is the only finding likely to change the verdict. Change G3 so the primary cell is tested first at α = 0.05 and the other 15 cells are Holm-corrected only after it passes.

Four findings: 2 Major, 2 Nit, no Blocker. The data section, the trailing-Q80 rule, the one-event-per-session shuffle and the "no new data" limit are sound. The 22-month sample size is a fixed limit of the data, not a compromise the author chose.

---

### F1 🟡 Major: Holm over all 16 cells takes power away from the one cell the verdict uses

- **Lines:** 92, 97, 108, 113, 121 (sources at 63, 65)
- **Where:** §5 Test and pass rule.
- **False compromise:** The verdict depends on the primary cell only (0.50%, simple rule, to-close). But G3 divides α across all 16 cells:
  - 8 of those cells are next-close tests, which never gate significance.
  - At least 2 cells are known to be underpowered: line 121 says 1.00% has only 17 vetoed dips.
  - If the primary has the smallest p, Holm multiplies it by 16. It then needs a raw p below about 0.0031 instead of 0.05.
  - Rough guide, assuming a 0.8% standard deviation of intraday returns and 69/88 events: the smallest lift it can detect goes from about 0.21% to about 0.35%.
  - Line 113 then gives the same word, **not supported**, to "right direction but not significant after ×16" and to "wrong direction". The verdict leans toward **not supported** for reasons that come from the test design, not the market.
- **Why it is false:** The trade-off between "correct for the grid" (the knowledge base answers on lines 63 and 65) and "power on the primary" goes away with gatekeeping. Error control across the family stays at 0.05.
- **Fix (Segmentation into confirmatory and exploratory):**
  1. G3: the primary to-close cell has raw p < 0.05. Test it first.
  2. Only if it passes: apply Holm to the other 15 cells and report them without a gate. That still meets "correct for the grid".
  3. Optional: split **not supported** into **contradicted** (G2 fails) and **not significant** (G2 passes, G3 fails).
  4. Record in §3 that this departs from the knowledge base's "Holm over the grid", and give the reason.
- **Secondary liabilities:**
  - The grid gets no significance claim unless the primary passes.
  - A fourth verdict word breaks the three-word goal on line 31 and the `VERDICTS` tuple already in `study.py`.
  - A reviewer must accept closed testing as valid error control.

#### F2 🟡 Major: "One run, definitions frozen" depends on prose alone

- **Lines:** 147, 174–175, 181
- **Where:** Detailed Implementation Plan, steps 3–4; §8.
- **False compromise:** The design gives up the ability to fix a defect after the run (lines 175 and 181). Yet the glue code only the real run exercises is untested:
  - the `next_day` mapping
  - the half split
  - the set of sessions where both SPY and SPX load
  
  The `--dry-run` on line 147 checks counts only. The doc has no way to detect a changed definition or a re-run, and no plan for a defect found after the run.
- **Existing pattern it skips:** The flow-control study already does all of this:
  - `rules.py` freezes the spec text above `## Results` with `SPEC_SHA256`, and the runner refuses a different spec.
  - `run.py` refuses an uncommitted tree (lines 124–126).
  - `run.py` records the commit plus a data hash from `data_manifest`/`data_hash` (lines 141 and 157).
- **Fix (Preliminary Action + Beforehand Cushioning):**
  1. Hash this `design.md` above `## 8. Results`. `run.py` refuses to run if the hash differs.
  2. Refuse a dirty tree.
  3. Write the commit, the spec hash and the `data_hash` into `results.json`.
  4. Extend `--dry-run` to run the whole pipeline with masked outcomes (returns replaced by zeros or by a fixed synthetic series). This proves the glue code before the one real run.
  5. Add one line to §8: if a defect is found after the run, report the original result and the corrected re-run side by side, marked as a deviation.
- **Secondary liabilities:**
  - Fixing a typo in the doc means updating the hash constant.
  - The masked rehearsal is one more code path to maintain.
  - Publishing deviations openly makes the record noisier.

##### F3 🟢 Nit: The permutation test is rewritten when an identical one exists

- **Lines:** 145, 163
- **Where:** Files table; data contract of `permutation`.
- **Issue:** `services/research/strategies/order_flow_amt/delta_filter.py:282` `permutation_test` already has the same behaviour:
  - one-sided, `mean(kept) > mean(dropped)`
  - p = `(1 + exceedances) / (1 + n)`
  - seeded `random.Random`
  - returns `None` for an empty group
  
  Strategy packages already import from each other: `order_flow_amt` imports `flow_control`.
- **Fix:** Pick one and say so in the doc:
  1. Import `permutation_test`. Lowest effort.
  2. Move it, with the new `holm`, into `services/research/backtesting/` next to `event_stats.py`. Best long-term.
  
  Or state why a separate copy is wanted, for example to freeze this study's code.
- **Secondary liabilities:**
  - Importing ties this study to another study's module. A later edit there could change this frozen result.
  - Moving it touches a merged study's code and needs its tests re-run.

##### F4 🟢 Nit: The verdict depends on a horizon the claim does not make

- **Lines:** 62, 107
- **Where:** G2 direction.
- **Issue:** Silva's claim covers the same day only (line 62). G2 also requires `lift > 0` on next-close. Next-day mean reversion after a down day is a different effect, and it can fail a claim that held on the same day. The source is the probably-profitable answer on line 63, so this is a choice the doc can defend, but the doc does not discuss it.
- **Fix:** Gate G2 on to-close only. Report next-close without a gate, the way SPX next-close already is on line 115. Or keep the gate and add one sentence explaining why the overnight horizon counts as evidence for a same-day claim.
- **Secondary liabilities:** Dropping the gate removes a robustness check and is another departure from the knowledge base that §3 must record.

---

Next: edit lines 97 and 108 of `design.md` to set the primary-first G3 rule from F1.
