"""Pure offline 3:05 PM ET 0DTE Charm Exposure (CHEX) historical backtest engine.

Research only: zero network I/O, zero disk I/O, zero broker or order paths.
Evaluates DeLorenzo (2023) Table 3 adapted to Vertex-compliant defined-risk 0DTE
option structures (Iron Condor and Defended-Wall Credit Spread; options only,
max loss <= 2% NLV, primary exit 15:45 ET) against strictly matched controls
(Same-Width Centered, 0DTE IV Expected-Move, and GEX-Only walls).

Pre-registration & EGM design:
  docs/vertex-rebuild/designs/vertex-backtest-0dte-charm-dg28uofscyw/design.md
"""
from __future__ import annotations

import math
import statistics
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Literal
from zoneinfo import ZoneInfo

from strategies.noise_band_futures_run import bootstrap_ci, max_drawdown_usd
from strategies.qc_ports.options import bs_price as _qc_bs_price
from strategies.qc_ports.options import norm_cdf

NEW_YORK = ZoneInfo("America/New_York")
DAYS_PER_YEAR = 365.0
MINUTES_PER_YEAR = 365.0 * 24.0 * 60.0  # 525,600
MAX_VALID_IV = 5.0
SQRT_2PI = math.sqrt(2.0 * math.pi)
BREACHED_DISTANCE_PCT = 0.0015  # 0.15% from spot -> breached/near-ATM spread widening
MIN_SIDE_DOMINANCE = 0.10
SEARCH_EM_MULTIPLIER = 2.5

Symbol = Literal["SPX", "QQQ", "XSP"]
Right = Literal["CALL", "PUT"]
ExposureBase = Literal["oi", "volume", "combined"]
SignMode = Literal["wing_opposing", "vertex_dealer"]
ExitMode = Literal["1545_et", "1600_et"]
CostLevel = Literal["0x", "1x", "2x"]
FilterMode = Literal["all", "top50", "top33"]


@dataclass(frozen=True)
class StrikeQuote:
    """Point-in-time 0DTE quote and unsigned contract counts at one strike."""

    strike: float
    call_iv: float | None  # decimal in (0, 5.0]
    put_iv: float | None  # decimal in (0, 5.0]
    call_oi: int = 0
    put_oi: int = 0
    call_vol: int = 0
    put_vol: int = 0


@dataclass(frozen=True)
class SessionSnapshot:
    """Point-in-time 0DTE session snapshot at 15:05 ET, 15:45 ET, and 16:00 ET."""

    symbol: Symbol
    day: str  # YYYY-MM-DD in America/New_York
    spot_1505: float
    spot_1545: float
    spot_1600: float | None
    atm_iv_1505: float  # decimal in (0, 5.0]
    chain_1505: tuple[StrikeQuote, ...]
    chain_1545: tuple[StrikeQuote, ...]
    high_1506_1545: float | None = None
    low_1506_1545: float | None = None
    high_1506_1600: float | None = None
    low_1506_1600: float | None = None


@dataclass(frozen=True)
class StudyConfig:
    """Frozen pre-registered backtest configuration."""

    symbol: Symbol
    wing_width: float
    strike_step: float
    exposure_base: ExposureBase = "combined"
    sign_mode: SignMode = "wing_opposing"
    exit_mode: ExitMode = "1545_et"
    cost_level: CostLevel = "1x"
    signal_minutes_to_close: float = 55.0
    reference_nlv: float = 100_000.0
    max_loss_pct_nlv: float = 0.02
    bootstrap_iters: int = 5000
    bootstrap_seed: int = 20261212
    force_close_long_wings: bool = False
    settlement_pin_shift: float = 0.0  # +/- pts sensitivity for 16:00 ET proxy


@dataclass(frozen=True)
class StrikeExposure:
    """Per-strike 0DTE CHEX (per day) and GEX ($ per 1% move) at 15:05 ET."""

    strike: float
    call_count: int
    put_count: int
    chex: float
    call_gex: float
    put_gex: float
    net_gex: float


@dataclass(frozen=True)
class WallSelection:
    """Selected upper/lower walls and concentration diagnostics at 15:05 ET."""

    k_dn: float | None
    k_up: float | None
    chex_dn: float
    chex_up: float
    dn_share: float
    up_share: float
    conc_score: float
    total_abs_chex: float
    net_gex_total: float
    qualifies_base: bool
    reason: str | None = None


@dataclass(frozen=True)
class TradeResult:
    """Single-session trade evaluation for one structure or matched control."""

    day: str
    structure: str
    legs: int
    side: Literal["both", "put", "call"]
    short_put: float | None
    long_put: float | None
    short_call: float | None
    long_call: float | None
    entry_credit_mid: float  # per share
    entry_credit_net: float  # per share after entry slippage
    exit_debit_mid: float  # per share
    exit_debit_net: float  # per share after exit slippage
    fees_per_spread: float  # USD per 1-lot spread (entry + exit commissions)
    pnl_per_spread: float  # USD net P&L for 1 spread
    max_loss_per_spread: float  # USD theoretical max loss for 1 spread
    contracts: int  # integer contracts fitting <= max_loss_pct_nlv * reference_nlv
    pnl_sized: float  # USD net P&L for sized position
    romr: float  # pnl_per_spread / max_loss_per_spread
    contained_exit: bool | None  # whether exit spot stayed inside short strike(s)
    breached_intraday: bool | None  # whether 1m high/low breached short strike(s)
    skipped: bool = False
    skip_reason: str | None = None


@dataclass(frozen=True)
class SessionEvaluation:
    """All candidate structures and matched controls evaluated on one session."""

    day: str
    symbol: Symbol
    spot_1505: float
    spot_1545: float
    spot_1600: float | None
    atm_iv_1505: float
    em_55m: float
    walls: WallSelection
    gex_k_dn: float | None
    gex_k_up: float | None
    trades: dict[str, TradeResult]
    path_breached_chex_1600: bool | None
    closed_inside_chex_1545: bool | None
    closed_inside_chex_1600: bool | None
    closed_inside_centered_1545: bool | None
    closed_inside_centered_1600: bool | None


@dataclass(frozen=True)
class StrategySummary:
    """Aggregate performance metrics over a sample slice (IS or OOS)."""

    structure: str
    n_sessions: int
    n_traded: int
    n_skipped: int
    skip_reasons: dict[str, int]
    win_rate: float | None
    containment_rate: float | None
    breached_but_contained_rate: float | None
    mean_credit_spread: float | None
    mean_pnl_spread: float | None
    mean_pnl_sized: float | None
    total_pnl_sized: float
    mean_romr_pct: float | None
    worst_loss_sized: float | None
    max_dd_sized: float
    t_stat: float | None
    sharpe_ann: float | None
    ci_low_sized: float | None
    ci_high_sized: float | None


