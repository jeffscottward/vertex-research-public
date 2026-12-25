# Plan: QuantVPS Migration Ledger Backfill, Recovery Market-Hours Guard, and Unified Collector Installers (P1-2b)

- Card: `vertex-arch-f8x9-p1-quantvps-migrations-installers`
- Source: Architecture Audit (`vertex-architect-audit-f8x9`, finding P1-2). `portfolio` and `odte-quotes` market-hours guards are covered in PR #667.
- Requirement classification: **Convention / Implementation** (hardening QuantVPS operational scripts and database migration ledger hygiene; zero changes to trading orders, arming, risk gates, or live containers).
- EGM Review Status: Auto-accepted findings from `EgmReadinessP12b`, `EgmCodebaseP12b`, and `EgmZoomOutP12b` (dropped speculative `--apply-sql`/`--apply` runner and a separate backfill CLI; reused `scripts/migrations/check-applied.ts` + `scripts/db-migrations-check.ts`; extracted shared `infra/quant-vps/lib/market-hours-guard.sh`; pinned exact collector wrapper contract and `dropins` enum; aligned SQL transaction handling with `psql --single-transaction` and read-only `--dry-run`).

## 1. Root Problems (P1-2b) & Scope

1. `infra/quant-vps/recovery/install-recovery.sh` has no market-hours guard (unlike `install-history.sh`, `install-portfolio.sh`, and `odte-quotes/install.sh`).
2. Five Node-bundled QuantVPS collector installers (`flow`, `research-screen`, `sector-rotation`, `openbb/freshness`, `openbb/overdue`) duplicate 108–140 lines of staging, bundling, `*.prev` rollback, and systemd unit installation with no market-hours guard on live deploys.
3. QuantVPS Postgres (`vertex-postgres`, database `vertex_research_development`) has an incomplete `drizzle.__drizzle_migrations` ledger because past migrations ran manually with `psql`, and there is no validated, idempotent backfill tool.

### In scope (repository PR)

1. **Shared market-hours guard & recovery installer guard**
   - Create `infra/quant-vps/lib/market-hours-guard.sh` carrying the byte-identical `# market-hours-guard:start` ... `# market-hours-guard:end` block from `infra/quant-vps/history/install-history.sh` (weekday `08:30–16:00` ET or unknown time -> exit `3`, no override, `VERTEX_DEPLOY_NY_TIME` test hook).
   - Inline the exact byte-identical block into standalone `infra/quant-vps/recovery/install-recovery.sh` immediately after the `VERTEX_RIG_IPS` check and before `H=/opt/vertex-ibkr-recovery` (preserving `infra/quant-vps/host-config.test.ts` which slices the 2 lines starting at `RIG_IPS=$(`).
   - Add one parameterized parity test `infra/quant-vps/market-hours-guard.test.ts` verifying byte-identical parity across `install-history.sh`, `install-recovery.sh`, and `lib/market-hours-guard.sh`, anchor ordering in `install-recovery.sh`, weekday refusal (exit `3`), off-hours/weekend pass (exit `0`), UTC/malformed fail-closed (exit `3`), and absence of any `ALLOW` override.
   - Update `infra/quant-vps/recovery/README.md` and `infra/quant-vps/web/README.md`.

