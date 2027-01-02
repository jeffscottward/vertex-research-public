"""SPX same-day iron condor with the short strikes one expected move away. Research only: no I/O, no orders.

The rule comes from a public video (Instagram reel DhnuOeauZ-B): sell a 0DTE SPX iron condor one expected move from
spot, 20 to 50 points wide, and close it early at a profit of 15 to 30 percent. The parts that the video leaves
open were fixed before the first run, see docs/vertex-rebuild/designs/vertex-backtest-0dte-em-condor/design.md.

Every price is a real best bid or best ask of the option. A condor opens at the bid of the short legs and the ask
of the long legs, and closes the other way around.
"""
from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from statistics import fmean, stdev

from strategies.gate_profiles import create_random, seed_from
from strategies.noise_band_futures_run import max_drawdown_usd

STRIKE_STEP = 5
GRID_MINUTES = 5
LAST_EXIT = 945  # 15:45 New York time, in minutes of the day
WIDTHS = (20, 30, 40, 50)
TARGETS = (0.15, 0.20, 0.25, 0.30)
STOPS = (None, 2.0)  # None, or close when the cost to close reaches this multiple of the credit
TICK = 0.05
SLIPPAGE = 0.05  # one tick per condor, paid at the open and at the close, on top of the full spread
FEE_PER_CONTRACT = 1.60  # commission and exchange fees of one SPX contract
LEGS = 4
MULTIPLIER = 100
MAX_LOSS_LIMIT = 2_000  # 2% of the $100,000 reference account
ITM_DRIFT = 1.0  # points that SPX may move after the quote of an in-the-money leg
CARRY_MARKS = 2  # a leg without a trade keeps its last quote for at most ten minutes

Quote = Sequence[float]  # bid, ask, the SPX price at that moment, and the age in seconds
Quotes = Mapping[str, Quote]  # "5600P" -> quote


@dataclass(frozen=True)
class Spec:
    """One way to enter: the minute of the day, and the expected move as a multiple of the straddle price."""

    name: str
    entry: int
    multiple: float


SPECS = (
    Spec("10:00, straddle", 600, 1.0),
    Spec("10:00, one sigma", 600, 1.25),
    Spec("09:45, straddle", 585, 1.0),
    Spec("12:00, straddle", 720, 1.0),
)
PRIMARY_SPEC = SPECS[0]


@dataclass(frozen=True)
class Variant:
    spec: Spec
    width: int
    target: float | None  # share of the credit; None holds the position to the time exit
    stop: float | None


MAIN_GRID = tuple(Variant(PRIMARY_SPEC, w, t, s) for w in WIDTHS for t in TARGETS for s in STOPS)
CHECK_GRID = tuple(Variant(spec, w, t, s) for spec in SPECS[1:] for w in WIDTHS for t in TARGETS for s in STOPS)
PRIMARY = Variant(PRIMARY_SPEC, 20, 0.25, None)


@dataclass(frozen=True)
class Session:
    """One trading day. `path` holds the quotes at each five-minute mark after the entry."""

    day: str
    spot: float
    straddle: float
    entry: Quotes
    path: Mapping[int, Quotes]
    close: float  # SPX at 16:00, for the cash settlement


@dataclass(frozen=True)
class Trade:
    day: str
    credit: float  # points received at the open
    debit: float  # points paid at the close
    pnl: float  # dollars per condor after the spread, slippage and fees
    max_loss: float  # dollars per condor, with the fees of the open and the close
    reason: str  # "target", "stop", "time" or "settled"
    minute: int


def nearest_strike(price: float) -> int:
    return int(math.floor(price / STRIKE_STEP + 0.5)) * STRIKE_STEP


def short_strikes(spot: float, move: float) -> tuple[int, int]:
    """The listed strikes nearest to one expected move below and above spot."""
    return nearest_strike(spot - move), nearest_strike(spot + move)


def straddle_mid(quotes: Quotes, spot: float) -> float | None:
    """Mid price of the straddle at the quoted strike nearest to spot, at most 10 points from the nearest listed one."""
    center = nearest_strike(spot)
    for strike in sorted(range(center - 10, center + 11, STRIKE_STEP), key=lambda k: abs(k - spot)):
        call, put = quotes.get(f"{strike}C"), quotes.get(f"{strike}P")
        if call is not None and put is not None:
            return (call[0] + call[1] + put[0] + put[1]) / 2
    return None


def _in_the_money(strike: int, right: str, spot: float) -> bool:
    return spot > strike if right == "C" else spot < strike


def _parity(quotes: Quotes, strike: int, right: str, spot: float) -> tuple[float, float] | None:
    """Quote of an in-the-money leg from the other option at the same strike (put-call parity, zero interest)."""
    other = quotes.get(f"{strike}{'P' if right == 'C' else 'C'}")
    if other is None:
        return None
    mid = (other[0] + other[1]) / 2 + (spot - strike if right == "C" else strike - spot)
    half = max((other[1] - other[0]) / 2, 0.005 * mid, TICK / 2)
    return max(0.0, mid - half), mid + half


