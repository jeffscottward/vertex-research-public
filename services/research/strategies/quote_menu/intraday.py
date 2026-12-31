"""Test 9 of the quote-menu study: four intraday rules traded as modelled 0DTE debit spreads. Research only.

No history of 0DTE quotes exists for these years, so the option prices are model prices: Black-Scholes, trading
time to 16:00, no skew. Volatility is the previous close of VIX or VXN times a factor by time of day. The factors
and the half-spreads are medians of the stored real SPY quotes (`calibrate`).
"""
from __future__ import annotations

import csv
import gzip
import math
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from pathlib import Path
from statistics import median
from zoneinfo import ZoneInfo

from strategies.noise_band_0dte import FileQuoteBook
from strategies.qc_ports.options import bs_price
from strategies.stoploss_premium.options import LEG_COMMISSION, Leg

from .harness import Trade
from .structures import payoff_range

NEW_YORK = ZoneInfo("America/New_York")
OPEN, CLOSE, LAST_EXIT = 570, 960, 945  # minutes of the day: 09:30, 16:00, 15:45
BAR = 5
FULL_DAY_BARS = 78
SESSION_MINUTES = 390 * 252
BUCKETS = (660, 840)  # 11:00 and 14:00
SAMPLE_MINUTES = (5, 30, 60, 120, 180, 240, 300, 360)  # session minutes that `calibrate` reads
WIDTHS = {"": 0.005, "0.3% wide": 0.003, "1.0% wide": 0.010}
CONTROL_SESSIONS = 10


@dataclass(frozen=True)
class Day:
    """One full session of 5-minute bars."""

    date: str
    open: tuple[float, ...]
    high: tuple[float, ...]
    low: tuple[float, ...]
    close: tuple[float, ...]
    volume: tuple[float, ...]

    def vwap(self) -> list[float]:
        """Volume-weighted average of the typical price through each bar."""
        out, money, size = [], 0.0, 0.0
        for high, low, close, volume in zip(self.high, self.low, self.close, self.volume):
            money += (high + low + close) / 3 * volume
            size += volume
            out.append(money / size if size > 0 else close)
        return out


@dataclass(frozen=True)
class Move:
    """A trade on the underlying: side +1 or -1, entry and exit bar (filled at the open of that bar)."""

    side: int
    entry: int
    exit: int


@dataclass(frozen=True)
class Model:
    """Volatility factor and half-spread per leg (USD) by time bucket."""

    factors: tuple[float, float, float]
    halves: tuple[float, float, float]


def bucket(minute: int) -> int:
    return sum(minute >= edge for edge in BUCKETS)


def minute_of(bar: int) -> int:
    return OPEN + BAR * bar


def load_days(path: Path, first: str, last: str) -> list[Day]:
    """Full sessions of an IBKR 5-minute file (UTC milliseconds). A session without all 78 bars is left out."""
    rows: dict[str, dict[int, tuple[float, ...]]] = defaultdict(dict)
    with gzip.open(path, "rt", newline="") as handle:
        for row in csv.DictReader(handle):
            local = datetime.fromtimestamp(int(row["timestamp"]) / 1000, UTC).astimezone(NEW_YORK)
            minute = local.hour * 60 + local.minute
            if OPEN <= minute < CLOSE:
                rows[local.date().isoformat()][(minute - OPEN) // BAR] = tuple(
                    float(row[key]) for key in ("open", "high", "low", "close", "volume"))
    out = []
    for day in sorted(rows):
        if first <= day <= last and len(rows[day]) == FULL_DAY_BARS:
            columns = tuple(zip(*(rows[day][number] for number in range(FULL_DAY_BARS))))
            out.append(Day(day, *columns))
    return out


LAST_BAR = (LAST_EXIT - OPEN) // BAR  # the bar that opens at 15:45


def gap_down_buy(day: Day, previous: float) -> Move | None:
    """9a: open 1% to 2% below the previous close; buy at 09:35, hold to 15:45."""
    gap = day.open[0] / previous - 1
    return Move(1, 1, LAST_BAR) if -0.02 <= gap <= -0.01 else None


