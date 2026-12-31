# Goldfish review report

Target: [plan.md](plan.md), first version (164 lines), 2026-12-31. Mode: consolidated report, all stages. Each reviewer ran in a
fresh context and read the baseline of commit `b1c6f3854`. Stage 8 read the second version (last section).

## Reviewer status

| Reviewer | Status | Findings (blocker, major, nit) |
| --- | --- | --- |
| `egm-zoom-out` | completed | 0, 3, 3 |
| `egm-inventive-catalyst` | completed | 0, 3, 1 |
| `egm-comprehension` | completed | 0, 5, 7 |
| `egm-design` | completed | 1, 4, 4 |
| `egm-structural` | completed | 0, 1, 2 |
| `egm-style` | completed | 0, 8, 9 |
| `egm-implementation-readiness` | completed | 1, 5, 4 |
| `egm-codebase-details` | completed (it used a tool that the instructions excluded, to read files only) | 1, 7, 5 |

## Findings and resolution

All "fix" items are in the plan and the code.

| # | Severity | Finding | Raised by | Resolution |
| --- | --- | --- | --- | --- |
| 1 | Blocker | A contract that stays silent holds its second wave open for 3 s. That costs 13 to 25 far strikes, not one | design, catalyst, zoom-out, codebase, comprehension, style | Fix: a few repeated contracts get no waiting time of their own while more strikes wait (`spare`). Costs written again |
| 2 | Blocker | The rule also fires for requests of 12 strikes or fewer and breaks an existing test | readiness | Fix: the only wave of a small expiry marks nothing for a second request |
| 3 | Blocker | `error` null does not prove a quote: IBKR can end a request without prices | codebase, design, catalyst, zoom-out | Fix: a quote is a row with an ask |
| 4 | Major | `frozen` without a price is an answer in the service today, and the rule asked it again | design, catalyst, zoom-out, codebase | Fix: not asked again once IBKR has quoted another contract of the request. Asked again when it was silent before the first quote, because the data type of the silent AAPL contracts is not known |
| 5 | Major | No measurement shows that a second request within seconds works | zoom-out, design, style | Fix: measured, 45 of 45 contracts. Check 8 has limits and a rollback condition |
| 6 | Major | "Ask again at the end" was rejected with a reversed statistic | design, style | Fix: rejected because the case had no time left at the end |
| 7 | Major | "Shorter first wave" was rejected for a reason that the rule removes | catalyst | Fix: reason changed. It stays outside this change |
| 8 | Major | A second `timeout` row can remove the data type of the first | readiness | Fix: the first row stays when it has a data type, unless the second is `frozen` |
| 9 | Major | Log fields, test helper, changed assertions and the request limit per call were not defined | readiness, codebase, zoom-out | Fix: defined in the implementation plan and in the endpoint document |
| 10 | Major | "The page fills missing strikes from other sources" had no evidence | design | Fix: replaced by what the saved page of 2026-12-31 shows |
| 11 | Major | The order ticket waits for the same lock | comprehension, design | Fix: risk explained. The check is advice only |
| 12 | Major | Check 7 could not pass as written, and the install command was missing | codebase, readiness, comprehension, design | Fix: full query and command |
| 13 | Major | "Mark" is ambiguous; the wave definition left out requests with one wave | style, comprehension, structural | Fix: "data type" everywhere; definition completed |
| 14 | Nit | Goal and non-goal, security sentence, units, wording | structural, comprehension, style | Fix |
| 15 | Nit | Name the service in place of the passive "is asked" in all places | style | Declined except in the main rule: the actor is always the service |

## Open tensions and disagreements

- Zoom-out and codebase asked to exclude every `frozen` contract without a price. Catalyst, design and codebase also said that
  this could disable the fix for the reported case. Resolution 4 covers both.

## Stage 8: second zoom-out on the revised plan

`egm-zoom-out`, completed: 0 blockers, 2 major, 2 nits. Its answers: the rule is still the simplest
one, nothing is speculative, and the costs are correct.

| # | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| 16 | Major | Check 8 counted an answer that misses one strike like one that misses 36, so it could order a rollback of a rule that works | Fix: counts answers that miss 12 or more strikes, live only, with the number from before |
| 17 | Major | The measurement used a second complete request, not the next wave of the same request | Fix: listed as not known; check 8 measures it |
| 18 | Nit | "Costs no time" is not true for a wave with only repeated contracts | Fix |
| 19 | Nit | Two start times for the install | Fix: 19:00 |

## After the code: drift check and code review

`egm-codebase-details` compared the plan with the first version of the code: 2 major and 6 nits, all but one in documents. The
plan and the endpoint document are corrected.

Four fresh-context code reviews followed, each of the version that the one before had caused:

| Review | Findings | Note |
| --- | --- | --- |
| 1 | 2 major, 4 minor | It also asked for a special stop rule for refused waves |
| 2 | 4 minor | 22,000 random cases against the baseline: all cases without a silent contract were identical |
| 3 | 2 minor | One came from the special stop rule. The rule is removed; the stop is the one of the baseline again |
| 4 | 1 minor, then 1 minor in its fix, then none | 32,000 random cases, same result as in review 2 |

All points are fixed, and rows 1, 2, 4 and 8 above show the rule as it is now.
