# Stage 8: Intermediate Zoom Out Report

- **Target:** `docs/vertex-rebuild/designs/vertex-day-trading-tab/design.md` (full file)
- **Reviewer:** `egm-zoom-out`
- **Verdict:** REVISE

## Mitigation Triage (Stages 5–7 Proposals)

1. **In-process TTL caches:** REJECT (YAGNI / premature optimization; introduces cross-pillar timestamp skew and mutable state contrary to `packages/api/src/server/market-regime.ts`). Instead add optional `sessionCount?: number` to `readSectorBreadthCalendar`.
2. **Request-scoped `FlowRepository` memoization proxy:** REJECT (YAGNI / over-engineering; indexed metadata queries are ~1 ms and `readLargeTrades` uses different ranges across loaders).
3. **Custom per-loader `Promise.race` timeouts:** REJECT (orphaned promises, does not cancel Postgres queries; `fetchMarketContext` already enforces `LOOPBACK_STATUS_TIMEOUT_MS = 5000`).
4. **`PORTAL_ROTATION` sidebar disclosure:** ACCEPT (idiomatic reuse of `PORTAL_SIDEBAR_DISCLOSURES`; verify open-disclosure height at `1440x900`).

## Findings

1. **[Blocker]** Fix factual feed misstatements (`QQQ`/`NQ` collect options; `QQQ` ticks are `"none"`; `ES`/`NQ` `offExchange` is `false`), separate `etfZeroDte` (`SPY`/`QQQ` scale) from `flow.snapshot.gex`, and add optional `windowEnd?: Date` to `readFlowLiquidityHeatmapRows`.
2. **[Major]** Reject TTL caches, memoization proxy, and `Promise.race` DB timeouts; mirror `market-regime.ts` parallel `SettledRead<T>` + `sessionCount` parameter on `readSectorBreadthCalendar`.
3. **[Major]** Reuse `FLOW_GROUP_IDS`, `FLOW_GROUPS`, `FLOW_INSTRUMENTS`, `FLOW_FRESHNESS_STATES`, and `apps/web/src/features/flow/format.ts`; trim duplicated `summary` fields and drop duplicate `PORTAL_RESEARCH_NOTICE` from the collapsible strip.
4. **[Major]** Keep Step 3 at component-contract altitude and remove session-only workflow jargon (`JEV`, `pr-visual`, `fm receipt`) from Step 4.
5. **[Nit]** Align 7-vs-8 endpoint count, specify `readSectorBreadthCalendar` returning `null` when uninitialized, state `x-api-key` read policy, define deterministic pillar rules and domain terms, remove unlinked owner attribution in Alternative 2, and specify `AbortController` + 401/403 polling stop.
