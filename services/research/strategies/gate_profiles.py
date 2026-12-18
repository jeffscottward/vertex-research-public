"""Layer 1 hard owner safety floor, Layer 2 strategy-family validation profiles (`vertex-gate-profiles-v2`),
cents/leg NBBO combo spread stress, Stage-2 Option-Twin cost gate, and date-clustered event helpers.

Pure Python standard library only (no numpy/scipy) so the module runs directly
under plain Python 3.12+ for cross-language parity checks with TypeScript
(`packages/api/src/contracts/gate-profiles.ts`, `option-combo-stress.ts`, and
`gate-profiles.ts`).

Research validation only: `execution_authority` is always `"none"` and
`operational_readiness` never marks `ZERO_DTE_GATES` (`Z01-Z08`) passed.
"""
from __future__ import annotations

import json
import math
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Literal

GATE_PROFILE_VERSION = "vertex-gate-profiles-v2"
DEFAULT_BOOTSTRAP_RESAMPLES = 1000
CENTS_PER_DOLLAR = 100.0
CAP_EPSILON = 1e-6

StrategyFamily = Literal[
    "macro-regime",
    "trend-following",
    "swing-mean-reversion",
    "intraday-non-0dte",
    "swing-options-short-medium",
    "leaps-options",
    "bearish-hedge-sleeve",
    "event-calendar-non-0dte",
    "daily-0dte-options",
    "rare-event-0dte-options",
]

STRATEGY_FAMILY_IDS: tuple[StrategyFamily, ...] = (
    "macro-regime",
    "trend-following",
    "swing-mean-reversion",
    "intraday-non-0dte",
    "swing-options-short-medium",
    "leaps-options",
    "bearish-hedge-sleeve",
    "event-calendar-non-0dte",
    "daily-0dte-options",
    "rare-event-0dte-options",
)

LEGACY_STRATEGY_FAMILY_ALIASES: dict[str, StrategyFamily] = {
    "intraday-momentum": "intraday-non-0dte",
    "rare-event-options": "rare-event-0dte-options",
    "swing-options": "swing-options-short-medium",
}

ResearchScope = Literal["underlying-signal-only", "defined-risk-options"]
EvaluationMode = Literal["standalone", "portfolio-marginal-and-crisis-alpha"]
OosMode = Literal[
    "expanding-wf",
    "multi-regime-wf",
    "purged-wf",
    "purged-rolling-wf",
    "bear-regime-conditional",
    "matched-control-paired",
    "purged-holdout",
]
DsrMode = Literal[
    "per-family-neff",
    "diagnostic-when-skewed",
    "exempt-low-frequency",
    "active-regime-or-portfolio-delta",
    "exempt",
]
BootstrapMethod = Literal[
    "block",
    "calendar-year-block",
    "regime-stratified-block",
    "leave-one-out-shock",
]
BlockLengthMode = Literal["fixed", "max-hold-days", "max-dte-hold", "calendar-year"]
CostModelKind = Literal["equity-bps", "option-combo-cents-per-leg"]


def resolve_strategy_family(value: str) -> StrategyFamily:
    """Resolves a canonical v2 StrategyFamily ID or a legacy v1 alias to its canonical v2 ID."""
    resolved = LEGACY_STRATEGY_FAMILY_ALIASES.get(value, value)
    if resolved not in STRATEGY_FAMILY_GATE_PROFILES:
        raise ValueError(f"Unknown strategy family: {value!r}")
    return resolved  # type: ignore[return-value]


@dataclass(frozen=True)
class Layer1SafetyRules:
    version: str
    execution_authority: Literal["none"]
    options_only_no_shares_ever: bool
    defined_risk_always: bool
    max_loss_pct_nlv: float
    short_dated_premium_cap_pct_nlv: float
    leaps_premium_cap_pct_nlv: float
    low_priced_csp_policy_max_loss_pct_nlv: float
    loser_exit_trading_days_before_expiry: int
    winner_expiry_close_et: str
    never_exercise: bool
    short_option_exclusions: tuple[str, ...]
    fail_closed_live_gates: tuple[str, ...]
    zero_dte_live_readiness_gates: tuple[str, ...]
    requires_human_approval_for_live: bool

    def to_camel_dict(self) -> dict[str, object]:
        return {
            "definedRiskAlways": self.defined_risk_always,
            "executionAuthority": self.execution_authority,
            "failClosedLiveGates": list(self.fail_closed_live_gates),
            "leapsPremiumCapPctNlv": self.leaps_premium_cap_pct_nlv,
            "loserExitTradingDaysBeforeExpiry": self.loser_exit_trading_days_before_expiry,
            "lowPricedCspPolicyMaxLossPctNlv": self.low_priced_csp_policy_max_loss_pct_nlv,
            "maxLossPctNlv": self.max_loss_pct_nlv,
            "neverExercise": self.never_exercise,
            "optionsOnlyNoSharesEver": self.options_only_no_shares_ever,
            "requiresHumanApprovalForLive": self.requires_human_approval_for_live,
            "shortDatedPremiumCapPctNlv": self.short_dated_premium_cap_pct_nlv,
            "shortOptionExclusions": list(self.short_option_exclusions),
            "version": self.version,
            "winnerExpiryCloseEt": self.winner_expiry_close_et,
            "zeroDteLiveReadinessGates": list(self.zero_dte_live_readiness_gates),
        }


LAYER1_UNIVERSAL_SAFETY_RULES = Layer1SafetyRules(
    version="layer1-safety-v1",
    execution_authority="none",
    options_only_no_shares_ever=True,
    defined_risk_always=True,
    max_loss_pct_nlv=0.02,
    short_dated_premium_cap_pct_nlv=0.02,
    leaps_premium_cap_pct_nlv=0.06,
    low_priced_csp_policy_max_loss_pct_nlv=0.02,
    loser_exit_trading_days_before_expiry=3,
    winner_expiry_close_et="15:45",
    never_exercise=True,
    short_option_exclusions=(
        "3x-leveraged-etfs",
        "earnings-week",
        "unacceptable-30pct-drawdown-underlyings",
    ),
    fail_closed_live_gates=("jev", "net-drift-gex"),
    zero_dte_live_readiness_gates=(
        "Z01",
        "Z02",
        "Z03",
        "Z04",
        "Z05",
        "Z06",
        "Z07",
        "Z08",
    ),
    requires_human_approval_for_live=True,
)


@dataclass(frozen=True)
class SampleRules:
    min_trades_total: int
    min_trades_oos: int
    min_bars: int | None
    min_years: int | None
    min_regimes: int
    min_control_sessions: int | None
    low_power_pilot_threshold: int | None
    max_events_per_year: float | None
    cluster_by_event_date: bool


@dataclass(frozen=True)
class OosAndWalkForwardRules:
    mode: OosMode
    in_sample_fraction: float
    forward_folds: int
    min_profitable_folds: int
    require_regime_split: bool
    regime_split_dimensions: tuple[str, ...]
    require_matched_control: bool
    drop_standalone_bull_folds: bool


@dataclass(frozen=True)
class MetricRules:
    oos_sharpe_min: float | None
    calmar_min: float | None
    profit_factor_min: float | None
    avg_win_to_loss_min: float | None
    require_positive_expectancy_ci: bool
    require_positive_alpha_net_of_roll: bool
    max_oos_drawdown_min: float
    max_single_trade_loss_pct_nlv: float
    cvar95_min_pct_nlv: float | None
    portfolio_max_dd_reduction_rel_min: float | None
    portfolio_calmar_lift_rel_min: float | None
    beat_always_on_put_baseline_sharpe_delta_min: float | None
    max_annual_bull_carry_drag_pct_nlv: float | None


@dataclass(frozen=True)
class MultipleTestingRules:
    dsr_mode: DsrMode
    deflated_sharpe_min: float | None
    dsr_skew_diagnostic_threshold: float | None
    max_pre_registered_hypotheses: int | None
    binomial_baseline_p_max: float | None
    pbo_max: float | None
    fdr_alpha: float | None
    neighbour_share_min: float | None
    require_parameter_plateau: bool
    require_placebo_date_test: bool


@dataclass(frozen=True)
class BootstrapAndStressRules:
    bootstrap_method: BootstrapMethod
    block_length_mode: BlockLengthMode
    default_block_length: int
    drawdown_p5_min: float | None
    probability_of_profit_min: float
    consecutive_max_loss_shock_count: int | None
    require_vix_spike_widening_stress: bool


@dataclass(frozen=True)
class CostModelRules:
    kind: CostModelKind
    pass_stress_multiple: float
    diagnostic_stress_multiple: float | None
    stage2_option_twin_required: bool
    option_twin_pass_stress_multiple: float | None
    option_twin_diagnostic_stress_multiple: float | None
    max_option_spread_share_of_gross_edge: float | None
    require_exit_widening: bool
    require_event_widening: bool
    require_pin_audit: bool
    require_liquidity_gate_v2: bool
    require_trade_through_limit_fill: bool
    include_annual_roll_friction: bool


@dataclass(frozen=True)
class OperationalRules:
    zero_dte_readiness_required: bool
    prefer_cash_settled_index: bool
    short_option_exclusion_lint: bool
    require_intraday_quote_freshness: bool
    require_anti_chase_bounce_check: bool
    block_short_options_in_earnings_week: bool
    leaps_premium_cap_pct_nlv: float | None


@dataclass(frozen=True)
class GateProfile:
    family: StrategyFamily
    label: str
    version: str
    research_scope: ResearchScope
    evaluation_mode: EvaluationMode
    dte_band: tuple[int, int] | None
    sample: SampleRules
    oos_and_walk_forward: OosAndWalkForwardRules
    metrics: MetricRules
    multiple_testing: MultipleTestingRules
    bootstrap_and_stress: BootstrapAndStressRules
    cost_model: CostModelRules
    operational: OperationalRules

    def to_camel_dict(self) -> dict[str, object]:
        return {
            "bootstrapAndStress": {
                "blockLengthMode": self.bootstrap_and_stress.block_length_mode,
                "bootstrapMethod": self.bootstrap_and_stress.bootstrap_method,
                "consecutiveMaxLossShockCount": self.bootstrap_and_stress.consecutive_max_loss_shock_count,
                "defaultBlockLength": self.bootstrap_and_stress.default_block_length,
                "drawdownP5Min": self.bootstrap_and_stress.drawdown_p5_min,
                "probabilityOfProfitMin": self.bootstrap_and_stress.probability_of_profit_min,
                "requireVixSpikeWideningStress": self.bootstrap_and_stress.require_vix_spike_widening_stress,
            },
            "costModel": {
                "diagnosticStressMultiple": self.cost_model.diagnostic_stress_multiple,
                "includeAnnualRollFriction": self.cost_model.include_annual_roll_friction,
                "kind": self.cost_model.kind,
                "maxOptionSpreadShareOfGrossEdge": self.cost_model.max_option_spread_share_of_gross_edge,
                "optionTwinDiagnosticStressMultiple": self.cost_model.option_twin_diagnostic_stress_multiple,
                "optionTwinPassStressMultiple": self.cost_model.option_twin_pass_stress_multiple,
                "passStressMultiple": self.cost_model.pass_stress_multiple,
                "requireEventWidening": self.cost_model.require_event_widening,
                "requireExitWidening": self.cost_model.require_exit_widening,
                "requireLiquidityGateV2": self.cost_model.require_liquidity_gate_v2,
                "requirePinAudit": self.cost_model.require_pin_audit,
                "requireTradeThroughLimitFill": self.cost_model.require_trade_through_limit_fill,
                "stage2OptionTwinRequired": self.cost_model.stage2_option_twin_required,
            },
            "dteBand": None if self.dte_band is None else list(self.dte_band),
            "evaluationMode": self.evaluation_mode,
            "family": self.family,
            "label": self.label,
            "metrics": {
                "avgWinToLossMin": self.metrics.avg_win_to_loss_min,
                "beatAlwaysOnPutBaselineSharpeDeltaMin": self.metrics.beat_always_on_put_baseline_sharpe_delta_min,
                "calmarMin": self.metrics.calmar_min,
                "cvar95MinPctNlv": self.metrics.cvar95_min_pct_nlv,
                "maxAnnualBullCarryDragPctNlv": self.metrics.max_annual_bull_carry_drag_pct_nlv,
                "maxOosDrawdownMin": self.metrics.max_oos_drawdown_min,
                "maxSingleTradeLossPctNlv": self.metrics.max_single_trade_loss_pct_nlv,
                "oosSharpeMin": self.metrics.oos_sharpe_min,
                "portfolioCalmarLiftRelMin": self.metrics.portfolio_calmar_lift_rel_min,
                "portfolioMaxDdReductionRelMin": self.metrics.portfolio_max_dd_reduction_rel_min,
                "profitFactorMin": self.metrics.profit_factor_min,
                "requirePositiveAlphaNetOfRoll": self.metrics.require_positive_alpha_net_of_roll,
                "requirePositiveExpectancyCi": self.metrics.require_positive_expectancy_ci,
            },
            "multipleTesting": {
                "binomialBaselinePMax": self.multiple_testing.binomial_baseline_p_max,
                "deflatedSharpeMin": self.multiple_testing.deflated_sharpe_min,
                "dsrMode": self.multiple_testing.dsr_mode,
                "dsrSkewDiagnosticThreshold": self.multiple_testing.dsr_skew_diagnostic_threshold,
                "fdrAlpha": self.multiple_testing.fdr_alpha,
                "maxPreRegisteredHypotheses": self.multiple_testing.max_pre_registered_hypotheses,
                "neighbourShareMin": self.multiple_testing.neighbour_share_min,
                "pboMax": self.multiple_testing.pbo_max,
                "requireParameterPlateau": self.multiple_testing.require_parameter_plateau,
                "requirePlaceboDateTest": self.multiple_testing.require_placebo_date_test,
            },
            "oosAndWalkForward": {
                "dropStandaloneBullFolds": self.oos_and_walk_forward.drop_standalone_bull_folds,
                "forwardFolds": self.oos_and_walk_forward.forward_folds,
                "inSampleFraction": self.oos_and_walk_forward.in_sample_fraction,
                "minProfitableFolds": self.oos_and_walk_forward.min_profitable_folds,
                "mode": self.oos_and_walk_forward.mode,
                "regimeSplitDimensions": list(self.oos_and_walk_forward.regime_split_dimensions),
                "requireMatchedControl": self.oos_and_walk_forward.require_matched_control,
                "requireRegimeSplit": self.oos_and_walk_forward.require_regime_split,
            },
            "operational": {
                "blockShortOptionsInEarningsWeek": self.operational.block_short_options_in_earnings_week,
                "leapsPremiumCapPctNlv": self.operational.leaps_premium_cap_pct_nlv,
                "preferCashSettledIndex": self.operational.prefer_cash_settled_index,
                "requireAntiChaseBounceCheck": self.operational.require_anti_chase_bounce_check,
                "requireIntradayQuoteFreshness": self.operational.require_intraday_quote_freshness,
                "shortOptionExclusionLint": self.operational.short_option_exclusion_lint,
                "zeroDteReadinessRequired": self.operational.zero_dte_readiness_required,
            },
            "researchScope": self.research_scope,
            "sample": {
                "clusterByEventDate": self.sample.cluster_by_event_date,
                "lowPowerPilotThreshold": self.sample.low_power_pilot_threshold,
                "maxEventsPerYear": self.sample.max_events_per_year,
                "minBars": self.sample.min_bars,
                "minControlSessions": self.sample.min_control_sessions,
                "minRegimes": self.sample.min_regimes,
                "minTradesOos": self.sample.min_trades_oos,
                "minTradesTotal": self.sample.min_trades_total,
                "minYears": self.sample.min_years,
            },
            "version": self.version,
        }


