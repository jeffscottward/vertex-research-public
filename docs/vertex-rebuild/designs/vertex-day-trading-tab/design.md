# Day Trading Tab in Vertex Research (card vertex-day-trading-tab)

- **Author:** Jeff Scott Ward (written by an agent)
- **Status:** reviewed (EGM consolidated review of 2026-12-16; fixes applied, see
  [goldfish_review_report.md](goldfish_review_report.md))
- **Date:** 2026-12-16
- **Baseline commit:** `bcf5d2151` on `vertex/rebuild-darkfactory-20260921`; branch `ws/day-trading-tab`
- **Source:** Request from 2026-12-16, owner Discord message (private), referencing IG reel
  `DfhEqZtjqJP` (Chart Fanatics x Scott Pulcini, "The 4 Things That REALLY Move The Market").

Research view only. Nothing in this feature places, changes, or cancels an order, opens or adds a
share position, arms trading, or changes a risk setting. Any trade structure researched from this
page uses defined-risk options only.

![Figure 1. Before and after: /day-trading unifies the 4 intraday drivers (MOCK)](before-after-mock.svg)

Figure 1 is a mock showing the target layout and symbol controls. Live numbers come from existing
PostgreSQL repositories and the optional rig market-context endpoint.

![Figure 2. Data flow of dayTrading.snapshot](data-flow.svg)

## Overview

This document specifies a read-only `/day-trading` portal page and its backing `dayTrading.snapshot`
oRPC endpoint. It unifies four intraday market drivers from existing Vertex PostgreSQL tables and
optional market-context feeds without adding new database tables, migrations, or execution paths.

### Terms

- **Intraday driver (pillar):** One of four structural market forces named in IG reel `DfhEqZtjqJP`:
  (1) Icebergs and Stops, (2) Options Flow and 0DTE Gamma Levels, (3) Price-Change Algos and
  Intraday Tape Regime, and (4) Program Buying or Selling and Institutional Breadth Waves.
- **Flow symbol (`SPY`, `ES`, `QQQ`, `NQ`):** One of four instruments collected by Vertex's
  existing flow pipeline (`FLOW_SYMBOLS` in `packages/api/src/contracts/flow.ts`).
- **Index group (`sp500`, `nasdaq100`):** Existing `FLOW_GROUP_IDS` (`packages/api/src/contracts/flow.ts`)
  pairing each equity ETF and CME index future (`sp500`: `SPY` + `ES`; `nasdaq100`: `QQQ` + `NQ`,
  defined in `FLOW_GROUPS` and `FLOW_INSTRUMENTS` in `packages/api/src/flow/flow-features.ts`).
- **Iceberg order:** A large resting order split so only a small displayed size appears on the L2
  order book while refills absorb incoming market orders. Detected in Vertex from CME futures L2
  snapshots and trades by `buildFlowLiquidityHeatmap`
  (`packages/api/src/flow/flow-liquidity-heatmap-rules.ts`).
- **0DTE Gamma Exposure (GEX):** Net dealer gamma in zero-days-to-expiration options, alongside
  dealer hedging levels (gamma flip, call wall, put wall, king node, max pain), plus vanna exposure
  (`netVex`), charm exposure (`netChex`), and an optional intraday fade commentary (`fadeNote`) from
  `market-context`.
- **Dealer hedging pressure:** Estimated cumulative signed US dollar underlying notional that
  options dealers buy or sell to stay delta-neutral after customer option prints
  (`flow.hedgingPressure`, collected for `FLOW_HEDGING_SYMBOLS = ["SPY", "ES"]`). `unreadGapRanges`
  counts collector paging gaps inside the active options session.
- **Tape burst:** A second on the streamed futures tape whose trade rate exceeds the rolling
  baseline rule (`flow.tapeSpeed`, collected for `FLOW_TAPE_SYMBOLS = ["ES", "NQ"]`).
- **Breadth-90 (UVOL/DVOL):** NYSE up-volume, down-volume, advancing issues, declining issues, and
  90% upside or downside institutional thrust sessions (`breadth90.get`).
- **Rig market-context endpoint:** The optional local HTTP collector endpoint configured via
  `context.engineStatus` (`packages/api/src/server/market-context.ts`) that serves pushed `SPY` and
  `QQQ` 0DTE GEX, macro series, and news from the operator's collector host.
- **Nautilus and QuantVPS:** Nautilus is Vertex's separate execution engine on QuantVPS (the
  production execution host). Neither is touched or restarted by this read-only research feature.
- **Pillar status (`ok`, `partial`, `unavailable`):** Availability rating for each pillar. A missing
  upstream degrades only its pillar to `partial` or `unavailable` and never fails the request or
  fabricates numbers.
- **Operator session, agent viewer, and API keys:** Portal read routes require `requireOperator`.
  Because `dayTrading.snapshot` is an oRPC `GET` procedure, the read-only agent viewer
  (`isAgentViewerReadProcedure` in `packages/api/src/server/agent-viewer.ts`) can call it
  automatically. It stays session/viewer-only and is not added to `AGENT_API_KEY_READ_PROCEDURES`
  (`x-api-key`) in version 1, matching `flow.tapeSpeed` and `flow.hedgingPressure`.

## The Problem

