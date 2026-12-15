# Design Plan: Top-Down Macro-First Pre-Trade Thesis Checklist

![Before vs After Top-Down Pre-Trade Thesis Flow (MOCK)](./before-after.svg)

## Problem Statement

Vertex trade drafts (`goLiveDrafts.*`) currently capture contract strikes, delayed or live quotes, standing exit rules (`owner_standing_rule_v1`), and flat `signalFacts` text lines, without requiring or displaying a structured top-down macro-first pre-trade thesis. As approved by the owner (owner Discord message (private), 2026-12-15), every opening trade draft in Vertex must answer four questions in top-down order (macro first) alongside existing entry and exit rules, while keeping closing/risk-reducing orders exempt and leaving all existing risk gates unchanged.

## Goals and Non-Goals

- **Goal:** Add a typed 4-part Top-Down Pre-Trade Thesis contract (`macroTopDown`, `portfolioVolatilityTarget`, `ideaDriver`, `systematicProcess` — always in top-down order, macro first), persist it on `golive_drafts`, require it for opening trade drafts at creation (`collect`) and approval (`notApprovableReasons`), exempt closing/risk-reducing drafts (`kind === "exit"` / `"closing"`), emit truthful data-backed answers from the Python draft generator (`services/research/golive/generator.py`), and display all four ordered answers clearly in the Vertex `/drafts` queue and approval dialog alongside entry and exit rules.
- **Preserved unchanged:** Nautilus arming state, live order routing (`golive-send-gate.ts` grandfathers already-approved pre-migration drafts), manual single-option orders on `/portfolio?tab=orders`, the 2% max-loss gate, the 6% LEAPS / 2% short-dated premium caps, defined-risk options-only enforcement, the net drift + gamma final gate, and the standing exit rule (`owner_standing_rule_v1`).
- **Non-goals:** Editing agent instruction files outside this repository, touching `market-watch-bot`, arming execution, placing live orders, or modifying risk-cap numbers.

## Requirement Classification

- **Core:** Strict Zod contract (`packages/api/src/contracts/top-down-thesis.ts` and `packages/api/src/contracts/golive-drafts.ts`), 100% statement/branch/function/line test coverage on every touched TypeScript source file, OpenAPI spec parity (`packages/api/openapi.json`), and PostgreSQL Drizzle schema + generated migration (`packages/db/migrations/0113_golive_topdown_thesis.sql`).
- **Convention:** Reuse the canonical `goLiveDrafts` contract, server, DB repository, Python generator, and `/drafts` UI components; keep all display copy in `apps/web/src/components/portal/golive-draft-queue-model.ts`; keep `packages/api/src/server/golive-drafts.ts`, `packages/api/src/server/golive-drafts-sizing.ts`, and `packages/db/src/server/golive-drafts.ts` free of order-route imports or identifiers (enforced by `packages/api/src/golive-drafts-server.test.ts`); keep `@darkfactory/db` free of `@darkfactory/api` imports.
- **Implementation:** Nullable `jsonb("top_down_thesis")` column on `golive_drafts` with a strict PostgreSQL check constraint so legacy pre-migration rows and closing exit drafts remain valid at the database layer while contract validation, `storedProblem`, and approval gating fail closed on missing, blank, or corrupt opening theses.

## Architecture and Contract Changes

### 1. Shared Top-Down Thesis Contract (`packages/api/src/contracts/top-down-thesis.ts`)

- Pure Zod-only module (no order-route imports or identifiers, no UI prose) imported by `packages/api/src/contracts/golive-drafts.ts` and re-exported from `packages/api/src/index.ts`.
- Define `TOP_DOWN_THESIS_KEYS = ["macroTopDown", "portfolioVolatilityTarget", "ideaDriver", "systematicProcess"] as const` in strict top-down order (macro first):
  1. `macroTopDown`: macro regime, rate/liquidity/cycle backdrop, and sector/asset-class tailwind or headwind.
  2. `portfolioVolatilityTarget`: active risk-reward and portfolio volatility target versus passive exposure within existing risk caps.
  3. `ideaDriver`: multi-factor confluence (macro top-down, micro/fundamental, technicals/price action, sentiment, options flow gamma + net drift) and conversion to a position.
  4. `systematicProcess`: repeatable Vertex process/scanner/playbook origin (anti-tip check).
