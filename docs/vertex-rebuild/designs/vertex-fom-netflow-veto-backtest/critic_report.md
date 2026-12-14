# Stage 7: Critic Review

EGM review of `design.md` (first version, 181 lines), card `vertex-fom-netflow-veto-backtest`, 2026-12-14. Goldfish reviewers ran as fresh-context subagents (direct dispatch).

## Reviewer: egm-design

### Fix F1 first: the pass rule at lines 97 and 106–113 will most likely return "not supported" even if the veto has a real, moderate effect

**Totals:** 1 🔴 Blocker, 7 🟡 Major, 7 🟢 Nit. Lines 1–136 were checked against `feature-spec-standard.md`.

#### Standard check

- Problem statement: covered.
- Goals and non-goals: covered.
- Architecture and data flow: covered.
- Alternatives: incomplete (F7).
- Risks: incomplete. Nothing on statistical power, data quality or security (F1, F8, F15).

---

##### F1 🔴 Blocker: the gates have too little power, and "not supported" cannot tell "no evidence" from "evidence against"

- **Lines:** 97, 106–113, 120–122
- **Discrepancy:** G3 applies Holm over 16 tests, so the primary cell needs a raw p of at most 0.05/16 ≈ 0.0031. Section 6 only shows that G1's event counts can be met. It says nothing about power.
- **Rationale:**
  - My rough estimate, not measured: assume the standard deviation of dip-to-close SPY returns is about 0.7%. With 69 vetoed and 88 non-vetoed dips, the standard error of `lift` is about 0.11%.
  - At 80% power, G3 then only catches a true lift of about 0.40%, which is a large intraday effect.
  - G2 also needs `lift > 0` in every half on both horizons. The next-close horizon is noisier, with only about 35 vs 44 events per half.
  - If any one of G2–G4 fails, the verdict is "not supported" (line 113). A real but moderate effect would usually get that label.
  - The quantstackai answer (saved in the rig `kb/` folder) said "aim for about 100 vetoed dips… a pass may not be reachable". The doc does not mention this.
- **Fix:**
  1. Make the primary cell the single confirmatory test at α = 0.05. Apply Holm only to the 15 secondary cells.
  2. Pre-register a minimum effect size and its power. Take the variance from data that holds no veto outcomes, for example the daily rows already on the rig.
  3. Redefine the verdict words:
     - **not supported**: full-sample lift ≤ 0, or the CI upper bound is below the minimum effect.
     - **inconclusive**: lift is positive but not significant.
  4. Report the lift with a CI.

##### F2 🟡 Major: nothing enforces the pre-registration

- **Lines:** 30, 70, 90
- **Discrepancy:** The goal "fix every definition before any outcome" has no enforcement. The repo already has one: `rules.py` hashes the spec text above `## Results` (`SPEC_SHA256`), the runner refuses a changed spec, and the results record the commit and data hash (`flow-control-continuation.md:117-118`).
- **Fix:**
  1. Add a hash of `design.md` above `## 8. Results` to `study.py`.
  2. Make `run.py` refuse to run when the hash does not match.
  3. Record the commit, the design hash and `data_hash(data_manifest(...))` in `results.json`.
  4. Commit the frozen design before the run.
  5. Make the runner refuse to overwrite an existing `results.json`.

##### F3 🟡 Major: the statistic checks "worse than other dips", not "do not buy"

- **Lines:** 13, 28, 93
- **Discrepancy:** Silva's rule says "do not buy; expect the fall to continue". `lift > 0` can pass while vetoed dips still have a positive mean return, and the verdict would then say "supported" for a dip that was still worth buying.
- **Fix:** Add a gate, or at least a pre-registered item: mean to-close return of vetoed dips < 0, with its own one-sided test. The other option is to restate the claim as a relative one in section 1.

##### F4 🟡 Major: the primary rule is weaker than Silva's, and it adds a condition he did not state

- **Lines:** 12–13, 80–81, 88
- **Discrepancy:**
  - The primary cell uses the simple rule `dP > 0`, which is any rise, not "rises sharply".
  - It adds `P_T(m) > 0`. Neither the source nor the figuringoutmoney answer gives a sign condition on put premium.
