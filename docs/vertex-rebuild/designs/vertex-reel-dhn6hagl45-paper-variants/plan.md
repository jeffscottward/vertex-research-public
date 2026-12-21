# Plan: Wire `vertex-reel-dhn6hagl45` SPX 0DTE Paper-Test Variants and Parallel Optimization Loop

![Before and after architecture: wiring SPX 0DTE Variant A (MRR2 <= 0.75 and 0.90, 16:00 ET cash settlement), Variant B (Edge 2 standalone, 15:45 ET exit), and parallel paper optimization loop with PAPER_ONLY_PLAN_IDS and fail-closed live-send guards](./before-after.svg)

Tracker card: `vertex-reel-dhn6hagl45-paper-variants`
Target branch: `origin/vertex/rebuild-darkfactory-20260921`
Owner decision: paper-only parallel variant testing (owner Discord message (private), 2026-12-21)

## 1. Goal and Scope

Wire both approved SPX 0DTE paper-test variants from `vertex-reel-dhn6hagl45` into Vertex's isolated paper and forward testing pipeline in parallel, and add a broker-free parallel paper-optimization loop that evaluates candidate parameter sets until whittled down to the best risk-adjusted return.

All changes are strictly paper-only. No live orders, live arming, or live risk-setting changes are enabled.

### Variants Wired in Parallel

1. **Variant A — Primary Regime-Switch Portfolio (`16:00 ET` European cash settlement, paper-only):**
   - **Edge 1 (Calm-Day ATM Iron Butterfly, `13:00 ET`, ex-FOMC):** `MRR2 <= 0.75` primary (`spx-0dte-regime-switch-mrr075-paper`) and `MRR2 <= 0.90` expanded sub-variant (`spx-0dte-regime-switch-mrr090-paper`), ATM short call + short put at `K` with symmetric `±20-pt` wings (`K - 20` put, `K + 20` call).
   - **Edge 2 (Trend-Day Away-Side Credit Spread, `10:30 ET`, ex-FOMC):** 30m-ORB (`09:30–10:00 ET`) breakout with directional efficiency `eff >= 0.45`, `20Δ` short leg and `20-pt` protective wing (`putCreditVertical` on bull trend, `callCreditVertical` on bear trend).
   - **Regime switch:** maximum 1 trade per session, non-overlapping (take Edge 2 at `10:30 ET` if triggered; else take Edge 1 at `13:00 ET` if triggered; else stay flat).
   - **Exit:** `16:00 ET` SPX European cash settlement (zero assignment risk on cash-settled SPX; paper-only).
2. **Variant B — `Edge 2` Standalone (`15:45 ET` exit, paper-only):**
   - **Edge 2 (`10:30 ET`, ex-FOMC):** 30m-ORB breakout (`eff >= 0.45`), `20Δ` short / `20-pt` wing (`spx-0dte-edge2-standalone-1545-paper`).
   - **Exit:** `15:45 ET` close under the standing `owner_standing_rule_v1` exit rule.
3. **Parallel Paper-Optimization Loop (Broker-Free, SQLite Checkpointed, Sealed Holdout):**
   - Uses a strict 3-way chronological split: **Train** (~50%) / **Validation** (~25%) / **Sealed Holdout** (~25%).
   - Round 1 (baseline + grid) and Round 2 (focused expansion around Train+Val leaders) never inspect Sealed Holdout.
   - Round 3 prunes candidates failing hard gates (2% running-NLV cap, positive Train & Val EV, positive 2× cost-stress EV, PF >= 1.25, leave-best-1-day-out positive EV, minimum trades) and ranks survivors with a multiple-testing Deflated Sharpe adjustment before evaluating the champion and pre-registered baselines once on Sealed Holdout.

## 2. Hard Safety and Deployment Boundaries

