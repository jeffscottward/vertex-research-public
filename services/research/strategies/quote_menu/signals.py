"""Entry rules of the quote-menu study (tests 1 to 8 and 10). Every rule is causal.

A price rule reads data up to the close of session t and trades at the end of session t + 1. A calendar rule
trades on the named session, because its date is known before. The rules follow
research/backtests/quote-menu/preregistration.md; parameters live in `prereg.py`.
"""
from __future__ import annotations

import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from functools import lru_cache
from statistics import stdev

from indicators import core as ind
from strategies.bearish_options_sleeve.signals import causal_iv_rank, funnel_m6_vol_signals, relief_bounce_signals
from strategies.gann_bar_extremes.engine import Bar, StrategyConfig, detect_signal_at_bar
from strategies.qc_ports import calendar as qc_calendar
from strategies.qc_ports.data import Bars
from strategies.qc_ports.forms import period_ends
from strategies.qc_ports.forms_other import sma_timing_sides, vrp_entries
from strategies.triple_rsi.rules import signal_bars

from .events import FED_CANCELLED, event_days
from .harness import Entry, Plan, Sessions
from .store import Store, dte
from .structures import (Builder, Structure, delta_condor, move_condor, sigma_vertical, straddle, usable, vertical)

Values = Sequence[float | None]
YEAR = 252
MIN_CREDIT = 0.05  # test 7: least credit as a share of the wing width


@dataclass(frozen=True)
class Frame:
    """Daily inputs of one symbol, aligned to its sessions."""

    bars: Bars
    vix: tuple[float | None, ...]
    vix3m: tuple[float | None, ...]
    iv_index: tuple[float | None, ...]
    iv_index_id: str
    ratio: tuple[float | None, ...] = field(init=False)
    iv_rank: tuple[float | None, ...] = field(init=False)
    sma200: tuple[float | None, ...] = field(init=False)

    def __post_init__(self) -> None:
        size = len(self.bars)
        if not len(self.vix) == len(self.vix3m) == len(self.iv_index) == size:
            raise ValueError("Volatility columns must match the bars")
        object.__setattr__(self, "ratio", tuple(a / b if a and b else None for a, b in zip(self.vix, self.vix3m)))
        object.__setattr__(self, "iv_rank", tuple(causal_iv_rank(self.vix)))
        object.__setattr__(self, "sma200", tuple(ind.sma(list(self.bars.adj_close), 200)))

    @property
    def sessions(self) -> Sessions:
        return Sessions(self.bars.dates, self.bars.close)

    def above_trend(self, t: int) -> bool | None:
        level = self.sma200[t]
        return None if level is None or not math.isfinite(level) else self.bars.adj_close[t] > level


@dataclass(frozen=True)
class Market:
    """All inputs of the study. `breadth` is the share (0 to 1) of index members above their 20-day average."""

    frames: Mapping[str, Frame]
    breadth: Mapping[str, float | None] = field(default_factory=dict)
    quotes_from: Mapping[str, str] = field(default_factory=dict)


Rule = Callable[[Market, Store, str], Plan]


def log_returns(closes: Sequence[float]) -> list[float]:
    """Daily log returns; element 0 is 0."""
    return [0.0, *(math.log(b / a) for a, b in zip(closes, closes[1:]))]


def realized(returns: Sequence[float], t: int, window: int) -> float | None:
    """Annualized realized volatility of the `window` returns that end at session t."""
    if t < window:
        return None
    return stdev(returns[t - window + 1:t + 1]) * math.sqrt(YEAR)


def month_ends(dates: Sequence[str]) -> list[int]:
    """Last session of each complete month."""
    return [index for index, last in enumerate(period_ends(dates, "month")) if last]


def _fixed(frame: Frame, signals: Sequence[int], build: Builder, exits: frozenset[int] = frozenset(),
           own: Mapping[int, frozenset[int]] | None = None) -> Plan:
    """`own` maps a session to the exits of a trade that opens after it; the baseline uses it for every session."""
    own = own or {}
    return Plan(tuple(Entry(t, t + 1, build, exits=own.get(t, frozenset())) for t in signals), exits, {"base": build}, own)