- **Rationale:** A "not supported" result would not refute Silva's rule. A "supported" result could come from `C < 0` alone.
- **Fix:**
  1. Justify `P > 0` or drop it.
  2. State why the simple rule is primary (probably sample size).
  3. Pre-register an ablation row, `C < 0` alone vs the full veto, to show what the put condition adds.

##### F5 🟡 Major: the knowledge base record leaves out stricter advice without saying why

- **Lines:** 60–68
- **Discrepancy:** Line 68 says the pass rule "combines the four answers". The saved answers also say:
  - **quantstackai:** about 100 vetoed dips.
  - **vince-quant:** adjusted p < 0.05 *in both halves*; the effect must hold across neighbouring thresholds and after costs.
  - **probably-profitable:** next-close returns overlap the next day's events, so use a block (by-day) permutation; the effect must hold after costs.
- **What the doc does instead:** neighbouring thresholds are shown with no gate (lines 115–116), and the halves only need the right sign.
- **Fix:** For each dropped item, add a row or column with a concrete reason for rejecting it, or adopt it.

##### F6 🟡 Major: the permutation assumes events are interchangeable, but dip time and market regime differ between groups

- **Lines:** 84, 94–96, 107
- **Rationale:**
  - Cumulative put premium needs time to build, so vetoed dips probably happen later in the day.
  - Vetoed dips probably cluster in high-volatility weeks, such as April 2025.
  - The to-close window runs from 55 to 355 minutes. Its variance therefore differs by group, and with unequal variances a permutation of mean differences is not a clean test of "equal means".
  - A few crash days can dominate the mean.
- **Fix:** Pre-register one or more of:
  - a permutation within dip-minute buckets (for example 30–119, 120–239, 240–330), or returns scaled by √(minutes remaining);
  - the dip-minute distribution of each group;
  - median or trimmed lift;
  - a leave-one-month-out check.

##### F7 🟡 Major: the Alternatives Rule is not met

- **Lines:** 129–135
- **Missing, each needs a concrete reason for rejection:**
  - (a) The outcome "price reaches the daily expected-move low", which is the target Silva actually states (lines 13–14). Daily VIX rows already exist under `~/Documents/reports/vertex-qc-ports/data`.
  - (b) A regression or stratified design that controls for dip minute and dip depth.
  - (c) SPX or all-market flow as the primary tape. The KB said the tape is unclear, yet line 67 picks SPY.
  - (d) A block permutation.
- **Also:** "Postgres holds only recent days" (line 135) has no support. Cite its retention period.

##### F8 🟡 Major: risks to data quality are not listed

- **Lines:** 48–52, 76, 118–127
- **Discrepancy:**
  - Every usable session has a total derived from parts (`flow-control-continuation.md:120-121`).
  - That total keeps only minutes present in both `zero_dte` and `longer` (`data.py:117`).
  - A session passes with as few as 300 of 390 minutes (`data.py:30,126`).
  - A missing minute adds 0 (line 76). So the sign of cumulative C and P, which defines the veto, can be wrong.
  - Line 48 is also inaccurate: the loader reads the `total` part first when it exists.
- **Fix:**
  1. Record for each event how many buckets are missing in `0..m`.
  2. Pre-register an exclusion or sensitivity row, for example events with more than 10 missing minutes before the dip.
  3. Add a risk bullet for this.

##### F9 🟢 Nit: entry price

- **Lines:** 78, 84
- **Discrepancy:** The to-close return starts at `price(m)`, the same tick that triggers the dip. The previous study fills at the next minute's price (`rules.py` docstring).
- **Fix:** Use `price(m+1)`. State whether `stockPrice` is the price at the start or the end of the minute bucket.

##### F10 🟢 Nit: G4 has no event floor

- **Lines:** 99–100, 109
- **Discrepancy:** If the SPX vetoed group is empty, `lift` is undefined and so is the verdict.
- **Fix:** Set a minimum count for the SPX cell. Below it, G4 either fails or the verdict is "inconclusive"; say which.

##### F11 🟢 Nit: session counts are ambiguous

- **Lines:** 47, 51–52, 82, 98, 120
- **Discrepancy:**
  - "Sessions used" means SPY and SPX both loaded, but the count shown (463) is for SPY alone. The halves and the 20-session Q80 window depend on the joint set.
  - The 2025-01-02 start date is applied by `candidate_days`, not by `read_ticker`.
  - The feasibility counts at line 120 do not say which veto rule they use.
