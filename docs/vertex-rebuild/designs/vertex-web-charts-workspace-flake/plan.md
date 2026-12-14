# vertex-web: charts loads that settle after unmount fail the web unit lane

- **Author:** job agent of card `vertex-web-charts-workspace-flake`
- **Status:** Approved after EGM review (consolidated report, all rubrics; resolve: auto accept), 2026-12-14
- **Date:** 2026-12-14

![Before and after: a charts load that settled after the test file was torn down threw "window is not defined" as an unhandled rejection; after the fix, a late load sets no state and the test file sends no real request](before-after.png)

## Terms

- **Web unit lane:** the `apps/web` part of the Vitest `unit` project. `bun run verify:prepush` (the hook that runs on every `git push`) runs it. Vitest fails a run that reports an unhandled error or rejection, also when every test passes.
- **Teardown:** the step after the last test of a file, when Vitest removes the jsdom globals (`window`, `document`).
- **Load:** a request that a component starts and whose result it puts into React state when the request settles.
- **Gateway:** an object with the request methods of one API area (for example `BacktestsGateway` with `list` and `get`). `ChartsWorkspace` takes gateways as props. A **default gateway** is the browser client it builds when a prop is missing. The client sends oRPC requests (the typed API of this repo) with `fetch`.
- **Generation counter:** a ref that a load increments when it starts. A result is used only when its number is still the newest, so an older result never replaces a newer one.
- **StrictMode:** a React development mode that runs each effect's setup, then its cleanup, then its setup again, to find effects that are not safe to run twice. State and refs are kept between the two runs.
- **`started` ref:** the existing ref in `ChartsWorkspace` that makes the mount effect start its loads only once, also under StrictMode.

## Overview

On 2026-12-14 the web unit lane of `verify:prepush` passed all 484 files and 5159 tests but reported 1 unhandled rejection, so the push failed. The stack pointed at `apps/web/src/components/portal/charts-workspace.tsx:943` at base commit `b76608684`: the `catch` of the backtest list load in the mount effect of `ChartsWorkspace` (the `/charts` page) called `setBacktestList` after the teardown.

The cause has two parts:

1. **Late loads set state after unmount.** `ChartsWorkspace` has four loads of its own: the backtest list, the price bars, the trades of a selected backtest and the order-flow marks. The order-flow marks load already drops a late result (its effect cleanup increments its generation counter). The other three check nothing. In a browser, their late update runs against a page that is no longer shown, and nothing fails. In a unit test that ends before the request settles, the update runs after the teardown. React 19 reads `window.event` to choose the priority of an update made outside a React event (`resolveUpdatePriority` in `react-dom`), so with no `window` the update throws. The load was started with `void`, so its promise rejects with no handler. The futures open-interest hook (`use-futures-oi.ts`), which `ChartsWorkspace` calls, has the same gap: its read effect keeps a read in flight when it cleans up, because `enabled` can come back.
2. **The test file sends real requests.** The tests "loads a CONTFUT deep link with exchange and preserves secType/exchange in URL" and "defaults CONTFUT deep link without exchange to CME" pass only a market data gateway, and most other tests leave some gateways out. The default gateways call `fetch` on `http://localhost:3000`. The last test ended while its backtest list request was open, and the connection refusal arrived after the teardown.

