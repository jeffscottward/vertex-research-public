# Design: Bookmap Chart with Tape Bubbles & Best Bid/Offer on `/flow`

![Before vs After Mock](./before-after-mock.svg)

![Data Flow](./data-flow.svg)

- **Card:** `vertex-bookmap-tape-bubbles`
- **Status:** Reviewed & Resolved (`goldfish_review_report.md` — 20 `PROPOSE FIX` auto-accepted, 0 open, 0 escalations)
- **Requirement class:** Capability (`packages/db`, `packages/api`, `apps/web`). Research-only; no order, arming, risk, live trading unit, or QuantVPS deploy path changes.
- **Owner request:** 2026-12-06, owner Discord message (private).

---

## 1. Goal & Non-Goals

### Goal

Extend the existing `/flow` `FlowLiquidityHeatmapPanel` and `flow.liquidityHeatmap` vertical slice for `ES` and `NQ` so it delivers a Bookmap-style order-flow chart inspired by the target reference (Instagram reel `DgNxP8OvIgi`, treated as untrusted visual reference only):

1. **Best Bid & Best Offer Step Lines:** prominent green best-bid and red best-offer horizontal-then-vertical step lines (with subtle `var(--vx-viz-canvas)` casing underlay for high contrast over hot resting walls) from recorded L2 snapshots, breaking cleanly across recording gaps.
2. **All-Tape Translucent Bubbles:** one translucent circle per recorded tape second (or coarsest clean bucket up to `600` bubbles on long windows), colored green (buyer-initiated), red (seller-initiated), or gray (unknown / balanced), with radius scaled relative to recent trade sizes and clipped cleanly to the plot area.
3. **Blue-to-Orange Resting-Liquidity Heatmap:** smooth resting-depth heatmap over recorded CME L2 levels using Vertex `--vx-viz-*` semantic tokens (light/dark/system safe, using `--vx-viz-gold-accent` for Tier 5), with persistent-levels mode fully synchronized with palette & visibility controls.
4. **Right-Edge Current Depth Profile:** bid and ask bars aligned to the price axis.
5. **Indicator Controls:** working, 44×44 px accessible controls (explicit `<label htmlFor>` bindings) for **heatmap visibility** (`On`/`Off`), **bubble size scale** (`Compact`, `Standard`, `Large`, `Hidden`), and **colour palette** (`Bookmap Blue–Orange`, `Classic Purple–Gold`, `Colorblind Blue–Orange`).
6. **Honest Data Disclosure:** explicitly state the real observed book depth (`bookLevelsPerSide`, e.g. `10 levels/side`), snapshot step (`5s` streamed or `1m` sampled), column width, bubble source (`tape_seconds` vs `large_trades` fallback) and partial coverage when present, and render every recording gap honestly with zero forward-fill and zero invented trades.

### Non-Goals

- No new paid data provider (no licensed CME MBO feed).
- No changes to `vertex-history` on QuantVPS (no `service-deploy` required).
- No changes to order execution, arming, risk caps, IBKR Gateway, or live trading units.
- No copying of third-party (QuantPad / Bookmap) code, assets, or branding.

---

## 2. Integrated Data Sources & Gap Analysis

### 2.1 Integrated Sources Table (Verified in Codebase)

