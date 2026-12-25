# Valuation screen (reel DeuEgdKxJMe)

- Card: `vertex-reel-deuegdkxjme-screener`
- Status: reviewed design (EGM consolidated review, 2026-12-15), implemented with this document
- Scope: research only. The page has no order, basket or plays action.

## Problem

The owner asked to build the stock screener from the Instagram [reel DeuEgdKxJMe](https://www.instagram.com/reel/DeuEgdKxJMe/) into Vertex. He wants to see which list his consumer favorites fall into (Monster Beverage MNST, Victoria's Secret VSCO, The Cheesecake Factory CAKE), plus other consumer stocks that pass. Vertex has no screen for these four valuation numbers today. The deep value screen (`/deep-value`, the TRUE SLAP score: eight criteria from time horizon to price) scores different criteria.

## Goals

1. Show the list (`full`, `wide`, `outside` or `undecided`) of each favorite, with each rule value and the reason for each failed rule.
2. Screen a fixed consumer peer list and show the peers in `full` or `wide`, `full` before `wide`, then the highest 1-year return first.
3. Keep the favorites as an owner pick list in Postgres, so the owner can change them on `/pick-lists`.
4. Show the data date of every row, and the note "Values can differ from Finviz (data dates, trailing-twelve-month method)".

## Source rules

The creator (Steven Jacobson, Finviz screener, "Valuation" view) says (transcript times in seconds):

- 20.7: "price to sales under two, long-term debt to equity under 0.5, positive net profit margin, and price to book under five"
- 31.5: "That comes up with 522 names."
- 43.2: "if you don't eliminate anything, you just show up price to sales under two, it spits out about a thousand names"
- 55.8: "I also mostly look at stocks under five billion market caps."

| Id | Rule | Pass when |
| --- | --- | --- |
| `priceToSales` | Price to sales under 2 | P/S < 2 |
| `longTermDebtToEquity` | Long-term debt to equity under 0.5 | LT debt / equity < 0.5, with equity > 0 |
| `netMargin` | Positive net profit margin | Net margin > 0 |
| `priceToBook` | Price to book under 5 | P/B < 5, with equity > 0 |
| `underFiveBillion` | Market cap under $5B | A tag only, never a filter: the creator still reviews larger names. |

A value equal to its limit fails. The full transcript, the caption and the claim check (the counts 522 and about 1,000 are unverified and date-dependent) are in the job report `~/Documents/reports/web/firstmate/reels/DeuEgdKxJMe/transcript.md` on the rig.

## Lists

Each stock lands in exactly one list. Decision rules, in order:

1. If P/S fails: `outside`.
2. If P/S is unknown: `undecided`. The page names the failed rules, if any.
3. If P/S passes and another rule fails: `wide`.
4. If P/S passes and the other three pass: `full`.
5. Otherwise (P/S passes, no rule fails, at least one rule unknown): `undecided`.

| List | Meaning | Creator's own figure (unverified) |
| --- | --- | --- |
| `full` | All four rules pass. | 522 names |
| `wide` | P/S passes and at least one other rule fails. | about 1,000 names with P/S < 2, `full` included, so `wide` is about 480 |
| `outside` | P/S fails. | — |
| `undecided` | The list cannot be decided from the data. | — |

## Metric definitions

All values come from existing Vertex sources, through the same fetch as the deep value score: SEC EDGAR XBRL company facts, and daily bars (IBKR history first, Yahoo Finance chart for the gaps). No new data vendor, table or JSON data file.

| Metric | Definition |
| --- | --- |
| Market cap | Last close × shares outstanding, as the deep value score resolves the shares (SEC cover page; basic weighted shares when that count is more than 1.5 times the cover count, for multi-class filers). |
| Revenue TTM | Trailing twelve months: the latest fiscal-year value, plus the newest year-to-date value after it, minus the same year-to-date period one year earlier. Without the newer quarter or the prior-year period, the fiscal-year value. |
| Net income TTM | The same method, for the same end date as revenue. When no net income value ends on that date, net margin is unknown. |
| P/S | Market cap / revenue TTM. Revenue of 0 or less makes P/S unknown. |
| Net margin | Net income TTM / revenue TTM. |
| Equity | Stockholders' equity at the latest balance-sheet date (the deep value score's equity tags). |
| Long-term debt | At the equity date, in order: noncurrent long-term debt (`LongTermDebtNoncurrent`, `LongTermDebtAndCapitalLeaseObligations`, `LongTermNotesPayable`, `ConvertibleLongTermNotesPayable`, then total `LongTermDebt`); else the largest other debt tag the deep value score knows (tags are never added, so overlaps cannot double-count, and the largest never understates); else 0 when only current debt is reported (for example convertible notes due within a year). With no debt tag at that date: 0 when no debt tag was reported in the 400 days before (debt paid off or never taken; the row says "no debt reported"), else unknown. Operating lease liabilities are not debt here. Decision 2026-12-15 after the real-data run: the stricter "unknown unless no debt tag ever" rule left 10 of 41 names (MNST, URBN, DECK and other debt-free filers) unknown. |
| P/B | Market cap / equity. Equity of 0 or less fails P/B and LT debt/equity. |
| 1-year return | Last adjusted close / first adjusted close of the last 252 daily bars, minus 1. Unknown with fewer than 240 bars (a recent listing). |

