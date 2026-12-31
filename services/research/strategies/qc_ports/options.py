"""Black-Scholes option model and cost model of the qc-ports options runner (research only).

Model (Core 7 half-spreads and wing skew slopes calibrated from 20 trading days
of Yahoo option-chain snapshots, 2026-11-11 to 2026-12-09; ATM vol factors, term
structure and strike grid remain modeled assumptions):
- European Black-Scholes-Merton with continuous dividend yield q per symbol and
  the risk-free rate r from IRX (13-week T-bill, percent / 100). Time in
  calendar days / 365.
- ATM implied vol = factor * IV index / 100: factor 0.9 for VIX, VIX3M, VIX6M,
  VXN, VXD and RVX, 0.95 for GVZ, OVX and VXSLV (the indices sit above ATM vol
  by a variance risk premium / convexity term).
- IV term structure (two-expiry structures): the ATM vol of each index at its
  tenor (VIX 30 days, VIX3M 93 days, VIX6M 182 days); between two tenors the
  total variance ATM^2 * T is linear in T, outside them the ATM vol of the
  nearest tenor holds.
- Skew: IV(K) = ATM * max(SKEW_FLOOR, 1 + slope * x) with standardized
  moneyness x = ln(K/S) / (ATM * sqrt(T)), clamped to [-3, 3]. Each Core 7 ETF
  carries separate put (x <= 0) and call (x > 0) wing slopes in `SKEW` via
  `WingSlope`, set to the 20-day measured medians from
  `research/backtests/option-chain/calibrate.py`.
- Strike grid: step 1 when spot >= 25, else 0.5.
- Costs per leg and side: $0.65 commission per contract plus half the bid/ask
  spread, half-spread = max(0.01, pct * mid) per share (100 shares a contract).
  `HALF_SPREAD_PCT` uses the 20-day measured median quoted half-spread per ETF.
"""
from __future__ import annotations

import math
from bisect import bisect_left
from collections.abc import Sequence

__all__ = [
    "ATM_FACTOR", "COMMISSION", "DIVIDEND_YIELD", "HALF_SPREAD_PCT", "MULTIPLIER", "SKEW", "SKEW_FLOOR",
    "WingSlope", "atm_iv", "bs_delta", "bs_price", "half_spread", "intrinsic", "leg_cost", "norm_cdf", "smile_iv",
    "strike_step", "term_atm_iv",
]

MULTIPLIER = 100
COMMISSION = 0.65
MIN_HALF_SPREAD = 0.01
ATM_FACTOR = {"VIX": 0.9, "VIX3M": 0.9, "VIX6M": 0.9, "VXN": 0.9, "VXD": 0.9, "RVX": 0.9, "GVZ": 0.95, "OVX": 0.95,
              "VXSLV": 0.95}
# 20-day measured median quoted half-spread per ETF (2026-11-11 to 2026-12-09, calibrate.py).
HALF_SPREAD_PCT = {
    "SPY": 0.0045, "QQQ": 0.0048, "IWM": 0.0081, "DIA": 0.0512,
    "GLD": 0.0186, "SLV": 0.0208, "USO": 0.0552,
}
DIVIDEND_YIELD = {"SPY": 0.015, "QQQ": 0.007, "DIA": 0.018, "IWM": 0.012}
SKEW_FLOOR = 0.5
SKEW_CLAMP = 3.0


def norm_cdf(x: float) -> float:
    return 0.5 * math.erfc(-x / math.sqrt(2))


def _d1_d2(spot: float, strike: float, t: float, r: float, q: float, sigma: float) -> tuple[float, float]:
    root = sigma * math.sqrt(t)
    d1 = (math.log(spot / strike) + (r - q + 0.5 * sigma * sigma) * t) / root
    return d1, d1 - root


def _finite(**values: float) -> None:
    for name, value in values.items():
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ValueError(f"{name} must be a finite number")


class WingSlope(float):
    """Skew slope with separate call (strike > spot) and put (strike <= spot) wings."""

    call: float

    def __new__(cls, put: float, call: float | None = None) -> WingSlope:
        call_value = put if call is None else call
        _finite(put=put, call=call_value)
        value = super().__new__(cls, put)
        value.call = float(call_value)
        return value

    def __repr__(self) -> str:
        return f"WingSlope(put={float(self)!r}, call={self.call!r})"

# IV change per standardized-moneyness unit, relative to ATM: 20-day measured median
# put (x <= 0) and call (x > 0) wing slopes per ETF (2026-11-11 to 2026-12-09, calibrate.py).
SKEW: dict[str, float] = {
    "SPY": WingSlope(-0.293, -0.236),
    "QQQ": WingSlope(-0.235, -0.178),
    "DIA": WingSlope(-0.227, -0.168),
    "IWM": WingSlope(-0.232, -0.152),
    "GLD": WingSlope(-0.103, -0.001),
    "SLV": WingSlope(-0.122, 0.024),
    "USO": WingSlope(-0.044, 0.070),
}
def _check(right: str, spot: float, strike: float, sigma: float, t: float = 0.0, r: float = 0.0,
           q: float = 0.0) -> None:
    """Refuses NaN, infinities and out-of-range inputs (spot, strike, sigma > 0; t, r, q >= 0)."""
    if right not in ("call", "put"):
        raise ValueError("right must be call or put")
    _finite(spot=spot, strike=strike, sigma=sigma, t=t, r=r, q=q)
    if not (spot > 0 and strike > 0):
        raise ValueError("spot and strike must be above 0")
    if not sigma > 0:
        raise ValueError("sigma must be above 0")
    if t < 0 or r < 0 or q < 0:
        raise ValueError("t, r and q must not be negative")


