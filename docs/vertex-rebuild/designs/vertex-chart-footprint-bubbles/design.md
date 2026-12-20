# Volume Footprint Profiles & Orderflow Volume Bubbles on Vertex Research Charts

![Before vs After: Vertex Research /charts with Volume Footprint + Session Profile and Bookmap-style Volume Bubbles (MOCK)](./before-after-mock.svg)

![Data Flow: IBKR bars and optional IBKR signed ticks into KLineCharts overlays](./data-flow.svg)

- **Card:** `vertex-chart-footprint-bubbles`
- **Status:** Reviewed & Resolved (`goldfish_review_report.md` — all `PROPOSE FIX` auto-accepted, 0 open, 0 escalations)
- **Owner request:** 2026-12-19, owner Discord message (private)
- **Requirement class:** Capability (`apps/web`). Research-only; no order, arming, risk, live trading unit, database migration, or oRPC contract changes.

---

## 1. Goal & Non-Goals

### Goal

Add two toggleable, composable orderflow visualizations directly onto the Vertex Research KLineCharts price charts (`/charts` and `/stock/[symbol]`):

1. **Volume Footprint & Right-Side Session Volume Profile (`vxFootprint`):**
   - Bid (sell) × ask (buy) volume per price level drawn directly inside each bar, with adaptive 3-tier LOD tuned to KLineCharts 9.8.12's `1..50 px` `barSpace.bar` ceiling:
     - `barSpace.bar >= 34 px`: compact numeric `sell×buy` cells inside each bar (transparent text background, compact `K`/`M` suffixes), colored net-delta heat cells (capped fill alpha `<= 0.24` so `--vx-viz-ink` maintains WCAG AA 4.5:1 contrast), per-bar POC gold border, buy/sell diagonal imbalance border accents, and per-bar `Δ` delta footer.
     - `12 px <= barSpace.bar < 34 px`: split horizontal bid (left, bear) / ask (right, bull) mini-bars per level + POC tick + imbalance markers.
     - `barSpace.bar < 12 px`: subtle delta-shaded POC spine & heat strip per bar.
   - Entering `Footprint` mode calls `chart.setBarSpace(Math.max(chart.getBarSpace(), 48))` (storing prior `barSpace` and restoring it on exit) so numeric `sell×buy` footprint bars are immediately readable on click.
   - Per-bar POC (using `pointOfControl` from `apps/web/src/features/order-flow/footprint.ts`), per-bar delta, and diagonal imbalances (`IMBALANCE_RATIO = 3` single-level diagonal ratio + ≥3-level stacks via `findStacks` from `@darkfactory/api`). **Diagonal imbalances are computed strictly on tick-signed bars** (never on OHLCV-estimated bars, where uniform close-position splits would create false imbalances).
   - Right-side session Volume Profile anchored along the right edge of the candle pane with 70% Value Area (`VAH` / `VAL`) and `POC` guide lines, computed as the exact sum of bar-level volumes. Coordinates with `syncOffsetRight()` in `kline-adapter.ts` so the right gutter never collides with live candles, `vxExpectedMoveCone`, or `vxGammaLevels`, and suppresses duplicate full-width POC/VAH/VAL lines when left-side `orderflowProfiles.volumeProfile` is already enabled (shrinking to `<= 44 px` or hiding on narrow viewports `< 420 px` when left VP is active).
   - Honest source badge on the chart and in Data Window: `"Tick-signed"` (all bars aligned to ticks), `"Tick + OHLCV est."` (partial tick coverage), or `"OHLCV est."` (bar-estimated fallback).
