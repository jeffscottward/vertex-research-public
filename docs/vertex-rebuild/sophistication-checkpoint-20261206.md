# Canonical Sophistication Checkpoint — 2026-12-06

![Before vs after sophistication checkpoint architecture](sophistication-checkpoint-20261206-before-after.png)

- **Card:** `sophistication-vertex-research-public`
- **Owner authorization:** owner Discord message (private), 2026-12-06
- **Base commit:** `2218e454` (`vertex/rebuild-darkfactory-20260921`)
- **Work branch:** `ws/sophistication-vertex-research-public`
- **Goldfish review & drift ledger:** [sophistication-checkpoint-20261206-egm-review.md](sophistication-checkpoint-20261206-egm-review.md) (`PROPOSE FIX: 10 accepted`, `CONTEST: 1 resolved`, `DECLINE: 1 updated via F-3 addendum`, `ESCALATE: 1 resolved`, `egm-drift-report`: all 6 blocking + 3 cosmetic drifts closed)
- **Hard guard:** Zero edits to trading order, execution, arming, risk-gate, broker, live-config, auth, deploy, or owner-decision paths (`scripts/ci/merge-conditions.ts` `classifyPath(path) === "none"` for 100% of changed files).

## 1. Inspected Baseline vs Verified Outcome

| Area | Baseline (`2218e454`) | Verified Outcome |
| --- | --- | --- |
| Graphify (`bun run graph:build` / `check` / `verify`) | Fails: `"Graph build inspection failed"` (154.88 MiB, 6,061 files > 128 MiB cap; `.html` reports require LLM) | **Passes (`ok: true`, `fresh: true`, `queriesVerified: 5`)** — 78.15 MiB, 5,991 files; all 112 authored SQL migrations kept |
| Dead code / static hygiene | `lint:knip` clean; `noImportCycles` has 1 legacy override (3 `.test-support.ts` files; 0 production overrides); `PENDING_JSON_DATA` has 157 legacy academy entries (0 missing on disk) | Removed dead/unreachable defensive branches in 7 audited modules, fixed 2 AMS Step 5 edge-case defects, zero linter/gate allowlists widened |
| Oversized monoliths (>500 lines) | 4 core 100%-covered monoliths packed 9,122 lines into 4 files (`system-status.ts`, `strategy-dsl-compile.ts`, `db/flow.ts`, `workflow-repository.ts`) | **Decomposed into 21 single-responsibility sub-modules** (`9,122L → 1,648L` across entrypoints, `-81.9%`); **25/25 files at 100% coverage**; zero `biome.jsonc` / `openapi.json` edits |
| `README.md` | 120 lines (`wc -l`); lacked a workspace directory tree | **178 lines** with an accurate fenced `## Directory structure` tree (`test:readme` 10/10, `docs:check` ok, `public-names` clean) |
| Test coverage (`scripts/ci/coverage-baseline.json`) | 222 files below 100% (`COVERAGE_RATCHET_LIMIT = 222`) | **`222 → 195`** (**27 files graduated to 100%**, **2 raised**, `packages/email` graduated `2 → 0`, `coverage:baseline-guard`: `Result: NOT LOOSENED`) |

## 2. Implemented Changes (In-Scope Verticals)

### 2.1 Restore Graphify Build & Verification

- Excluded generated Drizzle migration snapshots (`packages/db/migrations/meta/**`, 76.66 MiB) and HTML design reports (`docs/vertex-rebuild/designs/**`, which require an LLM key during extraction) in `.graphify/config.json`, matching existing exclusions for `packages/api/openapi.json` and `services/research/tests/fixtures/nautilus_backtest/golden.json`. Retained all 112 authored SQL migrations (`packages/db/migrations/*.sql`, 0.63 MiB).
- Added unit tests in `scripts/graph/system.test.ts` proving generated migration snapshots and design reports are excluded while authored SQL migrations remain included.
- Verified `bun run graph:update`, `bun run graph:check`, and `bun run graph:verify` (`ok: true`, `fresh: true`, `sourceFileCount: 5991`, `78.15 MiB`, `queriesVerified: 5`, `graphifyVersion: "0.9.2"`).

### 2.2 Modularize Top 100%-Covered Core Monoliths (Zero `biome.jsonc` Widening)

Decomposed four already-100%-covered, private-helper-heavy monoliths (`9,122L → 1,648L` across entrypoints, `-81.9%`) into 21 crisp, single-responsibility sibling modules. Each original file retains its primary public orchestrator/exports without barrel re-exports (`export ... from`), preserving **zero** changes to `biome.jsonc` (`performance/noBarrelFile` and `suspicious/noImportCycles` stay strictly enforced), zero external caller churn, byte-identical `packages/api/openapi.json`, and 100% coverage across all 25 files without adding any entry to `coverage-baseline.json`:

```text
packages/api/src/system-status.ts (1,966L → 321L orchestrator + types)
  └── packages/api/src/system-status/
        ├── helpers.ts            (145L — timestamps, counts, text clamping, base builders)
        ├── host-services.ts      (351L — quantvps, rig engines, host health checks)
        ├── platform-services.ts  (435L — postgres, alert delivery, openbb, price freshness)
        ├── feed-services.ts      (401L — record feeds, ibkr monitor, portfolio snapshot)
        └── entities.ts           (438L — agent ops, strategies, backtests, research entities)

packages/api/src/strategy-dsl-compile.ts (2,284L → 345L compiler orchestrator)
  └── packages/api/src/strategy-dsl-compile/
        ├── errors.ts             (96L  — SectorQuadrantDataError, StrategySeriesDataError, StrategyUnsupportedError)
        ├── indicators.ts         (463L — indicator series compilation and realized volatility)
        ├── series.ts             (415L — price/sector series alignment and fill limits)
        ├── sessions.ts           (477L — intraday session grids, windows, and anchors)
        └── evaluator.ts          (693L — expression evaluation and condition compilation)

packages/db/src/server/flow.ts (1,864L → 597L repository entrypoint)
  └── packages/db/src/server/flow/
        ├── helpers.ts            (100L — shared bounds, row mappers, timestamp helpers)
        ├── options.ts            (540L — option chain, gamma/greek heatmaps, levels)
        ├── snapshots.ts          (531L — snapshot queries, rollups, recentSamples lateral)
        └── tape-and-book.ts      (265L — prints, order-book ladders, off-exchange tape)

packages/jobs/src/server/workflow-repository.ts (3,008L → 385L repository entrypoint)
  └── packages/jobs/src/server/workflow-repository/
        ├── errors.ts             (103L — typed persistence/conflict/input errors)
        ├── codec.ts              (661L — canonical JSON, cursor codecs, bounded redaction)
        ├── projection.ts         (433L — run locking, snapshot verification, effect fencing)
        ├── queries.ts            (255L — paginated list/read queries)
        ├── resources.ts          (212L — artifact, evidence, and approval records)
        ├── effects.ts            (643L — durable effect queueing, leases, completions)
        └── runs.ts               (612L — run lifecycle creation, transitions, cancellation)
```

- Updated `packages/api/src/server/sector-breadth.boundaries.test.ts` to scan all non-test `.ts` files under `packages/api/src/strategy-dsl-compile/`.
- Verified `packages/api/src/status-language.test.ts` and `packages/api/src/server/sector-breadth.boundaries.test.ts` pass cleanly, and verified all 25/25 files hit 100/100/100/100 coverage.

### 2.3 Concise, Accurate `README.md` with Directory Structure Tree

- Added a concise `## Directory structure` section in `README.md` (120L → 178L) using a fenced code block so `bun run docs:check` stays green while documenting the actual repository layout (`apps/`, `packages/`, `services/`, `infra/`, `scripts/`, `research/`, `design-system/`, `docs/`, `tests/`, `licenses/`).
- Preserved all existing README invariants (`bun run test:readme` 10/10, `bun run docs:check`, `bun scripts/public-names.ts`).

### 2.4 Real Unit & Contract Tests to Shrink `scripts/ci/coverage-baseline.json`

Added real unit and contract tests (never coverage exclusions, never weakened gates, zero edits to auth/deploy/trading paths) and tightened `scripts/ci/coverage-baseline.json` via `bun run coverage:ratchet -- --summary coverage/coverage-summary.json --write`, lowering `COVERAGE_RATCHET_LIMIT` in `scripts/ci/test-invariants.test.ts` from **`222` to `195`** (**27 files graduated to 100%**, **2 raised**):

