# Plan review: order ticket merge gate

![Before, the merge gate asks for the owner line only for the position dialog. After, it asks for all five order tickets.](before-after.png)

Eight fresh reviewers read the first version of [plan.md](plan.md): zoom out, inventive catalyst, comprehension, design critic, structure, style, implementation readiness and codebase details. They found no blocker. Each reviewer that recomputed the first counts (169 before, 61 added) confirmed them.

## Findings and answers

|Severity|Finding|Found by|Answer|
|---|---|---|---|
|Major|"Fix" and step 4 named different patterns|7 of 8 reviewers|Fixed: one new pattern; `position-actions` does not move|
|Major|`order-quote-capture` wraps the live send but was listed as display only|zoom out, design critic, codebase details|Fixed: added to the names|
|Major|The drift rule and the verdict of the last server check were outside|design critic, codebase details|Fixed: `gex-wall-drift-rules` and two `jev-verdict` prefixes added|
|Major|The folder test looked for the review hook and missed the go-live draft queue|catalyst, design critic, codebase details|Fixed: the test looks for `confirmToken` in all components|
|Major|Shared files that affect a send were not named|design critic, codebase details|Fixed: named under "Limits"; the merge review must check them|
|Major|`passkey-factor` and `packages/auth/src/types.ts` stay `none`|design critic|Contested: these are shared sign-in files, and the existing tests keep authentication outside this list. Named under "Limits"|
|Major|Test paths, the matching rule and two terms were not exact|comprehension, readiness, style|Fixed: step 1, "Fix" and "Terms"|
|Major|No reason for the paper ticket|zoom out, comprehension, design critic|Fixed: reason added|
|Major|"Migration files match too" was too broad|5 of 8 reviewers|Fixed: named the exception `0110`|
|Nit|Step 3 repeated an existing test|zoom out|Fixed: one check for each file replaces it|
|Nit|No rejected alternative; unclear sentences; no method for the comparison|structure, style, comprehension, readiness|Fixed|

After the fixes, 67 files are added (236 in total).

## Check of the plan against the code

A ninth fresh reviewer compared the plan with the finished code. It confirmed the counts (169, 236, 67 added, 0 removed) and found no code fault. It found six statements to correct in the plan: the paper ticket shares only the structure checks of the final gate, four more shared files belong in the list under "Limits", and four sentences were not exact. All six are fixed.