- Define `TOP_DOWN_THESIS_MIN_LENGTH = 1` and `TOP_DOWN_THESIS_MAX_LENGTH = 1000`.
- Define `TopDownThesisAnswerSchema = z.string().trim().min(TOP_DOWN_THESIS_MIN_LENGTH).max(TOP_DOWN_THESIS_MAX_LENGTH)`.
- Define `TopDownThesisSchema = z.object({ macroTopDown: TopDownThesisAnswerSchema, portfolioVolatilityTarget: TopDownThesisAnswerSchema, ideaDriver: TopDownThesisAnswerSchema, systematicProcess: TopDownThesisAnswerSchema }).strict()`.
- Export `validateTopDownThesis({ kind, topDownThesis })` returning a discriminated union:
  - Only `kind === "exit"` or `kind === "closing"` is exempt: returns `{ exempt: true, missingFields: [], ok: true, thesis: null }`.
  - All other `kind` values (`"entry"`, `"opening"`, or any unexpected runtime value) fail closed: parse via `TopDownThesisSchema.safeParse(topDownThesis)`. When valid, return `{ exempt: false, missingFields: [], ok: true, thesis: parsed.data }`. When invalid, compute `missingFields` as every key in `TOP_DOWN_THESIS_KEYS` whose value fails `TopDownThesisAnswerSchema` (in macro-first order) and return `{ exempt: false, missingFields, ok: false, thesis: null }` (even when `missingFields` is empty, e.g., extra keys rejected by `.strict()`).

### 2. Go-Live Drafts Contract, Database, and Server Validation

- **`packages/api/src/contracts/golive-drafts.ts`:**
  - Append `"MISSING_TOP_DOWN_THESIS"` at the end of `GOLIVE_NOT_APPROVABLE_VALUES` (after `"DRAFT_EXPIRED"`).
  - Add required `topDownThesis: TopDownThesisSchema` to `GoLiveDraftCandidateSchema` so `goLiveDrafts.collect` rejects opening candidates missing any of the four answers or submitting blank/extra-key objects.
  - Add `topDownThesis: TopDownThesisSchema.nullable()` to `GoLiveDraftSchema` (`null` for exit drafts or legacy pre-migration rows).
- **`packages/db/src/schema/golive.ts` and Migration `0113_golive_topdown_thesis.sql`:**
  - Export `GOLIVE_TOP_DOWN_THESIS_KEYS` and `GoLiveTopDownThesisValue` from `packages/db/src/schema/golive.ts` (already wildcard re-exported by `packages/db/src/schema/index.ts`) and re-export `type GoLiveTopDownThesisValue` from `packages/db/src/server/golive-drafts.ts` (Biome `noBarrelFile` keeps runtime arrays on `@darkfactory/db/schema`). Verify key parity with `TOP_DOWN_THESIS_KEYS` in a unit test.
  - Add nullable `topDownThesis: jsonb("top_down_thesis").$type<GoLiveTopDownThesisValue>()` column to `goLiveDrafts`.
  - Add check constraint `golive_drafts_top_down_thesis_check` enforcing:
    - `kind <> 'exit' or top_down_thesis is null`
    - When `top_down_thesis is not null`: `jsonb_typeof(top_down_thesis) = 'object'`, exact four keys (`(top_down_thesis - 'macroTopDown' - 'portfolioVolatilityTarget' - 'ideaDriver' - 'systematicProcess') = '{}'::jsonb`), explicit `(top_down_thesis->k) is not null` presence checks (preventing PostgreSQL three-valued-logic NULL bypass on partial objects), `jsonb_typeof(top_down_thesis->k) = 'string'`, and `char_length(btrim(top_down_thesis->>k, E' \t\n\r')) between 1 and 1000`.
  - Generate Drizzle migration `packages/db/migrations/0113_golive_topdown_thesis.sql` (plus snapshot and `_journal.json` entry) via `pnpm db:generate`.
  - Add `packages/db/rollback/0113_golive_topdown_thesis.down.sql` guarded with `IF EXISTS (SELECT 1 FROM "public"."golive_drafts" WHERE "top_down_thesis" IS NOT NULL) THEN RAISE EXCEPTION ...` (no `CASCADE`, no `IF EXISTS` on `DROP`).
  - Update `packages/db/src/server/golive-drafts-migration.test.ts` to combine `0067` + `0090` + `0113` columns and check constraints and add a `describe("0113_golive_topdown_thesis migration", ...)` block.
- **`packages/db/src/server/golive-drafts.ts`:**
  - Add `topDownThesis: GoLiveTopDownThesisValue | null` to `GoLiveDraftRecord` and `draftOf`.
  - Add required `topDownThesis: Readonly<GoLiveTopDownThesisValue>` to `GoLiveDraftCandidateInput`.
  - Add `storedTopDownThesis(thesis)` defensive 4-key clone used by `draftValues` and `storeWanted`.
  - Add `topDownThesis: goLiveDrafts.topDownThesis` to `storeWanted`'s `.select(...)` and `.update().set(...)`.
  - Add field-by-field `sameTopDownThesis(a: GoLiveTopDownThesisValue | null, b: Readonly<GoLiveTopDownThesisValue>)` (checking `a !== null`, all 4 field strings, and `Object.keys(a).length === 4` — never `JSON.stringify`, because Postgres `jsonb` reorders keys) and call it in `needsRefresh` so thesis updates bump `revision` while identical reruns stay `unchanged`. Keep `topDownThesis` out of `goLiveEntryDraftId`.
