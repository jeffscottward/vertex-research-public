# Calls vs Call Spreads Strategy Selector and 5-Factor Conviction Gate

- **Status:** Research strategy selection and gate specification only. No live orders, no paper orders, no arming, no broker changes, and no risk-setting changes. A selector output never authorizes a trade.
- **Card:** `vertex-ig-reel-dg-hnqug0zf`
- **Date:** 2026-12-18
- **Implementation:** `services/research/gamma/engines/calls_vs_spreads.py` and `services/research/gamma/engines/options_strategy_selector.py`
- **Tests:** `services/research/tests/test_calls_vs_spreads.py`
- **Design plan and EGM review:** [plan.md](../../vertex-rebuild/designs/ig-reel-dg-hnqug0zf/plan.md), [consolidated_review_report.md](../../vertex-rebuild/designs/ig-reel-dg-hnqug0zf/consolidated_review_report.md)
- **KB decision record:** [kb-decision-record.md](../../vertex-rebuild/designs/ig-reel-dg-hnqug0zf/kb-decision-record.md)

![Before vs After Calls vs Call Spreads Selector and 5-Factor Conviction Gate](../../vertex-rebuild/designs/ig-reel-dg-hnqug0zf/before-after.svg)

Figure 1. Before-and-after Vertex bullish options selector, Reel `Dg-hNqug0ZF` structure decision tree, `< 50%` debit-to-width asymmetry rule, and the 5-factor stronger-conviction gate (`@iamarjunk26`).

--------------------------------------------------------------------------------

## Source Material (Verified Verbatim)

- **Instagram Reel:** `https://www.instagram.com/reel/Dg-hNqug0ZF/` by Aidan Meagher (`@derivativesguy`), published 2026-12-15, caption: *"60s cheat sheet for calls vs call spreads"*.
  - **Buy a call when:**
    - *"If you think volatility is underpriced, you should buy a call."*
    - *"If realized volatility is trading over implied volatility, you should just buy a call."*
    - *"If you expect a short, quick move in the near term, you should buy a call."*
  - **Buy a call spread when:**
    - *"If the options are very expensive because implied volatility is high, you should buy a call spread."*
    - *"If you think there's going to be a slow, gradual move up in your direction, you should buy a call spread."*
    - *"If there's a certain resistance level you think the underlying won't go past, you should buy a call spread and sell that level."*
    - *"If the at-the-money implied vol looks pretty fairly priced, but the out-of-the-money calls look really expensive in volatility, you could buy the reasonable calls and sell the expensive ones, make it a call spread."*
  - **Debit-to-width check:**
    - *"If the debit you pay is 50% of the width of the strikes of the call spread, you should rethink it."*
  - **Stock replacement:**
    - *"And if you want to replace a stock, you should buy deep in-the-money calls."* (On-screen card: Delta 0.97.)
- **Stronger-conviction comment (`@iamarjunk26`):**
  - *"Great breakdown. I'd add IV rank, expected move, delta, theta and breakeven analysis to make the strategy selection even stronger."*

## Vertex Audit: Already Covered vs Added

