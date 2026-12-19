# Design Plan: Calls vs Call Spreads Strategy Selector and 5-Factor Conviction Gate

![Before vs After Calls vs Call Spreads Selector and 5-Factor Conviction Gate](./before-after.svg)

- **Card:** `vertex-ig-reel-dg-hnqug0zf`
- **Date:** 2026-12-18
- **Status:** Research strategy selection and documentation only. No live orders, no paper orders, no arming, no broker changes, and no risk-setting changes.
- **KB decision record:** [kb-decision-record.md](./kb-decision-record.md)
- **EGM review record:** [consolidated_review_report.md](./consolidated_review_report.md)

## Problem Statement

Instagram reel `Dg-hNqug0ZF` (`@derivativesguy`, 2026-12-15, "60s cheat sheet for calls vs call spreads") defines a structured decision framework for choosing among a single long call, a vertical call debit spread, and a deep in-the-money (ITM) call stock replacement. Commenter `@iamarjunk26` adds a five-factor conviction layer: *"Great breakdown. I'd add IV rank, expected move, delta, theta and breakeven analysis to make the strategy selection even stronger."*

Auditing `vertex-research-public` shows that Vertex already has building blocks (Python `OptionsStrategySelector` in `services/research/gamma/engines/options_strategy_selector.py`, `bridgingcycles_short_strangle.expected_move`, TypeScript vertical pricing in `packages/api/src/vertical-spread.ts`, and TypeScript expected-move math in `packages/api/src/options/options-expected-move.ts`), but **does not yet have a unified Calls vs Call Spreads selector or 5-factor conviction gate**:

1. `OptionsStrategySelector._strategy_order` uses only a single binary `iv_rank >= 0.60` switch.
2. It never evaluates `RV > IV` (underpriced volatility), expected move pace (fast vs slow), call skew (`skew_label == "call_skew"` or rich OTM call IV), or VIX term backwardation.
3. It ignores `MarketStructureSnapshot.resistance_levels` when choosing the short call strike (it picks only `pairs[0]` by narrowest width).
4. `_build_debit_spread` checks only `max_profit > 0` (`debit < 100%` of width), accepting debit spreads above the reel's `50%`-of-width ceiling.
5. `_contract_rejection_reason` rejects calls above `0.70` delta, `dte > 75`, and `ask * 100 > 500`, leaving no deep-ITM (`~0.95` delta) stock-replacement mode matching the reel and Vertex's no-shares-ever rule (owner Discord message (private), 2026-12-10).
6. `OptionsStrategySelector` does not enforce the owner's options-selling exclusions (owner Discord message (private), 2026-12-12: no short option legs on 3x leveraged ETFs, earnings week, or non-holdable underlyings).
7. `OptionsStrategySelector` does not compute or gate on the 5-factor conviction analysis (`IV rank`, `expected move`, `delta / breakeven POP`, `theta drag`, and `breakeven`).

## Goals and Non-Goals

### Goals

1. Add a deterministic Python module `services/research/gamma/engines/calls_vs_spreads.py` implementing:
   - Owner options-selling exclusion check (`EXCLUDED_SHORT_OPTION_UNDERLYINGS` plus `is_excluded_short_underlying` override, earnings week `0 <= earnings_within_days <= 7` or exact/prefixed `"earnings"` / `"earnings_week"` / `"earnings_*"` in `event_risk`, and `hold_through_30pct_drawdown is False`).
   - Reel `Dg-hNqug0ZF` structure router choosing among `long_call`, `call_debit_spread`, and `deep_itm_call` (stock replacement: target `0.95` delta `[0.85, 0.99]`, `DTE >= 90`; emitted as `OptionsStrategyIntent.strategy_type = "long_call"` with `selection_mode = "deep_itm_call"`).
   - Overhead resistance short-strike anchoring (`MarketStructureSnapshot.resistance_levels`) and full pair-iterating debit-to-width ceiling (`debit / width < 0.50`).
   - Flat, inspectable 5-factor conviction scorecard & optional fail-closed gate (`iv_rank` + `rv_iv_ratio`, `1-sigma expected move`, `delta` + risk-neutral `N(d2)` breakeven POP proxy, `daily theta drag % of debit`, and `breakeven` distance & spread debit/width) plus optional owner `nlv` cap checks (`<= 2% NLV` max loss, `<= 2%` short-DTE / `<= 6%` research LEAPS per-name premium, no shares).
