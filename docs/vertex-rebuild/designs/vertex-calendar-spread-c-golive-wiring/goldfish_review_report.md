# Goldfish Annotated Review Report

- **Target document:** `docs/vertex-rebuild/designs/vertex-calendar-spread-c-golive-wiring/plan.md`
- **Review mode:** Consolidated report with all review rubrics (`egm-zoom-out`, `egm-design`, `egm-implementation-readiness`, `egm-codebase-details`), per standing EGM review-mode rule.
- **Resolution gate:** Auto accept applied per standing EGM resolve rule (every `PROPOSE FIX` applied to `plan.md`; `CONTEST` and `DECLINE` items recorded below; `0` `ESCALATE` items).
- **Summary counts:** `15` `PROPOSE FIX` applied, `1` `CONTEST` recorded, `0` `DECLINE`, `0` `ESCALATE`.

## Prioritized Findings & Resolutions

### [Issue 1] `[egm-zoom-out, egm-design, egm-implementation-readiness]` - Severity: Blocker

- **Finding:** Allowing `"debit-calendar"` in `final-order-gate.ts` opens direct live IBKR combo sends on `vertexOrders.comboPreview`/`comboSubmit` when `goLiveDraftId` is omitted, because `golive-send-gate.ts` only runs when `goLiveDraftId` is supplied and `evaluateOpeningCombo` does not check equal expiries.
- ***AI Suggestion:*** **PROPOSE FIX**
- **Resolution:** Add an explicit refusal of opening `"debit-calendar"` / mixed-expiry combos in `packages/api/src/server/vertex-orders.ts` (`reviewCombo`) while keeping `"debit-calendar"` allowed in `evaluateFinalOrderGate` (dry pre-check) and isolated `paper-orders.ts`. Add a regression test in `packages/api/src/vertex-orders.test.ts`.

### [Issue 2] `[egm-zoom-out, egm-design]` - Severity: Blocker

- **Finding:** `golive_plans_in_force_idx` allows at most one `proposed`/`approved` plan globally. Seeding `calendar-spread-c-paper` into the production DB would retire `funded-lower-bar-pie` if `--replace-approved` were passed, violating §2.
- ***AI Suggestion:*** **PROPOSE FIX**
- **Resolution:** Explicitly scope `calendar-spread-c-paper` as a paper-only plan (`paperOnly` guard in `scripts/golive/seed-plan.ts`): refuse `--write` of `calendar-spread-c-paper` whenever an `approved` plan is in force (even if `--replace-approved` is passed), so it can only be written to an isolated paper/staging DB or dry-run printed. Document that multi-plan live/paper coexistence on one DB is out of scope.

### [Issue 3] `[egm-codebase-details, egm-implementation-readiness]` - Severity: Blocker

- **Finding:** `buildCombo` in `golive-drafts-sizing.ts` only checks `callDebitVertical | callCreditVertical | longCall` for `"C"`, silently emitting `"P"` for `callCalendar`.
- ***AI Suggestion:*** **PROPOSE FIX**
- **Resolution:** Add `draft.structure === "callCalendar"` to the `"C"` branch in `buildCombo` and test both `callCalendar` (`"C"`) and `putCalendar` (`"P"`).

### [Issue 4] `[egm-codebase-details, egm-zoom-out, egm-design, egm-implementation-readiness]` - Severity: Blocker

- **Finding:** `strikeWidth` in `golive-drafts-sizing.ts` currently takes `{ longStrike, shortStrike }` and returns `Math.abs(longStrike - shortStrike)` (`0` for calendars), breaking `limitFromQuote` and `approvedOrderFitsDraft`.
- ***AI Suggestion:*** **PROPOSE FIX**
- **Resolution:** Extend `strikeWidth` to `Readonly<{ longStrike: number; shortStrike: number | null; structure?: Structure }>` returning `Number.POSITIVE_INFINITY` when `shortStrike === null` or `structure` is in `GOLIVE_CALENDAR_STRUCTURES`.

### [Issue 5] `[egm-codebase-details, egm-implementation-readiness]` - Severity: Blocker

- **Finding:** `LONG_STRIKE_IS_LOWER` in `contracts/golive-drafts.ts` fails `tsc` unless `"callCalendar" | "putCalendar"` are excluded; `GoLiveDraftCandidateSchema` has an unconditional `longStrike !== shortStrike` refine; `exactOptionalPropertyTypes: true` rejects `prop?: T` for Zod `.optional()` inputs unless `| undefined` is included.
- ***AI Suggestion:*** **PROPOSE FIX**
- **Resolution:** Exclude `"callCalendar" | "putCalendar"` from `LONG_STRIKE_IS_LOWER`; scope `longStrike !== shortStrike` to non-calendars; type optional DB/API fields with `| undefined` and normalize `farExpiry: candidate.farExpiry ?? null` in `draftValues`; align calendar sleeve DTE bounds (`7..400` target, `1..400` min) with `book.py`.