Vertex Research already stores intraday futures L2 snapshots, iceberg detections, per-second tape
bursts, option prints, GEX levels, dealer hedging pressure (`SPY`/`ES`), NYSE UVOL/DVOL breadth,
and GICS sector breadth. Today, those signals are split across `/flow`, `/markets`, and
`/sector-rotation`. No single view organizes them around the four core intraday drivers or states
exact feed boundaries (hidden resting stop books, untagged algo fills, `QQQ`/`NQ` hedging pressure
not collected, `QQQ` ticks not collected, `ES`/`NQ` off-exchange prints not collected, and an
unconnected live NYSE `$TICK` stream) in one place.

## Goals

1. Add a **Day trading** portal route (`/day-trading`) and sidebar entry under **Markets &
   Research** next to **Flow**, preserving the `1440x900` desktop sidebar visibility budget.
2. Expose one typed, read-only oRPC contract (`dayTrading.snapshot`, `GET /day-trading/snapshot`)
   that composes existing Vertex PostgreSQL repositories and the optional rig market-context
   endpoint in parallel with strict fault isolation.
3. Display all four intraday drivers for `SPY`, `QQQ`, `ES`, and `NQ` across four intraday windows
   (`15`, `60`, `240`, `390` minutes, matching `FLOW_WINDOW_MINUTES`):
   - **Pillar 1 — Icebergs & Stops:** Active and exhausted icebergs, persistent L2 liquidity walls,
     L2 book bid/ask depth and pressure, and microstructure events (`iceberg_detected`,
     `iceberg_exhausted`, `absorption`, `stacked_imbalance`, `exhaustion`, `large_print`) queried
     directly from the paired CME future (`ES` for `sp500`, `NQ` for `nasdaq100`), anchored to the
     paired future's newest stored timestamp so closed-market sessions align across all pillars.
   - **Pillar 2 — Options Flow & 0DTE Gamma Levels:** Selected symbol's `flow.snapshot` GEX levels
     and options flow summary (collected for all four symbols), a separate `etfZeroDte` sub-object
     carrying `SPY`/`QQQ` 0DTE GEX from `fetchMarketContext` with its explicit ETF ticker (never
     mixed into `SPX`/`NDX`/futures price scales), and dealer hedging pressure notional (`SPY`/`ES`
     only; explicitly marked `not_collected` for `QQQ`/`NQ`).
   - **Pillar 3 — Price-Change Algos & Intraday Tape Regime:** Per-second futures tape speed bursts
     (`ES`/`NQ`), index-group control state (`futures.state`, `options.state`, `agreement.state`,
     session levels `sessionOpen`/`sessionHigh`/`sessionLow`/`previousClose`), order-flow delta
     ratio and VWAP displacement (from `symbol` when it collects ticks, or from `pairedFuture` `NQ`
     with `scope: "paired_future"` when `symbol === "QQQ"` because `FLOW_INSTRUMENTS.QQQ.ticks ===
     "none"`), and short-term confluence votes/factors.
   - **Pillar 4 — Program Buying / Selling & Breadth Waves:** NYSE Breadth-90 UVOL/DVOL up-volume
     share, advancing/declining issues, intraday/final session state, recent 90% thrust events,
     intraday index net drift (`flow.control.netDrift`), off-exchange institutional share and prints
     (from `SPY` for `sp500`; explicitly `not_collected` for `nasdaq100` because `QQQ` has no ticks
     and `NQ` has `offExchange: false`), daily GICS sector breadth summary (latest completed
     session), and an explicit `nyseTickFeed` status stating that live NYSE `$TICK`/`$ADD` is not
     connected.
4. Disclose every data gap explicitly: label source, freshness (`FlowFreshnessSchema`), scope
   (`symbol`, `paired_future`, `index_group`, `market_wide`), and feed limitations on each pillar.
5. Pass all repository gates: strict TypeScript, zero new DB migrations, zero JSON data files, 100%
   coverage on every new file, light/dark/system themes, WCAG AA contrast, 44x44px interactive
   targets, and responsive rendering at 375, 768, 1024, and 1440 px.

## Non-Goals

1. No order placement, paper order drafts, Nautilus arming, share positions, or risk-setting edits.
2. No new database tables, Drizzle migrations, background collector timers, or paid vendor feeds.
3. No fabricated live metrics when a feed is disconnected (such as synthetic NYSE `$TICK` readings
   or exchange-hidden stop books).
4. No QuantVPS production deployment inside this PR; deployment happens via a separate off-hours
   `Risk: service-deploy` follow-up card after merge.

## Architecture and Design Decisions

### 1. Single Aggregating oRPC Endpoint vs. Eight Parallel Browser Requests

- **Decision:** Provide one `dayTrading.snapshot` (`GET /day-trading/snapshot`) oRPC endpoint that
  runs existing server readers in parallel with `SettledRead<T>` fault isolation, matching
  `packages/api/src/server/market-regime.ts`.
- **Rationale:** The browser issues one HTTP request per refresh or symbol/window switch instead of
  eight parallel HTTP requests, receives one consistent `generatedAt` timestamp and Zod-validated
  payload, and keeps pairing and status classification inside a single pure rules module
  (`packages/api/src/day-trading-rules.ts`).
- **Failure Isolation:** Every upstream reader is wrapped in a `SettledRead<T>` helper that catches
  errors and records a short sanitized status note (never raw stack traces or upstream error text).
  A missing or failing upstream degrades only its own pillar; only authentication (`401`/`403`) or
  invalid query input (`400`) fails the HTTP request.