The same class of failure was fixed in `papers-workspace.tsx` by [PR #212](https://github.com/jeffscottward/vertex-research-public/pull/212) (card `vertex-web-papers-workspace-flake`).

## Goals and non-goals

- **Goal:** no load of `ChartsWorkspace` or of the hooks it calls sets state after the page unmounts.
- **Goal:** `charts-workspace.test.tsx` sends no real network request.
- **Goal:** under StrictMode the bars and the backtest list still load once each and still show. This keeps the current `started` behavior. A second request would occur only in development, but a second bars request also counts against the IBKR historical-data pacing limit (the server's `PACED` error).
- **Non-goal:** any change to what the page shows, requests or stores while it is mounted.
- **Non-goal:** the other child panels and hooks (JEV verdict, options analytics, IV rank history, expected move, gamma levels). Each already drops a late result through a generation counter that its cleanup increments.
- **Non-goal:** `PaperOrders` (the paper-order drawer of the page) and other test files that render components with default gateways. Both move to card `vertex-web-unit-fetch-guard`: `PaperOrders` is an order path, which gets its own PR, and a shared `fetch` stub changes every web test file.
- **Non-goal:** the paper ticket and any order, arming or risk path. This change does not touch them.

## Fix

1. **Mounted ref.** `ChartsWorkspace` gets a ref `mounted`. Its own effect sets it to `true` on setup and to `false` on cleanup. The three loads check `mounted.current` after their `await`, in the success path and in the `catch` branch, and set state only when it is `true`. The bars and trades loads keep their generation check as well. The success update moves after the `try`/`catch`: before, an error of that update went to the `catch` and showed as a failed load, and a missing success guard could not be found by a test. The synchronous `loading` updates before the `await` stay unguarded: they run while the page is mounted. The same pattern is already used in `passkey-security-section.tsx` and `golive-draft-queue.tsx`.
2. **StrictMode.** StrictMode runs the cleanup (`mounted` becomes `false`) and the setup again (`mounted` becomes `true`) in one synchronous pass, so no request can settle between them. The `started` ref still stops the second run of the mount effect, so each load runs once, and its result shows because `mounted` is `true` again when it settles.
3. **Futures open interest.** `useFuturesOi` gets the same mounted ref in its own effect. The read effect cannot be the flag: its cleanup also runs while the component stays (when `enabled` goes off), and it keeps that read on purpose.
4. **No network in the test file.** `charts-workspace.test.tsx` stubs `fetch` for the whole file with `offline`, a mock whose request never settles. Panels then stay in the loading state that the tests already expect, as with the existing never-settling `optionsGateway`. The oRPC link reads `globalThis.fetch` once, when its browser client is built, so the stub must stay for the whole file.

## Alternatives

- **Rejected: cleanup flag in the mount effect (PR #212 form).** With the `started` ref, the second effect run returns early and creates no flag; the flag of the first run was set to `false` by the cleanup, so the list would never show under StrictMode.
- **Rejected: list load in its own effect without the `started` ref.** It works with a cleanup flag, but StrictMode then sends two list requests (development only), and the bars and trades loads still need a guard after unmount.
- **Rejected: keep the in-flight list promise in a ref and await it again on the second effect run.** It keeps one request, but adds a reset rule for the promise ref, and the bars and trades loads still need the mounted ref.
- **Rejected: abort the requests on unmount.** The gateways take no `AbortSignal`; it would change three methods of two gateway interfaces (`MarketDataGateway.bars`, `BacktestsGateway.list`, `BacktestsGateway.get`). In production an abandoned request keeps running until it settles; this cost exists today and does not change.
- **Rejected here: one `fetch` stub for all jsdom tests in the unit project's `setupFiles`.** It would stop the failure in every file, but it changes every web test file and can break tests that now pass by accident. Card `vertex-web-unit-fetch-guard` holds it.
- **Rejected: pass fake gateways in the two deep-link tests instead of the file-wide stub.** Most other tests also leave gateways out (open interest, paper orders, options chain, flow snapshot, order flow), so the file would still send real requests.

## Risks and mitigations

- **Coverage could fall below the baseline.** Rule: a file in `scripts/ci/coverage-baseline.json` must stay at or above its minimums in the merged suite; other files must reach 100%. `charts-workspace.tsx` minimums: lines 97.09, branches 92.85, functions 96.73, statements 96.99. Measured with `charts-workspace.test.tsx` alone (a lower bound, because other files can only add coverage): lines 98.77, branches 95.03, functions 96.8, statements 98.86. `use-futures-oi.ts` stays at 100% with its own test file. The baseline is not raised in this change.
- **React `Activity` would drop results.** If a hidden tree runs its cleanup while a load is in flight, the result is dropped, and `started` blocks a new load when the tree shows again. `apps/web` does not use `Activity` today (vinext uses it only with `cacheComponents`). Enabling either requires reworking this guard.
- **A test needs a real response.** No test in the file does: all 48 tests pass with the stub. Before the stub, a refused real request covered the backtest list failure state by accident; two tests now cover it on purpose.
- **Security and scalability:** no change. The fix adds a ref check to three client-side state updates and one hook; requests, auth and data paths stay the same.

## Implementation Plan

Files: Modify `apps/web/src/components/portal/charts-workspace.tsx`, `charts-workspace.test.tsx`, `use-futures-oi.ts`, `use-futures-oi.test.tsx` (all in `apps/web/src/components/portal/`). Create `plan.md`, `before-after.svg` and `before-after.png` in this folder.

1. **Failing tests, charts.** In `charts-workspace.test.tsx`, add the describe block `ChartsWorkspace loads that settle after the page is gone`.
   - Pages render with all five test gateways: `backtests` (`backtestsGateway()`), `marketData` (`marketGateway(async () => output())`), `flowEvents` (`pendingFlowEventsGateway()`), `jevVerdict` (`jevGateway()`), `optionsAnalytics` (`optionsGateway()`). A test replaces one gateway method with a promise that the test settles by hand; no late load uses `fetch`.
   - Helper `settleAfterTeardown(settlers)`: unmount every root; collect rejections with `process.on("unhandledRejection")`; save `window`, then `vi.stubGlobal("window", undefined)`; call the settlers; wait for `setTimeout(resolve, 0)` so Node reports rejections; in `finally` put `window` back with `vi.stubGlobal("window", page)` (not `vi.unstubAllGlobals()`, which would also remove the file's `fetch` stub) and remove the listener.
   - One test per load (list, bars, trades). Each mounts two pages, one whose load succeeds late and one whose load fails late, and expects no unhandled rejection. The trades test starts its load by selecting `bt-1` in `Backtest trades`.
   - One StrictMode test expects one bars request, one list request, and both results on the page. It passes on the old component too; it fails if the guard breaks StrictMode.
   - Two tests show a backtest list failure while the page is mounted (`FORBIDDEN`, and a storage error with a message): the failure text replaces the `Backtest trades` picker.
   - Commit the tests before the fix. The three late-load tests fail on the old component. The commit is a test-first record: the PR merges with a merge commit, so `git bisect --first-parent` does not stop on it.
2. **Fix, charts.** In `charts-workspace.tsx`, add `mounted` and its effect after the `started` ref. In `load`, declare `let data: MarketBarsOutput`, assign it with `await` inside the `try`, set the error state in the `catch` and return, and set the ready state after the `try`/`catch`; guard both with `mounted.current && mine === generation.current`. Do the same in the mount effect (`let rows: BacktestResultSummaryOutput[]`, guard `mounted.current`) and in `chooseBacktest` (`let detail: BacktestGetOutput`, guard `mounted.current && mine === tradesGeneration.current`).
3. **No network, charts.** Add `const offline = vi.fn(() => new Promise<never>(() => undefined))`; `vi.stubGlobal("fetch", offline)` in `beforeAll`; `vi.unstubAllGlobals()` in `afterAll`. Add the test "sends the requests of the default gateways to the file's fetch stub": clear `offline`, render with only a market data gateway, expect a call to `offline`.
4. **Failing test, then fix, futures open interest.** In `use-futures-oi.test.tsx`, add "sets no state when a read settles after unmount" (same mechanism as step 1, one late read with a series), and "reads once and shows the series under StrictMode" (the `harness` helper takes a `strict` flag). In `use-futures-oi.ts`, add `mounted` and its effect before the read effect; `settle` returns at once when `mounted.current` is `false`.
5. **Verify.** From `apps/web`:
   - `pnpm exec vitest run --config ../../vitest.config.ts --project unit src/components/portal/charts-workspace.test.tsx src/components/portal/use-futures-oi.test.tsx`: all tests pass, no unhandled error.
   - `pnpm exec tsc --noEmit -p tsconfig.json`: exit 0.

   From the repo root:
   - `bunx --bun --no-install biome format <changed files>` and `bunx --bun --no-install biome lint <changed files>`: no errors (the existing complexity warning on `ChartsWorkspace` stays at 65).
   - `git push` runs `verify:prepush`: exit 0. Then the PR checks pass on the exact head.
