# EGM Consolidated Goldfish Review Report: Calls vs Call Spreads Selector

- **Card:** `vertex-ig-reel-dg-hnqug0zf`
- **Date:** 2026-12-18
- **Review Mode:** Consolidated report with all technical rubrics (standing owner decision 2026-11-18: `egm-codebase-details`, `egm-design`, `egm-implementation-readiness`, `egm-zoom-out`).
- **Resolution Mode:** Auto-accept all `PROPOSE FIX` findings; record `CONTEST` decisions explicitly (standing owner decision 2026-11-13).
- **Escalations:** `0` (no owner-only fact missing).

## Resolution Summary

| Category | Count | Disposition |
| --- | ---: | --- |
| `PROPOSE FIX` (Blockers) | 6 | All 6 accepted and applied to `plan.md`, `kb-decision-record.md`, and `before-after.svg` |
| `PROPOSE FIX` (Majors) | 6 | All 6 accepted and applied |
| `PROPOSE FIX` (Nits) | 3 | All 3 accepted and applied |
| `CONTEST` | 1 | Accepted `egm-zoom-out` Finding #3: dropped unreferenced TypeScript parity module (YAGNI, Golden Rules 1 & 12) |
| `ESCALATE` | 0 | None |

## Deduplicated Findings and Resolutions

1. **[Blocker | PROPOSE FIX | Accepted] Keep `StrategySelectionConstraints` unchanged.**
   - *Raised by:* `egm-zoom-out`, `egm-codebase-details`, `egm-design`.
   - *Cause:* `GammaDecisionAdapter._selection_constraints()` rejects non-`int`/`float` fields (including `bool`), and `services/research/adapters/gamma.py` enforces exact 10-field equality matching `GammaResearchRecipeSchema`.
   - *Fix applied:* Keep all 10 fields of `StrategySelectionConstraints` unchanged; place all new call-vs-spread thresholds and `enforce_conviction_gate: bool = False` on a dedicated frozen `CallVsSpreadConfig` dataclass passed via `OptionsStrategySelector.__init__(..., calls_vs_spreads_config=...)` or `CallSelectionContext`.

2. **[Blocker | PROPOSE FIX | Accepted] Preserve legacy `OptionsStrategySelector` defaults when `selection_context` is omitted.**
   - *Raised by:* `egm-zoom-out`, `egm-codebase-details`, `egm-implementation-readiness`, `egm-design`.
   - *Cause:* Existing `test_quant_gamma_selector_source.py` sets `resistance_levels=[95.0]` and `skew_label="call_skew"` inside `_setup(iv_rank=0.35)` and expects `long_call`; `test_selector_computes_and_null_guards_lambda` expects `put_credit_spread` high-IV fallback; `test_bridgingcycles_short_strangle.py` calls `_strategy_order(setup)` with one positional argument.
   - *Fix applied:* Activate multi-signal `calls_vs_spreads` routing only when `selection_context is not None` or `calls_vs_spreads_config is not None`. Keep `_strategy_order(setup)` single-argument backward-compatible. Enforce unconditional owner short-leg exclusions and `debit / width < 0.50` safely without breaking legacy tests.

3. **[Major | CONTEST | Accepted] Drop unreferenced TypeScript parity module (YAGNI).**
   - *Raised by:* `egm-zoom-out` (also surfaced pricing-basis and schema friction by `egm-codebase-details`, `egm-implementation-readiness`, `egm-design`).
   - *Cause:* No oRPC route or UI screen calls `call-vs-spread-selector.ts` in this slice, and `OptionsChainOutput` carries none of `iv_rank`, `realized_vol`, `move_pace`, `resistance_levels`, `skew_label`, `earnings_within_days`, or `hold_through_30pct_drawdown`. Building an unreferenced parallel TS engine violates Golden Rules 1 ("Contracts first") and 12 ("No speculative infrastructure").
   - *Fix applied:* Scoped implementation to the clean Python vertical slice (`services/research/gamma/engines/calls_vs_spreads.py`, `services/research/gamma/engines/options_strategy_selector.py`, `services/research/tests/test_calls_vs_spreads.py`, `ci-suites.txt`, and `docs/specs/strategies/calls-vs-call-spreads-selector.md`). TypeScript API wiring is deferred until an oRPC/UI contract requires it.

