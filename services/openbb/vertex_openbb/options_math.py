"""Option chain summaries for openbb_option_iv_daily / openbb_option_iv_term (pure functions).

Inputs are Cboe delayed-quote contracts: OCC symbol, implied volatility (decimal), delta, gamma
(per 1 point of the underlying), open interest and volume.

- ATM IV per expiration: mean of call and put IV at the strike nearest spot that has both
  (else the nearest strike with any IV). Expirations on the snapshot date (0 DTE) are excluded.
- 30-day constant-maturity IV: linear interpolation of total variance (iv^2 * t) between the two
  expirations that bracket 30 calendar days; flat beyond the listed range. Expirations with
  dte < 1 are left out of the interpolation.
- 25-delta IV: per expiration, linear interpolation of IV in delta at +0.25 (calls) and -0.25
  (puts), then the same 30-day variance interpolation.
- Net GEX: sum of gamma * OI * 100 * S^2 * 0.01 (dollars per 1% move), calls positive, puts
  negative.
- Gamma flip (zero gamma): the spot level where total dealer net GEX, re-priced at that spot with
  each contract's own IV and days to expiry (Black-Scholes-Merton, RISK_FREE_RATE, no dividend),
  changes sign. The sweep covers spot x (1 +/- FLIP_RANGE) in FLIP_STEPS steps; the crossing is
  interpolated linearly and the one nearest spot wins. Null when the profile has no sign change
  in the range or no contract has an IV. Dealer sign: long calls, short puts.
- Call wall / put wall: strike with the largest call / put gamma * OI.
"""

from __future__ import annotations

import math
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from typing import Any

from .values import count, num

OCC = re.compile(r"^([A-Z]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$")
TARGET_DAYS = 30
TARGET_DELTA = 0.25
# Fixed rate assumption of the greeks below; the same value as OPTIONS_CHAIN_RISK_FREE_RATE in
# packages/api/src/options-chain-merge.ts (the portal's optionsChain greeks).
RISK_FREE_RATE = 0.04
# Flip sweep: spot x (1 +/- FLIP_RANGE) in FLIP_STEPS steps (design doc gamma-flip-sources).
FLIP_RANGE = 0.15
FLIP_STEPS = 120


@dataclass(frozen=True)
class Contract:
    expiration: date
    strike: float
    is_call: bool
    iv: float | None
    delta: float | None
    gamma: float | None
    open_interest: int
    volume: int
    option_price: float | None = None

    def lambda_at(self, spot: float | None) -> float | None:
        """Options Lambda (elasticity/omega): delta * (spot / option_price), None when price <= 0 or missing."""
        return option_lambda(self.delta, spot, self.option_price)


def option_mark_price(bid: float | None, ask: float | None, last: float | None = None) -> float | None:
    """Mid of bid and ask when both are finite/non-negative with positive average, else positive last, else None."""
    if (
        bid is not None
        and ask is not None
        and math.isfinite(bid)
        and math.isfinite(ask)
        and bid >= 0
        and ask >= 0
    ):
        mid = (bid + ask) / 2
        if math.isfinite(mid) and mid > 0:
            return mid
    if last is not None and math.isfinite(last) and last > 0:
        return last
    return None


def option_lambda(delta: float | None, spot: float | None, option_price: float | None) -> float | None:
    """Options Lambda (elasticity/omega): delta * (spot / option_price), % option move per 1% spot move.

    Returns None when any input is None/non-finite or when spot <= 0 or option_price <= 0.
    """
    if (
        delta is None
        or spot is None
        or option_price is None
        or not math.isfinite(delta)
        or not math.isfinite(spot)
        or not math.isfinite(option_price)
        or spot <= 0
        or option_price <= 0
    ):
        return None
    value = (delta * spot) / option_price
    return value if math.isfinite(value) else None