def gap_range_break(day: Day, previous: float, *, bars: int = 3, gap_least: float = 0.002,
                    latest: int = 720) -> Move | None:
    """9b: break of the 15-minute range toward the previous close after a gap; target the previous close, stop on
    a close beyond the other side of the range."""
    gap = day.open[0] / previous - 1
    if abs(gap) < gap_least:
        return None
    side = 1 if gap < 0 else -1
    top, bottom = max(day.high[:bars]), min(day.low[:bars])
    for number in range(bars, len(day.close)):
        if minute_of(number + 1) > latest:
            return None
        if day.close[number] > top if side > 0 else day.close[number] < bottom:
            break
    else:
        return None
    entry = number + 1
    if side * (previous - day.open[entry]) <= 0:
        return None  # the gap is already filled: no target left
    for later in range(entry, LAST_BAR):
        reached = day.high[later] >= previous if side > 0 else day.low[later] <= previous
        stopped = day.close[later] < bottom if side > 0 else day.close[later] > top
        if reached or stopped:
            return Move(side, entry, min(later + 1, LAST_BAR))
    return Move(side, entry, LAST_BAR)


def range_width_pullback(day: Day, previous: float, *, bars: int = 6, latest: int = 900) -> Move | None:
    """9c: price moves one range width above the 30-minute range without a close under VWAP, then touches VWAP.
    Exit after three closes in a row under VWAP."""
    top, bottom = max(day.high[:bars]), min(day.low[:bars])
    level = day.vwap()
    broken = extended = False
    for number in range(bars, len(day.close)):
        if minute_of(number + 1) > latest:
            return None
        if extended and day.low[number] <= level[number - 1]:
            break
        broken = broken or day.high[number] > top
        if broken and not extended and day.close[number] < level[number]:
            return None
        extended = extended or day.high[number] >= top + (top - bottom)
    else:
        return None
    entry, under = number + 1, 0
    for later in range(entry, LAST_BAR):
        under = under + 1 if day.close[later] < level[later] else 0
        if under == 3:
            return Move(1, entry, min(later + 1, LAST_BAR))
    return Move(1, entry, LAST_BAR)