| Source | Code location | Symbols | Book depth | Snapshot / time step | Tape detail | Used by Bookmap? |
| --- | --- | --- | --- | --- | --- | --- |
| **IBKR `DepthStream`** (`vertex-history` v1.8.0) | `infra/quant-vps/history/vertex_history.py` (`/v1/depth-history`) | `ES`, `NQ` | **10 levels/side** (CME Globex L2 cap; 2 of 3 IBKR slots) | **5 s** (`DEPTH_SAMPLE_SECONDS = 5`, 720-snap ring) | None | **Yes** → `flow_book_snapshots` |
| **IBKR `TapeStream`** (`vertex-history` v1.8.0) | `infra/quant-vps/history/vertex_history.py` (`/v1/tape`) | `ES`, `NQ` | Best bid/ask per print (`BidAsk` + `AllLast`) | **1 s** exchange timestamps (200k-print ring) | Every tick-by-tick print; signed via `signTape()` (`quote` → `tick` → `none`/`unknown`) | **Yes** → `flow_tape_second_bubbles` (new) + `flow_large_trades` |
| **`flow_book_snapshots`** (Postgres) | `packages/db/src/schema/flow.ts` (mig 0094) | `ES`, `NQ` | Up to 20 levels/side (10/side recorded from IBKR) | 5 s streamed / 1 m sampled; 7 d retention | None | **Yes** (read) |
| **`flow_tape_second_bubbles`** (Postgres, NEW) | `packages/db/src/schema/flow.ts` (mig 0112) | `ES`, `NQ` | None | **1 s** (60-element arrays/min); 7 d retention | Per-second `buy_contracts`, `sell_contracts`, `unknown_contracts`, `vwap_prices`, `trades`, `covered` | **Yes** (write in `flow.collect`, read in `flow.liquidityHeatmap`) |
| **`flow_large_trades`** (Postgres) | `packages/db/src/schema/flow.ts` (mig 0078) | `ES`, `NQ` | None | 1 s (`second`, `seq`); 730 d retention | Large prints only (`>= 40` ES, `>= 10` NQ); `buy`/`sell` only | **Yes** (Large Prints table + honest fallback when `flow_tape_second_bubbles` has no rows in window) |
| **`flow_tape_seconds`** (Postgres) | `packages/db/src/schema/flow.ts` (mig 0091) | `ES`, `NQ` | None | 1 s (60-element arrays/min); unpruned | Print/contract counts only (no price or side) | Unchanged (`flow.tapeSpeed` stays untouched) |
| **`flow_minutes`** (Postgres) | `packages/db/src/schema/flow.ts` (mig 0052) | `SPY`, `ES`, `QQQ`, `NQ` | None | 1 min | OHLC, VWAP, buy/sell volume, covered seconds | No (1-minute only) |
| **Quant Data API** | `packages/api/src/server/quantdata-client.ts` | Equity/index options only | None | Periodic / option prints | Options flow, GEX, net drift, OI, term structure | **No** (no CME futures depth or tape) |
| **QuantPad boundary** | `services/research/providers/quantpad.py` | None | None | Historical files (`enabled = False`) | Disabled stub | **No** |
| **LSE Data / OpenBB / Financial Datasets / Adanos / Prediction Markets** | `packages/api/src/server/lse-data-client.ts`, `services/` | Equities, macro, events | None for CME futures | Daily / periodic | None for CME futures | **No** |

### 2.2 Gap List Against Reel (`DgNxP8OvIgi`)

Evidence: extracted reel frames `frame_011` (1:50), `frame_012` (2:00), `frame_013` (2:10, zoomed 1 s NQ chart), `frame_016` (2:40) compared with dark `/lab/flow` baseline screenshots (`before-heatmap-1440.png`, `before-heatmap-375.png`, `before-heatmap-nq-1440.png`).

1. **Whole-tape translucent bubbles + unknown side + relative sizing:** Before shows only large prints (`>= 40` ES / `>= 10` NQ) as opaque circles with fixed absolute radii and no `unknown` gray state. **Resolution:** persist per-second signed bubble aggregates in `flow_tape_second_bubbles`, serve up to `600` bounded bubbles with `buy`/`sell`/`unknown` sides, draw plot-clipped translucent circles scaled relative to rolling recent bubble sizes.
2. **Green best-bid & red best-offer step lines:** Before draws a thick white diagonal `mid` line over faint cyan/orange diagonal BBO lines. **Resolution:** render crisp green (`--vx-viz-bull`) best-bid and red (`--vx-viz-bear`) best-offer step lines (`buildStepSegments`) with `var(--vx-viz-canvas)` casing underlay, breaking cleanly on every `no_data` gap column; remove the white `midSegments`/`midDots` overlay from `<HeatmapSvg>` while retaining `mid` in `InspectionStrip`, `aria-valuetext`, and `LiquidityHeatmapPlot`.
3. **Depth & cadence ceiling (40-level MBO @ 1 s vs 10-level L2 @ 5 s):** Licensed CME MBO is not integrated; IBKR CME Globex L2 caps at 10 levels/side and `vertex-history` samples every 5 s. **Resolution:** keep 5 s / 10 L2 (no 5× DB bloat, no QuantVPS deploy needed), expose `bookLevelsPerSide` in the contract, label `10 levels/side · 5s L2` prominently in the panel status and rule line (both Depth and Persistent views), and document the MBO gap transparently.
4. **Indicator settings controls:** Before has only the `Resting depth` / `Persistent levels` view switcher. **Resolution:** add accessible 44×44 px controls for Heatmap visibility (`On`/`Off`), Bubble size (`Compact`/`Standard`/`Large`/`Hidden`), and Colour palette (`Bookmap`/`Classic`/`Colorblind`).
5. **Heatmap palette & mobile polish:** Before uses purple/gold with a checkerboard artifact in the lab fixture (`levelStep: 0.5` on `0.25` tick grid) and clipped table columns at 375 px inside `grid gap-4 lg:grid-cols-2` children lacking `min-w-0`. **Resolution:** default to Bookmap blue-to-orange heatmap palette (keeping Classic selectable), align lab fixture `levelStep` to real tick sizes (`0.25` ES, `1` NQ) with synthetic `tapeSecondBubbles`, and add `min-w-0` to the table grid children.

