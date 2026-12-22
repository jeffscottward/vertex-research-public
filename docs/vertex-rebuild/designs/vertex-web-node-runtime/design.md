# Vertex Web Runtime Migration (P0-1): Persistent Node HTTP Server + `pg.Pool` + Atomic Symlink Releases

![Before and after architecture](./before-after.svg)

- **Audit finding:** P0-1 (`vertex-architect-audit-f8x9`)
- **Card:** `vertex-arch-f8x9-p0-web-runtime`
- **Owner approval:** 2026-12-21, owner Discord message (private)
- **Status:** EGM-reviewed and resolved (ready for implementation)

## Problem

`vertex-web.service` runs on QuantVPS (`127.0.0.1:3450`, behind Tailnet Caddy `:3451`, 1 ms from local `vertex-postgres` on `127.0.0.1:5433`), yet still pays the full Cloudflare Workers runtime tax:

1. **Three-process chain (`run-preview.mjs` -> `vite preview` -> `workerd`):** Uses ~1.3 GB RAM, writes `.prod.vars` secrets to `apps/web/dist/server/.dev.vars` via root `ExecStartPre=+`, requires `.wrangler/deploy/config.json` and writable `.wrangler/state`, and inherits `workerd` cancelled-request timer drops.
2. **Per-request `pg.Client` with 8-slot lease queue:** Opens and closes a fresh Postgres TCP + auth connection on every request under an 8-connection isolate cap (`REQUEST_DATABASE_POOL_MAX_CONNECTIONS = 8`), creating `503 DATABASE_CAPACITY` contention and requiring 420 s / 1 s unadopted-lease reclamation.
3. **Non-atomic multi-step file swap:** Requires two separate staging runs (`stage-build.sh` 126 MB + `stage-runtime.sh` 88,555 files / 1.1 GB) and a ~45-unit `mv -T` swap loop with `PATHS`/`DONE`/`COMPLETE`/`UNDONE` crash-recovery playbooks.
4. **Manifest and documentation drift:** `capabilities.yaml` declares `runtime: cloudflare-workers` and `deployment.web.provider: cloudflare`, and `AGENTS.md` / `CLAUDE.md` still state Cloudflare owns web/control and PlanetScale stores control/research records.

## Non-Goals & Hard Invariants

- **Trading engines untouched:** Never modify, stop, start, or restart Nautilus (`nautilus-trader`), IB Gateway (`ib-gateway`), `vertex-order-bridge.service`, `vertex-ibkr-recovery.service`, or any Docker container.
- **Least-privilege DB guard preserved verbatim:** `ROLE_QUERY` must verify on startup that `current_user = $1` AND `session_user = $1` (`vertex_web`), and refuse superuser, `createrole`, `createdb`, `replication`, `bypassrls`, database/schema/relation/function ownership, or role membership.
- **No Cloudflare dev/test regressions:** Keep `apps/web/vite.config.ts`, `apps/web/wrangler.jsonc`, `vinext dev`, Playwright E2E, `tests/integration/web-worker-postgres.test.ts`, and upstream DarkFactory deployment checks working cleanly.
- **No secrets on disk in release dirs or in logs:** `.prod.vars` stays owner-only (`0600`) in `/opt/vertex-web/shared/private/basic-app-named/.prod.vars`, read into memory only. Zero `.dev.vars` copy written to disk; all `stdout` and `stderr` writes are globally scrubbed before reaching journald.

## Architecture Design

### 1. Persistent Node HTTP Server (`infra/quant-vps/web/run-server.mjs`)

Replaces the 3-process preview chain with a single Node.js v24 process (`/opt/vertex-web/bin/node`):

