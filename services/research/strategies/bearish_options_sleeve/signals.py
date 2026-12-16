"""Causal signal generators for the bearish/downtrend defined-risk options sleeve (research only).

All moving averages use total-return adjusted closes (`adj_close`), and intraday high touches
use `adj_high = high * (adj_close / close)` so historical ETF dividends do not distort levels.
Signals at bar `t` depend strictly on observations at indices `<= t`.
"""
from __future__ import annotations

import math
from collections.abc import Sequence

from indicators import core as ind
from strategies.qc_ports.data import Bars

__all__ = [
    "adjusted_highs",
    "always_on_signals",
    "causal_iv_rank",
    "funnel_m6_vol_signals",
    "relief_bounce_signals",
]

IV_RANK_LOOKBACK = 252
RANGE_BAND_PCT = 0.025


def _finite(value: float | None) -> bool:
    return value is not None and not isinstance(value, bool) and math.isfinite(value)


def adjusted_highs(bars: Bars) -> list[float]:
    """Total-return adjusted highs: `high * (adj_close / close)` (guards `close > 0`)."""
    out: list[float] = []
    for high, close, adj_close in zip(bars.high, bars.close, bars.adj_close):
        if not (_finite(high) and _finite(close) and _finite(adj_close) and close > 0):
            raise ValueError("Bars must contain finite positive closes and finite highs/adj_closes")
        out.append(high * (adj_close / close))
    return out


def causal_iv_rank(values: Sequence[float | None], lookback: int = IV_RANK_LOOKBACK) -> list[float | None]:
    """Causal rolling IV rank in [0, 100] over `[i - lookback + 1 .. i]`.

    Fails closed (`None`) whenever fewer than `lookback` finite non-None values exist in the
    trailing window or when `max == min`.
    """
    if isinstance(lookback, bool) or not isinstance(lookback, int) or lookback < 2:
        raise ValueError("lookback must be an integer >= 2")
    n = len(values)
    out: list[float | None] = [None] * n
    for i in range(lookback - 1, n):
        window = values[i - lookback + 1 : i + 1]
        if any(not _finite(v) for v in window):
            continue
        nums = [float(v) for v in window if v is not None]
        lo = min(nums)
        hi = max(nums)
        if hi <= lo:
            continue
        out[i] = 100.0 * (nums[-1] - lo) / (hi - lo)
    return out


def relief_bounce_signals(
    bars: Bars,
    vix: Sequence[float | None],
    vix3m: Sequence[float | None],
    *,
    max_vix_ratio: float | None = 1.15,
) -> list[bool]:
    """Causal relief-bounce bearish rejection signals in adjusted price space.

    Fires on bar `t` close when all conditions hold:
    - `adj_close[t] < SMA200[t]` and `EMA20[t] < SMA50[t]` (confirmed downtrend)
    - `adj_high[t] >= EMA10[t]` or `adj_close[t] >= 0.99 * EMA20[t]` (relief bounce)
    - `adj_close[t] < adj_close[t - 1]` (rejection down-close)
    - `vix[t]` and `vix3m[t]` are finite positive numbers (fail closed when missing)
    - If `max_vix_ratio` is set, `vix[t] / vix3m[t] < max_vix_ratio`
    """
    n = len(bars)
    if len(vix) != n or len(vix3m) != n:
        raise ValueError("vix and vix3m must match bars length")
    adj_c = list(bars.adj_close)
    adj_h = adjusted_highs(bars)
    ema10 = ind.ema(adj_c, 10)
    ema20 = ind.ema(adj_c, 20)
    sma50 = ind.sma(adj_c, 50)
    sma200 = ind.sma(adj_c, 200)

    signals = [False] * n
    for i in range(1, n):
        e10, e20, s50, s200 = ema10[i], ema20[i], sma50[i], sma200[i]
        v_now, v3_now = vix[i], vix3m[i]
        if not (
            _finite(e10)
            and _finite(e20)
            and _finite(s50)
            and _finite(s200)
            and _finite(v_now)
            and _finite(v3_now)
            and v_now > 0
            and v3_now > 0
        ):
            continue
        assert e10 is not None and e20 is not None and s50 is not None and s200 is not None
        assert v_now is not None and v3_now is not None
        ratio = v_now / v3_now
        if max_vix_ratio is not None and not (ratio < max_vix_ratio):
            continue
        in_downtrend = adj_c[i] < s200 and e20 < s50
        touched_bounce = adj_h[i] >= e10 or adj_c[i] >= 0.99 * e20
        rejected = adj_c[i] < adj_c[i - 1]
        signals[i] = in_downtrend and touched_bounce and rejected
    return signals