- **`packages/api/src/server/golive-drafts-sizing.ts` and `packages/api/src/server/golive-drafts.ts`:**
  - Extend `GoLiveNotApprovableInput["draft"]` with `kind: GoLiveDraftOutput["kind"]` and `topDownThesis: GoLiveDraftOutput["topDownThesis"]`.
  - In `notApprovableReasons`, after `"DRAFT_EXPIRED"`, call `validateTopDownThesis({ kind: draft.kind, topDownThesis: draft.topDownThesis })` and push `"MISSING_TOP_DOWN_THESIS"` when `!result.ok` (matching `GOLIVE_NOT_APPROVABLE_VALUES` order; closing `kind === "exit"` drafts are exempt).
  - In `packages/api/src/server/golive-drafts.ts`, add `topDownThesisProblem(records)` inside `draftsProblem(records)` so corrupt non-null stored JSONB fails loud with a named `STORAGE_ERROR` (consistent with `strikesProblem` and `approvedOrderProblem`), while SQL `NULL` (legacy pre-migration rows and exit drafts) passes into `viewsOf` and `notApprovableReasons`.

### 3. Python Generator (`services/research/golive/generator.py`)

- Update `_candidate(...)` and its call site in `generate(...)` to pass `plan` and `sleeve`.
- Add `TOP_DOWN_THESIS_KEYS`, `TOP_DOWN_THESIS_MAX_CHARS = 1000`, and `top_down_thesis(plan, sleeve, trade, definition, data, last_day, facts)` (all exported in `__all__`).
- Keep every answer strictly truthful to offline generator data (`plan`, `sleeve`, `trade`, `definition`, `data`, and already-computed `signal_facts` / `strike_input_facts`), using safe `.get()` fallbacks and finite guards, never reading unchecked series or synthetic `pending` bars beyond `last_day`:
  - `macroTopDown`: actual implied-volatility index (`IV_INDEX[symbol]`) and rate (`IRX`) prints on/before `last_day` plus any macro/regime filter facts present in `definition`.
  - `portfolioVolatilityTarget`: `sleeve["budgetPct"]`, `plan["limits"]` (`positionRiskPct`, `nameRiskCapPct`, `openRiskCapPct`, `maxPositions`), defined-risk options structure, DTE range, delta, and width sigma (omitting inapplicable 6% LEAPS wording for short-dated verticals).
  - `ideaDriver`: bounded summary of entry conditions, filters, selection rank, and strike inputs, explicitly noting that live JEV sentiment and gamma/net-drift options flow are evaluated server-side in Vertex `preCheck`.
  - `systematicProcess`: exact plan (`id` + `version`), sleeve (`key`, `runKey`, `definitionVariant`), and signal date confirming systematic backtest origin (anti-tip check).
- Add deterministic `_clamp_utf16(text, max_units=1000)` helper guaranteeing non-empty trimmed text with UTF-16 code-unit length `<= 1000` (matching JS/Zod `.max(1000)`).
- Update `check_candidate(...)` to reject missing, non-`Mapping`, extra/missing-key, non-`str`, blank, or `> 1000` UTF-16 unit values with `UnsafeOutputError`.

### 4. Portal UI (`apps/web/src/components/portal/golive-draft-queue-model.ts` & `golive-draft-queue.tsx`)

- In `golive-draft-queue-model.ts`:
  - Add `MISSING_TOP_DOWN_THESIS: "The top-down pre-trade thesis is missing or incomplete"` to `NOT_APPROVABLE_WORDS` (compatible with `lowerFirst` inline error formatting).
  - Define `TOP_DOWN_THESIS_STEPS` (steps 1..4, macro first) with display labels and prompts.
  - Add `topDownThesisView(draft)`: returns `"exempt"` unconditionally when `draft.kind === "exit"`, `"complete"` with ordered steps 1..4 when `validateTopDownThesis` succeeds, or `"missing"` otherwise (safely handling `null` or `undefined` from older servers).
  - Add `topDownThesis?: GoLiveDraftOutput["topDownThesis"]` to `GoLiveApproveFacts` and enforce `topDownThesisView(draft).status === "missing" && !listed("MISSING_TOP_DOWN_THESIS")` inside `approveBlockers` so Approve is never enabled alongside a missing-thesis notice and `lateEntryOnlyBlocker` returns `false` when a late entry lacks a thesis.
