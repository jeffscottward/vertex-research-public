# Canonical Sophistication Checkpoint — 2026-12-06

![Before vs target sophistication checkpoint architecture](sophistication-checkpoint-20261206-before-after.png)

- **Card:** `sophistication-vertex-research-public`
- **Owner authorization:** owner Discord message (private), 2026-12-06
- **Base commit:** `2218e454` (`vertex/rebuild-darkfactory-20260921`)
- **Work branch:** `ws/sophistication-vertex-research-public`
- **Goldfish review & resolutions:** [sophistication-checkpoint-20261206-egm-review.md](sophistication-checkpoint-20261206-egm-review.md) (`PROPOSE FIX: 10 accepted`, `CONTEST: 1 resolved`, `DECLINE: 1 kept`, `ESCALATE: 1 resolved`)
- **Hard guard:** Zero edits to trading order, execution, arming, risk-gate, broker, live-config, auth, deploy, or owner-decision paths (`scripts/ci/merge-conditions.ts` `classifyPath(path) === "none"` for every changed file).

## 1. Inspected Baseline

| Area | Verified Baseline (`2218e454`) | Gap / Finding |
| --- | --- | --- |
| Graphify (`bun run graph:build`) | Fails: `"Graph build inspection failed"` | Corpus totals 154.88 MiB (6,061 files) > 128 MiB `MAX_SOURCE_TOTAL_BYTES` because `.graphify/config.json` includes 76.66 MiB of generated Drizzle snapshots (`packages/db/migrations/meta/*.json`, 94 files). |
| Dead code / static hygiene | `bun run lint:knip` passes (0 issues); `biome.jsonc` `noImportCycles: "error"` has 1 legacy override (3 `.test-support.ts` fixtures; 0 production overrides); `PENDING_JSON_DATA` (157 legacy academy entries) has 0 stale/missing files on disk | Audit internals of every decomposed module for dead private helpers or duplicated logic; widen zero linter/gate allowlists. |
| Oversized monoliths (>500 lines) | 336 tracked non-test TS/TSX files >500 lines (`classifyPath === "none"`) | Four 100%-covered private-helper-heavy core monoliths (`packages/api/src/system-status.ts` 1,966L, `packages/api/src/strategy-dsl-compile.ts` 2,284L, `packages/db/src/server/flow.ts` 1,864L, `packages/jobs/src/server/workflow-repository.ts` 3,008L — 9,122 lines total) pack distinct sub-domains into single files. |
| `README.md` | 120 lines (`wc -l`); passes `bun run test:readme` (10/10) | Lacks a concise, accurate **Directory Structure** tree matching the live workspace layout. |
| Test coverage (`scripts/ci/coverage-baseline.json`) | 222 files below 100% (`COVERAGE_RATCHET_LIMIT = 222`; all 222 have `classifyPath === "none"`; 2 in `packages/auth` and 5 in `scripts/deployment` are excluded here to stay off auth/deploy paths) | Complete small packages (`packages/shared`, `packages/email`, `packages/storage`, `packages/notifications`) plus safe pure-TS files in `packages/api`, `apps/web`, and `packages/db` are only a few uncovered branches away from 100%. |

## 2. Planned Changes (In-Scope Verticals)

### 2.1 Restore Graphify Build & Verification

- Exclude generated Drizzle migration snapshots (`packages/db/migrations/meta/**`) in `.graphify/config.json`, matching existing exclusions for `packages/api/openapi.json` and `services/research/tests/fixtures/nautilus_backtest/golden.json`. Keep all 112 authored SQL migrations (`packages/db/migrations/*.sql`, 0.63 MiB) in the graph corpus.
- Add a focused unit test in `scripts/graph/system.test.ts` proving generated migration snapshots under `packages/db/migrations/meta/` are excluded while authored SQL migrations remain included.
- Run `bun run graph:build`, `bun run graph:check`, and `bun run graph:verify` to prove the corpus drops from 154.88 MiB (6,061 files) to 78.21 MiB (5,967 files) and the architectural verification path resolves cleanly.

### 2.2 Modularize Top 100%-Covered Core Monoliths (Zero `biome.jsonc` Widening)

Decompose four already-100%-covered, private-helper-heavy monoliths (9,122 lines total) into crisp, single-responsibility sibling modules. Each original file retains its primary public orchestrator/exports without barrel re-exports (`export ... from`), preserving **zero** changes to `biome.jsonc` (`performance/noBarrelFile` and `suspicious/noImportCycles` stay strictly enforced), zero external caller churn, byte-identical `packages/api/openapi.json`, and 100% coverage on every new file without adding any entry to `coverage-baseline.json`:

```text
packages/api/src/system-status.ts (1,966L → orchestrator + types)
  └── packages/api/src/system-status/
        ├── helpers.ts          (timestamps, counts, text clamping, service/entity base builders)
        ├── infra-services.ts   (postgres, alert delivery, openbb sources, price freshness, quantvps, rig engines)
        ├── feed-services.ts    (record feeds, ibkr monitor, portfolio snapshot, capabilities)
        └── entities.ts         (agent ops, strategies, backtests, deployments, autopilot, alerts, summaries)

packages/api/src/strategy-dsl-compile.ts (2,284L → public compile entrypoints & contracts)
  └── packages/api/src/strategy-dsl-compile/
        ├── errors.ts           (SectorQuadrantDataError, StrategySeriesDataError, StrategyUnsupportedError)
        ├── indicators.ts       (rolling stats, EMA/SMA/RSI/ATR/Bollinger/trend/session/noise-band math)
        ├── series.ts           (external series alignment, sector quadrant & calendar helpers)
        └── evaluator.ts        (AST expression tree, condition & filter evaluation)

packages/db/src/server/flow.ts (1,864L → createFlowRepository composition)
  └── packages/db/src/server/flow/
        ├── snapshots.ts        (flow snapshots, control & feature reads/writes)
        ├── heatmaps.ts         (liquidity heatmap, strike heatmap, hedging pressure queries)
        └── tape-and-dom.ts     (tape speed, trade/option bubbles, option prints, live DOM, off-exchange)

packages/jobs/src/server/workflow-repository.ts (3,008L → createWorkflowRepository composition)
  └── packages/jobs/src/server/workflow-repository/
        ├── helpers.ts          (row mappers, cursor/pagination, redaction & serialization helpers)
        ├── runs.ts             (workflow run lifecycle, claims, leasing, heartbeats)
        ├── steps.ts            (step transitions, retries, approvals, evidence & artifacts)
        └── queries.ts          (listing, dashboards, audit trails & recovery queries)
```

- Update `packages/api/src/server/sector-breadth.boundaries.test.ts` so its consumer check dynamically inspects all non-test `.ts` files under the extracted `strategy-dsl-compile/` directory (preserving boundary coverage without weakening the test).
- If any literal pinned in `packages/api/src/status-language-allowlist.ts` moves, update its file path in the same commit (keeping exact `text`, `count`, and `reason`) and verify `packages/api/src/status-language.test.ts`.
- Note on ADR-017: Because all four monoliths are already absent from `scripts/ci/coverage-baseline.json`, decomposing them preserves 100% coverage directly and never adds entries to `coverage-baseline.json`.

### 2.3 Concise `README.md` with Accurate Directory Structure Tree

- Keep `README.md` concise and truthful, adding a clean **Directory Structure** tree inside a fenced code block (preventing `docs:check` inline-path breakage) using exact real directory names (`apps/web`, `apps/operator`, `apps/academy-video`, `apps/desktop`, `packages/`, `services/` including `services/execution-kernel`, `infra/`, `scripts/`, `research/`, `design-system/`, `docs/`, `tests/`, `licenses/`).
- Verify `bun run test:readme` (10/10 invariants), `bun run lint:markdown`, `bun run docs:check`, and `bun scripts/public-names.ts`.

### 2.4 Real Unit & Contract Tests to Shrink `coverage-baseline.json`

Add real unit and contract tests (never coverage exclusions, never weakened gates, zero edits to auth/deploy/trading paths) to graduate **at least 24 safe files** to 100% across lines, branches, functions, and statements (`COVERAGE_RATCHET_LIMIT` reduced from `222` to `<= 198`), including complete 100% package graduations:

- **Complete package graduations to 100% (0 remaining baseline entries):**
  - `packages/shared` (1 → 0): `packages/shared/src/vertex/index.ts`
  - `packages/email` (2 → 0): `packages/email/src/server/remote-preview.ts`, `packages/email/src/server/notification.ts`
  - `packages/notifications` (8 → 0): `validation.ts`, `server/email.ts`, `server/ntfy.ts`, `server/safety.ts`, `server/service.ts`, `server/dispatch/{validation,composition,configuration}.ts`
  - `packages/storage` (target 4–5 → 0; note `packages/storage/src/test.ts` line 30 checks a non-null V8 intrinsic descriptor—test cleanly or graduate `chat-copies.ts`, `r2.ts`, `r2-chat-copies.ts`, `vertex.ts`)