def parse_contracts(options: list[dict[str, Any]], as_of: date) -> tuple[list[Contract], int]:
    """Parse Cboe option rows; returns (contracts expiring on/after as_of, rows skipped)."""
    contracts: list[Contract] = []
    skipped = 0
    for option in options:
        match = OCC.fullmatch(str(option.get("option") or ""))
        if not match:
            skipped += 1
            continue
        try:
            expiration = date(2000 + int(match[2]), int(match[3]), int(match[4]))
        except ValueError:
            skipped += 1
            continue
        if expiration < as_of:
            continue
        iv = num(option.get("iv"))
        last_raw = option.get("last_trade_price") if option.get("last_trade_price") is not None else option.get("last")
        contracts.append(
            Contract(
                expiration=expiration,
                strike=int(match[6]) / 1000,
                is_call=match[5] == "C",
                iv=iv if iv is not None and iv > 0 else None,
                delta=num(option.get("delta")),
                gamma=num(option.get("gamma")),
                open_interest=count(option.get("open_interest")) or 0,
                volume=count(option.get("volume")) or 0,
                option_price=option_mark_price(num(option.get("bid")), num(option.get("ask")), num(last_raw)),
            )
        )
    return contracts, skipped


def atm(contracts: list[Contract], spot: float) -> tuple[float | None, float | None]:
    """(ATM strike, ATM IV) of one expiration."""
    if not contracts:
        return None, None
    by_strike: dict[float, dict[bool, float]] = defaultdict(dict)
    for c in contracts:
        if c.iv is not None:
            by_strike[c.strike][c.is_call] = c.iv
    both = [k for k, sides in by_strike.items() if len(sides) == 2]
    if both:
        strike = min(both, key=lambda k: (abs(k - spot), k))
        return strike, (by_strike[strike][True] + by_strike[strike][False]) / 2
    if by_strike:
        strike = min(by_strike, key=lambda k: (abs(k - spot), k))
        sides = by_strike[strike]
        return strike, sum(sides.values()) / len(sides)
    strike = min({c.strike for c in contracts}, key=lambda k: (abs(k - spot), k))
    return strike, None


def iv_at_delta(contracts: list[Contract], target: float) -> float | None:
    """IV at `target` delta by linear interpolation in delta (None outside the quoted deltas)."""
    points = sorted(
        (c.delta, c.iv)
        for c in contracts
        if c.delta is not None and c.iv is not None and (0 < c.delta < 1 if target > 0 else -1 < c.delta < 0)
    )
    if not points:
        return None
    for d, iv in points:
        if d == target:
            return iv
    below = [p for p in points if p[0] < target]
    above = [p for p in points if p[0] > target]
    if not below or not above:
        return None
    (d1, iv1), (d2, iv2) = below[-1], above[0]
    return iv1 + (iv2 - iv1) * (target - d1) / (d2 - d1)


def constant_maturity(points: list[tuple[int, float | None]], target: int = TARGET_DAYS) -> float | None:
    """Variance-interpolated IV at `target` days from (dte, iv) points; flat outside the range."""
    clean = sorted((t, iv) for t, iv in points if t >= 1 and iv is not None and iv > 0)
    if not clean:
        return None
    for t, iv in clean:
        if t == target:
            return iv
    lower = [p for p in clean if p[0] < target]
    upper = [p for p in clean if p[0] > target]
    if not lower:
        return upper[0][1]
    if not upper:
        return lower[-1][1]
    (t1, iv1), (t2, iv2) = lower[-1], upper[0]
    w1, w2 = iv1 * iv1 * t1, iv2 * iv2 * t2
    w = w1 + (w2 - w1) * (target - t1) / (t2 - t1)
    if w <= 0:
        return None
    return math.sqrt(w / target)


def gex(contract: Contract, spot: float) -> float:
    if contract.gamma is None or contract.open_interest == 0:
        return 0.0
    value = contract.gamma * contract.open_interest * 100 * spot * spot * 0.01
    return value if contract.is_call else -value


