"""Offline tests for `services/research/strategies/gate_profiles.py` (`vertex-gate-profiles-v2`)."""
from __future__ import annotations

import json
import math
from datetime import datetime, timezone
import pytest

from strategies.gate_profiles import (
    GATE_PROFILE_VERSION,
    LAYER1_UNIVERSAL_SAFETY_RULES,
    LEGACY_STRATEGY_FAMILY_ALIASES,
    STRATEGY_FAMILY_GATE_PROFILES,
    STRATEGY_FAMILY_IDS,
    BearishHedgeInput,
    DateClusteredEventObservation,
    EquityCostStressInput,
    Layer1AuditInput,
    MatchedControlInput,
    OptionComboCostModel,
    OptionComboTrade,
    OptionTwinCostInput,
    block_bootstrap_drawdown,
    block_bootstrap_mean_ci,
    cluster_event_returns_by_date,
    combo_spread_cost_dollars,
    cvar95,
    evaluate_combo_spread_stress,
    evaluate_strategy_family_gate,
    experiment_gate_criterion_hints,
    export_gate_profiles_json,
    get_gate_profile,
    require_option_twin_cost_pass,
    resolve_strategy_family,
)
from strategies.quant import PROMOTION_GATES
from backtesting.lineage import AcceptanceCriterion

SPX_IC_MODEL = OptionComboCostModel(
    nbbo_half_spread_cents_per_leg=2.5,
    exit_widening_cents_per_leg=1.5,
    commission_per_contract=0.65,
    exchange_and_occ_fee_per_contract=0.0253,
    multiplier=100.0,
    round_trip_sides=2,
)

SWING_MODEL = OptionComboCostModel(
    nbbo_half_spread_cents_per_leg=2.0,
    exit_widening_cents_per_leg=0.0,
    commission_per_contract=0.65,
    exchange_and_occ_fee_per_contract=0.0253,
    multiplier=100.0,
    round_trip_sides=2,
)


def _combo_trades(count: int, gross: float, model: OptionComboCostModel = SPX_IC_MODEL, legs: int = 4) -> list[OptionComboTrade]:
    return [
        OptionComboTrade(legs=legs, gross_pnl_dollars=gross, max_risk_dollars=1000.0, contracts=1, model=model)
        for _ in range(count)
    ]


def test_v2_profiles_immutability_and_legacy_aliases() -> None:
    assert GATE_PROFILE_VERSION == "vertex-gate-profiles-v2"
    assert len(STRATEGY_FAMILY_IDS) == 10
    assert LAYER1_UNIVERSAL_SAFETY_RULES.max_loss_pct_nlv == 0.02
    assert LAYER1_UNIVERSAL_SAFETY_RULES.execution_authority == "none"
    assert resolve_strategy_family("intraday-momentum") == "intraday-non-0dte"
    assert resolve_strategy_family("swing-options") == "swing-options-short-medium"
    assert resolve_strategy_family("rare-event-options") == "rare-event-0dte-options"
    assert get_gate_profile("swing-options").dte_band == (7, 75)
    assert get_gate_profile("leaps-options").dte_band == (365, 900)
    assert get_gate_profile("event-calendar-non-0dte").operational.zero_dte_readiness_required is False
    assert get_gate_profile("daily-0dte-options").operational.zero_dte_readiness_required is True
    assert get_gate_profile("rare-event-0dte-options").operational.zero_dte_readiness_required is True

    with pytest.raises(ValueError):
        get_gate_profile("not-a-family")

    dumped = json.loads(export_gate_profiles_json())
    assert set(dumped["profiles"].keys()) == set(STRATEGY_FAMILY_IDS)
    assert dumped["legacyAliases"] == LEGACY_STRATEGY_FAMILY_ALIASES


