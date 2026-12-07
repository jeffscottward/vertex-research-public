# Plan: Directory-Tree & Modularization Sweep (`vertex-research-public`)

![Before and after: infra consolidation, domain-bucketed directories, and CI hygiene guard](./before-after.png)

## Goal

Execute a structure-only directory-tree, non-redundancy, and modularization sweep of `vertex-research-public` with zero behavior changes, zero weakened gates, zero coverage regressions, and zero import cycles (owner request, 2026-12-06, owner Discord message (private)).

## Full Directory-Tree Inventory (Baseline @ `6063cf29`)

- **Tracked files:** 7,145 across 763 directories.
- **Root:** 33 files, 18 top-level directories (`.agents`, `.claude`, `.darkfactory`, `.devcontainer`, `.github`, `.graphify`, `.husky`, `.vscode`, `apps`, `design-system`, `docs`, `infra`, `licenses`, `packages`, `research`, `scripts`, `services`, `tests`).
- **Near-duplicate sibling directories (1 collision across all 763 dirs):**
  - `infra/quant-vps/` (140 files) vs *infra/quantvps/* (38 files).
- **Overlapping `infra/` buckets (21 top-level folders):**
  - Three separate OpenBB top-level folders: `infra/openbb/rig/` (6 files), *infra/openbb-freshness/quantvps/* (6 files), *infra/openbb-overdue/quantvps/* (6 files).
  - Three scattered `*/quantvps/` subfolders using the inconsistent non-hyphenated spelling: *infra/flow/quantvps/*, *infra/research-screen/quantvps/*, *infra/sector-rotation/quantvps/*.
- **Oversized flat directories (>25 direct files; 39 total, top 4 application buckets):**
  - `apps/web/src/components/portal/`: 393 direct files (222 src, 171 tests; 20 in `coverage-baseline.json`).
  - `packages/api/src/`: 343 direct files (101 src, 242 tests; 2 in `coverage-baseline.json`).
  - `packages/api/src/server/`: 305 direct files (217 src, 88 tests; 66 in `coverage-baseline.json`).
  - `packages/db/src/server/`: 253 direct files (112 src, 141 tests; 40 in `coverage-baseline.json`).

## Hard Constraints & Protected Paths

1. **Byte-identical protected subtrees (untouched):**
   - `infra/quant-vps/exec-node/`
   - `services/execution-kernel/`
   - `infra/golive-drafts/`
   - `scripts/golive/`
2. **No owner-decision code paths moved or altered** (`risk`, `arming`, `arm`, `kill-switch`, `live-order`, `cap`, `sizing`, `go-live`, `position-actions`, or trading order/broker/risk logic).
3. **Coverage ratchet compliance (ADR-016 / ADR-017):**
   - `scripts/lib/coverage-baseline-guard.ts` rejects any new entry in `scripts/ci/coverage-baseline.json` (and ADR-017 split-proof permits only a single-file same-folder pure-move split per PR).
   - Therefore, **zero** files listed in `scripts/ci/coverage-baseline.json` are moved in this PR; only 100%-covered modules and tests move into domain subdirectories, keeping `coverage-baseline.json` untouched and coverage at 100% on every moved file.
4. **Public contracts & exports unchanged:**
   - `packages/api/package.json` and `packages/db/package.json` `exports` stay identical; `openapi.json` stays unchanged.
5. **Concurrent job isolation:**
   - Avoid structural edits to files actively claimed by `vertex-lse-data-rea-endpoints` (`packages/api/src/contract.ts`, `packages/api/src/server/{router,context,index,operator-access}.ts`).
6. **`AGENTS.md` / `CLAUDE.md`:** `CLAUDE.md` is a symlink to `AGENTS.md` (verified by `scripts/ci/agent-docs-invariants.test.ts`); editing `AGENTS.md` keeps both byte-identical.

## Structural Changes

### 1. Consolidate *infra/quantvps/* into `infra/quant-vps/web/`

- `git mv infra/quantvps infra/quant-vps/web` (38 files, including `engine-status/` and `fixtures/restart-when-idle/`).
- Fix depth-dependent relative paths inside `infra/quant-vps/web/` (`../..` -> `../../..`):
  - `run-preview.mjs` (repo root resolution)
  - `restart-when-idle.sh` (`$SCRIPT_DIR/../../../scripts/db-migrations-check.ts`)
  - `caddyfile.test.ts` (`apps/web/src/security-headers.ts`)
  - `recreate-tailnet-proxies.test.ts` (`here("../status/install-tailnet.sh")`)
  - `restart-when-idle.test.ts` (`scripts/breadth-90/calendar.ts`, `services/openbb/vertex_openbb/jobs/nyse_closures.py`)
  - `README.md` (relative links `../../research-worker/README.md#web-restarts` and `../../../docs/vertex-rebuild/nautilus-backtest-engine.md#dual-run-engine-comparison`)
