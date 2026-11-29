# Goldfish Annotated Review Report

![Before vs after: unified System Status Page](../../system-status-before-after.svg)

- Status: resolved
- Target: [plan.md](plan.md), full file. The document is an as-built design: the first implementation run wrote the code with no design document.
- Review mode: consolidated report with all review rubrics (standing rule of 2026-11-18). Stages 5, 6, 7 and 9 read version 1 of the document (9 reviewers: zoom-out, inventive catalyst, comprehension, design critic, structural, style, implementation readiness, codebase details, style). Stage 8 (zoom-out) read version 2.
- Resolution mode: auto accept. Every PROPOSE FIX item is applied to the document, and to the code where the finding was about behaviour. CONTEST and DECLINE items stay as recorded here.
- Other inputs that were resolved together with the review: two fresh-context code reviews (round 1: 9 major and 9 minor findings; round 2: 1 major and 6 minor findings) and two drift checks of the document against the code.
- Raw findings: 119 in stages 5, 6, 7 and 9, and 10 in stage 8. They are grouped into 34 consolidated items below.
- Counts by decision: 29 PROPOSE FIX (applied), 4 CONTEST, 5 DECLINE, 0 ESCALATE. Four items have two parts with different decisions; each part is counted.

## Result of the review

The review changed the design, not only the document. Version 1 of the page could show a state or a number with no evidence behind it. The reviewers found these cases:

- The overall state was "operational" when no service was operational.
- A configured endpoint with no check was shown as "Disabled", and a switched-on capability as "Operational".
- A failed record query was shown as the number 0, and a list cut at 100 rows as a full total.
- One failed backtest kept the whole system "Degraded" with no time limit.
- A slow database statement stopped the page on old green data with no warning.
- Every existing read API key could call the new endpoint.

The contract, the state rules, the page and the tests were rewritten for these findings (see the Design section of the plan).

## Consolidated findings and decisions

Reviewer ids: S5Z zoom-out, S5C inventive catalyst, S6 comprehension, S7D design critic, S7S structural, S7Y style (feature range), S9R implementation readiness, S9C codebase details, S9Y style (implementation range), S8 intermediate zoom-out.

### Blockers

1. A slow or hung probe stopped the page on old green data; no browser timeout. (S7D-B1, S5Z-M5, S5C-1, S9R-B1) PROPOSE FIX, applied in code: each probe has a 12 second deadline, the browser request has a 20 second deadline, Refresh stays enabled and replaces the pending request, and a warning shows when the data is older than two refresh intervals. The plan has an acceptance criterion for a probe that never settles.
2. The document said that all probes run at the same time. (S7D-B2, S9C-N3) PROPOSE FIX: one request has one database connection, so database statements run one after another; only the upstream fetches run in parallel. The plan states the statement timeout, the request slot limit and the statement count, and says that no response time was measured.
3. "Each row is reduced to a status and one timestamp" was false for four probes. (S9C-B1, S7Y-2) PROPOSE FIX: the plan has a table of the fields that enter the evaluator and the fields that reach the response, for each probe.
4. The implementation section was a file list with twelve undecided questions. (S9R-B1, S9R-B2, S9R-M3, S9R-M4, S9R-M5, S9C-M1 to M5) PROPOSE FIX: the section is an as-built record with a file table (Created or Modified), phases that each build and test, the check commands of each phase and the test seams by name. Each former open question has a decision in the text.

### Major