STRATEGY_FAMILY_GATE_PROFILES: dict[StrategyFamily, GateProfile] = {
    "macro-regime": GateProfile(
        family="macro-regime",
        label="Macro / Regime / Re-Entry",
        version=GATE_PROFILE_VERSION,
        research_scope="underlying-signal-only",
        evaluation_mode="standalone",
        dte_band=None,
        sample=SampleRules(
            min_trades_total=8,
            min_trades_oos=3,
            min_bars=500,
            min_years=10,
            min_regimes=3,
            min_control_sessions=None,
            low_power_pilot_threshold=20,
            max_events_per_year=None,
            cluster_by_event_date=False,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            mode="expanding-wf",
            in_sample_fraction=0.6,
            forward_folds=3,
            min_profitable_folds=2,
            require_regime_split=True,
            regime_split_dimensions=(),
            require_matched_control=False,
            drop_standalone_bull_folds=False,
        ),
        metrics=MetricRules(
            oos_sharpe_min=None,
            calmar_min=0.5,
            profit_factor_min=None,
            avg_win_to_loss_min=None,
            require_positive_expectancy_ci=False,
            require_positive_alpha_net_of_roll=False,
            max_oos_drawdown_min=-0.2,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=None,
            portfolio_max_dd_reduction_rel_min=None,
            portfolio_calmar_lift_rel_min=None,
            beat_always_on_put_baseline_sharpe_delta_min=None,
            max_annual_bull_carry_drag_pct_nlv=None,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="exempt-low-frequency",
            deflated_sharpe_min=None,
            dsr_skew_diagnostic_threshold=None,
            max_pre_registered_hypotheses=5,
            binomial_baseline_p_max=0.05,
            pbo_max=None,
            fdr_alpha=None,
            neighbour_share_min=None,
            require_parameter_plateau=False,
            require_placebo_date_test=False,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="block",
            block_length_mode="fixed",
            default_block_length=20,
            drawdown_p5_min=-0.25,
            probability_of_profit_min=0.8,
            consecutive_max_loss_shock_count=None,
            require_vix_spike_widening_stress=False,
        ),
        cost_model=CostModelRules(
            kind="equity-bps",
            pass_stress_multiple=2.0,
            diagnostic_stress_multiple=None,
            stage2_option_twin_required=True,
            option_twin_pass_stress_multiple=1.5,
            option_twin_diagnostic_stress_multiple=2.0,
            max_option_spread_share_of_gross_edge=None,
            require_exit_widening=False,
            require_event_widening=False,
            require_pin_audit=False,
            require_liquidity_gate_v2=False,
            require_trade_through_limit_fill=False,
            include_annual_roll_friction=False,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=False,
            prefer_cash_settled_index=False,
            short_option_exclusion_lint=False,
            require_intraday_quote_freshness=False,
            require_anti_chase_bounce_check=False,
            block_short_options_in_earnings_week=False,
            leaps_premium_cap_pct_nlv=None,
        ),
    ),
    "trend-following": GateProfile(
        family="trend-following",
        label="Trend-Following (CTA / Breakout)",
        version=GATE_PROFILE_VERSION,
        research_scope="underlying-signal-only",
        evaluation_mode="standalone",
        dte_band=None,
        sample=SampleRules(
            min_trades_total=50,
            min_trades_oos=15,
            min_bars=500,
            min_years=10,
            min_regimes=3,
            min_control_sessions=None,
            low_power_pilot_threshold=None,
            max_events_per_year=None,
            cluster_by_event_date=False,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            mode="multi-regime-wf",
            in_sample_fraction=0.6,
            forward_folds=3,
            min_profitable_folds=2,
            require_regime_split=True,
            regime_split_dimensions=(),
            require_matched_control=False,
            drop_standalone_bull_folds=False,
        ),
        metrics=MetricRules(
            oos_sharpe_min=None,
            calmar_min=0.5,
            profit_factor_min=1.25,
            avg_win_to_loss_min=1.5,
            require_positive_expectancy_ci=False,
            require_positive_alpha_net_of_roll=False,
            max_oos_drawdown_min=-0.25,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=None,
            portfolio_max_dd_reduction_rel_min=None,
            portfolio_calmar_lift_rel_min=None,
            beat_always_on_put_baseline_sharpe_delta_min=None,
            max_annual_bull_carry_drag_pct_nlv=None,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="per-family-neff",
            deflated_sharpe_min=0.95,
            dsr_skew_diagnostic_threshold=None,
            max_pre_registered_hypotheses=None,
            binomial_baseline_p_max=None,
            pbo_max=0.25,
            fdr_alpha=0.05,
            neighbour_share_min=None,
            require_parameter_plateau=False,
            require_placebo_date_test=False,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="block",
            block_length_mode="fixed",
            default_block_length=20,
            drawdown_p5_min=-0.25,
            probability_of_profit_min=0.8,
            consecutive_max_loss_shock_count=None,
            require_vix_spike_widening_stress=False,
        ),
        cost_model=CostModelRules(
            kind="equity-bps",
            pass_stress_multiple=2.0,
            diagnostic_stress_multiple=None,
            stage2_option_twin_required=True,
            option_twin_pass_stress_multiple=1.5,
            option_twin_diagnostic_stress_multiple=2.0,
            max_option_spread_share_of_gross_edge=None,
            require_exit_widening=False,
            require_event_widening=False,
            require_pin_audit=False,
            require_liquidity_gate_v2=False,
            require_trade_through_limit_fill=False,
            include_annual_roll_friction=False,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=False,
            prefer_cash_settled_index=False,
            short_option_exclusion_lint=False,
            require_intraday_quote_freshness=False,
            require_anti_chase_bounce_check=False,
            block_short_options_in_earnings_week=False,
            leaps_premium_cap_pct_nlv=None,
        ),
    ),
    "swing-mean-reversion": GateProfile(
        family="swing-mean-reversion",
        label="Multi-Day Swing / Mean-Reversion",
        version=GATE_PROFILE_VERSION,
        research_scope="underlying-signal-only",
        evaluation_mode="standalone",
        dte_band=None,
        sample=SampleRules(
            min_trades_total=80,
            min_trades_oos=25,
            min_bars=500,
            min_years=5,
            min_regimes=2,
            min_control_sessions=None,
            low_power_pilot_threshold=None,
            max_events_per_year=None,
            cluster_by_event_date=False,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            mode="purged-wf",
            in_sample_fraction=0.6,
            forward_folds=3,
            min_profitable_folds=2,
            require_regime_split=True,
            regime_split_dimensions=(),
            require_matched_control=False,
            drop_standalone_bull_folds=False,
        ),
        metrics=MetricRules(
            oos_sharpe_min=0.6,
            calmar_min=None,
            profit_factor_min=1.25,
            avg_win_to_loss_min=None,
            require_positive_expectancy_ci=True,
            require_positive_alpha_net_of_roll=False,
            max_oos_drawdown_min=-0.15,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=-0.02,
            portfolio_max_dd_reduction_rel_min=None,
            portfolio_calmar_lift_rel_min=None,
            beat_always_on_put_baseline_sharpe_delta_min=None,
            max_annual_bull_carry_drag_pct_nlv=None,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="per-family-neff",
            deflated_sharpe_min=0.95,
            dsr_skew_diagnostic_threshold=None,
            max_pre_registered_hypotheses=None,
            binomial_baseline_p_max=None,
            pbo_max=0.25,
            fdr_alpha=0.05,
            neighbour_share_min=0.75,
            require_parameter_plateau=False,
            require_placebo_date_test=False,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="block",
            block_length_mode="max-hold-days",
            default_block_length=5,
            drawdown_p5_min=-0.2,
            probability_of_profit_min=0.8,
            consecutive_max_loss_shock_count=None,
            require_vix_spike_widening_stress=False,
        ),
        cost_model=CostModelRules(
            kind="equity-bps",
            pass_stress_multiple=2.0,
            diagnostic_stress_multiple=None,
            stage2_option_twin_required=True,
            option_twin_pass_stress_multiple=1.5,
            option_twin_diagnostic_stress_multiple=2.0,
            max_option_spread_share_of_gross_edge=None,
            require_exit_widening=False,
            require_event_widening=False,
            require_pin_audit=False,
            require_liquidity_gate_v2=True,
            require_trade_through_limit_fill=False,
            include_annual_roll_friction=False,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=False,
            prefer_cash_settled_index=False,
            short_option_exclusion_lint=False,
            require_intraday_quote_freshness=False,
            require_anti_chase_bounce_check=False,
            block_short_options_in_earnings_week=False,
            leaps_premium_cap_pct_nlv=None,
        ),
    ),
    "intraday-non-0dte": GateProfile(
        family="intraday-non-0dte",
        label="Intraday Non-0DTE Directional & Order-Flow",
        version=GATE_PROFILE_VERSION,
        research_scope="underlying-signal-only",
        evaluation_mode="standalone",
        dte_band=None,
        sample=SampleRules(
            min_trades_total=200,
            min_trades_oos=60,
            min_bars=500,
            min_years=2,
            min_regimes=2,
            min_control_sessions=None,
            low_power_pilot_threshold=None,
            max_events_per_year=None,
            cluster_by_event_date=False,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            mode="purged-wf",
            in_sample_fraction=0.6,
            forward_folds=3,
            min_profitable_folds=2,
            require_regime_split=True,
            regime_split_dimensions=("session-hour", "intraday-vol", "gex-sign"),
            require_matched_control=False,
            drop_standalone_bull_folds=False,
        ),
        metrics=MetricRules(
            oos_sharpe_min=0.75,
            calmar_min=None,
            profit_factor_min=1.2,
            avg_win_to_loss_min=None,
            require_positive_expectancy_ci=True,
            require_positive_alpha_net_of_roll=False,
            max_oos_drawdown_min=-0.15,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=None,
            portfolio_max_dd_reduction_rel_min=None,
            portfolio_calmar_lift_rel_min=None,
            beat_always_on_put_baseline_sharpe_delta_min=None,
            max_annual_bull_carry_drag_pct_nlv=None,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="per-family-neff",
            deflated_sharpe_min=0.95,
            dsr_skew_diagnostic_threshold=None,
            max_pre_registered_hypotheses=None,
            binomial_baseline_p_max=None,
            pbo_max=0.2,
            fdr_alpha=0.05,
            neighbour_share_min=0.75,
            require_parameter_plateau=False,
            require_placebo_date_test=False,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="block",
            block_length_mode="fixed",
            default_block_length=5,
            drawdown_p5_min=-0.2,
            probability_of_profit_min=0.8,
            consecutive_max_loss_shock_count=None,
            require_vix_spike_widening_stress=False,
        ),
        cost_model=CostModelRules(
            kind="equity-bps",
            pass_stress_multiple=2.0,
            diagnostic_stress_multiple=None,
            stage2_option_twin_required=True,
            option_twin_pass_stress_multiple=1.5,
            option_twin_diagnostic_stress_multiple=2.0,
            max_option_spread_share_of_gross_edge=0.5,
            require_exit_widening=False,
            require_event_widening=False,
            require_pin_audit=False,
            require_liquidity_gate_v2=False,
            require_trade_through_limit_fill=True,
            include_annual_roll_friction=False,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=False,
            prefer_cash_settled_index=False,
            short_option_exclusion_lint=False,
            require_intraday_quote_freshness=True,
            require_anti_chase_bounce_check=False,
            block_short_options_in_earnings_week=False,
            leaps_premium_cap_pct_nlv=None,
        ),
    ),
    "swing-options-short-medium": GateProfile(
        family="swing-options-short-medium",
        label="Defined-Risk Options (7-75 DTE) & SPX/XSP Play A/B/C",
        version=GATE_PROFILE_VERSION,
        research_scope="defined-risk-options",
        evaluation_mode="standalone",
        dte_band=(7, 75),
        sample=SampleRules(
            min_trades_total=60,
            min_trades_oos=20,
            min_bars=500,
            min_years=5,
            min_regimes=2,
            min_control_sessions=None,
            low_power_pilot_threshold=None,
            max_events_per_year=None,
            cluster_by_event_date=False,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            mode="purged-rolling-wf",
            in_sample_fraction=0.6,
            forward_folds=3,
            min_profitable_folds=2,
            require_regime_split=True,
            regime_split_dimensions=("ivr", "vix-term-structure"),
            require_matched_control=False,
            drop_standalone_bull_folds=False,
        ),
        metrics=MetricRules(
            oos_sharpe_min=0.5,
            calmar_min=None,
            profit_factor_min=None,
            avg_win_to_loss_min=None,
            require_positive_expectancy_ci=True,
            require_positive_alpha_net_of_roll=False,
            max_oos_drawdown_min=-0.2,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=-0.02,
            portfolio_max_dd_reduction_rel_min=None,
            portfolio_calmar_lift_rel_min=None,
            beat_always_on_put_baseline_sharpe_delta_min=None,
            max_annual_bull_carry_drag_pct_nlv=None,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="per-family-neff",
            deflated_sharpe_min=0.95,
            dsr_skew_diagnostic_threshold=None,
            max_pre_registered_hypotheses=None,
            binomial_baseline_p_max=None,
            pbo_max=None,
            fdr_alpha=0.05,
            neighbour_share_min=0.75,
            require_parameter_plateau=False,
            require_placebo_date_test=False,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="block",
            block_length_mode="max-dte-hold",
            default_block_length=21,
            drawdown_p5_min=-0.25,
            probability_of_profit_min=0.8,
            consecutive_max_loss_shock_count=None,
            require_vix_spike_widening_stress=False,
        ),
        cost_model=CostModelRules(
            kind="option-combo-cents-per-leg",
            pass_stress_multiple=1.5,
            diagnostic_stress_multiple=2.0,
            stage2_option_twin_required=False,
            option_twin_pass_stress_multiple=None,
            option_twin_diagnostic_stress_multiple=None,
            max_option_spread_share_of_gross_edge=None,
            require_exit_widening=False,
            require_event_widening=False,
            require_pin_audit=False,
            require_liquidity_gate_v2=False,
            require_trade_through_limit_fill=False,
            include_annual_roll_friction=False,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=False,
            prefer_cash_settled_index=False,
            short_option_exclusion_lint=True,
            require_intraday_quote_freshness=False,
            require_anti_chase_bounce_check=False,
            block_short_options_in_earnings_week=False,
            leaps_premium_cap_pct_nlv=None,
        ),
    ),
    "leaps-options": GateProfile(
        family="leaps-options",
        label="Defined-Risk LEAPS Options (>= 365 DTE)",
        version=GATE_PROFILE_VERSION,
        research_scope="defined-risk-options",
        evaluation_mode="standalone",
        dte_band=(365, 900),
        sample=SampleRules(
            min_trades_total=6,
            min_trades_oos=3,
            min_bars=None,
            min_years=10,
            min_regimes=3,
            min_control_sessions=None,
            low_power_pilot_threshold=15,
            max_events_per_year=None,
            cluster_by_event_date=False,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            mode="expanding-wf",
            in_sample_fraction=0.6,
            forward_folds=3,
            min_profitable_folds=2,
            require_regime_split=True,
            regime_split_dimensions=(),
            require_matched_control=False,
            drop_standalone_bull_folds=False,
        ),
        metrics=MetricRules(
            oos_sharpe_min=None,
            calmar_min=0.5,
            profit_factor_min=None,
            avg_win_to_loss_min=None,
            require_positive_expectancy_ci=False,
            require_positive_alpha_net_of_roll=True,
            max_oos_drawdown_min=-0.25,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=None,
            portfolio_max_dd_reduction_rel_min=None,
            portfolio_calmar_lift_rel_min=None,
            beat_always_on_put_baseline_sharpe_delta_min=None,
            max_annual_bull_carry_drag_pct_nlv=None,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="exempt-low-frequency",
            deflated_sharpe_min=None,
            dsr_skew_diagnostic_threshold=None,
            max_pre_registered_hypotheses=5,
            binomial_baseline_p_max=None,
            pbo_max=None,
            fdr_alpha=None,
            neighbour_share_min=None,
            require_parameter_plateau=True,
            require_placebo_date_test=False,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="calendar-year-block",
            block_length_mode="calendar-year",
            default_block_length=1,
            drawdown_p5_min=-0.3,
            probability_of_profit_min=0.8,
            consecutive_max_loss_shock_count=None,
            require_vix_spike_widening_stress=False,
        ),
        cost_model=CostModelRules(
            kind="option-combo-cents-per-leg",
            pass_stress_multiple=1.5,
            diagnostic_stress_multiple=2.0,
            stage2_option_twin_required=False,
            option_twin_pass_stress_multiple=None,
            option_twin_diagnostic_stress_multiple=None,
            max_option_spread_share_of_gross_edge=None,
            require_exit_widening=False,
            require_event_widening=False,
            require_pin_audit=False,
            require_liquidity_gate_v2=False,
            require_trade_through_limit_fill=False,
            include_annual_roll_friction=True,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=False,
            prefer_cash_settled_index=False,
            short_option_exclusion_lint=True,
            require_intraday_quote_freshness=False,
            require_anti_chase_bounce_check=False,
            block_short_options_in_earnings_week=False,
            leaps_premium_cap_pct_nlv=0.06,
        ),
    ),
    "bearish-hedge-sleeve": GateProfile(
        family="bearish-hedge-sleeve",
        label="Bearish / Downtrend Options Hedge Sleeve",
        version=GATE_PROFILE_VERSION,
        research_scope="defined-risk-options",
        evaluation_mode="portfolio-marginal-and-crisis-alpha",
        dte_band=None,
        sample=SampleRules(
            min_trades_total=30,
            min_trades_oos=10,
            min_bars=None,
            min_years=15,
            min_regimes=3,
            min_control_sessions=None,
            low_power_pilot_threshold=None,
            max_events_per_year=None,
            cluster_by_event_date=False,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            mode="bear-regime-conditional",
            in_sample_fraction=0.6,
            forward_folds=3,
            min_profitable_folds=2,
            require_regime_split=True,
            regime_split_dimensions=(),
            require_matched_control=False,
            drop_standalone_bull_folds=True,
        ),
        metrics=MetricRules(
            oos_sharpe_min=None,
            calmar_min=None,
            profit_factor_min=None,
            avg_win_to_loss_min=None,
            require_positive_expectancy_ci=True,
            require_positive_alpha_net_of_roll=False,
            max_oos_drawdown_min=-0.25,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=-0.02,
            portfolio_max_dd_reduction_rel_min=0.15,
            portfolio_calmar_lift_rel_min=0.1,
            beat_always_on_put_baseline_sharpe_delta_min=0.25,
            max_annual_bull_carry_drag_pct_nlv=0.02,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="active-regime-or-portfolio-delta",
            deflated_sharpe_min=None,
            dsr_skew_diagnostic_threshold=None,
            max_pre_registered_hypotheses=8,
            binomial_baseline_p_max=None,
            pbo_max=None,
            fdr_alpha=None,
            neighbour_share_min=None,
            require_parameter_plateau=False,
            require_placebo_date_test=False,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="regime-stratified-block",
            block_length_mode="fixed",
            default_block_length=5,
            drawdown_p5_min=-0.25,
            probability_of_profit_min=0.5,
            consecutive_max_loss_shock_count=None,
            require_vix_spike_widening_stress=True,
        ),
        cost_model=CostModelRules(
            kind="option-combo-cents-per-leg",
            pass_stress_multiple=1.5,
            diagnostic_stress_multiple=2.0,
            stage2_option_twin_required=False,
            option_twin_pass_stress_multiple=None,
            option_twin_diagnostic_stress_multiple=None,
            max_option_spread_share_of_gross_edge=None,
            require_exit_widening=True,
            require_event_widening=False,
            require_pin_audit=False,
            require_liquidity_gate_v2=False,
            require_trade_through_limit_fill=False,
            include_annual_roll_friction=False,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=False,
            prefer_cash_settled_index=False,
            short_option_exclusion_lint=True,
            require_intraday_quote_freshness=False,
            require_anti_chase_bounce_check=True,
            block_short_options_in_earnings_week=False,
            leaps_premium_cap_pct_nlv=None,
        ),
    ),
    "event-calendar-non-0dte": GateProfile(
        family="event-calendar-non-0dte",
        label="Event-Driven / Calendar / OPEX / Earnings-Adjacent (Non-0DTE)",
        version=GATE_PROFILE_VERSION,
        research_scope="defined-risk-options",
        evaluation_mode="standalone",
        dte_band=None,
        sample=SampleRules(
            min_trades_total=20,
            min_trades_oos=8,
            min_bars=None,
            min_years=None,
            min_regimes=1,
            min_control_sessions=100,
            low_power_pilot_threshold=40,
            max_events_per_year=None,
            cluster_by_event_date=True,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            mode="matched-control-paired",
            in_sample_fraction=0.6,
            forward_folds=0,
            min_profitable_folds=0,
            require_regime_split=False,
            regime_split_dimensions=(),
            require_matched_control=True,
            drop_standalone_bull_folds=False,
        ),
        metrics=MetricRules(
            oos_sharpe_min=None,
            calmar_min=None,
            profit_factor_min=None,
            avg_win_to_loss_min=None,
            require_positive_expectancy_ci=True,
            require_positive_alpha_net_of_roll=False,
            max_oos_drawdown_min=-0.15,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=-0.02,
            portfolio_max_dd_reduction_rel_min=None,
            portfolio_calmar_lift_rel_min=None,
            beat_always_on_put_baseline_sharpe_delta_min=None,
            max_annual_bull_carry_drag_pct_nlv=None,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="exempt",
            deflated_sharpe_min=None,
            dsr_skew_diagnostic_threshold=None,
            max_pre_registered_hypotheses=5,
            binomial_baseline_p_max=None,
            pbo_max=None,
            fdr_alpha=None,
            neighbour_share_min=None,
            require_parameter_plateau=False,
            require_placebo_date_test=True,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="leave-one-out-shock",
            block_length_mode="fixed",
            default_block_length=1,
            drawdown_p5_min=None,
            probability_of_profit_min=0.5,
            consecutive_max_loss_shock_count=2,
            require_vix_spike_widening_stress=False,
        ),
        cost_model=CostModelRules(
            kind="option-combo-cents-per-leg",
            pass_stress_multiple=1.5,
            diagnostic_stress_multiple=2.0,
            stage2_option_twin_required=False,
            option_twin_pass_stress_multiple=None,
            option_twin_diagnostic_stress_multiple=None,
            max_option_spread_share_of_gross_edge=None,
            require_exit_widening=False,
            require_event_widening=True,
            require_pin_audit=False,
            require_liquidity_gate_v2=False,
            require_trade_through_limit_fill=False,
            include_annual_roll_friction=False,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=False,
            prefer_cash_settled_index=False,
            short_option_exclusion_lint=True,
            require_intraday_quote_freshness=False,
            require_anti_chase_bounce_check=False,
            block_short_options_in_earnings_week=True,
            leaps_premium_cap_pct_nlv=None,
        ),
    ),
    "daily-0dte-options": GateProfile(
        family="daily-0dte-options",
        label="Daily 0DTE Defined-Risk Options",
        version=GATE_PROFILE_VERSION,
        research_scope="defined-risk-options",
        evaluation_mode="standalone",
        dte_band=(0, 1),
        sample=SampleRules(
            min_trades_total=150,
            min_trades_oos=50,
            min_bars=None,
            min_years=None,
            min_regimes=2,
            min_control_sessions=50,
            low_power_pilot_threshold=None,
            max_events_per_year=None,
            cluster_by_event_date=False,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            mode="purged-holdout",
            in_sample_fraction=0.6,
            forward_folds=0,
            min_profitable_folds=0,
            require_regime_split=True,
            regime_split_dimensions=("intraday-gex", "vix1d"),
            require_matched_control=True,
            drop_standalone_bull_folds=False,
        ),
        metrics=MetricRules(
            oos_sharpe_min=None,
            calmar_min=None,
            profit_factor_min=None,
            avg_win_to_loss_min=None,
            require_positive_expectancy_ci=True,
            require_positive_alpha_net_of_roll=False,
            max_oos_drawdown_min=-0.1,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=-0.02,
            portfolio_max_dd_reduction_rel_min=None,
            portfolio_calmar_lift_rel_min=None,
            beat_always_on_put_baseline_sharpe_delta_min=None,
            max_annual_bull_carry_drag_pct_nlv=None,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="diagnostic-when-skewed",
            deflated_sharpe_min=0.95,
            dsr_skew_diagnostic_threshold=-1.5,
            max_pre_registered_hypotheses=5,
            binomial_baseline_p_max=None,
            pbo_max=0.25,
            fdr_alpha=None,
            neighbour_share_min=None,
            require_parameter_plateau=False,
            require_placebo_date_test=False,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="block",
            block_length_mode="fixed",
            default_block_length=5,
            drawdown_p5_min=-0.15,
            probability_of_profit_min=0.8,
            consecutive_max_loss_shock_count=None,
            require_vix_spike_widening_stress=False,
        ),
        cost_model=CostModelRules(
            kind="option-combo-cents-per-leg",
            pass_stress_multiple=1.5,
            diagnostic_stress_multiple=2.0,
            stage2_option_twin_required=False,
            option_twin_pass_stress_multiple=None,
            option_twin_diagnostic_stress_multiple=None,
            max_option_spread_share_of_gross_edge=None,
            require_exit_widening=True,
            require_event_widening=False,
            require_pin_audit=True,
            require_liquidity_gate_v2=False,
            require_trade_through_limit_fill=False,
            include_annual_roll_friction=False,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=True,
            prefer_cash_settled_index=True,
            short_option_exclusion_lint=True,
            require_intraday_quote_freshness=True,
            require_anti_chase_bounce_check=False,
            block_short_options_in_earnings_week=False,
            leaps_premium_cap_pct_nlv=None,
        ),
    ),
    "rare-event-0dte-options": GateProfile(
        family="rare-event-0dte-options",
        label="Rare Event-Driven 0DTE Options (Triple Witching / FOMC)",
        version=GATE_PROFILE_VERSION,
        research_scope="defined-risk-options",
        evaluation_mode="standalone",
        dte_band=(0, 1),
        sample=SampleRules(
            min_trades_total=20,
            min_trades_oos=8,
            min_bars=None,
            min_years=None,
            min_regimes=1,
            min_control_sessions=100,
            low_power_pilot_threshold=40,
            max_events_per_year=24,
            cluster_by_event_date=False,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            mode="matched-control-paired",
            in_sample_fraction=0.6,
            forward_folds=0,
            min_profitable_folds=0,
            require_regime_split=False,
            regime_split_dimensions=(),
            require_matched_control=True,
            drop_standalone_bull_folds=False,
        ),
        metrics=MetricRules(
            oos_sharpe_min=None,
            calmar_min=None,
            profit_factor_min=None,
            avg_win_to_loss_min=None,
            require_positive_expectancy_ci=True,
            require_positive_alpha_net_of_roll=False,
            max_oos_drawdown_min=-0.15,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=-0.02,
            portfolio_max_dd_reduction_rel_min=None,
            portfolio_calmar_lift_rel_min=None,
            beat_always_on_put_baseline_sharpe_delta_min=None,
            max_annual_bull_carry_drag_pct_nlv=None,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="exempt",
            deflated_sharpe_min=None,
            dsr_skew_diagnostic_threshold=None,
            max_pre_registered_hypotheses=3,
            binomial_baseline_p_max=None,
            pbo_max=None,
            fdr_alpha=None,
            neighbour_share_min=None,
            require_parameter_plateau=False,
            require_placebo_date_test=False,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="leave-one-out-shock",
            block_length_mode="fixed",
            default_block_length=1,
            drawdown_p5_min=None,
            probability_of_profit_min=0.5,
            consecutive_max_loss_shock_count=2,
            require_vix_spike_widening_stress=False,
        ),
        cost_model=CostModelRules(
            kind="option-combo-cents-per-leg",
            pass_stress_multiple=1.5,
            diagnostic_stress_multiple=2.0,
            stage2_option_twin_required=False,
            option_twin_pass_stress_multiple=None,
            option_twin_diagnostic_stress_multiple=None,
            max_option_spread_share_of_gross_edge=None,
            require_exit_widening=True,
            require_event_widening=False,
            require_pin_audit=True,
            require_liquidity_gate_v2=False,
            require_trade_through_limit_fill=False,
            include_annual_roll_friction=False,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=True,
            prefer_cash_settled_index=True,
            short_option_exclusion_lint=True,
            require_intraday_quote_freshness=True,
            require_anti_chase_bounce_check=False,
            block_short_options_in_earnings_week=False,
            leaps_premium_cap_pct_nlv=None,
        ),
    ),
}


