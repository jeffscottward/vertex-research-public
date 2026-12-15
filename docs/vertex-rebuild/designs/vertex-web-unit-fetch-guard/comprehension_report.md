# Comprehension Test Report (Stage 6)

**Target:** `docs/vertex-rebuild/designs/vertex-web-unit-fetch-guard/plan.md` (FeatureRange: lines 1-108, DetailedRange: lines 109-160)

## What this proposes

This document proposes fixing two sources of flaky tests in the `apps/web` Vitest unit lane. First, it adds a global `fetch` guard (`scripts/lib/jsdom-fetch-guard.ts` and `scripts/lib/jsdom-fetch-guard-setup.ts`, registered in `vitest.config.ts`) that replaces `globalThis.fetch` only in jsdom environments so unstubbed calls immediately return a rejected `Promise` naming the URL, and updates 8 existing `apps/web` test files to inject fake gateways or explicit mocks. Second, it prevents post-unmount `setState` errors in `PaperOrders` and `SignalAlertsSection` by adding mounted-ref checks, aborting in-flight `PaperOrders` refreshes via `AbortController`, guarding `SignalAlertsSection`'s polling loop with an `active` flag, and centralizing post-`await` checks in `runAction(request, apply)` and `run(request, apply)`. All new and modified source files must keep 100% line, branch, function, and statement coverage.

## How the existing system works, per this document

The `apps/web` Vitest `unit` lane runs jsdom tests with Node's real `globalThis.fetch`, and Vitest fails the entire run on any unhandled rejection even if all tests pass. When a jsdom test renders a component without injecting optional gateways or stubbing `fetch`, the component's default browser gateway sends real HTTP requests to `http://localhost:3000`, which fail with connection refusals after jsdom teardown (currently 35 calls across 8 test files in `apps/web`). Separately, `PaperOrders` (`refresh`, `runAction`, and 7 action handlers) and `SignalAlertsSection` (`load`, its polling interval, `run`, and 8 action handlers) call `setState` after `await` without checking whether the component is still mounted or aborting in-flight requests; under React 19, calling `setState` after jsdom removes `window` throws `ReferenceError: window is not defined`.

## Comprehension Findings

No **Blocker** or **Major** findings.

### Nit

1. **Severity:** Nit
   **Affected Scope:** Implementation Plan, Steps 3–4 (`settleAfterTeardown`, lines 144, 151)
   **Discrepancy Description & Rationale:** Both steps instruct using a `settleAfterTeardown` helper, and line 144 describes what it does, but the plan does not state whether `settleAfterTeardown` already exists in the repo, will be defined locally in each test file, or will be created as a shared helper (it is not listed under "Files to create").

2. **Severity:** Nit
   **Affected Scope:** Header & Implementation Plan, Step 5 (`EGM`, `egm-drift-report`, `2026-12-15_DRIFT_REPORT.md`, lines 4, 160)
   **Discrepancy Description & Rationale:** `EGM` and `egm-drift-report` are project-specific process terms/commands used without definition or a link, and `2026-12-15_DRIFT_REPORT.md` has no target directory path.

3. **Severity:** Nit
   **Affected Scope:** Goals and non-goals & Risks and mitigations (`scripts/ci/coverage-baseline.json`, lines 45, 99)
   **Discrepancy Description & Rationale:** The file is cited to explain why the touched files require 100% coverage, assuming the reader already knows it is the repo's coverage-exemption baseline rather than stating that in a short phrase.
