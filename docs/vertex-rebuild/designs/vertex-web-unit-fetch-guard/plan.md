# Web unit lane: jsdom fetch guard and unmount setState safety

- **Author:** job agent of card `vertex-web-unit-fetch-guard`
- **Status:** Approved after EGM review (consolidated report, all rubrics; resolve: auto accept)
- **Date:** 2026-12-15

![Before and after: unstubbed jsdom fetch calls hit localhost and settled after teardown while PaperOrders and SignalAlertsSection called setState after unmount; after the fix, the Vitest jsdom setup blocks unstubbed fetch immediately and both components drop or abort late completions](before-after.png)

## Terms

- **Web unit lane:** the Vitest `unit` project running `apps/web` tests via `pnpm exec vitest run --config ../../vitest.config.ts --project unit .` (also run by `bun run verify:prepush`). Vitest fails a run when any unhandled rejection occurs, even if every test passes.
- **jsdom teardown:** the step after the last test in a `// @vitest-environment jsdom` file, when Vitest removes `window` and `document`. React 19 reads `window.event` during `setState` outside an active React event; calling `setState` after teardown throws `ReferenceError: window is not defined`.
- **Fetch guard:** a Vitest setup hook installed on `globalThis.fetch` only in jsdom environments (`window` defined). It immediately returns a rejected `Promise` with an `Error` naming the request URL instead of opening a real socket.
- **Gateway:** an injected object holding typed API methods for a component (for example `PaperOrdersGateway` or `SignalAlertsGateway`). When omitted, components build a default browser gateway backed by `globalThis.fetch`.
- **Mounted ref:** a React `useRef(false)` set to `true` in a mount `useEffect` and set to `false` in its cleanup. Async action handlers check it after every `await` before calling `setState`.
- **StrictMode:** a React development mode that runs effect setup, cleanup, and setup again synchronously on mount while preserving refs.
- **EGM (Elephant-Goldfish Model):** the repository's multi-stage design review and drift-check process (`docs/vertex-rebuild/designs/`).
- **Coverage baseline (`scripts/ci/coverage-baseline.json`):** the repository's ratchet of per-file coverage exemptions; any measured source file not listed there must maintain 100% line, branch, function, and statement coverage.

## Overview

Two recurring test flakes affect the `apps/web` Vitest unit lane (discovered during `vertex-web-charts-workspace-flake` and `vertex-figuringoutmoney-gap-analysis`):

1. **Unstubbed real `fetch` in jsdom tests.** Vitest runs jsdom tests with Node's real `globalThis.fetch`. When a test renders a component without injecting every optional gateway or stubbing `fetch`, the default gateway sends real HTTP requests to `http://localhost:3000`. Those TCP connection refusals arrive after jsdom teardown and fail the test run with unhandled rejections. A live probe at commit `eb469f337` across all 267 jsdom test files in the repository (`apps/web`: 260, `apps/operator`: 4, `packages/ui`: 3) found 8 test files in `apps/web` making 35 unstubbed `fetch` calls (and 0 in `apps/operator` and `packages/ui`):
   - `apps/web/src/components/portal/autopilot-workspace.test.tsx` (12 calls to `backtestRuns/comparisons/list`)
   - `apps/web/src/components/portal/agent-ops-workspaces.test.tsx` (7 calls to `sectorRotation/snapshot`)
   - `apps/web/src/lab/entries/overview.test.tsx` (6 calls to `goLiveDrafts/queue`)
   - `apps/web/src/components/portal-shell.test.tsx` (5 calls to `clickLog/record`)
   - `apps/web/src/app/(portal)/price-alerts/route-files.test.tsx` (2 calls to `priceAlerts/signals/list` and `events`)
   - `apps/web/src/features/stock-detail/stock-detail-workspace.test.tsx` (1 call to `openbb/ivHistory`)
   - `apps/web/src/lab/entries/backtest-lab.test.tsx` (1 call to `backtestRuns/comparisons/list`)
   - `apps/web/src/lab/entries/lenses.test.tsx` (1 call to `marketHealth/snapshot`)