@dataclass(frozen=True)
class PairedComparison:
    """Paired OOS comparison of candidate vs matched control on shared traded days."""

    candidate: str
    control: str
    n_paired: int
    ev_diff_sized: float | None
    ci_low_diff: float | None
    ci_high_diff: float | None
    ev_diff_spread: float | None
    cand_containment: float | None
    ctrl_containment: float | None
    mcnemar_b_cand_only: int
    mcnemar_c_ctrl_only: int
    mcnemar_p_value: float | None


@dataclass(frozen=True)
class GateEvaluation:
    """Explicit pass/fail evaluation of pre-registered Gates G1-G5."""

    g1_positive_ev_ci: bool
    g2_alpha_over_controls: bool
    g3_cost_2x_survival: bool
    g4_exposure_robustness: bool
    g5_tail_and_dd_cap: bool
    verdict: Literal["GO", "NO-GO"]
    reasons: tuple[str, ...]


# --- Black-Scholes & clock helpers -------------------------------------------


def _validate_bs_inputs(spot: float, strike: float, iv: float, years: float) -> None:
    for name, val in (("spot", spot), ("strike", strike), ("iv", iv), ("years", years)):
        if isinstance(val, bool) or not isinstance(val, (int, float)) or not math.isfinite(val):
            raise ValueError(f"{name} must be finite")
        if val <= 0.0:
            raise ValueError(f"{name} must be > 0, got {val}")


def _norm_pdf(x: float) -> float:
    return math.exp(-0.5 * x * x) / SQRT_2PI


def bs_price(spot: float, strike: float, iv: float, years: float, right: Right) -> float:
    """Zero-rate Black-Scholes price per share via qc_ports.options.bs_price."""
    _validate_bs_inputs(spot, strike, iv, years)
    side = "call" if right == "CALL" else "put"
    return max(0.0, _qc_bs_price(side, spot, strike, years, 0.0, 0.0, iv))


def bs_gamma(spot: float, strike: float, iv: float, years: float) -> float:
    """Zero-rate Black-Scholes gamma (identical for call and put)."""
    _validate_bs_inputs(spot, strike, iv, years)
    vt = iv * math.sqrt(years)
    d1 = (math.log(spot / strike) + 0.5 * iv * iv * years) / vt
    return _norm_pdf(d1) / (spot * vt)


def bs_charm_per_day(spot: float, strike: float, iv: float, years: float) -> float:
    """Zero-rate Black-Scholes delta decay per calendar day (-dDelta/dT / 365).

    Negative for OTM calls (K > S, d2 < 0) and positive for OTM puts (K < S, d2 > 0).
    Identical for call and put since put_delta = call_delta - 1.
    """
    _validate_bs_inputs(spot, strike, iv, years)
    vt = iv * math.sqrt(years)
    d1 = (math.log(spot / strike) + 0.5 * iv * iv * years) / vt
    d2 = d1 - vt
    return (_norm_pdf(d1) * d2) / (2.0 * years * DAYS_PER_YEAR)


def qd_years_to_1700_et(day: str, hhmm: str) -> float:
    """Calendar years from `day hhmm` America/New_York to `day 17:00` America/New_York.

    Matches QuantData's empirically calibrated 0DTE IV-inversion clock across EDT & EST:
    115 minutes at 15:05 ET and 75 minutes at 15:45 ET.
    """
    t_now = datetime.fromisoformat(f"{day}T{hhmm}:00").replace(tzinfo=NEW_YORK)
    t_exp = datetime.fromisoformat(f"{day}T17:00:00").replace(tzinfo=NEW_YORK)
    mins = (t_exp.timestamp() - t_now.timestamp()) / 60.0
    if mins <= 0.0:
        raise ValueError(f"{day} {hhmm} ET is not before 17:00 ET")
    return mins / MINUTES_PER_YEAR


def expected_move_55m(spot: float, atm_iv: float, minutes: float = 55.0) -> float:
    """1-sigma expected move over `minutes` calendar minutes."""
    if spot <= 0.0 or atm_iv <= 0.0 or minutes <= 0.0:
        raise ValueError("spot, atm_iv, and minutes must be > 0")
    return spot * atm_iv * math.sqrt(minutes / MINUTES_PER_YEAR)


def _valid_iv(iv: float | None) -> float | None:
    if iv is None or not math.isfinite(iv) or iv <= 0.0 or iv > MAX_VALID_IV:
        return None
    return iv


# --- Exposure & wall selection -----------------------------------------------


def _counts_for_base(row: StrikeQuote, base: ExposureBase) -> tuple[int, int]:
    c_oi = max(0, int(row.call_oi))
    p_oi = max(0, int(row.put_oi))
    c_vol = max(0, int(row.call_vol))
    p_vol = max(0, int(row.put_vol))
    if base == "oi":
        return c_oi, p_oi
    if base == "volume":
        return c_vol, p_vol
    return c_oi + c_vol, p_oi + p_vol


def compute_strike_exposures(
    chain_1505: Sequence[StrikeQuote],
    spot: float,
    years_signal: float,
    exposure_base: ExposureBase = "combined",
    sign_mode: SignMode = "wing_opposing",
) -> tuple[StrikeExposure, ...]:
    """Compute per-strike 0DTE CHEX (per day, $) and GEX ($ per 1% move)."""
    if spot <= 0.0 or years_signal <= 0.0:
        raise ValueError("spot and years_signal must be > 0")
    out: list[StrikeExposure] = []
    for row in sorted(chain_1505, key=lambda r: r.strike):
        if row.strike <= 0.0:
            continue
        c_cnt, p_cnt = _counts_for_base(row, exposure_base)
        if c_cnt == 0 and p_cnt == 0:
            continue
        c_iv = _valid_iv(row.call_iv)
        p_iv = _valid_iv(row.put_iv)
        c_charm = bs_charm_per_day(spot, row.strike, c_iv, years_signal) if (c_cnt > 0 and c_iv is not None) else 0.0
        p_charm = bs_charm_per_day(spot, row.strike, p_iv, years_signal) if (p_cnt > 0 and p_iv is not None) else 0.0
        c_gamma = bs_gamma(spot, row.strike, c_iv, years_signal) if (c_cnt > 0 and c_iv is not None) else 0.0
        p_gamma = bs_gamma(spot, row.strike, p_iv, years_signal) if (p_cnt > 0 and p_iv is not None) else 0.0
        if sign_mode == "wing_opposing":
            # Dealers short 0DTE wings (-C, -P): positive CHEX above spot, negative below spot.
            # bs_charm_per_day already divides by 365 -> multiply by 100 * spot only.
            chex = -(c_cnt * c_charm + p_cnt * p_charm) * 100.0 * spot
        else:
            # Vertex gex-context.ts convention: dealers long calls (+C), short puts (-P).
            chex = (c_cnt * c_charm - p_cnt * p_charm) * 100.0 * spot
        call_gex = c_cnt * c_gamma * 100.0 * spot * spot * 0.01
        put_gex = -p_cnt * p_gamma * 100.0 * spot * spot * 0.01
        out.append(
            StrikeExposure(
                strike=row.strike,
                call_count=c_cnt,
                put_count=p_cnt,
                chex=chex,
                call_gex=call_gex,
                put_gex=put_gex,
                net_gex=call_gex + put_gex,
            )
        )
    return tuple(out)