def test_combo_spread_stress_and_stage2_option_twin() -> None:
    cost = combo_spread_cost_dollars(4, 1, 1.5, SPX_IC_MODEL)
    assert math.isclose(cost.spread_dollars, 39.0, rel_tol=1e-12)
    assert math.isclose(cost.fee_dollars, 5.4024, rel_tol=1e-12)

    stress = evaluate_combo_spread_stress(
        _combo_trades(10, 120.0),
        account_nlv_dollars=100_000.0,
        require_exit_widening=True,
    )
    assert stress.passed is True
    assert stress.diagnostic_survived is True

    # Stage-2 Option-Twin pass and fail paths
    twin_pass = require_option_twin_cost_pass(
        "intraday-non-0dte",
        OptionTwinCostInput(
            trades=_combo_trades(10, 100.0, SWING_MODEL, 2),
            account_nlv_dollars=100_000.0,
            trade_through_limit_fills_verified=True,
        ),
    )
    assert twin_pass.passed is True
    assert twin_pass.spread_drag_share is not None and twin_pass.spread_drag_share <= 0.5

    twin_fail = require_option_twin_cost_pass(
        "intraday-non-0dte",
        OptionTwinCostInput(
            trades=_combo_trades(10, 20.0, SWING_MODEL, 2),
            account_nlv_dollars=100_000.0,
            gross_underlying_edge_dollars=150.0,
            trade_through_limit_fills_verified=False,
        ),
    )
    assert twin_fail.passed is False
    assert "option_spread_exceeds_gross_edge_cap" in twin_fail.failure_reasons
    assert "trade_through_limit_fill_required" in twin_fail.failure_reasons

    mr_fail = require_option_twin_cost_pass(
        "swing-mean-reversion",
        OptionTwinCostInput(
            trades=_combo_trades(10, 100.0, SWING_MODEL, 2),
            account_nlv_dollars=100_000.0,
            liquidity_gate_v2_passed=False,
        ),
    )
    assert mr_fail.passed is False
    assert "liquidity_gate_v2_required" in mr_fail.failure_reasons


def test_cvar_bootstrap_and_date_clustering() -> None:
    assert cvar95([]) is None
    assert math.isclose(cvar95([-0.02, -0.01, 0.01, 0.02]) or 0.0, -0.02)
    assert block_bootstrap_mean_ci([0.01, 0.02], 2, 50) is None
    assert block_bootstrap_drawdown([0.01, 0.02], 2, 50) is None

    obs = [
        DateClusteredEventObservation("2026-03-20", 0.02, 0.002),
        DateClusteredEventObservation("2026-03-20", 0.01, 0.002),
        DateClusteredEventObservation("2026-04-17", 0.018, 0.001),
        DateClusteredEventObservation("2026-05-15", 0.016, 0.001),
        DateClusteredEventObservation("2026-06-19", 0.015, 0.001),
    ]
    cl = cluster_event_returns_by_date(obs, resamples=100, seed="py-cl")
    assert cl.raw_observations == 5
    assert cl.unique_event_dates == 4
    assert cl.alpha_ci is not None and cl.alpha_ci.ci_lower > 0


