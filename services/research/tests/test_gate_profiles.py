"""Offline unit tests for Layer 1 safety floor, Layer 2 strategy-family profiles,
and cents/leg NBBO combo spread stress."""
from __future__ import annotations

import json
import math
from dataclasses import FrozenInstanceError
from datetime import datetime, timezone

import pytest

from backtesting.lineage import AcceptanceCriterion
from strategies.gate_profiles import (
    GATE_PROFILE_VERSION,
    LAYER1_UNIVERSAL_SAFETY_RULES,
    STRATEGY_FAMILY_GATE_PROFILES,
    STRATEGY_FAMILY_IDS,
    Layer1AuditInput,
    MatchedControlInput,
    OptionComboCostModel,
    OptionComboTrade,
    block_bootstrap_drawdown,
    block_bootstrap_mean_ci,
    combo_spread_cost_dollars,
    cvar95,
    evaluate_combo_spread_stress,
    evaluate_strategy_family_gate,
    experiment_gate_criterion_hints,
    export_gate_profiles_json,
    get_gate_profile,
)
from strategies.quant import PROMOTION_GATES

SPX_IC_MODEL = OptionComboCostModel(
    nbbo_half_spread_cents_per_leg=5.0,
    exit_widening_cents_per_leg=2.0,
    commission_per_contract=0.65,
    exchange_and_occ_fee_per_contract=0.0253,
    multiplier=100.0,
    round_trip_sides=2,
)


def _positive_returns(count: int) -> list[float]:
    return [-0.008 if i % 9 == 0 else 0.006 for i in range(count)]


def _combo_trades(count: int, gross_pnl: float) -> list[OptionComboTrade]:
    return [
        OptionComboTrade(
            legs=4,
            contracts=1,
            gross_pnl_dollars=gross_pnl,
            max_risk_dollars=1000.0,
            model=SPX_IC_MODEL,
        )
        for _ in range(count)
    ]


def test_layer1_and_layer2_profiles_are_frozen_and_complete() -> None:
    assert len(STRATEGY_FAMILY_IDS) == 6
    assert LAYER1_UNIVERSAL_SAFETY_RULES.execution_authority == "none"
    assert LAYER1_UNIVERSAL_SAFETY_RULES.max_loss_pct_nlv == 0.02
    assert len(LAYER1_UNIVERSAL_SAFETY_RULES.zero_dte_live_readiness_gates) == 8

    with pytest.raises(FrozenInstanceError):
        LAYER1_UNIVERSAL_SAFETY_RULES.max_loss_pct_nlv = 0.05  # type: ignore[misc]

    for family in STRATEGY_FAMILY_IDS:
        profile = get_gate_profile(family)
        assert profile.version == GATE_PROFILE_VERSION
        assert profile.metrics.max_single_trade_loss_pct_nlv == 0.02
        with pytest.raises(FrozenInstanceError):
            profile.metrics.max_single_trade_loss_pct_nlv = 0.05  # type: ignore[misc]

    with pytest.raises(ValueError, match="Unknown strategy family"):
        get_gate_profile("unknown-family")

    dumped = json.loads(export_gate_profiles_json())
    assert dumped["layer1"]["version"] == "layer1-safety-v1"
    assert set(dumped["profiles"].keys()) == set(STRATEGY_FAMILY_IDS)


def test_combo_spread_stress_ladder_and_layer1_cap() -> None:
    gross = combo_spread_cost_dollars(4, 1, 0.0, SPX_IC_MODEL)
    assert gross.total_cost_dollars == 0.0

    base_1x = combo_spread_cost_dollars(4, 1, 1.0, SPX_IC_MODEL)
    assert math.isclose(base_1x.spread_dollars, 48.0, rel_tol=1e-9)
    assert math.isclose(base_1x.fee_dollars, 5.4024, rel_tol=1e-9)

    # Gross $90 survives 1.5x ($77.4024) but turns negative at 2x ($101.4024) -> pass + diagnostic warning
    report = evaluate_combo_spread_stress(
        _combo_trades(4, 90.0),
        default_model=SPX_IC_MODEL,
        account_nlv_dollars=100_000.0,
        require_exit_widening=True,
    )
    assert report.execution_authority == "none"
    assert report.passed is True
    assert report.diagnostic_survived is False
    assert "diagnostic_2x_spread_stress_negative" in report.warnings

    # Oversized NDX 100-wide ($8,599 > 2% of $100k) triggers Layer 1 violation
    oversized = evaluate_combo_spread_stress(
        [OptionComboTrade(legs=4, contracts=1, gross_pnl_dollars=400.0, max_risk_dollars=8599.0, model=SPX_IC_MODEL)],
        account_nlv_dollars=100_000.0,
    )
    assert oversized.passed is False
    assert "layer1_max_risk_exceeds_2pct_nlv" in oversized.layer1_violations

    # Empty trades fail closed
    empty = evaluate_combo_spread_stress([], default_model=SPX_IC_MODEL)
    assert empty.passed is False
    assert empty.failure_reasons == ("empty_trades",)

    # Zero spread or zero fees rejected
    with pytest.raises(ValueError):
        combo_spread_cost_dollars(4, 1, 0.0, OptionComboCostModel(nbbo_half_spread_cents_per_leg=0.0))
    with pytest.raises(ValueError):
        combo_spread_cost_dollars(
            4,
            1,
            1.0,
            OptionComboCostModel(
                nbbo_half_spread_cents_per_leg=5.0,
                commission_per_contract=0.0,
                exchange_and_occ_fee_per_contract=0.0,
            ),
        )