def _moved(quote: Quote, right: str, spot: float) -> tuple[float, float]:
    """An older in-the-money quote, moved one for one with SPX since then."""
    shift = spot - quote[2] if right == "C" else quote[2] - spot
    return max(0.0, quote[0] + shift), max(0.0, quote[1] + shift)


class Book:
    """Quotes of one session, with the rules for a leg that did not trade just before a mark.

    Order of the rules: the quote of this mark (an in-the-money quote only if SPX moved at most one point since);
    put-call parity for an in-the-money leg; the last quote, at most ten minutes old and, when it is in the money, moved
    one for one with SPX; $0 for an out-of-the-money long leg. A leg that passes none of them has no price.
    """

    def __init__(self, session: Session, entry_minute: int) -> None:
        self._marks = {**session.path, entry_minute: session.entry}
        self._entry = entry_minute

    def spot(self, minute: int) -> float | None:
        fresh = [(q[3], q[2]) for q in self._marks.get(minute, {}).values()]
        return min(fresh)[1] if fresh else None

    def current(self, strike: int, right: str, minute: int) -> tuple[float, float] | None:
        """Price of a leg from this mark alone. At the entry only a real quote counts.

        An in-the-money option moves one for one with SPX and trades rarely, so its quote is used only when SPX has
        hardly moved since. Parity prices of both legs of a spread use the same SPX price, so an error cancels.
        """
        now, spot = self._marks.get(minute, {}), self.spot(minute)
        quote = now.get(f"{strike}{right}")
        if minute != self._entry and spot is not None and _in_the_money(strike, right, spot) and (
                quote is None or abs(quote[2] - spot) > ITM_DRIFT):
            other = _parity(now, strike, right, spot)
            if other is not None or quote is None:
                return other
            return _moved(quote, right, spot)
        return None if quote is None else (quote[0], quote[1])

    def leg(self, strike: int, right: str, minute: int, *, is_long: bool) -> tuple[float, float] | None:
        quote = self.current(strike, right, minute)
        if quote is not None or minute == self._entry:
            return quote
        spot = self.spot(minute)
        for back in range(1, CARRY_MARKS + 1):
            earlier = minute - back * GRID_MINUTES
            old = self._marks.get(earlier, {}).get(f"{strike}{right}") if earlier >= self._entry else None
            if old is not None:
                deep = spot is not None and _in_the_money(strike, right, spot)
                return _moved(old, right, spot) if deep else (old[0], old[1])
        # Nobody trades this far long leg, so selling it brings nothing.
        return (0.0, 0.0) if is_long and spot is not None and not _in_the_money(strike, right, spot) else None


def _stressed(quote: tuple[float, float], stress: float) -> tuple[float, float]:
    mid, half = (quote[0] + quote[1]) / 2, (quote[1] - quote[0]) / 2 * stress
    return max(0.0, mid - half), mid + half


def condor_price(book: Book, strikes: tuple[int, int], width: int, minute: int, *, opening: bool,
                 stress: float = 1.0, strict: bool = False) -> float | None:
    """Points received at the open, or points paid at the close. None when a leg has no usable price.

    `strict` is the test of a profit exit: both short legs need a price from this mark, and a long leg without one
    counts as $0. An old quote can therefore never create a profit.
    """
    put, call = strikes
    legs = [(put, "P", False), (call, "C", False), (put - width, "P", True), (call + width, "C", True)]
    total = 0.0
    for strike, right, is_long in legs:
        quote = book.current(strike, right, minute) if strict else book.leg(strike, right, minute, is_long=is_long)
        if strict and quote is None and is_long:
            quote = (0.0, 0.0)
        if quote is None:
            return None
        bid, ask = _stressed(quote, stress)
        if is_long:
            total -= ask if opening else bid
        else:
            total += bid if opening else ask
    slip = SLIPPAGE * stress
    return total - slip if opening else min(total + slip, float(width))


