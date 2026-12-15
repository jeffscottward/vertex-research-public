# Goldfish Annotated Review Report

Status: resolved

**Target:** `docs/vertex-rebuild/designs/vertex-health-board-us02y-source/plan.md` (`1-102`)
**Resolution Mode:** Auto accept (standing owner rule 2026-11-13) — 11 `PROPOSE FIX` applied, 1 `CONTEST` recorded, 0 `ESCALATE`, 0 `DECLINE`.

## Prioritized Findings & AI Suggestions

### [B1] [`egm-structural`, `egm-design`] - Severity: Blocker

- **Affected Scope:** `plan.md:1-68`
- **Discrepancy Description:** Missing `## Alternatives Considered` and `## Risks & Limits` sections required by `feature-spec-standard.md`.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Both sections document key trade-offs (including why replacing thin Yahoo `2YY=F` is justified alongside the merge-not-replace policy, DB timeout/cache-poisoning mitigations, and `US10Y` vs `10Y-2Y` close divergence).
- ***Proposed Edit:*** Add `## Alternatives Considered` and `## Risks & Limits` before `## Detailed Implementation Plan`.

### [B2] [`egm-structural`, `egm-comprehension`, `egm-design`, `egm-zoom-out`, `egm-inventive-catalyst`, `egm-implementation-readiness`, `egm-codebase-details`] - Severity: Blocker

- **Affected Scope:** `plan.md:29-32, 73-75`
- **Discrepancy Description:** Contradictory parenthetical on `stored_daily` `asOf`, missing converse datetime check for `ibkr_*`/`yahoo_delayed`, unspecified enum insertion order, and nullable `asOf` allowed for `stored_daily`.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Symmetric `.superRefine` invariants enforce `CalendarDateSchema` (non-null) for `stored_daily` and `z.iso.datetime()` (or `null`) for `ibkr_*`/`yahoo_delayed`, preventing invalid mixed states.
- ***Proposed Edit:*** Pin exact array literals for `MARKET_HEALTH_STATUSES` and `MARKET_HEALTH_SOURCES`, enforce bidirectional `asOf` checks, and clarify UTC-only `z.iso.datetime()`.

### [B3] [`egm-structural`, `egm-comprehension`, `egm-design`, `egm-zoom-out`, `egm-inventive-catalyst`, `egm-implementation-readiness`, `egm-codebase-details`] - Severity: Blocker

- **Affected Scope:** `plan.md:63-65, 86-89`
- **Discrepancy Description:** Contradictory `US02Y` `no_quote` note visibility predicate and missing `STATUS_META` `tone` union widening to include `"info"`.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Showing `ticker.note` when `ticker.note !== null && (ticker.unit === "spread_bp" || ticker.status === "stored_daily" || ticker.status === "no_quote")` surfaces failure diagnostics cleanly without hardcoding ticker symbols in React, and widening `STATUS_META` `tone` to `"success" | "warning" | "destructive" | "info"` fixes strict TypeScript compilation.
- ***Proposed Edit:*** Align FeatureRange and DetailedRange on that exact predicate and widen `STATUS_META` tone.

### [B4] [`egm-zoom-out`, `egm-implementation-readiness`, `egm-codebase-details`] - Severity: Blocker

- **Affected Scope:** `plan.md:43, 79-85`
- **Discrepancy Description:** Unspecified removal of legacy `buildMarketHealthSpread`, `STATUS_RANK`, `MarketHealthSpreadSessions`; unspecified helper signatures; `exactOptionalPropertyTypes: true` conflict when passing `marketDailySeries` from `ApiContext`.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Deleting dead Yahoo spread code keeps `market-health.ts` at 100% coverage and strict-TS clean; conditional spread `...(marketDailySeries === undefined ? {} : { marketDailySeries })` matches `autopilot.ts:114` and `backtest-runs.ts:496`.
- ***Proposed Edit:*** Explicitly delete legacy spread symbols, specify exact helper types/signatures, and use conditional spread for `marketDailySeries`.

### [B5] [`egm-comprehension`, `egm-implementation-readiness`, `egm-codebase-details`] - Severity: Blocker

- **Affected Scope:** `plan.md:97-102`
- **Discrepancy Description:** Package-filtered `vitest` commands miss root `vitest.config.ts` projects and `next/link` alias; screenshot step lacked concrete paths/commands.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Root `vitest.config.ts` owns all project definitions (`unit`, `contract`) and aliases.
- ***Proposed Edit:*** Replace with exact root `pnpm exec vitest run --config vitest.config.ts ...` commands and concrete screenshot/PR-visual instructions.

### [M1] [`egm-zoom-out`, `egm-inventive-catalyst`, `egm-implementation-readiness`, `egm-codebase-details`] - Severity: Major

