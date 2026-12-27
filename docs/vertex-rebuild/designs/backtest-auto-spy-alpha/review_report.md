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

## Review of the code

A second fresh-context reviewer read the full diff at `6a34031c`. Verdict: one P2 finding to fix before the merge.

| # | Finding | Severity | Decision |
| --- | --- | --- | --- |
| 1 | Equity stamped in the New York evening is the next day in UTC, so the first SPY close was not loaded and read as missing | P2 | Fixed, with a test whose store applies the date range |
| 2 | 19:00 New York is midnight UTC in winter only, so such a series moved by one day | P3 | Fixed: a series that mixes dates and times gives no alpha |
| 3 | The documents described the 90% rule wrongly | P3 | Fixed |
| 4 | No detail test for a failing or empty store | P3 | Fixed |
| 5 | The MCP tool descriptions do not name the new field | P3 | Declined: a changed tool list makes the recorded evals stale (`packages/api/src/server/mcp.ts`), and the field names itself in the answer |
| 6 | The fix of finding 1 left one branch without a test | P2 | Fixed: the branch is gone, and a detail test covers equity marked at the open |

CI then found one more effect: the new field changed the answer of the agent tool `backtest_runs_get`, so three recorded evals (H4.1 to H4.3) were stale. The tool now leaves the field out.

A third fresh-context reviewer read the full diff at `4df7cd8c` against the base. Verdict: correct, no P0 to P2 findings.

| # | Finding | Severity | Decision |
| --- | --- | --- | --- |
| 1 | An agent that stamps the close of a day at the next midnight, on every calendar day, is compared one day late and gets a false alpha | P3, suspicion | Answered on the panel: a midnight value counts as the close of that date. No producer in the repository stamps this way, and after parsing a midnight time and a date are the same number. |

PR #720 moved `loadBenchmark` to `packages/api/src/server/benchmark-prices.ts` at the same time. The merge keeps that one copy; `market-benchmark.ts` only holds `loadRunMarketEdge`.