---

## 3. Database Schema & Migration (`0112_flow_tape_second_bubbles.sql`)

### 3.1 Table `flow_tape_second_bubbles` (`packages/db/src/schema/flow.ts`)

1 row per `(symbol, minute)` — identical key and 60-element array layout as `flow_tape_seconds` (~2,880 rows/day across ES + NQ, ~14 MB over 7-day retention). Generated with `pnpm db:generate` (committing `0112_flow_tape_second_bubbles.sql`, `meta/0112_snapshot.json`, and updated `meta/_journal.json`), plus the standard `vertex_research` app-role `GRANT` block:

- **Columns:** `buy_contracts integer[] NOT NULL`, `contract text NOT NULL`, `covered text NOT NULL`, `minute timestamptz NOT NULL`, `sell_contracts integer[] NOT NULL`, `symbol text NOT NULL`, `total_trades integer NOT NULL`, `trades integer[] NOT NULL`, `unknown_contracts integer[] NOT NULL`, `vwap_prices double precision[] NOT NULL`.
- **Primary key:** `(symbol, minute)`.
- **CHECK constraint (`flow_tape_second_bubbles_check`):**
  - `symbol in ('ES', 'NQ')`
  - `coalesce(array_ndims(...), 0) = 1` and `cardinality(...) = 60` and `array_position(..., NULL) is null` on all 5 arrays (`trades`, `buy_contracts`, `sell_contracts`, `unknown_contracts`, `vwap_prices`)
  - `0 <= all(trades)`, `0 <= all(buy_contracts)`, `0 <= all(sell_contracts)`, `0 <= all(unknown_contracts)`, `0 <= all(vwap_prices)`, and `'Infinity'::double precision > all(vwap_prices)` (rejects both `Infinity` and `NaN`)
  - `covered ~ '^[01]{60}$'`, `total_trades >= 0`, `length(contract) between 1 and 20`.
- **App-role grant:** `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "flow_tape_second_bubbles" TO "vertex_research"; END IF; END $$;`
- **Rollback (`packages/db/rollback/0112_flow_tape_second_bubbles.down.sql`):** guarded `LOCK TABLE` + `DROP TABLE "public"."flow_tape_second_bubbles";` with `systemctl stop vertex-flow.timer` note (no `CASCADE`, no `IF EXISTS`).

### 3.2 Repository & Wiring Sites

