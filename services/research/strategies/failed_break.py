"""Failed break of a session level on NQ: the frozen rules of docs/specs/strategies/failed-break-reversion-nq.md.

Research only: pure functions over bars, no broker, no order, no network. The TypeScript twin of `find_signals`
(packages/api/src/flow/flow-failed-break-rules.ts) draws the markers on /flow; both read the fixture
packages/api/src/fixtures/flow-failed-break/session.json in their tests, so the two cannot drift apart.

Times are minutes after 09:30 New York (`minute` = bar start; overnight bars are negative).
Used by: strategies/failed_break_run.py.
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field
from datetime import date
from typing import Callable, Iterable, Literal, Mapping, NamedTuple, Sequence

Side = Literal["long", "short"]
LevelName = Literal["PDH", "PDL", "ONH", "ONL", "SH", "SL"]
ALL_LEVELS: tuple[LevelName, ...] = ("PDH", "PDL", "ONH", "ONL", "SH", "SL")
RTH_MINUTES = 390


class Bar(NamedTuple):
    minute: int
    open: float
    high: float
    low: float
    close: float
    volume: float = 0.0


@dataclass(frozen=True)
class Levels:
    """Fixed levels of one session; None when the bars behind a level are missing."""

    pdh: float | None = None
    pdl: float | None = None
    onh: float | None = None
    onl: float | None = None


@dataclass(frozen=True)
class SignalRules:
    levels: tuple[LevelName, ...] = ALL_LEVELS
    candle_minutes: int = 5
    max_break_candles: int = 3
    min_age_minutes: int = 15
    first_close: int = 5  # 09:35
    last_close: int = 415  # 16:25
    tick: float = 0.25


@dataclass(frozen=True)
class Signal:
    minute: int  # close of the confirmation candle
    side: Side
    levels: tuple[LevelName, ...]
    level: float  # the level nearest to the extreme
    extreme: float
    extreme_minute: int
    close: float


@dataclass
class _Break:
    level: float
    candles: int
    extreme: float
    extreme_minute: int


@dataclass
class _Tracker:
    """The state of one named level: waiting, broken (`active`), or used up at the price `used`."""

    name: LevelName
    is_high: bool
    price: float | None
    used: float | None = None  # the last level that was traded or broken
    active: _Break | None = None


@dataclass(frozen=True)
class Candle:
    start: int
    close_minute: int
    high: float
    high_minute: int
    low: float
    low_minute: int
    close: float


def candles(bars: Iterable[Bar], size: int, end: int) -> list[Candle]:
    """Clock candles of `size` minutes from 09:30, built from bars with 0 <= minute < end."""
    groups: dict[int, list[Bar]] = {}
    for bar in bars:
        if 0 <= bar.minute < end:
            groups.setdefault(bar.minute // size, []).append(bar)
    out = []
    for index in sorted(groups):
        group = groups[index]
        high = max(group, key=lambda b: b.high)
        low = min(group, key=lambda b: b.low)
        out.append(Candle(index * size, (index + 1) * size, high.high, high.minute, low.low, low.minute, group[-1].close))
    return out


def _step(tracker: _Tracker, candle: Candle, level: float | None, rules: SignalRules) -> _Break | None:
    """Advance one level by one candle; the finished break when the candle closes back inside."""
    reach, reach_minute = (candle.high, candle.high_minute) if tracker.is_high else (candle.low, candle.low_minute)
    current = tracker.active
    if current is None:
        if level is None or level == tracker.used:
            return None
        beyond = reach >= level + rules.tick if tracker.is_high else reach <= level - rules.tick
        if not beyond:
            return None
        current = tracker.active = _Break(level, 0, reach, reach_minute)
    elif (reach > current.extreme) if tracker.is_high else (reach < current.extreme):
        current.extreme, current.extreme_minute = reach, reach_minute
    current.candles += 1
    inside = candle.close < current.level if tracker.is_high else candle.close > current.level
    if inside or current.candles >= rules.max_break_candles:
        tracker.active = None
        tracker.used = current.level  # one level, one trade; a new session extreme is a new level
        return current if inside else None
    return None


def find_signals(bars: Sequence[Bar], fixed: Levels, rules: SignalRules = SignalRules()) -> list[Signal]:
    """All failed breaks of one session, in time order. Uses only bars up to each candle's close."""
    prices = {"PDH": fixed.pdh, "PDL": fixed.pdl, "ONH": fixed.onh, "ONL": fixed.onl}
    trackers = [
        _Tracker(name, name in ("PDH", "ONH", "SH"), prices.get(name))
        for name in rules.levels
        if name in ("SH", "SL") or prices.get(name) is not None
    ]
    high: tuple[float, int] | None = None  # RTH extreme before the candle and the minute it was printed
    low: tuple[float, int] | None = None
    out: list[Signal] = []
    for candle in candles(bars, rules.candle_minutes, rules.last_close):
        failed: dict[bool, list[tuple[_Tracker, _Break]]] = {True: [], False: []}
        for tracker in trackers:
            level = tracker.price
            if level is None:
                extreme = high if tracker.is_high else low
                old = extreme is not None and candle.start - extreme[1] >= rules.min_age_minutes
                level = extreme[0] if extreme is not None and old else None
            done = _step(tracker, candle, level, rules)
            if done is not None:
                failed[tracker.is_high].append((tracker, done))
        if candle.start < RTH_MINUTES:
            if high is None or candle.high > high[0]:
                high = (candle.high, candle.high_minute)
            if low is None or candle.low < low[0]:
                low = (candle.low, candle.low_minute)
        if bool(failed[True]) == bool(failed[False]) or not rules.first_close <= candle.close_minute <= rules.last_close:
            continue
        is_high = bool(failed[True])
        found = failed[is_high]
        pick = max if is_high else min
        _, deepest = pick(found, key=lambda item: item[1].extreme)
        out.append(Signal(candle.close_minute, "short" if is_high else "long", tuple(t.name for t, _ in found),
                          pick(b.level for _, b in found), deepest.extreme, deepest.extreme_minute, candle.close))
    return out


