# Cross-asset daily series and readouts (@figuringoutmoney #7 #9 #10 #11 #12 #13)

- **Card:** `vertex-fom-cross-asset-series`
- **Date:** 2026-12-14
- **Base:** `origin/vertex/rebuild-darkfactory-20260921` at `b76608684`
- **Flow:** full. EGM review: [consolidated_review_report.md](consolidated_review_report.md); resolutions:
  [goldfish_review_report.md](goldfish_review_report.md).

![Before: Vertex reads BTC, DXY and sector ETFs live, does not store HGX, SPX, DBC or KWEB, and cannot compute six signals. After: a nightly job stores 19 series in Postgres and crossAsset.get serves six readouts on /markets.](before-after.svg)

## Problem

Card `vertex-figuringoutmoney-gap-analysis` compared the @figuringoutmoney signals with Vertex
(report docs/specs/research/figuringoutmoney-gap-analysis.md (gap-analysis PR); it arrives with the PR of branch
`ws/figuringoutmoney-gaps`). It found six cross-asset signals that Vertex cannot compute, because
their inputs are not stored. The signals come from the knowledge base `trading/figuringoutmoney`,
file `concepts/signals.md` (Michael Silva, Instagram @figuringoutmoney).

| # | Short name | Signal | Missing input |
| --- | --- | --- | --- |
| 7 | BTC / gold ROC(4) | Weekly ratio of Bitcoin to gold, 4-week rate of change crossing 0 | BTC daily closes |
| 9 | SPX / HGX correlation | 10-week correlation of the S&P 500 and the PHLX Housing Index (HGX) below 0 | S&P 500 index, HGX |
| 10 | HGX peak divergence | Trading days the S&P 500 keeps rising after an HGX peak | S&P 500 index, HGX |
| 11 | USO correlation scan | Sector ETFs with a 20-day correlation to USO of -0.75 or lower | sector ETFs |
| 12 | KWEB / DXY | KWEB vs US dollar index (DXY) inverse correlation and daily reversal | KWEB, DXY |
| 13 | SPX / DBC trend | S&P 500 / commodity index ratio vs its 2012-2021 trend | commodity index (DBC stands in for the CRB index) |

Signal #8 is not in this card: the gap-analysis card already added it to `/sector-rotation`.

Today BTC is read only on demand (`packages/api/src/server/merged-bars.ts`), DXY is read live by
`packages/api/src/server/market-health.ts`, and `/sector-rotation` reads sector ETFs on demand
(IBKR first, Yahoo for gaps) and stores only derived points. No input history of these six signals
is in Postgres.

Research grades (from research/backtests/fom-signals/README.md, which arrives with the same PR):
signal #7 is "not supported" (62 events, p 0.556) and #9 is "weak" (24 events, p 0.156). #10 to #13 are not
graded; card `vertex-fom-checks-batch2` tests #11, #12 and #13. Readout #9 uses the same definition
as the research check (Pearson correlation of the last 10 weekly closes of `^GSPC` and `^HGX`).
Readout #7 uses the same inputs (weekly BTC-USD / gold futures ratio, ROC(4)); the research check may
cut weeks at a different weekday.

## Goals and non-goals

### Goals

- Store daily closes of 19 public series in Postgres (`market_daily_series` /
  `market_daily_points`), refreshed every night, with history from 2011-12-01 (the readouts read
  from 2011-12-26) or the first Yahoo row.
- Compute the six readouts on the server in one read-only oRPC procedure, `crossAsset.get`.
- Show the six readouts on `/markets` in one card, with the newest input date and the research grade
  of each readout. #7 stays on the card although it is graded "not supported", because the card asks
  for it; the grade is shown next to it.

### Non-goals

- No trading rule, alert, strategy gate, order path or risk setting. A readout is research context
  only and never creates, sizes, arms or routes an order.
