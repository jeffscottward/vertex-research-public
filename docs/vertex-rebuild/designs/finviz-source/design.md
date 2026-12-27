# Finviz as a research source: stock detail first

Author: Vertex agent (card `vertex-finviz-source`). Date: 2026-12-27. Review: [review.md](review.md).

## The problem

The owner checks a stock on Finviz before he makes a choice about a position. Vertex has links to Finviz but none of
its data, so he must leave Vertex to see the fundamentals grid, peers and analyst actions of one stock in one view.

| Finviz part | What Vertex has today | Gap |
| --- | --- | --- |
| Grid of about 80 fields | Prices, bars; FINRA short interest (Filings tab); price to sales, price to book, long-term debt to equity and net margin (valuation screen); SEC revenue, EPS and shares in the API (no page) | The other ratios and margins, growth, estimates, ownership, short percent of float |
| Peers, ETFs that hold the stock | Nothing | All |
| Analyst actions and mean target | Nothing | All |
| Managers and funds with percent owned | Tracked 13F filers only (Filings tab) | The largest holders |
| Insider trades | SEC Form 4 (Filings tab) | None: SEC stays the first source; the tab shows the Finviz list so that the view is complete |
| EPS and sales by year and quarter | SEC values in the API (no page) | A chart |

## Overview

Add a **Finviz** tab to the stock page (`/stock/<SYMBOL>`). When an operator opens the tab, the server reads one public
Finviz page for that symbol, stores the parsed fields in Postgres, and shows them with the source and the read time. For
6 hours, the stored copy is used without a new request.

```text
Finviz tab ── finviz.stock ── stored copy under 6 h? ── yes ── show
                                     │ no
                                     ▼
                       request gate (Postgres) ── free ── source port ── free page adapter ── store ── show
                                     │ paused or day limit                       │ refused or failed
                                     ▼                                          ▼
                              stored copy with its age and the reason, or only the reason
                              (busy: the tab asks again)
```

## Rules of the source (checked 2026-12-27)

- `https://finviz.com/robots.txt` allows `/stock?t=<SYMBOL>` for every agent. It disallows `/export`,
  `/search`, `/image`, `/chart` (not `/charts`) and custom screener queries (`/screener?*`); only named
  preset lists such as `ta_topgainers` are allowed.
- No terms-of-use page was found: `/terms`, `/tos` and `/terms-of-use` answer 404, and the pages and help
  centre link none. No text that forbids automated reading was found. Absence of a rule is not a permission.
- The help centre (API usage limits, API FAQ) says: "Finviz data is licensed for personal use.
  Redistribution, reselling, or republishing Finviz data to third parties is not permitted."
- Owner decision 2026-12-27 (owner Discord message, private): build the free-page reader first; decide on the paid
  Finviz Elite plan after he sees it work.
- Earlier Vertex decisions against Finviz stay for their features: the valuation screen
  ([design](../valuation-screen/design.md)) and the rotation-matrix collector do not read Finviz. The 2026-12-27
  decision permits only this on-demand reader for operators.

## Goals

1. An operator sees the Finviz detail of one symbol inside Vertex, with source and read time.
2. Finviz gets few requests: only on demand, one at a time, at least 3 seconds apart, at most 200 per New York day.
3. After a refusal, the reader pauses for all symbols. It does not try another way to get the page.
4. Another adapter (Finviz Elite) can use the same port, gate, table and page. The parts that Elite supplies are checked
   when it is chosen; a part that a source does not have is shown as empty.

## Non-goals

- No screener, market map, groups or calendars. No bulk read of many symbols. (Step 2 adds named lists and the industry table:
  [finviz-lists](../finviz-lists/design.md).)
- No Elite account, token, login or cookie.
- No news headlines and no price bars (Vertex has them), no images or logos.
- No price-correlation list: the free page does not have it.
- No use as an input of a score, an alert, an order, a size or a risk setting.
- No history: a new read replaces the old one.

## Technical plan

### Access

`finviz.stock` uses `requireOperator`. It admits the operator list (`VERTEX_OPERATOR_EMAILS`) and, for a GET, the separate
read-only agent viewer list (`VERTEX_AGENT_VIEWER_EMAILS`), which exists to check pages for the owner. Guests are
refused, because the procedure is not on the guest list. All API keys are refused, because it is not on the API key list of
`handler.ts`. A viewer can start a read only while fewer than 50 reads were made that day, so page checks cannot use up
the owner's 200. The stock page shows the tab only to an operator or viewer session.

### Reading

One GET of `https://finviz.com/stock?t=<TICKER>` with the fixed user agent
`VertexResearch/1.0 (personal research reader)`, no cookies, a 10 second limit and a 2 MiB limit. Redirects are not followed.
A dot in a share class becomes a dash (`BRK.B` is `BRK-B` at Finviz).

### Parsing

A pure function reads the page. The grid is read by its labels, not from a fixed list, because a stock page (84 cells)
and an ETF page (72 cells) differ and Finviz adds cells. Grid values stay text as Finviz shows them. Extra items above
a limit are dropped. The page is untrusted and parsing blocks the process, so every step takes linear time: a test
reads 2 MiB of repeated broken markup of each kind.