2. **Late `setState` after unmount in `PaperOrders` and `SignalAlertsSection`.**
   - In `apps/web/src/components/portal/paper-orders.tsx`, `refresh` (lines 530-536) and `runAction` plus all seven action handlers (`handleSinglePreview`, `handleComboPreview`, `handleSingleSubmit`, `handleComboSubmit`, `handleFillWorking`, `handleCancelWorking`, `handleResetConfirm`) call `setState` after `await` with no unmount check and pass no `AbortSignal` to `gateway.status`.
   - In `apps/web/src/components/portal/signal-alerts-section.tsx`, `load` (lines 273-285, including `setFeedback` on line 283), the polling interval async callback (lines 298-323), and `run` plus its eight action handlers (`propose`, `startWatch`, `dismiss`, `remove`, `previewBackfill`, `create`, `check`, `enableNotifications`) call `setState` after `await` with no unmount check.

## Goals and non-goals

### Goals

- Block unstubbed real `fetch` sockets in every jsdom Vitest run by immediately returning a rejected `Promise` with an `Error` naming the target URL, while leaving Node-environment tests untouched.
- Update the 8 identified `apps/web` test files so none of them trigger unstubbed `fetch` calls.
- Ensure `PaperOrders` aborts in-flight `refresh` requests on unmount or superseded refresh and drops late `setState` calls from `refresh` and all action handlers after unmount.
- Ensure `SignalAlertsSection` drops stale or late `setState` and notification calls from its initial load, polling loop, and all action handlers after unmount or effect cleanup.
- Keep every new and modified source file at 100% line, branch, function, and statement coverage (none are in `scripts/ci/coverage-baseline.json`).

### Non-goals

- Changing live order routing, arming, risk limits, backend paper-order logic, or gateway API contracts.
- Editing runtime lab entry modules (`apps/web/src/lab/entries/overview.tsx`, `apps/web/src/lab/entries/backtest-lab.tsx`, `apps/web/src/lab/entries/lenses.tsx`), which are outside test-harness scope.
- Blocking `fetch` in Node-environment Vitest projects (`operations`, `contract`, `integration`).
- Refactoring unrelated pre-existing test files (`charts-workspace.test.tsx`, `papers-workspace.test.tsx`, `use-futures-oi.test.tsx`).

## Design

### 1. Vitest jsdom `fetch` guard

- A root Vitest setup module runs before every test file across all projects. When `window` is undefined (Node environment), it makes no changes. When `window` is defined (jsdom environment), it assigns a guard directly to `globalThis.fetch`.
- Invoking the unstubbed guard returns ``Promise.reject(new Error(`Unstubbed fetch in jsdom test: ${url}. Stub globalThis.fetch or inject a fake gateway.`))`` without opening a socket.
- Direct assignment onto `globalThis.fetch` (rather than `vi.stubGlobal` or `vi.fn`) preserves compatibility with three existing test patterns:
  - `vi.stubGlobal("fetch", custom)` followed by `vi.unstubAllGlobals()` restores `globalThis.fetch` to the guard.
  - `vi.spyOn(globalThis, "fetch")` followed by `vi.restoreAllMocks()` restores `globalThis.fetch` to the guard.
  - Saving and restoring `globalThis.fetch` manually restores the guard.