def get_gate_profile(family: str) -> GateProfile:
    canonical = resolve_strategy_family(family)
    return STRATEGY_FAMILY_GATE_PROFILES[canonical]


# ---------------------------------------------------------------------------
# Deterministic PRNG & quantiles (bit-for-bit mirror of TS backtest-analytics)

def _u32(value: int) -> int:
    return value & 0xFFFFFFFF


def _imul32(a: int, b: int) -> int:
    return _u32(_u32(a) * _u32(b))


def seed_from(value: str) -> int:
    h = 0x811C9DC5
    for ch in value:
        h ^= ord(ch)
        h = _imul32(h, 0x01000193)
    return _u32(h)


def create_random(seed: int) -> Callable[[], float]:
    state = _u32(seed)

    def _next() -> float:
        nonlocal state
        state = _u32(state + 0x6D2B79F5)
        v = state
        v = _imul32(v ^ (v >> 15), v | 1)
        v = _u32(v ^ _u32(v + _imul32(v ^ (v >> 7), v | 61)))
        return _u32(v ^ (v >> 14)) / 4_294_967_296.0

    return _next


def _quantile_sorted(ordered: Sequence[float], q: float) -> float:
    n = len(ordered)
    if n == 0:
        return math.nan
    pos = (n - 1) * q
    lo = math.floor(pos)
    hi = min(n - 1, lo + 1)
    frac = pos - lo
    return ordered[lo] * (1.0 - frac) + ordered[hi] * frac


