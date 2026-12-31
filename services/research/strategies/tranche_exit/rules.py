"""Exit rules of the three-part profit-taking study on one trade path (pure Python, no I/O).

A `Path` holds the net return on debit that a full close would pay at each session of one trade, after the
bid/ask spread and commission. `simulate` applies one `ExitRule` to it and returns the fills. Every rule shares the
end rule of the owner options exit rule: at the first quoted session at or after T-3 a losing position is sold, one
time; otherwise it is held to the expiry session.

Method and reasons: `research/backtests/three-tranche-exit/design.md`.
"""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from functools import cached_property
from typing import Literal

GRID = tuple(round(0.05 * i, 2) for i in range(2, 101))  # +10% .. +500% net return on debit
MODEST_HIT = 0.80
MEDIUM_HIT = 0.50
LARGE_HIT = 0.275
MIN_ROOM = 0.10  # between two neighbouring targets
EPS = 1e-9

TargetFill = Literal["limit", "close", "next"]
StopFill = Literal["close", "next"]
MediumRule = Literal["hit", "ideal"]


@dataclass(frozen=True)
class Path:
    """Net returns of one trade. Index 0 is the entry session, the last index is the expiry session."""

    symbol: str
    dates: tuple[str, ...]
    net: tuple[float, ...]
    quoted: tuple[bool, ...]   # every leg had a real quote that day
    cut: int                   # index of T-3
    debit: float               # per share, commission included
    settle: float | None = None  # net return paid to parts that are still open after the expiry close; None = net[-1]

    def __post_init__(self) -> None:
        if not (len(self.dates) == len(self.net) == len(self.quoted)) or len(self.net) < 2:
            raise ValueError("a path needs one date, net return and quote flag per session, and two sessions")
        if not 0 < self.cut < len(self.net) - 1:
            raise ValueError("T-3 must fall between the entry session and the expiry session")

    @property
    def last(self) -> int:
        return len(self.net) - 1

    def value(self, k: int) -> float:
        """What a sale at the market pays at session k."""
        return self.settle if k == self.last and self.settle is not None else self.net[k]

    @cached_property
    def end(self) -> int:
        """Session at which the end rule closes a position that is still open."""
        check = next((k for k in range(self.cut, self.last) if self.quoted[k]), None)
        return check if check is not None and self.net[check] < 0 else self.last

    @cached_property
    def best(self) -> float:
        """Best net return at a quoted close after the entry session, while the end rule keeps the trade open."""
        return max((self.net[k] for k in range(1, self.end + 1) if self.quoted[k]), default=-1.0)


@dataclass(frozen=True)
class Part:
    share: float
    target: float | None = None
    breakeven_after: float | None = None  # arm the break-even stop once this target level has filled


@dataclass(frozen=True)
class Fill:
    k: int
    share: float
    net: float
    reason: Literal["target", "breakeven", "end"]


ExitRule = tuple[Part, ...]


def exit_rules(t1: float, t2: float, t3: float) -> dict[str, ExitRule]:
    """The five exits of the study and the two single-target exits of the identity check."""
    third = 1 / 3
    return {
        "a_three_part": (Part(third, t1), Part(third, t2), Part(third, t3)),
        "b_three_part_be": (Part(third, t1), Part(third, t2), Part(third, t3, breakeven_after=t2)),
        "c_all_at_medium": (Part(1.0, t2),),
        "d_half_then_runner": (Part(0.5, t1), Part(0.5, None, breakeven_after=t1)),
        "e_current_rule": (Part(1.0),),
        "all_at_modest": (Part(1.0, t1),),
        "all_at_large": (Part(1.0, t3),),
    }


def _simulate_part(p: Path, part: Part, target_fill: TargetFill, stop_fill: StopFill) -> Fill:
    armed = stop_pending = target_pending = False
    for k in range(1, p.end + 1):
        x = p.net[k]
        if p.quoted[k]:
            if stop_pending:
                return Fill(k, part.share, p.value(k), "breakeven")
            if target_pending:
                return Fill(k, part.share, x, "target")
            if part.target is not None and x >= part.target - EPS:
                if target_fill == "limit":
                    return Fill(k, part.share, part.target, "target")
                if target_fill == "close":
                    return Fill(k, part.share, x, "target")
                target_pending = True
            if armed and x <= 0:
                if stop_fill == "close":
                    return Fill(k, part.share, p.value(k), "breakeven")
                stop_pending = True
            # The level that arms the stop counts from the next session on.
            if part.breakeven_after is not None and x >= part.breakeven_after - EPS:
                armed = True
        if k == p.end:
            return Fill(k, part.share, p.value(k), "end")
    raise AssertionError("a path always ends")


def simulate(p: Path, rule: ExitRule, *, target_fill: TargetFill = "limit",
             stop_fill: StopFill = "close") -> tuple[Fill, ...]:
    """Fills of `rule` on `p`. The parts do not influence each other: a stop is armed by a price level, and the
    part that sells at this level is filled at the same close."""
    return tuple(_simulate_part(p, part, target_fill, stop_fill) for part in rule)


def net_return(fills: Sequence[Fill]) -> float:
    return sum(f.share * f.net for f in fills)


def hit_rate(paths: Sequence[Path], level: float) -> float:
    return sum(p.best >= level - EPS for p in paths) / len(paths)


def single_exit_mean(paths: Sequence[Path], level: float) -> float:
    """Mean net return when the whole position has one target at `level`."""
    return sum(level if p.best >= level - EPS else p.value(p.end) for p in paths) / len(paths)


@dataclass(frozen=True)
class Targets:
    modest: float
    medium: float
    large: float
    modest_reached: bool       # False: no grid level had the asked hit rate, so `modest` is the lowest level
    hit: tuple[float, float, float]


def calibrate(paths: Sequence[Path], medium_rule: MediumRule = "hit") -> Targets | None:
    """T1, T2 and T3 from calibration paths only; None when there is no room for three targets.

    `medium_rule`: "hit" takes the highest level that at least half of the trades reach; "ideal" takes the level
    with the best mean as a single exit (3-point average over neighbouring levels, the lowest level on a tie)."""
    if not paths:
        return None
    hits = {lv: hit_rate(paths, lv) for lv in GRID}

    def highest(rate: float) -> float | None:
        return max((lv for lv in GRID if hits[lv] >= rate), default=None)

    large, reached = highest(LARGE_HIT), highest(MODEST_HIT)
    modest = GRID[0] if reached is None else reached
    if large is None:
        return None
    inside = [i for i, lv in enumerate(GRID) if modest + MIN_ROOM - EPS <= lv <= large - MIN_ROOM + EPS]
    if not inside:
        return None
    if medium_rule == "hit":
        half = highest(MEDIUM_HIT)
        if half is None or not GRID[inside[0]] - EPS <= half <= GRID[inside[-1]] + EPS:
            return None
        medium = half
    else:
        means = {lv: single_exit_mean(paths, lv) for lv in GRID}

        def smoothed(i: int) -> float:
            near = [means[lv] for lv in GRID[max(0, i - 1): i + 2]]
            return sum(near) / len(near)

        medium = GRID[max(inside, key=lambda i: (smoothed(i), -i))]
    return Targets(modest, medium, large, reached is not None, (hits[modest], hits[medium], hits[large]))