def simulate(session: Session, variant: Variant, *, stress: float = 1.0, settle: bool = False,
             stop_delay: int = 0, at_mark: bool = False) -> Trade | str:
    """One condor on one day, or the reason why no condor was opened.

    A profit exit is a resting order, so it fills at its limit and never better. The loss exit is checked at each
    mark and fills at the price of that mark, or `stop_delay` marks later. A position without a price at 15:45 goes
    to the cash settlement, so every opened condor has a result. `settle` sends all remaining positions there.
    `at_mark` closes a profit at the quoted price of the mark, which is the limit or better.
    """
    entry = variant.spec.entry
    book = Book(session, entry)
    strikes = short_strikes(session.spot, session.straddle * variant.spec.multiple)
    width = variant.width
    credit = condor_price(book, strikes, width, entry, opening=True, stress=stress)
    if credit is None:
        return "no quote for a leg at the entry"
    if credit <= TICK:
        return "no credit"
    fees = 2 * LEGS * FEE_PER_CONTRACT
    limit = None if variant.target is None else math.floor(credit * (1 - variant.target) / TICK + 1e-9) * TICK

    def closed(debit: float, reason: str, minute: int, cost: float = fees) -> Trade:
        return Trade(session.day, credit, debit, (credit - debit) * MULTIPLIER - cost,
                     (width - credit) * MULTIPLIER + fees, reason, minute)

    stop_from: int | None = None
    for minute in range(entry + GRID_MINUTES, LAST_EXIT + 1, GRID_MINUTES):
        cost = condor_price(book, strikes, width, minute, opening=False, stress=stress)
        if stop_from is None and limit is not None:
            strict = condor_price(book, strikes, width, minute, opening=False, stress=stress, strict=True)
            if strict is not None and strict <= limit + 1e-9:
                return closed(strict if at_mark else limit, "target", minute)
        if cost is None:
            continue
        if stop_from is None and variant.stop is not None and cost >= variant.stop * credit - 1e-9:
            stop_from = minute + stop_delay * GRID_MINUTES
        if stop_from is not None and (minute >= stop_from or minute == LAST_EXIT):
            return closed(cost, "stop", minute)
        if minute == LAST_EXIT and not settle:
            return closed(cost, "time", minute)
    put, call = strikes
    owed = max(0.0, put - session.close, session.close - call)
    return closed(min(owed, float(width)), "settled", 960, LEGS * FEE_PER_CONTRACT)


def summarize(trades: Sequence[Trade]) -> dict:
    """The results of one variant in dollars per condor."""
    pnls = [t.pnl for t in trades]
    if not pnls:
        return {"n": 0}
    wins, losses = [p for p in pnls if p > 0], [p for p in pnls if p <= 0]
    worst = min(trades, key=lambda t: t.pnl)
    return {
        "n": len(pnls),
        "win_rate": len(wins) / len(pnls),
        "net": sum(pnls),
        "mean": fmean(pnls),
        "avg_win": fmean(wins) if wins else None,
        "avg_loss": fmean(losses) if losses else None,
        "profit_factor": sum(wins) / -sum(losses) if sum(losses) < 0 else None,
        "worst": worst.pnl,
        "worst_day": worst.day,
        "drawdown": max_drawdown_usd(pnls),
        "avg_credit": fmean(t.credit for t in trades),
        "max_loss": max(t.max_loss for t in trades),
        "reasons": {r: sum(t.reason == r for t in trades) for r in ("target", "stop", "time", "settled")},
    }


def choose(averages: Mapping[Variant, float]) -> Variant:
    """The variant with the best average of 2025; a tie goes to the smaller width."""
    return max(averages, key=lambda v: (averages[v], -v.width))


def verdict(decision: Sequence[Mapping]) -> str:
    """The registered verdict. Each item describes one decision variant: the primary and the 2025 winner.

    Keys: `mean` and `ci_lower` of 2026 in dollars per condor, `p` corrected for the main grid, `stressed` (the 2026
    mean at 1.5 times the costs) and `max_loss` in dollars. All conditions must hold for the same variant.
    """
    if any(d["ci_lower"] > 0 and d["p"] < 0.05 and d["stressed"] > 0 and d["max_loss"] <= MAX_LOSS_LIMIT
           for d in decision):
        return "works"
    return "does not work" if all(d["mean"] <= 0 for d in decision) else "not proven"


def t_stat(values: Sequence[float]) -> float:
    spread = stdev(values) if len(values) > 1 else 0.0
    return fmean(values) / spread * math.sqrt(len(values)) if spread > 0 else 0.0


def reality_check(series: Mapping[str, Sequence[float]], *, block: int = 5, draws: int = 5000,
                  seed: str = "em-condor-0dte") -> dict[str, float]:
    """P-value of each variant, corrected for the number of variants tried.

    Single-step maximum test: all variants are resampled on the same days in blocks, after the own mean of each
    variant is removed. The p-value is the share of draws in which the best of all variants reaches the
    t-statistic of this variant by luck.
    """
    names = list(series)
    length = len(series[names[0]])
    if any(len(series[n]) != length for n in names) or length <= block:
        raise ValueError("the variants must cover the same days, more than one block of them")
    spreads = {n: stdev(series[n]) for n in names}
    live = [n for n in names if spreads[n] > 0]
    sums: dict[str, list[float]] = {}
    for n in live:
        mean, doubled = fmean(series[n]), [*series[n], *series[n][:block]]
        running = [0.0]
        for value in doubled:
            running.append(running[-1] + value - mean)
        sums[n] = [running[i + block] - running[i] for i in range(length)]
    random = create_random(seed_from(seed))
    blocks = length // block
    scale = {n: 1 / (spreads[n] * math.sqrt(blocks * block)) for n in live}
    best = []
    for _ in range(draws):
        starts = [int(random() * length) for _ in range(blocks)]
        best.append(max(sum(sums[n][s] for s in starts) * scale[n] for n in live))
    observed = {n: t_stat(series[n]) for n in names}
    return {n: (1 + sum(b >= observed[n] for b in best)) / (draws + 1) for n in names}
