# Goldfish Annotated Review Report

![Ten reviewer runs, 149 findings, 49 merged action items, 47 fixed, 2 declined, none sent to the owner](review-overview.svg)

**Target:** `docs/specs/strategies/calendar-spread-entry-checklist.md` (`full file`)

Resolution gate: "Auto accept" (standing owner rule for this gate, owner decision 2026-11-13, owner Discord message (private)). Every PROPOSE FIX was applied to the target. Result: 47 PROPOSE FIX (3 of them in part), 0 CONTEST, 0 ESCALATE, 2 DECLINE. The findings are the merged action items of [consolidated_review_report.md](consolidated_review_report.md); the full reviewer text is in the stage reports.

## Prioritized Findings & AI Suggestions

### [CB1] No evaluation of alternatives - Severity: Blocker

* **Reviewers:** Structural B1; Design B1
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Added the section "Alternatives considered" with seven alternatives, each with a decision and a reason.

### [CB2] Step 1 unlocked more than the verdict covers; numeric gates pointed away from the evidence; no real-chain pass rule - Severity: Blocker

* **Reviewers:** Design B2; Zoom out S5 M2, M3; Catalyst 1; Readiness N3; Codebase M4
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Row 1.1 now asks for a PASS of the candidate's own configuration and says that the pass rule is not defined. Row 3.4 labels the candidate against config C. Rows 6.2 to 6.4 are records, with the tension stated. Added "Differences from the tested rules".

### [CB3] Gate rows without a measurable pass condition - Severity: Blocker

* **Reviewers:** Style S9 B1, M5; Style S7 M7; Design M7; Readiness M6; Codebase M7; Zoom out S5 N2; Structural N6; Comprehension 7; Readiness N4
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Rows 3.2, 4.3, 4.4, 7.1, 7.5, 8.1 and 8.4 were rewritten with one rule each or retyped as records. The checklist intro defines gate, record and plan row.

### [CB4] The cited command cannot compute the old row 6.4; inputs were not mapped - Severity: Blocker

* **Reviewers:** Readiness B1; Codebase M1; Style S7 M6; Style S9 M7; Zoom out S5 N1; Comprehension 4; Design N7
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Added the Inputs table (flag, source, unit) and the second run with the far-leg IV at 0.8 x. The old row 6.4 is replaced by records that the command prints. The unsupported sentence about the broker chart is removed.

### [CB5] Structure not determined: option right, strike, far expiry, retry - Severity: Blocker

* **Reviewers:** Readiness B2; Codebase M3; Style S9 N2; Design M5 (5), N3
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Row 3.1: calls only. Row 3.2: one rule for the far expiry. Row 3.3: the listed strike nearest to the target and above the price. The thesis is not rewritten after a failed gate.

### [CM1] "Gate" named both a section and a row - Severity: Major

* **Reviewers:** Comprehension 5; Style S7 M1; Style S9 M3; Structural M4; Codebase N10
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** The eight sections are "steps"; "gate" names a row type only. Figure 1 says steps. Cross-references are row numbers.

### [CM2] Control flow after step 1 undefined; no place for the records - Severity: Major

* **Reviewers:** Style S9 M4; Readiness M1, M2; Catalyst 3; Comprehension 11; Design M1; Codebase M7
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Entry mode and research mode are defined. A research run is one table in the report of the job that asked for it; it is not a play record.

### [CM3] No problem statement, goals, consumer or metadata - Severity: Major

* **Reviewers:** Structural M1, N11; Design M1; Zoom out S5 M1
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Added "Purpose and scope" (problem, goals, non-goals, terms) and the card, date and links under the title.

### [CM4] An operating procedure for a trade that cannot happen - Severity: Major

* **Reviewers:** Zoom out S5 M1; Zoom out S8 M3
* ***AI Suggestion:*** PROPOSE FIX (in part)
* ***Applied edit:*** The tranche plan is removed, the review cadence is a record, and research mode evaluates steps 2 to 6 only. Steps 7 and 8 stay as text for entry mode, because they map the owner rules to a two-expiry position (conflicts C2 to C6).

### [CM5] Data sources and snapshot times not named - Severity: Major

* **Reviewers:** Readiness M3; Codebase M6; Design M1
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Inputs table; a missing input fails the gates that need it.

### [CM6] Costs undefined; P&L before or after costs not stated - Severity: Major

* **Reviewers:** Readiness M4; Codebase M6; Style S9 B1; Design M3
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Model values are before costs. Row 7.1 uses the debit, as the order gate does. Row 6.7 records the round-trip cost.

### [CM7] Row 7.3 did not match the cap code; open premium is counted gross - Severity: Major

* **Reviewers:** Readiness M5; Codebase M2; Style S9 M8; Catalyst 2; Design M9; Zoom out S5 M5
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Row 7.3 states both tests of `comboPremiumReasons`, the definition of open premium, and that the caps come from the account snapshot. C3 states the gross counting and its effect on a second entry.

### [CM8] Tranche rule could not be evaluated - Severity: Major

