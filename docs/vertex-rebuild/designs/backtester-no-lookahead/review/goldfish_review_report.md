# Review report and decisions

Date: 2026-12-30. Mode: consolidated report with all review rubrics. Reviewers with a fresh context: zoom-out, inventive catalyst, comprehension, design, structural, implementation readiness, codebase details and style. They read the first version of [design.md](../design.md). Equal findings are merged. The lens review before the draft is in [brainstorm_review.md](brainstorm_review.md).

Decision words: **fixed** = the design and the code changed. **Contested** = not changed, with the reason.

| # | Severity | Finding | Raised by | Decision |
| --- | --- | --- | --- | --- |
| 1 | Blocker | The open-file limit is not a seal. A link target carried prices from one run to the next; `ctypes` is built into some Python builds, so native calls worked | design, inventive, structural, readiness, codebase, style | Fixed: a system-call filter that allows 18 calls. Tests for links, native memory reads and shared memory |
| 2 | Blocker | `plan_run` refuses the first bars of every rule with a long average | design, readiness, codebase, inventive | Fixed: copies of the newest bar fill the missing length. All daily golden cases that sealed mode accepts are equal |
| 3 | Blocker | Windows that start and end without a position test another strategy (a 50/200 cross had no trade in 15 of 29 windows) | design | Fixed: the picked decisions form one continuous run |
| 4 | Blocker | Own limits (300 trades, PBO 0.05) conflict with the existing family gate, and the example could never fail or pass | zoom-out, inventive, structural, design, codebase | Fixed: the family gate judges; no new limits |
| 5 | Blocker | `INVALID` was a result and an error at the same time; `INSUFFICIENT` hid `FAIL` | comprehension, style, structural, inventive | Fixed: both removed. A bad request is an error without a report |
| 6 | Blocker | The request, the report and the decision record had no exact form | comprehension, readiness, structural | Fixed: field tables. Constants and missing fields come from the parent |
| 7 | Major | The DSR variance was not defined; 36 similar cases make luck look small (DSR 0.958) | design, readiness, codebase | Fixed: the larger variance of the cases and the earlier trials |
| 8 | Major | PBO is high when all cases are equally good | design, inventive | Fixed in the text: the report shows the neighbour share beside it. The limit belongs to the family gate |
| 9 | Major | The play-forward, the late run and the regimes change no result | zoom-out, comprehension, design, style | Fixed: labelled as information |
| 10 | Major | The play-forward uses the history that picked the case and its full average rise | design | Fixed: called a stress test, and a second set of paths without the rise |
| 11 | Major | "NO EDGE" is the verdict for the options form, not for shares | zoom-out, codebase, structural, inventive | Fixed: compared with the share row at the next open (Sharpe 0.59, DSR 0.39) |
| 12 | Major | A strategy can hold known history in its source | design, structural | Fixed: in the risk table and in every report |
| 13 | Major | Cost profiles: average true range at the window start, and no doubling in Python | codebase, design | Fixed: validation takes a flat cost only |
| 14 | Major | A template language for one user | zoom-out | Fixed: a list of cases |
| 15 | Major | The interpreter start and the import list were incomplete | readiness, codebase, structural | Fixed |
| 16 | Nit | The 21-bar gap and the block-length estimate have no shown need | zoom-out, inventive | Fixed: both removed; the shared optimizer is unchanged |
| 17 | Major | Sealing rule definitions costs time and adds no protection; seal Python source only | zoom-out, inventive | Contested: the complete run stays under 20 minutes. Every number then has the same proof, and `changedByLaterBars` checks the compiler on real data |
| 18 | Major | Split the work into two pull requests | zoom-out | Contested: the validation command is the first user of the seal. They have separate files and tests |
| 19 | Major | Hand-made signals in study code stay unchecked | zoom-out, inventive | Contested for this change: named as a non-goal. A result without a `seal` block has no proof |

## Second round

Two fresh reviewers read the revised design: zoom-out, and a comparison of the document with the code.

| # | Severity | Finding | Decision |
| --- | --- | --- | --- |
| 20 | Major | The gate always says `fail` for share rules, so "must not pass" proves nothing | Fixed: `failed` and `notTested` are separate; a control strategy with a real edge fails no check |
| 21 | Major | A strategy that answers in advance and stops reading blocks the parent for ever | Fixed: a time limit for writing, and an early answer is an error |
| 22 | Major | An unknown variance of earlier trials cancels the DSR penalty | Fixed: the variance is required when the count is above 0 |
| 23 | Major | A second DSR definition went to the gate | Fixed: the gate gets the shared one; the stricter one is information |
| 24 | Major | Gate inputs were missing or called information | Fixed: input table; Calmar ratio and average win to loss are passed too |
| 25 | Major | Bad JSON or missing bars ended with exit status 1; unknown fields of a Python rule were ignored | Fixed: both are input errors |
| 26 | Major | The Overview did not say that study code can still pass its own signals | Fixed |
| 27 | Major | The play-forward is the largest sealed workload and decides nothing | Contested: it answers the question the owner asked for. The measured time is in the design |
| 28 | Nit | Too many settings | Contested: each has a default and one line of code |

## Code review

Fresh reviewers read the code. Fixed before the merge: more than 100 test windows ended with a crash after all runs; bad prices, times, capital and request types are now input errors; a Python case without an entry can be joined with cases that have stops; earlier trials need a variance above 0; a warm-up that is too short for a rule is refused; one case alone has no "neighbours" value; the strategy process ends with its parent; the clock system calls are gone; a bad number or a deeply nested answer is a named error; the reason of an early end is not lost. A last review of the complete change led to six more fixes: pool workers end with the command; the walk-forward test now catches a window that is one bar too long; the numbers that go to the gate are compared with the report; `notTested` has a fixed list; only daily bars and the three daily families are accepted; file and size errors come before the long runs. Named as a limit: two runs can see the same clock.

No finding needed a fact that only the owner has.
