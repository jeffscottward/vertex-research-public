# Review of the plan: consolidated report and resolution

2026-12-25. Eight fresh-context reviewers read [plan.md](plan.md) (first version) and copies of the source files at
`0adb4f5382226cddd876158389623d5dfafe2b16`: zoom-out, inventive catalyst, comprehension, design critic, structural,
style, implementation readiness, codebase details. Mode: consolidated report with all review rubrics (standing owner
choice). Resolve gate: auto accept (standing owner choice).

![Before and after](before-after.png)

Result: 17 consolidated findings. 15 fixed in the plan, 1 fixed in part, 1 declined. None escalated.

| # | Severity | Finding | Raised by | Resolution |
| --- | --- | --- | --- | --- |
| 1 | Blocker | The service publishes a missing bid, the API drops the row, the example counts it. An old bid would then fill the cell | all 8 | Fixed: an ask without a bid counts, the page shows "no bid", no older source fills it |
| 2 | Blocker | No alternatives section, no goals | design, structural, style | Fixed: both sections added |
| 3 | Blocker | No phases, exact files or tests | readiness, codebase details, style | Fixed: three phases with files and tests |
| 4 | Blocker | `closingQuotes` has no schema and no list of cases | readiness, codebase details, comprehension | Fixed: table of cases |
| 5 | Major | Changing the expiry while a request runs loses the closing quotes (429 busy, one try) | zoom-out, catalyst, design, comprehension, readiness | Fixed: busy means pending; the page asks again, at most 5 times; simultaneous reads are shared |
| 6 | Major | A partial answer can be kept for 15 minutes | catalyst, design, comprehension, codebase details, style | Fixed: `complete` from the service; a partial answer is kept 60 s |
| 7 | Major | The "not subscribed" memo is shared: a refused frozen request stops live requests for 15 minutes | zoom-out, design, comprehension, readiness, codebase details | Fixed: one memo per type, with a test |
| 8 | Major | The session date is stated as fact, but IBKR sends no quote time | 6 reviewers | Fixed: the page says that IBKR sends no quote time; check on 2026-12-28 with an action on failure |
| 9 | Major | The plan reverses an earlier rule without saying so | zoom-out, design, structural, comprehension, style | Fixed: design 1 names the rule and why it stays for client id 77 |
| 10 | Major | The stream check proves little while CME is closed | zoom-out, design | Fixed in part: the check today covers subscriptions and errors; the check with trading futures is on 2026-12-27 |
| 11 | Major | Client id 79 in use holds the lock for 10 s; no cooldown | design, codebase details, catalyst | Fixed: 4 s handshake limit. No cooldown: live quotes are not asked while the market is closed |
| 12 | Major | Merge order and the text of the stored quotes are not defined | readiness, codebase details | Fixed: both orders written; `storedQuotes` is left out when no stored quote is shown |
| 13 | Major | Page behavior on failure, the expected move and the side panel are missing | readiness, codebase details, comprehension, design | Fixed: design 3 and phase 3 |
| 14 | Major | Closing quotes only fill contracts that another source lists | zoom-out, design, codebase details | Fixed as a stated limit under non-goals. Reason: a contract without IV can become the at-the-money row and hide the IV beside it |
| 15 | Major | Reuse the tag and field of the stored quotes | zoom-out | Declined: the task asks for a closing label with its date; a stored quote can be from hours before the close. The snapshot type and the model code are reused |
| 16 | Nit | The model time is 15 minutes early for options that trade until 16:15 | design, catalyst, zoom-out | Fixed: stated; the page shows only the date |
| 17 | Nit | An older service is asked twice after HTTP 400; wording; index options | readiness, codebase details, style, structural | Fixed |

## Second zoom-out review of the revised plan

| # | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| Z1 | Major | The page would lose the expected move of the server when only closing quotes are past | Fixed: design 3, with a page test |
| Z2 | Major | "No bid" rests on 20 contracts | Fixed: measured on 296 contracts. 1 of 40 rows without a bid was in the money: such a row is now not used |
| Z3 | Major | The checks of 2026-12-27 and 2026-12-28 are not acceptance criteria | Fixed: acceptance checks 4 and 5, each with an action |
| Z4 | Nit | Two cache times add little | Contested: with the ask-only rule most answers are complete, and a partial one misses strikes that a second read can give |
| Z5 | Nit | The closing request runs on tabs without the chain | Fixed: only on the Chart and Options chain tabs |

## Code reviews and drift check

Two code reviews with fresh context before the last fixes: 1 Major (a silent gateway could hold the option lock) and 11
Minor findings, all fixed, each with a test. Drift check of [plan.md](plan.md) against the code: the plan was corrected
where a fix changed the design (time limits of the second session, order of the quotes, at the money from the closing
quotes, "still trading" is pending). No open drift.