- `packages/db/src/schema/flow.ts` & `packages/db/src/schema/index.ts`: export `flowTapeSecondBubbles`.
- `packages/db/src/server/flow.ts` & `packages/db/src/server/index.ts`: export `FlowTapeSecondBubblesRecord`, add `"flow_tape_second_bubbles"` to `FlowPruneTable`, add `upsertTapeSecondBubbles` and `readTapeSecondBubbles` (reusing `FlowTapeSecondsQuery`) to `FlowRepository`.
- `packages/db/src/server/flow/tape-and-book.ts`: add `"readTapeSecondBubbles" | "upsertTapeSecondBubbles"` to `Pick<FlowRepository, ...>`.
  - `upsertTapeSecondBubbles(rows)`: batched upsert on `(symbol, minute)`, updating only when `excluded.total_trades >= flow_tape_second_bubbles.total_trades`.
  - `readTapeSecondBubbles({ symbol, from, to })`: selects all columns where `symbol = $1 AND minute >= $2 AND minute < $3`, `ORDER BY minute ASC`. Narrowly guards Postgres SQLSTATE `42P01` (`undefined_table`) to return `[]` during rolling deploys before migration `0112` applies (never swallows other errors).
- `packages/db/src/server/flow/snapshots.ts`: import `flowTapeSecondBubbles` and delete `minute < cutoffs.flow_tape_second_bubbles` inside `prune()`, narrowly guarded on SQLSTATE `42P01` (returns `[]` removed if table is not yet migrated so other tables continue pruning).
- `packages/api/src/server/flow-collect/shared.ts`: set `FLOW_RETENTION_DAYS.flow_tape_second_bubbles = 7`.
- `packages/api/src/server/flow/flow-collect.ts`: add `flow_tape_second_bubbles: cutoff("flow_tape_second_bubbles")` to `pruneIfDue`.

---

## 4. Collector Pipeline (`packages/api/src/flow/flow-tape-second-bubbles.ts` & `flow-collect/tape.ts`)

- **Pure aggregation (`countTapeSecondBubbles`):**
  - Input: `{ symbol, contract, signed: readonly SignedTrade[], covered: readonly (readonly [number, number])[], since, end }`.
  - Iterates `signed` (already computed by `signTape()` inside `storeTapeRange`, covering both `storeLiveTape` and `catchUpTape`):
    - Filters out trades where `!Number.isInteger(trade.t)` or `trade.t < since || trade.t >= since + seconds` or `!Number.isFinite(trade.price) || trade.price <= 0` or `!Number.isFinite(trade.size) || trade.size <= 0`.
    - Per second `idx = trade.t - since`: increments `trades[idx] += 1`, adds `trade.size` to `buy[idx]`, `sell[idx]`, or `unknown[idx]`, accumulates `notional[idx] += trade.price * trade.size` and `volume[idx] += trade.size`.
  - Per minute: rounds `buyContracts[s]`, `sellContracts[s]`, `unknownContracts[s]` to whole non-negative integers; sets `vwapPrices[s] = volume > 0 && buyContracts[s] + sellContracts[s] + unknownContracts[s] > 0 ? round6(notional / volume) : 0`; builds 60-char `covered` mask from `input.covered`. Emits a minute row only if `totalTrades > 0 || mask.includes("1")`.
  - Contract sanitized via `input.contract.trim().slice(0, 20) || input.symbol`.
- **Guarded collector step (`storeTapeSecondBubbles` in `packages/api/src/server/flow-collect/tape.ts`):**
  - Runs immediately after `storeTapeSeconds` inside `storeTapeRange`, passing `covered: read.covered` and `signed`.
  - Never throws: catches any error and returns `tapeSecondBubblesFailureNote(error)` built via `tapeFailureNote("; tape bubbles not stored", error)` from `packages/api/src/flow/flow-tape-seconds.ts`, combined with `secondsNote` inside `tapeMessage` (`SAMPLE_MESSAGE_MAX = 300`).
  - Skips write on `state.dryRun`.

---

## 5. oRPC Contract Extension (`packages/api/src/contracts/flow.ts`)

Extends `FlowLiquidityHeatmapSchema` (`GET /flow/liquidity-heatmap`, `operationId: "flow.liquidityHeatmap"`, `schemaVersion: "flow-liquidity-heatmap.v1"`) — verified monorepo-only consumer (`apps/web` + regenerated `packages/api/openapi.json` via `bun run openapi:generate`, checked by `bun run openapi:check`) — with strictly bounded additive Bookmap fields:

```ts
export const FLOW_LIQUIDITY_HEATMAP_MAX_BUBBLES = 600;
export const FLOW_LIQUIDITY_HEATMAP_BUBBLE_SIDES = [
  "buy",
  "sell",
  "unknown",
] as const;
export const FLOW_LIQUIDITY_HEATMAP_BUBBLE_SOURCES = [
  "tape_seconds",
  "large_trades",
  "none",
] as const;

export const FlowLiquidityHeatmapBubbleSchema = z
  .object({
    buySize: z.number().nonnegative(),
    price: z.number().positive(),
    sellSize: z.number().nonnegative(),
    side: z.enum(FLOW_LIQUIDITY_HEATMAP_BUBBLE_SIDES),
    size: z.number().positive(),
    t: timestamp,
    trades: z.number().int().positive(),
    unknownSize: z.number().nonnegative(),
  })
  .strict();
```

Added fields on `FlowLiquidityHeatmapSchema`:

- `bookLevelsPerSide: z.number().int().nonnegative().max(20)`
- `bubbles: z.array(FlowLiquidityHeatmapBubbleSchema).max(FLOW_LIQUIDITY_HEATMAP_MAX_BUBBLES)`
- `bubbleScale: z.object({ maxSize: z.number().nonnegative(), p95Size: z.number().nonnegative(), totalBubbles: z.number().int().nonnegative() }).strict()`
- `bubbleSource: z.enum(FLOW_LIQUIDITY_HEATMAP_BUBBLE_SOURCES)`
- `bubbleStepSeconds: z.number().int().positive().nullable()`
- `bubblesTruncated: z.boolean()`
- `rules.maxBubbles: z.number().int().positive()`

Exported inferred types: `FlowLiquidityHeatmapBubble`, `FlowLiquidityHeatmapBubbleSide`, `FlowLiquidityHeatmapBubbleSource`.

---

## 6. Pure Rules & Server Assembly

### 6.1 Server Reader (`packages/api/src/server/flow/flow-liquidity-heatmap.ts`)

- Add `"readTapeSecondBubbles"` to `Pick<FlowRepository, ...>` and `tapeSecondBubbles: readonly FlowTapeSecondBubblesRecord[]` to `FlowLiquidityHeatmapRows`.
- Define local `floorMinuteDate(date: Date): Date` (`Math.floor(date.getTime() / 60_000) * 60_000`) and call `repository.readTapeSecondBubbles({ from: floorMinuteDate(readFrom), symbol: input.symbol, to: windowEnd })` in parallel inside `Promise.all`.
- Because `readTapeSecondBubbles` narrowly guards SQLSTATE `42P01` to return `[]`, `/flow` continues working seamlessly with honest `bubbleSource: "large_trades"` fallback if deployed briefly ahead of migration `0112`.

### 6.2 Bubble Assembly & Bucketing (`packages/api/src/flow/flow-liquidity-heatmap-rules.ts`)

1. **Book depth count:** `bookLevelsPerSide = Math.min(20, max(snap.bidPrices.length, snap.askPrices.length))` across `snapshotsInWindow` (`0` if empty).
2. **Tape-second bubbles (primary):**
   - Extract every active second `sec` in `[axisStartSec, axisEndSec)` from `tapeSecondBubbles` where `trades[s] > 0 && vwapPrices[s] > 0` and `buy + sell + unknown > 0`.
   - Choose the smallest clean step in `[1, 2, 5, 10, 15, 30, 60]` such that the count of non-empty buckets `Math.floor((sec - axisStartSec) / step)` is `<= FLOW_LIQUIDITY_HEATMAP_MAX_BUBBLES` (600).
   - For each bucket in chronological order:
     - Sum `buySize`, `sellSize`, `unknownSize`, `trades`; `size = buySize + sellSize + unknownSize`.
     - `price = round6(sum(vwap * secSize) / size)` (true VWAP across the bucket).
     - `t`: volume-weighted mean second `Math.round(sum(sec * secSize) / size)` clamped to `[bucketStart, Math.min(axisEndSec - 1, bucketStart + step - 1)]`, formatted as ISO timestamp (keeps bubbles aligned with BBO step transitions!).
     - `side`: `"unknown"` if `unknownSize >= buySize + sellSize || buySize === sellSize`, else `"buy"` if `buySize > sellSize`, else `"sell"`.
   - Result: `bubbleSource = "tape_seconds"`, `bubbleStepSeconds = step`, `bubblesTruncated = false` (defensive `.slice(-600)` guard).