| Part | Where on the page | Limit |
| --- | --- | --- |
| Ticker | `h1.js-recent-quote-ticker[data-ticker]` | |
| Name, tags (sector, industry, country, size, exchange) | `h2.quote-header_ticker-wrapper_company`, `a.quote-header_category` | 8 tags |
| Fields: label, explanation, value | `td[data-boxover-html]` with `div.snapshot-td-label`, and the next `td`; cells with the same label and explanation (ETF `Tags`) are joined | 120 |
| Peers, held by | the `t=` list in the `Peers` and `Held by` links | 20 each |
| EPS, sales (USD millions), shares (millions) | JSON `fa-init-data-0`: `annual.values` and `quarterly.values`, three lists of `{name, value}` | newest 12 points each |
| Managers, funds, percent owned | JSON `institutional-ownership-init-data-0` | 10 each |
| Analyst actions | table with headers `Date`, `Action`, `Analyst` | 20 |
| Insider trades | table with headers `Insider Trading`, `Relationship` | 20 |

The result is one of three:

- **Not a stock page:** there is no ticker heading. A bot check, a login page and a notice all look like this.
- **Unreadable:** the heading is there, but the page names another ticker, or has no company name, no `Price` or under 40
  different fields.
- **Detail.** When the marker of an optional part is on the page but the part gives no rows, its name goes into
  `unreadParts` and the tab says "Could not be read". A part with no marker is "Not on the Finviz page".

Text is stripped of markup and of characters that Postgres cannot store, and the only links kept are `https://www.sec.gov/` addresses.

### Stored copy

Table `finviz_stock_snapshots`, one row per Finviz ticker: `payload` (jsonb, null until a read succeeds), `fetched_at`,
`source`, `checked_at`, and `problem` (null, `not_covered` or `unreadable`). A copy is *fresh* for 6 hours. A problem
keeps the last good payload and stops new reads of that symbol: 6 hours for `not_covered` (HTTP 404), 1 hour for
`unreadable`. The payload is checked against the contract schema when it is read; one with an older shape or from another source counts
as missing.

### Request gate

Table `finviz_request_gate`, one row per source: `lease_until`, `paused_until`, `pause_reason`, `day`, `day_count`.
One read runs at a time. To start, a request takes the lease in one short transaction with a row lock. The lease lasts 30
seconds, which covers a 10 second read and a slow database; when the read ends it is set to 3 seconds later. While the lease is taken, the server answers `BUSY` at
once, and the tab asks again every 3 seconds, at most 5 times. The server never waits for the lease, because a waiting
request would hold one of the few database slots of the app; a read itself holds one for at most 10 seconds. The result is
stored before the lease ends, so two requests for one symbol need one read. A release changes the lease only when it is still
its own. Only a granted lease counts for the day. A new pause never shortens a longer one. When Postgres cannot store a
pause, the process keeps it in memory. No database transaction is open during a read. An operator can stop the reader
without a deploy, and must set `paused_until` to null after a parser fix is deployed:

```sql
insert into finviz_request_gate (source, lease_until, paused_until, pause_reason, day, day_count)
values ('finviz_page', now(), now() + interval '10 years', 'Stopped by an operator', current_date, 0)
on conflict (source) do update set paused_until = excluded.paused_until, pause_reason = excluded.pause_reason;
```

The in-process `provider-gate` machine (ADR-018) does not fit: a restart would forget a 24 hour pause.

### Refusals and failures

| Result | Effect |
| --- | --- |
| HTTP 429 | Pause all: `Retry-After` seconds, at least 1 hour, at most 24 hours |
| HTTP 401, 403, 451; not a stock page; a redirect outside `finviz.com/stock` | Pause all for 24 hours |
| Timeout, no connection, HTTP 5xx, any other status | Pause all for 10 minutes |
| HTTP 404 | Symbol `not_covered` |
| Unreadable; body over the limit; a redirect inside `finviz.com/stock` | Symbol `unreadable` |
| Day limit (200, or 50 for a viewer) | No read until midnight in New York |
| Another read is running | `BUSY`; the tab asks again |

An unknown ticker gives HTTP 404 (checked 2026-12-27), so a page without the ticker heading is not a normal answer for one
symbol. A symbol that is too long for Finviz is `NOT_FOUND` without a request; the input schema refuses `^`.

With a stored payload the tab shows it with its age and the reason. Without one it shows the reason with the time of the
next try (`UNAVAILABLE`), or "Finviz has no page for this symbol" (`NOT_FOUND`).

### Port

`FinvizSource` has `id`, `label` and `read(ticker)` (step 2 adds `readList` and `readIndustries`: [finviz-lists](../finviz-lists/design.md)). `read` returns `detail`, `not_covered`, `unreadable`, or a
refusal with a reason and a pause length. The output carries the label, so the page does not know the adapter.

### Tab

