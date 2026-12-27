# Finviz step 2: ready-made lists and industry valuation

Author: Vertex agent (card `vertex-finviz-lists-groups`). Date: 2026-12-27. Review: [review.md](review.md).
Step 1, the stock detail and the request gate: [finviz-source](../finviz-source/design.md).

## The problem

The owner uses two more Finviz pages before he looks at one stock: the ready-made lists, and the table that compares the
valuation of industries. Vertex has step 1 (one symbol) but not these.

| Finviz part | What Vertex shows today | Gap |
| --- | --- | --- |
| Upgrades, downgrades | Analyst actions of one symbol, after the owner chose the symbol | The market-wide list, with the count |
| Unusual volume | IBKR scanner on `/pick-lists` (`HOT_BY_VOLUME`: up to 50 names, price from 10 USD, volume from 1 million) | Only the Finviz count and its first 5 names, small companies included. The scanner stays the first tool |
| New highs | IBKR scanner (`HIGH_VS_52W_HL`: price from 15 USD, near or above the high); 52-week screen of one universe | The count of new highs in the whole market, and the first 5 names |
| Chart patterns | Nothing | All |
| Industry valuation | Rotation matrix and sector rotation: performance. Valuation scan on `/valuation-screen`: P/S, P/B, debt and margin of each stock. Deep value: median EV/sales of an industry | One table with P/E, forward P/E, PEG, P/S, P/B, P/C, P/FCF and growth of each industry |

## Overview

Add one operator page, **Finviz lists** (`/finviz`, in the sidebar entry "Stock screens"). It has six views: Upgrades,
Downgrades, Unusual volume, New highs, Chart patterns (one of 17) and Industry valuation. A view reads one public Finviz
page when an operator opens it, through the gate of step 1.

```text
/finviz view ── finviz.list or finviz.industries ─┐
/stock tab ──── finviz.stock ─────────────────────┴─ stored copy fresh? ── yes ── show
                                                           │ no
                                        one gate row finviz_page (one read at a time, 200 a day, pauses)
                                                           │
                                                   source port ── parser ── store ── show
```

## Scope

Step 1 left out screener lists and groups. The card `vertex-finviz-lists-groups` is step 2 of the same free-page reader; it
names these lists, the chart patterns and the industry table. This design replaces the words "screener" and "groups" in the
non-goals of step 1 for these addresses only. The decision on the paid Finviz Elite plan stays open with the owner.

## Rules of the source (checked 2026-12-27)

- `robots.txt` disallows `/screener/stocks?*` and allows 35 named preset addresses, such as
  `/screener/stocks?v=340&s=n_upgrades`. It has no rule against `/groups`.
- The reader requests exactly these addresses: 4 lists, 17 chart patterns and `/groups?g=industry&v=120&o=name`. No
  other filter, sort order, view or page number is added. A test holds the full set.
- A preset page gives its first 5 names (12 for a chart pattern) and the total count. More names need other pages, which
  are not in the named set. The page says "5 of 100" and links to the full list on Finviz.
- The licence, access and refusal rules of step 1 apply without a change: personal use, operator and agent viewer
  sessions only, no guest, no API key, no way around a refusal.

## Goals

1. An operator sees each list and the industry table in Vertex, with source, read time and total count.
2. Finviz gets no more than step 1 allows: one gate, one day count and one pause for all Finviz reads.
3. A page that Finviz changed is not shown as an empty list. It stops only itself, not the other Finviz pages.

## Non-goals

- No custom screens, no further pages of a list, no other presets, no sector or country groups.
- No collection job, no history, no alert. No use as an input of a score, a pick list, an order, a size or a risk setting.
- No change of the IBKR scanner, the pick lists or the rotation matrix.

## Technical plan

### Contract

- `finviz.list`, GET `/finviz/list?list=<id>`: `list`, `detail` (`total`, `rows`), and `fetchedAt`, `sourceLabel`,
  `staleReason`, `url` as in `finviz.stock`. A row has ticker, name, industry, country, exchange, market cap, price, change
  (percent), volume, average volume and analyst actions. A value that the page does not have is null. Market cap is in USD:
  the list page gives USD millions (`12.5`) and the chart page text (`1.25B`). Average volume can have a fraction.
