# Implementation Readiness Report (Stage 9)

**Target:** `docs/vertex-rebuild/designs/vertex-web-unit-fetch-guard/plan.md` (DetailedRange: lines 109-160)
**Reviewers:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`

## egm-implementation-readiness Findings

1. **Blocker** — `plan.md:66, 141` (`stock-detail-workspace.test.tsx`): Passing fake `openbb` breaks line 322 (`data-gateway === "browser"`). Pass `ivHistory` instead of `openbb` in `workspace()`.
2. **Major** — `plan.md:65, 141` (`autopilot-workspace.test.tsx`): Do NOT add `comparisonGateway` to line 618 (`uses the browser API client by default`, which covers the `?? createBrowserEngineComparisonGateway()` fallback branch). Only update the 16 mounts in lines 635–995.
3. **Major** — `plan.md:49-53, 138` (`scripts/lib/jsdom-fetch-guard.ts`): Specify exact TypeScript signatures (`FetchGuardTarget = { fetch?: typeof globalThis.fetch; window?: unknown }`, `describeFetchInput`, `createJsdomFetchGuard`, `installJsdomFetchGuard`) and avoid cross-realm `instanceof URL` by using `typeof input === "string" ? input : "url" in input ? input.url : input.href`.
4. **Major** — `plan.md:144, 151-154` (`settleAfterTeardown`): Specify helper location, require `vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })` in Step 4's polling unmount test so `setTimeout(resolve, 0)` does not hang, and specify clean unmount coordination with `paper-orders.test.tsx`'s `afterEach`.
5. **Major** — `plan.md:145` (`paper-orders.test.tsx`): Specify the exact sequence to trigger a superseded `refresh` (keep mount `gateway.status` pending, submit single-order preview + confirm while `status === null`, assert first signal aborted and second signal active).
6. **Major** — `plan.md:64, 67, 141`: Specify exact never-settling `sectorRotation` stub for `agent-ops-workspaces.test.tsx` and exact fetch-stub hooks for the 3 lab test files.
7. **Major** — `plan.md:136-155`: Require `// @vitest-environment jsdom` on line 1 of `apps/web/src/test/jsdom-fetch-guard.test.ts` and add per-step verification commands.
8. **Nit** — `plan.md:59, 140`: Name the exact target section in `docs/testing.md` (`## jsdom fetch guard` before `## Writing good tests`).
9. **Nit** — `plan.md:157`: Specify exact targeted coverage commands with `--project operations` / `--project unit` and `VITEST_COVERAGE_THRESHOLDS=off` / `--coverage.include`.
10. **Nit** — `plan.md:83, 154`: Place mount `useEffect` before load `useEffect` in `signal-alerts-section.tsx` and pin `create` for the `run` unmount test.

## egm-codebase-details Findings

1. **Blocker** — `plan.md:65, 142`: Pass `ivHistory` (not `openbb`) in `stock-detail-workspace.test.tsx` so Filings `data-gateway="browser"` assertion stays green.
2. **Nit** — `plan.md:145, 152`: Cite existing `settleAfterTeardown` pattern at `apps/web/src/components/portal/charts-workspace.test.tsx:1835-1860`.
3. **Nit** — `plan.md:59, 139`: Do not mix the fetch guard under `## Test deadlines under load` in `docs/testing.md`; add a dedicated subsection.

## egm-style Findings

1. **Nit** — `plan.md:158`: Replace "confirm zero flakes" with "verify 3 consecutive passing runs with zero unhandled rejections."
2. **Nit** — `plan.md:139`: Replace "rejects fast" with "rejects immediately without issuing a network request."
3. **Nit** — `plan.md:145-146, 152, 154`: Tighten "resolving late and rejecting late after unmount" to "resolving or rejecting after unmount."
