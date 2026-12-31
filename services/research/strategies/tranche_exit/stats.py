"""Trade statistics, month-block bootstrap, account curve and the fixed verdict (pure Python, no I/O)."""
from __future__ import annotations

from collections.abc import Sequence
import math
import random
import statistics

from .rules import Fill, Path

RISK_PCT = 2.0         # points of starting NLV that one trade puts at risk
BLOCK_MONTHS = 3
REPS = 2000
SEED = 7
LEVEL = 0.90
MIN_TRADES = 100
MIN_DD_CUT = 0.10


def months_between(first: str, last: str) -> list[str]:
    y, m = int(first[:4]), int(first[5:7])
    out = []
    while f"{y:04d}-{m:02d}" <= last[:7]:
        out.append(f"{y:04d}-{m:02d}")
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def draw_blocks(n: int, reps: int, seed: int) -> list[list[int]]:
    """Circular blocks of `BLOCK_MONTHS` month indices; each draw has n months."""
    rng = random.Random(seed)
    out = []
    for _ in range(reps):
        idx: list[int] = []
        while len(idx) < n:
            s = rng.randrange(n)
            idx.extend((s + j) % n for j in range(BLOCK_MONTHS))
        out.append(idx[:n])
    return out


def interval(values: Sequence[float]) -> tuple[float, float]:
    xs = sorted(values)
    tail = (1 - LEVEL) / 2
    lo = xs[max(0, math.floor(tail * len(xs)))]
    hi = xs[min(len(xs) - 1, math.ceil((1 - tail) * len(xs)) - 1)]
    return lo, hi


def mean_interval(entry_dates: Sequence[str], values: Sequence[float], months: Sequence[str],
                  draws: Sequence[Sequence[int]]) -> tuple[float, float]:
    """Interval of the mean per trade when whole entry months are drawn again."""
    pos = {m: i for i, m in enumerate(months)}
    total, count = [0.0] * len(months), [0] * len(months)
    for d, v in zip(entry_dates, values, strict=True):
        total[pos[d[:7]]] += v
        count[pos[d[:7]]] += 1
    means = []
    for idx in draws:
        n = sum(count[i] for i in idx)
        if n:
            means.append(sum(total[i] for i in idx) / n)
    return interval(means)


def trade_summary(returns: Sequence[float]) -> dict[str, float | int | None]:
    wins = [r for r in returns if r > 0]
    losses = [r for r in returns if r <= 0]
    ordered = sorted(returns)
    return {
        "trades": len(returns),
        "mean": statistics.fmean(returns),
        "median": statistics.median(returns),
        "sd": statistics.pstdev(returns),
        "p05": ordered[max(0, math.ceil(0.05 * len(ordered)) - 1)],
        "winRate": len(wins) / len(returns),
        "avgWin": statistics.fmean(wins) if wins else None,
        "avgLoss": statistics.fmean(losses) if losses else None,
    }


def account_steps(paths: Sequence[Path], fills: Sequence[Sequence[Fill]], calendar: Sequence[str]) -> list[float]:
    """Daily change of the account in points of starting NLV. Each trade risks `RISK_PCT`; open parts are valued
    at the net return of the day (a day without a quote keeps the last value)."""
    pos = {d: i for i, d in enumerate(calendar)}
    steps = [0.0] * len(calendar)
    for p, fs in zip(paths, fills, strict=True):
        before = 0.0
        for k in range(max(f.k for f in fs) + 1):
            value = sum(f.share * (f.net if k >= f.k else p.net[k]) for f in fs)
            steps[pos[p.dates[k]]] += RISK_PCT * (value - before)
            before = value
    return steps


def max_drawdown(steps: Sequence[float]) -> float:
    """Largest fall from a peak of the running sum (the start counts as a peak), as a positive number."""
    level = peak = worst = 0.0
    for s in steps:
        level += s
        peak = max(peak, level)
        worst = max(worst, peak - level)
    return worst


def peak_open(spans: Sequence[tuple[str, str]]) -> int:
    """Largest number of trades open at once; a trade counts on its entry and on its last exit day."""
    marks = sorted([(first, 0) for first, _ in spans] + [(last, 1) for _, last in spans])
    n = most = 0
    for _day, closing in marks:
        n += -1 if closing else 1
        most = max(most, n)
    return most


def better_for_drawdown(new: tuple[float, float], old: tuple[float, float]) -> bool:
    """(gain, drawdown) of `new` against `old`. With two gains, gain per drawdown must be higher. When one of them loses
    money the ratio has no meaning: `new` must then gain more, with no larger drawdown."""
    (g1, d1), (g0, d0) = new, old
    if g1 > 0 and g0 > 0:
        return (math.inf if d1 == 0 else g1 / d1) > (math.inf if d0 == 0 else g0 / d0)
    return g1 > g0 and d1 <= d0


def _month_shapes(steps: Sequence[float], calendar: Sequence[str], months: Sequence[str]) -> list[tuple[float, float, float, float]]:
    """Per month: change, lowest and highest running value, and drawdown inside the month."""
    by: dict[str, list[float]] = {m: [] for m in months}
    for d, s in zip(calendar, steps, strict=True):
        by[d[:7]].append(s)
    out = []
    for m in months:
        level = low = high = worst = 0.0
        for s in by[m]:
            level += s
            low = min(low, level)
            high = max(high, level)
            worst = max(worst, high - level)
        out.append((level, low, high, worst))
    return out


def drawdown_ratio_interval(steps: Sequence[float], base: Sequence[float], calendar: Sequence[str],
                            draws: Sequence[Sequence[int]], months: Sequence[str]) -> tuple[float, float]:
    """Interval of (drawdown of `steps`) / (drawdown of `base`) over the same drawn months."""
    shapes = (_month_shapes(steps, calendar, months), _month_shapes(base, calendar, months))
    ratios = []
    for idx in draws:
        dd = []
        for shape in shapes:
            level = peak = worst = 0.0
            for i in idx:
                change, low, high, inside = shape[i]
                worst = max(worst, peak - (level + low), inside)
                peak = max(peak, level + high)
                level += change
            dd.append(worst)
        if dd[1] > 0:
            ratios.append(dd[0] / dd[1])
    return interval(ratios) if ratios else (math.inf, math.inf)


def verdict(row: dict) -> tuple[str, dict[str, bool]]:
    """Fixed verdict of design.md for exit (a) or (b) in one cell. `row` holds the test-period numbers."""
    cur = row["vsCurrent"]
    checks = {
        "positiveMean": row["mean"] > 0,
        "positiveWithDoubleSpread": row["meanDoubleSpread"] > 0,
        "moreReturn": cur["interval"][0] > 0 and all(h is not None and h >= 0 for h in cur["halves"]),
        "lessRisk": cur["drawdownRatio"] <= 1 - MIN_DD_CUT and cur["drawdownRatioInterval"][1] < 1
        and all(h is not None and better_for_drawdown(*h) for h in cur["accountHalves"]),
        # A simpler exit that earns at least as much with no larger drawdown makes the extra orders pointless.
        "notDominated": not any(o["mean"] <= 0 and o["drawdownRatio"] >= 1 for o in row["vsSimpler"].values()),
    }
    if row["trades"] < MIN_TRADES:
        return "not enough data", checks
    if not (checks["positiveMean"] and checks["positiveWithDoubleSpread"] and (checks["moreReturn"] or checks["lessRisk"])):
        return "do not adopt", checks
    return ("adopt for a paper test" if checks["notDominated"] else "simpler exit preferred"), checks