A source line (source, read time, age, link to the Finviz page, "Research only"); the fields in sections; peers and held-by
ETFs as links to their stock pages; EPS and sales charts; holders; analyst actions; insider trades. A label with no known
section goes to Other, so a new Finviz field is visible without a code change. An error and an old copy have a "Try again"
control; the gate limits what it can cause. The last answer stays on the page while a new one loads. A closed tab stops
asking. Tables scroll inside their panel at 375 px.

## Risks

- **The layout changes.** The checks reject the page or name the unread part; the last good payload stays. Tests use synthetic
  pages, so they cannot detect a change on the live site: the tab reports it.
- **Finviz blocks the server.** The reader pauses for 24 hours and says so. The next step is the Elite decision.
- **Data licence.** Only operator and agent viewer sessions can read the data. The public repository has only synthetic
  test values.
- **Untrusted page.** Markup is stripped, links are limited to `www.sec.gov`, the body is limited to 2 MiB.
- **Old market values.** `Price` and performance can be 6 hours old, or older during a pause. The source line shows the age, and
  the price panels of the page keep their own sources.
- **Capacity.** One read at a time is enough for a few operators; a second reader gets the page a few seconds later.

## Alternatives considered

- **Only show the SEC and FINRA data that Vertex has.** It has only four valuation ratios and no estimates, analyst actions or peers, and the owner
  asked for the Finviz view.
- **Finviz Elite now.** Documented CSV exports, but a paid account and a token to protect. Owner decision 2026-12-27: later.
- **Copy all symbols each night.** It breaks goal 2, and custom screener queries are disallowed in `robots.txt`.
- **A browser or a stealth client.** Plain HTTP returns the full page (checked 2026-12-27), and a stealth client is a way
  around a bot check.
- **An HTML parser package.** The needed parts are flat cells and JSON blocks. A package is one more dependency to scan and update.
- **A refresh button.** More requests for fields that mostly change once a day.

## Detailed implementation plan

Each phase ends with its tests, `biome` and `tsc` passing.

**Phase 1: contract and parser** (`packages/api`)

1. Create `src/contracts/finviz.ts`: the Zod schemas, errors and GET `/finviz/stock`. The detail
   schema is also the storage format. Output: `symbol`, `detail`, `fetchedAt`, `sourceLabel`, `staleReason` (text or null), `url`. The procedure tests check a
   real answer against it.
2. Create `src/finviz/finviz-page.ts` and `src/finviz/finviz-page.test.ts`; `src/finviz/finviz-page.fixture.ts` builds synthetic pages.
3. Create `src/finviz/finviz-sections.ts` (tested in `finviz-page.test.ts`): the ordered map of labels to the sections Valuation, Estimates and
   targets, Growth, Profitability, Balance sheet and dividends, Ownership and short interest, Technicals, Performance, Trading,
   Fund, Company, Other. Empty sections and empty values are hidden.
4. Modify `src/contract.ts`, `src/index.ts`.

**Phase 2: storage** (`packages/db`)

1. Create `src/schema/finviz.ts`; modify `src/schema/index.ts`; generate the migration with its `meta` files; add the guarded table
   grant for `vertex_research` as in `0130`; create `rollback/<tag>.down.sql`.
2. Create `src/server/finviz.ts` and `src/server/finviz.test.ts`: `find(ticker)`, `saveDetail`, `saveProblem`,
   `acquire({ source, now, dayLimit, leaseMs })` returning `acquired`, `busy`, `paused` or `day_limit`, and
   `release({ source, lease, nextAt, pause })`. Modify `src/server/index.ts`, `repositories.ts`, `repositories.test.ts`.
3. Modify `tests/integration/database/database.test.ts`; create `tests/integration/database/finviz.test.ts` (parallel `acquire`,
   day change, pause order).

**Phase 3: adapter and procedure** (`packages/api`)

1. Create `src/server/finviz-source.ts` and `src/finviz-source.test.ts`, with `readCappedText`.
2. Create `src/server/finviz.ts` and `src/finviz-server.test.ts`: all rows of the failure table, the limits, and each
   caller type (operator, viewer, guest, API key, no session). It does not call `releaseRequestDatabase`, because it writes last.
3. Modify `src/server/router.ts`, `src/agent-viewer.test.ts`, `openapi.json`.

**Phase 4: tab and documents** (`apps/web`, `docs`)

1. Create `src/features/stock-detail/finviz-tab.tsx`, `finviz-client.ts` and `finviz-tab.test.tsx`, with `Block`, `DataTable`, `useLoad`
   and `LoadStatus` of `features/openbb/panel-parts.tsx`.
2. Modify `url-state.ts` and `stock-detail-workspace.tsx` with their tests. A `finviz` tab in a session that is not an operator or viewer
   is treated as `chart` before any use of the tab.
3. Modify `fake-gateways.ts` and `apps/web/src/lab/entries/charts.tsx` so that the lab uses a fake gateway.
4. Modify `docs/data-sources-and-platform-roles.md` (provider row, source order row, tab list) and `CHANGELOG.md`.