- Register the new setup files in `scripts/ci/ci-changes.sh` (`touches_debate`) alongside `scripts/lib/test-timeout-setup.ts`, because root `setupFiles` execute in the debate shard too.
- Document the guard in a dedicated `## jsdom fetch guard` section in `docs/testing.md`.
- Fix all 8 existing `apps/web` test files that currently trigger unstubbed `fetch`:
  - `apps/web/src/app/(portal)/price-alerts/route-files.test.tsx`: mock `SignalAlertsSection` alongside `PriceAlertsWorkspace`.
  - `apps/web/src/components/portal-shell.test.tsx`: mock `ClickLogListener` (covered by dedicated tests in `apps/web/src/features/click-log/`).
  - `apps/web/src/components/portal/agent-ops-workspaces.test.tsx`: pass a never-settling `sectorRotation` prop on `MissionControl` mounts that omit it.
  - `apps/web/src/components/portal/autopilot-workspace.test.tsx`: pass `comparisonGateway={comparisonsOf([])}` on the 16 `AutopilotWorkspace` mounts in `describe("AutopilotWorkspace")` that omit it, leaving line 618 (`uses the browser API client by default`, which already stubs `fetch` and covers the default fallback branch) unchanged.
  - `apps/web/src/features/stock-detail/stock-detail-workspace.test.tsx`: pass a never-settling `ivHistory` prop in `workspace()` instead of `openbb`, keeping `openbb === undefined` so the Filings `"browser"` gateway assertion and coverage branch stay intact.
  - `apps/web/src/lab/entries/overview.test.tsx`, `apps/web/src/lab/entries/backtest-lab.test.tsx`, and `apps/web/src/lab/entries/lenses.test.tsx`: install an inline URL-scoped pass-through `fetch` stub per file that intercepts only that file's single known background endpoint (`goLiveDrafts/queue`, `backtestRuns/comparisons/list`, `marketHealth/snapshot`) and delegates every other URL to the saved `globalThis.fetch` guard.

### 2. `PaperOrders` unmount and abort contract

- `PaperOrders` cancels any in-flight `gateway.status` refresh when a newer refresh starts or when the component unmounts, using `AbortController` passed through `gateway.status({}, { signal })`. Aborted completions drop both success and error state updates.
- All seven user-initiated actions execute through a single guarded async boundary that drops post-`await` state updates and error/busy updates once the component unmounts, while keeping error handling wrapped around both the gateway call and result application so no rejection escapes unhandled.
- Under React StrictMode, mount cleanup aborts the first mount's `refresh`, and the second mount starts a fresh active `refresh`.

### 3. `SignalAlertsSection` unmount and cancellation contract

- Initial data loading runs inside an effect-scoped cancellation boundary so unmount, StrictMode double-mount, or a `gateway` prop change ignores stale responses and errors from superseded loads.
- Background polling checks an effect-scoped active flag after `await gateway.events(since)` so late poll completions neither update state nor trigger browser notifications after cleanup.
- All eight user-initiated actions execute through a single guarded async boundary that checks mount state after `await` before updating `feedback`, component state, or `busy`.

## Alternatives

- **Rejected: throw synchronously from the fetch guard.** The Fetch API specification requires `fetch` to return a `Promise`. A synchronous throw breaks callers that chain `fetch(...).catch(...)` without a wrapping `try/catch` (such as best-effort telemetry). Returning a rejected `Promise` fails immediately on the microtask queue with zero network I/O and matches the Fetch contract.
- **Rejected: fail tests automatically in a global `afterEach` hook or add an env-gated strict mode.** Global `afterEach` failure introduces mutable cross-test state and risks breaking concurrent sibling branches whose components render caught optional child gateways; an env-gated strict mode adds unused runtime branches and configuration surface under the 100% coverage gate with no CI consumer. Immediate `Promise.reject(...)` plus fixing the 8 existing test files stops real sockets without extra runtime modes.
- **Rejected: install the guard via `vi.stubGlobal("fetch", ...)` in setup.** Calling `vi.unstubAllGlobals()` in any test's `afterEach` would remove the setup stub and restore real Node `fetch` for subsequent tests in the same file.
- **Rejected: extract a shared guarded-async React hook across `PaperOrders` and `SignalAlertsSection`.** Their lifecycles diverge (`AbortController` refresh + async `apply` vs. `Promise.all` load + `setInterval` polling + sync `apply`), making a shared hook premature abstraction for two call sites.

## Risks and mitigations