This LT debt/equity uses noncurrent debt (Finviz basis). The deep value page's debt/equity uses total debt, so the two numbers can differ for one stock.

A filer that reports mainly in another currency (more non-USD rows than USD rows in its us-gaap facts, the deep value test) gets no fundamentals, so its rules are unknown.

## Proposed architecture

```text
/valuation-screen page ──(per symbol, 2 at a time)──► researchLenses.valuationScreen (GET, operator only)
        │                                                   │
        │                                                   ├─► gatherDeepValueFacts (existing): bars + SEC company facts
        │                                                   └─► valuationFactsFromCompanyFacts + classifyValuation (pure)
        └──► pickLists.list / pickLists.import (existing): owner list "consumer-favorites"
```

- The procedure screens one symbol per call, like `researchLenses.deepValueScore`.
- The pure module computes values and the list. It has no network code.
- The favorites list and the peer list are constants in the contract package; the saved favorites list is Postgres data.

## User flow

1. The owner opens Markets & Research → Stock screens → Valuation screen (`/valuation-screen`). "Stock screens" is a sidebar disclosure that holds Deep value screen and Valuation screen, so the sidebar keeps its 1440×900 fit.
2. The page shows the four rules, the list legend and the Finviz note.
3. The "Consumer favorites" table shows one row per favorite: list, P/S, LT debt/equity, net margin, P/B, market cap, the under-$5B tag, 1-year return, the failed rules and the data dates.
4. The favorites are the latest snapshot of the owner pick list `consumer-favorites`. When that list does not exist, the page shows MNST, VSXY and CAKE (Victoria's Secret trades as VSXY; VSCO has no price bars since the ticker change, checked 2026-12-15) and a "Save as pick list" button. The button stores them with `pickLists.import`. The page links to `/pick-lists` for changes; it has no edit form.
5. The "Consumer peers in the screen" table screens the 38 peers in `VALUATION_CONSUMER_PEERS` and shows the `full` and `wide` peers. A toggle shows every peer. A status line counts loaded, failed and pending rows; failed rows stay visible with their reason and a Retry button. The sort runs again only when a row arrives, so the order is stable after loading.
6. Rows load independently, at most 2 requests at a time. A symbol in both tables is fetched once per page view.

## Non-goals

- A scan of every US stock in v1 (the creator's 522 or 1,000 names). Built later as option (a): see "Whole-market scan".
- A backtest of the screen.
- An order, basket or plays action on this page. A trade idea from any research page follows the owner rules (options only, defined risk) and goes through the order screens and their gates.

## Whole-market scan

Added 2026-12-23 (card `vertex-valuation-screen-whole-market-insider`, owner request IG DhQLJJutEH9): option (a) above, plus an insider-buying flag and a P/S < 1 filter. Creator example: SIFCO (SIF). Research only: no order, basket or plays action; the owner rules (options only, defined risk, no shares) apply to any idea from it.

```text
QuantVPS timer vertex-valuation-scan (weekdays 19:40 New York)
  scripts/valuation-scan ─► Nasdaq screener (every US listed stock: price, market cap, sector)
                         ─► SEC company_tickers (ticker → CIK)
                         ─► SEC XBRL frames (revenue, net income, equity, debt tags; annual, quarterly, instant)
                         └─► valuationScan.collect (write key) ─► classifyValuation per row ─► valuation_scan_runs / valuation_scan_rows
/valuation-screen "Whole market" ─► valuationScan.list ─► newest run, filtered
                                                     └─► openbb.insiderPurchases (stored Form 4, last 30 days) ─► insider flag per CIK
```

- Data: no new vendor table or JSON file. The collector builds one synthetic SEC company-facts document per CIK from the frames (annual rows as 10-K, quarter rows as 10-Q, two- and three-quarter chains as year-to-date rows) and calls the same `valuationFactsFromCompanyFacts` as the per-symbol screen, so the trailing-twelve-month, debt and equity rules are identical. Market cap is the Nasdaq screener value (Finviz basis), not SEC shares × close; a stock without a SEC CIK is pushed with empty fundamentals and lands in `undecided`.
- Storage: `valuation_scan_runs` (one row per New York market date, list counts, sources) and `valuation_scan_rows` (inputs, the four rule values, the list); a collect replaces its date in one transaction and keeps the newest 10 runs (migration `0125_valuation_scan`).
- API: `valuationScan.collect` (POST, operator agent write key only) and `valuationScan.list` (GET, operator, agent viewer or read key). Filters: list (`full`, `wide`, both), P/S under 2 (the reel rule) or under 1 (the owner's stricter filter), small caps (under $5B) only, insider `any` / `buying` / `cluster`; at most 1,000 rows, lowest P/S first. `valuationScan.sectors` (GET, operator or agent viewer, no API key) gives the sector and industry of up to 50 symbols from the newest run, for the [IBKR scanner](../../pick-lists.md#ibkr-scanner).
- Insider flag: open-market purchases (Form 4 code P, non-derivative, original filings) accepted in the last 30 days, matched by issuer CIK: buyers (distinct reporting owners), filings, value and the newest acceptance; `cluster` when the insider-clusters rule holds (3 persons within 10 days). The sec-form4 job keeps 40 days complete. When the Form 4 store is missing or fails, the rows still load and the page says the insider data is unavailable; an overdue Form 4 job is shown with its newest complete day.
- Host: the collector runs on QuantVPS like the other Node collectors (bundle and units in `infra/valuation-scan/quant-vps/`, Autopilot write key). Nasdaq answered a QuantVPS request with HTTP 200 on 2026-11-28 (`docs/vertex-rebuild/designs/workerd-fetch-redirect/plan.md`); cloud sandboxes time out on `api.nasdaq.com`. If Nasdaq blocks QuantVPS later, the same bundle runs on the rig with `VERTEX_ORIGIN` and a write key.
- Check against company facts (2026-12-23, real SEC data, frames for a run on 2026-12-22 vs the per-symbol path): SIF, MNST, CAKE, DECK and AAPL give the same trailing-twelve-month revenue, equity, balance date and long-term debt (VSXY: the same except revenue 7,077M vs 7,076M); net income differs by under 0.3% where a frame holds a rounded value (SIF 13,266,433 vs 13,266,000; CAKE 207.6M vs 208.0M). WGO's balance date is one quarter older, because the instant frame of a quarter that has not ended is not read.
- Screenshots: `whole-market-before-after.svg` (data path before and after) and `whole-market-section-mock.png` (MOCK: the section in the UI lab with fake fixture data, dark, 1440 and 375 px).
- Run date: `asOf` is the last completed NYSE session (a weekend or holiday catch-up keeps the session before); a run while the session is open pushes nothing, so intraday prices never replace an after-close run. The NYSE holiday list (`scripts/breadth-90/calendar.ts`) ends in 2027; extend it before then.
- Push size: a run of about 6,000 rows is about 2 MB of JSON, over the 1 MiB oRPC body limit. Only `/api/orpc/valuationScan/collect` accepts up to 8 MiB (`VALUATION_SCAN_REQUEST_MAX_BYTES`).
- Thin runs: the collector pushes nothing and exits 1 with fewer than 3,000 rows, or when too few rows have a market cap (70%), equity (60%), revenue or net income (45% each), so a short answer from a source never replaces a good run. A dry run prints the reason.
- Share classes: for a class share Nasdaq gives the total shares of the company times the price of that class, so classes of one issuer can show different market caps and ratios (UONE and UONEK).
- Universe filter: warrants, units, rights, preferreds and notes are left out by ticker suffix (`ABC/WS`) or by security name (about 750 of 7,000 screener rows on 2026-12-22, exchange-listed notes included). They share the issuer's CIK, so they would show a false low P/S.
- Limits: the frames API reports one value per filer and period as filed (no restatement choice); a filer whose fiscal year does not align with the calendar gets the period SEC assigns. Values can differ from Finviz and from the per-symbol screen (market cap basis). The 522 / 1,000 counts of the reel stay unverified.

## Alternatives considered

| Option | Why it is not v1 |
| --- | --- |
| (a) A rig collector that computes the four rules for every US filer each day (Nasdaq screener universe + SEC XBRL frames API; as built about 240 SEC requests per run) and writes them to a new Postgres table | It is the better end state (no SEC download in a request, the whole market, no hand-picked peers). It needs a migration, an ingest endpoint, a scheduled rig unit and monitoring: about 2-3 days. The owner asked about named consumer names, which v1 answers. Built 2026-12-23 (card `vertex-valuation-screen-whole-market-insider`): see "Whole-market scan". |
| (b) A per-symbol daily cache of extracted values | A cache that outlives a request needs an invalidation rule and storage (Postgres, per AGENTS.md). Option (a) supersedes it. |
| (c) A batch procedure (N symbols per call) | One slow or failed symbol would hold or fail every row, and one call would parse many SEC documents in one request. |
| (d) Add the four rules to the deep value page | The deep value page ranks a stored document on TRUE SLAP criteria; mixing two scoring systems on one table confuses both. |
| (e) Finviz or another outside data vendor | No new vendors (AGENTS.md), and Finviz data has licence limits. |
| (f) Peers from the stored rotation-matrix document (sector cells) | That document is optional (it needs `VERTEX_RESEARCH_LENSES_URL`) and holds hundreds of consumer names per sector, too many for per-symbol SEC fetches. Option (a) covers it. |

## Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| SEC tag gaps make values missing. | A missing value makes its rule unknown, never pass. Debt is the one exception: no debt tag at the date and none in the 400 days before counts as 0, and the row says "no debt reported". Risk: a filer that moved its debt to a tag Vertex does not read shows 0; the note makes that visible. |
| Load: each row downloads one SEC company-facts document (64 MiB cap, a few MB for these names) and 1 year of bars. 41 symbols per page view; repeat views fetch again. | At most 2 requests in flight per page. The SEC limit is 10 requests per second; 2 concurrent multi-MB downloads stay far below it. Accepted for v1; option (a) removes it. |
| IBKR pacing is shared with other pages. | `loadMergedBars` already paces IBKR and falls back to Yahoo; most rows use Yahoo. |
| Request runtime limits (CPU, memory) on large SEC documents. | The same parse already runs per deep value score request. Rows fail one at a time with a Retry button. |
| Security. | The procedure is `requireOperator`, read-only and not exposed to agent API keys or MCP. The only write is the existing operator-only `pickLists.import`. No order path. |

## Detailed Implementation Plan

Phase A (API, one buildable step; check: `bun run typecheck`, `pnpm exec vitest run` on the named tests, `bun run openapi:check`):

1. Create `packages/api/src/contracts/valuation-screen.ts`: `VALUATION_RULE_IDS`, `VALUATION_LISTS`, `VALUATION_RULE_STATUSES`, `VALUATION_LIMITS`, `VALUATION_SMALL_CAP_LIMIT`, `VALUATION_DEFAULT_FAVORITES` (MNST, VSXY, CAKE), `VALUATION_FAVORITES_LIST` (`source: owner`, `sourceLabel: Owner`, `slug: consumer-favorites`, `name: Consumer favorites`), `VALUATION_CONSUMER_PEERS` (38 tickers: CELH KO PEP KDP COKE FIZZ DECK CROX ONON NKE BIRK LULU RL TPR ANF URBN AEO BKE GAP BOOT BURL TJX ROST ULTA BBWI COST SFM TXRH EAT WING CMG DRI CAVA SHAK DPZ ELF PLNT YETI), `ValuationRuleResultSchema` (`id`, `limit`, `status`, `value | null`) and `ValuationScreenRowSchema` (`symbol`, `name`, `list`, `rules[4]`, `price`, `priceAsOf`, `marketCap`, `underFiveBillion`, `revenueTtm`, `netIncomeTtm`, `ttmThrough`, `equity`, `longTermDebt`, `longTermDebtReported`, `balanceDate`, `return1y`, `nonUsdFiler`, `errors[≤10]`; numbers and dates nullable). Export it from `packages/api/src/index.ts`.
2. Modify `packages/api/src/contracts/research-lenses.ts`: route `researchLenses.valuationScreen`, GET `/research-lenses/valuation-screen`, input `DeepValueScoreInputSchema` (ticker regex `^[A-Z]{1,5}(?:[.-][A-Z])?$`), output `ValuationScreenRowSchema`, errors `RESEARCH_LENS_ERRORS`.
3. Create `packages/api/src/valuation-screen.ts` (pure): `trailingTwelveMonths(rows)` (annual row: 10-K/20-F/40-F, over 340 days; year-to-date row: starts within 10 days after the fiscal-year end, under 340 days; prior row: ends within 10 days of one year before, duration within 10 days; newest-ending tag wins), `valuationFactsFromCompanyFacts(doc)` (reuses `REVENUE`, `EQUITY`, `DEBT_PARTS` exported from `deep-value-facts.ts`) and `classifyValuation(input)`. Tests: `packages/api/src/valuation-screen.test.ts`, synthetic fixtures for every list branch and edge (equal to the limit, equity ≤ 0, P/S unknown with a failed rule → `undecided`, 52/53-week years, the three debt cases, net income on another date).
4. Modify `packages/api/src/deep-value-facts.ts`: `factsFromBars` adds `return1y` (null under 240 bars); `DeepValueFacts` in `deep-value-score.ts` gains `return1y?: number | null`; update `deep-value-facts.test.ts`. `scripts/research-lenses/deep-value-sources.ts` is out of scope.
5. Modify `packages/api/src/server/research-lenses.ts`: `gatherDeepValueFacts` also returns the parsed `companyFacts` (already in memory; callers that do not need it ignore it); add `screenValuationSymbol(symbol, options)` (NOT_FOUND when both the price and the SEC fetch record an error; a ticker missing from the SEC list returns a price-only row) and the `valuationScreen` handler (`requireOperator`, `marketHistory: context.marketHistory ?? null`, `reportLensFailure` union gains `valuationScreen`). The function lives in this file because `researchLensOptions`, `mapFailure` and `reportLensFailure` are private here, and a separate server file would form an import cycle. Tests in `packages/api/src/research-lenses.test.ts`: outsider → FORBIDDEN, operator row, both sources fail → NOT_FOUND, non-USD filer → rules unknown.
6. Generated and guard files: `bun run openapi:generate` (`packages/api/openapi.json`); add `researchLenses.valuationScreen` after `researchLenses.rotationMatrix` in `REVIEWED_READS` (`packages/api/src/agent-viewer.test.ts`).

Phase B (web; check: focused vitest runs, `bun run typecheck`, `bun run lint`):

1. Create `apps/web/src/components/portal/valuation-screen-client.ts`: its own gateway (`screen`, `favorites`, `saveFavorites`), so the existing `ResearchLensesGateway` and its fakes stay unchanged. It reuses `describeResearchLensFailure` and `isRetryableResearchLensFailure`.
2. Create `apps/web/src/components/portal/use-valuation-screen.ts` (data hook: favorites load, screening with `runWithConcurrency` from `watchlist-analytics.ts` and 2 workers, retry, save; answers after unmount are dropped, as the `vertex/portal-effect-fetch` lint rule requires), `valuation-screen-model.ts` (formats, sort, peer view) and `valuation-screen-workspace.tsx`, each with tests. Save: `pickLists.import` with `VALUATION_FAVORITES_LIST`, `method: "manual"`, `asOf` = today's New York date, members = the three defaults. Sort: `full` before `wide`, then `return1y` descending, unknown return last, then symbol.
3. Create `apps/web/src/app/(portal)/valuation-screen/` (`page.tsx`, `loading.tsx`, `error.tsx`, `error.test.tsx`, `route-files.test.tsx`), title "Valuation screen".
4. Modify `apps/web/src/lib/navigation.ts`: item `{ href: "/valuation-screen", icon: Filter, label: "Valuation screen" }` after Deep value screen; disclosure `PORTAL_STOCK_SCREENS` (`/deep-value`, `/valuation-screen`) in `PORTAL_SIDEBAR_DISCLOSURES`; both route path lists. Also `server-session.ts` `PORTAL_PATH_ROOTS`, `app/robots.ts`, `app-foundation.test.ts`, `(portal)/layout.test.ts` and any other route list a test names.
5. Lab: entry `valuation-screen` in `apps/web/src/lab/entries/lenses.tsx` with fixtures in `apps/web/src/lab/fixtures/lenses.ts`, tested in `lenses.test.tsx`. The lab (`/lab`, only with `VERTEX_UI_LAB=on` in development or test) renders pages with fixture gateways for screenshots.

Phase C (docs and evidence):

1. `docs/vertex-rebuild/research-lenses.md`: the procedure, the page and the rules; a CHANGELOG line.
2. Screenshots: the lab view (label MOCK) at 1440 and 375 px, dark theme; real values for MNST, VSXY and CAKE from `screenValuationSymbol` run on the rig, dated, in the job report.

## Acceptance

- `valuation-screen.test.ts` proves each list on synthetic fixtures: P/S ≥ 2 → `outside`; P/S < 2 with LT debt/equity ≥ 0.5 → `wide`; all four pass → `full`; P/S unknown → `undecided`.
- `research-lenses.test.ts` proves the procedure is operator-only and returns a row.
- The workspace test proves: the defaults and the Save button when no list exists, the exact import payload, at most 2 requests in flight, one fetch per symbol, a failed row with Retry, the toggle and the sort.
- The dated screenshot shows MNST, VSXY and CAKE, each with a list or a failure reason, and the `full`/`wide` peers.
- `bun run verify:prepush` passes; CI `ci-gate` passes on the PR head.