2. Wire `calls_vs_spreads.py` into `services/research/gamma/engines/options_strategy_selector.py` while keeping `StrategySelectionConstraints` (10 fields) completely unchanged so `GammaDecisionAdapter`, `services/research/adapters/gamma.py`, `GammaResearchRecipeSchema`, and all existing tests stay 100% backward-compatible.
3. Add comprehensive Python unit tests in `services/research/tests/test_calls_vs_spreads.py` and register it in `services/research/tests/ci-suites.txt`.
4. Add a strategy specification document `docs/specs/strategies/calls-vs-call-spreads-selector.md` linking `../../vertex-rebuild/designs/ig-reel-dg-hnqug0zf/before-after.svg` directly (single SVG source of truth), capturing verbatim reel & comment quotes, Vertex audit, KB decisions, deterministic rules, and the historical-data-only proving pathway.

### Non-Goals

- No unreferenced TypeScript parity module (deferred per EGM `egm-zoom-out` review and Golden Rules 1 & 12 until an oRPC route or UI consumer needs it).
- No live or paper order submission, no arming changes, no broker/QuantVPS deployment, and no changes to `infra/quant-vps/exec-node/runtime/nautilus/arm_gate.py`, `packages/api/src/server/vertex-orders-rules.ts`, or `packages/api/src/server/golive-drafts*.ts`.
- No database migrations, no new oRPC routes, no JSON data files (Golden Rule 13), and no new third-party dependencies.
- No multi-month forward-collection wait cards (owner Discord message (private), 2026-12-06: historical-data-only checks).

## Requirement Classification

- **Core:** Clean Python module with strict typing, zero external dependencies beyond existing `pydantic` / `gamma.schemas`, registered in `services/research/tests/ci-suites.txt`, zero JSON data files, clean `verify:prepush`, and green hosted CI.
- **Convention:** Reuse `OptionsStrategySelector`, `_underlying_spot`, `_atm_implied_volatility`, and `bridgingcycles_short_strangle.expected_move`; keep `StrategySelectionConstraints` untouched (inject `CallVsSpreadConfig` on `__init__` matching `short_strangle_definition`); align owner hard-rule invariants with `AGENTS.md`, `packages/api/src/risk-allocator.ts` (`OWNER_RISK_CAPS`), and `docs/specs/research/5etf-core-options-funnel.md` (noting deliberate research differences: `IVR >= 0.50` vs `> 50` and strict `< 0.50` debit/width vs `<= 0.55` in `Z1a`/`Z2`).
- **Implementation:** Pure, side-effect-free `calls_vs_spreads.py` evaluator wired into `OptionsStrategySelector` with deterministic rejection codes and structured conviction telemetry.

## Architecture and Module Design

### 1. Canonical Pricing & Validation Rules

- **Pricing basis (consistent with `OptionsStrategySelector`):**
  - `long_call` / `deep_itm_call`: conservative worst-side entry `entry_debit_per_share = call.ask`, `breakeven = call.strike + call.ask`, `max_loss = round(call.ask * 100, 2)`; informational `entry_debit_mid = call.mid`.
  - `call_debit_spread`: conservative worst-side entry `entry_debit_per_share = buy.ask - sell.bid`, `breakeven = buy.strike + entry_debit_per_share`, `debit_to_width_ratio = entry_debit_per_share / width`, `max_loss = round(entry_debit_per_share * 100, 2)`; informational `entry_debit_mid = buy.mid - sell.mid`.
- **Numeric hygiene (fail-closed):**
  - Validate every numeric input with `math.isfinite`. Ignore non-finite or `<= 0` entries in `resistance_levels`, `realized_vol`, and `atm_iv`. Reject `dte <= 0`.
  - Normalize `iv_rank`: if `1.0 < iv_rank <= 100.0`, divide by `100.0`; if `< 0` or `> 100` or non-finite, treat as `None`.
  - Float tolerances: reject debit spreads when `debit / width >= max_debit_to_width_ratio - 1e-12` (so exact `0.50` is deterministically rejected while `0.4999` passes). Apply `CAP_EPSILON = 1e-6` on USD cap comparisons (`value > cap + 1e-6`, matching `vertex-orders-rules.ts`).

### 2. Owner Hard-Rule Gates (Always Checked First)