def select_chex_walls(
    exposures: Sequence[StrikeExposure],
    spot: float,
    em_55m: float,
    strike_step: float,
) -> WallSelection:
    """Select opposing upper/lower 0DTE CHEX walls within +/- 2.5 * EM_55m of spot."""
    lo_bound = spot - SEARCH_EM_MULTIPLIER * em_55m
    hi_bound = spot + SEARCH_EM_MULTIPLIER * em_55m
    in_window = [e for e in exposures if lo_bound <= e.strike <= hi_bound]
    net_gex_total = sum(e.net_gex for e in exposures)
    total_abs = sum(abs(e.chex) for e in in_window)
    if not in_window or total_abs <= 0.0:
        return WallSelection(None, None, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, net_gex_total, False, "empty_window")

    # Near-spot d2 sign guard: strictly require chex > 0 above spot and chex < 0 below spot
    # (under vertex_dealer +C/-P, OTM wings are negative on both sides so up_wall stays None).
    up_candidates = [e for e in in_window if e.strike > spot and e.chex > 0.0]
    dn_candidates = [e for e in in_window if e.strike < spot and e.chex < 0.0]
    up_wall = max(up_candidates, key=lambda e: e.chex) if up_candidates else None
    dn_wall = min(dn_candidates, key=lambda e: e.chex) if dn_candidates else None

    if up_wall is None or dn_wall is None:
        return WallSelection(
            dn_wall.strike if dn_wall else None,
            up_wall.strike if up_wall else None,
            dn_wall.chex if dn_wall else 0.0,
            up_wall.chex if up_wall else 0.0,
            0.0,
            0.0,
            0.0,
            total_abs,
            net_gex_total,
            False,
            "missing_opposing_wall",
        )

    up_side_abs = sum(abs(e.chex) for e in in_window if e.strike > spot)
    dn_side_abs = sum(abs(e.chex) for e in in_window if e.strike < spot)
    up_share = abs(up_wall.chex) / up_side_abs if up_side_abs > 0.0 else 0.0
    dn_share = abs(dn_wall.chex) / dn_side_abs if dn_side_abs > 0.0 else 0.0
    conc_score = (abs(dn_wall.chex) + abs(up_wall.chex)) / total_abs
    width = up_wall.strike - dn_wall.strike
    if width < 2.0 * strike_step - 1e-9:
        return WallSelection(
            dn_wall.strike,
            up_wall.strike,
            dn_wall.chex,
            up_wall.chex,
            dn_share,
            up_share,
            conc_score,
            total_abs,
            net_gex_total,
            False,
            "narrow_walls",
        )
    if dn_share < MIN_SIDE_DOMINANCE or up_share < MIN_SIDE_DOMINANCE:
        return WallSelection(
            dn_wall.strike,
            up_wall.strike,
            dn_wall.chex,
            up_wall.chex,
            dn_share,
            up_share,
            conc_score,
            total_abs,
            net_gex_total,
            False,
            "diffuse_wall",
        )
    return WallSelection(
        dn_wall.strike,
        up_wall.strike,
        dn_wall.chex,
        up_wall.chex,
        dn_share,
        up_share,
        conc_score,
        total_abs,
        net_gex_total,
        True,
        None,
    )


def select_gex_walls(
    exposures: Sequence[StrikeExposure],
    spot: float,
    em_55m: float,
) -> tuple[float | None, float | None]:
    """Select Control C walls: largest call-GEX above spot and most negative put-GEX below spot."""
    lo_bound = spot - SEARCH_EM_MULTIPLIER * em_55m
    hi_bound = spot + SEARCH_EM_MULTIPLIER * em_55m
    in_window = [e for e in exposures if lo_bound <= e.strike <= hi_bound]
    up = [e for e in in_window if e.strike > spot and e.call_gex > 0.0]
    dn = [e for e in in_window if e.strike < spot and e.put_gex < 0.0]
    k_up = max(up, key=lambda e: e.call_gex).strike if up else None
    k_dn = min(dn, key=lambda e: e.put_gex).strike if dn else None
    return k_dn, k_up


# --- Pricing, slippage & structure evaluation --------------------------------


def _nearest_strike(available: Sequence[float], target: float, side: Literal["dn", "up"]) -> float | None:
    """Nearest available strike; ties break away from spot (lower for dn, higher for up)."""
    if not available:
        return None
    if side == "dn":
        return min(available, key=lambda k: (abs(k - target), k))
    return min(available, key=lambda k: (abs(k - target), -k))


def leg_half_spread(
    symbol: Symbol,
    mid: float,
    is_exit: bool,
    breached_or_near: bool,
    cost_level: CostLevel,
) -> float:
    """Tick-accurate per-share half-spread slippage model."""
    if cost_level == "0x":
        return 0.0
    mult = 2.0 if cost_level == "2x" else 1.0
    if symbol == "SPX":
        tick_half = 0.05 if mid < 3.0 else 0.10
        base = max(tick_half, 0.01 * mid)
    elif symbol == "XSP":
        base = max(0.02, 0.015 * mid)
    else:  # QQQ (calibrated against IBKR SPY 0DTE spreads)
        base = max(0.02, 0.010 * mid) if is_exit else max(0.01, 0.0075 * mid)
    if is_exit and breached_or_near:
        base *= 1.5
    return base * mult


def fee_per_contract(symbol: Symbol, cost_level: CostLevel) -> float:
    """Round-trip/one-way broker + exchange/index fee per contract per leg."""
    if cost_level == "0x":
        return 0.0
    if symbol == "SPX":
        return 1.60
    if symbol == "XSP":
        return 0.85
    return 0.65