- No new table, no migration, no JSON data file (AGENTS.md rule 13).
- No change to `daily-prices` (the job that appends the Core 7 ETFs, their futures and the yield
  indices with a 2% seam check against the stored close) or to its series.
- No backtest of #10 to #13 (card `vertex-fom-checks-batch2`).
- No total-return series.
- No change to `/sector-rotation`: it keeps its on-demand reads (IBKR first, Yahoo for gaps), so its
  sector closes can differ slightly from the stored Yahoo closes of #11. Moving it to the stored rows
  is a separate card.
- No hand-drawn trend line for #13.

## Proposed architecture

```text
Yahoo chart API --(rig tick, nightly, job cross-asset-prices)--> openbb.ingest
  --> market_daily_series / market_daily_points (Postgres)
  --> crossAsset.get (oRPC, computes six readouts) --> /markets card
```

### Stored series

19 series. The series id must match `MARKET_DAILY_SERIES_ID_PATTERN` (`^[A-Z0-9._^=-]{1,20}$`).
"First Yahoo row" was read from the Yahoo chart API on 2026-12-14.

| Series id | Yahoo symbol | Kind | First Yahoo row | Used by |
| --- | --- | --- | --- | --- |
| `BTC-USD` | `BTC-USD` | index | 2014-09-17 | #7 |
| `SPX` | `^GSPC` | index | 1970-01-02 | #9, #10, #13 |
| `HGX` | `^HGX` | index | 2002-07-03 | #9, #10 |
| `DXY` | `DX-Y.NYB` | index | 1971-01-04 | #12 |
| `DBC` | `DBC` | etf | 2006-02-06 | #13 |
| `KWEB` | `KWEB` | etf | 2013-08-01 | #12 |
| `SOXX` | `SOXX` | etf | 2001-07-13 | #11 |
| `JETS` | `JETS` | etf | 2015-04-30 | #11 |
| `XLB` | `XLB` | etf | 1998-12-22 | #11 |
| `XLC` | `XLC` | etf | 2018-06-19 | #11 |
| `XLE` | `XLE` | etf | 1998-12-22 | #11 |
| `XLF` | `XLF` | etf | 1998-12-22 | #11 |
| `XLI` | `XLI` | etf | 1998-12-22 | #11 |
| `XLK` | `XLK` | etf | 1998-12-22 | #11 |
| `XLP` | `XLP` | etf | 1998-12-22 | #11 |
| `XLRE` | `XLRE` | etf | 2015-10-08 | #11 |
| `XLU` | `XLU` | etf | 1998-12-22 | #11 |
| `XLV` | `XLV` | etf | 1998-12-22 | #11 |
| `XLY` | `XLY` | etf | 1998-12-22 | #11 |

Two more inputs already exist and are refreshed by `daily-prices`: `GC=F` (continuous gold futures,
Silva's `$GOLD`) for #7 and `USO` for #11. None of the 19 ids is stored today (none is in
`OPENBB_PRICE_SERIES_KINDS`, `OPENBB_VOL_INDEX_IDS` or the `vertex:series:import` lists).

The repository accepts the kinds etf, future, index and derived. BTC uses `index` because there is no
crypto kind, and a new kind would be a migration with no reader.

