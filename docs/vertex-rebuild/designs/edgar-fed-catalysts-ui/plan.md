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

- **Each read loads on its own.** A failed FOMC read does not hide the calendar, and a failed 10-Q read
  does not hide the 10-K. The two Fed panels share one read.
- **10-K and 10-Q are separate panels.** The newest filing is a 10-Q most of the year, so one panel
  would hide the annual comparison for three quarters.
- **A score needs data to show a number.** `insufficient_data` shows "Not scored". Sections that the
  collector could not read are named above the flags. A low score is neutral, not green.
- **Tone is a term count.** The panel prints the hawkish and dovish counts, because the API counts
  words and does not judge the text.
- **"Found", not "stated".** The collector stores null when its parser finds nothing, so the panels
  never claim that a filing states nothing. An assumed lockup reads "180 days, assumed (none found)",
  and a priced SPAC reads "Runs from the business combination".
- **An IPO without an expiry date is left out of the 90-day list.** The API dates it by its filing day.
- **The offerings name their scope.** The collector looks for offering filings of the tracked stocks only.
  Both offering panels say so in a permanent note, because a stock with only an IPO lockup row looks as if
  it had no offerings. The score panel shows the API's `note`, which says when offerings are not scored
  ([plan](../edgar-dilution-untracked-offerings/plan.md)). The lockups come from recent IPO prospectuses
  of the whole market.
- **XBRL flags name their source.** The API adds the same accounting flags to the 10-K and the 10-Q reply,
  so the text says that they come from the accounting checks and not from the filing's text.
- **Row caps are visible.** Calendar tables show 15 rows, then "Show all". At the 500-row cap of the
  API the panel says that later rows are left out. Changed sentences say "First 25 of N listed".
- **Freshness is the job, not today.** The API's `asOfDate` is the current day, so the calendars say
  "Days counted from" and the score says "Scored on". The panels show when their job last stored rows,
  or that its last run stored none, from `openbb.status`, and the blocked-upstream notice that the Cboe
  panels already use.

## Not in this change

- A meeting picker for older FOMC statements. The API supports it; no one has asked for it.
- Alerts, orders or a trade suggestion from any score. The panels are research context only, and the
  no-shares note of the API is printed under the score.

## Screens (MOCK data)

![MOCK: FOMC changes, projection medians and lockup expiries on /markets](ui-mock-markets.png)

![MOCK: score, red flags and share events on the stock Filings tab](ui-mock-stock.png)

The picture is older than the API's `note`: its score panel still shows the text about 0 points for shelf
and ATM filings, which the page no longer has.

## Rollback

Revert the pull request. Nothing is stored and no migration runs.
