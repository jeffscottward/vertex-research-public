"""Pure bar helpers for the second batch of @figuringoutmoney checks: OHLC files, the NAAIM table, a rising
support line, a daily reversal candle and the Holy Grail buy-stop trade (standard library plus the repo
indicators)."""
from __future__ import annotations

import csv
import math
import statistics
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime
from html.parser import HTMLParser
from pathlib import Path

from indicators import adx, ema


@dataclass(frozen=True, slots=True)
class Ohlc:
    days: list[date]
    open: list[float]
    high: list[float]
    low: list[float]
    close: list[float]
    dropped: int = 0  # rows without four positive prices, or with the open or close clearly outside the range


def _price(text: str | None) -> float | None:
    try:
        value = float(text or "")
    except ValueError:
        return None
    return value if math.isfinite(value) and value > 0.0 else None


RANGE_TOLERANCE = 1e-9  # dividend adjustment leaves the open or close up to ~2e-16 outside the high-low range


def load_ohlc(path: Path) -> Ohlc:
    """Daily bars of a fetched file (date,open,high,low,close[,source]).

    An open or close within RANGE_TOLERANCE (relative) outside the high-low range is rounding from the
    dividend adjustment and is clamped into the range. Bars with a missing or non-positive price, a high
    below the low, or an open or close further outside the range are dropped and counted."""
    days: list[date] = []
    columns: dict[str, list[float]] = {"open": [], "high": [], "low": [], "close": []}
    dropped = 0
    with path.open(newline="") as handle:
        for record in csv.DictReader(handle):
            values = [value for value in (_price(record.get(key)) for key in columns) if value is not None]
            if len(values) < len(columns) or not all(
                    values[2] * (1 - RANGE_TOLERANCE) <= values[i] <= values[1] * (1 + RANGE_TOLERANCE)
                    for i in (0, 3)):
                dropped += 1
                continue
            high, low = values[1], values[2]
            values[0], values[3] = (min(max(values[i], low), high) for i in (0, 3))
            days.append(date.fromisoformat(record["date"]))
            for key, value in zip(columns, values, strict=True):
                columns[key].append(value)
    return Ohlc(days, columns["open"], columns["high"], columns["low"], columns["close"], dropped)


def restrict(bars: Ohlc, keep: set[date]) -> Ohlc:
    """The bars whose date is in ``keep`` (to align two instruments on common dates)."""
    index = [t for t, day in enumerate(bars.days) if day in keep]
    return Ohlc([bars.days[t] for t in index], [bars.open[t] for t in index], [bars.high[t] for t in index],
                [bars.low[t] for t in index], [bars.close[t] for t in index], bars.dropped)


def load_weekly(path: Path) -> dict[date, float]:
    """A weekly survey file (date,value); rows without a number are skipped."""
    out: dict[date, float] = {}
    with path.open(newline="") as handle:
        for record in csv.DictReader(handle):
            try:
                value = float(record.get("value") or "")
            except ValueError:
                continue
            if math.isfinite(value):
                out[date.fromisoformat(record["date"])] = value
    return out