- **State & binding validation:**
  - `process.umask(0o077)`.
  - Reads runner-only inputs before sanitizing `process.env`: `VERTEX_WEB_STATE_DIR` (default `process.cwd()`), `VERTEX_WEB_PORT` (default `3450`, validated integer `0..65535` where `0` allows ephemeral test ports), `VERTEX_WEB_DATABASE_WAIT_MS` (default `120_000`, clamped `1_000..120_000`).
  - Reads `<stateDir>/.prod.vars` with `O_RDONLY | O_NOFOLLOW`, verifying regular file, `uid === getuid()`, `nlink === 1`, mode `0600`, size `<= 131_072` (128 KiB).
  - Enforces strict binding checks:
    - `APP_URL` matches `/^https:\/\/[a-z0-9.-]+:3451$/u`, `BETTER_AUTH_URL === origin`.
    - Required: `DATABASE_URL`, `BETTER_AUTH_SECRET`, `CONTACT_THROTTLE_SECRET`.
    - `APP_ENV` is `"development"` or `"production"`, `DATABASE_PROVIDER === "postgres"`.
    - Rejects runner-owned keys if present in `.prod.vars`: `VERTEX_SELF_HOSTED_ORIGIN`, `NODE_ENV`, `VERTEX_WEB_DB_POOL`, `VINEXT_TRUST_PROXY`, `VINEXT_TRUSTED_HOSTS`.
    - Under `APP_ENV === "production"`: `DATABASE_SELF_HOSTED_ENDPOINT === "127.0.0.1:5433"` and non-empty `DATABASE_PRIVILEGED_ROLES`.
    - Refuses `DEV_EMAIL_PREVIEW_ENDPOINT`, `DEV_EMAIL_PREVIEW_KEY`, `E2E_FIXTURES`, and `(VERTEX_UI_LAB ?? "off") !== "off"`.
    - Email must be `disabled` or valid `resend`.
    - `DATABASE_URL` must have protocol `postgres:` or `postgresql:`, host:port `127.0.0.1:5433`, pathname `/vertex_research_development`, username `vertex_web`, empty search params.
    - Optional `VERTEX_WEB_DB_POOL_MAX` in `.prod.vars` (default `"12"`): must match `/^[1-9]\d*$/u` and be `1..16`.
- **Global `stdout`/`stderr` secret scrubbing (installed BEFORE any DB check or dynamic import):**
  - Derives `secretValues` dynamically from every `.prod.vars` key matching `/(?:SECRET|TOKEN|KEY|PASSWORD|DATABASE_URL)/iu`, plus both raw and `decodeURIComponent` passwords from every `*_DATABASE_URL` (filtered `length >= 8`, sorted longest-first).
  - Wraps `process.stdout.write` and `process.stderr.write` with line buffering, ANSI stripping, secret replacement, credential-bearing URL redaction, `Authorization`/`Cookie`/`Set-Cookie` header redaction, `-----BEGIN`..`-----END` PEM block suppression, and 16 KiB / 32 KiB line caps (writing only via the captured original write functions).
  - Installs a `process.on("unhandledRejection", ...)` listener that logs scrubbed diagnostics without crashing the persistent server or dumping raw error objects.
- **Release file verification & `/proc` release pin:**
  - Verifies `<releaseRoot>/apps/web/dist/server/index.js` and `<releaseRoot>/apps/web/dist/client` exist (else emits `VERTEX_WEB_SERVER_BUILD_MISSING <path>` and throws).
  - If `<releaseRoot>/RELEASE_SHA` exists, opens it `O_RDONLY | O_NOFOLLOW` and keeps that single FD open until shutdown so `/proc/<pid>/fd/*` reliably resolves to the live release directory for `prune-releases.sh`.
- **Environment sanitization (BEFORE `checkDatabaseRole()`):**
  - Deletes every inherited key from `process.env` (including any host `PG*` vars) and populates ONLY:
    - Safe constructed baseline: `PATH="${dirname(process.execPath)}:/usr/bin:/bin"`, `LANG="C.UTF-8"`, `TZ="UTC"`, `NO_COLOR="1"`, `HOME=join(stateDir, "home")`, `TMPDIR=join(stateDir, "tmp")`, `XDG_CACHE_HOME=join(stateDir, "cache")`, `XDG_CONFIG_HOME=join(stateDir, "config")` (ensuring those subdirs exist under `stateDir` with `0700` when writable).
    - Validated `.prod.vars` bindings.
    - Runner-owned values (applied AFTER bindings): `NODE_ENV="production"`, `VERTEX_SELF_HOSTED_ORIGIN=origin`, `VERTEX_WEB_DB_POOL="1"`, `VERTEX_WEB_DB_POOL_MAX=String(poolMax)`, `VINEXT_TRUST_PROXY="1"`, `VINEXT_TRUSTED_HOSTS=originUrl.host`.