def gamma_flip(contracts: list[Contract], as_of: date, spot: float) -> float | None:
    """Spot level where re-priced total net GEX changes sign, nearest spot (see module doc)."""
    priced = [
        (c, (c.expiration - as_of).days / 365)
        for c in contracts
        if c.iv is not None and c.iv > 0 and c.open_interest > 0 and c.expiration > as_of
    ]
    if not priced or not math.isfinite(spot) or spot <= 0:
        return None
    low = spot * (1 - FLIP_RANGE)
    step = spot * 2 * FLIP_RANGE / FLIP_STEPS
    best: float | None = None
    previous: tuple[float, float] | None = None  # last trial spot with a non-zero total
    for index in range(FLIP_STEPS + 1):
        at = low + step * index
        total = 0.0
        for c, years in priced:
            _, gamma = bsm_delta_gamma(at, c.strike, years, c.iv or 0.0, RISK_FREE_RATE, 0.0, c.is_call)
            value = (gamma or 0.0) * c.open_interest * 100 * at * at * 0.01
            total += value if c.is_call else -value
        if total == 0:
            continue
        crossing: float | None = None
        if previous is not None and (previous[1] < 0 < total or previous[1] > 0 > total):
            # Neighbouring samples interpolate; across exact-zero samples the crossing is the
            # first zero sample after `previous`.
            gap = at - previous[0]
            crossing = previous[0] + (gap * previous[1] / (previous[1] - total) if gap <= step * 1.5 else step)
        if crossing is not None and (best is None or abs(crossing - spot) < abs(best - spot)):
            best = crossing
        previous = (at, total)
    return best


def wall(per_strike: dict[float, float]) -> float | None:
    positive = {k: v for k, v in per_strike.items() if v > 0}
    if not positive:
        return None
    return max(positive, key=lambda k: (positive[k], -k))


