# Stage 5: Initial Zoom Out Report

- **Target:** `docs/vertex-rebuild/designs/vertex-day-trading-tab/design.md` (lines 1–335)
- **Reviewers:** `egm-zoom-out`, `egm-inventive-catalyst`

## egm-zoom-out Findings

1. **[Blocker] Price-Scale Collision and Unhandled Instrument-Pairing Gaps Across Pillars 2, 3, and 4** (lines 75–87, 143–146, 234–253)
   - `fetchMarketContext` returns `SPY`/`QQQ` ETF prices (~600), whereas `flow.snapshot.gex` for `ES`/`NQ` uses `SPX`/`NDX` (~6,000 / 20,000). Nest `marketContext` 0DTE under a separate `etfZeroDte` sub-object carrying its own `ticker: "SPY" | "QQQ"`.
   - `FLOW_INSTRUMENTS.QQQ.ticks === "none"`; pair `orderFlow` to `pairedFuture` (`NQ`) or mark `QQQ` tape unavailable.
   - `FLOW_INSTRUMENTS.ES/NQ.offExchange === false`; pair `offExchange` to `SPY` for `sp500` or mark `not_collected` on `nasdaq100`.
2. **[Major] Redundant DB Reads and Discarded 2D Heatmap Computation on Every 60-Second Poll** (lines 105–135, 267–281)
   - Parameterize `readSectorBreadthCalendar` to query only the latest 2 sessions instead of 65; deduplicate repeated `flow_samples`/`newestDataAt` queries per request and cache full-session reads with short TTLs.
3. **[Major] Reinventing Existing Domain Constants, Formatters, and Fault-Isolation Loaders** (lines 30–34, 71–72, 114–118, 217–226, 273–279, 303–307)
   - Reuse `FLOW_GROUP_IDS` (`"sp500" | "nasdaq100"`), `FLOW_GROUPS`, `FLOW_INSTRUMENTS`, `apps/web/src/features/flow/format.ts`, and `[15, 60, 240, 390]` (`FLOW_WINDOW_MINUTES` subset).
4. **[Major] Schema Bloat, Overlapping Status Enums, and Premature UI Weeds** (lines 217–265, 290–323)
   - Compose/pick existing flow schemas, drop duplicated summary fields with undefined `headline`/`regimeLabel`, reuse `FLOW_FRESHNESS_STATES`, and keep Step 3 at component-contract altitude.
5. **[Nit] Minor Copy, Error-Catalog, and Notice Duplication Issues** (lines 105 vs 185–188, 177–179, 221, 226, 257)
   - Fix 7-vs-8 count, use minimal auth/validation error map, and avoid duplicating `PORTAL_RESEARCH_NOTICE` in the collapsible strip.

## egm-inventive-catalyst Findings

1. **[Blocker] Unpaired Instrument Feeds Break Pillars 1, 3, and 4 Across `SPY` / `QQQ` / `ES` / `NQ`** (lines 70–85, 133–138, 227–261, 281–285)
   - Query Pillar 1 `recentEvents` directly via `flow.readEvents({ symbol: pairedFuture, kinds: microstructureKinds, ... })` instead of post-filtering `flow.snapshot.events` (capped at 60).
   - Route Pillar 3 `orderFlow` for `QQQ` to paired `NQ` (or mark `QQQ` ticks `not_collected`) and Pillar 4 `offExchange` to `SPY` for `sp500` / `not_collected` for `nasdaq100`.
2. **[Blocker] Flattened `gex` Object Mixes 10x–40x Incompatible Price Scales on `ES` and `NQ`** (lines 234–239)
   - Separate `etfZeroDte` (`ticker: "SPY" | "QQQ"`) from `flow.snapshot.gex`.
3. **[Major] Silent Temporal Split Between `now`-Anchored Heatmap and `newestDataAt`-Anchored Readers** (lines 104–106, 114–116, 227–233, 247–253)
   - Add optional `windowEnd?: Date` to `readFlowLiquidityHeatmapRows` (default `now`) so Pillar 1 aligns with `newestDataAt` on closed markets/weekends, and expose `windowStart`/`windowEnd`.
4. **[Major] Monolithic Uncached Fan-Out Amplifies DB Queries, Heavy Compute, and Tail Latency** (lines 98–124, 163–168, 185–191, 277–288)
   - Add request-scoped `FlowRepository` memoization for `latestSamples`, `newestDataAt`, `readLargeTrades`, and `optionGaps`, plus short-TTL in-process caching (with test reset seam) for window-independent full-session reads (`sectorBreadth`, `marketContext`, `breadth90`, `hedgingPressure`, `flowControl`).
5. **[Major] `indexGroup: "spy_es" | "qqq_nq"` Duplicates Existing `FLOW_GROUP_IDS`** (lines 30–34, 221–222)
   - Use `FlowGroupId` (`"sp500" | "nasdaq100"`).
6. **[Nit] `PORTAL_ROTATION` Collapse Is a Tactical Band-Aid Over a Structural 17-Row Sidebar Ceiling** (lines 140–152, 203–204, 293–299)
   - Document as a localized tactical fit for this PR; verify open disclosure height at `1440x900`.