2. **Orderflow Volume Bubbles (`vxVolumeBubbles` — Bookmap-style green/red circles):**
   - Area-proportional translucent green (`palette.rising`), red (`palette.falling`), and neutral (`palette.grid`) circles drawn via native KLineCharts `type: "circle"` figures, sorted largest-first so smaller bubbles draw on top and stay visible inside large clusters.
   - Radius formula: `minR + (maxR - minR) * Math.sqrt(Math.min(1, vol / p95))` with desktop `minR = 5, maxR = 26` and compact (`< 420 px`) `minR = 3, maxR = 16` (`p95 <= 0` guarded). Median reference (`referenceVolume`) and `p95Volume` are computed per source (`ticks` vs `ohlcv`) over all non-zero raw bubbles **before** threshold/side filtering so tick-level price clusters are never crushed to `0.0×` on mixed daily charts and filter toggles never shift multiples or radii. Capped at `<= 4096` bubbles.
   - Configurable controls in a compact `VolumeBubblesBar` (shown when enabled): minimum-size threshold (`All`, `≥ 1.5×`, `≥ 2×`, `≥ 3×` median), opacity (`35%`, `55%`, `75%`, `90%`), side filter (`All`, `Buy`, `Sell`), source badge + count, and optional on-demand `Load IBKR ticks` button on `/charts` (hidden on `CASH`, `/stock/[symbol]`, and during bar replay). Persisted per ticker in `localStorage` under `vx.chart.volume-bubbles.v1:<SYMBOL>` (default `enabled: false`, `minMultiple: 1.5`, `opacity: 0.65`, `side: "all"`).
   - Interactive floating hover tooltip (`VolumeBubbleTooltip`, `pointer-events-none`, mounted in a `relative` wrapper outside `CandleCanvas`'s `overflow-hidden` div and clamped to bounds) driven by candle-pane-gated pixel-space hit-testing (`Math.hypot(cx - x, cy - y) <= Math.max(r, 8)`, smallest radius wins), cleared on `onPointerLeave` and series changes. Shows side (`▲ Buy` / `▼ Sell` / `● Balanced`), price, total volume, buy/sell/unsigned breakdown, net delta, size multiple, UTC timestamp, and honest source badge (`Tick-signed` or `OHLCV est.`).
   - Full keyboard/screen-reader parity in the accessible **Data Window** (active/hovered bubble details and active/hovered footprint bar details).
3. **Clean Mode & Overlay Toggling:**
   - `CHART_TYPES` includes `"footprint"`. One `Footprint` toggle button next to `Chart type` in `ChartWorkstation` switches into `"footprint"` and restores the prior non-footprint `ChartType` when toggled off.
   - One independent `Volume bubbles` toggle button (`aria-pressed`, `CHART_BUTTON` 44×44 px target) allows combining `Candles`, `Footprint`, `Candles + Volume bubbles`, and `Footprint + Volume bubbles`, alongside existing `VP / Delta / TPO`, `Gamma levels`, and `Expected move`.
   - Zero duplicate IBKR requests: `ChartsWorkspace` owns one shared `OrderFlowGateway` via a new `useChartTicks` hook, resets tick state + bumps generation on instrument change (`symbol|secType|exchange|currency|contractMonth`) or `CASH`, shares loaded ticks bidirectionally with `OrderFlowPanel`, and suppresses live ticks during bar replay (`replay.active === true`).

### Non-Goals

- No new database tables, migrations, or oRPC endpoints (reuses `marketData.bars` and `marketData.ticks`).
- No `flow.tradeBubbles` / `CME tape` wiring in this PR (`flow.tradeBubbles` remains on `/flow`).
- No order execution, paper/live trade routing, arming, or risk changes (strictly read-only; no shares ever).
- No JEV usage on Vertex pages; no fake/mocked data in production.

---

## 2. Verified Reuse & KLineCharts 9.8.12 Contracts

| Existing Module / API | Verified Contract & Reuse |
| --- | --- |
| `apps/web/src/features/charts/kline-adapter.ts` | Registers `vxOrderflowProfiles`, `vxGammaLevels`, `vxExpectedMoveCone`. KLineCharts 9.8.12 `OverlayView._drawOverlay` skips `createPointFigures` when `points.length === 0`, so `vxFootprint` and `vxVolumeBubbles` attach **one anchor point** (`[{ dataIndex: previous.length - 1, value: last.close }]`, `lock: true`, `totalStep: 2`, `needDefault*Figure: false`) and project visible bars via `xAxis.convertToPixel(dataIndex)` and `yAxis.convertToPixel(price)` after null-checking `xAxis`/`yAxis` and viewport culling via `xAxis.convertFromPixel(0)..convertFromPixel(bounding.width)`. Explicit `zLevel`: `vxFootprint` (`-2`) < `vxVolumeBubbles` (`-1`) < default drawings (`0`). |
| `klinecharts@9.8.12` crosshair & pixel conversion | `ActionType.OnCrosshairChange` fires on all panes; `onCrosshairDetail` gates on `crosshair?.paneId === "candle_pane"` (emitting `null` on sub-panes), uses `chart.convertFromPixel([{ x, y }], { paneId: "candle_pane" })` (guarded by `typeof chart.convertFromPixel === "function"`), and returns an unsubscribe cleanup. `chart.convertToPixel` projects bubble `(dataIndex, price)` to pixel `(cx, cy)` for zoom-invariant hit-testing. |
| `setChartType("footprint")` backdrop | KLineCharts `CandleType` has no hidden mode: `"footprint"` selects `Ohlc` with muted `withAlpha(palette.rising/falling, 0.25)` bar colors and `setBarSpace(Math.max(getBarSpace(), 48))`; leaving `"footprint"` restores full `palette` bar colors and prior `barSpace`. |
| `apps/web/src/features/order-flow/price-grid.ts` & `footprint.ts` | Reuse `deriveTickSize`, `autoPriceStep`, `groupPrice`, `levelCount`, `roundPrice`, `pointOfControl`. |
| `packages/api` (`@darkfactory/api`) | Reuse `signTrades`, `findStacks`, `IMBALANCE_RATIO` (`3`), `SignedTrade`, `MarketTicksOutput`. |
| `apps/web/src/features/charts/` helpers | Reuse `withAlpha`, `barSpacing`, `OverlayBounding`, `OverlayCoordinate` (`expected-move-overlay.ts`); `chartFontFamily`, `isCompactPlotWidth`, `legendClearancePx` (`chart-legend-layout.ts`); `formatBigNumber` (`chart-indicators.ts`); `CHART_BUTTON` (`chart-ui.ts`); `volumeCoverage`, `VOLUME_NOTES` (`volume.ts`). |
| `apps/web/src/components/portal/terminal-controls.tsx` | Use `TerminalSelect` and `CHART_BUTTON` (never raw `<select>`) for all 44×44 px controls. |

---

## 3. Exact Math & Data Invariants

1. **Raw OHLCV input:** `computeChartFootprint` and `computeVolumeBubbles` ALWAYS consume raw `candles` (never Heikin Ashi-transformed `values`) so levels, deltas, and bubble prices anchor to real traded prices.
2. **Tick-to-bar alignment:** `SignedTrade.t` (epoch seconds) converts to `tickMs = trade.t * 1000` and aligns to bar `i` ONLY when `candles[i].timestamp <= tickMs && tickMs < Math.min(candles[i].timestamp + barSeconds * 1000, candles[i + 1]?.timestamp ?? Infinity)`. When `barSeconds` is omitted (e.g., `/stock/[symbol]`), derive `Math.max(1, Math.round(barSpacing(timestamps) / 1000))`.
3. **No intra-bar blending:** Each bar with `>= 1` aligned tick is `"ticks"`; every other bar with `volume > 0` is `"ohlcv"`. Overall model source is `"ticks"` (all non-empty bars are ticks), `"mixed"` (some ticks + some OHLCV), or `"ohlcv"` (no aligned ticks).
4. **Price step:** Compute one chart-wide `priceStep` from the median positive bar range (targeting ~6–8 levels per typical bar, snapped via `autoPriceStep` / `tickSize` / `10^-pricePrecision`, hard-capped at `<= 24` levels/bar and `<= 96` session profile bins; flat `span === 0` fallback `Math.max(minLow * 0.001, 0.01)`). Each level stores lower-edge `price = groupPrice(p, priceStep)` and renders from `yAxis.convertToPixel(price + priceStep)` to `yAxis.convertToPixel(price)`.
5. **OHLCV conservation & `unsigned` handling:**
   - Standard OHLCV `buyRatio = high > low ? clamp01((close - low) / (high - low)) : (close >= open ? 1 : 0)`.
   - Uniformly split `bar.volume` across touched levels `[groupPrice(low, step) .. groupPrice(high, step)]`; keep unrounded floats in the model so `sum(level.buy + level.sell + level.unsigned) === bar.volume` (±`1e-9`) and `bar.delta === bar.buyVolume - bar.sellVolume`.
   - Preserve `SignedTrade.side === "unknown"` in `unsigned: number` so `buy + sell + unsigned === volume` with zero misattribution.
6. **Diagonal imbalances (tick-signed bars only):** Check adjacent step indices (`stepIndex` vs `stepIndex - 1`): buy imbalance if `buy >= Math.max(lowerSell, 1) * IMBALANCE_RATIO` and `buy > 0`; sell imbalance if `sell >= Math.max(upperBuy, 1) * IMBALANCE_RATIO` and `sell > 0`; additionally mark ≥3-level stacked runs via `findStacks(stepLevels)`. Never compute imbalances on OHLCV-estimated bars.
7. **Volume Bubbles clustering & anchor:**
   - For tick-signed bars: aggregate ticks by `(barIndex, groupPrice(trade.price, priceStep))` into price-anchored bubbles (`price = volumeWeightedAvgPrice`, exact `buyVolume`, `sellVolume`, `unsignedVolume`, `delta`).
   - For OHLCV bars: emit one bubble per `volume > 0` bar anchored at `price = (bar.high + bar.low + bar.close) / 3`, `buyVolume = volume * buyRatio`, `sellVolume = volume * (1 - buyRatio)`, `unsignedVolume = 0`, `delta = buyVolume - sellVolume`.
   - `side`: `delta > 0 ? "buy" : delta < 0 ? "sell" : "neutral"`. Side filters `"buy"` / `"sell"` match strictly `"buy"` / `"sell"` (excluding `"neutral"`).

---

## 4. File Plan & Coverage Strategy

### New Files (100% lines / branches / functions / statements)

1. `apps/web/src/features/charts/footprint-overlay.ts` + `footprint-overlay.test.ts`
2. `apps/web/src/features/charts/volume-bubbles-overlay.ts` + `volume-bubbles-overlay.test.ts`
3. `apps/web/src/features/charts/use-volume-bubbles.ts` + `use-volume-bubbles.test.tsx`
4. `apps/web/src/features/charts/volume-bubbles-bar.tsx` + `volume-bubbles-bar.test.tsx`
5. `apps/web/src/features/charts/use-chart-ticks.ts` + `use-chart-ticks.test.tsx` (lifted shared IBKR tick state + gateway ownership + instrument-key reset + error handling, keeping `charts-workspace.tsx` clean and above baseline)

### Modified Files & Test Infrastructure

1. `apps/web/src/features/charts/workstation.ts` + `workstation.test.ts` (100% gate)
2. `apps/web/src/features/charts/types.ts`
3. `apps/web/src/features/charts/kline-adapter.ts` + `kline-adapter.test.ts` (baseline `100%` functions, `98.31%` lines, `97.26%` branches — extend `studyChart()` with `convertFromPixel`, `convertToPixel`, `setBarSpace`, `getBarSpace`, `unsubscribeAction`, and test every new wrapper/guard)
4. `apps/web/src/features/charts/chart-workstation.tsx` + `chart-workstation.test.tsx` (100% gate — extend `fakeRenderer()` with `setFootprint`, `setVolumeBubbles`, `onCrosshairDetail`, `projectPoint` and cover all new UI branches)
5. `apps/web/src/features/charts/market-chart.tsx` (pass through optional props cleanly respecting `exactOptionalPropertyTypes`)
6. `apps/web/src/components/portal/order-flow-panel.tsx` + `order-flow-panel.test.tsx` (100% gate — accept optional `initialTicks` / `onTicksLoaded` to share tick data bidirectionally with `ChartsWorkspace`)
7. `apps/web/src/components/portal/charts-workspace.tsx` + `charts-workspace.test.tsx` (wire `useChartTicks`, pass `signedTrades`, `barSeconds`, `tickSize`, `onLoadTicks`, `ticksLoading`, `ticksError` to `MarketBarsChart`, suppressed during `replay.active` and `CASH`)

---

## 5. Acceptance Check

1. `/charts` and `/stock/[symbol]` provide a working **Volume Footprint + Right-Side Session Volume Profile** mode directly on the KLineCharts canvas (bid/ask volume per level, delta, POC, diagonal imbalance highlights on tick-signed bars, right-side session VAH/VAL/POC).
2. `/charts` and `/stock/[symbol]` provide a working **Orderflow Volume Bubbles** overlay (Bookmap-style area-proportional green/red circles) with minimum-size threshold, opacity, side filter, pixel-space hover tooltip (price, volume, buy/sell, delta, timestamp, source), and Data Window keyboard parity.
3. Clean toggle between Candles (and existing types), Footprint, and Volume Bubbles (including combined Footprint + Volume Bubbles).
4. Both modes render cleanly in dark and light themes at 1440 px and 375 px, label `Tick-signed` / `Tick + OHLCV est.` / `OHLCV est.` honestly, and handle no-volume instruments cleanly using `VOLUME_NOTES`.
5. `bun run verify:core`, `bun run verify:prepush`, `bun run verify:coverage` (100% on all new and non-baseline touched files, non-regressing on baseline files), mutation-tested property check on conservation/imbalance/hit-test invariants, fresh-context code review at head SHA, headless Chrome dark + light verification screenshots, CI green, and merge via `scripts/merge-pr`.