2. **Unify the 5 Node-bundled QuantVPS collector installers**
   - Create `infra/quant-vps/lib/install-node-collector.sh` (sourced by thin wrappers) implementing:
     - Required wrapper contract (validated fail-closed): `here`, `unit`, `entry`, `bundle` (literal `bundle=<name>.mjs` preserved in each wrapper for existing test assertions), `env_prefix` (for `<PREFIX>_SSH` and `<PREFIX>_ALLOW_DIRTY`), and `dropins` (`none` | `strict` | `sector-rotation-legacy`).
     - Static `usage()` output containing `--build-only DIR` (exit `2`), eliminating brittle `sed -n` header slicing.
     - Safe `remote-install.sh` generation: `printf '%s=%q\n'` config preamble followed by a single-quoted `cat <<'REMOTE'` body so no remote variables expand on the rig.
     - Drop-in behavior keyed by `dropins`:
       - `none`: `flow`, `research-screen`.
       - `strict`: `openbb/freshness`, `openbb/overdue` (validates `agent-key.env` and `alert.env` as regular non-symlink `0600` files with non-whitespace keys, installs `agent-key.conf` and `alert-route.conf` mode `0644`, removes symmetrically on absence, prints `chat fallback route not installed`).
       - `sector-rotation-legacy`: `sector-rotation` (validates `agent-key.env` with `^VERTEX_AGENT_API_KEY=.`, installs `agent-key.conf` `0644` and removes on absence, installs `alert-route.conf` `0600` when `alert.env` exists and prints `chat alert route not installed` when absent).
     - Sources `infra/quant-vps/lib/market-hours-guard.sh` on live SSH deploy (`""`), skipped on `--build-only DIR`.
   - Refactor all 5 wrappers (`infra/flow/quant-vps/install.sh`, `infra/research-screen/quant-vps/install.sh`, `infra/sector-rotation/quant-vps/install.sh`, `infra/openbb/freshness/install.sh`, `infra/openbb/overdue/install.sh`) to thin declarative wrappers keeping their paths, CLI, env vars, and literal `bundle=<name>.mjs`.
   - Pin `VERTEX_DEPLOY_NY_TIME: "6 1200 EST"` in the 4 existing fake-SSH test helpers (`flow`, `research-screen`, `sector-rotation`, `openbb/freshness`; `openbb/overdue` tests `--build-only` + `remote-install.sh` directly).
   - Add `infra/quant-vps/lib/install-node-collector.test.ts` testing config validation, live-deploy market-hours refusal before SSH, `--build-only` allowed during market hours, and `dropins` validation.
   - Update `infra/README.md`.

3. **Validated idempotent `drizzle.__drizzle_migrations` ledger backfill**
   - Extend `scripts/migrations/check-applied.ts` (preserving 100% coverage in `scripts/migrations/check-applied.test.ts`):
     - Extend `MigrationSource` with optional `readonly when?: number`, populated by `loadMigrationsFromGit` from each `_journal.json` entry's `when` (validated as a safe non-negative integer).
     - Add `buildBackfillLedgerSql(migrations, snapshot)` (reusing `checkAppliedMigrations` and `sha256` computation; zero duplicate git/journal parsing):
       - Fails closed (`EXIT_UNAPPLIED = 3`) if `report.missing.length > 0` so structurally unapplied migrations are never stamped.
       - Fails closed (`EXIT_WEB_ROLE_DRIFT = 4`) if `report.webRoleProblems.length > 0` so post-backfill verification cannot fail on role drift.
       - Fails closed (`EXIT_ERROR = 2`) if any migration lacks a valid `when` timestamp.
       - Returns `{ ok: true, missingCount: 0, sql: "" }` when all journal hashes are already present (no-op).
       - Otherwise emits plain idempotent SQL (no `BEGIN;`/`COMMIT;`, designed for `psql -X -v ON_ERROR_STOP=1 --single-transaction`) matching Drizzle 0.45.4's exact schema (`id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint`) and inserting missing `(hash, created_at)` rows in ascending journal order using `WHERE NOT EXISTS (SELECT 1 FROM "drizzle"."__drizzle_migrations" WHERE "hash" = '<hash>')`.
       - Note: one-time backfill assumes all currently committed data-only migrations (which have no DDL footprint in `checkAppliedMigrations`) were already executed on QuantVPS; DDL migrations are verified structurally.
     - Expose `--backfill-sql --git-dir <dir> --sha <commit>` on the existing `scripts/db-migrations-check.ts` CLI (no new Knip entry needed).
   - Add `infra/quant-vps/web/backfill-migrations-ledger.sh` + unit tests `infra/quant-vps/web/backfill-migrations-ledger.test.ts`:
     - Usage: `infra/quant-vps/web/backfill-migrations-ledger.sh [--dry-run] [--sha <commit>]`
     - Sources `infra/quant-vps/lib/market-hours-guard.sh` before any mutating SSH run; `--dry-run` is read-only and allowed at any time (printing what the market-hours guard would decide).
     - Targets `vertex-postgres` (`vertex_research_development`) only; never touches `ibkr-nautilus-exec-node-postgres-1`.
     - Captures snapshot via `scripts/db-migrations-check.ts --print-sql`, generates SQL via `--backfill-sql`, handles 0-diff no-op cleanly, applies via `psql -X -v ON_ERROR_STOP=1 --single-transaction` (unless `--dry-run`), and immediately re-runs `scripts/db-migrations-check.ts` to confirm `ledgerCount === checkedCount` and `ok`.
     - Exit codes: `0` ok / no-op / dry-run, `2` usage / git / checker error, `3` market hours refused, `4` preflight refused (unapplied migration or web role drift), `5` SSH / `psql` error, `6` post-backfill verification failed.
     - Test hooks: `VERTEX_MIGRATE_SSH`, `VERTEX_DEPLOY_GIT_DIR`, `VERTEX_DEPLOY_NY_TIME`, `VERTEX_MIGRATIONS_CHECKER`.
   - Update `infra/quant-vps/web/README.md` with exact off-hours backfill usage.

