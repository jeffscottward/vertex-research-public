"""Study arithmetic of the Santa checklist (rules H3-H6 and the pass rule; research only, no network).

`research/backtests/flextiger-santa/run.py` fetches the data and prints the tables; the decisions
that make a verdict live here so that tests cover them.
"""
from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass

HORIZON = 63
ALPHA = 0.05
MIN_EPISODES = 8
MIN_HALF_EPISODES = 3


def binomial_tail(hits: int, n: int, p: float) -> float:
    """Exact one-sided P(X ≥ hits) for X ~ Binomial(n, p)."""
    return sum(math.comb(n, k) * p**k * (1 - p) ** (n - k) for k in range(hits, n + 1))


def onsets(flags: Sequence[bool], gap: int = HORIZON) -> list[int]:
    """H4: indexes where a rule turns true, at least `gap` sessions after the previous onset."""
    out: list[int] = []
    for i in range(1, len(flags)):
        if flags[i] and not flags[i - 1] and (not out or i - out[-1] >= gap):
            out.append(i)
    return out


def crossings_per_year(flags: Sequence[bool], sessions_per_year: float = 252.0) -> float:
    """Raw state changes (both directions) per year: the alert volume of a rule without spacing."""
    changes = sum(1 for i in range(1, len(flags)) if flags[i] != flags[i - 1])
    return changes / (len(flags) / sessions_per_year) if flags else 0.0


def outcome(close: Sequence[float], i: int, horizon: int = HORIZON) -> tuple[float, float] | None:
    """H3: (fwd, mdd) from close i over `horizon` sessions; None when the window is open."""
    if i + horizon >= len(close):
        return None
    path = [close[i + k] / close[i] - 1 for k in range(1, horizon + 1)]
    return path[-1], min(0.0, min(path))


@dataclass(frozen=True)
class Verdict:
    n: int
    hits: int
    p: float
    mean: float
    halves: tuple[tuple[int, int], tuple[int, int]]
    verdict: str


def verdict(fwd: Sequence[float], first_half: Sequence[bool], base_hit: float, base_mean: float) -> Verdict:
    """Pass rule: `fwd` = complete episode outcomes; `first_half[k]` = episode k starts in half 1.

    INCONCLUSIVE when n < 8, or when even n hits out of n cannot reach p ≤ 0.05 (deviation 1 of
    the spec: a test that cannot pass does not FAIL). PASS needs p ≤ 0.05, a mean above the base mean
    and, in each half with 3 or more episodes, a hit rate at least the full-period base hit rate.
    """
    n = len(fwd)
    hits = sum(1 for x in fwd if x > 0)
    p = binomial_tail(hits, n, base_hit) if n else 1.0
    mean = sum(fwd) / n if n else 0.0
    halves = tuple(
        (sum(1 for x, h in zip(fwd, first_half) if h == side and x > 0), sum(1 for h in first_half if h == side))
        for side in (True, False)
    )
    if n < MIN_EPISODES or base_hit**n > ALPHA:
        word = "INCONCLUSIVE"
    else:
        halves_ok = all(h / m >= base_hit for h, m in halves if m >= MIN_HALF_EPISODES)
        word = "PASS" if p <= ALPHA and mean > base_mean and halves_ok else "FAIL"
    return Verdict(n, hits, p, mean, (halves[0], halves[1]), word)