- `finviz.industries`, GET `/finviz/industries`: `detail.rows` with the 14 columns of the page, plus the same four fields.
- Both use `requireOperator` and the errors `BUSY`, `STORAGE_ERROR` and `UNAVAILABLE` of step 1. There is no `NOT_FOUND`: HTTP
  404 for one of these fixed addresses is stored as `not_covered` for 6 hours and gives the old copy or `UNAVAILABLE`.

### Parsing

| Page | Where the data is | Checks |
| --- | --- | --- |
| List | The JSON of the script with `data-ssr-props`: `data.rows`, `data.totalCount`, `blocks.ratings` | `screenerType` is `stocks`; the signal in its `url` is the requested one; the number of rows is the page size, or the total when that is smaller; name, price, change and volume (chart pattern: name and industry) are in at least one row, and market cap on a full page; an upgrade or downgrade list has at least one analyst action with a date and a firm or rating |
| Chart pattern | The same JSON: `charts.charts` (`ticker`, `boxoverHtml`: name, industry, country, market cap) and `charts.totalCount`. It has no price | The same |
| Industries | The table with the 15 known headers, read by header text | All headers are there; each value is a number with an optional `K`, `M`, `B`, `T` or `%`, or `-`; from 100 to 200 rows |

- **Other page:** the page has neither the title of the screener (or of the group page) nor its data. This is a refusal,
  as in step 1: all reads pause for 24 hours. A bot check or a login page looks like this.
- **Unreadable:** it is the right page, but a check fails or one row has no valid ticker. A redirect inside `/screener` or
  `/groups` counts as this too, and is not followed; every other redirect is a refusal. Only this page stops, for 1 hour. The last good
  copy stays.
- **Empty list:** the total is 0 and there are no rows. This is a good answer ("This Finviz list has no names now").
  On Sunday 2026-12-27, Upgrades was empty and Downgrades still had the actions of 24 December.

Every step takes linear time on a page of 2 MiB.

### Stored copy

Table `finviz_page_snapshots`: the columns and rules of `finviz_stock_snapshots` with the key `page` (`list/upgrades`,
`groups/industry`). A list is fresh for 1 hour, because it changes during the day; the industry table for 6 hours.
Freshness alone does not hold the day limit (21 lists x 24 hours is 504 reads): the gate does.

### Shared read path

The read path of `finviz.stock` (stored copy, gate, read, store, release, failure text) moves to one function that takes a
*document*: how to find, read and store it, its schema and how long it is fresh. The three procedures give it their document,
so the rules of the gate exist once. The behaviour of `finviz.stock` does not change; its tests stay.

The port `FinvizStockSource` becomes `FinvizSource` and gets `readList(list)` and `readIndustries()`. In the web app, the
source line, the "Try again" row and the busy loop of the stock tab move to one component that the new page also uses.

### Page

Buttons select the view, and Chart patterns has a select control for the pattern. The address keeps the view (`?view=unusual_volume`,
`?view=channel_up`, `?view=industries`); an unknown value opens Upgrades. Each ticker links to its stock page. The industry
table sorts by each column in the browser, without a new request. Tables scroll inside their panel at 375 px. A list says that its
prices and volume are from the last session that Finviz has, because the read time does not show this on a day without trading. Each
analyst action shows its date.

## Risks

- **Few names per list.** 5 or 12 of the total, in the order of Finviz. The count and the link make this visible. The full
  list needs Finviz Elite, an owner decision that is open since step 1.
- **The layout changes.** The checks reject the page, the last good copy stays, and the view says so.
- **More reads for one day limit.** Opening all 22 views each hour for 10 hours uses it up. The stock tab then shows stored copies until
  midnight. This is accepted: the limit protects the source, and one operator does not do this.

## Alternatives considered

- **Read further pages of a list.** The `Allow` rule is a prefix, so `&r=6` would match it. The rule names the first page
  only, and up to 40 requests for one list is a bulk read. Rejected.
- **Put the lists on `/pick-lists` and the table on `/valuation-screen`.** These pages feed watchlists and use governed sources.
  Personal-use data stays apart, on one page.
- **Compute industry medians from the valuation scan.** The scan has P/S and P/B but no P/E, forward P/E, PEG or growth estimates.
  Rejected for this table; it stays the first source for P/S and P/B of one stock.
- **A second gate for the lists.** Finviz sees one reader; two gates could send two requests at once.
- **Read the visible HTML of a list.** The JSON has the numbers without rounding, and the price, which the HTML does not have.
