# Consolidated EGM review report: residual reversion study

Mode: "Consolidated report with all review rubrics" (standing owner rule 2026-11-15). Target: `design.md`.
Stages: 5 initial zoom out (egm-zoom-out, egm-inventive-catalyst), 6 comprehension (egm-comprehension),
7 critic (egm-design, egm-structural, egm-style), 8 intermediate zoom out (egm-zoom-out), 9 implementation readiness
(egm-implementation-readiness, egm-codebase-details). Each reviewer ran in a fresh context.

## Totals

|Stage|Report|🔴|🟡|🟢|
|---|---|---|---|---|
|5|[zoom_out_report.md](zoom_out_report.md)|0|9|7|
|6|[comprehension_report.md](comprehension_report.md)|0|11|10|
|7|[critic_report.md](critic_report.md)|2|22|20|
|8|[intermediate_zoom_out_report.md](intermediate_zoom_out_report.md)|0|2|4|
|9|[implementation_readiness_report.md](implementation_readiness_report.md)|4|17|6|

## Action items by priority

|Priority|Action|Raw findings|Status|
|---|---|---|---|
|🔴|Define the R4 threshold as the code computes it|Codebase F1, Readiness IR-1, Design F3, Structural S7, Style S1, Zoom out F2, Comprehension F1|Done|
|🔴|Add Alternatives considered|Structural S1, Design F1|Done|
|🔴|Write a real implementation plan (files, contract, tests, steps, phases)|Readiness IR-2, IR-3, IR-4, IR-8, IR-9, Codebase F2, F3, F9|Done|
|🟡|Enforce the pre-registration (hash, dirty tree incl. untracked, results exist, outside repo)|Design F9, Zoom out F1, Catalyst IC-4, Readiness IR-7, Intermediate M2|Done|
|🟡|One first train day for all variants; tie and no-eligible rules|Design F5, Structural S8, Zoom out F8, Codebase F5, Readiness IR-6, IR-10|Done|
|🟡|State the reachable trade counts; do not lower the gate after seeing counts|Design F6, Catalyst IC-1, Zoom out F3, Intermediate M1|Done|
|🟡|Round 2: at most 1 variant, capped, own procedure|Design F8, Zoom out F4, Comprehension F3, F20, Intermediate N2|Done|
|🟡|ES/NQ roll to H7 inside the holdout week|Design F4, Zoom out F9, Codebase F8, Readiness IR-13|Done (fetch changed)|
|🟡|Risks and data-flow sections; holidays; pacing; token handling|Structural S2, S3, Design F2, F14|Done|
|🟡|Code rules missing from the design (rounding, minimum hedge, skips, contracts)|Style S1, S15, Design F10, Readiness IR-2, Codebase F6, F13|Done; rounding changed to half up in code|
|🟡|Goals match section 8; verdict wording|Comprehension F2, Style S2, S3, S4|Done|
|🟡|Random control: seed, rules; reported, not a check|Design F7, Readiness IR-5, Codebase F4, Intermediate N1|Done|
|🟢|Terms, sources, links, number style, headings|Comprehension F5-F15, F19, F21; Style S5-S14; Structural S4, S5, S9, S12-S15|Done|
|🟢|Import contract specs from `l2_feed`|Zoom out F10, Intermediate N4|Contested (pydantic); a test checks equality; FlowMinute clause added|

## Traceability

Every raw finding maps to one row above or to a CONTEST / DECLINE entry in
[goldfish_review_report.md](goldfish_review_report.md).