- **Affected Scope:** `plan.md:38-52, 79-85`
- **Discrepancy Description:** Duplicated `buildStoredDailyTicker`, leaky nullable spec fields (`yahooSymbol: string | null`), redundant sort/dedupe of DB-ordered `MarketDailyColumns`, and duplicated `daysBetween`/`addDays` date math.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** A discriminated union `MarketHealthTickerSpec` (`kind: "quote" | "stored_daily"`) eliminates the unreachable `yahooSymbol === null` branch; converting stored series into `MarketHealthQuoteSample | null` reuses `buildMarketHealthTicker`; exporting `addDays`/`daysBetween`/`CROSS_ASSET_STALE_DAYS` from `packages/api/src/cross-asset-readouts.ts` avoids a fourth copy.
- ***Proposed Edit:*** Update Architecture §2 and Detailed Plan Phase 1 to use the discriminated union, reuse `buildMarketHealthTicker`, drop redundant sort/dedupe, and import date helpers from `cross-asset-readouts.ts`.

### [M2] [`egm-design`, `egm-implementation-readiness`] - Severity: Major

- **Affected Scope:** `plan.md:43-47`
- **Discrepancy Description:** Missing `to: todayNy` upper date bound, missing timeout on `loadSeries`, and 60s cache poisoning on transient DB read errors.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Passing `{ from, to: todayNy }` prevents future-dated rows; a 5000 ms timeout with `clearTimeout` in `finally` isolates DB slowness from live/delayed tiles; skipping `cachedSnapshot` write when `storedResult` failed prevents pinning transient DB errors for 60s.
- ***Proposed Edit:*** Add `to: todayNy`, `STORED_DAILY_TIMEOUT_MS = 5000`, and cache-skip on DB read error to Architecture §2 and Detailed Plan.

### [M3] [`egm-implementation-readiness`, `egm-codebase-details`] - Severity: Major

- **Affected Scope:** `plan.md:69-102`
- **Discrepancy Description:** Missing explicit `Create`/`Modify` file allowlist, unnamed edge-case test file, and non-phased step list.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Explicit file allowlist naming `packages/api/src/market-health-stored-daily.test.ts` and buildable phases keep every checkpoint green.
- ***Proposed Edit:*** Add Target Scope table and group Detailed Plan into 3 buildable phases.

### [M4] [`egm-comprehension`, `egm-design`, `egm-implementation-readiness`, `egm-codebase-details`] - Severity: Major

- **Affected Scope:** `plan.md:15, 42, 59, 91`
- **Discrepancy Description:** Unexplained intraday `US10Y` vs stored-daily `10Y-2Y` arithmetic divergence and stale `docs/data-sources-and-platform-roles.md:45` row (`unavailable`, missing `MOVE`).
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Clarifying `"Stored daily closes: TNX minus US02Y (bp)"` and documenting the divergence in Risks & Limits prevents operator confusion; updating the full docs row keeps documentation truthful.
- ***Proposed Edit:*** Update `10Y-2Y` note template, Risks & Limits, and docs table row text.

### [M5] [`egm-inventive-catalyst`, `egm-comprehension`, `egm-design`] - Severity: Major

- **Affected Scope:** `plan.md:28, 52, 59, 63, 67`
- **Discrepancy Description:** Conflating `stored_daily` cadence with >5-day staleness instead of adding `stale: boolean` or `"stored_daily_stale"`, and keeping `summarizeHealthBoardStatus` returning `"stale"` for non-`ibkr_live` tiles.
- ***AI Suggestion:*** `CONTEST`
- ***Justification:*** In `packages/api/src/server/market-health.ts:519-521`, existing `ibkr_delayed` already uses `note` (`"IBKR history cache is stale"`) rather than a separate `stale: boolean` field or `ibkr_delayed_stale` enum value, keeping `MarketHealthTickerSchema` backward-compatible with all API/web fixtures (`market-health.contract.test.ts`, `market-health-board.test.tsx`, `market-context-page.test.tsx`). Likewise, `summarizeHealthBoardStatus` (`apps/web/src/components/portal/market-health-board.tsx:117-126`) intentionally returns `"stale"` whenever any tile is non-`ibkr_live` (already true for `DXY`/`US10Y`/`MOVE` on Yahoo and `ibkr_delayed` in v1) so the `/markets` header never displays `"Live"` over delayed or EOD quotes. We document both facts explicitly in `plan.md` without expanding the schema fields.

### [N1–N3] [`egm-design`, `egm-structural`, `egm-comprehension`, `egm-zoom-out`] - Severity: Nit

- **Affected Scope:** `before-after.svg:92`, `plan.md:5-68`
- **Discrepancy Description:** Mock tile date `2026-12-12` vs timeline `12-13` in `before-after.svg`; undefined acronyms/links; optional chaining on required `context.repositories`.
- ***AI Suggestion:*** `PROPOSE FIX`
- ***Justification:*** Quick precision fixes that eliminate confusion and an unreachable branch.
- ***Proposed Edit:*** Update `before-after.svg` to `2026-12-13 daily`, expand acronyms/links in `plan.md`, and use `context.repositories.marketDailySeries` directly.