- **Fix:** Give the joint SPY+SPX count and name the rule behind the feasibility counts.

##### F12 🟢 Nit: "the two horizons do not overlap" is not fully true

- **Lines:** 86–87, 127
- **Discrepancy:** Day *t*'s next-close window (15:55 on *t* to 15:55 on *t+1*) contains the to-close window of day *t+1*'s event.
- **Fix:** Reword. Say that G2's "both horizons" are not independent confirmations.

##### F13 🟢 Nit: dips that happen before 10:00 are recorded at minute 30

- **Line:** 78
- **Discrepancy:** A price already below the threshold before 10:00 becomes an event at `m = 30`.
- **Fix:** Require a crossing, `price(m-1) > threshold`, or report how many events fall at `m = 30`.

##### F14 🟢 Nit: earlier result on the same data is not mentioned

- **Lines:** 9–16, 118–127
- **Discrepancy:** The flow-control continuation study used the same 463 sessions and the same premium fields. Its verdict was `no-edge` (spec lines 123–124).
- **Fix:** Mention it as context for prior exposure to this data.

##### F15 🟢 Nit: no security or vendor-terms note for the outputs

- **Lines:** 53, 57, 118–127
- **Discrepancy:** The results go to `~/Documents/reports/web/`, and the doc does not say what they contain. "Owner rule 2026-11-14" (line 57) has no link.
- **Fix:**
  1. State that `results.json` and `index.html` hold only aggregate numbers, or confirm that folder is not served publicly.
  2. Link the owner rule.

---

Next: rewrite lines 111–113 so that "not supported" requires full-sample lift ≤ 0, and a positive but non-significant lift counts as "inconclusive" (about 10 minutes). Then do F2's design-hash freeze.

## Reviewer: egm-structural

Next action: fix S-01 and S-02 first. They are the only 🟡 Major findings against the feature-spec standard. Everything else is a 🟢 Nit.

**Scope:** `design.md` lines 1–136, audited against `feature-spec-standard.md`. I also checked the doc against `flow_control/data.py`, `rules.py`, the flow-control README and both SVGs.

### What passes

- Problem statement (§1), goals (§1), non-goals (§1), alternatives (§7) and risks (§6) are all present.
- Heading levels never skip (H1 → H2 → H3).
- The tables in §3 and §5 are well formed, and every code fence and list is closed.
- Both linked SVGs exist.
- Loader facts check out against the code: 386 price bars, a 5-minute price carry, first day 2025-01-02, and the `VERTEX_FLOW_CONTROL_DATA` env var.

---

#### S-01 🟡 Major: no Proposed Architecture section

- **Lines:** 5–7 (images only) and 44–59 (§2 Data).
- **Discrepancy:** The standard requires a Proposed Architecture section covering component layout, data flow and how the study fits the codebase. The feature range has none. The only flow description is the image `data-flow.svg` (line 7). The components (`study.py` with pure functions, `run.py` as the runner, `results.json` and `index.html` written outside the repo, the CI suite entry) appear only in the Detailed Plan (line 140 onward).
- **Rationale:** A fresh reader of lines 1–136 cannot tell which modules exist, which one reads the rig files, or where the outputs land without reading the image or skipping to the implementation section.
- **Fix:** Add `## 3. Architecture` after §2 and renumber the later sections. Give it four bullets:
  1. `flow_control.data.read_ticker` → `fom_netflow_veto/study.py` (pure, standard library only)
  2. `research/backtests/fom-netflow-veto/run.py` (loads data, writes `results.json` and `index.html` to `--out`, refuses an output folder inside the repo)
  3. Integration: no Postgres, no app or `/flow` change, test added to `ci-suites.txt`
  4. One sentence of alt-text-level description of `data-flow.svg`

##### S-02 🟡 Major: Risks section has no mitigations and misses failure modes and security

- **Lines:** 117–126 (§6 Risks and limits).
- **Discrepancy:** The standard requires failure modes, security implications, scalability limits, and how each is mitigated. §6 lists five limits with no mitigation column. Mitigations that do exist are scattered elsewhere:
  - Holm correction: §5
  - Trailing Q80 to avoid look-ahead: §4 and §7
  - Vendor terms and repo-output refusal: §2, line 59