- **Startup DB readiness & `ROLE_QUERY` guard:**
  - Resolves `pg` via `createRequire` from `<releaseRoot>/node_modules/pg/package.json` (fallback `<releaseRoot>/packages/db/package.json` for repo-checkout tests).
  - Retries up to `waitMs` (`1_000..120_000`, default `120_000`) with 2 s delay.
  - Runs `ROLE_QUERY` checking `current_user = $1 as matches`, `session_user = $1 as session_matches`, `rolsuper`, `rolcreaterole`, `rolcreatedb`, `rolreplication`, `rolbypassrls`, `owns_database`, `owns_schema`, `owns_relation`, `owns_function`, `role_member`.
  - Refuses startup with `VERTEX_WEB_DATABASE_ROLE_REFUSED <reasons>` on any violation, or `VERTEX_WEB_DATABASE_UNAVAILABLE` after deadline. Emits `VERTEX_WEB_DATABASE_READY role=vertex_web attempts=<n>` on success.
- **Same-thread `cloudflare:workers` shim (`node:module` `registerHooks`):**
  - Uses Node 24's synchronous in-thread `registerHooks({ resolve, load })` to map `"cloudflare:workers"` to a synthetic module `node-shim:cloudflare-workers`.
  - Passes frozen `{ env, waitUntil, tracing: undefined }` via a private `Symbol` on `globalThis`, deleting the symbol immediately upon module evaluation so zero secrets ever appear in module URLs or source strings.
  - `waitUntil(promise)` wraps `Promise.resolve(promise).catch((err) => emit("VERTEX_WEB_WAIT_UNTIL_ERROR " + String(err?.message ?? err))).finally(() => pendingTasks.delete(tracked))` before adding to `pendingTasks`, preventing unhandled rejections from crashing Node 24.