- **No Premature Caching:** Following `packages/api/src/server/market-regime.ts` and Stage 8 Zoom
  Out triage, `day-trading.ts` does not add in-process TTL caches, custom `FlowRepository`
  memoization proxies, or `Promise.race` DB wrappers. `fetchMarketContext` already enforces
  `LOOPBACK_STATUS_TIMEOUT_MS = 5000`, and `readSectorBreadthCalendar` accepts an optional
  `sessionCount` parameter so `dayTrading.snapshot` queries only 2 sessions instead of 65.

### 2. Reusing Existing Server Loaders and Window Alignment

- Reuse `readFlowSnapshot` and `readFlowControl` from `packages/api/src/server/flow.ts`.
- Export two thin wrapper functions over existing covered helpers in
  `packages/api/src/server/flow.ts`:
  - `readFlowTapeSpeed(repository, input, now)` calling `readFlowTapeSpeedRows` +
    `buildFlowTapeSpeed`.
  - `readFlowHedgingPressure(repository, input, now)` calling `readFlowHedgingPressureRows` +
    `buildFlowHedgingPressure`.
- Add an optional `windowEnd?: Date` parameter to `readFlowLiquidityHeatmapRows` in
  `packages/api/src/server/flow/flow-liquidity-heatmap.ts` (defaulting to `now` so
  `flow.liquidityHeatmap` is unchanged). `dayTrading.snapshot` resolves the paired future's
  `newestDataAt`-capped `windowEnd` and passes it in, eliminating closed-market / weekend tears
  between Pillar 1 and Pillars 2–4.
- Import `readFlowLiquidityHeatmapRows` and `buildFlowLiquidityHeatmapFromRows` directly from
  `./flow/flow-liquidity-heatmap.ts` inside `packages/api/src/server/day-trading.ts`.
- Export `readSectorBreadthCalendar(repository, now, sessionCount = SECTOR_BREADTH_CALENDAR_SESSIONS): Promise<SectorBreadthCalendar | null>`
  from `packages/api/src/server/sector-breadth.ts`, returning `null` when membership metadata is
  uninitialized so `sectorBreadth.calendar` throws `NOT_FOUND` on `null` while `dayTrading.snapshot`
  reports `"not_initialized"` instead of conflating it with a database failure.
- Reuse `readBreadth90` (`packages/api/src/server/breadth-90.ts`) and `fetchMarketContext`
  (`packages/api/src/server/market-context.ts`).

### 3. Canonical Symbol Dispatch and Explicit Proxy Boundaries

Every sub-read uses the canonical instrument inside `FLOW_GROUPS[FLOW_INSTRUMENTS[symbol].group]`
(`sp500` or `nasdaq100`):

| Pillar | Real Vertex Data & Canonical Symbol Routing | Explicit Feed Limitation Stated in UI |
| --- | --- | --- |
| 1. Icebergs & Stops | `pairedFuture` (`ES`/`NQ`) `readFlowLiquidityHeatmapRows(..., windowEnd)` (`icebergs`, `walls`, `currentDom`) + direct `flow.readEvents({ symbol: pairedFuture, kinds: MICROSTRUCTURE_EVENT_KINDS, from, to, limit: 25 })` + `flow.snapshot(orderFlowSymbol).orderFlow.book` | Exchanges do not publish resting stop-order books. Stop-run cues are observed from tape absorption, stacked imbalances, exhaustion prints, and resting wall sweeps. L2 depth and iceberg detection come from the paired CME future (`ES` for `sp500`, `NQ` for `nasdaq100`). |
| 2. Options Flow & 0DTE Gamma | `flow.snapshot(symbol)` (`gex` in index/futures scale + `options` flow summary collected for all 4 symbols), separate `etfZeroDte` sub-object from `fetchMarketContext` (`SPY` for `sp500`, `QQQ` for `nasdaq100`, explicitly labeled with ETF ticker), and `readFlowHedgingPressure(symbol)` for `SPY`/`ES` only | Option prints are collected for all four symbols, but dealer hedging pressure (`flow.hedgingPressure`) is computed for `SPY` and `ES` (`SPX`) only (`QQQ` and `NQ` report `not_collected`). `etfZeroDte` levels from `market-context` are in `SPY`/`QQQ` ETF prices, separate from `SPX`/`NDX`/futures GEX levels. |
| 3. Price-Change Algos & Tape | `readFlowTapeSpeed(pairedFuture)` (`ES`/`NQ` bursts), `readFlowControl(group)` (`futures.state`, `options.state`, `agreement.state`, `levels`), `flow.snapshot(orderFlowSymbol).orderFlow` (`NQ` when `symbol === "QQQ"` since `QQQ` has `ticks: "none"`), and `flow.snapshot(symbol).confluence` | Exchange feeds do not tag fills as algorithmic or human. Algorithmic pressure is proxied by per-second futures tape speed bursts, VWAP displacement, delta ratio, and futures-vs-options control agreement. For `QQQ`, tape delta and VWAP are sourced from paired `NQ`. |
| 4. Program Buying & Breadth | `readBreadth90` (NYSE UVOL/DVOL, adv/decl, 90% thrusts), `flow.control(group).netDrift`, `offExchange` from `SPY` (`flow.snapshot("SPY")` + `flow.readEvents` kind `off_exchange_print`) for `sp500` (`not_collected` for `nasdaq100`), `readSectorBreadthCalendar(..., 2)` latest completed session | Live intraday NYSE `$TICK` and `$ADD` 1-minute feeds are not connected in Vertex. Program wave context uses NYSE Breadth-90 UVOL/DVOL, intraday index net drift, `SPY` FINRA TRF off-exchange prints (`sp500` only), and daily GICS sector breadth. |

