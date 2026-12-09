# Bug-Fix Plan: Mission Control 503 Slot Starvation & Missing IBKR 2FA Button

![Before vs After: DB slot release, bounded bridge timeout, and 2FA button availability](./before-after.svg)

- **Card:** `vertex-mission-control-capacity-2fa-button`
- **Flow:** full (bug fix)
- **Risk:** code (availability, timeout, and UI resilience only; zero changes to trading rules, order gates, sizing, arming, or live orders)
- **Deploy:** none in this PR (off-hours QuantVPS `vertex-web` deploy tracked separately outside 07:00–16:00 ET)

## 1. Problem

When IBKR Gateway entered a half-logged-in state (`loginState: "logged-in"`, `feedsMissing: true`), two failures cascaded on QuantVPS:

1. **DB slot starvation (`503 DATABASE_CAPACITY`):** `withRequestScope` holds one of 8 PostgreSQL request slots for the entire oRPC handler lifetime. `vertexOrders.status` used the 160s order-placement timeout (`BRIDGE_TIMEOUT_MS`) and did not coalesce concurrent `GET /account` calls, so 5 stacked polls hung for 21–82s alongside `goLiveDrafts.queue` (28–32s). All 8 slots filled, causing `getRequestPortalSession`, `dashboard.summary`, and `ibkrRecovery.status` to fail with `503 DATABASE_CAPACITY` and crash `/dashboard` into `"Dashboard failed to render"`.
2. **Missing IBKR 2FA button:** `IbkrRecoveryButton` returned `null` whenever `model.status === null` (such as a failed first poll), and `/portfolio` did not mount `IbkrRecoveryButton` / `IbkrRecoveryPanel` at all.

## 2. Minimal Fix Design (Resolved via EGM Review)

1. **Early DB slot release (`releaseDatabaseScope` + `releaseRequestDatabase`):**
   - Expose `releaseDatabaseScope?: () => Promise<void>` on `WebRequestScope` (`apps/web/src/server/request-scope.ts`, calling `database.finalize()` idempotently; optional so existing `WebRequestScope` test mocks stay valid) and wire it into `ApiContext` (`packages/api/src/server/context.ts` + `apps/web/src/app/api/orpc/[...rest]/route.ts`).
   - Export a single helper `releaseRequestDatabase(context: ApiContext): Promise<void>` from `packages/api/src/server/context.ts` so every handler calls it without duplicating optional-chaining branches (preserving 100% branch coverage).
   - Release the DB slot immediately after auth/DB reads and before slow external HTTP fetches in:
     - `packages/api/src/server/vertex-orders.ts` (`vertexOrders.status`)
     - `packages/api/src/server/golive-drafts.ts` (`goLiveDrafts.queue`: await DB queries `planInForce`, `listDrafts`, `readSends`, `lastRun`, plus `decisionRefusal` FIRST; call `await releaseRequestDatabase(context)`; then run `withLiveQuotes`, `readAccount`, and `readNode` in parallel).
     - `packages/api/src/server/ibkr-recovery.ts` (`ibkrRecovery.status`)
     - `packages/api/src/server/ibkr-monitor.ts` (`ibkrMonitor.snapshot`, `ibkrMonitor.roundHandles`, `ibkrMonitor.volatility`)
     - `packages/api/src/server/nautilus-arm.ts` (`nautilusArm.status`):
       - **Safety fix for internal callers:** In `packages/api/src/server/vertex-orders.ts` (`goLiveRefusals`, called by `previewCombo` and `submitCombo`), pass `{ ...context, releaseDatabaseScope: undefined }` when invoking `nautilusArmRouter.status` so an internal call never closes `submitCombo`'s DB connection before `orderIntents` / `audit_records` writes.
       - In `packages/api/src/server/golive-drafts.ts` (`readNode`): call a DB-free helper exported from `nautilus-arm.ts` (or check `context.agentApiKeyPresented === true` before calling `readNautilusArmStatus(context.nautilusArm ?? null)`) so `readNode` works after `releaseRequestDatabase(context)` without re-running `requireSession()` against a closed DB.
