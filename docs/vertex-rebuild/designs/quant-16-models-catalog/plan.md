# Design Plan: 16 Quant Models Catalog in Strategy Library

![Before vs after adding the 16 quant models catalog](./before-after.svg)

Card: `vertex-quant-16-models-catalog` · Flow: full · Risk: research · Deploy: none.

## Problem

The owner shared the `quantfinance.ai` Instagram carousel (2026-11-09, <https://www.instagram.com/p/DfhdwYLISKb/>; owner request 2026-11-30, owner Discord message (private)) covering 16 foundational quantitative models — each with its core formula, failure mode, and validation protocol — and stored market note `b947ef4a-1183-4949-9968-c726005ccfd8` (`quant-model-validation`). Today the Vertex Strategy Library lists only 4 `instagram-carousel` entries (from migration `0032`), and none of these 16 foundational quant models are cataloged with their failure modes, validation checks, parameter knobs, market note reference, or links to matching Vertex Academy lessons.

## Goals and Non-Goals

Goals:

- Add all 16 quant models to the Strategy Library with `status = "idea"`, `kind = "python"`, `section = "Quant models"`, `tags` including `"instagram-carousel"`, `"research-only"`, and `"quant-model"`, short formula/rule text, failure modes, validation checks, and typed `params` only where the model has genuine knobs (`15/16`; `Black-Scholes` keeps `params: []`).
- Link market note `b947ef4a-1183-4949-9968-c726005ccfd8` on all 16 entries and link existing Vertex Academy lessons (`/academy/<slug>`) strictly where a matching lesson already exists (`9/16` models; zero invented lessons).
- Provide a documented, zero-raw-SQL repository write path (`bun run vertex:strategy-library:seed-quant-16` using `createStrategyLibraryRepository(db).create(...)`) AND a Drizzle data migration (`0109_strategy_catalog_quant_16_models.sql` + guarded rollback `.down.sql`) kept in verified field-for-field parity so both direct repository seeding and standard migration deploys are idempotent.

Non-goals:

- No backtest presets (`strategy_presets`), no backtest studies (`research_studies`), no deployment requests, no order/arming/risk changes, and no new Academy lessons.
- No edits to existing strategy rows (`hmm`, `pairs-trading-divergence`, etc.).

## Contract and Data Design

- **Contract:** `packages/api/src/contracts/strategy-library.ts` (unchanged; all 16 entries validate cleanly against `StrategyCreateInputSchema` and `packages/db/src/server/strategy-library.ts` normalizers).
- **Slugs:** derived via `slugifyStrategyName(name)` so repository `create()`, HTTP `POST /strategy-library`, and migration `0109` produce identical slugs with zero collisions against the 102 existing rows (`hidden-markov-model` avoids `hmm`; `cointegration-pairs` avoids `pairs-trading-divergence`).
- **Deployment safety:** every entry includes the `"research-only"` tag, which causes `strategyDeploymentBlock` in both UI and server (`deploymentRequests`) to refuse paper deployment requests.
- **No false validation badges:** no entry sets `externalValidation` or uses `"validated"`, `"backtest-study"`, `"quantconnect-idea"`, or `"failed"`.
- **Single typed source of truth:** `scripts/strategy-library/quant-16-models.ts` holds all 16 definitions in strict TypeScript (respecting `AGENTS.md` rule 13: no JSON data files).

## Verification Plan

1. **Unit & operations tests (`scripts/strategy-library/quant-16-models.test.ts`, `packages/db/src/server/strategy-catalog-quant-16-models-migration.test.ts`):**
   - Validate all 16 entries against `StrategyCreateInputSchema` and every `normalizeStrategy*` function.
   - Assert every referenced Academy slug exists on disk under `scripts/academy/lessons/quantfinancetogo/specs/`.
   - Assert exact field-for-field parity between `QUANT_16_MODELS` and `0109_strategy_catalog_quant_16_models.sql`.
   - Assert 100% coverage on `scripts/strategy-library/quant-16-models.ts` (`--dry-run`, `--help`, error paths, idempotent seeding, conflict skip).
2. **Real Postgres integration test (`tests/integration/database/strategy-catalog-quant-16-models.test.ts`):**
   - Run full `migrate(db)`, verify `strategyLibrary.list({ tag: "instagram-carousel" })` returns 20 entries (4 from `0032` + 16 new).
   - Verify idempotency of both migration SQL and `seedQuant16Models(repository)`.
   - Verify guarded rollback refuses edits (`updated_at <> created_at`) and dependent FK rows (`backtest_runs`), then succeeds cleanly when untouched.
   - Verify `seedQuant16Models(repository)` re-seeds all 16 rows through `createStrategyLibraryRepository(db).create(...)` after rollback.
3. **Repo gates:** `bun run verify:prepush`, `bun run test:integration`, coverage check, `bun run scripts/public-names.ts`, and fresh-context review of the full diff at HEAD.

## Rollback Plan

- Reverse migration `0109` with `psql -v ON_ERROR_STOP=1 -f packages/db/rollback/0109_strategy_catalog_quant_16_models.down.sql` (without `--single-transaction`). The script locks `strategies`, refuses to run if any seeded row was edited or referenced by presets, specs, backtests, runs, optimizations, deployment requests, sealed holdout ledger rows, or Autopilot candidates, and deletes only untouched unreferenced catalog rows.
- Code revert is a clean `git revert` of the PR merge commit.
