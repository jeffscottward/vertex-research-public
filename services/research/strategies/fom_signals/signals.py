"""Pure series helpers for the @figuringoutmoney signal checks (standard library only)."""
from __future__ import annotations

import bisect
import math
import random
import statistics
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date

from ..regime_flags.analog import zigzag_tops

TRADING_DAYS = 252
SANTA_DECEMBER_DAYS = 5  # last five trading days of December
SANTA_JANUARY_DAYS = 2  # first two trading days of January
MAX_ANCHOR_GAP_DAYS = 7  # a calendar anchor needs a bar at most this many days before it


@dataclass(frozen=True, slots=True)
class Stats:
    n: int
    mean: float
    median: float
    hit: float  # share of values above zero


def stats(values: Sequence[float]) -> Stats | None:
    """Count, mean, median and share above zero; None for an empty sample."""
    if not values:
        return None
    return Stats(n=len(values), mean=statistics.fmean(values), median=statistics.median(values),
                 hit=sum(1 for value in values if value > 0.0) / len(values))


def align(a: Mapping[date, float], b: Mapping[date, float]) -> tuple[list[date], list[float], list[float]]:
    """The dates both series have, oldest first, with the two values of each date."""
    days = sorted(set(a) & set(b))
    return days, [a[day] for day in days], [b[day] for day in days]


def weekly_last(days: Sequence[date], values: Sequence[float]) -> tuple[list[date], list[float]]:
    """The last bar of each ISO week (the weekly close)."""
    out_days: list[date] = []
    out_values: list[float] = []
    for day, value in zip(days, values, strict=True):
        if out_days and out_days[-1].isocalendar()[:2] == day.isocalendar()[:2]:
            out_days[-1], out_values[-1] = day, value
        else:
            out_days.append(day)
            out_values.append(value)
    return out_days, out_values


def pct_change(values: Sequence[float], lag: int) -> list[float | None]:
    """values[t] / values[t - lag] - 1; None for the first ``lag`` points."""
    return [None if t < lag else values[t] / values[t - lag] - 1.0 for t in range(len(values))]


def realized_vol(closes: Sequence[float], window: int, periods: int = TRADING_DAYS) -> list[float | None]:
    """Annualized sample standard deviation of the last ``window`` log returns, in percent."""
    returns = [math.log(closes[t] / closes[t - 1]) for t in range(1, len(closes))]
    out: list[float | None] = [None] * len(closes)
    for t in range(window, len(closes)):
        out[t] = statistics.stdev(returns[t - window : t]) * math.sqrt(periods) * 100.0
    return out


def rolling_corr(x: Sequence[float], y: Sequence[float], window: int) -> list[float | None]:
    """Pearson correlation of the last ``window`` values (price levels, as a chart indicator does).

    None before the window is full and when either window is flat (no variance).
    """
    out: list[float | None] = [None] * len(x)
    for t in range(window - 1, len(x)):
        xs, ys = x[t - window + 1 : t + 1], y[t - window + 1 : t + 1]
        try:
            out[t] = statistics.correlation(xs, ys)
        except statistics.StatisticsError:
            out[t] = None
    return out


def ratio(a: Sequence[float], b: Sequence[float]) -> list[float]:
    return [left / right for left, right in zip(a, b, strict=True)]


def crosses(values: Sequence[float | None], level: float) -> list[tuple[int, int]]:
    """(index, +1) where the series moves from at or below ``level`` to above it, (index, -1) for the
    reverse. A missing value breaks the comparison."""
    found: list[tuple[int, int]] = []
    for t in range(1, len(values)):
        before, now = values[t - 1], values[t]
        if before is None or now is None:
            continue
        if before <= level < now:
            found.append((t, 1))
        elif before >= level > now:
            found.append((t, -1))
    return found


def episodes(flags: Sequence[bool], cooldown: int) -> list[int]:
    """First day of each run of true flags, at least ``cooldown`` bars after the previous start."""
    starts: list[int] = []
    for t, flag in enumerate(flags):
        if flag and (t == 0 or not flags[t - 1]) and (not starts or t - starts[-1] >= cooldown):
            starts.append(t)
    return starts


def forward(closes: Sequence[float], starts: Sequence[int], horizon: int) -> list[float]:
    """Return from each start to ``horizon`` bars later; starts without that many later bars are skipped."""
    return [closes[t + horizon] / closes[t] - 1.0 for t in starts if t + horizon < len(closes)]


def forward_drawdown(closes: Sequence[float], starts: Sequence[int], horizon: int) -> list[float]:
    """Lowest close of the next ``horizon`` bars against the start close (0 or negative)."""
    return [min(0.0, min(closes[t + 1 : t + horizon + 1]) / closes[t] - 1.0)
            for t in starts if t + horizon < len(closes)]


def forward_vol(closes: Sequence[float], starts: Sequence[int], horizon: int, periods: int) -> list[float]:
    """Annualized realized volatility (percent) of the ``horizon`` returns after each start."""
    out: list[float] = []
    for t in starts:
        if t + horizon < len(closes):
            returns = [math.log(closes[i] / closes[i - 1]) for i in range(t + 1, t + horizon + 1)]
            out.append(statistics.stdev(returns) * math.sqrt(periods) * 100.0)
    return out


