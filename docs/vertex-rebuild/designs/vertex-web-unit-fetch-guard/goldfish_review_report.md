# Goldfish Annotated Review Report

Status: resolved (Auto accept applied per standing rule, 2026-12-15)
**Target:** `docs/vertex-rebuild/designs/vertex-web-unit-fetch-guard/plan.md` (`full file`)

Summary counts:

- **PROPOSE FIX (applied):** 15 (B1, M1, M2, M3, M4, M5, M6, M7, M8, M9, N1, N2, N3, N4, N5, N6 — consolidated across all rubrics)
- **CONTEST:** 2 (env-gated strict mode / `onUnstubbed` callback from S5 `egm-inventive-catalyst` #1; shared guarded-async React hook from S5 `egm-inventive-catalyst` #3 — both contested with Stage 8 `egm-zoom-out` evidence)
- **ESCALATE:** 0
- **DECLINE:** 0

## Prioritized Findings & AI Suggestions

### [B1] [`egm-design`, `egm-codebase-details`, `egm-implementation-readiness`] - Severity: Blocker

- **Affected Scope:** `plan.md:65, 141` (`Design §1`, `Implementation Plan Step 2`)
- **Discrepancy Description:** Passing a fake `openbb` gateway in `stock-detail-workspace.test.tsx` flips `OpenbbFilingsTab` `data-gateway` to `"supplied"`, failing line 322 (`toBe("browser")`) and dropping `openbb === undefined` branch coverage.
- **Rationale:** `StockDetailWorkspaceProps` already exposes `ivHistory?: IvHistoryGateway` wired to `IvRankHistoryPanel` via `gateway={ivHistory ?? openbb}`.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid blocker verified in `stock-detail-workspace.tsx:471, 638, 643`.
- ***Proposed Edit:*** Replace fake `openbb` with `ivHistory={{ ivHistory: vi.fn(() => new Promise<never>(() => undefined)) }}` inside `workspace()`.

### [M1] [`egm-implementation-readiness`] - Severity: Major

- **Affected Scope:** `plan.md:65, 141` (`autopilot-workspace.test.tsx`)
- **Discrepancy Description:** Adding `comparisonGateway` to line 618 removes coverage of the `comparisonGateway ?? createBrowserEngineComparisonGateway()` fallback branch.
- **Rationale:** Line 618 already stubs `fetch` and is the sole test exercising that default branch.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Verified in `autopilot-workspace.test.tsx:616-619`.
- ***Proposed Edit:*** Restrict `comparisonGateway={comparisonsOf([])}` additions to the 16 mounts in lines 635–995 and exclude line 618.

### [M2] [`egm-zoom-out`, `egm-inventive-catalyst`, `egm-design`, `egm-implementation-readiness`] - Severity: Major

- **Affected Scope:** `plan.md:67, 131-133, 141` (three lab test files)
- **Discrepancy Description:** Blanket never-settling `fetch` stubs disable the fetch guard across all 25+ lab entries in `overview.test.tsx`, `backtest-lab.test.tsx`, and `lenses.test.tsx`.
- **Rationale:** A 3-line inline URL-scoped pass-through per file silences only the known background endpoint (`goLiveDrafts/queue`, `backtestRuns/comparisons/list`, `marketHealth/snapshot`) and delegates every other URL to the saved guard.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Keeps the guard active without touching runtime lab modules or building a helper utility.
- ***Proposed Edit:*** Specify inline URL-scoped pass-through stubs delegating unmatched URLs to the saved `globalThis.fetch` guard and restoring via `vi.unstubAllGlobals()`.

### [M3] [`egm-zoom-out`, `egm-design`] - Severity: Major

- **Affected Scope:** `plan.md:37-38, 98, 102-107` (`Goals`, `Alternatives`, `Risks`)
- **Discrepancy Description:** Goal 2 implied ongoing enforcement of zero unstubbed fetches even though caught rejections pass silently, and the `afterEach` rejection rationale misstated why direct unit tests break.
- **Rationale:** Clarifying the invariant and correcting the rationale aligns specification with behavior.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Verified; avoids misleading claims without adding YAGNI runtime modes.
- ***Proposed Edit:*** Narrow Goal 2 to blocking real sockets and fixing the 8 identified files; document silent catch-swallowing in Risks; correct the `afterEach` rationale in Alternatives.

### [M3b] [`egm-inventive-catalyst`] - Severity: Major (Contested)

- **Affected Scope:** `plan.md:50-54, 98` (env-gated strict mode / `onUnstubbed` callback)
- **Discrepancy Description:** Proposed adding `onUnstubbed` callback and `VERTEX_FETCH_GUARD_STRICT=1` env mode.
- **Rationale:** Stage 8 `egm-zoom-out` #1 identified this as YAGNI: no CI job invokes it, and it adds extra surface under the 100% coverage ratchet.
- ***AI Suggestion:*** CONTEST
- ***Justification:*** Per `vitest.config.ts` 100% coverage rule and Stage 8 `intermediate_zoom_out_report.md` #1, keeping `jsdom-fetch-guard` minimal without unused env flags avoids speculative infrastructure (`AGENTS.md` Golden Rule 12).

### [M4] [`egm-design`] - Severity: Major

- **Affected Scope:** `plan.md:53-57, 102-107` (`Risks and mitigations`)
- **Discrepancy Description:** Vitest `jsdom.teardown` does not restore `globalThis.fetch`; direct assignment depends on Vitest's default `isolate: true`.
- **Rationale:** Undocumented constraint could break Node tests if `--no-isolate` is ever enabled.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid documented constraint.
- ***Proposed Edit:*** Add an `isolate: true` constraint entry to Risks and mitigations.

### [M5] [`egm-inventive-catalyst`, `egm-design`, `egm-zoom-out` S8] - Severity: Major

- **Affected Scope:** `plan.md:84-93` (`SignalAlertsSection`)
- **Discrepancy Description:** Component-scoped `mounted.current` in `SignalAlertsSection.load` leaves a StrictMode / `gateway`-prop-change stale-response race.
- **Rationale:** Inlining `load` inside its `useEffect` with an effect-local `let active = true` cleanup flag closes the race cleanly.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Matches the polling `useEffect` pattern and requires no extra refs; keeping `run(request, apply)` single-stage per Stage 8 #4 avoids over-complicating `check`.
- ***Proposed Edit:*** Specify effect-local `let active = true` cancellation inside `SignalAlertsSection`'s initial load `useEffect`.

### [M6] [`egm-zoom-out`, `egm-comprehension`, `egm-codebase-details`, `egm-implementation-readiness`] - Severity: Major

- **Affected Scope:** `plan.md:111-116, 144-154` (`settleAfterTeardown`, fake timers, superseded `refresh`)
- **Discrepancy Description:** `settleAfterTeardown` placement was unspecified, fake timers in polling unmount test would hang `setTimeout(resolve, 0)`, and the superseded `refresh` test lacked an exact trigger sequence.
- **Rationale:** Extracting `apps/web/src/test/settle-after-teardown.ts` for the two modified test files (without refactoring unrelated files) and specifying both test sequences removes all ambiguity.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Verified in `paper-orders.tsx:684` and `charts-workspace.test.tsx:1835-1859`.
- ***Proposed Edit:*** Add `apps/web/src/test/settle-after-teardown.ts` to Files to create; specify `vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })` and the exact superseded `refresh` sequence.

### [M6b] [`egm-inventive-catalyst`] - Severity: Major (Contested)

- **Affected Scope:** `plan.md:71-93` (shared guarded-async React hook)
- **Discrepancy Description:** Proposed extracting a shared React hook for `PaperOrders` and `SignalAlertsSection`.
- **Rationale:** Stage 8 `egm-zoom-out` #2 confirmed the two lifecycles diverge (`AbortController` + async `apply` vs. `Promise.all` + `setInterval` + sync `apply`) and a shared hook is premature abstraction for two call sites.
- ***AI Suggestion:*** CONTEST
- ***Justification:*** Per `AGENTS.md` Golden Rule 12 and Stage 8 `intermediate_zoom_out_report.md` #2, local `runAction`/`run` in each component is simpler and avoids premature abstraction.

### [M7] [`egm-implementation-readiness`, `egm-zoom-out` S5] - Severity: Major

- **Affected Scope:** `plan.md:49-53, 138` (`scripts/lib/jsdom-fetch-guard.ts`)
- **Discrepancy Description:** Missing strict TypeScript signature for `exactOptionalPropertyTypes` + `DOM` lib, cross-realm `instanceof URL` fragility, and over-exported internal helpers.
- **Rationale:** Exporting only `FetchGuardTarget` and `installJsdomFetchGuard` with `"url" in input ? input.url : input.href` minimizes API surface and prevents cross-realm bugs.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Verified against `scripts/tsconfig.json`.
- ***Proposed Edit:*** Document exact `FetchGuardTarget` and `installJsdomFetchGuard` signatures and URL extraction rule in `## Implementation Plan`.

### [M8] [`egm-zoom-out` S5 & S8, `egm-implementation-readiness`] - Severity: Major

- **Affected Scope:** `plan.md:46-93, 136-155` (`Design §1–§3`, `Implementation Plan`)
- **Discrepancy Description:** `Design` contained code-level mechanics; Step 1 omitted `// @vitest-environment jsdom` for `apps/web/src/test/jsdom-fetch-guard.test.ts`; Steps 1–4 lacked per-step checkpoints.
- **Rationale:** Separating contract-level Design from detailed Implementation Plan and adding per-step verification satisfies both Zoom-Out and Implementation Readiness standards.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Valid structural and readiness improvement.
- ***Proposed Edit:*** Keep `Design` at contracts/invariants, move mechanics into `Implementation Plan`, require `// @vitest-environment jsdom`, and add verification commands per step.

### [M9] [`egm-structural`] - Severity: Major

- **Affected Scope:** `plan.md:52`
- **Discrepancy Description:** Backslash-escaped backticks inside single-backtick code span break CommonMark rendering.
- **Rationale:** CommonMark requires double backticks to enclose literal backticks.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** Verified syntax defect.
- ***Proposed Edit:*** Wrap the snippet in double backticks.

### [N1–N6] [`egm-design`, `egm-structural`, `egm-style`, `egm-comprehension`, `egm-codebase-details`, `egm-implementation-readiness`] - Severity: Nit

- **Affected Scope:** `plan.md` (metadata, Goals/Non-goals, Design, Risks, Implementation Plan)
- **Discrepancy Description:** Keep `await apply(result)` inside `try/catch` in `PaperOrders.runAction`; register setup files in `scripts/ci/ci-changes.sh` + `ci-changes.test.ts`; add dedicated `## jsdom fetch guard` section in `docs/testing.md`; specify exact coverage commands, `sectorRotation` stub, and `create` handler; polish headings, paths, terminology, and calibrated prose.
- **Rationale:** Each small edit prevents implementation friction or improves clarity.
- ***AI Suggestion:*** PROPOSE FIX
- ***Justification:*** All Nits are cheap and improve precision.
- ***Proposed Edit:*** Apply all N1–N6 updates in the resolved `plan.md`.
