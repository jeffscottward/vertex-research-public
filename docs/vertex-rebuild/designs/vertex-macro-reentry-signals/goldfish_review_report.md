# Goldfish Annotated Review Report

**Target:** `docs/vertex-rebuild/designs/vertex-macro-reentry-signals/plan.md` (`1..210`)
**Resolution Gate:** Auto-accept (`PROPOSE FIX` applied automatically; `CONTEST` and `DECLINE` retained; `ESCALATE` = 0; per standing owner decision 2026-11-13).

## Summary Counts

- **PROPOSE FIX (applied):** 12 (C1, C2, C3, C4, C5, C6, C7, C8, C9, C10, C11, C12)
- **CONTEST (retained):** 1 (C13 — `KRE` in `STRATEGY_SERIES_IDS` / `signals.py` is explicitly requested by the task specification)
- **DECLINE (retained):** 1 (C14-partial — keeping `MacroReentryCard` as a self-contained `belowHeader` card matching `Breadth90Card`, `MarketReadoutsCard`, and `CrossAssetCard` avoids merge conflicts with `MarketContextPage` while keeping all other C14 precision fixes applied)
- **ESCALATE:** 0

## Prioritized Findings & AI Suggestions

### [C1] [`egm-design`] - Severity: Blocker

- **Affected Scope:** `plan.md:53-96` (Signal Definitions and Edge-Case Rules)
- **Discrepancy Description:** Independent per-leg staleness checks (`<= 5` days) allow `kreLastDate !== spyLastDate` or up to 5 days of skew between `DXY`, `HY_OAS`, and `KRE vs SPY` to emit a green `reentry_aligned` state.
- **Rationale:** Mixed-week macro observations can combine pre-shock and post-shock readings into a false green composite.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Fail closed to `"stale"` on `KRE vs SPY` whenever `kreLastDate !== spyLastDate`, and add a composite cross-signal skew guard (`|obs(DXY) - obs(KRE/SPY)| <= 2` calendar days; `obs(KRE/SPY) - obs(HY_OAS) <= 4` calendar days) downgrading composite status to `"stale"` when exceeded.

### [C2] [`egm-comprehension`, `egm-implementation-readiness`] - Severity: Blocker

- **Affected Scope:** `plan.md:154-174` (Phase 2 Contract)
- **Discrepancy Description:** Top-level `MacroReentryOutputSchema` fields and `oc.route` `.input`/`.output`/`operationId`/`tags` were omitted.
- **Rationale:** Implementers and reviewers need the exact wire shape of `macroReentry.get`.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Add the complete top-level `MacroReentryOutputSchema` specification, `.input(z.object({}).strict())`, `.output(MacroReentryOutputSchema)`, `operationId: "macroReentry.get"`, and `tags: ["Market context"]`.

### [C3] [`egm-design`] - Severity: Major

- **Affected Scope:** `plan.md:49, 89-92` (Staleness and 90-day read window)
- **Discrepancy Description:** A series with no points in the last 90 days returns 0 rows from `loadSeries`/`macroPoints` and is misclassified as `"missing"` with `observationDate: null` instead of surfacing its last stored date as `"stale"`.
- **Rationale:** Matches `packages/api/src/server/market-regime.ts:206-215` precedent using `latestPoints`.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Fall back to `marketDailySeries.latestPoints` for any daily series empty in the 90-day window and `series.lastDate` from `readOpenbbMacro` for `HY_OAS` so diagnostic `observationDate`, `ageDays`, and `stale: true` remain truthful.

### [C4] [`egm-design`] - Severity: Major

- **Affected Scope:** `plan.md:62, 69-71` (`HY_OAS` validation)
- **Discrepancy Description:** `HY_OAS >= 0` accepts `0.00` feed glitches as a false `"pass"`, and `series.unit` is unchecked before multiplying by 100 for bps.
- **Rationale:** High-yield OAS is strictly positive and unit drift would corrupt bps deltas.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Require `HY_OAS > 0` and verify `series.unit === "percent"` (failing closed to `"missing"` otherwise).

### [C5] [`egm-design`] - Severity: Major

