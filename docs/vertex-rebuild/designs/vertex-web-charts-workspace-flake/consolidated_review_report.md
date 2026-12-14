# Consolidated review report: vertex-web-charts-workspace-flake plan

- **Target:** `plan.md` (reviewed version: 60 lines; FeatureRange 1-48, DetailedRange 49-60)
- **Mode:** consolidated report with all review rubrics (standing owner rule 2026-11-15/18), direct dispatch, one round per stage
- **Resolution:** auto accept (standing owner rule 2026-11-13); details in [goldfish_review_report.md](goldfish_review_report.md)
- **Date:** 2026-12-14

## Stage results

|Stage|Reviewers|Status|Blocker|Major|Nit|
|---|---|---|---|---|---|
|5 Initial zoom out|egm-zoom-out, egm-inventive-catalyst|completed|0|1 + 3|5 + 2|
|6 Comprehension|egm-comprehension|completed|0|4|8|
|7 Critic|egm-design, egm-structural, egm-style|completed|1|4 + 1 + 3|5 + 6 + 8|
|8 Intermediate zoom out|egm-zoom-out|completed|0|1|2|
|9 Implementation readiness|egm-implementation-readiness, egm-codebase-details, egm-style|completed|0|3 + 2 + 5|5 + 6 + 6|

Comprehension paraphrase: the reviewer restated both causes (late loads set state after unmount; real requests from default gateways) and both fixes (mounted ref; file-wide `fetch` stub) and the rejected PR #212 form without help.

## Action items by priority

- 🔴 Move Alternatives into the feature range (Issue 1). Applied.
- 🟡 Correct the load list: four loads in `ChartsWorkspace`; `useFuturesOi` had the same gap and is fixed in code; `PaperOrders` goes to card `vertex-web-unit-fetch-guard` (Issue 2). Applied.
- 🟡 Name the shared cause and its follow-up card (Issue 3). Applied.
- 🟡 Comprehension: injected gateways, Terms for the lane, gateway and oRPC, coverage rule, StrictMode definition, paper ticket wording (Issues 4-9). Applied.
- 🟡 Alternatives with trade-offs: memoized promise, development-only cost, abort cost, deep-link fakes, shared stub (Issues 10, 11, 20). Applied; the CME wire-path assertion moved to its own test in code.
- 🟡 Activity tripwire in Risks (Issue 12). Applied.
- 🟡 Implementation readiness: helper mechanism, gateway list, guard placement, file list, exact verify commands (Issues 14, 15, 17-19, 22). Applied.
- 🟡 Success metric (Issue 13) and test-first commit (Issue 16): contested with evidence.
- 🟢 Wording nits (Issues 23-26, 29): applied. Issues 27, 28, 30: declined with reasons.

## Traceability

|Consolidated issue|Raw findings|
|---|---|
|1|Structural7 #1|
|2|Design7 M1, StyleFeature7 #1 #4, ZoomOut5 F4, Codebase9 #7, ZoomOut8 #1|
|3|ZoomOut5 F1, Catalyst5 #3, Design7 M2, ZoomOut8 (Alternatives line)|
|4|Comprehension6 #1|
|5|Comprehension6 #2, StyleFeature7 #11|
|6|Comprehension6 #3, Design7 nit 4, StyleFeature7 #10, Structural7 #3|
|7|Comprehension6 #4|
|8|StyleFeature7 #2|
|9|StyleFeature7 #3|
|10|Catalyst5 #1, ZoomOut5 F5, Design7 nit 5|
|11|Catalyst5 #2, Codebase9 #5|
|12|Design7 M3|
|13|Design7 M4|
|14|Readiness9 F1, StyleDetailed9 #3, Codebase9 #3|
|15|Readiness9 F2|
|16|Readiness9 F3|
|17|Codebase9 #1, StyleDetailed9 #1, Readiness9 N4|
|18|Codebase9 #2, Readiness9 N8|
|19|StyleDetailed9 #4, Readiness9 N7, Codebase9 #6|
|20|StyleDetailed9 #5, Codebase9 #8, Catalyst5 #5|
|21|Structural7 #2|
|22|ZoomOut8 #1|
|23|Structural7 #5, Comprehension6 #12, StyleFeature7 #7, Design7 nit 2|
|24|Comprehension6 #11, StyleFeature7 #6, Design7 nit 1|
|25|Structural7 #4 #6 #7, Comprehension6 #5-#10, StyleFeature7 #5 #8 #9, StyleDetailed9 #2 #6-#11, ZoomOut5 F3, ZoomOut8 #3, Readiness9 N5 N6|
|26|ZoomOut5 F6, ZoomOut8 altitude nit, ZoomOut8 #2|
|27|ZoomOut5 F2|
|28|Catalyst5 #4|
|29|Design7 nit 3|
|30|Comprehension6 #10, StyleFeature7 #11 (process terms)|