### 4. Sidebar Navigation, Route Registration, and `1440x900` Fit

- Add `/day-trading` (`label: "Day trading"`, `icon: Crosshair`) to `PORTAL_RESEARCH_NAVIGATION`
  right after `/flow`, and register `"/day-trading"` in `VERTEX_PORTAL_ROUTE_PATHS`,
  `OPERATOR_PORTAL_ROUTE_PATHS`, `apps/web/src/lib/server-session.ts` (`PORTAL_PATH_ROOTS`), and
  `apps/web/src/app/robots.ts` (`disallow`).
- Collapse the adjacent `/rotation-matrix` and `/sector-rotation` entries in
  `PORTAL_RESEARCH_NAVIGATION` under `const PORTAL_ROTATION` (`id: "rotation"`,
  `label: "Rotation"`, `icon: Orbit`) in `PORTAL_SIDEBAR_DISCLOSURES`, matching `PORTAL_STOCK_SCREENS`
  and `PORTAL_SMART_MONEY`. This keeps `Markets & Research` at 17 visible rows on `/day-trading`,
  `/flow`, and `/markets` at `1440x900`.
- Verify `1440x900` sidebar non-clipping on `/day-trading`, `/rotation-matrix`, and
  `/sector-rotation` (where `PORTAL_ROTATION` auto-opens).

### 5. User Experience, Controls, and Error Handling

- **Top bar:** `PageHeader` with title `Day trading`, short description, live status `StatusBadge`,
  and `Refresh` `<Button>` (shadcn 44x44px hit box per `MASTER.md`).
- **Controls row:** Symbol toggle `<Button aria-pressed>` controls (`SPY`, `QQQ`, `ES`, `NQ`),
  window toggle `<Button aria-pressed>` controls (`15m`, `1h`, `4h`, `Full session`), 60-second
  auto-refresh, and `<Button asChild>` deep links to `/flow` and `/markets`.
- **Request safety:** Rapid symbol/window switches use a monotonic request sequence + `AbortController`
  so stale responses never overwrite newer selections. Polling pauses while the tab is hidden or a
  request is in flight, resumes on visibility change, and halts automatically on `401` (session
  expired) or `403` (operator access required) until the user signs in or clicks Retry.
- **Collapsible summary strip:** `<details open>` panel showing the 4 pillar status badges,
  paired instruments, window anchor timestamp, and overall pillar readiness counts (`PortalShell`
  already renders `PORTAL_RESEARCH_NOTICE`, so the strip does not duplicate that banner).
- **4-Pillar Grid:** 2-column grid on desktop (`lg:grid-cols-2`), 1-column stack on mobile and
  tablet. Each pillar uses `@darkfactory/ui` `Panel`, `StatusBadge`, and `Table` (which includes
  its own horizontal scroll container), semantic shadcn tokens only, outline Lucide icons, and
  reserved-height skeletons during initial load.

## Alternatives Considered

1. **Client-side fan-out calling all eight procedures (`flow.snapshot`, `flow.control`,
   `flow.tapeSpeed`, `flow.hedgingPressure`, `flow.liquidityHeatmap`, `breadth90.get`,
   `marketContext.get`, `sectorBreadth.calendar`) directly from the browser.**
   - Rejected because it triggers eight parallel HTTP requests per symbol/window switch, duplicates
     canonical pairing and status-classification logic in React, and complicates contract testing.
   - Trade-off acknowledged: server-side aggregation couples response completion to the slowest
     settled reader (bounded by `LOOPBACK_STATUS_TIMEOUT_MS = 5000` for `marketContext` and indexed
     local Postgres reads for the other readers).
2. **Adding Day Trading as a sub-tab inside `/flow` instead of a top-level `/day-trading` route.**
   - Rejected on scope and UX grounds: `/flow` already renders 10+ flow-collector panels and does
     not own Breadth-90, rig `marketContext`, or GICS sector breadth. Mixing market-wide breadth
     and multi-pillar synthesis into `/flow` would overload an already tall page and hide intraday
     breadth behind a flow sub-tab.
3. **Building new live `$TICK` or MBO stop-book collectors in this change.**
   - Rejected as out of scope and new collector infrastructure; Vertex already stores intraday
     flow, L2 icebergs, tape bursts, GEX, hedging pressure, and Breadth-90 in PostgreSQL, so
     version 1 surfaces existing live data and discloses unconnected feeds directly.

## Risks and Mitigations

| Risk | Mitigation |
| --- | --- |
| Adding `/day-trading` clips desktop sidebar at `1440x900` | Collapse `/rotation-matrix` + `/sector-rotation` into `PORTAL_ROTATION`, keeping visible row count at 17; verify `/day-trading`, `/rotation-matrix`, and `/sector-rotation` at `1440x900`. |
| One upstream (`marketContext`, `breadth90`, `sectorBreadth`, or `flow`) is offline or unconfigured | Wrap every loader in fault-isolated `SettledRead<T>`; degrade only affected pillar(s), never 500. |
| Price-scale mismatch between `marketContext` (`SPY`/`QQQ`) and `flow.snapshot.gex` (`SPX`/`NDX`) | Isolate `marketContext` 0DTE under `etfZeroDte` with its explicit `ticker` (`SPY` or `QQQ`). |
| Closed-market tear between `now`-anchored heatmap and `newestDataAt`-anchored readers | Pass resolved `newestDataAt`-capped `windowEnd` into `readFlowLiquidityHeatmapRows`. |
| Rapid switching or expired session during 60s auto-refresh | Guard requests with `AbortController` + sequence counter; stop polling on `401` or `403`. |
| Coverage drops below 100% on new or edited files | Keep pure logic in `day-trading-rules.ts` and `view-model.ts`, inject test seams, and run full coverage verification. |

