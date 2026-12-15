# Initial Zoom Out Report (Stage 5)

**Target:** `docs/vertex-rebuild/designs/vertex-web-unit-fetch-guard/plan.md` (full file, lines 1-160)
**Reviewers:** `egm-zoom-out`, `egm-inventive-catalyst`

## egm-zoom-out Findings

1. **Major** — `Goals and non-goals` (line 43), `Design §1` (line 67), `Implementation Plan` (lines 131–133, 141–142): Blanket never-settling `fetch` stubs are duplicated across three lab test files (`overview.test.tsx`, `backtest-lab.test.tsx`, `lenses.test.tsx`) instead of injecting fake gateways or narrowing the interception to specific known URLs. `overview.tsx` (`PortfolioTabs` accepts `draftsGateway`) and `backtest-lab.tsx` (`AutopilotWorkspace` accepts `comparisonGateway`) do not touch `marketHealth`. If lab entries stay untouched, reject unexpected URLs instead of silencing all `fetch` calls.
2. **Major** — `Goals and non-goals` (lines 37–38), `Design §1` (lines 50–59), `Alternatives` (line 98), `Implementation Plan` Step 5 (lines 156–160): Goal 2 ("so the current suite triggers zero unstubbed `fetch` calls") is neither enforced by the reject-only guard nor checked in Step 5 verification, because portal components catch fetch errors inside `try/catch`. Add a verification/strict mechanism or narrow Goal 2.
3. **Major** — `Implementation Plan` Steps 3–4 (lines 144, 151): Plan duplicates a local `settleAfterTeardown` helper into `paper-orders.test.tsx` and `signal-alerts-section.test.tsx` instead of extracting one shared helper under `apps/web/src/test/` (joining 3 existing copies in `charts-workspace.test.tsx`, `papers-workspace.test.tsx`, and `use-futures-oi.test.tsx`).
4. **Major** — `Design §1` (lines 50–54), `Design §2` (lines 71–82), `Design §3` (lines 86–93): High-level `Design` sections drop into code-level implementation weeds (internal helper names, boolean return values, exact ref names, exact `try`/`finally` placement) instead of staying at architectural boundaries, contracts, and invariants.
5. **Nit** — `Design §1` (lines 50–55), `Risks and mitigations` (line 106), `Implementation Plan` (lines 113–115, 138–139): Over-exported internal helpers (`describeFetchInput`, `createJsdomFetchGuard`) in `scripts/lib/jsdom-fetch-guard.ts`, and `scripts/lib/jsdom-fetch-guard-setup.ts` should also be registered in `scripts/ci/ci-changes.sh:96` alongside `scripts/lib/test-timeout-setup.ts`.

## egm-inventive-catalyst Findings

1. **Major** — Lines 22, 37–38, 50–54, 98: Silent rejection vs. regression enforcement in the jsdom `fetch` guard. Separate Fetch-contract rejection from reporting/enforcement policy (e.g., an optional `onUnstubbed` callback and an env-gated audit/strict mode in `jsdom-fetch-guard-setup.ts`) so zero-hit verification can be re-run automatically without writing another ad-hoc probe.
2. **Major** — Lines 25, 29–30, 43, 67, 131–133, 141–142: Blanket never-settling `fetch` stub blinds the new guard across three lab test suites. Narrow interception to the exact known leaks (URL-scoped pass-through that forwards all other URLs to the guard, or injecting fake gateways).
3. **Major** — Lines 71–93, 100, 104, 143–155: Per-component duplication of guarded async action runners and teardown test helpers. Extract a minimal shared helper under `apps/web/src/test/` for `settleAfterTeardown`, and consider extracting a minimal shared hook for guarded mounted async state updates.
4. **Nit** — Lines 86–88 (`Design §3`): `SignalAlertsSection.load` uses component-scoped `mounted.current` instead of effect-scoped cancellation (`let active = true` inside its `useEffect`), leaving a StrictMode / `gateway`-prop-change race where Mount #1's late response can overwrite Mount #2's state.
