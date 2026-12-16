# Stage 9: Implementation Readiness Report

- **Target:** `docs/vertex-rebuild/designs/vertex-day-trading-tab/design.md` (`DetailedRange` 212–335)
- **Reviewers:** `egm-implementation-readiness`, `egm-codebase-details`

## egm-implementation-readiness Findings

1. **[Blocker] `minutes` lacks query coercion and violates downstream `min(15)` domain** (lines 223, 255, 277–278): Use `z.coerce.number().int().min(15).max(390).default(60)`.
2. **[Blocker] `algosAndTape.control.levels` references nonexistent `orh` and `orl` fields** (line 245): Use `FlowSessionLevelsSchema` fields (`sessionOpen`, `sessionHigh`, `sessionLow`, `previousClose`, `source`) and source `vwap` from `orderFlow.vwap`.
3. **[Blocker] Incomplete `.strict()` Zod schema specification and unmapped upstream fields** (lines 224–254): Pin exact sub-object schemas, nullability, array `.max(...)` bounds, `FLOW_GROUP_IDS`, `FlowControlSchema` (`futures.state`, `options.state`, `agreement.state`), and `FlowConfluenceSchema` (`bullish`, `bearish`, `known`, `factors`).
4. **[Blocker] Pure rules in `day-trading-rules.ts` lack deterministic decision tables and formulas** (lines 258–261): Pin exact pillar status decision table, GEX/0DTE separation, VWAP displacement % formula, `bidDepth`/`askDepth`/`bookImbalance` source, sector breadth tie-breaking, and summary derivation.
5. **[Major] `AGENT_OPS_API_ERRORS` exposes unreachable error codes and wrong messages** (line 256): Define `DAY_TRADING_API_ERRORS` with `{ BAD_REQUEST, UNAUTHORIZED, FORBIDDEN }`.
6. **[Major] `readSectorBreadthCalendar` uninitialized-status contract unspecified** (lines 272–274): Specify `Promise<SectorBreadthCalendar | null>` returning `null` when uninitialized.
7. **[Major] Incomplete server loader wiring and missing generated OpenAPI path** (lines 275–286): Pin exact arguments for `readFlowControl`, `fetchMarketContext`, paired symbols, and generated OpenAPI path (`packages/api/openapi.json`).
8. **[Major] UI view-model mappings, 403/401/skeleton mechanics, and test-case checklists underspecified** (lines 264–265, 303–322).
9. **[Nit] `DAY_TRADING_RESEARCH_NOTE` literal string not pinned** (line 222).
10. **[Nit] Agent viewer test mechanism ambiguous** (lines 283–284).
11. **[Nit] Drift report path missing directory** (line 332).

## egm-codebase-details Findings

1. **[Major] `flow.liquidityHeatmap` loader path unspecified in Step 2.1/2.3** (lines 262–274): Clarify importing `readFlowLiquidityHeatmapRows` + `buildFlowLiquidityHeatmapFromRows` directly from `./flow/flow-liquidity-heatmap.ts` (or exporting `readFlowLiquidityHeatmap` from `flow.ts`).
2. **[Nit] `@darkfactory/ui` `Table` already wraps in `overflow-x-auto`** (lines 304–308).
3. **[Nit] Specify `export const PORTAL_ROTATION`** (lines 288–291, 297).
