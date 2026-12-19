"""Deterministic Calls vs Call Spreads selector and 5-factor conviction gate.

Research-only strategy selection engine integrating:
- IG Reel Dg-hNqug0ZF (@derivativesguy, 2026-12-15): long call vs call debit spread
  vs deep ITM call stock replacement, overhead resistance short-strike anchoring,
  call-skew check, RV vs IV comparison, move pace, and < 50% debit-to-width ceiling.
- Stronger-conviction filter (@iamarjunk26 comment): IV rank + RV/IV, 1-sigma
  expected move, delta + risk-neutral N(d2) breakeven POP proxy, daily theta drag,
  and breakeven analysis.
- Vertex owner hard rules: options-only, defined-risk, hard 2% max-loss cap,
  2% short-DTE / 6% LEAPS per-name premium caps, no shares ever, and options-selling
  exclusions (3x leveraged ETFs, earnings week, non-holdable underlyings).

No live orders, no paper orders, no broker mutations, and no risk-setting changes.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

from gamma.engines.bridgingcycles_short_strangle import expected_move as iv_expected_move

STRADDLE_TO_ONE_SIGMA = math.sqrt(math.pi / 2.0)
CAP_EPSILON = 1e-6
DEBIT_RATIO_EPSILON = 1e-12
ATM_STRADDLE_MAX_REL_DISTANCE = 0.05

CallSelectionMode = Literal["directional", "stock_replacement"]
MovePace = Literal["fast", "slow", "normal", "unknown"]
CallStructureChoice = Literal["long_call", "call_debit_spread", "deep_itm_call", "no_trade"]
FactorStatus = Literal["strong", "pass", "warn", "fail", "unavailable"]
ConvictionTier = Literal["strong", "pass", "warn", "rejected"]

SHORT_LEG_STRATEGY_TYPES = frozenset(
    {
        "call_debit_spread",
        "put_debit_spread",
        "call_credit_spread",
        "put_credit_spread",
        "calendar",
        "diagonal",
        "short_strangle",
        "iron_condor",
    }
)

# 3x leveraged ETFs plus conservative 2x/volatility ETP exclusions for any short-option leg.
EXCLUDED_SHORT_OPTION_UNDERLYINGS = frozenset(
    {
        "BERZ",
        "BOIL",
        "BULZ",
        "CURE",
        "DFEN",
        "DRIP",
        "DUST",
        "ERX",
        "ERY",
        "FAS",
        "FAZ",
        "FNGD",
        "FNGU",
        "GUSH",
        "KOLD",
        "LABD",
        "LABU",
        "NAIL",
        "NUGT",
        "SDOW",
        "SOXL",
        "SOXS",
        "SPXL",
        "SPXS",
        "SPXU",
        "SQQQ",
        "SVXY",
        "TECL",
        "TECS",
        "TMF",
        "TMV",
        "TNA",
        "TQQQ",
        "TZA",
        "UDOW",
        "UPRO",
        "UVXY",
        "WEBL",
        "WEBS",
        "YANG",
        "YINN",
    }
)

VOL_RICH_SPREAD_TRIGGERS = frozenset(
    {
        "high_iv_rank",
        "vix_backwardation",
        "iv_rich_vs_rv",
    }
)


class ContractLike(Protocol):
    """Minimal option contract interface shared with OptionsStrategySelector."""

    @property
    def strike(self) -> float: ...

    @property
    def right(self) -> str: ...

    @property
    def bid(self) -> float: ...

    @property
    def ask(self) -> float: ...

    @property
    def mid(self) -> float: ...

    @property
    def delta(self) -> float: ...

    @property
    def theta(self) -> float | None: ...

    @property
    def implied_volatility(self) -> float | None: ...


@dataclass(frozen=True)
class CallVsSpreadConfig:
    """Frozen thresholds for calls vs call spreads routing and conviction checks.

    Kept separate from StrategySelectionConstraints so GammaDecisionAdapter and
    GammaResearchRecipeSchema remain 100% backward-compatible.
    """

    high_iv_rank_threshold: float = 0.50
    low_iv_rank_strong_threshold: float = 0.35
    max_debit_to_width_ratio: float = 0.50
    strong_debit_to_width_ratio: float = 0.40
    iv_rich_vs_rv_ratio: float = 1.25
    rich_otm_skew_iv_diff: float = 0.03
    short_leg_min_delta: float = 0.05
    min_long_call_delta: float = 0.40
    stock_replacement_delta_target: float = 0.95
    stock_replacement_min_delta: float = 0.85
    stock_replacement_max_delta: float = 0.99
    stock_replacement_min_dte: int = 90
    stock_replacement_min_volume: int = 0
    stock_replacement_max_loss: float | None = None
    max_breakeven_sigma: float = 1.00
    strong_breakeven_sigma: float = 0.75
    min_breakeven_pop: float = 0.30
    strong_breakeven_pop: float = 0.40
    max_daily_theta_pct: float = 0.025
    fast_move_max_daily_theta_pct: float = 0.030
    strong_daily_theta_pct: float = 0.015
    theta_cliff_warning_dte: int = 30
    long_call_strong_breakeven_move_pct: float = 0.05
    stock_replacement_strong_breakeven_move_pct: float = 0.03
    max_loss_pct_nlv: float = 0.02
    short_dte_premium_cap_pct: float = 0.02
    # Owner 2026-10-22 research rule is 6%; set 0.02 to mirror live gateway ceiling.
    leaps_premium_cap_pct: float = 0.06
    leaps_min_dte: int = 365
    enforce_conviction_gate: bool = False


@dataclass(frozen=True)
class CallSelectionContext:
    """Optional research context activating multi-signal call vs spread routing."""

    intent_mode: CallSelectionMode = "directional"
    move_pace: MovePace = "unknown"
    realized_vol: float | None = None
    earnings_within_days: int | None = None
    hold_through_30pct_drawdown: bool | None = None
    is_excluded_short_underlying: bool = False
    nlv: float | None = None
    existing_short_dte_premium: float = 0.0
    existing_leaps_premium: float = 0.0
    risk_free_rate: float = 0.0
    dividend_yield: float = 0.0
    enforce_conviction_gate: bool | None = None


@dataclass(frozen=True)
class CallStructureDecision:
    """Deterministic routing verdict for a bullish options candidate."""

    preferred_structure: CallStructureChoice
    strategy_order: tuple[str, ...]
    spread_triggers: tuple[str, ...] = ()
    long_call_triggers: tuple[str, ...] = ()
    short_leg_exclusions: tuple[str, ...] = ()
    warnings: tuple[str, ...] = ()
    resistance_target: float | None = None
    allow_long_call_fallback: bool = True

    def to_dict(self) -> dict[str, Any]:
        return {
            "preferred_structure": self.preferred_structure,
            "strategy_order": list(self.strategy_order),
            "spread_triggers": list(self.spread_triggers),
            "long_call_triggers": list(self.long_call_triggers),
            "short_leg_exclusions": list(self.short_leg_exclusions),
            "warnings": list(self.warnings),
            "resistance_target": self.resistance_target,
            "allow_long_call_fallback": self.allow_long_call_fallback,
        }


@dataclass(frozen=True)
class ConvictionAnalysis:
    """Flat 5-factor conviction scorecard and gate verdict."""

    passed: bool
    conviction_tier: ConvictionTier
    structure: CallStructureChoice
    failure_codes: tuple[str, ...] = ()
    warning_codes: tuple[str, ...] = ()
    factors: dict[str, FactorStatus] = field(default_factory=dict)
    metrics: dict[str, float | str | bool | None] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "passed": self.passed,
            "conviction_tier": self.conviction_tier,
            "structure": self.structure,
            "failure_codes": list(self.failure_codes),
            "warning_codes": list(self.warning_codes),
            "factors": dict(self.factors),
            "metrics": dict(self.metrics),
        }


def normalize_iv_rank(raw: float | None) -> float | None:
    """Normalize IV rank to [0.0, 1.0]; return None for missing or invalid values."""

    if raw is None or isinstance(raw, bool) or not math.isfinite(raw):
        return None
    if raw < 0.0 or raw > 100.0:
        return None
    return raw / 100.0 if raw > 1.0 else float(raw)


def _positive_finite(value: float | None) -> float | None:
    if value is None or isinstance(value, bool) or not math.isfinite(value) or value <= 0.0:
        return None
    return float(value)


def _is_earnings_event_token(raw: str) -> bool:
    token = raw.strip().lower()
    return token in {"earnings", "earnings_week"} or token.startswith("earnings_")


def check_options_selling_exclusions(
    ticker: str,
    *,
    event_risk: Sequence[str] = (),
    context: CallSelectionContext | None = None,
) -> list[str]:
    """Return owner options-selling exclusion codes (2026-12-12) active on this candidate."""

    reasons: list[str] = []
    symbol = ticker.strip().upper()
    if symbol in EXCLUDED_SHORT_OPTION_UNDERLYINGS or (
        context is not None and context.is_excluded_short_underlying
    ):
        reasons.append("selling_exclusion_leveraged_etf")

    earnings_by_days = (
        context is not None
        and context.earnings_within_days is not None
        and not isinstance(context.earnings_within_days, bool)
        and 0 <= context.earnings_within_days <= 7
    )
    earnings_by_event = any(_is_earnings_event_token(str(entry)) for entry in event_risk)
    if earnings_by_days or earnings_by_event:
        reasons.append("selling_exclusion_earnings_week")

    if context is not None and context.hold_through_30pct_drawdown is False:
        reasons.append("selling_exclusion_drawdown_quality")

    return reasons


def check_stock_replacement_exclusions(
    ticker: str,
    *,
    context: CallSelectionContext | None = None,
) -> list[str]:
    """Block 95-delta stock replacement on leveraged/vol ETPs or non-holdable names."""

    reasons: list[str] = []
    symbol = ticker.strip().upper()
    if symbol in EXCLUDED_SHORT_OPTION_UNDERLYINGS or (
        context is not None and context.is_excluded_short_underlying
    ):
        reasons.append("stock_replacement_excluded_leveraged_etf")
    if context is not None and context.hold_through_30pct_drawdown is False:
        reasons.append("stock_replacement_excluded_drawdown_quality")
    return reasons


def check_owner_nlv_caps(
    *,
    entry_debit_usd: float,
    max_loss_usd: float,
    dte: int,
    context: CallSelectionContext | None,
    config: CallVsSpreadConfig,
) -> list[str]:
    """Enforce hard 2% NLV max-loss and 2% short-DTE / 6% LEAPS per-name premium caps."""

    if context is None or context.nlv is None:
        return []
    nlv = context.nlv
    if isinstance(nlv, bool) or not math.isfinite(nlv) or nlv <= 0.0:
        return ["owner_invalid_nlv"]
    existing_short = context.existing_short_dte_premium
    existing_leaps = context.existing_leaps_premium
    if (
        isinstance(existing_short, bool)
        or isinstance(existing_leaps, bool)
        or not math.isfinite(existing_short)
        or not math.isfinite(existing_leaps)
        or existing_short < 0.0
        or existing_leaps < 0.0
    ):
        return ["owner_invalid_existing_premium"]

    failures: list[str] = []
    if max_loss_usd > config.max_loss_pct_nlv * nlv + CAP_EPSILON:
        failures.append("owner_max_loss_2pct_nlv")

    existing_total = existing_short + existing_leaps
    leaps_cap = config.leaps_premium_cap_pct * nlv + CAP_EPSILON
    short_cap = config.short_dte_premium_cap_pct * nlv + CAP_EPSILON

    premium_breach = False
    if dte < config.leaps_min_dte:
        if existing_short + entry_debit_usd > short_cap:
            premium_breach = True
    elif existing_leaps + entry_debit_usd > leaps_cap:
        premium_breach = True
    if existing_total + entry_debit_usd > leaps_cap:
        premium_breach = True

    if premium_breach:
        failures.append("owner_premium_cap_exceeded")
    return failures


def compute_expected_move(
    *,
    spot: float | None,
    contracts_same_expiry: Sequence[ContractLike],
    atm_iv: float | None,
    dte: int,
) -> tuple[float | None, str]:
    """Compute 1-sigma expected move from ATM straddle (<= 5% from spot) or spot * IV * sqrt(T)."""

    valid_spot = _positive_finite(spot)
    if valid_spot is None or dte <= 0:
        return None, "unavailable"

    calls_by_strike: dict[float, ContractLike] = {}
    puts_by_strike: dict[float, ContractLike] = {}
    for contract in contracts_same_expiry:
        if contract.bid <= 0.0 or contract.ask < contract.bid:
            continue
        if contract.right == "call":
            calls_by_strike[contract.strike] = contract
        elif contract.right == "put":
            puts_by_strike[contract.strike] = contract

    paired_strikes = sorted(set(calls_by_strike) & set(puts_by_strike))
    if paired_strikes:
        best_strike = min(paired_strikes, key=lambda strike: (abs(strike - valid_spot), strike))
        if abs(best_strike - valid_spot) / valid_spot <= ATM_STRADDLE_MAX_REL_DISTANCE:
            straddle_mid = calls_by_strike[best_strike].mid + puts_by_strike[best_strike].mid
            if straddle_mid > 0.0 and math.isfinite(straddle_mid):
                return round(straddle_mid * STRADDLE_TO_ONE_SIGMA, 4), "atm_straddle_mid"

    valid_iv = _positive_finite(atm_iv)
    if valid_iv is not None:
        return round(iv_expected_move(valid_spot, valid_iv, dte), 4), "atm_iv_model"
    return None, "unavailable"


def breakeven_pop_proxy(
    *,
    spot: float | None,
    breakeven: float,
    sigma: float | None,
    dte: int,
    risk_free_rate: float = 0.0,
    dividend_yield: float = 0.0,
) -> float | None:
    """Risk-neutral Black-Scholes N(d2) probability of finishing above breakeven at expiry."""

    valid_spot = _positive_finite(spot)
    valid_be = _positive_finite(breakeven)
    valid_sigma = _positive_finite(sigma)
    if (
        valid_spot is None
        or valid_be is None
        or valid_sigma is None
        or dte <= 0
        or not math.isfinite(risk_free_rate)
        or not math.isfinite(dividend_yield)
    ):
        return None
    years = dte / 365.0
    vol_sqrt_t = valid_sigma * math.sqrt(years)
    if vol_sqrt_t <= 0.0:
        return None
    d2 = (
        math.log(valid_spot / valid_be)
        + (risk_free_rate - dividend_yield - 0.5 * valid_sigma * valid_sigma) * years
    ) / vol_sqrt_t
    return round(0.5 * (1.0 + math.erf(d2 / math.sqrt(2.0))), 4)


def valid_overhead_resistance(
    *,
    spot: float | None,
    long_strike: float,
    resistance_levels: Sequence[float],
    expected_move_val: float | None,
) -> float | None:
    """Return the lowest overhead resistance strictly above long_strike within capping range."""

    valid_spot = _positive_finite(spot)
    if valid_spot is None:
        return None
    valid_em = _positive_finite(expected_move_val)
    upper_bound = (
        valid_spot + 2.0 * valid_em if valid_em is not None else valid_spot * 1.25
    )
    candidates = [
        float(level)
        for level in resistance_levels
        if not isinstance(level, bool)
        and math.isfinite(level)
        and level > valid_spot
        and level > long_strike
        and level <= upper_bound
    ]
    return min(candidates) if candidates else None


def debit_ratio_within_cap(
    debit: float,
    width: float,
    *,
    max_debit_to_width_ratio: float = 0.50,
) -> bool:
    """Strict < ceiling: debit >= 50% of width fails deterministically."""

    if (
        not math.isfinite(debit)
        or not math.isfinite(width)
        or debit <= 0.0
        or width <= 0.0
    ):
        return False
    return (debit / width) < (max_debit_to_width_ratio - DEBIT_RATIO_EPSILON)


def decide_bullish_call_structure(
    *,
    ticker: str,
    iv_rank: float | None,
    atm_iv: float | None,
    skew_label: str,
    term_structure_label: str,
    resistance_target: float | None,
    otm_call_iv_spread: float | None,
    event_risk: Sequence[str],
    context: CallSelectionContext,
    config: CallVsSpreadConfig,
) -> CallStructureDecision:
    """Route a bullish trade across deep_itm_call, call_debit_spread, and long_call."""

    if context.intent_mode == "stock_replacement":
        exclusions = check_stock_replacement_exclusions(ticker, context=context)
        if exclusions:
            return CallStructureDecision(
                preferred_structure="no_trade",
                strategy_order=(),
                short_leg_exclusions=tuple(exclusions),
                allow_long_call_fallback=False,
            )
        return CallStructureDecision(
            preferred_structure="deep_itm_call",
            strategy_order=("long_call",),
            long_call_triggers=("stock_replacement_deep_itm",),
            allow_long_call_fallback=False,
        )

    exclusions = check_options_selling_exclusions(
        ticker,
        event_risk=event_risk,
        context=context,
    )
    norm_ivr = normalize_iv_rank(iv_rank)
    valid_rv = _positive_finite(context.realized_vol)
    valid_iv = _positive_finite(atm_iv)
    rv_above_iv = valid_rv is not None and valid_iv is not None and valid_rv > valid_iv
    iv_rich_vs_rv = (
        valid_rv is not None
        and valid_iv is not None
        and (valid_iv / valid_rv) >= config.iv_rich_vs_rv_ratio
    )

    long_triggers: list[str] = []
    if rv_above_iv:
        long_triggers.append("rv_above_iv")
    if norm_ivr is not None and norm_ivr < config.high_iv_rank_threshold:
        long_triggers.append("low_iv_rank")
    if context.move_pace == "fast":
        long_triggers.append("fast_short_move")

    spread_triggers: list[str] = []
    warnings: list[str] = []
    if norm_ivr is not None and norm_ivr >= config.high_iv_rank_threshold:
        spread_triggers.append("high_iv_rank")
    if term_structure_label == "backwardation":
        spread_triggers.append("vix_backwardation")
    if iv_rich_vs_rv:
        spread_triggers.append("iv_rich_vs_rv")
    if resistance_target is not None:
        spread_triggers.append("overhead_resistance_cap")
    if skew_label == "call_skew" or (
        otm_call_iv_spread is not None
        and math.isfinite(otm_call_iv_spread)
        and otm_call_iv_spread >= config.rich_otm_skew_iv_diff
    ):
        spread_triggers.append("rich_otm_call_skew")
    if context.move_pace == "slow":
        if rv_above_iv and not spread_triggers:
            warnings.append("warning_rv_above_iv_overrode_slow_move")
        else:
            spread_triggers.append("slow_gradual_move")

    if exclusions:
        if spread_triggers:
            warnings.append("warning_spread_blocked_by_selling_exclusion")
        if "selling_exclusion_earnings_week" in exclusions:
            warnings.append("earnings_week_iv_crush_risk")
        return CallStructureDecision(
            preferred_structure="long_call",
            strategy_order=("long_call",),
            spread_triggers=tuple(spread_triggers),
            long_call_triggers=tuple(long_triggers),
            short_leg_exclusions=tuple(exclusions),
            warnings=tuple(warnings),
            resistance_target=resistance_target,
            allow_long_call_fallback=True,
        )

    if spread_triggers:
        if rv_above_iv:
            warnings.append("warning_spread_sold_vol_below_rv")
        has_vol_rich_trigger = any(
            trigger in VOL_RICH_SPREAD_TRIGGERS for trigger in spread_triggers
        )
        # Never fall through from a vol-rich spread trigger to an unhedged long call.
        order: tuple[str, ...] = (
            ("call_debit_spread",)
            if has_vol_rich_trigger
            else ("call_debit_spread", "long_call")
        )
        return CallStructureDecision(
            preferred_structure="call_debit_spread",
            strategy_order=order,
            spread_triggers=tuple(spread_triggers),
            long_call_triggers=tuple(long_triggers),
            warnings=tuple(warnings),
            resistance_target=resistance_target,
            allow_long_call_fallback=not has_vol_rich_trigger,
        )

    return CallStructureDecision(
        preferred_structure="long_call",
        strategy_order=("long_call", "call_debit_spread"),
        long_call_triggers=tuple(long_triggers),
        warnings=tuple(warnings),
        resistance_target=resistance_target,
        allow_long_call_fallback=True,
    )


def evaluate_conviction(
    *,
    structure: CallStructureChoice,
    spot: float | None,
    dte: int,
    entry_debit_per_share: float,
    breakeven: float,
    long_leg: ContractLike,
    short_leg: ContractLike | None,
    iv_rank: float | None,
    atm_iv: float | None,
    expected_move_val: float | None,
    expected_move_basis: str,
    context: CallSelectionContext | None,
    config: CallVsSpreadConfig,
    short_leg_exclusions: Sequence[str] = (),
    long_call_breakeven_ref: float | None = None,
) -> ConvictionAnalysis:
    """Compute the 5-factor stronger-conviction scorecard and gate verdict."""

    enforce = (
        context.enforce_conviction_gate
        if context is not None and context.enforce_conviction_gate is not None
        else config.enforce_conviction_gate
    )
    failures: list[str] = []
    warnings: list[str] = []
    factors: dict[str, FactorStatus] = {}

    norm_ivr = normalize_iv_rank(iv_rank)
    valid_rv = _positive_finite(context.realized_vol if context is not None else None)
    valid_iv = _positive_finite(atm_iv) or _positive_finite(long_leg.implied_volatility)
    rv_iv_ratio = (
        round(valid_rv / valid_iv, 4)
        if valid_rv is not None and valid_iv is not None
        else None
    )
    iv_rich_vs_rv = (
        valid_rv is not None
        and valid_iv is not None
        and (valid_iv / valid_rv) >= config.iv_rich_vs_rv_ratio
    )
    rv_above_iv = valid_rv is not None and valid_iv is not None and valid_rv > valid_iv
    rv_ge_iv = valid_rv is not None and valid_iv is not None and valid_rv >= valid_iv

    if "selling_exclusion_earnings_week" in short_leg_exclusions and structure == "long_call":
        warnings.append("earnings_week_iv_crush_risk")
        if enforce:
            failures.append("earnings_week_iv_crush_risk")

    # Factor 1: IV Rank & RV/IV (strictly mutually exclusive bands; Fail beats Strong;
    # unrounded RV/IV comparisons match decide_bullish_call_structure exactly).
    if structure == "long_call":
        iv_mismatch = (
            norm_ivr is not None and norm_ivr >= config.high_iv_rank_threshold
        ) or iv_rich_vs_rv
        if iv_mismatch:
            factors["iv_rank_rv_iv"] = "fail"
            failures.append("conviction_iv_mismatch")
        elif (
            norm_ivr is not None and norm_ivr < config.low_iv_rank_strong_threshold
        ) or rv_above_iv:
            factors["iv_rank_rv_iv"] = "strong"
        elif norm_ivr is not None or rv_iv_ratio is not None:
            factors["iv_rank_rv_iv"] = "pass"
        else:
            factors["iv_rank_rv_iv"] = "unavailable"
    elif structure == "call_debit_spread":
        if (
            norm_ivr is not None and norm_ivr >= config.high_iv_rank_threshold
        ) or iv_rich_vs_rv:
            factors["iv_rank_rv_iv"] = "strong"
        elif norm_ivr is not None or rv_iv_ratio is not None:
            factors["iv_rank_rv_iv"] = "pass"
            if rv_ge_iv:
                warnings.append("warning_spread_sold_vol_below_rv")
        else:
            factors["iv_rank_rv_iv"] = "unavailable"
    else:  # deep_itm_call
        if norm_ivr is None or norm_ivr < config.high_iv_rank_threshold:
            factors["iv_rank_rv_iv"] = "strong"
        else:
            factors["iv_rank_rv_iv"] = "pass"

    # Factor 2: Expected Move (breakeven distance in 1-sigma units).
    valid_spot = _positive_finite(spot)
    valid_em = _positive_finite(expected_move_val)
    valid_breakeven = (
        float(breakeven)
        if not isinstance(breakeven, bool) and math.isfinite(breakeven)
        else None
    )
    breakeven_sigma: float | None = None
    if valid_spot is not None and valid_em is not None and valid_breakeven is not None:
        breakeven_sigma = round((valid_breakeven - valid_spot) / valid_em, 4)
        if breakeven_sigma > config.max_breakeven_sigma:
            factors["expected_move"] = "fail"
            failures.append("conviction_breakeven_exceeds_expected_move")
        elif breakeven_sigma <= config.strong_breakeven_sigma:
            factors["expected_move"] = "strong"
        else:
            factors["expected_move"] = "pass"
    else:
        factors["expected_move"] = "unavailable"
        warnings.append("warning_expected_move_unavailable")
        if enforce:
            failures.append("conviction_expected_move_unavailable")

    # Factor 3: Delta & Risk-Neutral N(d2) Breakeven POP Proxy.
    net_delta = (
        round(long_leg.delta - short_leg.delta, 4)
        if short_leg is not None
        else round(long_leg.delta, 4)
    )
    if structure == "deep_itm_call":
        delta_ok = (
            config.stock_replacement_min_delta
            <= long_leg.delta
            <= config.stock_replacement_max_delta
        )
    elif structure == "call_debit_spread":
        delta_ok = long_leg.delta >= config.min_long_call_delta and net_delta > 0.0
    else:
        delta_ok = long_leg.delta >= config.min_long_call_delta

    pop = breakeven_pop_proxy(
        spot=valid_spot,
        breakeven=breakeven,
        sigma=valid_iv,
        dte=dte,
        risk_free_rate=context.risk_free_rate if context is not None else 0.0,
        dividend_yield=context.dividend_yield if context is not None else 0.0,
    )
    if not delta_ok:
        failures.append("conviction_delta_too_low")
    if pop is None:
        warnings.append("warning_pop_unavailable")
        if enforce:
            failures.append("conviction_pop_unavailable")
    elif pop < config.min_breakeven_pop:
        failures.append("conviction_pop_too_low")

    if not delta_ok or (pop is not None and pop < config.min_breakeven_pop):
        factors["delta_and_pop"] = "fail"
    elif pop is None:
        factors["delta_and_pop"] = "unavailable"
    elif pop >= config.strong_breakeven_pop:
        factors["delta_and_pop"] = "strong"
    else:
        factors["delta_and_pop"] = "pass"

    # Factor 4: Theta Drag (inspect raw finite leg theta BEFORE any zero-coercion).
    def _finite_theta(val: float | None) -> float | None:
        if val is None or isinstance(val, bool) or not math.isfinite(val):
            return None
        return float(val)

    long_theta_val = _finite_theta(long_leg.theta)
    short_theta_val = 0.0 if short_leg is None else _finite_theta(short_leg.theta)
    valid_entry_debit = _positive_finite(entry_debit_per_share)
    net_theta: float | None = None
    daily_theta_pct: float | None = None
    max_theta_cap = (
        config.fast_move_max_daily_theta_pct
        if structure == "long_call"
        and context is not None
        and context.move_pace == "fast"
        else config.max_daily_theta_pct
    )
    if (
        long_theta_val is not None
        and short_theta_val is not None
        and valid_entry_debit is not None
    ):
        net_theta = round(long_theta_val - short_theta_val, 6)
        if net_theta >= 0.0:
            daily_theta_pct = 0.0
            factors["theta_drag"] = "strong"
        else:
            daily_theta_pct = round(abs(net_theta) / valid_entry_debit, 4)
            if daily_theta_pct > max_theta_cap:
                factors["theta_drag"] = "fail"
                failures.append("conviction_theta_drag_excessive")
            elif daily_theta_pct <= config.strong_daily_theta_pct:
                factors["theta_drag"] = "strong"
            else:
                factors["theta_drag"] = "pass"
    else:
        factors["theta_drag"] = "unavailable"
        warnings.append("warning_missing_theta")
        if enforce:
            failures.append("conviction_missing_theta")

    if dte < config.theta_cliff_warning_dte:
        warnings.append("theta_cliff_dte_below_30")

    # Factor 5: Breakeven & Debit-to-Width Analysis.
    breakeven_move_pct = (
        round((valid_breakeven - valid_spot) / valid_spot, 4)
        if valid_spot is not None and valid_breakeven is not None
        else None
    )
    debit_to_width: float | None = None
    reward_to_risk: float | None = None
    spread_vs_call_savings: float | None = None
    if structure == "call_debit_spread" and short_leg is not None:
        width = abs(short_leg.strike - long_leg.strike)
        if width > 0.0:
            debit_to_width = round(entry_debit_per_share / width, 4)
            if entry_debit_per_share > 0.0 and width > entry_debit_per_share:
                reward_to_risk = round(
                    (width - entry_debit_per_share) / entry_debit_per_share, 4
                )
        if not debit_ratio_within_cap(
            entry_debit_per_share,
            width,
            max_debit_to_width_ratio=config.max_debit_to_width_ratio,
        ):
            factors["breakeven"] = "fail"
            failures.append("debit_to_width_exceeds_50pct")
        elif (
            debit_to_width is not None
            and debit_to_width <= config.strong_debit_to_width_ratio
        ):
            factors["breakeven"] = "strong"
        else:
            factors["breakeven"] = "pass"
        if long_call_breakeven_ref is not None and math.isfinite(long_call_breakeven_ref):
            spread_vs_call_savings = round(long_call_breakeven_ref - breakeven, 4)
    elif structure == "deep_itm_call":
        if (
            breakeven_move_pct is not None
            and breakeven_move_pct <= config.stock_replacement_strong_breakeven_move_pct
        ):
            factors["breakeven"] = "strong"
        else:
            factors["breakeven"] = "pass"
    else:  # long_call
        if (
            breakeven_move_pct is not None
            and breakeven_move_pct <= config.long_call_strong_breakeven_move_pct
        ):
            factors["breakeven"] = "strong"
        else:
            factors["breakeven"] = "pass"

    # Owner NLV hard caps (when NLV is provided).
    max_loss_usd = round(entry_debit_per_share * 100.0, 2)
    cap_failures = check_owner_nlv_caps(
        entry_debit_usd=max_loss_usd,
        max_loss_usd=max_loss_usd,
        dte=dte,
        context=context,
        config=config,
    )
    failures.extend(cap_failures)

    # Dedupe preserving order.
    dedup_failures = tuple(dict.fromkeys(failures))
    dedup_warnings = tuple(dict.fromkeys(warnings))
    passed = len(dedup_failures) == 0

    strong_count = sum(1 for status in factors.values() if status == "strong")
    if dedup_failures:
        tier: ConvictionTier = "rejected" if enforce or bool(cap_failures) else "warn"
    elif dedup_warnings:
        tier = "warn"
    elif strong_count >= 3:
        tier = "strong"
    else:
        tier = "pass"

    extrinsic_value: float | None = None
    if structure == "deep_itm_call" and valid_spot is not None:
        intrinsic = max(0.0, valid_spot - long_leg.strike)
        extrinsic_value = round(max(0.0, long_leg.ask - intrinsic), 4)

    return ConvictionAnalysis(
        passed=passed,
        conviction_tier=tier,
        structure=structure,
        failure_codes=dedup_failures,
        warning_codes=dedup_warnings,
        factors=factors,
        metrics={
            "iv_rank": norm_ivr,
            "realized_vol": valid_rv,
            "atm_iv": valid_iv,
            "rv_iv_ratio": rv_iv_ratio,
            "expected_move": valid_em,
            "expected_move_basis": expected_move_basis,
            "breakeven": round(breakeven, 4),
            "breakeven_move_pct": breakeven_move_pct,
            "breakeven_sigma": breakeven_sigma,
            "net_delta": net_delta,
            "breakeven_pop_proxy": pop,
            "net_theta": net_theta,
            "daily_theta_pct_of_debit": daily_theta_pct,
            "debit_to_width_ratio": debit_to_width,
            "reward_to_risk": reward_to_risk,
            "spread_vs_call_breakeven_savings": spread_vs_call_savings,
            "extrinsic_value": extrinsic_value,
            "entry_debit_mid": round(
                long_leg.mid - (short_leg.mid if short_leg is not None else 0.0), 4
            ),
            "entry_debit_worst": round(entry_debit_per_share, 4),
            "enforce_conviction_gate": enforce,
        },
    )


__all__ = [
    "ATM_STRADDLE_MAX_REL_DISTANCE",
    "CAP_EPSILON",
    "CallSelectionContext",
    "CallSelectionMode",
    "CallStructureChoice",
    "CallStructureDecision",
    "CallVsSpreadConfig",
    "ConvictionAnalysis",
    "ConvictionTier",
    "DEBIT_RATIO_EPSILON",
    "EXCLUDED_SHORT_OPTION_UNDERLYINGS",
    "FactorStatus",
    "MovePace",
    "SHORT_LEG_STRATEGY_TYPES",
    "STRADDLE_TO_ONE_SIGMA",
    "VOL_RICH_SPREAD_TRIGGERS",
    "breakeven_pop_proxy",
    "check_options_selling_exclusions",
    "check_owner_nlv_caps",
    "check_stock_replacement_exclusions",
    "compute_expected_move",
    "debit_ratio_within_cap",
    "decide_bullish_call_structure",
    "evaluate_conviction",
    "normalize_iv_rank",
    "valid_overhead_resistance",
]