# ------------------------------------------------------------------ tests 1 to 6

def router(vix_level: float, *, close_on_change: bool = False) -> Rule:
    """Test 1: put credit spread, call debit spread, put debit spread or cash by trend and stress."""
    days = (45, 30, 60)
    builders = {"up-calm": vertical("put", 0.25, 0.10, days, credit=True),
                "up-stressed": vertical("call", 0.50, 0.25, days), "down-stressed": vertical("put", 0.50, 0.25, days)}

    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        labels: list[str] = []
        for t in range(len(frame.bars)):
            up, vix, ratio = frame.above_trend(t), frame.vix[t], frame.ratio[t]
            if up is None or vix is None or ratio is None:
                labels.append("")
                continue
            labels.append(("up-" if up else "down-") + ("stressed" if vix >= vix_level or ratio >= 1 else "calm"))
        change = len(labels)
        next_change = [0] * len(labels)
        for t in range(len(labels) - 1, -1, -1):
            if t + 1 < len(labels) and labels[t + 1] != labels[t]:
                change = t + 1
            next_change[t] = change
        entries = tuple(Entry(t, t + 1, builders[label], label,
                              frozenset({next_change[t] + 1}) if close_on_change else frozenset())
                        for t, label in enumerate(labels) if label in builders)
        return Plan(entries, baseline=builders)
    return rule


def ratio_recovery(level: float, closes_above: int, build: Builder, *, exit_above: bool = True) -> Rule:
    """Test 2: first close of VIX/VIX3M below `level` after `closes_above` or more closes in a row at or above 1.
    With a level under 1 the event waits, after those closes, for the first close below the level."""

    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        signals: list[int] = []
        run, armed = 0, False
        for t, ratio in enumerate(frame.ratio):
            if ratio is None:
                continue
            if ratio >= 1:
                run += 1
                armed = armed or run >= closes_above
                continue
            run = 0
            if armed and ratio < level:
                signals.append(t)
                armed = False
        exits = frozenset(t + 1 for t, ratio in enumerate(frame.ratio) if ratio is not None and ratio >= 1)
        return _fixed(frame, signals, build, exits if exit_above else frozenset())
    return rule


def washout(threshold: float, build: Builder, *, rearm: float = 0.30, confirm: bool = False) -> Rule:
    """Test 3: first close with breadth under `threshold`; `confirm` waits for the first close back at or above it."""

    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        signals: list[int] = []
        state = "armed"  # armed -> washed (confirm only) -> spent -> armed
        for t, day in enumerate(frame.bars.dates):
            breadth = market.breadth.get(day)
            if breadth is None:
                continue
            if state == "armed" and breadth < threshold:
                state = "washed" if confirm else "spent"
                if not confirm:
                    signals.append(t)
            elif state == "washed" and breadth >= threshold:
                signals.append(t)
                state = "spent"
            if state == "spent" and breadth > rearm:
                state = "armed"
        return _fixed(frame, signals, build)
    return rule


def strongest(window: int, build: Builder) -> Rule:
    """Test 4: at each month end the index with the highest `window`-session return above its 200-day average."""

    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        dates = frame.bars.dates
        ends = month_ends(dates)
        signals = []
        for t in ends:
            best, best_return = "", -math.inf
            for name, other in market.frames.items():
                place = other.sessions.last_on_or_before(dates[t])
                if place < window or other.bars.dates[place] != dates[t] or market.quotes_from.get(name, "") > dates[t]:
                    continue
                gain = other.bars.adj_close[place] / other.bars.adj_close[place - window] - 1
                if other.above_trend(place) and gain > best_return:
                    best, best_return = name, gain
            if best == symbol:
                signals.append(t)
        return _fixed(frame, signals, build, frozenset(t + 1 for t in ends))
    return rule


