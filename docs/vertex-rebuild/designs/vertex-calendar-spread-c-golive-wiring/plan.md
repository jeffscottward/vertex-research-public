# Plan: Wire `lib/long-calendar-spread-c` (and Evaluate `qj/W07`) for Paper/Forward Go-Live Promotion

![Before vs after: wiring lib/long-calendar-spread-c into paper Go-Live draft pipeline and excluding qj/W07](./before-after.svg)

- **Card:** `vertex-calendar-spread-c-golive-wiring`
- **Owner decision:** 2026-12-15, owner Discord message (private) ("Do the fixes")
- **Prerequisites (verified merged on `origin/vertex/rebuild-darkfactory-20260921`):**
  - `vertex-dsr-neff-calibration` (PR #626, merge `50986577ab`)
  - `vertex-golive-gate-deadlock-fix` (PR #627, merge `39ea691c40`)
- **Review record:** [goldfish_review_report.md](./goldfish_review_report.md) (consolidated review across `egm-zoom-out`, `egm-design`, `egm-implementation-readiness`, `egm-codebase-details`; Auto accept applied for 15 `PROPOSE FIX` findings, 1 `CONTEST` recorded, 0 `ESCALATE`)
- **Requirement class:** Core Go-Live draft pipeline and paper-order extension (two-expiry defined-risk calendar spreads for paper/forward promotion; schema migration `0117_golive_calendar_spread`). No live trading arming, no live order submission, no shares.

## 1. Candidate Evaluation: `qj/W07` vs `lib/long-calendar-spread-c`

| Candidate | Structure & Universe | Backtest Evidence | `N_eff` DSR (`>= 0.95` bar) | Cost Drag | Decision |
| --- | --- | --- | --- | --- | --- |
| `lib/long-calendar-spread-c` | `callCalendar` on `SPY` (near 100d / min 80d, far 200d / min 160d, near-leg 0.30 delta, `maxTermRatio <= 1.10`, max loss = debit) | Sharpe `+0.545`, OOS `+1.233`, MaxDD `-7.3%`, MC P(profit) `99%`, 71 trades, passes Lower Bar in all 3 cost models | `0.0037` at `N_eff = 40.66` (111-trial sweep variance); promoted on Owner's Lower Bar | Low turnover (71 trades / 18 yrs); positive in study (`+0.41`), measured (`+0.85`), and commission-only (`+0.52`) | **Wire into paper/forward Go-Live promotion** |
| `qj/W07` | 15m intraday verticals on `SPY`/`QQQ`/`IWM` | Sharpe `+0.788`, OOS `+1.083`, MaxDD `-14.3%`, MC P(profit) `100%`, 3,737 trades | **FAIL:** `0.3424` at joint `N_eff = 44.23`; `0.9324` even at intraday-only `N_eff = 4.44` (critical `N_eff* = 3.87`) | **FAIL:** `+257%` costs on `+384%` gross P&L (~67% of gross edge consumed by execution friction) | **Exclude** — fails both `N_eff` DSR and cost-drag gates |

## 2. Hard Safety & Deployment Boundaries

1. **Zero live execution for calendars (two independent code gates):**
   - `packages/api/src/server/golive-send-gate.ts` refuses live Go-Live sends for `callCalendar`/`putCalendar` by name (`CALENDAR_NOT_ON_SEND_PATH`).
   - `packages/api/src/server/vertex-orders.ts` (`reviewCombo`) refuses opening `"debit-calendar"` combos on the live `vertexOrders` path (including when `goLiveDraftId` is omitted), while `evaluateFinalOrderGate` (dry pre-check) and isolated `paper-orders.ts` (`paperOrders.comboPreview`/`comboSubmit`) allow defined-risk `"debit-calendar"`.
2. **Singleton `golive_plans` protection (never retire live `funded-lower-bar-pie`):**
   - `golive_plans_in_force_idx` allows at most one `proposed`/`approved` plan per Postgres database.
   - `calendar-spread-c-paper` is a **paper-only proposed plan** (`status: "proposed"`, `approvalBasis: null`). `scripts/golive/seed-plan.ts` enforces a hard guard refusing `--write` of any paper-only plan over an existing `approved` plan in force (even when `--replace-approved` is supplied), so it can only target an isolated paper/staging DB or dry-run print.
3. **Standing trading rules unchanged:**
   - No shares ever (owner 2026-12-10); defined-risk options only; 2% max-loss gate unchanged.
   - Reverse/short calendars (`buy.expiry < sell.expiry`) are undefined risk and rejected in DB CHECK, Zod contract, sizing, final order gate, and Python generator.
   - No runtime JSON data files (`AGENTS.md` rule 13); 100% test coverage on all new and touched TypeScript files.

## 3. Architecture & Exact Changes

### 3.1 Database Schema & Migration (`packages/db`)

- **`packages/db/src/schema/golive.ts`:**
  - Add `"callCalendar"` and `"putCalendar"` to `GOLIVE_STRUCTURES`.
  - Extend `GoLivePlanSleeveValue` with optional `farDteTarget?: number | undefined`, `farDteMin?: number | undefined`, `maxTermRatio?: number | undefined` (compatible with `exactOptionalPropertyTypes: true`).
  - Add nullable `farExpiry: text("far_expiry")` (`YYYYMMDD`) to `goLiveDrafts`.
  - Update `golive_drafts_fields_check` with explicit NULL handling (no 3-valued SQL ambiguity):
    - Include `'callCalendar'`, `'putCalendar'` in `structure`.
    - Strike check: `short_strike is null or (short_strike > 0 and short_strike < 'Infinity'::double precision and ((structure in ('callCalendar', 'putCalendar') and long_strike = short_strike) or (structure not in ('callCalendar', 'putCalendar') and long_strike <> short_strike)))`.
  - Add `golive_drafts_far_expiry_check`: `(("structure" in ('callCalendar', 'putCalendar')) = ("far_expiry" is not null)) and ("far_expiry" is null or ("far_expiry" ~ '^[0-9]{8}$' and "far_expiry" > "expiry"))`.
- **Migration `0117_golive_calendar_spread.sql`** + Drizzle snapshot + journal + guarded rollback `packages/db/rollback/0117_golive_calendar_spread.down.sql`:
  - Rollback locks both `golive_drafts` and `golive_plans`, raises an exception if any `golive_drafts` row has `structure IN ('callCalendar', 'putCalendar')` or `far_expiry IS NOT NULL` OR any `golive_plans` row has a sleeve with `s->>'structure' IN ('callCalendar', 'putCalendar')`, restores `0090`'s exact `golive_drafts_fields_check`, and drops `golive_drafts_far_expiry_check` + `far_expiry`. Never cascades.
- **`packages/db/src/server/golive-drafts.ts`:**
  - Add `farExpiry: string | null` on `GoLiveDraftRecord` and `farExpiry?: string | null | undefined` on `GoLiveDraftCandidateInput`.
  - `goLiveEntryDraftId`: append `|${candidate.farExpiry}` ONLY when `candidate.farExpiry != null`, preserving byte-identical IDs for all vertical and single-leg drafts.
  - Normalize `farExpiry: candidate.farExpiry ?? null` in `draftValues`; return `row.farExpiry` in `draftOf`.
- **Tests:** Update `golive-drafts-migration.test.ts` (read `0117_golive_calendar_spread.sql` for added columns, constraints, `GOLIVE_STRUCTURES`, plus new `describe("0117_golive_calendar_spread migration")` testing forward SQL and dual-table rollback guard) and `golive-drafts.test.ts` (add `farExpiry: null` to existing fixtures + calendar collect/idempotency/deterministic-ID tests).

### 3.2 oRPC Contracts & OpenAPI (`packages/api/src/contracts/`)

- **`golive-drafts.ts`:**
  - Add `"callCalendar"`, `"putCalendar"` to `GOLIVE_STRUCTURE_VALUES`; export `GOLIVE_CALENDAR_STRUCTURES`.
  - Exclude `"callCalendar" | "putCalendar"` from `LONG_STRIKE_IS_LOWER`'s key type.
  - Update `goLiveStrikesFitStructure`: single-leg -> `shortStrike === null`; calendar -> `shortStrike !== null && longStrike === shortStrike`; vertical -> `LONG_STRIKE_IS_LOWER`.
  - `GoLivePlanSleeveSchema`: allow `widthSigma: z.number().finite().nonnegative().max(10)`, `farDteMin: z.number().int().positive().max(400).optional()`, `farDteTarget: z.number().int().min(7).max(400).optional()`, `maxTermRatio: z.number().finite().min(0.5).max(3).optional()`. In `.superRefine`: calendar sleeves require `widthSigma === 0`, `dteMin <= 400`, `7 <= dteTarget <= 400`, `farDteMin` and `farDteTarget` set with `dteMin < farDteMin <= farDteTarget` and `dteTarget < farDteTarget`; non-calendar sleeves require `widthSigma > 0` and omit `farDteMin`/`farDteTarget`/`maxTermRatio`.
  - `GoLiveDraftCandidateSchema`: add `farExpiry: ExpirySchema.nullable().optional()`. Scope `longStrike !== shortStrike` check to non-calendars; require `farExpiry != null && farExpiry > expiry && longStrike === shortStrike` for calendars and `farExpiry == null` for non-calendars.
  - `GoLiveDraftSchema`: add `farExpiry: z.string().nullable()`.
- **`vertex-orders.ts` & `paper-orders.ts`:** Add `"debit-calendar"` to `VertexFinalGateSchema.shape.structure` and `PaperSinglePreviewOutputSchema`/`PaperComboPreviewOutputSchema` `structure` enums.
- Regenerate `packages/api/openapi.json` via `bun run openapi:generate`.

### 3.3 Server Sizing, Quotes, Final Gate, Live Guard & Paper Orders (`packages/api/src/server/`)

- **`golive-drafts-sizing.ts`:**
  - Extend `GoLiveSpread` with `farExpiry?: string | null | undefined`.
  - Export pure boolean `goLiveDraftShapeFitsStructure(spread)` verifying both `goLiveStrikesFitStructure` and `farExpiry` ordering (`farExpiry != null && farExpiry > expiry` for calendars; `farExpiry == null` otherwise). Use it in `approvedOrderFitsDraft` (returns `false`, never throws), `assertStrikesFitStructure` (throws), and `strikesProblem`.
  - Extend `strikeWidth(spread: Readonly<{ longStrike: number; shortStrike: number | null; structure?: Structure }>): number` to return `Number.POSITIVE_INFINITY` when `shortStrike === null` or `structure` is in `GOLIVE_CALENDAR_STRUCTURES`.
  - Treat `callCalendar`/`putCalendar` as debit structures (`isDebit = true`, max loss = `limitPrice * 100 * quantity`).
  - `buildCombo`: add `draft.structure === "callCalendar"` to the `"C"` branch; for calendars emit `long` at `draft.farExpiry` (`BUY`) and `short` at `draft.expiry` (`SELL`) at the same strike, `legs: [long, short]`.
  - `exitScheduleOf`: keys off near `draft.expiry` (3 trading days before near expiry for loser close; 15:45 ET on near expiry for winner close) and reverses both legs in `closeOrder`.
- **`golive-drafts.ts`:**
  - `withLiveQuotes`: skip quoting any calendar row whose `farExpiry == null || farExpiry <= expiry`; otherwise quote `long` at `record.farExpiry` and `short` at `record.expiry`.
  - `strikesProblem`: check `goLiveDraftShapeFitsStructure(record)`.
  - Pass `farExpiry: record.farExpiry` in draft views (already spread via `...draft`).
- **`final-order-gate.ts`:**
  - Add `"debit-calendar"` to `StructureKind`.
  - Add `classifyCalendar(first, second, quantity, limitPrice)` for 2-leg `OPT` orders with `first.expiry !== second.expiry`: require `ratio === 1`, same `right` (`C`/`P`), opposite `side`, `buy.strike === sell.strike`, valid calendar dates via `parseExpiry` with `buyDate.getTime() > sellDate.getTime()` (rejects malformed dates and undefined-risk short calendars), and `Number.isFinite(limitPrice) && limitPrice > 0`.
  - Return `{ kind: "debit-calendar", direction: buy.right === "C" ? "bullish" : "bearish", maxLoss: round2(limitPrice * quantity * 100), reasons: [] }` so `BEARISH` JEV or `bearish` SPY net-drift opposes bullish call calendars while `BULLISH`/`NEUTRAL` JEV + non-bearish/non-break-risk SPY net-drift allows them under the unchanged 2% max-loss cap.
- **`golive-send-gate.ts`:** Add `CALENDAR_NOT_ON_SEND_PATH` refusal for `GOLIVE_CALENDAR_STRUCTURES`.
- **`vertex-orders.ts`:** In `reviewCombo` (live order path), refuse opening `"debit-calendar"` combos (even when `goLiveDraftId` is omitted) with an explicit reason stating live calendar combo sends are not enabled yet (paper/forward promotion only). `paper-orders.ts` (`paperOrders.comboPreview`/`comboSubmit`) continues to accept `"debit-calendar"` in isolated paper mode!

### 3.4 Web Exhaustive Maps & Draft Queue Guard (`apps/web/src/components/portal/`)

- **`final-gate-panel.tsx`:** Add `"debit-calendar"` to `STRUCTURE` and `NO_MAX_LOSS_CAUSE`.
- **`golive-draft-queue-model.ts` & tests** (after checking `fm claims` for `vertex-ui-wave3-p1-portal`):
  - Add `callCalendar` and `putCalendar` to `STRUCTURE_WORDS`.
  - Exclude `GOLIVE_CALENDAR_STRUCTURES` in `canSendApproved` so the UI never offers live "Send approved order" for calendars.
  - Format calendar expiries in `strikesText` / `exitScheduleText` (include leg expiry when legs span two expiries) and update `golive-draft-queue-model.test.ts` + fixtures (`farExpiry: null`).

### 3.5 Python Go-Live Generator, Data Loader & Proposed Paper Plan

- **`scripts/golive/plans/calendar-spread-c-paper.ts`** + **`scripts/golive/seed-plan.ts`** + **`seed-plan.test.ts`:**
  - Export `CALENDAR_SPREAD_C_PAPER: GoLivePlanSeed` (`id: "calendar-spread-c-paper"`, `name: "Long calendar spread C (paper promotion)"`, `status: "proposed"`, `approvalBasis: null`, `approvedBy: null`, `ownerMessageUrl: null`, `evidenceUrl: null`, `limits: { maxPositions: 1, nameRiskCapPct: 2, openRiskCapPct: 2, positionRiskPct: 1 }`, sleeve `key: "calendar-spread-c"`, `name: "Long calendar spread C"`, `runKey: "lib/long-calendar-spread-c"`, `definitionVariant: "as_studied"`, `structure: "callCalendar"`, `symbols: ["SPY"]`, `dteTarget: 100`, `dteMin: 80`, `farDteTarget: 200`, `farDteMin: 160`, `anchorDelta: 0.3`, `widthSigma: 0`, `maxTermRatio: 1.1`, `budgetPct: 1`, `definitionNote: "SPY 100/200-day 0.30-delta long call calendar spread (lib/long-calendar-spread-c, far IV <= 1.10x near IV, owner standing exit rule); paper/forward promotion only."`).
  - Register in `GOLIVE_PLAN_DOCUMENTS` and `PAPER_ONLY_PLAN_IDS` in `seed-plan.ts`; refuse `--write` of any paper-only plan if an `approved` plan is in force (even with `--replace-approved`). Update `GOLIVE_SEED_PLAN_USAGE` and `seed-plan.test.ts`.
- **`research/backtests/qc-ports/fetch_data.py`:** Fetch optional `OPTIONAL_TERM_INDICES = {"VIX6M": "^VIX6M"}` AFTER core files are written (non-fatal warning on Yahoo failure so live `funded-lower-bar-pie` refreshes never abort; Yahoo-only fallback in `SOURCES.json` is expected).
- **`services/research/strategies/qc_ports/portfolio.py` (`dataset_from_dir`):** After `load_context(root=root)`, load optional `IV_TERM` files (`VIX6M.csv`) via `load_series(index_id, root)` when `index_id not in series and (root / f"{index_id}.csv").is_file()` (keeps `data.SERIES_IDS` unchanged).
- **`services/research/golive/tested_gaps.py`:** Pin `"VIX6M"` verified through `PINNED_THROUGH` (`2026-11-11`), preserving exact `pin.module_text` output.
- **`services/research/golive/generator.py`:**
  - Add `CALENDAR_FORM_RUNS = {"lib/long-calendar-spread-c": ("C", "2008-01-02")}` (YAGNI: Config C only).
  - In `build_definition`, for `runKey in CALENDAR_FORM_RUNS` under `as_studied`, return synthetic definition dict `{"name": form.name, "options": copy.deepcopy(block), "portfolio": {"symbols": list(form.symbols), "policy": "flat", "cadence": "daily"}, "calendarFormKey": run_key}` and `start`.
  - `check_sleeve`: branch on `options["structure"] in CALENDARS` using `parse_calendar`; validate `structure`, `symbols`, `dteTarget`, `dteMin`, `farDteTarget`, `farDteMin`, `anchorDelta` (`strike_delta`), `widthSigma == 0`, and `maxTermRatio` (`max_term_ratio`).
  - `required_series`: for calendar definitions, require `IV_INDEX[symbol]`, every index in `IV_TERM[symbol]` (`VIX3M`, `VIX6M`), and `RATE_SERIES` (`IRX`) — fails closed via `check_series` and `check_history` on missing/stale `VIX6M`.
  - `model_trades`: for definitions with `calendarFormKey`, price via `forms.form_trades(calendar_form(config), inputs, markets, start=start)` (exact backtest engine with `owner_exit`), then combine via `al.combine`.
  - `generate` calendar entry-window refresh: when an open calendar trade (`entry_date <= last_day < exit_date`, not exit day, no native `signal_today`) exists, price a fresh 100/200 calendar at `last_day` via `build_book` on `pending` (enforcing Rule 4 `maxTermRatio <= 1.10`) and check `not forms.degenerate(refreshed, spot)`:
    - Eligible -> emit refreshed `signal_today` candidate with dedicated calendar-refresh facts.
    - Skipped or degenerate -> drop if `trading_day >= loser_close_day(trade.expiry)`, else keep original as `model_holds_account_does_not` with skip reason fact.
  - `price_candidate`: resolve right via `CALENDARS` for calendars; when `trade.far_expiry is not None`, if either near or far expiry falls outside `stored_dte_range()` (`30..75` days, true for 100/200 DTE), keep model strike with `quote = None` and explicit facts; check both expiries in `_is_today_only_dte_boundary`.
  - `strike_input_facts`, `signal_facts`, `top_down_thesis`, `check_candidate`: verify and report `VIX3M`/`VIX6M` against `market.iv_term`, report interpolated `far_leg.atm / near_leg.atm` vs `maxTermRatio`, format `top_down_thesis` with near/far DTEs and `maxTermRatio` (never `width 0 sigma`), emit `"farExpiry": trade.far_expiry.replace("-", "")` ONLY on calendar candidates (omitting `"farExpiry"` on non-calendars to keep `CANDIDATE_KEYS` backward compatible), and validate `farExpiry > expiry > trading_day` and `longStrike == shortStrike > 0`.

## 4. Risks, Preconditions & Mitigations

| Risk / Precondition | Mitigation |
| --- | --- |
| Live order path accidentally submits a calendar spread | Dual code guard: `CALENDAR_NOT_ON_SEND_PATH` in `golive-send-gate.ts` AND explicit opening `"debit-calendar"` refusal in `vertex-orders.ts` (`reviewCombo`), plus UI `canSendApproved` exclusion. |
| Seeding `calendar-spread-c-paper` retires live `funded-lower-bar-pie` | Hard `PAPER_ONLY_PLAN_IDS` guard in `seed-plan.ts` refuses overwriting an approved plan even with `--replace-approved`. |
| Yahoo `^VIX6M` outage breaks live `funded-lower-bar-pie` refresh | `VIX6M` fetched as optional non-fatal term index after core files; `generator.py` still fails closed for calendar sleeves. |
| Precondition before any future live promotion: `golive-send-caps.ts` (`heldRiskCents`) pairs legs only within `[symbol, expiry, right]` and `option-chain/snapshot.py` stores `30..75` DTE only | Documented here; out of scope for paper/forward promotion. Before live promotion, extend `heldRiskCents` for cross-expiry same-strike long calendars and extend `option-chain/snapshot.py` to capture SPY 80–220 DTE chains. |

## 5. Acceptance Check

1. End-to-end Python + TypeScript tests prove `lib/long-calendar-spread-c` generates valid `callCalendar` Go-Live draft candidates (`farExpiry > expiry`, `longStrike == shortStrike`, `topDownThesis`, `VIX6M` fail-closed), persists via `goLiveDrafts.collect`, sizes under 1%/2% plan caps, passes `evaluateFinalOrderGate` (`kind: "debit-calendar"`, `direction: "bullish"`, `decision: "allow"` with fresh JEV + SPY GEX/net-drift; denied on `BEARISH` JEV, `bearish` net drift, `break-risk`, short calendar, or `> 2%` loss), passes `paperOrders.comboPreview`/`comboSubmit`, and fails closed on both `golive-send-gate.ts` (`CALENDAR_NOT_ON_SEND_PATH`) and direct `vertexOrders.comboPreview`/`comboSubmit`.
2. `qj/W07` exclusion is documented with verified `N_eff` DSR (`0.3424` joint / `0.9324` intra-only `< 0.95`) and cost drag (`+257%` on `+384%` gross).
3. `bun run verify:prepush`, Python pytest suites (`test_golive_generator.py`, `test_qc_ports_*`), fresh-context HEAD review (0 open findings), and hosted PR `ci-gate` pass; PR merged via `scripts/merge-pr`.
