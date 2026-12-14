"""FlexTiger "Santa" re-entry checklist: the six signs as pure arithmetic (research only).

Rules: docs/specs/research/flextiger-santa-checklist.md (frozen 2026-12-14). Every sign has one
definite state (MET or NOT MET) with its value, threshold, reason and data date; there is no
unknown state. S5 and S6 are Vertex proxies for the author's proprietary InstFlow indicator and
are always labeled PROXY. No network, no orders, no broker or engine import.
"""
from __future__ import annotations

from bisect import bisect_right
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta

from strategies.qc_ports.calendar import is_nyse_holiday

MACD_FAST, MACD_SLOW, MACD_SIGNAL = 12, 26, 9
MACD_MIN_CLOSES = 35
RETURN_SESSIONS = 21
LENDER_HOLD_SESSIONS = 3
COUNT_THRESHOLD = 4
FUNDING_STRESS_BILLIONS = 25.0
FUNDING_LOOKBACK = 5

SYMBOLS = ("QQQ", "SPY", "HYG", "IEF", "XLK", "XLY", "XLP", "XLU")
GROWTH = ("XLK", "XLY")
SAFETY = ("XLP", "XLU")


@dataclass(frozen=True)
class Series:
    """Daily bars of one symbol, oldest first. `close` is split-adjusted, `adj` includes dividends."""

    symbol: str
    dates: tuple[date, ...]
    close: tuple[float, ...]
    adj: tuple[float, ...]

    def index_on_or_before(self, day: date) -> int:
        """Index of the last bar on or before `day`; -1 when there is none."""
        return bisect_right(self.dates, day) - 1


@dataclass(frozen=True)
class Sign:
    id: str
    name: str
    met: bool
    value: str
    threshold: str
    reason: str
    data_date: date
    proxy: bool = False
    warmup: bool = False


@dataclass(frozen=True)
class Checklist:
    as_of: date
    signs: tuple[Sign, ...]

    @property
    def met(self) -> int:
        return sum(1 for sign in self.signs if sign.met)

    @property
    def count_reached(self) -> bool:
        return self.met >= COUNT_THRESHOLD


def ema(values: Sequence[float], n: int) -> list[float]:
    k = 2.0 / (n + 1)
    out: list[float] = []
    for value in values:
        out.append(value if not out else value * k + out[-1] * (1 - k))
    return out


def macd(closes: Sequence[float]) -> tuple[list[float], list[float]]:
    """MACD line and histogram (12, 26, 9) of a close series."""
    line = [fast - slow for fast, slow in zip(ema(closes, MACD_FAST), ema(closes, MACD_SLOW))]
    signal = ema(line, MACD_SIGNAL)
    return line, [value - sig for value, sig in zip(line, signal)]


def is_session(day: date) -> bool:
    return day.weekday() < 5 and not is_nyse_holiday(day)


def week_key(day: date) -> tuple[int, int]:
    iso = day.isocalendar()
    return (iso[0], iso[1])


def month_key(day: date) -> tuple[int, int]:
    return (day.year, day.month)


def period_complete(day: date, key: Callable[[date], tuple[int, int]]) -> bool:
    """True when no NYSE session remains after `day` in its week or month."""
    probe = day + timedelta(days=1)
    while key(probe) == key(day):
        if is_session(probe):
            return False
        probe += timedelta(days=1)
    return True


@dataclass(frozen=True)
class Periodic:
    """Period closes of one series (one close per week or month) with MACD, for point-in-time use."""

    group_of_bar: tuple[int, ...]
    last_day: tuple[date, ...]
    line: tuple[float, ...]
    hist: tuple[float, ...]
    key: Callable[[date], tuple[int, int]]

    @classmethod
    def build(cls, series: Series, key: Callable[[date], tuple[int, int]]) -> Periodic:
        groups: list[int] = []
        closes: list[float] = []
        last_day: list[date] = []
        previous: tuple[int, int] | None = None
        for day, close in zip(series.dates, series.close):
            if key(day) != previous:
                previous = key(day)
                closes.append(close)
                last_day.append(day)
            else:
                closes[-1] = close
                last_day[-1] = day
            groups.append(len(closes) - 1)
        line, hist = macd(closes)
        return cls(tuple(groups), tuple(last_day), tuple(line), tuple(hist), key)

    def completed(self, series: Series, day: date) -> int:
        """Number of completed periods as of the close of `day`."""
        index = series.index_on_or_before(day)
        if index < 0:
            return 0
        group = self.group_of_bar[index]
        return group + 1 if period_complete(series.dates[index], self.key) else group


def _fmt(value: float) -> str:
    return f"{value:+.2f}"