class _Rows(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.rows: list[list[str]] = []
        self._cell: list[str] | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "tr":
            self.rows.append([])
        elif tag in ("td", "th"):
            self._cell = []

    def handle_endtag(self, tag: str) -> None:
        if tag in ("td", "th") and self._cell is not None and self.rows:
            self.rows[-1].append("".join(self._cell).strip())
            self._cell = None

    def handle_data(self, data: str) -> None:
        if self._cell is not None:
            self._cell.append(data)


def parse_naaim_table(html: str) -> dict[date, float]:
    """NAAIM Exposure Index readings of the public table page (Date MM/DD/YYYY, then the NAAIM Number)."""
    parser = _Rows()
    parser.feed(html)
    out: dict[date, float] = {}
    for row in parser.rows:
        if len(row) < 2:
            continue
        try:
            day = datetime.strptime(row[0], "%m/%d/%Y").date()
            value = float(row[1].replace(",", ""))
        except ValueError:
            continue
        out[day] = value
    return out


def support_line(values: Sequence[float]) -> tuple[float, float]:
    """Least-squares slope through ``values`` (x = 0..n-1), shifted down to touch the lowest point: a support
    line under every value. Returns (intercept, slope); needs at least two values."""
    n = len(values)
    mean_x, mean_y = (n - 1) / 2.0, statistics.fmean(values)
    slope = (math.fsum((x - mean_x) * (y - mean_y) for x, y in enumerate(values))
             / math.fsum((x - mean_x) ** 2 for x in range(n)))
    intercept = min(y - slope * x for x, y in enumerate(values))
    return intercept, slope


def support_breaks(values: Sequence[float], window: int) -> list[bool]:
    """True where the value closes below the rising support line of the previous ``window`` values,
    extended one step (the line is fixed before the bar it tests)."""
    flags = [False] * len(values)
    for t in range(window, len(values)):
        intercept, slope = support_line(values[t - window : t])
        flags[t] = slope > 0.0 and values[t] < intercept + slope * window
    return flags


def reversal_lows(bars: Ohlc, lookback: int) -> list[bool]:
    """Bullish reversal from a fresh low: the low is under every low of the previous ``lookback`` bars, and
    the bar closes above its open and above the previous close."""
    flags = [False] * len(bars.close)
    for t in range(lookback, len(bars.close)):
        flags[t] = (bars.low[t] < min(bars.low[t - lookback : t]) and bars.close[t] > bars.open[t]
                    and bars.close[t] > bars.close[t - 1])
    return flags


def stalls_after_stretch(closes: Sequence[float], window: int) -> list[bool]:
    """A red bar after a stretch higher: the previous close is above the average of the ``window`` closes
    before it, and this close is lower than the previous close."""
    flags = [False] * len(closes)
    for t in range(window + 1, len(closes)):
        flags[t] = closes[t - 1] > statistics.fmean(closes[t - 1 - window : t - 1]) and closes[t] < closes[t - 1]
    return flags


ADX_PERIOD = 14
EMA_PERIOD = 20
ADX_LEVEL = 30.0
ADX_RISE_BARS = 5
SWING_BARS = 20  # the target is the highest high of this many bars before the setup bar
FILL_BARS = 3  # the buy-stop stays open this many bars after the setup bar
HOLD_BARS = 20  # time stop: exit at the close this many bars after the entry bar


def holy_grail_setups(bars: Ohlc) -> list[int]:
    """Raschke and Connors' Holy Grail setup bars: on the previous bar the 14-day ADX is above 30 and higher
    than 5 bars before, +DI is above -DI and the close is above the 20-day EMA; this bar's low touches the
    20-day EMA (a pullback in a strong uptrend)."""
    lines = adx(bars.high, bars.low, bars.close, ADX_PERIOD)
    average = ema(bars.close, EMA_PERIOD)
    setups: list[int] = []
    for t in range(ADX_RISE_BARS + 1, len(bars.close)):
        p = t - 1
        values = [lines.adx[p], lines.adx[p - ADX_RISE_BARS], lines.plus_di[p], lines.minus_di[p], average[p],
                  average[t]]
        known = [value for value in values if value is not None]
        if len(known) < len(values):
            continue
        strength, earlier, plus, minus, line_before, line_now = known
        if (strength > ADX_LEVEL and strength > earlier and plus > minus and bars.close[p] > line_before
                and bars.low[t] <= line_now):
            setups.append(t)
    return setups


@dataclass(frozen=True, slots=True)
class Trade:
    setup: int
    entry_bar: int
    entry: float
    exit_bar: int
    exit: float
    reason: str  # stop, target or time

    @property
    def ret(self) -> float:
        return self.exit / self.entry - 1.0


def buy_stop_trade(bars: Ohlc, t: int) -> Trade | None:
    """The trade of a buy-stop one tick above the high of setup bar ``t``.

    Fill: the first of the next FILL_BARS bars whose high is above the setup high, at the higher of its open
    and the setup high. Stop: the setup bar's low (the pullback low). Target: the highest high of the
    SWING_BARS bars before the setup, when it is above the entry. A bar that reaches both the stop and the
    target counts as a stop (the bar order is unknown), and a stop on the entry bar exits at the stop. Exit at
    the close HOLD_BARS bars after the entry otherwise. None when nothing fills or the time window is not
    complete. Costs and slippage beyond gaps are not modeled."""
    n = len(bars.close)
    trigger, stop = bars.high[t], bars.low[t]
    entry_bar = next((j for j in range(t + 1, min(t + 1 + FILL_BARS, n)) if bars.high[j] > trigger), None)
    if entry_bar is None or entry_bar + HOLD_BARS >= n:
        return None
    entry = max(bars.open[entry_bar], trigger)
    target = max(bars.high[t - SWING_BARS : t]) if t >= SWING_BARS else None
    if target is not None and target <= entry:
        target = None
    for k in range(entry_bar, entry_bar + HOLD_BARS + 1):
        if bars.low[k] <= stop:
            price = stop if k == entry_bar else min(bars.open[k], stop)
            return Trade(t, entry_bar, entry, k, price, "stop")
        if k > entry_bar and target is not None and bars.high[k] >= target:
            return Trade(t, entry_bar, entry, k, max(bars.open[k], target), "target")
    last = entry_bar + HOLD_BARS
    return Trade(t, entry_bar, entry, last, bars.close[last], "time")
