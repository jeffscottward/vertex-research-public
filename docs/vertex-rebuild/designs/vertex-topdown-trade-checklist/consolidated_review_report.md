# Consolidated EGM Review Resolution: Top-Down Macro-First Pre-Trade Thesis Checklist

Resolution mode: Auto-accept (standing owner rule 2026-11-13; 0 ESCALATE findings).

## Resolution Counts

- **PROPOSE FIX (applied to `plan.md`):** 13
- **CONTEST (recorded with reason):** 1
  - `EgmZoomOut` suggested folding `packages/api/src/contracts/top-down-thesis.ts` into `golive-drafts.ts`. Kept `top-down-thesis.ts` as a minimal, pure Zod-only module (no UI prose, no dead fields) re-exported by `golive-drafts.ts` and `packages/api/src/index.ts` so the acceptance check's reusable typed contract (`macroTopDown`, `portfolioVolatilityTarget`, `ideaDriver`, `systematicProcess`) has one canonical definition for trade drafts and future consult pipelines, while moving all UI step labels and formatting into `golive-draft-queue-model.ts` as recommended.
- **DECLINE:** 0
- **ESCALATE:** 0

## Applied Fixes Verified in `plan.md`

1. Documented exact off-hours deploy sequence (DB migration -> `vertex-web` -> rig generator + `--dry-run`) and grandfathered pre-migration approved drafts on `"Send approved order"`.
2. Updated `generator.py` plan to pass `plan` and `sleeve` into `_candidate`, synthesize strictly offline/truthful values with safe fallbacks, explicitly note server-side `preCheck` for JEV sentiment and gamma/net-drift flow, clamp to `<= 1000` UTF-16 code units, and validate exact key set in `check_candidate`.
3. Specified field-by-field `sameTopDownThesis` (avoiding Postgres `jsonb` key-order churn and unreachable `b === null` branches), `storeWanted` `.select()` / `.set()`, defensive clone `storedTopDownThesis`, and `packages/db/src/schema/index.ts` re-exports.
4. Strengthened `golive_drafts_top_down_thesis_check`, added `RAISE EXCEPTION` guard to `0113_golive_topdown_thesis.down.sql`, and specified `golive-drafts-migration.test.ts` updates.
5. Switched corrupt non-null stored JSONB handling to fail loud in `draftsProblem`/`storedProblem` while allowing SQL `NULL` for legacy rows and exits.
6. Added `MISSING_TOP_DOWN_THESIS` at the end of `GOLIVE_NOT_APPROVABLE_VALUES` and `notApprovableReasons` with `lowerFirst`-safe copy, added client-side `approveBlockers` guard, full-width `<section>` in `DraftRow`, and scrollable `DecisionDialog` summary.
