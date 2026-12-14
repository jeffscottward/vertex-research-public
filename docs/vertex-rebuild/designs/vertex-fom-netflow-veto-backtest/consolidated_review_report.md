# Consolidated review report

EGM `egm-review`, preset "Consolidated report with all review rubrics" (standing owner rule 2026-11-18), card
`vertex-fom-netflow-veto-backtest`, 2026-12-14. Ten fresh-context Goldfish subagents, direct dispatch.

## Stages

| Stage | Reviewers | Report | Blocker | Major | Nit |
| --- | --- | --- | --- | --- | --- |
| 5 Initial zoom out | egm-zoom-out, egm-inventive-catalyst | [zoom_out_report.md](zoom_out_report.md) | 0 | 8 | 6 |
| 6 Comprehension | egm-comprehension | [comprehension_report.md](comprehension_report.md) | 0 | 6 | 6 |
| 7 Critic | egm-design, egm-structural, egm-style | [critic_report.md](critic_report.md) | 1 | 16 | 19 |
| 8 Intermediate zoom out | egm-zoom-out | [intermediate_zoom_out_report.md](intermediate_zoom_out_report.md) | 0 | 2 | 5 |
| 9 Implementation readiness | egm-implementation-readiness, egm-codebase-details, egm-style | [implementation_readiness_report.md](implementation_readiness_report.md), [intermediate_zoom_out_report.md](intermediate_zoom_out_report.md) | 0 | 22 | 16 |

Stages 5, 6, 7 and 9 reviewed the first version; stage 8 and the stage 9 style reviewer reviewed the revised version.

## Action items by priority

| Priority | Item | Sources | Status |
| --- | --- | --- | --- |
| 🔴 | The primary cell lost power to Holm over 16 cells; "not supported" mixed "no direction" with "not significant" | Design F1, Inventive F1, ZO-5 | Fixed: one confirmatory test; new verdict words |
| 🟡 | Pre-registration not enforced | ZO-1, Inventive F2, Design F2, Codebase F8, IR-5 | Fixed: design hash, clean tree, one run, recorded hashes |
| 🟡 | Loader and session counts described wrongly | S-03, Style S1/S2, ZO-7, Codebase F9/F10 | Fixed |
| 🟡 | Open contract decisions (veto, events, verdict, permutation, Holm m, next day) | IR-1..IR-4, Codebase F1..F5, Comprehension F3/F4/F6 | Fixed |
| 🟡 | Next-close gated for a same-day claim | ZO-6, Inventive F4 | Fixed: to-close only |
| 🟡 | Timing and missing-minute effects only disclosed | Design F6/F8, ZO2-1 | Fixed: gate G5 |
| 🟡 | Architecture and risk sections missing or without mitigations | S-01, S-02 | Fixed |
| 🟡 | Live order gate and expected-move half of the claim not mentioned | ZO-2, ZO-10, Comprehension F2 | Fixed (named; non-goal) |
| 🟡 | Coverage tool and Python suite not in the plan | IR-7, IR-8, Codebase F6/F7 | Fixed |
| 🟡 | No route after a defect | ZO2-2 | Fixed: deviation rule |
| 🟢 | Terms, links, alt text, section order, wording | Comprehension, Structural, Style | Fixed |
| — | Import `permutation_test`; next day from `candidate_days` | ZO-4, Inventive F3, Codebase F4 | Contested (see resolution) |
| — | Minimum effect size, strata, regression, live-gate cell | Design F1/F6/F7b, ZO-2 | Declined (see resolution) |

## Traceability

Every raw finding id maps to one row of [goldfish_review_report.md](goldfish_review_report.md) (round 1 table rows
1-27, contest and decline tables, round 2 table).
