# Goldfish review report

- **Plan:** [plan.md](plan.md), first version of 2026-12-28
- **Mode:** consolidated report with all review rubrics (standing owner choice). Ten fresh reviewers without the job's conversation read a pinned copy: zoom-out (twice), inventive catalyst, comprehension, design critic, structural, style (twice), implementation readiness, codebase details.
- **Result:** no blocker. Repeated findings are merged below.

## Fixed in the plan

| # | Finding | Raised by | Change |
| --- | --- | --- | --- |
| 1 | The limit of 50,000 trades hides totals on busy days; how often? | Catalyst | Measured on stored seconds: 34% (NQ) and 49% (ES) of regular hours in the 60-minute window. The service now counts per second and price on arrival, without that limit |
| 2 | How often does the strict span rule hide a correct total? | Design critic, zoom-out | Measured: the 60-minute window is covered 93.5% of regular hours. The rule stays; the 18:00 case is named |
| 3 | More than 60 s of silence still shows the old start | Design critic, catalyst, style | `/dom` sends `null` then |
| 4 | Two optional fields allow answers with only one of them | Seven reviewers | One object `volumeTotals` |
| 5 | The web app calculates the window start a second time; the frame time is wrong for a recorded book | Five reviewers | The service sends `windowStart` |
| 6 | "Each combination works" is wrong | Four reviewers | Table of the four combinations |
| 7 | "Complete since" can be read as the start of the total | Zoom-out | "Trade feed complete since" |
| 8 | The text table misses cases; the POC rule is not stated | Five reviewers | Table by limit; the POC comes from the same counts as the totals |
| 9 | Test files, types, expected results and the smoke check are not named | Readiness, codebase details, style | Added |
| 10 | The live check compares `/dom` with itself | Catalyst, comprehension, style | Direct count of `/tape` |
| 11 | The rules for the old service have no end | Zoom-out, catalyst | Follow-up card |
| 12 | Two calculations for totals and rows are not needed: count per second and price | Second zoom-out | One count for the totals, the rows and the POC. Measured before the change |
| 13 | An exact live comparison with `/tape` fails inside a running second; wrong counter names; one second too early after a restart | Second zoom-out | Corrected |
| 14 | The number of idle streams in the log overstates the problem | Zoom-out | Removed |

## Not changed

| Finding | Reason |
| --- | --- |
| Show the partial total with its own label (catalyst); mark the contract count "At least" (design critic) | The rule "no net value when trades are missing" is a reviewed rule of the readings design. The detail line names the reason |
| Remove "complete since" from the complete card (zoom-out) | The task asks for the start time on the card |
| Show the end of the covered time too (catalyst) | With finding 3, the end is at most 60 s old |
| Let the schema ignore unknown fields (catalyst) | Strict input checks are the rule for this service's answers |
| Treat a missing `tapeCoveredSince` in an open tab as `null` (design critic) | Only a web rollback with an open new page can cause it, and a reload ends it |
| Another text for `null` from 1.12.0 (comprehension) | "May have started inside this window" is true for both services |