| Capability | State Before This Change | State After This Change |
| --- | --- | --- |
| High-IV call spread switch | Binary `iv_rank >= 0.60` only in `OptionsStrategySelector._strategy_order`. | Aligned to `IVR >= 0.50` (`inthemoneyadam` KB & `5etf-core-options-funnel.md`) when `CallSelectionContext` / `CallVsSpreadConfig` is active; legacy default unchanged for existing callers. |
| RV vs IV (`RV > IV` long call; `IV/RV >= 1.25` spread) | Not evaluated in `OptionsStrategySelector`. | Implemented in `decide_bullish_call_structure` with explicit conflict precedence (`RV > IV` overrides `slow`, while vol-rich/resistance/skew overrides log `warning_spread_sold_vol_below_rv`). |
| Move pace (fast vs slow) | Not evaluated. | Implemented via `CallSelectionContext.move_pace` (`fast` confirms long call; `slow` routes to call debit spread). |
| Resistance short-strike anchoring | `MarketStructureSnapshot.resistance_levels` existed on `TradeSetup` but was ignored (`pairs[0]` picked narrowest width). | Valid overhead resistance in `(long_strike, spot + 2 * expected_move]` anchors short call strike closest to resistance (equidistant ties break lower; short leg floor `delta >= 0.05`). |
| Call skew ("fair ATM, rich OTM") | `VolatilitySnapshot.skew_label` and per-leg `implied_volatility` existed but were unused. | `skew_label == "call_skew"` or top pair `short.iv - long.iv >= 0.03` triggers `call_debit_spread`. |
| Debit-to-width `< 50%` ceiling | `_build_debit_spread` checked only `max_profit > 0` (`< 100%` width) and stopped at `pairs[0]`. | Enforces strict `debit / width < 0.50` across all ranked pairs; vol-rich spread triggers never fall through to an unhedged `long_call` if all spreads breach `50%`. |
| Deep ITM stock replacement (`~0.95` delta) | Blocked by `delta <= 0.70`, `max_dte = 75`, and `max_premium = 500`. | Dedicated `intent_mode="stock_replacement"` selects `deep_itm_call` (`0.95` delta target in `[0.85, 0.99]`, `DTE >= 90`, `extrinsic_value` + `option_lambda`, governed by `2% NLV` cap, no shares ever). |
| Owner options-selling exclusions (2026-12-12) | Not enforced in `OptionsStrategySelector`. | Hard-blocks any short-option leg (including `call_debit_spread`) on 3x leveraged/vol ETPs, earnings week (`0..7` days or `"earnings"`/`"earnings_week"`/`"earnings_*"` tokens), or `hold_through_30pct_drawdown=False`. |
| 5-factor stronger-conviction gate (`@iamarjunk26`) | Not implemented as a pre-selection filter. | Computes and attaches structured `conviction_analysis` (`iv_rank_rv_iv`, `expected_move`, `delta_and_pop`, `theta_drag`, `breakeven`) with optional fail-closed gating (`enforce_conviction_gate=True`). |

## Owner Hard Rules Preserved