- **Silent catch-swallowing on future unstubbed fetches:** Because portal components catch gateway errors inside `try/catch`, a future test that omits an optional gateway will receive an immediate microtask rejection instead of a real socket, which the component's `catch` may swallow without failing the test. Mitigation: the guard guarantees zero real network I/O and eliminates post-teardown socket flakes; explicit tests cover error and unmount paths.
- **Vitest `isolate: true` constraint:** In `vitest@5.0.5`, `jsdom.teardown(globalThis)` does not restore `globalThis.fetch`. Direct assignment leaves Node-environment tests untouched because `vitest.config.ts` relies on default `isolate: true` (fresh worker per file). Mitigation: document this constraint in `docs/testing.md`; if worker reuse (`--no-isolate`) is ever enabled, the guard must restore the original `fetch` on jsdom teardown.
- **Coverage ratchet (100% requirement):** `scripts/lib/jsdom-fetch-guard.ts`, `scripts/lib/jsdom-fetch-guard-setup.ts`, `apps/web/src/components/portal/paper-orders.tsx`, and `apps/web/src/components/portal/signal-alerts-section.tsx` are not in `scripts/ci/coverage-baseline.json` and must maintain 100% lines, branches, functions, and statements. Mitigation: keep `jsdom-fetch-guard-setup.ts` branchless, test every branch of `jsdom-fetch-guard.ts` in `scripts/lib/jsdom-fetch-guard.test.ts` (including dynamic import of `jsdom-fetch-guard-setup.ts`), and cover both resolve-after-unmount and reject-after-unmount paths in `paper-orders.test.tsx` and `signal-alerts-section.test.tsx`.
- **Hidden accidental coverage in the 8 cleaned-up test files:** Removing unstubbed fetches could lower coverage if any component error branch was only reached via a real connection refusal. Mitigation: exclude `autopilot-workspace.test.tsx:618` and pass `ivHistory` (not `openbb`) in `stock-detail-workspace.test.tsx`, then verify coverage on the modified targets.
- **Knip unused-file check:** `scripts/lib/jsdom-fetch-guard-setup.ts` is referenced via `new URL(...)` in `vitest.config.ts`. Mitigation: import `./jsdom-fetch-guard-setup.ts` dynamically in `scripts/lib/jsdom-fetch-guard.test.ts` and run `bun run lint:knip`.

## Implementation Plan

Files to create:

- `scripts/lib/jsdom-fetch-guard.ts`
- `scripts/lib/jsdom-fetch-guard-setup.ts`
- `scripts/lib/jsdom-fetch-guard.test.ts`
- `apps/web/src/test/jsdom-fetch-guard.test.ts`
- `apps/web/src/test/settle-after-teardown.ts`

Files to modify:

- `vitest.config.ts`
- `scripts/ci/ci-changes.sh`
- `scripts/ci/ci-changes.test.ts`
- `docs/testing.md`
- `apps/web/src/components/portal/paper-orders.tsx`
- `apps/web/src/components/portal/paper-orders.test.tsx`
- `apps/web/src/components/portal/signal-alerts-section.tsx`
- `apps/web/src/components/portal/signal-alerts-section.test.tsx`
- `apps/web/src/app/(portal)/price-alerts/route-files.test.tsx`
- `apps/web/src/components/portal-shell.test.tsx`
- `apps/web/src/components/portal/agent-ops-workspaces.test.tsx`
- `apps/web/src/components/portal/autopilot-workspace.test.tsx`
- `apps/web/src/features/stock-detail/stock-detail-workspace.test.tsx`
- `apps/web/src/lab/entries/overview.test.tsx`
- `apps/web/src/lab/entries/backtest-lab.test.tsx`
- `apps/web/src/lab/entries/lenses.test.tsx`

Steps:

1. **Fetch guard implementation and unit tests.**
   - Create `scripts/lib/jsdom-fetch-guard.ts` exporting only:
     - `export interface FetchGuardTarget { fetch?: typeof globalThis.fetch; window?: unknown; }`
     - `export const installJsdomFetchGuard = (target: FetchGuardTarget = globalThis): boolean => ...`
     - Internal helper extracts URL without cross-realm `instanceof URL`: `typeof input === "string" ? input : "url" in input ? input.url : input.href`.
     - Guard returns ``Promise.reject(new Error(`Unstubbed fetch in jsdom test: ${url}. Stub globalThis.fetch or inject a fake gateway.`))``.
   - Create branchless `scripts/lib/jsdom-fetch-guard-setup.ts` calling `installJsdomFetchGuard(globalThis)`.
   - Create `scripts/lib/jsdom-fetch-guard.test.ts` covering Node skip (`window` undefined), jsdom install (`string`, `URL`, and `Request` inputs), and dynamic import of `./jsdom-fetch-guard-setup.ts`.
   - Register `scripts/lib/jsdom-fetch-guard-setup.ts` in `vitest.config.ts` (`test.setupFiles`) and update `scripts/ci/ci-changes.sh` (`touches_debate`) plus `scripts/ci/ci-changes.test.ts`.
   - Create `apps/web/src/test/jsdom-fetch-guard.test.ts` with `// @vitest-environment jsdom` on line 1, proving unstubbed `fetch` rejects immediately without issuing a network request, `window.fetch === globalThis.fetch`, and both `vi.stubGlobal` + `vi.unstubAllGlobals` and `vi.spyOn` + `vi.restoreAllMocks` restore the guard.
   - Add a `## jsdom fetch guard` section to `docs/testing.md` immediately before `## Writing good tests` (including the `isolate: true` constraint).
   - Checkpoint: run `pnpm exec vitest run --project operations scripts/lib/jsdom-fetch-guard.test.ts scripts/ci/ci-changes.test.ts` and `(cd apps/web && pnpm exec vitest run --config ../../vitest.config.ts --project unit src/test/jsdom-fetch-guard.test.ts)`.
2. **Fix the 8 existing `apps/web` test files.**
   - `apps/web/src/app/(portal)/price-alerts/route-files.test.tsx`: mock `../../../components/portal/signal-alerts-section.tsx` alongside `PriceAlertsWorkspace`.
   - `apps/web/src/components/portal-shell.test.tsx`: mock `../features/click-log/click-log-listener.tsx` to return `null`.
   - `apps/web/src/components/portal/agent-ops-workspaces.test.tsx`: define `const pendingSectorRotation = () => new Promise<never>(() => undefined);` and pass `sectorRotation={pendingSectorRotation}` to the 7 `<MissionControl>` mounts that omit it (lines 228, 267, 276, 302, 320, 340, 352, 392 — verify exact count).
   - `apps/web/src/components/portal/autopilot-workspace.test.tsx`: pass `comparisonGateway={comparisonsOf([])}` on the 16 `<AutopilotWorkspace>` mounts in lines 635–995; leave line 618 untouched.
   - `apps/web/src/features/stock-detail/stock-detail-workspace.test.tsx`: pass `ivHistory={{ ivHistory: vi.fn(() => new Promise<never>(() => undefined)) }}` inside `workspace()`; keep `openbb` undefined.
   - `apps/web/src/lab/entries/overview.test.tsx`, `apps/web/src/lab/entries/backtest-lab.test.tsx`, `apps/web/src/lab/entries/lenses.test.tsx`: in `beforeEach`, capture `const guard = globalThis.fetch;` and `vi.stubGlobal("fetch", vi.fn((input, init) => (String(typeof input === "string" ? input : "url" in input ? input.url : input.href).includes("<endpoint>") ? new Promise<never>(() => undefined) : guard(input, init))))` for `goLiveDrafts/queue`, `backtestRuns/comparisons/list`, and `marketHealth/snapshot` respectively, and call `vi.unstubAllGlobals()` in `afterEach`.
   - Checkpoint: run all 8 modified test files with `pnpm --filter @darkfactory/web exec vitest run --config ../../vitest.config.ts --project unit ...`.