| Gate Code | Condition | Action |
| --- | --- | --- |
| `owner_no_shares` | Never proposes share positions (long or short). Stock replacement uses `deep_itm_call` only. | Enforced by structure union (`long_call`, `call_debit_spread`, `deep_itm_call`, `no_trade`). |
| `owner_invalid_nlv` | `nlv is not None` and `(not math.isfinite(nlv) or nlv <= 0)`. | Reject candidate immediately. |
| `owner_max_loss_2pct_nlv` | `nlv` provided (`> 0`) and `max_loss_usd > 0.02 * nlv + 1e-6`. | Reject candidate. |
| `owner_premium_cap_exceeded` | `nlv` provided (`> 0`): derive `existing_total_premium = existing_short_dte_premium + existing_leaps_premium` (reject negative/non-finite). If `dte < 365`, require `existing_short_dte_premium + entry_debit_usd <= 0.02 * nlv + 1e-6`; if `dte >= 365`, require `existing_leaps_premium + entry_debit_usd <= leaps_cap_pct * nlv + 1e-6` (`leaps_cap_pct` defaults to `0.06` per owner rule 2026-10-22; configurable to `0.02` matching `OWNER_RISK_CAPS.leapsPremiumPct` live-gateway ceiling); combined `existing_total_premium + entry_debit_usd <= leaps_cap_pct * nlv + 1e-6`. | Reject candidate. |
| `selling_exclusion_leveraged_etf` | Normalized `ticker.strip().upper()` in `EXCLUDED_SHORT_OPTION_UNDERLYINGS` (`SOXL`, `SOXS`, `TQQQ`, `SQQQ`, `SPXL`, `SPXS`, `UPRO`, `SPXU`, `LABU`, `LABD`, `TECL`, `TECS`, `FAS`, `FAZ`, `FNGU`, `FNGD`, `TNA`, `TZA`, `UDOW`, `SDOW`, `YINN`, `YANG`, `BULZ`, `BERZ`, `TMF`, `TMV`, `NUGT`, `DUST`, `GUSH`, `DRIP`, `NAIL`, `CURE`, `DFEN`, `ERX`, `ERY`, `WEBL`, `WEBS`, `BOIL`, `KOLD`, `UVXY`, `SVXY` — 3x leveraged ETFs plus conservative 2x/vol ETPs) OR `is_excluded_short_underlying=True`. | Block ALL short-option structures (including `call_debit_spread`); also block `stock_replacement` (`stock_replacement_excluded_leveraged_etf`). |
| `selling_exclusion_earnings_week` | `earnings_within_days is not None and 0 <= earnings_within_days <= 7`, OR any `event_risk` entry (lowercased/stripped) equals `"earnings"` / `"earnings_week"` or starts with `"earnings_"`. | Block ALL short-option structures; on single `long_call` fallback emit `earnings_week_iv_crush_risk` (blocks when `enforce_conviction_gate=True`). |
| `selling_exclusion_drawdown_quality` | `hold_through_30pct_drawdown is False`. | Block ALL short-option structures; also block `stock_replacement` (`stock_replacement_excluded_drawdown_quality`). |

### 3. Candidate Pair Construction & Structure Routing (Reel `Dg-hNqug0ZF` + KB Consensus)

1. **Candidate preparation (before routing, zero circularity):**
   - Compute ATM expected move from **unfiltered** same-expiry normalized contracts (`closest strike with call & put, lower-strike tie-break, bid > 0`, using `straddle * sqrt(pi / 2)` ONLY when `|atm_strike - spot| / spot <= 0.05`, else `bridgingcycles_short_strangle.expected_move(spot, atm_iv, dte)`).
   - Build ranked candidate `(buy, sell)` call debit spread pairs from full parsed same-expiry contracts (`buy` passes normal eligibility; `sell` passes DTE, spread, OI, volume, `sell.strike > buy.strike`, `sell.bid > 0`, and relaxed short-leg floor `sell.delta >= 0.05`).
   - If valid overhead resistance exists in `(buy.strike, spot + 2.0 * expected_move]` (or `(buy.strike, spot * 1.25]` when `expected_move` is unavailable), set `target_r = min(valid_resistances)` and rank pairs by `(|buy.delta - call_delta_target|, |sell.strike - target_r|, sell.strike)` (equidistant ties break to the lower strike `<= target_r`); otherwise rank by `(|buy.delta - call_delta_target|, sell.strike - buy.strike, buy.strike)`.
   - Iterate ranked pairs in order and pick the first pair satisfying `debit > 0`, `debit / width < max_debit_to_width_ratio - 1e-12` (`0.50`), and `max_loss <= max_loss_limit`.