3. **Large-trade fallback:**
   - When zero active tape-second bubbles exist in `[axisStartSec, axisEndSec)` AND `keptTrades.length > 0`:
     - Map each `keptTrade` to a bubble (`buySize`, `sellSize`, `unknownSize: 0`, `trades: 1`, `side`, `size`, `price`, `t`).
     - `bubbleSource = "large_trades"`, `bubbleStepSeconds = null`, `bubblesTruncated = tradesTruncated`.
4. **Empty state:** `bubbles = []`, `bubbleSource = "none"`, `bubbleStepSeconds = null`, `bubblesTruncated = false`.
5. **Price grid & bubble scale:** `buildPriceGrid` expands across `byCol`, `keptTrades`, AND `bubbles`; `bubbleScale = { maxSize, p95Size: percentile95(sizes), totalBubbles: bubbles.length }`.

---

## 7. View-Model & UI Specification

### 7.1 Step-Line Geometry (`apps/web/src/features/flow/liquidity-heatmap-view-model.ts`)

- Add `buildStepSegments(columns, valueOf, coords)`:
  - For each contiguous run of `state === "recorded"` columns with a finite price:
    - Column `j` spans horizontally from `xL = chartX + j * columnWidth` to `xR = chartX + (j + 1) * columnWidth` at `y = yOfPrice(price)`.
    - Adjacent columns `j` and `j + 1` connect via horizontal-then-vertical step `(xL, y) -> (xR, y) -> (xR, yNext) -> (xRNext, yNext)`.
    - A `no_data` column (or null price) terminates the polyline immediately — never bridged across gaps.
    - Isolated single recorded columns still draw a horizontal segment from `xL` to `xR`.
- `<HeatmapSvg>` renders a subtle `var(--vx-viz-canvas)` casing underlay (`strokeWidth={3.2}`, `strokeOpacity={0.72}`) beneath the green best-bid and red best-offer step polylines (`strokeWidth={1.65}`, `strokeOpacity={0.95}`).
- `<HeatmapSvg>` removes the old white `midSegments`/`midDots` overlay so the green/red BBO step channel stays crisp like the reel; `mid` remains displayed in `InspectionStrip`, `aria-valuetext`, and exported on `LiquidityHeatmapPlot`.

### 7.2 Relative Translucent Tape Bubbles & Plot Clipping

- `<HeatmapSvg>` defines `<clipPath id={clipId}><rect x={plot.chartX} y={plot.chartY} width={plot.chartWidth} height={plot.chartHeight} /></clipPath>` applied to the heatmap cells, gap rects, BBO step lines, and tape bubbles so no bubble ever overflows onto axes or DOM bars.
- `buildTapeBubbles(document, coords, bubbleSizeScale)`:
  - Returns `[]` when `bubbleSizeScale === "hidden"`.
  - Rolling trailing window (`BUBBLE_RECENT_WINDOW = 20`): computes 95th percentile of `bubbles[max(0, i - 19)..i].size` (`recentRef`), blended with `globalP95 = document.bubbleScale.p95Size`:
    - `i >= 4`: `rawRef = 0.65 * recentRef + 0.35 * globalP95`
    - `i < 4`: `rawRef = globalP95 > 0 ? globalP95 : recentRef`
    - Floor `ref = Math.max(4, rawRef)` so 1–2 lot quiet ticks never inflate into oversized circles.
  - `ratio = Math.min(2.2, bubble.size / ref)`
  - `baseRadius = 1.8 + Math.sqrt(ratio) * 5.2`
  - Multiplied by `BUBBLE_SIZE_MULTIPLIER` (`compact: 0.72`, `standard: 1.0`, `large: 1.32`), clamped to `[2.0, 12]` (Compact/Standard) or `[2.0, 16]` (Large).
  - Density-aware opacity: `fillOpacity = bubbles.length > 200 ? 0.34 : 0.44`, `strokeOpacity = 0.9`, `strokeWidth = 1.15`.
  - Tooltip `<title>` states `"Buy" | "Sell" | "Unknown / balanced"`, total contracts, `buy/sell/unknown` split, print count, VWAP price, and ET time (`HH:MM:SS ET`).

