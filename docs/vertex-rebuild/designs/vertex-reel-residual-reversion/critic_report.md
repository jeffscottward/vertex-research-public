# Stage 7: critic review

## Design (egm-design)

**Next action:** add a "Alternatives considered" section and a "Risks and mitigations" section to `design.md` (F1, F2). The design fails `feature-spec-standard.md` until both exist.

**Verdict:** does not pass yet. 1 🔴 Blocker, 8 🟡 Major, 5 🟢 Nit. Scope reviewed: lines 1–133, checked against `study.py`, `pairs.ols`, `fetch_data.py` and the `fom-netflow-veto` convention.

### 🔴 Blocker

**F1: there is no evaluation of alternatives**.

- **Lines:** whole document. Non-goals at 53–59 come closest.
- **Problem:** the standard's Alternatives Rule says a spec fails if it proposes one path without documented rejected options. The design picks one design for each of these, with no alternatives:
  - **Data source:** IBKR 5-minute TRADES bars.
  - **Depth (R5/R6):** dropped. It does not consider paying for historical depth data such as Databento MBP-10 or CME historical depth.
  - **Validation:** one fixed train / validation / holdout split. It does not consider walk-forward testing or more holdout weeks.
  - **Bar size:** 5-minute bars. It does not consider 1-minute bars.
  - **Contracts:** specific contract months. It does not consider a continuous back-adjusted series.
  - **Storage:** output outside the repo. It does not consider Postgres or a portal page beyond a one-line deferral.
- **Fix:** add a section with 3–5 rejected options. Give each a concrete cost, scope or feasibility trade-off. Example: "depth history from a vendor costs $X and needs a new adapter; out of scope for card Y".

#### 🟡 Major

**F2: no Risks and mitigations section**.

- **Lines:** 118–133.
- **Problem:** §5 lists untestable rules and §6 covers owner rules. The spec never covers how the study itself can fail:
  - `vertex-history` is down or slowed by pacing limits.
  - Bars are missing or partial (IBKR TRADES bars, thin Thanksgiving sessions).
  - Look-ahead bugs.
  - Rolls.
  - Bias from choosing among several variants.
  - A run that cannot be reproduced because data and results sit outside the repo.
- **Fix:** add §5b. List each risk with a mitigation, for example a per-day bar-count check with a skip rule, a data hash, and a look-ahead unit test.

**F3: R4's threshold definition does not match the code**.

- **Lines:** 28 and 48.
- **Problem:** the spec says enter when |gap| > P90 of "the previous 663 gaps". `gap_series` uses something else: the P90 of the |in-sample residuals| of the current fit on those 663 observations. The two differ in two ways:
  - In-sample OLS residuals are smaller than real out-of-sample gaps, so the threshold is lower and the code trades more often.
  - The spec never says whether the gap is signed or absolute.
- Line 48 says R1–R4 are implemented "exactly", which is not yet true.
- **Fix:** choose one definition and state it in words: "|gap| > P90 of |residuals| of the current fit on the 663 prior observations" or "P90 of the 663 prior out-of-sample |gaps|". Make the code match.

**F4: the holdout week crosses the ES/NQ roll**.

- **Lines:** 65 and 87.
- **Problem:** ESZ6/NQZ6 expire Friday 2026-12-18. CME's roll date is Thursday 2026-12-10. So the holdout days 12-10 and 12-11 trade the contract that is losing liquidity. The fixed 0.5-tick slippage does not hold there. `fetch_data.py` calls these contracts "the front month by volume in each week", which is false for those two days.
- **Fix:** either switch to ESH7/NQH7 from 12-10 (the same-contract return check already handles the switch), or keep Z6 and record it as a known holdout risk. In both cases, report per-day volume.

**F5: variant selection favours V6 because of unequal warm-up**.

- **Lines:** 98 and 101.
- **Problem:** the backtest only filters signals by date. V6 (window 200) starts producing signals after about 2.6 sessions. V0–V5 and V7 (window 663) need about 8.5 sessions. V6 therefore gets about 5 more train sessions, roughly 15 % more chances to trade. The selection rule ranks by **total** train net P&L, so V6 gains or loses only because of exposure length. Total P&L also favours whichever variant trades most.
- **Fix:** start all variants' train signals on one common date after the longest warm-up. Rank by mean net per trade or by t-statistic.

**F6: "Edge shown" is mostly out of reach by construction**.