def last_half_hour(day: Day, previous: float) -> Move | None:
    """9d: at 15:30 take the direction of the move since the previous close; exit at 15:55."""
    entry = (930 - OPEN) // BAR
    move = day.open[entry] - previous
    return None if move == 0 else Move(1 if move > 0 else -1, entry, (955 - OPEN) // BAR)


RULES: tuple[tuple[str, str, Callable[[Day, float], Move | None]], ...] = (
    ("9a", "Gap-down buy", gap_down_buy), ("9b", "Opening range break with gap", gap_range_break),
    ("9c", "Range-width breakout, VWAP touch", range_width_pullback), ("9d", "Last 30 minutes", last_half_hour))


def implied_volatility(right: str, spot: float, strike: float, years: float, price: float) -> float | None:
    """Black-Scholes volatility of a price by bisection; None outside 1% to 500%."""
    low, high = 0.01, 5.0
    if not bs_price(right, spot, strike, years, 0.0, 0.0, low) < price < bs_price(right, spot, strike, years, 0.0,
                                                                                  0.0, high):
        return None
    for _ in range(60):
        middle = (low + high) / 2
        if bs_price(right, spot, strike, years, 0.0, 0.0, middle) < price:
            low = middle
        else:
            high = middle
    return (low + high) / 2


def spread_value(side: int, spot: float, strikes: tuple[float, float], minute: int, volatility: float) -> float:
    """Model value of the debit spread (long strike, short strike)."""
    right = "call" if side > 0 else "put"
    years = max(CLOSE - minute, 1) / SESSION_MINUTES
    near, far = (bs_price(right, spot, strike, years, 0.0, 0.0, volatility) for strike in strikes)
    return min(abs(strikes[1] - strikes[0]), max(0.0, near - far))


def model_trade(symbol: str, day: Day, move: Move, level: float, model: Model, width: float,
                known: str = "") -> Trade | None:
    """One modelled trade. `level` is the previous close of the volatility index as a share (0.15 = 15%), `known` the
    previous session, whose data the rule knows."""
    start, end = minute_of(move.entry), minute_of(move.exit)
    spot, later = day.open[move.entry], day.open[move.exit]
    near = float(round(spot))
    far = near + move.side * max(1.0, float(round(width * spot)))
    volatility = level * model.factors[bucket(start)]
    entry_mid = spread_value(move.side, spot, (near, far), start, volatility)
    exit_mid = spread_value(move.side, later, (near, far), end, level * model.factors[bucket(end)])
    right = "call" if move.side > 0 else "put"
    low, high = payoff_range((Leg(right, near, 1), Leg(right, far, -1)))
    cross, fee = 2 * model.halves[bucket(start)], 2 * LEG_COMMISSION
    if entry_mid <= 0 or entry_mid + cross >= high:
        return None
    return Trade(symbol, known or day.date, day.date, day.date, day.date, "base", "time", entry_mid, exit_mid,
                 entry_mid - low + cross + 2 * fee, high - entry_mid, cross + 2 * model.halves[bucket(end)], 2 * fee,
                 2, 2, ())


def run_rule(symbol: str, days: Sequence[Day], closes: Mapping[str, float], levels: Mapping[str, float], model: Model,
             rule: Callable[[Day, float], Move | None], width: float,
             before: Mapping[str, str] | None = None) -> tuple[list[Trade], list[float | None]]:
    """(trades, mean control result of each trade). `closes` and `levels` map a session to the previous close of
    the symbol and of its volatility index, `before` to the previous session. The control repeats the side, the entry and the exit bar on the
    10 stored sessions before and the 10 after."""
    trades, controls = [], []
    for number, day in enumerate(days):
        previous, level = closes.get(day.date), levels.get(day.date)
        if previous is None or level is None:
            continue
        move = rule(day, previous)
        trade = None if move is None else model_trade(symbol, day, move, level, model, width,
                                                        (before or {}).get(day.date, ""))
        if move is None or trade is None:
            continue
        around = []
        for other in range(max(0, number - CONTROL_SESSIONS), min(len(days), number + CONTROL_SESSIONS + 1)):
            near = levels.get(days[other].date)
            if other != number and near is not None:
                made = model_trade(symbol, days[other], move, near, model, width)
                if made is not None:
                    around.append(made.result())
        trades.append(trade)
        controls.append(sum(around) / len(around) if around else None)
    return trades, controls


def _quantile(values: Sequence[float], share: float) -> float:
    ordered = sorted(values)
    place = share * (len(ordered) - 1)
    low = math.floor(place)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (place - low)


def calibrate(root: Path, levels: Mapping[str, float]) -> tuple[Model, Model, Model, int]:
    """(median, lower-quartile, upper-quartile) models and the number of sessions, from the stored SPY quotes.
    The underlying is read from put-call parity at the strike where call and put prices are nearest."""
    book = FileQuoteBook(root)
    factors: tuple[list[float], ...] = ([], [], [])
    halves: tuple[list[float], ...] = ([], [], [])
    sessions: set[date] = set()
    for day in book.days():
        level = levels.get(day.isoformat())
        if not level:
            continue
        strikes = sorted(set(book.strikes(day)))
        for minute in SAMPLE_MINUTES:
            pairs = []
            for strike in strikes:
                call, put = book.quote(day, minute, "C", strike), book.quote(day, minute, "P", strike)
                if call and put and min(call[0], put[0]) > 0 and call[1] >= call[0] and put[1] >= put[0]:
                    pairs.append((strike, call, put))
            if not pairs:
                continue
            strike, call, put = min(pairs, key=lambda row: abs(sum(row[1]) - sum(row[2])))
            mids = (sum(call) / 2, sum(put) / 2)
            spot = strike + mids[0] - mids[1]
            years = (390 - minute) / SESSION_MINUTES
            found = [implied_volatility(right, spot, strike, years, price)
                     for right, price in zip(("call", "put"), mids)]
            good = [value for value in found if value is not None]
            if not good:
                continue
            place = bucket(OPEN + minute)
            factors[place].append(sum(good) / len(good) / level)
            halves[place].extend([(call[1] - call[0]) / 2, (put[1] - put[0]) / 2])
            sessions.add(day)

    def model(share: float) -> Model:
        return Model(tuple(_quantile(row, share) for row in factors), tuple(max(0.005, median(row)) for row in halves))
    return model(0.5), model(0.25), model(0.75), len(sessions)
