"""Layer 1 hard owner safety floor, Layer 2 strategy-family validation profiles,
and cents/leg NBBO combo spread stress evaluator.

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

GATE_PROFILE_VERSION = "vertex-gate-profiles-v1"
DEFAULT_BOOTSTRAP_RESAMPLES = 1000
CENTS_PER_DOLLAR = 100.0
CAP_EPSILON = 1e-6

StrategyFamily = Literal[
    "macro-regime",
    "trend-following",
    "swing-options",
    "intraday-momentum",
    "daily-0dte-options",
    "rare-event-options",
]

STRATEGY_FAMILY_IDS: tuple[StrategyFamily, ...] = (
    "macro-regime",
    "trend-following",
    "swing-options",
    "intraday-momentum",
    "daily-0dte-options",
    "rare-event-options",
)

ResearchScope = Literal["underlying-signal-only", "defined-risk-options"]
DsrMode = Literal["gate", "diagnostic-when-skewed", "exempt"]
BootstrapMethod = Literal["block", "leave-one-out-shock"]
CostModelKind = Literal["equity-bps", "option-combo-cents-per-leg"]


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
    min_regimes: int
    min_control_sessions: int | None
    low_power_pilot_threshold: int | None
    max_events_per_year: float | None


@dataclass(frozen=True)
class OosAndWalkForwardRules:
    in_sample_fraction: float
    forward_folds: int
    min_profitable_folds: int
    require_regime_split: bool
    require_matched_control: bool


@dataclass(frozen=True)
class MetricRules:
    oos_sharpe_min: float | None
    calmar_min: float | None
    profit_factor_min: float | None
    require_positive_expectancy_ci: bool
    max_oos_drawdown_min: float
    max_single_trade_loss_pct_nlv: float
    cvar95_min_pct_nlv: float | None


@dataclass(frozen=True)
class MultipleTestingRules:
    dsr_mode: DsrMode
    deflated_sharpe_min: float | None
    dsr_skew_diagnostic_threshold: float | None
    max_pre_registered_hypotheses: int | None
    pbo_max: float | None
    fdr_alpha: float | None
    neighbour_share_min: float | None


@dataclass(frozen=True)
class BootstrapAndStressRules:
    bootstrap_method: BootstrapMethod
    default_block_length: int
    drawdown_p5_min: float | None
    probability_of_profit_min: float
    consecutive_max_loss_shock_count: int | None


@dataclass(frozen=True)
class CostModelRules:
    kind: CostModelKind
    pass_stress_multiple: float
    diagnostic_stress_multiple: float | None
    require_exit_widening: bool
    require_pin_audit: bool


@dataclass(frozen=True)
class OperationalRules:
    zero_dte_readiness_required: bool
    prefer_cash_settled_index: bool


@dataclass(frozen=True)
class GateProfile:
    family: StrategyFamily
    label: str
    version: str
    research_scope: ResearchScope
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
                "bootstrapMethod": self.bootstrap_and_stress.bootstrap_method,
                "consecutiveMaxLossShockCount": self.bootstrap_and_stress.consecutive_max_loss_shock_count,
                "defaultBlockLength": self.bootstrap_and_stress.default_block_length,
                "drawdownP5Min": self.bootstrap_and_stress.drawdown_p5_min,
                "probabilityOfProfitMin": self.bootstrap_and_stress.probability_of_profit_min,
            },
            "costModel": {
                "diagnosticStressMultiple": self.cost_model.diagnostic_stress_multiple,
                "kind": self.cost_model.kind,
                "passStressMultiple": self.cost_model.pass_stress_multiple,
                "requireExitWidening": self.cost_model.require_exit_widening,
                "requirePinAudit": self.cost_model.require_pin_audit,
            },
            "family": self.family,
            "label": self.label,
            "metrics": {
                "calmarMin": self.metrics.calmar_min,
                "cvar95MinPctNlv": self.metrics.cvar95_min_pct_nlv,
                "maxOosDrawdownMin": self.metrics.max_oos_drawdown_min,
                "maxSingleTradeLossPctNlv": self.metrics.max_single_trade_loss_pct_nlv,
                "oosSharpeMin": self.metrics.oos_sharpe_min,
                "profitFactorMin": self.metrics.profit_factor_min,
                "requirePositiveExpectancyCi": self.metrics.require_positive_expectancy_ci,
            },
            "multipleTesting": {
                "deflatedSharpeMin": self.multiple_testing.deflated_sharpe_min,
                "dsrMode": self.multiple_testing.dsr_mode,
                "dsrSkewDiagnosticThreshold": self.multiple_testing.dsr_skew_diagnostic_threshold,
                "fdrAlpha": self.multiple_testing.fdr_alpha,
                "maxPreRegisteredHypotheses": self.multiple_testing.max_pre_registered_hypotheses,
                "neighbourShareMin": self.multiple_testing.neighbour_share_min,
                "pboMax": self.multiple_testing.pbo_max,
            },
            "oosAndWalkForward": {
                "forwardFolds": self.oos_and_walk_forward.forward_folds,
                "inSampleFraction": self.oos_and_walk_forward.in_sample_fraction,
                "minProfitableFolds": self.oos_and_walk_forward.min_profitable_folds,
                "requireMatchedControl": self.oos_and_walk_forward.require_matched_control,
                "requireRegimeSplit": self.oos_and_walk_forward.require_regime_split,
            },
            "operational": {
                "preferCashSettledIndex": self.operational.prefer_cash_settled_index,
                "zeroDteReadinessRequired": self.operational.zero_dte_readiness_required,
            },
            "researchScope": self.research_scope,
            "sample": {
                "lowPowerPilotThreshold": self.sample.low_power_pilot_threshold,
                "maxEventsPerYear": self.sample.max_events_per_year,
                "minBars": self.sample.min_bars,
                "minControlSessions": self.sample.min_control_sessions,
                "minRegimes": self.sample.min_regimes,
                "minTradesOos": self.sample.min_trades_oos,
                "minTradesTotal": self.sample.min_trades_total,
            },
            "version": self.version,
        }


STRATEGY_FAMILY_GATE_PROFILES: dict[StrategyFamily, GateProfile] = {
    "macro-regime": GateProfile(
        family="macro-regime",
        label="Macro / Regime",
        version=GATE_PROFILE_VERSION,
        research_scope="underlying-signal-only",
        sample=SampleRules(
            min_trades_total=30,
            min_trades_oos=10,
            min_bars=500,
            min_regimes=3,
            min_control_sessions=None,
            low_power_pilot_threshold=None,
            max_events_per_year=None,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            in_sample_fraction=0.6,
            forward_folds=3,
            min_profitable_folds=2,
            require_regime_split=True,
            require_matched_control=False,
        ),
        metrics=MetricRules(
            oos_sharpe_min=None,
            calmar_min=0.5,
            profit_factor_min=None,
            require_positive_expectancy_ci=False,
            max_oos_drawdown_min=-0.2,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=None,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="gate",
            deflated_sharpe_min=0.9,
            dsr_skew_diagnostic_threshold=None,
            max_pre_registered_hypotheses=None,
            pbo_max=None,
            fdr_alpha=0.05,
            neighbour_share_min=0.75,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="block",
            default_block_length=20,
            drawdown_p5_min=-0.2,
            probability_of_profit_min=0.8,
            consecutive_max_loss_shock_count=None,
        ),
        cost_model=CostModelRules(
            kind="equity-bps",
            pass_stress_multiple=2.0,
            diagnostic_stress_multiple=None,
            require_exit_widening=False,
            require_pin_audit=False,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=False,
            prefer_cash_settled_index=False,
        ),
    ),
    "trend-following": GateProfile(
        family="trend-following",
        label="Trend-Following (CTA / Breakout)",
        version=GATE_PROFILE_VERSION,
        research_scope="underlying-signal-only",
        sample=SampleRules(
            min_trades_total=50,
            min_trades_oos=15,
            min_bars=500,
            min_regimes=3,
            min_control_sessions=None,
            low_power_pilot_threshold=None,
            max_events_per_year=None,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            in_sample_fraction=0.6,
            forward_folds=3,
            min_profitable_folds=2,
            require_regime_split=True,
            require_matched_control=False,
        ),
        metrics=MetricRules(
            oos_sharpe_min=None,
            calmar_min=0.5,
            profit_factor_min=1.25,
            require_positive_expectancy_ci=False,
            max_oos_drawdown_min=-0.25,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=None,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="gate",
            deflated_sharpe_min=0.95,
            dsr_skew_diagnostic_threshold=None,
            max_pre_registered_hypotheses=None,
            pbo_max=0.25,
            fdr_alpha=0.05,
            neighbour_share_min=None,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="block",
            default_block_length=5,
            drawdown_p5_min=-0.25,
            probability_of_profit_min=0.8,
            consecutive_max_loss_shock_count=None,
        ),
        cost_model=CostModelRules(
            kind="equity-bps",
            pass_stress_multiple=2.0,
            diagnostic_stress_multiple=None,
            require_exit_widening=False,
            require_pin_audit=False,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=False,
            prefer_cash_settled_index=False,
        ),
    ),
    "swing-options": GateProfile(
        family="swing-options",
        label="Swing & Multi-Day Options (21-75 DTE)",
        version=GATE_PROFILE_VERSION,
        research_scope="defined-risk-options",
        sample=SampleRules(
            min_trades_total=60,
            min_trades_oos=20,
            min_bars=500,
            min_regimes=2,
            min_control_sessions=None,
            low_power_pilot_threshold=None,
            max_events_per_year=None,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            in_sample_fraction=0.6,
            forward_folds=3,
            min_profitable_folds=2,
            require_regime_split=False,
            require_matched_control=False,
        ),
        metrics=MetricRules(
            oos_sharpe_min=0.5,
            calmar_min=None,
            profit_factor_min=None,
            require_positive_expectancy_ci=False,
            max_oos_drawdown_min=-0.2,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=None,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="gate",
            deflated_sharpe_min=0.95,
            dsr_skew_diagnostic_threshold=None,
            max_pre_registered_hypotheses=None,
            pbo_max=None,
            fdr_alpha=0.05,
            neighbour_share_min=0.75,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="block",
            default_block_length=5,
            drawdown_p5_min=-0.25,
            probability_of_profit_min=0.8,
            consecutive_max_loss_shock_count=None,
        ),
        cost_model=CostModelRules(
            kind="option-combo-cents-per-leg",
            pass_stress_multiple=1.5,
            diagnostic_stress_multiple=2.0,
            require_exit_widening=False,
            require_pin_audit=False,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=False,
            prefer_cash_settled_index=False,
        ),
    ),
    "intraday-momentum": GateProfile(
        family="intraday-momentum",
        label="Intraday Momentum / Directional",
        version=GATE_PROFILE_VERSION,
        research_scope="underlying-signal-only",
        sample=SampleRules(
            min_trades_total=200,
            min_trades_oos=60,
            min_bars=500,
            min_regimes=2,
            min_control_sessions=None,
            low_power_pilot_threshold=None,
            max_events_per_year=None,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            in_sample_fraction=0.6,
            forward_folds=3,
            min_profitable_folds=2,
            require_regime_split=False,
            require_matched_control=False,
        ),
        metrics=MetricRules(
            oos_sharpe_min=0.75,
            calmar_min=None,
            profit_factor_min=1.2,
            require_positive_expectancy_ci=False,
            max_oos_drawdown_min=-0.15,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=None,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="gate",
            deflated_sharpe_min=0.95,
            dsr_skew_diagnostic_threshold=None,
            max_pre_registered_hypotheses=None,
            pbo_max=0.2,
            fdr_alpha=0.05,
            neighbour_share_min=0.75,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="block",
            default_block_length=5,
            drawdown_p5_min=-0.2,
            probability_of_profit_min=0.8,
            consecutive_max_loss_shock_count=None,
        ),
        cost_model=CostModelRules(
            kind="equity-bps",
            pass_stress_multiple=2.0,
            diagnostic_stress_multiple=None,
            require_exit_widening=False,
            require_pin_audit=False,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=False,
            prefer_cash_settled_index=False,
        ),
    ),
    "daily-0dte-options": GateProfile(
        family="daily-0dte-options",
        label="Daily 0DTE Defined-Risk Options",
        version=GATE_PROFILE_VERSION,
        research_scope="defined-risk-options",
        sample=SampleRules(
            min_trades_total=150,
            min_trades_oos=50,
            min_bars=None,
            min_regimes=2,
            min_control_sessions=50,
            low_power_pilot_threshold=None,
            max_events_per_year=None,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            in_sample_fraction=0.6,
            forward_folds=0,
            min_profitable_folds=0,
            require_regime_split=True,
            require_matched_control=True,
        ),
        metrics=MetricRules(
            oos_sharpe_min=None,
            calmar_min=None,
            profit_factor_min=None,
            require_positive_expectancy_ci=True,
            max_oos_drawdown_min=-0.1,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=-0.02,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="diagnostic-when-skewed",
            deflated_sharpe_min=0.95,
            dsr_skew_diagnostic_threshold=-1.5,
            max_pre_registered_hypotheses=5,
            pbo_max=0.25,
            fdr_alpha=None,
            neighbour_share_min=None,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="block",
            default_block_length=5,
            drawdown_p5_min=-0.15,
            probability_of_profit_min=0.8,
            consecutive_max_loss_shock_count=None,
        ),
        cost_model=CostModelRules(
            kind="option-combo-cents-per-leg",
            pass_stress_multiple=1.5,
            diagnostic_stress_multiple=2.0,
            require_exit_widening=True,
            require_pin_audit=True,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=True,
            prefer_cash_settled_index=True,
        ),
    ),
    "rare-event-options": GateProfile(
        family="rare-event-options",
        label="Rare Event-Driven Options (Triple Witching / FOMC)",
        version=GATE_PROFILE_VERSION,
        research_scope="defined-risk-options",
        sample=SampleRules(
            min_trades_total=20,
            min_trades_oos=8,
            min_bars=None,
            min_regimes=1,
            min_control_sessions=100,
            low_power_pilot_threshold=40,
            max_events_per_year=24,
        ),
        oos_and_walk_forward=OosAndWalkForwardRules(
            in_sample_fraction=0.6,
            forward_folds=0,
            min_profitable_folds=0,
            require_regime_split=False,
            require_matched_control=True,
        ),
        metrics=MetricRules(
            oos_sharpe_min=None,
            calmar_min=None,
            profit_factor_min=None,
            require_positive_expectancy_ci=True,
            max_oos_drawdown_min=-0.15,
            max_single_trade_loss_pct_nlv=0.02,
            cvar95_min_pct_nlv=-0.02,
        ),
        multiple_testing=MultipleTestingRules(
            dsr_mode="exempt",
            deflated_sharpe_min=None,
            dsr_skew_diagnostic_threshold=None,
            max_pre_registered_hypotheses=3,
            pbo_max=None,
            fdr_alpha=None,
            neighbour_share_min=None,
        ),
        bootstrap_and_stress=BootstrapAndStressRules(
            bootstrap_method="leave-one-out-shock",
            default_block_length=1,
            drawdown_p5_min=None,
            probability_of_profit_min=0.5,
            consecutive_max_loss_shock_count=2,
        ),
        cost_model=CostModelRules(
            kind="option-combo-cents-per-leg",
            pass_stress_multiple=1.5,
            diagnostic_stress_multiple=2.0,
            require_exit_widening=True,
            require_pin_audit=True,
        ),
        operational=OperationalRules(
            zero_dte_readiness_required=True,
            prefer_cash_settled_index=True,
        ),
    ),
}


def get_gate_profile(family: str) -> GateProfile:
    if family not in STRATEGY_FAMILY_GATE_PROFILES:
        raise ValueError(f"Unknown strategy family: {family!r}")
    return STRATEGY_FAMILY_GATE_PROFILES[family]  # type: ignore[index]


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
# Cents/leg NBBO option combo spread stress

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
    warnings: list[str] = []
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
                (model.nbbo_half_spread_cents_per_leg / CENTS_PER_DOLLAR)
                * trade.legs
                * trade.contracts
                * model.multiplier
                + (model.commission_per_contract + model.exchange_and_occ_fee_per_contract)
                * trade.legs
                * trade.contracts
            )
            net_1x = trade.gross_pnl_dollars - cost_1x.total_cost_dollars
            if (trade.max_risk_dollars + entry_cost) / nlv > cap or max(0.0, -net_1x) / nlv > cap:
                if "layer1_max_risk_exceeds_2pct_nlv" not in layer1_violations:
                    layer1_violations.append("layer1_max_risk_exceeds_2pct_nlv")
        resolved.append((trade, model))

    gross_0x = _evaluate_tier(resolved, 0.0)
    base_1x = _evaluate_tier(resolved, 1.0)
    pass_tier = _evaluate_tier(resolved, pass_stress_multiple)
    diagnostic_tier = (
        None if diagnostic_stress_multiple is None else _evaluate_tier(resolved, diagnostic_stress_multiple)
    )
    if not pass_tier.positive_expectancy:
        failure_reasons.append("pass_spread_stress_negative")
    diagnostic_survived = None if diagnostic_tier is None else diagnostic_tier.positive_expectancy
    passed = not failure_reasons and not layer1_violations
    if passed and diagnostic_survived is False:
        warnings.append("diagnostic_2x_spread_stress_negative")
    return ComboSpreadStressReport(
        execution_authority="none",
        passed=passed,
        pass_stress_multiple=pass_stress_multiple,
        diagnostic_stress_multiple=diagnostic_stress_multiple,
        diagnostic_survived=diagnostic_survived,
        failure_reasons=tuple(failure_reasons),
        layer1_violations=tuple(layer1_violations),
        warnings=tuple(warnings),
        tiers=ComboSpreadStressTiers(gross_0x, base_1x, pass_tier, diagnostic_tier),
    )


# ---------------------------------------------------------------------------
# CVaR95, Block Bootstrap, and Strategy-Family Evaluator

def cvar95(values: Sequence[float]) -> float | None:
    _assert_finite_seq(values, "values")
    if not values:
        return None
    ordered = sorted(values)
    k = max(1, math.ceil(0.05 * len(ordered)))
    return sum(ordered[:k]) / k


def _clamp_block_length(block_length: int, sample_size: int) -> int:
    return max(1, min(block_length, sample_size // 3))


def _block_resample(values: Sequence[float], block_length: int, rand: Callable[[], float]) -> list[float]:
    n = len(values)
    result: list[float] = []
    while len(result) < n:
        start = math.floor(rand() * n)
        offset = 0
        while offset < block_length and len(result) < n:
            result.append(values[(start + offset) % n])
            offset += 1
    return result


@dataclass(frozen=True)
class BlockBootstrapMeanCi:
    effective_block_length: int
    resamples: int
    mean: float
    ci_lower: float
    ci_upper: float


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
    effective = _clamp_block_length(block_length, len(values))
    rand = create_random(seed_from(seed))
    means: list[float] = []
    for _ in range(resamples):
        sample = _block_resample(values, effective, rand)
        means.append(sum(sample) / len(sample))
    ordered = sorted(means)
    return BlockBootstrapMeanCi(
        effective_block_length=effective,
        resamples=resamples,
        mean=sum(values) / len(values),
        ci_lower=_quantile_sorted(ordered, 0.025),
        ci_upper=_quantile_sorted(ordered, 0.975),
    )


def _compounded_path_metrics(returns: Sequence[float]) -> tuple[float, float]:
    equity = 1.0
    peak = 1.0
    worst = 0.0
    for r in returns:
        equity = max(0.0, equity * (1.0 + r))
        if equity >= peak:
            peak = equity
        elif peak > 0.0:
            worst = min(worst, equity / peak - 1.0)
    return equity, worst


@dataclass(frozen=True)
class BlockBootstrapDrawdownResult:
    effective_block_length: int
    paths: int
    probability_of_profit: float
    drawdown_p5: float
    final_p5: float
    final_p50: float
    worst_drawdown: float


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
    effective = _clamp_block_length(block_length, len(returns))
    rand = create_random(seed_from(seed))
    finals: list[float] = []
    drawdowns: list[float] = []
    profitable = 0
    worst_dd = 0.0
    for _ in range(paths):
        sample = _block_resample(returns, effective, rand)
        final_eq, dd = _compounded_path_metrics(sample)
        finals.append(final_eq)
        drawdowns.append(dd)
        if final_eq > 1.0:
            profitable += 1
        worst_dd = min(worst_dd, dd)
    finals.sort()
    drawdowns.sort()
    return BlockBootstrapDrawdownResult(
        effective_block_length=effective,
        paths=paths,
        probability_of_profit=profitable / paths,
        drawdown_p5=_quantile_sorted(drawdowns, 0.05),
        final_p5=_quantile_sorted(finals, 0.05),
        final_p50=_quantile_sorted(finals, 0.5),
        worst_drawdown=worst_dd,
    )


@dataclass(frozen=True)
class LeaveOneOutShockResult:
    loo_mean: float
    loo_passed: bool
    shock_loss_per_event: float
    shock_count: int
    shocked_cumulative_return: float
    shocked_max_drawdown: float
    shock_passed: bool


def _evaluate_loo_and_shock(
    returns: Sequence[float],
    shock_loss_per_event: float,
    shock_count: int,
    max_oos_drawdown_min: float,
) -> LeaveOneOutShockResult | None:
    if len(returns) < 2:
        return None
    max_idx = 0
    for idx in range(1, len(returns)):
        if returns[idx] > returns[max_idx]:
            max_idx = idx
    without_best = [r for idx, r in enumerate(returns) if idx != max_idx]
    loo_mean = sum(without_best) / len(without_best)
    shocked_seq = [*returns, *([shock_loss_per_event] * shock_count)]
    final_eq, shocked_dd = _compounded_path_metrics(shocked_seq)
    shocked_cum = final_eq - 1.0
    return LeaveOneOutShockResult(
        loo_mean=loo_mean,
        loo_passed=loo_mean > 0.0,
        shock_loss_per_event=shock_loss_per_event,
        shock_count=shock_count,
        shocked_cumulative_return=shocked_cum,
        shocked_max_drawdown=shocked_dd,
        shock_passed=(shocked_cum > 0.0 and shocked_dd >= max_oos_drawdown_min),
    )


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
    worst_trade_loss_pct_nlv: float | None = None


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
    bars_count: int | None = None,
    events_per_year: float | None = None,
    oos_sharpe: float | None = None,
    calmar: float | None = None,
    zero_drawdown_positive_cagr: bool = False,
    profit_factor: float | None = None,
    oos_return_skew: float | None = None,
    deflated_sharpe_probability: float | None = None,
    pbo: float | None = None,
    fdr_q_value: float | None = None,
    neighbour_pass_share: float | None = None,
    profitable_folds: int | None = None,
    regime_split_validated: bool = False,
    matched_control: MatchedControlInput | None = None,
    equity_cost_bps: float | None = None,
    equity_stressed_oos_sharpe: float | None = None,
    combo_trades: Sequence[OptionComboTrade] | None = None,
    combo_default_model: OptionComboCostModel | None = None,
    account_nlv_dollars: float | None = None,
    layer1_audit: Layer1AuditInput | None = None,
    pin_risk_audited: bool = False,
    settlement_type: Literal["cash", "physical"] | None = None,
    bootstrap_resamples: int = DEFAULT_BOOTSTRAP_RESAMPLES,
) -> StrategyFamilyGateReport:
    profile = get_gate_profile(family)
    _assert_finite_seq(oos_returns, "oos_returns")
    if isinstance(oos_max_drawdown, bool) or not math.isfinite(oos_max_drawdown) or oos_max_drawdown > 0.0 or oos_max_drawdown < -1.0:
        raise ValueError(f"oos_max_drawdown must be a signed fraction in [-1, 0]; got {oos_max_drawdown!r}")
    if layer1_audit is not None and layer1_audit.worst_trade_loss_pct_nlv is not None:
        _assert_finite_non_negative(
            layer1_audit.worst_trade_loss_pct_nlv,
            "layer1_audit.worst_trade_loss_pct_nlv",
        )
    _assert_non_negative_int(trades_total, "trades_total")
    _assert_non_negative_int(trades_oos, "trades_oos")
    _assert_non_negative_int(regimes_covered, "regimes_covered")
    _assert_positive_int(trials_total, "trials_total")

    layer1_violations: list[str] = []
    warnings: list[str] = []
    cap = LAYER1_UNIVERSAL_SAFETY_RULES.max_loss_pct_nlv + CAP_EPSILON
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
            if layer1_audit.worst_trade_loss_pct_nlv is not None and layer1_audit.worst_trade_loss_pct_nlv > cap:
                layer1_violations.append("layer1_max_loss_exceeds_2pct_nlv")
    elif layer1_audit is not None and layer1_audit.worst_trade_loss_pct_nlv is not None and layer1_audit.worst_trade_loss_pct_nlv > cap:
        layer1_violations.append("layer1_max_loss_exceeds_2pct_nlv")

    combo_report: ComboSpreadStressReport | None = None
    if profile.cost_model.kind == "option-combo-cents-per-leg":
        if combo_trades is None:
            cost_check = StrategyFamilyCheck(
                "costStress",
                "NBBO combo spread stress",
                False,
                False,
                None,
                f"cents/leg NBBO >= {profile.cost_model.pass_stress_multiple}x",
                "Equity bps cost stress is refused for option families; supply cents/leg NBBO combo_trades."
                if equity_cost_bps is not None
                else "Missing required cents/leg NBBO combo_trades input.",
            )
        else:
            combo_report = evaluate_combo_spread_stress(
                combo_trades,
                default_model=combo_default_model,
                account_nlv_dollars=account_nlv_dollars,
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
            cost_check = StrategyFamilyCheck(
                "costStress",
                "NBBO combo spread stress",
                combo_report.passed,
                False,
                romr,
                f"+EV at {profile.cost_model.pass_stress_multiple}x NBBO ({profile.cost_model.diagnostic_stress_multiple}x diagnostic)",
                f"Survived {profile.cost_model.pass_stress_multiple}x NBBO combo stress."
                if combo_report.passed
                else f"Failed NBBO combo spread stress: {', '.join((*combo_report.failure_reasons, *combo_report.layer1_violations))}.",
            )
    else:
        if equity_cost_bps is None:
            cost_check = StrategyFamilyCheck(
                "costStress",
                "Equity bps cost stress",
                False,
                False,
                None,
                f"cost >= 1 bps; OOS Sharpe > 0 at {profile.cost_model.pass_stress_multiple}x",
                "Missing required equity_cost_bps input.",
            )
        else:
            passed_eq = (
                _is_finite_num(equity_cost_bps)
                and equity_cost_bps >= 1.0
                and _is_finite_num(equity_stressed_oos_sharpe)
                and equity_stressed_oos_sharpe is not None
                and equity_stressed_oos_sharpe > 0.0
            )
            cost_check = StrategyFamilyCheck(
                "costStress",
                "Equity bps cost stress",
                passed_eq,
                False,
                equity_stressed_oos_sharpe,
                f"cost >= 1 bps; OOS Sharpe > 0 at {profile.cost_model.pass_stress_multiple}x",
                f"Base {equity_cost_bps} bps; stressed OOS Sharpe {equity_stressed_oos_sharpe}.",
            )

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
        cost_check,
        StrategyFamilyCheck(
            "minTrades",
            "Minimum sample size",
            trades_total >= profile.sample.min_trades_total and trades_oos >= profile.sample.min_trades_oos,
            False,
            float(trades_total),
            f">= {profile.sample.min_trades_total} total, >= {profile.sample.min_trades_oos} OOS",
            f"{trades_total} total trades, {trades_oos} OOS trades.",
        ),
    ]

    if profile.sample.min_bars is not None:
        checks.append(StrategyFamilyCheck(
            "minBars",
            "Minimum underlying history bars",
            bars_count is not None and bars_count >= profile.sample.min_bars,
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
        rate_ok = events_per_year is not None and math.isfinite(events_per_year) and 0.0 < events_per_year <= profile.sample.max_events_per_year
        checks.append(StrategyFamilyCheck(
            "eventFrequencyCap",
            "Rare-event annual frequency cap",
            rate_ok,
            False,
            events_per_year,
            f"<= {profile.sample.max_events_per_year} events/year",
            "Missing required events_per_year." if events_per_year is None else f"{events_per_year} events/year.",
        ))
    if profile.oos_and_walk_forward.forward_folds > 0:
        checks.append(StrategyFamilyCheck(
            "forwardFolds",
            "Walk-forward profitable folds",
            profitable_folds is not None and profitable_folds >= profile.oos_and_walk_forward.min_profitable_folds,
            False,
            None if profitable_folds is None else float(profitable_folds),
            f">= {profile.oos_and_walk_forward.min_profitable_folds} of {profile.oos_and_walk_forward.forward_folds}",
            "Missing required profitable_folds." if profitable_folds is None else f"{profitable_folds} folds profitable.",
        ))
    if profile.oos_and_walk_forward.require_regime_split:
        checks.append(StrategyFamilyCheck(
            "regimeSplit",
            "Regime-stratified OOS split",
            regime_split_validated,
            False,
            1.0 if regime_split_validated else 0.0,
            "regime_split_validated == True",
            "Regime-stratified OOS supplied." if regime_split_validated else "Missing regime-stratified OOS split.",
        ))
    if profile.oos_and_walk_forward.require_matched_control:
        min_ctrl = profile.sample.min_control_sessions or 1
        ctrl_ok = (
            matched_control is not None
            and matched_control.control_session_count >= min_ctrl
            and math.isfinite(matched_control.alpha_ci_lower)
            and math.isfinite(matched_control.alpha_ci_upper)
            and matched_control.alpha_ci_lower <= matched_control.alpha_ci_upper
            and matched_control.alpha_ci_lower > 0.0
        )
        checks.append(StrategyFamilyCheck(
            "matchedControl",
            "Paired alpha vs matched control",
            ctrl_ok,
            False,
            None if matched_control is None else matched_control.alpha_ci_lower,
            f"control sessions >= {min_ctrl} and 95% CI lower > 0",
            "Missing matched_control." if matched_control is None else f"{matched_control.control_session_count} controls.",
        ))

    if profile.metrics.oos_sharpe_min is not None:
        checks.append(StrategyFamilyCheck(
            "oosSharpe",
            "Out-of-sample Sharpe",
            _is_finite_num(oos_sharpe) and oos_sharpe is not None and oos_sharpe >= profile.metrics.oos_sharpe_min,
            False,
            oos_sharpe,
            f">= {profile.metrics.oos_sharpe_min}",
            "Missing OOS Sharpe." if oos_sharpe is None else f"OOS Sharpe {oos_sharpe:.2f}.",
        ))
    if profile.metrics.calmar_min is not None:
        calmar_ok = zero_drawdown_positive_cagr or (
            _is_finite_num(calmar) and calmar is not None and calmar >= profile.metrics.calmar_min
        )
        checks.append(StrategyFamilyCheck(
            "calmar",
            "Out-of-sample Calmar ratio",
            calmar_ok,
            False,
            calmar,
            f">= {profile.metrics.calmar_min}",
            "Zero-DD positive CAGR." if zero_drawdown_positive_cagr else f"Calmar {calmar}.",
        ))
    if profile.metrics.profit_factor_min is not None:
        checks.append(StrategyFamilyCheck(
            "profitFactor",
            "Out-of-sample Profit Factor",
            _is_finite_num(profit_factor) and profit_factor is not None and profit_factor >= profile.metrics.profit_factor_min,
            False,
            profit_factor,
            f">= {profile.metrics.profit_factor_min}",
            "Missing Profit Factor." if profit_factor is None else f"PF {profit_factor:.2f}.",
        ))
    checks.append(StrategyFamilyCheck(
        "oosMaxDrawdown",
        "Realized OOS max drawdown",
        oos_max_drawdown >= profile.metrics.max_oos_drawdown_min,
        False,
        oos_max_drawdown,
        f">= {profile.metrics.max_oos_drawdown_min * 100:.0f}%",
        f"Realized OOS max drawdown {oos_max_drawdown * 100:.2f}%.",
    ))

    computed_cvar = cvar95(oos_returns)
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

    exp_ci = block_bootstrap_mean_ci(
        oos_returns,
        profile.bootstrap_and_stress.default_block_length,
        bootstrap_resamples,
        f"{seed}:expectancy",
    )
    if profile.metrics.require_positive_expectancy_ci:
        checks.append(StrategyFamilyCheck(
            "expectancyCi",
            "OOS net expectancy 95% block-bootstrap CI",
            exp_ci is not None and exp_ci.mean > 0.0 and exp_ci.ci_lower > 0.0,
            False,
            None if exp_ci is None else exp_ci.ci_lower,
            "mean > 0 and 95% CI lower > 0",
            "Need at least 3 OOS returns." if exp_ci is None else f"Mean {exp_ci.mean:.4f}, CI low {exp_ci.ci_lower:.4f}.",
        ))

    if profile.multiple_testing.max_pre_registered_hypotheses is not None:
        checks.append(StrategyFamilyCheck(
            "hypothesisBudget",
            "Pre-registered hypothesis budget",
            trials_total <= profile.multiple_testing.max_pre_registered_hypotheses,
            False,
            float(trials_total),
            f"<= {profile.multiple_testing.max_pre_registered_hypotheses} trials",
            f"{trials_total} trials in ledger.",
        ))

    if profile.multiple_testing.dsr_mode == "exempt":
        checks.append(StrategyFamilyCheck(
            "deflatedSharpe",
            "Deflated Sharpe ratio (rare-event exempt)",
            True,
            True,
            deflated_sharpe_probability,
            "exempt (diagnostic only)",
            "DSR >= 0.95 binary gate dropped for rare-event options.",
        ))
    elif profile.multiple_testing.dsr_mode == "diagnostic-when-skewed":
        skew_floor = profile.multiple_testing.dsr_skew_diagnostic_threshold if profile.multiple_testing.dsr_skew_diagnostic_threshold is not None else -1.5
        if oos_return_skew is not None and math.isfinite(oos_return_skew) and oos_return_skew < skew_floor:
            warnings.append("dsr_diagnostic_due_to_negative_skew")
            checks.append(StrategyFamilyCheck(
                "deflatedSharpe",
                "Deflated Sharpe ratio (diagnostic for skewed 0DTE)",
                True,
                True,
                deflated_sharpe_probability,
                f"diagnostic (skew {oos_return_skew:.2f} < {skew_floor})",
                "Skewed 0DTE profile: DSR diagnostic only.",
            ))
        else:
            dsr_min = profile.multiple_testing.deflated_sharpe_min if profile.multiple_testing.deflated_sharpe_min is not None else 0.95
            checks.append(StrategyFamilyCheck(
                "deflatedSharpe",
                "Deflated Sharpe ratio",
                _is_unit_prob(deflated_sharpe_probability) and deflated_sharpe_probability is not None and deflated_sharpe_probability >= dsr_min,
                False,
                deflated_sharpe_probability,
                f">= {dsr_min}",
                f"DSR {deflated_sharpe_probability}.",
            ))
    else:
        dsr_min = profile.multiple_testing.deflated_sharpe_min if profile.multiple_testing.deflated_sharpe_min is not None else 0.95
        checks.append(StrategyFamilyCheck(
            "deflatedSharpe",
            "Deflated Sharpe ratio",
            _is_unit_prob(deflated_sharpe_probability) and deflated_sharpe_probability is not None and deflated_sharpe_probability >= dsr_min,
            False,
            deflated_sharpe_probability,
            f">= {dsr_min}",
            f"DSR {deflated_sharpe_probability}.",
        ))

    if profile.multiple_testing.pbo_max is not None:
        checks.append(StrategyFamilyCheck(
            "pbo",
            "Probability of Backtest Overfitting (PBO)",
            _is_unit_prob(pbo) and pbo is not None and pbo <= profile.multiple_testing.pbo_max,
            False,
            pbo,
            f"<= {profile.multiple_testing.pbo_max}",
            f"PBO {pbo}.",
        ))
    if profile.multiple_testing.fdr_alpha is not None:
        checks.append(StrategyFamilyCheck(
            "fdr",
            "Benjamini-Hochberg q-value",
            _is_unit_prob(fdr_q_value) and fdr_q_value is not None and fdr_q_value <= profile.multiple_testing.fdr_alpha,
            False,
            fdr_q_value,
            f"<= {profile.multiple_testing.fdr_alpha}",
            f"FDR q-value {fdr_q_value}.",
        ))
    if profile.multiple_testing.neighbour_share_min is not None:
        checks.append(StrategyFamilyCheck(
            "neighbours",
            "Parameter neighbourhood stability",
            _is_unit_prob(neighbour_pass_share) and neighbour_pass_share is not None and neighbour_pass_share >= profile.multiple_testing.neighbour_share_min,
            False,
            neighbour_pass_share,
            f">= {profile.multiple_testing.neighbour_share_min * 100:.0f}%",
            f"Neighbour pass share {neighbour_pass_share}.",
        ))

    block_dd = block_bootstrap_drawdown(
        oos_returns,
        profile.bootstrap_and_stress.default_block_length,
        bootstrap_resamples,
        f"{seed}:drawdown",
    )
    loo_shock: LeaveOneOutShockResult | None = None
    if profile.bootstrap_and_stress.bootstrap_method == "block":
        dd_floor = profile.bootstrap_and_stress.drawdown_p5_min if profile.bootstrap_and_stress.drawdown_p5_min is not None else -0.25
        boot_ok = (
            block_dd is not None
            and block_dd.probability_of_profit >= profile.bootstrap_and_stress.probability_of_profit_min
            and block_dd.drawdown_p5 >= dd_floor
        )
        checks.append(StrategyFamilyCheck(
            "blockBootstrap",
            "Block-bootstrap drawdown and profit probability",
            boot_ok,
            False,
            None if block_dd is None else block_dd.drawdown_p5,
            f"P(profit) >= {profile.bootstrap_and_stress.probability_of_profit_min}, p5 DD >= {dd_floor * 100:.0f}%",
            "Need at least 3 OOS returns." if block_dd is None else f"p5 DD {block_dd.drawdown_p5:.4f}.",
        ))
    else:
        shock_count = profile.bootstrap_and_stress.consecutive_max_loss_shock_count or 2
        loo_shock = _evaluate_loo_and_shock(
            oos_returns,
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
    if profile.operational.prefer_cash_settled_index and settlement_type == "physical":
        warnings.append("prefer_cash_settled_index")

    research_passed = all(c.diagnostic or c.passed for c in checks)
    is_pilot = (
        research_passed
        and profile.sample.low_power_pilot_threshold is not None
        and trades_total < profile.sample.low_power_pilot_threshold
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
            metric_id="trades_total",
            operator="gte",
            threshold=_canonical_decimal(profile.sample.min_trades_total),
            unit="count",
            blocking=True,
        ),
    ]

    if profile.metrics.oos_sharpe_min is not None:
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

    if profile.oos_and_walk_forward.forward_folds > 0:
        hints.append(CriterionHint(
            gate="walk-forward",
            metric_id="profitable_forward_folds",
            operator="gte",
            threshold=_canonical_decimal(profile.oos_and_walk_forward.min_profitable_folds),
            unit="count",
            blocking=True,
        ))
    else:
        hints.append(CriterionHint(
            gate="walk-forward",
            metric_id="matched_control_alpha_ci_lower",
            operator="gt",
            threshold="0",
            unit="fraction_nlv",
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

    if profile.cost_model.kind == "option-combo-cents-per-leg":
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