- **Lines:** 104–106.
- **Problem:** 200 untouched trades is a lot for this sample. Validation plus holdout is about 24 sessions, or about 1,870 observations. That gives roughly:
  - V0: about 190–240 trades
  - V3: about 95
  - V4: about 55
  - V5: fewer still

  So V3, V4 and V5 can never reach "Edge shown", even when they win on train. The pre-registration does not say this.
- **Fix:** put expected trade counts per variant into the spec. Then either accept the limit explicitly or make it a selection filter on train (for example "≥ N train trades so that 200 untouched trades are expected").

**F7: the random-direction control does not affect the verdict**.

- **Lines:** 110–112.
- **Problem:** the knowledge base recommended comparing against random entries (§8). The report states the share of random runs that beat the strategy, but no threshold is fixed in advance, so the result can be read after the fact however one likes.
- **Fix:** add a condition to "Edge shown", for example "fewer than 5 % of the 1,000 random runs have higher untouched net P&L". Fix the seed value in the spec.

**F8: a round 2 would reuse a holdout that has already been seen**.

- **Lines:** 114–116.
- **Problem:** round 2 variants are chosen after round 1's validation and holdout results are known. Those windows are then no longer untouched. The spec still lets round 2 reach "Edge shown" on the same data.
- **Fix:** cap round 2 at "Weak", or require a new untouched window (for example 2026-12-14 onward) before round 2 can claim an edge.

**F9: no mechanism enforces the pre-registration**.

- **Lines:** 1–4, 69 and 80 ("fixed before any result").
- **Problem:**
  - All study files are untracked in git: no commit, no design hash.
  - `fetch_data.py` already exists. The iteration log and results will sit outside the repo.
  - The `fom-netflow-veto` convention this design cites does more: its `run.py` refuses to run on a changed design, an uncommitted file or an existing `results.json`, and it records commit, design hash and data hash.

  Nothing here proves the rules were fixed before any data was looked at.
- **Fix:** commit the design first. Make `run.py` refuse to run on a dirty tree or changed design hash, and record commit, design hash and data hash in the report.

#### 🟢 Nit

**F10: rules in the code that the spec does not list**.