def test_evaluate_all_10_v2_profiles_and_criterion_hints() -> None:
    # Bearish hedge sleeve passes without standalone bull Sharpe >= 0.50
    bear = evaluate_strategy_family_gate(
        family="bearish-hedge-sleeve",
        seed="py-bear",
        trades_total=35,
        trades_oos=15,
        regimes_covered=3,
        years_covered=20,
        oos_returns=[0.012] * 15,
        oos_max_drawdown=-0.10,
        trials_total=6,
        regime_split_validated=True,
        bearish_hedge=BearishHedgeInput(
            positive_bear_regimes=3,
            total_bear_regimes=3,
            portfolio_max_dd_reduction_rel=0.18,
            portfolio_calmar_lift_rel=0.14,
            always_on_put_baseline_sharpe_delta=0.58,
            annual_bull_carry_drag_pct_nlv=0.012,
            anti_chase_bounce_verified=True,
            vix_spike_stress_passed=True,
        ),
        combo_trades=_combo_trades(10, 140.0, SPX_IC_MODEL, 2),
        combo_account_nlv_dollars=100_000.0,
        layer1_audit=Layer1AuditInput(options_only=True, defined_risk_only=True),
        bootstrap_resamples=100,
    )
    assert bear.status == "pass"
    assert bear.operational_readiness.zero_dte_readiness_required is False

    # LEAPS passes with 6% premium cap separated from 2% max loss
    leaps = evaluate_strategy_family_gate(
        family="leaps-options",
        seed="py-leaps",
        trades_total=16,
        trades_oos=6,
        regimes_covered=3,
        years_covered=12,
        oos_returns=[0.04] * 16,
        oos_max_drawdown=-0.15,
        trials_total=3,
        calmar=0.7,
        net_alpha_over_underlying=0.03,
        profitable_folds=2,
        regime_split_validated=True,
        parameter_plateau_passed=True,
        annual_roll_friction_included=True,
        combo_trades=_combo_trades(8, 180.0, SWING_MODEL, 2),
        combo_account_nlv_dollars=100_000.0,
        layer1_audit=Layer1AuditInput(
            options_only=True,
            defined_risk_only=True,
            worst_trade_loss_pct_nlv=0.018,
            leaps_premium_pct_nlv=0.055,
        ),
        bootstrap_resamples=100,
    )
    assert leaps.status == "pass"

    # Event calendar non-0DTE clusters by unique event dates and drops Z01-Z08
    ev_obs = [
        DateClusteredEventObservation(f"2025-{(i % 12) + 1:02d}-{(i // 12) + 10:02d}", 0.014, 0.001)
        for i in range(24)
        for _ in range(2)
    ]
    ev = evaluate_strategy_family_gate(
        family="event-calendar-non-0dte",
        seed="py-ev",
        trades_total=48,
        trades_oos=10,
        regimes_covered=1,
        oos_returns=[0.014] * 10,
        oos_max_drawdown=-0.05,
        trials_total=3,
        matched_control=MatchedControlInput(120, 0.005, 0.015),
        event_observations=ev_obs,
        event_widening_verified=True,
        placebo_date_test_passed=True,
        combo_trades=_combo_trades(10, 120.0, SWING_MODEL, 2),
        combo_account_nlv_dollars=100_000.0,
        layer1_audit=Layer1AuditInput(options_only=True, defined_risk_only=True),
        bootstrap_resamples=100,
    )
    assert ev.status == "pilot-only"
    assert ev.clustered_events is not None
    assert ev.clustered_events.raw_observations == 48
    assert ev.clustered_events.unique_event_dates == 24
    assert ev.operational_readiness.zero_dte_readiness_required is False

    # Underlying-signal-only macro-regime fails closed without Stage-2 Option-Twin
    macro_no_twin = evaluate_strategy_family_gate(
        family="macro-regime",
        seed="py-macro-no-twin",
        trades_total=22,
        trades_oos=8,
        regimes_covered=3,
        years_covered=12,
        bars_count=2500,
        oos_returns=[0.015] * 22,
        oos_max_drawdown=-0.08,
        trials_total=3,
        calmar=0.8,
        binomial_baseline_p_value=0.02,
        profitable_folds=2,
        regime_split_validated=True,
        equity_cost_stress=EquityCostStressInput(5.0, 0.6),
        bootstrap_resamples=50,
    )
    assert macro_no_twin.status == "fail"
    assert dict((c.id, c.passed) for c in macro_no_twin.checks)["stage2OptionTwin"] is False

    # Advisory criterion hints match all 6 PROMOTION_GATES and AcceptanceCriterion schema
    for fam in STRATEGY_FAMILY_IDS:
        hints = experiment_gate_criterion_hints(fam)
        assert [h.gate for h in hints] == list(PROMOTION_GATES)
        for h in hints:
            crit = AcceptanceCriterion(
                metric_id=h.metric_id,
                operator=h.operator,
                threshold=h.threshold,
                registered_at=datetime(2026, 12, 18, tzinfo=timezone.utc),
                evidence_ids=("ev-1",),
            )
            assert crit.metric_id == h.metric_id
