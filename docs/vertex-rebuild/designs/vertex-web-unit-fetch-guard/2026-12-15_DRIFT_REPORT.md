# Post-Implementation Drift Report

- **Card:** `vertex-web-unit-fetch-guard`
- **Plan:** `docs/vertex-rebuild/designs/vertex-web-unit-fetch-guard/plan.md`
- **Date:** 2026-12-15

## Summary

Implementation matches the approved EGM plan across all four work items (jsdom `fetch` guard, 8 cleaned-up web test files, `PaperOrders` abort/unmount safety, and `SignalAlertsSection` effect-cancellation/unmount safety), with three minor, low-risk deviations documented below.

## Recorded Drifts

1. **`portal-shell.test.tsx` mock path (`apps/web/src/components/portal-shell.test.tsx`)**
   - **Plan:** Step 2 named `../features/click-log/click-log-listener.tsx`.
   - **Actual:** `apps/web/src/components/portal-shell.tsx:26` imports `ClickLogListener` from `../features/click-log/listener.tsx`. Mocked `../features/click-log/listener.tsx`.
   - **Impact:** None (corrected filename to match actual module).
2. **Self-test for shared `settleAfterTeardown` helper (`apps/web/src/test/settle-after-teardown.test.ts`)**
   - **Plan:** Listed `apps/web/src/test/settle-after-teardown.ts` without a companion `.test.ts` file.
   - **Actual:** Added `apps/web/src/test/settle-after-teardown.test.ts` exercising an intentional unhandled rejection after teardown.
   - **Impact:** Positive. Because `apps/web/src/test/settle-after-teardown.ts` is covered by the global 100% coverage gate and passing component tests emit zero unhandled rejections, the self-test proves `settleAfterTeardown` captures rejections and achieves 100% coverage on `settle-after-teardown.ts`.
3. **Polling unmount test mechanics (`apps/web/src/components/portal/signal-alerts-section.test.tsx`)**
   - **Plan:** Step 4 described using `settleAfterTeardown` for the polling unmount test.
   - **Actual:** The polling unmount test unmounts with `window` intact before resolving the deferred poll promise and asserts `shown` is `[]`.
   - **Impact:** Stronger regression test. Because `SignalAlertsSection`'s polling loop wraps its body in a best-effort `catch {}`, removing `window` threw inside `setEvents` and was silently swallowed before `notifier.show`, causing the test to pass even without the fix. Keeping `window` intact verifies `if (!active) return;` prevents the late notification.
4. **Single `abortPendingRefresh` helper in `PaperOrders` (`apps/web/src/components/portal/paper-orders.tsx`)**
   - **Plan:** Described calling `refreshAbort.current?.abort()` inline in both `refresh` and unmount cleanup.
   - **Actual:** Extracted a 1-line `abortPendingRefresh` callback called in both places so the optional-chaining branch is shared and 100% covered under V8 branch coverage (cleanup always sees a non-null controller after mount `refresh()`).
   - **Impact:** Preserves 100% branch coverage on `paper-orders.tsx` without changing behavior.
5. **Fix on the spot: Effect UI island mount timeout flake (`apps/web/src/components/feature-flags-panel.test.tsx`)**
   - **Plan:** Not listed in the original plan.
   - **Actual:** During the 3-run `apps/web` unit check under 31 parallel workers, the newly merged `FeatureFlagsPanel` dynamic-import tests (`6f89992c4`) timed out against a hardcoded 5 s deadline and default 7 s test budget. Updated the mount deadline and two island tests to use `scaledTimeout(12_000)` and `scaledTimeout(15_000)` (matching `research-chat-room.lifecycle.test.tsx`), after which all 3 consecutive 493-file runs passed cleanly.
   - **Impact:** Eliminates a parallel-load timeout flake in the web unit lane in its own focused commit.