- **Dynamic import & wrapped HTTP server (`vinext/server/prod-server`):**
  - Strictly AFTER `process.env` is populated and `registerHooks` is installed, dynamically imports `vinext/dist/server/prod-server.js` resolved from `<releaseRoot>/node_modules/vinext/dist/server/prod-server.js` (fallback `<releaseRoot>/apps/web/node_modules/vinext/dist/server/prod-server.js`).
  - Asserts `trustProxy === true` before accepting traffic (fail closed if `VINEXT_TRUST_PROXY` did not take effect).
  - Calls `const { server, port: actualPort } = await startProdServer({ host: "127.0.0.1", port: listenPort, outDir: join(releaseRoot, "apps/web/dist"), silent: true })`.
  - Atomically replaces `server`'s `request` listeners (`const inner = server.listeners("request"); server.removeAllListeners("request"); server.on("request", wrapper)`):
    1. **Strict `Host` allowlist:** Lowercase exact match against `originUrl.host` (with `:3451`, NOT bare hostname) or loopback health-check hosts `127.0.0.1:${actualPort}`, `localhost:${actualPort}`, `127.0.0.1`, `localhost`. Rejects missing, array, whitespace, or foreign `Host` with `403 Forbidden` (never invoking `inner`).
    2. **Normalized `/__debug` block:** Strips `?query`, replaces `\` with `/`, collapses repeated `/`, calls `decodeURIComponent` (returns `400 Bad Request` on malformed encoding), matches `/^\/__debug(?:\/|$)/iu` -> `404 Not Found` (never invoking `inner`).
    3. **Scrubbed request completion logging:** Logs `<METHOD> <safePathname> <statusCode> (<ms>ms)` on `res.on("finish")` and `<METHOD> <safePathname> ABORTED (<ms>ms)` on `res.on("close")` when `!res.writableFinished` (stripping query string and CR/LF). Preserves `restart-when-idle.sh`'s journald idle signal.
    4. Forwards allowed requests to `inner`.
  - Emits `VERTEX_WEB_SERVER_READY host=127.0.0.1 port=${actualPort} db_pool=pg.Pool pool_max=${poolMax}`.
- **Graceful shutdown (`SIGTERM` / `SIGINT`):**
  - Idempotent shutdown guard: calls `server.close()` + `server.closeIdleConnections()`, forces `server.closeAllConnections()` after 5 s cap (preventing 90 s hang on Caddy keep-alive sockets), drains `pendingTasks` (5 s cap), invokes `globalThis.__VERTEX_CLOSE_DB_POOLS__?.()` (5 s cap), closes the `RELEASE_SHA` FD, emits `VERTEX_WEB_SERVER_STOPPED`, and exits `0`.

### 2. Persistent `pg.Pool` for Web Requests (`packages/db/src/server/request-database-shared.ts`, `request-pool.ts`, `client.ts`)

- **Leaf module `packages/db/src/server/request-database-shared.ts`** (100% coverage; avoids Biome `suspicious/noImportCycles`):
  - Holds `isCloudflareRuntime`, `assertSupportedRuntimeNegotiation`, `assertSafeRequestConnectionString`, `emitRequestDatabaseDiagnostic`, `REQUEST_DATABASE_CLIENT_ERROR_DIAGNOSTIC`, `REQUEST_DATABASE_CLIENT_CLOSE_ERROR_DIAGNOSTIC`, `DEFAULT_REQUEST_CONNECTION_TIMEOUT_MILLISECONDS = 10_000`, `REQUEST_QUERY_TIMEOUT_MILLISECONDS = 10_000`, `RequestDatabaseDiagnostic`, `RequestDatabaseDiagnosticSink`, and `drizzleDatabase`.
- **Pool module `packages/db/src/server/request-pool.ts`** (100% coverage):
  - `DEFAULT_REQUEST_POOL_MAX_CONNECTIONS = 12`, `MAX_REQUEST_POOL_CONNECTIONS = 16` (budgeted against QuantVPS `vertex-postgres` `max_connections = 32` minus `superuser_reserved_connections = 3` = 29 non-superuser slots, leaving >= 13 slots for `vertex-collector-worker`, `SEMANTIC_DATABASE_URL`, `history`/`portfolio`, and `db-migrations-check.ts`).
  - `DEFAULT_REQUEST_POOL_IDLE_TIMEOUT_MILLISECONDS = 30_000`.
  - `DEFAULT_REQUEST_POOL_CONNECTION_TIMEOUT_MILLISECONDS = 2_000` (matches `REQUEST_DATABASE_CAPACITY_WAIT_MILLISECONDS`).
  - `MAX_CACHED_REQUEST_POOLS = 8`.
  - `parseRequestPoolMaxConnections(explicit, envValue)`: validates strict positive integer `/^[1-9]\d*$/u` in `1..16`; throws `TypeError` on invalid values.
  - `acquirePooledRequestDatabase(options)`:
    - Rejects with `TypeError` if `isCloudflareRuntime()` is true (fail closed).
    - If `options.signal?.aborted === true`, immediately throws `RequestDatabaseCapacityError`.
    - Validates `assertSafeRequestConnectionString(options.connectionString)` and normalizes PlanetScale system root.
    - Keys pool cache by `createHash("sha256").update(`${connectionString}\0${max}\0${connectionTimeoutMillis}`).digest("hex")` (never stores plaintext DB passwords in Map keys).
    - On cache miss when `pools.size >= MAX_CACHED_REQUEST_POOLS`, fails closed with `RangeError`.
    - Creates `new Pool({ connectionString, max, idleTimeoutMillis: 30_000, connectionTimeoutMillis, query_timeout: REQUEST_QUERY_TIMEOUT_MILLISECONDS })`.
    - Attaches ONE stateless process-level `pool.on("error", () => ...)` handler per pool (writes a redacted `VERTEX_DB_POOL_IDLE_ERROR` line to `process.stderr` without retaining any per-request `diagnosticSink` or `Request` object).
    - Registers `closeAllPooledRequestDatabases` on typed `globalThis.__VERTEX_CLOSE_DB_POOLS__` (`declare global`).
    - Returns `{ db: drizzleDatabase(pool), close: async () => undefined }`.
  - Note on `knip`: `closeAllPooledRequestDatabases` is called internally via `globalThis.__VERTEX_CLOSE_DB_POOLS__` and exported ONLY for tests/internal module use (not re-exported unused from `packages/db/src/server/index.ts`, avoiding `lint:knip` unused-export errors).
- **`packages/db/src/server/client.ts`**:
  - Adds optional `usePool?: boolean` and `maxConnections?: number` to `RequestDatabaseOptions`.
  - In `createRequestDatabase`: uses `acquirePooledRequestDatabase(options)` when `options.usePool === true || (options.usePool === undefined && process.env["VERTEX_WEB_DB_POOL"] === "1")`.
  - Preserves existing per-request `Client` + 8-slot `request-slots.ts` path for Cloudflare Workers and default `usePool: false` / unset env.
- **`infra/quant-vps/web/web-db-role.sql`**:
  - Adds `ALTER ROLE vertex_web SET statement_timeout = '15s';` and `ALTER ROLE vertex_web SET idle_in_transaction_session_timeout = '15s';` as defense-in-depth against stalled transactions holding pool clients.

### 3. Atomic Symlink Releases on QuantVPS (`infra/quant-vps/web/`)

Canonical root on QuantVPS: `VERTEX_WEB_ROOT="${VERTEX_WEB_ROOT:-/opt/vertex-web}"`.

```text
/opt/vertex-web/
├── bin/node                              # root:root 0755 (Node v24.21.0)
├── shared/                               # root:root 0755
│   └── private/                          # root:root 0711
│       └── basic-app-named/              # vertex-web:vertex-web 0700 (.prod.vars 0600, home, tmp, cache, config)
├── releases/                             # root:root 0755
│   └── <40-hex-sha>-<YYYYMMDDTHHMMSSZ>/  # root:root 0755 immutable release (~138 MB hardlinked)
│       ├── apps/web/dist/                # client/ + server/ + DEPLOYED_SHA (no .dev.vars)
│       ├── infra/quant-vps/web/run-server.mjs
│       ├── node_modules/                 # dereferenced flat runtime deps: vinext + pg + 12 pg sub-deps (+ react)
│       └── RELEASE_SHA                   # 40-char git SHA (written last as completeness marker)
├── current -> releases/<sha>-<TS>        # atomic symlink: ln -sfn "releases/$id" current.next && mv -Tf current.next current
├── .staged-release                       # release id of latest complete staged release
├── DEPLOYED_SHA                          # recorded after healthy restart
└── app/                                  # legacy pre-cutover checkout (untouched during cutover)
```

Scripts and contracts:

- **`stage-release.sh`** (replaces *stage-build.sh* + *stage-runtime.sh*):
  - Takes `vertex-web-restart.lock` (`flock -n`, exit 8 held, exit 11 error).
  - Validates clean git worktree, `node_modules/.modules.yaml`, `pnpm install --frozen-lockfile --offline`, `apps/web/dist/server/index.js`, `apps/web/dist/client/`, and `apps/web/dist/DEPLOYED_SHA === HEAD`.
  - Checks QuantVPS free space (`>= 2 GiB`, `VERTEX_RELEASE_MIN_FREE_KB=2097152`).
  - Resolves dereferenced flat `node_modules/`: `vinext` + recursive runtime `dependencies` of `pg` (13 packages total: `pg` + 12 sub-deps, excluding `pg-cloudflare`) + `react` (~10.5 MB total).
  - Rsyncs with `-rlpgoD --checksum --chmod=a+rX,go-w` (+ `--chown=0:0` on remote, `--link-dest="$CURRENT_REAL"` when `current` resolves to an existing dir) into `$ROOT/releases/$RELEASE_ID.staging` (excluding `server/.dev.vars`). Removes `.staging` on copy failure (exit 5).
  - Remote smoke test with `/opt/vertex-web/bin/node` (exit 4 on fail): `node --check run-server.mjs`, ESM import of `vinext/dist/server/prod-server.js`, CJS require of `pg`, AND loading `apps/web/dist/server/index.js` under a test `cloudflare:workers` shim (without binding a port or connecting to DB).
  - Writes `RELEASE_SHA`, renames `<id>.staging` -> `<id>`, writes `.staged-release` atomically.
  - Exit codes: `0, 2, 3, 4, 5, 8, 11`. Test hooks: `VERTEX_WEB_SSH`, `VERTEX_WEB_ROOT`, `VERTEX_RELEASE_RSYNC_TARGET`, `VERTEX_RELEASE_NODE`, `VERTEX_RELEASE_MIN_FREE_KB`, `VERTEX_RELEASE_PNPM`, `VERTEX_RESTART_LOCK`.
- **`restart-when-idle.sh`**:
  - Keeps bash 5.3+ guard, NYSE market hours guard (08:30–16:00 ET / early close 08:30–13:00 ET), `flock` lock, worker pause file, version ancestry guard, DB migration guard (`scripts/db-migrations-check.ts`), journald + `ss -tni` idle check, health check (`/` 200, `/dashboard` 307 -> `/sign-in`, `active=active`), protected container start-time verification, and `#omp-alerts` notices.
  - Retires `--allow-stale-runtime` and exit code `12` (build and runtime are now one atomic immutable release).
  - Uses `VERTEX_WEB_ROOT="${VERTEX_WEB_ROOT:-/opt/vertex-web}"`.
  - `--deploy <sha>` (7–40 hex prefix matching): reads `.staged-release`, validates release ID regex `^[0-9a-f]{40}-[0-9]{8}T[0-9]{6}Z$`, `RELEASE_SHA`, `apps/web/dist/server/index.js`, `apps/web/dist/client`, `infra/quant-vps/web/run-server.mjs`, and `[ ! -e "releases/$RELEASE_ID/FAILED" ]`.
  - `--backup <release-id>` validates `^[0-9a-f]{40}-[0-9]{8}T[0-9]{6}Z$` and non-`FAILED`.
  - Plain restart (no `--deploy`): validates `current`, selects newest non-`FAILED` release *other than* `current` as rollback candidate (if none exists and `--backup` not given, refuses with exit 3 unless `--allow-no-rollback` — wait: during initial cutover with only 1 release, `--deploy` handles initial cutover cleanly with self-rollback guard).
  - Swap + restart runs in ONE remote command writing output to `$ROOT/.restart.log` before printing (preventing SSH disconnect SIGPIPE between `mv -Tf` and `systemctl restart`):
    `ln -sfn "releases/$RELEASE_ID" current.next && mv -Tf current.next current && systemctl restart vertex-web`
  - Unchanged `ActiveEnterTimestamp` (`WEB_RESTARTED=no`): atomically flips `current` back to `PREV_TARGET` (when `PREV_TARGET` is distinct and valid) and exits 3.
  - Lost-connection confirmation: verifies `readlink current === "releases/$RELEASE_ID"` AND changed `ActiveEnterTimestamp`.
  - Unhealthy rollback (exit 5): refuses self-rollback (`PREV_TARGET === "releases/$RELEASE_ID"` -> exits 6 with manual legacy rollback instructions); otherwise atomically restores `PREV_TARGET` (or `--backup`), touches `releases/$RELEASE_ID/FAILED`, restarts `vertex-web`, re-verifies health, and updates `DEPLOYED_SHA`.