- **Missing failure modes:**
  - Loader skip reasons (`missing`, `empty`, `thin` under 300 minutes, `no_open_price`, `missing_price`; `data.py` lines 31 and 104–140).
  - The SPX file is missing while the SPY file loads.
  - A `derived_total` day, where minutes present in only one part are dropped.
  - Security: vendor data or results landing in the repo.
- **Fix:** Convert §6 to a table with columns Risk | Effect | Mitigation. Keep the five existing rows and add mitigations to them. Add rows for:
  - vendor data leakage (runner refuses in-repo `--out`; data stays on the rig)
  - loader skip and derived-total days (report a skipped-day count by reason and the derived-total count)
  - multiple testing (Holm over 16 tests)
  - look-ahead (pre-registration plus trailing Q80)

##### S-03 🟡 Major: §2 describes the data layout differently from the loader and the README

- **Lines:** 48–53.
- **Discrepancy:**
  - The doc says the parts are `zero_dte` and `longer` and that `read_ticker` "sums the parts into the expiry total".
  - The loader (`data.py` lines 3–5 and 105–121) reads the `total` part first and only falls back to summing `zero_dte` + `longer`. The fallback keeps only minutes present in both files.
  - The flow-control README (line 29) documents `<total|zero_dte>` as the main layout.
  - §2 also omits the `thin` (under 300 minutes) and `no_open_price` session rejections that decide which sessions count.
- **Rationale:** Section 4 says "A minute without a bucket adds 0" (line 77). On derived-total days, that silently also covers minutes dropped by the both-parts intersection. A reader cannot reproduce the 463-session count from the doc as written.
- **Fix:** Rewrite the Loader bullet:
  - It reads part `total`. Without it, it sums `zero_dte` + `longer` on minutes present in both files.
  - It rejects sessions with fewer than 300 minutes or no opening price.
  
  Then state which layout the rig actually holds for SPY and SPX.

##### S-04 🟢 Nit: section numbering breaks after §7

- **Lines:** 128 (§7), then 138 and 179 (outside the range, but they shape it).
- **Discrepancy:** The H2s are numbered 1–7, then comes the unnumbered `## Detailed Implementation Plan`, then `## 8. Results`. §8 sits outside the numbered feature body. Line 175 refers to "section 8 below" across the plan.
- **Fix:** Move `## 8. Results` to just before `## Detailed Implementation Plan`, i.e. directly after §7. That keeps the template heading unnumbered and the feature sections contiguous.

##### S-05 🟢 Nit: §1 has uneven sub-headings

- **Lines:** 9–41.
- **Discrepancy:** `## 1. Problem, goals and non-goals` has H3s for Goals (line 28) and Non-goals (line 35). The problem prose (lines 11–17) and the "Terms used below" glossary (lines 19–26) have no H3.
- **Fix:** Add `### Problem` before line 11 and `### Terms` before line 19. Alternatively, move Terms to the top of §4 Definitions, where the formal definitions live.

##### S-06 🟢 Nit: images have no heading and thin alt text

- **Lines:** 5–7.
- **Discrepancy:**
  - The two images sit between the metadata line and §1, with no heading or caption.
  - The alt text ("Before and after", "Data flow") does not carry the images' content. For example, the data-flow SVG states "Research only: no orders, no Postgres writes, no new data purchase".
  - Sibling designs (e.g. `flow-control-signals`, `library-vertex-verdict`) group images under `## Infographics`.
- **Fix:** Put the images under `## Infographics`, or give each a one-line caption. Expand the alt text, e.g. `![Data flow: stored SPY/SPX net drift → read_ticker → first dip per day with veto label → permutation + Holm → rig report; no orders or Postgres writes](data-flow.svg)`.

##### S-07 🟢 Nit: source citations are code spans, not links

- **Lines:** 15–17, 47, 63.
- **Discrepancy:**
  - The Instagram posts `C_I2bOIvdcb` and `DfXyt7zBgzl`, the gap-analysis file on branch `ws/figuringoutmoney-gaps`, and `research/backtests/flow-control-continuation/` are plain code spans.
  - "Owner rule 2026-11-14" (line 63) is cited with no link.
  - The standard forbids attributing decisions to a maintainer without linking the source.