4. **[Blocker | PROPOSE FIX | Accepted] Stock-replacement mode bounds, exclusions, and naming (`deep_itm_call`).**
   - *Raised by:* `egm-zoom-out`, `egm-codebase-details`, `egm-implementation-readiness`, `egm-design`.
   - *Fix applied:* Standardized structure label to `deep_itm_call` (matching `packages/academy/src/structures.ts`; `OptionsStrategyIntent.strategy_type` stays `"long_call"` with `selection_mode = "deep_itm_call"`). In `stock_replacement` mode: reject leveraged/vol ETFs and `hold_through_30pct_drawdown=False`; enforce `dte >= 90` (no 75-day cap), delta `[0.85, 0.99]` targeting `0.95`, `min_volume = 0`, and cost governed by `2% NLV` when `nlv` is provided (or `config.stock_replacement_max_loss` when `nlv` is omitted); record `extrinsic_value` and `option_lambda`.

5. **[Blocker | PROPOSE FIX | Accepted] Factor 1 mutual exclusivity, earnings-week IV-crush guard, pair iteration, and no unsafe spread-to-call fallthrough.**
   - *Raised by:* `egm-implementation-readiness`, `egm-design`.
   - *Fix applied:* Made Factor 1 bands strictly mutually exclusive (Fail beats Strong); added `earnings_week_iv_crush_risk` on earnings-week single-call fallback; updated `_build_debit_spread` to iterate all ranked candidate pairs instead of checking only `pairs[0]`; blocked silent fallback from vol-rich `call_debit_spread` (`high_iv_rank`, `iv_rich_vs_rv`, `vix_backwardation`) to naked `long_call` when all spreads fail `debit / width < 0.50`; documented explicit `RV > IV` vs spread-trigger conflict precedence.

6. **[Blocker & Majors | PROPOSE FIX | Accepted] Expected-move, `N(d2)` POP, delta, theta, and breakeven formulas.**
   - *Raised by:* `egm-zoom-out`, `egm-codebase-details`, `egm-implementation-readiness`, `egm-design`.
   - *Fix applied:* Reuse `_underlying_spot`, `_atm_implied_volatility`, and `bridgingcycles_short_strangle.expected_move`. Compute ATM straddle EM from unfiltered same-expiry contracts only when `|atm_strike - spot| / spot <= 0.05` (else `spot * atm_iv * sqrt(dte / 365)`). Compute `breakeven_pop_proxy` via risk-neutral Black-Scholes `N(d2)` only (no `N(d1)` chain-delta mixing). Gate spread Factor 3 on `long_leg.delta >= 0.40`, `net_delta > 0`, and `POP >= 0.30` (removing the width-dependent `0.15` floor). Check raw leg `theta` before zero-coercion (`theta=None` -> `unavailable`, never fake Strong; `net_theta >= 0` -> `0.0` Strong; `dte < 30` -> non-blocking warning `theta_cliff_dte_below_30`; `fast` single-call theta cap `<= 0.030`). Define explicit Factor 5 rules for single calls and `deep_itm_call`. Build candidate spread pairs from unfiltered same-expiry contracts (short-leg floor `delta >= 0.05`) before routing to avoid circularity.

7. **[Majors & Nits | PROPOSE FIX | Accepted] Exclusion list accuracy, fail-closed input validation, KB basis codes, and SVG/doc consistency.**
   - *Raised by:* `egm-zoom-out`, `egm-codebase-details`, `egm-implementation-readiness`, `egm-design`.
   - *Fix applied:* Renamed to `EXCLUDED_SHORT_OPTION_UNDERLYINGS` (added missing 3x ETFs + explicit `is_excluded_short_underlying` override); normalized `event_risk` tokens (`"earnings"`, `"earnings_week"`, or prefix `"earnings_"`); added `isfinite` and `nlv <= 0` (`owner_invalid_nlv`) fail-closed checks with `CAP_EPSILON = 1e-6` and documented live `2%` vs pending `6%` LEAPS cap parity with `OWNER_RISK_CAPS`; added Basis `A` and `G8` / DSR trial accounting to `kb-decision-record.md`; fixed `docs/specs/research/5etf-core-options-funnel.md` path; linked single `before-after.svg` directly from strategy spec; updated `before-after.svg` labels and owner citation wording.
