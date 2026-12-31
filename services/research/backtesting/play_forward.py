"""Market play-forward: possible next bars, built from blocks of past bars (research only).

A stationary bootstrap (Politis and Romano 1994): start at a random past bar, take the next bars in order,
and jump to a new random bar with probability 1 / mean block length. Each drawn bar gives the ratios of its
open, high, low and close to the close before it; the ratios are applied to the last close. So one bar keeps
its shape and gap, and a block keeps its short-term pattern. It cannot create a kind of market that is not
in the history, and it is not a forecast. Standard library only.
"""
from __future__ import annotations

import math
import random
from datetime import UTC, datetime, timedelta

from nautilus_backtest.bars import Bars

__all__ = ["average_log_return", "path_result", "quantile", "stationary_indexes", "synthetic_bars"]

SATURDAY = 5


def stationary_indexes(rng: random.Random, first: int, end: int, count: int, mean_block: float) -> list[int]:
    """`count` indexes in [first, end): blocks of consecutive bars with geometric length (mean `mean_block`).
    After the last bar a block goes on at the first bar."""
    if not (0 <= first < end and count >= 1 and mean_block >= 1):
        raise ValueError("stationary_indexes needs 0 <= first < end, count >= 1 and mean_block >= 1")
    out: list[int] = []
    at = 0
    for _ in range(count):
        if not out or rng.random() < 1 / mean_block:
            at = rng.randrange(first, end)
        else:
            at = at + 1 if at + 1 < end else first
        out.append(at)
    return out


def average_log_return(bars: Bars) -> float:
    """Average log return per bar, close to close."""
    return math.log(bars.c[-1] / bars.c[0]) / (len(bars) - 1)


def synthetic_bars(bars: Bars, indexes: list[int], warmup: int, drift_removed: float = 0.0) -> Bars:
    """The last `warmup` real bars, then one new bar per index (each index >= 1). `drift_removed` is taken
    off every log return: average_log_return(bars) gives paths without the past average rise."""
    tail = bars.window(len(bars) - warmup, len(bars))
    columns: dict[str, list[float]] = {name: list(getattr(tail, name)) for name in ("t", "o", "h", "l", "c")}
    volume = None if tail.v is None else list(tail.v)
    keep = math.exp(-drift_removed)
    day = datetime.fromtimestamp(tail.t[-1] / 1000, tz=UTC)
    close = tail.c[-1]
    for index in indexes:
        scale = close * keep / bars.c[index - 1]
        day += timedelta(days=1)
        while day.weekday() >= SATURDAY:
            day += timedelta(days=1)
        columns["t"].append(day.timestamp() * 1000)
        for name in ("o", "h", "l", "c"):
            columns[name].append(getattr(bars, name)[index] * scale)
        if volume is not None:
            volume.append(bars.v[index])
        close = columns["c"][-1]
    return Bars(**{name: tuple(values) for name, values in columns.items()},
                v=None if volume is None else tuple(volume))


def path_result(equity) -> tuple[float, float]:
    """(total return, worst fall from a peak) of one equity path."""
    peak = equity[0]
    worst = 0.0
    for value in equity:
        peak = max(peak, value)
        worst = min(worst, value / peak - 1)
    return equity[-1] / equity[0] - 1, worst


def quantile(values, share: float) -> float:
    """Linear-interpolation quantile."""
    ordered = sorted(values)
    at = share * (len(ordered) - 1)
    low = math.floor(at)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (at - low)