## Detailed Implementation Plan

### Step 1: Contract and Pure Rules (`packages/api`)

1. Create `packages/api/src/contracts/day-trading.ts`:
   - Constants:
     - `DAY_TRADING_VERSION = "day-trading-snapshot.v1"`
     - `DAY_TRADING_SYMBOLS = FLOW_SYMBOLS` (`["SPY", "ES", "QQQ", "NQ"]`)
     - `DAY_TRADING_WINDOWS = [15, 60, 240, 390] as const`
     - `DAY_TRADING_PILLAR_STATUSES = ["ok", "partial", "unavailable"] as const`
     - `DAY_TRADING_SUBFEED_STATUSES = ["ok", "empty", "not_collected", "not_initialized", "unavailable"] as const`
     - `DAY_TRADING_SCOPES = ["symbol", "paired_future", "index_group", "market_wide"] as const`
     - `DAY_TRADING_MICROSTRUCTURE_KINDS = ["iceberg_detected", "iceberg_exhausted", "absorption", "stacked_imbalance", "exhaustion", "large_print"] as const`
     - `DAY_TRADING_RESEARCH_NOTE = "Research context only. No orders, no share positions, no arming, and no risk changes. Any trade structure uses defined-risk options only."`
   - Error map `DAY_TRADING_API_ERRORS`: `{ BAD_REQUEST: { status: 400, message: "Invalid day-trading request" }, UNAUTHORIZED: { status: 401, message: "Authentication required" }, FORBIDDEN: { status: 403, message: "Operator access required" } }` (matching `MARKET_REGIME_API_ERRORS`).
   - Input schema `DayTradingSnapshotInputSchema` (strict):
     - `symbol: z.enum(DAY_TRADING_SYMBOLS).default("SPY")`
     - `minutes: z.coerce.number().int().min(15).max(390).default(60)`
   - Output schema `DayTradingSnapshotSchema` (strict):
     - Top-level: `schemaVersion: z.literal(DAY_TRADING_VERSION)`, `generatedAt: z.iso.datetime()`,
       `symbol: z.enum(DAY_TRADING_SYMBOLS)`, `group: z.enum(FLOW_GROUP_IDS)`,
       `pairedFuture: z.enum(FLOW_TAPE_SYMBOLS)`, `pairedEtf: z.enum(["SPY", "QQQ"])`,
       `minutes: z.number().int().min(15).max(390)`, `windowStart: z.iso.datetime()`,
       `windowEnd: z.iso.datetime()`, `researchOnlyNote: z.literal(DAY_TRADING_RESEARCH_NOTE)`
     - `summary` (strict): `readyPillars: z.number().int().min(0).max(4)`,
       `partialPillars: z.number().int().min(0).max(4)`,
       `unavailablePillars: z.number().int().min(0).max(4)`
     - `icebergsAndStops` (strict):
       - `status: z.enum(DAY_TRADING_PILLAR_STATUSES)`, `scope: z.literal("paired_future")`,
         `pairedFuture: z.enum(FLOW_TAPE_SYMBOLS)`, `sourceLabel: z.string().max(120)`,
         `limitationNote: z.string().max(400)`, `depthFreshness: FlowFreshnessSchema.nullable()`
       - `activeIcebergs: z.array(FlowLiquidityHeatmapIcebergSchema).max(20)`
       - `exhaustedIcebergs: z.array(FlowLiquidityHeatmapIcebergSchema).max(20)`
       - `topWalls: z.array(FlowLiquidityHeatmapWallSchema).max(12)`
       - `book: FlowBookSchema.nullable()` (sourced from `flow.snapshot(orderFlowSymbol).orderFlow.book`)
       - `recentEvents: z.array(FlowSnapshotEventSchema).max(25)` (from `flow.readEvents` on `pairedFuture`)
       - `stopBook: z.object({ status: z.literal("exchange_hidden"), note: z.string().max(300) }).strict()`
     - `optionsAndGamma` (strict):
       - `status: z.enum(DAY_TRADING_PILLAR_STATUSES)`, `scope: z.enum(["symbol", "index_group"])`,
         `optionsTicker: z.enum(FLOW_INDEX_OPTION_TICKERS)`, `sourceLabel: z.string().max(120)`,
         `limitationNote: z.string().max(400)`, `gexFreshness: FlowFreshnessSchema.nullable()`,
         `optionsFreshness: FlowFreshnessSchema.nullable()`
       - `gex: FlowGexSchema.nullable()` (from `flow.snapshot(symbol).gex`)
       - `etfZeroDte`: nullable strict object `{ ticker: z.enum(["SPY", "QQQ"]), asOf: z.iso.datetime().nullable(), stale: z.boolean(), spot: z.number().nullable(), netVex: z.number().nullable(), netChex: z.number().nullable(), fadeNote: z.string().max(200).nullable(), zeroDte: GexZeroDteSchema.nullable() }`
       - `optionsFlow: FlowOptionsSummarySchema.nullable()` (from `flow.snapshot(symbol).optionsFlow`)
       - `hedgingPressure`: strict object `{ status: z.enum(DAY_TRADING_SUBFEED_STATUSES), reason: z.string().max(240).nullable(), session: z.string().max(10).nullable(), netNotional: z.number().nullable(), callNotional: z.number().nullable(), putNotional: z.number().nullable(), grossNotional: z.number().nullable(), signedPrints: z.number().int().nonnegative(), unreadGapRanges: z.number().int().nonnegative(), asOf: z.iso.datetime().nullable() }`
     - `algosAndTape` (strict):
       - `status: z.enum(DAY_TRADING_PILLAR_STATUSES)`, `scope: z.enum(["symbol", "paired_future", "index_group"])`,
         `pairedFuture: z.enum(FLOW_TAPE_SYMBOLS)`, `orderFlowSymbol: z.enum(DAY_TRADING_SYMBOLS)`,
         `sourceLabel: z.string().max(120)`, `limitationNote: z.string().max(400)`,
         `tapeFreshness: FlowFreshnessSchema.nullable()`
       - `tapeSpeed`: strict object `{ status: z.enum(DAY_TRADING_SUBFEED_STATUSES), contract: z.string().max(20).nullable(), coveredSeconds: z.number().int().nonnegative(), evaluatedSeconds: z.number().int().nonnegative(), burstCount: z.number().int().nonnegative(), recentBursts: z.array(FlowTapeSpeedBurstSchema).max(8) }`
       - `control`: nullable strict object `{ futuresState: z.enum(FLOW_CONTROL_STATES), optionsState: z.enum(FLOW_CONTROL_STATES), agreementState: z.enum(FLOW_AGREEMENT_STATES), sessionOpen: z.boolean(), sessionEvent: z.enum(FLOW_SESSION_EVENTS).nullable(), levels: FlowSessionLevelsSchema.nullable() }`
       - `orderFlow`: nullable strict object `{ volume: z.number().nonnegative(), delta: z.number().finite(), deltaRatio: z.number().finite().nullable(), lastPrice: z.number().finite().nullable(), vwap: z.number().finite().nullable(), vwapDisplacementPct: z.number().finite().nullable(), largePrints: z.number().int().nonnegative() }`
       - `confluence: FlowConfluenceSchema.nullable()` (from `flow.snapshot(symbol).confluence`)
     - `programAndBreadth` (strict):
       - `status: z.enum(DAY_TRADING_PILLAR_STATUSES)`, `scope: z.literal("market_wide")`,
         `sourceLabel: z.string().max(120)`, `limitationNote: z.string().max(400)`,
         `asOf: z.iso.datetime().nullable()`
       - `breadth90`: strict object `{ status: z.enum(DAY_TRADING_SUBFEED_STATUSES), state: z.string().max(32).nullable(), sessionDate: z.string().max(10).nullable(), final: z.boolean().nullable(), sourceAsOf: z.string().max(64).nullable(), uvol: z.number().nullable(), dvol: z.number().nullable(), upPct: z.number().nullable(), adv: z.number().int().nullable(), decl: z.number().int().nullable(), advPct: z.number().nullable(), recentEvents: z.array(z.object({ kind: z.string().max(32), date: z.string().max(10), tier: z.string().max(32), detail: z.string().max(200) }).strict()).max(5) }`
       - `netDrift`: nullable strict object `{ ticker: z.string().max(16), callMinusPutUsd: z.number().finite(), netCallPremiumUsd: z.number().finite(), netPutPremiumUsd: z.number().finite() }`
       - `offExchange`: strict object `{ status: z.enum(DAY_TRADING_SUBFEED_STATUSES), symbol: z.enum(["SPY", "QQQ"]), share: z.number().finite().nullable(), recentPrints: z.array(FlowSnapshotEventSchema).max(6) }`
       - `sectorBreadth`: strict object `{ status: z.enum(DAY_TRADING_SUBFEED_STATUSES), asOf: z.string().max(10).nullable(), freshness: z.string().max(24).nullable(), sectorsAboveHalf: z.number().int().min(0).max(11), totalSectors: z.number().int().min(0).max(11), avgAbove20dPct: z.number().nullable(), leader: z.object({ symbol: z.string().max(16), name: z.string().max(80), pct: z.number().int().min(0).max(100) }).strict().nullable(), laggard: z.object({ symbol: z.string().max(16), name: z.string().max(80), pct: z.number().int().min(0).max(100) }).strict().nullable() }`
       - `nyseTickFeed`: strict object `{ status: z.literal("unavailable"), note: z.string().max(300) }`
   - Procedure `dayTradingContract = { snapshot }` (`GET /day-trading/snapshot`,
     `operationId: "dayTrading.snapshot"`, `tags: ["Day trading"]`, `DAY_TRADING_API_ERRORS`).