def _assert_finite_seq(values: Sequence[float], name: str) -> None:
    for v in values:
        if isinstance(v, bool) or not math.isfinite(v):
            raise ValueError(f"{name} contains a non-finite value: {v!r}")


def _assert_positive_int(value: int, name: str) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(f"{name} must be an integer >= 1; got {value!r}")


def _assert_non_negative_int(value: int, name: str) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{name} must be an integer >= 0; got {value!r}")


def _is_unit_prob(value: float | None) -> bool:
    return (
        value is not None
        and not isinstance(value, bool)
        and math.isfinite(value)
        and 0.0 <= value <= 1.0
    )


def _is_finite_num(value: float | None) -> bool:
    return value is not None and not isinstance(value, bool) and math.isfinite(value)


def _assert_finite_positive(value: float, name: str) -> None:
    if isinstance(value, bool) or not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"{name} must be a finite number > 0; got {value!r}")


def _assert_finite_non_negative(value: float, name: str) -> None:
    if isinstance(value, bool) or not math.isfinite(value) or value < 0.0:
        raise ValueError(f"{name} must be a finite number >= 0; got {value!r}")


# ---------------------------------------------------------------------------
# Cents/leg NBBO option combo spread stress & Stage-2 Option-Twin gate

@dataclass(frozen=True)
class OptionComboCostModel:
    nbbo_half_spread_cents_per_leg: float
    exit_widening_cents_per_leg: float = 0.0
    commission_per_contract: float = 0.65
    exchange_and_occ_fee_per_contract: float = 0.0253
    multiplier: float = 100.0
    round_trip_sides: Literal[1, 2] = 2


@dataclass(frozen=True)
class OptionComboTrade:
    legs: int
    gross_pnl_dollars: float
    max_risk_dollars: float
    contracts: int = 1
    nlv_dollars: float | None = None
    model: OptionComboCostModel | None = None


@dataclass(frozen=True)
class ComboSpreadCostBreakdown:
    spread_dollars: float
    fee_dollars: float
    total_cost_dollars: float


@dataclass(frozen=True)
class ComboSpreadTierMetrics:
    multiplier: float
    trade_count: int
    total_net_pnl_dollars: float
    mean_net_pnl_dollars: float
    mean_net_romr: float
    aggregate_net_romr: float
    total_cost_dollars: float
    avg_cost_per_trade_dollars: float
    positive_expectancy: bool


@dataclass(frozen=True)
class ComboSpreadStressTiers:
    gross_0x: ComboSpreadTierMetrics
    base_1x: ComboSpreadTierMetrics
    pass_tier: ComboSpreadTierMetrics
    diagnostic_tier: ComboSpreadTierMetrics | None


@dataclass(frozen=True)
class ComboSpreadStressReport:
    execution_authority: Literal["none"]
    passed: bool
    pass_stress_multiple: float
    diagnostic_stress_multiple: float | None
    diagnostic_survived: bool | None
    failure_reasons: tuple[str, ...]
    layer1_violations: tuple[str, ...]
    warnings: tuple[str, ...]
    tiers: ComboSpreadStressTiers | None


@dataclass(frozen=True)
class OptionTwinCostInput:
    trades: Sequence[OptionComboTrade]
    default_model: OptionComboCostModel | None = None
    account_nlv_dollars: float | None = None
    gross_underlying_edge_dollars: float | None = None
    liquidity_gate_v2_passed: bool | None = None
    trade_through_limit_fills_verified: bool | None = None


@dataclass(frozen=True)
class OptionTwinCostReport:
    execution_authority: Literal["none"]
    family: StrategyFamily
    passed: bool
    spread_drag_share: float | None
    max_spread_share_allowed: float | None
    combo_stress_report: ComboSpreadStressReport
    failure_reasons: tuple[str, ...]
    layer1_violations: tuple[str, ...]
    warnings: tuple[str, ...]


def _validate_cost_model(model: OptionComboCostModel) -> None:
    _assert_finite_positive(model.nbbo_half_spread_cents_per_leg, "nbbo_half_spread_cents_per_leg")
    _assert_finite_non_negative(model.exit_widening_cents_per_leg, "exit_widening_cents_per_leg")
    _assert_finite_non_negative(model.commission_per_contract, "commission_per_contract")
    _assert_finite_non_negative(model.exchange_and_occ_fee_per_contract, "exchange_and_occ_fee_per_contract")
    if model.commission_per_contract + model.exchange_and_occ_fee_per_contract <= 0.0:
        raise ValueError("commission_per_contract + exchange_and_occ_fee_per_contract must be > 0")
    _assert_finite_positive(model.multiplier, "multiplier")
    if model.round_trip_sides not in (1, 2):
        raise ValueError(f"round_trip_sides must be 1 or 2; got {model.round_trip_sides!r}")


def combo_spread_cost_dollars(
    legs: int,
    contracts: int,
    spread_multiplier: float,
    model: OptionComboCostModel,
) -> ComboSpreadCostBreakdown:
    _assert_positive_int(legs, "legs")
    _assert_positive_int(contracts, "contracts")
    _assert_finite_non_negative(spread_multiplier, "spread_multiplier")
    _validate_cost_model(model)
    if spread_multiplier == 0.0:
        return ComboSpreadCostBreakdown(0.0, 0.0, 0.0)
    entry_half = model.nbbo_half_spread_cents_per_leg / CENTS_PER_DOLLAR
    exit_half = (
        (model.nbbo_half_spread_cents_per_leg + model.exit_widening_cents_per_leg) / CENTS_PER_DOLLAR
        if model.round_trip_sides == 2
        else 0.0
    )
    spread_dollars = spread_multiplier * (entry_half + exit_half) * legs * contracts * model.multiplier
    fee_dollars = (
        (model.commission_per_contract + model.exchange_and_occ_fee_per_contract)
        * legs
        * contracts
        * model.round_trip_sides
    )
    return ComboSpreadCostBreakdown(spread_dollars, fee_dollars, spread_dollars + fee_dollars)


def _evaluate_tier(
    resolved: Sequence[tuple[OptionComboTrade, OptionComboCostModel]],
    multiplier: float,
) -> ComboSpreadTierMetrics:
    total_net = 0.0
    total_risk = 0.0
    total_cost = 0.0
    romr_sum = 0.0
    for trade, model in resolved:
        cost = combo_spread_cost_dollars(trade.legs, trade.contracts, multiplier, model)
        net = trade.gross_pnl_dollars - cost.total_cost_dollars
        total_net += net
        total_risk += trade.max_risk_dollars
        total_cost += cost.total_cost_dollars
        romr_sum += net / trade.max_risk_dollars
    n = len(resolved)
    mean_net = total_net / n
    mean_romr = romr_sum / n
    agg_romr = total_net / total_risk
    return ComboSpreadTierMetrics(
        multiplier=multiplier,
        trade_count=n,
        total_net_pnl_dollars=total_net,
        mean_net_pnl_dollars=mean_net,
        mean_net_romr=mean_romr,
        aggregate_net_romr=agg_romr,
        total_cost_dollars=total_cost,
        avg_cost_per_trade_dollars=total_cost / n,
        positive_expectancy=(mean_net > 0.0 and mean_romr > 0.0 and agg_romr > 0.0),
    )


def evaluate_combo_spread_stress(
    trades: Sequence[OptionComboTrade],
    *,
    default_model: OptionComboCostModel | None = None,
    account_nlv_dollars: float | None = None,
    pass_stress_multiple: float = 1.5,
    diagnostic_stress_multiple: float | None = 2.0,
    require_exit_widening: bool = False,
    require_nlv_check: bool = True,
) -> ComboSpreadStressReport:
    _assert_finite_positive(pass_stress_multiple, "pass_stress_multiple")
    if diagnostic_stress_multiple is not None:
        _assert_finite_positive(diagnostic_stress_multiple, "diagnostic_stress_multiple")
    if account_nlv_dollars is not None:
        _assert_finite_positive(account_nlv_dollars, "account_nlv_dollars")
    if default_model is not None:
        _validate_cost_model(default_model)
    if not trades:
        return ComboSpreadStressReport(
            execution_authority="none",
            passed=False,
            pass_stress_multiple=pass_stress_multiple,
            diagnostic_stress_multiple=diagnostic_stress_multiple,
            diagnostic_survived=None,
            failure_reasons=("empty_trades",),
            layer1_violations=(),
            warnings=(),
            tiers=None,
        )

    resolved: list[tuple[OptionComboTrade, OptionComboCostModel]] = []
    failure_reasons: list[str] = []
    layer1_violations: list[str] = []
    cap = LAYER1_UNIVERSAL_SAFETY_RULES.max_loss_pct_nlv + CAP_EPSILON

    for trade in trades:
        _assert_positive_int(trade.legs, "trade.legs")
        _assert_positive_int(trade.contracts, "trade.contracts")
        if isinstance(trade.gross_pnl_dollars, bool) or not math.isfinite(trade.gross_pnl_dollars):
            raise ValueError(f"trade.gross_pnl_dollars must be finite; got {trade.gross_pnl_dollars!r}")
        _assert_finite_positive(trade.max_risk_dollars, "trade.max_risk_dollars")
        if trade.nlv_dollars is not None:
            _assert_finite_positive(trade.nlv_dollars, "trade.nlv_dollars")
        model = trade.model if trade.model is not None else default_model
        if model is None:
            raise ValueError("Each option combo trade requires either trade.model or default_model")
        _validate_cost_model(model)
        if require_exit_widening and (model.round_trip_sides != 2 or model.exit_widening_cents_per_leg <= 0.0):
            if "exit_widening_required" not in failure_reasons:
                failure_reasons.append("exit_widening_required")
        nlv = trade.nlv_dollars if trade.nlv_dollars is not None else account_nlv_dollars
        if nlv is None:
            if require_nlv_check and "missing_nlv" not in layer1_violations:
                layer1_violations.append("missing_nlv")
        else:
            cost_1x = combo_spread_cost_dollars(trade.legs, trade.contracts, 1.0, model)
            entry_cost = (
                (model.nbbo_half_spread_cents_per_leg / CENTS_PER_DOLLAR) * trade.legs * trade.contracts * model.multiplier
                + (model.commission_per_contract + model.exchange_and_occ_fee_per_contract) * trade.legs * trade.contracts
            )
            net_1x = trade.gross_pnl_dollars - cost_1x.total_cost_dollars
            if (trade.max_risk_dollars + entry_cost) / nlv > cap or max(0.0, -net_1x) / nlv > cap:
                if "layer1_max_risk_exceeds_2pct_nlv" not in layer1_violations:
                    layer1_violations.append("layer1_max_risk_exceeds_2pct_nlv")
        resolved.append((trade, model))

    gross_0x = _evaluate_tier(resolved, 0.0)
    base_1x = _evaluate_tier(resolved, 1.0)
    pass_tier = _evaluate_tier(resolved, pass_stress_multiple)
    diag_tier = None if diagnostic_stress_multiple is None else _evaluate_tier(resolved, diagnostic_stress_multiple)

    if not pass_tier.positive_expectancy and "pass_spread_stress_negative" not in failure_reasons:
        failure_reasons.append("pass_spread_stress_negative")
    diag_survived = None if diag_tier is None else diag_tier.positive_expectancy
    passed = not failure_reasons and not layer1_violations
    warnings: list[str] = []
    if passed and diag_survived is False:
        warnings.append("diagnostic_2x_spread_stress_negative")

    return ComboSpreadStressReport(
        execution_authority="none",
        passed=passed,
        pass_stress_multiple=pass_stress_multiple,
        diagnostic_stress_multiple=diagnostic_stress_multiple,
        diagnostic_survived=diag_survived,
        failure_reasons=tuple(failure_reasons),
        layer1_violations=tuple(layer1_violations),
        warnings=tuple(warnings),
        tiers=ComboSpreadStressTiers(gross_0x, base_1x, pass_tier, diag_tier),
    )