- **`prune-releases.sh`**:
  - Keeps newest 5 healthy releases and newest 2 `FAILED` releases under `$ROOT/releases/`.
  - Two-phase deletion matching `prune-runtime-backups.sh`: renames up to `LIMIT=3` candidates to `.prune-<id>` under `vertex-web-restart.lock`, releases lock, deletes with `nice` + `ionice -c3`.
  - Skips `*.staging`, `current` target, `.staged-release` target, non-matching names, and any release referenced by `/proc/<pid>/(cwd|exe|fd/*|maps|cmdline)` or systemd `ExecStart` (failing closed if `/proc` is unreadable).
  - Refuses deletion during US trading hours (`09:15–16:05` ET, exit 0) and `02:15–03:30 UTC` maintenance window. Exit codes: `0, 2, 3, 8, 11, 13`. Audit log: `${XDG_STATE_HOME:-$HOME/.local/state}/vertex-release-prune.log`.
- **`vertex-web.service` & `install-web-unit.sh`**:
  - `WorkingDirectory=/opt/vertex-web/shared/private/basic-app-named`
  - `ExecStart=/opt/vertex-web/bin/node /opt/vertex-web/current/infra/quant-vps/web/run-server.mjs`
  - Removes `ExecStartPre=+... .dev.vars`.
  - `TimeoutStartSec=150`, `TimeoutStopSec=20`.
  - `ReadWritePaths=/opt/vertex-web/shared/private/basic-app-named` ONLY.
  - Keeps all systemd hardening (`NoNewPrivileges=yes`, `ProtectSystem=strict`, `SystemCallFilter=@system-service pkey_alloc pkey_free pkey_mprotect` for Node 24 V8 on QuantVPS PKU CPU).
  - `install-web-unit.sh` checks non-symlink `owned` for `/opt/vertex-web`, `bin/node`, `shared` (`0755|0711`), `shared/private` (`0711|0755`), `releases` (`0755`), `shared/private/basic-app-named` (`0700` `vertex-web`), `.prod.vars` (`0600` `vertex-web`), AND verifies `/opt/vertex-web/current` is a root-owned symlink (`lstat`) whose `readlink -f` resolves strictly under `/opt/vertex-web/releases/` and holds root-owned `RELEASE_SHA`, `apps/web/dist/server/index.js`, `apps/web/dist/client`, `infra/quant-vps/web/run-server.mjs`, `node_modules/vinext`, `node_modules/pg`.

