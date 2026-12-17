# Design Plan: Stored Daily Series for US02Y and 10Y-2Y on the Market Health Board

![Before vs After Data Flow (illustrative MOCK numbers)](./before-after.svg)

## Problem Statement

Draft [PR #621](https://github.com/jeffscottward/vertex-research-public/pull/621) added macro yield tiles (`US10Y`, `US02Y`, `MOVE`, and derived `10Y-2Y`) to the `/markets` Market Health board. Code review round 3 left two open findings:

1. **P1 (Stale thin futures feed):** `US02Y` currently fetches Yahoo Finance `2YY=F` (CBOT 2-Year Yield futures). `2YY=F` is thinly traded and often returns a single bar that is days old, leaving both `US02Y` and `10Y-2Y` stale or missing change and sparkline values.
2. **P2 (Unreliable futures session-date heuristic):** Thin futures bars are stamped at last trade time rather than a reliable session boundary, so `yahooSessionDate` can assign the wrong session date to `2YY=F` when attempting to pair `^TNX` and `2YY=F` for `10Y-2Y`.

## Goals and Non-Goals

- **Goal:** Source `US02Y` from the stored PostgreSQL daily series (`market_daily_series`, populated in percent from keyless FRED `DGS2` by the `cross-asset-prices` OpenBB job in `services/openbb/vertex_openbb/jobs/cross_asset.py`) and compute `10Y-2Y` in basis points from stored daily `TNX` (populated in percent by `services/openbb/vertex_openbb/jobs/daily_prices.py`) minus `US02Y`, paired by exact `YYYY-MM-DD` calendar date. Remove `2YY=F` and the `yahooSessionDate` heuristic.
- **Preserved unchanged:** Interactive Brokers (`IBKR`) and Yahoo Finance tiles (`ES`, `NQ`, `RTY`, `YM`, `SPY`, `QQQ`, `IWM`, `DIA`, `VIX`, `GC`, `CL`, `DXY`, `US10Y` via `^TNX`, `MOVE` via `^MOVE`), backtest `STRATEGY_SERIES_IDS` (`packages/api/src/strategy-dsl.ts`), and Python OpenBB ingestion jobs.
- **Non-goals:** Order placement, execution, trading arming, risk-limit edits, new database migrations (`market_daily_series` and `TNX`/`US02Y` ingestion already exist), or deploying `vertex-web` to QuantVPS (the production web host; handled by a separate off-hours `service-deploy` card after PR #621 merges).

## Requirement Classification

- **Core:** Strict Zod oRPC contract validation (`packages/api/src/contracts/market-health.ts`), 100% statement/branch/function/line test coverage on market-health source files, generated OpenAPI snapshot parity (`packages/api/openapi.json`, exempt as a generated artifact under the no-JSON-data-files policy), and read-only operator access (`requireOperator`).
- **Convention:** PostgreSQL access strictly via `context.repositories.marketDailySeries` (Drizzle repository in `packages/db/src/server/market-daily-series.ts`); fail closed to `no_quote` with `null` values (never zero) on missing data or storage failures; honest freshness labels (never display `IBKR Live` or a synthetic `00:00 UTC` timestamp for daily closes).
- **Implementation:** Single batched, timeout-bounded `marketDailySeries.loadSeries(["US02Y", "TNX"], { from, to })` query covering the last 90 calendar days, reusing `CalendarDateSchema`, `newYorkDate`, and `cross-asset-readouts.ts` date math (`addDays`, `daysBetween`, `CROSS_ASSET_STALE_DAYS = 5`).

## Architecture and Contract Changes

### 1. oRPC Contract (`packages/api/src/contracts/market-health.ts`)

- Add `"stored_daily"` to `MARKET_HEALTH_STATUSES` (before `"no_quote"`) and `MARKET_HEALTH_SOURCES`.
- Widen `MarketHealthTickerSchema.asOf` to `z.union([z.iso.datetime(), CalendarDateSchema]).nullable()` (preserving UTC-only `z.iso.datetime()` for IBKR/Yahoo intraday/delayed quotes and using `CalendarDateSchema` for `YYYY-MM-DD` stored daily closes).
- Enforce symmetric `.superRefine` invariants:
  - `status === "no_quote"` requires `lastPrice === null`, `source === null`, and `sparkline.length === 0`.
  - `status === "stored_daily"` requires `lastPrice !== null`, `source === "stored_daily"`, and a non-null `asOf` matching `CalendarDateSchema`.
  - `status === "yahoo_delayed"` requires `lastPrice !== null`, `source === "yahoo"`, and `asOf === null` or valid `z.iso.datetime()`.
  - `status === "ibkr_live"` or `"ibkr_delayed"` requires `lastPrice !== null`, `source === "ibkr"`, and `asOf === null` or valid `z.iso.datetime()`.
  - Only `unit === "spread_bp"` permits zero or negative values.

### 2. Server Data Path (`packages/api/src/server/market-health.ts`)

#### Quote vs Stored-Daily Discriminated Universe

- Model `MarketHealthTickerSpec` as a discriminated union (`kind: "quote"` vs `kind: "stored_daily"`). The 14 IBKR/Yahoo tickers keep `kind: "quote"` with a non-null `yahooSymbol: string`. `US02Y` uses `kind: "stored_daily"`, `seriesId: "US02Y"`, `sourceLabel: "FRED DGS2"`, and display name `"US 2Y Treasury Yield (FRED DGS2)"`.
- Remove `2YY=F`, `yahooSessionDate`, `sessionDate`, `STATUS_RANK`, `MarketHealthSpreadSessions`, and `buildMarketHealthSpread`. Remaining Yahoo tiles (`DXY`, `VIX`, `US10Y`, `MOVE`, plus IBKR fallback tiles) read `meta.regularMarketTime` directly and do not depend on Yahoo bar-timestamp session inference.

#### Single Batched Stored-Daily Load and Date-Paired Spread

- In `loadMarketHealthSnapshot`, compute the New York calendar date `todayNy` via `newYorkDate(nowDate)` (`packages/api/src/server/gex-context.ts`) and query window `{ from: addDays(todayNy, -90), to: todayNy }`.
- Issue one batched `marketDailySeries.loadSeries(["US02Y", "TNX"], { from, to })` call bounded by a 5,000 ms timeout (`STORED_DAILY_TIMEOUT_MS`), running concurrently with the 14 `provider.fetchQuote` calls.
- Convert stored `US02Y` `MarketDailyColumns` (already sorted and unique by `(series_id, date)` in Postgres; filtered only for finite `close > 0`) into a `MarketHealthQuoteSample | null` and pass it into the existing `buildMarketHealthTicker` so all price-change, range, and 20-point sparkline logic is shared.
- Compute `10Y-2Y` via `buildStoredDailySpread`: inner-join valid positive daily closes of stored `TNX` and `US02Y` on exact `YYYY-MM-DD` date. Because FRED `DGS2` typically publishes at T-1 while `TNX` updates after market close, inner-joining on date yields accurate same-day basis-point values, previous close, day change, and up to 20-point sparkline even when `TNX` is one session ahead or holiday calendars differ.
- Staleness note follows the existing `ibkr_delayed` note convention (`packages/api/src/server/market-health.ts`): when `daysBetween(asOfDate, todayNy) > CROSS_ASSET_STALE_DAYS` (5 calendar days, covering weekends and T-1/T-2 FRED publication lag), append `; stale (Nd old)` to `note`.

### 3. Portal UI (`apps/web/src/components/portal/market-health-board.tsx`)

- Add `stored_daily: { label: "Stored Daily", tone: "info" }` to `STATUS_META` (widening `tone` to include `"info"`).
- Render 10-character `YYYY-MM-DD` `asOf` dates as `${asOf} daily` rather than `MM-DD HH:MM UTC`.
- Render `ticker.note` whenever `ticker.note !== null && (ticker.unit === "spread_bp" || ticker.status === "stored_daily" || ticker.status === "no_quote")` so spread formulas, stored-daily provenance/staleness, and storage/quote failure reasons are always visible without hardcoding symbol names or showing routine delayed-quote boilerplate.
- Keep `summarizeHealthBoardStatus` returning `"stale"` whenever no tile is `no_quote` and not all tiles are `ibkr_live`. This preserves the existing contract that `/markets` never displays a green `"Live"` header chip over delayed Yahoo/IBKR or EOD daily quotes.

## Alternatives Considered

1. **Keep Yahoo `2YY=F` first and fall back to stored `US02Y` (merge-not-replace):** Rejected because `2YY=F` is a thinly traded futures contract whose last bar is frequently stale by multiple sessions and whose bar timestamp reflects last trade time rather than session close; falling back only on HTTP/empty failure still serves stale multi-day prices ahead of fresher FRED `DGS2` closes. This is a documented exception to the merge-first rule for a non-index futures proxy.
2. **Fetch FRED `DGS2` CSV directly on `/markets` requests:** Rejected because the repository already ingests `DGS2` into PostgreSQL `market_daily_series` via `cross-asset-prices`, and live FRED HTTP calls on page load add external latency, rate-limit risk, and duplicate parsing logic.
3. **Move the `US10Y` tile itself to stored `TNX`:** Rejected because the task explicitly preserves `US10Y` (`^TNX`) on Yahoo for intraday yield visibility while pairing stored `TNX` and `US02Y` for an apples-to-apples daily `10Y-2Y` spread.
4. **Use IBKR `2YY`/`ZT` futures via `vertex-history`:** Rejected because `2YY` futures have the same thin-liquidity problem and `ZT` quotes bond price rather than yield in percent.

## Risks and Limits

- **Cross-tile intraday divergence (`US10Y` vs `10Y-2Y`):** During trading hours, `US10Y` reflects intraday delayed Yahoo `^TNX` while `10Y-2Y` reflects the latest paired stored daily closes (`TNX - US02Y`). The `10Y-2Y` note explicitly says `"Stored daily closes: TNX minus US02Y (bp)"` and its date stamp shows `YYYY-MM-DD daily` so operators do not expect `10Y-2Y` to equal intraday `US10Y - US02Y`.
- **DB latency and failure isolation:** `loadSeries` is bounded by a 5,000 ms timeout (`clearTimeout` in `finally`). Timeout, rejection, or unconfigured repository degrades only `US02Y` and `10Y-2Y` to `no_quote` with fixed non-leaking notes; the 14 IBKR/Yahoo tiles still render.
- **Cache poisoning mitigation:** `loadMarketHealthSnapshot` skips writing `cachedSnapshot` (60 s TTL) whenever `loadSeries` fails or times out, so a transient Postgres error is never pinned for 60 seconds.
- **90-day lookback cutoff:** If a stored series has no points in the last 90 calendar days, `loadSeries(..., { from, to })` returns empty and the tile transitions to `no_quote` (`"No recent stored daily bars for US02Y"`).
- **Permanent non-`"Live"` board summary:** Because `US02Y`, `10Y-2Y`, `DXY`, `US10Y`, and `MOVE` are not `ibkr_live`, `summarizeHealthBoardStatus` returns `"stale"` in steady state (matching existing behavior for Yahoo-only macro tiles).
- **Security and privacy:** Endpoint stays behind `requireOperator`, read-only public market data only, and DB errors never surface raw exception text to clients.

## Detailed Implementation Plan

### Target Scope and File Boundary

| Action | File | Purpose |
| --- | --- | --- |
| Modify | `packages/api/src/contracts/market-health.ts` | Add `stored_daily` status/source, widen `asOf` union, enforce symmetric `.superRefine` |
| Modify | `packages/api/openapi.json` | Regenerated OpenAPI spec via `bun run openapi:generate` |
| Modify | `packages/api/src/cross-asset-readouts.ts` | Export `CROSS_ASSET_STALE_DAYS`, `addDays`, `daysBetween` for reuse |
| Modify | `packages/api/src/server/market-health.ts` | Discriminated `MarketHealthTickerSpec`, stored daily loader/timeout, `buildStoredDailySpread`, delete `2YY=F` & `yahooSessionDate` & `buildMarketHealthSpread` |
| Modify | `apps/web/src/components/portal/market-health-board.tsx` | Add `stored_daily` `STATUS_META`, daily `asOf` formatter, clean `note` predicate, subtitle |
| Modify | `packages/api/src/market-health.contract.test.ts` | Contract tests for `stored_daily`, `CalendarDateSchema` `asOf`, symmetric rejections |
| Modify | `packages/api/src/market-health.test.ts` | Update universe/router/cache/Yahoo tests; remove `2YY=F`/`yahooSessionDate`/`buildMarketHealthSpread` tests |
| Create | `packages/api/src/market-health-stored-daily.test.ts` | Independent edge-case tests for stored-daily `US02Y` and date-paired `10Y-2Y` |
| Modify | `apps/web/src/components/portal/market-health-board.test.tsx` | UI tests for `stored_daily` badge, `YYYY-MM-DD daily` date, notes, `summarizeHealthBoardStatus` |
| Modify | `docs/data-sources-and-platform-roles.md` | Update Market health board row in source-order table |

### Phase 1: Contract, Server, UI, and OpenAPI (Buildable Checkpoint)

1. **`packages/api/src/contracts/market-health.ts`:**
   - Import `CalendarDateSchema` from `./calendar-date.ts`.
   - Set exact array literals:
     - `MARKET_HEALTH_STATUSES = ["ibkr_live", "ibkr_delayed", "yahoo_delayed", "stored_daily", "no_quote"] as const`
     - `MARKET_HEALTH_SOURCES = ["ibkr", "yahoo", "stored_daily"] as const`
   - Set `asOf: z.union([z.iso.datetime(), CalendarDateSchema]).nullable()`.
   - In `.superRefine`:
     - Keep `spread_bp` non-positive check and `no_quote` check.
     - For `stored_daily`: require `source === "stored_daily"` and `asOf !== null && CalendarDateSchema.safeParse(asOf).success`.
     - For `yahoo_delayed`: require `source === "yahoo"` and (`asOf === null || z.iso.datetime().safeParse(asOf).success`).
     - For `ibkr_live` / `ibkr_delayed`: require `source === "ibkr"` and (`asOf === null || z.iso.datetime().safeParse(asOf).success`).
   - Update route description to: `"Read-only market health snapshot for main CME/CBOT index futures, index ETFs, and cross-asset macro tickers (IBKR first, Yahoo delayed gap-fill, stored daily series for US02Y and 10Y-2Y)."` and update top file comment.
2. **`packages/api/src/cross-asset-readouts.ts`:**
   - Export `CROSS_ASSET_STALE_DAYS`, `addDays`, and `daysBetween` (no behavioral change).
3. **`packages/api/src/server/market-health.ts`:**
   - Import `type MarketDailyColumns`, `type MarketDailySeriesRepository` from `@darkfactory/db/server`; `addDays`, `CROSS_ASSET_STALE_DAYS`, `daysBetween` from `../cross-asset-readouts.ts`; `newYorkDate` from `./gex-context.ts`.
   - Define constants `STORED_DAILY_LOOKBACK_DAYS = 90` and `STORED_DAILY_TIMEOUT_MS = 5000`.
   - Replace `MarketHealthTickerSpec` with discriminated union:
     - `MarketHealthQuoteSpec`: `{ kind: "quote"; symbol; name; group; unit; href; yahooSymbol: string; ibkr: ... | null }`
     - `MarketHealthStoredDailySpec`: `{ kind: "stored_daily"; symbol; name; group; unit; href; seriesId: string; sourceLabel: string }`
   - Set `US02Y` to `{ kind: "stored_daily", group: "macro", href: null, name: "US 2Y Treasury Yield (FRED DGS2)", seriesId: "US02Y", sourceLabel: "FRED DGS2", symbol: "US02Y", unit: "yield_pct" }`; set `kind: "quote"` on all other 14 specs.
   - Replace `MarketHealthSpreadSpec` with `Readonly<{ longSeriesId: string; name: string; shortSeriesId: string; symbol: string }>` (`longSeriesId: "TNX"`, `shortSeriesId: "US02Y"`, `symbol: "10Y-2Y"`, `name: "US 10Y minus 2Y yield spread (bp)"`).
   - Delete `STATUS_RANK`, `MarketHealthSpreadSessions`, `buildMarketHealthSpread`, `yahooSessionDate`, `sessionDate` on `MarketHealthQuoteSample`, and unused `exchangeTimezoneName`/`timestamp`/`lastBar`/`lastStamp` from `YahooHealthChartSchema` and `fetchYahooQuote`.
   - Update `MarketHealthQuoteProvider.fetchQuote` parameter type to `MarketHealthQuoteSpec`.
   - Extend `buildMarketHealthTicker(spec: MarketHealthTickerSpec, sample: MarketHealthQuoteSample | null, noQuoteNote?: string)` to use `noQuoteNote ?? "No quote returned from IBKR or Yahoo"` when `sample === null`.
   - Implement `StoredDailyLoadResult = Readonly<{ kind: "ok"; series: ReadonlyMap<string, MarketDailyColumns> }> | Readonly<{ kind: "unconfigured"; note: string }> | Readonly<{ kind: "failed"; note: string }>` and helper `loadStoredDailySeries(repo, ids, from, to, timeoutMs)`.
   - Export pure helpers for unit testing:
     - `sampleFromStoredDaily(spec: MarketHealthStoredDailySpec, columns: MarketDailyColumns | undefined, todayNy: string): Readonly<{ sample: MarketHealthQuoteSample | null; noQuoteNote?: string }>` — filters finite `close > 0`, builds `MarketHealthQuoteSample` (`asOf: latest.date`, `source: "stored_daily"`, `status: "stored_daily"`, `sparkline: closes.slice(-20)`). Exact note: `Stored daily (${spec.sourceLabel})` when fresh, or `Stored daily (${spec.sourceLabel}); stale (${age}d old)` when `daysBetween(latest.date, todayNy) > CROSS_ASSET_STALE_DAYS`. Missing/empty returns `{ sample: null, noQuoteNote: "No recent stored daily bars for US02Y" }`.
     - `buildStoredDailySpread(spec: MarketHealthSpreadSpec, loaded: StoredDailyLoadResult, todayNy: string): MarketHealthTicker` — on `loaded.kind !== "ok"` returns `no_quote` with `loaded.note`; on missing series returns `no_quote` with `"Stored daily series missing for TNX or US02Y"`; on empty date intersection returns `no_quote` with `"No overlapping stored daily dates for TNX and US02Y"`; otherwise computes `toBp(longClose, shortClose)` per paired date, `lastPrice = latest.bp`, `previousClose = prior?.bp ?? null`, `dayChange = previousClose === null ? null : Math.round((lastPrice - previousClose) * 100) / 100`, `dayChangePct = null`, `sparkline = paired.slice(-20).map(p => p.bp)`, `asOf = latest.date`, `source: "stored_daily"`, `status: "stored_daily"`. Exact note joins parts with `"; "`: base `"Stored daily closes: TNX minus US02Y (bp)"`, optional lag part `"paired through ${latest.date} (TNX ${longLastDate}, US02Y ${shortLastDate})"` when `longLastDate !== shortLastDate`, optional stale part `"stale (${age}d old)"` when `daysBetween(latest.date, todayNy) > CROSS_ASSET_STALE_DAYS`.
   - In `LoadMarketHealthOptions`, add `marketDailySeries?: MarketDailySeriesRepository` and `storedDailyTimeoutMs?: number`.
   - In `loadMarketHealthSnapshot`: compute `todayNy = newYorkDate(nowDate)`, `from = addDays(todayNy, -STORED_DAILY_LOOKBACK_DAYS)`, collect unique stored IDs (`["US02Y", "TNX"]`), run `loadStoredDailySeries` concurrently with the 14 quote fetches (`spec.kind === "quote"`), assemble the 15 universe tickers in order plus `MARKET_HEALTH_SPREADS`, validate via `MarketHealthSnapshotOutputSchema.parse`, and write `cachedSnapshot` only when `!options.skipCache && storedResult.kind !== "failed"`.
   - In `marketHealthRouter.snapshot`: read `const { marketDailySeries } = context.repositories;` and pass `...(marketDailySeries === undefined ? {} : { marketDailySeries })` (compatible with `exactOptionalPropertyTypes: true`).
4. **`apps/web/src/components/portal/market-health-board.tsx`:**
   - Widen `STATUS_META` `tone` union to `"success" | "warning" | "destructive" | "info"` and add `stored_daily: { label: "Stored Daily", tone: "info" }`.
   - Add `formatAsOf(asOf: string): string` returning `${asOf} daily` when `asOf.length === 10` else `${asOf.slice(5, 10)} ${asOf.slice(11, 16)} UTC`.
   - Render `ticker.note` when `ticker.note !== null && (ticker.unit === "spread_bp" || ticker.status === "stored_daily" || ticker.status === "no_quote")`.
   - Update subtitle to `"IBKR first, Yahoo Finance delayed gap-fill, stored daily series for 2Y and 10Y-2Y. Read-only."`.
5. **Phase 1 Gate:** Run `bun run openapi:generate`, `bun run openapi:check`, and typecheck (`pnpm --filter @darkfactory/api exec tsc --noEmit && pnpm --filter @darkfactory/web exec tsc --noEmit`).

### Phase 2: Tests and 100% Coverage (Buildable Checkpoint)

1. Update `packages/api/src/market-health.contract.test.ts` for `stored_daily`, `CalendarDateSchema` `asOf`, and symmetric rejection tests (datetime on `stored_daily`, date-only on `yahoo_delayed`/`ibkr_*`, mismatched source/status, null `asOf` on `stored_daily`).
2. Update `packages/api/src/market-health.test.ts`: remove `buildMarketHealthSpread`/`yahooSessionDate`/`2YY=F` tests, update quote count expectation to 14 (`MARKET_HEALTH_UNIVERSE.filter(t => t.kind === "quote").length`), pass `repositories: {} as never` in existing router test, add cache-miss router test forwarding `marketDailySeries` and asserting `loadSeries` runs once across cached calls, and verify `2YY=F` is never fetched while `DXY`/`VIX`/`US10Y`/`MOVE` fetch cleanly.
3. Create `packages/api/src/market-health-stored-daily.test.ts` (independent edge-case suite): paired dates, lagged/gapped dates (`TNX` ahead of `US02Y`, bond holiday gap), disjoint dates, missing `US02Y` or `TNX`, unconfigured repository, throwing `loadSeries`, timeout on `loadSeries` (verifying snapshot is not cached after read failure and other 14 tiles still succeed), negative/inverted spread in bp, zero spread, single paired bar, stale stored series (>5 calendar days), non-positive/NaN closes filtered out, >20 bars sliced to 20, and stored daily with positive high/low range.
4. Update `apps/web/src/components/portal/market-health-board.test.tsx`: verify `"Stored Daily"` badge (`data-health-status="stored_daily"`), `"2026-12-12 daily"` date formatting, `stored_daily` and `no_quote` note rendering, and `summarizeHealthBoardStatus` returning `"stale"` for `[storedDailyTicker]` and `[ibkrLiveTicker, storedDailyTicker]`.
5. **Phase 2 Gate:**
   - `VITEST_COVERAGE_THRESHOLDS=off pnpm exec vitest run --config vitest.config.ts --project unit --project contract --coverage packages/api/src/market-health.test.ts packages/api/src/market-health-stored-daily.test.ts packages/api/src/market-health.contract.test.ts` (confirm 100% lines/statements/branches/functions on `packages/api/src/server/market-health.ts` and `packages/api/src/contracts/market-health.ts`).
   - `pnpm exec vitest run --config vitest.config.ts --project unit apps/web/src/components/portal/market-health-board.test.tsx apps/web/src/components/portal/market-context-page.test.tsx`.

### Phase 3: Docs, Pre-Push Verification, and Visual Evidence

1. Update `docs/data-sources-and-platform-roles.md` Market health board row to reflect IBKR → Yahoo delayed gap-fill (`DXY`, `US10Y`, `MOVE` Yahoo-only), stored daily series (`market_daily_series`) for `US02Y` and date-paired `10Y-2Y`, status enum (`ibkr_live | ibkr_delayed | yahoo_delayed | stored_daily | no_quote`), source enum (`ibkr | yahoo | stored_daily | null`), and both test files (`market-health.test.ts`, `market-health-stored-daily.test.ts`).
2. Run `bun run verify:prepush` (runs format, lint, auth-schema/OpenAPI checks, typecheck, docs checks, gateway tests, unit, contract, and operations tests).
3. Regenerate dark-mode 375 px and 1440 px MOCK screenshots in `~/Documents/reports/vertex-health-board-macro/` using headless Chrome on the rig, and update PR #621's top before/after visual via `pr-visual`.