def _wing_close_threshold(symbol: Symbol) -> float:
    return 0.05 if symbol == "SPX" else 0.01


def _chain_map(chain: Sequence[StrikeQuote]) -> dict[float, StrikeQuote]:
    return {round(q.strike, 4): q for q in chain}


def _quote_mid(
    cmap: dict[float, StrikeQuote],
    spot: float,
    strike: float,
    years: float,
    right: Right,
) -> float | None:
    q = cmap.get(round(strike, 4))
    if q is None:
        return None
    iv = _valid_iv(q.call_iv if right == "CALL" else q.put_iv)
    if iv is None:
        return None
    return bs_price(spot, strike, iv, years, right)


def _intrinsic(spot: float, strike: float, right: Right) -> float:
    return max(0.0, spot - strike) if right == "CALL" else max(0.0, strike - spot)


def _skip_trade(
    day: str,
    structure: str,
    legs: int,
    side: Literal["both", "put", "call"],
    sp: float | None,
    lp: float | None,
    sc: float | None,
    lc: float | None,
    reason: str,
) -> TradeResult:
    return TradeResult(
        day=day,
        structure=structure,
        legs=legs,
        side=side,
        short_put=sp,
        long_put=lp,
        short_call=sc,
        long_call=lc,
        entry_credit_mid=0.0,
        entry_credit_net=0.0,
        exit_debit_mid=0.0,
        exit_debit_net=0.0,
        fees_per_spread=0.0,
        pnl_per_spread=0.0,
        max_loss_per_spread=0.0,
        contracts=0,
        pnl_sized=0.0,
        romr=0.0,
        contained_exit=None,
        breached_intraday=None,
        skipped=True,
        skip_reason=reason,
    )


def _price_defined_risk_trade(
    session: SessionSnapshot,
    config: StudyConfig,
    structure: str,
    side: Literal["both", "put", "call"],
    short_put: float | None,
    long_put: float | None,
    short_call: float | None,
    long_call: float | None,
    cmap_1505: dict[float, StrikeQuote],
    cmap_1545: dict[float, StrikeQuote],
    t_1505: float,
    t_1545: float,
) -> TradeResult:
    legs_spec: list[tuple[Literal["short", "long"], float, Right]] = []
    if side in ("both", "put"):
        if short_put is None or long_put is None or short_put <= long_put:
            return _skip_trade(session.day, structure, 4 if side == "both" else 2, side, short_put, long_put, short_call, long_call, "missing_strikes")
        legs_spec.append(("short", short_put, "PUT"))
        legs_spec.append(("long", long_put, "PUT"))
    if side in ("both", "call"):
        if short_call is None or long_call is None or long_call <= short_call:
            return _skip_trade(session.day, structure, 4 if side == "both" else 2, side, short_put, long_put, short_call, long_call, "missing_strikes")
        legs_spec.append(("short", short_call, "CALL"))
        legs_spec.append(("long", long_call, "CALL"))

    n_legs = len(legs_spec)
    fee_leg = fee_per_contract(config.symbol, config.cost_level)
    entry_credit_mid = 0.0
    entry_credit_net = 0.0

    for action, strike, right in legs_spec:
        mid = _quote_mid(cmap_1505, session.spot_1505, strike, t_1505, right)
        if mid is None:
            return _skip_trade(session.day, structure, n_legs, side, short_put, long_put, short_call, long_call, "missing_iv")
        hs = leg_half_spread(config.symbol, mid, is_exit=False, breached_or_near=False, cost_level=config.cost_level)
        if action == "short":
            entry_credit_mid += mid
            entry_credit_net += max(0.0, mid - hs)
        else:
            entry_credit_mid -= mid
            entry_credit_net -= mid + hs

    entry_fees = n_legs * fee_leg
    if entry_credit_net * 100.0 <= entry_fees:
        return _skip_trade(session.day, structure, n_legs, side, short_put, long_put, short_call, long_call, "non_positive_credit")

    wing_width = config.wing_width
    if entry_credit_net >= wing_width:
        return _skip_trade(session.day, structure, n_legs, side, short_put, long_put, short_call, long_call, "invalid_credit_ge_width")
    max_loss_per_spread = (wing_width - entry_credit_net) * 100.0 + entry_fees
    risk_budget = config.reference_nlv * config.max_loss_pct_nlv
    contracts = int(math.floor(risk_budget / max_loss_per_spread))
    if contracts < 1:
        return _skip_trade(session.day, structure, n_legs, side, short_put, long_put, short_call, long_call, "exceeds_risk_cap")

    # Exit valuation
    exit_debit_mid = 0.0
    exit_debit_net = 0.0
    exit_fees = 0.0

    if config.exit_mode == "1545_et":
        spot_exit = session.spot_1545
        wing_thresh = _wing_close_threshold(config.symbol)
        for action, strike, right in legs_spec:
            mid = _quote_mid(cmap_1545, spot_exit, strike, t_1545, right)
            if mid is None:
                return _skip_trade(session.day, structure, n_legs, side, short_put, long_put, short_call, long_call, "missing_exit_iv")
            breached = (
                (right == "PUT" and spot_exit <= strike * (1.0 + BREACHED_DISTANCE_PCT))
                or (right == "CALL" and spot_exit >= strike * (1.0 - BREACHED_DISTANCE_PCT))
            )
            hs = leg_half_spread(config.symbol, mid, is_exit=True, breached_or_near=breached, cost_level=config.cost_level)
            if action == "short":
                exit_debit_mid += mid
                exit_debit_net += mid + hs
                exit_fees += fee_leg
            else:
                # Leave near-worthless protective long wings to expire unless forced.
                if not config.force_close_long_wings and mid <= wing_thresh:
                    continue
                exit_debit_mid -= mid
                exit_debit_net -= max(0.0, mid - hs)
                exit_fees += fee_leg
    else:
        if session.spot_1600 is None:
            return _skip_trade(session.day, structure, n_legs, side, short_put, long_put, short_call, long_call, "missing_1600_spot")
        spot_exit = session.spot_1600 + config.settlement_pin_shift
        for action, strike, right in legs_spec:
            val = _intrinsic(spot_exit, strike, right)
            if action == "short":
                exit_debit_mid += val
                exit_debit_net += val
            else:
                exit_debit_mid -= val
                exit_debit_net -= val

    total_fees = entry_fees + exit_fees
    pnl_per_spread = (entry_credit_net - exit_debit_net) * 100.0 - total_fees
    # Keep genuine exit slippage losses intact without clamping.
    pnl_sized = pnl_per_spread * contracts
    romr = pnl_per_spread / max_loss_per_spread

    # Containment & intraday path-breach checks
    if side == "both":
        assert short_put is not None and short_call is not None
        contained = short_put <= spot_exit <= short_call
        hi = session.high_1506_1545 if config.exit_mode == "1545_et" else session.high_1506_1600
        lo = session.low_1506_1545 if config.exit_mode == "1545_et" else session.low_1506_1600
        breached = (lo < short_put or hi > short_call) if (hi is not None and lo is not None) else None
    elif side == "put":
        assert short_put is not None
        contained = spot_exit >= short_put
        lo = session.low_1506_1545 if config.exit_mode == "1545_et" else session.low_1506_1600
        breached = (lo < short_put) if lo is not None else None
    else:
        assert short_call is not None
        contained = spot_exit <= short_call
        hi = session.high_1506_1545 if config.exit_mode == "1545_et" else session.high_1506_1600
        breached = (hi > short_call) if hi is not None else None

    return TradeResult(
        day=session.day,
        structure=structure,
        legs=n_legs,
        side=side,
        short_put=short_put,
        long_put=long_put,
        short_call=short_call,
        long_call=long_call,
        entry_credit_mid=entry_credit_mid,
        entry_credit_net=entry_credit_net,
        exit_debit_mid=exit_debit_mid,
        exit_debit_net=exit_debit_net,
        fees_per_spread=total_fees,
        pnl_per_spread=pnl_per_spread,
        max_loss_per_spread=max_loss_per_spread,
        contracts=contracts,
        pnl_sized=pnl_sized,
        romr=romr,
        contained_exit=contained,
        breached_intraday=breached,
    )