- Update internal unit/script/test paths (`vertex-web.service` `ExecStart`, `install-web-unit.sh`, `restart-when-idle.sh`, `stage-build.sh`, `stage-runtime.sh`, `prune-web-backups.sh`, `prune-runtime-backups.sh`, `recreate-tailnet-proxies.sh`, `Caddyfile`, `README.md`, `web-db-role.sql`, `tailscaled-preserve-runtime-dir.conf`, and all sibling `.test.ts` files).
- Update every active in-repo reference: `AGENTS.md`, `README.md`, `knip.jsonc`, `scripts/ci/json-data-allowlist.ts` (rename the 3 existing runtime-reader entries; same count, zero widening), `scripts/ci/json-data.test.ts`, `scripts/ci/ci-changes.test.ts`, `packages/api/src/nyse-calendar.test.ts`, `scripts/exec-restart/*`, `scripts/migrations/*`, `scripts/db-migrations-check.ts`, `scripts/deployment/database.ts`, `scripts/backtest-worker/nautilus-worker.ts`, `scripts/research-screen/tick.ts`, `apps/web/src/security-headers.ts`, `apps/web/vite.config.test.ts`, `packages/config/src/{database,server}.ts`, `.env.example`, active `docs/*.md` and `docs/vertex-rebuild/*.md`, and sibling `infra/` files outside `exec-node/`.
- Update broken backticked file paths across `docs/` and the single broken backtick doc link in `infra/quant-vps/exec-node/README.md:66` (`infra/quant-vps/web/README.md`) as required by `bun run docs:check` (without weakening `scripts/docs/docs.ts`); all 45 executable, config, Compose, systemd, and test files in `infra/quant-vps/exec-node/`, plus all of `services/execution-kernel/`, `infra/golive-drafts/`, and `scripts/golive/`, remain 100% byte-identical.
- Document the one-time QuantVPS host cutover note in `infra/quant-vps/web/README.md`: live `/etc/systemd/system/vertex-web.service` must be updated via `infra/quant-vps/web/install-web-unit.sh` alongside the runtime tree swap when deploying this commit.

### 2. Clean `infra/` Overlapping Buckets & Document Host-Pinned Units