### 4. Truthful Manifest, Tooling & Documentation Updates

- `capabilities.yaml`: `project.runtime: node`, `deployment.web.provider: quantvps`, `deployment.web.deployer: quantvps-node`.
- `packages/config/src/capabilities.ts`: allow `"node"` alongside `"cloudflare-workers"`, `"quantvps"` alongside `"cloudflare"`, and `"quantvps-node"` alongside `"@vinext/cloudflare"`, with `.superRefine` enforcing valid pairing (`("cloudflare-workers", "cloudflare", "@vinext/cloudflare")` OR `("node", "quantvps", "quantvps-node")`) and 100% test coverage in `packages/config/src/capabilities.test.ts`.
- `scripts/doctor/doctor.ts` retains `wrangler` / `wrangler.jsonc` / `PINNED_TOOL_MANIFESTS` checks (still used by local `vinext dev` and `web-worker-postgres.test.ts`), while `report.capabilities.required` shifts `"cloudflare"` -> `"quantvps"` (update `scripts/doctor/doctor.test.ts`).
- `knip.jsonc`: update *infra/quant-vps/web/run-preview.mjs* -> `infra/quant-vps/web/run-server.mjs`.
- `scripts/ci/json-data-allowlist.ts`: shrink by removing `infra/quant-vps/web/restart-when-idle.sh` and *infra/quant-vps/web/run-preview.mjs* entries (Rule 13).
- Update live docs & comments (`AGENTS.md` / `CLAUDE.md`, `ARCHITECTURE.md`, `.env.example`, `infra/README.md`, `infra/quant-vps/web/README.md`, `infra/quant-vps/web/Caddyfile`, `infra/research-worker/README.md`, `packages/config/src/database.ts`, `packages/config/src/server.ts`, `scripts/deployment/database.ts`, `docs/vertex-rebuild/quantvps-status-endpoint.md`, `docs/vertex-rebuild/ui-lab.md`, `docs/vertex-rebuild/openbb-price-freshness.md`).
- Move superseded QuantVPS `vite preview` / `.build-next` / `.runtime-bak` design docs into the docs archive (or italicize retired script paths in historical design docs) so `bun run docs:check` passes with 0 broken paths.