def evaluate_session_structures(session: SessionSnapshot, config: StudyConfig) -> SessionEvaluation:
    """Evaluate CHEX candidates (4-leg IC, 2-leg Defended-Wall) and matched controls on one session."""
    if config.exit_mode == "1600_et" and session.symbol == "QQQ":
        raise ValueError("1600_et cash-settlement exit is disallowed for QQQ (American physical assignment risk)")

    t_1505 = qd_years_to_1700_et(session.day, "15:05")
    t_1545 = qd_years_to_1700_et(session.day, "15:45")
    t_signal = config.signal_minutes_to_close / MINUTES_PER_YEAR
    # EM stays on the fixed 55-minute horizon (design 4.1); only the charm clock varies.
    em = expected_move_55m(session.spot_1505, session.atm_iv_1505)

    exposures = compute_strike_exposures(
        session.chain_1505,
        session.spot_1505,
        t_signal,
        exposure_base=config.exposure_base,
        sign_mode=config.sign_mode,
    )
    walls = select_chex_walls(exposures, session.spot_1505, em, config.strike_step)
    gex_dn, gex_up = select_gex_walls(exposures, session.spot_1505, em)

    cmap_1505 = _chain_map(session.chain_1505)
    cmap_1545 = _chain_map(session.chain_1545)
    avail_strikes = sorted(cmap_1505.keys())
    w = config.wing_width

    # Control A (Same-width centered on spot_1505)
    if walls.k_dn is not None and walls.k_up is not None:
        half_band = 0.5 * (walls.k_up - walls.k_dn)
        ctrl_a_dn = _nearest_strike([k for k in avail_strikes if k < session.spot_1505], session.spot_1505 - half_band, "dn")
        ctrl_a_up = _nearest_strike([k for k in avail_strikes if k > session.spot_1505], session.spot_1505 + half_band, "up")
    else:
        ctrl_a_dn, ctrl_a_up = None, None

    # Control B (0DTE IV expected move +/- 1.0 * EM_55m)
    ctrl_b_dn = _nearest_strike([k for k in avail_strikes if k < session.spot_1505], session.spot_1505 - em, "dn")
    ctrl_b_up = _nearest_strike([k for k in avail_strikes if k > session.spot_1505], session.spot_1505 + em, "up")

    # Candidate 2A defended side (same side used for matched 2-leg Controls A2, B2, C2)
    defended_side: Literal["put", "call"] = "put" if abs(walls.chex_dn) >= abs(walls.chex_up) else "call"

    trades: dict[str, TradeResult] = {}
    specs_4leg = (
        ("cand1_chex_ic", walls.k_dn, walls.k_up),
        ("ctrl_a_centered_ic", ctrl_a_dn, ctrl_a_up),
        ("ctrl_b_iv_ic", ctrl_b_dn, ctrl_b_up),
        ("ctrl_c_gex_ic", gex_dn, gex_up),
    )
    for name, k_dn, k_up in specs_4leg:
        trades[name] = _price_defined_risk_trade(
            session,
            config,
            name,
            "both",
            k_dn,
            (k_dn - w) if k_dn is not None else None,
            k_up,
            (k_up + w) if k_up is not None else None,
            cmap_1505,
            cmap_1545,
            t_1505,
            t_1545,
        )

    specs_2leg = (
        ("cand2a_defended_spread", walls.k_dn, walls.k_up),
        ("ctrl_a2_centered_spread", ctrl_a_dn, ctrl_a_up),
        ("ctrl_b2_iv_spread", ctrl_b_dn, ctrl_b_up),
        ("ctrl_c2_gex_spread", gex_dn, gex_up),
    )
    for name, k_dn, k_up in specs_2leg:
        if defended_side == "put":
            trades[name] = _price_defined_risk_trade(
                session, config, name, "put", k_dn, (k_dn - w) if k_dn is not None else None, None, None, cmap_1505, cmap_1545, t_1505, t_1545
            )
        else:
            trades[name] = _price_defined_risk_trade(
                session, config, name, "call", None, None, k_up, (k_up + w) if k_up is not None else None, cmap_1505, cmap_1545, t_1505, t_1545
            )

    # Containment & path-breach diagnostics
    has_chex = walls.k_dn is not None and walls.k_up is not None
    has_ctr = ctrl_a_dn is not None and ctrl_a_up is not None
    closed_chex_1545 = (walls.k_dn <= session.spot_1545 <= walls.k_up) if has_chex else None
    closed_chex_1600 = (walls.k_dn <= session.spot_1600 <= walls.k_up) if (has_chex and session.spot_1600 is not None) else None
    closed_ctr_1545 = (ctrl_a_dn <= session.spot_1545 <= ctrl_a_up) if has_ctr else None
    closed_ctr_1600 = (ctrl_a_dn <= session.spot_1600 <= ctrl_a_up) if (has_ctr and session.spot_1600 is not None) else None
    path_breached_1600 = (
        (session.low_1506_1600 < walls.k_dn or session.high_1506_1600 > walls.k_up)
        if (has_chex and session.low_1506_1600 is not None and session.high_1506_1600 is not None)
        else None
    )

    return SessionEvaluation(
        day=session.day,
        symbol=session.symbol,
        spot_1505=session.spot_1505,
        spot_1545=session.spot_1545,
        spot_1600=session.spot_1600,
        atm_iv_1505=session.atm_iv_1505,
        em_55m=em,
        walls=walls,
        gex_k_dn=gex_dn,
        gex_k_up=gex_up,
        trades=trades,
        path_breached_chex_1600=path_breached_1600,
        closed_inside_chex_1545=closed_chex_1545,
        closed_inside_chex_1600=closed_chex_1600,
        closed_inside_centered_1545=closed_ctr_1545,
        closed_inside_centered_1600=closed_ctr_1600,
    )