def sharp_fall(multiple: float, build: Builder, *, same_close: bool = False) -> Rule:
    """Test 5: a 3-session return at or below -multiple x daily volatility x sqrt(3), above the 200-day average."""

    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        returns = log_returns(frame.bars.adj_close)
        signals = []
        for t in range(24, len(returns)):
            daily = stdev(returns[t - 22:t - 2])  # 20 returns that end 3 sessions before t
            if frame.above_trend(t) and sum(returns[t - 2:t + 1]) <= -multiple * daily * math.sqrt(3):
                signals.append(t)
        if same_close:
            return Plan(tuple(Entry(t, t, build) for t in signals), baseline={"base": build})
        return _fixed(frame, signals, build)
    return rule


def cheap_volatility(level: float, fall: float, build: Builder, *, cooldown: int = 21) -> Rule:
    """Test 6: first close with implied / 21-session realized volatility under `level`, `fall` below the high."""

    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        closes = frame.bars.adj_close
        returns = log_returns(closes)
        signals: list[int] = []
        armed = True
        for t in range(YEAR, len(closes)):
            vol, implied = realized(returns, t, 21), frame.iv_index[t]
            if not vol or implied is None:
                continue
            if implied / 100 / vol >= level:
                armed = True
            elif armed and closes[t] <= (1 - fall) * max(closes[t - YEAR + 1:t + 1]) \
                    and (not signals or t - signals[-1] >= cooldown):
                signals.append(t)
                armed = False
        return _fixed(frame, signals, build)
    return rule


# ------------------------------------------------------------------ tests 7 and 8

@lru_cache(maxsize=None)
def near_money_iv(store: Store, symbol: str, day: str, spot: float, days: tuple[int, int, int]) -> float | None:
    """Implied volatility nearest the money of the expiry nearest days[0], inside [days[1], days[2]]."""
    listed = store.expirations(symbol, day, days[1], days[2])
    if not listed:
        return None
    expiry = min(listed, key=lambda e: (abs(dte(day, e) - days[0]), e))
    left = dte(day, expiry)
    quotes = [q for q in store.chain(symbol, day, left, left) if q.iv is not None and usable(q)]
    return min(quotes, key=lambda q: (abs(q.strike - spot), q.strike, q.right)).iv if quotes else None


def next_day_condor(level: float, multiple: float, wing: float, *, control: bool = False) -> Rule:
    """Test 7: sell at the close of t the condor that expires on t + 1, when at t - 1 the 7-day implied volatility
    is `level` x the 5-session realized volatility or higher. `control` takes the other sessions."""

    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        dates, closes = frame.bars.dates, frame.bars.close
        returns = log_returns(frame.bars.adj_close)
        news = {event_session(frame.sessions, day) for day in event_days()}
        entries = []
        for t in range(6, len(dates) - 1):
            if dates[t] < market.quotes_from.get(symbol, "") or t + 1 in news:
                continue
            # Until 2015 a monthly expiry carries the date of the Saturday after its last session.
            gap = dte(dates[t], dates[t + 1])
            listed = [day for day in store.expirations(symbol, dates[t], gap, gap + 2)
                      if frame.sessions.last_on_or_before(day) == t + 1 and (t + 2 == len(dates) or day < dates[t + 2])]
            if not listed:
                continue
            implied = near_money_iv(store, symbol, dates[t - 1], closes[t - 1], (7, 5, 10))
            vol = realized(returns, t - 1, 5)
            if implied is None or not vol:
                continue
            if (implied / vol >= level) != control:
                entries.append(Entry(t - 1, t, move_condor(listed[0], multiple, wing, MIN_CREDIT)))
        return Plan(tuple(entries))
    return rule


def event_session(sessions: Sessions, day: str) -> int:
    """The session of an event; an event on a market holiday belongs to the next session."""
    return sessions.first_on_or_after(day)


def _after(event: str, extra: int, make: Callable[[str], Builder], longest: int) -> Builder:
    """`make` for the first listed expiry at least `extra` calendar days after the event day (the next one when a
    leg has no usable quote), at most `longest` days away."""

    def build(store: Store, symbol: str, day: str, spot: float) -> Structure | None:
        first = max(dte(day, event) + extra, 1)
        built = (make(expiry)(store, symbol, day, spot) for expiry in store.expirations(symbol, day, first, longest))
        return next((one for one in built if one is not None), None)
    return build