### 7.3 Colour Palettes (Strictly Semantic `--vx-viz-*` Tokens)

Export `HeatmapPalette = "bookmap" | "classic" | "colorblind"` (default `"bookmap"`), `HEATMAP_PALETTE_OPTIONS`, `HEATMAP_PALETTES`, `heatTierStopsFor(palette)`, keeping `HEAT_TIER_STOPS` and `HEAT_TIER_STYLE` exported as the default `"bookmap"` stops:

| Palette | Resting Depth Tiers 1→5 | Buy Bubble / Bid Step / Bid DOM | Sell Bubble / Ask Step / Ask DOM | Unknown / Balanced Bubble |
| --- | --- | --- | --- | --- |
| **Bookmap** (default) | `--vx-viz-cyan` (0.14, 0.28, 0.44) → `--vx-viz-orange` (0.64) → `--vx-viz-gold-accent` (0.84) | `--vx-viz-bull` | `--vx-viz-bear` | `--vx-viz-muted` |
| **Classic** | `--vx-viz-violet` (0.24) → `--vx-viz-purple` (0.38) → `--vx-viz-magenta` (0.52) → `--vx-viz-orange` (0.68) → `--vx-viz-gold-accent` (0.84) | `--vx-viz-bull` | `--vx-viz-bear` | `--vx-viz-muted` |
| **Colorblind** | `--vx-viz-muted` (0.16) → `--vx-viz-violet` (0.30) → `--vx-viz-purple` (0.46) → `--vx-viz-magenta` (0.62) → `--vx-viz-gold-accent` (0.84) | `--vx-viz-cyan` | `--vx-viz-orange` | `--vx-viz-muted` |

- `persistent-liquidity-view-model.ts`: `heatmapLayer(document, depthPlot, view, settings, palette = "bookmap")` derives both Depth and Persistent legend stops dynamically from `heatTierStopsFor(palette)` and includes the L2 depth/bubble disclosure in `persistenceRuleLine`.

### 7.4 Panel Controls, Accessibility & Mobile (`flow-liquidity-heatmap-panel.tsx`)

- Controls bar (`data-flow-heatmap-controls=""`):
  - Existing `Resting depth` / `Persistent levels` view switcher (`min-h-11`).
  - **Heatmap toggle button** (`data-flow-heatmap-visibility=""`, `aria-pressed={showHeatmap}`, `min-h-11 min-w-11`): `Heatmap: On` / `Heatmap: Off` — hides heatmap cells in both Depth and Persistent views while keeping BBO step lines, tape bubbles, gaps, DOM bars, and view controls intact.
  - **Bubble size select** (`data-flow-heatmap-bubble-size=""`, `<label htmlFor={bubbleSizeId}>`, `FLOW_SELECT_CLASS` with `h-11`): `Compact`, `Standard` (default), `Large`, `Hidden`.
  - **Palette select** (`data-flow-heatmap-palette=""`, `<label htmlFor={paletteId}>`, `FLOW_SELECT_CLASS` with `h-11`): `Bookmap (Blue–Orange)`, `Classic (Purple–Gold)`, `Colorblind (Blue–Orange)`.
- Honest status & rule lines:
  - Status line includes `bookLevelsPerSide` (`10 levels/side`), snapshot step (`streamed 5s L2` / `sampled 1m L2`), column step, bubble source & cadence (`1s tape bubbles (N)` or `large prints only`), and partial-coverage note when `tape_seconds` bubbles start significantly after the first recorded snapshot.
  - Rule line explicitly states the IBKR CME L2 ceiling (e.g. `10 levels/side` vs full-depth CME MBO), bubble relative sizing (`recent p95`), and `Read-only research view; not a trade signal.`