* **Reviewers:** Readiness M9; Catalyst 2; Style S7 N11; Codebase N9; Design N5
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Row 7.5: one entry per run; an add is a new run from step 1.

### [CM9] Row 4.4 was a record with an action; row 4.3 passed on any text - Severity: Major

* **Reviewers:** Style S9 B1, N1; Style S7 M7; Readiness M6; Design M7; Codebase M7; Zoom out S8 M2; Codebase N6
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Row 4.4 is a plain record with the 1.10 to 1.20 level. Row 4.3 is a record; the file says that an inverted term structure passes row 4.2 and has no tested gate.

### [CM10] Event logic did not connect; the date gate was untested - Severity: Major

* **Reviewers:** Comprehension 3; Catalyst 6; Style S9 N1; Codebase N1
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** The event row is a record. It states both effects of an IV fall and that no test separates them.

### [CM11] Early assignment under-treated; dividend row mistyped - Severity: Major

* **Reviewers:** Readiness M7; Style S9 M6; Design M5; Catalyst 7
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Row 5.2 records the dates, row 8.5 is the exit rule, row 7.4 records the assignment notional. Claim 7 and the risk table state that an assignment can exceed the debit and that Vertex has no procedure for it.

### [CM12] Exit triggers lacked time and price basis; differences from the owner exit rule; unfilled closing order - Severity: Major

* **Reviewers:** Readiness M8; Codebase M5; Style S9 B1; Design M4, M6; Zoom out S5 M6; Zoom out S8 N4
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Step 8 uses the definitions of the owner exit rule (expiry session, exit time, loss after the closing cost). Row 8.2 states its one difference (always close). Row 8.4 has one default (no early profit exit). The risk table names the unfilled closing combo as part of the owner decision.

### [CM13] Model checks covered one regime; absolute IV shock; general verdicts - Severity: Major

* **Reviewers:** Design M2, N2; Catalyst 4; Style S7 M5, N2; Codebase N7; Style S7 N4
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Added model row 4 (IV 70%, far leg 3 x the near leg). The IV shock is one fifth of the level. The claim results say "holds in this model at the stated IV".

### [CM14] Liquidity gate measured the wrong quantity with a threshold chosen after the result - Severity: Major

* **Reviewers:** Design M3; Catalyst 5; Zoom out S5 M5; Style S9 M2; Style S7 M4; Codebase M8; Zoom out S8 M1
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Row 3.5 reuses the two quote limits of the pick-list design. The round-trip cost is record 6.7, because the 8% limit is written for a fixed maximum gain.

### [CM15] Basis labels understated Vertex defaults; the list of untested rows was incomplete - Severity: Major

* **Reviewers:** Style S7 M2; Style S9 M9; Structural M3; Codebase N1, M8; Zoom out S5 N5; Comprehension 6; Design M8; Zoom out S8 N6
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Added A to each row that holds a Vertex default. New code B for backtest results. The list is replaced by one set test in "What is still missing".

### [CM16] Row 2.2 generalized from one config and misattributed a statement - Severity: Major

* **Reviewers:** Style S9 M1; Style S7 M3; Design M7; Codebase N2; Readiness N2
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Row 2.2 states what was tested and that the 100 days are a Vertex default. The quote at [48:00] is given as spoken.

### [CM17] "What is still missing" was flat and inflated; the unlock is larger than one file - Severity: Major

* **Reviewers:** Zoom out S5 M4, M6; Design M8, M4; Style S7 N12, N1; Codebase N8; Zoom out S8 N3
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** One dependency chain of four items; one set test; the course rules are out of scope; the owner decision names the order path and the exit rule.

### [CM18] Knowledge-base sources not traceable; backtest not summarized - Severity: Major

* **Reviewers:** Comprehension 1, 2; Design N1
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Basis code K is defined. Added "The backtest in short". The consult section says which records come from a base that was not asked and that the evidence is about short horizons.

### [CM19] Risk section partial and duplicated; limits scattered - Severity: Major

* **Reviewers:** Structural M2; Zoom out S5 N3
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** "Risks and mitigations" with the two missing rows and one paragraph "Limits of this file".

### [CM20] Claims table had no basis column - Severity: Major

* **Reviewers:** Structural M5
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Columns "Claim basis" and "Result basis".

### [CM21] Manual restatement of rules that code enforces - Severity: Major

* **Reviewers:** Zoom out S5 M5
* ***AI Suggestion:*** PROPOSE FIX (in part)
* ***Applied edit:*** Step 7 points to the owner-rule table and the enforcing files and states only the reading for a calendar. The values stay, because the conflict table and the requested alignment need them.

### [CM22] The checklist forked the strategy rules - Severity: Major

* **Reviewers:** Zoom out S5 M2; Zoom out S8 N2
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** "Differences from the tested rules"; row 3.3 follows rule 3; row 8.4 no longer adds an exit; row 1.1 leaves the definition of "same configuration" to the pass rule of the real-chain test.