2. **Stock Replacement Mode (`intent_mode == "stock_replacement"`):**
   - Block leveraged/vol ETFs (`stock_replacement_excluded_leveraged_etf`) and `hold_through_30pct_drawdown is False` (`stock_replacement_excluded_drawdown_quality`).
   - Override eligibility: `dte >= 90` (no 75-day cap; reject `< 90` with `stock_replacement_dte_below_90`), `delta in [0.85, 0.99]` targeting `0.95`, `min_volume = 0` (preserve `open_interest` and `spread_pct` checks), and cost governed by `0.02 * nlv` when `nlv` is provided (else `config.stock_replacement_max_loss`, default `None` = uncapped when `nlv` omitted). Record `extrinsic_value = round(max(0.0, call.ask - max(0.0, spot - call.strike)), 4)` and `option_lambda`.
3. **Directional Bullish Routing (active when `selection_context` or `calls_vs_spreads_config` is supplied):**
   - Evaluate spread triggers (when short legs are NOT excluded):
     - `high_iv_rank`: `iv_rank >= 0.50`
     - `vix_backwardation`: `term_structure_label == "backwardation"`
     - `iv_rich_vs_rv`: `realized_vol > 0` and `atm_iv > 0` and `atm_iv / realized_vol >= 1.25`
     - `overhead_resistance_cap`: valid capping resistance exists above `long_leg.strike`
     - `rich_otm_call_skew`: `skew_label == "call_skew"` OR top spread pair has `sell.iv - buy.iv >= 0.03`
     - `slow_gradual_move`: `move_pace == "slow"`
   - **Conflict precedence with `RV > IV`:** `high_iv_rank`, `vix_backwardation`, `overhead_resistance_cap`, and `rich_otm_call_skew` override `RV > IV` (recording `warning_spread_sold_vol_below_rv`); `RV > IV` overrides `move_pace == "slow"` (recording `warning_rv_above_iv_overrode_slow_move`).
   - **No unsafe vol-rich fallthrough:** When a vol-rich spread trigger (`high_iv_rank`, `vix_backwardation`, `iv_rich_vs_rv`) chooses `call_debit_spread` and short legs are allowed, if all spreads fail `debit / width < 0.50`, return `None` (`debit_to_width_exceeds_50pct`) — NEVER silently fall back to an unhedged `long_call`!
   - When short legs are excluded: reject every short-leg strategy in `rejected_trades` with its `selling_exclusion_*` code, and allow only `long_call` (with `earnings_week_iv_crush_risk` during earnings week).
   - When NO spread trigger fires: route to `long_call` (confirmed by `rv_above_iv`, `low_iv_rank`, `fast_short_move`), with `call_debit_spread` fallback only if short legs are allowed and no eligible `long_call` satisfies `max_loss`.

### 4. Flat 5-Factor Conviction Scorecard & Gate (`@iamarjunk26`)

Attached to `intent.liquidity_checks["conviction_analysis"]` on every bullish call / call-spread / stock-replacement intent:
`{passed: bool, conviction_tier: "strong" | "pass" | "warn" | "rejected", failure_codes: list[str], warning_codes: list[str], factors: {...}, metrics: {...}}`.