def around_events(kind: str, *, multiple: float = 1.0, before: int = 5, shift: int = 0,
                  control: bool = False) -> Rule:
    """Test 8. kind "condor": sold at the close before the event, closed at the end of the event session. kind
    "straddle": bought `before` sessions ahead, sold at the close before the event. `control` uses every other
    session as centre, `shift` moves the event dates; both need a window without an event."""

    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        sessions = frame.sessions
        size = len(sessions.dates)
        real = {event_session(sessions, day) for day in event_days()}
        if kind == "straddle":
            real |= {event_session(sessions, day) for day in FED_CANCELLED}
        lead = 1 if kind == "condor" else before
        if control:
            centres = set(range(size))
        else:
            centres = {t + shift for t in real}
        if control or shift:
            centres = {t for t in centres if not any(u in real for u in range(t - lead, t + 2))}
        entries = []
        for t in sorted(centres):
            if t - lead < 1 or t >= size or sessions.dates[t - lead] < market.quotes_from.get(symbol, ""):
                continue
            day = sessions.dates[t]
            if kind == "condor":
                build = _after(day, 0, lambda expiry: move_condor(expiry, multiple, 0.01), 7)
                entries.append(Entry(t - 1, t - 1, build, exits=frozenset({t})))
            elif t + 2 < size:
                # Two sessions after the event: the owner rule for losers then never cuts the planned sale.
                extra = dte(day, sessions.dates[t + 2])
                entries.append(Entry(t - lead, t - lead, _after(day, extra, straddle, 35),
                                     exits=frozenset({t - 1})))
        return Plan(tuple(entries))
    return rule


# ------------------------------------------------------------------ test 10

def relief_bounce(build: Builder) -> Rule:
    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        found = relief_bounce_signals(frame.bars, frame.vix, frame.vix3m)
        return _fixed(frame, [t for t, hit in enumerate(found) if hit], build)
    return rule


def downtrend(standard: Builder, tight: Builder) -> Rule:
    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        found = funnel_m6_vol_signals(frame.bars, frame.vix, frame.vix3m, frame.iv_index)
        builders = {"standard": standard, "tight": tight}
        return Plan(tuple(Entry(t, t + 1, builders[mode], mode) for t, (hit, mode) in enumerate(found) if hit),
                    baseline=builders)
    return rule


def average_rejection(build: Builder) -> Rule:
    """High at or above yesterday's 20-day average, close below it by at most 2%."""

    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        closes = frame.bars.adj_close
        highs = [h * a / c for h, a, c in zip(frame.bars.high, closes, frame.bars.close)]
        mean20 = ind.sma(list(closes), 20)
        signals, exits = [], set()
        for t in range(1, len(closes)):
            level = mean20[t - 1]
            if level is not None and highs[t] >= level and 0.98 * level <= closes[t] < level:
                signals.append(t)
            if frame.above_trend(t) and frame.above_trend(t - 1) is False:
                exits.add(t + 1)
        return _fixed(frame, signals, build, frozenset(exits))
    return rule


def triple_rsi(build: Builder) -> Rule:
    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        entries, exits = signal_bars(frame.bars.adj_close)
        return _fixed(frame, [t for t, hit in enumerate(entries) if hit], build,
                      frozenset(t + 1 for t, hit in enumerate(exits) if hit))
    return rule


def month_end_gate(build: Builder, *, vix_most: float | None, strict_ratio: bool, trend: str | None) -> Rule:
    """Month-end entries while VIX/VIX3M is under 1 (or at most 1), VIX is low enough and `trend` is in an uptrend."""

    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        signals = []
        for t in month_ends(frame.bars.dates):
            ratio, vix = frame.ratio[t], frame.vix[t]
            if ratio is None or vix is None or (ratio >= 1 if strict_ratio else ratio > 1):
                continue
            if vix_most is not None and vix > vix_most:
                continue
            if trend is not None:
                other = market.frames[trend]
                if not other.above_trend(other.sessions.last_on_or_before(frame.bars.dates[t])):
                    continue
            signals.append(t)
        return _fixed(frame, signals, build)
    return rule