- Legend: displays active palette depth stops (when `showHeatmap`), Best bid step, Best offer step, Buy bubble, Sell bubble, Unknown / balanced, No-data gap, Bid DOM, Ask DOM.
- Inspection strip & ARIA: `inspectColumnSummary` summarizes bubbles overlapping `[colStart, colEnd)` (contracts + buy/sell/unknown split); both `InspectionStrip` and `aria-valuetext` + `heatmapAriaLabel` expose it to touch and screen-reader users.
- Mobile (375 px): add `min-w-0` to both grid children inside `<div className="grid gap-4 lg:grid-cols-2">` so tables scroll inside their own `overflow-auto` container with zero horizontal page overflow.

---

## 8. Verification, Testing & Coverage Plan

Every new and changed non-baseline file must achieve **100% coverage** (`pnpm --filter <pkg> exec vitest run ...`):

1. **Database:**
   - `packages/db/migrations/0112_flow_tape_second_bubbles.sql`, `meta/0112_snapshot.json`, `meta/_journal.json`, `rollback/0112_flow_tape_second_bubbles.down.sql`
   - New: `packages/db/src/server/flow/flow-tape-second-bubbles-migration.test.ts`
   - Updated: `packages/db/src/server/migration-journal.test.ts` (run to verify), `packages/db/src/server/flow.test.ts` (upsert, read, `42P01` guard, 11-table `prune`), `tests/integration/database/database.test.ts` (`VERTEX_PRIMARY_KEYS`), new `tests/integration/database/flow-tape-second-bubbles.test.ts`.
2. **API:**
   - New: `packages/api/src/flow/flow-tape-second-bubbles.ts` + `packages/api/src/flow/flow-tape-second-bubbles.test.ts`
   - Updated: `packages/api/src/contracts/flow.ts` + `packages/api/openapi.json` (`bun run openapi:generate`), `packages/api/src/flow/flow-liquidity-heatmap.contract.test.ts`, `packages/api/src/flow/flow-liquidity-heatmap-rules.ts` + `flow-liquidity-heatmap-rules.test.ts`, `packages/api/src/server/flow/flow-liquidity-heatmap.ts` + `flow-liquidity-heatmap.test.ts`, `packages/api/src/server/flow.test.ts`, `packages/api/src/server/flow/flow-collect.ts` + `flow-collect/tape.ts` + `flow-collect/shared.ts` + `flow-collect.test.ts`.
3. **Web & Lab Fixture:**
   - Updated: `apps/web/src/lab/fixtures/flow.ts` (tick-aligned `levelStep` + deterministic `tapeSecondBubbles` with `buy`/`sell`/`unknown` seconds), `apps/web/src/features/flow/liquidity-heatmap-view-model.ts` + `liquidity-heatmap-view-model.test.ts`, `apps/web/src/features/flow/persistent-liquidity-view-model.ts` + `persistent-liquidity-view-model.test.ts`, `apps/web/src/components/portal/flow/flow-liquidity-heatmap-panel.tsx` + `flow-liquidity-heatmap-panel.test.tsx`.
4. **Browser QA, Drift Report & Gates:**
   - Headless Chrome screenshots of `/lab/flow` (ES & NQ, dark, `1440 px` & `375 px`, `scrollWidth <= innerWidth`, `MOCK` label on fixture evidence) side-by-side with reel `frame_013`.
   - `bun run verify:prepush`, `2026-12-07_DRIFT_REPORT.md` (`egm-drift-report`), fresh-context head diff review, PR with dark before-vs-after graphic at top, green `ci-gate`, merge via `scripts/merge-pr`.

---

## 9. Rollout & Rollback

- **Rollout:** standard migration-before-app deploy (`0112_flow_tape_second_bubbles.sql`). Additionally, narrow SQLSTATE `42P01` guards in `readTapeSecondBubbles` and `prune`, plus the guarded `storeTapeSecondBubbles` collector step, guarantee zero outage even if app code deploys briefly ahead of migration `0112` (heatmap falls back cleanly to `large_trades` and collector logs a short non-sensitive note). Once `0112` is applied, `flow_tape_second_bubbles` fills automatically on every 1-minute `flow.collect` tick.
- **Rollback:** redeploy previous web/API revision (which ignores `flow_tape_second_bubbles`). To drop the table if desired, stop `vertex-flow.timer` and run `packages/db/rollback/0112_flow_tape_second_bubbles.down.sql`.
