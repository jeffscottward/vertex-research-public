# Review Report: Backtest Detail Compares a Run with SPY

Date: 2026-12-26. One fresh-context reviewer read the plan and the code it names. The EGM plugin is not installed in the cloud sandbox of this job, so a general review agent did the review instead of the EGM reviewers. First verdict: not ready. The plan was changed before the code was finished.

| # | Finding | Severity | Decision |
| --- | --- | --- | --- |
| 1 | An agent result that counts dividends gets a false alpha against SPY closes without dividends | P1 | Partly accepted. The panel says that such an alpha reads too high and shows no pass label. A second regression with dividend-adjusted closes is not added: the task asks for the stored closes and the formula of Portfolio Combos, and the source of agent equity is not known. |
| 2 | The 10% limit does not work when SPY has the gaps | P1 | Accepted: `benchmark-gaps`. Days outside the first and last close only shorten the comparison. |
| 3 | One fixed time of day is not always the close | P1 | Accepted: only dates, New York midnight and times from the NYSE close on |
| 4 | Always compare with SPY, also when the agent sent a benchmark | P2 | Declined. The task limits the comparison to runs without a benchmark. The title is now exact. |
| 5 | The label of Portfolio Combos can differ from the detail page | P2 | Accepted in the plan and on the panel |
| 6 | `different-dates` hides several causes | P2 | Accepted: own reasons and texts for gaps, intraday equity and closed days |
| 7 | An empty equity curve reads as a storage failure | P2 | Accepted: `no-equity` |
| 8 | The list of dates has no limit; the calendar starts in 1998 | P3 | Accepted: at most 20 gaps with a total; the calendar limit is documented |