1. The overall state failed open, and `idle` had three meanings. (S7D-M1, S5Z-M4, S5C-3, S6-11) PROPOSE FIX, applied in code: service state `not_probed`, a table of state meanings, and an overall rule that is never `operational` with zero operational services.
2. Record counts were cut at the list limit and shown as totals; one failed query was counted as failed records, twice; old failed runs kept the page degraded. (S7D-M5, S7D-M6, S5Z-M3, S5C-2) PROPOSE FIX, applied in code: the `capped` flag and "N+" on the page, record state `unread` with null counts, a 24 hour window for failed runs and campaigns, and an overall state that reads services only. The exact counts are a follow-up (tracker card vertex-status-exact-record-counts), recorded as alternative 5 of the plan.
3. Probe errors were dropped with no log. (S7D-M3) PROPOSE FIX, applied in code: one semantic event for each failed or late probe.
4. Error surface: an unused storage error, an undeclared 429, no rule for 401 during polling, the evaluator outside the isolation. (S7D-M4, S9C-M6, S5Z-N3) PROPOSE FIX for the first three: the storage error is removed, the 429 path is gone with API key access, and a 401 stops the timer and shows the sign-in step. CONTEST for "wrap the evaluator and return a minimal degraded payload": the evaluator is a pure function over values that the probes already reduced and bounded, so a throw there is a defect; a made-up degraded status would hide it. The request then fails and the page shows its error panel.
5. API key access had no consumer, and the load bound used the wrong population. (S7D-M7, S5C-4) PROPOSE FIX, applied in code: no API key can call the endpoint; the refresh interval is 60 seconds. DECLINE for a server cache or a shared in-flight request in this change: the callers are the operators and the agent viewers, each visible tab sends at most one timed request each minute, and a cache needs a rule for the age of an answer. The follow-up card for exact counts also covers narrower reads.
6. One failed status fetch gives `outage` and can change back at the next refresh. (S7D-M8) CONTEST: kept. The state table defines `outage` as "the source reports the service down, or its status endpoint did not answer", and the reason text says which one. The page has no history store, so it cannot count failures in a row. The detail pages show the same failure from the same fetch.
7. The page shares the database and the web application with what it reports. (S7D-M2) PROPOSE FIX: recorded in Risks; the first-load error text names the shared database.
8. The state rules were a second copy of the rules of the detail pages. (S5Z-M1) PROPOSE FIX in part, applied in code: the container rule, the engine unit rule and the IBKR gateway rule follow their detail pages, with a comment that names the page, and go-live drafts use the session day rule of the draft queue. DECLINE for one shared function in this change: it moves the rules of three other pages (tracker card vertex-status-shared-health-rules).
9. Six service rows were configuration flags, not health checks. (S5Z-M2, S8-M3) CONTEST: the rows stay, because the request is one list of all services. They are `not_probed` or `unconfigured`, never operational, and the headline counts them apart. The IBKR history row now reads the recorded tick and depth collection results.
10. Feature sections named private helpers and source line numbers. (S5Z-M6) PROPOSE FIX: the feature sections state behaviour; helper names are in the implementation section only.
11. Undefined terms and rule references with no link. (S6-1, 2, 5, 6, 7, 9, 10, 12, 13, 16; S7S-3) PROPOSE FIX: a glossary; rules cited by name with a link; count fields defined; record state precedence stated.
12. Thresholds, couplings and sub-item rules were not stated. (S6-3, S6-4, S9C-M7, M8, M9, S9C-N1, N2, N4, N5, N6) PROPOSE FIX: each threshold with its source, what the connectivity read is (stored collector results, not a live provider call), the sub-item caps and the storage sub-item rules.
13. Structure: two sections for the same exclusions, risks in three places, the rule map inside Design. (S7S-1, 2, 4, 5, 6, 10, 11, 12) PROPOSE FIX: one "Out of scope" section, one risk register, a separate rule compliance section, numbered goals, alternatives and acceptance criteria. DECLINE for S7S-7 and S7S-9 (heading case and figure location): they match the accepted plans of this repository, and the pull request description cites the figure path.
14. Claims with no evidence, terms that changed, an "open questions" list with no questions. (S7Y-1 to 20, S9Y-1 to 11) PROPOSE FIX: each claim names its test or command, one term for each concept, American spelling, no open list.
15. Acceptance criteria were wider than the design or had no test. (S7D-N5, S7Y-3, 4, 5, 6) PROPOSE FIX: each criterion names its test; new criteria for the probe deadline, the false-green cases, the leak test and API key refusal.
16. Stage 8: the new probe event was awaited with no deadline, so a sink that does not answer held the request. (S8-M1) PROPOSE FIX, applied in code: the event is not awaited on the response path.
17. Stage 8: five record types have no failure signal and the list reads stay. (S8-M2) CONTEST: the request is a page for all services and all record types; a type with no failure signal is a count with a link. The read cost and the exact counts are the follow-up card of item 2.
18. Stage 8: the deferrals name cards that are not in the repository. (S8-M4) PROPOSE FIX: the plan says that these are cards of the job tracker and gives the reason for each deferral.

### Nits

1. Meaning of `since`. (S7D-N1) PROPOSE FIX, applied in code: `since` is a start time that the source reports, else null; snapshot times and failure times are metrics.
2. An operational row could hide a degraded sub-item. (S7D-N2) PROPOSE FIX, applied in code: a row is at least `degraded` when one of its sub-items is `degraded` or `outage`.
3. "No writes" was asserted, not shown. (S7D-N3) PROPOSE FIX: the plan lists the reused read functions.
4. ADR-018 names the Effect pipeline helpers for step isolation. (S7D-N6) PROPOSE FIX, applied in code: the probe isolation uses that helper, and the deadline is an Effect timeout.
5. Contract bounds far above the fixed sizes. (S5Z-N4) PROPOSE FIX: 24 services and 16 record types.
6. Detail links that showed no detail. (S7D-N7) PROPOSE FIX, applied in code: `href` is null for those rows.
7. Filter controls for few rows. (S5Z-N1, S8-N3) DECLINE: the text filter searches sub-item names and details, and the buckets are built and tested.
8. The polling loop was described as new design. (S5Z-N2) PROPOSE FIX: the plan names the existing pattern that it follows.
9. Stage 8: the probe deadline acts as a group deadline for database work. (S8-N1) PROPOSE FIX: one sentence in "Performance and load".
10. Stage 8: evidence stated three times, with counts that go out of date. (S8-N2) PROPOSE FIX for the counts (removed). The evidence lines stay in each section, because the style review asked for evidence at each claim.
11. Stage 8: goal 6 covers reads, not classification; the lab entry had no stated reason. (S8-N4, S8-N5) PROPOSE FIX: both stated.
12. Stage 8: no traced request for the statement count. (S8-N6) DECLINE in this change: the job sandbox has no production-size database. The deploy card (vertex-gauntlet-status-page-deploy) measures one live request, and the follow-up card of major item 2 measures before and after.

## Drift checks

- Round 1 (version 1 of the document against the first code): 30 differences. All are resolved in version 2 or by the code changes.
- Round 2 (version 2 against the reworked code): 10 differences, most in wording or precision; one of them was a real disagreement on the page (the fixed line for a capped card against the summary text for the alert lists). All are resolved.
- Round 3 (version 3 against the code after review round 2): 4 contradictions and 11 omissions. The contradictions and 5 omissions are corrected in the plan. 6 omissions of detail remain; they are listed in [2026-11-29_DRIFT_REPORT.md](2026-11-29_DRIFT_REPORT.md).
