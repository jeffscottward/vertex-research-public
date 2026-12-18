# OpenBar Feature Inventory & Selected Additions for Vertex Research

![Before vs After: OpenBar Additions in Vertex Research](./openbar-vertex-additions-before-after.svg)

![Architecture and Data Flow](./openbar-vertex-additions-architecture.svg)

Card: `vertex-openbar-research-and-additions`  
Date: 2026-12-18 (EGM consolidated Goldfish review and Auto accept resolution applied)  
Owner decision: 2026-12-18, owner Discord message (private) ("Go research open bar, the free and open source trading tool on GitHub, and see if there's anything that we can add to Vertex research based on it, and then just go ahead and do it. And make sure to respect the upgraded visual interface standards.")  
Source researched: `https://github.com/margbug01/OpenBar` (v0.20.0, MIT License, released 2026-12-18).

**Scope summary**: Complete feature inventory and gap analysis of OpenBar v0.20.0 against Vertex Research (`origin/vertex/rebuild-darkfactory-20260921`), followed by three client-side TypeScript vertical slices:

- **Slice 1 (Watchlist technical screener)**: Add a `Technicals` tab on `/watchlist` reusing existing 1-year daily Interactive Brokers (IBKR) bar fetches (`useWatchlistBars`).
- **Slice 2 (Chart workstation ergonomics and quantitative tools)**: Add `LinReg 100 (2σ)` channel with `R²` readout in the `Data window`, a compact `Draw` menu with three additional KLineCharts 9.8.12 drawing tools (Ray, Vertical line, Parallel channel), Undo/Redo, Lock drawings, a transient Measure ruler, one-click OHLCV CSV export, `Alt+G` Go to date + Latest jump, and `[` / `]` Bar Replay keyboard stepping.
- **Slice 3 (Visual interface standards compliance)**: Upgrade `/charts` toolbar, workstation, and Bar Replay controls to satisfy the `44×44 px` minimum interactive target rule in [`MASTER.md`](../../../design-system/darkfactory/MASTER.md) §3.5 using transparent `44×44 px` hit boxes with compact inner chrome.

## 1. Standing Trading, Privacy, and Visual Interface Constraints

- **Research and charting only**: Every new indicator, technical screener score, drawing tool, ruler readout, and CSV export is read-only research context. None creates, routes, modifies, or authorizes an order, arming state, or risk limit.
- **No shares ever** (owner decision, 2026-12-10, owner Discord message (private)): Vertex never opens, adds to, or proposes a share position (long or short). OpenBar's Long/Short share-quantity position sizer is excluded; the Watchlist Technical Screener labels its composite regime as a non-advisory indicator summary.
- **No new paid data sources**: All new capabilities reuse existing read-only oRPC `marketData.bars` fetches (IBKR historical bars, serialized at concurrency 1 to respect IBKR pacing limits) already loaded by `/charts`, `/stock/[symbol]`, and `/watchlist`. No new external HTTP feeds, credentials, or database tables are added.
- **Clean-room MIT discipline**: All code is authored from scratch in strict TypeScript inside Vertex's existing boundaries (`apps/web/src/features/charts/`, `apps/web/src/components/portal/`). No Go/MyGo binaries, vendor code, or third-party assets are copied.
- **Upgraded visual interface standards**: All new and updated UI must follow [`design-system/darkfactory/MASTER.md`](../../../design-system/darkfactory/MASTER.md) (authoritative token, typography, spacing, touch-target, and motion rules) and [`.impeccable.md`](../../../.impeccable.md) (brand voice, anti-references, and state-design principles):
  - Semantic shadcn CSS variables only (`bg-background`, `bg-card`, `bg-muted`, `text-foreground`, `text-muted-foreground`, `border-border`, `text-success`, `text-warning`, `text-destructive`, `text-info`). Do not introduce legacy `bg-surface` aliases or hardcoded hex colors in new components.
  - Bundled Geist Sans (`font-sans`) and Geist Mono (`font-mono tabular-nums` for numeric cells and readouts).
  - Minimum `44×44 px` interactive target box on every button, input, select trigger, and tab (`@darkfactory/ui` `<Button>` or transparent `min-h-11 min-w-11` box with compact inner chrome and negative margins per `MASTER.md` §3.5; text/date inputs use `min-h-11`).
  - Definite status copy for loading, empty, filtered-empty, insufficient-history, operator-only (sessions without operator role), and error states. Never render bare `"N/A"` or `"unknown"`.
  - Outline Lucide icons only; no emoji or decorative icons as structural controls.
  - Responsive layout must support light and dark themes across 375, 768, 1024, and 1440 px with zero horizontal page scroll and reserved dimensions on transient status/measure bars to prevent layout shift (`MASTER.md` §3.6 rule 8).
- **Coverage ratchet**: Every new file and every modified file absent from `scripts/ci/coverage-baseline.json` must reach 100% lines, branches, functions, and statements. Modified baseline-listed files (`kline-adapter.ts`) must not drop below their recorded minima, and no new file may be added to `scripts/ci/coverage-baseline.json`.

### Glossary of Domain & System Terms