Every new row has `adj_close` null and a split-adjusted close (Yahoo's chart close). Reason: Yahoo
rescales every older adjusted close after a dividend, so a 10-day window of adjusted closes does not
join the stored rows. A dividend lowers one close by its yield (about 0.1% to 1% for these ETFs); the
readouts accept this error. For #13, a price-only DBC is closer to Silva's CRB index than a total
return: CRB is a futures price index, and DBC's distributions are mostly T-bill interest.

### Collector: job `cross-asset-prices`

A new fetcher job in `services/openbb`, run by the existing rig tick (the same path as
`yahoo-dividends`).

- **Source:** the public Yahoo chart API, `https://query1.finance.yahoo.com/v8/finance/chart/<symbol>`
  with `interval=1d`, `period1` and `period2`, and the header `User-Agent: Mozilla/5.0` (the same
  endpoint and header as `yahoo-dividends`). No key and no IBKR (see "Alternatives considered").
- **Window:** 10 days before today (New York) by default. A manual backfill runs
  `vertex-openbb-run cross-asset-prices --since 2011-12-01`.
- **Splits:** the request asks for `events=split`. When the answer holds a split dated inside the
  window, the job reads that series again from 2011-12-01, so the upsert puts the whole stored
  history on the scale of the new split. Yahoo corrections of rows older than 10 days are not
  picked up (repair: a manual run with `--since`).
- **Finished sessions only:** a row is kept when its date is before today (New York). The date of a
  bar is its timestamp in the exchange time zone of the answer (`meta.exchangeTimezoneName`: UTC for
  BTC-USD, New York for the others; New York when the field is missing or unknown).
- **Rows:** `daily_series` rows `{seriesId, date, open, high, low, close, adjClose: null}`. A bar
  without a finite close above 0 is skipped. open, high and low are null when not finite; high and
  low are both set to null when the range does not hold the close (a bad print). When one answer has
  two bars on one date, the later bar wins.
- **Failure isolation:** a failed request, an HTTP 404 or an unreadable answer marks that series
  failed (run status `partial`) and the other series continue. A series that returns no finished
  session in the window gives a warning.
- **Pacing:** 0.25 s between two requests of one run.
- **Schedule:** stage 2 (with `yahoo-dividends` and `daily-prices`), every 3600 s, window
  `daily@00:30-06:00`, step timeout 330 s. `daily` because BTC-USD trades on weekends: its Sunday row
  is stored on Monday after 00:30. The stage 2 maximum step timeout stays 345 s (`daily-prices`), so
  `TimeoutStartSec` of `vertex-openbb.service` does not change.
- **Size:** about 19 x 7 rows per run (up to 6 runs a night); about 70,000 rows (about 8 MB of
  fetcher output, 35 ingest chunks of 2,000 rows) for the backfill (measured 2026-12-14: 68,604 rows
  since 2011-12-01). A split adds about 3,800 rows for that series. The tick caps fetcher output at
  64 MiB.

### Ingest and series ownership

Each `daily_series` id has exactly one job that may write it (`openbbSeriesJob` in
`packages/api/src/contracts/openbb.ts`): the price ids belong to `daily-prices`, the 19 cross-asset
ids to `cross-asset-prices`, the Cboe vol index ids to `cboe-vol-indices`, and any other id to no
job.
`openbb.ingest` and the batch document schema refuse a row from another job.

For a cross-asset id, `openbb.ingest` calls `upsertPoints` with the kind from
`OPENBB_CROSS_ASSET_SERIES_KINDS`, the source `vertex-openbb cross-asset-prices: Yahoo chart` and
`createIfMissing: true`, as for the Cboe vol indices. `upsertPoints` replaces points by date when the
stored series has this source. So when Yahoo corrects a value within the window, the next run
replaces the stored row, and the read after a split puts the whole history on the scale of the new
split.

The tick stops posting `daily_series` chunks of a run after one failed chunk. The fetcher checks
every row against the row schema first, so a refused chunk means a contract mismatch, and the run is
reported failed.

### API: `crossAsset.get`

- GET `/cross-asset`, operationId `crossAsset.get`, tag "Market context", input `{}`.
- Access: operator session (`requireOperator`), like `marketRegime.get`. No agent read key: no agent
  tool needs it yet (AGENTS.md rule 12).
- It loads the 21 inputs (`CROSS_ASSET_INPUT_IDS` = the 19 ids plus `GC=F` and `USO`) with one
  `loadSeries` call from `CROSS_ASSET_READ_FROM` = 2011-12-26, the Monday before the #13 fit window.
  No readout reaches further back.
- "Today" is the New York date of the request clock (`newYorkDate` of
  `packages/api/src/server/gex-context.ts`).

Response (all numbers rounded to 4 decimals; percent values are in percent, for example 2.5 = 2.5%):

| Field | Type | Meaning |
| --- | --- | --- |
| `asOf` | ISO date | the New York date the readouts were computed for |
| `researchOnlyNote` | string | "Research context only. Not a trade signal." |
| `btcGold`, `spxHgx`, `hgxPeak`, `usoScan`, `kwebDxy`, `spxDbc` | readout | one entry per signal (#7, #9, #10, #11, #12, #13) |

Every readout has these common fields:

| Field | Type | Meaning |
| --- | --- | --- |
| `status` | `"ok"` or `"insufficient_data"` | |
| `reason` | string or null | null when `ok`; a fixed text when `insufficient_data` (for example "HGX is not stored", "fewer than 11 paired weeks") |
| `grade` | `"not supported"`, `"weak"` or `"not graded"` | the research grade (constant `CROSS_ASSET_GRADES`) |
| `inputs` | `{id, lastDate or null}[]` | the newest stored date of each input |
| `stale` | boolean | true when an input's newest date is more than 5 calendar days before `asOf` |

The `ok` fields of each readout are in "Readout definitions". When `status` is `insufficient_data` these
fields are null.

### Readout definitions

#### Week rule (#7, #9, #13)

- A week runs Monday to Sunday of the stored row date. Its key is its Monday (`isoWeekStart` of
  `packages/api/src/sector-rotation.ts`). The weekly close of a series is its last close in the week
  (`toWeekly`).
- A week counts only when it is before the week of `asOf`, and the series has a row on or after the
  week's last expected day: Sunday for BTC-USD, Friday for the other series. In a week whose Friday is
  an NYSE holiday, the week counts once the series has a row in a later week.
- Two weekly series are paired by an inner join on the week key.

| # | Field | Definition | Unavailable when |
| --- | --- | --- | --- |
| 7 | `week`, `ratio`, `roc4`, `previousRoc4`, `side`, `cross` | Weekly ratio `BTC-USD / GC=F`. `roc4 = 100 x (ratio_w / ratio_(w-4) - 1)`, where `w-4` is the week key 28 days earlier. `previousRoc4` is `roc4` of the week 7 days earlier. `side` is `"above"` when `roc4 > 0`, else `"below"`. `cross` is `"up"` when `previousRoc4 <= 0` and `roc4 > 0`, `"down"` when `previousRoc4 > 0` and `roc4 <= 0`, else null. | either input missing, or `roc4` or `previousRoc4` cannot be computed |
| 7 | `lastDownCross` | The newest week in the last 52 weeks whose `roc4` crossed down: `{week, btcLow, lowBroken}`. `btcLow` is the lowest BTC-USD low (close when low is null) in that week. `lowBroken` is true when a later BTC-USD close is below `btcLow`. Null when no down-cross. | (with the readout) |
| 9 | `week`, `correlation`, `previousCorrelation`, `weeksBelowZero` | Pearson correlation (`pearson` of `packages/api/src/portfolio-combination.ts`) of the last 10 paired weekly closes of `SPX` and `HGX` (levels). `previousCorrelation` uses the 10 paired weeks that end one paired week earlier. `weeksBelowZero` counts the consecutive paired weeks, newest first, whose correlation is below 0 (at most 52). | either input missing, fewer than 11 paired weeks, or zero variance |
| 10 | `peakDate`, `peakClose`, `hgxChangePct`, `tradingDaysSincePeak`, `spxChangePct` | HGX peak = highest HGX close among rows dated within 5 calendar years before `asOf` (the earliest date on a tie). `hgxChangePct = 100 x (newest HGX close / peakClose - 1)`. `tradingDaysSincePeak` counts HGX rows after the peak. `spxChangePct = 100 x (newest SPX close / SPX close on peakDate - 1)`, using the last SPX close on or before `peakDate`. | either input missing, fewer than 1,000 HGX rows in the 5 years, or no SPX close on or before `peakDate` |
| 11 | `date`, `rows`, `flaggedCount` | For each of the 13 sector ETFs: the last 20 dates within the last 30 USO rows where both have a close, and the Pearson correlation of those closes (levels, Silva's `Correlation(close, compClose, 20)`). A row is `{id, correlation, flagged}`; `correlation` is null when the ETF is not stored, has fewer than 20 shared dates or zero variance. `flagged` is `correlation <= -0.75`. Rows are sorted by correlation, lowest first, nulls last. `date` is the newest USO date. | USO missing or fewer than 20 USO rows |
| 12 | `date`, `correlation20`, `correlation60`, `dxyChange20Pct`, `kwebNewLow`, `kwebBullishReversal`, `dxyDown`, `dxyStretched`, `setup` | On the dates where both KWEB and DXY have a close: Pearson correlation of the last 20 and last 60 closes. `dxyChange20Pct = 100 x (DXY close on the newest shared date / DXY close 20 shared dates earlier - 1)`. On the newest shared date `d`: `kwebNewLow` = KWEB low (close when null) on `d` is at or below the lowest low (close when null) of the 20 KWEB rows ending at `d`; `kwebBullishReversal` = KWEB open is not null, close > open and close > the previous KWEB close; `dxyDown` = DXY close < the previous DXY close (Yahoo's DXY open is not a session open, so it is not used); `dxyStretched` = DXY close >= 0.99 x the highest high (close when null) of the 20 DXY rows ending at `d`. `setup` = all four flags. | either input missing or fewer than 61 shared dates |
| 13 | `week`, `ratio`, `trend`, `distancePct`, `side`, `change52wPct` | Weekly ratio `SPX / DBC`. A least-squares line of `ln(ratio)` against `x` = days from 2012-01-02 divided by 7, fitted on the paired weeks with keys from 2012-01-02 to 2021-12-27, extended to the newest week. `trend` = the line value, `distancePct = 100 x (ratio / trend - 1)`, `side` = `"above"` when `distancePct >= 0`, else `"below"`. `change52wPct` uses the paired week 364 days earlier (null when absent). | either input missing or fewer than 400 paired weeks in the fit window |

### UI

A card "Cross-asset readouts" on `/markets`, in the `belowHeader` area after the Breadth-90 card.

| Row | Main value | State text |
| --- | --- | --- |
| #7 BTC / gold ROC(4) | `roc4` with sign and 2 decimals, "%" | "above 0" or "below 0", plus "crossed up" / "crossed down"; when `lastDownCross` exists: "down-cross week of <week>, BTC low <btcLow>: broken" or "not broken" |
| #9 SPX / HGX 10-week correlation | `correlation`, 2 decimals | "below 0 for N weeks" or "above 0" |
| #10 HGX peak divergence | `tradingDaysSincePeak` "trading days since the HGX peak (<peakDate>)" | "HGX <hgxChangePct>%, SPX <spxChangePct>%" |
| #11 USO 20-day correlation scan | `flaggedCount` "of 13 at -0.75 or lower" | the three lowest rows: "<id> <correlation>" |
| #12 KWEB / DXY | `correlation20`, 2 decimals | "setup: yes" or "setup: no", plus the four flags |
| #13 SPX / DBC vs 2012-2021 line | `distancePct` with sign, "%" | "above the line" or "below the line"; "52-week change <change52wPct>%" |

Each row also shows the newest input date ("data to <oldest lastDate of its inputs>"), "stale" when
`stale` is true, the reason when unavailable, and the grade: "research grade: not supported",
"research grade: weak" or "research grade: not graded". The card shows `researchOnlyNote`. It reloads
every 5 minutes (`CROSS_ASSET_REFRESH_MS = 300_000`), keeps the last data when a reload fails, shows
a retry button after a failed first load, and shows "Operator access required" when the read is
denied. It uses the existing tokens in light and dark mode.

## Alternatives considered

### Alternative A: add the series to `daily-prices`

Rejected. `daily-prices` appends only rows after the stored last date, refuses a missing series, and
checks a 2% seam. A Yahoo correction or a split could then never reach the stored rows, and every new
series would first need a manual `vertex:series:import`. It also reads IBKR first (see B).

### Alternative B: IBKR first, Yahoo for gaps (the documented source order)

Rejected for this job; recorded as a deliberate exception to the source order in
`docs/data-sources-and-platform-roles.md`. Reasons:

- BTC-USD, `^HGX` and `DX-Y.NYB` have no IBKR contract in `services/research/ibkr_history.py`, so they
  are Yahoo in any design.
- IBKR history allows about 6 requests per 120 s and `daily-prices` uses it in the same nightly
  window. 16 more IBKR units a night would push `daily-prices`, which feeds strategy gates, into
  paced runs.
- A series that switches between IBKR and Yahoo rows has a seam at each switch, and
  `market_daily_points` has no per-row source column.
- The card asks for "free Yahoo/IBKR daily series". These are research-display inputs, not
  execution or account data.

### Alternative C: keep live Yahoo reads and cache them

Rejected. The readouts need years of history (#10 five years, #13 since 2012). AGENTS.md rule 13 and
the card ask for storage in Postgres.

### Alternative D: store the readouts instead of daily rows

Rejected. Six readouts with fixed windows would need their own table and migration, and a changed
definition would need a recompute from inputs that are then not stored.

### Alternative E: a licensed CRB or BCOM series for #13

Rejected for now: no licensed commodity index feed is wired. DBC is a free, traded proxy.

## Risks and mitigations

| Risk | Impact | Detection | Mitigation |
| --- | --- | --- | --- |
| Yahoo stops or changes the chart API | readouts stop moving | run status `partial` or failed in `openbb.status`; job overdue after 30 h; `stale` flag on each readout | rerun with `--since`; the readouts show the newest date |
| Yahoo returns a bad value | one wrong close | none automatic beyond the range check | the next run replaces the last 10 days; older rows need a manual run with `--since` |
| A split (for example SOXX 3:1 in 2024) | old rows on the old scale | run info line "split on <date>" | the job reads the series again from 2011-12-01 in the same run |
| Yahoo rate-limits the rig | a series fails for the night | run warnings | 0.25 s between requests; the next hourly run retries |
| BTC weekly close differs from Silva's chart | #7 differs from his chart | none | the week rule is stated on the card's API (`week` field) and in this plan |
| Gold futures roll jumps in `GC=F` | small ROC(4) jumps near a roll | none | accepted; the grade "not supported" is shown |
| A readout looks like a trade signal | a person acts on it | none | the card and the API carry "Research context only. Not a trade signal." and the grade |
| Load of each read | 21 series from 2011-12-26, about 80,000 points per request | none | one indexed query per request; the card reloads every 5 minutes |

## Acceptance criteria

- A fetcher run prints `daily_series` rows for all 19 ids (real Yahoo, without ingest).
- `openbb.ingest` stores a cross-asset batch from `cross-asset-prices` and refuses it from any other
  job; `cross-asset-prices` cannot write `VIX`.
- `crossAsset.get` returns six readouts, each `ok` or `insufficient_data` with a reason, with the grade,
  inputs and `stale`; one missing input makes only its own readouts unavailable.
- `/markets` shows the card with six rows.
- After the live backfill, `crossAsset.get` on QuantVPS returns six `ok` readouts.

## Detailed Implementation Plan

Phase order: contract, collector, readouts, UI, docs. Phases 0 to 3 add tests. All paths are relative
to the repository root.

### Phase 0: contract (`packages/api/src/contracts/openbb.ts`)

1. Add `"cross-asset-prices"` to `OPENBB_JOBS`.
2. Add `OPENBB_CROSS_ASSET_SERIES_KINDS` (the 19 ids -> `"index"` for BTC-USD, SPX, HGX, DXY, else
   `"etf"`), `OPENBB_CROSS_ASSET_SERIES_IDS`, `OPENBB_CROSS_ASSET_SOURCE =
   "vertex-openbb cross-asset-prices: Yahoo chart"`, `openbbIsCrossAssetSeriesId` and
   `openbbSeriesJob(id)`.
3. `OPENBB_JOB_METADATA["cross-asset-prices"] = { label: "Cross-asset prices (Yahoo)", maxAgeHours: 30,
   schedule: "calendar", smartMoney: false }`; `OPENBB_JOB_TABLES["cross-asset-prices"] = ["daily_series"]`.
4. `jobWritesSeries`: `batch.rows.every((row) => openbbSeriesJob(row.seriesId) === job)`.
5. Add the ids to `OpenbbDailySeriesRowSchema.seriesId`.
6. `packages/api/src/server/openbb.ts` `ingest`: a cross-asset id gets its kind, the cross-asset
   source and `createIfMissing: true`.
7. Tests in `packages/api/src/openbb-server.test.ts`: ingest of a cross-asset batch (kind, source,
   `createIfMissing: true`); `cboe-vol-indices` with `SPX` refused; `cross-asset-prices` with `VIX`
   refused; `daily-prices` with `DBC` refused; the Python and TypeScript id lists are equal.

### Phase 1: collector (`services/openbb`)

1. `vertex_openbb/rows.py`: `CROSS_ASSET_IDS` (the 19 ids in the order of the stored-series table),
   added to the `daily_series` `seriesId` enum.
2. New `vertex_openbb/jobs/cross_asset.py`: `YAHOO_SYMBOLS`, `CHART_URL`, `parse_chart(series_id,
   text, first, last)` and `cross_asset_prices(ctx)` as in "Collector". `period1` is the UTC midnight
   one day before the start, `period2` the UTC midnight one day after `ctx.today` (both from
   `ctx.today`, never the wall clock); the symbol is URL-quoted with `quote(symbol, safe="")`. An id
   outside `YAHOO_SYMBOLS` in `--symbols` raises `ArgumentError` (exit 2).
3. `vertex_openbb/cli.py`: `JOBS`, `JOB_TABLES` (`("daily_series",)`) and `SYMBOL_JOBS`.
4. Tests: new `services/openbb/tests/test_cross_asset.py` (parse rules, time zones, bad payloads,
   a split in the window reads the series again, one failed series keeps the others, unknown id);
   add it to
   `services/research/tests/ci-suites-openbb.txt`. Hand-write
   `services/openbb/tests/fixtures/upstream/cross-asset-prices.json` (made-up prices in the recorded format), add the
   job to `ARGV` and `MADE_UP` in `services/openbb/tests/record.py`, then run
   `python tests/record.py --replay cross-asset-prices` to write `services/openbb/tests/fixtures/cross-asset-prices.json`.
   In `services/openbb/tests/fixtures/invalid-rows.json`, change the invalid `seriesId` example from `SPX` (now valid)
   to `NDX`.
5. `infra/openbb/rig/vertex-openbb.steps`: add
   `cross-asset-prices 330 3600 2 ~/.local/bin/vertex-openbb-run cross-asset-prices --window daily@00:30-06:00`
   after `yahoo-dividends`, and one header comment line.

### Phase 2: readouts (`packages/api`)

1. New `packages/api/src/contracts/cross-asset.ts`: the output schema of "API: crossAsset.get"
   (strict objects), `CROSS_ASSET_API_ERRORS` (as `MARKET_REGIME_API_ERRORS`), `crossAssetContract =
   { get }`. Register it in `packages/api/src/contract.ts` and export it from
   `packages/api/src/index.ts`.
2. New `packages/api/src/cross-asset-readouts.ts` (pure, no I/O): `CROSS_ASSET_INPUT_IDS`,
   `CROSS_ASSET_READ_FROM`, `CROSS_ASSET_GRADES` (card `vertex-fom-checks-batch2` updates it, with
   its test, when it grades #11 to #13), one function per readout and
   `computeCrossAssetReadouts(series: ReadonlyMap<string, MarketDailyColumns>, asOf: string)`. It
   reuses `pearson`, `isoWeekStart` and `toWeekly`. Tests in
   `packages/api/src/cross-asset-readouts.test.ts` with hand-built series: every readout `ok` and every
   unavailable reason, up and down crosses, a broken and an unbroken low, the BTC Sunday rule, the
   holiday Friday rule, zero variance, `stale`, nulls last in #11.
3. New `packages/api/src/server/cross-asset.ts`: `requireOperator`; a missing repository or a failed
   read gives every readout `insufficient_data` with "Missing: daily price series storage is not
   configured." or "Missing: daily price series read failed." (no upstream error text). Clock seam
   `setCrossAssetOptionsForTesting({ now })`. Register in `packages/api/src/server/router.ts`. Do not add it to the agent read-key
   list in `packages/api/src/server/operator-access.ts` (no read key). Test
   `packages/api/src/cross-asset-server.test.ts`: ok, missing repository, failed read, the
   `loadSeries` arguments.
4. Lists that enumerate procedures: add `crossAsset.get` to `REVIEWED_READS` in
   `packages/api/src/agent-viewer.test.ts` and to any other exact procedure list a test names.
5. `bun run openapi:generate`.

### Phase 3: UI (`apps/web`)

1. New `apps/web/src/components/portal/cross-asset-card.tsx`: an optional `gateway` prop that defaults
   to a browser gateway (`createApiClient(...).crossAsset.get({})`), as in `breadth-90-card.tsx`; the
   rows of "UI".
2. Test `apps/web/src/components/portal/cross-asset-card.test.tsx`: ok render, an unavailable row, a
   stale row, a failed first read and retry, a failed reload keeps the data, denied access.
3. `apps/web/src/app/(portal)/markets/page.tsx`: render `<CrossAssetCard />` inside `belowHeader`
   after `<Breadth90Card />`; in `apps/web/src/app/(portal)/markets/route-files.test.tsx` mock the card
   and expect it.

### Phase 4: docs and verification

1. `docs/vertex-rebuild/openbb.md`: the job-table row, a "Cross-asset prices" section and the
   ownership rule; `docs/data-sources-and-platform-roles.md`: the Yahoo-only exception of
   alternative B.
2. Verify: the focused vitest files, the OpenBB Python suite in the OpenBB venv
   (`PYTHONPATH=services/openbb python -m pytest services/openbb/tests`), `bun run verify:core`,
   `bun run test:unit:root`, and a real fetcher run without ingest
   (`cd services/openbb && python -m vertex_openbb cross-asset-prices --since 2011-12-01` in the
   OpenBB venv) with `computeCrossAssetReadouts` on its rows plus `GC=F` and `USO` from Yahoo: six
   `ok` readouts (2026-12-14: six `ok`; #10 peak 2024-10-18, HGX -24.7%, SPX +20.5%, 538 trading
   days).
3. Live, after merge and outside US market hours (owner rule 2026-11-16): web deploy per
   `infra/quant-vps/web/README.md`; `infra/openbb/rig/install.sh <sha>`; before the backfill check
   with `listSeries` that none of the 19 ids is stored under another source (if one is, stop and ask
   the owner; this card deletes no series); run
   `vertex-openbb-run cross-asset-prices --since 2011-12-01`; read `crossAsset.get` and the `/markets`
   card.
