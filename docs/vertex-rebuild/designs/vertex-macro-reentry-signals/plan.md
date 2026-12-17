# Design Plan: Jay Medrow Broad Macro Re-Entry Signals (`DXY`, `HY_OAS`, `KRE` vs `SPY`)

![Before vs After Architecture and Composite Gate (MOCK UI values)](./before-after.svg)

## Problem Statement

Vertex Research (built on the `@darkfactory/*` monorepo packages) tracks daily index trends, NYSE Breadth-90, dealer gamma exposure (GEX), and cross-asset ratios on `/markets`, but it lacks a unified weekly macro re-entry checklist to evaluate when broad risk-on conditions are turning favorable again after a pullback.

On 2026-12-15 (owner Discord message (private), citing Jay Medrow's IG reel `Dg-UYVWI_3X`), the owner requested adding a 3-signal weekly macro re-entry checklist to Vertex Research:

1. **Dollar (`DXY`)**: lower than 1 week earlier (`dxy_1w_change < 0`).
2. **High-Yield Credit Spread (`HY_OAS` / FRED `BAMLH0A0HYM2`)**: narrower than 1 week earlier (`hy_oas_1w_change < 0`), showing the exact FRED observation date and flagging staleness when delayed.
3. **Regional Banks vs Broad Market (`KRE` vs `SPY`)**: `KRE` positive over the 1-week window (`kre_1w_return_pct > 0`) **and** outperforming `SPY` in percentage terms over the exact same paired 1-week window (`kre_1w_return_pct > spy_1w_return_pct`).

Today, `DXY` (`market_daily_series`), `SPY` (`market_daily_series`), and `HY_OAS` (`openbb_macro_points`) are already ingested into PostgreSQL, while `KRE` is not yet collected. No oRPC procedure or `/markets` UI card combines these three signals into a freshness-guarded composite checklist.

## Terminology

- **Rule 13 (No JSON data files)**: Repository policy in `AGENTS.md` requiring application data to live in PostgreSQL and flow through oRPC (enforced by `bun run test:json-data`; generated `openapi.json` and test fixtures are exempt).
- **2% max-loss gate**: Standing Vertex trading risk rule capping any new position's maximum possible loss at 2% of account net liquidating value.
- **IBKR**: Interactive Brokers market-data/execution broker.
- **QuantVPS / `vertex-web` / OpenBB timers**: The production VPS running the web app (`vertex-web.service`) and scheduled OpenBB collector timers; production deploys happen via separate off-hours `service-deploy` tracker cards.
- **Forward-collection wait cards**: Multi-month tracker holds waiting for future data; prohibited by the historical-data-only policy (2026-12-06).
- **Toolchains**: Root lifecycle scripts run under Bun (`bun run openapi:generate`, `bun run verify:prepush` which runs format, lint, typecheck, OpenAPI, docs, and unit/contract tests); package-local Vitest runs via `pnpm --filter <pkg> exec vitest run`; Python unit tests run via `uv run --no-project --with pytest==9.0.3 pytest`.

## Goals and Non-Goals

### Goals

- Add `KRE` (SPDR S&P Regional Banking ETF) to the OpenBB `cross-asset-prices` Yahoo Finance daily series collector (`services/openbb/vertex_openbb/jobs/cross_asset.py` and `rows.py`), the OpenBB ingest contract (`packages/api/src/contracts/openbb.ts`), and backtest `STRATEGY_SERIES_IDS` parity (`packages/api/src/strategy-dsl.ts` and `services/research/nautilus_backtest/signals.py`).
- Compute the 3-signal weekly macro re-entry checklist purely from PostgreSQL repositories (`marketDailySeries` and `openbb`) with independent per-repository fault isolation and zero JSON data files (Rule 13).
- Expose the checklist through a read-only, operator-only oRPC contract `macroReentry.get` (`GET /macro-reentry`) with regenerated `packages/api/openapi.json` and reviewed read-list registration (`packages/api/src/agent-viewer.test.ts`).
- Render a responsive, accessible Macro Re-Entry Checklist card on `/markets` (`apps/web/src/components/portal/macro-reentry-card.tsx`) supporting light and dark themes at 375 px and 1440 px viewports, marked `Research grade: not graded` until historical testing completes.
- Enforce Vertex trading safety labeling: research and regime context only; broad bullish re-entry context applies strictly to defined-risk option structures under the 2% max-loss gate, never share purchases (owner decision 2026-12-10, owner Discord message (private)).

### Non-Goals

- Placing, sizing, or authorizing orders, arming trading, or changing risk settings.
- Creating new database tables or migrations (`market_daily_series` and `openbb_macro_points` already store these series).
- Creating multi-month forward-collection wait cards (owner decision 2026-12-06: historical data only).
- Deploying `vertex-web` or restarting OpenBB timers on QuantVPS (handled by a separate planned off-hours `service-deploy` card after PR merge).

## Requirement Classification

- **Core**: Strict Zod oRPC contract with fail-closed composite safety invariants (`packages/api/src/contracts/macro-reentry.ts`), operator-only access (`requireOperator`), 100% statement/branch/function/line coverage on all new TypeScript files, `bun run openapi:check` parity, `agent-viewer.test.ts` read-list parity, and `bun run test:json-data` compliance.
- **Convention**: PostgreSQL access strictly via `context.repositories.marketDailySeries` and `context.repositories.openbb`; fail closed (unknown, stale, skewed, or missing data is never green); explicit FRED observation dates; no raw upstream error text leaked to clients.
- **Implementation**: Concurrent `marketDailySeries.loadSeries(["DXY", "KRE", "SPY"], { from, to })` (with `latestPoints` fallback for any series empty in the 90-day window) and `readOpenbbMacro(openbb, ["HY_OAS"], from, now)` (using `series.lastDate` fallback when empty), reusing `addDays`, `daysBetween`, and `CROSS_ASSET_STALE_DAYS = 5` from `packages/api/src/cross-asset-readouts.ts` and `newYorkDate` from `packages/api/src/server/gex-context.ts`.

## Signal Definitions and Edge-Case Rules

### 1. Lookback Window, Validation, and Date Alignment

All signals compare a **latest observation date** (`observationDate <= asOf`, where `asOf` is the current New York calendar date `YYYY-MM-DD`) against a **1-week-prior observation date** (`priorDate`):

- **Target prior date**: `targetPrior = addDays(observationDate, -7)` (7 calendar days earlier, equal to 5 trading sessions in a standard week).
- **Holiday tolerance**: pick the newest valid observation on or before `targetPrior` whose gap from `observationDate` is at most 11 calendar days (`7 <= daysBetween(priorDate, observationDate) <= 11`, constant `MACRO_REENTRY_MAX_PRIOR_GAP_DAYS = 11`).
  - Why: US market and bond holidays shift a 7-calendar-day lookup by 1 to 3 days; Mondays after Monday holidays land at 10 days with zero margin for a 1-day gap, so 11 calendar days tolerates a 1-session holiday gap while staying strictly below a 2-week (14-day) window.
- **Validation**:
  - For `DXY`, `KRE`, and `SPY`: keep rows with finite strictly positive (`> 0`) close values and `date <= asOf`. (`DXY` bars follow `cross_asset.py` finished-session dates as stored; if a Sunday bar is present in storage it is treated as a valid stored session.)
  - For `HY_OAS`: require `series.unit === "percent"` (fail closed to `"missing"` on unexpected unit) and keep rows with finite strictly positive (`> 0`) values and `date <= asOf` (rejecting `0.00` zero-fill feed glitches; historical US HY OAS floor is >2.3%).
  - Defensively sort ascending and deduplicate by date (keeping the latest value for a duplicate date).
- **Float tie protection**: All strict pass inequalities use `MACRO_REENTRY_EPSILON = 1e-9` so IEEE-754 representation artifacts on exact mathematical ties (such as `30 -> 30.3` vs `100 -> 101`, both exactly `+1.00%`) never produce a false pass.

### 2. Per-Signal Rules

1. **Dollar (`DXY`)**:
   - Source: `market_daily_series` (`id = "DXY"`, Yahoo `DX-Y.NYB`).
   - Metrics: `latestValue`, `priorValue`, `change = latestValue - priorValue`, `changePct = ((latestValue - priorValue) / priorValue) * 100`.
   - Pass condition (`conditionMet`): `latestValue < priorValue - 1e-9` (strictly lower; flat or higher fails).
2. **Credit Spread (`HY_OAS` / FRED `BAMLH0A0HYM2`)**:
   - Source: `openbb_macro_points` (`seriesId = "HY_OAS"`, FRED `BAMLH0A0HYM2`, verified `unit === "percent"`).
   - Metrics: `latestValue` (percent), `priorValue` (percent), `changePctPts = latestValue - priorValue`, `changeBps = (latestValue - priorValue) * 100`.
   - Pass condition (`conditionMet`): `latestValue < priorValue - 1e-9` (strictly narrower; flat or wider fails).
   - Provenance: response includes `observationDate`, `priorDate`, `ageDays`, and `stale`; UI explicitly labels `FRED BAMLH0A0HYM2` and the exact FRED observation date.
3. **Regional Banks vs Broad Market (`KRE` vs `SPY`)**:
   - Source: `market_daily_series` (`id = "KRE"` and `id = "SPY"`).
   - **Exact date pairing**: inner-join validated (`date <= asOf`, finite `close > 0`) closes of `KRE` and `SPY` on exact `YYYY-MM-DD` date.
   - `kreLastDate` and `spyLastDate` are computed from those validated rows `<= asOf` (falling back to `latestPoints` when empty in the 90-day window).
   - `observationDate` is the newest paired date; `priorDate` is the newest paired date in `[addDays(observationDate, -11), addDays(observationDate, -7)]`.
   - **Lag fail-closed rule**: if `kreLastDate !== spyLastDate` (one ticker stopped updating while the other kept advancing), mark `kreVsSpy` `stale = true`, `status = "stale"`, with an explicit lag reason so an older paired session can never emit green `"pass"`.
   - Metrics (both computed on the exact `[priorDate, observationDate]` window):
     - `kreLatest`, `krePrior`, `kreReturnPct = ((kreLatest - krePrior) / krePrior) * 100`
     - `spyLatest`, `spyPrior`, `spyReturnPct = ((spyLatest - spyPrior) / spyPrior) * 100`
     - `relativeReturnPct = kreReturnPct - spyReturnPct`
   - Pass condition (`conditionMet`): `kreUp && outperformingSpy`, where `kreUp = kreLatest > krePrior + 1e-9` and `outperformingSpy = kreReturnPctRaw > spyReturnPctRaw + 1e-9` (raw unrounded returns).
     - `KRE` down (`-1%`) while `SPY` falls more (`-3%`) fails (`kreUp = false`).
     - `KRE` up (`+1%`) while `SPY` rises more (`+2%`) fails (`outperformingSpy = false`).
   - **Unadjusted price-return note**: `cross-asset-prices` stores `adjClose: null` (`services/openbb/vertex_openbb/jobs/cross_asset.py`), so `KRE vs SPY` measures unadjusted price returns. During quarterly `KRE` ex-dividend weeks (~0.65–0.90% price drop vs ~0.30–0.38% for `SPY`), price returns carry ex-dividend drag; any future offline event study should note or adjust for dividends.

### 3. Staleness, Cross-Signal Skew, and Composite Gate

- **Per-signal staleness limit**: `CROSS_ASSET_STALE_DAYS` (`5` calendar days, imported directly from `packages/api/src/cross-asset-readouts.ts` — no duplicate constant).
  - Covers 3-day holiday weekends plus normal T-1 FRED publication lag across a 3-day weekend; intentionally flags T-2 holiday lag (>5 calendar days) as stale so delayed credit data never turns green silently.
  - A signal with an `observationDate` is stale when `daysBetween(observationDate, asOf) > 5` (or for `KRE vs SPY`, also when `kreLastDate !== spyLastDate`).
- **>90-day stale fallback**: If `loadSeries` returns 0 rows in the 90-day window for a daily series, query `marketDailySeries.latestPoints` for those IDs; for `HY_OAS`, use `series.lastDate` from `readOpenbbMacro`. This surfaces `observationDate`, `ageDays`, and `stale: true` instead of hiding a long-broken feed as `observationDate: null`.
- **Cross-signal date skew guard**: Even when all 3 signals individually pass `<= 5` days, check cross-signal alignment before emitting green:
  - `|daysBetween(dxy.observationDate, kreVsSpy.observationDate)| <= 2` calendar days (`MACRO_REENTRY_MAX_DXY_EQUITY_SKEW_DAYS = 2`).
  - `daysBetween(hyOas.observationDate, kreVsSpy.observationDate) <= 4` calendar days (`MACRO_REENTRY_MAX_HY_EQUITY_SKEW_DAYS = 4`, allowing normal T-1/T-2 FRED lag across a weekend while blocking a 5-day-old `HY_OAS` paired with today's equities).
  - If either skew guard trips, set `skewReason` (non-null explanation) and downgrade composite `status` to `"stale"` (`reentryActive = false`).
- **Per-signal `status` enum**: `"pass" | "fail" | "stale" | "missing"`
  - `"missing"`: no valid `[priorDate, observationDate]` pair exists. `conditionMet = null`. Diagnostic `observationDate`, `ageDays`, and `stale` still populate when a latest point exists.
  - `"stale"`: valid pair exists and `conditionMet` is computed (`true` or `false`), **but** `stale === true`. Never counts toward `passedCount`.
  - `"pass"`: valid pair exists, `stale === false`, and `conditionMet === true`.
  - `"fail"`: valid pair exists, `stale === false`, and `conditionMet === false`.
- **Composite `status` enum**: `"reentry_aligned" | "not_aligned" | "stale" | "incomplete"`
  - `"incomplete"`: at least 1 signal has `status === "missing"`. `reentryActive = false`.
  - `"stale"`: 0 missing signals and (at least 1 signal has `status === "stale"` OR `skewReason !== null`). `reentryActive = false`.
  - `"reentry_aligned"`: all 3 signals have `status === "pass"` (`passedCount === 3`) and `skewReason === null`. `reentryActive = true`.
  - `"not_aligned"`: all 3 signals are fresh (`"pass"` or `"fail"`), `skewReason === null`, and `passedCount < 3`. `reentryActive = false`.
- **Safety invariant**: `reentryActive === true` if and only if `status === "reentry_aligned"`, `passedCount === 3`, `skewReason === null`, and every signal has `status === "pass"` and `stale === false`.

## Data Coverage and Historical Note

- `DXY` (`market_daily_series`), `SPY` (`market_daily_series`), and `HY_OAS` (`openbb_macro_points`) already have historical series definitions in `services/openbb`.
- Adding `KRE` to `cross-asset-prices` enables backfilling `KRE` from `2011-12-01` via `vertex-openbb-run cross-asset-prices --symbols KRE --since 2011-12-01` (see `docs/vertex-rebuild/openbb.md`) once deployed.
- Because no historical event study has been run yet (network access to Yahoo/FRED timed out in the isolated sandbox during drafting), the contract and card label this checklist `researchGrade: "not graded"` (matching sibling `CrossAssetCard`). No forward-collection wait card is created.

## Alternatives Considered

1. **Extend `marketRegime.get` instead of adding `macroReentry.get`**: Rejected because `marketRegime.get` is an ETF-row table (`QQQ`, `SPY`, `IWM`, `DIA`) across five pillars with IBKR fallbacks. A dedicated `macroReentry.get` procedure keeps contracts small, avoids merge conflicts with parallel `market-regime` or `market-health` work, and matches `breadth90.get`, `marketReadouts.get`, and `crossAsset.get`.
2. **Use `5` array indices back instead of calendar-day `[7, 11]` lookback**: Rejected because `HY_OAS` (FRED bond-market calendar) and `DXY`/`KRE`/`SPY` (equity/FX calendars) observe different holidays. A calendar-day `[7, 11]` window aligns each reading cleanly to 1 calendar week prior without drifting.
3. **Add `KRE` to `daily-prices` (`OPENBB_CORE7` / `ETF_IDS`) instead of `cross-asset-prices`**: Rejected because `daily-prices` requires IBKR daily bars and pre-seeded series (`createIfMissing: false`), whereas `cross-asset-prices` uses keyless Yahoo Finance charts with `createIfMissing: true`, matching `SOXX`, `XLF`, `KWEB`, `DXY`, and `MOVE`.

## Risks and Mitigations

- **Repository fault isolation**: `marketDailySeries` and `openbb` reads run via `Promise.all` with independent `try/catch` blocks (matching sibling Postgres-only procedures `cross-asset.ts` and `market-regime.ts` — no fake `Promise.race` query cancellation). A failure in `openbb` degrades only `hyOas` to `"missing"` with a fixed non-leaking reason while `dxy` and `kreVsSpy` still compute; a failure in `marketDailySeries` degrades only `dxy` and `kreVsSpy` while `hyOas` still computes.
- **Series ID parity across 5 lists**: OpenBB ingest parity enforces exact match across 3 lists (`rows.py:CROSS_ASSET_IDS`, `cross_asset.py:YAHOO_SYMBOLS`/`FRED_IDS`, and `contracts/openbb.ts:OPENBB_CROSS_ASSET_SERIES_KINDS`). Backtest DSL parity enforces exact match across 2 lists (`strategy-dsl.ts:STRATEGY_SERIES_IDS` and `signals.py:SERIES_IDS`; `KRE` is the first non-Core-7 ETF exposed there and has no `KRE:TR` total-return alias because `adjClose` is `null`). Existing automated tests enforce both parity sets.
- **Before `KRE` backfill runs in production**: Until the off-hours `service-deploy` card deploys the updated collector and backfills `KRE`, `kreVsSpy` reports `status: "missing"` and the composite reports `status: "incomplete"` (`reentryActive: false`), while `DXY` and `HY_OAS` show live stored readings.

---

## Detailed Implementation Plan

### Target Scope and File Boundary

| Action | File | Purpose |
| --- | --- | --- |
| Modify | `services/openbb/vertex_openbb/rows.py` | Add `"KRE"` to `CROSS_ASSET_IDS` (immediately after `"KWEB"`) |
| Modify | `services/openbb/vertex_openbb/jobs/cross_asset.py` | Add `"KRE": "KRE"` to `YAHOO_SYMBOLS` (immediately after `"KWEB"`) and update docstring |
| Modify | `services/openbb/tests/test_cross_asset.py` | Add `KRE` Yahoo chart ingestion test |
| Modify | `packages/api/src/contracts/openbb.ts` | Add `KRE: "etf"` to `OPENBB_CROSS_ASSET_SERIES_KINDS` (between `JETS` and `KWEB`) |
| Modify | `packages/api/src/strategy-dsl.ts` | Append `"KRE"` to `STRATEGY_SERIES_IDS` |
| Modify | `packages/api/src/strategy-dsl.test.ts` | Update `STRATEGY_SERIES_IDS` parity expectations for `"KRE"` |
| Modify | `services/research/nautilus_backtest/signals.py` | Append `"KRE"` to `SERIES_IDS` |
| Modify | `services/research/tests/test_series_ids_parity.py` | Update `SERIES_IDS` parity count expectation |
| Create | `packages/api/src/contracts/macro-reentry.ts` | Zod contract schemas, constants, fail-closed `.superRefine`, and `macroReentryContract` |
| Create | `packages/api/src/macro-reentry.ts` | Pure 1-week lookback, date-pairing, staleness, skew guard, and composite evaluator |
| Create | `packages/api/src/server/macro-reentry.ts` | `macroReentryRouter` reading `marketDailySeries` (+ `latestPoints`) and `readOpenbbMacro` |
| Modify | `packages/api/src/contract.ts` | Register `macroReentry: macroReentryContract` on `appContract` |
| Modify | `packages/api/src/server/router.ts` | Register `macroReentry: macroReentryRouter` on `appRouter` |
| Modify | `packages/api/src/index.ts` | Re-export `./contracts/macro-reentry.ts` |
| Modify | `packages/api/src/agent-viewer.test.ts` | Add `"macroReentry.get"` to `REVIEWED_READS` |
| Modify | `packages/api/openapi.json` | Regenerate via `bun run openapi:generate` |
| Create | `packages/api/src/macro-reentry.test.ts` | Unit, contract, and server tests achieving 100% coverage on all new API files |
| Create | `apps/web/src/components/portal/macro-reentry-card.tsx` | Responsive light/dark Macro Re-Entry Checklist card for `/markets` |
| Create | `apps/web/src/components/portal/macro-reentry-card.test.tsx` | JSDOM UI tests achieving 100% coverage on `macro-reentry-card.tsx` |
| Modify | `apps/web/src/app/(portal)/markets/page.tsx` | Render `<MacroReentryCard />` in `belowHeader` |
| Modify | `apps/web/src/app/(portal)/markets/route-files.test.tsx` | Mock and assert `macro-reentry` slot in `MarketsPage` |
| Modify | `docs/vertex-rebuild/openbb.md` | Update all three cross-asset series counts (`19`, `21`, `21` → `22`) and list `KRE` |

### Phase 1: `KRE` Ingestion and Backtest Series Parity

1. Insert `"KRE"` immediately after `"KWEB"` in both `CROSS_ASSET_IDS` (`services/openbb/vertex_openbb/rows.py`) and `YAHOO_SYMBOLS` (`services/openbb/vertex_openbb/jobs/cross_asset.py`) so `test_cross_asset.py`'s exact tuple-order equality holds.
2. Insert `KRE: "etf"` alphabetically between `JETS` and `KWEB` in `OPENBB_CROSS_ASSET_SERIES_KINDS` (`packages/api/src/contracts/openbb.ts`).
3. Append `"KRE"` to `STRATEGY_SERIES_IDS` (`packages/api/src/strategy-dsl.ts`) and `SERIES_IDS` (`services/research/nautilus_backtest/signals.py`), and update `packages/api/src/strategy-dsl.test.ts` and `services/research/tests/test_series_ids_parity.py`.
4. Add a `KRE` chart-ingestion unit test in `services/openbb/tests/test_cross_asset.py`.
5. Update all three count references (`19`, `21`, `21` → `22`) and series lists in `docs/vertex-rebuild/openbb.md`.
6. Verify with Python `pytest` (`test_cross_asset.py`, `test_series_ids_parity.py`) and `pnpm --filter @darkfactory/api exec vitest run src/openbb-server.test.ts src/strategy-dsl.test.ts`.

### Phase 2: oRPC Contract, Pure Evaluator, Server Handler, and OpenAPI

#### Exact Contract Shape (`packages/api/src/contracts/macro-reentry.ts`)

- **Route**: `oc.errors(MACRO_REENTRY_API_ERRORS).route({ description: "...", method: "GET", operationId: "macroReentry.get", path: "/macro-reentry", summary: "Read weekly broad macro re-entry checklist (DXY, HY_OAS, KRE vs SPY)", tags: ["Market context"] }).input(MacroReentryGetInputSchema).output(MacroReentryOutputSchema)` where `MacroReentryGetInputSchema = z.object({}).strict()`.
- **Constants**:
  - `MACRO_REENTRY_SIGNAL_STATUSES = ["pass", "fail", "stale", "missing"] as const`
  - `MACRO_REENTRY_COMPOSITE_STATUSES = ["reentry_aligned", "not_aligned", "stale", "incomplete"] as const`
  - `MACRO_REENTRY_LOOKBACK_DAYS = 7`
  - `MACRO_REENTRY_MAX_PRIOR_GAP_DAYS = 11`
  - `MACRO_REENTRY_MAX_DXY_EQUITY_SKEW_DAYS = 2`
  - `MACRO_REENTRY_MAX_HY_EQUITY_SKEW_DAYS = 4`
  - `MACRO_REENTRY_HY_OAS_FRED_ID = "BAMLH0A0HYM2"`
  - `MACRO_REENTRY_RESEARCH_GRADE = "not graded"`
  - `MACRO_REENTRY_RESEARCH_ONLY_NOTE = "Research context only. Never places, sizes, or authorizes a trade. Broad bullish re-entry context applies only to defined-risk option structures under the 2% max-loss gate — never share purchases."`
- **Numeric field schema**: `finiteNullable = z.number().finite().nullable()`.
- **Rounding precision** (applied after raw float comparison with `1e-9` tolerance):
  - `latestValue`, `priorValue`, `change`, `changePct`, `kreLatest`, `krePrior`, `kreReturnPct`, `spyLatest`, `spyPrior`, `spyReturnPct`, `relativeReturnPct`: 2 decimals.
  - `hyOas.changePctPts`: 3 decimals (so sub-bp moves like `-0.5 bps` render `-0.005` instead of `0.00`).
  - `hyOas.changeBps`: 1 decimal (e.g., `-18.0`, `-0.5`).
- **Signal schemas (all `.strict()`)**:
  - `MacroReentryDxySignalSchema`: `{ ageDays, change, changePct, conditionMet, latestValue, observationDate, priorDate, priorValue, reason, stale, status }`.
  - `MacroReentryHyOasSignalSchema`: `{ ageDays, changeBps, changePctPts, conditionMet, fredSeriesId: z.literal("BAMLH0A0HYM2"), latestValue, observationDate, priorDate, priorValue, reason, stale, status }`.
  - `MacroReentryKreVsSpySignalSchema`: `{ ageDays, conditionMet, kreLastDate, kreLatest, krePrior, kreReturnPct, kreUp, observationDate, outperformingSpy, priorDate, reason, relativeReturnPct, spyLastDate, spyLatest, spyPrior, spyReturnPct, stale, status }`.
- **Top-level `MacroReentryOutputSchema` (`.strict()`)**:
  - `asOf: CalendarDateSchema`
  - `generatedAt: z.iso.datetime()`
  - `status: z.enum(MACRO_REENTRY_COMPOSITE_STATUSES)`
  - `reentryActive: z.boolean()`
  - `passedCount: z.number().int().min(0).max(3)`
  - `totalCount: z.literal(3)`
  - `staleLimitDays: z.number().int().positive()`
  - `researchGrade: z.literal(MACRO_REENTRY_RESEARCH_GRADE)`
  - `researchOnlyNote: z.literal(MACRO_REENTRY_RESEARCH_ONLY_NOTE)`
  - `skewReason: z.string().min(1).max(300).nullable()`
  - `signals: z.object({ dxy: MacroReentryDxySignalSchema, hyOas: MacroReentryHyOasSignalSchema, kreVsSpy: MacroReentryKreVsSpySignalSchema }).strict()`
  - Concise `.superRefine` enforces the composite safety invariant: `passedCount` matches exact count of `"pass"` signals; `reentryActive === (status === "reentry_aligned")`; `"reentry_aligned"` requires `passedCount === 3` and `skewReason === null`; `"incomplete"` requires at least 1 `"missing"`; `"stale"` requires 0 `"missing"` and (at least 1 `"stale"` or `skewReason !== null`); `"not_aligned"` requires 0 `"missing"`, 0 `"stale"`, `skewReason === null`, and `passedCount < 3`.

#### Pure Evaluator & Server Handler

1. `packages/api/src/macro-reentry.ts`: accepts `MarketDailyColumns | undefined` (plus optional `latestPointDate: string | null` from `latestPoints` fallback) for `DXY`, `KRE`, `SPY`, and `{ points: readonly { date: string; value: number }[]; unit: string; lastDate: string | null } | undefined` for `HY_OAS`. Uses `addDays`, `daysBetween`, and `CROSS_ASSET_STALE_DAYS` from `./cross-asset-readouts.ts`.
2. Fixed non-leaking reason strings:
   - Unconfigured `marketDailySeries`: `"Missing: daily price series storage is not configured."`
   - Rejected `marketDailySeries` read: `"Missing: daily price series read failed."`
   - Unconfigured `openbb`: `"Missing: OpenBB macro storage is not configured."`
   - Rejected `openbb` read: `"Missing: OpenBB macro read failed."`
   - Unexpected `HY_OAS` unit: `"Missing: HY_OAS unit is not percent."`
   - Absent series / `< 2` valid rows / no prior in `[7, 11]` days / `kreLastDate !== spyLastDate` lag / cross-signal date skew: clear fixed descriptive strings.
3. `packages/api/src/server/macro-reentry.ts`: runs `marketDailySeries` read (with `latestPoints` fallback for any of `["DXY", "KRE", "SPY"]` missing from the 90-day window) and `readOpenbbMacro(openbb, ["HY_OAS"], from, now)` concurrently via `Promise.all` with independent `try/catch` blocks, behind `requireOperator`, with a `setMacroReentryOptionsForTesting({ now })` clock seam.
4. Register `macroReentry` in `contract.ts`, `router.ts`, `index.ts`, and `agent-viewer.test.ts` (`REVIEWED_READS`), then run `bun run openapi:generate` and `bun run openapi:check`.
5. Build `packages/api/src/macro-reentry.test.ts` covering every pass/fail/stale/missing/lag/skew/tie/holiday/unit-mismatch/error branch to 100% coverage.

### Phase 3: Portal UI Widget, Tests, and Visual Verification

1. Create `apps/web/src/components/portal/macro-reentry-card.tsx`:
   - Self-contained standalone card matching `Breadth90Card` / `CrossAssetCard` (`data-workspace="macro-reentry"` on its root `<section>`), with `MacroReentryGateway` (`client.macroReentry.get({})`), periodic refresh (`300_000 ms`), and `OperatorAccessRequired` using `feature="market-context"`.
   - `StatusBadge` variant mapping:
     - Composite: `reentry_aligned` → `"success"`, `not_aligned` → `"neutral"`, `stale` → `"warning"`, `incomplete` → `"destructive"`.
     - Per-signal: `pass` → `"success"`, `fail` → `"neutral"`, `stale` → `"warning"`, `missing` → `"destructive"`.
   - Displays composite count (`3/3 Turn / Risk-On Re-Entry`, `N/3 Not Aligned`, `Stale`, `Incomplete`), `researchGrade: "not graded"` chip, `skewReason` alert when present, `researchOnlyNote` guardrail banner (defined-risk options under 2% max-loss gate, never shares), and the 3 signal panels with values, 1-week deltas, exact observation dates (explicitly labeling `FRED BAMLH0A0HYM2` date), and freshness/lag status.
2. Mount `<MacroReentryCard />` in `apps/web/src/app/(portal)/markets/page.tsx` inside `belowHeader` between `<Breadth90Card />` and `<MarketReadoutsCard />`, and update `apps/web/src/app/(portal)/markets/route-files.test.tsx` to assert `["owner-market-notes", "breadth-90", "macro-reentry", "market-readouts", "cross-asset"]`.
3. Create `apps/web/src/components/portal/macro-reentry-card.test.tsx` covering every UI state to 100% coverage.
4. Capture dark-mode and light-mode visual evidence screenshots at 375 px and 1440 px (labelled `MOCK` when rendered from fixture data), then run `bun run verify:prepush`.
