# Consolidated Review Report

![Ten reviewer runs, 149 findings, 49 merged action items, 47 fixed, 2 declined, none sent to the owner](review-overview.svg)

**Target:** `docs/specs/strategies/calendar-spread-entry-checklist.md` (first draft: 222 lines; revised file after the fixes: stage 8 snapshot of 311 lines)

Review mode: "Consolidated report with all review rubrics" (standing owner rule for review-mode choices, owner decision 2026-11-15, owner Discord message (private)). Stages 5, 6, 7 and 9 ran on the first draft. The fixes were applied. Stage 8 then ran on the revised file as the one re-audit that the review allows, and its findings were fixed too. No further review round ran on the final text; the code-review step of the job reads the final diff.

The file has no section "Implementation plan". For stage 9 the section "The checklist" was used as the detailed range, because it holds the instructions that a person or an agent executes.

## Reviewer Status

| Stage | Reviewer | Status | Blocker | Major | Nit | Raw report |
| --- | --- | --- | --- | --- | --- | --- |
| 5 | `egm-zoom-out` | completed | 0 | 6 | 6 | [zoom_out_report.md](zoom_out_report.md) |
| 5 | `egm-inventive-catalyst` | completed | 0 | 4 | 3 | [zoom_out_report.md](zoom_out_report.md) |
| 6 | `egm-comprehension` | completed | 0 | 5 | 7 | [comprehension_report.md](comprehension_report.md) |
| 7 | `egm-design` | completed | 2 | 9 | 7 | [critic_report.md](critic_report.md) |
| 7 | `egm-structural` | completed | 1 | 5 | 11 | [critic_report.md](critic_report.md) |
| 7 | `egm-style` | completed | 0 | 7 | 14 | [critic_report.md](critic_report.md) |
| 8 | `egm-zoom-out` | completed | 0 | 3 | 7 | [intermediate_zoom_out_report.md](intermediate_zoom_out_report.md) |
| 9 | `egm-implementation-readiness` | completed | 2 | 9 | 4 | [implementation_readiness_report.md](implementation_readiness_report.md) |
| 9 | `egm-codebase-details` | completed | 0 | 8 | 12 | [implementation_readiness_report.md](implementation_readiness_report.md) |
| 9 | `egm-style` | completed | 1 | 9 | 7 | [implementation_readiness_report.md](implementation_readiness_report.md) |
| | Total | 10 of 10 completed | 6 | 65 | 78 | |

The codebase-details and design reviewers also checked the cited facts: every checked caption quote, code citation, owner-rule date and model value matched its source. The findings are about scope, structure and precision.

## Action items by priority

| ID | Severity | Action item |
| --- | --- | --- |
| CB1 | 🔴 Blocker | No evaluation of alternatives |
| CB2 | 🔴 Blocker | Step 1 unlocked more than the verdict covers; numeric gates pointed away from the evidence; no real-chain pass rule |
| CB3 | 🔴 Blocker | Gate rows without a measurable pass condition |
| CB4 | 🔴 Blocker | The cited command cannot compute the old row 6.4; inputs were not mapped |
| CB5 | 🔴 Blocker | Structure not determined: option right, strike, far expiry, retry |
| CM1 | 🟡 Major | "Gate" named both a section and a row |
| CM2 | 🟡 Major | Control flow after step 1 undefined; no place for the records |
| CM3 | 🟡 Major | No problem statement, goals, consumer or metadata |
| CM4 | 🟡 Major | An operating procedure for a trade that cannot happen |
| CM5 | 🟡 Major | Data sources and snapshot times not named |
| CM6 | 🟡 Major | Costs undefined; P&L before or after costs not stated |
| CM7 | 🟡 Major | Row 7.3 did not match the cap code; open premium is counted gross |
| CM8 | 🟡 Major | Tranche rule could not be evaluated |
| CM9 | 🟡 Major | Row 4.4 was a record with an action; row 4.3 passed on any text |
| CM10 | 🟡 Major | Event logic did not connect; the date gate was untested |
| CM11 | 🟡 Major | Early assignment under-treated; dividend row mistyped |
| CM12 | 🟡 Major | Exit triggers lacked time and price basis; differences from the owner exit rule; unfilled closing order |
| CM13 | 🟡 Major | Model checks covered one regime; absolute IV shock; general verdicts |
| CM14 | 🟡 Major | Liquidity gate measured the wrong quantity with a threshold chosen after the result |
| CM15 | 🟡 Major | Basis labels understated Vertex defaults; the list of untested rows was incomplete |
| CM16 | 🟡 Major | Row 2.2 generalized from one config and misattributed a statement |
| CM17 | 🟡 Major | "What is still missing" was flat and inflated; the unlock is larger than one file |
| CM18 | 🟡 Major | Knowledge-base sources not traceable; backtest not summarized |
| CM19 | 🟡 Major | Risk section partial and duplicated; limits scattered |
| CM20 | 🟡 Major | Claims table had no basis column |
| CM21 | 🟡 Major | Manual restatement of rules that code enforces |
| CM22 | 🟡 Major | The checklist forked the strategy rules |
| CM23 | 🟡 Major | Gate 3.5 could not be evaluated in order (it needed a step 6 value) |
| CM24 | 🟡 Major | Research mode ran the account and post-entry rows on every candidate |
| CN1 | 🟢 Nit | Quotes and caption times |
| CN2 | 🟢 Nit | Heading names, relative time words, reference style |
| CN3 | 🟢 Nit | Figures before context; chart text against document text |
| CN4 | 🟢 Nit | Basis legend had no heading and no code for conflicts |
| CN5 | 🟢 Nit | Section order |
| CN6 | 🟢 Nit | Model table layout |
| CN7 | 🟢 Nit | Undefined terms |
| CN8 | 🟢 Nit | No comparison with a structure that is already allowed |
| CN9 | 🟢 Nit | No reason for the 1.10 and 100-day thresholds |
| CN10 | 🟢 Nit | No worked example per model case |
| CN11 | 🟢 Nit | Provenance detail in "Source" (channel inventory, word count); the backtest summary and the consult table repeat linked files |
| CN12 | 🟢 Nit | No link from the strategy definition to this file |
| CN13 | 🟢 Nit | Redundant sentences and unit wording in steps 6 and 8 |
| CN14 | 🟢 Nit | The opposing rule and the creator's buffer rule changed no gate, without a reason |
| CN15 | 🟢 Nit | Small wording |
| CN16 | 🟢 Nit | Conflict C4 was not a conflict and named the wrong binding rule |
| CN17 | 🟢 Nit | Risk table credited rows that do not mitigate |
| CN18 | 🟢 Nit | "One candidate per underlying per day" was a redundant new rule |
| CN19 | 🟢 Nit | Support labels still overstated (delta band, rule 4) |
| CN20 | 🟢 Nit | Margin check for the assignment notional |

