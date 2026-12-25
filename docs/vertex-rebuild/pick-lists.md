# Pick lists

Updated: 2026-12-23. Research only. A pick list is a dated snapshot of an external stock-pick list (a newsletter's picks, a strategy's holdings, the owner's wish list), stored with provenance on every row. A list can become a bucket (an equal-weight basket), a daily screen reports trend gates and rotation quadrants per member, and a read-only buy proposal suggests one defined-risk option structure per bucket member. No procedure places an order, creates an intent or touches a broker; a pick, a passing gate or a quadrant never authorizes a trade.

## Parts

| Part | File |
| --- | --- |
| oRPC contract `pickLists.import`, `.list`, `.proposal`, `.screen`, `.syncBucket` | `packages/api/src/contracts/pick-lists.ts` |
| Procedures | `packages/api/src/server/pick-lists.ts` |
| Pure screen math (gates, sector ETF map, quadrants) | `packages/api/src/pick-lists/pick-list-screen.ts` |
| Pure buy-proposal math (tier, size, call debit spread estimate) | `packages/api/src/pick-lists/pick-list-proposal.ts` |
| Data-source port, registry and adapters | `packages/api/src/pick-lists/pick-list-sources.ts` |
| Tables `pick_lists`, `pick_list_snapshots`, `pick_list_members`, `pick_list_bucket_sectors` and repository | `packages/db/src/schema/watchlist-baskets.ts`, `packages/db/src/server/pick-list-repository.ts`, migrations `0048_pick_lists` and `0126_pick_list_bucket_sectors`, rollbacks in `packages/db/rollback/` |
| Portal page `/pick-lists` | `apps/web/src/app/(portal)/pick-lists/page.tsx`, `apps/web/src/components/portal/pick-lists/pick-lists-workspace.tsx`, `apps/web/src/components/portal/pick-lists/pick-list-proposal-panel.tsx` |
| IBKR scanner panel, themes and list mapping | `apps/web/src/components/portal/ibkr-scanner/`, `packages/api/src/pick-lists/ibkr-scanner-list.ts` |
| Importer | `scripts/pick-lists/import.ts`, `scripts/vertex-pick-lists.ts`, `bun run vertex:pick-lists` |

## Provenance

- A list is identified per owner by `(source, slug)`. `source` is a slug (for example `wishlist`); `sourceLabel` and `name` are display text. Vendor names are data, never code.
- Each import stores one snapshot `(list, asOf)` with its `method` (`manual` for a file a person prepared, `adapter` for a source adapter) and `importedAt`. Importing the same date again replaces that snapshot; other dates are kept. Lists show their latest snapshot (newest `asOf`) and the snapshot count.
- A member row keeps the source's symbol, rank, weight (fraction 0-1, stored with up to 8 decimals), sector, rating, thesis, target price (up to 4 decimals) and the date the source added it. A snapshot holds 1 to 200 unique symbols.

## Access

- Every procedure is operator-only and scoped to the caller's user id. One exception: the read-only agent viewer (`VERTEX_AGENT_VIEWER_EMAILS`) has no lists of its own, so `pickLists.list` (with private member `thesis` redacted to `null`), `pickLists.screen` (via targeted lookup), and `pickLists.proposal` read the active, email-verified operator accounts (`VERTEX_OPERATOR_EMAILS`) for it (owner decisions 2026-11-05 and 2026-12-17, owner Discord message (private)). The viewer still cannot call any write procedure (`pickLists.import`, `pickLists.syncBucket`), and an API key always reads its owner's lists and buckets.
- Agent keys: `pickLists.import` and `pickLists.syncBucket` require an operator write key (owner decision 2026-12-17, owner Discord message (private); `syncBucket` updates only a basket owned by that pick list and skips writes when unchanged). `pickLists.list`, `pickLists.proposal` and `pickLists.screen` accept a read key.

## Buckets

`pickLists.syncBucket { id, bucketSymbol }` turns the latest snapshot into a basket:

- Members are ordered by rank (unranked last), then symbol. The first 50 (the basket limit) are kept at equal weights (`equalBasketWeights`); the rest are returned as `omitted`. Source weights are kept on the snapshot but not used.
- Ownership is by basket id: the list records the symbol and the id of the basket it created (`bucket_basket_id`, cleared when that basket is deleted). An existing basket with the requested symbol is updated only when it is that basket: if its name and equal-weight members are unchanged, the basket is not written, which preserves its fixed `baseDate`; otherwise its members and name are replaced (which clears its fixed base; see [baskets.md](baskets.md)). Any other basket with the symbol is a `CONFLICT`, even when the list once used the symbol (for example after its bucket was deleted and another list took the symbol). A missing bucket is created again.
- Each sync also stores the members' sectors on the list (`pick_list_bucket_sectors`, replaced as a whole), each with the date of the snapshot that named it: the latest snapshot's sector, or the previously stored one when that snapshot leaves it blank (also after the bucket's basket was deleted and made again). The buy proposal needs this copy because importing the same date again deletes the old snapshot, which can be the only one that has a bucket member. When only sectors changed, the basket is not written. The migration filled the table for buckets that existed before it, from the newest snapshot that names a sector for the member.
- When the list cannot record a basket this call created (storage error, or the list was deleted meanwhile), the new basket is removed again (best effort) and the error is returned, so a retry does not meet its own orphan as a `CONFLICT`.
- The portal links to `/baskets?symbol=<symbol>`.

## Screen

`pickLists.screen { id }` reads one year of public Yahoo daily bars (unadjusted OHLCV, range `1y`, interval `1d`) for the first 60 members of the latest snapshot (`PICK_LIST_SCREEN_MAX_MEMBERS`; rank order, unranked last, then symbol), SPY and those members' sector ETFs: four requests at a time, 10-second timeout, 4 MiB cap, and a 10-minute in-process cache per symbol (at most 400 symbols; failures are not cached). Further members are returned with status `not_screened`, gates `null` and the reason "Not screened: first 60 members per run".

The newest bar is dropped while its session is still running, so every gate uses completed daily bars. After the session Yahoo can leave the newest close empty for some hours; when its open, high and low exist, the quote price (`regularMarketPrice`) fills the close (as in sector rotation).

| Gate | Passes when | Needs |
| --- | --- | --- |
| `emaTrend` | close > EMA20 and EMA20 > EMA50 | 50 bars |
| `aboveVwap20` | close ≥ 20-day VWAP, VWAP = Σ(typical × volume) ÷ Σ volume, typical = (high + low + close) ÷ 3 | 20 bars; `null` when their total volume is 0 |
| `notOverextended` | close ≤ EMA20 + 2 × ATR14 | 20 bars |

- EMAs use alpha = 2 ÷ (span + 1), seeded with the first close. ATR14 is Wilder's average true range: the first value is the mean of the first 14 true ranges, then ATR = (13 × ATR + TR) ÷ 14.
- A gate with too little history is `null` ("not enough history"). Each gate's `detail` gives the numbers to 2 decimals.
- Status: `pass` when every gate holds; `fail` when every gate has a verdict and at least one does not hold. Three states have no verdict:
  - `no_data`: no daily bars were read for the member. `reason` gives the cause.
  - `not_evaluated`: bars were read, but at least one gate is `null` (too few bars, or no volume in the VWAP window). That gate's `detail` gives the cause.
  - `not_screened`: the member is past the 60-member run limit, so no bars were requested. `reason` says so.
- `quadrant` is the member's latest daily rotation quadrant against SPY, and `sectorQuadrant` the same for its sector ETF, both from the sector rotation formula with the daily parameters ([sector-rotation.md](sector-rotation.md)) on the same unadjusted closes as the gates (the sector rotation map uses adjusted closes, so a quadrant can differ around dividends). Either is `null` when the history is shorter than the warm-up or SPY could not be read; the gates are still computed.
- The sector ETF comes from the member's sector name, case-insensitive: Technology, Information Technology, Tech → XLK; Health Care, Healthcare → XLV; Consumer Discretionary, Consumer Cyclical → XLY; Consumer Staples, Consumer Defensive → XLP; Materials, Basic Materials → XLB; Communication Services, Communications, Communication, Telecommunications → XLC; Financials, Financial Services, Financial, Finance → XLF; Industrials, Industrial → XLI; Energy → XLE; Utilities → XLU; Real Estate → XLRE. Other names have no sector ETF.

## Buy proposal

`pickLists.proposal {}` builds a proposal from every list that has a bucket. Proposal only: the procedure has no order path, and the "Buy proposal" table on `/pick-lists` has no order control (its only button refreshes the proposal). A proposal never authorizes a trade; trading stays an owner decision.

- Members: each bucket basket's members (what `/baskets` shows; a re-import changes them only after Make or Refresh bucket; a list whose bucket basket was deleted has no bucket), merged across buckets into one row per symbol that lists every bucket holding it. Each bucket reads a member's sector from the newest snapshot (by as-of date) of its own list that has the member, so a member that a re-import dropped keeps its sector; for a member in several buckets the first bucket with a sector wins. The bucket uses the sector stored at its last Make or Refresh bucket instead when that one is newer, when that snapshot has the member without a sector, or when no snapshot has the member any more (a re-import with the same date deletes the snapshot it replaces). Snapshots before a blank one are not searched for a sector. Without either, the member has no sector, so its tier uses its own quadrant. The first 60 symbols (`PICK_LIST_SCREEN_MAX_MEMBERS`) are screened with the same bars, gates and quadrants as `pickLists.screen`; the rest are returned in `notProposed`.
- Tier and size (max loss as % NLV): `full` 0.50% when all 3 gates pass and the sector ETF quadrant (without a sector ETF: the member's own quadrant) is leading or improving; `half` 0.25% when all gates pass otherwise; `none` (watch only) when a gate fails or data is missing. Each size is also capped by the owner's max-loss gate (2% NLV per new position, owner 2026-11-02; the same constant as the order rules) and the premium cap per name for options under 365 DTE (`OWNER_RISK_CAPS.shortPremiumPct`).
- Structure: a call debit spread (defined risk: the max loss is the debit) on the first monthly expiry (third Friday) at least 120 DTE, inside the 90-180 DTE window; long the ~0.60 delta call, short the ~0.30 delta call. Strikes solve the Black-Scholes delta and are rounded to a typical strike spacing (0.5 below $25, 1 below $100, 2.5 below $250, else 5).
- Estimates: Black-Scholes without dividends, r = 4%, σ = annualized realized volatility of up to 252 daily log returns (needs 60; below 0.01% counts as flat, no estimate). DTE counts from the New York calendar date. Each row gives the estimated debit per share, the max loss and max profit per spread, and notes (why, and entry in 3 tranches 40/30/30). Live quotes, skew and dividends differ; strikes and expiry are picked from the live chain at entry.
- The page accepts an optional NLV that stays in the browser tab. It converts % NLV into dollars and a whole-spread count; it is never sent to the server.

## Sources and import

A source implements the port `PickListSource { id, label, load(): Promise<PickListImportInput[]> }`; `createPickListSourceRegistry` selects one by id and rejects duplicate ids. Adapters take their reader by injection:

- `json` (`jsonFileSource`): a document `{ source, sourceLabel, lists: [{ slug, name, asOf?, members }] }` or one `pickLists.import` body. Every snapshot is validated with the contract schema; `method` defaults to `manual` and can be set to `adapter` via `--method adapter` (overriding any `method` field in the file).
- `wishlist` (`wishlistTomlSource`): the owner's wish-list TOML (repeated `[[symbol]]` tables with `symbol`, `enabled`, `note`). Enabled symbols only (a missing `enabled` counts as enabled); the note becomes the thesis; budgets are not imported. One list: source `wishlist`, label "Owner wish list", slug `wishlist`, name "Wish list". Always `manual`.

```sh
VERTEX_ORIGIN=https://vertex.example VERTEX_AGENT_API_KEY=... \
  bun run vertex:pick-lists -- import --adapter json|wishlist --file <path> \
    [--as-of YYYY-MM-DD] [--method manual|adapter] [--sync-bucket <slug>=<SYMBOL> ...] [--dry-run]
```

- `--as-of` dates the wish-list snapshot (default: today in New York) and fills JSON lists without a date.
- `--method manual|adapter` sets the provenance method on JSON snapshots (default `manual`).
- `--sync-bucket <slug>=<SYMBOL>` (repeatable) refreshes the owned bucket after all snapshots import cleanly.
- Each request uses `x-api-key` and `redirect: "error"`. The key is never printed.
- `--dry-run` validates snapshots and `--sync-bucket` mappings, prints the JSON array, and sends nothing (no settings needed).
- Exit codes: 0 success, 2 usage error, 1 any other failure.

## IBKR scanner

The "IBKR scanner" panel finds names for a list. A click on "Run scan" reads `ibkrMonitor.scanner { preset }`: the up to 50 US-listed names that IBKR ranks highest for one factor, through the read-only `GET /api/scanner` of ibkr-monitor on QuantVPS. Nothing runs before the click and nothing repeats on a timer.

| Preset | Factor | IBKR scan code | Price above | Volume above |
| --- | --- | --- | ---: | ---: |
| `top-momentum` | Momentum | `TOP_PERC_GAIN` | 10 | 500,000 |
| `volume-breakout` | Volume | `HOT_BY_VOLUME` | 10 | 1,000,000 |
| `52w-high-leaders` | Trend | `HIGH_VS_52W_HL` | 15 | 500,000 |
| `oversold-pullback` | Reversal | `TOP_PERC_LOSE` | 15 | 500,000 |
| `options-volume-leaders` | Option activity | `OPT_VOLUME_MOST_ACTIVE` | 10 | 500,000 |
| `high-iv-options` | Volatility | `HIGH_OPT_IMP_VOLAT` | 10 | 500,000 |
| `iv-hv-premium` | Volatility premium | `HIGH_OPT_IMP_VOLAT_OVER_HIST` | 10 | 500,000 |
| `dividend-value` | Income | `HIGH_DIVIDEND_YIELD_IB` | 15 | 300,000 |

- **Themes:** the names per sector. `valuationScan.sectors { symbols }` reads the sector from the newest stored [valuation scan](designs/valuation-screen/design.md). For a name that the stored scan does not have, the page shows the sector that IBKR sent, if any. A name with neither (for example an ETF) is in "No stored sector". When the lookup fails, the scan stays and the page says that the sectors were not read.
- **Save as pick list** calls `pickLists.import` with source `ibkr-scanner`, method `adapter`, one list per preset and the New York date of the scan. A second save on the same date replaces that snapshot. The saved list is a normal pick list: Run screen, Make bucket and the buy proposal work on it.
- **Refresh the bucket after a save.** Scan names change each day, and a bucket keeps its members until "Refresh bucket". In the buy proposal, a name that left the scan keeps its sector from the newest snapshot that has it or from the last Make or Refresh bucket (see [Buy proposal](#buy-proposal)). A scan bucket can also hold 50 of the 60 names that one proposal run screens; the other names are in `notProposed`.
- **No prices:** the scan gives rank and name only. "Run screen" on the saved list reads the bars.
- **Errors:** when IBKR did not run the scan, the page shows the cause (bridge down, account mode mismatch, IBKR error). It does not show an empty result. ibkr-monitor runs at most 2 scans at a time; the page then says to run the scan again in some seconds.
- **Access:** operators only, and the agent viewer can read. Guests and agent API keys cannot run a scan.
- The same panel on `/research/screen` shows for each name the action and score of its stored report, or "No report", and has no save control. A scan is never an input of a score, an action or an order.

Design: [IBKR scanner discovery](designs/vertex-quants-md-ibkr-scanner/plan.md).

## Data sources and design

- [Moby stock picks](data-sources/moby.md): field mapping, terms of use, refresh and failure modes.
- [Investing.com ProPicks strategies](data-sources/investing-propicks.md): field mapping, terms of use, refresh and failure modes.
- [Portfolio construction design](pick-list-portfolio-construction.md): options-only, defined-risk book of more than 100 positions, stepped entries and exits, fee model (design only).