### [Issue 6] `[egm-design, egm-implementation-readiness, egm-zoom-out]` - Severity: Blocker

- **Finding:** `forms_other.calendar_form("C")` returns a `Form` dataclass, not a DSL dict; 7+ functions in `generator.py` expect `definition["portfolio"]["symbols"]`, `pf.run_legs`, `parse_options`, `STRUCTURES[trade.structure]`, `forms.degenerate`, and `_is_today_only_dte_boundary`. Also Configs A/B and unreachable in-range dual-chain snapping are speculative YAGNI.
- ***AI Suggestion:*** **PROPOSE FIX**
- **Resolution:** Scope `CALENDAR_FORM_RUNS` to `lib/long-calendar-spread-c` only (drop Configs A/B). Define the exact synthetic `definition` dict returned by `build_definition` (`name`, `options`, `portfolio: {symbols: ["SPY"], policy: "flat", cadence: "daily"}`, `calendarFormKey: "lib/long-calendar-spread-c"`). Branch explicitly in `check_sleeve`, `required_series`, `model_trades`, `signal_facts`, `strike_input_facts`, `top_down_thesis`, `price_candidate` (using `CALENDARS` for right), `check_candidate`, `_is_today_only_dte_boundary`, and `generate` (with `not forms.degenerate(...)`). Omit `"farExpiry"` on non-calendar candidates so existing `CANDIDATE_KEYS` stay unchanged.

### [Issue 7] `[egm-codebase-details, egm-design, egm-implementation-readiness]` - Severity: Blocker

- **Finding:** `golive_drafts_fields_check` must handle `short_strike IS NULL` explicitly without relying on SQL 3-valued logic; `0117` rollback must guard both `golive_drafts` AND `golive_plans` JSONB sleeves; `golive-drafts-migration.test.ts` reads only `0067`/`0090`/`0113` and asserts `GOLIVE_STRUCTURES` against `0090`.
- ***AI Suggestion:*** **PROPOSE FIX**
- **Resolution:** Write explicit SQL `short_strike IS NULL OR (...)` in `golive_drafts_fields_check`; lock and guard both `golive_drafts` and `golive_plans` in `0117_golive_calendar_spread.down.sql`; update `golive-drafts-migration.test.ts` for `0117`.

### [Issue 8] `[egm-design]` - Severity: Major

- **Finding:** `direction: null` on `"debit-calendar"` in `final-order-gate.ts` disables JEV and net-drift directional opposition checks for the bullish 0.30-delta OTM call calendar `lib/long-calendar-spread-c`.
- ***AI Suggestion:*** **PROPOSE FIX**
- **Resolution:** Map `callCalendar` (`right === "C"`) -> `direction: "bullish"` and `putCalendar` (`right === "P"`) -> `direction: "bearish"` in `classifyCalendar`, so `BEARISH` JEV or `bearish` SPY net drift denies a bullish call calendar.

### [Issue 9] `[egm-design, egm-implementation-readiness]` - Severity: Major

- **Finding:** `classifyCalendar` lacks `Number.isFinite(limitPrice)` and real calendar date validation (`parseExpiry`), which matters because `paper-orders.ts` calls `classifyStructure` directly.
- ***AI Suggestion:*** **PROPOSE FIX**
- **Resolution:** Enforce `Number.isFinite(limitPrice) && limitPrice > 0` and validate both expiries with `parseExpiry` (`buyDate > sellDate`) inside `classifyCalendar`.

### [Issue 10] `[egm-design, egm-implementation-readiness]` - Severity: Major

- **Finding:** `approvedOrderFitsDraft` would throw on bad `farExpiry` instead of returning `false`, and `withLiveQuotes` runs in `load()` before `storedProblem` (`strikesProblem`).
- ***AI Suggestion:*** **PROPOSE FIX**
- **Resolution:** Extract pure boolean `goLiveDraftShapeFitsStructure(spread)` used by `approvedOrderFitsDraft` (`false`), `assertStrikesFitStructure` (throw), and `strikesProblem` (error string). Skip live-quoting any calendar row with invalid/missing `farExpiry` in `withLiveQuotes`.

### [Issue 11] `[egm-design, egm-implementation-readiness, egm-codebase-details]` - Severity: Major