| Factor | Exact Formula & Status Rules |
| --- | --- |
| 1. `iv_rank_rv_iv` | `long_call`: Fail (`conviction_iv_mismatch`) if `iv_rank >= 0.50` or (`rv_iv_ratio is not None and rv_iv_ratio <= 0.80`); Strong if not failed and (`iv_rank < 0.35` or `rv_iv_ratio > 1.0`); Pass if `0.35 <= iv_rank < 0.50` or `rv_iv_ratio in (0.80, 1.0]`; `unavailable` if both `None`. `call_debit_spread`: Strong if `iv_rank >= 0.50` or `rv_iv_ratio <= 0.80`; Pass otherwise (warn `warning_spread_sold_vol_below_rv` if `rv_iv_ratio >= 1.0`). `deep_itm_call`: Strong if `iv_rank is None or iv_rank < 0.50`, Pass if `iv_rank >= 0.50`. |
| 2. `expected_move` | `breakeven_sigma = (breakeven - spot) / expected_move`. If `spot` or `expected_move` unavailable: `unavailable` (warn `warning_expected_move_unavailable`; fail `conviction_expected_move_unavailable` when `enforce_conviction_gate=True`). Else Strong `<= 0.75`, Pass `<= 1.00`, Fail `> 1.00` (`conviction_breakeven_exceeds_expected_move`). |
| 3. `delta_and_pop` | Risk-neutral `breakeven_pop_proxy = N(d2)` at `K = breakeven`, `sigma = atm_iv ?? long_leg.iv`, `T = dte / 365`, `r = risk_free_rate` (default `0.0`), `q = dividend_yield` (default `0.0`). Delta check: `long_call >= 0.40`, `call_debit_spread` (`long_leg.delta >= 0.40` and `net_delta > 0`), `deep_itm_call in [0.85, 0.99]`. Fail `conviction_delta_too_low` if delta check fails; fail `conviction_pop_too_low` if `POP < 0.30`; if `POP is None`, `unavailable` (fail `conviction_pop_unavailable` when `enforce_conviction_gate=True`). Strong if Delta passes and `POP >= 0.40`. |
| 4. `theta_drag` | Inspect raw leg `theta` BEFORE zero-coercion. If any leg has `theta is None`, `daily_theta_pct = None`, status `unavailable` (fail `conviction_missing_theta` when `enforce_conviction_gate=True`). If `net_theta >= 0`, `daily_theta_pct = 0.0` (`strong`). Else `daily_theta_pct = abs(net_theta) / entry_debit_per_share`: Strong `<= 0.015`, Pass `<= max_theta_pct` (`0.030` for `fast` single calls, `0.025` otherwise), Fail (`conviction_theta_drag_excessive`) if above cap. `dte < 30` always adds non-blocking warning `theta_cliff_dte_below_30`. |
| 5. `breakeven` | `call_debit_spread`: Strong `debit_to_width_ratio <= 0.40`, Pass `< 0.50`, Fail (`debit_to_width_exceeds_50pct`) if `>= 0.50`. `long_call`: Strong if `breakeven_move_pct is not None and breakeven_move_pct <= 0.05`, Pass otherwise. `deep_itm_call`: Strong if `breakeven_move_pct is not None and breakeven_move_pct <= 0.03`, Pass otherwise. Also records `spread_vs_call_breakeven_savings` (`round(long_call_be - spread_be, 4)`) when both exist. |

### 5. `CallSelectionContext` & `CallVsSpreadConfig` Schemas

- `CallVsSpreadConfig` (frozen dataclass on `OptionsStrategySelector.__init__`, keeping `StrategySelectionConstraints` untouched):
  - `high_iv_rank_threshold: float = 0.50`
  - `low_iv_rank_strong_threshold: float = 0.35`
  - `max_debit_to_width_ratio: float = 0.50`
  - `strong_debit_to_width_ratio: float = 0.40`
  - `iv_rich_vs_rv_ratio: float = 1.25`
  - `rich_otm_skew_iv_diff: float = 0.03`
  - `short_leg_min_delta: float = 0.05`
  - `min_long_call_delta: float = 0.40`
  - `stock_replacement_delta_target: float = 0.95`
  - `stock_replacement_min_delta: float = 0.85`
  - `stock_replacement_max_delta: float = 0.99`
  - `stock_replacement_min_dte: int = 90`
  - `stock_replacement_min_volume: int = 0`
  - `stock_replacement_max_loss: float | None = None`
  - `max_breakeven_sigma: float = 1.00`
  - `strong_breakeven_sigma: float = 0.75`
  - `min_breakeven_pop: float = 0.30`
  - `strong_breakeven_pop: float = 0.40`
  - `max_daily_theta_pct: float = 0.025`
  - `fast_move_max_daily_theta_pct: float = 0.030`
  - `strong_daily_theta_pct: float = 0.015`
  - `theta_cliff_warning_dte: int = 30`
  - `long_call_strong_breakeven_move_pct: float = 0.05`
  - `stock_replacement_strong_breakeven_move_pct: float = 0.03`
  - `max_loss_pct_nlv: float = 0.02`
  - `short_dte_premium_cap_pct: float = 0.02`
  - `leaps_premium_cap_pct: float = 0.06`
  - `leaps_min_dte: int = 365`
  - `enforce_conviction_gate: bool = False`