# --- Statistical aggregation & GO/NO-GO gates --------------------------------


def _percentile(values: Sequence[float], q: float) -> float:
    s = sorted(values)
    if not s:
        return 0.0
    idx = min(len(s) - 1, max(0, int(math.floor(q * (len(s) - 1)))))
    return s[idx]


def mcnemar_exact_p(b: int, c: int) -> float:
    """Exact two-sided binomial McNemar p-value for discordant pairs (b, c)."""
    n = b + c
    if n == 0:
        return 1.0
    k = min(b, c)
    tail = sum(math.comb(n, i) for i in range(k + 1)) / (2.0**n)
    return min(1.0, 2.0 * tail)


def summarize_strategy(
    evals: Sequence[SessionEvaluation],
    structure: str,
    total_calendar_sessions: int,
    bootstrap_iters: int = 5000,
    bootstrap_seed: int = 20261212,
) -> StrategySummary:
    """Summarize performance for one structure across a list of evaluated sessions."""
    trades = [e.trades[structure] for e in evals if structure in e.trades]
    traded = [t for t in trades if not t.skipped]
    skipped = [t for t in trades if t.skipped]
    reasons: dict[str, int] = {}
    for t in skipped:
        key = t.skip_reason or "unknown"
        reasons[key] = reasons.get(key, 0) + 1

    if not traded:
        return StrategySummary(
            structure=structure,
            n_sessions=len(evals),
            n_traded=0,
            n_skipped=len(skipped),
            skip_reasons=reasons,
            win_rate=None,
            containment_rate=None,
            breached_but_contained_rate=None,
            mean_credit_spread=None,
            mean_pnl_spread=None,
            mean_pnl_sized=None,
            total_pnl_sized=0.0,
            mean_romr_pct=None,
            worst_loss_sized=None,
            max_dd_sized=0.0,
            t_stat=None,
            sharpe_ann=None,
            ci_low_sized=None,
            ci_high_sized=None,
        )

    pnls_spread = [t.pnl_per_spread for t in traded]
    pnls_sized = [t.pnl_sized for t in traded]
    credits = [t.entry_credit_net * 100.0 for t in traded]
    romrs = [t.romr * 100.0 for t in traded]
    n = len(traded)
    mean_sized = sum(pnls_sized) / n
    sd_sized = statistics.stdev(pnls_sized) if n >= 2 else 0.0
    t_stat = (mean_sized / (sd_sized / math.sqrt(n))) if sd_sized > 0.0 else None
    qual_rate = n / max(1, total_calendar_sessions)
    sharpe_ann = (mean_sized / sd_sized * math.sqrt(252.0 * qual_rate)) if sd_sized > 0.0 else None
    ci_low, ci_high = bootstrap_ci(pnls_sized, resamples=bootstrap_iters, seed=bootstrap_seed) if n >= 2 else (mean_sized, mean_sized)

    cont_flags = [t.contained_exit for t in traded if t.contained_exit is not None]
    cont_rate = (sum(1 for f in cont_flags if f) / len(cont_flags)) if cont_flags else None
    breach_pairs = [(t.breached_intraday, t.contained_exit) for t in traded if t.breached_intraday is not None and t.contained_exit is not None]
    breached_total = sum(1 for b, _ in breach_pairs if b)
    breached_contained = sum(1 for b, c in breach_pairs if b and c)
    breached_but_contained = (breached_contained / breached_total) if breached_total > 0 else None

    return StrategySummary(
        structure=structure,
        n_sessions=len(evals),
        n_traded=n,
        n_skipped=len(skipped),
        skip_reasons=reasons,
        win_rate=sum(1 for p in pnls_sized if p > 0.0) / n,
        containment_rate=cont_rate,
        breached_but_contained_rate=breached_but_contained,
        mean_credit_spread=sum(credits) / n,
        mean_pnl_spread=sum(pnls_spread) / n,
        mean_pnl_sized=mean_sized,
        total_pnl_sized=sum(pnls_sized),
        mean_romr_pct=sum(romrs) / n,
        worst_loss_sized=min(pnls_sized),
        max_dd_sized=max_drawdown_usd(pnls_sized),
        t_stat=t_stat,
        sharpe_ann=sharpe_ann,
        ci_low_sized=ci_low,
        ci_high_sized=ci_high,
    )


def paired_compare(
    evals: Sequence[SessionEvaluation],
    candidate: str,
    control: str,
    bootstrap_iters: int = 5000,
    bootstrap_seed: int = 20261212,
) -> PairedComparison:
    """Paired comparison on sessions where both candidate and control executed."""
    diffs_sized: list[float] = []
    diffs_spread: list[float] = []
    cand_cont = 0
    ctrl_cont = 0
    cont_n = 0
    b_cand_only = 0
    c_ctrl_only = 0
    for e in evals:
        tc = e.trades.get(candidate)
        tk = e.trades.get(control)
        if tc is None or tk is None or tc.skipped or tk.skipped:
            continue
        diffs_sized.append(tc.pnl_sized - tk.pnl_sized)
        diffs_spread.append(tc.pnl_per_spread - tk.pnl_per_spread)
        if tc.contained_exit is not None and tk.contained_exit is not None:
            cont_n += 1
            if tc.contained_exit:
                cand_cont += 1
            if tk.contained_exit:
                ctrl_cont += 1
            if tc.contained_exit and not tk.contained_exit:
                b_cand_only += 1
            elif tk.contained_exit and not tc.contained_exit:
                c_ctrl_only += 1

    n = len(diffs_sized)
    if n == 0:
        return PairedComparison(candidate, control, 0, None, None, None, None, None, None, 0, 0, None)
    mean_sized = sum(diffs_sized) / n
    mean_spread = sum(diffs_spread) / n
    ci_lo, ci_hi = bootstrap_ci(diffs_sized, resamples=bootstrap_iters, seed=bootstrap_seed) if n >= 2 else (mean_sized, mean_sized)
    return PairedComparison(
        candidate=candidate,
        control=control,
        n_paired=n,
        ev_diff_sized=mean_sized,
        ci_low_diff=ci_lo,
        ci_high_diff=ci_hi,
        ev_diff_spread=mean_spread,
        cand_containment=(cand_cont / cont_n) if cont_n else None,
        ctrl_containment=(ctrl_cont / cont_n) if cont_n else None,
        mcnemar_b_cand_only=b_cand_only,
        mcnemar_c_ctrl_only=c_ctrl_only,
        mcnemar_p_value=mcnemar_exact_p(b_cand_only, c_ctrl_only) if cont_n else None,
    )


