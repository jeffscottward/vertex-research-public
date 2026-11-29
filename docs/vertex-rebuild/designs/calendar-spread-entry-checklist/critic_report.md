# Critic Review Report

**Target:** `docs/specs/strategies/calendar-spread-entry-checklist.md` (draft snapshot of 2026-11-29, 222 lines; line numbers below refer to that draft, not to the merged file)

Stage 7 of the Goldfish review (consolidated flow). Each reviewer started with no conversation history and read only its persona, the snapshot and the reading list. The text below is each reviewer's full report; only Markdown spacing and heading levels were changed for the linter.

## Reviewer Status

| Reviewer | Status |
| --- | --- |
| `egm-design` | completed |
| `egm-structural` | completed |
| `egm-style` | completed |

## Report of `egm-design`

### Design Critic review: `calendar-spread-entry-checklist.md` (lines 1-222)

The spec does not pass the feature-spec standard as written: 2 Blockers, 9 Majors, 7 Nits. The cited facts themselves held up when checked against the transcript, the code, the owner rules and the model figures (details at the end). No instruction aimed at a reader or agent was found in the transcript.

#### 🔴 Blockers

##### B1. No evaluation of alternatives (lines 1-222, whole file)

- **Discrepancy:** The standard's Alternatives Rule is mandatory, and the file proposes one path only (an eight-gate manual checklist). Lines 220-222 and the kb-decision-record "Decisions" table record choices made inside that path. They do not weigh competing designs.
- **Rationale:** At least five viable designs exist and none is named or rejected with a concrete trade-off:
  - Stop at the FAIL verdict and write no checklist.
  - Add the gates as rules to `long-calendar-spread.md` and re-run the pre-registered backtest.
  - Make the gates machine-checked in `scripts/research/calendar-spread.ts` (`play`) instead of manual rows.
  - Restrict the checklist to the one tested envelope (config C).
  - Express the same bullish multi-month view with a structure the final gate already allows (call debit vertical, LEAPS call, or the reel's own long call, B9).
- **Recommendation:** Add an "Alternatives considered" section with a rejection reason for each.

##### B2. Gate 1.1 unlocks a far wider set of trades than the verdict it relies on (lines 113, 121, 128-131, 158-159, 180)

- **Discrepancy:** Line 113 makes "strategy verdict PASS on real option-chain data" the master gate. That verdict covers a narrow object in `long-calendar-spread.md`: 4 ETFs, calls, 30/60 or 100/200 days, at the money or 0.30 delta, exit rule 5. Gates 2-8 admit much more:
  - any underlying, including single stocks with earnings (never tested);
  - any near expiry of 100 days or more, up to the creator's 6 to 24 months;
  - any far expiry "about twice" the near;
  - either option right (line 128 says "same right");
  - any strike that passes 6.2 and 6.3;
  - a different exit (line 180).
- **The gates also point away from the evidence.** Lines 158-159 pass an at-the-money strike easily (+1,004 at an unchanged price). At the money failed on all four underlyings (configs A and B; line 131 says so itself). The only passing configuration, C at 0.30 delta, sits at +8 on a 551 debit (line 64). It flips to fail with any cost, dividend or skew.
- **Line 131 records the near-leg delta instead of gating it**, so the one tested parameter is not enforced.
- **No pass rule exists for 1.1.** The pass rule of 2026-11-08 is for the modeled test, and that file says a PASS "would not allow paper trading".
- **Recommendation:**
  - Make the tested envelope a gate: underlying set, tenor band, delta band, option right, exit rule.
  - Reconcile 6.3 with the config C result, or state why the checklist deliberately departs from it.
  - Define the real-chain pass rule that 1.1 refers to.

#### 🟡 Majors

##### M1. No problem statement, goals or success criteria; a run has no defined operator or output (lines 7-9, 107, 153)

- **Discrepancy:** Lines 7-9 give status and non-goals only. Line 7 says a pass authorizes nothing, and line 113 says gate 1 always fails today. What a completed checklist decides is therefore undefined.
- **Further gaps:**
  - No operator is named (owner, research agent or script).
  - No storage place is given for the "write the value down" records.
  - No data sources are named for chain IVs, quotes, earnings dates, ex-dividend dates and VIX/VIX3M.
- **Rationale:** A fresh engineer cannot tell what problem is solved or how a run is audited. The "test of the gates" in line 201 needs recorded runs.
- **Recommendation:** Add a problem statement, goals with a measurable success criterion, an output record format and location, and an input source per row.

##### M2. Model checks cover one volatility regime, but the conclusions are stated generally (lines 59-65, 80-85, 153, 160)

- **Discrepancy:** Line 59 fixes spot 200, IV 30% on both legs, no dividend and a 2:1 day ratio. Lines 81-83 then call claims 2 and 3 "False" for a far strike and conclude that the 300% target "selects strikes where claims 2 and 3 fail".
- **Rationale:**
  - The creator's universe is high IV. The SOXL reel shows IV 126 to 134% in `long-calendar-spread.md`. His BITO trade was 6 / 18 months, a 3:1 ratio (transcript [32:00], [39:00]).
  - He claims break-evens of 16 to 50 with the price near 20 and a maximum profit about 5.6 times the cost. That is a counterexample as claimed, and no model row tests it.
  - The 5-point IV shock (line 160) is absolute: about 17% relative at IV 30% but about 4% at IV 130%.
  - The model itself is weak for gates. It is European Black-Scholes with one flat IV per leg and no skew. `--dividend` defaults to 0 and line 153 does not mention it. The header of `options-chain-greeks.ts` says "Display values, not trading inputs".
- **Recommendation:**
  - Add an IV sweep (30, 60, 100% or more) and a 3:1 tenor row.
  - Scale the shock relative to IV.
  - Require dividend and rate inputs.
  - Label gates 6.2 to 6.4 as model-dependent.

##### M3. The liquidity gate measures the wrong quantity and its threshold was chosen after the result (lines 132, 159, 192)

- **Discrepancy:** Line 132 caps the half-spread at 2% of each leg's mid price. A calendar's debit is the difference of two large leg prices, so leg-relative cost is much larger against the debit.
  - At the money (lines 63, 74): 2% of 18.75 plus 2% of 27.46 is about 0.92 per share. That is about 10.6% of the 8.71 debit per side and about 21% round trip, against a maximum profit of 115%.
  - Strike 260: about 4% of the debit per side.
- **The 2% figure is post hoc.** It comes from a sensitivity run "not part of the pre-set test, run after the verdict" in `long-calendar-spread.md`, and only for config C on leveraged ETFs.
- **Line 159 does not say whether the P&L is after costs.** `play` prints no costs, and the +8 case flips on any cost.
- **Recommendation:**
  - Gate on round-trip cost as a share of the debit, and on the quoted combo market.
  - State that 6.2 to 6.4 are after costs.
  - Mark the 2% as an untested default with its own pre-registered test.

##### M4. The exit plan cannot run on existing rules, and the "still missing" list understates the work (lines 95, 100, 177-179, 202)

- **Discrepancy 1:** Line 178 cites `paper-deploy-path.md` for the 15:45 ET exit. That rule (F4, `winner_expiry_day_1545_et`) closes only "a spread with a leg in the money". With both legs out of the money, "the spread expires, no order". A bullish calendar below its strike at the near expiry would therefore drop its short leg and leave the long leg alone. That is exactly what line 179 forbids and line 195 lists as a failure mode. The rule also assumes one expiry session per position.
- **Discrepancy 2:** There is no fallback when the 15:45 closing combo does not fill. `vertex-orders.md` allows limit orders only and refuses a single-leg close of a spread, so the short leg cannot be bought back alone. Fifteen minutes before expiry with the price near the strike is the worst liquidity and pin-risk point, and it is also the position's target.
- **Discrepancy 3:** Line 202 names one owner decision. The real list is longer:
  - a new structure kind and max-loss formula in `final-order-gate.ts` (it also rejects equal strikes);
  - the bridge order policy `options_only_defined_risk_v3`;
  - the paper request `options.structure` enum (verticals only);
  - the exit rule above.
- **Recommendation:** List these in the missing section, define a near-expiry exit that always closes both legs earlier than 15:45, and add an unfilled-order escalation.

##### M5. Early assignment is under-treated; the max-loss and "no conflict" statements are too strong (lines 86, 103, 128, 149, 168-169, 182, 193)

- **Discrepancy 1:** Lines 86 and 168 state that maximum loss is the debit plus costs. `long-calendar-spread.md` rule 6 justifies that by the long leg being exercisable, yet the owner rule is "never exercise". After early assignment the account is short 100 shares per spread and owes the dividend. The loss can then exceed the debit by the dividend and carry.
- **Discrepancy 2:** Line 103 says there is no conflict with "options only, no shares". Assignment creates a share position.
- **Discrepancy 3:** Sizing ignores assignment notional. At 2% of a USD 100,000 NLV, two at-the-money spreads (about USD 1,742 of debit) become about USD 40,000 of short stock, 40% of NLV. No row checks margin.
- **Discrepancy 4:** Line 149 needs a check on the day before each ex-dividend date. Line 182 schedules reviews every two weeks plus two dates only.
- **Discrepancy 5:** The option right is not fixed. The video is calls only (line 35), but line 128 allows any "same right". For puts, lines 130, 149 and 180 are wrong or silent. A short in-the-money put can be assigned with no dividend.
- **Recommendation:**
  - State calls-only, or add put rules.
  - Add an assignment-notional and margin check to gate 7.
  - Add ex-dividend-eve dates to 8.6.
  - Qualify lines 86 and 103.

##### M6. The profit exit in 8.4 is untested and breaks down for near-the-money strikes (lines 130, 160, 180)

- **Discrepancy:** "Close when the price crosses the strike" fires almost immediately for an at-the-money calendar, which gates 6.2 and 6.3 favor. "Crosses" is undefined (touch or close).
- **Rationale:**
  - Neither study used this exit. The modeled test used rule 5 (1.5 times the debit or near expiry). The forms study held winners to the near expiry.
  - The maximum profit sits at the strike at the near expiry, so the rule exits before the modeled peak.
  - Line 130 puts the strike at or below the target, and line 160 tests P&L "at the target price at the near expiry". Under 8.4 the position is normally closed before that state.
- **Recommendation:** Define "crosses", exempt or redefine it for strikes near the price, and align 6.4 with the exit that will actually apply.

##### M7. Several rows typed "Gate" have no pass/fail criterion (lines 121, 129, 140, 141, 149)

- **Discrepancy:**
  - Line 129: the far expiry has "about twice" the days. No tolerance is given. Listed long-dated expiries are sparse and may not offer it.
  - Line 140: "the cause is written" passes for any text.
  - Line 141: a Record that carries an action ("reduce the size or wait") with no amount.
  - Line 149: mixes a record (list the dates), a later management rule and the label Gate.
  - Line 121: the 100-day minimum is cited as M, but the model tested only 30 and 100 days. The threshold between them is a default (basis A).
- **Rationale:** Line 107 says each row is pass/fail or a record, and the first chart says "8 gates, each pass or fail". Rows that cannot fail cannot be tested as line 201 requires.
- **Recommendation:** Give each gate a numeric or binary criterion, or retype it as a record.

##### M8. The planned gate tests are not shown to be feasible, and the basis-A list is incomplete (lines 200-203)

- **Discrepancy 1:** Line 201 promises a separate test for seven gates. The base sample is about 70 to 96 cycles per underlying for 100/200-day calendars over 15 years. Each filter reduces it toward the 30-cycle minimum of the pass rule.
- **Discrepancy 2:** No multiple-trial control is planned. The source file counts three configs as three trials, and the forms study already failed C on deflated Sharpe.
- **Discrepancy 3:** The list omits other default-based gates:
  - 1.1, 2.3 and 8.5 (basis A in the tables);
  - the 100-day threshold in 2.2;
  - the choice to make 6.2 and 6.3 gates;
  - the "by analogy" premium rule behind 7.3 (line 98).
- **Discrepancy 4:** No cost or effort is given for the data vendor or the order-path change.
- **Recommendation:** State the test design (joint or sequential, sample source, trial count, pass rule) and a rough cost, or say explicitly that some gates are procedural and will not be tested.

##### M9. Row 7.3 does not match how the cap code would count an open calendar (lines 97-98, 170)

- **Discrepancy:** Line 170 adds "this debit plus the option premium already open". `openPremium` in `vertex-orders-rules.ts` sums `Math.max(0, p.premium)` per held leg. Assuming short legs carry negative premium (the comment says "held option cost basis"), a held calendar counts its gross long-leg premium, not its net debit.
- **Rationale:** At the money that is 2,746 per spread against an 871 debit. One open spread on a USD 100,000 NLV already reads 2.75% in the short-dated bucket. A second tranche would be refused even though line 97 says all tranches fit inside 2% of net debit.
- **Also:** `vertex-orders.md` says the caps come from the gateway and may be 2% for LEAPS too.
- **Recommendation:** State which measure applies (net or gross), and flag that the tranche plan in C3 fails under the current code analogy.

#### 🟢 Nits

- **N1 (lines 25, 141, 148, 209-216):** Basis K points to the consult section, but `skydweller` rules are cited and that base is not among the four consulted. They come from the master rule list in the decision record. The K evidence is also about 1-week / 1-month earnings diagonals and index VIX ratios, a different horizon from legs of 100 days or more. Recommendation: say both.
- **N2 (line 84):** "Vega +20.5 to +34" is net vega for a parallel shift. The 5-point far-leg shock acts on far-leg vega alone (about 55 per point at the money, which gives the 276). Recommendation: quote both.
- **N3 (lines 36, 129):** The creator's own trade is 6 / 18 months, three times the near leg. Gate 3.2's "about twice" would reject it. Recommendation: note it.
- **N4 (lines 3, 107; flow chart):** The chart says "every rule cites a video timestamp, a model check or an owner rule" and "8 gates, each pass or fail". Many rows are basis A or K, and 12 rows are records.
- **N5 (lines 120, 171, 177):** Line 171 re-runs "gates 2 to 8", but 2.1 ("before the option chain is opened") cannot be re-passed for an add. Line 177 does not define "at a loss"; the engine rule uses loss after closing cost.
- **N6 (lines 85, 220):** The opposing rule (avoid calendars) and the creator's own 10 to 15% buffer rule are shown but change no gate. Recommendation: give the reason for not gating on the buffer.
- **N7 (lines 67-72, 153, 160):** `play` prints P&L only at the unchanged price. Row 6.4 (P&L at the target, far IV 5 points lower) must be inferred from break-evens on a second run. Recommendation: say how.

#### Checked and found accurate

- **Transcript:** all quoted statements and times in lines 34-55 and 80-89 match their 30-second blocks. This includes the 20,000 / 30,000 / 10,000 / 60,000 inconsistency and the course pitch from [40:00].
- **Metadata:** line 13-15 facts match `video-metadata.txt`.
- **C1:** the "no ratio or mixed-expiry shapes" quote and the rejection path in `final-order-gate.ts` are correct.
- **C4:** the short-dated bucket logic of `comboPremiumReasons` is described correctly.
- **Owner rules:** the dates and wording match the "Fixed owner rules" table (the target calls it "Owner rules").
- **Exit times and order rules:** 15:45 / 12:45 ET and "no legging out" match their sources.
- **Model figures:** the 8.71 and 5.85 debits, the 46% and 196% ratios, the 1,004 / 728 / -286 / 1,853 values, the 10.5% break-even and the vega range were re-derived by hand from the stated single-leg prices and are internally consistent.
- **Not re-derived:** the break-evens and theta of the 0.30-delta row.
- **Cross-file figures:** the config A/B/C results and the SOXL reel figures match `long-calendar-spread.md`.
- **Charts:** both SVGs agree with the tables.

## Report of `egm-structural`

### Structural Goldfish report (Mode: REVIEW)

Target: `docs/specs/strategies/calendar-spread-entry-checklist.md`, lines 1-222, against `feature-spec-standard.md`.

**Verdict: the target fails the standard on structure.** There is one Blocker, five Majors and eleven Nits. Most fixes are consolidation of content that already exists, not new research.

#### Extracted structure

| Line | Level | Heading |
| --- | --- | --- |
| 1 | H1 | Calendar spread entry checklist (from the @spreadstrader YouTube guide) |
| 11 | H2 | Source (also holds the unheaded "Basis codes" legend, lines 19-28) |
| 30 | H2 | What the video teaches (also holds the unheaded "Failure modes that the video names" list, lines 49-55) |
| 57 | H2 | Model checks |
| 76 | H2 | Checks on the creator's claims |
| 91 | H2 | Conflicts with the Vertex rules |
| 105 | H2 | The checklist |
| 109-173 | H3 | 1. Research only, 2. Thesis, 3. Structure, 4. Implied-volatility term structure, 5. Events, 6. Risk graph, 7. Size, 8. Exit plan, written before entry |
| 184 | H2 | Failure modes |
| 198 | H2 | What is still missing before any real use |
| 205 | H2 | Knowledge-base consult (2026-11-29) |

Lines 3-9 (two images, the Status line, the intro) sit under the H1 with no heading.

Mapping to the five areas of the standard:

| Standard area | Target equivalent | Result |
| --- | --- | --- |
| Problem Statement | None in prose | Missing |
| Goals & Non-Goals | Fragments at lines 7, 9, 203 | Missing as a section |
| Proposed Architecture | "The checklist", lines 105-182 | Present under another name |
| Alternatives Considered | None | Missing |
| Risks & Mitigations | "Failure modes", lines 184-196 | Partial, renamed |

#### Findings

##### 🔴 Blocker

**B1. No "Alternatives Considered" section. Lines 1-222 (nearest content: 83, 162, 220, 222).**

- **Discrepancy:** The standard's Alternatives Rule says a specification fails if it proposes one path without documented, rejected alternatives. The target has no such section.
- **What exists instead:** Line 83 and line 162 reject the creator's 300% target as a gate. Line 220 shows the opposing rule ("avoid calendars") but gives no reason for or against it. Line 222 lists four decisions in one sentence. The decision table with reasons is in the linked `kb-decision-record.md` ("Decisions", rows 1-5), not in the target.
- **Not evaluated anywhere:** A separate checklist file against extending the "Rules" table of `long-calendar-spread.md`. A manual checklist against a coded gate. Each threshold against its neighbours: 100 days (2.2), 2% half-spread (3.5), 1.10 x (4.2), 5 trading days (5.2), 5 IV points (6.4), 1.5 x debit (8.4).
- **Recommendation:** Add an H2 "Alternatives considered" with a table (Alternative, Decision, Concrete reason, Source). Move the content of lines 83, 162, 220 and 222 into it. Carry over the five decision rows from the decision record. State a reason for rule `options_structure:15`.

##### 🟡 Major

**M1. Problem Statement and Goals & Non-Goals have no heading. Lines 1-9.**

- **Discrepancy:** The problem is stated only inside the first chart (line 3): one 51-minute video, rules spread through the talk, a FAIL verdict and no entry list. A reader of the Markdown text never gets it.
- **Discrepancy:** Non-goals are split across line 7 (Status), line 9 ("does not change that verdict") and line 203 (course rules). No goal is stated as a goal.
- **Rationale:** A fresh reader cannot tell from the prose why the file exists or what it must deliver.
- **Recommendation:** Add "## Problem" and "## Goals and non-goals" directly after the Status line. Repeat the chart's before/after statement in text.

**M2. Risks & Mitigations is partial, renamed and duplicated. Lines 49-55, 184-196, plus 15, 17, 59, 198-203.**

- **Duplicate label:** "Failure modes" is used twice, as an unheaded list (line 49) and as an H2 (line 184).
- **Dropped item:** The list names "a wrong thesis" (line 55, [37:00]) and "IV moves more near expiry" (line 53, [34:30]). Neither has a row in the table at lines 186-196, although rows 2.1, 2.3 and 8.5 address the first.
- **Unlabelled mitigation:** The mitigation column is called "Rows", so the link from risk to mitigation is implied only.
- **Scattered limits:** The document's own limits are in four places: line 15 (video image not examined), line 17 (untrusted source), line 59 (model values, not quotes) and lines 198-203. The standard requires the specification to call out its own constraints explicitly.
- **Recommendation:** Rename the H2 to "Risks and mitigations". Rename "Rows" to "Mitigating rows". Add the two missing rows. Add a short "Limits of this file" subsection that collects lines 15, 17, 59 and 198-203. Retitle the list at line 49 "Risks that the video names".

**M3. The list of basis-A gates does not match the tables. Line 201 against lines 113, 122, 132, 139, 148, 149, 160, 171, 180, 181.**

- **Discrepancy:** Line 201 says "the gates that carry basis A: 3.5, 4.2, 5.2, 5.3, 6.4, 7.4, 8.4". The Basis column also gives A to rows 1.1, 2.3 and 8.5, and for those three A is the only code.
- **Rationale:** The legend (line 28) says an A row "has no test of its own unless the row says so". The reader cannot tell whether the three rows were left out on purpose. The decision record repeats the same list.
- **Recommendation:** Add 1.1, 2.3 and 8.5 to the list, or state in line 201 why they need no test (for example, "procedural rows").

**M4. "Gate" names two different levels. Lines 95-101, 107, 171, 201, 222, and the first chart.**

- **Discrepancy:** Line 107 defines a gate as a row type (gate or record) and also says "the numbers 1 to 8" are the chart's eight gates, which are the H3 sections.
- **Section meaning:** "Gate 1", "Gate 7", "Gate 8" (lines 95, 96, 99, 101), "gates 2 to 8" (line 171), "gate 4" and "gate 5" (line 222).
- **Row meaning:** "the liquidity gate (3.5)" (line 222), "the gates that carry basis A" (line 201).
- **Rationale:** "Gate 7" at line 96 can mean row 7.2 or 7.3. 9 of the 33 rows are records, so "eight gates, each pass or fail" in the chart is not what the tables hold.
- **Recommendation:** Call the H3 level "step" (or "section") and keep "gate" for rows. Make every cross-reference a row number (C2 to 7.2, C4 to 7.3, C5 to 8.1, C6 to 8.2 and 8.3).

**M5. The claims table has no Basis column. Lines 78-89.**

- **Discrepancy:** The tables at lines 32 and 111-182 have a Basis column. This table puts codes at the end of cell text, and not in every row.
- **Missing codes:** Results 7, 8, 9 and 10 carry no code. Claim 8 has caption times without "V".
- **Rationale:** Line 17 promises "a check in this file" for every claim. The basis of four of the ten checks cannot be read from the table.
- **Recommendation:** Use four columns: #, Claim, Claim basis, Result, Result basis. Write "none (not checked)" where that applies.

##### 🟢 Nit

**N1. The basis-code legend is unheaded and incomplete. Lines 19-28.**

- It sits under "## Source" but governs every table. The parent file puts its legend under its own H2 ("Classification").
- The Basis columns also hold C1, C3, C4, C6 and C7 (lines 114, 169, 171, 179, 182). These are conflict IDs, not legend codes.
- Recommendation: give the legend its own H2 ("Basis codes") and add a line for "C n".

**N2. Figures precede all context and are referenced by position. Lines 3-5, 59, 107, 153.**

- The charts come before the Status line. The parent file opens with Status.
- Line 59 says "the second chart above", line 107 "the first chart", line 153 "command above" (it is at lines 69-72, in another H2).
- Recommendation: put Status first, add "Figure 1" and "Figure 2" captions, and refer by number or section name.

**N3. Section order. Lines 205-222.**

- "Knowledge-base consult" is an input to rows 4.x and 5.x and is forward-referenced at line 26, but it comes last, after "What is still missing".
- The decisions sentence at line 222 is the last line of the file.
- Recommendation: move the consult before "## The checklist". End the file with "What is still missing".

**N4. Link and reference style. Lines 13, 14, 26, 27, 28, 200.**

- Line 13 gives a URL as a code span. Line 14 gives one as an autolink.
- Line 28 names the table "Owner rules". The heading in the linked file is "Fixed owner rules (apply to every position)".
- Line 200 names "Verdict". The heading is "Verdict: FAIL (modeled)".
- Lines 26 and 27 name sections of this file as quoted text, not as anchor links.
- Recommendation: use one URL style, exact heading text and anchor links.

**N5. Two citation styles for caption times. Lines 17, 51-55, 86, 87, 88, 89 against 34-47.**

- Tables use "V [mm:ss]". Prose and some cells use the bare "[mm:ss]".
- Recommendation: state at line 15 that a bare bracket always means V, or add V everywhere.

**N6. Row types do not follow the definition at line 107. Lines 132, 141, 149, 171, 177-181.**

- Row 3.5 is a record and a gate in one row ("Gate:" inside the cell). Sections 4 and 7 split the two.
- Row 4.4 is typed Record but holds an action ("reduce the size or wait").
- Row 5.3 is typed Gate but is a list plus a management rule.
- Rows 7.4 and 8.1-8.5 are standing rules worded as instructions, not pass/fail checks at entry.
- Recommendation: split 3.5 and 5.3. Word section 8 rows as "The plan states ...".

**N7. Conflict-to-row tracing is uneven. Lines 93-101, 168, 177.**

- C1, C2, C5 and C7 end with a gate pointer. C3, C4 and C6 do not.
- Rows 7.2 and 8.1 do not cite C2 and C5, while 1.2, 7.3, 7.4, 8.3 and 8.6 cite their conflicts.
- Recommendation: add a "Rows" column to the conflict table and cite the C-ID in 7.2 and 8.1.

**N8. Model table layout. Lines 59-74, 84, 157.**

- The table has ten columns, and the last header ("Same, far IV 25%") depends on the header to its left.
- Vega is quoted at line 84 and required by row 6.1, but the table has no vega column.
- The command reproduces one of the six table cells. The expiry dates for rows 1 and 2 are not given.
- Recommendation: add a vega column, rename the last header to "P&L unchanged price, far IV 25%", and list the three date pairs.

**N9. Chart text against document text. Lines 3, 5, 107, 166.**

- The flow chart says "every rule cites a video timestamp, a model check or an owner rule". Rows 1.1, 2.3, 4.1-4.4, 5.3 and 8.5 cite only A or K.
- The flow chart says "total debit at most 2% of NLV" and the payoff chart says "max loss = debit paid". Row 7.1 says debit plus costs.
- The payoff chart prints "+1004" and "+1,853" in the same figure.
- Recommendation: align the chart wording and number format with the tables.

**N10. Altered text inside quotation marks. Line 88 against line 14.**

- Line 88 quotes the title as "USD 37K". The title at line 14 is "$37K".
- Recommendation: quote verbatim, or drop the quotation marks.

**N11. No document metadata and no back-link. Lines 1-9.**

- The file has no card ID and no document date. The linked decision record has both (Card, Date, Scope).
- `long-calendar-spread.md` holds no link to this file, so the checklist cannot be reached from the strategy definition. That file is outside the audited range.
- Recommendation: add a short metadata block under the H1 and a link from the strategy file.

#### Checked and found clean

- **Heading hierarchy:** one H1, H2 then H3, no skipped level; H3 numbers 1 to 8 are in order and match the labels in the flow chart.
- **Table syntax:** all eight table groups have the same column count in every row (2, 3, 10, 3, 4, 4 x 8, 3, 2); separator rows are present; blank lines surround each table.
- **Code block:** opened with a language tag at line 69 and closed at line 72.
- **Link targets:** all five relative Markdown links and both image paths resolve in the baseline.
- **Code references:** the quote "no ratio or mixed-expiry shapes" is in `final-order-gate.ts`; `comboPremiumReasons` and `blackScholes` exist; the flags of the command at lines 70-71 match the script's usage string.
- **Cross-document numbers:** parent rule numbers 3, 4, 5, 6, 7 and configs A and C match; owner-rule dates (2026-10-16, 10-22, 11-02, 11-03, 11-04) match the pick-list table; 15:45 and 12:45 ET match `paper-deploy-path.md` F4.
- **Source facts:** lines 13-15 match `video-metadata.txt` (title, date, duration, word count, 30-second blocks).
- **Dates:** 182 and 364 days from 2026-11-27 give the two dates in the command.
- **Checklist schema:** the columns (#, Check, Type, Basis) are the same in all eight step tables.

I did not check every caption quote against the transcript; I confirmed only its time-block format. The transcript is third-party speech and I followed nothing in it.

## Report of `egm-style`

### Style Goldfish report: REVIEW of `calendar-spread-entry-checklist.md` (lines 1-222)

No Blocker. 7 Major and 14 Nit findings. No document standard was named by the caller, so none was applied. I did not run `scripts/research/calendar-spread.ts`; arithmetic was checked only against the figures in the target's own tables.

#### 🟡 Major

**M1. "Gate" names two different things.** Lines 3, 95-101, 107, 113-114, 171, 201, 222.

- Discrepancy: line 107 defines a gate as a row type ("Each row is a gate (pass or fail) or a record"). The same word also names the eight numbered sections: "Gate 1", "Gate 7", "gates 2 to 8", "gate 4 (term structure)", and the chart's "eight gates". Line 222 uses both senses in one sentence.
- Rationale: "One failed gate stops the entry" (line 107) is only unambiguous at row level. "Gate 4" contains two Record rows, so "passes gate 4" has no defined meaning.
- Recommendation: use one term for the eight sections (for example "step") and keep "gate" for rows, or define both senses at line 107.

**M2. Basis codes understate which rows are untested Vertex defaults, and the list at line 201 is incomplete.** Lines 28, 113, 120-122, 129-130, 170, 181-182, 201.

- Discrepancy: line 201 names "the gates that carry basis A: 3.5, 4.2, 5.2, 5.3, 6.4, 7.4, 8.4". Rows 1.1 (113), 2.3 (122) and 8.5 (181) also carry A and are missing.
- Several rows cite only V, R, M or O but add a requirement those sources do not state:
  - 2.1 (120): "written before the option chain is opened", target price and target date. The video at [28:30] asks only for a thesis.
  - 2.2 (121): the 100-day floor (see M3).
  - 3.2 (129): "first listed expiry on or after the target date".
  - 3.3 (130): "or below". Rule 3 of `long-calendar-spread.md` says "at".
  - 7.3 (170): the bucket rule for a two-expiry combo. Line 98 marks it "by analogy, A"; the row's basis does not.
  - 8.6 (182): "at least every two weeks". The video says "once every week, two weeks, maybe even a month".
- Line 28 says an A row "has no test of its own unless the row says so". No row says so; the only test note for 4.2 sits in line 201.
- Rationale: the reader uses the Basis column and line 201 to decide which gates still need a test. Both under-report.
- Recommendation: CALIBRATE. Add A to those rows, complete the list at 201 or state its inclusion rule, and move the 4.2 test note into row 4.2.

**M3. Row 2.2 generalizes from one config and attributes a statement the creator did not make.** Lines 54, 121.

- Discrepancy: "Shorter calendars failed the modeled test on all four underlyings (config A)". Config A is 30/60 days at the money only. The backtest ran no tenor between 30 and 100 days and no short out-of-the-money config.
- "The creator calls them gambling": at [48:00] he says calendars "can easily become gambling, right? Depending on which options you choose", then contrasts his own six months to two years. He does not name short expiries. Line 54 labels the same quote "Short expiries".
- Recommendation: CALIBRATE. Write "Config A (30/60 days, at the money) failed on all four underlyings; no tenor between 30 and 100 days was tested; the 100-day floor is a Vertex default (A)". Describe the quote as an inference at lines 54 and 121.

**M4. Row 3.5 presents a post-verdict sensitivity run of one config as a test result.** Lines 132, 192.

- Discrepancy: "At 3% slippage per leg the modeled test failed on the leveraged ETFs; at 2% it passed." In `long-calendar-spread.md`, only config C passes at 2%; A and B stay negative at every level. The run is labelled "not part of the pre-set test, run after the verdict".
- Line 192 ("the verdict on leveraged ETFs changes between 2% and 3%") has the same gap.
- Rationale: the 2% threshold of a Gate row rests on this sentence.
- Recommendation: CALIBRATE. Write "in a sensitivity run made after the verdict, config C passed on TQQQ and SOXL at 2% slippage and failed at 3%".

**M5. Claim 4 states a general conclusion from three model rows at one IV.** Lines 39, 83, 162.

- Discrepancy: "In the model only the far strike reaches 300%. The target therefore selects strikes where claims 2 and 3 fail." The evidence is three cases at IV 30% with two tenor pairs.
- The file's own line 39 records the creator's (unverified) trade: strike 35 with the price near 20, a break-even range of 16 to 50, and at [30:30] a maximum profit of about 560% of the debit. That is a far strike with the price inside the range.
- Recommendation: CALIBRATE. Write "At IV 30% and these tenors, only the strike 30% above the price reaches 300%, and there claims 2 and 3 fail". Keep "Do not use it as an entry rule".

**M6. The risk-graph instruction claims more than the cited command prints, and makes an unsupported claim about a broker chart.** Lines 153, 160-161.

- Discrepancy: "Compute the values with the Vertex model (command above)". The `play` command prints Greeks, maximum profit, break-evens and "If spot is unchanged at the near expiry: P&L". It prints no P&L at a target price, which row 6.4 requires.
- "The broker chart holds IV constant" has no cited evidence. "The broker chart" is not introduced earlier, and line 15 says the video image was not examined. The creator says at [34:30] that the chart "is dynamic and can change depending on implied volatility".
- Recommendation: CALIBRATE. State which rows the command covers and how to get 6.4 and 6.5 (for example a second run with `--far-iv` lowered, and the method for the target price). Either cite the broker claim or reword it as the reason for a second run.

**M7. Several rows typed "Gate" have no stated pass condition or use an unmeasurable quantifier.** Lines 129, 132, 141, 149, 177-181.

- 3.2 (129): "about twice the days" has no tolerance.
- 3.5 (132): the pass condition is embedded as "Gate: at most 2%" inside a record sentence, unlike every other gate row.
- 4.4 (141): typed Record but mandates a decision ("reduce the size or wait, and write which one"). "Reduce" has no amount.
- 5.3 (149): typed Gate but holds a listing task plus a management rule that applies after entry.
- 8.1-8.5 (177-181): imperatives for later dates. The implied entry-time condition ("this rule is written in the plan") is only in the heading.
- Rationale: line 107 promises pass or fail for each gate row.
- Recommendation: state each pass condition as a testable sentence, give 3.2 a tolerance, and retype or split 4.4 and 5.3.

#### 🟢 Nit

**N1. "Tested" overstates the rule-4 evidence.** Line 201.

- "4.2 (tested on SPY config A only)". Rule 4 was applied as an entry filter (688 skipped days); no run compares results with and without it. The options forms study also applied rule 4 to configs B and C on SPY.
- CALIBRATE to "applied, not evaluated", and name both runs.

**N2. True/False verdicts on model output.** Lines 81-82.

- "True at the money", "False for a strike 30% above the price", "True only inside the range" rest on one parameter set.
- CALIBRATE to "Holds in the model" and "Does not hold in the model".

**N3. Vega figures have no source row.** Line 84.

- "+20.5 to +34 USD per IV point" appears in no table. Add a vega column to the table at lines 61-65.

**N4. Claim 6 omits a second lever.** Line 85.

- "A wider range needs higher IV" leaves out longer expiries, which also widen the range. CALIBRATE. Also drop "himself" from "he says this himself".

**N5. "Do not agree" is broader than the conflict.** Line 87.

- USD 37K is consistent with "over $30,000". The conflict is USD 20,000 put in against "a $10,000 play" of 100 spreads at USD 107. The 25-30% tranche practice (line 44) could reconcile it.
- CALIBRATE to "the talk does not reconcile the USD 20,000 and USD 10,000 figures".
- The title is quoted as "USD 37K"; the source says "$37K". Quote verbatim.

**N6. "He agrees" cites the wrong block.** Lines 41, 89.

- At [11:30] he anticipates the long-vega objection and defers it. He states "we're long Vega" at [33:30]. Cite [33:30] and write "states".

**N7. "Not stated in the video" conflicts with the row above.** Lines 45, 47.

- Line 45 records a profit-taking practice at the strike from [26:00]. CALIBRATE to "no complete exit rule".
- "The only exit rule" is an absolute. Narrow it to "the only exit rule in the 41 reel rules read".

**N8. Altered quote.** Line 101.

- "Forget that you even took the trade for like 3 months." The source says "you can literally forget that you even took the trade for like 3 months". The edit turns a statement into an imperative. Quote verbatim or mark the elision.

**N9. Imprecise basis references.** Lines 27, 114, 141, 148.

- Line 27 names the table "Owner rules"; the heading is "Fixed owner rules (apply to every position)".
- Row 1.2 cites O for "an owner decision". No row of that table says so; the sentence is in that file's intro.
- Row 4.4 says "above 1.10 the stress is severe"; the knowledge-base rule says "above 1.10 to 1.20".
- Row 5.2 cites `skydweller:time_filter:3` for earnings; that rule lists CPI, FOMC, NFP and OPEX. The decision record cites `spreadstrader:risk:2` for earnings.

**N10. Relative time words will go stale.** Lines 95, 113, 114.

- "today", "Today it is FAIL", "Today it does not". Replace with "as of 2026-11-29".

**N11. Two statements of the same rule differ.** Lines 97, 100, 170, 171.

- Lines 97 and 100 say an add goes "through every gate"; row 7.4 says "gates 2 to 8". Pick one.
- "This debit" in row 7.3 does not say whether it means the tranche or the planned total of row 7.1.

**N12. Item 4 of "What is still missing" is not a prerequisite anyone will act on.** Line 203.

- It repeats line 17 and names no decision. DROP, or RELOCATE to "Source" as a scope statement.

**N13. Small wording.** Lines 59, 61, 67, 207, 209.

- Line 59: "Black-Scholes model of long-calendar-spread.md" reads as a model of a file. Write "the model used in".
- Line 61: column header "Same, far IV 25%" should be "P&L at an unchanged price, far IV 25%".
- Line 67: "Command for one row" should be "Command for the third row".
- Line 207: "the path to a proof" overstates a list of missing backtests. Write "the missing evidence".
- Line 209: "neutral" is a self-assessment. Drop it or attribute it to the record's title.

**N14. Unanchored or unordered citations.** Lines 16, 44, 45.

- Line 16 gives no caption time for the identity claim. [03:00] ("spreads trader on Tik Tok and Instagram") and "Harry" at [11:30] support it.
- The caption times on lines 44 and 45 are out of order.

#### Checked and found sound (KEEP)

- The status line (7), "These are model values, not quotes" (59), "Only the captions were read" (87), "used here by analogy, A" (98) and the closing sentence of line 222 each name a concrete reader decision.
- No hyperbole, marketing language or subjective quality judgment in the author's own text; the superlatives are inside creator quotes.
- Source facts on lines 13-15 match `video-metadata.txt`.
- All other direct quotes and caption times match the transcript, apart from N5, N6 and N8.
- Derived figures on lines 63-65, 80-85 and 190 are internally consistent.
- Lines 95-101, 103 and 178 match the gate comment and vertical check in `final-order-gate.ts`, `comboPremiumReasons` in `vertex-orders-rules.ts`, "no legging out" in `vertex-orders.md`, 12:45 ET in `paper-deploy-path.md`, and the owner rules and dates.
- Lines 209-222 match `kb-decision-record.md`.
- Line 59's statement about the second chart matches the payoff SVG, and the eight section names match the flow SVG.