2. Create `packages/api/src/day-trading-rules.ts` with exact deterministic rules:
   - **Pillar status decision table:**
     - **Pillar 1 (`icebergsAndStops`):** `unavailable` if both heatmap read failed/missing AND book/events are unavailable; `ok` if heatmap succeeded (with `depthFreshness` state `"fresh"` or `"closed"`) AND microstructure events read succeeded; `partial` otherwise (e.g., heatmap missing or stale while events/book exist, or vice versa).
     - **Pillar 2 (`optionsAndGamma`):** `unavailable` if `flow.snapshot` failed AND `marketContext` is missing; `ok` if `gex !== null` (which implies `optionsFlow !== null` on `FlowSnapshotSchema`) AND (for `SPY`/`ES` `hedgingPressure.status === "ok"` or `"empty"`; for `QQQ`/`NQ` `hedgingPressure.status === "not_collected"` does NOT downgrade Pillar 2 because hedging pressure is intentionally unsupported for `QQQ`/`NQ`); `partial` otherwise.
     - **Pillar 3 (`algosAndTape`):** `unavailable` if `tapeSpeed`, `control`, and `orderFlow` all failed/missing; `ok` if `tapeSpeed.status === "ok"` AND `control !== null` AND `orderFlow !== null`; `partial` otherwise.
     - **Pillar 4 (`programAndBreadth`):** `nyseTickFeed` is always `"unavailable"` and is an architectural feed notice, never a downgrade trigger by itself; Pillar 4 is `unavailable` if `breadth90`, `netDrift`, `offExchange`, and `sectorBreadth` are all unavailable/missing; `ok` if `breadth90.status === "ok"` AND (`netDrift !== null` or `sectorBreadth.status === "ok"`); `partial` otherwise.
   - **VWAP displacement %:** When `lastPrice !== null && vwap !== null && vwap > 0`, compute
     `Math.round(((lastPrice - vwap) / vwap) * 100 * 1000) / 1000` (signed percentage rounded to 3
     decimal places); otherwise `null`.
   - **Sector breadth aggregation:** Pick the latest session index where all 11 sectors have
     `status === "ok"` (`calendar.asOf`); if `calendar.asOf === null`, fall back to the newest
     session having at least one `"ok"` cell (or status `"empty"` if none). Count `sectorsAboveHalf`
     using `value >= 50`. Compute `avgAbove20dPct` rounded to 1 decimal place. Tie-break `leader`
     (highest `value`) and `laggard` (lowest `value`) alphabetically by `symbol`.
   - **Summary counts:** Count how many of the 4 pillars have status `"ok"`, `"partial"`, and
     `"unavailable"`.