2. **Bounded read timeout + single-flight coalescing for `vertexOrders.status`:**
   - Add `BRIDGE_ACCOUNT_TIMEOUT_MS = 10_000` in `packages/api/src/server/vertex-orders-gateway.ts` and accept an optional `{ timeoutMs?: number }` parameter on `gateway.account(options?)` so ONLY `vertexOrders.status` uses `BRIDGE_ACCOUNT_TIMEOUT_MS = 10_000`, leaving `preview`/`submit`/`previewCombo`/`submitCombo`/`cancel` untouched at `BRIDGE_TIMEOUT_MS = 160_000`.
   - Coalesce concurrent in-flight `vertexOrders.status` `gateway.account({ timeoutMs: BRIDGE_ACCOUNT_TIMEOUT_MS })` calls in `packages/api/src/server/vertex-orders.ts` ONLY when `gateway.mode === "live"` (keyed by `config.bridgeUrl`), deleting the map entry in `.finally()`, and clearing the in-flight `Map` in `setVertexOrdersDependenciesForTesting`.
3. **Clear capacity error on Mission Control (`apps/web/src/components/route-error-state.tsx`):**
   - Add `"service-at-capacity"` cause in `routeErrorCause` with check order: `SESSION_PATTERN` → `CAPACITY_PATTERN` (`/at capacity|\b503\b|DATABASE_CAPACITY/i`) → `NETWORK_PATTERN` → `error?.digest`.
   - Exact `CAUSE_TEXT["service-at-capacity"]`: `"Cause: the server is temporarily at capacity (503). You are not signed out."`
   - Update `retry` to refresh server data (`router.refresh(); reset();`) for `cause === "server-error" || cause === "service-at-capacity"`.
4. **Always-reachable human-confirmed IBKR 2FA control:**
   - Extract `isIbkrRecoveryConfigured` to `apps/web/src/lib/ibkr-recovery-config.ts` and re-export it from `apps/web/src/app/(portal)/dashboard/page.tsx` so `PortfolioPage` never imports from another `page.tsx`.
   - In `apps/web/src/components/portal/ibkr-recovery-control.tsx`: add `retry: () => void` to `IbkrRecoveryModel` (increments `reloadKey` without clearing `failure`, preserving `sinceMs`). In `IbkrRecoveryButton`: keep returning `null` while `status === null && failure === null` (initial load); when `status === null && failure !== null` (and not hidden), render a warning `StatusBadge` (`IBKR 2FA status unavailable`) and a compact `Button` (`Retry IBKR 2FA check`) calling `model.retry()`.
   - Mount `useIbkrRecovery`, `IbkrRecoveryButton` (in `<header>` next to `AccountBadge`), and `IbkrRecoveryPanel` (directly below `<header>`) on `/portfolio` (`apps/web/src/app/(portal)/portfolio/page.tsx` → `PortfolioTabs` → `PortfolioMonitor`), accepting `recovery?: IbkrRecoveryProps` (default `undefined` / `configured: false` so non-operators and unconfigured environments never poll).

## 3. Acceptance & Verification

- Unit/contract/component regression tests for all 4 areas + independent fresh-context edge-case tests (`EdgeCaseTests: independent`).
- `bun run verify:prepush` passes locally (100% coverage maintained on every non-baseline file).
- Fresh-context code review at exact head SHA (`Agent review: <40-char SHA>`).
- `scripts/ci/merge-conditions.ts`: `nautilus-arm.ts` and `golive-drafts.ts` match `OWNER_DECISION_WORD`, and `vertex-orders.ts` is an order path. PR body includes `Owner decision: not needed (strictly availability, DB-slot release, read-only status timeout/coalescing, and UI resilience; no arming, sizing, order-gate, or risk-limit behavior changed)`.
