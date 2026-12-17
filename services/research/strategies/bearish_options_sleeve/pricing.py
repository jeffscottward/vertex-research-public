"""Defined-risk vertical option pricing, owner exit rule, cost stress, and heat caps (research only).

Composes directly with `qc_ports.options`, `qc_ports.book` (`PricedTrade`, `instrument_value`,
`day_left`), and `qc_ports.calendar.TradingCalendar` without mutating any global module constants.
"""
from __future__ import annotations

import dataclasses
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta

from strategies.qc_ports import options as om
from strategies.qc_ports.book import DAYS_PER_YEAR, MAX_LOSS_PCT_CAP, PricedTrade, instrument_value
from strategies.qc_ports.calendar import TradingCalendar, day_left, expirations_after, parse
from strategies.qc_ports.data import IV_INDEX, Market

__all__ = [
    "ALLOWED_STRUCTURES",
    "CostModel",
    "VerticalSpec",
    "apply_portfolio_heat_cap",
    "choose_expiry_bounded",
    "choose_two_delta_strikes",
    "pin_risk_expiry_close_fee",
    "price_vertical_series",
    "trading_days_to_expiry",
]

ALLOWED_STRUCTURES = frozenset({"putDebitVertical", "callCreditVertical", "callDebitVertical"})
STRUCTURE_META: dict[str, tuple[str, str]] = {
    "putDebitVertical": ("put", "debit"),
    "callCreditVertical": ("call", "credit"),
    "callDebitVertical": ("call", "debit"),
}
PIN_RISK_BAND = 0.01
OWNER_LOSER_TRADING_DAYS = 3
EQUITY_CLUSTER = frozenset({"SPY", "QQQ"})
TERM_VIX_DAYS = 30.0
TERM_VIX3M_DAYS = 93.0


@dataclass(frozen=True)
class CostModel:
    """Transaction-cost parameters for per-leg spreads and commissions.

    - `cost_scale`: scales half-spread pct, `MIN_HALF_SPREAD`, and `COMMISSION` uniformly
      (mutually exclusive with `override_half_spread`).
    - `override_half_spread`: replaces `HALF_SPREAD_PCT[symbol]` with a fixed fraction (e.g., `0.167`)
      for thin-ETF counterfactual stress.
    - `vol_scale_floor`: optional VIX reference level (e.g. `20.0`); when set, scales half-spread
      pct and `MIN_HALF_SPREAD` by `max(1.0, vix / vol_scale_floor)` on each bar.
    """

    cost_scale: float = 1.0
    override_half_spread: float | None = None
    vol_scale_floor: float | None = None

    def __post_init__(self) -> None:
        if not (math.isfinite(self.cost_scale) and self.cost_scale >= 0.0):
            raise ValueError("cost_scale must be finite and >= 0")
        if self.override_half_spread is not None:
            if not (math.isfinite(self.override_half_spread) and 0.0 <= self.override_half_spread <= 1.0):
                raise ValueError("override_half_spread must be in [0, 1]")
            if self.cost_scale != 1.0:
                raise ValueError("override_half_spread and cost_scale != 1.0 are mutually exclusive")
        if self.vol_scale_floor is not None:
            if not (math.isfinite(self.vol_scale_floor) and self.vol_scale_floor > 0.0):
                raise ValueError("vol_scale_floor must be > 0")

    def effective_spread_scale(self, vix_level: float | None = None) -> float:
        base = self.cost_scale
        if self.vol_scale_floor is not None and vix_level is not None and math.isfinite(vix_level) and vix_level > 0:
            base *= max(1.0, vix_level / self.vol_scale_floor)
        return base

    def half_spread(self, symbol: str, mid: float, *, vix_level: float | None = None) -> float:
        if not (math.isfinite(mid) and mid >= 0.0):
            raise ValueError("mid must be finite and >= 0")
        if self.override_half_spread is not None:
            pct = self.override_half_spread
            floor = om.MIN_HALF_SPREAD
            if self.vol_scale_floor is not None and vix_level is not None and math.isfinite(vix_level) and vix_level > 0:
                mult = max(1.0, vix_level / self.vol_scale_floor)
                pct *= mult
                floor *= mult
            return max(floor, pct * mid)
        if symbol not in om.HALF_SPREAD_PCT:
            raise ValueError(f"No measured spread model for {symbol}")
        scale = self.effective_spread_scale(vix_level)
        if scale == 0.0:
            return 0.0
        return max(om.MIN_HALF_SPREAD * scale, om.HALF_SPREAD_PCT[symbol] * scale * mid)

    def leg_cost(self, symbol: str, mid: float, *, vix_level: float | None = None) -> float:
        commission = om.COMMISSION * self.cost_scale
        return commission + om.MULTIPLIER * self.half_spread(symbol, mid, vix_level=vix_level)

    def worst_exit_cost(self, symbol: str, width: float, *, vix_level: float | None = None) -> float:
        return round(2.0 * self.leg_cost(symbol, width, vix_level=vix_level), 2)