- **Additional safe non-auth/non-deploy graduations (`packages/api`, `apps/web`, `packages/db`, `scripts/vertex-native-contracts`):**
  - `packages/api/src/server/present.ts`, `packages/api/src/strategy-library.ts`, `packages/api/src/server/vertex-runtime-epoch-bytes.ts`, `packages/api/src/server/vertex-notification-read-service.ts`, `packages/api/src/server/vertex-research-chat-derived.ts`, `packages/api/src/contracts/watchlist.ts`, `packages/api/src/contracts/vertex-native-facts.ts`, `packages/api/src/contracts/market-data.ts`, `packages/api/src/server/vertex-runtime-notifications.ts`, `packages/api/src/server/watchlist.ts`, `packages/api/src/contracts/vertex-control.ts`
  - `apps/web/src/lib/email-preview-options.ts`, `apps/web/src/features/charts/market-bars.ts`, `apps/web/src/components/research/read-resource.ts`, `apps/web/src/components/portal/strategy-library-model.ts`, `apps/web/src/features/charts/bar-analysis.ts`
  - `scripts/vertex-native-contracts/export-fixtures.ts`, `scripts/vertex-native-contracts/export-proof-fixtures.ts`
  - `packages/db/src/server/assistant-records.ts`
- After full `bun run verify:coverage`, run `bun run coverage:ratchet -- --summary coverage/coverage-summary.json --write`, update `COVERAGE_RATCHET_LIMIT` in `scripts/ci/test-invariants.test.ts` to the exact remaining count, and verify `bun run coverage:baseline-guard -- --coverage-summary coverage/coverage-summary.json`.

## 3. Acceptance Checks & Verification Gates

1. `bun run graph:build && bun run graph:check && bun run graph:verify` all pass (`ok: true`, `fresh: true`).
2. `bun run verify:core` passes (format, biome lint + `noImportCycles` + `noBarrelFile`, markdownlint, knip, `boundaries:check`, `auth:schema:check`, `openapi:check`, typecheck, `docs:check`, `test:gateway`) and `bun scripts/public-names.ts` passes cleanly.
3. `bun run verify:prepush` and `bun run verify:coverage` pass with zero weakened gates, `packages/api/src/status-language.test.ts` and `packages/api/src/server/sector-breadth.boundaries.test.ts` pass, `COVERAGE_RATCHET_LIMIT` drops from `222` to `<= 198` (`>= 24` safe files graduated to 100%), and `bun run coverage:baseline-guard -- --coverage-summary coverage/coverage-summary.json` passes.
4. `bun run test:readme` passes (10/10) with an accurate Directory Structure tree in `README.md`.
5. `scripts/ci/merge-conditions.ts` `classifyPath` returns `"none"` for 100% of modified files (zero trading, order, arming, risk, auth, or deploy path changes).
6. AMS Step 5 independent edge-case test subagent, `egm-drift-report`, and fresh-context SHA-bound code review (`Agent review: <40-char head SHA>`) all pass with zero open findings.
7. PR opened against `vertex/rebuild-darkfactory-20260921` with updated verified dark before-vs-after visual at the top, `Agent review: <40-char head SHA>`, CI green (`ci-gate`), and merged cleanly.

## 4. Risks, Rollback & Stop Conditions

- **Risk — accidental cycle or boundary regression during monolith split:** Mitigated by unidirectional sub-module graphs, zero `biome.jsonc` edits, updating `sector-breadth.boundaries.test.ts`, and running `bun run verify:core` + package unit/contract tests after each split commit.
- **Risk — coverage shard or baseline-guard mismatch:** Mitigated by running full `bun run verify:coverage`, ratcheting via `bun run coverage:ratchet -- --summary coverage/coverage-summary.json --write`, syncing `COVERAGE_RATCHET_LIMIT`, and running `bun run coverage:baseline-guard -- --coverage-summary coverage/coverage-summary.json`.
- **Rollback:** Each vertical (Graphify fix, each monolith split, README update, coverage test batches) lives in its own focused Conventional Commit so any vertical can be reverted cleanly with `git revert <sha>` without breaking `docs:check`.