## File Plan

| Action | Path | Purpose |
| --- | --- | --- |
| Create | `packages/db/src/server/request-database-shared.ts` | Leaf helpers/constants shared by `client.ts` and `request-pool.ts` (zero cycles; 100% covered by `client.test.ts` and `request-pool.test.ts`) |
| Create | `packages/db/src/server/request-pool.ts` | Persistent `pg.Pool` request-scope provider with SHA-256 keys, bounds, shutdown hook |
| Create | `packages/db/src/server/request-pool.test.ts` | 100% unit tests (including mutation-tested guards) |
| Modify | `packages/db/src/server/client.ts` | Delegate `createRequestDatabase` to `acquirePooledRequestDatabase` when pooled |
| Modify | `packages/db/src/server/client.test.ts` | Cover pooled delegation branch in `createRequestDatabase` |
| Create | `infra/quant-vps/web/run-server.mjs` | Persistent Node HTTP server via `vinext/server/prod-server`, `ROLE_QUERY`, scrubber, Host allowlist, graceful shutdown |
| Create | `infra/quant-vps/web/run-server.test.ts` | Comprehensive unit + integration tests (including mutation-tested `ROLE_QUERY` & `Host` checks) |
| Create | `infra/quant-vps/web/stage-release.sh` & `stage-release.test.ts` | Single atomic immutable release stager + tests |
| Create | `infra/quant-vps/web/prune-releases.sh` & `prune-releases.test.ts` | Two-phase lockless release pruner with `/proc` + `current` guard + tests |
| Modify | `infra/quant-vps/web/restart-when-idle.sh` & `restart-when-idle.test.ts` | Atomic symlink swap/rollback preserving all safety guards |
| Modify | `infra/quant-vps/web/vertex-web.service` & `vertex-web-unit.test.ts` | Point to `/opt/vertex-web/current/.../run-server.mjs`, drop `ExecStartPre=+`, 1 `ReadWritePath`, `TimeoutStopSec=20` |
| Modify | `infra/quant-vps/web/install-web-unit.sh` & `install-web-unit.test.ts` | Verify `/opt/vertex-web/shared`, `releases`, and `current` symlink target containment |
| Modify | `infra/quant-vps/web/web-db-role.sql` | Add `statement_timeout = '15s'` and `idle_in_transaction_session_timeout = '15s'` on `vertex_web` |
| Modify | `infra/quant-vps/web/Caddyfile`, `README.md`, `infra/README.md`, `infra/research-worker/README.md` | Truthful Node server + atomic release docs |
| Delete | *infra/quant-vps/web/run-preview.mjs*, *run-preview.test.ts*, *stage-build.sh*, *stage-build.test.ts*, *stage-runtime.sh*, *stage-runtime.test.ts*, *prune-web-backups.sh*, *prune-web-backups.test.ts*, *prune-runtime-backups.sh*, *prune-runtime-backups.test.ts* | Retire legacy `vite preview` + 45-unit `mv -T` swap scripts |
| Modify | `capabilities.yaml`, `packages/config/src/capabilities.ts`, `packages/config/src/capabilities.test.ts`, `scripts/doctor/doctor.test.ts` | Truthful `runtime: node` / `provider: quantvps` / `deployer: quantvps-node` manifest with paired `.superRefine` |
| Modify | `knip.jsonc`, `scripts/ci/json-data-allowlist.ts` | Update `run-server.mjs` entry; shrink Rule 13 allowlist |
| Modify | `AGENTS.md`, `ARCHITECTURE.md`, `.env.example`, `packages/config/src/database.ts`, `packages/config/src/server.ts`, `scripts/deployment/database.ts`, `docs/vertex-rebuild/*.md` | Truthful runtime architecture + keep `bun run docs:check` at 0 broken paths |

