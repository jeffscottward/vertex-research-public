# Vertex Setup Tools Specification (#28, #31, #32, #33, #35)

![Before vs After: Five Vertex Setup Tools](./fom-setup-tools-before-after.svg)

![Architecture and Data Flow](./fom-setup-tools-data-flow.svg)

Card: `vertex-fom-setup-tools`  
Date: 2026-12-15 (EGM consolidated review & auto-accept resolution applied)  
Source gap analysis: [figuringoutmoney-gap-analysis.md](./figuringoutmoney-gap-analysis.md)  
Scope: Read-only research, screening, and charting tools. Execution, arming, order placement, risk settings, and live deployment are out of scope.

## Standing Trading and Architecture Constraints

- **Research only**: Every readout, chart study, preset, and screen in this specification is a research marker. None authorizes or submits an order.
- **No shares ever** (owner decision, 2026-12-10): Vertex never opens or adds to a share position, long or short. The Holy Grail strategy preset uses `StrategyOptionsSchema` (`callDebitVertical`, `maxLossPct: 2`, enforcing Vertex's hard 2% maximum account-equity loss cap per trade) and is labelled as a daily signal and options research study only.
- **Postgres and oRPC only**: All server-side data access uses existing Drizzle repositories (`MarketBarsRepository`, `ResearchReportsRepository`, `OpenbbRepository`) through typed oRPC contracts. No new JSON data files are introduced.
- **100% coverage on new TypeScript files**: Every new TypeScript source file reaches 100% line, branch, function, and statement coverage, verified by `bun run verify:coverage` and `bun run coverage:baseline-guard` against `scripts/ci/coverage-baseline.json`.
- **TypeScript and Python parity**: Anchored VWAP (`#32`) and Tight Base + Volume Dry-Up (`#33`) share identical formulas across TypeScript and `services/research`. Holy Grail (`#31`) already has a Python historical study in `services/research/strategies/fom_signals_batch2/setups.py` (`holy_grail_setups`), so no duplicate Python implementation is added to `published_rules.py`.

## Feature Specification

### 1. Signal #28 — Weekly 30-Week MA + Higher-High / Higher-Low (HH/HL) Rule

#### Goal

Extend research dossier technicals (`packages/api/src/research-report-technicals.ts`) so each dossier reports explicit weekly swing-pivot trend structure (`structure: "uptrend" | "downtrend" | "mixed" | "insufficient_pivots"`) alongside the existing Weinstein 30-week SMA stage.

#### Mathematical Definition

1. **Unified complete weekly OHLC aggregation (`weeklyOhlc`)**:
   - Group daily bars by Friday (`YYYY-MM-DD`) using the exact week-completeness rule of `weeklyCloses`: a week is complete when a later daily bar exists or when `Friday 21:00 UTC <= now` (where `now` is an ISO timestamp string matching `weeklyCloses(bars, now)`).
   - Each complete week stores `{ week, high, low, close }` where:
     - `close` is the last daily bar close of that week.
     - `high = max(finite(bar.high) ? Math.max(bar.high, bar.close) : bar.close)` over all bars in that week.
     - `low = min(finite(bar.low) ? Math.min(bar.low, bar.close) : bar.close)` over all bars in that week.
   - No complete week is dropped (`high >= close >= low` always holds). `weeklyCloses(bars, now)` is implemented as a 1-line projection `weeklyOhlc(bars, now).map(({ week, close }) => ({ week, close }))`, keeping Weinstein stage values bit-identical (`===`).
2. **Weekly swing pivots (`weeklySwingPivots`)**:
   - Slice the trailing `historyWeeks = 104` complete weeks: `slice = weeks.slice(-104)`.
   - Index `i` (`2 <= i < slice.length - 2`) is a **confirmed swing high** when `slice[i].high` is strictly greater than `high` of weeks `i - 2, i - 1, i + 1, i + 2`.
   - Index `i` is a **confirmed swing low** when `slice[i].low` is strictly less than `low` of weeks `i - 2, i - 1, i + 1, i + 2`.
   - Each pivot records `{ week, confirmedWeek: slice[i + 2].week, kind: "high" | "low", price: round(price) }` using the existing 6-decimal `round()` helper in `research-report-technicals.ts`.
3. **Structure classification (`computeWeeklyStructure`)**:
   - Take the two newest confirmed swing highs (`previousHigh`, `latestHigh`) and two newest confirmed swing lows (`previousLow`, `latestLow`).
   - `aboveSma30 = weinstein === null ? null : weinstein.weeklyClose > weinstein.sma30`.
   - If fewer than 2 swing highs or fewer than 2 swing lows exist:
     - `structure = "insufficient_pivots"`
     - `higherHigh = null`, `lowerHigh = null`, `higherLow = null`, `lowerLow = null`, `bullishBias = null`.
   - Otherwise:
     - `higherHigh = latestHigh.price > previousHigh.price`
     - `lowerHigh = latestHigh.price < previousHigh.price`
     - `higherLow = latestLow.price > previousLow.price`
     - `lowerLow = latestLow.price < previousLow.price`
     - `structure = (higherHigh && higherLow) ? "uptrend" : (lowerHigh && lowerLow) ? "downtrend" : "mixed"`.
     - `bullishBias = aboveSma30 === null ? null : (structure === "uptrend" && aboveSma30)`.
   - Also records `completeWeeks: weeks.length`, `weekEnding: latest.week`, and `isStale: freshness.isStale`.

#### Edge Cases

- Zero complete weeks -> `weeklyStructure = null`.
- Fewer than 5 complete weeks (or fewer than 2 highs / 2 lows) -> `structure = "insufficient_pivots"`.
- Equal consecutive swing highs or lows (`latest.price === previous.price`) -> neither higher nor lower -> `structure = "mixed"`.
- Stale bar series -> sets `weeklyStructure.isStale = true` matching `weinstein.isStale`.
- Continuous futures (`assetType === "future"`) -> existing roll-gap warning in `appendMarkerWarnings` notes weekly structure and tight base too (staying within `warnings.max(12)`).

---

### 2. Signal #31 — Holy Grail Preset (14-Day ADX > 30 + 20-EMA Pullback & Reclaim)

#### Goal

Add a named `holyGrail` strategy preset to the Strategy Builder DSL (`STRATEGY_TEMPLATES`) using a defined-risk option vertical (`StrategyOptionsSchema`, `callDebitVertical`, `maxLossPct: 2`), documenting the Raschke & Connors (1996) rule, Vertex's existing Python validation result (`services/research/strategies/fom_signals_batch2/setups.py`), and the trading knowledge-base caveat.

#### Mathematical Definition

On completed daily bars (minimum warmup: 29 bars, index 28 for Wilder `ADX(14)` + 1-bar rise check):

1. **Strong rising trend**: `adx(14) > 30` AND `adx(14) > adx(14)[1]`.
2. **Upward trend direction**: `ema(close, 20) > ema(close, 20)[1]` (prevents unsigned high-ADX downtrends from triggering long entries).
3. **Pullback to 20-EMA**: Prior bar touched or dipped into the 20-period EMA (`low[1] <= ema(close, 20)[1]`).
4. **Reclaim trigger**: Current bar breaks above the prior bar high (`high > high[1]`) AND closes above the 20-period EMA (`close > ema(close, 20)`).
5. **Exit rule**: Close drops below the 20-period EMA (`close < ema(close, 20)`) OR closes above the prior 10-bar highest high (`close > highest(high, 10)` — note that DSL `highest(high, 10)` already computes `max(high[t-10..t-1])` excluding the current bar, so no `offset` is applied).
6. **Defined-risk options block (`StrategyOptionsSchema`)**:
   - `structure: "callDebitVertical"`, `dte: { min: 21, target: 45 }`, `exitDte: 5`, `longDelta: 0.6`, `maxLossPct: 2`, `profitTakePct: 50`, `widthSigma: 0.75`.
   - `sizing` and `stopLoss`/`takeProfit` remain at schema defaults (`allIn` / `none`, required by `StrategyDefinitionSchema` when `options` is set).

#### Required Caveats (in DSL description)

- **Research/signal study only (options only)**: Complies with Vertex's no-shares-ever rule via `callDebitVertical` capped at `maxLossPct: 2`.
- **Empirical & trading knowledge-base caveat** (Vertex trading KB rules `quantstackai:indicator:16`, `deltatrendtrading:regime:1`, and Vertex historical check `research/backtests/fom-signals-batch2/README.md`: 169 fills, mean `-0.29%`, `38.5%` winners, `p = 0.945`): Fixed ADX thresholds (25 or 30) did not beat random without per-strategy and per-ticker validation. Operators must test the ADX threshold per ticker before acting on research signals.

#### Edge Cases

- Warmup bars where `ADX(14)` or `EMA(20)` is undefined -> no entry signal.
- Flat price series (`ADX = 0`) -> no entry signal.
- Downtrend with `ADX(14) > 30` -> blocked by `ema(close, 20) > ema(close, 20)[1]`.
- Exact tie (`low[1] === ema(close, 20)[1]`) -> valid 20-EMA touch (`<=`).
- Equity-only `runStrategyDefinition` rejects `holyGrail` (as required for any `options` template), while `compileStrategy` compiles its entry/exit signal arrays and passes `options` unchanged to the options runner.

---

### 3. Signal #32 — Anchored VWAP (YTD / Swing / Custom Date) + FINRA Short-Interest Context

#### Goal

Provide deterministic Anchored VWAP calculation in both TypeScript (`apps/web/src/features/charts/anchored-vwap.ts`, using the `Line = (number | null)[]` convention of `indicator-math.ts`) and Python (`services/research/indicators/core.py`), register YTD Anchored VWAP as a selectable chart overlay on `/charts`, and render a thin Anchored VWAP readout bar paired with latest FINRA short interest and days-to-cover (gated strictly to equities `secType === "STK"`).

#### Mathematical Definition

Given chronological OHLCV bars `i = 0..N-1` (the loaded chart bars array) and anchor index `a` (`0 <= a < N`):

- For `i < a`: `avwap[i] = null` (TypeScript) / `None` (Python).
- For `i >= a`:
  - Typical price `tp[i] = (high[i] + low[i] + close[i]) / 3`.
  - Cumulative volume `cumV = sum_{k=a..i} volume[k]`.
  - Cumulative price-volume `cumPV = sum_{k=a..i} (tp[k] * volume[k])`.
  - When `cumV > 0`: `avwap[i] = cumPV / cumV`.
  - When `cumV === 0` (zero-volume bars from anchor onward): `avwap[i] = null` / `None` (never divides by zero).
- **Anchor resolvers** (calendar dates computed in `America/New_York` via `Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" })`, matching `indicator-math.ts`):
  - `ytd`: First bar in `bars` whose NY calendar year (`YYYY`) equals the latest bar's NY calendar year. Sets `partialYear: true` when that anchor bar's NY date is after `YYYY-01-10` (disclosing that loaded history starts mid-year, e.g. on a `1 M` window).
  - `swingLow`: Bar with the minimum `low` across `bars` (earliest bar wins a tie).
  - `swingHigh`: Bar with the maximum `high` across `bars` (earliest bar wins a tie).
  - `custom`: First bar in `bars` with NY date `>= anchorDate` (`YYYY-MM-DD`). If `anchorDate` is invalid or strictly after the last bar's NY date, returns `status: "anchor_not_in_range"`.
- **Latest-bar reclaim summary (`summarizeAnchoredVwap`)** (evaluated on the latest bar `N - 1` vs `N - 2`):
  - `distancePct = (avwap !== null && avwap > 0) ? round2(((close - avwap) / avwap) * 100) : null`.
  - `position`: when `distancePct === null` -> `null`; when `Math.abs(distancePct) < 0.005` -> `"at"`; when `distancePct > 0` -> `"above"`; else `"below"`.
  - `reclaimed`: `true` when `bars.length >= 2`, `anchorIndex < bars.length - 1`, `avwap !== null`, `prevAvwap !== null`, `close > avwap`, and `prevClose <= prevAvwap`; otherwise `false`.

#### FINRA Short-Interest Pairing

- On `/charts`, `openbb.shorts` is fetched in a symbol-scoped hook **only when `secType === "STK"`** (never on `FUT`, `CASH`, or `IND`, avoiding wasted 4-table Postgres queries).
- Takes `data.shortInterest.at(-1)` (newest settlement date, since `openbb.shorts` returns `shortInterest` sorted ascending by settlement date).
- UI states:
  - Non-equity (`secType !== "STK"`): `"FINRA short interest: not applicable (non-equity)"`.
  - Loading: `"Loading FINRA short interest…"`.
  - Empty `shortInterest`: `"No FINRA short-interest record stored for <SYMBOL>"`.
  - Error: `"FINRA short interest unavailable (<message>)"`.
  - Ready: displays latest `shortInterest` shares, `daysToCover`, `settlementDate`, plus disclosure: *"FINRA reports bi-monthly short-interest shares (not live short % of float). Research context only."*
- Overlay alignment note: `"avwapYtd"` (`VX_AVWAPYTD`) is auto-registered by `kline-adapter.ts` from `VERTEX_STUDIES` and plots the YTD Anchored VWAP line on the price candles; when the operator switches the readout bar to `Swing Low`, `Swing High`, or `Custom Date`, the readout explicitly notes that the candle overlay plots YTD while the bar displays the selected anchor.

#### Edge Cases

- Empty bars -> `status: "no_bars"`.
- Missing, `NaN`, or all-zero volume from anchor onward -> `avwap = null`, `status: "no_volume"`.
- Negative volume -> throws `RangeError` (TS) / `ValueError` (Python) in pure kernels; sanitized/flagged safely in UI wrapper.
- Custom date after last bar or malformed -> `status: "anchor_not_in_range"`.

---

### 4. Signal #33 — Tight Base + Volume Dry-Up Detector

#### Goal

Add a deterministic multi-bar consolidation and contracting-volume detector in both `services/research/strategies/published_rules.py` and `packages/api/src/tight-base-scanner.ts` (1:1 formula parity), and surface the latest-bar tight-base readout on `/research/reports/[reportId]`.

#### Mathematical Definition

Parameters (defaults and strict validation — invalid values throw `RangeError` in TS / `ValueError` in Python):

- `baseBars = 5`: finite integer `>= 3`.
- `lookback = 20`: finite integer strictly greater than `baseBars` (`lookback > baseBars`).
- `maxRangeRatio = 0.65`: finite number in `(0, 1]`.
- `maxBaseWidthPct = 0.08`: finite number `> 0` (8% box width).
- `maxVolumeRatio = 0.75`: finite number in `(0, 1]`.
- `trendPeriod = 50`: `null` or finite integer `>= 1`.
- `requireUptrend = false`: boolean.

Evaluation at bar index `t` (`evaluateTightBaseAt` / per-bar scan `scanTightBaseVolumeDryup` in TS; `tight_base_volume_dryup` in Python):

- Precedence of `reason` union (`"insufficient_bars" | "invalid_ohlc" | "missing_volume" | "flat_range" | "thresholds_not_met" | "detected"`):
  1. If `t < lookback - 1` (or `bars.length < lookback` for latest-bar summary): `detected = false`, `reason = "insufficient_bars"`.
  2. `lookbackSlice = bars[t - lookback + 1 .. t]`, `baseSlice = bars[t - baseBars + 1 .. t]`.
  3. If any bar in `lookbackSlice` fails valid OHLC (`finite(high, low, close) && high >= low && low <= close && close <= high && close > 0`): `detected = false`, `reason = "invalid_ohlc"`.
  4. If any bar in `lookbackSlice` lacks finite non-negative volume (`volume === null || !finite(volume) || volume < 0`) OR `lookbackMeanVol <= 0`: `detected = false`, `reason = "missing_volume"`.
  5. Compute `baseMeanRange = mean(b.high - b.low)`, `lookbackMeanRange = mean(b.high - b.low)`. If `lookbackMeanRange <= 0`: `detected = false`, `reason = "flat_range"`.
  6. Compute:
     - `rangeRatio = baseMeanRange / lookbackMeanRange`
     - `baseHigh = max(b.high in baseSlice)`, `baseLow = min(b.low in baseSlice)`
     - `baseWidthPct = (baseHigh - baseLow) / bars[t].close`
     - `volumeRatio = baseMeanVol / lookbackMeanVol`
     - `aboveTrendMa = (trendPeriod !== null && t >= trendPeriod - 1) ? bars[t].close > sma(closes, trendPeriod)[t] : null`
  7. `detected = (rangeRatio <= maxRangeRatio) && (baseWidthPct <= maxBaseWidthPct) && (volumeRatio <= maxVolumeRatio) && (!requireUptrend || aboveTrendMa === true)`.
  8. `reason = detected ? "detected" : "thresholds_not_met"`.

---

### 5. Signal #35 — 52-Week High/Low Proximity Screen

#### Goal

Add a single-query Postgres-backed 52-week high/low proximity screen (`researchLenses.week52Screen`) using a single shared pure kernel (`packages/shared/src/indicators/week52-screen.ts`, re-exported by `packages/api` and `scripts/research-lenses/rotation-matrix.ts`), surfaced on `/rotation-matrix` clearly labelled as the **stored Postgres `1d` universe**.

#### Mathematical Definition

For each `1d` series with trailing `window = 252` sessions (`minBars = 20`):

1. Require `barCount >= minBars`, finite positive `close`, `low52 > 0`, `high52 > 0`, and `low52 <= close <= high52`.
2. Raw unrounded metrics:
   - `rawPctAboveLow = ((close - low52) / low52) * 100`
   - `rawPctBelowHigh = ((high52 - close) / high52) * 100`
   - `rawRangePositionPct = high52 > low52 ? ((close - low52) / (high52 - low52)) * 100 : null`
3. **Filtering (on raw unrounded floats)**:
   - `rawPctAboveLow >= minPctAboveLow` (default `70`, range `0..1000`).
   - When `maxPctBelowHigh` is provided (range `0..100`), require `rawPctBelowHigh <= maxPctBelowHigh`.
4. **Sorting & Deterministic Tie-Breaking (on raw unrounded floats, ASCII symbol tie-break `a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0`)**:
   - `sortBy = "volume"` (default): `latestVolume` desc (nulls last) -> `rawPctAboveLow` desc -> `rawPctBelowHigh` asc -> `symbol` asc.
   - `sortBy = "pctAboveLow"`: `rawPctAboveLow` desc -> `latestVolume` desc (nulls last) -> `rawPctBelowHigh` asc -> `symbol` asc.
   - `sortBy = "pctBelowHigh"`: `rawPctBelowHigh` asc -> `latestVolume` desc (nulls last) -> `rawPctAboveLow` desc -> `symbol` asc.
5. **Display rounding**: round `pctAboveLow`, `pctBelowHigh`, and `rangePositionPct` to 2 decimals; round `high52`, `low52`, `close` to 6 decimals; `latestVolume` and `avgVolume20` to integers (or `null`).
6. **Freshness**: every row returns its own `asOf` (`YYYY-MM-DD`); top-level `asOf` is the maximum `asOf` across eligible series (`null` when empty).

#### Bounded Postgres Query

- Add `trailingWindowStats(timeframe, window = 252, volumeWindow = 20)` on `MarketBarsRepository` (`packages/db/src/server/market-bars.ts`) using ONE single SQL CTE with `ROW_NUMBER() OVER (PARTITION BY series_id ORDER BY t DESC) AS rn` filtered to `rn <= window`, returning per-series `{ symbol, barCount, asOfT, close, high52, low52, latestVolume, avgVolume20 }`.
- Eliminates N+1 full-history loads and stays safe within Cloudflare Worker memory and CPU bounds.
- When `context.repositories.marketBars === undefined`, handler throws `NOT_CONFIGURED` (503). Database failures map to `UNAVAILABLE` / `UPSTREAM_ERROR` via `reportLensFailure`.

---

## Detailed Implementation Plan

### Step 1: Shared Kernels, DB Repository, Contracts & Server Handlers

1. **`packages/db/src/server/market-bars.ts`** (+ `market-bars.test.ts`):
   - Add `MarketBarWindowStat` type and `trailingWindowStats(timeframe, window = 252, volumeWindow = 20)` to `MarketBarsRepository` (single bounded CTE query over `market_bar_series` + `market_bars`).
2. **`packages/shared/src/indicators/week52-screen.ts`** (new file, 100% coverage) + `week52-screen.test.ts` + export from `packages/shared/src/indicators/index.ts`:
   - Export `WEEK52_DEFAULTS`, `Week52WindowInput`, `Week52ScreenRow`, `Week52ScreenOptions`, `Week52ScreenResult`, `screenWeek52WindowStats(stats, options)`, and `screen52WeekSeries(securities, options)` (pure array helper for `scripts/research-lenses/rotation-matrix.ts`).
3. **`packages/api/src/tight-base-scanner.ts`** (new file, 100% coverage) + `tight-base-scanner.test.ts`:
   - Export `TIGHT_BASE_DEFAULTS`, `TIGHT_BASE_REASONS`, `TightBaseReason`, `TightBaseOptions`, `TightBaseEvaluation`, `evaluateTightBaseAt`, `scanTightBaseVolumeDryup`, and `detectLatestTightBase`.
4. **`packages/api/src/contracts/research-reports.ts`**:
   - Add exact Zod schemas:
     - `ResearchReportWeeklyPivotSchema`: `{ confirmedWeek: DateText, kind: z.enum(["high", "low"]), price: Price, week: DateText }`.
     - `ResearchReportWeeklyStructureSchema`: `{ aboveSma30: z.boolean().nullable(), bullishBias: z.boolean().nullable(), completeWeeks: z.number().int().positive(), higherHigh: z.boolean().nullable(), higherLow: z.boolean().nullable(), isStale: z.boolean(), latestHigh: ResearchReportWeeklyPivotSchema.nullable(), latestLow: ResearchReportWeeklyPivotSchema.nullable(), lowerHigh: z.boolean().nullable(), lowerLow: z.boolean().nullable(), previousHigh: ResearchReportWeeklyPivotSchema.nullable(), previousLow: ResearchReportWeeklyPivotSchema.nullable(), structure: z.enum(["uptrend", "downtrend", "mixed", "insufficient_pivots"]), weekEnding: DateText }`.
     - `ResearchReportTightBaseSchema`: `{ aboveTrendMa: z.boolean().nullable(), baseBars: z.number().int().positive(), baseHigh: Price.nullable(), baseLow: Price.nullable(), baseWidthPct: Price.nullable(), detected: z.boolean(), endDate: DateText.nullable(), lookback: z.number().int().positive(), rangeRatio: Price.nullable(), reason: z.enum(["detected", "insufficient_bars", "invalid_ohlc", "missing_volume", "flat_range", "thresholds_not_met"]), startDate: DateText.nullable(), volumeRatio: Price.nullable() }`.
   - Add `weeklyStructure: ResearchReportWeeklyStructureSchema.nullable()` and `tightBase: ResearchReportTightBaseSchema.nullable()` to `ResearchReportTechnicalsOutputSchema`.
   - Add `weeklyStructure: { historyWeeks, pivotSideWeeks }` and `tightBase: { baseBars, lookback, maxBaseWidthPct, maxRangeRatio, maxVolumeRatio, trendPeriod }` to `method`.
5. **`packages/api/src/research-report-technicals.ts`** (+ `research-report-technicals.test.ts`):
   - Add `weeklyOhlc(bars, now)` (ISO string `now`, identical calendar rule to `weeklyCloses`), refactor `weeklyCloses(bars, now)` to project from `weeklyOhlc`, add `weeklySwingPivots(weeks)` and `computeWeeklyStructure(weeks, weinstein, isStale)`.
   - Wire `weeklyStructure` and `tightBase` (`detectLatestTightBase(bars)`) into `buildResearchReportTechnicals`.
   - Bump `TECHNICALS_METHOD.version` to `2` and add `weeklyStructure` and `tightBase` method metadata.
   - Update continuous-futures warning text in `appendMarkerWarnings`.
6. **`packages/api/src/strategy-dsl.ts`** (+ `strategy-dsl.test.ts`, `strategy-dsl-compile.test.ts`):
   - Add `"holyGrail"` to `STRATEGY_TEMPLATE_IDS` and `STRATEGY_TEMPLATES`: `name: "Holy Grail (options)"`, `adx(14) > 30`, `adx(14) > adx(14)[1]`, `ema(close, 20) > ema(close, 20)[1]`, `low[1] <= ema(close, 20)[1]`, `high > high[1]`, `close > ema(close, 20)`; exit `close < ema(close, 20)` or `close > highest(high, 10)` (no `offset`); `options: { dte: { min: 21, target: 45 }, exitDte: 5, longDelta: 0.6, maxLossPct: 2, profitTakePct: 50, structure: "callDebitVertical", widthSigma: 0.75 }`; description documents Raschke & Connors rule, no-shares-ever options framing, and KB/empirical caveat.
7. **`packages/api/src/contracts/research-lenses.ts`**, **`packages/api/src/server/research-lenses.ts`**, **`packages/api/src/agent-viewer.test.ts`**:
   - Add `WEEK52_SORT_BY = ["volume", "pctAboveLow", "pctBelowHigh"] as const`.
   - Add `Week52ScreenInputSchema`: `{ limit: z.coerce.number().int().min(1).max(500).default(50), maxPctBelowHigh: z.coerce.number().min(0).max(100).optional(), minPctAboveLow: z.coerce.number().min(0).max(1000).default(70), sortBy: z.enum(WEEK52_SORT_BY).default("volume") }`.
   - Add `Week52ScreenRowSchema`: `{ asOf: text(40), avgVolume20: z.number().int().nonnegative().nullable(), barCount: z.number().int().positive(), close: z.number(), high52: z.number(), latestVolume: z.number().int().nonnegative().nullable(), low52: z.number(), pctAboveLow: z.number(), pctBelowHigh: z.number(), rangePositionPct: z.number().nullable(), symbol: text(24) }`.
   - Add `Week52ScreenOutputSchema`: `{ asOf: text(40).nullable(), generatedAt: text(40), limit: z.number().int().positive(), matchedCount: z.number().int().nonnegative(), maxPctBelowHigh: z.number().nullable(), minPctAboveLow: z.number(), rows: z.array(Week52ScreenRowSchema).max(500), skippedShortSeries: z.number().int().nonnegative(), sortBy: z.enum(WEEK52_SORT_BY), universeSize: z.number().int().nonnegative() }`.
   - Register `GET /research-lenses/week52-screen` (`researchLenses.week52Screen`) in `researchLensesContract` and implement handler in `packages/api/src/server/research-lenses.ts` calling `context.repositories.marketBars.trailingWindowStats("1d", 252, 20)`.
   - Verify `packages/api/src/server/agent-viewer.ts` automatically allows `researchLenses.week52Screen` as a `GET` procedure via `collectGetProcedures()`, and assert this in `packages/api/src/agent-viewer.test.ts`.
8. **`scripts/research-lenses/rotation-matrix.ts`** (+ `rotation-matrix.test.ts`):
   - Extend `RotationSecurity` with optional `highs`, `lows`, `volumes` and re-export `screen52WeekProximity` backed by `@darkfactory/shared/indicators` `screen52WeekSeries` (zero duplicated math).
9. **`packages/api/src/index.ts`**:
   - Re-export `tight-base-scanner.ts` and updated contract types (`Week52Screen*`, `ResearchReportWeeklyStructure`, `ResearchReportTightBase`).

### Step 2: Python Parity (`services/research`)

1. **`services/research/indicators/core.py`** (+ `services/research/tests/test_indicators.py`):
   - Add `anchored_vwap(high, low, close, volume, anchor_index)` validating bars via `_bars(high, low, close)`, volumes via `_values("volume", volume)`, non-negative volumes, and integer `anchor_index` in `0..len(close)-1` (empty input returns `[]`). Zero cumulative volume returns `None`.
2. **`services/research/strategies/published_rules.py`** (+ `services/research/tests/test_published_rules.py`):
   - Add optional `volume: float | None = None` to `Bar` dataclass (backwards-compatible default).
   - Add frozen dataclass `TightBaseSignal(index, day, detected, reason, base_high, base_low, base_width_pct, range_ratio, volume_ratio, above_trend_ma)` and `tight_base_volume_dryup(bars, base_bars=5, lookback=20, max_range_ratio=0.65, max_base_width_pct=0.08, max_volume_ratio=0.75, trend_period=50, require_uptrend=False) -> list[TightBaseSignal]` matching TypeScript `scanTightBaseVolumeDryup` 1:1.

### Step 3: Chart Overlay & Portal UI

1. **`apps/web/src/features/charts/anchored-vwap.ts`** (new file, 100% coverage) + `anchored-vwap.test.ts`:
   - Export `AnchoredVwapAnchor`, `AnchoredVwapSummary`, `anchoredVwap(bars, anchorIndex)`, `resolveAnchorIndex(bars, anchor)`, and `summarizeAnchoredVwap(bars, anchor)` using `Line = (number | null)[]` and `America/New_York` calendar dates.
2. **`apps/web/src/features/charts/vertex-studies.ts`** & **`apps/web/src/features/charts/chart-indicators.ts`** (+ tests):
   - Add `"avwapYtd"` (`VX_AVWAPYTD`, label `"Anchored VWAP (YTD)"`, placement `"candle"`) to `VERTEX_STUDY_IDS`, `VERTEX_STUDIES`, and `OVERLAY_OPTIONS` (`kline-adapter.ts` auto-registers every `VERTEX_STUDIES` entry).
3. **`apps/web/src/components/portal/anchored-vwap-view-model.ts`** (new, 100% coverage) + `anchored-vwap-view-model.test.ts`, **`apps/web/src/components/portal/anchored-vwap-bar.tsx`** (new, 100% coverage) + `anchored-vwap-bar.test.tsx`, and **`apps/web/src/components/portal/charts-workspace.tsx`**:
   - Wire `AnchoredVwapBar` into `/charts` with anchor mode selector (`YTD`, `Swing Low`, `Swing High`, `Custom Date`) and symbol-scoped `openbb.shorts` hook gated strictly on `secType === "STK"`.
4. **`apps/web/src/features/research-reports/technicals-view-model.ts`**, **`apps/web/src/components/portal/research-reports.tsx`**, and **`apps/web/src/lab/fixtures/research.ts`** (+ tests):
   - Format and render `weeklyStructure` (HH/HL badge, 30W MA alignment, latest two swing highs & lows) and `tightBase` (contraction badge, base box, range ratio, volume ratio) on `/research/reports/[reportId]`.
5. **`apps/web/src/components/portal/strategy-builder-workspace.tsx`** (+ tests):
   - Add `holyGrail: "Holy Grail (options)"` to `TEMPLATE_LABELS`.
6. **`apps/web/src/components/portal/week52-screen-view-model.ts`** (new, 100% coverage) + `week52-screen-view-model.test.ts`, **`apps/web/src/components/portal/week52-screen-panel.tsx`** (new, 100% coverage) + `week52-screen-panel.test.tsx`, **`apps/web/src/components/portal/research-lenses-client.ts`**, and **`apps/web/src/components/portal/rotation-matrix-workspace.tsx`**:
   - Wire `week52Screen` into `ResearchLensesGateway` and render the dark-mode 52-week proximity screen panel on `/rotation-matrix` clearly labelled as screening stored Postgres `1d` series.

### Step 4: Verification, OpenAPI, Screenshots, Review & Merge

1. Regenerate OpenAPI (`bun run openapi:generate`) and verify `bun run openapi:check`.
2. Run focused Vitest suites, `bun run test:json-data`, Python `pytest` (`services/research/tests/test_indicators.py`, `services/research/tests/test_published_rules.py`), `bun run verify:coverage`, and `bun run coverage:baseline-guard` verifying 100% coverage on every new TS file and zero regressions in `scripts/ci/coverage-baseline.json`.
3. Run `bun run verify:prepush`.
4. Capture dark-mode screenshots at 375 px and 1440 px (labelled MOCK if fixture data) covering `/research/reports/[reportId]`, `/strategy-builder`, `/charts`, and `/rotation-matrix`, plus the dark before-vs-after PR visual (`pr-visual`).
5. Open draft PR against `vertex/rebuild-darkfactory-20260921`, run fresh-context review of full diff at HEAD until 0 open findings remain, add `Agent review: <40-char head SHA>` and `Owner decision: not needed (read-only research, screening, and charting tools; no live orders, arming, or risk settings changed)` to the PR body, mark ready (`gh pr ready`), wait for `ci-gate` (`timeout 3600 gh pr checks <PR> --watch`), and merge via `scripts/merge-pr`.

## Acceptance Tests

- Unit tests cover all five setup tools and edge cases: insufficient bars, flat/zero volume, missing/out-of-range anchor date, NY timezone boundary, equal weekly pivots, flat 52-week range, ASCII tie-breaking on 52-week highs/lows/volume, empty Postgres universe, unsigned ADX downtrend rejection, and TS/Python formula parity.
- `bun run openapi:check`, `bun run test:json-data`, Python `pytest`, `bun run verify:coverage`, `bun run coverage:baseline-guard`, and `bun run verify:prepush` pass cleanly with 100% coverage on all new TS files.
- Dark-mode UI screenshots at 375 px and 1440 px verify `/research/reports/[reportId]`, `/strategy-builder`, `/charts`, and `/rotation-matrix` render cleanly without layout shift.
- Fresh-context code review at HEAD reports 0 open findings, `ci-gate` is green on that head, and `scripts/merge-pr` merges cleanly.