- **Paper-only plans (`GOLIVE_PAPER_ONLY_PLAN_IDS` / `PAPER_ONLY_PLAN_IDS`):** All three SPX 0DTE plans stay `proposed` with null approval fields and keep `exitRule: "owner_standing_rule_v1"` in `golive_plans` (documenting Variant A's `16:00 ET` paper-only cash settlement in `definitionNote`) so `golive_plans_in_force_idx` is never weakened. `scripts/golive/seed-plan.ts` refuses approving them and refuses retiring an approved plan in force even with `--replace-approved`. `GoLiveCollectInputSchema` keeps `expiry > tradingDay` so live `goLiveDrafts.collect` never admits 0DTE drafts.
- **Fail-closed live-send guards (defense in depth):**
  - `packages/api/src/server/golive-send-gate.ts` refuses `ironButterfly` (`IRON_BUTTERFLY_NOT_ON_SEND_PATH`), 0DTE drafts or legs using New York session-day `YYYYMMDD` comparison (`draft.expiry <= dayYyyymmdd || order.legs.some(l => l.expiry <= dayYyyymmdd)` -> `ZERO_DTE_NOT_ON_SEND_PATH`), and any plan in `GOLIVE_PAPER_ONLY_PLAN_IDS` (`GOLIVE_PAPER_ONLY_PLAN_IDS.has(draft.planId) || (plan !== null && GOLIVE_PAPER_ONLY_PLAN_IDS.has(plan.id))` -> `PAPER_ONLY_PLAN_NOT_ON_SEND_PATH`).
  - `packages/api/src/server/final-order-gate.ts` keeps `classifyStructure` rejecting 4-leg `"iron-butterfly"` by default (`allowIronButterfly?: boolean` defaults to `false`). Only `packages/api/src/server/paper-orders.ts` passes `{ allowIronButterfly: true }`.
  - `packages/api/src/server/vertex-orders-rules.ts` (`evaluateOpeningCombo`) enforces NY session-day 0DTE rejection (`leg.expiry <= orderSessionDay(now).replaceAll("-", "")`) unless `{ allowZeroDte: true }` is passed. Only `paper-orders.ts` passes `{ allowZeroDte: true }`; live `vertex-orders.ts` never passes it and also refuses opening `"iron-butterfly"` in `reviewCombo`.
  - `apps/web/src/components/portal/golive-draft-queue-model.ts` (`canSendApproved`) takes `expiry`, `planId`, and `tradingDay` and returns `false` for `ironButterfly`, `GOLIVE_PAPER_ONLY_PLAN_IDS`, and 0DTE (`draft.expiry <= draft.tradingDay.replaceAll("-", "")`).
- **4-leg fail-closed draft quoting and NLV-neutral paper accounting:**
  - `golive-drafts-sizing.ts` (`limitFromQuote`) and `golive-drafts.ts` (`withLiveQuotes`) fail closed (`null` / skip live quote fetch) for 4-leg `ironButterfly` because the 2-leg quote schema only holds `longBid/Ask` and `shortBid/Ask`.
  - `packages/db/src/server/paper-orders.ts` (`openingLegPrice`) divides `absNet` across `legs.length / 2` leg pairs so opening a 4-leg iron butterfly is NLV-neutral at entry.
  - `packages/api/src/server/paper-orders.ts` (`computeComboCollateralDelta`) computes symmetric wing width `W = (maxStrike - minStrike) / 2` on both open (`+W * quantity * 100`) and risk-reducing close (`-W * quantity * 100`).
- **Zero-broker Python runner:** `services/execution/vertex_execution/paper_deploy/spx_0dte_variants.py` calls `assert_no_broker_modules_loaded()` and `assert_broker_free_object()` on construction and every step, uses `NyseCalendar` (skipping holidays and `13:00 ET` early-close sessions), carries a self-contained `FOMC_DECISION_DAYS` table covering 2025–2027 (failing closed outside covered years unless caller supplies verified dates), uses `parse_simple_yaml` (zero PyYAML), and persists exclusively in SQLite (zero JSON data files, Rule 13).

## 3. Exact File Changes

### 3.1 TypeScript Contracts, DB Migration, Paper Orders, and Live-Send Guards

- **Modify: `packages/db/src/schema/golive.ts`**
  - Add `"ironButterfly"` to `GOLIVE_STRUCTURES` and optional `widthPoints?: number | undefined` to `GoLivePlanSleeveValue`.
  - Update `golive_drafts_fields_check` to a 3-branch strike check: calendars (`long_strike = short_strike`), `'ironButterfly'` (`long_strike < short_strike`), other non-calendars (`long_strike <> short_strike`).
- **Create: `packages/db/migrations/0124_golive_iron_butterfly.sql`, `packages/db/migrations/meta/0124_snapshot.json`, `packages/db/rollback/0124_golive_iron_butterfly.down.sql`; Modify: `packages/db/migrations/meta/_journal.json`, `packages/db/src/server/golive-drafts-migration.test.ts`**
  - Generated via `pnpm --filter @darkfactory/db exec bun run db:generate`; rollback guards both `golive_drafts` and `golive_plans.sleeves`.
- **Modify: `packages/api/src/contracts/golive-drafts.ts`, `packages/api/src/contracts/vertex-orders.ts`, `packages/api/src/contracts/paper-orders.ts`, `packages/api/openapi.json`**
  - Add `"ironButterfly"` to `GOLIVE_STRUCTURE_VALUES`, export `GOLIVE_IRON_BUTTERFLY_STRUCTURES`, export `GOLIVE_PAPER_ONLY_PLAN_IDS` (covering `calendar-spread-c-paper`, `spx-0dte-regime-switch-mrr075-paper`, `spx-0dte-regime-switch-mrr090-paper`, `spx-0dte-edge2-standalone-1545-paper`).
  - Update `GoLivePlanSleeveSchema`: `dteMin` and `dteTarget` use `.min(0)`; add `widthPoints: z.number().finite().positive().max(500).optional()`; `superRefine` enforces: calendar sleeves require `dteMin >= 1`, `widthSigma === 0`, no `widthPoints`; 0DTE sleeves (`dteMin === 0 && dteTarget === 0`) require `widthPoints > 0` and `widthSigma === 0`; non-0DTE non-calendar sleeves require `dteMin >= 1`, `widthSigma > 0`, no `widthPoints`.
  - Add `ironButterfly: true` (`longStrike < shortStrike`) to `LONG_STRIKE_IS_LOWER` in `goLiveStrikesFitStructure`.
  - Add `"iron-butterfly"` to `VertexFinalGateSchema`, `PaperSinglePreviewOutputSchema`, and `PaperComboPreviewOutputSchema`. Regenerate `packages/api/openapi.json`.
- **Modify: `packages/api/src/server/final-order-gate.ts`**
  - Add `"iron-butterfly"` to `StructureKind` and `classifyStructure(order, options?: { allowIronButterfly?: boolean })` (default `false`): accepts 4 OPT legs, all `ratio === 1`, identical expiry, `1 SELL C` + `1 SELL P` at identical `K`, `1 BUY P` at `K - W`, `1 BUY C` at `K + W` (`W > 0`, `|upperWing - lowerWing| <= 1e-6`), `limitPrice < 0` with `0 < -limitPrice < W`, `maxLoss = round2((W - (-limitPrice)) * quantity * 100)`, `direction: null`.
- **Modify: `packages/api/src/server/golive-drafts-sizing.ts` & `packages/api/src/server/golive-drafts.ts`**
  - `buildCombo` returns deterministic 4-leg order `[SELL K P, SELL K C, BUY (K-W) P, BUY (K+W) C]` for `ironButterfly` (`W = shortStrike - longStrike`).
  - `limitFromQuote` and `withLiveQuotes` fail closed (`null` / skip live quote lookup) for `ironButterfly`.
- **Modify: `packages/api/src/server/golive-send-gate.ts`, `packages/api/src/server/vertex-orders-rules.ts`, `packages/api/src/server/vertex-orders.ts`**
  - `golive-send-gate.ts`: add `IRON_BUTTERFLY_NOT_ON_SEND_PATH`, `ZERO_DTE_NOT_ON_SEND_PATH` (NY session-day `YYYYMMDD`), and `PAPER_ONLY_PLAN_NOT_ON_SEND_PATH`.
  - `vertex-orders-rules.ts`: add `allowZeroDte?: boolean` (default `false`) to `OrderEvaluationOptions`; enforce NY session-day check (`leg.expiry <= orderSessionDay(now).replaceAll("-", "")`) when `!options?.allowZeroDte` and keep `days < 0` rejected always.
  - `vertex-orders.ts`: keep `allowZeroDte` omitted (`false`) and refuse opening `"iron-butterfly"` combos in `reviewCombo`.
- **Modify: `packages/db/src/server/paper-orders.ts` & `packages/api/src/server/paper-orders.ts`**
  - Fix `openingLegPrice` for 4-leg combos (`absNet / (legs.length / 2)`).
  - Fix `computeComboCollateralDelta` for opening `"iron-butterfly"` (`+W * qty * 100`) and closing `"risk-reducing"` iron butterfly (`-W * qty * 100`).
  - Pass `{ allowZeroDte: true }` to `evaluateOpeningCombo` and `{ allowIronButterfly: true }` to `classifyStructure` in `reviewComboPaperOrder`.
- **Modify: `apps/web/src/components/portal/final-gate-panel.tsx`, `apps/web/src/components/portal/golive-draft-queue-model.ts` (+ tests)**
  - Add `"iron-butterfly"` to both `STRUCTURE` and `NO_MAX_LOSS_CAUSE` in `final-gate-panel.tsx`.
  - Add `"ironButterfly"` to `STRUCTURE_WORDS`, format 3 strikes in `strikesText` (`K - W / K / K + W`), and widen `canSendApproved` (`expiry`, `planId`, `tradingDay`) to block `ironButterfly`, `GOLIVE_PAPER_ONLY_PLAN_IDS`, and 0DTE drafts.
- **Create: `scripts/golive/plans/spx-0dte-paper-variants.ts`; Modify: `scripts/golive/seed-plan.ts`, `scripts/golive/seed-plan.test.ts`**
  - Define the 3 paper-only `GoLivePlanSeed` plans (all `status: "proposed"`, null approval fields, `limits: { maxPositions: 1, nameRiskCapPct: 2, openRiskCapPct: 2, positionRiskPct: 2 }`):
    1. `SPX_0DTE_VARIANT_A_PRIMARY_PAPER` (`spx-0dte-regime-switch-mrr075-paper`): 3 sleeves on `["SPX"]` summing to `2.0%` (`edge1-calm-fly-mrr075` `ironButterfly` `budgetPct: 1`, `edge2-trend-bull-put` `putCreditVertical` `budgetPct: 0.5`, `edge2-trend-bear-call` `callCreditVertical` `budgetPct: 0.5`; `dteMin: 0, dteTarget: 0, widthSigma: 0, widthPoints: 20`; `definitionNote` documents `MRR2 <= 0.75`, `10:30/13:00 ET`, ex-FOMC, `16:00 ET` cash settlement paper-only).
    2. `SPX_0DTE_VARIANT_A_MRR090_PAPER` (`spx-0dte-regime-switch-mrr090-paper`): same structure with `edge1-calm-fly-mrr090` (`MRR2 <= 0.90`).
    3. `SPX_0DTE_VARIANT_B_EDGE2_1545_PAPER` (`spx-0dte-edge2-standalone-1545-paper`): 2 sleeves on `["SPX"]` summing to `2.0%` (`edge2-trend-bull-put` `putCreditVertical` `budgetPct: 1`, `edge2-trend-bear-call` `callCreditVertical` `budgetPct: 1`; `dteMin: 0, dteTarget: 0, widthSigma: 0, widthPoints: 20`; `15:45 ET` exit under standing rule).
  - Derive `PAPER_ONLY_PLAN_IDS` in `seed-plan.ts` from `GOLIVE_PAPER_ONLY_PLAN_IDS` and update `GOLIVE_SEED_PLAN_USAGE`.

### 3.2 Python Isolated Paper Runner and Parallel Optimization Loop

- **Create: `services/execution/vertex_execution/paper_deploy/spx_0dte_variants.py`**
  - Self-contained `FOMC_DECISION_DAYS` covering `FOMC_YEARS = (2025, 2026, 2027)` (fail-closed outside covered years unless caller provides explicit calendar).
  - Exact zero-lookahead signal computation from `Spx0dteSessionData` (1m SPX bars + QuantData/IBKR chain snapshots at `10:00`, `10:30`, `13:00`, `14:00`, `15:45 ET`, loaded from SQLite cache or synthetic test fixtures — zero JSON data files):
    - `ORH`/`ORL` from `09:30–10:00 ET`; `eff = |Spot_1030 - Open_0930| / (High_0930_1030 - Low_0930_1030)` strictly using `<= 10:30 ET` bars.
    - `EM_1000` from `10:00 ET` ATM straddle mid; `MRR2 = (High_0930_1300 - Low_0930_1300) / (2 * EM_1000)` strictly using `<= 13:00 ET` bars.
  - Calibrated SPX friction/fee schedule (`$1.30/leg` open, `$1.30/leg` early/15:45 close, `$0.65/leg` ITM cash settle, `$0.00` OTM, half-spread calibrated from IBKR 0DTE quotes, scalable by `cost_mult` for `1.0×` and `2.0×` stress).
  - Running-NLV 2% max-loss gate: `max_loss_usd = (wing_pts * 100 - net_credit_after_entry_costs + closing_fee_reserve) * qty <= 0.02 * current_nlv` (`qty >= 1`, else refused with `"max_loss_exceeded"`).
  - `Spx0dteLedgerStore` (SQLite tables: `runs`, `trades`, `daily_mtm`, `optimization_rounds`) with deterministic `state_hash` and broker-free guard assertions (`assert_no_broker_modules_loaded()`, `assert_broker_free_object()`).
  - `run_parallel_variants` & `run_parallel_optimization_loop` (strict Train / Validation / Sealed Holdout split; Round 1 baseline + grid, Round 2 neighborhood expansion on Train+Val leaders only, Round 3 pruning + DSR-adjusted ranking + one-shot Sealed Holdout evaluation).
- **Create: `services/execution/vertex_execution/paper_deploy/examples/spx_0dte_paper_variants.yaml`**
  - Bounded YAML config parsed with `parse_simple_yaml` (no PyYAML) declaring Variant A (`mrr075` & `mrr090`), Variant B (`edge2_1545`), and optimization bounds.
- **Modify: `services/execution/vertex_execution/paper_deploy/cli.py`, `services/execution/vertex_execution/paper_deploy/__init__.py`**
  - Add nested `spx0dte` subcommand (`validate --config <yaml>`, `run --config <yaml> --cache-db <sqlite> --checkpoint-dir <dir> --nlv 100000 [--optimize]`, `status --checkpoint <sqlite>`) with exit codes `0` / `1` / `2`.
- **Create: `services/execution/tests/test_spx_0dte_paper_variants.py`; Modify: `services/research/tests/ci-suites.txt`**
  - Register `../execution/tests/test_spx_0dte_paper_variants.py` in `services/research/tests/ci-suites.txt`.

## 4. Test Matrix and Acceptance Check

- **TypeScript tests (100% coverage on every touched/new file):**
  - `packages/db/src/server/golive-drafts-migration.test.ts` (migration `0123`, rollback, 3-branch strike check)
  - `packages/db/src/server/paper-orders.test.ts` (4-leg iron-butterfly NLV-neutral entry and realized PnL)
  - `packages/api/src/golive-spx-0dte-paper.test.ts` (new dedicated test suite covering `ironButterfly` contracts, `final-order-gate` default-deny + paper-allow, `golive-drafts-sizing` 4-leg `buildCombo` + fail-closed `limitFromQuote`, `golive-send-gate` 3 refusal codes including NY-session-day 0DTE after 16:00 ET, `vertex-orders` live refusal of opening 0DTE and iron butterflies, `paper-orders` 0DTE + iron-butterfly preview/submit/close collateral math)
  - `scripts/golive/seed-plan.test.ts` (all 3 SPX 0DTE paper plans validated, approve refused, `--replace-approved` refused)
  - `apps/web/src/components/portal/golive-draft-queue-model.test.ts` & `final-gate-panel.test.tsx` (`ironButterfly` labels, 3-strike text, `canSendApproved` exclusion)
- **Python tests (`unittest` + `ci-suites.txt`):**
  - `services/execution/tests/test_spx_0dte_paper_variants.py` + existing `test_forward_paper_runner.py`
- **Target verification:** Run `python -m vertex_execution.paper_deploy spx0dte run --optimize` against `~/.local/share/vertex/reel-dhn6hagl45-cache/cache.sqlite` (127 real sessions) into a temporary SQLite checkpoint dir and verify `spx0dte status` output.
- **Gates:** `bun run verify:prepush`, targeted TS coverage = 100%, Python tests green, fresh-context HEAD review (0 open findings), PR body includes `Card:`, `Agent review: <40-char SHA>`, `Owner decision:`, dark before-vs-after graphic, hosted `ci-gate` green, merged via `scripts/merge-pr`.