@dataclass(frozen=True)
class VerticalSpec:
    """Contract and exit specification for one defined-risk two-leg vertical."""

    structure: str
    dte_target: int
    dte_min: int
    dte_max: int
    long_delta: float
    short_delta: float
    max_loss_pct: float = MAX_LOSS_PCT_CAP
    max_debit_pct_width: float | None = None
    min_credit_pct_width: float | None = None
    profit_take_max_gain_pct: float | None = None
    long_delta_window: tuple[float, float] | None = None
    short_delta_window: tuple[float, float] | None = None
    require_net_positive_credit: bool = True

    def __post_init__(self) -> None:
        if self.structure not in ALLOWED_STRUCTURES:
            raise ValueError(f"Structure {self.structure!r} is not an allowed defined-risk vertical")
        if not (1 <= self.dte_min <= self.dte_target <= self.dte_max):
            raise ValueError("Require 1 <= dte_min <= dte_target <= dte_max")
        if not (0.0 < self.max_loss_pct <= MAX_LOSS_PCT_CAP):
            raise ValueError(f"max_loss_pct must be in (0, {MAX_LOSS_PCT_CAP}]")
        if self.profit_take_max_gain_pct is not None and not (0.0 < self.profit_take_max_gain_pct < 1.0):
            raise ValueError("profit_take_max_gain_pct must be in (0, 1)")

    @property
    def right(self) -> str:
        return STRUCTURE_META[self.structure][0]

    @property
    def kind(self) -> str:
        return STRUCTURE_META[self.structure][1]


@dataclass(frozen=True)
class _Pricing:
    spot: float
    t: float
    r: float
    q: float
    atm: float
    slope: float

    def iv(self, strike: float) -> float:
        return om.smile_iv(self.atm, self.spot, strike, self.t, self.slope)

    def price(self, right: str, strike: float) -> float:
        return om.bs_price(right, self.spot, strike, self.t, self.r, self.q, self.iv(strike))

    def delta(self, right: str, strike: float) -> float:
        return om.bs_delta(right, self.spot, strike, self.t, self.r, self.q, self.iv(strike))


def trading_days_to_expiry(calendar: TradingCalendar, day: date, expiry: date) -> int:
    """Exact count of NYSE trading days strictly after `day` and on or before `expiry`."""
    if day >= expiry:
        return 0
    count = 0
    cursor = day + timedelta(days=1)
    while cursor <= expiry:
        if calendar.is_trading_day(cursor):
            count += 1
        cursor += timedelta(days=1)
    return count