def require_option_twin_cost_pass(
    family: str,
    twin_input: OptionTwinCostInput,
) -> OptionTwinCostReport:
    """Shared Stage-2 Option-Twin NBBO cost gate for underlying-signal-only families."""
    profile = get_gate_profile(family)
    pass_mult = (
        profile.cost_model.option_twin_pass_stress_multiple
        if profile.cost_model.option_twin_pass_stress_multiple is not None
        else profile.cost_model.pass_stress_multiple
    )
    diag_mult = (
        profile.cost_model.option_twin_diagnostic_stress_multiple
        if profile.cost_model.option_twin_diagnostic_stress_multiple is not None
        else profile.cost_model.diagnostic_stress_multiple
    )
    combo_report = evaluate_combo_spread_stress(
        twin_input.trades,
        default_model=twin_input.default_model,
        account_nlv_dollars=twin_input.account_nlv_dollars,
        pass_stress_multiple=pass_mult,
        diagnostic_stress_multiple=diag_mult,
        require_nlv_check=True,
    )
    failure_reasons = list(combo_report.failure_reasons)
    layer1_violations = list(combo_report.layer1_violations)
    warnings = list(combo_report.warnings)

    spread_drag_share: float | None = None
    max_share = profile.cost_model.max_option_spread_share_of_gross_edge
    if combo_report.tiers is not None:
        gross_edge = (
            twin_input.gross_underlying_edge_dollars
            if twin_input.gross_underlying_edge_dollars is not None
            else combo_report.tiers.gross_0x.total_net_pnl_dollars
        )
        if not _is_finite_num(gross_edge) or gross_edge <= 0.0:
            if max_share is not None and "non_positive_gross_edge" not in failure_reasons:
                failure_reasons.append("non_positive_gross_edge")
        else:
            spread_drag_share = combo_report.tiers.base_1x.total_cost_dollars / gross_edge
            if (
                max_share is not None
                and spread_drag_share > max_share + CAP_EPSILON
                and "option_spread_exceeds_gross_edge_cap" not in failure_reasons
            ):
                failure_reasons.append("option_spread_exceeds_gross_edge_cap")

    if (
        profile.cost_model.require_liquidity_gate_v2
        and twin_input.liquidity_gate_v2_passed is not True
        and "liquidity_gate_v2_required" not in failure_reasons
    ):
        failure_reasons.append("liquidity_gate_v2_required")
    if (
        profile.cost_model.require_trade_through_limit_fill
        and twin_input.trade_through_limit_fills_verified is not True
        and "trade_through_limit_fill_required" not in failure_reasons
    ):
        failure_reasons.append("trade_through_limit_fill_required")

    return OptionTwinCostReport(
        execution_authority="none",
        family=profile.family,
        passed=not failure_reasons and not layer1_violations,
        spread_drag_share=spread_drag_share,
        max_spread_share_allowed=max_share,
        combo_stress_report=combo_report,
        failure_reasons=tuple(failure_reasons),
        layer1_violations=tuple(layer1_violations),
        warnings=tuple(warnings),
    )


# ---------------------------------------------------------------------------
# CVaR95, block bootstrap, date-clustering, and LOO + shock stress

@dataclass(frozen=True)
class BlockBootstrapMeanCi:
    effective_block_length: int
    resamples: int
    mean: float
    ci_lower: float
    ci_upper: float


@dataclass(frozen=True)
class BlockBootstrapDrawdownResult:
    effective_block_length: int
    paths: int
    probability_of_profit: float
    drawdown_p5: float
    final_p5: float
    final_p50: float
    worst_drawdown: float


@dataclass(frozen=True)
class LeaveOneOutShockResult:
    loo_mean: float
    loo_passed: bool
    shock_loss_per_event: float
    shock_count: int
    shocked_cumulative_return: float
    shocked_max_drawdown: float
    shock_passed: bool


@dataclass(frozen=True)
class DateClusteredEventObservation:
    event_date: str
    return_value: float
    control_return_value: float | None = None


@dataclass(frozen=True)
class DateClusteredEventsResult:
    raw_observations: int
    unique_event_dates: int
    event_dates: tuple[str, ...]
    clustered_returns: tuple[float, ...]
    clustered_alpha_returns: tuple[float, ...] | None
    mean_return: float | None
    alpha_ci: BlockBootstrapMeanCi | None


@dataclass(frozen=True)
class BearishHedgeInput:
    positive_bear_regimes: int
    total_bear_regimes: int
    portfolio_max_dd_reduction_rel: float
    portfolio_calmar_lift_rel: float
    always_on_put_baseline_sharpe_delta: float
    annual_bull_carry_drag_pct_nlv: float
    anti_chase_bounce_verified: bool
    vix_spike_stress_passed: bool


def cvar95(values: Sequence[float]) -> float | None:
    _assert_finite_seq(values, "values")
    if not values:
        return None
    ordered = sorted(values)
    tail_count = max(1, math.ceil(0.05 * len(ordered)))
    return sum(ordered[:tail_count]) / tail_count


