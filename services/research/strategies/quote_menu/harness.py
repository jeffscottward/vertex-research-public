"""Trade life cycle and account math of the quote-menu study (pure Python).

A trade opens and closes at end-of-day quotes, crosses the bid/ask spread on every leg and pays commission. The
units are USD per share of the underlying; a return is in shares of account value for a trade whose maximum loss
(entry cost included) is RISK_SHARE of the account.
"""
from __future__ import annotations

import math
from bisect import bisect_left, bisect_right
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field

from strategies.stoploss_premium.options import LEG_COMMISSION
from strategies.stoploss_premium.real_quotes import OptionQuote

from .store import Store, dte
from .structures import MAX_SPREAD_RATIO, Builder, Structure, middle, payoff, payoff_range

RISK_SHARE = 0.01
OWNER_EXIT_SESSIONS = 3
STUB_SPREAD = 0.50  # USD: a wider quote that is also wider than half its mid is no price


@dataclass(frozen=True)
class Sessions:
    """Trading days of one symbol with the raw close."""

    dates: tuple[str, ...]
    close: tuple[float, ...]

    def __post_init__(self) -> None:
        if len(self.dates) != len(self.close) or any(b <= a for a, b in zip(self.dates, self.dates[1:])):
            raise ValueError("Sessions need one close per date, dates in order")

    def last_on_or_before(self, day: str) -> int:
        return bisect_right(self.dates, day) - 1

    def first_on_or_after(self, day: str) -> int:
        return bisect_left(self.dates, day)


@dataclass(frozen=True)
class ExitRule:
    """Exits of one arm. `profit_share` is a share of the maximum profit at mid; `min_dte` closes on the first
    session with that many calendar days left or fewer; `max_sessions` counts sessions after the entry."""

    profit_share: float | None = None
    min_dte: int | None = None
    max_sessions: int | None = None
    owner_rule: bool = True


@dataclass(frozen=True)
class Trade:
    symbol: str
    signal_day: str
    entry_day: str
    exit_day: str
    expiration: str
    label: str
    reason: str
    entry_mid: float
    exit_mid: float
    max_loss: float
    max_profit: float
    spread_cost: float
    commission: float
    legs: int
    sides: int
    marks: tuple[tuple[str, float], ...] = field(repr=False)  # (day, open result at 1x cost) before the exit day

    @property
    def gross(self) -> float:
        return self.exit_mid - self.entry_mid

    def net(self, cost: float = 1.0) -> float:
        return self.gross - cost * (self.spread_cost + self.commission)

    def result(self, cost: float = 1.0) -> float:
        """Share of the account won or lost."""
        return RISK_SHARE * self.net(cost) / self.max_loss


def executable(quote: OptionQuote) -> bool:
    """False for a stub quote such as 0.07 bid, 2.47 ask."""
    spread = quote.ask - quote.bid
    return quote.ask > 0 and (spread <= STUB_SPREAD or spread <= MAX_SPREAD_RATIO * middle(quote))


def run_trade(store: Store, sessions: Sessions, symbol: str, signal: int, entry: int, structure: Structure,
              rule: ExitRule, exits: Collection[int] = (), label: str = "") -> Trade | None:
    """Follow one structure from session `entry` to its exit. `exits` holds the sessions on which a signal exit
    trades. None when the data ends before the exit. An exit waits while a leg has no executable quote, or while the
    price at bid and ask is worse than the lowest payoff (holding to expiry is then better)."""
    legs = structure.legs
    low, high = payoff_range(legs)
    entry_mid, entry_cross = structure.mid, structure.crossing
    entry_fee = LEG_COMMISSION * sum(abs(leg.qty) for leg in legs)
    max_loss = entry_mid - low + entry_cross + 2 * entry_fee
    max_profit = high - entry_mid
    entry_day = sessions.dates[entry]
    # An expiry after the last stored session: the trade can still close before the data ends.
    settle = (sessions.last_on_or_before(structure.expiration) if structure.expiration <= sessions.dates[-1]
              else len(sessions.dates) + OWNER_EXIT_SESSIONS)
    if settle <= entry:
        return None
    quotes = store.history(symbol, structure.expiration, [(leg.strike, leg.right) for leg in legs], entry_day,
                           structure.expiration)
    halves = [quote.half_spread for quote in structure.quotes]
    value = entry_mid
    marks: list[tuple[str, float]] = [(entry_day, -entry_cross - entry_fee)]
    pending = ""  # an exit that waits for an executable price

    def close(day: str, reason: str, exit_mid: float, cross: float, fee: float) -> Trade:
        return Trade(symbol, sessions.dates[signal], entry_day, day, structure.expiration, label, reason, entry_mid,
                     exit_mid, max_loss, max_profit, entry_cross + cross, entry_fee + fee,
                     sum(abs(leg.qty) for leg in legs), 2, tuple(marks))

    for index in range(entry + 1, min(settle + 1, len(sessions.dates))):
        day = sessions.dates[index]
        if index == settle:
            spot = sessions.close[index]
            live = [(leg, half) for leg, half in zip(legs, halves) if payoff((leg,), spot) != 0]
            return close(day, "expiry", payoff(legs, spot), sum(abs(leg.qty) * half for leg, half in live),
                         LEG_COMMISSION * sum(abs(leg.qty) for leg, _ in live))
        found = quotes.get(day, {})
        rows = [found.get((leg.strike, leg.right)) for leg in legs]
        quoted = all(row is not None and executable(row) for row in rows)
        if quoted:
            value = sum(leg.qty * middle(row) for leg, row in zip(legs, rows) if row is not None)
            halves = [row.half_spread for row in rows if row is not None]
        profit = value - entry_mid
        cross = sum(abs(leg.qty) * half for leg, half in zip(legs, halves))
        if_closed = profit - entry_cross - cross - 2 * entry_fee
        reason = pending
        if not reason and quoted and rule.profit_share is not None and math.isfinite(max_profit) \
                and if_closed >= rule.profit_share * max_profit:
            reason = "profit"
        if not reason and index in exits:
            reason = "signal"
        if not reason and ((rule.min_dte is not None and dte(day, structure.expiration) <= rule.min_dte)
                           or (rule.max_sessions is not None and index - entry >= rule.max_sessions)):
            reason = "time"
        if not reason and rule.owner_rule and settle - index <= OWNER_EXIT_SESSIONS and if_closed < 0:
            reason = "owner"
        if reason and quoted and value - cross >= low:
            return close(day, reason, value, cross, entry_fee)
        pending = reason
        marks.append((day, min(high, max(low, value)) - entry_mid - entry_cross - entry_fee))
    return None


