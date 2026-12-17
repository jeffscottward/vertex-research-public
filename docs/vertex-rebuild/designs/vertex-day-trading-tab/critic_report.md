# Stage 7: Critic Review Report

- **Target:** `docs/vertex-rebuild/designs/vertex-day-trading-tab/design.md` (`FeatureRange` 1–211; Style also audited 212–335)
- **Reviewers:** `egm-design`, `egm-structural`, `egm-style`

## egm-design Findings

1. **[Blocker] Factual misstatements of Vertex feed capabilities** (lines 61, 75–86, 144–146): `QQQ` and `NQ` DO collect option prints (`FLOW_INSTRUMENTS.*.sources` includes `"options"`). Only `FLOW_HEDGING_SYMBOLS` (`["SPY", "ES"]`) is restricted to SPY/ES. Conversely, `QQQ` has `ticks: "none"` and `ES`/`NQ` have `offExchange: false` (`FLOW_OFF_EXCHANGE_SYMBOLS = ["SPY"]`).
2. **[Blocker] Closed-market / lag window tear between `readFlowLiquidityHeatmapRows` and other flow loaders** (lines 70–73, 122–129, 143): `readFlowLiquidityHeatmapRows` hardcodes `windowEnd = now`, whereas `readFlowSnapshot`, `readFlowTapeSpeed`, and `readFlowControl` anchor to newest stored data.
3. **[Blocker] Unmitigated DB query fan-out, 200k-row CPU fold, duplicate queries, and head-of-line latency on 60s polling** (lines 105–134, 167–168, 186–191, 202–210): Add request-scoped FlowRepository memoization, short-TTL caching for window-independent full-session loaders, and per-loader timeouts.
4. **[Major] Underspecified symbol-to-loader dispatch, price-scale mismatch, and invented `indexGroup` IDs** (lines 30–33, 70–86, 143–146): Reuse `FLOW_GROUP_IDS = ["sp500", "nasdaq100"]`, separate `etfZeroDte` (`SPY`/`QQQ` scale) from `SPX`/`NDX` GEX, and document exact per-symbol routing.
5. **[Major] `readSectorBreadthCalendar` `NOT_FOUND` vs storage failure ambiguity** (lines 114–118, 130–132, 207): Return `Promise<SectorBreadthCalendar | null>` when uninitialized instead of throwing `NOT_FOUND`.
6. **[Major] Incomplete portal route/RBAC wiring and unchecked open-disclosure sidebar height at `1440x900`** (lines 148–159, 206): Explicitly include `VERTEX_PORTAL_ROUTE_PATHS` and `OPERATOR_PORTAL_ROUTE_PATHS` in Section 4, and verify `1440x900` clipping on `/day-trading`, `/rotation-matrix`, and `/sector-rotation`.
7. **[Major] Missing in-flight request cancellation and 401 expiry handling on 60s auto-refresh** (lines 165–168, 180–182): Guard rapid symbol/window switches with request-sequence / `AbortController` and stop polling on 401 or 403.
8. **[Major] Alternatives Rule violation (unlinked owner attribution in Alternative 2)** (lines 7–8, 192–195): Ground Alternative 2 strictly on technical and UX trade-offs without unlinked maintainer attribution.
9. **[Nit] Conflicting browser request counts ("Seven" vs "8")** (lines 105, 110, 186–189).
10. **[Nit] Unstated read-only agent API key (`x-api-key`) policy** (lines 49–52): State explicitly whether `dayTrading.snapshot` stays session/viewer-only or joins `AGENT_API_KEY_READ_PROCEDURES`.
11. **[Nit] Interactive button primitive alignment with `MASTER.md`** (lines 165–168): Reference shadcn `<Button>` / `<Button asChild>` with `aria-pressed`.

## egm-structural Findings

1. **[Major] Alternatives Considered item 2 unlinked attribution** (lines 192–195).
2. **[Major] 7-vs-8 endpoint count mismatch** (lines 105, 110 vs 186–189).
3. **[Nit] `## Overview` has no intro text before `### Terms`** (lines 21–23).
4. **[Nit] `### 1` uses structured labels while `### 2`–`### 5` use bullets** (lines 105–183).

## egm-style Findings

1. **[Major] 7-vs-8 count mismatch and "waterfalls" terminology** (lines 104, 109–110 vs 183–186).
2. **[Major] Undefined jargon `(never JEV on Vertex pages)` in Step 4** (line 331).
3. **[Nit] Uncalibrated coverage claim and subjective "tiny"** (lines 122, 127).
4. **[Nit] Moralizing adjectives (`truthful`, `honest`)** (lines 43, 84, 111, 131, 198).
5. **[Nit] Marketing/subjective adjectives (`rich`, `speculative infrastructure`)** (line 196).
6. **[Nit] Subjective UX adjectives (`scannable`, `clean`, `dense`)** (lines 55, 178, 192).
7. **[Nit] Filler adjective (`comprehensive`)** (line 282).
