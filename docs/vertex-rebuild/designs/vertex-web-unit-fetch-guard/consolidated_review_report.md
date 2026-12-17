# Consolidated Review Report

**Target:** `docs/vertex-rebuild/designs/vertex-web-unit-fetch-guard/plan.md`
**Mode:** Consolidated report with all review rubrics (Stages 5, 6, 7, 8, 9 — standing rule)
**Date:** 2026-12-15

## Actionable Findings by Priority

### 🔴 Blocker

- **B1. `stock-detail-workspace.test.tsx` gateway prop** (`plan.md:65, 141`; `egm-design` #1, `egm-codebase-details` #1, `egm-implementation-readiness` #1): Passing `openbb` inside `workspace()` flips `OpenbbFilingsTab` `data-gateway` to `"supplied"`, failing line 322 (`expect(...).toBe("browser")`) and uncovering the `openbb === undefined` branch. Pass `ivHistory` instead of `openbb`.

### 🟡 Major

- **M1. `autopilot-workspace.test.tsx` default-client coverage preservation** (`plan.md:65, 141`; `egm-implementation-readiness` #2): Exclude line 618 (`it("uses the browser API client by default")`, which already stubs `fetch` and covers the default `comparisonGateway` fallback branch); only add `comparisonGateway={comparisonsOf([])}` to the 16 mounts in lines 635–995.
- **M2. URL-scoped pass-through in the three lab test files** (`plan.md:67, 131-133`; `egm-zoom-out` S5 #1, `egm-inventive-catalyst` #2, `egm-design` #3, `egm-zoom-out` S8 #5, `egm-implementation-readiness` #6): Replace blanket never-settling `fetch` stubs with a 3-line inline URL-scoped pass-through per file (`goLiveDrafts/queue`, `backtestRuns/comparisons/list`, `marketHealth/snapshot`) that delegates all other URLs to the saved guard.
- **M3. Accurate Goal 2, silent-catch risk, and `afterEach` rationale** (`plan.md:37-38, 98, 102-107`; `egm-zoom-out` S5 #2, `egm-inventive-catalyst` #1, `egm-design` #2, `egm-zoom-out` S8 #1): Reject YAGNI env strict mode; narrow Goal 2 to blocking real sockets and fixing the 8 existing files, note silent catch-swallowing in Risks, and fix the `afterEach` rationale.
- **M4. Document `isolate: true` constraint for Vitest jsdom teardown** (`plan.md:53-57, 102-107`; `egm-design` #5): Vitest `jsdom.teardown` does not restore `globalThis.fetch`, so direct assignment relies on default `isolate: true`.
- **M5. `SignalAlertsSection.load` StrictMode race** (`plan.md:84-93`; `egm-inventive-catalyst` #4, `egm-design` #4, `egm-zoom-out` S8 #4): Inline `load` inside its `useEffect` with an effect-local `let active = true` cleanup flag instead of component-scoped `mounted.current`. Keep `run(request, apply)` single-stage.
- **M6. Shared `settleAfterTeardown` helper, fake-timer trap, and `PaperOrders` superseded-refresh sequence** (`plan.md:144-154`; `egm-zoom-out` S5 #3, `egm-zoom-out` S8 #3, `egm-comprehension` #1, `egm-codebase-details` #2, `egm-implementation-readiness` #4 & #5): Add `apps/web/src/test/settle-after-teardown.ts` for the two modified test files (without refactoring unrelated test files), require `vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })` in `signal-alerts-section.test.tsx`, and document the exact superseded-refresh sequence in `paper-orders.test.tsx`.
- **M7. Exact TypeScript contract and cross-realm URL extraction in `scripts/lib/jsdom-fetch-guard.ts`** (`plan.md:49-53, 138`; `egm-implementation-readiness` #3, `egm-zoom-out` S5 #5): Define `FetchGuardTarget = { fetch?: typeof globalThis.fetch; window?: unknown }`, export only `FetchGuardTarget` and `installJsdomFetchGuard`, and extract URL via `typeof input === "string" ? input : "url" in input ? input.url : input.href`.
- **M8. `Design §1–§3` altitude, `// @vitest-environment jsdom`, and per-step checkpoints** (`plan.md:46-93, 136-155`; `egm-zoom-out` S5 #4, `egm-zoom-out` S8 #4, `egm-implementation-readiness` #7): Keep `Design` at contracts/invariants, move code mechanics into `## Implementation Plan`, require `// @vitest-environment jsdom` on line 1 of `apps/web/src/test/jsdom-fetch-guard.test.ts`, and add per-step verification commands.
- **M9. Broken inline backticks on `plan.md:52`** (`egm-structural` #1): Use double backticks so the template literal renders cleanly.

### 🟢 Nit

- **N1.** Keep `await apply(result)` inside `try/catch` in `PaperOrders.runAction` (`egm-design` #6).
- **N2.** Register `jsdom-fetch-guard` and `jsdom-fetch-guard-setup` in `scripts/ci/ci-changes.sh` (`touches_debate`) and `scripts/ci/ci-changes.test.ts` (`egm-zoom-out` S5 #5, `egm-design` #7).
- **N3.** Add dedicated `## jsdom fetch guard` section in `docs/testing.md` before `## Writing good tests` (`egm-codebase-details` #3, `egm-implementation-readiness` #8).
- **N4.** Specify exact targeted coverage commands (`VITEST_COVERAGE_THRESHOLDS=off` / `--coverage.include`) and pin `create` for Step 4's `run` unmount test (`egm-implementation-readiness` #9, #10).
- **N5.** Specify exact never-settling `sectorRotation` stub for `agent-ops-workspaces.test.tsx` (`egm-implementation-readiness` #6).
- **N6.** Structural and style polish: split `### Goals` / `### Non-goals`, remove duplicate date in `Status`, list full repo-relative paths for all 3 lab test files, delete redundant `Security and trading scope` risk bullet, tighten subjective/uncalibrated phrasing, define `EGM` / `coverage-baseline.json` / drift-report path (`egm-structural` #2–#5, `egm-style` S7 #1–#3, `egm-style` S9 #1–#3, `egm-comprehension` #2–#3).

## Traceability Matrix

| Consolidated ID | Source Stage & Findings |
| --- | --- |
| B1 | S7 `egm-design` #1; S9 `egm-codebase-details` #1, `egm-implementation-readiness` #1 |
| M1 | S9 `egm-implementation-readiness` #2 |
| M2 | S5 `egm-zoom-out` #1, `egm-inventive-catalyst` #2; S7 `egm-design` #3; S8 #5; S9 `egm-implementation-readiness` #6 |
| M3 | S5 `egm-zoom-out` #2, `egm-inventive-catalyst` #1; S7 `egm-design` #2; S8 #1 |
| M4 | S7 `egm-design` #5 |
| M5 | S5 `egm-inventive-catalyst` #4; S7 `egm-design` #4; S8 #4 |
| M6 | S5 `egm-zoom-out` #3, `egm-inventive-catalyst` #3; S6 #1; S8 #2, #3; S9 `egm-codebase-details` #2, `egm-implementation-readiness` #4, #5 |
| M7 | S5 `egm-zoom-out` #5; S9 `egm-implementation-readiness` #3 |
| M8 | S5 `egm-zoom-out` #4; S8 #4; S9 `egm-implementation-readiness` #7 |
| M9 | S7 `egm-structural` #1 |
| N1–N6 | S5 `egm-zoom-out` #5; S6 #2–#3; S7 `egm-design` #6–#7, `egm-structural` #2–#5, `egm-style` #1–#3; S8 #6; S9 `egm-codebase-details` #3, `egm-implementation-readiness` #6, #8–#10, `egm-style` #1–#3 |