- **Affected Scope:** `plan.md:57-59, 85-87` (Lookback window & staleness limit)
- **Discrepancy Description:** `[7, 10]` calendar-day lookback leaves zero margin on Mondays after Monday holidays; 5-day staleness rationale overstated T-2 holiday tolerance.
- **Rationale:** Raising max prior gap to `11` calendar days tolerates a 1-session gap after a Monday holiday while staying below 2 weeks.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Set `MACRO_REENTRY_MAX_PRIOR_GAP_DAYS = 11`, keep `CROSS_ASSET_STALE_DAYS = 5` (single shared constant) for repo-wide consistency, and state accurately that 5 calendar days covers 3-day holiday weekends + T-1 FRED lag and intentionally flags T-2 holiday lag as stale.

### [C6] [`egm-design`, `egm-implementation-readiness`, `egm-comprehension`] - Severity: Major

- **Affected Scope:** `plan.md:67, 79, 168` (Float comparison and rounding)
- **Discrepancy Description:** Strict float inequality without tolerance allows IEEE-754 representation ties (e.g. `30 -> 30.3` vs `100 -> 101`) to falsely pass; rounding precision across fields was draft-like.
- **Rationale:** Deterministic epsilon comparison and explicit field rounding prevent contradictory displays.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Apply `EPSILON = 1e-9` to strict pass inequalities and define a single field-precision table (2 decimals for closes/returns/pct, 3 decimals for `changePctPts`, 1 decimal for `changeBps`).

### [C7] [`egm-zoom-out`, `egm-implementation-readiness`, `egm-design`] - Severity: Major

- **Affected Scope:** `plan.md:108, 183` (Server timeout & fault isolation)
- **Discrepancy Description:** Bespoke `Promise.race` timeout around local Postgres reads diverges from sibling Postgres-only procedures (`cross-asset.ts`, `market-regime.ts`), does not cancel `node-pg` queries, and lacked explicit fixed error reason strings.
- **Rationale:** Independent `Promise.all` + per-repository `try/catch` provides clean fault isolation without dead timeout machinery.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Remove custom `Promise.race` timeout, keep independent per-repository `try/catch` blocks, and specify exact fixed non-leaking reason strings.

### [C8] [`egm-zoom-out`, `egm-design`, `egm-implementation-readiness`] - Severity: Major

- **Affected Scope:** `plan.md:152-173` (Contract schema complexity & research grade)
- **Discrepancy Description:** Over-elaborate `.superRefine` boilerplate on a read-only GET schema and missing `researchGrade: "not graded"` on an unbacktested social-media checklist.
- **Rationale:** Aligns with `CrossAssetCard` (`grade: "not graded"`) while keeping composite fail-closed safety enforced in `.superRefine`.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Add `researchGrade: z.literal("not graded")` to contract/UI and keep `.superRefine` concise and focused on the composite safety invariant (`reentryActive`, `passedCount`, `status`) and signal status consistency.

### [C9] [`egm-design`] - Severity: Major

- **Affected Scope:** `plan.md:73-81` (`KRE vs SPY` unadjusted close semantics)
- **Discrepancy Description:** `cross-asset-prices` stores `adjClose: null`, so quarterly `KRE` ex-dividend drops (~0.7–0.9%) can drag 1-week price returns on ex-div weeks.
- **Rationale:** Operators and future backtests need price-return semantics documented explicitly.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Document unadjusted price-return semantics and quarterly ex-dividend drag explicitly in Signal Definitions.

### [C10] [`egm-implementation-readiness`, `egm-zoom-out`] - Severity: Major

- **Affected Scope:** `plan.md:118-139, 197-208` (Portal UI & `agent-viewer.test.ts`)
- **Discrepancy Description:** Missing `packages/api/src/agent-viewer.test.ts` (`REVIEWED_READS`), missing `OperatorAccessRequired` `feature="market-context"`, missing `StatusBadge` tone map, and missing `data-workspace="macro-reentry"` order contract.
- **Rationale:** All four are checked by existing CI tests and TypeScript types.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Add `packages/api/src/agent-viewer.test.ts` to the file boundary and specify exact `feature="market-context"`, `StatusBadge` variant map, and `data-workspace="macro-reentry"`.

### [C11] [`egm-implementation-readiness`, `egm-comprehension`, `egm-codebase-details`, `egm-design`] - Severity: Major