## Traceability matrix

Raw finding IDs are the reviewer name and the finding number in its report (B = Blocker, M = Major, N = Nit; S5, S7, S8, S9 = stage).

| ID | Raw findings |
| --- | --- |
| CB1 | Structural B1; Design B1 |
| CB2 | Design B2; Zoom out S5 M2, M3; Catalyst 1; Readiness N3; Codebase M4 |
| CB3 | Style S9 B1, M5; Style S7 M7; Design M7; Readiness M6; Codebase M7; Zoom out S5 N2; Structural N6; Comprehension 7; Readiness N4 |
| CB4 | Readiness B1; Codebase M1; Style S7 M6; Style S9 M7; Zoom out S5 N1; Comprehension 4; Design N7 |
| CB5 | Readiness B2; Codebase M3; Style S9 N2; Design M5 (5), N3 |
| CM1 | Comprehension 5; Style S7 M1; Style S9 M3; Structural M4; Codebase N10 |
| CM2 | Style S9 M4; Readiness M1, M2; Catalyst 3; Comprehension 11; Design M1; Codebase M7 |
| CM3 | Structural M1, N11; Design M1; Zoom out S5 M1 |
| CM4 | Zoom out S5 M1; Zoom out S8 M3 |
| CM5 | Readiness M3; Codebase M6; Design M1 |
| CM6 | Readiness M4; Codebase M6; Style S9 B1; Design M3 |
| CM7 | Readiness M5; Codebase M2; Style S9 M8; Catalyst 2; Design M9; Zoom out S5 M5 |
| CM8 | Readiness M9; Catalyst 2; Style S7 N11; Codebase N9; Design N5 |
| CM9 | Style S9 B1, N1; Style S7 M7; Readiness M6; Design M7; Codebase M7; Zoom out S8 M2; Codebase N6 |
| CM10 | Comprehension 3; Catalyst 6; Style S9 N1; Codebase N1 |
| CM11 | Readiness M7; Style S9 M6; Design M5; Catalyst 7 |
| CM12 | Readiness M8; Codebase M5; Style S9 B1; Design M4, M6; Zoom out S5 M6; Zoom out S8 N4 |
| CM13 | Design M2, N2; Catalyst 4; Style S7 M5, N2; Codebase N7; Style S7 N4 |
| CM14 | Design M3; Catalyst 5; Zoom out S5 M5; Style S9 M2; Style S7 M4; Codebase M8; Zoom out S8 M1 |
| CM15 | Style S7 M2; Style S9 M9; Structural M3; Codebase N1, M8; Zoom out S5 N5; Comprehension 6; Design M8; Zoom out S8 N6 |
| CM16 | Style S9 M1; Style S7 M3; Design M7; Codebase N2; Readiness N2 |
| CM17 | Zoom out S5 M4, M6; Design M8, M4; Style S7 N12, N1; Codebase N8; Zoom out S8 N3 |
| CM18 | Comprehension 1, 2; Design N1 |
| CM19 | Structural M2; Zoom out S5 N3 |
| CM20 | Structural M5 |
| CM21 | Zoom out S5 M5 |
| CM22 | Zoom out S5 M2; Zoom out S8 N2 |
| CM23 | Zoom out S8 M1 |
| CM24 | Zoom out S8 M3 |
| CN1 | Style S7 N5, N6, N7, N8, N14; Codebase N3, N4, N5; Structural N10; Zoom out S8 N7 |
| CN2 | Style S7 N9, N10; Structural N4, N5; Codebase N11; Style S9 N3; Structural N7 |
| CN3 | Structural N2, N9; Design N4; Codebase N12; Comprehension 12 |
| CN4 | Structural N1 |
| CN5 | Structural N3 |
| CN6 | Structural N8; Style S7 N3, N13; Comprehension 8 |
| CN7 | Comprehension 10 |
| CN8 | Zoom out S5 N6 |
| CN9 | Comprehension 9 |
| CN10 | Readiness N1 |
| CN11 | Zoom out S5 N4; Zoom out S8 N7 |
| CN12 | Structural N11 |
| CN13 | Style S9 N4, N5, N6, N7 |
| CN14 | Design N6 |
| CN15 | Style S7 N13 |
| CN16 | Zoom out S5 N3; Zoom out S8 N1 |
| CN17 | Zoom out S8 N4 |
| CN18 | Zoom out S8 N5 |
| CN19 | Zoom out S8 N6 |
| CN20 | Design M5 (3) |

Resolution of each item: [goldfish_review_report.md](goldfish_review_report.md).
