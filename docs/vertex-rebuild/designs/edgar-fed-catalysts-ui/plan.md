# Fed and SEC catalyst panels on the Vertex pages

![Before: four feeds end at the API and MCP. After: /markets and the stock Filings tab show them](before-after.svg)

Card `vertex-edgar-fed-catalysts-ui`, 2026-12-25. `openbb.fomcDiff`, `openbb.secForensicDiff`,
`openbb.ipoLockupCalendar` and `openbb.shortSqueezeDilution` hold live data
([backend plan](../free-edgar-fed-catalysts/plan.md)), but no page read them. This change adds the
pages only: no contract, table, collector or migration changes.

## Acceptance

|Panel|Page|Proof|
|---|---|---|
|FOMC statement changes and projection medians|`/markets`, Macro Curves|`catalyst-panels.test.tsx`, `tests/e2e/edgar-fed-catalysts.spec.ts`|
|IPO lockup expiries (next 90 days), share offerings (last 30 days)|`/markets`, Macro Curves|the same|
|10-K and 10-Q red flags, accounting checks|`/stock/<symbol>?tab=filings`|the same|
|Squeeze and dilution score, the symbol's lockups and offerings|`/stock/<symbol>?tab=filings`|the same|

The browser test reads real rows through oRPC and Postgres and checks that the page never scrolls
sideways at 375, 768, 1024 and 1440 px.

## Decisions

- **Each panel loads on its own.** A failed FOMC read does not hide the calendar.
- **10-K and 10-Q are separate panels.** The newest filing is a 10-Q most of the year, so one panel
  would hide the annual comparison for three quarters.
- **A score needs data to show a number.** `insufficient_data` shows "Not scored". Sections that the
  collector could not read are named above the flags. A low score is neutral, not green.
- **Tone is a term count.** The panel prints the hawkish and dovish counts, because the API counts
  words and does not judge the text.
- **Assumed lockups are marked.** "180 days, assumed (none stated)" is never shown as a fact from the
  prospectus.
- **Row caps are visible.** Calendar tables show 15 rows, then "Show all". At the 500-row cap of the
  API the panel says that later rows are left out. Changed sentences say "First 25 of N listed".
- **Freshness on `/markets`.** The panels show when the job last ran, and the blocked-upstream notice
  that the Cboe panels already use, from the `openbb.status` read that the section already makes.

## Not in this change

- A meeting picker for older FOMC statements. The API supports it; no one has asked for it.
- Alerts, orders or a trade suggestion from any score. The panels are research context only, and the
  no-shares note of the API is printed under the score.

## Screens (MOCK data)

![MOCK: FOMC changes, projection medians and lockup expiries on /markets](ui-mock-markets.png)

![MOCK: score, red flags and share events on the stock Filings tab](ui-mock-stock.png)

## Rollback

Revert the pull request. Nothing is stored and no migration runs.
