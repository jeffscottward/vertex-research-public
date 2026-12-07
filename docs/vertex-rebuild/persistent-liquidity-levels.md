# Persistent resting levels on the /flow liquidity heatmap (card `vertex-ig-reel-dgtq-f2ru3n-feature`)

![Before and after: the /flow liquidity heatmap in resting-depth view and in the new persistent-levels view (lab fixture data, dark mode)](./designs/persistent-liquidity-levels/before-after.png)

Status: implemented (web view-model and panel). Research only: the view describes recorded CME L2 resting depth; it is never a trade signal and never touches orders, arming or risk settings.

## Source

Instagram reel [`DgTq_F2RU3n`](https://www.instagram.com/reel/DgTq_F2RU3n/) (deltatrendtrading, "How to SEE *Persistent* Resting Orders", 2 min 27 s). It was downloaded with `yt-dlp`, sampled every 3 s for key frames, and transcribed with `faster-whisper` (model `small`). Key points from the transcript:

- The reel copies a Bookmap levels indicator that "shows resting liquidity that's relatively large and has been sitting for a long time". It is "not the same thing as a normal liquidity heatmap that shows the relative size of orders resting in the order book".
- The prompt in the reel: "Build a liquidity heatmap indicator that excludes levels with average or below average relative resting size. The intensity of each level should not simply reflect its resting size, but its resting size weighted by how long it has been resting and above average. The goal: a heatmap that is mostly cold/transparent, with warm and hot levels reflecting price bins that have relatively large resting size that has been relatively large for 6+ hours."
- The missing piece in the reel: group prices "into bins … one point on ES", because "these orders can shift around a couple of ticks", and a shift of one or two ticks must not reset the resting timer.
- As a level ages while its size stays the same, "the row still gains intensity on the heatmap because it's been resting there for a longer and longer time".

## The problem

The `/flow` liquidity heatmap (`flow.liquidityHeatmap`, `flow-liquidity-heatmap.v1`, [design](designs/vertex-viz-liquidity-heatmap/design.md)) colors every recorded L2 cell by its size against the window p95. Short-lived and spoofed size is as bright as an order that has rested for hours, so the levels that matter for research (large and old) are hard to see. The walls table ranks by current size and a presence percent, not by how long the size has stayed above the rest of the book.

## Goals

1. Add a "Persistent levels" view to the existing heatmap panel: only price bins above the column average are drawn; heat is relative size weighted by observed resting time.
2. Price bins of a chart row or 1 point, so a level that moves a tick keeps its timer (also across a bin edge).
3. Settings: full-heat horizon (30 min, 1 h, 2 h, 6 h), price bin, and threshold (above average, 1.5×, 2×).
4. Truthful data: never forward-fill; time outside the recorded book is held, not counted; tell the user when the window is shorter than the horizon.
5. 100% coverage on every new and changed file; no new endpoint, table or dependency.

Non-goals: a new oRPC procedure or schema version, deeper book capture (the recorder keeps the top 10 levels per side), alerts, signals, or anything on the execution path.

## Design

### Where the logic lives

| Layer | Change |
| --- | --- |
| `packages/api` contract, DB, collector | None. The view reuses the `flow-liquidity-heatmap.v1` document the panel already loads. |
| `apps/web/src/features/flow/persistent-liquidity-view-model.ts` (new) | Pure functions: `buildPersistentLiquidity`, `persistenceBinSize`, `persistentPlotCells`, `persistentLevelRows`, `persistentLevelsNote`, `persistentInspectLabel`, `persistenceRuleLine`, `persistenceHorizonNote`, `persistentAriaLabel`, `heatmapLayer` (what the panel draws for each view), option lists and defaults. |
| `apps/web/src/components/portal/flow/flow-liquidity-heatmap-panel.tsx` | A view switch (Resting depth / Persistent levels), three selects in persistent view, persistent legend, rule line, horizon note, and a persistent-levels table in place of the walls table. |

The computation is client-side because it needs only the document already on the page (at most 240 columns × 80 rows). It is a pure function, so it has no lifecycle, retries or resources: React `useState`/`useMemo` hold the ephemeral view and settings (CONVENTIONS: no XState machine or Effect for a pure, local transform; no telemetry event, because nothing leaves the browser).

### Algorithm

Each recorded column of the document holds one L2 snapshot (the newest in its time bucket, `columnSeconds` long), with bid and ask sizes per chart row. For each column, in time order:

1. Skip `no_data` columns and recorded columns without cells. Nothing is observed, so every timer is held (not reset, not increased) and no cell is drawn.
2. Sum the column's cells into bins of `binSize` price units: the chart row (`priceStep`), or 1 point rounded up to whole rows. The bin key is `floor(price / binSize)`, so 1-point bins align to whole points on ES and NQ; chart-row bins align to `priceStep`. When the chart rows are already 1 point or taller (long windows), the select says "1 point (= chart row)".
3. Keep only observed bins: every chart row of the bin lies between the lowest and highest recorded row of the column (an edge bin that is only partly recorded may hide a large order on its unseen rows), and the bin is not at the touch: it holds neither both bid and ask size nor the column's best bid or best ask price (size there shows where price sits, not an old order). Bins that are not observed hold their timer and are not drawn.
4. `mean` = average size of the observed bins with size. With no such bin, the column observes nothing (step 1).
5. A bin is above the threshold when its size is more than `thresholdRatio × mean`. A single bin is its own mean, so it is never above it; when all bins are equal, none is.
6. Timers belong to one book side. A bin whose side changes (a bid level becomes ask size after price crosses it) starts again from 0. Edge crossing: when a bin rises above the threshold and a same-side neighbour bin (key ± 1) is at or below the threshold in the same column with a longer timer than the bin's own, the bin takes over the neighbour's timer (the longest if both qualify). A bin that was above the threshold in its last observed column keeps its own timer, so two adjacent walls never swap time. An order that moves one tick across a bin edge keeps its time.
7. Each observed column at or below the threshold is a miss; after `RESET_AFTER_MISSES = 2` misses in a row the timer resets. One flicker, or one new large wall that lifts the mean for a single column, does not wipe hours of time.
8. Each column above the threshold adds `columnSeconds` and clears the misses. Heat is `intensity = min(1, seconds / horizon) × clamp((size / mean − ratio) / (4 − ratio), 0, 1)`: the size weight starts at 0 at the threshold and is full at 4× the average.
9. Cells with `intensity < MIN_DRAWN_INTENSITY = 0.05` are not drawn, so most of the map stays transparent; their time still counts. Drawn cells use the five heat colors of the depth view (Cold to Hottest) with its ratio stops (15%, 35%, 55%, 80%).

The persistent-levels table lists up to 8 drawn bins of the newest recorded column, hottest first (then size, then price): price bin, side, size, size vs average, time above the threshold and weight. A visible line above it names that column's time and the number of drawn bins (with "top 8 shown" when there are more), or says that no bin qualifies.

"Time above threshold" is the sum of the observed periods above the threshold. A held timer can join two periods with time away from price (or a no-data gap) between them, so it is not proof that one order rested without a break.

### Defaults

| Setting | Default | Why |
| --- | --- | --- |
| Full heat after | 1 h | The recorder sees only the top 10 levels per side (about 2.5 points on ES and NQ), so a level gains time only while price stays near it. A 6 h horizon (the reel's value) is offered, but with top-10 data almost no level reaches it; 1 h shows useful contrast in the default 2 h window. |
| Price bin | 1 point | The reel's fix: tick moves inside a point do not reset the timer. A 2-point option was dropped: with the top-10 book (about 5 points of ES) at most one whole 2-point bin that is not the touch is seen, and a single bin is never above its own average. |
| Show bins | Above average | The reel's rule: exclude average and below-average levels. |

### Limits

- Time only counts while the recorded top-10 book sees the whole bin. Heat therefore measures observed time above average near price, not the full life of an order. The rule line under the chart says so.
- When the recorded columns of the window are shorter than the horizon, a note states the highest time weight any level can reach and suggests a longer window (the 6.5 h `390` window) or a shorter horizon. Gap columns do not count toward this. With no recorded column at all, only the empty-window message shows.
- Bins at the touch are left out, so a large order exactly at the best bid or ask is not shown while price touches its bin.
- The view switch stays visible when a refresh brings an empty window, so the user can always switch back.

### Truthfulness rules

- No forward fill: a bin is drawn only in a column where it was observed above the threshold.
- The timer counts observed time only. A `no_data` gap or an unobserved bin holds it.
- Research only: the view never changes orders, arming or risk settings, and its heat is not a signal.

### Accessibility and layout

- The view switch is a `fieldset` of buttons with `aria-pressed`; selects have visible labels and the shared 44 px `FLOW_SELECT_CLASS`; buttons are `min-h-11`.
- The figure caption (screen-reader text) summarises the persistent view: number of bins and the hottest level with weight and time.
- In the persistent view, column inspection (pointer or Left, Right, Home, End) adds the hottest persistent bin of the inspected column to the inspection strip and the slider's `aria-valuetext`.
- The table is a focusable, labelled scroll region like the walls table. Light, dark and system themes reuse the existing tier colors.

## Verification

- `apps/web/src/features/flow/persistent-liquidity-view-model.test.ts`: bin sizes, timer growth, saturation, faint cells, one miss held and two misses reset, hold through gaps and unobserved rows, tick moves inside a bin and across a bin edge, longer neighbour run, partly seen edge bins, touch bins, thresholds, level ordering and limit, plot geometry, text helpers and the layer of each view.
- `apps/web/src/components/portal/flow/flow-liquidity-heatmap-panel.test.tsx`: switch views, change each select, horizon note, levels line, inspection label, persistent table, empty persistent state, and switch back to depth.
- Focused coverage of the two files: 100% lines, statements, functions and branches.
- Browser check: the `/lab/flow` lab entry in headless Chrome, dark mode, 1440 px and 375 px (images above and in `designs/persistent-liquidity-levels/`).

## Review

Design review: a fresh-context reviewer read this document and the two source files only. The EGM plugin is not installed in the Boat sandbox where this job ran, so the goldfish review ran as one fresh-context reviewer subagent with all EGM review rubrics. Result: no blockers, 4 major, 9 minor, 4 nit. Every PROPOSE FIX was applied ("Auto accept" resolution):

| Finding | Resolution |
| --- | --- |
| M1 tick move across a bin edge resets the timer | Fixed: neighbour-run takeover (Algorithm step 6), with tests. |
| M2 top-10 limit and horizon note | Fixed: Limits section, rule-line clause, defaults table explains 1 h vs 6 h. |
| M3 partly seen edge bins | Fixed: only bins whose rows are all recorded count (step 3). |
| M4 bid + ask in one bin | Fixed: touch bins are left out of the mean and not drawn (step 3). |
| m1 jump at the threshold, faint cells painted | Fixed: size weight starts at 0 at the threshold; cells under 0.05 are not drawn. |
| m2 one miss wipes the timer | Fixed: reset after 2 misses in a row (step 7). |
| m3 gaps counted in the reachable weight | Fixed: only recorded columns count. |
| m4 caption count capped at 8 | Fixed: `levelCount`. |
| m5 "resting" overstates one order | Fixed: header "Time above threshold" and the note in Algorithm. |
| m6 inspection shows depth only | Fixed: hottest persistent bin in the strip and `aria-valuetext`. |
| m7 no visible empty state | Fixed: visible line above the table. |
| m8 defaults not documented | Fixed: Defaults section. |
| m9 "newest column" can be stale | Fixed: the line names the column time; text says "newest recorded column". |
| n1–n3 wording | Fixed in this document and the rule line. |
| n4 legend colors copied | Fixed: persistent stops are built from the depth stops. |

Code review: a fresh-context reviewer read the full diff (no blockers, 1 major, 5 minor, 4 nit). All were fixed:

| Finding | Resolution |
| --- | --- |
| F1 bid time carried over to ask size | Fixed: timers are per side (step 6), with tests. |
| F2 short own run blocks the takeover | Fixed: a longer same-side neighbour run wins. |
| F3 2-point bins are always empty | Fixed: option removed (Defaults). |
| F4 touch rule weaker than stated | Fixed: bins of the best bid and best ask are also left out. |
| F5 stale "newest column" | Fixed: every recorded column updates the table column. |
| F6 no switch back on an empty window | Fixed: controls sit outside the chart branch. |
| F7 table shows 8 of more | Fixed: "(top 8 shown)". |
| F8 "1 point" when rows are taller | Fixed: "(= chart row)" label. |
| F9 weak test assertions | Fixed. |
| F10 full third-party transcript committed | Fixed: removed; the doc keeps short quotes. |

Round 2 (fix diff only): F1–F10 confirmed fixed; one new finding (a bin above the threshold could take the run of an adjacent wall that missed one column) was fixed with a test. Exact-head review: no blockers; the empty window no longer shows the horizon and levels notes, the table header says "Time above threshold", and the empty-window test re-renders from a full window.

## Rollback

Revert the PR. The view is client-only; no data, contract or deploy step depends on it.