def filter_sessions_zero_lookahead(
    is_evals: Sequence[SessionEvaluation],
    oos_evals: Sequence[SessionEvaluation],
    filter_mode: FilterMode,
) -> tuple[list[SessionEvaluation], list[SessionEvaluation], float]:
    """Fit dimensionless concentration threshold strictly on IS and apply frozen cutoff to OOS."""
    if filter_mode == "all":
        return (
            [e for e in is_evals if e.walls.k_dn is not None and e.walls.k_up is not None],
            [e for e in oos_evals if e.walls.k_dn is not None and e.walls.k_up is not None],
            0.0,
        )
    is_base = [e for e in is_evals if e.walls.qualifies_base]
    if not is_base:
        # No IS session qualifies: no threshold can be fitted, so keep no OOS session.
        return [], [], math.inf
    q = 0.50 if filter_mode == "top50" else 0.67
    tau = _percentile([e.walls.conc_score for e in is_base], q)
    is_kept = [e for e in is_base if e.walls.conc_score >= tau]
    oos_kept = [e for e in oos_evals if e.walls.qualifies_base and e.walls.conc_score >= tau]
    return is_kept, oos_kept, tau


def evaluate_gates(
    primary_oos: StrategySummary,
    primary_is: StrategySummary,
    paired_vs_controls: dict[str, PairedComparison],
    stress_2x_oos: StrategySummary,
    exposure_oos_ev: dict[ExposureBase, float | None],
    config: StudyConfig,
) -> GateEvaluation:
    """Evaluate pre-registered Gates G1-G5 strictly (any failure => NO-GO)."""
    reasons: list[str] = []
    fmt = lambda v: "n/a" if v is None else f"${v:+.2f}"

    g1 = (
        primary_oos.n_traded >= 2
        and primary_oos.mean_pnl_sized is not None
        and primary_oos.mean_pnl_sized > 0.0
        and primary_oos.ci_low_sized is not None
        and primary_oos.ci_low_sized > 0.0
    )
    if not g1:
        reasons.append(
            f"G1 FAIL: OOS mean={fmt(primary_oos.mean_pnl_sized)}, bootstrap 95% CI low={fmt(primary_oos.ci_low_sized)}"
        )

    ctrl_keys = ("ctrl_a_centered_ic", "ctrl_b_iv_ic", "ctrl_c_gex_ic")
    beats_all = all(
        (k in paired_vs_controls and paired_vs_controls[k].ev_diff_sized is not None and paired_vs_controls[k].ev_diff_sized > 0.0)
        for k in ctrl_keys
    )
    ctrl_a = paired_vs_controls.get("ctrl_a_centered_ic")
    beats_a_ci = ctrl_a is not None and ctrl_a.n_paired >= 2 and ctrl_a.ci_low_diff is not None and ctrl_a.ci_low_diff > 0.0
    g2 = beats_all and beats_a_ci
    if not g2:
        reasons.append(
            f"G2 FAIL: beats_all_controls={beats_all}, paired CI low vs Ctrl A={fmt(ctrl_a.ci_low_diff if ctrl_a else None)}"
        )

    g3 = stress_2x_oos.mean_pnl_sized is not None and stress_2x_oos.mean_pnl_sized > 0.0
    if not g3:
        reasons.append(f"G3 FAIL: 2x stress OOS mean={fmt(stress_2x_oos.mean_pnl_sized)}")

    pos_bases = sum(1 for v in exposure_oos_ev.values() if v is not None and v > 0.0)
    comb_oos = exposure_oos_ev.get("combined")
    same_sign = (
        comb_oos is not None
        and comb_oos > 0.0
        and primary_is.mean_pnl_sized is not None
        and primary_is.mean_pnl_sized > 0.0
    )
    g4 = pos_bases >= 2 and same_sign
    if not g4:
        reasons.append(f"G4 FAIL: positive_exposure_bases={pos_bases}/3, combined_IS_OOS_both_positive={same_sign}")

    max_single_loss = config.reference_nlv * config.max_loss_pct_nlv
    max_dd_cap = config.reference_nlv * 0.10
    worst_ok = primary_oos.worst_loss_sized is None or abs(min(0.0, primary_oos.worst_loss_sized)) <= max_single_loss + 1e-6
    dd_ok = primary_oos.max_dd_sized < max_dd_cap
    g5 = worst_ok and dd_ok
    if not g5:
        reasons.append(f"G5 FAIL: worst loss={fmt(primary_oos.worst_loss_sized)}, max DD=${primary_oos.max_dd_sized:.2f}")

    verdict: Literal["GO", "NO-GO"] = "GO" if (g1 and g2 and g3 and g4 and g5) else "NO-GO"
    return GateEvaluation(g1, g2, g3, g4, g5, verdict, tuple(reasons))