- In `golive-draft-queue.tsx`:
  - Render a full-width `<section>` (with `<h5>` heading, `data-golive-topdown-thesis={thesis.status}`) inside `DraftRow` alongside Entry/Exit rules and Signal facts, using an ordered `<ol>` with `data-thesis-step="1".."4"` so Macro Top-Down Context renders first and is never cramped inside the 3-column `<dl>`.
  - Update `DecisionDialog` `<DialogContent>` to `max-w-lg max-h-[85vh] overflow-y-auto` and render a bounded scrollable thesis summary (`data-golive-dialog-topdown-thesis=""`, `max-h-48 overflow-y-auto`) when `type === "approve"` and `thesis.status === "complete"`.

## Risks, Cutover Order, and Rollback

- **Off-hours cutover sequence (strict schema compatibility):** Because `GoLiveDraftCandidateSchema` is `.strict()` and `vertex-web` deploys separately from the rig generator timer (`vertex-golive-drafts.service`), deploy outside market hours in exact order: (1) apply `0113_golive_topdown_thesis.sql` to Postgres, (2) deploy `vertex-web` via `infra/quant-vps/web/restart-when-idle.sh`, (3) update the rig checkout and verify `bun run vertex:golive:collect --dry-run` before the next scheduled collect timer.
- **Legacy stored rows:** Pre-migration rows have `top_down_thesis = null`. Unapproved legacy opening drafts surface `MISSING_TOP_DOWN_THESIS` until refreshed by the next generator run; already-approved legacy drafts remain readable and grandfathered on `"Send approved order"`.
- **Rollback:** Revert the merge commit (`git revert -m 1 <merge-sha>`). `packages/db/rollback/0113_golive_topdown_thesis.down.sql` refuses to drop `top_down_thesis` if any row holds non-null thesis data.

## Detailed Implementation Plan

| Action | File | Purpose |
| --- | --- | --- |
| Create | `packages/api/src/contracts/top-down-thesis.ts` | Canonical 4-part macro-first schema, keys, and `validateTopDownThesis` |
| Modify | `packages/api/src/contracts/golive-drafts.ts` | Add `MISSING_TOP_DOWN_THESIS`, require `topDownThesis` on candidates, expose nullable `topDownThesis` on drafts |
| Modify | `packages/api/src/index.ts` | Export `contracts/top-down-thesis.ts` |
| Modify | `packages/api/openapi.json` | Regenerate OpenAPI spec via `bun run openapi:generate` |
| Modify | `packages/db/src/schema/golive.ts` | Add `GOLIVE_TOP_DOWN_THESIS_KEYS`, `GoLiveTopDownThesisValue`, `top_down_thesis` column, and check constraint |
| Modify | `apps/web/src/lab/fixtures/automation.ts` | Add `topDownThesis` fixture to `LAB_GOLIVE_QUEUE` |
| Create | `packages/db/migrations/0113_golive_topdown_thesis.sql` | Drizzle migration (+ snapshot and `_journal.json` update) |
| Create | `packages/db/rollback/0113_golive_topdown_thesis.down.sql` | Guarded down migration script |
| Modify | `packages/db/src/server/golive-drafts.ts` | Persist, select, diff (`sameTopDownThesis`), clone, and refresh `topDownThesis` |
| Modify | `packages/api/src/server/golive-drafts-sizing.ts` | Enforce `MISSING_TOP_DOWN_THESIS` on opening drafts; exempt `kind === "exit"` |
| Modify | `packages/api/src/server/golive-drafts.ts` | Fail-loud `topDownThesisProblem` in `draftsProblem`; pass `kind` + `topDownThesis` into `notApprovableReasons` |
| Modify | `services/research/golive/generator.py` | Generate truthful offline 4-part `topDownThesis`, UTF-16 clamping, and `check_candidate` validation |
| Modify | `apps/web/src/components/portal/golive-draft-queue-model.ts` | Add `MISSING_TOP_DOWN_THESIS` copy, `TOP_DOWN_THESIS_STEPS`, `topDownThesisView`, and `approveBlockers` guard |
| Modify | `apps/web/src/components/portal/golive-draft-queue.tsx` | Full-width macro-first `<section>` in `DraftRow` and scrollable Approve dialog summary |
| Modify | `docs/vertex-rebuild/golive-draft-queue.md` | Document `topDownThesis`, `MISSING_TOP_DOWN_THESIS`, and closing-order exemption |
| Create/Modify | `packages/api/src/top-down-thesis.test.ts`, existing `golive` API/DB/migration/collect/UI/Python tests | Update fixtures and add full pass/missing/blank/corrupt/closing-exempt tests with 100% TS coverage |
