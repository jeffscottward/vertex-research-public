"""Verification tests for vertex-gate-profiles-v2 per-family DSR and all 8 Python runner wirings."""
from __future__ import annotations

import pytest

from strategies import noise_band
from strategies.bearish_options_sleeve import validation as bearish_val
from strategies.flow_control import study as flow_study
from strategies.gate_profiles import (
    BearishHedgeInput,
    DateClusteredEventObservation,
    EquityCostStressInput,
    Layer1AuditInput,
    OptionComboCostModel,
    OptionComboTrade,
    OptionTwinCostInput,
)
from strategies.imom import study as imom_study
from strategies.ld34 import study as ld34_study
from strategies.order_flow_amt import study as amt_study
from strategies.qc_ports import allocation as qc_alloc

SWING_MODEL = OptionComboCostModel(
    nbbo_half_spread_cents_per_leg=2.0,
    exit_widening_cents_per_leg=0.0,
    commission_per_contract=0.65,
    exchange_and_occ_fee_per_contract=0.0253,
    multiplier=100.0,
    round_trip_sides=2,
)

WIDENED_MODEL = OptionComboCostModel(
    nbbo_half_spread_cents_per_leg=2.5,
    exit_widening_cents_per_leg=1.5,
    commission_per_contract=0.65,
    exchange_and_occ_fee_per_contract=0.0253,
    multiplier=100.0,
    round_trip_sides=2,
)


def _trades(count: int, gross: float, model: OptionComboCostModel = SWING_MODEL) -> list[OptionComboTrade]:
    return [
        OptionComboTrade(legs=2, gross_pnl_dollars=gross, max_risk_dollars=1000.0, contracts=1, model=model)
        for _ in range(count)
    ]


def test_qc_ports_allocation_per_family_dsr_and_family_gate() -> None:
    good_a = [0.004 if i % 2 == 0 else -0.001 for i in range(120)]
    good_b = [0.003 if i % 3 == 0 else -0.0008 for i in range(120)]
    broken_other = [-0.015 if i % 2 == 0 else 0.001 for i in range(120)]

    entries = {
        "lib/long-calendar-spread-c": {"returns": good_a, "strategyFamily": "swing-options-short-medium"},
        "lib/long-calendar-spread-b": {"returns": good_b, "strategyFamily": "swing-options-short-medium"},
        "broken-0dte": {"returns": broken_other, "strategyFamily": "daily-0dte-options"},
        "broken-intraday": {"returns": broken_other, "strategyFamily": "intraday-non-0dte"},
    }
    res = qc_alloc.per_family_dsr("lib/long-calendar-spread-c", "swing-options-short-medium", entries, min_overlap=10)
    assert res["family"] == "swing-options-short-medium"
    assert res["rawTrials"] == 2
    assert res["excludedOtherFamilyTrials"] == 2
    assert res["deflatedSharpe"] is not None and res["deflatedSharpe"] > 0.90

    # Target belonging to a different family raises ValueError
    with pytest.raises(ValueError, match="belongs to family"):
        qc_alloc.per_family_dsr("broken-0dte", "swing-options-short-medium", entries, min_overlap=10)

    # Family-aware gate_checks pulls v2 profile thresholds
    v2_checks = qc_alloc.gate_checks(
        {
            "trades": 70,
            "sharpe": 0.9,
            "oosSharpe": 0.85,
            "deflatedSharpe": 0.97,
            "maxDrawdown": -0.10,
            "monteCarlo": {"probabilityOfProfit": 0.95, "drawdownP5": -0.15},
        },
        baseline_sharpe=0.4,
        strategy_family="swing-options-short-medium",
    )
    assert all(item["pass"] for item in v2_checks)

    rep = qc_alloc.evaluate_family_gate(
        sleeve="vol premium",
        seed="alloc-v2",
        trades_total=70,
        trades_oos=24,
        regimes_covered=2,
        years_covered=6,
        bars_count=1500,
        oos_returns=[0.01] * 24,
        oos_max_drawdown=-0.10,
        trials_total=4,
        oos_sharpe=0.85,
        deflated_sharpe_probability=0.97,
        fdr_q_value=0.01,
        neighbour_pass_share=0.85,
        profitable_folds=2,
        regime_split_validated=True,
        combo_trades=_trades(10, 120.0),
        combo_account_nlv_dollars=100_000.0,
        layer1_audit=Layer1AuditInput(options_only=True, defined_risk_only=True),
        bootstrap_resamples=50,
    )
    assert rep.family == "swing-options-short-medium"
    assert rep.status == "pass"