- **Affected Scope:** `plan.md:108, 143, 147, 152` (`KRE` order, list count, `openbb.md` counts)
- **Discrepancy Description:** Stated "4 synced lists" then listed 5; described `"KRE"` after `"KWEB"` as alphabetical; `openbb.md` has three count sites (`19`, `21`, `21`).
- **Rationale:** `test_cross_asset.py:40` asserts exact tuple order between `CROSS_ASSET_IDS` (minus `FRED_IDS`) and `YAHOO_SYMBOLS`.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Fix `4` -> `5`, specify exact position (after `"KWEB"` in both `rows.py` and `cross_asset.py`; alphabetical in `OPENBB_CROSS_ASSET_SERIES_KINDS`), and update all three count locations in `docs/vertex-rebuild/openbb.md`.

### [C12] [`egm-comprehension`] - Severity: Major

- **Affected Scope:** `plan.md:20, 23, 28-35, 91-98, 207` (Glossary & terminology)
- **Discrepancy Description:** Repo-specific rules and terms (`Rule 13`, `QuantVPS`, `GEX`, `IBKR`, `2% max-loss gate`, `bun`/`pnpm`/`uv pytest`, `verify:prepush`) were used without brief definitions.
- **Rationale:** A comprehension gap should never be contested; brief inline definitions make the design self-contained.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Add concise inline definitions and a brief Terminology note in the plan.

### [C13] [`egm-zoom-out`] - Severity: Major

- **Affected Scope:** `plan.md:18, 108, 124-127, 146` (`STRATEGY_SERIES_IDS` / `signals.py` parity)
- **Discrepancy Description:** Recommends removing `KRE` from `STRATEGY_SERIES_IDS` and `services/research/nautilus_backtest/signals.py` as YAGNI.
- **Rationale:** `openbb-server.test.ts` does not require `STRATEGY_SERIES_IDS` inclusion.
- ***AI Suggestion:*** `CONTEST`
- ***Justification:*** The task specification (`vertex-macro-reentry-signals-task.md`, Target -> Data & surfaces) explicitly requests: *"add `KRE` to the OpenBB daily series collector (`cross_asset.py` or equivalent) if missing, and expose `KRE` (and `HY_OAS` if helpful) to backtest series if consistent with existing `STRATEGY_SERIES_IDS` parity."* `KRE` is stored in `market_daily_series` (the exact table `STRATEGY_SERIES_IDS` reads, matching PR #621's addition of `DXY`, `MOVE`, `US02Y`), whereas `HY_OAS` lives in `openbb_macro_points` and is therefore appropriately excluded from `STRATEGY_SERIES_IDS`. Plan prose is clarified to distinguish OpenBB ingest parity from backtest `STRATEGY_SERIES_IDS` parity (while keeping `KRE` in `STRATEGY_SERIES_IDS` and `signals.py`, noting `KRE:TR` is absent because `adjClose` is `null`).

### [C14] [`egm-zoom-out`, `egm-design`, `egm-implementation-readiness`] - Severity: Nit

- **Affected Scope:** `plan.md:60-81, 196-210` (Standalone card slot vs `MarketContextPage`, altitude cleanup, validated `kreLastDate`/`spyLastDate`, `DXY` weekend bars, light+dark screenshots)
- **Discrepancy Description:** Suggested wiring the new card into `MarketContextPage`'s `refreshSignal` instead of a standalone `belowHeader` card, trimming low-level Tailwind/icon weeds, clarifying `kreLastDate`/`spyLastDate` validation and `DXY` weekend bars, and capturing light+dark verification.
- **Rationale:** Keeps `/markets` changes modular and parallel-safe.
- ***AI Suggestion:*** `DECLINE` (for modifying `MarketContextPage` — `Breadth90Card`, `MarketReadoutsCard`, and `CrossAssetCard` are all standalone `belowHeader` cards in `apps/web/src/app/(portal)/markets/page.tsx`, and keeping `MacroReentryCard` standalone avoids touching `market-context-page.tsx` and its status summary contract; all other precision fixes—validated `kreLastDate`/`spyLastDate`, `DXY` weekend-bar acceptance note, single staleness constant, and trimming Tailwind/icon weeds from the plan—are applied under C10/C11/C12).
