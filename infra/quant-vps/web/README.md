# QuantVPS web app (`vertex-web.service`)

This folder runs the production build of the Vertex Research web app on QuantVPS as a persistent Node.js HTTP server (`vinext/server/prod-server`) backed by a shared `pg.Pool` and atomic symlink releases (audit P0-1):

- `vertex-web.service`: systemd unit running `/opt/vertex-web/bin/node /opt/vertex-web/current/infra/quant-vps/web/run-server.mjs` as sandboxed user `vertex-web` on `127.0.0.1:3450`, with `WorkingDirectory=/opt/vertex-web/shared/private/basic-app-named` (only writable path; releases are 100% read-only; no root `ExecStartPre` helper; no `.dev.vars` copy on disk).
- `run-server.mjs`: validates owner-only `.prod.vars` (mode `0600`), installs global `stdout`/`stderr` secret scrubbing, clears untrusted host environment variables, waits up to 120 s for PostgreSQL and enforces the least-privilege `ROLE_QUERY` guard (`current_user = 'vertex_web'` AND `session_user = 'vertex_web'`, rejecting superuser, ownership, DDL, replication, bypassrls, or role membership), enables persistent `pg.Pool` (`VERTEX_WEB_DB_POOL=1`, default `max=12`, hard cap `16`), starts `vinext/server/prod-server` with strict `Host` allowlist and `/__debug` 404 block, logs scrubbed completion lines to journald, pins an `O_RDONLY` FD on `RELEASE_SHA`, and performs graceful `SIGTERM`/`SIGINT` shutdown (`closeIdleConnections`, `waitUntil` drain, `pg.Pool.end()`).
- `install-web-unit.sh`: checks host prerequisites (`vertex-web` system user, `/opt/vertex-web/shared`, `/opt/vertex-web/releases`, `/opt/vertex-web/current` symlink ownership and containment), backs up `/etc/systemd/system/vertex-web.service`, installs the committed unit, and runs `systemctl daemon-reload` (never restarts). `--check` is read-only; `--rollback <TS>` restores a saved unit.
- `web-db-role.sql`: grants `vertex_web` the exact data privileges of `vertex_research` in schema `public` and sets `statement_timeout = '15s'` and `idle_in_transaction_session_timeout = '15s'`.
- `Caddyfile`: `vertex-web-tailnet` proxy serving `https://<VERTEX_TAILNET_HOST>:3451` on the tailnet only.
- `recreate-tailnet-proxies.sh`: validates and installs `Caddyfile` (`--caddyfile-only` reloads without proxy downtime).
- `stage-release.sh`: stages a single immutable release `/opt/vertex-web/releases/<40-hex-sha>-<YYYYMMDDTHHMMSSZ>/` (~138 MB hardlinked: `apps/web/dist/`, `run-server.mjs`, minimal flat `node_modules/` with `vinext`, `pg` + 12 runtime deps, and `react`), runs a remote Node smoke check that loads `dist/server/index.js`, writes `RELEASE_SHA`, and updates `.staged-release`.
- `restart-when-idle.sh`: **the only restart and deploy route for `vertex-web`**. Never run `systemctl restart vertex-web` directly. Preserves bash 5.3+, NYSE market-hours, `flock`, Nautilus worker pause, version ancestry, migration (`scripts/db-migrations-check.ts`), journald + `ss -tni` idle, health, and protected Docker container start-time guards. Flips `/opt/vertex-web/current` atomically via `ln -sfn ... current.next && mv -Tf current.next current`, and atomically rolls back on failed health check (marking failed release `FAILED`).
- `prune-releases.sh`: two-phase pruner keeping the newest 5 healthy releases and newest 2 `FAILED` releases while protecting `current`, `.staged-release`, `*.staging`, and any release referenced via `/proc/<pid>/*`.
- `nyse-calendar.txt`: NYSE holiday and early-close schedule read by `restart-when-idle.sh`.
- `backfill-migrations-ledger.sh`: off-hours read/backfill tool for `drizzle.__drizzle_migrations` in `vertex-postgres`.

## Release layout on QuantVPS

```text
/opt/vertex-web/
├── bin/node                              # root:root 0755 (Node v24)
├── shared/                               # root:root 0755
│   └── private/                          # root:root 0711
│       └── basic-app-named/              # vertex-web:vertex-web 0700 (.prod.vars 0600, home, tmp, cache, config)
├── releases/                             # root:root 0755
│   └── <40-hex-sha>-<YYYYMMDDTHHMMSSZ>/  # root:root 0755 immutable release
│       ├── apps/web/dist/                # client/ + server/ + DEPLOYED_SHA (no .dev.vars)
│       ├── infra/quant-vps/web/run-server.mjs
│       ├── node_modules/                 # dereferenced flat runtime deps (vinext, pg + deps, react)
│       └── RELEASE_SHA                   # 40-char git SHA (written last)
├── current -> releases/<sha>-<TS>        # atomic symlink flipped via mv -Tf
├── .staged-release                       # release id staged by stage-release.sh
└── DEPLOYED_SHA                          # recorded after healthy restart
```

## Deploy a new web build

Run on the rig outside US market hours (`08:30–16:00 ET` regular NYSE days, `08:30–13:00 ET` early-close days):

1. Build the merged commit in a clean worktree:

   ```sh
   pnpm install --frozen-lockfile && bun run build
   git rev-parse HEAD > apps/web/dist/DEPLOYED_SHA
   ```

2. Take the deploy claim: `fm claim <card> deploy:quantvps:vertex-web`.

3. Stage the immutable release on QuantVPS:

   ```sh
   infra/quant-vps/web/stage-release.sh
   ```

4. Wait for idle, atomically flip `/opt/vertex-web/current`, restart only `vertex-web`, and verify health + unchanged trading containers:

   ```sh
   infra/quant-vps/web/restart-when-idle.sh --deploy "$(git rev-parse HEAD)"
   ```

5. Reload the Caddyfile if changed:

   ```sh
   infra/quant-vps/web/recreate-tailnet-proxies.sh --caddyfile-only
   ```

6. Verify live CSP header on `https://<VERTEX_TAILNET_HOST>:3451/` includes `script-src 'self' 'nonce-`.

7. Prune old releases outside US trading hours:

   ```sh
   infra/quant-vps/web/prune-releases.sh --apply
   ```

8. Release the deploy claim.

## Rollback

- **Automatic rollback (exit 5):** If health verification fails after `--deploy`, `restart-when-idle.sh` atomically flips `/opt/vertex-web/current` back to the previous release, marks the failed release `FAILED`, restarts `vertex-web`, and re-verifies health.
- **Manual rollback to a specific release:** Pass `--backup <release-id>` (and `--allow-older "<reason>"` when rolling back to an ancestor SHA).
- **Unit rollback:** `infra/quant-vps/web/install-web-unit.sh --rollback <TS>`.

## Safety invariants

- `restart-when-idle.sh` never starts, stops, or restarts `ib-gateway`, `nautilus-trader`, `vertex-order-bridge`, `vertex-ibkr-recovery`, or any Docker container; it compares every container's `StartedAt` before and after the restart (exit 7 on drift).
- `run-server.mjs` never runs as a privileged DB role; `ROLE_QUERY` enforces `vertex_web` least-privilege on every boot.
- `prune-releases.sh --apply` refuses deletion during US trading hours (`09:15–16:05` ET) and `02:15–03:30 UTC`, renames candidates to `.prune-<id>` under `flock`, then deletes with `nice` + `ionice -c3` outside the lock.
