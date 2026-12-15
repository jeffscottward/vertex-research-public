# Critic Review Report (Stage 7)

**Target:** `docs/vertex-rebuild/designs/vertex-web-unit-fetch-guard/plan.md` (FeatureRange: lines 1-108)
**Reviewers:** `egm-design`, `egm-structural`, `egm-style`

## egm-design Findings

1. **Blocker** — `plan.md:63` (`stock-detail-workspace.test.tsx`): Passing a fake `openbb` gateway breaks `expect(container.querySelector('[data-filings="NVDA"]')?.getAttribute("data-gateway")).toBe("browser")` and leaves `openbb === undefined` uncovered in `stock-detail-workspace.tsx:638`. Pass the existing `ivHistory` prop instead of `openbb`.
2. **Major** — `plan.md:42-43, 51-53, 93-95, 100-107`: Fetch guard silently allows caught unstubbed fetches to pass future tests without diagnostics; also the `afterEach` rejection rationale about direct unit tests is inaccurate because `scripts/lib/jsdom-fetch-guard.test.ts` runs in Node (`operations` project). Document the trade-off accurately and/or provide an env-gated audit/strict mode.
3. **Major** — `plan.md:47, 64`: Blanket never-settling `fetch` stub in three lab test files (`overview.test.tsx`, `backtest-lab.test.tsx`, `lenses.test.tsx`) disables the guard across 20+ lab entries. Scope stubs to exact expected URLs (delegating all other URLs to the guard) or inject fake gateways / mock only the omitted child panels.
4. **Major** — `plan.md:16, 78-90`: `SignalAlertsSection` leaves a StrictMode stale-response race in `load` (use per-effect `let active = true` inside its `useEffect`) and calls `gateway.list()` after unmount in `check` (and drops `setEvents` if `gateway.list()` fails).
5. **Major** — `plan.md:42, 53-57, 100-107`: Vitest `jsdom` teardown does not restore `globalThis.fetch`; direct assignment depends on Vitest's default `isolate: true` (fresh worker per file). Document this constraint explicitly in Risks and mitigations.
6. **Nit** — `plan.md:72-76`: `PaperOrders.runAction` moved `await apply(result)` outside `try/catch`; keep it inside `try/catch` (guarded by `if (mounted.current)`) so a throw/rejection in `apply` cannot become an unhandled rejection.
7. **Nit** — `plan.md:54-56`: `scripts/ci/ci-changes.sh` (`touches_debate`) omits the new global Vitest setup files (`jsdom-fetch-guard.ts`, `jsdom-fetch-guard-setup.ts`). Update `scripts/ci/ci-changes.sh` and `scripts/ci/ci-changes.test.ts`.

## egm-structural Findings

1. **Major** — `plan.md:52`: Backslash-escaped backticks inside a single-backtick inline code span break CommonMark rendering. Use double backticks.
2. **Nit** — `plan.md:102-107`: `Security and trading scope` lacks a `Mitigation:` clause and duplicates Non-goals; add explicit constraints/limits.
3. **Nit** — `plan.md:35-44`: Split Goals and Non-goals into `### Goals` and `### Non-goals` subsections.
4. **Nit** — `plan.md:67`: List full repo-relative paths for all three lab test files consistently.
5. **Nit** — `plan.md:4-5`: Remove duplicate date `2026-12-15` from `Status`.

## egm-style Findings

1. **Nit** — `plan.md:107`: Delete redundant defensive caveat `Security and trading scope` (duplicates Non-goal).
2. **Nit** — `plan.md:56`: Replace "guarantees compatibility with existing test patterns" with "preserves compatibility with three existing test patterns".
3. **Nit** — `plan.md:13, 37, 50-51, 98`: Remove subjective filler adjectives ("clear", "small", "readable", "cleanly", "fragile").