def _warmup(sign_id: str, name: str, day: date, threshold: str, what: str, proxy: bool = False) -> Sign:
    return Sign(sign_id, name, False, "none", threshold, f"warm-up: {what}", day, proxy, warmup=True)


def sign_sellers_tired(qqq: Series, weekly: Periodic, day: date) -> Sign:
    name, threshold = "QQQ sellers getting tired", "weekly hist < 0, 3 rises in a row"
    done = weekly.completed(qqq, day)
    if done < MACD_MIN_CLOSES + 3:
        return _warmup("S1", name, day, threshold, "fewer than 38 completed weeks")
    h = weekly.hist[done - 4:done]
    rising = h[3] > h[2] > h[1] > h[0]
    met = h[3] < 0 and rising
    value = " → ".join(f"{x:.2f}" for x in h)
    if met:
        reason = "three shrinking negative weekly bars"
    elif h[3] >= 0:
        reason = "weekly histogram is at or above 0"
    else:
        reason = "negative bars not all shrinking"
    return Sign("S1", name, met, value, threshold, reason, weekly.last_day[done - 1])


def spread(a: Series, b: Series, day: date) -> float | None:
    """r21(a) − r21(b) in percentage points at session `day`; None when either has no bar that day."""
    ia, ib = a.index_on_or_before(day), b.index_on_or_before(day)
    if ia < RETURN_SESSIONS or ib < RETURN_SESSIONS or a.dates[ia] != day or b.dates[ib] != day:
        return None
    ra = a.adj[ia] / a.adj[ia - RETURN_SESSIONS] - 1
    rb = b.adj[ib] / b.adj[ib - RETURN_SESSIONS] - 1
    return (ra - rb) * 100


def basket_spread(series: Mapping[str, Series], long: Sequence[str], short: Sequence[str],
                  day: date) -> float | None:
    def basket(names: Sequence[str]) -> float | None:
        values: list[float] = []
        for name in names:
            s = series[name]
            i = s.index_on_or_before(day)
            if i < RETURN_SESSIONS or s.dates[i] != day:
                return None
            values.append(s.adj[i] / s.adj[i - RETURN_SESSIONS] - 1)
        return sum(values) / len(values)

    up, down = basket(long), basket(short)
    if up is None or down is None:
        return None
    return (up - down) * 100


def sign_lenders(hyg: Series, ief: Series, sessions: Sequence[date]) -> Sign:
    """`sessions`: the last LENDER_HOLD_SESSIONS completed sessions, oldest first."""
    name, threshold = "Lenders back above the line", "HYG−IEF r21 > 0 on 3 sessions"
    day = sessions[-1]
    values = [spread(hyg, ief, s) for s in sessions]
    if len(sessions) < LENDER_HOLD_SESSIONS or any(v is None for v in values):
        return _warmup("S2", name, day, threshold, "HYG or IEF has no 21-session history on these days")
    numbers = [v for v in values if v is not None]
    met = all(v > 0 for v in numbers)
    above = sum(1 for v in numbers if v > 0)
    reason = ("credit led Treasuries on all 3 sessions" if met
              else f"above 0 on {above} of 3 sessions")
    return Sign("S2", name, met, " → ".join(f"{v:+.2f} pt" for v in numbers), threshold, reason, day)


def sign_growth(series: Mapping[str, Series], day: date) -> Sign:
    name, threshold = "Growth beating safety", "(XLK+XLY)−(XLP+XLU) r21 > 0"
    value = basket_spread(series, GROWTH, SAFETY, day)
    if value is None:
        return _warmup("S3", name, day, threshold, "a basket member has no 21-session history on this day")
    met = value > 0
    reason = "growth led safety" if met else "growth trailed safety"
    return Sign("S3", name, met, f"{value:+.2f} pt", threshold, reason, day)


def sign_macd_up(qqq: Series, qqq_w: Periodic, spy: Series, spy_w: Periodic, day: date) -> Sign:
    name, threshold = "Weekly MACD lines turned up", "QQQ and SPY weekly MACD up vs prior week"
    dq, ds = qqq_w.completed(qqq, day), spy_w.completed(spy, day)
    if min(dq, ds) < MACD_MIN_CLOSES + 1:
        return _warmup("S4", name, day, threshold, "fewer than 36 completed weeks")
    q_now, q_prev = qqq_w.line[dq - 1], qqq_w.line[dq - 2]
    s_now, s_prev = spy_w.line[ds - 1], spy_w.line[ds - 2]
    q_up, s_up = q_now > q_prev, s_now > s_prev
    met = q_up and s_up
    value = f"QQQ {q_prev:.2f} → {q_now:.2f}; SPY {s_prev:.2f} → {s_now:.2f}"
    if met:
        reason = "both weekly MACD lines rose"
    else:
        falling = [name for name, up in (("QQQ", q_up), ("SPY", s_up)) if not up]
        reason = f"not rising: {', '.join(falling)}"
    return Sign("S4", name, met, value, threshold, reason, min(qqq_w.last_day[dq - 1], spy_w.last_day[ds - 1]))