3. Register `dayTrading: dayTradingContract` in `packages/api/src/contract.ts` and export from
   `packages/api/src/index.ts`.
4. Add unit tests in `packages/api/src/contracts/day-trading.test.ts` (query string coercion on
   `minutes`, bounds rejection `<15` / `>390`, default values, strict unknown-key rejection) and
   `packages/api/src/day-trading-rules.test.ts` (all 4 symbols `SPY`/`QQQ`/`ES`/`NQ`, all pillar
   status transitions `ok`/`partial`/`unavailable`, VWAP displacement positive/negative/zero-guard,
   sector breadth fallback + tie-breaking, `etfZeroDte` scale separation, closed-market window
   anchor).

### Step 2: Server Handler and OpenAPI (`packages/api`)

1. Export `readFlowTapeSpeed` and `readFlowHedgingPressure` from `packages/api/src/server/flow.ts`.
2. Add optional `windowEnd?: Date` parameter to `readFlowLiquidityHeatmapRows` in
   `packages/api/src/server/flow/flow-liquidity-heatmap.ts` (defaulting to `now`), and add a unit
   test in `packages/api/src/server/flow/flow-liquidity-heatmap.test.ts`.
3. Extract and export `readSectorBreadthCalendar(repository, now, sessionCount = SECTOR_BREADTH_CALENDAR_SESSIONS): Promise<SectorBreadthCalendar | null>`
   from `packages/api/src/server/sector-breadth.ts` (updating `sectorBreadth.calendar` to call it
   and throw `failures.NOT_FOUND()` on `null`).
4. Create `packages/api/src/server/day-trading.ts`:
   - `setDayTradingOptionsForTesting(options)` seam (`clock`, `marketContext` loopback options).
   - Resolve `group = FLOW_INSTRUMENTS[input.symbol].group`, `pairedFuture = FLOW_GROUPS[group].future`,
     `pairedEtf = FLOW_GROUPS[group].etf`, `orderFlowSymbol = FLOW_INSTRUMENTS[input.symbol].ticks === "none" ? pairedFuture : input.symbol`.
   - Resolve `windowEnd` from `pairedFuture`'s `newestDataAt` (capped at `now`), then run settled
     parallel loaders:
     - `readFlowSnapshot(flow, { symbol: input.symbol, minutes: input.minutes }, now)`
     - If `orderFlowSymbol !== input.symbol`, `readFlowSnapshot(flow, { symbol: orderFlowSymbol, minutes: input.minutes }, now)` (reuses `symbol` snapshot otherwise)
     - `readFlowLiquidityHeatmapRows(flow, { symbol: pairedFuture, minutes: input.minutes }, now, windowEnd)` -> `buildFlowLiquidityHeatmapFromRows`
     - `flow.readEvents({ symbol: pairedFuture, kinds: [...DAY_TRADING_MICROSTRUCTURE_KINDS], from: windowStart, to: windowEnd, limit: 25 })`
     - `readFlowControl({ flow, openbb: context.repositories.openbb, researchStudies: context.repositories.researchStudies }, { group }, now)`
     - `readFlowTapeSpeed(flow, { symbol: pairedFuture, minutes: input.minutes }, now)`
     - If `input.symbol === "SPY" || input.symbol === "ES"`, `readFlowHedgingPressure(flow, { symbol: input.symbol }, now)`
     - If `group === "sp500"`, `SPY` off-exchange prints via `flow.readEvents({ symbol: "SPY", kinds: ["off_exchange_print"], from: windowStart, to: windowEnd, limit: 6 })` (and `SPY` `offExchangeShare` from `symbol === "SPY"` snapshot or `readFlowSnapshot("SPY")`)
     - `fetchMarketContext(context.engineStatus, { ...options.marketContext, now: () => now })` when `context.engineStatus` is present
     - `readBreadth90(context.repositories.breadth90)` when configured
     - `readSectorBreadthCalendar(context.repositories.sectorBreadth, now, 2)` when configured
   - Validate assembled snapshot via `DayTradingSnapshotSchema.parse(...)`.
