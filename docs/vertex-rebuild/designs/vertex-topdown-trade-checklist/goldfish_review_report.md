# Goldfish Review Report: Top-Down Macro-First Pre-Trade Thesis Checklist

Reviewed document: `docs/vertex-rebuild/designs/vertex-topdown-trade-checklist/plan.md` (draft v1)
Review mode: Consolidated report (standing owner rule 2026-11-18)
Fresh-context reviewers: `EgmZoomOut`, `EgmDesignCritic`, `EgmImplReadiness`, `EgmCodebaseDetails`

## Summary of Findings

| Severity | Count | Area |
| --- | --- | --- |
| Blocker | 5 (deduplicated) | Deploy cutover order, offline `generator.py` truthfulness & UTF-16 bounds, Postgres `jsonb` key-order refresh diffing, DB migration test column/check parity, contract metadata & UI `approveBlockers` / dialog scroll |
| Major | 5 (deduplicated) | Fail-loud `storedProblem` for corrupt JSONB, rollback `RAISE EXCEPTION` guard, `storeWanted` `.select()` & `schema/index.ts` export, UI wording boundary, `MISSING_TOP_DOWN_THESIS` ordering |
| Minor | 4 (deduplicated) | Exit-exemption consistency, full-width `DraftRow` layout & distinct `data-*` attributes, `lowerFirst` error copy, `lateEntryOnlyBlocker` interaction test |

## Detailed Deduplicated Findings

1. **[Blocker] Strict-schema deploy cutover order (`GoLiveDraftCandidateSchema`)** — `EgmZoomOut`, `EgmDesignCritic`: Deploying `vertex-web` and the rig generator out of order breaks `.strict()` `collect` validation; must document exact off-hours cutover sequence (DB migration -> `vertex-web` -> rig generator + `--dry-run`).
2. **[Blocker] Offline `generator.py` truthfulness, signature, optional fields, and UTF-16 1,000-unit bound** — `EgmZoomOut`, `EgmDesignCritic`, `EgmImplReadiness`, `EgmCodebaseDetails`: `_candidate` lacked `plan`/`sleeve`; generator cannot fabricate live JEV or gamma/net-drift reads and must only report offline data + note server-side `preCheck`, avoid unchecked series / synthetic `pending` bars, omit inapplicable 6% LEAPS text on verticals, clamp to `<= 1000` UTF-16 code units, and validate exact key set in `check_candidate`.
3. **[Blocker] PostgreSQL `jsonb` key reordering vs `needsRefresh` + `storeWanted` `.select()`** — `EgmDesignCritic`, `EgmImplReadiness`, `EgmCodebaseDetails`: Postgres `jsonb` reorders object keys; `sameTopDownThesis` must compare all 4 fields explicitly + key count (never `JSON.stringify`), `storeWanted` must select and update `topDownThesis`, `sameTopDownThesis` must avoid an unreachable `b === null` branch, and `schema/index.ts` must re-export `GoLiveTopDownThesisValue`.
4. **[Blocker] Migration test parity (`golive-drafts-migration.test.ts`) and rollback guard** — `EgmZoomOut`, `EgmDesignCritic`, `EgmImplReadiness`, `EgmCodebaseDetails`: `golive-drafts-migration.test.ts` checks `0067` `CREATE TABLE` columns and `0067+0090` constraints only; must include `0113` `ADD COLUMN` / `ADD CONSTRAINT`, strengthen DB check constraint for exact 4 keys and `kind <> 'exit' or top_down_thesis is null`, and guard `0113_golive_topdown_thesis.down.sql` with `RAISE EXCEPTION` when non-null thesis rows exist.
5. **[Blocker] UI `approveBlockers` parity, `DecisionDialog` scroll overflow, and contract boundary** — `EgmZoomOut`, `EgmDesignCritic`, `EgmImplReadiness`: `approveBlockers` must check missing opening thesis; `DecisionDialog` needs bounded scroll height (`max-h-[85vh] overflow-y-auto`) so buttons stay visible; keep UI copy in `golive-draft-queue-model.ts` and keep `top-down-thesis.ts` pure Zod-only with fail-closed `validateTopDownThesis`.
6. **[Major] Corrupt stored JSONB must fail loud in `draftsProblem`/`storedProblem`** — `EgmZoomOut`: Coercing corrupt non-null JSONB to `null` in `viewsOf` hides DB corruption; check non-null rows in `draftsProblem` (while allowing SQL `NULL` for legacy/exit rows).
7. **[Major] Pin `MISSING_TOP_DOWN_THESIS` position and `lowerFirst`-safe copy** — `EgmCodebaseDetails`, `EgmImplReadiness`, `EgmDesignCritic`: Append `"MISSING_TOP_DOWN_THESIS"` after `"DRAFT_EXPIRED"` in both `GOLIVE_NOT_APPROVABLE_VALUES` and `notApprovableReasons`.
8. **[Minor] Unconditional exit exemption in UI, full-width `<section>` layout, and `lateEntryOnlyBlocker` test** — `EgmZoomOut`, `EgmImplReadiness`, `EgmDesignCritic`.
