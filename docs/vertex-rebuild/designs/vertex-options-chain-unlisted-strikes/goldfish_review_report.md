# Goldfish review: listed strikes and quotes from outside the session

Consolidated report of the EGM review of [plan.md](plan.md), 2026-12-28. Six reviewers in fresh contexts: zoom-out,
inventive, comprehension, design, structure and style, code details. No blocker. A separate fresh-context review of the
code found one blocker (finding 1 below), which the design reviewer also found.

## Resolution

| # | Finding | Reviewers | Result |
| --- | --- | --- | --- |
| 1 | The wait for the strike list can use up the 3 s of the first wave: 504 in place of an answer | design, code review | Fixed: 0.25 s margin, test with a budget that runs down |
| 2 | One "frozen" row hides all "live" rows | zoom-out, inventive, design | Fixed: the larger group of rows with a price counts |
| 3 | A missing bid of a live row is shown as "no bid" without proof | zoom-out, design, code review | Fixed: such a row is not used |
| 4 | A read that ends after 09:30 is named "outside the session" | code review | Fixed: counts as busy, the page asks again |
| 5 | Closing quotes read in the evening are dropped after 15 minutes | inventive | Fixed: kept until the next session |
| 6 | No evidence that the 2 s wait helps | zoom-out, inventive, comprehension, structure, design | Measured on 32 expiries: same number of strikes. Kept for short requests and to save messages; the plan says so |
| 7 | A strike added to an expiry stays hidden for up to 24 h | design | Fixed: the list is kept for the New York day only; the risk text is corrected |
| 8 | "Outside the regular session" is wrong for ETF options until 16:15 | design, structure | Fixed: "regular stock session" |
| 9 | Goal 1 is absolute; evidence for problem 2 is missing; list times differ between documents | comprehension, structure, zoom-out, design | Fixed in the text |
| 10 | Rollout, rollback and checks cannot be run as written; `/dom` needs the newer web app | code details, structure, comprehension | Fixed |
| 11 | File list without tests; undefined terms; headings | code details, structure, comprehension | Fixed |
| 12 | Contract records can delay the ES and NQ streams | design | Added as a risk and to check 3 |

A second code review of commit `734aa4990` had no blocker. Its three findings are fixed: kept closing quotes are merged by
contract, they also stand in for an empty or failed read, and a request that crosses midnight keeps its strike list.

A third code review of commit `c1bfb8140` had no blocker. Fixed: kept closing quotes also stand in while IBKR is busy, and
the page asks again after 60 s when the newest read was not complete. Not changed: a few kept closing quotes hide a fuller
set of quotes from before the open. A true closing quote goes first; the other strikes show the stored or Yahoo quote.

A fourth code review of commit `3e6841e48` had no blocker. Fixed: every read that ends after the next open makes the page
ask again, with a test that fails without this check. Not changed: a request that waits 17 s for the read of another
request answers "loading"; the page then asks again.

A fifth code review of commit `4664f4a69` had no blocker. Fixed: the chain that the API read just before the open is no longer
served after it, so the page really gets the live quotes when it asks again.

## Contested

| Finding | Reviewer | Reason |
| --- | --- | --- |
| Use one blocking lookup | zoom-out | A list that comes late is normal when a user opens expiries one after another; row added to the alternatives |
| Share finished lists between the two IBKR connections, or keep the old list while a new one loads | inventive, design | Saves one lookup per expiry and day; adds state shared between connections |
| Let the page ask again by itself | inventive | Up to 121 more requests on the shared gateway per view; a reload does the same |
| Tag each row by its own mark | zoom-out, design | One table with two times and two model times; the mixed state lasts minutes |