def sign_instflow_proxy(sign_id: str, series: Series, monthly: Periodic, day: date) -> Sign:
    name = f"InstFlow green arrow on {series.symbol} (PROXY)"
    threshold = "monthly MACD hist > 0"
    done = monthly.completed(series, day)
    if done < MACD_MIN_CLOSES:
        return _warmup(sign_id, name, day, threshold, "fewer than 35 completed months", proxy=True)
    value = monthly.hist[done - 1]
    met = value > 0
    reason = "monthly histogram above 0" if met else "monthly histogram at or below 0"
    return Sign(sign_id, name, met, _fmt(value), threshold, reason, monthly.last_day[done - 1], proxy=True)


@dataclass(frozen=True)
class Book:
    """Daily series of the eight symbols plus their weekly and monthly MACD tables."""

    series: Mapping[str, Series]
    weekly: Mapping[str, Periodic]
    monthly: Mapping[str, Periodic]

    @classmethod
    def build(cls, series: Mapping[str, Series]) -> Book:
        missing = [name for name in SYMBOLS if name not in series]
        if missing:
            raise ValueError(f"missing series: {', '.join(missing)}")
        weekly = {name: Periodic.build(series[name], week_key) for name in ("QQQ", "SPY")}
        monthly = {name: Periodic.build(series[name], month_key) for name in ("QQQ", "SPY")}
        return cls(series, weekly, monthly)

    def sessions(self) -> tuple[date, ...]:
        """The evaluation axis: QQQ sessions."""
        return self.series["QQQ"].dates

    def evaluate(self, day: date) -> Checklist:
        """The checklist at the close of session `day` (point in time: bars up to `day` only)."""
        s = self.series
        axis = self.sessions()
        end = bisect_right(axis, day)
        hold = list(axis[max(0, end - LENDER_HOLD_SESSIONS):end]) or [day]
        signs = (
            sign_sellers_tired(s["QQQ"], self.weekly["QQQ"], day),
            sign_lenders(s["HYG"], s["IEF"], hold),
            sign_growth(s, day),
            sign_macd_up(s["QQQ"], self.weekly["QQQ"], s["SPY"], self.weekly["SPY"], day),
            sign_instflow_proxy("S5", s["QQQ"], self.monthly["QQQ"], day),
            sign_instflow_proxy("S6", s["SPY"], self.monthly["SPY"], day),
        )
        return Checklist(day, signs)


def funding_stress(observations: Sequence[tuple[date, float]] | None) -> tuple[str, str]:
    """Context flag L1 from FRED RPONTTLD (USD billions), oldest first: ON, OFF or UNAVAILABLE."""
    recent = list(observations or [])[-FUNDING_LOOKBACK:]
    if not recent:
        return "UNAVAILABLE", "UNAVAILABLE: no FRED RPONTTLD data in this run (context only; the count is unchanged)"
    day, peak = max(recent, key=lambda row: row[1])
    state = "ON" if peak >= FUNDING_STRESS_BILLIONS else "OFF"
    return state, (f"{state}: largest Fed repo use of the last {len(recent)} FRED days {peak:.1f} bn "
                   f"on {day.isoformat()} (threshold {FUNDING_STRESS_BILLIONS:.0f} bn)")


def flips(before: Checklist, after: Checklist) -> list[tuple[Sign, Sign]]:
    return [(old, new) for old, new in zip(before.signs, after.signs) if old.met != new.met]


def count_crossing(before: Checklist, after: Checklist) -> str | None:
    """M3: count-reached when the count rises to COUNT_THRESHOLD or more, count-dropped when it falls
    below it, None otherwise."""
    if after.count_reached and not before.count_reached:
        return "count-reached"
    if before.count_reached and not after.count_reached:
        return "count-dropped"
    return None


def common_end(series: Mapping[str, Series]) -> date:
    """The latest date on which every series has a bar is at most this: the earliest last bar."""
    return min(s.dates[-1] for s in series.values())


def trim(series: Series, end: date) -> Series:
    """Bars on or before `end`."""
    n = series.index_on_or_before(end) + 1
    return Series(series.symbol, series.dates[:n], series.close[:n], series.adj[:n])