def _clamp_block_length(block_length: int, sample_size: int) -> int:
    return max(1, min(block_length, sample_size // 3))


def _block_resample(values: Sequence[float], block_length: int, rng: Callable[[], float]) -> list[float]:
    n = len(values)
    sample: list[float] = []
    while len(sample) < n:
        start = math.floor(rng() * n)
        for offset in range(block_length):
            if len(sample) >= n:
                break
            sample.append(values[(start + offset) % n])
    return sample


def block_bootstrap_mean_ci(
    values: Sequence[float],
    block_length: int,
    resamples: int = DEFAULT_BOOTSTRAP_RESAMPLES,
    seed: str = "block-bootstrap-mean",
) -> BlockBootstrapMeanCi | None:
    _assert_finite_seq(values, "values")
    _assert_positive_int(block_length, "block_length")
    _assert_positive_int(resamples, "resamples")
    if len(values) < 3:
        return None
    eff_block = _clamp_block_length(block_length, len(values))
    rng = create_random(seed_from(seed))
    n = len(values)
    means = [sum(_block_resample(values, eff_block, rng)) / n for _ in range(resamples)]
    means.sort()
    return BlockBootstrapMeanCi(
        effective_block_length=eff_block,
        resamples=resamples,
        mean=sum(values) / n,
        ci_lower=_quantile_sorted(means, 0.025),
        ci_upper=_quantile_sorted(means, 0.975),
    )


def _compounded_path_metrics(returns: Sequence[float]) -> tuple[float, float]:
    equity = 1.0
    peak = 1.0
    worst = 0.0
    for r in returns:
        equity = max(0.0, equity * (1.0 + r))
        if equity >= peak:
            peak = equity
        else:
            worst = min(worst, equity / peak - 1.0)
    return equity, worst


def block_bootstrap_drawdown(
    returns: Sequence[float],
    block_length: int,
    paths: int = DEFAULT_BOOTSTRAP_RESAMPLES,
    seed: str = "block-bootstrap-dd",
) -> BlockBootstrapDrawdownResult | None:
    _assert_finite_seq(returns, "returns")
    _assert_positive_int(block_length, "block_length")
    _assert_positive_int(paths, "paths")
    if len(returns) < 3:
        return None
    eff_block = _clamp_block_length(block_length, len(returns))
    rng = create_random(seed_from(seed))
    finals: list[float] = []
    drawdowns: list[float] = []
    profitable = 0
    worst_dd = 0.0
    for _ in range(paths):
        sample = _block_resample(returns, eff_block, rng)
        final_eq, max_dd = _compounded_path_metrics(sample)
        finals.append(final_eq)
        drawdowns.append(max_dd)
        if final_eq > 1.0:
            profitable += 1
        worst_dd = min(worst_dd, max_dd)
    finals.sort()
    drawdowns.sort()
    return BlockBootstrapDrawdownResult(
        effective_block_length=eff_block,
        paths=paths,
        probability_of_profit=profitable / paths,
        drawdown_p5=_quantile_sorted(drawdowns, 0.05),
        final_p5=_quantile_sorted(finals, 0.05),
        final_p50=_quantile_sorted(finals, 0.5),
        worst_drawdown=worst_dd,
    )


def cluster_event_returns_by_date(
    observations: Sequence[DateClusteredEventObservation],
    *,
    resamples: int = DEFAULT_BOOTSTRAP_RESAMPLES,
    seed: str = "event-date-cluster",
) -> DateClusteredEventsResult:
    """Clusters multi-symbol event observations by unique event_date (N_events)."""
    _assert_positive_int(resamples, "resamples")
    if not observations:
        return DateClusteredEventsResult(
            raw_observations=0,
            unique_event_dates=0,
            event_dates=(),
            clustered_returns=(),
            clustered_alpha_returns=None,
            mean_return=None,
            alpha_ci=None,
        )
    by_date: dict[str, tuple[list[float], list[float]]] = {}
    all_have_control = True
    for obs in observations:
        day = obs.event_date.strip()
        if not day:
            raise ValueError("event_date must be a non-empty string")
        if not _is_finite_num(obs.return_value):
            raise ValueError(f"return_value must be finite; got {obs.return_value!r}")
        bucket = by_date.setdefault(day, ([], []))
        bucket[0].append(obs.return_value)
        if obs.control_return_value is not None:
            if not _is_finite_num(obs.control_return_value):
                raise ValueError(f"control_return_value must be finite; got {obs.control_return_value!r}")
            bucket[1].append(obs.return_value - obs.control_return_value)
        else:
            all_have_control = False

    event_dates = tuple(sorted(by_date.keys()))
    clustered_returns = tuple(sum(by_date[d][0]) / len(by_date[d][0]) for d in event_dates)
    clustered_alphas = (
        tuple(sum(by_date[d][1]) / len(by_date[d][1]) for d in event_dates)
        if all_have_control
        else None
    )
    alpha_ci = (
        None
        if clustered_alphas is None
        else block_bootstrap_mean_ci(clustered_alphas, 1, resamples, seed)
    )
    return DateClusteredEventsResult(
        raw_observations=len(observations),
        unique_event_dates=len(event_dates),
        event_dates=event_dates,
        clustered_returns=clustered_returns,
        clustered_alpha_returns=clustered_alphas,
        mean_return=sum(clustered_returns) / len(clustered_returns),
        alpha_ci=alpha_ci,
    )


def _evaluate_loo_and_shock(
    returns: Sequence[float],
    shock_loss_per_event: float,
    shock_count: int,
    max_oos_drawdown_min: float,
) -> LeaveOneOutShockResult | None:
    if len(returns) < 2:
        return None
    max_idx = max(range(len(returns)), key=lambda idx: returns[idx])
    without_best = [r for idx, r in enumerate(returns) if idx != max_idx]
    loo_mean = sum(without_best) / len(without_best)
    shocked_seq = [*returns, *([shock_loss_per_event] * shock_count)]
    final_eq, max_dd = _compounded_path_metrics(shocked_seq)
    shocked_cum = final_eq - 1.0
    return LeaveOneOutShockResult(
        loo_mean=loo_mean,
        loo_passed=loo_mean > 0.0,
        shock_loss_per_event=shock_loss_per_event,
        shock_count=shock_count,
        shocked_cumulative_return=shocked_cum,
        shocked_max_drawdown=max_dd,
        shock_passed=(shocked_cum > 0.0 and max_dd >= max_oos_drawdown_min),
    )


# ---------------------------------------------------------------------------
# Strategy-family gate evaluator (`vertex-gate-profiles-v2`)

@dataclass(frozen=True)
class StrategyFamilyCheck:
    id: str
    label: str
    passed: bool
    diagnostic: bool
    value: float | None
    threshold: str
    detail: str


@dataclass(frozen=True)
class MatchedControlInput:
    control_session_count: int
    alpha_ci_lower: float
    alpha_ci_upper: float


@dataclass(frozen=True)
class Layer1AuditInput:
    options_only: bool
    defined_risk_only: bool
    uses_excluded_short_underlying: bool = False
    earnings_week_short_option_used: bool = False
    worst_trade_loss_pct_nlv: float | None = None
    leaps_premium_pct_nlv: float | None = None


@dataclass(frozen=True)
class EquityCostStressInput:
    cost_bps: float
    stressed_oos_sharpe: float | None


@dataclass(frozen=True)
class OperationalReadinessStatus:
    live_deployment_blocked: Literal[True]
    paper_ready: Literal[False]
    live_allowed: Literal[False]
    zero_dte_readiness_required: bool
    missing_readiness_gates: tuple[str, ...]


@dataclass(frozen=True)
class StrategyFamilyGateReport:
    execution_authority: Literal["none"]
    requires_owner_approval: Literal[True]
    family: StrategyFamily
    profile_version: str
    research_scope: ResearchScope
    research_validation_passed: bool
    status: Literal["pass", "pilot-only", "fail"]
    pilot_status: Literal["standard", "low-power-pilot"]
    layer1_violations: tuple[str, ...]
    checks: tuple[StrategyFamilyCheck, ...]
    warnings: tuple[str, ...]
    cvar95: float | None
    expectancy_ci: BlockBootstrapMeanCi | None
    block_drawdown: BlockBootstrapDrawdownResult | None
    loo_shock: LeaveOneOutShockResult | None
    combo_stress_report: ComboSpreadStressReport | None
    option_twin_report: OptionTwinCostReport | None
    clustered_events: DateClusteredEventsResult | None
    operational_readiness: OperationalReadinessStatus


def evaluate_strategy_family_gate(
    *,
    family: str,
    seed: str,
    trades_total: int,
    trades_oos: int,
    regimes_covered: int,
    oos_returns: Sequence[float],
    oos_max_drawdown: float,
    trials_total: int,
    years_covered: float | None = None,
    bars_count: int | None = None,
    events_per_year: float | None = None,
    oos_sharpe: float | None = None,
    calmar: float | None = None,
    zero_drawdown_positive_cagr: bool = False,
    profit_factor: float | None = None,
    avg_win_to_loss_ratio: float | None = None,
    net_alpha_over_underlying: float | None = None,
    oos_return_skew: float | None = None,
    deflated_sharpe_probability: float | None = None,
    binomial_baseline_p_value: float | None = None,
    pbo: float | None = None,
    fdr_q_value: float | None = None,
    neighbour_pass_share: float | None = None,
    parameter_plateau_passed: bool = False,
    placebo_date_test_passed: bool = False,
    profitable_folds: int | None = None,
    regime_split_validated: bool = False,
    matched_control: MatchedControlInput | None = None,
    event_observations: Sequence[DateClusteredEventObservation] | None = None,
    bearish_hedge: BearishHedgeInput | None = None,
    equity_cost_stress: EquityCostStressInput | None = None,
    option_twin: OptionTwinCostInput | None = None,
    combo_trades: Sequence[OptionComboTrade] | None = None,
    combo_default_model: OptionComboCostModel | None = None,
    combo_account_nlv_dollars: float | None = None,
    layer1_audit: Layer1AuditInput | None = None,
    pin_risk_audited: bool = False,
    event_widening_verified: bool = False,
    annual_roll_friction_included: bool = False,
    intraday_quote_freshness_verified: bool = False,
    settlement_type: Literal["cash", "physical"] | None = None,
    block_length_override: int | None = None,
    bootstrap_resamples: int = DEFAULT_BOOTSTRAP_RESAMPLES,
) -> StrategyFamilyGateReport:
    profile = get_gate_profile(family)
    _assert_finite_seq(oos_returns, "oos_returns")
    if isinstance(oos_max_drawdown, bool) or not math.isfinite(oos_max_drawdown) or oos_max_drawdown > 0.0 or oos_max_drawdown < -1.0:
        raise ValueError(f"oos_max_drawdown must be in [-1, 0]; got {oos_max_drawdown!r}")
    if layer1_audit is not None and layer1_audit.worst_trade_loss_pct_nlv is not None:
        _assert_finite_non_negative(layer1_audit.worst_trade_loss_pct_nlv, "layer1_audit.worst_trade_loss_pct_nlv")
    if layer1_audit is not None and layer1_audit.leaps_premium_pct_nlv is not None:
        _assert_finite_non_negative(layer1_audit.leaps_premium_pct_nlv, "layer1_audit.leaps_premium_pct_nlv")
    if block_length_override is not None:
        _assert_positive_int(block_length_override, "block_length_override")
    _assert_non_negative_int(trades_total, "trades_total")
    _assert_non_negative_int(trades_oos, "trades_oos")
    _assert_non_negative_int(regimes_covered, "regimes_covered")
    _assert_positive_int(trials_total, "trials_total")

    layer1_violations: list[str] = []
    warnings: list[str] = []
    cap = LAYER1_UNIVERSAL_SAFETY_RULES.max_loss_pct_nlv + CAP_EPSILON

    clustered_events = (
        cluster_event_returns_by_date(
            event_observations,
            resamples=bootstrap_resamples,
            seed=f"{seed}:event-cluster",
        )
        if profile.sample.cluster_by_event_date and event_observations is not None
        else None
    )
    effective_trades_total = (
        clustered_events.unique_event_dates
        if clustered_events is not None
        else trades_total
    )
    effective_returns: Sequence[float] = (
        clustered_events.clustered_returns
        if clustered_events is not None and clustered_events.clustered_returns
        else oos_returns
    )

    if profile.research_scope == "defined-risk-options":
        if layer1_audit is None:
            layer1_violations.append("missing_layer1_audit")
        else:
            if not layer1_audit.options_only:
                layer1_violations.append("layer1_options_only_violated")
            if not layer1_audit.defined_risk_only:
                layer1_violations.append("layer1_defined_risk_violated")
            if layer1_audit.uses_excluded_short_underlying:
                layer1_violations.append("layer1_short_option_exclusion_violated")
            if profile.operational.block_short_options_in_earnings_week and layer1_audit.earnings_week_short_option_used:
                layer1_violations.append("layer1_earnings_week_short_option_violated")
    if layer1_audit is not None and layer1_audit.worst_trade_loss_pct_nlv is not None:
        if layer1_audit.worst_trade_loss_pct_nlv > cap:
            layer1_violations.append("layer1_max_loss_exceeds_2pct_nlv")
    if profile.operational.leaps_premium_cap_pct_nlv is not None:
        leaps_cap = profile.operational.leaps_premium_cap_pct_nlv + CAP_EPSILON
        if layer1_audit is None or layer1_audit.leaps_premium_pct_nlv is None:
            layer1_violations.append("missing_leaps_premium_cap_audit")
        elif layer1_audit.leaps_premium_pct_nlv > leaps_cap:
            layer1_violations.append("layer1_leaps_premium_exceeds_6pct_nlv")

    combo_report: ComboSpreadStressReport | None = None
    option_twin_report: OptionTwinCostReport | None = None
    cost_checks: list[StrategyFamilyCheck] = []

    if profile.cost_model.kind == "equity-bps":
        if equity_cost_stress is None:
            cost_checks.append(StrategyFamilyCheck(
                "costStress",
                "Stage-1 equity bps cost stress",
                False,
                False,
                None,
                f"cost >= 1 bps; OOS Sharpe > 0 at {profile.cost_model.pass_stress_multiple}x",
                "Missing required equity_cost_stress input.",
            ))
        else:
            ok = (
                _is_finite_num(equity_cost_stress.cost_bps)
                and equity_cost_stress.cost_bps >= 1.0
                and _is_finite_num(equity_cost_stress.stressed_oos_sharpe)
                and equity_cost_stress.stressed_oos_sharpe > 0.0
            )
            cost_checks.append(StrategyFamilyCheck(
                "costStress",
                "Stage-1 equity bps cost stress",
                ok,
                False,
                equity_cost_stress.stressed_oos_sharpe,
                f"cost >= 1 bps; OOS Sharpe > 0 at {profile.cost_model.pass_stress_multiple}x",
                f"Base {equity_cost_stress.cost_bps} bps; stressed OOS Sharpe {equity_cost_stress.stressed_oos_sharpe}.",
            ))

        if profile.cost_model.stage2_option_twin_required:
            if option_twin is None:
                cost_checks.append(StrategyFamilyCheck(
                    "stage2OptionTwin",
                    "Stage-2 Option-Twin NBBO cost gate",
                    False,
                    False,
                    None,
                    f"+EV at {profile.cost_model.option_twin_pass_stress_multiple}x NBBO",
                    "Missing required Stage-2 Option-Twin combo stress input (Vertex enforces No Shares Ever).",
                ))
            else:
                option_twin_report = require_option_twin_cost_pass(profile.family, option_twin)
                for v in option_twin_report.layer1_violations:
                    if v not in layer1_violations:
                        layer1_violations.append(v)
                for w in option_twin_report.warnings:
                    if w not in warnings:
                        warnings.append(w)
                romr = (
                    None
                    if option_twin_report.combo_stress_report.tiers is None
                    else option_twin_report.combo_stress_report.tiers.pass_tier.mean_net_romr
                )
                cost_checks.append(StrategyFamilyCheck(
                    "stage2OptionTwin",
                    "Stage-2 Option-Twin NBBO cost gate",
                    option_twin_report.passed,
                    False,
                    romr,
                    f"+EV at {profile.cost_model.option_twin_pass_stress_multiple}x NBBO",
                    "Passed Stage-2 Option-Twin NBBO stress."
                    if option_twin_report.passed
                    else f"Failed Stage-2 Option-Twin: {', '.join((*option_twin_report.failure_reasons, *option_twin_report.layer1_violations))}.",
                ))
    else:
        if combo_trades is None:
            cost_checks.append(StrategyFamilyCheck(
                "costStress",
                "NBBO combo spread stress",
                False,
                False,
                None,
                f"cents/leg NBBO >= {profile.cost_model.pass_stress_multiple}x",
                "Missing required cents/leg NBBO combo_trades input."
                if equity_cost_stress is None
                else "Equity bps cost stress is refused for option families; supply combo_trades.",
            ))
        else:
            combo_report = evaluate_combo_spread_stress(
                combo_trades,
                default_model=combo_default_model,
                account_nlv_dollars=combo_account_nlv_dollars,
                pass_stress_multiple=profile.cost_model.pass_stress_multiple,
                diagnostic_stress_multiple=profile.cost_model.diagnostic_stress_multiple,
                require_exit_widening=profile.cost_model.require_exit_widening,
                require_nlv_check=True,
            )
            for v in combo_report.layer1_violations:
                if v not in layer1_violations:
                    layer1_violations.append(v)
            for w in combo_report.warnings:
                if w not in warnings:
                    warnings.append(w)
            romr = None if combo_report.tiers is None else combo_report.tiers.pass_tier.mean_net_romr
            cost_checks.append(StrategyFamilyCheck(
                "costStress",
                "NBBO combo spread stress",
                combo_report.passed,
                False,
                romr,
                f"+EV at {profile.cost_model.pass_stress_multiple}x NBBO ({profile.cost_model.diagnostic_stress_multiple}x diagnostic)",
                f"Survived {profile.cost_model.pass_stress_multiple}x NBBO combo stress."
                if combo_report.passed
                else f"Failed NBBO combo stress: {', '.join((*combo_report.failure_reasons, *combo_report.layer1_violations))}.",
            ))
        if profile.cost_model.require_event_widening:
            cost_checks.append(StrategyFamilyCheck(
                "eventWidening",
                "Event-day spread widening stress",
                event_widening_verified,
                False,
                1.0 if event_widening_verified else 0.0,
                "event_widening_verified == True",
                "Event-day NBBO spread widening verified." if event_widening_verified else "Missing event-day spread widening verification.",
            ))
        if profile.cost_model.include_annual_roll_friction:
            cost_checks.append(StrategyFamilyCheck(
                "annualRollFriction",
                "LEAPS annual strike/expiry roll friction",
                annual_roll_friction_included,
                False,
                1.0 if annual_roll_friction_included else 0.0,
                "annual_roll_friction_included == True",
                "Annual LEAPS roll friction included." if annual_roll_friction_included else "Missing annual LEAPS roll friction.",
            ))

    block_len = (
        block_length_override
        if block_length_override is not None
        else profile.bootstrap_and_stress.default_block_length
    )
    computed_cvar = cvar95(effective_returns)
    exp_ci = block_bootstrap_mean_ci(effective_returns, block_len, bootstrap_resamples, f"{seed}:expectancy")
    block_dd = block_bootstrap_drawdown(effective_returns, block_len, bootstrap_resamples, f"{seed}:drawdown")

    checks: list[StrategyFamilyCheck] = [
        StrategyFamilyCheck(
            "layer1Safety",
            "Layer 1 universal owner safety floor",
            len(layer1_violations) == 0,
            False,
            float(len(layer1_violations)),
            "0 Layer 1 violations",
            "All Layer 1 safety checks satisfied (execution_authority: none)."
            if not layer1_violations
            else f"Layer 1 violations: {', '.join(layer1_violations)}.",
        ),
        *cost_checks,
        StrategyFamilyCheck(
            "minTrades",
            "Minimum unique event dates (date-clustered)" if profile.sample.cluster_by_event_date else "Minimum sample size",
            effective_trades_total >= profile.sample.min_trades_total and trades_oos >= profile.sample.min_trades_oos,
            False,
            float(effective_trades_total),
            f">= {profile.sample.min_trades_total} total, >= {profile.sample.min_trades_oos} OOS",
            f"{effective_trades_total} total, {trades_oos} OOS.",
        ),
    ]

    if profile.sample.min_years is not None:
        years_ok = _is_finite_num(years_covered) and years_covered >= profile.sample.min_years
        checks.append(StrategyFamilyCheck(
            "minYears",
            "Minimum calendar history horizon",
            years_ok,
            False,
            None if years_covered is None else float(years_covered),
            f">= {profile.sample.min_years} years",
            "Missing required years_covered." if years_covered is None else f"{years_covered} years covered.",
        ))

    if profile.sample.min_bars is not None:
        bars_ok = bars_count is not None and not isinstance(bars_count, bool) and bars_count >= profile.sample.min_bars
        checks.append(StrategyFamilyCheck(
            "minBars",
            "Minimum underlying history bars",
            bars_ok,
            False,
            None if bars_count is None else float(bars_count),
            f">= {profile.sample.min_bars} bars",
            "Missing required bars_count." if bars_count is None else f"{bars_count} bars available.",
        ))

    checks.append(StrategyFamilyCheck(
        "minRegimes",
        "Regime coverage",
        regimes_covered >= profile.sample.min_regimes,
        False,
        float(regimes_covered),
        f">= {profile.sample.min_regimes} regime(s)",
        f"Covered {regimes_covered} regime(s).",
    ))

    if profile.sample.max_events_per_year is not None:
        rate_ok = (
            _is_finite_num(events_per_year)
            and events_per_year > 0.0
            and events_per_year <= profile.sample.max_events_per_year
        )
        checks.append(StrategyFamilyCheck(
            "eventFrequencyCap",
            "Rare-event annual frequency cap",
            rate_ok,
            False,
            events_per_year,
            f"<= {profile.sample.max_events_per_year} events/year",
            "Missing events_per_year." if events_per_year is None else f"{events_per_year} events/year.",
        ))

    if profile.oos_and_walk_forward.forward_folds > 0 and not profile.oos_and_walk_forward.drop_standalone_bull_folds:
        folds_ok = (
            profitable_folds is not None
            and not isinstance(profitable_folds, bool)
            and profitable_folds >= profile.oos_and_walk_forward.min_profitable_folds
        )
        checks.append(StrategyFamilyCheck(
            "forwardFolds",
            "Walk-forward profitable folds",
            folds_ok,
            False,
            None if profitable_folds is None else float(profitable_folds),
            f">= {profile.oos_and_walk_forward.min_profitable_folds} of {profile.oos_and_walk_forward.forward_folds}",
            "Missing profitable_folds." if profitable_folds is None else f"{profitable_folds} of {profile.oos_and_walk_forward.forward_folds} folds profitable.",
        ))

    if profile.oos_and_walk_forward.require_regime_split:
        checks.append(StrategyFamilyCheck(
            "regimeSplit",
            "Regime-stratified OOS split",
            regime_split_validated,
            False,
            1.0 if regime_split_validated else 0.0,
            "regime_split_validated == True",
            "Regime-stratified OOS supplied." if regime_split_validated else "Missing regime-stratified OOS validation.",
        ))

    if profile.oos_and_walk_forward.require_matched_control and profile.sample.min_control_sessions is not None:
        min_ctrl = profile.sample.min_control_sessions
        eff_lo = (
            clustered_events.alpha_ci.ci_lower
            if clustered_events is not None and clustered_events.alpha_ci is not None
            else (None if matched_control is None else matched_control.alpha_ci_lower)
        )
        eff_hi = (
            clustered_events.alpha_ci.ci_upper
            if clustered_events is not None and clustered_events.alpha_ci is not None
            else (None if matched_control is None else matched_control.alpha_ci_upper)
        )
        ctrl_ok = (
            matched_control is not None
            and matched_control.control_session_count >= min_ctrl
            and _is_finite_num(eff_lo)
            and _is_finite_num(eff_hi)
            and eff_lo <= eff_hi
            and eff_lo > 0.0
        )
        checks.append(StrategyFamilyCheck(
            "matchedControl",
            "Paired alpha vs matched control",
            ctrl_ok,
            False,
            eff_lo,
            f"control sessions >= {min_ctrl} and 95% CI lower > 0",
            "Missing matched_control." if matched_control is None else f"{matched_control.control_session_count} controls; CI [{eff_lo}, {eff_hi}].",
        ))

    if profile.metrics.oos_sharpe_min is not None:
        checks.append(StrategyFamilyCheck(
            "oosSharpe",
            "Out-of-sample Sharpe",
            _is_finite_num(oos_sharpe) and oos_sharpe >= profile.metrics.oos_sharpe_min,
            False,
            oos_sharpe,
            f">= {profile.metrics.oos_sharpe_min}",
            "Missing OOS Sharpe." if oos_sharpe is None else f"OOS Sharpe {oos_sharpe:.2f}.",
        ))

    if profile.metrics.calmar_min is not None:
        calmar_ok = zero_drawdown_positive_cagr or (_is_finite_num(calmar) and calmar >= profile.metrics.calmar_min)
        checks.append(StrategyFamilyCheck(
            "calmar",
            "Out-of-sample Calmar ratio",
            calmar_ok,
            False,
            calmar,
            f">= {profile.metrics.calmar_min}",
            "Zero realized drawdown with positive CAGR."
            if zero_drawdown_positive_cagr
            else ("Missing Calmar." if calmar is None else f"Calmar {calmar:.2f}."),
        ))

    if profile.metrics.profit_factor_min is not None:
        checks.append(StrategyFamilyCheck(
            "profitFactor",
            "Out-of-sample Profit Factor",
            _is_finite_num(profit_factor) and profit_factor >= profile.metrics.profit_factor_min,
            False,
            profit_factor,
            f">= {profile.metrics.profit_factor_min}",
            "Missing Profit Factor." if profit_factor is None else f"Profit Factor {profit_factor:.2f}.",
        ))

    if profile.metrics.avg_win_to_loss_min is not None:
        checks.append(StrategyFamilyCheck(
            "avgWinToLoss",
            "Positive-skew avgWin / avgLoss payoff ratio",
            _is_finite_num(avg_win_to_loss_ratio) and avg_win_to_loss_ratio >= profile.metrics.avg_win_to_loss_min,
            False,
            avg_win_to_loss_ratio,
            f">= {profile.metrics.avg_win_to_loss_min}",
            "Missing avg_win_to_loss_ratio." if avg_win_to_loss_ratio is None else f"avgWin/avgLoss {avg_win_to_loss_ratio:.2f}.",
        ))

    if profile.metrics.require_positive_alpha_net_of_roll:
        checks.append(StrategyFamilyCheck(
            "netAlphaOverUnderlying",
            "Net alpha vs underlying after theta/financing/roll",
            _is_finite_num(net_alpha_over_underlying) and net_alpha_over_underlying > 0.0,
            False,
            net_alpha_over_underlying,
            "> 0",
            "Missing net_alpha_over_underlying." if net_alpha_over_underlying is None else f"Net alpha {net_alpha_over_underlying:.4f}.",
        ))

    if profile.evaluation_mode == "portfolio-marginal-and-crisis-alpha":
        if bearish_hedge is None:
            checks.append(StrategyFamilyCheck(
                "bearishPortfolioMarginal",
                "Bearish hedge portfolio-marginal and crisis-alpha checks",
                False,
                False,
                None,
                ">= 2/3 bear regimes; DD red >= 15% OR Calmar >= +10%; beat put >= +0.25 SR; drag <= 2%/yr",
                "Missing required bearish_hedge metrics.",
            ))
        else:
            dd_red_min = profile.metrics.portfolio_max_dd_reduction_rel_min or 0.15
            calmar_lift_min = profile.metrics.portfolio_calmar_lift_rel_min or 0.10
            beat_put_min = profile.metrics.beat_always_on_put_baseline_sharpe_delta_min or 0.25
            drag_max = profile.metrics.max_annual_bull_carry_drag_pct_nlv or 0.02
            bear_ok = (
                bearish_hedge.total_bear_regimes >= profile.sample.min_regimes
                and bearish_hedge.positive_bear_regimes >= profile.oos_and_walk_forward.min_profitable_folds
            )
            marginal_ok = (
                (_is_finite_num(bearish_hedge.portfolio_max_dd_reduction_rel) and bearish_hedge.portfolio_max_dd_reduction_rel >= dd_red_min - CAP_EPSILON)
                or (_is_finite_num(bearish_hedge.portfolio_calmar_lift_rel) and bearish_hedge.portfolio_calmar_lift_rel >= calmar_lift_min - CAP_EPSILON)
            )
            beat_ok = _is_finite_num(bearish_hedge.always_on_put_baseline_sharpe_delta) and bearish_hedge.always_on_put_baseline_sharpe_delta >= beat_put_min - CAP_EPSILON
            drag_ok = _is_finite_num(bearish_hedge.annual_bull_carry_drag_pct_nlv) and 0.0 <= bearish_hedge.annual_bull_carry_drag_pct_nlv <= drag_max + CAP_EPSILON
            checks.extend([
                StrategyFamilyCheck(
                    "bearRegimeConditional",
                    "Bear-regime conditional OOS performance",
                    bear_ok,
                    False,
                    float(bearish_hedge.positive_bear_regimes),
                    f">= {profile.oos_and_walk_forward.min_profitable_folds} of >= {profile.sample.min_regimes} bear regimes",
                    f"{bearish_hedge.positive_bear_regimes} of {bearish_hedge.total_bear_regimes} bear regimes positive.",
                ),
                StrategyFamilyCheck(
                    "portfolioMarginalDelta",
                    "Portfolio marginal Max DD or Calmar improvement",
                    marginal_ok,
                    False,
                    max(bearish_hedge.portfolio_max_dd_reduction_rel, bearish_hedge.portfolio_calmar_lift_rel),
                    f"DD red >= {dd_red_min*100:.0f}% OR Calmar >= +{calmar_lift_min*100:.0f}%",
                    f"DD reduction {bearish_hedge.portfolio_max_dd_reduction_rel*100:.1f}%, Calmar lift {bearish_hedge.portfolio_calmar_lift_rel*100:.1f}%.",
                ),
                StrategyFamilyCheck(
                    "beatAlwaysOnPutBaseline",
                    "Beats always-on put baseline",
                    beat_ok,
                    False,
                    bearish_hedge.always_on_put_baseline_sharpe_delta,
                    f">= +{beat_put_min} Sharpe delta",
                    f"Sharpe delta vs always-on put: {bearish_hedge.always_on_put_baseline_sharpe_delta:.2f}.",
                ),
                StrategyFamilyCheck(
                    "bullCarryDrag",
                    "Bull-market annual carry drag cap",
                    drag_ok,
                    False,
                    bearish_hedge.annual_bull_carry_drag_pct_nlv,
                    f"<= {drag_max*100:.1f}% NLV/yr",
                    f"Annual bull carry drag {bearish_hedge.annual_bull_carry_drag_pct_nlv*100:.2f}% NLV/yr.",
                ),
                StrategyFamilyCheck(
                    "antiChaseBounceCheck",
                    "Anti-chase relief-bounce entry verification",
                    bearish_hedge.anti_chase_bounce_verified,
                    False,
                    1.0 if bearish_hedge.anti_chase_bounce_verified else 0.0,
                    "anti_chase_bounce_verified == True",
                    "Relief-bounce entry verified." if bearish_hedge.anti_chase_bounce_verified else "Missing relief-bounce entry verification.",
                ),
                StrategyFamilyCheck(
                    "vixSpikeStress",
                    "VIX-spike gap and widening stress",
                    bearish_hedge.vix_spike_stress_passed,
                    False,
                    1.0 if bearish_hedge.vix_spike_stress_passed else 0.0,
                    "vix_spike_stress_passed == True",
                    "VIX-spike stress passed." if bearish_hedge.vix_spike_stress_passed else "Failed or missing VIX-spike stress.",
                ),
            ])

    checks.append(StrategyFamilyCheck(
        "oosMaxDrawdown",
        "Realized OOS max drawdown",
        oos_max_drawdown >= profile.metrics.max_oos_drawdown_min,
        False,
        oos_max_drawdown,
        f">= {profile.metrics.max_oos_drawdown_min * 100:.0f}%",
        f"OOS max drawdown {oos_max_drawdown * 100:.2f}%.",
    ))

    if profile.metrics.cvar95_min_pct_nlv is not None:
        checks.append(StrategyFamilyCheck(
            "cvar95",
            "OOS CVaR95 (Expected Shortfall)",
            computed_cvar is not None and computed_cvar >= profile.metrics.cvar95_min_pct_nlv - CAP_EPSILON,
            False,
            computed_cvar,
            f">= {profile.metrics.cvar95_min_pct_nlv * 100:.1f}% NLV",
            "Missing OOS returns." if computed_cvar is None else f"CVaR95 {computed_cvar * 100:.2f}% NLV.",
        ))

    if profile.metrics.require_positive_expectancy_ci:
        checks.append(StrategyFamilyCheck(
            "expectancyCi",
            "OOS net expectancy 95% block-bootstrap CI",
            exp_ci is not None and exp_ci.mean > 0.0 and exp_ci.ci_lower > 0.0,
            False,
            None if exp_ci is None else exp_ci.ci_lower,
            "mean > 0 and 95% CI lower > 0",
            "Need >= 3 OOS returns." if exp_ci is None else f"Mean {exp_ci.mean:.5f}, CI [{exp_ci.ci_lower:.5f}, {exp_ci.ci_upper:.5f}].",
        ))

    if profile.multiple_testing.max_pre_registered_hypotheses is not None:
        checks.append(StrategyFamilyCheck(
            "hypothesisBudget",
            "Pre-registered hypothesis budget",
            trials_total <= profile.multiple_testing.max_pre_registered_hypotheses,
            False,
            float(trials_total),
            f"<= {profile.multiple_testing.max_pre_registered_hypotheses} trials",
            f"{trials_total} trials in family ledger.",
        ))

    dsr_mode = profile.multiple_testing.dsr_mode
    if dsr_mode in ("exempt", "exempt-low-frequency", "active-regime-or-portfolio-delta"):
        checks.append(StrategyFamilyCheck(
            "deflatedSharpe",
            f"Deflated Sharpe ratio ({dsr_mode})",
            True,
            True,
            deflated_sharpe_probability,
            f"{dsr_mode} (diagnostic only)",
            f"Standalone pooled DSR >= 0.95 dropped for {profile.family} ({dsr_mode}).",
        ))
    elif dsr_mode == "diagnostic-when-skewed":
        skew_floor = profile.multiple_testing.dsr_skew_diagnostic_threshold
        assert skew_floor is not None
        if _is_finite_num(oos_return_skew) and oos_return_skew < skew_floor:
            warnings.append("dsr_diagnostic_due_to_negative_skew")
            checks.append(StrategyFamilyCheck(
                "deflatedSharpe",
                "Deflated Sharpe ratio (diagnostic for skewed 0DTE)",
                True,
                True,
                deflated_sharpe_probability,
                f"diagnostic (skew {oos_return_skew:.2f} < {skew_floor})",
                "Skewed return profile: DSR diagnostic; enforced via hypothesis budget, PBO, CVaR95, matched-control.",
            ))
        else:
            dsr_min = profile.multiple_testing.deflated_sharpe_min
            assert dsr_min is not None
            checks.append(StrategyFamilyCheck(
                "deflatedSharpe",
                "Deflated Sharpe ratio",
                _is_unit_prob(deflated_sharpe_probability) and deflated_sharpe_probability >= dsr_min,
                False,
                deflated_sharpe_probability,
                f">= {dsr_min}",
                "Missing DSR." if deflated_sharpe_probability is None else f"DSR {deflated_sharpe_probability:.3f}.",
            ))
    else:
        dsr_min = profile.multiple_testing.deflated_sharpe_min
        assert dsr_min is not None
        checks.append(StrategyFamilyCheck(
            "deflatedSharpe",
            "Per-family N_eff Deflated Sharpe ratio",
            _is_unit_prob(deflated_sharpe_probability) and deflated_sharpe_probability >= dsr_min,
            False,
            deflated_sharpe_probability,
            f">= {dsr_min} (per-family N_eff)",
            "Missing per-family DSR." if deflated_sharpe_probability is None else f"Per-family N_eff DSR {deflated_sharpe_probability:.3f}.",
        ))

    if profile.multiple_testing.binomial_baseline_p_max is not None:
        checks.append(StrategyFamilyCheck(
            "binomialBaseline",
            "Binomial / bootstrap p-value vs baseline",
            _is_unit_prob(binomial_baseline_p_value) and binomial_baseline_p_value <= profile.multiple_testing.binomial_baseline_p_max,
            False,
            binomial_baseline_p_value,
            f"<= {profile.multiple_testing.binomial_baseline_p_max}",
            "Missing binomial_baseline_p_value." if binomial_baseline_p_value is None else f"Baseline p-value {binomial_baseline_p_value:.4f}.",
        ))

    if profile.multiple_testing.pbo_max is not None:
        checks.append(StrategyFamilyCheck(
            "pbo",
            "Probability of Backtest Overfitting (PBO)",
            _is_unit_prob(pbo) and pbo <= profile.multiple_testing.pbo_max,
            False,
            pbo,
            f"<= {profile.multiple_testing.pbo_max}",
            "Missing PBO." if pbo is None else f"PBO {pbo:.3f}.",
        ))

    if profile.multiple_testing.fdr_alpha is not None:
        checks.append(StrategyFamilyCheck(
            "fdr",
            "Benjamini-Hochberg q-value",
            _is_unit_prob(fdr_q_value) and fdr_q_value <= profile.multiple_testing.fdr_alpha,
            False,
            fdr_q_value,
            f"<= {profile.multiple_testing.fdr_alpha}",
            "Missing FDR q-value." if fdr_q_value is None else f"BH q-value {fdr_q_value:.4f}.",
        ))

    if profile.multiple_testing.neighbour_share_min is not None:
        checks.append(StrategyFamilyCheck(
            "neighbours",
            "Parameter neighbourhood stability",
            _is_unit_prob(neighbour_pass_share) and neighbour_pass_share >= profile.multiple_testing.neighbour_share_min,
            False,
            neighbour_pass_share,
            f">= {profile.multiple_testing.neighbour_share_min * 100:.0f}%",
            "Missing neighbour_pass_share." if neighbour_pass_share is None else f"{neighbour_pass_share * 100:.1f}% held.",
        ))

    if profile.multiple_testing.require_parameter_plateau:
        checks.append(StrategyFamilyCheck(
            "parameterPlateau",
            "Parameter plateau stability",
            parameter_plateau_passed,
            False,
            1.0 if parameter_plateau_passed else 0.0,
            "parameter_plateau_passed == True",
            "Parameter plateau verified." if parameter_plateau_passed else "Missing parameter plateau verification.",
        ))

    if profile.multiple_testing.require_placebo_date_test:
        checks.append(StrategyFamilyCheck(
            "placeboDateTest",
            "Placebo event-date falsification test",
            placebo_date_test_passed,
            False,
            1.0 if placebo_date_test_passed else 0.0,
            "placebo_date_test_passed == True",
            "Placebo date test passed." if placebo_date_test_passed else "Missing placebo event-date test.",
        ))

    loo_shock: LeaveOneOutShockResult | None = None
    if profile.bootstrap_and_stress.bootstrap_method != "leave-one-out-shock":
        dd_floor = profile.bootstrap_and_stress.drawdown_p5_min
        assert dd_floor is not None
        bs_ok = (
            block_dd is not None
            and block_dd.probability_of_profit >= profile.bootstrap_and_stress.probability_of_profit_min
            and block_dd.drawdown_p5 >= dd_floor
        )
        checks.append(StrategyFamilyCheck(
            "blockBootstrap",
            f"Block-bootstrap ({profile.bootstrap_and_stress.bootstrap_method}) drawdown and profit probability",
            bs_ok,
            False,
            None if block_dd is None else block_dd.drawdown_p5,
            f"P(profit) >= {profile.bootstrap_and_stress.probability_of_profit_min}, p5 DD >= {dd_floor * 100:.0f}%",
            "Need at least 3 OOS returns." if block_dd is None else f"P(profit) {block_dd.probability_of_profit:.3f}, p5 DD {block_dd.drawdown_p5 * 100:.2f}%.",
        ))
    else:
        shock_count = profile.bootstrap_and_stress.consecutive_max_loss_shock_count
        assert shock_count is not None
        loo_shock = _evaluate_loo_and_shock(
            effective_returns,
            -profile.metrics.max_single_trade_loss_pct_nlv,
            shock_count,
            profile.metrics.max_oos_drawdown_min,
        )
        shock_ok = (
            loo_shock is not None
            and block_dd is not None
            and loo_shock.loo_passed
            and loo_shock.shock_passed
            and block_dd.probability_of_profit >= profile.bootstrap_and_stress.probability_of_profit_min
        )
        checks.append(StrategyFamilyCheck(
            "looShockStress",
            "Leave-one-out and consecutive max-loss shock stress",
            shock_ok,
            False,
            None if loo_shock is None else loo_shock.shocked_cumulative_return,
            f"LOO mean > 0, survives {shock_count}x max-loss shocks, P(profit) >= {profile.bootstrap_and_stress.probability_of_profit_min}",
            "Need at least 3 OOS returns." if loo_shock is None else f"LOO mean {loo_shock.loo_mean:.4f}.",
        ))

    if profile.cost_model.require_pin_audit:
        checks.append(StrategyFamilyCheck(
            "pinAudit",
            "Pin and assignment risk audit",
            pin_risk_audited,
            False,
            1.0 if pin_risk_audited else 0.0,
            "pin_risk_audited == True",
            "Pin/assignment audited." if pin_risk_audited else "Missing pin/assignment audit.",
        ))
    if profile.operational.require_intraday_quote_freshness:
        checks.append(StrategyFamilyCheck(
            "intradayQuoteFreshness",
            "Intraday quote freshness verification",
            intraday_quote_freshness_verified,
            False,
            1.0 if intraday_quote_freshness_verified else 0.0,
            "intraday_quote_freshness_verified == True",
            "Intraday quote freshness verified." if intraday_quote_freshness_verified else "Missing intraday quote freshness verification.",
        ))
    if profile.operational.prefer_cash_settled_index and settlement_type == "physical":
        warnings.append("prefer_cash_settled_index")

    research_passed = all(c.diagnostic or c.passed for c in checks)
    is_pilot = (
        research_passed
        and profile.sample.low_power_pilot_threshold is not None
        and effective_trades_total < profile.sample.low_power_pilot_threshold
    )
    if is_pilot:
        warnings.append("low_power_pilot")
    status: Literal["pass", "pilot-only", "fail"] = (
        ("pilot-only" if is_pilot else "pass") if research_passed else "fail"
    )
    return StrategyFamilyGateReport(
        execution_authority="none",
        requires_owner_approval=True,
        family=profile.family,
        profile_version=profile.version,
        research_scope=profile.research_scope,
        research_validation_passed=research_passed,
        status=status,
        pilot_status="low-power-pilot" if is_pilot else "standard",
        layer1_violations=tuple(layer1_violations),
        checks=tuple(checks),
        warnings=tuple(warnings),
        cvar95=computed_cvar,
        expectancy_ci=exp_ci,
        block_drawdown=block_dd,
        loo_shock=loo_shock,
        combo_stress_report=combo_report,
        option_twin_report=option_twin_report,
        clustered_events=clustered_events,
        operational_readiness=OperationalReadinessStatus(
            live_deployment_blocked=True,
            paper_ready=False,
            live_allowed=False,
            zero_dte_readiness_required=profile.operational.zero_dte_readiness_required,
            missing_readiness_gates=LAYER1_UNIVERSAL_SAFETY_RULES.zero_dte_live_readiness_gates
            if profile.operational.zero_dte_readiness_required
            else (),
        ),
    )


# ---------------------------------------------------------------------------
# Advisory GatePolicy criterion hints (canonical exact-decimal strings for
# backtesting.lineage.AcceptanceCriterion across all six PROMOTION_GATES)

@dataclass(frozen=True)
class CriterionHint:
    gate: str
    metric_id: str
    operator: Literal["lt", "lte", "eq", "gte", "gt"]
    threshold: str
    unit: str
    blocking: bool
    advisory: bool = True


def _canonical_decimal(value: float | int) -> str:
    if isinstance(value, int):
        return str(value)
    text = f"{value:.10f}".rstrip("0").rstrip(".")
    return "0" if text == "-0" else text


def experiment_gate_criterion_hints(family: str) -> tuple[CriterionHint, ...]:
    """Advisory hints mapped to all six PROMOTION_GATES using canonical exact-decimal strings.

    Never builds a GatePolicy or injects default thresholds into `experiment_gates.py`.
    """
    profile = get_gate_profile(family)
    hints: list[CriterionHint] = [
        CriterionHint(
            gate="reproducible-backtest",
            metric_id="unique_event_dates" if profile.sample.cluster_by_event_date else "trades_total",
            operator="gte",
            threshold=_canonical_decimal(profile.sample.min_trades_total),
            unit="count",
            blocking=True,
        ),
    ]

    if profile.evaluation_mode == "portfolio-marginal-and-crisis-alpha":
        hints.append(CriterionHint(
            gate="out-of-sample",
            metric_id="portfolio_max_dd_reduction_rel",
            operator="gte",
            threshold=_canonical_decimal(profile.metrics.portfolio_max_dd_reduction_rel_min or 0.15),
            unit="fraction",
            blocking=True,
        ))
    elif profile.metrics.oos_sharpe_min is not None:
        hints.append(CriterionHint(
            gate="out-of-sample",
            metric_id="oos_sharpe",
            operator="gte",
            threshold=_canonical_decimal(profile.metrics.oos_sharpe_min),
            unit="ratio",
            blocking=True,
        ))
    elif profile.metrics.calmar_min is not None:
        hints.append(CriterionHint(
            gate="out-of-sample",
            metric_id="oos_calmar",
            operator="gte",
            threshold=_canonical_decimal(profile.metrics.calmar_min),
            unit="ratio",
            blocking=True,
        ))
    else:
        hints.append(CriterionHint(
            gate="out-of-sample",
            metric_id="oos_expectancy_ci_lower",
            operator="gt",
            threshold="0",
            unit="fraction_nlv",
            blocking=True,
        ))

    if profile.oos_and_walk_forward.drop_standalone_bull_folds:
        hints.append(CriterionHint(
            gate="walk-forward",
            metric_id="positive_bear_regimes",
            operator="gte",
            threshold=_canonical_decimal(profile.oos_and_walk_forward.min_profitable_folds),
            unit="count",
            blocking=True,
        ))
    elif profile.oos_and_walk_forward.forward_folds > 0:
        hints.append(CriterionHint(
            gate="walk-forward",
            metric_id="profitable_forward_folds",
            operator="gte",
            threshold=_canonical_decimal(profile.oos_and_walk_forward.min_profitable_folds),
            unit="count",
            blocking=True,
        ))
    elif profile.oos_and_walk_forward.require_matched_control:
        hints.append(CriterionHint(
            gate="walk-forward",
            metric_id="matched_control_alpha_ci_lower",
            operator="gt",
            threshold="0",
            unit="fraction_nlv",
            blocking=True,
        ))
    else:
        hints.append(CriterionHint(
            gate="walk-forward",
            metric_id="regime_split_validated",
            operator="eq",
            threshold="1",
            unit="boolean",
            blocking=True,
        ))

    if profile.bootstrap_and_stress.drawdown_p5_min is not None:
        hints.append(CriterionHint(
            gate="stress",
            metric_id="block_bootstrap_drawdown_p5",
            operator="gte",
            threshold=_canonical_decimal(profile.bootstrap_and_stress.drawdown_p5_min),
            unit="fraction",
            blocking=True,
        ))
    else:
        hints.append(CriterionHint(
            gate="stress",
            metric_id="shocked_cumulative_return",
            operator="gt",
            threshold="0",
            unit="fraction",
            blocking=True,
        ))

    if profile.cost_model.kind == "option-combo-cents-per-leg" or profile.cost_model.stage2_option_twin_required:
        hints.append(CriterionHint(
            gate="cost-sensitivity",
            metric_id="nbbo_combo_spread_1_5x_mean_net_romr",
            operator="gt",
            threshold="0",
            unit="fraction_max_risk",
            blocking=True,
        ))
    else:
        hints.append(CriterionHint(
            gate="cost-sensitivity",
            metric_id="equity_2x_cost_stressed_oos_sharpe",
            operator="gt",
            threshold="0",
            unit="ratio",
            blocking=True,
        ))

    hints.append(CriterionHint(
        gate="forward-paper",
        metric_id="paper_max_single_trade_loss_pct_nlv",
        operator="lte",
        threshold=_canonical_decimal(LAYER1_UNIVERSAL_SAFETY_RULES.max_loss_pct_nlv),
        unit="fraction_nlv",
        blocking=True,
    ))
    return tuple(hints)


def export_gate_profiles_json() -> str:
    payload = {
        "layer1": LAYER1_UNIVERSAL_SAFETY_RULES.to_camel_dict(),
        "legacyAliases": dict(LEGACY_STRATEGY_FAMILY_ALIASES),
        "profiles": {
            family: STRATEGY_FAMILY_GATE_PROFILES[family].to_camel_dict()
            for family in STRATEGY_FAMILY_IDS
        },
    }
    return json.dumps(payload, sort_keys=True)


if __name__ == "__main__":  # pragma: no cover
    if "--dump-json" in sys.argv[1:]:
        sys.stdout.write(export_gate_profiles_json())
    else:
        raise SystemExit("Usage: python3 -B -I gate_profiles.py --dump-json")
