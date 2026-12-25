# Review report: accounts without positions

![Before: an empty second account causes a false stale alert. After: margin use is 0% and no message is sent.](flat-accounts.svg)

EGM review of [flat-accounts-plan.md](flat-accounts-plan.md), 2026-12-24. Mode: consolidated report, all rubrics. Seven fresh-context reviewers: zoom out, inventive catalyst, comprehension, design, structure and style, implementation readiness, and a second zoom out after the edits. No blocker, no escalation. Fixed: 15. Contested: 4.

## Fixed

|#|Priority|Finding|Raised by|Change|
|---|---|---|---|---|
|1|Major|A position count makes hours-old values stale at the first trade after a quiet period|zoom out, catalyst, design|The reader sends a time, `noPositionsAsOf`, not a count|
|2|Major|The printed rollback folder holds reader 1.2.0, which has the bug|comprehension, catalyst, structure, readiness|Plan and README name the 1.1.0 folder and the commands|
|3|Major|The live check can pass without testing the new rule|zoom out, design, readiness|The replay moves `summaryAsOf` back 200 minutes; a control without the new field must be stale|
|4|Major|The field path and the null case were not stated|comprehension, structure, readiness|Schemas, mapping, null and mode mismatch are in the plan and in tests|
|5|Major|The API must keep the second position source|design|The reader counts `reqPositions` and the account updates of the main account|
|6|Major|"Live" did not mention the first position list|comprehension|Stated; the reader does not claim "no position" before that list ends|
|7|Major|The stale alert definition and the list of remaining cases were wrong or incomplete|structure|Rewritten|
|8|Major|The release steps were missing|readiness|Step 6 names the merge script, CI and the two deploy guides|
|9|Major|The rollback deadline was at the start of the no-deploy window|second zoom out|Decision at 06:00, finished before 07:00|
|10|Major|A reader-only fix was not discussed|second zoom out|Added to the options not chosen, with the reason|
|11|Minor|An unreadable quantity counted as no position|catalyst, design|It counts as a position; test added|
|12|Minor|The one-account rule has no user|zoom out, catalyst|Removed|
|13|Minor|Limits were incomplete (stopped position feed, one time for all accounts, empty account is a conclusion)|zoom out, design|Added to Limits|
|14|Minor|Code comments on `complete` would become wrong|zoom out, readiness|Updated in the reader, the contract and the API|
|15|Nit|Undefined terms, long sentences, alt text, step order|comprehension, structure, readiness|Rewritten|

## Contested

|Finding|Raised by|Reason|
|---|---|---|
|Wait 20 minutes when the first position opens in an account without any values|catalyst, design|An account needs money before it can hold a position, and IBKR then sends values. Listed as a limit|
|Treat IBKR code 2110 as a lost connection|design|It changes the session rules of the reader for all data, not only the alert. Without positions there is no margin to miss|
|One time per account for the account summary|design|Not caused by this change, and only one account sends values today. Listed as a limit|
|Partial rows of an account without positions need no check|second zoom out|Partial rows are unexpected, and a stale alert is the safe result|