def summarize(underlying: str, as_of: date, spot: float, contracts: list[Contract]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Return (option_iv_daily row, option_iv_term rows) for one underlying snapshot.

    Contracts expiring on as_of itself (0 DTE) are left out of every figure: their gamma is about to
    vanish and dominates GEX, walls and the flip on expiration day; they get no term row.
    """
    contracts = [c for c in contracts if c.expiration > as_of]
    by_expiration: dict[date, list[Contract]] = defaultdict(list)
    for c in contracts:
        by_expiration[c.expiration].append(c)

    term_rows: list[dict[str, Any]] = []
    atm_points: list[tuple[int, float | None]] = []
    call_points: list[tuple[int, float | None]] = []
    put_points: list[tuple[int, float | None]] = []
    for expiration in sorted(by_expiration):
        chain = by_expiration[expiration]
        dte = (expiration - as_of).days
        strike, iv = atm(chain, spot)
        atm_points.append((dte, iv))
        call_points.append((dte, iv_at_delta([c for c in chain if c.is_call], TARGET_DELTA)))
        put_points.append((dte, iv_at_delta([c for c in chain if not c.is_call], -TARGET_DELTA)))
        term_rows.append(
            {
                "asOf": as_of.isoformat(),
                "atmIv": _r(iv, 6),
                "atmStrike": _r(strike, 4),
                "callOi": sum(c.open_interest for c in chain if c.is_call),
                "callVolume": sum(c.volume for c in chain if c.is_call),
                "dte": dte,
                "expiration": expiration.isoformat(),
                "putOi": sum(c.open_interest for c in chain if not c.is_call),
                "putVolume": sum(c.volume for c in chain if not c.is_call),
                "underlying": underlying,
            }
        )

    net_by_strike: dict[float, float] = defaultdict(float)
    call_gamma_oi: dict[float, float] = defaultdict(float)
    put_gamma_oi: dict[float, float] = defaultdict(float)
    has_gamma = False
    for c in contracts:
        if c.gamma is None:
            continue
        has_gamma = True
        net_by_strike[c.strike] += gex(c, spot)
        weight = c.gamma * c.open_interest
        if c.is_call:
            call_gamma_oi[c.strike] += weight
        else:
            put_gamma_oi[c.strike] += weight

    daily = {
        "asOf": as_of.isoformat(),
        "atmIv30d": _r(constant_maturity(atm_points), 6),
        "callIv25d30d": _r(constant_maturity(call_points), 6),
        "callOi": sum(c.open_interest for c in contracts if c.is_call),
        "callVolume": sum(c.volume for c in contracts if c.is_call),
        "callWall": _r(wall(call_gamma_oi), 4),
        "contracts": len(contracts),
        "gammaFlip": _r(gamma_flip(contracts, as_of, spot), 4),
        "netGex": _r(sum(net_by_strike.values()), 2) if has_gamma else None,
        "putIv25d30d": _r(constant_maturity(put_points), 6),
        "putOi": sum(c.open_interest for c in contracts if not c.is_call),
        "putVolume": sum(c.volume for c in contracts if not c.is_call),
        "putWall": _r(wall(put_gamma_oi), 4),
        "underlying": underlying,
        "underlyingPrice": _r(spot, 4),
    }
    return daily, term_rows


def _r(value: float | None, digits: int) -> float | None:
    if value is None or not math.isfinite(value):
        return None
    return round(value, digits)


def bsm_delta_gamma(
    spot: float, strike: float, years: float, iv: float, rate: float, dividend_yield: float, is_call: bool
) -> tuple[float | None, float | None]:
    """(delta, gamma) of one contract, Black-Scholes-Merton with a continuous dividend yield.

    The formula and units of packages/api/src/options-chain-greeks.ts (delta and gamma per 1
    point of the underlying); T here is whole days / 365 from the session date, the portal uses
    fractional years to the expiry close. Python uses exact math.erf; the TS reference uses the
    Abramowitz-Stegun erf approximation (error < 1.5e-7), so cross-language parity holds to
    2e-7, not 1e-9. (None, None) outside the model's domain (non-positive or non-finite spot,
    strike, years or iv), the TS blackScholes domain rule. A negative dividend yield clamps to 0.
    """
    values = (spot, strike, years, iv)
    if any(not math.isfinite(v) or v <= 0 for v in values) or not math.isfinite(rate):
        return None, None
    q = max(dividend_yield, 0.0) if math.isfinite(dividend_yield) else 0.0
    sqrt_t = math.sqrt(years)
    vol_t = iv * sqrt_t
    d1 = (math.log(spot / strike) + (rate - q + 0.5 * iv * iv) * years) / vol_t
    carry = math.exp(-q * years)
    gamma = carry * math.exp(-0.5 * d1 * d1) / math.sqrt(2 * math.pi) / (spot * vol_t)
    sqrt2 = math.sqrt(2)
    delta = carry * 0.5 * (1 + math.erf(d1 / sqrt2)) if is_call else -carry * 0.5 * (1 + math.erf(-d1 / sqrt2))
    return delta, gamma


def bsm_price(
    spot: float, strike: float, years: float, iv: float, rate: float, dividend_yield: float, is_call: bool
) -> float | None:
    """Theoretical price of one contract, Black-Scholes-Merton with a continuous dividend yield.

    Matches packages/api/src/options-chain-greeks.ts `blackScholes(...).price`.
    Returns None outside the model domain (non-positive or non-finite spot, strike, years, iv).
    """
    values = (spot, strike, years, iv)
    if any(not math.isfinite(v) or v <= 0 for v in values) or not math.isfinite(rate):
        return None
    q = max(dividend_yield, 0.0) if math.isfinite(dividend_yield) else 0.0
    sqrt_t = math.sqrt(years)
    vol_t = iv * sqrt_t
    d1 = (math.log(spot / strike) + (rate - q + 0.5 * iv * iv) * years) / vol_t
    d2 = d1 - vol_t
    carry = math.exp(-q * years)
    discount = math.exp(-rate * years)
    sqrt2 = math.sqrt(2)
    if is_call:
        nd1 = 0.5 * (1 + math.erf(d1 / sqrt2))
        nd2 = 0.5 * (1 + math.erf(d2 / sqrt2))
        return spot * carry * nd1 - strike * discount * nd2
    n_neg_d1 = 0.5 * (1 + math.erf(-d1 / sqrt2))
    n_neg_d2 = 0.5 * (1 + math.erf(-d2 / sqrt2))
    return strike * discount * n_neg_d2 - spot * carry * n_neg_d1
