# Review report and decisions

Date: 2026-12-31. Mode: consolidated report with all review rubrics. Reviewers with a fresh context: zoom-out, inventive catalyst, comprehension, design, structure and style, codebase details, and a code reviewer. They read the first version of [design.md](../design.md) and its code. The document has no implementation plan, so there was no readiness review. Equal findings are merged.

Decision words: **fixed** = the design, the guide or the code changed. **Contested** = not changed, with the reason.

| # | Severity | Finding | Raised by | Decision |
| --- | --- | --- | --- | --- |
| 1 | Blocker | A typed `liquidityGateV2` result opens the check, and the gate v2 has no result for any of the seven symbols | zoom-out, design, inventive, structural, codebase | Fixed: the field is removed. The check of `swing-mean-reversion` stays under `notTested` |
| 2 | Blocker | One good spread passes the option check | design | Fixed: `too_few_spreads`, with the number of out-of-sample trades of the family |
| 3 | Blocker | `macro-regime` always fails and `pilot-only` cannot occur, but the guide did not say so | codebase, zoom-out, code | Fixed: a table of what each family can reach |
| 4 | Blocker | The text says that the rule always trades at the open. Stops and targets fill during the day | codebase | Fixed in the guide, the design, the code and the printed limits |
| 5 | Major | The free `capital` can remove refused spreads until the check passes | zoom-out, design, inventive | Fixed: 100,000 dollars, not a setting |
| 6 | Major | Positions that end on their first day have no spread, and the check can still pass | design, inventive | Contested: an account that buys at the close sees that the rule is out, so it has no loss either. `positions.endedOnFirstDay` counts them. `too_few_spreads` fails the check only when fewer spreads remain than the family asks for |
| 7 | Major | The result depends more on the volatility assumption than on the bid/ask cost | design, inventive | Fixed in the text: a table in the design and a printed limit. A new limit for it belongs to the family gate |
| 8 | Major | The test trades SPY options before they were listed | design | Fixed in the text: number and profit of these spreads in the design, and a printed limit. No quote exists for the later years of the test either |
| 9 | Major | The volatility index and the closes are not checked against a source | design, inventive | Contested: the bars of the request have no such check either. The guide and the printed limits say it, and the report has a hash of the input |
| 10 | Major | The command does not count the structures that somebody tried | design, inventive | Contested: only the user knows this number. The guide says that each one is a trial |
| 11 | Major | The design left out the verdict "no edge" of the earlier study | zoom-out, design, inventive | Fixed |
| 12 | Major | The check only needs an average above 0, without a confidence limit | design, inventive | Contested: this is the rule of the family gate. This change does not alter its limits |
| 13 | Major | The Triple RSI example accepts funds with splits but sends no splits | zoom-out, codebase | Fixed: the example accepts SPY only |
| 14 | Major | The tests did not find a wrong day of the volatility index, the rate or the positions, or a lost gap | code | Fixed: ten wrong versions of the code now fail the tests |
| 15 | Major | Terms, goals, sizes, input ranges and the pass rule were missing; no image | comprehension, structural, codebase | Fixed |
| 16 | Major | The API contract of the portal drops the option twin | codebase | Contested for this change: the portal does not send the block. The guide says so |
| 17 | Major | The API compares only a part of the request with the report | codebase | Contested for this change: this is the portal part of pull request 736 |
| 18 | Major | Run the option at the open as a second basis | inventive | Contested: a second price basis without a use in the gate |
| 19 | Nit | The command changed the verdict after the gate | zoom-out | Fixed: a twin with gaps does not go to the gate, so the gate itself fails the check |
| 20 | Nit | Copied constants, one condition without effect, unclear wording, old text in the earlier design | code, codebase, structural | Fixed |
| 21 | Nit | Compare each run with the reference ledger, as the Triple RSI study does | codebase | Contested: a test compares both on 24 positions |

## Second round

A fresh reviewer read the complete diff after these changes: no blocker and no major finding.

| # | Severity | Finding | Decision |
| --- | --- | --- | --- |
| 22 | Nit | The reason of number 6 promised too much | Fixed |
| 23 | Nit | Three wrong versions of the code still passed the tests: the equity behind the 2% limit, a violation of that limit without a liquidity result, and the Sharpe ratio, fall and exposure of the spreads | Fixed: three tests |