@dataclass(frozen=True)
class TradeRules:
    stop_d: float = 0.25
    target_d: float = 0.50
    extreme_buffer_d: float | None = None  # stop this many D beyond the sweep extreme, target `target_r` x R
    target_r: float = 2.0
    hold_minutes: int | None = 120
    flat_minute: int = 445  # 16:55
    commission: float = 0.225
    entry_slip: float = 0.50
    exit_slip: float = 0.50
    tick: float = 0.25
    reverse: bool = False  # diagnostic: the same entries in the opposite direction


@dataclass(frozen=True)
class Trade:
    day: date
    side: Side
    levels: tuple[LevelName, ...]
    signal_minute: int
    entry_minute: int
    entry: float
    stop: float
    target: float
    exit_minute: int
    exit: float
    reason: Literal["stop", "target", "time", "flat"]
    net: float  # points after all costs
    risk: float  # R in points


def _exit(bars: Sequence[Bar], start: int, sign: int, stop: float, target: float,
          rules: TradeRules) -> tuple[int, float, str]:
    entry_minute = bars[start].minute
    limit = rules.flat_minute if rules.hold_minutes is None else min(rules.flat_minute, entry_minute + rules.hold_minutes)
    last = bars[start]
    for index in range(start, len(bars)):
        bar = bars[index]
        if bar.minute >= limit:
            return bar.minute, bar.open - sign * rules.exit_slip, "flat" if limit == rules.flat_minute else "time"
        last = bar
        worst, best = (bar.low, bar.high) if sign > 0 else (bar.high, bar.low)
        if sign * (worst - stop) <= 0:
            fill = min(bar.open, stop) if sign > 0 else max(bar.open, stop)
            return bar.minute, fill - sign * rules.exit_slip, "stop"
        if sign * (best - target) >= rules.tick:
            return bar.minute, target, "target"
    return last.minute, last.close - sign * rules.exit_slip, "flat"


def run_session(day: date, bars: Sequence[Bar], signals: Sequence[Signal], day_range: float, rules: TradeRules,
                allow: Callable[[Signal], bool] = lambda _s: True) -> list[Trade]:
    """Trades of one session, one position at a time. `day_range` is D; `allow` is a gate (bias or book)."""
    bars = [b for b in bars if b.minute >= 0]
    out: list[Trade] = []
    free_from = 0
    for signal in signals:
        if signal.minute < free_from or not allow(signal):
            continue
        start = next((i for i, b in enumerate(bars) if b.minute >= signal.minute), None)
        if start is None or bars[start].minute >= rules.flat_minute:
            continue
        side: Side = signal.side
        if rules.reverse:
            side = "short" if side == "long" else "long"
        sign = 1 if side == "long" else -1
        entry = bars[start].open + sign * rules.entry_slip
        if rules.extreme_buffer_d is None:
            risk, reward = rules.stop_d * day_range, rules.target_d * day_range
        else:
            risk = sign * (entry - signal.extreme) + rules.extreme_buffer_d * day_range
            reward = rules.target_r * risk
        if risk <= 0:
            continue
        stop, target = entry - sign * risk, entry + sign * reward
        minute, price, reason = _exit(bars, start, sign, stop, target, rules)
        out.append(Trade(day, side, signal.levels, signal.minute, bars[start].minute, entry, stop, target, minute, price,
                         reason, sign * (price - entry) - rules.commission, risk))  # type: ignore[arg-type]
        free_from = minute + 1
    return out


# --- order-book wall filter ----------------------------------------------------------------------------


class Snapshot(NamedTuple):
    """One recorded L2 book: the sizes of the best price levels per side."""

    minute: float  # minutes after 09:30, with seconds as a fraction
    bid_sizes: tuple[float, ...]
    ask_sizes: tuple[float, ...]


