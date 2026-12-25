# EGM review of the plan (2026-12-24)

Document: [plan.md](plan.md). Mode: consolidated report with all review rubrics. Fresh-context reviewers read the plan and the
named code: zoom-out with inventive catalyst, comprehension, design critic, structure and style, implementation readiness with
codebase details, and a second zoom-out after the edits. None had the job's history. Resolution mode: auto accept (owner rule
2026-11-13). The personas are those of the public repository `google/elephant-goldfish-model` at `964a4f1`.

Result of the first round: 0 blockers, 11 major findings and 29 nits, many of them the same point. One major finding is
contested in part and two nits are declined. All others were applied. No finding was escalated. The second zoom-out found
1 major and 3 nits in the edits; all four are applied.

## Applied

| Point | Found by | Change |
| --- | --- | --- |
| The plan rebuilt a session-date helper that exists | Zoom-out 1 | `flowSessionDate` is reused with a shift of 11 minutes. |
| The page promised a fill that often never comes | Zoom-out 3, Critic 2, Comprehension 1 | New page sentence and contract comment: the row can be wrong, and it changes only if it is filled later. The plan says which losses are permanent. |
| An out-of-order print costs 2 to 4 seconds, not 2 to 3 | Critic 3, Style 3 | Corrected. Two such prints in one minute are named as a limit that stays. |
| The weekend case contradicted the design | Critic 1, Style 5 | The acceptance names the last session before the weekend and the holiday, not the Tuesday. |
| A row with 60 covered seconds can change too | Style 1 | The limit says "55 or more". |
| 55 is a start value | Style 2 | Stated, with a link to its definition. |
| Build order and file list | Readiness 1.1 and 2.1 | Two commits, full paths, tests first. |
| Where the later-session sentence goes | Readiness 1.2, Comprehension 2 | It follows every status line that has a later session. The state `empty` has none. |
| Which day the error names; no cross-field rule in the schema | Readiness 1.3 and 1.4 | Stated. |
| An old contract with a part of its bars at a roll | Critic 5, Details 2.3 | Named as a limit that stays. |
| New page code against an old answer | Critic 6, Details 2.4 | The page tests for a date, so a missing field shows nothing. |
| No warning after a stop near the close until 09:41 | Critic 4, second zoom-out 4 | Named as a limit. The age check is in the alternatives table. |
| States, study, tape, marker and regular hours were not introduced | Comprehension 2, 3, 4 and 8, Style 9 | Introduced in the text. |
| The first edit cited the wrong time window, promised a change and gave a weak reason against a lower limit | Second zoom-out 1, 2 and 3 | Corrected. The page now says "can change". |
| Unclear wording in single sentences | Comprehension 5 and 7, Style 4, 6, 7 and 8 | Rewritten. |
| Deploy, screenshots, stale sentences in the parent design, the option for finding 3 | Readiness 1.5 and 1.6, Details 2.2, Structure 1 and 3 | Added. |

## Contested or declined

| Point | Decision |
| --- | --- |
| Count the affected sessions in production before coding (Zoom-out 2, Critic 3) | Contested in part. This job has no access to the production database. The plan now says that the rate is not measured, cites the one stored sample and names the table that can answer it. The result of a wrong limit is only a hollow marker. |
| Rename "Limits that stay" to non-goals (Structure 2) | Declined. The first paragraph already holds the non-goals, and the section holds known limits. |
| Give the 09:41 boundary in seconds (Comprehension 6, Critic 7) | Declined. "From 09:41 New York" is exact, and a test covers 09:40:59 and 09:41:00. |