def test_cvar95_and_block_bootstrap_clamping() -> None:
    assert cvar95([]) is None
    assert cvar95([0.01, -0.02, -0.02, 0.005, 0.004, 0.003, 0.002, 0.001]) == -0.02

    rets = [0.01, -0.005, 0.008, 0.004, -0.003, 0.009, 0.002, -0.004, 0.007, 0.005]
    ci = block_bootstrap_mean_ci(rets, 20, 200, "py-clamp")
    assert ci is not None
    assert ci.effective_block_length == 3
    assert ci.ci_upper > ci.ci_lower

    dd = block_bootstrap_drawdown(rets, 20, 200, "py-clamp")
    assert dd is not None
    assert dd.effective_block_length == 3
    assert dd.drawdown_p5 <= 0.0


def test_daily_0dte_and_rare_event_profiles_and_dsr_modes() -> None:
    # Daily 0DTE with skew < -1.5 treats DSR diagnostically while enforcing M<=5, PBO, CVaR95, matched control, and 1.5x NBBO
    daily = evaluate_strategy_family_gate(
        family="daily-0dte-options",
        seed="py-0dte",
        trades_total=160,
        trades_oos=55,
        regimes_covered=2,
        oos_returns=_positive_returns(55),
        oos_max_drawdown=-0.07,
        trials_total=4,
        oos_return_skew=-2.1,
        deflated_sharpe_probability=0.35,
        pbo=0.14,
        regime_split_validated=True,
        matched_control=MatchedControlInput(55, 0.001, 0.004),
        combo_trades=_combo_trades(55, 92.0),
        combo_default_model=SPX_IC_MODEL,
        account_nlv_dollars=100_000.0,
        layer1_audit=Layer1AuditInput(options_only=True, defined_risk_only=True),
        pin_risk_audited=True,
        settlement_type="cash",
        bootstrap_resamples=200,
    )
    assert daily.research_validation_passed is True
    assert daily.status == "pass"
    assert "dsr_diagnostic_due_to_negative_skew" in daily.warnings
    assert "diagnostic_2x_spread_stress_negative" in daily.warnings
    assert daily.operational_readiness.live_deployment_blocked is True
    assert len(daily.operational_readiness.missing_readiness_gates) == 8

    # Rare-event 4x/yr triple witching: DSR exempt, n=27 -> pilot-only, M<=3
    rare = evaluate_strategy_family_gate(
        family="rare-event-options",
        seed="py-rare",
        trades_total=27,
        trades_oos=12,
        regimes_covered=1,
        events_per_year=4.0,
        oos_returns=[0.012] * 12,
        oos_max_drawdown=-0.04,
        trials_total=3,
        deflated_sharpe_probability=0.016,
        matched_control=MatchedControlInput(120, 0.002, 0.009),
        combo_trades=_combo_trades(12, 130.0),
        combo_default_model=SPX_IC_MODEL,
        account_nlv_dollars=100_000.0,
        layer1_audit=Layer1AuditInput(options_only=True, defined_risk_only=True),
        pin_risk_audited=True,
        settlement_type="cash",
        bootstrap_resamples=200,
    )
    assert rare.research_validation_passed is True
    assert rare.status == "pilot-only"
    assert rare.pilot_status == "low-power-pilot"
    assert "low_power_pilot" in rare.warnings
    assert rare.loo_shock is not None and rare.loo_shock.loo_passed and rare.loo_shock.shock_passed

    # Equity bps refused for option families
    refused = evaluate_strategy_family_gate(
        family="swing-options",
        seed="py-swing-refuse",
        trades_total=70,
        trades_oos=24,
        bars_count=600,
        regimes_covered=2,
        oos_returns=_positive_returns(24),
        oos_max_drawdown=-0.12,
        trials_total=5,
        oos_sharpe=0.9,
        deflated_sharpe_probability=0.97,
        fdr_q_value=0.01,
        neighbour_pass_share=0.8,
        profitable_folds=2,
        equity_cost_bps=5.0,
        equity_stressed_oos_sharpe=0.8,
        layer1_audit=Layer1AuditInput(options_only=True, defined_risk_only=True),
        bootstrap_resamples=100,
    )
    assert refused.research_validation_passed is False


