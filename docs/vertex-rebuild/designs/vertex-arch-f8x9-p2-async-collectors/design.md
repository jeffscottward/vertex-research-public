# Design: Background Collector Worker, Durable Postgres Job State, and Async UI Polling (Audit P2-2)

![Before and after: moving slow synchronous web collectors to a background worker with Postgres job state and async UI polling](./before-after.svg)

Card: `vertex-arch-f8x9-p2-async-collectors` (stack `vertex`, from `vertex-architect-audit-f8x9` P2-2).
Research only: no order path, no arming, no risk-gate mutation, no live trading unit changes.
EGM review record: [`goldfish_review_report.md`](./goldfish_review_report.md) (all 13 `PROPOSE FIX` items applied; 1 `CONTEST` documented).

## 1. Problem

Live evidence from `vertex-architect-audit-f8x9` (P2-2):

1. `sectorRotation/collect` (up to 299 s), `sectorBreadth/collect` (up to 240 s), and heavy `flow/collect` sweeps (up to 170 s, firing every 60 s) run synchronously inside `vertex-web` HTTP handlers.
2. Each synchronous collection holds one of `vertex-web`'s 8 database request slots (`packages/db/src/server/request-slots.ts`) for minutes and blocks `infra/quant-vps/web/restart-when-idle.sh` from reaching its 30 s quiet window.
3. Process-memory collector state (`collectingSince` and `lastPruneAt` in `packages/api/src/server/flow.ts`) resets on every `vertex-web` restart.
4. Operators cannot trigger or observe background collector refreshes on `/sector-rotation` or `/flow` without blocking web requests.

## 2. Architecture Overview

One persistent background worker daemon (`vertex-collector-worker.service`) executes all three research collectors (`sector_rotation`, `sector_breadth`, `flow`) directly against Postgres using a single durable `collector_jobs` queue table:

- **Single worker process** owns one persistent `QuantDataClient` (`maxRequestsPerMinute: 48`, `quotaReserve: 60`, preserving `/charts`'s 6+ req/min headroom and keeping `X-RateLimit-Remaining` baselines, 429 cooldowns, 300 s auth-failure cooldowns, and chain caches alive across 60 s ticks).
- **Thin scheduler timers** (`scripts/sector-rotation/tick.ts`, `scripts/flow/tick.ts`) enqueue jobs in milliseconds when `DATABASE_URL` or `--enqueue` is configured (falling back to legacy HTTP only when neither is set for zero-downtime rollout).
- **Fast async oRPC endpoints** (`collectorJobs.enqueue`, `collectorJobs.latest`) return in `<50 ms` and never execute multi-minute external fetches inside `vertex-web`.
- **Async UI polling** (`CollectorJobControl` on `/sector-rotation` and `/flow`) triggers `collectorJobs.enqueue`, polls `collectorJobs.latest` every 3 s **only** for operator-triggered active runs (paused when `document.hidden`, capped at 60 s queued offline detection, max 3 transient retries), and refreshes page data on completion.

### Non-Goals

- Do not alter `vertex-orders.ts`, `PLACEMENT_LEASE_MS` (350 s), execution engines, arming, or risk caps. `REQUEST_DATABASE_SLOT_MAX_AGE_MILLISECONDS` stays 420 s for order placement; its comment is updated to note that `sectorRotation/collect` moved to background workers.
- Do not edit `packages/db/src/server/repositories.ts` (claimed by sibling card `vertex-arch-f8x9-p1-adr017-db-splits`); wire `collectorJobs` on `ApiContext` / `ApiContextDependencies` in `context.ts` and `route.ts`.
- Do not remove legacy `sectorRotation.collect`, `sectorBreadth.collect`, or `flow.collect` endpoints during staged rollout.

## 3. Detailed Design

### 3.1 Single-Table Postgres Schema (`packages/db/src/schema/collector-jobs.ts`, Migration `0122_collector_jobs.sql`)

Single table `public.collector_jobs` (exported from `packages/db/src/schema/index.ts`; rollback `packages/db/rollback/0122_collector_jobs.down.sql`):

| Column | Type / Constraint | Purpose |
| --- | --- | --- |
| `id` | `text PRIMARY KEY` | UUID job identifier |
| `collector` | `text NOT NULL` CHECK `in ('sector_rotation','sector_breadth','flow')` | Collector kind |
| `status` | `text NOT NULL` CHECK `in ('queued','running','succeeded','failed')` | Job lifecycle state |
| `trigger` | `text NOT NULL` CHECK `in ('scheduled','operator','api')` | Origin of the job |
| `payload` | `jsonb NOT NULL DEFAULT '{}'::jsonb` CHECK `jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 4096` | Validated collector options |
| `result` | `jsonb` CHECK `result is null or (jsonb_typeof(result) = 'object' and octet_length(result::text) <= 16384)` | Compact summary counts/status |
| `error` | `text` CHECK `error is null or char_length(error) between 1 and 500` | Redacted failure reason |
| `lease_owner` | `text` CHECK `lease_owner is null or char_length(lease_owner) between 1 and 128` | Unique per-claim owner (`host:pid:uuid`) |
| `lease_expires_at` | `timestamptz` | Heartbeat lease expiry (`> started_at` when running) |
| `requested_by` | `text` CHECK `requested_by is null or char_length(requested_by) between 1 and 200` | Operator email or `"scheduler"` |
| `pruned_at` | `timestamptz` | Set when a `flow` run executed retention pruning (replaces volatile `lastPruneAt`) |
| `created_at`, `started_at`, `finished_at`, `updated_at` | `timestamptz` | Lifecycle timestamps (state-transition CHECK enforced) |

Indexes:

- `collector_jobs_one_running_idx`: `UNIQUE (collector) WHERE status = 'running'`
- `collector_jobs_queued_idx`: `(collector, created_at ASC) WHERE status = 'queued'`
- `collector_jobs_recent_idx`: `(collector, created_at DESC)`
- `collector_jobs_pruned_idx`: `(collector, pruned_at DESC) WHERE pruned_at IS NOT NULL`

App-role grants in `0122_collector_jobs.sql` use the guarded pattern from `0118`/`0119`:
`DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "collector_jobs" TO "vertex_research"; END IF; END $$;`

### 3.2 Repository (`packages/db/src/server/collector-jobs.ts`)

Exported from `packages/db/src/server/index.ts`. All timestamps within a statement derive from one clock (`now()`). All mutations validate `leaseTtlMs` (`>= 1000` ms, `<= 3_600_000` ms, throwing `InvalidRepositoryInputError`).

Shared per-collector advisory lock helper: `set local lock_timeout = '3000ms'` + `pg_advisory_xact_lock(hashtextextended('collector_jobs:' || collector, 0))` (or `pg_try_advisory_xact_lock` in `claimNext` over sorted collectors to avoid blocking/deadlocks and prevent `23505` races).

Methods on `CollectorJobsRepository`:

- `enqueue({ collector, trigger, payload?, requestedBy? })`: Under per-collector advisory lock, if an identical `queued` job already exists for `(collector, payload)` returns `{ job, deduplicated: true }`; else if an identical `running` job is currently active with an unexpired lease and `trigger === "operator"`, returns `{ job: runningJob, deduplicated: true }`; otherwise inserts `queued` (`deduplicated: false`).
- `claimNext({ collectors, leaseOwner, leaseTtlMs })`: Iterates sorted unique `collectors`. For each collector, acquires `pg_try_advisory_xact_lock`; skips if busy. Reaps any expired `running` row for that collector (`lease_expires_at <= now` → `status = 'failed'`, `error = 'Worker lease expired before completion'`, `finished_at = now`, `updated_at = now`, `lease_owner = null`, `lease_expires_at = null`). If no live `running` row exists, selects the oldest `queued` row (`FOR UPDATE SKIP LOCKED`), transitions to `running` with `lease_owner` and `lease_expires_at = now + leaseTtlMs`, and returns it.
- `acquireDirectLease({ collector, trigger, payload?, requestedBy?, leaseOwner, leaseTtlMs })`: Used only by legacy HTTP `flow.collect` / `sectorRotation.collect` / `sectorBreadth.collect` when `context.collectorJobs` is wired so legacy HTTP calls cannot overlap worker runs. Acquires per-collector advisory lock, reaps expired `running`, returns `{ acquired: false, activeJob }` if running, else inserts `running` and returns `{ acquired: true, job }`.
- `renewLease({ jobId, leaseOwner, leaseTtlMs })`: Updates `lease_expires_at` only where `id = jobId AND status = 'running' AND lease_owner = leaseOwner`; returns `boolean`.
- `complete({ jobId, leaseOwner, result, prunedAt? })`: Guarded `UPDATE ... WHERE id = jobId AND status = 'running' AND lease_owner = leaseOwner RETURNING *`. Returns `null` if the lease was lost (zombie cannot overwrite terminal state).
- `fail({ jobId, leaseOwner, error })`: Redacts URLs/tokens via `scrubDurableText`, trims, falls back to `"Collector job failed"` when empty, truncates to 500 chars; guarded update returning updated row or `null`.
- `latestByCollector(collectors)`: Returns `Record<CollectorKind, CollectorJobRecord | null>` (newest row per collector).
- `lastPruneAt(collector)`: Reads max `pruned_at` from `collector_jobs` for `collector` (indexed via `collector_jobs_pruned_idx`).
- `pruneTerminalJobs({ retentionDays? })`: Deletes `status IN ('succeeded','failed')` rows older than `retentionDays` (default 14 days, keeping the single newest row per collector and the newest `pruned_at` row per collector).

### 3.3 oRPC Contract & Auth Wiring (`packages/api`)

Contract: `packages/api/src/contracts/collector-jobs.ts`, registered as `appContract.collectorJobs` in `packages/api/src/contract.ts` and re-exported from `packages/api/src/index.ts`.

- `collectorJobs.enqueue` (`POST /collector-jobs/enqueue`):
  - Input: strict discriminated union by `collector`:
    - `{ collector: "sector_rotation" }`
    - `{ collector: "sector_breadth", budgetMs?: z.number().int().min(30_000).max(300_000) }`
    - `{ collector: "flow" }` (`seed` and `acceptMembershipChanges` are disallowed over web enqueue to prevent DoS/quota abuse).
  - Output: `{ job: CollectorJobSchema, deduplicated: z.boolean() }`.
  - Auth: operator session or operator **write** API key. Refused with `403 FORBIDDEN` for guests, read-only agent viewers, and read-only agent API keys.
- `collectorJobs.latest` (`GET /collector-jobs/latest`):
  - Input: `{ collectors?: z.array(CollectorKindSchema).min(1).max(3).optional() }` (omitted = all 3 collectors).
  - Output: `{ jobs: z.record(CollectorKindSchema, CollectorJobSchema.nullable()) }`.
  - Auth: operator session, read-only agent viewer (auto-allowed by `collectGetProcedures()` in `agent-viewer.ts` — no code change needed there), or agent read/write API key. Excluded from `GUEST_ALLOWED_PROCEDURES` in `guest-access.ts`.
- Errors: `BAD_REQUEST` (400), `UNAUTHORIZED` (401), `FORBIDDEN` (403), `STORAGE_ERROR` (503 when `context.collectorJobs` is unwired or DB fails).

Wiring list:

- `packages/api/src/server/context.ts`: add `collectorJobs?: CollectorJobsRepository` to both `ApiContext` and `ApiContextDependencies` and forward in `createApiContext()`.
- `packages/api/src/server/collector-jobs.ts` and `packages/api/src/server/router.ts`.
- `packages/api/src/server/handler.ts`: add `"collectorJobs.enqueue"` and `"collectorJobs.latest"` to `AGENT_API_KEY_PROCEDURE_PATHS`.
- `packages/api/src/server/operator-access.ts`: add `"collectorJobs.latest"` to `AGENT_API_KEY_READ_PROCEDURES`.
- `apps/web/src/app/api/orpc/[...rest]/route.ts`: pass `collectorJobs: createCollectorJobsRepository(scope.db)`.
- Regenerate `packages/api/openapi.json` (`bun run openapi:generate`).

### 3.4 Shared Collector Execution Services (`packages/api/src/server/`)

Exported from `packages/api/src/server/index.ts` (alongside `createQuantDataClient`):

- `executeSectorRotationCollect({ repository, marketHistory, priceAlertsNtfy, dryRun, fetch?, notify?, now? })` in `sector-rotation.ts` (`ApiContext`-free).
- `executeSectorBreadthCollect({ repository, budgetMs, acceptMembershipChanges?, fetch?, now? })` in `sector-breadth.ts` (`ApiContext`-free).
- `executeFlowCollect({ repository, collectorJobs?, marketHistory, quantData, dryRun, seed, leaseOwner?, now? })` in `flow.ts`:
  - Accepts `quantData: QuantDataClient | null` directly (never double-applies `withCallerReserve`).
  - The legacy HTTP handler passes `withCallerReserve(quantDataClientFor(config), FLOW_QUANTDATA_CALLER_RESERVE)` (6 free of 54 = 48).
  - The standalone worker creates ONE persistent `createQuantDataClient(config, { maxRequestsPerMinute: 48 })` (keepFree = 0) and passes it to `executeFlowCollect`.
  - When `collectorJobs` is supplied, reads `lastPruneAt` from Postgres (`collectorJobs.lastPruneAt("flow")`) instead of volatile module-level `lastPruneAt`, and records `prunedAt` on job completion.

### 3.5 Background Worker & Thin Enqueue Ticks (`scripts/`, `infra/`)

1. **`scripts/collector-worker/worker.ts` + `scripts/vertex-collector-worker.ts`** (`package.json` script `vertex:collector-worker`):
   - Creates `pg.Pool` via `createNodeDatabase` (`maxConnections: 6`, `query_timeout: 30_000`) with `pool.on("error", ...)` logging (never crashes on idle TCP reset).
   - Fails closed at startup if `DATABASE_URL` is missing, or if `flow` is enabled without `QUANTDATA_API_KEY` and `VERTEX_HISTORY_URL` (unless `--allow-unconfigured` in dev/test).
   - Runs up to 1 active job per collector in parallel (no head-of-line blocking of `flow` behind `sector_rotation`/`sector_breadth`).
   - Short heartbeat lease: `leaseTtlMs = 60_000`, renewed every `20_000 ms`, unique `leaseOwner = "${host}:${pid}:${randomUUID()}"` per claim.
   - Binds an `AbortController` per active job; if `renewLease` returns `false` or errors consecutively past safety margin, aborts immediately so zombie work stops.
   - On `SIGTERM`/`SIGINT`: stops claiming, aborts active jobs, marks them `failed` (`"Worker stopped before completion"`), closes DB pool, and exits cleanly within `TimeoutStopSec=30`.
   - Post-run hooks:
     - `sector_rotation`: forwards undelivered alerts to `VERTEX_ALERT_POST_URL`/`VERTEX_ALERT_CHANNEL` and calls `sectorRotationRepo.recordChatDelivery(...)` directly; if triggered by scheduler with `chainBreadth: true`, enqueues `sector_breadth` right after.
     - `flow`: on auth failures (`401`/`403`), logs to stderr and optionally calls `checkConnectivityAlertsNow` when `VERTEX_ORIGIN` + `VERTEX_AGENT_API_KEY` are configured; prunes terminal `collector_jobs` rows (`pruneTerminalJobs`) alongside hourly flow pruning.
   - CLI flags: `--once` (drain available jobs once and exit), `--enqueue <sector_rotation|sector_breadth|flow>` (enqueue one scheduled job directly into Postgres and exit 0 in `<50 ms`), `--collectors <csv>`, `--poll-ms <n>`.
2. **Environment Variables Table:**

| Variable | Required By | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | `vertex-collector-worker`, direct enqueue ticks | Postgres connection (`vertex_web` role on QuantVPS) |
| `VERTEX_HISTORY_URL`, `VERTEX_DEPLOY_STATUS_TOKEN` | `vertex-collector-worker` | IBKR `vertex-history` bars/ticks/depth/tape |
| `QUANTDATA_API_BASE_URL`, `QUANTDATA_API_KEY` | `vertex-collector-worker` (`flow`) | QuantData options flow, GEX, net drift, market premium |
| `VERTEX_PRICE_ALERTS_NTFY_ORIGIN`, `_TOPIC`, `_TOKEN` | `vertex-collector-worker` (`sector_rotation`) | ntfy quadrant-entry alert delivery |
| `VERTEX_ALERT_POST_URL`, `VERTEX_ALERT_CHANNEL` | `vertex-collector-worker` (`sector_rotation`, optional) | Loopback Discord chat fallback for undelivered alerts |
| `VERTEX_ORIGIN`, `VERTEX_AGENT_API_KEY` | Legacy HTTP ticks; optional connectivity alert hook | Legacy HTTP fallback & connectivity alert post |
| `VERTEX_COLLECTOR_POLL_MS` | `vertex-collector-worker` (optional, default `2000`) | Idle poll interval (bounded `500..30000`) |

1. **Thin Scheduler Ticks (`scripts/sector-rotation/tick.ts`, `scripts/flow/tick.ts`):**
   - Support `--enqueue` flag (or `VERTEX_COLLECTOR_ENQUEUE=1`): calls `collectorJobs.enqueue` (returns in `<50 ms`, zero 299 s / 240 s / 170 s HTTP wait on `vertex-web`), OR when `DATABASE_URL` is set directly enqueues into Postgres `collector_jobs` with zero HTTP traffic to `vertex-web`!
   - When neither is set, retains the existing HTTP path for zero-downtime rollout.
2. **QuantVPS Units (`infra/collector-worker/quant-vps/`):**
   - `vertex-collector-worker.service` (`Type=simple`, `Restart=on-failure`, `TimeoutStopSec=30`, hardened sandbox matching `vertex-web.service`), `install.sh` (bundles with `bun build --target=node --format=esm` and verifies `--check` + module load smoke test under Node), and `install.test.ts`.
   - Updated `infra/sector-rotation/quant-vps/` and `infra/flow/quant-vps/` with optional enqueue drop-in support and tests.

### 3.6 Async UI Polling (`apps/web`)

- Pure polling state helper `apps/web/src/features/collector-jobs/polling.ts` + reusable component `apps/web/src/components/portal/collector-job-control.tsx`.
- States:
  - `operator`: compact status badge + single `"Collect now"` button (`44×44 px` target, `lucide-react` `RefreshCw` outline icon, semantic shadcn tokens, zero layout shift).
  - `agentViewer`: read-only status badge only (no `"Collect now"` button — avoids guaranteed 403).
  - `guest` / `403 FORBIDDEN`: hidden silently (zero errors on `/sector-rotation` or `/flow` for guest users).
  - `loading`: stable-width skeleton/disabled button.
  - `offline`: if an operator-triggered job remains `queued` for `>60 s`, stops polling and shows `"Worker offline — job still queued"`.
  - `error`: retries up to 3 consecutive transient errors, then shows concise inline error and stops polling.
- Polling discipline:
  - Loads initial status once via `collectorJobs.latest`.
  - Starts 3 000 ms polling **only** when the user clicks `"Collect now"` (or an operator-triggered job is `queued`/`running`). Never polls at 3 s for routine 60 s scheduled `flow` ticks!
  - Pauses polling while `document.hidden === true`; resumes on `visibilitychange`.
  - Fires `onCompleted(collector)` when a tracked active job transitions to `succeeded`:
    - On `/sector-rotation`: reloads rotation map when `sector_rotation` completes (only when `universe.kind === "sectors"`), and increments `refreshKey` on `SectorBreadthCalendarCard` when `sector_breadth` completes.
    - On `/flow`: reloads flow data when `flow` completes.

## 4. Coverage and Quality Gates

- All new files and all unlisted modified files (`flow.ts`, `sector-rotation.ts`, `sector-breadth.ts`, `operator-access.ts`, workspaces, ticks) must meet **100%** lines/branches/functions/statements.
- Ratcheted baseline files (`context.ts`, `handler.ts`, `route.ts`) must not decrease on any metric in `scripts/ci/coverage-baseline.json`.

## 5. Verification Plan

1. **DB & Repository tests (`packages/db/src/server/collector-jobs.test.ts`):** enqueue dedupe (queued + running operator), `claimNext` advisory lock + expired-lease reaping + `SKIP LOCKED`, `acquireDirectLease` busy/acquired, `renewLease` hit/miss, `complete` zombie rejection + `prunedAt`, `fail` redaction + empty-string fallback, `latestByCollector`, `lastPruneAt`, `pruneTerminalJobs`, `leaseTtlMs` bounds.
2. **API Contract & Server tests:** `collector-jobs.contract.test.ts`, `collector-jobs-server.test.ts`, `agent-api-keys.test.ts`, `agent-viewer.test.ts`, `guest-access.test.ts`, plus durable-lease & `execute*Collect` tests in `flow.test.ts`, `sector-rotation-server.test.ts`, `sector-breadth-server.test.ts`.
3. **Worker, Tick & Infra tests:** `scripts/collector-worker/worker.test.ts` (parallel collectors, lease renewal, abort on lease loss, `SIGTERM` fail-and-exit, `--once`, `--enqueue`, missing env fail-closed, post-run chat/connectivity hooks), updated `scripts/sector-rotation/tick.test.ts` and `scripts/flow/tick.test.ts`, and `infra/collector-worker/quant-vps/install.test.ts` (including Node bundle smoke check).
4. **UI tests & Screenshots:** `apps/web/src/features/collector-jobs/polling.test.ts`, `apps/web/src/components/portal/collector-job-control.test.tsx`, updated `sector-rotation-workspace.test.tsx`, `sector-breadth-calendar.test.tsx`, and `flow-workspace.test.tsx`, plus dark-mode 1440 px & 375 px screenshots of `/sector-rotation` and `/flow`.
5. **Repo Gates:** `bun run db:check`, `bun run openapi:generate`, `bun run verify:prepush`, `bun run graph:update && bun run graph:check && bun run graph:verify`, fresh-context review on final head SHA, and PR `ci-gate`.

## 6. Post-Merge QuantVPS Rollout & Rollback (Outside US Market Hours)

### Rollout

1. Apply `0122_collector_jobs.sql` and `infra/quant-vps/web/web-db-role.sql` on QuantVPS `vertex-postgres`.
2. Deploy `vertex-web` via `stage-build.sh`, `stage-runtime.sh`, and `restart-when-idle.sh --deploy <sha>`.
3. Create root-only `0600` `/etc/vertex-collector-worker/worker.env` with `DATABASE_URL` (`vertex_web` login), `VERTEX_HISTORY_URL`, `VERTEX_DEPLOY_STATUS_TOKEN`, `QUANTDATA_API_BASE_URL`, `QUANTDATA_API_KEY`, `VERTEX_PRICE_ALERTS_NTFY_*`, and optional `VERTEX_ALERT_POST_URL`/`VERTEX_ALERT_CHANNEL`. Install via `infra/collector-worker/quant-vps/install.sh`.
4. Switch `vertex-sector-rotation` and `vertex-flow` units to enqueue mode via their `install.sh` drop-ins and verify zero multi-minute HTTP collector traffic on `vertex-web`.

### Rollback (Reverse Order)

1. Revert `vertex-sector-rotation` and `vertex-flow` drop-ins to legacy HTTP mode and `systemctl stop vertex-collector-worker.service`.
2. Roll back `vertex-web` via `restart-when-idle.sh --backup <TS>`.
3. Keep `collector_jobs` during emergency rollback; run `packages/db/rollback/0122_collector_jobs.down.sql` only after verifying zero running consumers.