- **Complete package graduation to 100%:** `packages/email` (`2 → 0`: `server/notification.ts`, `server/remote-preview.ts`).
- **Per-package baseline reductions:**
  - `packages/api` (`93 → 82`, `-11`): `contracts/market-data.ts`, `contracts/vertex-control.ts`, `contracts/vertex-native-facts.ts`, `contracts/vertex-research-chat-execution.ts`, `contracts/watchlist.ts`, `server/present.ts`, `server/vertex-notification-read-service.ts`, `server/vertex-runtime-epoch-approval.ts`, `server/vertex-runtime-epoch-bytes.ts`, `server/watchlist.ts`, `strategy-library.ts`
  - `apps/web` (`48 → 42`, `-6`): `components/portal/strategy-library-model.ts`, `components/research/read-resource.ts`, `features/charts/bar-analysis.ts`, `features/charts/indicators.ts`, `features/charts/market-bars.ts`, `lib/email-preview-options.ts`
  - `packages/notifications` (`8 → 3`, `-5`): `validation.ts`, `server/email.ts`, `server/ntfy.ts`, `server/safety.ts`, `server/dispatch/validation.ts`
  - `packages/db` (`41 → 40`, `-1`): `server/assistant-records.ts`
  - `packages/storage` (`5 → 4`, `-1`): `chat-copies.ts` (via `r2-chat-copies.test.ts` branch tests)
  - `scripts/vertex-native-contracts` (`7 → 6`, `-1`): `export-proof-fixtures.ts`
- **Raised floors (2 files):** `packages/shared/src/vertex/index.ts` (branches `96.15% → 96.92%`, kept byte-identical to preserve its native contract source pin) and `scripts/vertex-native-contracts/export-fixtures.ts` (lines `13.33% → 26.66%`, branches/functions `0% → 50%`).
- **Audited non-monolith production cleanups (7 files):** Removed provably unreachable defensive branches and hardened edge cases in `apps/web/src/components/research/read-resource.ts` (plus AMS Step 5 re-entrant `clear()`/`load()` timeout-leak fix), `apps/web/src/features/charts/bar-analysis.ts`, `apps/web/src/features/charts/indicators.ts`, `apps/web/src/features/charts/market-bars.ts`, `packages/api/src/server/vertex-runtime-epoch-bytes.ts`, `packages/email/src/server/notification.ts` (plus AMS Step 5 abort-listener ordering fix), and `packages/notifications/src/server/safety.ts` (plus AMS Step 5 abort-listener ordering fix). All 7 were independently audited by AMS Step 5 and the fresh-context SHA-bound reviewer.

## 3. Acceptance Checks & Verification Gates

1. `bun run graph:update && bun run graph:check && bun run graph:verify` pass (`ok: true`, `fresh: true`, `queriesVerified: 5`).
2. `bun run verify:core` passes (format, biome lint + `noImportCycles` + `noBarrelFile`, markdownlint, knip, `boundaries:check`, `auth:schema:check`, `openapi:check`, typecheck, `docs:check`, `test:gateway`) and `bun scripts/public-names.ts` passes cleanly.
3. Targeted + operations/contract test suites, `packages/api/src/status-language.test.ts`, `packages/api/src/server/sector-breadth.boundaries.test.ts`, `scripts/ci/test-invariants.test.ts`, and `bun run coverage:baseline-guard -- --base 2218e454 --coverage-summary coverage/coverage-summary.json` pass (`222 → 195`, `Result: NOT LOOSENED`).
4. `bun run test:readme` passes (10/10) with an accurate `## Directory structure` tree in `README.md`.
5. `scripts/ci/merge-conditions.ts` `classifyPath` returns `"none"` for 100% of modified files (zero trading, order, arming, risk, auth, or deploy path changes).
6. AMS Step 5 independent edge-case verifier (2 defects found and fixed + re-verified), `egm-drift-report` (all drifts resolved), and fresh-context SHA-bound code review (`Agent review: <40-char head SHA>`) pass with zero open findings.
7. PR opened against `vertex/rebuild-darkfactory-20260921` with verified dark before-vs-after visual at the top, `Agent review: <40-char head SHA>`, CI green (`ci-gate`), and merged cleanly.

## 4. Risks, Rollback & Stop Conditions

- **Risk — accidental cycle or boundary regression during monolith split:** Mitigated by unidirectional sub-module graphs, zero `biome.jsonc` edits, `sector-breadth.boundaries.test.ts`, `status-language.test.ts`, and AMS Step 5 AST/runtime identity verification.
- **Risk — coverage shard or baseline-guard mismatch:** Mitigated by `coverage:ratchet -- --summary coverage/coverage-summary.json --write`, synced `COVERAGE_RATCHET_LIMIT = 195`, `coverage:baseline-guard`, and full hosted GitHub Actions CI `ci-gate`.
- **Rollback:** Each vertical (Graphify fix, README update, each monolith split, coverage batches, AMS Step 5 fixes, doc/visual sync) lives in its own focused Conventional Commit so any vertical can be reverted cleanly with `git revert <sha>`.
