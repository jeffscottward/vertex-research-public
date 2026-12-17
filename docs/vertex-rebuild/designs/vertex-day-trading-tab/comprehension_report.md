# Stage 6: Comprehension Test Report

- **Target:** `docs/vertex-rebuild/designs/vertex-day-trading-tab/design.md` (`FeatureRange` 1–211, `DetailedRange` 212–335)
- **Reviewer:** `egm-comprehension` (zero external context)

## Paraphrase

### What this proposes

This document proposes adding a read-only `/day-trading` portal page and sidebar entry in Vertex Research that unifies four intraday market drivers—Icebergs & Stops, Options Flow & 0DTE Gamma Levels, Price-Change Algos & Intraday Tape Regime, and Program Buying/Selling & Institutional Breadth Waves—for `SPY`, `QQQ`, `ES`, and `NQ` across four intraday windows (`15`, `60`, `180`, and `390` minutes). On the backend, it introduces a single fault-isolated oRPC `GET /day-trading/snapshot` endpoint (`dayTrading.snapshot`) and a pure rules module (`day-trading-rules.ts`) that aggregate existing PostgreSQL repository readers and an optional rig market-context endpoint without adding new database tables, migrations, or order-execution capabilities. Each pillar surfaces its availability status (`ok`, `partial`, `unavailable`), pairing scope, freshness, and explicit feed-limitation notes (such as hidden resting stop books, untagged algo fills, missing `QQQ`/`NQ` hedging pressure, and an unconnected NYSE `$TICK`/`$ADD` stream). To preserve the 1440x900 desktop sidebar height budget, it also collapses `/rotation-matrix` and `/sector-rotation` into a new `Rotation` sidebar disclosure.

### How the existing system works, per this document

Vertex Research is a Next.js (`apps/web`) and oRPC (`packages/api`) application backed by PostgreSQL that already collects intraday futures L2 order books, iceberg detections, per-second tape bursts, options sweeps, GEX levels, dealer hedging pressure (`SPY`/`ES` only), NYSE Breadth-90 UVOL/DVOL data, and GICS sector breadth, alongside an optional rig `marketContext` endpoint. Currently, these signals are split across `/flow`, `/markets`, and `/sector-rotation` and served by separate server readers (`readFlowSnapshot`, `readFlowControl`, `readFlowLiquidityHeatmapRows`, `readBreadth90`, `fetchMarketContext`, etc.). Portal read routes require an operator session (`requireOperator`), and oRPC `GET` procedures are automatically accessible to a read-only agent viewer (`isAgentViewerReadProcedure`). The desktop sidebar under `Markets & Research` currently renders 17 visible rows (19 items with 2 collapsed pairs), enforced by an accessibility test that verifies no sidebar links clip at `1440x900`.

## Findings

1. **[Major] Pillar status & feed status rules unspecified** (lines 50–52, 118, 218, 273): Define deterministic decision rules for `ok` vs `partial` vs `unavailable` and freshness thresholds.
2. **[Major] Undefined project-specific term "rig"** (lines 15, 76, 129, 200): Define what "rig" (the local market-context collector endpoint configured via `context.engineStatus`) means in `Terms`.
3. **[Major] Undefined workflow tools in Step 4** (lines 326–335): Define or remove session-only jargon (`JEV`, `pr-visual`, `fm receipt`, etc.) from the engineering design doc.
4. **[Nit] Infrastructure/workflow terms** (lines 99, 104, 194, 333): Briefly define `Nautilus` (execution engine) and `QuantVPS` (production host).
5. **[Nit] Contract field definitions** (lines 142, 236, 239, 266): Briefly define `netVex` (vanna exposure), `netChex` (charm exposure), `fadeNote`, and `unreadGapRanges`.
