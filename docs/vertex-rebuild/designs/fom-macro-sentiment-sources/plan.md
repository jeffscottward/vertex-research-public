# Macro and sentiment data sources and readouts (@figuringoutmoney #15, #16, #21)

- **Card:** `vertex-fom-macro-sentiment-sources`
- **Date:** 2026-12-17
- **Base:** `origin/vertex/rebuild-darkfactory-20260921` at `7d4f6334d`
- **Flow:** full (design → Goldfish review → implementation → verification → fresh-context review → CI → merge via `scripts/merge-pr`). Research and display only: nothing here opens, sizes, arms, or routes orders.
- **Standing rule (2026-12-10):** Vertex never opens or adds to a share position on any path. Every readout in this plan is research context only.

![Before: FRED equity/consumer-stress series and NAAIM exposure are not collected, and /quant-lab shows only current yield spreads. After: OpenBB jobs macro-sentiment (7 FRED series) and naaim-exposure (4 NAAIM series) write to openbb_macro_points in Postgres, macroSentiment.get computes readouts for #15, #16, and #21, and /markets and /quant-lab display current values, bands, staleness, and yield-curve un-inversion timing.](before-after.svg)

## System Context & Glossary

- **OpenBB ingestion pipeline:** Python jobs under `services/openbb/vertex_openbb/jobs/` print one `openbb-batch.v1` JSON document to stdout (containing `macro_points` rows carrying `seriesId`, `source`, `name`, `unit`, `frequency`, `date`, `value`). The TypeScript scheduler wrapper (`~/.local/bin/vertex-openbb-run` → `scripts/openbb/tick.ts`) validates the batch and posts chunks (max `2,000` rows per request) to `openbb.ingest`, which calls `OpenbbRepository.upsertMacroPoints(...)` to upsert metadata rows into `openbb_macro_series` (including `updated_at`) and observation rows into `openbb_macro_points`.
- **Acronyms:** **FRED** = Federal Reserve Economic Data (`fred.stlouisfed.org`); **Fed Z.1** = Federal Reserve Financial Accounts of the United States; **BEA** = Bureau of Economic Analysis; **BLS** = Bureau of Labor Statistics; **UMich** = University of Michigan; **NAAIM** = National Association of Active Investment Managers (weekly mean equity exposure spanning `-200%` leveraged short to `+200%` leveraged long); **UST** = US Treasury constant-maturity yield (`UST1M`..`UST30Y` from `fed-rates`); **pp** = percentage points.
- **Rule IDs & research grade:** `@figuringoutmoney` gap analysis ([`docs/specs/research/figuringoutmoney-gap-analysis.md`](../../../specs/research/figuringoutmoney-gap-analysis.md)) cross-checks Michael Silva's signals against Vertex's trading master-rule catalog (e.g., `lifegoalinvestments:indicator:6`, `lifegoalinvestments:regime:4`, `lars-schmeldtenkopf:indicator:1`). Signals `#15`, `#16`, and `#21` have not yet been backtested on Vertex data, so `macroSentiment.get` reports `researchGrade: "not graded"` (matching `CrossAssetCard` and `MacroReentryCard`).
- **Rule 13 (no JSON data files):** Runtime application and collector data lives in Postgres only (`bun run test:json-data` enforces this). Recorded unit-test fixtures under `services/openbb/tests/fixtures/` and generated `packages/api/openapi.json` are permitted non-data artifacts.
- **Operator-only auth:** `requireOperator` in `packages/api/src/server/operator-access.ts` restricts readouts to authenticated operators (non-operators receive `403 FORBIDDEN`, rendered via `OperatorAccessRequired`).

## Problem

The `@figuringoutmoney` gap analysis identified three free macro and sentiment signals that Vertex cannot display today because their upstream series are missing or incomplete:

| # | Signal | Current Vertex state | Gap |
| --- | --- | --- | --- |
| 15 | Buffett Indicator (US corporate equity market value / GDP) | Partial (`fed-rates` and `fred-keyless` exist, no equity market cap or nominal GDP series) | Ingest active FRED components and compute ratio, historical percentile, and valuation band (`lifegoalinvestments:indicator:6`, `shaantheinvestor-instagram:regime:5`) |
| 16 | Consumer Stress, Unemployment & Yield-Curve Un-inversion | Partial (`T10Y2Y`, `T10Y3M`, and `UST*` yields exist; `/quant-lab` shows current spread and `inverted` flag only) | Ingest UMich sentiment, unemployment, credit card delinquency, revolving credit, and commercial bank deposits; surface yield-curve inversion and un-inversion timing (`lifegoalinvestments:regime:4`) |
| 21 | NAAIM Exposure Index | Missing | Ingest free public NAAIM table from `naaim.org`, handle HTML schema drift gracefully, disclose its 3-month public delay, and display contrarian extreme-reading bands (`lars-schmeldtenkopf:indicator:1`) |

## Live-Verified Data Sources (2026-12-17)

All upstream endpoints were verified live on `2026-12-17`:

1. **Discontinued FRED series (do not use):** `WILL5000INDFC` and `WILL5000PRFC` return **HTTP 404** on FRED (`fredgraph.csv`). Wilshire removed those series from FRED in 2024.
2. **Active keyless FRED CSV (`https://fred.stlouisfed.org/graph/fredgraph.csv?id={fred_id}&cosd={start}`):**
   Fetched with `requests` default `User-Agent` via `ctx.up.http_text` (custom `User-Agent` headers stall FRED responses, as documented in `services/openbb/vertex_openbb/upstream.py`):
   - `NCBEILQ027S` — Nonfinancial Corporate Business; Corporate Equities; Liability, Level (Fed Z.1, quarterly, `millions of usd`). Latest `2026-07-01`: `84,181,482` (`$84.18T`).
   - `GDP` — Gross Domestic Product (BEA, quarterly, `billions of usd`). Latest `2026-07-01`: `33,056.203` (`$33.06T`).
     Ratio check: `(NCBEILQ027S / 1000) / GDP * 100` = `254.66%` on `2026-07-01`. **Proxy caveat:** Fed Z.1 `NCBEILQ027S` measures nonfinancial corporate equities (including closely-held equity and excluding financial-sector equities), so it runs ~30–50 percentage points higher than Wilshire 5000 / GDP; Vertex labels this explicitly in `proxyNote`.
   - `UMCSENT` — University of Michigan Consumer Sentiment (monthly, `index`, 1-month FRED licensing lag). Latest `2026-10-01`: `48.0`.
   - `UNRATE` — Unemployment Rate (BLS, monthly, `percent`). Latest `2026-11-01`: `4.0%`.
   - `DRCCLACBS` — Delinquency Rate on Credit Card Loans, All Commercial Banks (quarterly, `percent`). Latest `2026-07-01`: `2.83%`.
   - `REVOLSL` — Revolving Consumer Credit Owned and Securitized (monthly, `millions of usd`). Latest `2026-10-01`: `1,361,299.66` (`$1.36T`).
   - `DPSACBW027SBOG` — Deposits, All Commercial Banks (weekly, `billions of usd`). Latest `2026-12-02`: `19,929.192` (`$19.93T`).
3. **Active free public NAAIM endpoint (`https://index.naaim.org/embeddable/table`):**
   - HTTP 200 HTML table with columns `Date` (`MM/DD/YYYY`), `NAAIM Number`, `Bearish`, `Quarter 1`, `Quarter 2`, `Quarter 3`, `Bullish`, `Deviation`. (`Quarter 1/2/3` quartiles are omitted; mean + min/max/stddev capture extreme crowding and dispersion.)
   - 132 weekly observations (`2024-03-13` through `2026-09-16` as of `2026-12-17`; newest `09/16/2026`: `NAAIM Number = 71.92`, `Bearish = -50`, `Bullish = 200`, `Deviation = 53.76`).
   - **Verified publication delay:** public NAAIM data carries a **3-month (~90-day) publication delay**; current-week data requires a paid subscription. Vertex displays this delay prominently on the readout and calibrates staleness accordingly.

## Goals and Non-Goals

### Goals

- Collect 7 FRED series in `macro-sentiment` and 4 NAAIM series (`NAAIM_EXPOSURE`, `NAAIM_BEARISH`, `NAAIM_BULLISH`, `NAAIM_STDDEV`) in `naaim-exposure`, writing through `openbb.ingest` into existing Postgres tables `openbb_macro_series` and `openbb_macro_points` (zero new tables, zero migrations, zero JSON data files).
- Compute structured research readouts in one operator-only, read-only oRPC procedure `macroSentiment.get` (`GET /macro-sentiment`) backed by a pure deterministic TypeScript engine (`packages/api/src/macro-sentiment-readouts.ts`).
- Reuse one shared `computeYieldCurveTiming` helper across both `macroSentiment.get` (`/markets`) and `apps/web/src/features/quant-lab/yield-curve.ts` (`/quant-lab`).
- Display the readouts in a new `MacroSentimentCard` (`data-workspace="macro-sentiment"`) on `/markets` (dark and light themes, 375 px and 1440 px), format `millions of usd` / `billions of usd` compactly in `formatMacroValue`, and surface yield-curve inversion and un-inversion timing on `/quant-lab`.

### Non-Goals

- No trade execution, strategy arming, risk-limit change, alert webhook, or live QuantVPS deploy.
- No REITs + Fed-hikes sub-model from `#15` (only Buffett Indicator valuation ratio/percentile/bands).
- No new database table or migration (reuses `openbb_macro_series` and `openbb_macro_points`).
- No edits to `fred-keyless` schedules/fixtures or paid NAAIM subscription scraping.

## Alternatives Considered

1. **Extend `fred-keyless` vs dedicated `macro-sentiment` + `naaim-exposure` jobs:**
   - Extending `fred-keyless` (`every_s = 21600`, `ctx.start(400)`) would fetch only ~4 quarters of `NCBEILQ027S`/`GDP` (insufficient for a historical percentile) and break existing `fred-keyless` fixtures.
   - Bundling FRED CSVs with `index.naaim.org` HTML scraping into a single job would hide permanent NAAIM breakage under `status: "partial"` (which `openbb-overdue.ts` treats as usable, suppressing overdue alerts and `blocked_upstream` backoff). Splitting `macro-sentiment` (FRED) and `naaim-exposure` (NAAIM) isolates fault domains cleanly.
2. **Buffett equity proxy (`NCBEILQ027S` vs Wilshire/ETF proxy):**
   - `WILL5000*` on FRED returns HTTP 404. ETF proxies (`VTI`/`SPY`) lack a total-market-cap divisor. Fed Z.1 `NCBEILQ027S` is free, keyless, authoritative, and spans 1945–present; its nonfinancial+closely-held scope difference is disclosed via `proxyNote`.
3. **API placement (`macroSentiment.get` vs extending `openbb.macro` or `crossAsset.get`):**
   - `openbb.macro` returns raw generic series rows without domain readouts; `crossAsset.get` reads `market_daily_series` (Yahoo daily prices) rather than `openbb_macro_points`. A dedicated `macroSentiment.get` mirrors `crossAsset.get` and `macroReentry.get` with a clean, typed contract.
4. **Read horizon (single `1947-01-01` query vs split `Promise.all` reads):**
   - Querying all 13 series from 1947 would scan and discard decades of daily/weekly rows on every `/markets` load. Two parallel queries (`["NCBEILQ027S", "GDP"]` from `1950-01-01` ~620 rows; remaining 11 series from `addDays(asOf, -1825)` 5-year window) keep DB transfer and memory small.

## Risks & Mitigations

1. **Unbounded third-party HTML response from `index.naaim.org`:** Enforce a 2 MB byte-length cap (`MAX_NAAIM_HTML_BYTES = 2_000_000`) inside `parse_naaim_table` before feeding `HTMLParser`; reject oversized or non-table payloads cleanly with `ValueError`.
2. **Deploy-order overdue pager coupling:** Adding `macro-sentiment` and `naaim-exposure` to `OPENBB_JOBS` enrolls both in `OPENBB_MONITORED_OVERDUE_KEYS`. Any off-hours deploy card must deploy `vertex-openbb` (and trigger one initial run of both jobs) before or alongside `vertex-web` so `lastOkAt` is populated before overdue checks evaluate.
3. **Stage-2 FRED request bursts:** `macro-sentiment` runs once daily (`every_s = 86400`), consumer series default to a compact 550-day window (~150 rows total), and `naaim-exposure` runs in its own job so stalled FRED responses can never starve NAAIM collection.
4. **Yield-curve window truncation:** Any inversion already active at the start of the queried history window sets `windowTruncated: true` so the UI displays `"Inverted since at least <date>"` rather than fabricating a false start date.

## Architecture and Design Decisions

### Requirement Classification

- **Core:** Strict TypeScript, oRPC contract + OpenAPI snapshot, Drizzle Postgres persistence via existing `openbb` repository, 100% coverage on new TS files, zero JSON data files.
- **Capability:** OpenBB `macro-sentiment` and `naaim-exposure` jobs in `services/openbb` + `infra/openbb/rig/vertex-openbb.steps`.
- **Convention:** Research-only disclaimer + `"not graded"` research grade, calibrated staleness + `ingestUpdatedAt` freshness, dark + light semantic UI tokens.
- **Implementation:** Stdlib `html.parser` for `index.naaim.org/embeddable/table`; shared `fetch_fred_series` helper in `services/openbb/vertex_openbb/jobs/series.py`.

### Readout Computation, Bands, and Staleness Thresholds

All readout computations live in a pure, deterministic TypeScript module `packages/api/src/macro-sentiment-readouts.ts` reusing `addDays` and `daysBetween` from `packages/api/src/cross-asset-readouts.ts`. `asOf` is the current `America/New_York` calendar date (`YYYY-MM-DD`, via `newYorkDate`). Points dated after `asOf` are ignored.

1. **Buffett Indicator (`#15`):**
   - Inputs: `NCBEILQ027S` (`millions of usd`) and `GDP` (`billions of usd`).
   - Aligned quarterly pairs: dates present in both series where `GDP > 0` and `NCBEILQ027S > 0`. If `0` aligned pairs exist, `status = "insufficient_data"`.
   - Ratio (%): `round((ncbeilq027s / (gdp * 1000)) * 100, 2)`. Display-ready trillions: `equitiesUsdTrillions = ncbeilq027s / 1_000_000`, `gdpUsdTrillions = gdp / 1_000`.
   - Historical percentile (`0..100`): `100 * count(v < latest) / (n - 1)` when `n >= 20`, else `null` (matching `openbbIvPercentile`).
   - Valuation bands: `below_80` (`< 80`), `fair_80_120` (`80 <= r < 120`), `overvalued_120_200` (`120 <= r < 200`), `extreme_above_200` (`>= 200`).
   - Staleness: `daysBetween(latestDate, asOf) > 275` (quarterly Z.1 quarter-start stamp: ~160d lag + ~91d cycle + 24d buffer).
   - `proxyNote`: `"Fed Z.1 nonfinancial corporate equities / nominal GDP (excludes financials, includes closely-held equity; typically 30-50 pp above Wilshire 5000 / GDP)."`

2. **Consumer Stress, Unemployment & Yield-Curve Timing (`#16`):**
   - Per-indicator availability: each of the 5 FRED stress indicators (`umichSentiment`, `unemployment`, `creditCardDelinquency`, `revolvingCredit`, `bankDeposits`) computes its own `status: "ok" | "insufficient_data"`, `latestDate`, `value`, `stale`, and `ingestUpdatedAt`. The composite `consumerStress.status` is `"ok"` if at least one of the 5 stress indicators or 2 yield-curve timings is available, else `"insufficient_data"`.
   - Prior-year matching helper: find the latest point on or before `addDays(latestDate, -365)` within `maxLagDays` (`45` days for monthly/weekly series, `100` days for quarterly `DRCCLACBS`). If none exists, `yoyChange` / `yoyChangePct` is `null`. For `yoyChangePct`, if `prior <= 0`, return `null`.
   - Series specifics & calibrated staleness:
     - `UMCSENT`: `depressed = value < 65`; `yoyChange = value - prior`; stale if `> 110` days.
     - `UNRATE`: `min12m` = minimum over the last `12` monthly observations (returns `null` if fewer than 12 observations); `riseFrom12mLow = min12m === null ? null : value - min12m`; `turningUp = riseFrom12mLow === null ? null : riseFrom12mLow >= 0.5`; stale if `> 75` days.
     - `DRCCLACBS`: value in `%`, `yoyChange` in pp; stale if `> 275` days.
     - `REVOLSL`: value converted to billions USD (`value / 1000`), `yoyChangePct`; stale if `> 110` days.
     - `DPSACBW027SBOG`: value in billions USD, `yoyChangePct`, `decliningYoy = yoyChangePct === null ? null : yoyChangePct < 0`; stale if `> 30` days.
   - **Unified `computeYieldCurveTiming(points, asOf)`:**
     - Shared by `macroSentiment.get` (for `T10Y2Y` and `T10Y3M` over 5 years) and `apps/web/src/features/quant-lab/yield-curve.ts` (for date-aligned `UST10Y - UST2Y` and `UST10Y - UST3M` over `YIELD_CURVE_HISTORY_DAYS = 380`).
     - Filter points with `date <= asOf`, sort ascending by date. If empty, return `state: "no_reading"`, all numeric/date fields `null`, `stale: false`, `windowTruncated: false`.
     - `stale = daysBetween(latest.date, asOf) > 10`.
     - If `latest.value < 0`: walk backwards while `value < 0` to find `invertedSince`; `windowTruncated = runStartIndex === 0`; `daysInState = daysBetween(invertedSince, latest.date)`; `state = "inverted"`, `uninvertedOn = null`, `daysSinceUninversion = null`.
     - If `latest.value >= 0`: scan for the most recent unbroken run of `>= 5` consecutive observations `< 0` (`YIELD_CURVE_INVERSION_MIN_RUN = 5`). If found, `uninvertedOn` is the first observation date after that run (`>= 0`), `daysSinceUninversion = daysBetween(uninvertedOn, latest.date)`, `state = daysSinceUninversion <= 365 ? "uninverted_recently" : "normal"`, `invertedSince = null`, `daysInState = null`, `windowTruncated = false`. If no `>= 5`-observation inversion run exists in the window, `state = "normal"`, `uninvertedOn = null`, `daysSinceUninversion = null`.
     - Context note shown on `/markets` and `/quant-lab`: `"Un-inversion timing context: historically, recessions follow curve un-inversion more closely than initial inversion. Research context only."`

3. **NAAIM Exposure Index (`#21`):**
   - Required series: `NAAIM_EXPOSURE`. Optional dispersion series aligned by exact `latestDate`: `NAAIM_BEARISH`, `NAAIM_BULLISH`, `NAAIM_STDDEV` (`null` when absent or date-mismatched).
   - Extreme-reading bands: `extreme_bullish` (`> 100`), `neutral` (`50 <= v <= 100`), `extreme_bearish` (`< 50`).
   - 4-week change: target `addDays(latestDate, -28)`; pick the observation within `±7` days minimizing `|daysBetween(point.date, target)|` (ties break toward the earlier observation); emit both `change4w` and `priorDate4w` so operators see the 3-month-delayed comparison span.
   - Delay & staleness: `publicDelayDays: 90`, `delayNote: "Public naaim.org data carries a 3-month publication delay."`, `stale: daysBetween(latestDate, asOf) > 115` (90d delay + 25d buffer), plus `ingestUpdatedAt`.

## Detailed Implementation Plan

### Target Scope & File Boundary

**Create:**

- `docs/vertex-rebuild/designs/fom-macro-sentiment-sources/plan.md`
- `docs/vertex-rebuild/designs/fom-macro-sentiment-sources/before-after.svg`
- `docs/vertex-rebuild/designs/fom-macro-sentiment-sources/goldfish_review_report.md`
- `services/openbb/vertex_openbb/jobs/macro_sentiment.py`
- `services/openbb/tests/test_macro_sentiment.py`
- `services/openbb/tests/fixtures/upstream/macro-sentiment.json`
- `services/openbb/tests/fixtures/macro-sentiment.json`
- `services/openbb/tests/fixtures/upstream/naaim-exposure.json`
- `services/openbb/tests/fixtures/naaim-exposure.json`
- `packages/api/src/contracts/macro-sentiment.ts`
- `packages/api/src/macro-sentiment-readouts.ts`
- `packages/api/src/macro-sentiment-readouts.test.ts`
- `packages/api/src/server/macro-sentiment.ts`
- `packages/api/src/macro-sentiment-server.test.ts`
- `apps/web/src/components/portal/macro-sentiment-card.tsx`
- `apps/web/src/components/portal/macro-sentiment-card.test.tsx`

**Modify:**

- `services/openbb/vertex_openbb/jobs/macro.py`
- `services/openbb/vertex_openbb/jobs/series.py`
- `services/openbb/vertex_openbb/cli.py`
- `services/openbb/tests/record.py`
- `infra/openbb/rig/vertex-openbb.steps`
- `docs/vertex-rebuild/openbb.md`
- `docs/data-sources-and-platform-roles.md`
- `packages/api/src/contracts/openbb.ts`
- `packages/api/src/contract.ts`
- `packages/api/src/server/router.ts`
- `packages/api/src/index.ts`
- `packages/api/openapi.json` (generated via `bun run openapi:generate`)
- `packages/api/src/agent-viewer.test.ts`
- `apps/web/src/features/openbb/view-model.ts`
- `apps/web/src/features/openbb/view-model.test.ts`
- `apps/web/src/features/quant-lab/yield-curve.ts`
- `apps/web/src/features/quant-lab/yield-curve.test.ts`
- `apps/web/src/components/portal/quant-lab-yield-curve.tsx`
- `apps/web/src/components/portal/quant-lab-yield-curve.test.tsx`
- `apps/web/src/app/(portal)/markets/page.tsx`
- `apps/web/src/app/(portal)/markets/route-files.test.tsx`

### Step 1: OpenBB Python Collectors & Fixtures

1. **`services/openbb/vertex_openbb/jobs/macro.py`**: add the 11 series metadata entries (`NCBEILQ027S`, `GDP`, `UMCSENT`, `UNRATE`, `DRCCLACBS`, `REVOLSL`, `DPSACBW027SBOG`, `NAAIM_EXPOSURE`, `NAAIM_BEARISH`, `NAAIM_BULLISH`, `NAAIM_STDDEV`) to `SERIES`.
2. **`services/openbb/vertex_openbb/jobs/series.py`**: extract `async def fetch_fred_series(ctx, pairs, start, rows)` and reuse it in `fred_keyless` (preserving identical behavior and fixtures).
3. **`services/openbb/vertex_openbb/jobs/macro_sentiment.py`**:
   - `BUFFETT_FRED_SERIES = (("NCBEILQ027S", "NCBEILQ027S"), ("GDP", "GDP"))` (default start `date(1950, 1, 1)` when `ctx.since is None`, else `ctx.since`).
   - `CONSUMER_FRED_SERIES = (("UMCSENT", "UMCSENT"), ("UNRATE", "UNRATE"), ("DRCCLACBS", "DRCCLACBS"), ("REVOLSL", "REVOLSL"), ("DPSACBW027SBOG", "DPSACBW027SBOG"))` (default start `ctx.start(550)`).
   - `NAAIM_TABLE_URL = "https://index.naaim.org/embeddable/table"`, `MAX_NAAIM_HTML_BYTES = 2_000_000`.
   - `parse_naaim_table(html: str, first: str | None = None) -> tuple[list[dict[str, Any]], list[str]]`: rejects HTML > 2 MB with `ValueError`; uses stdlib `HTMLParser`; locates a `<table>` whose header row contains `date` and `naaim number` (case-insensitive); parses `<tr>` rows with or without `<tbody>`; strips trailing `%` before `num(...)`; converts `MM/DD/YYYY` -> `YYYY-MM-DD`; deduplicates duplicate dates (last wins); verifies at least one valid `(date, NAAIM Number)` row parsed BEFORE filtering by `day >= first` (so a recent `--since` returns `([], warnings)` cleanly); returns missing optional dispersion headers (`bearish`, `bullish`, `deviation`) as warnings.
   - `async def macro_sentiment(ctx)` and `async def naaim_exposure(ctx)`: reject `--symbols` defensively (`_no_symbols(ctx)`); `cli.py` rejects `--until`; handle `text is None` (HTTP 404) via `ctx.failed(...)`.
4. **`services/openbb/vertex_openbb/cli.py`**: register `"macro-sentiment"` and `"naaim-exposure"` in `JOBS` and `JOB_TABLES` (`("macro_points",)`).
5. **`services/openbb/tests/record.py`** + fixtures: add both jobs to `ARGV` and `MADE_UP`, create trimmed realistic upstream fixtures under `services/openbb/tests/fixtures/upstream/{macro-sentiment,naaim-exposure}.json`, and run `~/.local/share/vertex-openbb/venv/bin/python services/openbb/tests/record.py --replay macro-sentiment naaim-exposure` to generate matching output fixtures with the venv's exact `openbbVersion`.
6. **`services/openbb/tests/test_macro_sentiment.py`**: comprehensive unit tests for `parse_naaim_table`, `macro_sentiment`, and `naaim_exposure` (including size cap, no `<tbody>`, `%` cells, reordered columns, missing optional header warning, `--since` inside 90d delay, HTTP 404, partial FRED failure, `--symbols` and `--until` exit 2).
7. **`infra/openbb/rig/vertex-openbb.steps`**, **`docs/vertex-rebuild/openbb.md`**, **`docs/data-sources-and-platform-roles.md`**: add both stage-2 daily steps (`every_s = 86400`, `timeout_s = 330`) and document both jobs and all 11 series.

### Step 2: oRPC Contracts, Pure Readout Engine, Server Handler & OpenAPI

1. **`packages/api/src/contracts/openbb.ts`**: add `"macro-sentiment"` (`label: "Macro & sentiment (FRED)"`, `maxAgeHours: 48`, `schedule: "calendar"`, `smartMoney: false`) and `"naaim-exposure"` (`label: "NAAIM exposure index"`, `maxAgeHours: 48`, `schedule: "calendar"`, `smartMoney: false`) to `OPENBB_JOBS`, `OPENBB_JOB_METADATA`, and `OPENBB_JOB_TABLES` (`["macro_points"]`).
2. **`packages/api/src/contracts/macro-sentiment.ts`**:
   - Constants: `MACRO_SENTIMENT_RESEARCH_ONLY_NOTE = "Research context only. Not a trade signal."`, `MACRO_SENTIMENT_RESEARCH_GRADE = "not graded"`, `YIELD_CURVE_TIMING_CONTEXT_NOTE = "Un-inversion timing context: historically, recessions follow curve un-inversion more closely than initial inversion. Research context only."`, `NAAIM_PUBLIC_DELAY_DAYS = 90`, `NAAIM_PUBLIC_DELAY_NOTE = "Public naaim.org data carries a 3-month publication delay."`, `BUFFETT_PROXY_NOTE`.
   - Error map: `MACRO_SENTIMENT_API_ERRORS` (`BAD_REQUEST: 400`, `FORBIDDEN: 403`, `UNAUTHORIZED: 401`).
   - Exact schemas (`strict()`):
     - `BuffettValuationBandSchema = z.enum(["below_80", "fair_80_120", "overvalued_120_200", "extreme_above_200"])`
     - `BuffettIndicatorReadoutSchema`: `{ status: "ok" | "insufficient_data", reason: string | null, latestDate: isoDate | null, ratioPct: number | null, percentile: number | null, band: BuffettValuationBand | null, equitiesUsdTrillions: number | null, gdpUsdTrillions: number | null, alignedQuarters: int, stale: boolean, ingestUpdatedAt: isoTimestamp | null, proxyNote: literal }`
     - `ConsumerIndicatorBase`: `{ status: "ok" | "insufficient_data", reason: string | null, latestDate: isoDate | null, value: number | null, stale: boolean, ingestUpdatedAt: isoTimestamp | null }`
     - `ConsumerStressReadoutSchema`: `{ status: "ok" | "insufficient_data", reason: string | null, umichSentiment: base + { yoyChange: number | null, depressed: boolean | null }, unemployment: base + { min12m: number | null, riseFrom12mLow: number | null, turningUp: boolean | null }, creditCardDelinquency: base + { yoyChange: number | null }, revolvingCredit: base + { yoyChangePct: number | null }, bankDeposits: base + { yoyChangePct: number | null, decliningYoy: boolean | null }, yieldCurve: { spread2s10s: YieldCurveTimingSchema, spread3m10y: YieldCurveTimingSchema, contextNote: literal } }`
     - `YieldCurveTimingStateSchema = z.enum(["inverted", "uninverted_recently", "normal", "no_reading"])`
     - `YieldCurveTimingSchema`: `{ state: YieldCurveTimingState, latestDate: isoDate | null, latestSpread: number | null, invertedSince: isoDate | null, daysInState: int | null, uninvertedOn: isoDate | null, daysSinceUninversion: int | null, windowTruncated: boolean, stale: boolean, ingestUpdatedAt: isoTimestamp | null }`
     - `NaaimBandSchema = z.enum(["extreme_bullish", "neutral", "extreme_bearish"])`
     - `NaaimExposureReadoutSchema`: `{ status: "ok" | "insufficient_data", reason: string | null, latestDate: isoDate | null, value: number | null, band: NaaimBand | null, change4w: number | null, priorDate4w: isoDate | null, bearish: number | null, bullish: number | null, stdDev: number | null, publicDelayDays: literal(90), delayNote: literal, stale: boolean, ingestUpdatedAt: isoTimestamp | null }`
     - `MacroSentimentOutputSchema`: `{ asOf: isoDate, researchGrade: literal("not graded"), researchOnlyNote: literal, buffett: BuffettIndicatorReadoutSchema, consumerStress: ConsumerStressReadoutSchema, naaim: NaaimExposureReadoutSchema }`
   - Route: `GET /macro-sentiment`, `operationId: "macroSentiment.get"`, `tags: ["Market context"]`.
3. **`packages/api/src/macro-sentiment-readouts.ts`**: pure engine implementing all formulas, split input ID lists (`MACRO_SENTIMENT_BUFFETT_IDS`, `MACRO_SENTIMENT_RECENT_IDS`, `MACRO_SENTIMENT_BUFFETT_FROM = "1950-01-01"`, `MACRO_SENTIMENT_RECENT_LOOKBACK_DAYS = 1825`), `computeYieldCurveTiming`, `computeMacroSentimentReadouts`, and `unavailableMacroSentimentReadouts`.
4. **`packages/api/src/server/macro-sentiment.ts`**: operator-only handler running two parallel `readOpenbbMacro` queries (`Promise.all`) with `setMacroSentimentOptionsForTesting` clock seam; returns fixed operator-safe unavailable reasons if repository is unconfigured (`"Missing: OpenBB macro series storage is not configured."`) or throws (`"Missing: OpenBB macro series read failed."`).
5. **Wiring, OpenAPI & Tests:** mount in `contract.ts` and `router.ts`; export `contracts/macro-sentiment.ts` and `computeYieldCurveTiming` from `packages/api/src/index.ts`; add `"macroSentiment.get"` to `packages/api/src/agent-viewer.test.ts`; run `bun run openapi:generate`; add `macro-sentiment-readouts.test.ts` and `macro-sentiment-server.test.ts` at 100% coverage.

### Step 3: Portal UI Readouts & Tests

1. **`apps/web/src/features/openbb/view-model.ts`** & **`view-model.test.ts`**: format `"millions of usd"` (`value * 1e6`) and `"billions of usd"` (`value * 1e9`) compactly as `$84.2T` / `$1.36T` / `$19.9T` in `formatMacroValue`.
2. **`apps/web/src/features/quant-lab/yield-curve.ts`** & **`apps/web/src/components/portal/quant-lab-yield-curve.tsx`**:
   - Import `computeYieldCurveTiming` from `@darkfactory/api`.
   - Keep `YIELD_CURVE_HISTORY_DAYS = 380`. Compute date-aligned `UST10Y - UST2Y` and `UST10Y - UST3M` series and attach `timing2s10s` and `timing3m10y` to `YieldCurveView` (passing `asOf` = newest date across rows or `now`).
   - Render a timing summary line (`data-slot="yield-curve-timing"`) when either `timing2s10s` or `timing3m10y` is `"inverted"` or `"uninverted_recently"` (naming `"since at least <date>"` if `windowTruncated` is true), plus the research-only un-inversion context note.
   - Update `yield-curve.test.ts` and `quant-lab-yield-curve.test.tsx` at 100% coverage.
3. **`apps/web/src/components/portal/macro-sentiment-card.tsx`** & **`apps/web/src/app/(portal)/markets/page.tsx`**:
   - Root `<section data-workspace="macro-sentiment" aria-labelledby="macro-sentiment-title">` reusing `StatusBadge`, `OperatorAccessRequired`, `describeApiFailure`, `Button` (`min-h-11 min-w-11` manual Refresh button + `MACRO_SENTIMENT_REFRESH_MS = 300_000` polling, preserving ready data with inline refresh error if a refresh fails).
   - Badge tones:
     - Buffett: `below_80` (`success`), `fair_80_120` (`neutral`), `overvalued_120_200` (`warning`), `extreme_above_200` (`destructive`).
     - NAAIM: `extreme_bullish` (`warning`), `neutral` (`neutral`), `extreme_bearish` (`success`).
     - Yield-curve timing: `inverted` (`destructive`), `uninverted_recently` (`warning`), `normal` (`neutral`), `no_reading` (`neutral`).
   - Mount `<MacroSentimentCard />` below `<CrossAssetCard />` in `apps/web/src/app/(portal)/markets/page.tsx` and update `apps/web/src/app/(portal)/markets/route-files.test.tsx`.
   - Add `apps/web/src/components/portal/macro-sentiment-card.test.tsx` at 100% coverage.

### Step 4: Verification, Screenshots, Review, and Merge

1. Run Python tests: `~/.local/share/vertex-openbb/venv/bin/pytest services/openbb/tests`.
2. Run focused Vitest suites + `bun run test:json-data` + `bun run openapi:check` + `bun run verify:prepush`.
3. Capture dark-mode browser screenshots of `/markets` and `/quant-lab` at 375 px and 1440 px using headless Chrome on the rig (labelled `MOCK` if fixture-rendered).
4. Open draft PR against `vertex/rebuild-darkfactory-20260921`, attach `pr-visual`, run fresh-context code review at HEAD until 0 open findings, add `Agent review: <40-char head SHA>` and `Owner decision: not needed (...)`, mark PR ready, watch `ci-gate` to green, and merge via `scripts/merge-pr`.
5. File a separate planned off-hours deploy card (`risk service-deploy`, `stack vertex`) for `vertex-openbb` (initial run of `macro-sentiment` and `naaim-exposure`) + `vertex-web`.
