# QuantVPS web app (`vertex-web.service`)

This folder runs the production build of the Vertex Research web app on QuantVPS as a persistent Node.js HTTP server (`vinext/server/prod-server`) backed by a shared `pg.Pool` and atomic symlink releases (audit P0-1):

- `vertex-web.service`: systemd unit running `/opt/vertex-web/bin/node /opt/vertex-web/current/infra/quant-vps/web/run-server.mjs` as sandboxed user `vertex-web` on `127.0.0.1:3450`, with `WorkingDirectory=/opt/vertex-web/shared/private/basic-app-named` (only writable path; releases are 100% read-only; no root `ExecStartPre` helper; no `.dev.vars` copy on disk).
- `run-server.mjs`: validates owner-only `.prod.vars` (mode `0600`), installs global `stdout`/`stderr` secret scrubbing, clears untrusted host environment variables, waits up to 120 s for PostgreSQL and enforces the least-privilege `ROLE_QUERY` guard (`current_user = 'vertex_web'` AND `session_user = 'vertex_web'`, rejecting superuser, ownership, DDL, replication, bypassrls, or role membership), enables persistent `pg.Pool` (`VERTEX_WEB_DB_POOL=1`, default `max=12`, hard cap `16`), starts `vinext/server/prod-server` with strict `Host` allowlist and `/__debug` 404 block, logs scrubbed completion lines to journald, pins an `O_RDONLY` FD on `RELEASE_SHA`, and performs graceful `SIGTERM`/`SIGINT` shutdown (`closeIdleConnections`, `waitUntil` drain, `pg.Pool.end()`).
- `install-web-unit.sh`: checks host prerequisites (`vertex-web` system user, `/opt/vertex-web/shared`, `/opt/vertex-web/releases`, `/opt/vertex-web/current` symlink ownership and containment), backs up `/etc/systemd/system/vertex-web.service`, installs the committed unit, and runs `systemctl daemon-reload` (never restarts). `--check` is read-only; `--rollback <TS>` restores a saved unit.
- `web-db-role.sql`: grants `vertex_web` the exact data privileges of `vertex_research` in schema `public` and sets `statement_timeout = '15s'` and `idle_in_transaction_session_timeout = '15s'`.
- `Caddyfile`: `vertex-web-tailnet` proxy serving `https://<VERTEX_TAILNET_HOST>:3451` on the tailnet only.
- `recreate-tailnet-proxies.sh`: validates and installs `Caddyfile` (`--caddyfile-only` reloads without proxy downtime).
- `stage-release.sh`: stages a single immutable release `/opt/vertex-web/releases/<40-hex-sha>-<YYYYMMDDTHHMMSSZ>/` (~138 MB hardlinked: `apps/web/dist/`, `run-server.mjs`, minimal flat `node_modules/` with `vinext`, `pg` + 12 runtime deps, and `react`), runs a remote Node smoke check that loads `dist/server/index.js`, writes `RELEASE_SHA`, and updates `.staged-release`.
- `restart-when-idle.sh`: **the only restart and deploy route for `vertex-web`**. Never run `systemctl restart vertex-web` directly. Preserves bash 5.3+, [deploy blackout](#deploy-blackout), `flock`, Nautilus worker pause, version ancestry, migration (`scripts/db-migrations-check.ts`), journald + `ss -tni` idle, health, and protected Docker container start-time guards. Flips `/opt/vertex-web/current` atomically via `ln -sfn ... current.next && mv -Tf current.next current`, and atomically rolls back on failed health check (marking failed release `FAILED`).
- `prune-releases.sh`: two-phase pruner keeping the newest 5 healthy releases and newest 2 `FAILED` releases while protecting `current`, `.staged-release`, `*.staging`, and any release referenced via `/proc/<pid>/*`.
- `nyse-calendar.txt`: NYSE holiday and early-close schedule read by `restart-when-idle.sh`.
- `backfill-migrations-ledger.sh`: read/backfill (writes only outside the [deploy blackout](#deploy-blackout)) tool for `drizzle.__drizzle_migrations` in `vertex-postgres`.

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

## Deploy blackout

Owner decision 2026-12-24 (owner Discord message (private)). All times are New York time.

|Window|Days|Reason|Blocks|
|---|---|---|---|
|07:00-10:00|NYSE trading days|08:30 data releases|Installs, upgrades, deploys, web restarts, release pruning|
|13:00-16:00|Fed decision days|Statement and press conference|The same|
|16:00-19:00|NYSE trading days, early-close days included|Earnings reports|The same|
|07:00-19:00|NYSE trading days|All of the above|Exec-engine restarts ([docs/exec-safe-restart.md](../../../docs/exec-safe-restart.md))|

The start minute is blocked and the end minute is allowed. Weekends are open.

- **One definition.** `../lib/deploy-blackout.sh` holds the windows and the Fed decision days. The web
  scripts source it. Each installer that runs alone on QuantVPS carries the same bytes in its
  `market-hours-guard` block; `../market-hours-guard.test.ts` fails when a copy differs. To change it,
  edit the file and replace every block.
- **Fail closed.** An unknown time is blocked. In a year without Fed dates, 13:00-16:00 is blocked on
  every weekday. The Fed dates cover 2026 and 2027. Add 2028 from the
  [Federal Reserve calendar](https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm) before
  2028 starts. The Fed can move a meeting, so compare the dates when you do this.
- **Holidays.** `restart-when-idle.sh` and the engine restart read `nyse-calendar.txt` and are open on
  full-day NYSE closures. The installers and
  `prune-releases.sh` have no holiday list and count a holiday as a trading day.
- **Start time.** The web restart checks again before it restarts, and the rig-side collector installers
  check again after their build. The other installers check once, at the start: do not start one in the
  last minutes before a window.
- **Exceptions.** Rollbacks always run. `restart-when-idle.sh --allow-market-hours <reason>` needs an owner
  decision. `recreate-tailnet-proxies.sh --repair` is only for a proxy that is down. `stage-release.sh`
  has no guard because it copies files and restarts nothing.
- **Pruning.** `prune-releases.sh` also keeps its own 09:15-16:05 block, so it runs on weekdays only from
  19:00 to 07:00.

## Deploy a new web build

Run on the rig outside the [deploy blackout](#deploy-blackout):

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

4. Only when the build has a migration that QuantVPS does not have yet: back up `vertex-postgres`, apply
   the migration by hand as its runbook says (never `db:migrate`), then give `vertex_web` the same
   privileges on the new tables and record the migration in the ledger. Without the privileges step the
   next step refuses the build (`vertex_web` differs from `vertex_research`).

   ```sh
   ssh quantvps 'docker exec -i vertex-postgres psql -U postgres -d vertex_research_development \
     -v ON_ERROR_STOP=1 --single-transaction' < infra/quant-vps/web/web-db-role.sql
   infra/quant-vps/web/backfill-migrations-ledger.sh --dry-run
   infra/quant-vps/web/backfill-migrations-ledger.sh
   ```

5. Wait for idle, atomically flip `/opt/vertex-web/current`, restart only `vertex-web`, and verify health + unchanged trading containers:

   ```sh
   infra/quant-vps/web/restart-when-idle.sh --deploy "$(git rev-parse HEAD)"
   ```

6. Reload the Caddyfile if changed:

   ```sh
   infra/quant-vps/web/recreate-tailnet-proxies.sh --caddyfile-only
   ```

7. Verify live CSP header on `https://<VERTEX_TAILNET_HOST>:3451/` includes `script-src 'self' 'nonce-`.

8. Prune old releases outside US trading hours and the [deploy blackout](#deploy-blackout):

   ```sh
   infra/quant-vps/web/prune-releases.sh --apply
   ```

9. Release the deploy claim.

No step is needed for the rig backtest worker: a timer on the rig checks every 10 minutes and brings it to the live commit when shared code changed ([Follow the live web app](../../research-worker/README.md#follow-the-live-web-app)).

## Rollback

- **Automatic rollback (exit 5):** If health verification fails after `--deploy`, `restart-when-idle.sh` atomically flips `/opt/vertex-web/current` back to the previous release, marks the failed release `FAILED`, restarts `vertex-web`, and re-verifies health.
- **Manual rollback to a specific release:** Pass `--backup <release-id>` (and `--allow-older "<reason>"` when rolling back to an ancestor SHA).
- **Unit rollback:** `infra/quant-vps/web/install-web-unit.sh --rollback <TS>`.

## Safety invariants

- `restart-when-idle.sh` never starts, stops, or restarts `ib-gateway`, `nautilus-trader`, `vertex-order-bridge`, `vertex-ibkr-recovery`, or any Docker container; it compares every container's `StartedAt` before and after the restart (exit 7 on drift).
- `run-server.mjs` never runs as a privileged DB role; `ROLE_QUERY` enforces `vertex_web` least-privilege on every boot.
- `prune-releases.sh --apply` refuses deletion during the [deploy blackout](#deploy-blackout), US trading hours (`09:15–16:05` ET) and `02:15–03:30 UTC`, renames candidates to `.prune-<id>` under `flock`, then deletes with `nice` + `ionice -c3` outside the lock.
