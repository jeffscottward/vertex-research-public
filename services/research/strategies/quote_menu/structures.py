"""Leg selection for the quote-menu study. Every structure has a maximum loss that is known at entry."""
from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass

from strategies.stoploss_premium.options import Leg
from strategies.stoploss_premium.real_quotes import OptionQuote

from .store import Store, dte

MAX_DELTA_GAP = 0.10
MAX_SPREAD_RATIO = 0.50
CHEAP_WING_MID = 0.25


@dataclass(frozen=True)
class Structure:
    """Legs of one expiry with their entry quotes."""

    expiration: str
    legs: tuple[Leg, ...]
    quotes: tuple[OptionQuote, ...]

    @property
    def mid(self) -> float:
        """Entry value at mid: above 0 is a debit, below 0 a credit."""
        return sum(leg.qty * middle(quote) for leg, quote in zip(self.legs, self.quotes))

    @property
    def crossing(self) -> float:
        return sum(abs(leg.qty) * quote.half_spread for leg, quote in zip(self.legs, self.quotes))


Builder = Callable[[Store, str, str, float], Structure | None]  # (store, symbol, day, spot)


def payoff(legs: Sequence[Leg], spot: float) -> float:
    return sum(leg.qty * max(0.0, spot - leg.strike if leg.right == "call" else leg.strike - spot) for leg in legs)


def payoff_range(legs: Sequence[Leg]) -> tuple[float, float]:
    """(lowest, highest) value at expiry; `math.inf` when a long call has no short call against it.
    Raises when the loss has no limit (a naked short option)."""
    if sum(leg.qty for leg in legs if leg.right == "call") < 0:
        raise ValueError("Undefined risk: more short than long calls")
    values = [payoff(legs, spot) for spot in (0.0, *(leg.strike for leg in legs))]
    if sum(leg.qty for leg in legs if leg.right == "put") < 0:
        raise ValueError("Undefined risk: more short than long puts")
    top = math.inf if sum(leg.qty for leg in legs if leg.right == "call") > 0 else max(values)
    return min(values), top


def middle(quote: OptionQuote) -> float:
    """Halfway between bid and ask, also without a bid (`OptionQuote.mid` then gives the vendor's mark), so that
    middle minus half the spread is the bid and middle plus half the spread is the ask."""
    return 0.5 * (quote.bid + quote.ask)


def usable(quote: OptionQuote, *, wing: bool = False) -> bool:
    """A leg we can trade: two-sided, and not wider than half its mid (a cheap protective wing may be wider)."""
    if wing and quote.ask > 0 and middle(quote) < CHEAP_WING_MID:
        return True
    return quote.bid > 0 and quote.ask - quote.bid <= MAX_SPREAD_RATIO * middle(quote)


def by_delta(quotes: Sequence[OptionQuote], right: str, target: float, *, wing: bool = False) -> OptionQuote | None:
    """The usable quote whose absolute delta is nearest `target` (at most MAX_DELTA_GAP away; tie: lower strike)."""
    found = [q for q in quotes if q.right == right and q.delta is not None and usable(q, wing=wing)
             and abs(abs(q.delta) - target) <= MAX_DELTA_GAP]
    return min(found, key=lambda q: (abs(abs(q.delta or 0.0) - target), q.strike), default=None)


def by_strike(quotes: Sequence[OptionQuote], right: str, target: float, *, above: float = -math.inf,
              below: float = math.inf, wing: bool = False) -> OptionQuote | None:
    """The usable quote nearest the `target` strike, strictly between `above` and `below`."""
    found = [q for q in quotes if q.right == right and above < q.strike < below and usable(q, wing=wing)]
    return min(found, key=lambda q: (abs(q.strike - target), q.strike), default=None)


def _expiries(chain: Sequence[OptionQuote], day: str, target: int) -> list[tuple[str, list[OptionQuote]]]:
    groups: dict[str, list[OptionQuote]] = {}
    for quote in chain:
        groups.setdefault(quote.expiration, []).append(quote)
    return sorted(groups.items(), key=lambda item: (abs(dte(day, item[0]) - target), item[0]))


def _sigma(quotes: Sequence[OptionQuote], day: str, spot: float) -> float | None:
    """One standard deviation of the price move to expiry, from the implied volatility nearest the money."""
    near = [q for q in quotes if q.iv is not None and usable(q)]
    if not near:
        return None
    atm = min(near, key=lambda q: (abs(q.strike - spot), q.strike, q.right))
    return (atm.iv or 0.0) * spot * math.sqrt(max(dte(day, atm.expiration), 1) / 365)


def _first(chain: Sequence[OptionQuote], day: str, target: int,
           make: Callable[[str, list[OptionQuote]], Structure | None]) -> Structure | None:
    """The structure of the expiry nearest the target; the next nearest when a leg has no usable quote there."""
    for expiration, quotes in _expiries(chain, day, target):
        built = make(expiration, quotes)
        if built is not None:
            return built
    return None