def account_returns(trades: Sequence[Trade], dates: Sequence[str], cost: float = 1.0) -> list[float]:
    """Daily account return on each date, open trades at mid. The sizes are fixed at entry; returns add up."""
    place = {day: number for number, day in enumerate(dates)}
    out = [0.0] * len(dates)
    for trade in trades:
        scale = RISK_SHARE / trade.max_loss
        before = 0.0
        extra = (cost - 1.0) * (trade.spread_cost + trade.commission)
        for number, (day, mark) in enumerate(trade.marks):
            change = mark - before - (extra if number == 0 else 0.0)
            before = mark
            if day in place:
                out[place[day]] += scale * change
        if trade.exit_day in place:
            out[place[trade.exit_day]] += scale * (trade.net(1.0) - before)
    return out


def max_drawdown(returns: Sequence[float]) -> float:
    """Largest fall from a high of the compounded curve, as a number at or below 0."""
    level = peak = 1.0
    worst = 0.0
    for value in returns:
        level *= 1.0 + value
        peak = max(peak, level)
        worst = min(worst, level / peak - 1.0)
    return worst


def sharpe(returns: Sequence[float]) -> float | None:
    """Per-day Sharpe ratio (not annualized); None without variation."""
    count = len(returns)
    if count < 2:
        return None
    mean = sum(returns) / count
    variance = sum((value - mean) ** 2 for value in returns) / (count - 1)
    return None if variance <= 0 else mean / math.sqrt(variance)


@dataclass(frozen=True)
class Entry:
    """One signal: signal session, entry session, how to build the structure, and its own exit sessions."""

    signal: int
    entry: int
    build: Builder
    label: str = "base"
    exits: frozenset[int] = frozenset()


@dataclass(frozen=True)
class Plan:
    """What one arm does on one symbol. `exits` applies to every trade. `baseline` maps a label to the builder that
    the always-open comparison uses, `baseline_own` a signal session to the exits of the trade it would open."""

    entries: tuple[Entry, ...]
    exits: frozenset[int] = frozenset()
    baseline: Mapping[str, Builder] = field(default_factory=dict)
    baseline_own: Mapping[int, frozenset[int]] = field(default_factory=dict)


@dataclass
class Skips:
    """Why a signal did not become a trade."""

    no_structure: int = 0
    in_position: int = 0
    data_end: int = 0


def run_entries(store: Store, sessions: Sessions, symbol: str, entries: Sequence[Entry], rule: ExitRule,
                exits: Collection[int] = (), *, busy: bool = True, roll: bool = False) -> tuple[list[Trade], Skips]:
    """Trades of one symbol. With `busy`, a signal that would open before or on the exit session of the open trade
    is skipped; `roll` lets it open on that exit session (monthly replacement)."""
    trades: list[Trade] = []
    skips = Skips()
    free_from = -1
    for item in sorted(entries, key=lambda one: (one.entry, one.signal)):
        if item.entry >= len(sessions.dates):
            skips.data_end += 1
            continue
        if busy and (item.entry < free_from if roll else item.entry <= free_from):
            skips.in_position += 1
            continue
        structure = item.build(store, symbol, sessions.dates[item.entry], sessions.close[item.entry])
        if structure is None:
            skips.no_structure += 1
            continue
        trade = run_trade(store, sessions, symbol, item.signal, item.entry, structure, rule,
                          item.exits.union(exits), item.label)
        if trade is None:
            skips.data_end += 1
            free_from = len(sessions.dates)
            continue
        trades.append(trade)
        free_from = sessions.last_on_or_before(trade.exit_day)
    return trades, skips
