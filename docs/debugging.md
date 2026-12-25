# Debugging

Start with `bun run doctor`, then find the symptom below. Paths are relative to the repo root; `#name` is the symbol to read first.

## Symptom → where to look

| Symptom | Where to look |
| --- | --- |
| Startup fails with `Invalid server environment` | `packages/config/src/server.ts#parseServerEnv`, `#EnvironmentValidationError` (lists each failing key) |
| Production or deploy check rejects the database URL | `packages/config/src/database.ts#validateRequestDatabaseEndpoint`, `scripts/deployment/database.ts#checkProductionWebDatabaseEndpoint` |
| `503` with `code: "DATABASE_CAPACITY"` and `retry-after` | `packages/db/src/server/request-scope.ts#requestDatabaseCapacityResponse`, `packages/db/src/server/client.ts#RequestDatabaseCapacityError`, `packages/db/src/server/request-slots.ts#REQUEST_DATABASE_POOL_MAX_CONNECTIONS` (a full pool queues a request FIFO for up to `#REQUEST_DATABASE_CAPACITY_WAIT_MILLISECONDS` (2 s) before this 503); `apps/web/src/server/request-scope.ts#withRequestScope`. A slot is held at most 7 min (`#REQUEST_DATABASE_SLOT_MAX_AGE_MILLISECONDS`), so a 503 burst that lasts longer than that means new requests keep filling the slots; check for `request-database.slot-reclaimed` events (next row). A request that waits for good on a promise another request started (a shared queue, session or in-flight read) holds its slot until that age: see the shared-promise rule in [ARCHITECTURE.md](../ARCHITECTURE.md). Find what holds the 8 scopes: each signed-in page or RSC request opens one scope for the theme (root layout) and one for the session (portal layout), and vinext keeps rendering a prefetch after the client cancels it. Keep `prefetch={false}` on portal links (`apps/web/src/portal-link-prefetch.test.ts`), and serve missing static files without a page render (`apps/web/src/app/academy-media/[...path]/route.ts`) |
| `request-database.client-close-failed` or other `request-database.*` events | `apps/web/src/lib/request-database-diagnostics.ts#createRequestDatabaseDiagnosticSink`. `request-database.slot-reclaimed` (attributes `reclaimedRoute`, `ageSeconds`): a request held its slot for 7 min (it ended its own client) or its request context was gone (another request took the slot back at 7 min 10 s). The route label names the request that held it (`apps/web/src/server/request-scope.ts#requestRouteLabel`, no query string or path token); look for what that route waits on. |
| `403` on a POST, PATCH or DELETE to `/api/orpc` | `apps/web/src/app/api/orpc/[...rest]/route.ts#unsafeRequestDenied` (`origin` must equal `APP_URL`'s origin; `sec-fetch-site`, if sent, must be `same-origin`) |
| `413` payload too large | `packages/api/src/server/bounded-request-body.ts#bufferBoundedRequest`; `apps/web/src/app/api/orpc/[...rest]/route.ts#ORPC_REQUEST_MAX_BYTES`; `packages/api/src/contracts/valuation-scan.ts#VALUATION_SCAN_REQUEST_MAX_BYTES` |
| Contact form returns `429` or `503` | `apps/web/src/app/api/orpc/[...rest]/contact-runtime.ts#createContactThrottleKey`, `packages/db/src/server/contact-throttle-repository.ts#createContactThrottleRepository`, `packages/api/src/server/contact-service.ts#ContactServiceError` |
| Local email never arrives | Expected: it is a file in `packages/email/previews/`. `packages/email/src/server/provider.ts#selectEmailPort`, `EMAIL_TRANSPORT` |
| Production email fails | The delivery result's `code` (`EMAIL_PROVIDER_*` or `CONTACT_PROVIDER_*`); `packages/email/src/server/provider.ts#createResendEmailPort`, `packages/email/src/server/contact.ts#createResendContactEmailPort` |
| `PASSWORD_RESET_DELIVERY_FAILED` or `auth.password-reset.delivery-failed` event | Check the structured `auth.password-reset.delivery-failed` evlog event (`errorCategory` and `attributes.code` / `attributes.errorName`, `attributes.stage`, `attributes.provider`): `packages/auth/src/server.ts#createAuth`, wired with the request sink in `apps/web/src/server/request-scope.ts#withRequestScope` |
| Auth cookie missing or sign-in loops | `BETTER_AUTH_URL` must equal `APP_URL` (`packages/config/src/server.ts#parseServerEnv`); open the app on its portless `https://` URL, not a raw port |
| `portal session check failed: reason=... durationMs=<n>` on server stderr (E2E: `[app]` lines) | The portal layout denied a request with a cookie because the internal session check failed. Reasons: `reason=timeout deadlineMs=<n>` (deadline), `reason=http status=<n> capacity=<true\|false>` (`capacity=true` is the `DATABASE_CAPACITY` `503` above; it is retried up to 3 times inside the deadline and then throws `PortalSessionUnavailableError` (error page), never a sign-in redirect), `reason=network error=<ErrorClass>` (transport or body read), `reason=setup error=<ErrorClass>` (request not built: `APP_URL` or cookie header), `reason=invalid-body` (empty, oversized or not JSON). `apps/web/src/lib/server-session.ts#getPortalSession` |
| Sign-out does not stick | `packages/auth/src/db.ts#createDatabaseConfirmedSignOutHandler` |
| Dashboard render aborts or times out | `apps/web/src/lib/server-internal-dispatch.ts#dispatchWithAbort`, `apps/web/src/lib/theme-api-timeout.ts#THEME_API_REQUEST_TIMEOUT_MS` |
| Migration fails | `packages/db/src/server/migration.ts#migrate`, `packages/db/migrations/meta/_journal.json` |
| `db:seed` or `db:reset` refuses to run | Pass `-- --confirm-environment=<development\|test>` matching `APP_ENV`; `scripts/database/index.ts`, then `packages/db/src/seeds/index.ts#seedDevelopment` |
| Manifest rejected | `packages/config/src/server/capabilities-loader.ts#CapabilityManifestValidationError` |
| Server module crashes in the browser bundle | You imported a `./server` export from client code; its `browser` condition resolves to `unsupported.ts` |
| Integration tests refuse `DATABASE_URL` | `packages/testkit/src/postgres.ts`: only local hosts and the test maintenance database are allowed ([testing.md](testing.md#integration-tests)) |
| E2E fails on TLS | `playwright.config.ts` SPKI pin and portless state directory; see [testing.md](testing.md#how-e2e-runs) |
| `docs:check` fails | Run `bun run docs:generate`; a missing `brick` or a brick-rule violation is reported by `scripts/docs/docs.ts#buildPackageGraph` |
| Operator worker fails with `OmpConfigurationError` | `packages/jobs/src/server/omp.ts#requireSandboxBackend`: "unsupported" means neither macOS nor Linux; "unavailable" means `sandbox-exec` or `bwrap` is missing or not root-owned; "cannot create namespaces or mounts" means user namespaces are blocked, for example by AppArmor, or the sandbox cannot mount its private `/proc`, for example under a systemd unit with `ProtectKernelTunables=yes`; "process filter is unsupported" means a CPU other than x86_64 or arm64; "process filter failed its probe" means the kernel refused bubblewrap's seccomp filter, or a test process could still start under it. See [operator.md](operator.md) |
| `pilot worker: <KEY> …` or `pilot worker failed to start (…)` | The first names the `.env` key to fix (`packages/jobs/src/server/pilot-worker.ts#parsePilotWorkerEnvironment`). The second is usually Postgres: check `DATABASE_URL` and that the database is running |
| `OMP implementation scope must exist on Linux` | `packages/jobs/src/server/omp.ts#ompSandboxCommand`: create the scope directory in the repository, then retry |
| `OMP model gateway is not configured`, `… token is unavailable`, `… is unavailable` or `… does not serve the configured model` | Linux runs need the model gateway (`packages/jobs/src/server/model-relay.ts#requireOmpModelGateway`): set `WORKFLOW_OMP_GATEWAY_URL`, `WORKFLOW_OMP_GATEWAY_TOKEN_FILE` (a 0600 file of the worker's user) and `WORKFLOW_OMP_MODEL` to a model your gateway serves, check `omp auth-gateway status`, and that the gateway's providers are signed in. See [operator.md](operator.md#models-and-credentials) |
| `OMP model relay is unavailable`, `… failed to start` or `OMP sandbox did not report its process` | `/usr/bin/nsenter` (util-linux) must be root-owned, and able to enter the sandbox's user namespace; `packages/jobs/src/server/model-relay.ts#openOmpModelRelay` |
| Verifier check fails with `EAGAIN` or `Resource temporarily unavailable` | The container's task limit, which counts threads (`packages/jobs/src/server/omp.ts#OMP_VERIFIER_PIDS`). Limit how many processes the failing test starts at once; see [operator.md](operator.md#how-the-verifier-runs) |
| Pages load slowly in `bun run dev` | Count the requests in the browser network tab. Hundreds of `node_modules` requests mean a barrel package (for example `lucide-react`) is not pre-bundled: add it to `CLIENT_OPTIMIZE_DEPS_INCLUDE` in `apps/web/vite.config.ts`, then restart with `--force`. See [Page-load performance](#page-load-performance) |
| Forecast scorecard prints `NOT_ENOUGH_DATA`, fewer scored windows than expected, or `self-check: FAILED` | `ledger.byStatus` in the output; `packages/api/src/forecast-scorecard.ts#classifyForecasts`; [`docs/specs/research/forecast-scorecard.md`](specs/research/forecast-scorecard.md) (status rule) |
| Tape speed panel on `/flow` shows "Per-second counts are not being stored", an error line, or warning shades where the order flow chart has bars | The checks of [flow-pipeline.md](vertex-rebuild/flow-pipeline.md#tape-speed-migration-0091): the journal of `vertex-flow.service` (the note names the error and its SQLSTATE code), the newest rows and the size of `flow_tape_seconds`, and the write probe for a missing grant |
| Hedging pressure panel empty or incomplete on `/flow` (SPY or ES) | The newest option print of the symbol (`SELECT max(traded_at) FROM flow_option_prints WHERE symbol = 'SPY'`; the panel shows the session of that print), the open gaps (`SELECT * FROM flow_option_gaps WHERE symbol = 'SPY'`; the header names the unread span until the collector fills it) and the options freshness in the header (`stale` or `never`: see the options rows of [flow-pipeline.md](vertex-rebuild/flow-pipeline.md#hedging-pressure-spy-es)). QQQ and NQ have no panel |
| Put/call ratio panel empty, missing a ratio, or incomplete on `/flow` (SPY or ES) | Same stored prints and open gaps as Hedging pressure (`flow_option_prints` 14-day retention and `flow_option_gaps`; see [flow-pipeline.md](vertex-rebuild/flow-pipeline.md#putcall-ratio-spy-es)). A ratio shows `no calls` when a session has put prints only; QQQ and NQ have no panel |
| Options flow heatmap empty, missing strikes, showing `$0` cells, or marked incomplete on `/flow` (SPY or ES) | Reads stored `flow_option_prints` (14-day retention, regular hours 09:30–16:15 ET) and `flow_option_gaps` (see [flow-pipeline.md](vertex-rebuild/flow-pipeline.md#options-flow-heatmap-spy-es)). Top 20 strikes by gross premium are displayed and omitted counts are shown below the matrix; `$0` dashed cells are unsigned mid/unknown or balanced prints; QQQ and NQ have no panel |
| Off-exchange print levels panel empty, showing no prints, or missing FINRA weekly context on `/flow` (SPY) | Reads stored SPY `flow_minutes`, `flow_events` (`kind = 'off_exchange_print'`, 14-day retention, prints ≥ 10,000 shares on sampled IBKR ticks), and `openbb_finra_otc_weekly` (see [flow-pipeline.md](vertex-rebuild/flow-pipeline.md#off-exchange-print-levels-spy)). ES, NQ, and QQQ have no panel |
| Option print bubbles empty, showing fewer bubbles, or marked incomplete on `/flow` (SPY or ES) | Reads stored `flow_option_prints` (14-day retention, regular hours 09:30–16:15 ET) and `flow_option_gaps` (see [flow-pipeline.md](vertex-rebuild/flow-pipeline.md#option-print-bubbles-spy-es)). Lower the minimum premium floor (`$100K`–`$1M`) or widen Right/Side filters; prints without a stored `underlying_price` are counted in the disclosure line and listed in the table below rather than plotted; QQQ and NQ have no panel |

## Tools

### Logs

- **Local:** `bun run dev` prints evlog events in the terminal. Each event has a `name` such as `contact.submitted` or `request-database.client-close-failed`, plus the request id in `correlation`. `orpc.request` is the OpenTelemetry span name for oRPC calls.
- **Production:** Workers Logs are enabled in `apps/web/wrangler.jsonc` (`observability.logs`). Tail live with `cd apps/web && pnpm exec wrangler tail`.
- Events are redacted before emission (`packages/observability/src/redaction.ts#redact`). If you need a value that is redacted, add a safe derived attribute instead of removing redaction.
- OpenTelemetry sampling and span limits come only from code (`packages/observability/src/server/otel.ts#initializeTelemetry`). The 3.x SDK `TracerProvider` does not read `OTEL_TRACES_SAMPLER` or the `OTEL_SPAN_*`/`OTEL_ATTRIBUTE_*` limit variables, so pass `sampler` or `spanLimits` there if they ever need tuning.

### Request ids

Every response from the request scope (the auth, strict sign-out and oRPC routes) carries `x-request-id`. It is the edge-set `cf-ray` id when present and well-formed, otherwise a fresh UUID (`packages/api/src/server/context.ts#resolveApiRequestId`). An incoming `x-request-id` header is ignored, so clients cannot choose their id. The same id is on the evlog events, the OpenTelemetry span and audit records. Server-rendered pages pass their id to in-process oRPC and auth calls, so one page view shares one id. Copy the header from the browser's network tab and search the logs for it.

### Source maps

Worker builds emit source maps, and `apps/web/wrangler.jsonc` sets `"upload_source_maps": true`, so production stack traces point at TypeScript lines. Client bundles do not publish source maps.

### VS Code launch configs

`.vscode/launch.json` ships these configurations:

| Configuration | What it does |
| --- | --- |
| Vitest: current file | Runs the open test file under the debugger |
| Vitest: current integration file (local test database) | The same with `APP_ENV=test` and the local test-maintenance `DATABASE_URL`, for integration tests |
| Attach: Worker (while bun run dev is running) | Attaches to the Worker inspector that `@cloudflare/vite-plugin` opens on port 9229. Without VS Code, open `/__debug` on the dev URL for Chrome DevTools. |

Set a breakpoint, open the test file and press F5. For Playwright, run `pnpm exec playwright test --debug path/to/spec.ts` or use `--ui` and its trace viewer.

### Doctor

`bun run doctor` checks the toolchain (Node, Bun, pnpm and their `mise.toml` pins, vinext, Wrangler, uv), required env keys, the Cloudflare config, and the probes the manifest implies (Docker and Postgres, portless, Graphify). Each check prints `pass`, `fail`, `optional` or `disabled`. The portless route and trust checks pass only while `bun run dev` is running. Run it first when a fresh clone or a teammate's machine misbehaves.

### Page-load performance

Measure the production build first. Dev mode serves each module as its own request, so it is always slower.

1. `bun run build`, then `cd apps/web && PORT=4317 bunx --no-install vite preview`.
2. In Chromium DevTools, use a cold load with the cache disabled. Check the request count, the transferred bytes, the HTML size and the first contentful paint.
3. Repeat on `bun run dev` to find dev-only causes.

Measured on 2026-10-04 (local machine, Chromium, median of cold loads):

| Build | Page | Requests | Ready (network idle) | First contentful paint |
| --- | --- | --- | --- | --- |
| Dev, before | `/` | 2,083 (12.6 MB of `lucide-react` icon modules) | 2.4 s warm, 5.5 s first load | 0.27 s |
| Dev, after | `/` | 216 | 0.5 s warm, 3.6 s first load | 0.26 s |
| Production | `/` | 31 | 0.16 s | 0.10 s |

The cause of the dev lag was `lucide-react` in the client `optimizeDeps.exclude` list. Its barrel export made the browser fetch every icon module. Production builds tree-shake icons, so production was not affected. Font files are never inlined as base64 (`keepFontFilesExternal` in `apps/web/vite.config.ts`), so no stylesheet carries font data for scripts that the page does not use.

### Code navigation

`bun run graph:build` builds an optional local Graphify graph for "who calls this" questions. It is not committed and nothing depends on it. For package-level structure, read [the generated package graph](generated/package-graph.md).
