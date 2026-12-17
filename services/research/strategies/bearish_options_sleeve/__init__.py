"""Bearish / downtrend defined-risk options sleeve backtest package (research only).

Nothing in this package places an order, arms an engine, opens a share position,
or modifies risk settings. Design authority: docs/specs/research/bearish-options-sleeve.md.
"""
from __future__ import annotations

from .pricing import (
    ALLOWED_STRUCTURES,
    CostModel,
    VerticalSpec,
    apply_portfolio_heat_cap,
    choose_expiry_bounded,
    choose_two_delta_strikes,
    pin_risk_expiry_close_fee,
    price_vertical_series,
    trading_days_to_expiry,
)
from .signals import (
    adjusted_highs,
    always_on_signals,
    causal_iv_rank,
    funnel_m6_vol_signals,
    relief_bounce_signals,
)
from .study import CANDIDATE_IDS, ISOLATED_3ETF_ID, PRIMARY_START, THREE_ETF_START, run_study
from .validation import (
    HOLDOUT_WINDOWS,
    REGIME_WINDOWS,
    active_regime_sharpe,
    bear_call_inversion_attribution,
    date_clustered_ror_monte_carlo,
    effective_trial_count,
    evaluate_gates,
    holdout_breakdown,
    neff_deflated_sharpe,
    regime_breakdown,
    verify_nautilus_parity,
)

__all__ = [
    "ALLOWED_STRUCTURES",
    "CANDIDATE_IDS",
    "HOLDOUT_WINDOWS",
    "ISOLATED_3ETF_ID",
    "PRIMARY_START",
    "REGIME_WINDOWS",
    "THREE_ETF_START",
    "CostModel",
    "VerticalSpec",
    "active_regime_sharpe",
    "adjusted_highs",
    "always_on_signals",
    "apply_portfolio_heat_cap",
    "bear_call_inversion_attribution",
    "causal_iv_rank",
    "choose_expiry_bounded",
    "choose_two_delta_strikes",
    "date_clustered_ror_monte_carlo",
    "effective_trial_count",
    "evaluate_gates",
    "funnel_m6_vol_signals",
    "holdout_breakdown",
    "neff_deflated_sharpe",
    "pin_risk_expiry_close_fee",
    "price_vertical_series",
    "regime_breakdown",
    "relief_bounce_signals",
    "run_study",
    "trading_days_to_expiry",
    "verify_nautilus_parity",
]