def _in_range_band(price: float, sma50: float, sma200: float) -> bool:
    if sma50 <= 0 or sma200 <= 0:
        return True
    return abs(price - sma50) / sma50 <= RANGE_BAND_PCT and abs(sma50 - sma200) / sma200 <= RANGE_BAND_PCT


def funnel_m6_vol_signals(
    bars: Bars,
    vix: Sequence[float | None],
    vix3m: Sequence[float | None],
    iv_series: Sequence[float | None],
    *,
    direction: str = "bearish",
    spy_below_sma200: Sequence[bool] | None = None,
) -> list[tuple[bool, str]]:
    """5-ETF Funnel Stage A M6 trend + Gate 3 binary volatility-routed signals.

    Returns `(entry, mode)` per bar where `mode` is `"standard"`, `"tight"`, or `""`:
    - `direction == "bearish"` (`SPY`/`QQQ`): `adj_close < SMA50 < SMA200` and outside the
      2.5% M6 range band (`NOT (|c - SMA50|/SMA50 <= 0.025 AND |SMA50 - SMA200|/SMA200 <= 0.025)`).
    - `direction == "bullish"` (`GLD` defensive arm): `adj_close > SMA50 > SMA200`, outside the
      2.5% M6 range band, and `spy_below_sma200[t]` is True.
    - Binary Gate 3 routing: `"standard"` when `VIX/VIX3M < 1.0` and 252-day `IVR <= 50`;
      `"tight"` when `VIX/VIX3M >= 1.0` or `IVR > 50`. Fails closed if `VIX`, `VIX3M`, or `IVR`
      is missing.
    """
    if direction not in ("bearish", "bullish"):
        raise ValueError("direction must be 'bearish' or 'bullish'")
    n = len(bars)
    if len(vix) != n or len(vix3m) != n or len(iv_series) != n:
        raise ValueError("vix, vix3m, and iv_series must match bars length")
    if spy_below_sma200 is not None and len(spy_below_sma200) != n:
        raise ValueError("spy_below_sma200 must match bars length")

    adj_c = list(bars.adj_close)
    sma50 = ind.sma(adj_c, 50)
    sma200 = ind.sma(adj_c, 200)
    ivr = causal_iv_rank(iv_series, IV_RANK_LOOKBACK)

    out: list[tuple[bool, str]] = [(False, "")] * n
    for i in range(n):
        s50, s200, iv_r = sma50[i], sma200[i], ivr[i]
        v_now, v3_now = vix[i], vix3m[i]
        if not (
            _finite(s50)
            and _finite(s200)
            and _finite(iv_r)
            and _finite(v_now)
            and _finite(v3_now)
            and v_now > 0
            and v3_now > 0
        ):
            continue
        assert s50 is not None and s200 is not None and iv_r is not None
        assert v_now is not None and v3_now is not None
        price = adj_c[i]
        if _in_range_band(price, s50, s200):
            continue
        if direction == "bearish":
            trend_ok = price < s50 and s50 < s200
        else:
            trend_ok = price > s50 and s50 > s200 and (spy_below_sma200 is None or spy_below_sma200[i])
        if not trend_ok:
            continue
        ratio = v_now / v3_now
        mode = "standard" if (ratio < 1.0 and iv_r <= 50.0) else "tight"
        out[i] = (True, mode)
    return out


def always_on_signals(bars: Bars) -> list[bool]:
    """Unconditional baseline signal: True on every bar so the slot re-enters as soon as flat."""
    return [True] * len(bars)