def test_bearish_options_sleeve_v2_gate_and_remaining_6_runners() -> None:
    # 1. bearish_options_sleeve
    bear = bearish_val.evaluate_v2_gates(
        seed="rb-put-tp50",
        trades_total=35,
        trades_oos=15,
        oos_returns=[0.015] * 15,
        oos_max_drawdown=-0.12,
        trials_total=6,
        years_covered=20,
        bearish_hedge=BearishHedgeInput(
            positive_bear_regimes=3,
            total_bear_regimes=3,
            portfolio_max_dd_reduction_rel=0.20,
            portfolio_calmar_lift_rel=0.15,
            always_on_put_baseline_sharpe_delta=0.58,
            annual_bull_carry_drag_pct_nlv=0.01,
            anti_chase_bounce_verified=True,
            vix_spike_stress_passed=True,
        ),
        combo_trades=_trades(10, 140.0, WIDENED_MODEL),
        combo_account_nlv_dollars=100_000.0,
        layer1_audit=Layer1AuditInput(options_only=True, defined_risk_only=True),
        bootstrap_resamples=50,
    )
    assert bear.family == "bearish-hedge-sleeve"
    assert bear.status == "pass"

    # 2-4. intraday-non-0dte runners: imom, noise_band, order_flow_amt
    intraday_kwargs = dict(
        seed="intra-runner",
        trades_total=220,
        trades_oos=65,
        regimes_covered=2,
        years_covered=3,
        bars_count=1500,
        oos_returns=[0.006] * 65,
        oos_max_drawdown=-0.08,
        trials_total=5,
        oos_sharpe=1.05,
        profit_factor=1.35,
        deflated_sharpe_probability=0.97,
        pbo=0.10,
        fdr_q_value=0.01,
        neighbour_pass_share=0.80,
        profitable_folds=2,
        regime_split_validated=True,
        intraday_quote_freshness_verified=True,
        equity_cost_stress=EquityCostStressInput(2.0, 0.8),
        option_twin=OptionTwinCostInput(
            trades=_trades(10, 120.0),
            account_nlv_dollars=100_000.0,
            trade_through_limit_fills_verified=True,
        ),
        bootstrap_resamples=50,
    )
    for mod in (imom_study, noise_band, amt_study):
        assert mod.STRATEGY_FAMILY == "intraday-non-0dte"
        report = mod.evaluate_family_gate(**intraday_kwargs)
        assert report.family == "intraday-non-0dte"
        assert report.status == "pass"

    # 5-6. trend-following runners: ld34, volspike
    trend_kwargs = dict(
        seed="trend-runner",
        trades_total=60,
        trades_oos=20,
        regimes_covered=3,
        years_covered=12,
        bars_count=2600,
        oos_returns=[0.012] * 20,
        oos_max_drawdown=-0.12,
        trials_total=8,
        calmar=0.75,
        profit_factor=1.45,
        avg_win_to_loss_ratio=1.8,
        deflated_sharpe_probability=0.97,
        pbo=0.15,
        fdr_q_value=0.02,
        profitable_folds=2,
        regime_split_validated=True,
        equity_cost_stress=EquityCostStressInput(5.0, 0.6),
        option_twin=OptionTwinCostInput(
            trades=_trades(10, 120.0),
            account_nlv_dollars=100_000.0,
        ),
        bootstrap_resamples=50,
    )
    assert ld34_study.STRATEGY_FAMILY == "trend-following"
    ld34_report = ld34_study.evaluate_family_gate(**trend_kwargs)
    assert ld34_report.family == "trend-following"
    assert ld34_report.status == "pass"

    # 7. flow_control runner: multi-symbol observations override trades_total with clustered N_events
    assert flow_study.STRATEGY_FAMILY == "intraday-non-0dte"
    flow_clustered_fail = flow_study.evaluate_family_gate(
        **{
            **intraday_kwargs,
            "event_observations": [
                DateClusteredEventObservation(f"2026-01-{(i % 20) + 1:02d}", 0.006, 0.001)
                for i in range(40)
            ],
        }
    )
    assert flow_clustered_fail.family == "intraday-non-0dte"
    assert flow_clustered_fail.status == "fail"
    min_trades_chk = next(c for c in flow_clustered_fail.checks if c.id == "minTrades")
    assert min_trades_chk.passed is False
    assert min_trades_chk.value == 20.0

    # When 200+ unique dates exist, clustered intraday-non-0dte passes cleanly
    flow_rep = flow_study.evaluate_family_gate(**intraday_kwargs)
    assert flow_rep.family == "intraday-non-0dte"
    assert flow_rep.status == "pass"


def test_volspike_runner_v2_wiring() -> None:
    pytest.importorskip("numpy")
    from strategies.volspike import study as volspike_study

    assert volspike_study.STRATEGY_FAMILY == "trend-following"
    report = volspike_study.evaluate_family_gate(
        seed="volspike-v2",
        trades_total=60,
        trades_oos=20,
        regimes_covered=3,
        years_covered=12,
        bars_count=2600,
        oos_returns=[0.012] * 20,
        oos_max_drawdown=-0.12,
        trials_total=8,
        calmar=0.75,
        profit_factor=1.45,
        avg_win_to_loss_ratio=1.8,
        deflated_sharpe_probability=0.97,
        pbo=0.15,
        fdr_q_value=0.02,
        profitable_folds=2,
        regime_split_validated=True,
        equity_cost_stress=EquityCostStressInput(5.0, 0.6),
        option_twin=OptionTwinCostInput(
            trades=_trades(10, 120.0),
            account_nlv_dollars=100_000.0,
        ),
        bootstrap_resamples=50,
    )
    assert report.family == "trend-following"
    assert report.status == "pass"
