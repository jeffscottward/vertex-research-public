# Consolidated EGM Review Report — `vertex-macro-reentry-signals`

**Target:** `docs/vertex-rebuild/designs/vertex-macro-reentry-signals/plan.md`
**Mode:** Consolidated report with all review rubrics (standing owner decision 2026-11-15 / 2026-11-18)
**Semantic Split:** FeatureRange lines 1–113 | DetailedRange lines 114–210
**Reviewers:** `egm-zoom-out`, `egm-comprehension`, `egm-design`, `egm-implementation-readiness`, `egm-codebase-details`

## Prioritized Action Items

### 🔴 Blockers

1. **C1 — Cross-signal date skew and lagged `KRE`/`SPY` pairing can emit false green `reentry_aligned`** (`egm-design` #1)
   - Inner-joining `KRE` and `SPY` when `kreLastDate !== spyLastDate` can pass an older paired date (`<= 5d`) as fresh. Independent per-leg `observationDate` checks allow up to 5 days of cross-signal skew across `DXY`, `HY_OAS`, and `KRE vs SPY`.
   - Fix: fail `KRE vs SPY` closed to `"stale"` when `kreLastDate !== spyLastDate`, and add a composite cross-signal skew guard (`|obs(DXY) - obs(KRE/SPY)| <= 2` calendar days; `obs(KRE/SPY) - obs(HY_OAS) <= 4` calendar days) downgrading composite to `"stale"`.
2. **C2 — Missing top-level `MacroReentryOutputSchema` definition and `oc.route` I/O spec** (`egm-comprehension` #1, `egm-implementation-readiness` #1)
   - Define exact top-level fields (`asOf`, `generatedAt`, `status`, `reentryActive`, `passedCount`, `totalCount`, `staleLimitDays`, `researchGrade`, `researchOnlyNote`, `skewReason`, `signals: { dxy, hyOas, kreVsSpy }`) and `.input(z.object({}).strict())`, `.output(MacroReentryOutputSchema)`, `operationId: "macroReentry.get"`, `tags: ["Market context"]`.

### 🟡 Majors

1. **C3 — `>90-day` stale series misclassified as `"missing"` instead of `"stale"`** (`egm-design` #2)
   - Fall back to `marketDailySeries.latestPoints(emptyIds)` for daily series empty in the 90-day window and `series.lastDate` from `readOpenbbMacro` for `HY_OAS`.
2. **C4 — `HY_OAS >= 0` accepts `0.00` glitches; `series.unit` unchecked** (`egm-design` #3)
   - Require `HY_OAS > 0` and verify `series.unit === "percent"` before bps conversion.
3. **C5 — Holiday lookback `[7, 10]` has zero margin after Monday holidays; 5-day staleness rationale needs precision** (`egm-design` #4, #5)
   - Raise `MACRO_REENTRY_MAX_PRIOR_GAP_DAYS` from `10` to `11` calendar days; clarify that `CROSS_ASSET_STALE_DAYS = 5` covers 3-day holiday weekends + T-1 FRED lag and intentionally flags T-2 holiday lag as stale.
4. **C6 — IEEE-754 tie protection and explicit field rounding precision** (`egm-design` #7, `egm-implementation-readiness` #5, `egm-comprehension` #5)
   - Use `1e-9` epsilon on strict inequalities so exact mathematical ties never pass; publish one concise rounding table (`changePctPts` to 3 decimals, `changeBps` to 1 decimal, closes/returns to 2 decimals).
5. **C7 — Drop bespoke Postgres `Promise.race` timeout; keep independent `try/catch` fault isolation** (`egm-zoom-out` #3, `egm-implementation-readiness` #3, `egm-design` #7)
   - Match sibling Postgres-only procedures (`cross-asset.ts`, `market-regime.ts`) with plain `Promise.all` + independent per-repository `try/catch` blocks and fixed non-leaking reason strings.
6. **C8 — Simplify `.superRefine` boilerplate to essential safety invariants and add `researchGrade: "not graded"`** (`egm-zoom-out` #2, `egm-design` #8, `egm-implementation-readiness` #4)
   - Keep schema lean; enforce composite `reentryActive` / `status` safety invariant in `.superRefine` and verify full signal invariants in pure evaluator tests; include `researchGrade: "not graded"`.
7. **C9 — Unadjusted `KRE` close ex-dividend drag documentation** (`egm-design` #6)
   - Document unadjusted price-return semantics and quarterly `KRE` ex-dividend drag clearly in Signal Definitions.
8. **C10 — Portal UI contract details (`OperatorAccessRequired feature="market-context"`, `StatusBadge` variant map, `data-workspace="macro-reentry"`) and `agent-viewer.test.ts`** (`egm-implementation-readiness` #6, `egm-zoom-out` #5)
    - Add `packages/api/src/agent-viewer.test.ts` to Target Scope, specify `feature="market-context"`, map statuses to `StatusBadge` tones, and specify `data-workspace="macro-reentry"` + updated `route-files.test.tsx` order.
9. **C11 — Contradictory `KRE` ordering & parity list count (`4` vs `5`)** (`egm-implementation-readiness` #2, `egm-comprehension` #2, `egm-codebase-details` #1, #2, `egm-design` #9)
    - State exact insertion position: immediately after `"KWEB"` in both `CROSS_ASSET_IDS` (`rows.py`) and `YAHOO_SYMBOLS` (`cross_asset.py`), alphabetically between `JETS` and `KWEB` in `OPENBB_CROSS_ASSET_SERIES_KINDS`; change `4` to `5`; update all three count references (`19`, `21`, `21` → `22`) in `docs/vertex-rebuild/openbb.md`.
10. **C12 — Comprehension glossary & plain-English definitions** (`egm-comprehension` #3, #4, #6, #7, #8, #9)
    - Define Rule 13 (no JSON data files), `QuantVPS`, `GEX`, `IBKR`, `2% max-loss gate`, `verify:prepush`, and why `bun`/`pnpm`/`uv pytest` are used.
11. **C13 — `STRATEGY_SERIES_IDS` backtest parity scope** (`egm-zoom-out` #1)
    - Evaluated in `goldfish_review_report.md` (CONTESTED with task-file requirement evidence; text corrected to distinguish OpenBB parity tests from backtest `STRATEGY_SERIES_IDS` parity).

### 🟢 Nits

 1. **C14 — `kreLastDate`/`spyLastDate` validated sourcing, `DXY` weekend-bar note, `KRE:TR` note, single staleness constant, and light+dark screenshot note** (`egm-design` #9, `egm-zoom-out` #4, #5, `egm-implementation-readiness` #7, `egm-codebase-details` #3).

## Traceability Matrix

| Consolidated Item | Raw Reviewer Findings |
| --- | --- |
| C1 | `egm-design` #1 |
| C2 | `egm-comprehension` #1, `egm-implementation-readiness` #1 |
| C3 | `egm-design` #2 |
| C4 | `egm-design` #3 |
| C5 | `egm-design` #4, `egm-design` #5 |
| C6 | `egm-design` #7, `egm-implementation-readiness` #5, `egm-comprehension` #5 |
| C7 | `egm-zoom-out` #3, `egm-implementation-readiness` #3, `egm-design` #7 |
| C8 | `egm-zoom-out` #2, `egm-design` #8, `egm-implementation-readiness` #4 |
| C9 | `egm-design` #6 |
| C10 | `egm-implementation-readiness` #6, `egm-zoom-out` #5 |
| C11 | `egm-implementation-readiness` #2, `egm-comprehension` #2, `egm-codebase-details` #1/#2/#3, `egm-design` #9 |
| C12 | `egm-comprehension` #3/#4/#6/#7/#8/#9 |
| C13 | `egm-zoom-out` #1 |
| C14 | `egm-design` #9, `egm-zoom-out` #4/#5, `egm-implementation-readiness` #7 |
