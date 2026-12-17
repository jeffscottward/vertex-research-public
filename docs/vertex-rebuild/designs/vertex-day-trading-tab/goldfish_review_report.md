# Goldfish Annotated Review Report

Status: resolved

**Target:** `docs/vertex-rebuild/designs/vertex-day-trading-tab/design.md` (full file)
**Resolution Mode:** Auto accept (standing rule: apply all `PROPOSE FIX` items; keep `CONTEST` and `DECLINE` items recorded here; zero `ESCALATE` items)
**Summary Counts:** 11 `PROPOSE FIX` applied, 1 `CONTEST` (Stage 5/7 stateful cache/proxy/Promise.race proposals contested per Stage 8 Intermediate Zoom Out & `packages/api/src/server/market-regime.ts`), 0 `ESCALATE`, 1 `DECLINE` (Nit: minor H3 subsection formatting asymmetry).

## Prioritized Findings & AI Suggestions

### [B1] [`egm-zoom-out`, `egm-inventive-catalyst`, `egm-design`] - Severity: Blocker

* **Affected Scope:** `design.md` (The Problem, Goals, Architecture §3, Step 1, Step 2)
* **Discrepancy Description:** Misstated `QQQ`/`NQ` options collection and missed `QQQ` `ticks: "none"`, `ES`/`NQ` `offExchange: false`, and `flow.snapshot.events` 60-event cap.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Verified directly in `packages/api/src/flow/flow-features.ts`. Updated Goals, Architecture §3 table, and Step 1–2 dispatch rules to route Pillar 1 microstructure events via `repository.readEvents` on `pairedFuture`, Pillar 3 `orderFlow` for `QQQ` to paired `NQ` (`scope: "paired_future"`), and Pillar 4 `offExchange` to `SPY` on `sp500` / `not_collected` on `nasdaq100`.

### [B2] [`egm-zoom-out`, `egm-inventive-catalyst`, `egm-design`] - Severity: Blocker

* **Affected Scope:** `design.md` (Step 1 Pillar 2 `optionsAndGamma.gex`)
* **Discrepancy Description:** Flattening `marketContext` 0DTE (`SPY`/`QQQ` ETF prices) into `flow.snapshot.gex` (`SPX`/`NDX` index prices) mixes 10x–40x price scales on `ES`/`NQ`.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Verified in `packages/api/src/contracts/market-context.ts` and `packages/api/src/contracts/flow.ts`. Separated `etfZeroDte` (`ticker: "SPY" | "QQQ"`) as its own sub-object with explicit ticker label in Pillar 2.

### [B3] [`egm-implementation-readiness`] - Severity: Blocker

* **Affected Scope:** `design.md` (Step 1 `DayTradingSnapshotInputSchema`)
* **Discrepancy Description:** `minutes` used `z.number().int().min(1)` instead of `z.coerce.number().int().min(15)` on a `GET` query endpoint, and window presets used `180` instead of `240` from `FLOW_WINDOW_MINUTES`.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Verified in `packages/api/src/contracts/flow.ts`. Changed to `z.coerce.number().int().min(15).max(390).default(60)` and presets `[15, 60, 240, 390]`.

### [B4] [`egm-implementation-readiness`] - Severity: Blocker

* **Affected Scope:** `design.md` (Step 1 `DayTradingSnapshotSchema`)
* **Discrepancy Description:** Referenced nonexistent `orh`/`orl`, `control.state`, `neutralVotes`, and left sub-object nullability and `.max(...)` bounds unspecified.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Verified in `packages/api/src/contracts/flow.ts`. Replaced with exact `FlowSessionLevelsSchema` (`sessionOpen`, `sessionHigh`, `sessionLow`, `previousClose`, `source`), `FlowControlSchema` (`futures.state`, `options.state`, `agreement.state`), `FlowConfluenceSchema` (`summary`, `bullish`, `bearish`, `known`, `factors`), and pinned all sub-schemas and array bounds.

### [B5] [`egm-comprehension`, `egm-implementation-readiness`] - Severity: Blocker

* **Affected Scope:** `design.md` (Overview, Step 1 `day-trading-rules.ts`)
* **Discrepancy Description:** Pillar status (`ok`/`partial`/`unavailable`), VWAP displacement %, DOM/book source, and sector breadth rules were not specified deterministically.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Added exact decision tables and formulas in Step 1 (`day-trading-rules.ts`).

### [B6] [`egm-inventive-catalyst`, `egm-design`, `egm-zoom-out`] - Severity: Blocker

* **Affected Scope:** `design.md` (Architecture §2, Step 2 `readFlowLiquidityHeatmapRows`)
* **Discrepancy Description:** `readFlowLiquidityHeatmapRows` hardcodes `windowEnd = now`, tearing Pillar 1 from `newestDataAt`-anchored loaders after close or on weekends.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Added optional `windowEnd?: Date` parameter to `readFlowLiquidityHeatmapRows` (defaulting to `now` to preserve `flow.liquidityHeatmap`) and anchored Pillar 1 to `pairedFuture`'s `newestDataAt`-capped timestamp, exposing `windowStart` and `windowEnd` on the snapshot.