3. **`PaperOrders` failing tests, then unmount and abort fix.**
   - Create `apps/web/src/test/settle-after-teardown.ts` exporting `settleAfterTeardown(unmount: () => Promise<void>, settlers: readonly (() => void)[])` following `apps/web/src/components/portal/charts-workspace.test.tsx:1835-1859` (unmounts roots, attaches `process.on("unhandledRejection")`, stubs `window` to `undefined`, calls settlers, awaits `setTimeout(resolve, 0)`, restores only `window` via `vi.stubGlobal("window", page)` in `finally`, and removes the listener).
   - Add tests in `apps/web/src/components/portal/paper-orders.test.tsx` (using a local root unmount callback compatible with `afterEach`) covering:
     - `refresh` resolving or rejecting after unmount with zero unhandled rejections, and verifying the `AbortSignal` passed to `gateway.status` is aborted on unmount.
     - Superseded `refresh`: keep the mount `gateway.status` promise pending, submit the single-order preview form and click confirm while `status === null` (triggering `refresh()` inside `handleSingleSubmit`), and assert the first call's `signal.aborted === true` while the second call's `signal.aborted === false`.
     - `runAction` (`handleSinglePreview`) resolving or rejecting after unmount.
     - `handleSingleSubmit` unmounting while the post-submit `refresh()` is in flight.
     - StrictMode mount rendering status cleanly.
   - Implement in `apps/web/src/components/portal/paper-orders.tsx`:
     - `const mounted = useRef(false);` and `const refreshAbort = useRef<AbortController | null>(null);`.
     - `refresh` aborts prior controller, creates a new `AbortController`, calls `gateway.status({}, { signal: controller.signal })`, updates `setStatus` outside `try` when `!controller.signal.aborted`, and updates `setMessage` in `catch` only when `!controller.signal.aborted`.
     - Mount `useEffect` sets `mounted.current = true; void refresh();` and returns cleanup setting `mounted.current = false` and calling `refreshAbort.current?.abort()`.
     - Refactor `runAction` to `runAction<T>(request: () => Promise<T>, apply: (result: T) => Promise<void> | void)` keeping both `await request()` and `await apply(result)` inside `try/catch/finally`, returning early after `await request()` if `!mounted.current`, and guarding `setMessage` and `setBusy(false)` with `if (mounted.current)`. Update all 7 handlers.
   - Checkpoint: run `paper-orders.test.tsx` with coverage restricted to `paper-orders.tsx`.
4. **`SignalAlertsSection` failing tests, then unmount fix.**
   - Add tests in `apps/web/src/components/portal/signal-alerts-section.test.tsx` using `settleAfterTeardown` covering:
     - Initial load resolving or rejecting after unmount.
     - Polling `gateway.events` resolving after unmount using `vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })` (verifying zero unhandled rejections and zero `notifier.show` calls).
     - `run` (`create` handler) resolving or rejecting after unmount.
     - StrictMode mount showing rules without stale overwrites.
   - Implement in `apps/web/src/components/portal/signal-alerts-section.tsx`:
     - Place mount `useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, [])` before the initial load `useEffect`.
     - Inline the initial load inside its `useEffect` with `let active = true;` (set `active = false` in cleanup), guarding both success updates (`setData`, `setEvents`, `remember`) and `catch` (`setFeedback`) with `if (!active) return`.
     - In the polling `useEffect`, add `let active = true;` (set `active = false` in cleanup) and return immediately after `await gateway.events(since)` if `!active`.
     - Refactor `run` to `run<T>(request: () => Promise<T>, apply: (result: T) => string)` with `mounted.current` guards in success, `catch`, and `finally`, and update all 8 handlers.
   - Checkpoint: run `signal-alerts-section.test.tsx` with coverage restricted to `signal-alerts-section.tsx`.
5. **Verification and drift report.**
   - Run targeted coverage checks (`VITEST_COVERAGE_THRESHOLDS=off` with `--coverage.include`) verifying 100% lines, branches, functions, and statements on `scripts/lib/jsdom-fetch-guard.ts`, `scripts/lib/jsdom-fetch-guard-setup.ts`, `apps/web/src/components/portal/paper-orders.tsx`, and `apps/web/src/components/portal/signal-alerts-section.tsx`.
   - Run 3 consecutive full `apps/web` unit test runs (`pnpm --filter @darkfactory/web test:unit`) to verify 3 consecutive passing runs with zero unhandled rejections.
   - Run `bun run verify:prepush` from the repository root (covers format, Biome lint, markdownlint, knip, boundaries, auth schema, OpenAPI, typecheck, docs check, gateway test, and unit/contract/operations suites).
   - Write the post-implementation drift report at `docs/vertex-rebuild/designs/vertex-web-unit-fetch-guard/2026-12-15_DRIFT_REPORT.md`.