- `CallSelectionContext` (frozen dataclass passed to `OptionsStrategySelector.select(..., selection_context=...)`):
  - `intent_mode: Literal["directional", "stock_replacement"] = "directional"`
  - `move_pace: Literal["fast", "slow", "normal", "unknown"] = "unknown"`
  - `realized_vol: float | None = None`
  - `earnings_within_days: int | None = None`
  - `hold_through_30pct_drawdown: bool | None = None`
  - `is_excluded_short_underlying: bool = False`
  - `nlv: float | None = None`
  - `existing_short_dte_premium: float = 0.0`
  - `existing_leaps_premium: float = 0.0`
  - `risk_free_rate: float = 0.0`
  - `dividend_yield: float = 0.0`
  - `enforce_conviction_gate: bool | None = None` (overrides config when set)

## Acceptance Criteria and Verification

1. Existing Python test suites pass with zero regressions: `test_quant_gamma_selector_source.py`, `test_quant_gamma_boundaries.py`, `test_bridgingcycles_short_strangle.py`, `test_quant_gamma_constructor_cases.py`, and full `scripts/ci/research-python.sh` completeness check (`ci-suites.txt`).
2. New `services/research/tests/test_calls_vs_spreads.py` verifies every rule and boundary:
   - Low-IV / `RV > IV` / fast-move `long_call` selection.
   - High-IV (`IVR >= 0.50`), slow-move, resistance-anchored short strike, rich OTM call skew, `IV/RV >= 1.25`, and VIX backwardation `call_debit_spread` selection.
   - Pair iteration and `< 0.50` debit-to-width cap (including exact `0.50` rejection and no unsafe fallthrough to naked `long_call` on vol-rich triggers).
   - Options-selling exclusions (3x leveraged ETFs, earnings week `0..7` days and `event_risk` tokens without `"no_earnings"` false-positives, `hold_through_30pct_drawdown=False`) blocking short legs and routing safely.
   - `deep_itm_call` stock replacement (`0.95` delta target `[0.85, 0.99]`, `DTE >= 90`, `extrinsic_value` + `option_lambda`, leveraged/non-holdable exclusion, `2% NLV` cap).
   - All 5 conviction factors (including missing `theta=None` -> `unavailable`, `net_theta >= 0` -> `strong`, `breakeven_sigma` > 1.0 rejection, `N(d2)` POP < 0.30 rejection, `dte < 30` non-blocking warning, `nlv <= 0` / `NaN` fail-closed).
3. `bun run verify:prepush` passes cleanly (formatting, lint, typecheck, markdownlint, `public-names`, `json-data`, core/unit/contract tests).
4. Fresh-context code-diff review on exact PR HEAD with zero open findings, `pr-visual` dark graphic attached, `Agent review: <40-char SHA>` and `Card: vertex-ig-reel-dg-hnqug0zf` in PR body, CI green, merged via `scripts/merge-pr`.

## Detailed File Plan

| Action | File | Purpose |
| --- | --- | --- |
| Create | `docs/vertex-rebuild/designs/ig-reel-dg-hnqug0zf/{plan.md,kb-decision-record.md,before-after.svg,consolidated_review_report.md,goldfish_review_report.md}` | EGM design artifacts, KB record, dark visual, Goldfish review records |
| Create | `services/research/gamma/engines/calls_vs_spreads.py` | Pure Python rules engine, exclusions, resistance pair ranking, 5-factor conviction scorecard & gate |
| Modify | `services/research/gamma/engines/options_strategy_selector.py` | Wire `CallVsSpreadConfig` + `CallSelectionContext`, unconditional exclusions, pair-iterating `< 0.50` debit cap, resistance anchoring, `deep_itm_call` mode, conviction telemetry (`StrategySelectionConstraints` untouched) |
| Create | `services/research/tests/test_calls_vs_spreads.py` | Comprehensive Python unit tests covering every reel rule, comment conviction factor, owner gate, and boundary |
| Modify | `services/research/tests/ci-suites.txt` | Register `services/research/tests/test_calls_vs_spreads.py` (manifest entry) per CI completeness check |
| Create | `docs/specs/strategies/calls-vs-call-spreads-selector.md` | Strategy spec linking `../../vertex-rebuild/designs/ig-reel-dg-hnqug0zf/before-after.svg`, verbatim reel & comment quotes, audit, KB record, rules, and historical-data-only proving pathway |
