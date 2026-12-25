# EGM review of the failed-break design (2026-12-23)

Mode: consolidated report with all review rubrics. Four fresh-context reviewers read the design, the study spec and the
code: zoom-out, comprehension, design critic and implementation readiness. None had the job's history. The review ran before
any NQ bar was tested. Resolution mode: auto accept (owner rule 2026-11-13).

Result: 44 findings (8 + 12 + 12 + 12), many of them the same point. Three were contested or declined in full and three in
part. All others were applied. No finding was escalated.

## Applied

| Point | Found by | Change |
| --- | --- | --- |
| A swept session level could trade many times after 16:00 | Critic 1 | Both languages remember the used price. Tests and fixture cover it. |
| Previous-day levels came from NYSE holidays in the study | Critic 4, Zoom-out 2 | Holidays are removed by calendar. Test added. Spec corrected with a date. |
| A losing result could be graded NOT PROVEN | Critic 7 | NO EDGE is checked first. |
| The wall test was not the registered one | Critic 8 | It splits the primary trades, uses one ratio and checks the contract. |
| A candle with a missing minute could give a signal that later disappears | Critic 2, Readiness 6, Comprehension 4 | The newest minute is never used. Later signals are marked `provisional`. |
| Session choice was unclear on evenings, weekends and holidays | Readiness 1, Critic 9, Comprehension 5 and 6 | One rule and a table: the finished session stays until the next 09:30. |
| A stopped collector looked healthy | Zoom-out 3, Critic 5 | Expected minutes run to the server clock. |
| Incomplete previous day accepted as `PDH`/`PDL` | Critic 5, Comprehension 7 | Only the previous NYSE day, at most 10 missing minutes, else null with a note. |
| Contract roll inside the night, unnamed contract, half-day | Critic 3, Readiness 5, Comprehension 8 | Three contract reads; the bare symbol counts as unknown; the last stored minute is used. |
| The plan had no study step and the verdict came too early | Comprehension 1, Readiness 2, Zoom-out 4 | Study steps come first. |
| Missing files, build order, output shape | Readiness 3, 4, 9, 12 | Named in the plan. |
| Marker geometry and page states | Readiness 7 and 8, Comprehension 10 | Exported helper, explicit range checks, exact words. |
| Guest access is an owner decision | Readiness 10 | The procedure is not on the guest list. |
| The verdict describes other events than the markers | Critic 6 | The verdict says so, shows both intervals and is tied to the rule version. |
| "Out-of-sample" claims too much; the vendor example is inside the window | Critic 11 | Stated in the spec. The end date is fixed in code. A result without the example is reported. |
| One fixture proves less than the design claimed | Critic 10, Zoom-out 2, Comprehension 3, Readiness 11 | Goal 5 is limited to the signal function. The fixture has gaps. Real sessions are compared before release. |
| Undefined terms, helper names, the 40-row cap | Comprehension 2, 9, 11, 12, Zoom-out 5 and 6 | Terms added, helpers named, cap raised to the true maximum, constant rule fields removed. |
| Smaller study gaps | Critic 12 | Proxy cut-off, gate without history and recorder gap are written down. |

## Contested or declined

| Point | Decision |
| --- | --- |
| Store the verdict in `research_studies` (Zoom-out 1) | Contested. That schema needs CAGR, Sharpe ratio and monthly equity on a capital base. A points-per-contract study has none. |
| Add a freshness document (Zoom-out 3, second half) | Declined. `asOf` and the clock-based minute count show the same fact. |
| Remove the `symbol` input (Zoom-out 7) | Declined. All `flow.*` reads name the symbol. |
| Move the read order out of the plan (Zoom-out 8) | Declined. The reads explain the roll and holiday rules. |
| Shared fixture for session and level assembly (Zoom-out 2, Critic 10) | Declined. The inputs differ (stored tape rows against weekly files). The comparison on real sessions covers it. |
| Use only minutes of the newest contract (Critic 3, last part) | Declined. A roll during regular hours has not been seen, and a roll at night already drops the night's levels. |
