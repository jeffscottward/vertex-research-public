# Consolidated EGM Review Report

- **Target:** `docs/vertex-rebuild/designs/vertex-day-trading-tab/design.md`
- **Preset:** Consolidated report with all review rubrics (Stages 5, 6, 7, 8, 9)
- **Date:** 2026-12-16

## Prioritized Action Items

### Blockers

- **B1 — Accurate feed capabilities & canonical group routing** (`egm-zoom-out` S5#1, `egm-inventive-catalyst` S5#1, `egm-design` S7#1, `egm-zoom-out` S8#1): `QQQ`/`NQ` collect option prints (`FLOW_HEDGING_SYMBOLS` is SPY/ES only); `QQQ` has `ticks: "none"` (route Pillar 3 `orderFlow` to paired `NQ` with `scope: "paired_future"`); `ES`/`NQ` have `offExchange: false` (route Pillar 4 `offExchange` to `SPY` for `sp500`, `not_collected` for `nasdaq100`); query Pillar 1 microstructure events directly via `repository.readEvents` on `pairedFuture`.
- **B2 — Separate `etfZeroDte` (`SPY`/`QQQ`) from `flow.snapshot.gex` (`SPX`/`NDX`/futures scale)** (`egm-zoom-out` S5#1, `egm-inventive-catalyst` S5#2, `egm-design` S7#4, `egm-zoom-out` S8#1): Prevent 10x–40x price scale collisions on `ES`/`NQ`.
- **B3 — Query coercion & `min(15)` domain on `minutes` input** (`egm-implementation-readiness` S9#1): Use `z.coerce.number().int().min(15).max(390).default(60)` and presets `[15, 60, 240, 390]`.
- **B4 — Align `FlowSessionLevelsSchema`, `FlowControlSchema`, `FlowConfluenceSchema`, and full `.strict()` contract schemas** (`egm-implementation-readiness` S9#2, S9#3): Remove nonexistent `orh`/`orl`, `control.state`, `neutralVotes`; pin exact types, nullability, `.max(...)` bounds, and `FLOW_GROUP_IDS`.
- **B5 — Pin deterministic rules in `day-trading-rules.ts`** (`egm-comprehension` S6#1, `egm-implementation-readiness` S9#4): Exact pillar status decision table, VWAP displacement % formula, DOM/book source, sector breadth fallback & tie-breaking, and summary counts.
- **B6 — Align Pillar 1 liquidity heatmap window anchor with `newestDataAt`** (`egm-inventive-catalyst` S5#3, `egm-design` S7#2, `egm-zoom-out` S8#1): Add optional `windowEnd?: Date` to `readFlowLiquidityHeatmapRows` (default `now`) so Pillar 1 aligns with closed-market stored sessions.

### Majors

- **M1 — Reject stateful TTL caches, `FlowRepository` memoization proxy, and custom `Promise.race` DB timeouts; add `sessionCount` to `readSectorBreadthCalendar`** (`egm-zoom-out` S5#2, `egm-inventive-catalyst` S5#4, `egm-design` S7#3, `egm-zoom-out` S8#2).
- **M2 — Reuse existing primitives (`FLOW_GROUP_IDS`, `FLOW_FRESHNESS_STATES`, `features/flow/format.ts`, existing flow schemas) and trim duplicated summary/banner copy** (`egm-zoom-out` S5#3, S5#4, `egm-inventive-catalyst` S5#5, `egm-zoom-out` S8#3).
- **M3 — `DAY_TRADING_API_ERRORS` minimal error map (`BAD_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`)** (`egm-zoom-out` S5#5, `egm-implementation-readiness` S9#5).
- **M4 — `readSectorBreadthCalendar` returns `Promise<SectorBreadthCalendar | null>` when uninitialized** (`egm-design` S7#5, `egm-implementation-readiness` S9#6).
- **M5 — Complete loader wiring (`readFlowControl` repos, `readFlowLiquidityHeatmapRows` import path, `packages/api/openapi.json` target) & UI error/cancellation/401/403 polling stop** (`egm-design` S7#6, S7#7, `egm-implementation-readiness` S9#7, S9#8, `egm-codebase-details` S9#1).
- **M6 — Fix 7-vs-8 endpoint count, remove unlinked owner attribution in Alternative 2, define terms (`rig`, `Nautilus`, `QuantVPS`), and remove session-only jargon from Step 4** (`egm-comprehension` S6#2, S6#3, `egm-design` S7#8, `egm-structural` S7#1, S7#2, `egm-style` S7#1, S7#2, `egm-zoom-out` S8#4).

### Nits

- **N1 — Plain-English style polish & minor schema/test clarifications** (`egm-comprehension` S6#4–#5, `egm-design` S7#9–#11, `egm-structural` S7#3–#4, `egm-style` S7#3–#7, `egm-implementation-readiness` S9#9–#11, `egm-codebase-details` S9#2–#3).

## Traceability Matrix

| Consolidated ID | Source Findings |
| --- | --- |
| B1 | S5-ZO#1, S5-IC#1, S7-Des#1, S8-ZO#1 |
| B2 | S5-ZO#1, S5-IC#2, S7-Des#4, S8-ZO#1 |
| B3 | S9-IR#1 |
| B4 | S9-IR#2, S9-IR#3 |
| B5 | S6-Comp#1, S9-IR#4 |
| B6 | S5-IC#3, S7-Des#2, S8-ZO#1 |
| M1 | S5-ZO#2, S5-IC#4, S7-Des#3, S8-ZO#2 |
| M2 | S5-ZO#3, S5-ZO#4, S5-IC#5, S8-ZO#3 |
| M3 | S5-ZO#5, S9-IR#5 |
| M4 | S7-Des#5, S9-IR#6 |
| M5 | S7-Des#6, S7-Des#7, S9-IR#7, S9-IR#8, S9-CD#1 |
| M6 | S6-Comp#2, S6-Comp#3, S7-Des#8, S7-Str#1, S7-Str#2, S7-Sty#1, S7-Sty#2, S8-ZO#4 |
| N1 | S6-Comp#4–5, S7-Des#9–11, S7-Str#3–4, S7-Sty#3–7, S9-IR#9–11, S9-CD#2–3 |