### [M1-cache] [`egm-inventive-catalyst`, `egm-design`] - Severity: Major

* **Affected Scope:** `design.md` (Architecture §1–§2, Risks, Step 2)
* **Discrepancy Description:** Proposed adding in-process TTL caches, a `FlowRepository` memoization proxy, and custom `Promise.race` DB timeouts in `day-trading.ts`.
* ***AI Suggestion:*** CONTEST
* ***Justification:*** Contested with codebase evidence (`packages/api/src/server/market-regime.ts` runs plain parallel `SettledRead<T>` loaders with zero TTL cache; `packages/api/src/server/loopback-status.ts:9` already enforces `LOOPBACK_STATUS_TIMEOUT_MS = 5000`; `readLargeTrades` uses distinct time ranges across loaders) and Stage 8 Intermediate Zoom Out triage. Adopted only the minimal `sessionCount?: number` parameter on `readSectorBreadthCalendar` (querying 2 sessions instead of 65).

### [M2] [`egm-zoom-out`, `egm-inventive-catalyst`] - Severity: Major

* **Affected Scope:** `design.md` (Overview, Steps 1–3)
* **Discrepancy Description:** Reimplemented `FLOW_GROUP_IDS`, `FLOW_FRESHNESS_STATES`, `features/flow/format.ts`, duplicated summary metrics, and duplicated `PORTAL_RESEARCH_NOTICE`.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Switched to `FLOW_GROUP_IDS` (`"sp500" | "nasdaq100"`), reused `FlowFreshnessSchema` and `apps/web/src/features/flow/format.ts`, trimmed `summary` to pillar readiness counts only, and removed duplicate notice copy from the collapsible strip.

### [M3] [`egm-zoom-out`, `egm-implementation-readiness`] - Severity: Major

* **Affected Scope:** `design.md` (Step 1 `DAY_TRADING_API_ERRORS`)
* **Discrepancy Description:** `AGENT_OPS_API_ERRORS` exposed unreachable 404/409/422/502/503 errors.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Defined `DAY_TRADING_API_ERRORS` with only `BAD_REQUEST`, `UNAUTHORIZED`, and `FORBIDDEN`, matching `MARKET_REGIME_API_ERRORS`.

### [M4] [`egm-design`, `egm-implementation-readiness`] - Severity: Major

* **Affected Scope:** `design.md` (Architecture §2, Step 2 `readSectorBreadthCalendar`)
* **Discrepancy Description:** Ambiguous whether `readSectorBreadthCalendar` throws `NOT_FOUND` or returns `null` when uninitialized.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Specified `readSectorBreadthCalendar(repository, now, sessionCount = SECTOR_BREADTH_CALENDAR_SESSIONS): Promise<SectorBreadthCalendar | null>` returning `null` when uninitialized so `sectorBreadth.calendar` throws `NOT_FOUND` on `null` and `dayTrading.snapshot` marks sector breadth `"not_initialized"`.

### [M5] [`egm-design`, `egm-implementation-readiness`, `egm-codebase-details`] - Severity: Major

* **Affected Scope:** `design.md` (Architecture §4–§5, Steps 2–3)
* **Discrepancy Description:** Missing exact `readFlowControl` args, `readFlowLiquidityHeatmapRows` import path, `packages/api/openapi.json` output path, `VERTEX_PORTAL_ROUTE_PATHS` / `OPERATOR_PORTAL_ROUTE_PATHS` in Section 4, `export const PORTAL_ROTATION`, `AbortController`/sequence guard, 401/403 polling stop, and `StatusBadge` tone map.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Added every exact import, argument, error predicate, `StatusBadge` mapping, and test-case checklist.

### [M6] [`egm-comprehension`, `egm-design`, `egm-structural`, `egm-style`, `egm-zoom-out`] - Severity: Major

* **Affected Scope:** `design.md` (Overview, Architecture §1, Alternatives §2, Step 4)
* **Discrepancy Description:** 7-vs-8 endpoint count mismatch, unlinked owner attribution in Alternative 2, undefined terms (`rig`, `Nautilus`, `QuantVPS`, `netVex`, `netChex`), and session-only jargon (`JEV`, `pr-visual`, `fm receipt`) in Step 4.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Reconciled count to 8, removed unlinked attribution in Alternative 2, defined all terms in `Terms`, stripped session-only jargon from Step 4, and tightened style to plain English.

### [N-struct] [`egm-structural`] - Severity: Nit

* **Affected Scope:** `design.md` (`Architecture and Design Decisions` H3 layout)
* **Discrepancy Description:** Subsection `### 1` used `Decision`/`Rationale` bold labels while `### 2`–`### 5` used bullet lists.
* ***AI Suggestion:*** DECLINE
* ***Justification:*** Nit; each subsection's structure matches its content (trade-off decision vs. factual table vs. UI contract).