### [CM23] Gate 3.5 could not be evaluated in order (it needed a step 6 value) - Severity: Major

* **Reviewers:** Zoom out S8 M1
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** See CM14: the cost test moved to step 6 as a record.

### [CM24] Research mode ran the account and post-entry rows on every candidate - Severity: Major

* **Reviewers:** Zoom out S8 M3
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Research mode evaluates steps 2 to 6. No account value goes into a research report. Row 8.5 says that the ex-dividend list is updated at each review.

### [CN1] Quotes and caption times - Severity: Nit

* **Reviewers:** Style S7 N5, N6, N7, N8, N14; Codebase N3, N4, N5; Structural N10; Zoom out S8 N7
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Title quoted as written; the [18:30] quote verbatim with its time; long vega cited at [33:30]; "$107 each" at [30:00]; identity statement with caption times.

### [CN2] Heading names, relative time words, reference style - Severity: Nit

* **Reviewers:** Style S7 N9, N10; Structural N4, N5; Codebase N11; Style S9 N3; Structural N7
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Exact heading names; "as of 2026-11-29"; one URL style; a bracketed time always means the video.

### [CN3] Figures before context; chart text against document text - Severity: Nit

* **Reviewers:** Structural N2, N9; Design N4; Codebase N12; Comprehension 12
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Status first; Figure 1 and Figure 2 with captions; chart wording and number format aligned.

### [CN4] Basis legend had no heading and no code for conflicts - Severity: Nit

* **Reviewers:** Structural N1
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Section "Basis codes" with a line for C1 to C6.

### [CN5] Section order - Severity: Nit

* **Reviewers:** Structural N3
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** The consult comes before the checklist; the file ends with "What is still missing".

### [CN6] Model table layout - Severity: Nit

* **Reviewers:** Structural N8; Style S7 N3, N13; Comprehension 8
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Vega column, full column headers, the date pairs of every row.

### [CN7] Undefined terms - Severity: Nit

* **Reviewers:** Comprehension 10
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Terms paragraph in "Purpose and scope".

### [CN8] No comparison with a structure that is already allowed - Severity: Nit

* **Reviewers:** Zoom out S5 N6
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Record row 2.4.

### [CN9] No reason for the 1.10 and 100-day thresholds - Severity: Nit

* **Reviewers:** Comprehension 9
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** One clause in rows 4.2 and 2.2.

### [CN10] No worked example per model case - Severity: Nit

* **Reviewers:** Readiness N1
* ***AI Suggestion:*** DECLINE
* ***Justification:*** The model table already gives the values of rows 6.2 to 6.5 for four cases. Steps 3 to 5 need real quotes, which the model cases do not have.

### [CN11] Provenance detail in "Source" (channel inventory, word count); the backtest summary and the consult table repeat linked files - Severity: Nit

* **Reviewers:** Zoom out S5 N4; Zoom out S8 N7
* ***AI Suggestion:*** DECLINE
* ***Justification:*** The reader must see that the channel holds one video and that the captions were read in full: that is the coverage statement of this file. The two summaries answer the comprehension findings (CM18).

### [CN12] No link from the strategy definition to this file - Severity: Nit

* **Reviewers:** Structural N11
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** One line under the status of `long-calendar-spread.md`.

### [CN13] Redundant sentences and unit wording in steps 6 and 8 - Severity: Nit

* **Reviewers:** Style S9 N4, N5, N6, N7
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Applied in the rewritten rows.

### [CN14] The opposing rule and the creator's buffer rule changed no gate, without a reason - Severity: Nit

* **Reviewers:** Design N6
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Both are rows of "Alternatives considered".

### [CN15] Small wording - Severity: Nit

* **Reviewers:** Style S7 N13
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Applied.

### [CN16] Conflict C4 was not a conflict and named the wrong binding rule - Severity: Nit

* **Reviewers:** Zoom out S5 N3; Zoom out S8 N1
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Folded into C3 with the corrected sentence; the later conflicts are renumbered.

### [CN17] Risk table credited rows that do not mitigate - Severity: Nit

* **Reviewers:** Zoom out S8 N4
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Column renamed; rows 7.2 and 8.1 named as the limits.

### [CN18] "One candidate per underlying per day" was a redundant new rule - Severity: Nit

* **Reviewers:** Zoom out S8 N5
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Replaced by "the thesis is not rewritten after a failed gate".

### [CN19] Support labels still overstated (delta band, rule 4) - Severity: Nit

* **Reviewers:** Zoom out S8 N6
* ***AI Suggestion:*** PROPOSE FIX
* ***Applied edit:*** Row 3.4 says that only 0.30 was run; row 4.2 says that rule 4 never skipped a day for the 100 / 200-day configs.

### [CN20] Margin check for the assignment notional - Severity: Nit

* **Reviewers:** Design M5 (3)
* ***AI Suggestion:*** PROPOSE FIX (in part)
* ***Applied edit:*** Row 7.4 records the notional in percent of NLV. No margin gate is added: Vertex has no procedure for an assignment, and the risk table says so.
