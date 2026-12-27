# Review record: Finviz stock detail

Eight fresh-context reviewers read version 1 of [design.md](design.md) on 2026-12-27 (consolidated mode). Many findings
came from several reviewers; this table merges them.

| Finding | Priority | Result |
| --- | --- | --- |
| A waiting read could start after Finviz refused | Major | Fixed: one lease instead of a queue of slots; the wait starts again from the stored copy |
| One odd page paused every symbol | Major | Fixed: `unreadable` and `not_covered` belong to the symbol; only refusals and failures of the source pause all |
| A bot check and a changed layout could not be told apart | Major | Fixed: a page without the ticker heading is a refusal |
| An unread optional part was shown as "not on the page" | Major | Fixed: `unreadParts` |
| The access text did not match the code (viewer list, API keys) | Blocker | Fixed: text corrected; viewers have a lower day limit |
| One gate row would also have blocked Elite | Major | Fixed: one gate row per source |
| The Elite promise was not proved | Major | Fixed: goal 4 reworded, the unused source value removed |
| The problem statement left out the data that Vertex has | Major | Fixed: coverage table and an alternative |
| Earlier decisions against Finviz were not named | Major | Fixed: "Rules of the source" |
| No parser locators, tables or method list | Blocker | Fixed: parsing table, columns, method names |
| Missing files, phases and grants | Major | Fixed: four phases with exact files |
| A 404 erased the last good copy | Nit | Fixed: the payload stays |
| Drop insider trades, because the Filings tab has SEC data | Major | Contested: the owner asked for the complete Finviz view; SEC stays the first source |
| Use an in-process gate | Major | Contested: the day count and the pause need Postgres, and the lease uses the same row |
| Typed error data for the next try time | Major | Contested: the message carries the time, and the tab shows the message |
| Viewers read stored copies only | Major | Contested: live page checks need one read; the lower day limit protects the owner's reads |
| Hide prices older than the live price | Nit | Contested: the source line shows the age |
| Second review: a request that waits for the lease holds a database slot | Major | Fixed: the server answers `BUSY` and the tab asks again |
| Second review: errors had no way out | Major | Fixed: "Try again" |
| Second review: a late release could end the lease of another read | Nit | Fixed: the release names its lease |
| Second review: short interest and four ratios are in Vertex already | Major | Fixed: coverage table |
| Second review: a page without the heading can pause all again for the same symbol | Major | Contested: unknown tickers answer 404, so such a page is not specific to a symbol |
| Pause until a person resumes after two refusals | Nit | Contested: one request per day is a low rate, and `paused_until` can be set by hand |

## Code review

A fresh-context reviewer read the full diff: no P0 or P1, six P2, six P3. All are fixed with tests: the pause survives a
failed database write, parsing is linear on hostile pages, a closed tab stops asking, the pause must be a finite time,
text that Postgres cannot store is removed, and the lease outlasts a read on a slow database.

Two more full reviews followed. They found test values that matched a real page (replaced, and removed from the commits before the
first push), a type error, and four small defects of the tab and the parser. All are fixed, with tests where a test applies.