### 5. One-Time QuantVPS Cutover Plan (Off-Hours Only: Outside 08:30–16:00 ET on NYSE Trading Days)

1. Verify current time is outside `08:30–16:00 ET` (early close `08:30–13:00 ET`) on NYSE trading days.
2. Prepare `/opt/vertex-web` shared state on QuantVPS (root, zero trading containers touched):

   ```sh
   install -d -o root -g root -m 0755 /opt/vertex-web/shared /opt/vertex-web/releases
   install -d -o root -g root -m 0711 /opt/vertex-web/shared/private
   cp -a /opt/vertex-web/app/private/basic-app-named /opt/vertex-web/shared/private/basic-app-named
   install -o root -g root -m 0644 /opt/vertex-web/app/apps/web/DEPLOYED_SHA /opt/vertex-web/DEPLOYED_SHA
   ```

   Verify ownership/modes with `stat` (`basic-app-named` `0700 vertex-web`, `.prod.vars` `0600 vertex-web`, subdirs `home/tmp/cache/config` owned by `vertex-web`). Also apply the `ALTER ROLE vertex_web` statement/idle-in-tx timeout lines from `web-db-role.sql` on `vertex-postgres`.
3. From the merged post-CI worktree on the rig:
   - Run `bun run build && git rev-parse HEAD > apps/web/dist/DEPLOYED_SHA`.
   - Run `infra/quant-vps/web/stage-release.sh` (stages immutable `/opt/vertex-web/releases/<sha>-<TS>` and runs Node smoke test including `dist/server/index.js`).
   - Confirm `vertex-web` is idle (`infra/quant-vps/web/restart-when-idle.sh --dry-run` or pre-cutover idle check) before swapping the systemd unit so there is no crash-switch window.
   - Point initial `/opt/vertex-web/current` -> `releases/<sha>-<TS>`, run `infra/quant-vps/web/install-web-unit.sh --check` then `infra/quant-vps/web/install-web-unit.sh` (backs up legacy unit to `/var/lib/vertex-web/unit-backup-<TS>/`).
   - Run `infra/quant-vps/web/restart-when-idle.sh --deploy <sha>` (waits for idle, flips symlink, restarts ONLY `vertex-web`, verifies `/` 200 and `/dashboard` 307 -> `/sign-in`, verifies all Docker container start times unchanged).
   - Emergency rollback if initial cutover fails (exit 6): run `infra/quant-vps/web/install-web-unit.sh --rollback <TS>` and restart the untouched legacy `/opt/vertex-web/app` unit using the pre-cutover commit's `restart-when-idle.sh`.
4. Live verification:
   - Confirm `systemctl status vertex-web.service` shows 1 single Node process (`run-server.mjs`), no `vite preview`, no `workerd`.
   - Confirm journald shows `VERTEX_WEB_DATABASE_READY role=vertex_web`, `VERTEX_WEB_SERVER_READY host=127.0.0.1 port=3450 db_pool=pg.Pool pool_max=12`, and scrubbed request logs.
   - Confirm `pg_stat_activity` shows persistent `vertex_web` pooled connection(s).
   - Verify live Tailnet HTTPS `:3451` CSP header contains `script-src 'self' 'nonce-` and capture headless Chrome dark-mode screenshots (desktop 1440 px + phone 375 px, scrolled to top).
   - Verify all trading containers (`ib-gateway`, `nautilus-trader`, `vertex-order-bridge`) remained untouched.