def bs_price(right: str, spot: float, strike: float, t: float, r: float, q: float, sigma: float) -> float:
    """Black-Scholes-Merton price per share, never below 0; intrinsic value at t = 0."""
    _check(right, spot, strike, sigma, t, r, q)
    if t == 0:
        return max(0.0, spot - strike) if right == "call" else max(0.0, strike - spot)
    d1, d2 = _d1_d2(spot, strike, t, r, q, sigma)
    growth, discount = math.exp(-q * t), math.exp(-r * t)
    if right == "call":
        price = spot * growth * norm_cdf(d1) - strike * discount * norm_cdf(d2)
    else:
        price = strike * discount * norm_cdf(-d2) - spot * growth * norm_cdf(-d1)
    return max(0.0, price)  # far out of the money the rounding of the two terms can leave a tiny negative number


def bs_delta(right: str, spot: float, strike: float, t: float, r: float, q: float, sigma: float) -> float:
    """Spot delta (call in [0, 1], put in [-1, 0])."""
    _check(right, spot, strike, sigma, t, r, q)
    if t == 0:
        if right == "call":
            return 1.0 if spot > strike else 0.0
        return -1.0 if spot < strike else 0.0
    d1, _ = _d1_d2(spot, strike, t, r, q, sigma)
    growth = math.exp(-q * t)
    return growth * norm_cdf(d1) if right == "call" else -growth * norm_cdf(-d1)


def atm_iv(index_id: str, level: float) -> float:
    """ATM implied vol (fraction) from an IV index level in percent."""
    if index_id not in ATM_FACTOR:
        raise ValueError(f"No ATM factor for {index_id}")
    _finite(level=level)
    if not level > 0:
        raise ValueError("IV index level must be above 0")
    return ATM_FACTOR[index_id] * level / 100


def smile_iv(atm: float, spot: float, strike: float, t: float, slope: float) -> float:
    """IV at `strike`: ATM scaled by the linear skew in standardized moneyness (floored, clamped)."""
    _finite(atm=atm, spot=spot, strike=strike, t=t)
    effective = getattr(slope, "call", slope) if strike > spot else slope
    _finite(slope=effective)
    if not atm > 0:
        raise ValueError("ATM IV must be above 0")
    if t <= 0 or effective == 0:
        return atm
    x = math.log(strike / spot) / (atm * math.sqrt(t))
    x = max(-SKEW_CLAMP, min(SKEW_CLAMP, x))
    return atm * max(SKEW_FLOOR, 1 + effective * x)


def term_atm_iv(points: Sequence[tuple[float, float]], days: float) -> float:
    """ATM IV at `days` to expiry from (tenor days, ATM IV) points: linear in total variance between two tenors,
    the ATM IV of the nearest tenor outside them, and the ATM IV of a tenor exactly at its tenor days. The total
    variance is a weighted sum of two terms that are not negative, so it does not cancel to 0 when the far ATM IV
    is far below the near one."""
    if not points:
        raise ValueError("an IV term needs at least one point")
    for tenor, atm in points:
        _finite(tenor=tenor, atm=atm)
        if not (tenor > 0 and atm > 0):
            raise ValueError("IV term tenors and ATM IVs must be above 0")
    _finite(days=days)
    ordered = sorted(points)
    if len({tenor for tenor, _ in ordered}) != len(ordered):
        raise ValueError("IV term tenors must differ")
    if days <= ordered[0][0]:
        return ordered[0][1]
    if days >= ordered[-1][0]:
        return ordered[-1][1]
    tenors = [tenor for tenor, _ in ordered]
    above = bisect_left(tenors, days)
    if tenors[above] == days:
        return ordered[above][1]
    (t1, v1), (t2, v2) = ordered[above - 1], ordered[above]
    total = (v1 * v1 * t1 * (t2 - days) + v2 * v2 * t2 * (days - t1)) / (t2 - t1)
    return math.sqrt(total / days)


def intrinsic(right: str, spot: float, strike: float) -> float:
    """Exercise value per share."""
    return max(0.0, spot - strike) if right == "call" else max(0.0, strike - spot)


def strike_step(spot: float) -> float:
    return 1.0 if spot >= 25 else 0.5


def half_spread(symbol: str, mid: float) -> float:
    """Half the bid/ask spread per share of one option at `mid`."""
    if symbol not in HALF_SPREAD_PCT:
        raise ValueError(f"No spread model for {symbol}")
    _finite(mid=mid)
    if mid < 0:
        raise ValueError("mid must not be negative")
    return max(MIN_HALF_SPREAD, HALF_SPREAD_PCT[symbol] * mid)


def leg_cost(symbol: str, mid: float) -> float:
    """Cost in $ per contract of trading one leg once: commission + half-spread * 100."""
    return COMMISSION + MULTIPLIER * half_spread(symbol, mid)