def rich_volatility(build: Builder) -> Rule:
    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        found = vrp_entries(frame.bars, frame.iv_index, frame.iv_index_id)
        return _fixed(frame, [t for t, hit in enumerate(found) if hit], build)
    return rule


def ten_month_trend(build: Builder) -> Rule:
    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        sides = sma_timing_sides(frame.bars)
        ends = month_ends(frame.bars.dates)
        return _fixed(frame, [t for t in ends if sides[t] == 1], build, frozenset(t + 1 for t in ends))
    return rule


def expiry_week(build: Builder) -> Rule:
    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        inside = qc_calendar.opex_window(frame.bars.dates)
        starts = [t for t in range(1, len(inside)) if inside[t] and not inside[t - 1]]
        ends = frozenset(t for t in range(len(inside) - 1) if inside[t] and not inside[t + 1])
        return Plan(tuple(Entry(t - 1, t, build) for t in starts), ends, {"base": build})
    return rule


def turn_of_month(build: Builder) -> Rule:
    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        offsets = qc_calendar.month_offsets(frame.bars.dates)
        return Plan(tuple(Entry(t - 1, t, build) for t, (_, left) in enumerate(offsets) if left == -2 and t > 0),
                    frozenset(t for t, (number, _) in enumerate(offsets) if number == 3), {"base": build})
    return rule


def extreme_bar(build: Builder) -> Rule:
    """Long side only. The stop and the 3R target are checked on closes. A baseline trade uses the same stop, 5 basis
    points under the lowest low of the 10 sessions before it."""

    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        raw = frame.bars
        scale = [a / c for a, c in zip(raw.adj_close, raw.close)]
        bars = [Bar(t, raw.dates[t], raw.open[t] * f, raw.high[t] * f, raw.low[t] * f, raw.adj_close[t])
                for t, f in enumerate(scale)]
        config = StrategyConfig(direction="long")
        mean20 = ind.sma(list(raw.adj_close), config.trend_sma)
        signals, own = [], {}
        for t in range(config.swing_lookback, len(bars)):
            stop = min(bar.low for bar in bars[t - config.swing_lookback:t]) * (1 - config.stop_buffer_bps / 10_000)
            if detect_signal_at_bar(bars, t, mean20, config) is not None:
                signals.append(t)
            target = bars[t].close + 3 * (bars[t].close - stop)
            if target <= bars[t].close:
                continue  # the close is already under the stop: only the time exit is left
            hit = next((u for u in range(t + 1, len(bars)) if not stop < bars[u].close < target), None)
            own[t] = frozenset() if hit is None else frozenset({hit + 1})
        return _fixed(frame, signals, build, own=own)
    return rule


def average_cross(build: Builder, *, trail: float = 0.04) -> Rule:
    """20-day average crosses above the 50-day average; exit on the opposite cross or a trailing stop on closes."""

    def rule(market: Market, store: Store, symbol: str) -> Plan:
        frame = market.frames[symbol]
        closes = frame.bars.adj_close
        fast, slow = ind.sma(list(closes), 20), ind.sma(list(closes), 50)
        above = [None if a is None or b is None else a > b for a, b in zip(fast, slow)]
        signals, own = [], {}
        for t in range(1, len(closes)):
            if above[t] and above[t - 1] is False:
                signals.append(t)
            peak = closes[t]
            for u in range(t + 1, len(closes)):
                peak = max(peak, closes[u])
                if closes[u] <= (1 - trail) * peak:
                    own[t] = frozenset({u + 1})
                    break
        down = frozenset(t + 1 for t in range(1, len(closes)) if above[t] is False and above[t - 1])
        return _fixed(frame, signals, build, down, own)
    return rule


__all__ = ["Frame", "Market", "Rule", "around_events", "average_cross", "average_rejection", "cheap_volatility",
           "delta_condor", "downtrend", "event_session", "expiry_week", "extreme_bar", "log_returns",
           "month_end_gate", "month_ends", "near_money_iv", "next_day_condor", "ratio_recovery", "realized",
           "relief_bounce", "rich_volatility", "router", "sharp_fall", "sigma_vertical", "strongest",
           "ten_month_trend", "triple_rsi", "turn_of_month", "washout"]