- **Lines:** 26–31 and 73.
- `ols` fits no constant (this matches the reel's formula, but the spec does not say so).
- The hedge is `max(1, round(·))`.
- Signals are skipped when β_ES ≤ 0 or gap == 0.
- ZN exposure is never hedged, so traded P&L does not equal reversion of the gap.
- **Fix:** list these in §3.

**F11: an image and review files are referenced but missing**.

- **Lines:** 4 and 8.
- `before-after.svg` and the "EGM review reports in this folder" are not in the folder. The infographic link is broken.

**F12: ZN roll date is a Saturday**.

- **Line:** 65.
- "ZNZ6 to 2026-11-21" ends on a Saturday. Say "weeks ending on or before 2026-11-21; ZNH7 from 2026-11-23", as `fetch_data.py` does.

**F13: unsourced figures**.

- **Lines:** 75 and 129.
- The $2.25 commission and the "about $250 on one NQ" figure have no source. Cite the IBKR plus CME fee table and the NQ price used.

**F14: shortened sessions are not addressed**.

- **Lines:** 66–67.
- Thanksgiving (11-26) and 11-27 close early and fall in validation. Either exclude them or say they are kept.

#### What checks out

- The $43.50 round-trip cost arithmetic is correct.
- The timing rules match `backtest()`: the fit uses only bars before the scored bar, entry at the bar i + 1 open, and a new trade may open at the exit bar.
- The 663-observation warm-up equals about 8.5 sessions, as stated.
- The trading-rules conflict in §6 is called out honestly.

Estimated fix time: F1 and F2 take about 45 minutes of writing. F3, F5 and F9 also change `study.py` and the planned `run.py`, about 1–2 hours including tests.

**Next:** write the §1b "Alternatives considered" table (F1). It is the only Blocker.

## Structural (egm-structural)

**Next action:** add an `## Alternatives Considered` section after Non-goals (line 59). It is the only 🔴 finding.

### Stage 7 review: `design.md`, lines 1–133, against `feature-spec-standard.md`

**Count:** 1 🔴, 8 🟡, 6 🟢.

**Context:** I compared the headings with the 44 sibling `designs/*/design.md` files. Most use Overview / The Problem / Goals / Non-Goals / Alternatives Considered / Technical Plan (Architecture) / Risks and Mitigations / Detailed Implementation Plan. 19 have an `## Alternatives Considered` heading.

#### 🔴 Blocker

**S1. No Alternatives Considered section (lines 1–133)**.

- **Problem:** The standard's Alternatives Rule fails. The spec takes one path. Only one rejected option appears: no Postgres and no oRPC (lines 55–57), and it is a non-goal without a cost or scope trade-off. These choices have no rejected options at all:
  - research folder vs. a portal page
  - fill at the next bar's open vs. the close of bar i
  - 5-minute vs. 1-minute bars (1-minute bars would partly answer the intrabar limit at line 123)
  - rolling OLS without a constant vs. with a constant, or the existing `pairs.py` spread approach
  - a depth-history vendor to make R5/R6 testable vs. leaving them untested
  - fixed train/validation/holdout vs. walk-forward
- **Fix:** Add `## Alternatives Considered` after Non-goals. Use a table: option | why rejected (concrete trade-off).

#### 🟡 Major

**S2. No Risks and Mitigations section (lines 80–131)**.

- **Problem:** Risk content is spread across §4 (overfit control), §5 (cannot test) and §6 (rules). Several risks are missing:
  - The ZNZ6→ZNH7 roll on 2026-11-23 sits inside the 663-observation fit window, so the betas mix two contracts.
  - Holiday sessions (2026-11-26 closed, 2026-11-27 half day) are not mentioned.
  - The service paces requests and answers 429.
  - `fetch_data.py:68` sends a Bearer token. The design never says where the token comes from or that it stays out of the outputs.
- **Fix:** Add `## Risks and Mitigations` as a table: risk | effect | mitigation.

**S3. No architecture or data-flow section (lines 53–67)**.

- **Problem:** The flow is fetch → CSV → `run.py` → `study.py` → report HTML. It is only implied. Line 56 says "a report page outside the repository" with no path, while `fetch_data.py:13` already writes to `~/Documents/reports/web/vertex-residual-reversion/data`. The §7 file list (line 134) is in the DetailedRange and names files, not the flow.
- **Fix:** Add `## Technical Plan (Architecture)` with a 4-step flow. Give the input path, output paths and the auth source.

**S4. Headings do not follow the repo convention (lines 10–59)**.

- **Problem:**
  - There is no Overview.
  - Problem, Goals and Non-goals are H3s merged into one §1.
  - "Rules stated in the reel" (line 18) and "Terms" (line 36) sit under "Problem, goals and non-goals", but they are neither.
- **Fix:** Split §1 into H2s: Overview, The Problem, Strategy rules (from the reel), Terms, Goals, Non-Goals.

**S5. Feature-level rationale sits below the Feature/Detailed boundary (lines 76, 101–116)**.

- **Problem:** Line 76 points to "section 8" for the stress cost. The reasons for 8 variants, ≥200 trades, t ≥ 3 and the random control are all in §8 (lines 142–150), which comes after §7 Implementation Plan. A reader of lines 1–133 cannot see why the thresholds were chosen.
- **Fix:** Move §8 above §7 as `## Decisions`, so the Implementation Plan is the last section.

**S6. Broken image link (line 8)**.

- **Problem:** `before-after.svg` does not exist. The folder holds only `design.md`.
- **Fix:** Commit the SVG, or remove the Infographics section.

**S7. R4 is ambiguous and differs from the draft code (line 27)**.

- **Problem:** Line 27 says "P90 of the previous 663 gaps", which reads as out-of-sample gaps. `study.py:7,175` uses P90 of the **absolute in-sample residuals** of the same fit. Line 47 promises to implement R4 "exactly".
- **Fix:** Reword R4: "|gap| > P90 of the |residuals| of the 663 observations in the fit window (rank 1 + 0.9 × 662, linear interpolation)".

**S8. Warm-up overlaps the train window, so variants are compared on different date spans (lines 67, 84, 101)**.

- **Problem:** `fetch_data.py:37` starts at 2026-09-14, the same day train starts. With a 663-observation warm-up, V0 signals begin around 2026-09-25. V6 (window 200) begins around 2026-09-17. The train comparison at line 101 is therefore uneven, and the table header "Dates (signal days)" is wrong for early train.
- **Fix:** Pick one:
  - Fetch the Z6 contracts from about 2026-09-01 so the warm-up ends before 2026-09-14.
  - State one common first signal day for all variants.

**S9. The verdict cannot be computed as written (lines 36–44, 105)**.

- **Problem:** Terms does not define β_ES/β_ZN, net P&L, iteration log, or the per-trade t-statistic. The pre-registered gap "t ≥ 3" depends on the t-statistic formula.
- **Fix:** Add to Terms: t = mean(net per trade) ÷ (stdev ÷ √n), or whatever formula is intended. Define the other terms too.

#### 🟢 Nit

**S10. Line 25:** R2 does not say "without a constant". The code (`study.py:5`) and the reel's formula use none. Add the words.

**S11. Lines 31, 73:** The hedge rules leave out two edge cases from the code: at least 1 ES (`study.py:184`), and skip the signal when β_ES ≤ 0 (`study.py:214`). Add both to §3.

**S12. Line 90:** The variant column "Window" clashes with the Windows table at line 82. Rename it "Fit window (obs)". Also define how the V7 skip is measured: open by bar start, close by bar close (`study.py:196–197`).

**S13. Line 4:** "EGM review reports are in this folder" is false today; none exist. Change it to "are added here", or remove it.

**S14. Line 126:** The owner rules are cited by date only.

- The 2026-11-02 rule (max loss ≤ 2% of NLV) is at `docs/vertex-rebuild/pick-list-portfolio-construction.md:13`. Link it.
- I found no 2026-11-04 rule about defined risk. `AGENTS.md:87` covers repo policy; `paper-deploy-path.md:23` covers trade intent. Check the date or drop it.

**S15. Lines 6, 38–39, 76, 112:**.

- The unnumbered "Infographics" H2 comes before §1, which breaks the numbering.
- Number style is "2 %", "0.01 %", "1 000" and "10 000", while the repo uses "2%" and "1000". Make it match.

**Order to fix:** S1 → S2/S3 (new sections, about 30 min together) → S7/S8 (spec correctness, about 10 min) → the rest (about 15 min).

**Next:** add `## Alternatives Considered` after line 59 with at least the six options listed under S1.

## Style (egm-style)

The six 🟡 findings below need fixes before the design passes review. Start with S1: rewrite line 48 so it states what the code does, or narrow its claim.

**Style review of `design.md` lines 1–133:** 0 🔴 Blocker · 6 🟡 Major · 9 🟢 Nit. I checked every claim about code against `study.py` and `fetch_data.py`.

### 🟡 Major

**S1 · line 48 · "Implement R1–R4 and R7–R9 exactly" overstates what the code does (CALIBRATE)**.

- **Problem:** The code adds or reads in four rules that the table on lines 22–30 never states:
  - The fit has no constant term (`study.py:5`).
  - P90 is taken over the absolute in-sample residuals of the fit window, not over "the previous 663 gaps" (line 27 vs `study.py:174`).
  - The hedge is rounded and set to at least 1 ES (`hedge_contracts`, `study.py:184`).
  - Signals with β_ES ≤ 0 are skipped (`study.py:214`).
- **Fix:** Drop "exactly", or add these four points to rows R2, R4 and R8 and a "β_ES > 0" line to section 3. Change R4 to read "the P90 of the absolute residuals of the same 663-observation fit".

**S2 · lines 50 and 82–101 · The goal and the method disagree on when variants run**.

- **Problem:** Line 50 says variants are tried only "if the reel's rules lose money". Section 4 runs all eight (V0–V7) on train every time and picks the best.
- **Fix:** Change line 50 to "Compare a fixed list of 8 variants on train only (section 4)", or make section 4 conditional. Choose one.

**S3 · lines 43–44, 86–87, 114 · "Run once" is defined three different ways**.

- **Problem:**
  - Terms (line 44): only "the chosen variant is run once on validation and once on the holdout".
  - Table (lines 86–87): runs both the reel rules and the chosen variant.
  - Line 114: "validation and holdout are each run once per round", which is 2 configurations × up to 2 rounds.
- **Fix:** State one rule and use it in all three places, for example: "Each of validation and holdout is run once per round, for V0 and for the chosen variant."

**S4 · line 51 · "honest verdict … and the overfit risk" (DROP / CALIBRATE)**.

- **Problem:** "Honest" is a judgement word that cannot be checked. "The overfit risk" names nothing that can be measured.
- **Fix:** Write "A verdict by the section 4 rules (Edge shown / Weak / No edge), with the number of variants tried and the random-direction control share."

**S5 · lines 121–122 · "If depth filtering matters, the measured result understates the reel's selectivity" (CALIBRATE)**.

- **Problem:** This is a conditional hedge that leads to no decision. Nothing supports which way the bias goes, and "selectivity" is vague.
- **Fix:** Write "The study takes every signal that passes R4. The reel skips signals where depth disagrees. Results do not measure what R5 and R6 add."
- **Also:** Cite a source for "at most 60 minutes … in memory". `vertex-viz-liquidity-heatmap/design.md:96` gives `DEPTH_HISTORY_MAX = 720`.

**S6 · lines 130–131 · "does not pay option bid-ask spreads; the report states this" (CALIBRATE)**.

- **Problem:** A pre-registered design commits the report to a conclusion before any option spread data exists. The $250 figure also depends on an NQ price the document does not state.
- **Fix:** Show the arithmetic (5 bp × $20 × NQ ≈ 25 000 = $250). Rephrase as a check, for example: "The report compares the mean net gain per trade with the bid-ask spread of an NQ option spread", and name where the spread figure comes from. If no such source exists, drop "the report states this".

#### 🟢 Nit

**S7 · line 49 · "report P&L after fees"**.

- **Problem:** Section 3 costs also include slippage, so "fees" is too narrow. "An earlier out-of-sample window" leaves out the dates that section 4 already gives.
- **Fix:** Write "net P&L after commission and slippage (section 3) on validation (2026-11-09 to 2026-12-04) and the holdout".

**S8 · line 84 · Train "Dates (signal days)" starts 2026-09-14**.

- **Problem:** The first 663 observations (about 8.5 sessions, line 67) only warm up the fit, so no signal can fall on 2026-09-14.
- **Fix:** Give the first signal day, or relabel the column "Data dates" and add a note on the warm-up.

**S9 · line 76 · "as the quant knowledge base suggests"**.

- **Problem:** Section 8 lists two knowledge bases, so "the" is ambiguous.
- **Fix:** Name `kb-quantmarkov`.

**S10 · lines 105–108 · Verdict label "Weak"**.

- **Problem:** "Weak" does not match the pattern of the other two labels. "A condition … fails" is unclear about which condition.
- **Fix:** Rename it "Weak edge" and write "at least one other 'Edge shown' condition fails".

**S11 · line 114 · "If round 1 shows no edge"**.

- **Problem:** It is unclear whether a "Weak" result also triggers round 2.
- **Fix:** Write "If round 1's verdict is No edge or Weak edge", or state that only "No edge" triggers round 2.

**S12 · lines 127–128 · "The Vertex owner rules (2026-11-04, 2026-11-02)"**.

- **Problem:** The rules have no path or document name, and the dates are in reverse order.
- **Fix:** Link the rule files and put the dates in ascending order.

**S13 · line 132 · "No shares are involved."**.

- **Problem:** It does not say which rule this sentence answers.
- **Fix:** Name the share rule it satisfies, or drop the line.

**S14 · line 8 · Infographic alt text**.

- **Problem:** "Stat-arb" is jargon that appears nowhere else in the document (line 14 uses "statistical arbitrage"). The alt text is also one sentence of about 45 words.
- **Fix:** Write "statistical arbitrage" and split the text into two sentences.

**S15 · line 71 · Rule on consecutive bars**.

- **Problem:** The line says bars must be consecutive and on the same day. The code also requires the same NQ and ES contracts (`study.py:220`).
- **Fix:** Add "and contracts".

#### Checked and correct (KEEP)

- **Cost arithmetic, line 78:** 2 × (2.25 + 2.50) + 2 × 2 × (2.25 + 6.25) = $43.50.
- **Tick values, line 42:** correct.
- **Warm-up, line 67:** 663 ÷ 78 bars per session ≈ 8.5 sessions.
- **Rank formula, line 27:** matches `rank_quantile`.
- **Contract rolls, line 65:** match the `fetch_data.py` docstring.
- **Intrabar fills caveat, line 123:** tied to the fixed slippage figure in section 3.
- **Non-goal convention, lines 57–59:** matches `fom-netflow-veto` (code in the repository, outputs outside it).

Next: rewrite lines 22–30 (rows R2, R4 and R8) with the four code facts from S1. That takes about 10 minutes and resolves S1, plus part of S15.