| Invariant | Rule | Enforcement in `calls_vs_spreads.py` |
| --- | --- | --- |
| Options only / No shares ever | Never open or propose share positions (owner Discord message (private), 2026-10-16, 2026-12-10). | Output structure union contains only `long_call`, `call_debit_spread`, `deep_itm_call`, and `no_trade`. |
| Defined risk always | Every bullish structure is defined-risk (long call or debit vertical). No naked short options. | `OptionsStrategySelector` builds only defined-risk long call or vertical debit spread legs. |
| Hard 2% NLV max-loss gate | Single new position worst-case loss `<= 2.0%` NLV (owner Discord message (private), 2026-11-02). | `check_owner_nlv_caps` rejects `max_loss_usd > 0.02 * nlv + 1e-6` (`owner_max_loss_2pct_nlv`) and invalid `nlv <= 0` (`owner_invalid_nlv`). |
| Per-name premium caps | `<= 2.0%` NLV for shorter-dated (`DTE < 365`), `<= 6.0%` NLV for LEAPS (`DTE >= 365`) and combined total (owner Discord message (private), 2026-10-22; configurable to `2%` to mirror live gateway `OWNER_RISK_CAPS.leapsPremiumPct`). | `check_owner_nlv_caps` enforces both buckets and combined total (`owner_premium_cap_exceeded`). |
| Options selling exclusions | Never sell any short option leg on 3x leveraged ETFs, during earnings week, or on underlyings you would not hold through a 30% drawdown (owner Discord message (private), 2026-12-12). | `check_options_selling_exclusions` blocks all `SHORT_LEG_STRATEGY_TYPES`; `check_stock_replacement_exclusions` also blocks `deep_itm_call` on leveraged/non-holdable underlyings. |
| Options exit rule & pin-risk caveat | Winners may run to expiry day (`15:45 ET` package close, never exercise); losers close 3 trading days before expiry (owner Discord message (private), 2026-11-03). | Spreads carry pin-risk and ex-dividend early-assignment risk near expiry (`5etf-core-options-funnel.md` Exit Rules #1a and #2 apply in any execution layer). |

## Deterministic 5-Factor Conviction Gate

| Factor | Metric | Strong | Pass | Fail Code (`enforce_conviction_gate=True`) |
| --- | --- | --- | --- | --- |
| 1. IV Rank & RV/IV | Normalized `iv_rank` (`0..1`), `rv_iv_ratio = RV / IV` | Call: `IVR < 0.35` or `RV/IV > 1.0` (when `IVR < 0.50`); Spread: `IVR >= 0.50` or `RV/IV <= 0.80`; Stock replace: `IVR < 0.50` | Aligned with structure | `conviction_iv_mismatch` (single long call with `IVR >= 0.50` or `RV/IV <= 0.80`); `earnings_week_iv_crush_risk` on earnings-week single call |
| 2. Expected Move | `breakeven_sigma = (breakeven - spot) / EM` (`EM = ATM straddle * sqrt(pi/2)` if strike within `5%` of spot, else `spot * IV * sqrt(DTE/365)`) | `<= 0.75` | `<= 1.00` | `conviction_breakeven_exceeds_expected_move` (`> 1.00`) or `conviction_expected_move_unavailable` |
| 3. Delta & POP | `long_leg.delta`, `net_delta`, risk-neutral Black-Scholes `N(d2)` at `breakeven` | Delta ok AND `POP >= 0.40` | Call `delta >= 0.40`; Spread `long >= 0.40` & `net > 0`; Replace `0.85..0.99`; `POP >= 0.30` | `conviction_delta_too_low`, `conviction_pop_too_low`, or `conviction_pop_unavailable` |
| 4. Theta Drag | `daily_theta_pct = abs(net_theta) / debit` (raw leg `theta` checked before zero-coercion; `net_theta >= 0` -> `0.0` Strong) | `<= 1.5% / day` | `<= 2.5% / day` (`<= 3.0% / day` for `fast` single calls) | `conviction_theta_drag_excessive` or `conviction_missing_theta` (`dte < 30` always emits non-blocking `theta_cliff_dte_below_30`) |
| 5. Breakeven | Spread `debit / width`; single call `% move to breakeven`; `spread_vs_call_breakeven_savings` | Spread `<= 40%`; Call `<= 5%`; Replace `<= 3%` | Spread `< 50%` | `debit_to_width_exceeds_50pct` (`>= 50%`) |

## Pathway to Proving the Strategy (Historical-Data-Only)

Per owner policy (owner Discord message (private), 2026-12-06), validation uses **historical data only** (no multi-month forward-collection wait cards):

1. **Completed in this PR:** Pure Python rules engine, `OptionsStrategySelector` integration, deterministic unit tests (`test_calls_vs_spreads.py` + zero regressions across existing Gamma selector and adapter tests), and KB decision record.
2. **Required historical backtest before any paper/live consideration:** Test baseline `IVR >= 60%` selection versus this multi-signal + 5-factor conviction selector on historical option chains for liquid non-leveraged underlyings (excluding earnings weeks) against Vertex's promotion gates (`G3` >= 30 trades; `G4` full & 40% OOS Sharpe >= 0.50; `G5` DSR >= 0.95 over full permanent trial count; `G6` MC P(profit) >= 0.80 & p5 DD >= -35%; `G7` MaxDD >= -25% & Sharpe > always-on baseline; `G8` `2x` transaction-cost stress).
3. **Human gate:** Live/paper order routing, arming, and risk limits remain untouched and require explicit owner approval.