5. Register `dayTrading: dayTradingRouter` in `packages/api/src/server/router.ts`.
6. Add unit tests in `packages/api/src/day-trading-server.test.ts` covering operator auth (401/403),
   `isAgentViewerReadProcedure(["dayTrading", "snapshot"]) === true`, all 4 symbols (`SPY`, `ES`,
   `QQQ`, `NQ`), full data, partial failures, unconfigured repositories, and `sectorBreadth === null`
   (100% coverage).
7. Regenerate `packages/api/openapi.json` via `bun run openapi:generate` and verify `bun run openapi:check`.

### Step 3: Navigation, Portal Route, and UI (`apps/web`)

1. Update `apps/web/src/lib/navigation.ts`:
   - Import `Crosshair` from `lucide-react`.
   - Add `{ href: "/day-trading", icon: Crosshair, label: "Day trading" }` to
     `PORTAL_RESEARCH_NAVIGATION` right after `/flow`.
   - Add `const PORTAL_ROTATION: NavigationDisclosure` (`id: "rotation"`, `label: "Rotation"`,
     `icon: Orbit`, `hrefs: ["/rotation-matrix", "/sector-rotation"]`) and include it in
     `PORTAL_SIDEBAR_DISCLOSURES`.
   - Add `"/day-trading"` to `VERTEX_PORTAL_ROUTE_PATHS` and `OPERATOR_PORTAL_ROUTE_PATHS`.
2. Add `"/day-trading"` to `PORTAL_PATH_ROOTS` in `apps/web/src/lib/server-session.ts` and
   `disallow` in `apps/web/src/app/robots.ts`.
3. Update route & sidebar tests in `apps/web/src/app-foundation.test.ts`,
   `apps/web/src/app/(portal)/layout.test.ts`, and `apps/web/src/components/portal-shell.test.tsx`
   (adding `PORTAL_ROTATION` collapsed/auto-open assertion).
4. Create `apps/web/src/features/day-trading/view-model.ts` + `view-model.test.ts`:
   - Reuse currency, percentage, signed-delta, price, and New York timestamp formatters from
     `apps/web/src/features/flow/format.ts`.
   - Export `DAY_TRADING_REFRESH_MS = 60_000`, `DAY_TRADING_DEFAULT_SYMBOL = "SPY"`,
     `DAY_TRADING_DEFAULT_WINDOW = 60`, window labels (`15 -> "15m"`, `60 -> "1h"`, `240 -> "4h"`,
     `390 -> "Full session"`), group labels (`sp500 -> "S&P 500 (SPY / ES)"`, `nasdaq100 -> "Nasdaq 100 (QQQ / NQ)"`),
    `pillarStatusBadge(status)` (`ok -> { label: "Live", tone: "success" }`, `partial -> { label: "Partial", tone: "warning" }`,
    `unavailable -> { label: "Unavailable", tone: "destructive" }`), and `overallStatusBadge(snapshot, loading, error)`.
5. Create `apps/web/src/components/portal/day-trading/day-trading-pillar-panels.tsx` +
   `day-trading-pillar-panels.test.tsx`:
   - Four presentational panels (`IcebergsStopsPanel`, `OptionsGammaPanel`, `AlgosTapePanel`,
     `ProgramBreadthPanel`) using `@darkfactory/ui` primitives and semantic tokens, rendering
     metrics, tables, freshness badges, scope tags, and explicit feed-limitation notes.
6. Create `apps/web/src/components/portal/day-trading/day-trading-workspace.tsx` +
   `day-trading-workspace.test.tsx`:
   - `DayTradingGateway` seam (default `createApiClient()`), symbol/window `<Button aria-pressed>`
     controls, `Refresh` button, `<Button asChild>` links to `/flow` and `/markets`, collapsible
     `<details open>` summary strip, `AbortController` + sequence counter for rapid switching,
     60-second auto-refresh paused while hidden and halted on `401`/`403` (checking `status === 401`
     or `status === 403` via `describeApiFailure` / error status), `OperatorAccessRequired` on `403`,
     reserved-height loading skeletons (`h-28` summary + four `h-72` cards), and retry panel on error.
7. Create `apps/web/src/app/(portal)/day-trading/page.tsx`, `loading.tsx`, `error.tsx`, and
   `route-files.test.tsx`.

### Step 4: Verification

1. Run focused Vitest unit, contract, and component tests with 100% coverage on every new file and
   no regression in `scripts/ci/coverage-baseline.json`.
2. Run `bun run openapi:generate && bun run verify:prepush`.
3. Run headless browser verification on local dev/preview server in dark and light themes at
   `1440x900` and `375x812`, confirming zero console errors, zero horizontal overflow, and zero
   clipped sidebar items on `/day-trading`, `/rotation-matrix`, and `/sector-rotation`.
4. Write the post-implementation drift report at
   `docs/vertex-rebuild/designs/vertex-day-trading-tab/2026-12-16_DRIFT_REPORT.md` and run
   fresh-context diff review on exact HEAD before merging.