- **Fix:**
  - Link the posts as `https://www.instagram.com/p/<id>/`.
  - Make the in-repo folder a relative link (`../../../../research/backtests/flow-control-continuation/`).
  - Link the gap-analysis file as a branch blob URL.
  - Link or path-cite the record of the owner rule.

##### S-08 🟢 Nit: one rejection has no concrete figure, and implementation-shape alternatives are absent

- **Lines:** 128–135.
- **Discrepancy:**
  - The Postgres alternative is rejected because it "holds only recent days", with no row count or date span. The standard asks for concrete trade-offs.
  - §7 covers method alternatives only. Putting the study in a new `fom_netflow_veto` package instead of extending `flow_control` is not discussed.
- **Fix:**
  - State the stored span of `flow_net_drift`, e.g. "N sessions since YYYY-MM-DD, below the 30-per-half G1 floor".
  - Add one bullet: "Extend `flow_control` instead of a new package. Rejected: <reason, e.g. keeps the pre-registered flow-control study frozen>."

---

**Summary:** 3 Major (S-01 to S-03) and 5 Nits (S-04 to S-08). None is a Blocker; every section the standard requires is present except Architecture. S-01 is about 15 minutes of writing, and S-02 plus S-03 together about 20 minutes.

## Reviewer: egm-style

**First fix:** rewrite the Loader and Sessions bullets in §2 (lines 43–52). They describe `read_ticker` behaviour that does not match `data.py`, and the session counts don't match the session definition.

I found 13 findings in lines 1–136: 0 🔴 Blockers, 6 🟡 Majors and 7 🟢 Nits. I did not edit any file. The persona file, `data.py`, `rules.py`, the flow-control README and both SVGs were read. There is no style standard for this preset, so I applied only the persona's checks.

### 🟡 Major

#### S1. Lines 46, 48–50: the loader description is wrong

- **Problem:** "Parts `zero_dte` and `longer`" and "It sums the parts into the expiry total" don't match the code. `read_ticker` reads the `total` part when it exists. It only adds `zero_dte` and `longer` together when `total` is missing, and only for minutes that both parts have. The bullet also leaves out the reasons a session is skipped: fewer than 300 minutes (`thin`), no opening price (`no_open_price`), or a price gap over 5 minutes (`missing_price`). "Carrying a missing price for at most 5 minutes" reads as if longer gaps are carried too. They are not.
- **Why it matters:** These are claims about how existing code behaves, and the code says otherwise.
- **Fix (CALIBRATE):** "Reads part `total`; if it is absent, sums `zero_dte` and `longer` for the minutes both parts have. A missing price carries forward up to 5 minutes. A session is skipped if it has fewer than 300 minutes, no opening price, or a price gap longer than 5 minutes."

#### S2. Line 52: the feasibility count is for a different set of sessions

- **Problem:** "Sessions used" needs `read_ticker` to succeed for both SPY and SPX. The count given is "463 SPY sessions load", which is SPY only. The reader can't tell how many sessions actually qualify.
- **Fix (CALIBRATE):** Give the number of sessions where both SPY and SPX load, or label 463 as an upper bound from SPY alone. Also say whether 469 already excludes early closes. In the code, `candidate_days` does not exclude them; `load_all` does.

#### S3. Lines 20–21 against lines 123–124: two descriptions of net premium don't agree

- **Problem:** Lines 20–21 define net call premium exactly ("bought at the ask minus sold at the bid"). Lines 123–124 say it is "QuantData's own classification of buys and sells". The doc gives no source for the ask/bid definition.
- **Fix (CALIBRATE):** Either cite QuantData's documentation for the ask/bid definition, or replace it with: "QuantData's `netCallPremium` field (the vendor classifies trades as buys or sells)".

#### S4. Line 53, plus `--data` on line 46: runner behaviour is described as if the runner exists

- **Problem:** "The runner refuses an output folder inside the repository" uses the present tense, but `run.py` doesn't exist yet. The plan (Files row for `run.py`, steps 1–3) lists only `--out` and `--dry-run`. It has no refusal check, no `--data` flag and no test for either.
- **Fix (CALIBRATE):** Write "`run.py` will refuse…". Then add the refusal and `--data` to the `run.py` row and to the test list in step 1. Otherwise, drop the sentence.

