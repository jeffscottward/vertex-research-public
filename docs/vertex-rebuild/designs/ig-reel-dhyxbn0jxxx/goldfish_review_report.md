# Goldfish review report

Document: `plan.md`. Date: 2026-12-25. Reviewers: zoom-out, inventive catalyst, comprehension, design critic, structure, implementation readiness and codebase details, each in a fresh context. Raw findings: 11 Blocker, 41 Major, 27 Nit. Many findings repeat; the table groups them.

| # | Finding | Priority | Raised by | Resolution |
| --- | --- | --- | --- | --- |
| 1 | Two separate alpha tests pass a run that is only a blend of SPY and the rest | Blocker | design, catalyst | Fixed: one joint regression gives the result; test with a 50/50 blend |
| 2 | Month-end values create false alpha against the rest | Blocker | design, zoom-out, catalyst | Fixed: no edge result on month-end values; new long reports store weekly points |
| 3 | No alternatives section; the root cause was only worked around | Blocker | design, structure, zoom-out | Fixed: section added; the cause is fixed in new reports |
| 4 | Exact fit gives t of 0/0 | Blocker | readiness, details, comprehension, catalyst | Fixed: tolerance and null t-statistic, with tests |
| 5 | Annualization was not defined | Blocker | comprehension, readiness, details | Fixed: returns divided by years |
| 6 | Field shapes, rest formula and rule order were open | Blocker | readiness, details, comprehension, structure | Fixed: typed contract, buy-and-hold formula, first matching rule |
| 7 | 60 returns mean different time spans | Major | design, catalyst, comprehension | Fixed: also 3 years; the page shows returns and years |
| 8 | The button can miss a strategy; no rule above 12 | Major | all code reviewers | Fixed: database query for the newest succeeded run per strategy; the page states how many are left out |
| 9 | Equal weights left 45% in cash for 11 runs | Major | zoom-out, readiness, details | Fixed: weights in steps of 0.01 |
| 10 | Many trials need a stricter bar | Major | design | Fixed: t of 3 with source; the text says that earlier trials are not counted. Holm adjustment not added. |
| 11 | Newey-West had no stated need | Nit | zoom-out | Fixed: removed after a measurement of the residual autocorrelation |
| 12 | Combined Sharpe and volatility ratio change was not listed | Major | zoom-out, design | Fixed: listed in the visible behavior |
| 13 | Benchmark bias was checked for one case only | Major | design | Partly fixed: stated on the page and in the documentation. A sensitivity range is declined, because reports store no cash or dividend data. |
| 14 | Two nearly equal runs hide each other | Major | design | Fixed: documented; the correlation table shows the pair |
| 15 | The 90% rule discards exact shared days | Major | design | Contested: weekly points make all new long runs share days, so the rule decides only for old reports |
| 16 | Existing helpers were not named | Major | zoom-out, catalyst, details | Fixed: reuse of the minimum and the benchmark constant; reason given for the new regression |
| 17 | Tests, documents and file list were incomplete | Major | readiness, details, structure | Fixed: file table, tests and documentation |
| 18 | Ship the correction and the table separately | Nit | zoom-out | Contested: both use the same grid and the same contract change; one revert removes both |
| 19 | Terms, links, counts and layout | Nit | comprehension, structure, design | Fixed |

No finding was escalated.
