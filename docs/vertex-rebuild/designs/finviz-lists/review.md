# Design review: Finviz lists and industry valuation

Fresh-context reviewer, 2026-12-27, on the first version of [design.md](design.md), with six saved sample pages (not in the
repository). 11 findings.

| # | Severity | Finding | Result |
| --- | --- | --- | --- |
| 1 | P1 | One renamed page title would pause all Finviz reads for 24 hours; redirects were not defined | Fixed: title or page data is enough; a redirect inside the screener or groups stops only that page |
| 2 | P2 | HTTP 404 had no defined result | Fixed: `not_covered` for 6 hours, answered as `UNAVAILABLE` or the old copy. Kept as its own problem, not `unreadable`, because the reason text differs and the shared read path has it |
| 3 | P2 | Market cap unit of lists is USD millions | Fixed: conversion stated and tested |
| 4 | P2 | The gap for unusual volume and new highs was overstated | Fixed: the table says that the IBKR scanner stays the first tool |
| 5 | P2 | The industry row forgot the valuation scan and the deep value medians | Fixed; aggregating the scan is now a rejected alternative |
| 6 | P2 | The wider scope did not name its source | Fixed: section Scope; step 1 and the data sources document are updated |
| 7 | P2 | The read time does not show the age of the market data | Fixed: note on each list, date on each analyst action |
| 8 | P2 | A list with too few rows passed as good | Fixed: the row count must be the page size or the total |
| 9 | P2 | Missing analyst actions were silent | Fixed: an upgrade or downgrade list without any action is unreadable; one row without an action says "Not on the Finviz page" |
| 10 | P3 | Wrong arithmetic for the day limit | Fixed |
| 11 | P3 | 17 chart patterns may be too many | Kept: the card names the chart patterns; they share one parser and one control |

## Code review

Fresh-context reviewer, 2026-12-27, on the full diff. No P1. Two P2, four P3.

| # | Severity | Finding | Result |
| --- | --- | --- | --- |
| 1 | P2 | Many rows that share one long text made list parsing quadratic | Fixed: the row limit is checked first, and at most 2000 characters of a text are read; timing test added |
| 2 | P2 | A list page with renamed fields passed as good and replaced the last good copy | Fixed: a core field that no row has makes the page unreadable; one test for each field |
| 3 | P3 | A redirect to a sub-path of the screener paused all reads | Fixed: every path below `/screener` or `/groups` counts as moved |
| 4 | P3 | `finviz.stock` answered `NOT_FOUND` before `STORAGE_ERROR` for a symbol that Finviz cannot have | Fixed: storage first, as before; tested |
| 5 | P3 | Tests without a late answer, a busy view that was left, the exact request and hostile rows | Fixed |
| 6 | P3 | Step 1 still named the port `FinvizStockSource` | Fixed |

Second fresh-context review of the full diff, 2026-12-27: the six findings are fixed. One new P2: test values were copied from a
real Finviz page. Fixed before the first push: all test values are invented, and the branch history was rewritten.