#### S5. Lines 63, 66, 68 and 133: "surge" is never defined

- **Problem:** "Surge cutoff", "size of the surge" and "surge size … small pre-registered grid" are used, but §4 only defines a "30-minute rise" and the simple and strict rules. Also, the grid does not vary any surge size. It varies the dip size (4 values) and the rule (2 values).
- **Fix:** In lines 68 and 133, replace "surge" with "30-minute rise (`dP`)". Then rewrite line 68 as: "The grid is 4 dip sizes × 2 rules (simple `dP > 0`, strict `dP >= Q80`)." Keep "surge" only where it is quoting a knowledge-base answer.

#### S6. Line 122: "inconclusive" is applied to a cell that cannot get a verdict

- **Problem:** "1.00% … will be inconclusive on its own." Under §5, the verdict words (and G1) apply only to the primary cell. The other cells are reported without a gate. The line also doesn't say which rule the 17 vetoed dips come from.
- **Fix (CALIBRATE):** "At 1.00%, the simple rule has 17 vetoed dips, below the G1 floor of 30 per half. That cell is reported without a verdict."

#### 🟢 Nit

#### S7. Lines 85–87: the next-close wording is unclear

- **Problem:** "This is close to next close" reads like "approximately the next close". Both prices are actually 15:55, not the closing price. "Next candidate NYSE session" doesn't say whether the next session can be an early close.
- **Fix:** "Return from the 15:55 price of the dip session to the 15:55 price of the next full session in the 'Sessions used' list. It excludes the dip-to-15:55 return, so the two horizons do not overlap."

#### S8. Lines 36–37: a caveat no reader acts on (DROP)

- **Problem:** "Vertex expresses any stock view with a defined-risk option structure under the 2% max-loss gate; no share position is implied." This study places no orders, so no reader decision depends on it. "2% max-loss gate" and "arming" are also undefined.
- **Fix:** Cut to "No order, sizing or risk-setting change. A verdict gives no trading authority."

#### S9. Line 120: "One market regime mix" is vague and asks nothing of the reader

- **Problem:** The phrase is vague. "A pass is reachable" is an extra hedge. "About 35 and 44 per half" uses "about" for counts that the feasibility pass already computed.
- **Fix:** Give the exact counts per half. Replace "one market regime mix" with the date span (2025-01-02 to 2026-11-13). Delete "A pass is reachable but".

#### S10. Line 43: "(already paid)" is editorial

- **Problem:** Line 38 already covers it ("No new data purchase").
- **Fix (DROP):** Delete "(already paid)".

#### S11. Lines 44, 57 and others: "the rig" and some sources are undefined

- **Problem:** "The rig" is used several times without a definition. "Owner rule 2026-11-14" has no link to where the rule is written. "kb-chat agents" is an internal term.
- **Fix:** Define "rig" once, for example "the research workstation (local disk)". Link the owner rule, or drop the attribution and keep the decision record.

#### S12. Line 68: "combines the four answers" is vague

- **Fix:** Map each gate to its source answer: G1 (probably-profitable, 30 per half), G2 (probably-profitable and quantstackai, halves and horizons), G3 (vince-quant, Holm), G4 (quantstackai, SPX). Note that the neighbouring thresholds (vince-quant) are reported without a gate.

#### S13. Lines 30, 109 and 135: small wording gaps

- **Line 30:** "Fix every definition" can mean "repair". Use "Freeze".
- **Line 109:** G4 doesn't say whether it means the full sample or each half. Add "full sample".
- **Line 135:** "Holds only recent days" is vague. State the table's actual date span.

#### Kept (no change)

These claims checked out against the evidence:

- Sessions start 2025-01-02 (`FIRST_DAY`).
- The minute range is 0–389 (`SESSION_MINUTES = 390`).
- The price series has 386 minutes (`BARS = 386`).
- `VERTEX_FLOW_CONTROL_DATA` overrides the data folder.
- One event per session means a label shuffle is a session-level shuffle.
- Close-to-close returns of consecutive sessions don't overlap.

I found no hyperbole, marketing words or opinions about code quality.

**Next:** apply S1 and S2 to lines 46–52. Then rerun the `--dry-run` session count (needs both SPY and SPX) to get the number S2 asks for.