def vertical(right: str, near: float, far: float, days: tuple[int, int, int], *, credit: bool = False) -> Builder:
    """Vertical spread by delta. `near` is the delta closer to the money. Debit: long near, short far.
    Credit: short near, long far. `days` = (target, lowest, highest)."""
    side = -1 if credit else 1

    def build(store: Store, symbol: str, day: str, spot: float) -> Structure | None:
        def make(expiration: str, quotes: list[OptionQuote]) -> Structure | None:
            a, b = by_delta(quotes, right, near), by_delta(quotes, right, far, wing=credit)
            if a is None or b is None or not (b.strike > a.strike if right == "call" else b.strike < a.strike):
                return None
            return _checked(expiration, ((a, side), (b, -side)), credit)
        return _first(store.chain(symbol, day, days[1], days[2]), day, days[0], make)
    return build


def sigma_vertical(right: str, near: float, width: float, days: tuple[int, int, int], *,
                   credit: bool = False) -> Builder:
    """Vertical spread whose far strike is `width` standard deviations beyond the near strike."""
    side = -1 if credit else 1

    def build(store: Store, symbol: str, day: str, spot: float) -> Structure | None:
        def make(expiration: str, quotes: list[OptionQuote]) -> Structure | None:
            a, sigma = by_delta(quotes, right, near), _sigma(quotes, day, spot)
            if a is None or sigma is None:
                return None
            if right == "call":
                b = by_strike(quotes, right, a.strike + width * sigma, above=a.strike, wing=credit)
            else:
                b = by_strike(quotes, right, a.strike - width * sigma, below=a.strike, wing=credit)
            return None if b is None else _checked(expiration, ((a, side), (b, -side)), credit)
        return _first(store.chain(symbol, day, days[1], days[2]), day, days[0], make)
    return build


def _condor(expiration: str, quotes: Sequence[OptionQuote], put: OptionQuote | None, call: OptionQuote | None,
            wing: float, least_credit: float = 0.0) -> Structure | None:
    if put is None or call is None or put.strike >= call.strike:
        return None
    low = by_strike(quotes, "put", put.strike - wing, below=put.strike, wing=True)
    high = by_strike(quotes, "call", call.strike + wing, above=call.strike, wing=True)
    if low is None or high is None:
        return None
    built = _checked(expiration, ((low, 1), (put, -1), (call, -1), (high, 1)), True)
    if built is None:
        return None
    width = max(put.strike - low.strike, high.strike - call.strike)
    return built if -built.mid - built.crossing >= least_credit * width else None


def delta_condor(short: float, wing_sigma: float, days: tuple[int, int, int]) -> Builder:
    """Iron condor with both short strikes at the `short` delta and wings `wing_sigma` deviations further out."""

    def build(store: Store, symbol: str, day: str, spot: float) -> Structure | None:
        def make(expiration: str, quotes: list[OptionQuote]) -> Structure | None:
            sigma = _sigma(quotes, day, spot)
            if sigma is None:
                return None
            return _condor(expiration, quotes, by_delta(quotes, "put", short), by_delta(quotes, "call", short),
                           wing_sigma * sigma)
        return _first(store.chain(symbol, day, days[1], days[2]), day, days[0], make)
    return build


def atm_straddle(quotes: Sequence[OptionQuote], spot: float) -> tuple[OptionQuote, OptionQuote] | None:
    """(call, put) at the strike nearest the price where both legs are usable."""
    puts = {q.strike: q for q in quotes if q.right == "put" and usable(q)}
    pairs = [(q, puts[q.strike]) for q in quotes if q.right == "call" and usable(q) and q.strike in puts]
    return min(pairs, key=lambda pair: (abs(pair[0].strike - spot), pair[0].strike), default=None)


def move_condor(expiration: str, multiple: float, wing_share: float, least_credit: float = 0.0) -> Builder:
    """Iron condor on a fixed expiry: short strikes at or beyond `multiple` x the straddle price, wings
    `wing_share` of the price further out. No trade under `least_credit` x the wing width at bid and ask."""

    def build(store: Store, symbol: str, day: str, spot: float) -> Structure | None:
        days = dte(day, expiration)
        quotes = store.chain(symbol, day, days, days)
        pair = atm_straddle(quotes, spot)
        if pair is None:
            return None
        move = multiple * (middle(pair[0]) + middle(pair[1]))
        puts = [q for q in quotes if q.right == "put" and q.strike <= spot - move and usable(q)]
        calls = [q for q in quotes if q.right == "call" and q.strike >= spot + move and usable(q)]
        put = max(puts, key=lambda q: q.strike, default=None)
        call = min(calls, key=lambda q: q.strike, default=None)
        return _condor(expiration, quotes, put, call, wing_share * spot, least_credit)
    return build


def straddle(expiration: str) -> Builder:
    """Long at-the-money straddle on a fixed expiry. The premium is the maximum loss."""

    def build(store: Store, symbol: str, day: str, spot: float) -> Structure | None:
        days = dte(day, expiration)
        pair = atm_straddle(store.chain(symbol, day, days, days), spot)
        return None if pair is None else _checked(expiration, ((pair[0], 1), (pair[1], 1)), False)
    return build


def _checked(expiration: str, picks: Sequence[tuple[OptionQuote, int]], credit: bool) -> Structure | None:
    """Refuse a structure whose price makes no sense: a debit at or below 0, a credit at or below 0 after the
    spread, or a price outside the range of the payoff."""
    built = Structure(expiration, tuple(Leg(q.right, q.strike, n) for q, n in picks), tuple(q for q, _ in picks))
    low, high = payoff_range(built.legs)
    paid = built.mid + built.crossing
    if not low < built.mid < high or paid >= high:
        return None
    return built if (paid < 0 if credit else built.mid > 0) else None