def choose_expiry_bounded(
    entry: str | date,
    dte_target: int,
    dte_min: int,
    dte_max: int,
    calendar: TradingCalendar | None = None,
) -> date | None:
    """Monthly expiration inside `[dte_min, dte_max]` nearest `dte_target` (tie -> shorter DTE)."""
    entry_day = parse(entry)
    candidates = [
        exp
        for exp in expirations_after(entry_day, dte_max // 28 + 2, calendar)
        if dte_min <= (exp - entry_day).days <= dte_max
    ]
    if not candidates:
        return None
    return min(candidates, key=lambda exp: (abs((exp - entry_day).days - dte_target), (exp - entry_day).days))


def _pick_delta_strike(
    pricing: _Pricing,
    right: str,
    target_abs_delta: float,
    step: float,
    window: tuple[float, float] | None = None,
) -> float | None:
    low = max(step, round(pricing.spot * 0.30 / step) * step)
    high = max(low + step, round(pricing.spot * 2.20 / step) * step)
    best: tuple[float, float, float] | None = None
    k = low
    while k <= high + 1e-9:
        strike = round(k, 6)
        abs_d = abs(pricing.delta(right, strike))
        if window is None or (window[0] <= abs_d <= window[1]):
            key = (abs(abs_d - target_abs_delta), abs(strike - pricing.spot), strike)
            if best is None or key < best:
                best = key
        k += step
    return None if best is None else best[2]


def choose_two_delta_strikes(
    right: str,
    kind: str,
    spot: float,
    t: float,
    r: float,
    q: float,
    atm: float,
    slope: float,
    long_delta: float,
    short_delta: float,
    *,
    long_window: tuple[float, float] | None = None,
    short_window: tuple[float, float] | None = None,
) -> tuple[float, float, float] | None:
    """Select `(long_strike, short_strike, width)` by two-delta targeting on the strike grid.

    Returns `None` if either leg fails its optional delta window or strikes collide/invert (`width <= 0`).
    """
    if not (t > 0 and spot > 0 and atm > 0):
        return None
    step = om.strike_step(spot)
    pricing = _Pricing(spot, t, r, q, atm, slope)
    long_strike = _pick_delta_strike(pricing, right, long_delta, step, long_window)
    short_strike = _pick_delta_strike(pricing, right, short_delta, step, short_window)
    if long_strike is None or short_strike is None:
        return None
    if right == "put" and kind == "debit":
        if not (long_strike > short_strike):
            return None
        return long_strike, short_strike, round(long_strike - short_strike, 6)
    if right == "call" and kind == "credit":
        if not (long_strike > short_strike):
            return None
        return long_strike, short_strike, round(long_strike - short_strike, 6)
    if right == "call" and kind == "debit":
        if not (short_strike > long_strike):
            return None
        return long_strike, short_strike, round(short_strike - long_strike, 6)
    return None


def pin_risk_expiry_close_fee(
    symbol: str,
    right: str,
    long_strike: float,
    short_strike: float,
    width: float,
    spot: float,
    cost_model: CostModel,
    *,
    vix_level: float | None = None,
    pin_band: float = PIN_RISK_BAND,
) -> float:
    """Expiry-day package closing fee if any leg is ITM or within `pin_band` (1.0%) of strike.

    Returns `$0.0` when both legs are OTM outside the pin-risk band.
    """
    strikes = (long_strike, short_strike)
    intrinsics = [om.intrinsic(right, spot, strike) for strike in strikes]
    near_pin = any(abs(spot - strike) / strike <= pin_band for strike in strikes)
    if not (any(v > 0.0 for v in intrinsics) or near_pin):
        return 0.0
    raw_fee = round(sum(cost_model.leg_cost(symbol, v, vix_level=vix_level) for v in intrinsics), 2)
    return min(raw_fee, cost_model.worst_exit_cost(symbol, width, vix_level=vix_level))


def _atm_iv_for_bar(
    symbol: str,
    iv_level: float,
    days_left: float,
    vix3m_level: float | None,
) -> float:
    index_id = IV_INDEX[symbol]
    atm_near = om.atm_iv(index_id, iv_level)
    if symbol == "SPY" and vix3m_level is not None and math.isfinite(vix3m_level) and vix3m_level > 0:
        atm_far = om.atm_iv("VIX3M", vix3m_level)
        return om.term_atm_iv(((TERM_VIX_DAYS, atm_near), (TERM_VIX3M_DAYS, atm_far)), max(1.0, days_left))
    return atm_near


def _price_single_entry(
    market: Market,
    signal_index: int,
    spec: VerticalSpec,
    calendar: TradingCalendar,
    cost_model: CostModel,
    trade_id: int,
    *,
    vix3m_aligned: Sequence[float | None] | None = None,
    vix_aligned: Sequence[float | None] | None = None,
) -> tuple[PricedTrade | None, str | None]:
    last = len(market) - 1
    entry = signal_index + 1
    if entry >= last:
        return None, "no bar to enter and exit"
    iv_level = market.iv_index[entry]
    rate = market.rate[entry]
    if iv_level is None or not (math.isfinite(iv_level) and iv_level > 0):
        return None, "no IV"
    if rate is None or not (math.isfinite(rate) and rate >= 0):
        return None, "no rate"

    entry_day = parse(market.dates[entry])
    expiry = choose_expiry_bounded(entry_day, spec.dte_target, spec.dte_min, spec.dte_max, calendar)
    if expiry is None:
        return None, "no expiry in window"
    if trading_days_to_expiry(calendar, entry_day, expiry) <= OWNER_LOSER_TRADING_DAYS:
        return None, "inside owner loser-cut window at entry"

    dte = (expiry - entry_day).days + day_left(market.dates[entry])
    vix3m_now = None if vix3m_aligned is None else vix3m_aligned[entry]
    vix_now = None if vix_aligned is None else vix_aligned[entry]
    atm = _atm_iv_for_bar(market.symbol, iv_level, dte, vix3m_now)
    q = om.DIVIDEND_YIELD.get(market.symbol, 0.0)
    slope = om.SKEW[market.symbol]
    right, kind = spec.right, spec.kind

    strikes = choose_two_delta_strikes(
        right,
        kind,
        market.close[entry],
        dte / DAYS_PER_YEAR,
        rate,
        q,
        atm,
        slope,
        spec.long_delta,
        spec.short_delta,
        long_window=spec.long_delta_window,
        short_window=spec.short_delta_window,
    )
    if strikes is None:
        return None, "no eligible two-delta strikes"
    long_strike, short_strike, width = strikes

    entry_pricing = _Pricing(market.close[entry], dte / DAYS_PER_YEAR, rate, q, atm, slope)
    long_mid = entry_pricing.price(right, long_strike)
    short_mid = entry_pricing.price(right, short_strike)
    entry_price = instrument_value(kind, long_mid, short_mid, width)
    entry_fee = round(
        cost_model.leg_cost(market.symbol, long_mid, vix_level=vix_now)
        + cost_model.leg_cost(market.symbol, short_mid, vix_level=vix_now),
        2,
    )
    worst_exit = cost_model.worst_exit_cost(market.symbol, width, vix_level=vix_now)
    premium_per_share = abs(long_mid - short_mid)
    credit_dollars = round(width * om.MULTIPLIER - entry_price, 2)

    if kind == "debit":
        if entry_price <= 0:
            return None, "zero debit"
        if spec.max_debit_pct_width is not None and (long_mid - short_mid) > spec.max_debit_pct_width * width + 1e-9:
            return None, "debit exceeds width ceiling"
        max_loss = round(entry_price + entry_fee + worst_exit, 2)
    else:
        if credit_dollars <= 0:
            return None, "zero credit"
        if spec.min_credit_pct_width is not None and (short_mid - long_mid) < spec.min_credit_pct_width * width - 1e-9:
            return None, "credit below width floor"
        if spec.require_net_positive_credit and (credit_dollars - entry_fee - worst_exit) <= 0:
            return None, "credit does not cover round-trip costs"
        # Bound BOTH collateral max loss and credit premium <= 2% NLV (Rule #2 + Rule #3)
        collateral_max_loss = round(entry_price + entry_fee + worst_exit, 2)
        premium_bound = round(credit_dollars + entry_fee + worst_exit, 2)
        max_loss = max(collateral_max_loss, premium_bound)

    gross_max_gain = round(width * om.MULTIPLIER - entry_price, 2)
    marks: list[tuple[str, float]] = [(market.dates[entry], entry_price)]
    stale = 0
    loser_cut_checked = False

    for bar in range(entry + 1, last + 1):
        bar_day = parse(market.dates[bar])
        if market.iv_index[bar] is not None:
            iv_level = market.iv_index[bar]
        if market.rate[bar] is not None:
            rate = market.rate[bar]
        cur_iv = iv_level
        cur_rate = rate
        stale += market.iv_index[bar] is None or market.rate[bar] is None
        days_left = (expiry - bar_day).days + day_left(market.dates[bar])
        cur_vix3m = None if vix3m_aligned is None else vix3m_aligned[bar]
        cur_vix = None if vix_aligned is None else vix_aligned[bar]
        cur_atm = _atm_iv_for_bar(market.symbol, cur_iv, max(0.0, days_left), cur_vix3m)
        pricing = _Pricing(market.close[bar], max(0.0, days_left) / DAYS_PER_YEAR, cur_rate, q, cur_atm, slope)
        l_mid = pricing.price(right, long_strike)
        s_mid = pricing.price(right, short_strike)
        value = instrument_value(kind, l_mid, s_mid, width)
        marks.append((market.dates[bar], value))

        bar_worst_exit = cost_model.worst_exit_cost(market.symbol, width, vix_level=cur_vix)
        early_fee = min(
            round(
                cost_model.leg_cost(market.symbol, l_mid, vix_level=cur_vix)
                + cost_model.leg_cost(market.symbol, s_mid, vix_level=cur_vix),
                2,
            ),
            bar_worst_exit,
        )

        # Precedence: expiry > stale-iv > ownerLoserCut > profitTake > end
        reason: str | None = None
        exit_fee = early_fee
        if days_left <= 0:
            reason = "expiry"
            exit_fee = pin_risk_expiry_close_fee(
                market.symbol,
                right,
                long_strike,
                short_strike,
                width,
                market.close[bar],
                cost_model,
                vix_level=cur_vix,
            )
        elif market.iv_index[bar] is None:
            reason = "stale-iv"
        else:
            td_left = trading_days_to_expiry(calendar, bar_day, expiry)
            if not loser_cut_checked and td_left <= OWNER_LOSER_TRADING_DAYS:
                loser_cut_checked = True
                net_pnl = value - entry_price - entry_fee - early_fee
                if net_pnl < 0.0:
                    reason = "ownerLoserCut"
            if reason is None and spec.profit_take_max_gain_pct is not None and gross_max_gain > 0:
                net_pnl = value - entry_price - entry_fee - early_fee
                if net_pnl >= spec.profit_take_max_gain_pct * gross_max_gain:
                    reason = "profitTake"
            if reason is None and bar == last:
                reason = "end"

        if reason is not None:
            trade = PricedTrade(
                trade_id=trade_id,
                symbol=market.symbol,
                structure=spec.structure,
                expiry=expiry.isoformat(),
                long_strike=long_strike,
                short_strike=short_strike,
                width=width,
                entry_index=entry,
                exit_index=bar,
                entry_date=market.dates[entry],
                exit_date=market.dates[bar],
                entry_price=entry_price,
                exit_price=value,
                entry_fee=entry_fee,
                exit_fee=exit_fee,
                max_loss=max_loss,
                max_loss_pct=spec.max_loss_pct,
                premium=premium_per_share,
                exit_reason=reason,
                marks=tuple(marks),
                stale_days=stale,
            )
            return trade, None
    raise AssertionError("unreachable: final bar always exits")


def price_vertical_series(
    market: Market,
    signal_specs: Sequence[VerticalSpec | None],
    *,
    start_date: str,
    cost_model: CostModel = CostModel(),
    vix3m_aligned: Sequence[float | None] | None = None,
    vix_aligned: Sequence[float | None] | None = None,
    calendar: TradingCalendar | None = None,
) -> tuple[list[PricedTrade], list[dict]]:
    """Build single-slot non-overlapping priced vertical trades for one symbol from `start_date`.

    A symbol slot frees immediately on `exit_date`, so a signal at `bar >= exit_index` enters
    at `bar + 1` (strictly after exit).
    """
    if len(signal_specs) != len(market):
        raise ValueError("signal_specs must match market length")
    cal = calendar or TradingCalendar(market.dates)
    trades: list[PricedTrade] = []
    skips: list[dict] = []
    next_allowed_signal_index = 0
    trade_id = 1

    for i, spec in enumerate(signal_specs):
        if spec is None:
            continue
        if i < next_allowed_signal_index:
            continue
        if i + 1 >= len(market) or market.dates[i + 1] < start_date:
            continue
        trade, reason = _price_single_entry(
            market,
            i,
            spec,
            cal,
            cost_model,
            trade_id,
            vix3m_aligned=vix3m_aligned,
            vix_aligned=vix_aligned,
        )
        if trade is None:
            skips.append({"symbol": market.symbol, "signalDate": market.dates[i], "reason": reason})
            continue
        trades.append(trade)
        trade_id += 1
        # Slot frees on trade.exit_index close -> next signal may fire on exit_index (enters exit_index + 1)
        next_allowed_signal_index = trade.exit_index
    return trades, skips


def apply_portfolio_heat_cap(
    trades_by_symbol: Mapping[str, Sequence[PricedTrade]],
    *,
    symbol_priority: Sequence[str],
    vix_ratio_by_date: Mapping[str, float | None],
    normal_heat_cap_pct: float = 4.0,
    stressed_heat_cap_pct: float = 4.0,
    equity_cluster_cap_pct: float = 4.0,
) -> tuple[tuple[PricedTrade, ...], dict[str, int]]:
    """Combine per-symbol trade lists with strict single-slot, equity-cluster, and stressed heat caps.

    Processes entries in `(entry_date, symbol_priority_rank, trade_id)` order. Exits on `entry_date`
    free risk before new entries on `entry_date` (matching `ledger.run_ledger` ordering).
    """
    rank = {sym: idx for idx, sym in enumerate(symbol_priority)}
    queue = sorted(
        (
            (t.entry_date, rank.get(sym, len(rank)), t.trade_id, sym, t)
            for sym, items in trades_by_symbol.items()
            for t in items
        ),
        key=lambda item: item[:3],
    )
    open_trades: list[PricedTrade] = []
    accepted: list[PricedTrade] = []
    refused: dict[str, int] = {}
    slack = 1e-9

    for entry_date, _r, _tid, sym, trade in queue:
        open_trades = [t for t in open_trades if t.exit_date > entry_date]
        if any(t.symbol == sym for t in open_trades):
            refused["slotOccupied"] = refused.get("slotOccupied", 0) + 1
            continue
        if sym in EQUITY_CLUSTER:
            cluster_risk = sum(t.max_loss_pct for t in open_trades if t.symbol in EQUITY_CLUSTER)
            if cluster_risk + trade.max_loss_pct > equity_cluster_cap_pct + slack:
                refused["equityClusterCap"] = refused.get("equityClusterCap", 0) + 1
                continue
        ratio = vix_ratio_by_date.get(entry_date)
        stressed = ratio is None or not math.isfinite(ratio) or ratio >= 1.0
        heat_limit = stressed_heat_cap_pct if stressed else normal_heat_cap_pct
        total_risk = sum(t.max_loss_pct for t in open_trades)
        if total_risk + trade.max_loss_pct > heat_limit + slack:
            refused["stressedHeatCap" if stressed else "totalHeatCap"] = (
                refused.get("stressedHeatCap" if stressed else "totalHeatCap", 0) + 1
            )
            continue
        assigned = dataclasses.replace(trade, trade_id=len(accepted) + 1)
        accepted.append(assigned)
        open_trades.append(assigned)

    return tuple(accepted), refused