- **OHLCV**: Open, High, Low, Close, Volume price bar data.
- **RSI (Relative Strength Index)**: Momentum oscillator (14-period Wilder Running Moving Average, RMA) scaled `0–100`.
- **EMA / SMA**: Exponential Moving Average / Simple Moving Average.
- **MACD**: Moving Average Convergence Divergence (`12, 26, 9` EMA difference, signal line, and histogram).
- **RVOL**: Relative Volume (latest session volume divided by the trailing 20-session mean volume).
- **BB %B**: Bollinger Bands `(20, 2)` Percent B (`(close - lower) / (upper - lower)`).
- **LinReg / R²**: Ordinary Least Squares Linear Regression channel (`±2σ` residual bands) and coefficient of determination (`0..1`).
- **VPVR / TPO / DOM / SMC**: Visible Range Volume Profile, Time Price Opportunity (Market Profile), Depth of Market (order book), Smart Money Concepts.
- **IBKR**: Interactive Brokers (Vertex's configured historical bar and execution broker).
- **oRPC**: Typed RPC layer (`packages/api`) used for all Vertex client-server calls.
- **Operator**: Authenticated user with operator access to IBKR market bars (`OperatorAccessRequired` gates non-operators).
- **Nautilus + Order Bridge**: Isolated Quant VPS execution engines governed by separate human arming gates (untouched by this work).

## 2. Complete OpenBar v0.20.0 Feature Inventory & Gap Analysis

Every capability shipped in OpenBar through v0.20.0 (`README.md`, `https://github.com/margbug01/OpenBar/blob/main/docs/llms.txt`, and `CHANGELOG.md`) was checked against Vertex Research on `origin/vertex/rebuild-darkfactory-20260921`. Classification uses a closed 5-value vocabulary: `Implement`, `Enhance`, `Already in Vertex`, `Deferred`, `Out of scope`.

| # | OpenBar v0.20.0 Capability | Vertex Research Current State | Classification | Concrete Rationale |
| --- | --- | --- | --- | --- |
| 1 | 8 chart types (Candles, Hollow, Heikin Ashi, Renko, OHLC Bars, Line, Area, Baseline) | 5 types (`candles`, `hollow`, `heikin-ashi`, `ohlc`, `area`) in `workstation.ts` / `kline-adapter.ts` | Deferred | KLineCharts 9.8.12 natively supports the 5 existing types; synthetic Renko/Baseline transforms require custom bar-time remapping across overlays and markers. |
| 2 | 12 timeframes (`1m..1M`) + favorites + keyboard custom interval typing | 8 intervals (`1m, 5m, 15m, 30m, 1h, 1D, 1W, 1M`) + custom IBKR bar-size/duration form (`chart-intervals.ts`) | Already in Vertex | IBKR bar sizes govern valid granularities; custom bar-size/duration inputs already exist on `/charts`. |
| 3 | Multi-symbol normalized % compare overlay | Basket vs benchmark comparison exists on `/baskets`; correlation matrix on `/watchlist`; not overlaid on `/charts` | Deferred | Requires serialized multi-symbol IBKR requests and dual-scale handling in KLineCharts. |
| 4 | One-click OHLCV CSV export | Missing on `/charts` (PNG screenshot only; CSV download exists on `/agent-model-runs`) | Implement | Pure client-side export of active/replayed raw OHLCV bars (`timestamp_utc,open,high,low,close,volume`) reusing shared `downloadCsv`. |
| 5 | 2× PNG chart snapshot | `takeScreenshot` in `apps/web/src/features/charts/chart-workstation.tsx` | Already in Vertex | Already wired with sanitized filename and download support. |
| 6 | Go to date (`Alt+G`) & jump to latest bar | Missing on `/charts` (KLineCharts `scrollToTimestamp` and `scrollToRealTime` are not exposed by `CandleRenderer`) | Implement | Enables direct navigation to earnings, Federal Open Market Committee (FOMC), or drawdown dates with UTC-day nearest-bar matching. |
| 7 | Measure ruler (Δ price, %, bars, duration, cumulative volume) | Missing in Vertex (0 occurrences in repo) | Implement | Toolbar-triggered transient 2-point ruler (`Measure` toggle) computing price delta, percent change, bar count, duration, and cumulative volume without cluttering saved drawings. |
| 8 | 17 drawing tools + Undo/Redo (`Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z`) + Lock all drawings | 5 tools (`trend`, `level`, `rectangle`, `fib`, `text`) in `workstation.ts`; no Ray, Vertical line, Parallel channel, Undo/Redo, or Lock | Implement | KLineCharts 9.8.12 natively provides `rayLine`, `verticalStraightLine`, `parallelStraightLine`, and overlay `lock`. Excludes share-quantity Risk-Reward (R:R) sizer per no-shares-ever rule. |
| 9 | Object tree | `Object tree` section already rendered in `chart-workstation.tsx` | Enhance | Already lists chart type, studies, overlays, scripts, and drawings; add lock status indicator and disable drawing removal while locked. |
| 10 | 38 built-in indicators & strategies (incl. VPVR, SMC, RSI Divergence, LinReg Channel with R², SuperTrend, Keltner, Donchian) | 22 chart indicators (`chart-indicators.ts`, `vertex-studies.ts`, `trend-studies.ts`), Volume/Delta/TPO Orderflow Profiles (`orderflow-profiles-overlay.ts`), and 21 sandboxed script templates (`packages/scripting/src/templates.ts`) | Implement | Add `LinReg 100 (2σ)` channel on the candle pane with `LinReg R²` readout in the `Data window`. |
| 11 | Pine Script v5/v6 + Strategy Tester | `@darkfactory/scripting` Web Worker sandbox with 21 templates + `/backtests`, `/instant-backtest`, `/quant-lab` | Already in Vertex | Vertex already provides a sandboxed Web Worker script runner and walk-forward backtesting in `/quant-lab`. |
| 12 | Interactive Bar Replay + paper trading | `bar-replay.tsx` + `replay-trading-panel.tsx` (defined-risk option simulation) | Enhance | Add non-colliding `[` (step back) and `]` (step forward) keyboard shortcuts (avoiding KLineCharts' built-in `Shift+Arrow` scroll keys). |
| 13 | Background desktop price alerts | `/price-alerts` (`price-alerts-workspace.tsx` + phone push notifications via `price-alerts-ntfy.ts`) and `/signal-alerts` | Already in Vertex | Server-backed alerts with PostgreSQL persistence and phone delivery already exist. |
| 14 | 41 multi-chart layouts (2–8 panes with sync) | Single-chart workstation on `/charts` | Deferred | Multi-pane synchronized charts multiply IBKR historical bar pacing (4–8×) and require layout persistence schema. |
| 15 | Watchlist technical screener (RSI, MACD, EMA trend, RVOL, BB %B, composite rating) | `/watchlist` has Overview, Relationships, Research, Exposure (`watchlist-workspace.tsx`); already fetches 1Y daily OHLCV bars via `useWatchlistBars` (cap 12) | Implement | Reuses existing `useWatchlistBars` fetches (zero extra IBKR requests) to power a sortable, filterable `Technicals` tab using `@darkfactory/ui` `DataTable`. |
| 16 | Watchlist 5-color flags & custom decks | `/watchlist` filters (Buy Zone, Notes) + `/baskets` + `/pick-lists` | Already in Vertex | Baskets and Pick Lists already manage custom symbol decks in PostgreSQL. |
| 17 | Market heatmap (treemap + screener) | `premium-treemap-chart.tsx`, `/options-heatmap`, `/sector-breadth`, `/rotation-matrix`, `/valuation-screen` | Already in Vertex | Vertex already ships options-native treemaps, sector rotation, and valuation screening. |
| 18 | Per-symbol chart notes | Watchlist per-symbol notes (`watchlist-research.tsx`), `/markets` Owner Market Notes, chart `Text note` drawing | Already in Vertex | Notes already persist in PostgreSQL via Drizzle. |
| 19 | Live crypto L2 order book & footprint charts | `depth-curve-chart.tsx`, `order-flow-panel.tsx`, Volume/Delta/TPO profiles for US equities/options | Out of scope | Vertex focuses on US equity and index options via IBKR and Quant Data, not Binance/Bybit crypto DOM. |
| 20 | 10 global public market feeds (Crypto, CN A-shares/futures, HK, KR, JP, IN, BR, Forex) | Configured IBKR, Quant Data, OpenBB, and Cboe/CFTC/FRED sources | Out of scope | Vertex requires governed, configured data sources rather than unconfigured third-party scrapers. |
| 21 | Exchange API live trading & Pine auto-trading (Binance, OKX, Bitget, Bybit, etc.) | Nautilus + Order Bridge with strict owner arming & no-shares-ever gates | Out of scope | Explicitly prohibited by task constraints (no order placement, arming, or risk changes). |
| 22 | Local loopback AI/Agent HTTP JSON API (`127.0.0.1:19836`) | Typed oRPC API + Agent API keys + `assistant-chart-tools.ts` (Quant assistant draws on charts) | Already in Vertex | Vertex already exposes typed, authenticated oRPC endpoints and `assistant-chart-tools.ts` for agent chart control. |
| 23 | Native Go/MyGo binary & Ed25519 delta updates | Vinext web app + Electron desktop shell (`apps/desktop`) | Out of scope | Different application runtime; Vertex web source is strict TypeScript. |
| 24 | Indicator style/visibility modal & compact legend truncation (v0.20.0) | `chart-legend-layout.ts` already implements responsive compact legend formatting and dynamic pane gaps | Already in Vertex | Existing legend layout prevents toolbar/legend collisions across widths. |

**Related Vertex UI Standards Gap (Slice 3)**: Auditing `/charts` against [`MASTER.md`](../../../design-system/darkfactory/MASTER.md) §3.5 found sub-44px controls in `chart-ui.ts` (`h-7` = 28px), `bar-replay.tsx` (`h-7` = 28px), `chart-workstation.tsx` (`h-7` field wrappers), `chart-toolbar.tsx` (`h-6` / `h-8` controls), and compact `TerminalSelect` triggers (`h-8` = 32px in `terminal-controls.tsx`). Slice 3 brings all `/charts` controls into compliance with the 44×44 px touch-target gate while keeping a compact visual layout.

## 3. Brainstorm & Alternatives Weighed

| Option | Approach | Pros | Cons | Decision |
| --- | --- | --- | --- | --- |
| A | Build a 41-layout multi-chart grid on `/charts` | Mirrors OpenBar's headline multi-chart feature | Multiplies IBKR serial bar pacing (4–8× latency), requires new layout persistence schema, crowds 375px mobile viewports | Deferred |
| B | Port OpenBar's public Yahoo/Binance/Eastmoney feeds into `packages/api` | Adds crypto/global tickers | Introduces unconfigured third-party scraping outside Vertex's US options mandate | Rejected |
| C | Ship only a Watchlist Technical Screener without touching `/charts` | Smaller diff | Leaves `/charts` missing measure ruler, LinReg R², undo/redo, lock, CSV export, Go to date, and leaves sub-44px chart controls non-compliant | Rejected |
| D | Three focused vertical slices: (1) Watchlist Technical Screener reusing `useWatchlistBars`, (2) Chart Workstation ergonomics & `LinReg 100 (2σ)` + `R²`, (3) `MASTER.md` §3.5 `44×44 px` target upgrade | Upgrades both `/watchlist` and `/charts`, adds no new database tables or API routes, adds no extra IBKR requests, achieves 100% unit coverage across all new modules | Modifies 14 existing files and adds 5 new source modules across `apps/web/src/features/charts/` and `apps/web/src/components/portal/` | **Selected** |

## 4. Technical Design

### 4.1 Vertical Slice 1: Watchlist Technical Screener (`Technicals` Tab on `/watchlist`)

Requirement classification: **Capability** (adds a new read-only technical screening tab to `/watchlist` using existing `useWatchlistBars` data; no new backend routes or schema changes).

1. **Extend `apps/web/src/components/portal/watchlist-analytics.ts`**:
   - Export `BarOhlcvLike = Readonly<{ t: number; o?: number | null; h?: number | null; l?: number | null; c: number; v?: number | null }>` (matching `MarketBar` in `packages/api/src/contracts/market-data.ts`).
   - Export `DailyBar = Readonly<{ day: number; open: number; high: number; low: number; close: number; volume: number | null }>`. Because `DailyBar` includes `{ day, close }`, it is a structural subtype of `DailyClose`.
   - Export `dailyBars(bars: readonly BarOhlcvLike[]): DailyBar[]`:
     - Drops entries where `!Number.isFinite(bar.t)` (`t` is epoch seconds) or `!(Number.isFinite(bar.c) && bar.c > 0)`.
     - Deduplicates by UTC day (`Math.floor(bar.t / 86_400)`), keeping the later entry for the same day and sorting oldest first.
     - Validates `open`, `high`, and `low` as positive finite numbers, falling back each invalid/missing value to `close`, then clamps `high = Math.max(high, open, close)` and `low = Math.min(low, open, close)`.
     - Sets `volume = typeof bar.v === "number" && Number.isFinite(bar.v) && bar.v >= 0 ? bar.v : null`.
   - Keep `dailyCloses` exported and unchanged.
2. **Extend `apps/web/src/components/portal/watchlist-bars.tsx`**:
   - Update the `"ready"` branch of `SymbolBarsState` to `{ type: "ready"; closes: readonly DailyClose[]; bars: readonly DailyBar[] }`.
   - Compute `const bars = dailyBars(data.bars)` once and assign `{ bars, closes: bars, type: "ready" }` (zero duplicate array allocation; `WatchlistRelationships` and `WatchlistExposure` continue reading `state.closes` untouched).
3. **Add `linearRegressionChannel` to `apps/web/src/features/charts/indicator-math.ts`**:
   - Reuse `rsi` from `@darkfactory/shared/indicators` (`packages/shared/src/indicators/trend.ts`) for Wilder RSI(14) rather than creating another copy in `indicator-math.ts`. Note that `trend.ts` returns `NaN` when both average gain and average loss are `0` (flat series); the caller maps finite values directly and maps flat zero-variance warmup-complete windows to `50`.
   - Export `LinearRegressionBands = Readonly<{ upper: Line; mid: Line; lower: Line; rSquared: Line }>` (where `Line = readonly (number | null)[]`).
   - Export `linearRegressionChannel(values: readonly number[], period: number, deviations: number): LinearRegressionBands`:
     - Input validation: require `Number.isSafeInteger(period) && period >= 2 && period <= MAX_INDICATOR_PERIOD` and `Number.isFinite(deviations) && deviations > 0` (throwing `RangeError` otherwise, matching `indicator-math.ts` conventions).
     - Warmup: indices `0..period - 2` emit `null` on all four lines; any window containing a non-finite close emits `null` on all four lines.
     - Formula: for each window of `period` closes (`x = 0..period - 1`, mean `xBar = (period - 1) / 2`), compute centered OLS sums `Sxx`, `Syy`, and `Sxy`, slope `b = Sxy / Sxx`, intercept `a = yBar - b * xBar`, endpoint fitted value `mid = a + b * (period - 1)`, residual sum of squares `SSE = sum((y[i] - (a + b * i)) ** 2)`, population standard deviation `sigma = Math.sqrt(SSE / period)`, `upper = mid + deviations * sigma`, `lower = mid - deviations * sigma`, and `rSquared = Syy === 0 ? 0 : Math.min(1, Math.max(0, (Sxy * Sxy) / (Sxx * Syy)))`.
4. **Create `apps/web/src/components/portal/watchlist-technicals-model.ts`** (pure, 100% coverage):
   - Exported types:
     - `TECHNICALS_FILTERS = ["all", "bullish", "bearish", "oversold", "overbought", "macd-cross"] as const`; `TechnicalsFilter`.
     - `EmaTrendState = "uptrend" | "downtrend" | "mixed" | "insufficient"`.
     - `MacdCrossState = "bullish" | "bearish" | "none" | "insufficient"`.
     - `TechnicalRegime = "strong-bullish" | "bullish" | "neutral" | "bearish" | "strong-bearish" | "insufficient"`.
     - `TechnicalRow`:

       ```ts
       export type TechnicalRow = Readonly<{
         symbol: string;
         barCount: number;
         close: number | null;
         changePct: number | null; // 1-day close-to-close percent (e.g., +2.35 for +2.35%), null if < 2 bars
         rsi14: number | null;
         rsiFlag: "oversold" | "overbought" | null;
         emaTrend: EmaTrendState;
         macdHistogram: number | null;
         macdCross: MacdCrossState;
         rvol20: number | null;
         rvolReason: string | null; // "No volume in bar feed" | "Need 21 bars with volume" | "Prior 20-day volume is zero" | null
         bollingerPctB: number | null;
         score: number | null; // integer -4..+4, null when fewer than 2 indicator votes exist
         regime: TechnicalRegime;
       }>;
       ```

   - `computeTechnicalRow(symbol: string, bars: readonly DailyBar[]): TechnicalRow`:
     - Reuses `rsi` from `@darkfactory/shared/indicators` and `ema`, `macd`, `bollinger` from `../../features/charts/indicator-math.ts`.
     - **1-day change**: `((last.close - prev.close) / prev.close) * 100` when `bars.length >= 2`, else `null`.
     - **Wilder RSI(14)**: requires `>= 15` bars (`rsi` output at last index; if `Number.isNaN` on a flat 15+ bar window, yields `50`). `rsiFlag` is `"oversold"` when `< 30`, `"overbought"` when `> 70`, else `null`.
     - **EMA 20/50 trend**: requires finite `ema20` and `ema50` (`>= 50` bars). `close > ema20 && ema20 > ema50` -> `"uptrend"`; `close < ema20 && ema20 < ema50` -> `"downtrend"`; else `"mixed"`.
     - **MACD(12, 26, 9) histogram and crossover**: takes the last 3 finite histogram values `[h0, h1, h2]` (or 2 `[h1, h2]`). Evaluates the most recent adjacent pair `(h1 -> h2)` first (`h1 <= 0 && h2 > 0` -> `"bullish"`, `h1 >= 0 && h2 < 0` -> `"bearish"`). If the latest pair did not cross and 3 finite values exist, evaluates `(h0 -> h1)`. Otherwise `"none"` (or `"insufficient"` when fewer than 2 finite histogram values exist).
     - **Contiguous RVOL(20)**: checks the latest bar (`bars.at(-1)`) and the immediately preceding 20 contiguous bars (`bars.slice(-21, -1)`). If `bars.length < 21`, returns `rvol20: null, rvolReason: "Need 21 bars with volume"`. If `latest.volume === null` or any of the 20 prior bars has `volume === null`, returns `rvol20: null, rvolReason: "No volume in bar feed"`. If the 20-day mean is `0`, returns `rvol20: null, rvolReason: "Prior 20-day volume is zero"`. Otherwise `latest.volume / mean20`.
     - **Bollinger(20, 2) %B**: `(close - lower) / (upper - lower)` when `upper > lower`; `null` otherwise.
     - **Symmetric Momentum Regime Score (`-4..+4`)**: 4 equal-weight indicator votes (explicitly documented as a trend/momentum regime score, not mean-reversion advice; RVOL and MACD cross are reported in their own columns without double-weighting MACD):
       - **RSI(14)**: `>= 55` -> `+1`, `<= 45` -> `-1`, `45 < rsi < 55` -> `0`.
       - **EMA 20/50 trend**: `"uptrend"` -> `+1`, `"downtrend"` -> `-1`, `"mixed"` -> `0`.
       - **MACD histogram**: `> 0` -> `+1`, `< 0` -> `-1`, `=== 0` -> `0`.
       - **Bollinger %B**: `>= 0.6` -> `+1`, `<= 0.4` -> `-1`, `0.4 < %B < 0.6` -> `0`.
     - Requires at least 2 available indicator votes; otherwise `score: null, regime: "insufficient"`.
     - Regime thresholds from `score`: `>= 3` -> `"strong-bullish"`, `1..2` -> `"bullish"`, `0` -> `"neutral"`, `-2..-1` -> `"bearish"`, `<= -3` -> `"strong-bearish"`.
   - `filterTechnicalRows(rows: readonly TechnicalRow[], filter: TechnicalsFilter): TechnicalRow[]`:
     - `"all"`: all rows.
     - `"bullish"`: `regime === "strong-bullish" || regime === "bullish"`.
     - `"bearish"`: `regime === "strong-bearish" || regime === "bearish"`.
     - `"oversold"`: `rsi14 !== null && rsi14 < 30`.
     - `"overbought"`: `rsi14 !== null && rsi14 > 70`.
     - `"macd-cross"`: `macdCross === "bullish" || macdCross === "bearish"`.
   - Regime-to-`StatusBadge` tone mapping (all 6 regimes mapped onto `@darkfactory/ui` `StatusBadge` tones):
     - `"strong-bullish"` -> `"success"` (`"Strong bullish"`)
     - `"bullish"` -> `"success"` (`"Bullish"`)
     - `"neutral"` -> `"neutral"` (`"Neutral"`)
     - `"bearish"` -> `"warning"` (`"Bearish"`)
     - `"strong-bearish"` -> `"destructive"` (`"Strong bearish"`)
     - `"insufficient"` -> `"info"` (`"Insufficient history"`)
5. **Create `apps/web/src/components/portal/watchlist-technicals.tsx`** (100% coverage):
   - Wired into `WatchlistWorkspace` (`apps/web/src/components/portal/watchlist-workspace.tsx`) as tab `"technicals"` (`"Technicals"`), immediately after `"overview"` in `WATCHLIST_VIEWS`. Activates `useWatchlistBars` when `operator && (view.opened.has("technicals") || view.opened.has("relationships") || view.opened.has("exposure"))`.
   - Receives `symbols: readonly string[]`, `totalSymbols: number`, and `bars: WatchlistBars` (matching `WatchlistRelationships`). Discloses the `WATCHLIST_ANALYSIS_SYMBOL_CAP` (`12`) limit when `totalSymbols > symbols.length`.
   - Gated by `operator` with `OperatorAccessRequired`.
   - Top strip: concise research-only notice (`"Daily technical scan (research context only — not trade advice or an order input)."`), `SegmentedPills` from `./portal-controls.tsx` (`min-h-11` targets) for filter pills (`All`, `Bullish`, `Bearish`, `RSI < 30`, `RSI > 70`, `MACD cross`), and `BarsStatusList` showing per-symbol loading/ready/retry state.
   - Symbols still `"loading"` or `"error"` appear in `BarsStatusList` and are omitted from the screener table until `"ready"` (matching `WatchlistRelationships`). When all symbols are loading or failed, the table area shows a definite status message (`"Waiting for daily bars to finish loading…"` or `"No symbol bars loaded. Retry failed symbols above."`).
   - Reuses `@darkfactory/ui/client/data-table` `DataTable` (which provides 44px sortable column headers, `aria-sort`, nulls-last sorting, and container-scoped `overflow-x-auto`) with initial sort by `score` descending (symbol tie-break).
   - Columns: Symbol (`<TickerLink>` + `"Chart"` link to `/charts?symbol=<SYMBOL>`), Close, 1D %, RSI 14 (with `"Oversold"` / `"Overbought"` cue or `"Need 15+ bars"`), EMA 20/50 (`"Uptrend"` / `"Downtrend"` / `"Mixed"` / `"Need 50+ bars"`), MACD Hist & Cross (`"Bullish cross"` / `"Bearish cross"` / `"None"` / `"Need 35+ bars"`), RVOL 20 (numeric or exact `rvolReason`), BB %B (`"Need 20+ bars"`), and Regime (`<StatusBadge>`).

### 4.2 Vertical Slice 2: Chart Workstation Ergonomics & Quantitative Tools (`/charts` & `/stock/[symbol]`)

Requirement classification: **Capability** (extends `apps/web/src/features/charts/` behind optional `CandleRenderer` methods; no API or database changes).

1. **Linear Regression Channel Study (`linreg`)**:
   - In `apps/web/src/features/charts/vertex-studies.ts`: add `"linreg"` to `VERTEX_STUDY_IDS` and `VERTEX_STUDIES` (`name: "VX_LINREG"`, `shortName: "LinReg"`, `label: "LinReg 100 (2σ)"`, `placement: "candle"`, `calcParams: [100, 2]`, figures: `upper` dashed, `mid` solid, `lower` dashed, styled via `lineStyles(palette)` using `palette.accent` with `dashedValue: [4, 4]` on outer bands and solid `size: 1.5` on `mid`).
   - `VX_LINREG` plots only `upper`, `mid`, and `lower` on the candle pane so `rSquared` (`0..1`) does not compress the price scale.
   - In `apps/web/src/features/charts/chart-indicators.ts`: add `vertexOption("linreg")` to `OVERLAY_OPTIONS`.
   - In `apps/web/src/features/charts/chart-workstation.tsx`: memoize `linearRegressionChannel(values.map(b => b.close), 100, 2).rSquared` strictly when `studies.extra?.includes("linreg")` is true. In the `Data window`, append a `LinReg R²` row indexed at the active bar `index` (hovered bar, or latest bar when not hovering), formatted to 3 decimals (e.g., `"0.842"`) or `"Need 100+ bars"` when `null`.
2. **Expanded Drawing Tools, Compact `Draw` Menu, Undo/Redo, and Lock Drawings**:
   - In `apps/web/src/features/charts/workstation.ts`:
     - Add to `DRAWING_TOOLS`:
       - `{ id: "ray", label: "Ray", steps: 2 }`
       - `{ id: "vertical", label: "Vertical line", steps: 1 }`
       - `{ id: "channel", label: "Parallel channel", steps: 3 }`
     - Update `describeDrawing(drawing, precision)`: when `drawing.tool === "vertical"`, format `point.timestamp` as `YYYY-MM-DD HH:MM UTC` instead of price.
     - Generalize `screenshotFileName(label, at)` to call a shared `chartFileName(label, at, ext: "png" | "csv")` helper and export `csvFileName(label, at)` + `formatCandlesCsv(candles: readonly DisplayCandle[]): string` (`timestamp_utc,open,high,low,close,volume` with `\n` line endings, ISO-8601 UTC timestamps, raw numeric OHLC values, empty cell when `volume === undefined`).
   - In `apps/web/src/features/charts/kline-adapter.ts`:
     - Extend `DRAWING_OVERLAYS` with `ray: "rayLine"`, `vertical: "verticalStraightLine"`, `channel: "parallelStraightLine"`.
     - Extend `CandleRenderer.setDrawings` in `apps/web/src/features/charts/types.ts` and `kline-adapter.ts` to `(drawings: readonly Drawing[], onChange: (drawing: Drawing) => void, options?: Readonly<{ locked?: boolean }>) => void`.
     - Store `locked: boolean` inside the adapter's `drawn` cache so `redrawAfter()` (on bar updates or replay steps) and invalid-drag rollback preserve `locked`.
     - Attach `onRightClick: () => true` to every drawing overlay so KLineCharts never silently deletes an overlay on right-click and desyncs React/`localStorage`.
     - Pass `lock: locked` to `chart.createOverlay(...)`, and when `locked` is true, omit/no-op `onPressedMoveEnd` so mouse-up on a locked drawing never fires `onChange` or pollutes Undo history.
   - Create `apps/web/src/features/charts/drawing-history.ts` (pure, 100% coverage):
     - `MAX_DRAWING_HISTORY = 50`.
     - `DrawingHistory = Readonly<{ past: readonly (readonly Drawing[])[]; present: readonly Drawing[]; future: readonly (readonly Drawing[])[] }>`.
     - `createDrawingHistory(initial)`, `pushDrawingHistory(history, next)` (skips push if `next` is structurally identical to `present`, caps `past` at 50, clears `future`), `undoDrawingHistory(history)`, `redoDrawingHistory(history)`, `resetDrawingHistory(initial)`.
   - In `apps/web/src/features/charts/chart-workstation.tsx`:
     - Collapse all 8 drawing tools into a single accessible `"Draw"` disclosure menu (following `IndicatorMenu` in `chart-toolbar.tsx`, with `aria-expanded`, `Escape`/click-outside close, and 44×44 px items) so the chart toolbar stays compact on desktop and 375 px mobile.
     - Reset `DrawingHistory` via `resetDrawingHistory(loaded)` whenever `symbol` (`key`) changes or an external Quant assistant `chart-bus` command (`drawings` / `clear_quant`) updates drawings.
     - Persist `present` to `localStorage` via `save(...)` on every drawing add, drag edit, remove, Undo, and Redo.
     - Add `drawingsLocked` state with toolbar `"Lock drawings"` toggle (`aria-pressed={drawingsLocked}`, Lucide `Lock` / `Unlock` icon). When locked, disable starting drawings, Undo, Redo, `Clear Quant's drawings`, and Object tree `Remove` buttons, show a `"Locked"` badge in the `Object tree`, and announce `"Drawings locked — unlock to add, drag, remove, undo, or redo drawings."`
     - Keyboard shortcuts (guarded by shared `isTypingTarget` extracted to `apps/web/src/lib/editable-target.ts` and reused by `command-palette.tsx`, `chart-workstation.tsx`, and `bar-replay.tsx`):
       - `Ctrl/Cmd+Z` (without Shift) -> Undo when unlocked and `past.length > 0`.
       - `Ctrl/Cmd+Shift+Z` (case-insensitive `key.toLowerCase() === "z"`) or `Ctrl+Y` -> Redo when unlocked and `future.length > 0`.
3. **Transient Measure Ruler (`apps/web/src/features/charts/measure-ruler.ts`, pure, 100% coverage)**:
   - Export `MeasureSummary = Readonly<{ startTimestamp: number; endTimestamp: number; startPrice: number; endPrice: number; priceDelta: number; percentChange: number | null; barCount: number; durationLabel: string; cumulativeVolume: number | null }>`.
   - Export `formatDurationMs(ms: number): string` (definite readable spans: `"0m"`, `"45m"`, `"3h 15m"`, `"14d"`, `"62d"`).
   - Export `computeMeasurement(candles: readonly DisplayCandle[], start: DrawingPoint, end: DrawingPoint): MeasureSummary | null`:
     - Returns `null` when `candles.length === 0` or either point has non-finite values.
     - Preserves directional `priceDelta = end.value - start.value` and `percentChange = start.value > 0 ? (priceDelta / start.value) * 100 : null`.
     - Orders endpoints chronologically (`t0 = Math.min(start.timestamp, end.timestamp)`, `t1 = Math.max(start.timestamp, end.timestamp)`), finds inclusive candle indices within `[t0, t1]` (`barCount` = number of loaded candles in `[t0, t1]`, `0` if both endpoints fall outside loaded bars), computes `durationLabel = formatDurationMs(t1 - t0)`, and sums `volume` across all candles in the inclusive span (returns `cumulativeVolume: null` if `barCount === 0` or any candle in the span lacks volume, following `volume.ts`'s missing-volume rule).
   - In `apps/web/src/features/charts/types.ts` and `kline-adapter.ts`:
     - Export `MEASURE_GROUP_ID = "vx_measure"`.
     - Add optional `startMeasure?: (onComplete: (start: DrawingPoint, end: DrawingPoint) => void) => void` and `clearMeasure?: () => void` to `CandleRenderer`.
     - `startMeasure` removes any prior `MEASURE_GROUP_ID` overlay and creates one KLineCharts `"segment"` overlay in `MEASURE_GROUP_ID` with `onRightClick: () => true`, resolving missing timestamps via `timestampAtIndex` on `onDrawEnd` and `onPressedMoveEnd` so dragging either handle updates the readout live.
   - State machine in `ChartWorkstation`:
     - Clicking `"Measure"` toggles measuring on (cancels any active drawing tool); clicking `"Measure"` again or pressing `Escape` cancels and calls `clearMeasure()`.
     - Starting any drawing tool or switching `symbol`/`chartType`/candle length clears the active measurement.
     - Reserves a constant-height status and measurement slot (`min-h-11`) above `<CandleCanvas>` so toggling measurements causes zero vertical layout shift (`MASTER.md` §3.6 rule 8). Displays Price Δ, % Change, Bars, Duration, and Cumulative Volume (or `"No volume in selected bars"` when `null`), plus a `"Clear measure"` button.
4. **One-Click OHLCV CSV Export**:
   - Extract shared `downloadCsv({ csv, filename }, target?)` into `apps/web/src/lib/download-csv.ts` (reused by both `agent-model-runs-client.ts` and `chart-workstation.tsx`), deferring `URL.revokeObjectURL` by `1000 ms` so Safari/Firefox complete the download safely, and returning `{ saved: true }` or `{ saved: false; message: string }` if Blob URL creation fails (`"CSV export failed: this browser blocked Blob download."`).
   - `"Export CSV"` button in `ChartWorkstation` exports raw loaded/replayed `candles` (never Heikin Ashi synthetic OHLC values), disables when `candles.length === 0`, and announces `"Exported N bars as CSV."` or the definite failure message via `aria-live="polite"`.
5. **Go to Date (`Alt+G`) & Jump to Latest (`apps/web/src/features/charts/chart-navigation.ts`, pure, 100% coverage)**:
   - Export `DateJumpResult`:
     - `{ ok: true; timestamp: number; match: "exact" | "nearest"; matchedDate: string; message: string }`
     - `{ ok: false; reason: "invalid-date" | "empty-candles" | "before-range" | "after-range"; message: string }`
   - Export `findBarForDate(candles: readonly DisplayCandle[], isoDate: string): DateJumpResult`:
     - Validates strict `YYYY-MM-DD` calendar date (rejects `"2026-02-30"`).
     - Compares dates by UTC calendar day (`new Date(bar.timestamp).toISOString().slice(0, 10)`) so bars timestamped after `00:00Z` on the first loaded day are never rejected as `"before-range"`.
     - On an exact UTC-day match, selects the **first** bar of that UTC day (for intraday charts, jumps to the session start of that date).
     - When the date falls inside `[firstDay, lastDay]` on a non-trading weekend/holiday, selects the nearest loaded bar by calendar-day distance (earlier trading day wins exact ties) and explains `"YYYY-MM-DD is a non-trading day — jumped to nearest bar YYYY-MM-DD."`
   - In `types.ts` and `kline-adapter.ts`: add optional `scrollToTimestamp?: (timestamp: number) => void` (calling `chart.scrollToTimestamp(timestamp, 0)` with `animationDuration = 0` for `prefers-reduced-motion`, guarded by `if (disposed) return`) and `scrollToLatest?: () => void` (calling `chart.scrollToRealTime(0)`, guarded by `if (disposed) return`).
   - In `ChartWorkstation`: `"Go to date"` toolbar button (`Alt+G` matched via `event.code === "KeyG"` so macOS `Option+G` works) opens an inline accessible date-jump form (`<input type="date">` with `min-h-11`, `"Jump"`, `"Close"` restoring focus to `"Go to date"` on close/`Escape`), plus a `"Latest"` toolbar button calling `renderer.scrollToLatest?.()`.
6. **Bar Replay Keyboard Stepping (`apps/web/src/features/charts/bar-replay.tsx`)**:
   - When `state.active` is true, register a `keydown` listener guarded by `isTypingTarget(event.target)` and `!event.ctrlKey && !event.metaKey && !event.altKey`:
     - `[` -> `dispatch({ by: -1, type: "step" })` (when `state.index > 0`; pauses active playback if playing).
     - `]` -> `dispatch({ by: 1, type: "step" })` (when `state.index < state.total - 1`; pauses active playback if playing).
   - Uses `[` / `]` instead of `Shift+Arrow` so KLineCharts 9.8.12's documented `Shift+ArrowLeft` / `Shift+ArrowRight` horizontal canvas scroll (`kline-adapter.ts`) never collides. Displays concise hint `"[ / ] to step"` inside the active replay bar.

### 4.3 Vertical Slice 3: Visual Interface Standards Upgrade (`MASTER.md` §3.5)

Requirement classification: **Convention** (enforces [`design-system/darkfactory/MASTER.md`](../../../design-system/darkfactory/MASTER.md) §3.5 and [`.impeccable.md`](../../../.impeccable.md) across `/charts`).

1. **`apps/web/src/features/charts/chart-ui.ts`**:
   - Adopt `MASTER.md` §3.5's exact transparent `44×44 px` box (`min-h-11 min-w-11 -my-1.5`) + compact inner chrome (`h-7` / `h-8`, `bg-card`, `border-border`, `text-foreground`, `motion-safe:group-active/button:scale-(--press-scale)`, zero hover translation/scale) via a lightweight `ChartButton` component alongside `CHART_BUTTON` (`min-h-11 min-w-11`) and `CHART_FIELD` (`min-h-11`, matching `MASTER.md` §3.5: inputs are visibly 44px tall).
   - Replace `bg-surface` with `bg-card` on all new/updated controls (`MASTER.md` §3.2).
2. **`apps/web/src/features/charts/chart-workstation.tsx`, `bar-replay.tsx`, `chart-toolbar.tsx`, and `apps/web/src/components/portal/terminal-controls.tsx`**:
   - Remove fixed `h-7` wrappers around `TerminalSelect` and `CHART_FIELD` in `chart-workstation.tsx` so `min-h-11` fields never overflow.
   - Update `bar-replay.tsx` buttons to use `ChartButton` (`44×44 px` hit box, compact chrome) and range slider to `min-h-11`.
   - Update `chart-toolbar.tsx` interval buttons, orderflow profile chips, and indicator menu rows to meet the `44×44 px` outer hit-box rule using transparent `min-h-11 min-w-11` outer boxes with compact inner chrome (so visual height stays tight while computed hit-target boxes pass `>= 44×44 px`).
   - Update `TerminalSelect` compact trigger and listbox option rows (`terminal-controls.tsx`) to use `min-h-11` hit targets (with transparent outer wrapper or `min-h-11` button) so `/charts` passes the `44×44 px` gate end to end.

## 5. Failure Modes & Mitigations

| Failure Mode | System Behavior | Mitigation / Recovery |
| --- | --- | --- |
| Watchlist symbol has `< 50` daily bars or missing volume | Indicators lacking warmup or volume return `null` instead of fabricated numbers | Cell renders per-indicator copy (`"Need 15+ bars"` for RSI, `"Need 50+ bars"` for EMA 20/50, `"Need 21 bars with volume"` / `"No volume in bar feed"` for RVOL). Composite regime scores remaining indicators when at least 2 exist; otherwise renders `"Insufficient history"`. |
| Watchlist IBKR bar fetch fails for one ticker | Other tickers continue loading sequentially | `BarsStatusList` displays the exact error code and a `44×44 px` per-symbol `Retry` button; symbol enters the table once `"ready"`. |
| User enters invalid or out-of-range date in `Go to date` | Chart does not jump to an arbitrary bar | `findBarForDate` returns a definite reason (`"Date precedes loaded range (earliest bar YYYY-MM-DD)"`) announced via `aria-live="polite"`. |
| Empty candle list or `URL.createObjectURL` failure on CSV export | No empty or corrupted file is written | `"Export CSV"` disables when `candles.length === 0`; `saveCsvFile` wraps `URL.createObjectURL` in `try/catch` and surfaces `"CSV export failed: this browser blocked Blob download."` via `aria-live="polite"`. |
| Measure ruler placed on bars with missing volume or past last bar | Cumulative volume must never coerce missing volume to `0` | `computeMeasurement` returns `cumulativeVolume: null`; UI renders `"No volume in selected bars"`. |
| Locked drawings dragged, right-clicked, or edited during live bar updates | KLineCharts `lock: true` alone does not stop right-click delete or `onPressedMoveEnd`, and `redrawAfter` drops `lock` unless cached | Adapter stores `locked` in `drawn`, attaches `onRightClick: () => true`, no-ops `onPressedMoveEnd` when locked, and disables add/remove/undo/redo/clear-quant in UI with definite status `"Drawings locked — unlock to add, drag, remove, undo, or redo drawings."` |
| Keyboard shortcuts (`Ctrl/Cmd+Z`, `Alt+G`, `[` / `]`) pressed inside an input | Must not hijack form editing | Shared `isTypingTarget(event.target)` exits immediately on `INPUT`, `TEXTAREA`, `SELECT`, or `contentEditable`. |
| Legacy persisted drawings in `localStorage` | Must remain compatible | Existing 5 tool IDs are unchanged; `ray`, `vertical`, and `channel` are additive in `DRAWING_TOOLS` and `validDrawing`. |

## 6. Verification & Acceptance Plan

1. **Unit & component tests (TDD; 100% coverage on all new files and all modified non-baseline files; `kline-adapter.ts` baseline preserved)**:
   - `apps/web/src/features/charts/indicator-math.test.ts`: `linearRegressionChannel` (perfect linear trend `R² = 1.0`, flat line `R² = 0`, noisy series `0 < R² < 1`, `±2σ` symmetry, non-finite close handling, invalid period/deviations).
   - `apps/web/src/features/charts/drawing-history.test.ts`: push, duplicate-snapshot no-op, undo, redo, branch truncation, 50-entry cap, reset, boundary no-ops.
   - `apps/web/src/features/charts/measure-ruler.test.ts`: forward/backward drag ordering, positive/negative delta, zero start price guard, out-of-range bars, cumulative volume full vs missing, duration formatting.
   - `apps/web/src/features/charts/chart-navigation.test.ts`: exact UTC-day match, intraday first-bar selection, weekend nearest-bar snap with earlier-day tie-break, invalid date (Feb 30), before-range, after-range, empty candles.
   - `apps/web/src/features/charts/workstation.test.ts`: `ray`/`vertical`/`channel` tools, UTC timestamp description for `vertical` lines, `formatCandlesCsv`, `csvFileName` / `chartFileName`.
   - `apps/web/src/lib/download-csv.test.ts` & `apps/web/src/lib/editable-target.test.ts`: Blob download, deferred revoke, failure path, editable target detection.
   - `apps/web/src/features/charts/vertex-studies.test.ts` & `chart-indicators.test.ts`: updated for `linreg` (17 studies, 100+ bar fixture for `linreg` output).
   - `apps/web/src/features/charts/kline-adapter.test.ts`: `ray`/`vertical`/`channel` overlays, `locked` preserved across `redrawAfter()` and invalid-drag rollback, `onRightClick` suppression, `onPressedMoveEnd` suppressed when locked, `startMeasure`/`clearMeasure` lifecycle, `scrollToTimestamp`/`scrollToLatest` with `animationDuration = 0` and `disposed` guards.
   - `apps/web/src/features/charts/chart-workstation.test.tsx`: `Draw` menu, Undo/Redo buttons + keyboard shortcuts, `localStorage` persistence on undo/redo, symbol-change & Quant-bus history reset, Lock drawings toggle, Measure ruler + `Escape`, Export CSV (success + failure), `Go to date` (`Alt+G` via `KeyG`) + `Latest`, `LinReg R²` in `Data window` at hovered bar and warmup.
   - `apps/web/src/features/charts/bar-replay.test.tsx` (new file): `[` / `]` keyboard stepping, playback pause on step, editable-target guard, `44×44 px` target attributes.
   - `apps/web/src/components/portal/watchlist-analytics.test.ts` & `watchlist-bars.test.tsx`: `dailyBars` OHLC clamping, `v: number | null` handling, same-day overwrite, `bars` populated on `"ready"`.
   - `apps/web/src/components/portal/watchlist-technicals-model.test.ts`, `watchlist-technicals.test.tsx`, & `watchlist-workspace.test.tsx`: shared `rsi` + `ema`/`macd`/`bollinger` calculations, contiguous RVOL(20) reasons, symmetric `-4..+4` score & `StatusBadge` mapping, filter pills, `DataTable` sorting, 12-symbol cap disclosure, operator gate, loading/error/empty states, shared `useWatchlistBars` reuse.
2. **Repository lifecycle gates**:
   - `bun run test:json-data`
   - `bun run verify:prepush`
   - Targeted Vitest coverage run confirming 100% on every new and modified non-baseline file and no regression in `scripts/ci/coverage-baseline.json`.
3. **Headless browser & responsive verification**:
   - Headless browser checks in dark and light themes at 375, 768, 1024, and 1440 px confirming `>= 44×44 px` bounding boxes on `/charts` and `/watchlist` interactive controls, zero page-level horizontal overflow, zero console/runtime errors, and definite state rendering.

## 7. EGM Goldfish Review Resolution Log

Consolidated review executed across 6 fresh-context Goldfish personas (`egm-zoom-out`, `egm-design`, `egm-implementation-readiness`, `egm-codebase-details`, `egm-comprehension`, `egm-style`). Resolution gate: **Auto accept** (standing rule).

- **PROPOSE FIX (applied — 24 consolidated items)**:
  - Reused `@darkfactory/shared/indicators` `rsi`, `@darkfactory/ui/client/data-table` `DataTable`, `@darkfactory/ui` box+chrome `44×44 px` pattern, shared `downloadCsv`, shared `chartFileName`, and shared `isTypingTarget`.
  - Fixed `BarOhlcvLike` to accept `v?: number | null` and eliminated duplicate `closes`/`bars` allocation in `SymbolBarsState`.
  - Resolved KLineCharts 9.8.12 `lock: true` traps (`drawn.locked` cache, `onRightClick: () => true`, no-op `onPressedMoveEnd` when locked) and Measure ruler full state machine.
  - Rebound Bar Replay shortcuts from colliding `Shift+Arrow` to `[` / `]` and matched `Alt+G` via `event.code === "KeyG"` with `animationDuration = 0`.
  - Replaced draft inline prose with deterministic `-4..+4` symmetric momentum scoring, contiguous 20-day RVOL rules, UTC-day `findBarForDate` semantics, centered OLS `rSquared`, and per-indicator warmup strings.
  - Collapsed 8 drawing tools into a single `Draw` disclosure menu, audited all sub-44px `/charts` controls (`chart-toolbar.tsx`, `terminal-controls.tsx`, `chart-workstation.tsx`, `bar-replay.tsx`), removed `bg-surface`, standardized sentence case and closed 5-value inventory labels, added glossary, and listed all required existing-test updates.
- **CONTEST (recorded — 3 items from `egm-zoom-out` #6)**:
  - Retained `drawing-history.ts` Undo/Redo (bounded 35-line pure stack with full symbol-switch, `localStorage`, and Quant-bus reset semantics specified; core OpenBar drawing ergonomics).
  - Retained `LinReg R²` readout in `Data window` (memoized strictly when `linreg` is active, indexed at hovered bar; delivers OpenBar's R² readout without distorting price axis).
  - Retained single cohesive PR across Slices 1–3 (bounded client-only scope with zero DB/API migrations, fulfilling the owner's single request end to end).
- **ESCALATE (0 owner-gate items remaining)**: Toolbar crowding and the 12-symbol cap (`egm-zoom-out` #8) were resolved cleanly using existing Vertex patterns (`Draw` disclosure menu matching `IndicatorMenu`, and inheriting `WATCHLIST_ANALYSIS_SYMBOL_CAP = 12` with cap disclosure matching `WatchlistRelationships`).