def anchor(days: Sequence[date], day: date) -> int | None:
    """Index of the last bar on or before ``day``; None when there is none within MAX_ANCHOR_GAP_DAYS."""
    index = bisect.bisect_right(days, day) - 1
    if index < 0 or (day - days[index]).days > MAX_ANCHOR_GAP_DAYS:
        return None
    return index


def calendar_return(days: Sequence[date], closes: Sequence[float], start: date, end: date) -> float | None:
    """Close at the end anchor over close at the start anchor, minus 1; None while the window is not
    complete (the series ends before ``end``) or an anchor has no bar."""
    if not days or days[-1] < end:
        return None
    first, last = anchor(days, start), anchor(days, end)
    if first is None or last is None:
        return None
    return closes[last] / closes[first] - 1.0


def santa_bounds(days: Sequence[date], year: int) -> tuple[int, int] | None:
    """Indexes of Yale Hirsch's Santa Claus window: the close before the last five trading days of
    December ``year`` and the 2nd trading day of January ``year + 1``. None while it is not complete."""
    december = [t for t, day in enumerate(days) if (day.year, day.month) == (year, 12)]
    january = [t for t, day in enumerate(days) if (day.year, day.month) == (year + 1, 1)]
    if len(december) < SANTA_DECEMBER_DAYS + 1 or len(january) < SANTA_JANUARY_DAYS:
        return None
    return december[-SANTA_DECEMBER_DAYS - 1], january[SANTA_JANUARY_DAYS - 1]


def santa_window(days: Sequence[date], closes: Sequence[float], year: int) -> float | None:
    """Return over the Santa Claus window of ``year``; None while it is not complete."""
    bounds = santa_bounds(days, year)
    return None if bounds is None else closes[bounds[1]] / closes[bounds[0]] - 1.0


def corrections_by_year(days: Sequence[date], closes: Sequence[float], reversal: float) -> dict[int, int]:
    """Number of zigzag tops confirmed in each calendar year (a fall of ``reversal`` from a high, with
    a rise of the same size between two tops)."""
    counts: dict[int, int] = {}
    for top in zigzag_tops(closes, reversal):
        year = days[top.confirmed].year
        counts[year] = counts.get(year, 0) + 1
    return counts


RANDOM_DRAWS = 2000
RANDOM_SEED = 7


def random_p(metric: Callable[[list[int]], list[float]], n_valid: int, k: int, observed: float, upper: bool,
             draws: int = RANDOM_DRAWS, seed: int = RANDOM_SEED) -> float | None:
    """One-sided p-value of ``observed`` against ``draws`` random sets of ``k`` start days in [0, n_valid):
    the share of random means at least as extreme (upper: >=, else <=), with the +1 correction.
    None when there are no events or fewer valid days than events."""
    if k == 0 or n_valid < k:
        return None
    rng, hits = random.Random(seed), 0
    for _ in range(draws):
        value = statistics.fmean(metric(rng.sample(range(n_valid), k)))
        hits += value >= observed if upper else value <= observed
    return (hits + 1) / (draws + 1)


def permutation_p(group: Sequence[float], pool: Sequence[float], upper: bool, draws: int = RANDOM_DRAWS,
                  seed: int = RANDOM_SEED) -> float | None:
    """One-sided p-value of the mean of ``group`` against random subsets of ``pool`` of the same size."""
    if not group or len(pool) < len(group):
        return None
    observed = statistics.fmean(group)
    return random_p(lambda idx: [pool[i] for i in idx], len(pool), len(group), observed, upper, draws, seed)


def normal_tail(z: float) -> float:
    """P(Z >= z) of a standard normal variable."""
    return 0.5 * math.erfc(z / math.sqrt(2.0))


def mean_p(values: Sequence[float]) -> float | None:
    """One-sided p-value that the mean is above 0 (normal approximation); None under 2 values or no spread."""
    if len(values) < 2 or statistics.stdev(values) == 0.0:
        return None
    return normal_tail(statistics.fmean(values) / (statistics.stdev(values) / math.sqrt(len(values))))


def proportion_p(found: float, expected: float, n: int) -> float | None:
    """One-sided p-value that a share ``found`` of ``n`` days is above ``expected`` (normal approximation)."""
    if n == 0:
        return None
    return normal_tail((found - expected) / math.sqrt(expected * (1.0 - expected) / n))


def holm(values: Sequence[float | None]) -> list[float | None]:
    """Holm step-down adjusted p-values over the tests that have one; None stays None."""
    order = sorted((value, i) for i, value in enumerate(values) if value is not None)
    out: list[float | None] = [None] * len(values)
    running = 0.0
    for rank, (value, i) in enumerate(order):
        running = max(running, min(1.0, value * (len(order) - rank)))
        out[i] = running
    return out


def sampled(n: int, step: int) -> list[int]:
    """Every ``step``-th index of a series of length ``n``: the unconditional baseline sample."""
    return list(range(0, n, step))


def where(values: Sequence[float | None], test: Callable[[float], bool]) -> list[bool]:
    return [value is not None and test(value) for value in values]
