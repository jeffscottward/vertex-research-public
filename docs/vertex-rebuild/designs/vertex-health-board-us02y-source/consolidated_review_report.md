# Consolidated EGM Review Report

**Target:** `docs/vertex-rebuild/designs/vertex-health-board-us02y-source/plan.md`
**Preset:** Consolidated report with all review rubrics (standing owner rule 2026-11-15/18)
**Stages executed:** Stage 5 (`egm-zoom-out`, `egm-inventive-catalyst`), Stage 6 (`egm-comprehension`), Stage 7 (`egm-design`, `egm-structural`), Stage 9 (`egm-implementation-readiness`, `egm-codebase-details`)

## Prioritized Consolidated Findings

### 🔴 Blockers

- **B1 — Missing mandatory Feature Spec sections (`## Alternatives Considered`, `## Risks & Limits`)** (Stages 7: `egm-structural`, `egm-design`)
- **B2 — Contradictory & one-sided `asOf` contract invariants** (`plan.md:29-31` vs `75`, missing converse check on `ibkr_*`/`yahoo_delayed`, nullable `asOf` on `stored_daily`) (Stages 5, 6, 7, 9)
- **B3 — Contradictory `US02Y` `no_quote` note visibility rule & missing `STATUS_META` tone widening** (`plan.md:65` vs `89`; `STATUS_META` lacks `"info"`) (Stages 5, 6, 7, 9)
- **B4 — Unspecified legacy spread removal (`buildMarketHealthSpread`, `STATUS_RANK`, `MarketHealthSpreadSessions`), function signatures, and `exactOptionalPropertyTypes` compatibility** (Stages 5, 9: `egm-zoom-out`, `egm-codebase-details`, `egm-implementation-readiness`)
- **B5 — Broken package-local Vitest verification commands and unspecified screenshot regeneration command** (Stage 9: `egm-codebase-details`, `egm-implementation-readiness`)

### 🟡 Majors

- **M1 — Simplify spec & reuse `buildMarketHealthTicker`**: discriminated union `MarketHealthTickerSpec` (eliminates unreachable `yahooSymbol === null` branch), convert stored series to `MarketHealthQuoteSample`, remove redundant re-sort/dedupe, reuse `addDays`/`daysBetween`/`CROSS_ASSET_STALE_DAYS` from `cross-asset-readouts.ts` (Stage 5: `egm-zoom-out`, `egm-inventive-catalyst`)
- **M2 — Runtime safety on DB read path**: pass `to: todayNy` upper bound, add explicit timeout (`5000 ms`) on `loadSeries`, skip writing `cachedSnapshot` when a transient DB read error occurs (Stage 7: `egm-design`; Stage 9: `egm-implementation-readiness`)
- **M3 — Exact file boundary allowlist & phased checkpoints**: add `Create`/`Modify` table naming `packages/api/src/market-health-stored-daily.test.ts` and buildable phases (Stage 9: `egm-codebase-details`, `egm-implementation-readiness`)
- **M4 — Document `US10Y` intraday vs `10Y-2Y` stored daily close divergence & update stale `docs/data-sources-and-platform-roles.md` row** (Stages 6, 7, 9)
- **M5 — Clarify `summarizeHealthBoardStatus` & `stored_daily` staleness signaling** (matches existing `ibkr_delayed` note convention; `/markets` header intentionally stays non-`"Live"` over delayed/EOD tiles) (Stages 5, 6, 7)

### 🟢 Nits

- **N1 — Align `before-after.svg` mock tile date (`2026-12-12` → `2026-12-13`)** (Stage 7: `egm-design`)
- **N2 — Expand acronyms / link PR #621, `STRATEGY_SERIES_IDS`, OpenBB jobs, and promote bold sub-bullets to `####` headings** (Stages 6, 7)
- **N3 — Use required `context.repositories.marketDailySeries` directly (no optional chaining branch)** (Stages 5, 7, 9)

## Traceability Matrix

| Consolidated ID | Source Reviewers | Resolution |
| --- | --- | --- |
| B1 | `egm-structural` #1–2, `egm-design` #1–2 | `PROPOSE FIX` (applied) |
| B2 | `egm-structural` #3, `egm-comprehension` #2/#9, `egm-design` #3, `egm-zoom-out` #4, `egm-inventive-catalyst` #4, `egm-implementation-readiness` #2, `egm-codebase-details` #8 | `PROPOSE FIX` (applied) |
| B3 | `egm-structural` #4, `egm-comprehension` #1, `egm-design` #5, `egm-zoom-out` #5, `egm-inventive-catalyst` #3, `egm-implementation-readiness` #3, `egm-codebase-details` #5–6 | `PROPOSE FIX` (applied) |
| B4 | `egm-zoom-out` #2, `egm-implementation-readiness` #1, `egm-codebase-details` #1–2 | `PROPOSE FIX` (applied) |
| B5 | `egm-comprehension` #6, `egm-implementation-readiness` #4, `egm-codebase-details` #3/#9 | `PROPOSE FIX` (applied) |
| M1 | `egm-zoom-out` #1/#3/#6/#8, `egm-inventive-catalyst` #2, `egm-implementation-readiness` #6, `egm-codebase-details` #7 | `PROPOSE FIX` (applied) |
| M2 | `egm-design` #6/#8, `egm-implementation-readiness` #7 | `PROPOSE FIX` (applied) |
| M3 | `egm-implementation-readiness` #5/#8, `egm-codebase-details` #4 | `PROPOSE FIX` (applied) |
| M4 | `egm-comprehension` #4, `egm-design` #4/#9, `egm-implementation-readiness` #9, `egm-codebase-details` #10 | `PROPOSE FIX` (applied) |
| M5 | `egm-inventive-catalyst` #1, `egm-comprehension` #5, `egm-design` #7 | `CONTEST` (keep existing `ibkr_delayed` note pattern + clarify in `plan.md`) |
| N1–N3 | `egm-design` #10, `egm-structural` #5–7, `egm-comprehension` #7, `egm-zoom-out` #7/#9 | `PROPOSE FIX` (applied) |