- Consolidate OpenBB under `infra/openbb/`:
  - *infra/openbb-freshness/quantvps/* -> `infra/openbb/freshness/` (6 files; installs to `/opt/vertex-openbb-freshness`, no host-pinned repo path).
  - *infra/openbb-overdue/quantvps/* -> `infra/openbb/overdue/` (6 files; installs to `/opt/vertex-openbb-overdue`, no host-pinned repo path).
  - `infra/openbb/rig/` remains in place.
- Normalize the remaining three `*/quantvps/` subfolders to the canonical hyphenated name `quant-vps`:
  - *infra/flow/quantvps/* -> `infra/flow/quant-vps/`
  - *infra/research-screen/quantvps/* -> `infra/research-screen/quant-vps/`
  - *infra/sector-rotation/quantvps/* -> `infra/sector-rotation/quant-vps/`
- Top-level `infra/` folders drop from **21 -> 18** with zero `quantvps` vs `quant-vps` mismatches anywhere in the tree.
- Create `infra/README.md` documenting each `infra/` subdirectory's target host (`rig`, `quant-vps`, or local Docker; explicitly calling out `infra/openbb/rig/` on the rig vs `infra/openbb/{freshness,overdue}/` on QuantVPS) and **host-pinned repo paths kept in place:**
  - `infra/quant-lab/vertex-quantlab-ssrn.service` (`ExecStart=%h/Github/trading/vertex-research-platform/infra/quant-lab/ssrn-search.sh 10`)
  - `infra/quant-vps/web/vertex-web.service` (`ExecStart=/opt/vertex-web/bin/node /opt/vertex-web/app/infra/quant-vps/web/run-preview.mjs`; requires one-time `install-web-unit.sh` on next deploy)
  - `infra/quant-vps/exec-node/` (all 45 executable/config/Compose/systemd/test files untouched; only `README.md:66` doc link updated for `docs:check`) and `infra/golive-drafts/` (100% byte-identical)
  - Remaining rig user-unit folders (`autopilot`, `breadth-90`, `engine-comparison-driver`, `leveraged-etf-spreads`, `market-notes`, `option-chain`, `paper-forward`, `price-alerts`, `research-worker`, `rig`) keep stable paths.

### 3. Domain-Bucket Safe Modules Out of the 4 Oversized Flat Directories

All moved modules are 100%-covered (zero `coverage-baseline.json` entries), zero owner-decision files, zero public export changes, zero import cycles:

| Flat directory | Before | Moved | After | New / completed domain subdirectories |
| --- | ---: | ---: | ---: | --- |
| `apps/web/src/components/portal/` | 393 | 71 | 322 | `flow/` (30), `smart-money/` (19), `sector-rotation/` (13), `pick-lists/` (9) |
| `packages/api/src/` | 343 | 87 | 256 | `flow/` (48), `quant-lab/` (20), `options/` (12), `pick-lists/` (7) |
| `packages/api/src/server/` | 305 | 28 | 277 | `flow/` (28; `flow.ts` router entry remains at root alongside `flow-collect/` & `flow-control/`) |
| `packages/db/src/server/` | 253 | 26 | 227 | `flow/` (+4 stray tests into existing dir), `semantic/` (7), `academy/` (5), `quant-lab/` (5), `price-alerts/` (5) |

Note: Two moved portal files (`flow-live-dom-panel.tsx`, `sector-rotation-workspace.tsx`) are in `biome.jsonc`'s `portal-effect-fetch.grit` path list; their exact paths are updated in place (count unchanged: 33 -> 33, zero widening).

### 4. Add Lightweight CI Near-Duplicate Sibling-Directory Guard

- Add `scripts/ci/directory-hygiene.ts` (100% test coverage) and `scripts/ci/directory-hygiene.test.ts` (automatically included in Vitest `operations` project -> pre-push and CI coverage lane).
- Normalization key for each sibling directory name: `const base = name.toLowerCase().replace(/[-_.]/gu, ""); return base.length > 2 && base.endsWith("s") && !base.endsWith("ss") ? base.slice(0, -1) : base;` (keeps short names like `js`/`ts` and `-ss` words like `class`/`freshness` distinct).
- Fails CI if any parent directory in `git ls-files` contains two or more sibling directories that share a normalized key (catches `quant-vps` vs `quantvps`, `test` vs `tests`, `doc` vs `docs`, `fixture` vs `fixtures`, `script` vs `scripts`).

### 5. Update `README.md` Directory Tree & Graphify

- Update `README.md` `## Directory structure` and `## Deploy` to match the cleaned tracked tree; verify with `bun run test:readme`.
- Attempt `bun run graph:build && bun run graph:update && bun run graph:check && bun run graph:verify` (or record honestly if sandbox network blocks initial Graphify venv creation).

## Acceptance Check

- Full directory-tree audit and dark before-vs-after graphic committed in `docs/vertex-rebuild/designs/tree-sweep/`.
- Fresh-context Goldfish consolidated review completed and PROPOSE FIX items resolved.
- Zero near-duplicate sibling directories remain across all tracked directories (`directory-hygiene.test.ts` green).
- `services/execution-kernel/`, `infra/golive-drafts/`, `scripts/golive/`, and all 45 non-README files in `infra/quant-vps/exec-node/` are byte-identical to base `6063cf29` (only `infra/quant-vps/exec-node/README.md:66` updates its moved doc link for `docs:check`).
- `README.md` matches the actual tracked tree (`bun run test:readme` passes).
- `bun run verify:prepush`, `bun run test:json-data`, `node scripts/public-names.ts`, and affected coverage/unit suites pass with 0 import cycles and 0 coverage regressions.
- Fresh-context exact-head diff review (`Agent review: <40-char head SHA>`) has 0 open findings, PR opens with dark before-vs-after visual at the top, CI `ci-gate` is green, and PR merges cleanly.