### Explicit execution boundary (live QuantVPS host)

- This autogrind session runs under `fm-isolate (profile=autogrind)`, which blocks `ssh quantvps` (`restricted ssh host target is blocked`).
- Per `AGENTS.md`, this job will not bypass `fm-isolate`. After the PR merges via `scripts/merge-pr`, live execution (`infra/quant-vps/web/backfill-migrations-ledger.sh` against `vertex-postgres`) remains blocked on host SSH access and will be surfaced cleanly in the blocked receipt / handoff.

### Non-goals

- Do not add a speculative custom `--apply` migration runner (defer to a dedicated PR with `SET ROLE vertex_research` or Drizzle's own migrator).
- Do not touch `infra/quant-vps/exec-node/`, `infra/quant-vps/portfolio/install-portfolio.sh`, `infra/quant-vps/odte-quotes/install.sh`, or the history guard test (now `infra/quant-vps/market-hours-guard.test.ts`) (avoid conflict with open PR #667).
- Do not modify `packages/db/migrations/` SQL files, Drizzle schema, or live systemd unit schedules/permissions.

## 2. Acceptance Criteria

1. `infra/quant-vps/recovery/install-recovery.sh` and `infra/quant-vps/lib/market-hours-guard.sh` carry the byte-identical `# market-hours-guard:start` ... `# market-hours-guard:end` block matching `install-history.sh`, proved by `infra/quant-vps/market-hours-guard.test.ts` and `infra/quant-vps/host-config.test.ts`.
2. All 5 Node-bundled collector installers delegate to `infra/quant-vps/lib/install-node-collector.sh`, enforce the market-hours guard on live SSH deploys (skipped on `--build-only`), and pass all 5 existing `install.test.ts` suites plus `infra/quant-vps/lib/install-node-collector.test.ts`.
3. `scripts/migrations/check-applied.ts` maintains 100% coverage with `buildBackfillLedgerSql` and `--backfill-sql`, failing closed on unapplied migrations, `vertex_web` role drift, or invalid `when` values; `infra/quant-vps/web/backfill-migrations-ledger.sh` passes all unit tests in `backfill-migrations-ledger.test.ts`.
4. `bun run verify:prepush`, fresh-context exact-head code review, and GitHub PR required checks (`ci-gate`) pass before merging via `scripts/merge-pr`.