def run_study(
    sessions: Sequence[SessionSnapshot],
    is_count: int,
    config: StudyConfig,
    filter_mode: FilterMode = "top50",
) -> dict[str, object]:
    """Run complete chronological IS -> OOS study with matched controls and Gates G1-G5."""
    if is_count <= 0 or is_count >= len(sessions):
        raise ValueError(f"is_count ({is_count}) must split sessions ({len(sessions)}) strictly")

    is_raw = sessions[:is_count]
    oos_raw = sessions[is_count:]

    is_evals = [evaluate_session_structures(s, config) for s in is_raw]
    oos_evals = [evaluate_session_structures(s, config) for s in oos_raw]
    is_filt, oos_filt, tau = filter_sessions_zero_lookahead(is_evals, oos_evals, filter_mode)

    all_structures = (
        "cand1_chex_ic",
        "ctrl_a_centered_ic",
        "ctrl_b_iv_ic",
        "ctrl_c_gex_ic",
        "cand2a_defended_spread",
        "ctrl_a2_centered_spread",
        "ctrl_b2_iv_spread",
        "ctrl_c2_gex_spread",
    )
    is_summaries = {
        st: summarize_strategy(is_filt, st, len(is_raw), config.bootstrap_iters, config.bootstrap_seed)
        for st in all_structures
    }
    oos_summaries = {
        st: summarize_strategy(oos_filt, st, len(oos_raw), config.bootstrap_iters, config.bootstrap_seed)
        for st in all_structures
    }

    paired_4leg = {
        ctrl: paired_compare(oos_filt, "cand1_chex_ic", ctrl, config.bootstrap_iters, config.bootstrap_seed)
        for ctrl in ("ctrl_a_centered_ic", "ctrl_b_iv_ic", "ctrl_c_gex_ic")
    }
    paired_2leg = {
        ctrl: paired_compare(oos_filt, "cand2a_defended_spread", ctrl, config.bootstrap_iters, config.bootstrap_seed)
        for ctrl in ("ctrl_a2_centered_spread", "ctrl_b2_iv_spread", "ctrl_c2_gex_spread")
    }

    # Cost stress (0x and 2x) on identical config
    cost_summaries: dict[CostLevel, StrategySummary] = {config.cost_level: oos_summaries["cand1_chex_ic"]}
    for lvl in ("0x", "1x", "2x"):
        if lvl == config.cost_level:
            continue
        cfg_c = replace(config, cost_level=lvl)
        is_c = [evaluate_session_structures(s, cfg_c) for s in is_raw]
        oos_c = [evaluate_session_structures(s, cfg_c) for s in oos_raw]
        _, oos_cf, _ = filter_sessions_zero_lookahead(is_c, oos_c, filter_mode)
        cost_summaries[lvl] = summarize_strategy(oos_cf, "cand1_chex_ic", len(oos_raw), config.bootstrap_iters, config.bootstrap_seed)

    # Exposure-base robustness (oi, volume, combined)
    exposure_oos_ev: dict[ExposureBase, float | None] = {config.exposure_base: oos_summaries["cand1_chex_ic"].mean_pnl_sized}
    exposure_summaries: dict[ExposureBase, StrategySummary] = {config.exposure_base: oos_summaries["cand1_chex_ic"]}
    combined_is_summary = is_summaries["cand1_chex_ic"]
    for base in ("oi", "volume", "combined"):
        if base == config.exposure_base:
            continue
        cfg_b = replace(config, exposure_base=base)
        is_b = [evaluate_session_structures(s, cfg_b) for s in is_raw]
        oos_b = [evaluate_session_structures(s, cfg_b) for s in oos_raw]
        is_bf, oos_bf, _ = filter_sessions_zero_lookahead(is_b, oos_b, filter_mode)
        summ = summarize_strategy(oos_bf, "cand1_chex_ic", len(oos_raw), config.bootstrap_iters, config.bootstrap_seed)
        exposure_oos_ev[base] = summ.mean_pnl_sized
        exposure_summaries[base] = summ
        if base == "combined":
            combined_is_summary = summarize_strategy(is_bf, "cand1_chex_ic", len(is_raw), config.bootstrap_iters, config.bootstrap_seed)

    gates = evaluate_gates(
        primary_oos=oos_summaries["cand1_chex_ic"],
        primary_is=combined_is_summary,
        paired_vs_controls=paired_4leg,
        stress_2x_oos=cost_summaries["2x"],
        exposure_oos_ev=exposure_oos_ev,
        config=config,
    )

    # Regime splits on OOS filtered sessions (positive vs negative 0DTE net GEX; high vs normal IV fitted on IS)
    iv_p75_is = _percentile([e.atm_iv_1505 for e in is_evals], 0.75)
    regimes = {
        "positive_gex": summarize_strategy(
            [e for e in oos_filt if e.walls.net_gex_total >= 0.0],
            "cand1_chex_ic",
            len(oos_raw),
            config.bootstrap_iters,
            config.bootstrap_seed,
        ),
        "negative_gex": summarize_strategy(
            [e for e in oos_filt if e.walls.net_gex_total < 0.0],
            "cand1_chex_ic",
            len(oos_raw),
            config.bootstrap_iters,
            config.bootstrap_seed,
        ),
        "normal_iv": summarize_strategy(
            [e for e in oos_filt if e.atm_iv_1505 <= iv_p75_is],
            "cand1_chex_ic",
            len(oos_raw),
            config.bootstrap_iters,
            config.bootstrap_seed,
        ),
        "high_iv_top25": summarize_strategy(
            [e for e in oos_filt if e.atm_iv_1505 > iv_p75_is],
            "cand1_chex_ic",
            len(oos_raw),
            config.bootstrap_iters,
            config.bootstrap_seed,
        ),
    }

    return {
        "config": config,
        "filter_mode": filter_mode,
        "is_threshold_tau": tau,
        "iv_p75_is": iv_p75_is,
        "is_total": len(is_raw),
        "oos_total": len(oos_raw),
        "is_filtered_count": len(is_filt),
        "oos_filtered_count": len(oos_filt),
        "is_summaries": is_summaries,
        "oos_summaries": oos_summaries,
        "paired_4leg": paired_4leg,
        "paired_2leg": paired_2leg,
        "cost_summaries": cost_summaries,
        "exposure_summaries": exposure_summaries,
        "regimes": regimes,
        "gates": gates,
        "oos_evals_filtered": oos_filt,
        "oos_evals_all": oos_evals,
        "is_evals_all": is_evals,
    }


__all__ = [
    "DAYS_PER_YEAR",
    "MINUTES_PER_YEAR",
    "GateEvaluation",
    "PairedComparison",
    "SessionEvaluation",
    "SessionSnapshot",
    "StrategySummary",
    "StrikeExposure",
    "StrikeQuote",
    "StudyConfig",
    "TradeResult",
    "WallSelection",
    "bs_charm_per_day",
    "bs_gamma",
    "bs_price",
    "compute_strike_exposures",
    "evaluate_gates",
    "evaluate_session_structures",
    "expected_move_55m",
    "fee_per_contract",
    "filter_sessions_zero_lookahead",
    "leg_half_spread",
    "mcnemar_exact_p",
    "norm_cdf",
    "paired_compare",
    "qd_years_to_1700_et",
    "run_study",
    "select_chex_walls",
    "select_gex_walls",
    "summarize_strategy",
]
