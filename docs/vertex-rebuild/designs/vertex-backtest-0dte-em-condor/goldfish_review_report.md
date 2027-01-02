# Design review: same-day SPX condor at the expected move

Eight fresh-context reviewers read the first version of [design.md](./design.md) on 2027-01-02, before any profit or loss was calculated. Mode: consolidated report with all rubrics. Every proposed fix was accepted under the standing rule "Auto accept" of 2026-11-13. No finding needed a fact that only the owner has.

| # | Level | Finding | Reviewers | Decision |
| --- | --- | --- | --- | --- |
| 1 | Blocker | Any of 32 variants could pass on 2026, so 2026 would choose and check | Comprehension, Zoom out, Catalyst, Design, Style, Readiness | Fixed. Two decision variants, and all conditions on the same one. |
| 2 | Blocker | "Does not work" was also the answer for weak evidence | Six reviewers | Fixed. It now needs a 2026 average of $0 or less for both decision variants. |
| 3 | Blocker | A wing without a quote at the entry was bought for an invented $0.05 | Design, Readiness, Codebase, Catalyst | Fixed in the code and the design, with a test. No trade on that day. |
| 4 | Blocker | A position without a price at 15:45 disappeared from the results | Design, Readiness, Codebase, Comprehension | Fixed. It goes to the cash settlement and is counted. |
| 5 | Blocker | The 0DTE profile cannot pass with 128 variants, and its role was unclear | Six reviewers | Fixed. The profile is information. A table names each item. |
| 6 | Blocker | No script downloaded the VIX | Readiness, Codebase | Fixed in `fetch.py`. |
| 7 | Major | An old quote could create a false profit exit | Design, Catalyst | Fixed in the code and the design, with a test. |
| 8 | Major | The text and the code had different orders for missing quotes | Five reviewers | Fixed. One ordered list, and the code follows it. |
| 9 | Major | The account-size condition could never fail | Five reviewers | Fixed at $100,000. |
| 10 | Major | The quote rules were outside the freeze | Zoom out, Catalyst | Fixed. Sections 2 to 6 are frozen. |
| 11 | Major | Comparison runs were missing from the variant list | Comprehension, Structural, Readiness | Fixed. Listed as information. |
| 12 | Major | The window for rare strikes uses later trading activity | Catalyst, Design, Comprehension | Stated in the design. It changes how many quotes are seen, not their prices. |
| 13 | Major | Reusable functions were not named | Zoom out, Codebase | Fixed. |
| 14 | Major | Missing CI line, early closes guessed from missing bars, missing risk table | Codebase, Structural | Fixed. |
| 15 | Major | Five-minute marks can help variants with a loss rule | Catalyst | Contested in part. One-minute quotes near the strikes need about twice the download. The bias is stated, and the primary variant has no loss exit. |
| 16 | Major | The 96 checks decide nothing | Zoom out | Contested. The card asks for every variant. They cannot earn the verdict. |
| 17 | Nit | Two counts of knowledge bases were wrong; some terms had no definition; wording | Five reviewers | Fixed. |

Counts: 15 fixed or stated, 2 contested in full or in part, 0 escalated.