def test_experiment_gate_criterion_hints_match_promotion_gates_and_exact_decimals() -> None:
    for family in STRATEGY_FAMILY_IDS:
        hints = experiment_gate_criterion_hints(family)
        assert {h.gate for h in hints} == set(PROMOTION_GATES)
        for hint in hints:
            assert hint.advisory is True
            # Verify canonical exact-decimal compatibility with backtesting.lineage.AcceptanceCriterion
            criterion = AcceptanceCriterion(
                metric_id=hint.metric_id,
                operator=hint.operator,
                threshold=hint.threshold,
                registered_at=datetime(2026, 12, 17, tzinfo=timezone.utc),
                evidence_ids=("ev-gate-profile-hint",),
            )
            assert criterion.threshold == hint.threshold


def test_python_input_validation_and_domain_guards() -> None:
    # Negative or NaN worst_trade_loss_pct_nlv raises ValueError (cannot bypass Layer 1 2% cap)
    for bad_loss in (-0.05, math.nan, math.inf):
        with pytest.raises(ValueError, match="worst_trade_loss_pct_nlv"):
            evaluate_strategy_family_gate(
                family="daily-0dte-options",
                seed="py-bad-loss",
                trades_total=10,
                trades_oos=5,
                regimes_covered=2,
                oos_returns=[0.01] * 5,
                oos_max_drawdown=-0.05,
                trials_total=1,
                layer1_audit=Layer1AuditInput(
                    options_only=True,
                    defined_risk_only=True,
                    worst_trade_loss_pct_nlv=bad_loss,
                ),
            )

    # Negative / non-int trades_total, trades_oos, regimes_covered raise ValueError (matching TS)
    with pytest.raises(ValueError, match="trades_total"):
        evaluate_strategy_family_gate(
            family="macro-regime",
            seed="py-neg-trades",
            trades_total=-1,
            trades_oos=10,
            regimes_covered=3,
            oos_returns=[0.01] * 5,
            oos_max_drawdown=-0.05,
            trials_total=1,
        )

    # Out-of-domain probabilities and inverted matched-control CI fail closed
    bad = evaluate_strategy_family_gate(
        family="intraday-momentum",
        seed="py-bad-domain",
        trades_total=200,
        trades_oos=60,
        bars_count=600,
        regimes_covered=2,
        oos_returns=_positive_returns(20),
        oos_max_drawdown=-0.05,
        trials_total=5,
        oos_sharpe=math.inf,
        profit_factor=math.inf,
        deflated_sharpe_probability=1.2,
        pbo=-0.1,
        fdr_q_value=-math.inf,
        neighbour_pass_share=math.inf,
        profitable_folds=2,
        equity_cost_bps=5.0,
        equity_stressed_oos_sharpe=math.inf,
        bootstrap_resamples=50,
    )
    by_id = {c.id: c.passed for c in bad.checks}
    assert by_id["oosSharpe"] is False
    assert by_id["profitFactor"] is False
    assert by_id["deflatedSharpe"] is False
    assert by_id["pbo"] is False
    assert by_id["fdr"] is False
    assert by_id["neighbours"] is False
    assert by_id["costStress"] is False

    inv = evaluate_strategy_family_gate(
        family="rare-event-options",
        seed="py-inv-ci",
        trades_total=27,
        trades_oos=12,
        regimes_covered=1,
        events_per_year=4.0,
        oos_returns=[0.012] * 12,
        oos_max_drawdown=-0.04,
        trials_total=2,
        matched_control=MatchedControlInput(120, 0.05, 0.01),
        combo_trades=_combo_trades(12, 130.0),
        combo_default_model=SPX_IC_MODEL,
        account_nlv_dollars=100_000.0,
        layer1_audit=Layer1AuditInput(options_only=True, defined_risk_only=True),
        pin_risk_audited=True,
        bootstrap_resamples=50,
    )
    assert dict((c.id, c.passed) for c in inv.checks)["matchedControl"] is False