- **Finding:** In `apps/web`, `canSendApproved` only checks `legs.length >= 2` (exposing live Send for 2-leg calendars), `DraftRow` / `exitScheduleText` hide `farExpiry`, and `golive-draft-queue-model.test.ts` snapshots `STRUCTURE_WORDS`.
- ***AI Suggestion:*** **PROPOSE FIX**
- **Resolution:** Exclude `GOLIVE_CALENDAR_STRUCTURES` in `canSendApproved`; show `farExpiry` in calendar wording (`strikesText` / `exitScheduleText` / `expiryDate` display) and update `golive-draft-queue-model.test.ts`. Respect `fm claims` before editing `apps/web/src/components/portal/golive-draft-queue*`.

### [Issue 12] `[egm-design, egm-implementation-readiness, egm-zoom-out]` - Severity: Major

- **Finding:** Adding Yahoo-only `VIX6M` to mandatory `YAHOO_INDICES` in `qc-ports/fetch_data.py` would abort live `funded-lower-bar-pie` refreshes on a Yahoo `^VIX6M` outage; `tested_gaps.py` is pinned through `2026-11-11` (not `2026-11-10`).
- ***AI Suggestion:*** **PROPOSE FIX**
- **Resolution:** Fetch `VIX6M` as an optional non-fatal term index AFTER core `qc-ports/fetch_data.py` files succeed (so live `funded-lower-bar-pie` refreshes never abort on a `^VIX6M` hiccup, while `generator.py` still fails closed with `StaleDataError` for calendar sleeves). Verify `VIX6M` through `2026-11-11` and preserve exact `pin.module_text` output in `tested_gaps.py`.

### [Issue 13] `[egm-implementation-readiness, egm-design]` - Severity: Major

- **Finding:** `calendar-spread-c-paper.ts` plan spec missed required `GoLivePlanSeedSchema` fields (`name`, `definitionNote`, null approval fields) and `seed-plan.test.ts` exact equality check; `top_down_thesis` would print `width 0 sigma` for calendars.
- ***AI Suggestion:*** **PROPOSE FIX**
- **Resolution:** Specify all required fields for `CALENDAR_SPREAD_C_PAPER`, update `seed-plan.test.ts` and `GOLIVE_SEED_PLAN_USAGE`, and format `top_down_thesis` for calendar sleeves with near/far DTEs and `maxTermRatio` (no `width 0 sigma`).

### [Issue 14] `[egm-design]` - Severity: Major

- **Finding:** `golive-send-caps.ts` (`heldRiskCents`) pairs option legs strictly within `[symbol, expiry, right]`, so a held calendar on SPY would trigger `UNDEFINED_RISK_HELD`; 100/200 DTE model strikes are outside the 30–75 DTE Yahoo chain store.
- ***AI Suggestion:*** **PROPOSE FIX**
- **Resolution:** Document both explicitly in §4 Risks as hard preconditions for any future live promotion (this card is paper/forward promotion only; live sends remain blocked by `CALENDAR_NOT_ON_SEND_PATH` and `vertex-orders.ts`).

### [Issue 15] `[egm-implementation-readiness, egm-design]` - Severity: Nit

- **Finding:** Existing TS test fixtures need `farExpiry: null`; `dataset_from_dir` must load optional `IV_TERM` files via `load_series` directly (bypassing `load_context` `SERIES_IDS` allowlist); `fetch_data.py` Yahoo-only fallback for `^VIX6M` is expected.
- ***AI Suggestion:*** **PROPOSE FIX**
- **Resolution:** Include all three details explicitly in §3.1–§3.5.

### [Issue 16] `[egm-zoom-out]` - Severity: Major

- **Finding:** Consider skipping `golive_drafts` wiring entirely and wiring only `paperOrders` without migration `0117`.
- ***AI Suggestion:*** **CONTEST**
- **Evidence:** The task file (`vertex-calendar-spread-c-golive-wiring-task.md`) explicitly mandates: *"Wire `lib/long-calendar-spread-c` into paper/forward Go-Live draft generation with unit/integration tests proving all validation and draft gates pass in paper mode"* and *"Acceptance check: `lib/long-calendar-spread-c` is wired into paper/forward Go-Live draft generation and passes all validation/draft gates in tests."* Skipping Go-Live draft generation (`generator.py` -> `goLiveDrafts` -> `final-order-gate.ts`) would fail the explicit acceptance criteria. We therefore keep Go-Live draft wiring AND also wire `paperOrders` combo preview/submit (while keeping live `vertexOrders` and `golive-send-gate.ts` strictly fail-closed and cutting all YAGNI items like Configs A/B).