def _median(values: Sequence[float]) -> float:
    ordered = sorted(values)
    middle = len(ordered) // 2
    return ordered[middle] if len(ordered) % 2 else (ordered[middle - 1] + ordered[middle]) / 2


def wall_state(snapshots: Sequence[Snapshot], signal: Signal, ratio: float = 3.0, need: int = 2) -> bool | None:
    """True when a wall stood on the swept side in the minute of the extreme, False when none did, None when that
    minute has fewer than `need` snapshots (the book was not recorded)."""
    seen = [s for s in snapshots if signal.extreme_minute <= s.minute < signal.extreme_minute + 1]
    if len(seen) < need:
        return None
    before = [size for s in snapshots if 0 <= s.minute < signal.extreme_minute + 1 for size in (*s.bid_sizes, *s.ask_sizes)]
    typical = _median(before)
    side = [s.bid_sizes if signal.side == "long" else s.ask_sizes for s in seen]
    return sum(1 for sizes in side if sizes and max(sizes) >= ratio * typical) >= need


# --- statistics ----------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Summary:
    trades: int
    sessions: int
    mean: float | None
    low: float | None
    high: float | None
    win_rate: float | None
    profit_factor: float | None
    mean_r: float | None
    total: float
    max_drawdown: float
    reasons: Mapping[str, int] = field(default_factory=dict)


def _daily(trades: Iterable[Trade]) -> dict[date, tuple[float, int]]:
    out: dict[date, tuple[float, int]] = {}
    for t in trades:
        total, count = out.get(t.day, (0.0, 0))
        out[t.day] = (total + t.net, count + 1)
    return out


def _interval(means: list[float]) -> tuple[float, float]:
    means.sort()
    return means[int(0.025 * (len(means) - 1))], means[int(0.975 * (len(means) - 1))]


def bootstrap_mean(trades: Sequence[Trade], days: Sequence[date], resamples: int = 10_000, seed: int = 7) -> tuple[float, float] | None:
    """95% interval of the mean net points per trade; whole sessions are drawn with replacement."""
    daily = _daily(trades)
    blocks = [daily.get(day, (0.0, 0)) for day in days]
    if not daily:
        return None
    rng = random.Random(seed)
    means = []
    for _ in range(resamples):
        drawn = rng.choices(blocks, k=len(blocks))
        count = sum(c for _, c in drawn)
        if count:
            means.append(sum(p for p, _ in drawn) / count)
    return _interval(means)


def bootstrap_difference(kept: Sequence[Trade], removed: Sequence[Trade], days: Sequence[date], resamples: int = 10_000,
                         seed: int = 7) -> tuple[float, float] | None:
    """95% interval of mean(kept) - mean(removed), drawing the same sessions for both."""
    a, b = _daily(kept), _daily(removed)
    if not a or not b:
        return None
    blocks = [(*a.get(day, (0.0, 0)), *b.get(day, (0.0, 0))) for day in days]
    rng = random.Random(seed)
    out = []
    for _ in range(resamples):
        drawn = rng.choices(blocks, k=len(blocks))
        kept_count, removed_count = sum(x[1] for x in drawn), sum(x[3] for x in drawn)
        if kept_count and removed_count:
            out.append(sum(x[0] for x in drawn) / kept_count - sum(x[2] for x in drawn) / removed_count)
    return _interval(out) if out else None


def summarize(trades: Sequence[Trade], days: Sequence[date], resamples: int = 10_000) -> Summary:
    nets = [t.net for t in trades]
    if not nets:
        return Summary(0, len(days), None, None, None, None, None, None, 0.0, 0.0)
    equity = peak = drawdown = 0.0
    for net in nets:
        equity += net
        peak = max(peak, equity)
        drawdown = max(drawdown, peak - equity)
    losses = -sum(n for n in nets if n < 0)
    interval = bootstrap_mean(trades, days, resamples)
    reasons: dict[str, int] = {}
    for t in trades:
        reasons[t.reason] = reasons.get(t.reason, 0) + 1
    return Summary(len(nets), len(days), sum(nets) / len(nets), *(interval or (None, None)),
                   sum(1 for n in nets if n > 0) / len(nets),
                   sum(n for n in nets if n > 0) / losses if losses else None,
                   sum(t.net / t.risk for t in trades) / len(nets), sum(nets), drawdown, reasons)


def grade(first: Summary, second: Summary, minimum: int = 100) -> str:
    """The pass/fail rule of the spec over the in-sample and the out-of-sample window."""
    if first.mean is None or second.mean is None:
        return "NOT PROVEN"
    if first.mean <= 0 or second.mean <= 0:
        return "NO EDGE"
    if first.trades < minimum or second.trades < minimum:
        return "NOT PROVEN"
    if first.low is not None and second.low is not None and first.low > 0 and second.low > 0:
        return "EDGE"
    return "WEAK"
