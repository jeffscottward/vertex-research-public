"""Trades, cells and results of the three-part profit-taking exit study.

Reuses the real bid/ask quote store and trade builder of `strategies.stoploss_premium`. Input: daily bars and an
end-of-day quote source. Output: one plain dictionary; the caller writes it outside the repository.
"""
from __future__ import annotations

from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, replace
from datetime import date
import statistics
from typing import Literal

from strategies.stoploss_premium.bars import Series, rolling_extreme
from strategies.stoploss_premium.options import LEG_COMMISSION, Leg, intrinsic
from strategies.stoploss_premium.real_quotes import OptionQuote, QuoteBook, RealTrade, RealUnderlying, open_real_trade

from . import stats
from .rules import ExitRule, Fill, Path, StopFill, TargetFill, calibrate, exit_rules, net_return, simulate

Side = Literal["bullish", "bearish"]
Form = Literal["long", "spread"]
SIDES: tuple[Side, ...] = ("bullish", "bearish")
FORMS: tuple[Form, ...] = ("long", "spread")
RIGHT: dict[Side, str] = {"bullish": "call", "bearish": "put"}
ENTRY_SETS = ("breakout", "schedule")
HEADLINE = ("a_three_part", "b_three_part_be")
CHANNEL = 20
SPACING = 10
DTE = (30, 60, 45)
LONG_DELTA, SHORT_DELTA = 0.50, 0.30
CUT_SESSIONS = 3
FIRST_DAY = "2008-01-01"
CALIBRATION_END = "2016-12-31"
TEST_START = "2017-01-01"
LAST_DAY = "2025-12-31"  # end of the quote files
HALF_START = "2021-07-01"

QuoteSource = Callable[[str, str, Sequence[str]], Iterable[tuple[Sequence[str], QuoteBook]]]


@dataclass(frozen=True)
class Trade:
    side: Side
    form: Form
    path: Path
    wide: Path     # the same trade with every bid/ask spread doubled around its mid
    settled: Path  # the same trade; parts still open at expiry get at least intrinsic value less commission
    wide_settled: Path  # both changes

    @property
    def entry(self) -> str:
        return self.path.dates[0]

    @property
    def expiry(self) -> str:
        return self.path.dates[-1]


def breakout_entries(s: Series, side: Side) -> list[int]:
    """Entry sessions: the session after a close beyond the prior 20-session extreme, when the close before it was
    not beyond its own extreme. Signals are at least `SPACING` sessions apart."""
    up = side == "bullish"
    level = rolling_extreme(s.high if up else s.low, CHANNEL, lowest=not up)

    def beyond(i: int) -> bool:
        lv = level[i]
        return lv is not None and (s.close[i] > lv if up else s.close[i] < lv)

    out: list[int] = []
    last = -SPACING
    for i in range(CHANNEL + 1, len(s.close) - 1):
        if beyond(i) and not beyond(i - 1) and i - last >= SPACING:
            last = i
            out.append(i + 1)
    return out


def schedule_entries(s: Series) -> list[int]:
    """Every `SPACING`th session, without a signal (control set)."""
    return list(range(CHANNEL + 2, len(s.close), SPACING))


def pick_legs(book: QuoteBook, day: str, side: Side, form: Form) -> tuple[str, tuple[Leg, ...]] | str:
    """Monthly expiry nearest 45 days and the legs by delta, all from the quotes of the entry session, or the reason why
    there are none."""
    exp = book.select_expiry(day, min_dte=DTE[0], max_dte=DTE[1], target_dte=DTE[2], monthly_only=True)
    if exp is None:
        return "noMonthlyExpiry"
    right, sign = RIGHT[side], 1 if side == "bullish" else -1
    bought = book.select_by_delta(day, exp, right, sign * LONG_DELTA)
    if bought is None:
        return "noUsableDelta"
    if form == "long":
        return exp, (Leg(right, bought.strike, 1),)
    sold = book.select_by_delta(day, exp, right, sign * SHORT_DELTA)
    if sold is None or (sold.strike - bought.strike) * sign <= 0:
        return "noUsableDelta"
    return exp, (Leg(right, bought.strike, 1), Leg(right, sold.strike, -1))


def _widen(q: OptionQuote) -> OptionQuote:
    """Double the bid/ask spread around the mid; the bid stops at 0."""
    half = q.ask - q.bid
    return replace(q, bid=max(0.0, q.mid - half), ask=q.mid + half, mark=q.mid)


def _leg_book(book: QuoteBook, days: Sequence[str], exp: str, legs: Sequence[Leg], *, wide: bool) -> QuoteBook:
    """The usable quotes of one trade. A quote with ask 0 is an empty record, not a price, and is left out."""
    out = QuoteBook(book.symbol)
    for d in days:
        for leg in legs:
            q = book.get(d, exp, leg.strike, leg.right)
            if q is not None and q.ask > 0:
                out.add(_widen(q) if wide else q)
    out.finalize()
    # `open_real_trade` refuses trades that end after the last quote day; the caller has checked this on the full book.
    out.expiries_by_day.setdefault(days[-1], [])
    return out


def _path(t: RealTrade, book: QuoteBook, days: Sequence[str], exp: str) -> Path:
    quoted = [all(book.get(d, exp, leg.strike, leg.right) is not None for leg in t.legs) for d in days]
    quoted[-1] = t.has_real_expiry_quote
    return Path(book.symbol, tuple(days), tuple(b / t.debit - 1 for b in t.bids), tuple(quoted),
                len(days) - 1 - CUT_SESSIONS, t.debit)


def _wide_expiry_value(book: QuoteBook, day: str, exp: str, legs: Sequence[Leg], spot: float) -> float:
    """Close value at expiry with doubled spreads, from quotes that are real before they are widened. The shared
    builder reads a bid of 0 on an in-the-money leg as a missing quote, which is wrong for a bid that only the
    widening moved to 0."""
    value = 0.0
    for leg in legs:
        q = book.get(day, exp, leg.strike, leg.right)
        assert q is not None
        wide = _widen(q)
        if leg.qty > 0:
            value += max(0.0, wide.bid - LEG_COMMISSION)
        elif intrinsic(leg.right, spot, leg.strike) > 0 or q.bid > 0:  # else it expires worthless, at no cost
            value -= wide.ask + LEG_COMMISSION
    return max(0.0, value)


def build_trade(u: RealUnderlying, book: QuoteBook, i: int, side: Side, form: Form) -> Trade | str:
    """One trade on real quotes, or the reason why it cannot be built."""
    picked = pick_legs(book, u.s.dates[i], side, form)
    if isinstance(picked, str):
        return picked
    exp, legs = picked
    days = u.s.dates[i: u.session_on_or_before(date.fromisoformat(exp)) + 1]
    if exp > u.s.dates[-1] or book.last_date is None or days[-1] > book.last_date:
        return "expiresAfterData"
    own = _leg_book(book, days, exp, legs, wide=False)
    t = open_real_trade(u, own, legs, i, exp)
    if t is None:
        return "quotesMissing"
    main = _path(t, own, days, exp)
    # The limit on missing quotes was applied above. The widened quotes must never drop a trade.
    own_wide = _leg_book(book, days, exp, legs, wide=True)
    t_wide = open_real_trade(u, own_wide, legs, i, exp, max_missing_frac=1.0)
    assert t_wide is not None
    double = _path(t_wide, own_wide, days, exp)
    spot = u.close[t.expiry_i]
    worth = sum(leg.qty * intrinsic(leg.right, spot, leg.strike) for leg in legs)
    if main.quoted[-1] and worth > 0:
        value = _wide_expiry_value(own, days[-1], exp, legs, spot)
        double = replace(double, net=(*double.net[:-1], value / double.debit - 1), quoted=main.quoted)

    def at_intrinsic(p: Path) -> Path:
        floor = (worth - len(legs) * LEG_COMMISSION) / p.debit - 1 if worth > 0 else -1.0
        return replace(p, settle=max(p.net[-1], floor))

    return Trade(side, form, main, double, at_intrinsic(main), at_intrinsic(double))


def build_trades(bars: dict[str, Series], quotes: QuoteSource) -> tuple[dict[tuple[str, Side, Form], list[Trade]], dict]:
    """All trades by (entry set, side, form), in date order, and the counts of attempts and drops."""
    out: dict[tuple[str, Side, Form], list[Trade]] = {(e, s, f): [] for e in ENTRY_SETS for s in SIDES for f in FORMS}
    reasons = ("noQuotesOnEntryDay", "noMonthlyExpiry", "noUsableDelta", "expiresAfterData", "quotesMissing")
    counts: dict = {"attempted": 0, "built": 0, **dict.fromkeys(reasons, 0), "droppedByYear": {}}
    for symbol, s in bars.items():
        u = RealUnderlying(s)
        index = s.index()
        for side in SIDES:
            wanted = {"breakout": breakout_entries(s, side), "schedule": schedule_entries(s)}
            sets: dict[int, list[str]] = {}
            for e in ENTRY_SETS:
                for i in wanted[e]:
                    sets.setdefault(i, []).append(e)
            days = [s.dates[i] for i in sorted(sets) if FIRST_DAY <= s.dates[i] <= LAST_DAY]
            for chunk, book in quotes(symbol, RIGHT[side], days):
                for day in chunk:
                    i = index[day]
                    for form in FORMS:
                        counts["attempted"] += 1
                        t = build_trade(u, book, i, side, form) if day in book.expiries_by_day else "noQuotesOnEntryDay"
                        if isinstance(t, str):
                            counts[t] += 1
                            year = counts["droppedByYear"].setdefault(day[:4], dict.fromkeys(reasons, 0))
                            year[t] += 1
                            continue
                        counts["built"] += 1
                        for e in sets[i]:
                            out[(e, side, form)].append(t)
    for trades in out.values():
        trades.sort(key=lambda t: (t.entry, t.path.symbol))
    return out, counts


def split(trades: Sequence[Trade]) -> tuple[list[Trade], list[Trade]]:
    """Calibration trades (expired by the end of 2016) and test trades (entered from 2017 on)."""
    return ([t for t in trades if t.expiry <= CALIBRATION_END], [t for t in trades if t.entry >= TEST_START])


@dataclass(frozen=True)
class _Window:
    """Calendar and month draws of the test period of one cell."""

    days: list[str]
    months: list[str]
    draws: list[list[int]]
    entry_months: list[str]
    entry_draws: list[list[int]]


def _window(calendar: Sequence[str], test: Sequence[Trade], reps: int) -> _Window:
    days = [d for d in calendar if TEST_START <= d <= max(t.expiry for t in test)]
    months = stats.months_between(days[0], days[-1])
    entry_months = stats.months_between(days[0], max(t.entry for t in test))
    return _Window(days, months, stats.draw_blocks(len(months), reps, stats.SEED),
                   entry_months, stats.draw_blocks(len(entry_months), reps, stats.SEED))


def _evaluate(paths: Sequence[Path], wide: Sequence[Path], rules: dict[str, ExitRule], w: _Window, *,
              target_fill: TargetFill = "limit", stop_fill: StopFill = "close") -> tuple[dict, dict, dict]:
    """Test-period numbers of every exit, and the verdict and its checks for (a) and (b)."""

    def run_all(ps: Sequence[Path]) -> dict[str, list[tuple[Fill, ...]]]:
        return {n: [simulate(p, r, target_fill=target_fill, stop_fill=stop_fill) for p in ps] for n, r in rules.items()}

    fills = run_all(paths)
    returns = {n: [net_return(f) for f in fs] for n, fs in fills.items()}
    double = {n: statistics.fmean(net_return(f) for f in fs) for n, fs in run_all(wide).items()}
    entries = [p.dates[0] for p in paths]
    steps = {n: stats.account_steps(paths, fs, w.days) for n, fs in fills.items()}
    halves = [[i for i, d in enumerate(entries) if d < HALF_START], [i for i, d in enumerate(entries) if d >= HALF_START]]

    def half_account(name: str, idx: Sequence[int]) -> tuple[float, float]:
        part = stats.account_steps([paths[i] for i in idx], [fills[name][i] for i in idx], w.days)
        return sum(part), stats.max_drawdown(part)

    def compare(name: str, other: str, full: bool) -> dict:
        diff = [x - y for x, y in zip(returns[name], returns[other], strict=True)]
        dd = stats.max_drawdown(steps[other])
        res: dict = {"mean": statistics.fmean(diff),
                     "interval": stats.mean_interval(entries, diff, w.entry_months, w.entry_draws),
                     "drawdownRatio": stats.max_drawdown(steps[name]) / dd if dd > 0 else 1.0}
        if full:
            res["halves"] = [statistics.fmean(diff[i] for i in h) if h else None for h in halves]
            res["drawdownRatioInterval"] = stats.drawdown_ratio_interval(steps[name], steps[other], w.days, w.draws, w.months)
            res["accountHalves"] = [(half_account(name, h), half_account(other, h)) if h else None for h in halves]
        return res

    exits: dict = {}
    for name, rule in rules.items():
        row: dict = stats.trade_summary(returns[name])
        row["interval"] = stats.mean_interval(entries, returns[name], w.entry_months, w.entry_draws)
        row["gainPoints"] = sum(steps[name])
        row["maxDrawdownPoints"] = stats.max_drawdown(steps[name])
        row["meanDoubleSpread"] = double[name]
        row["targetHitRates"] = [sum(f[i].reason == "target" for f in fills[name]) / len(paths) for i in range(len(rule))]
        row["breakevenExitRate"] = sum(any(x.reason == "breakeven" for x in f) for f in fills[name]) / len(paths)
        row["meanSessionsHeld"] = statistics.fmean(sum(x.share * x.k for x in f) for f in fills[name])
        row["peakOpenTrades"] = stats.peak_open([(p.dates[0], p.dates[max(x.k for x in f)])
                                                 for p, f in zip(paths, fills[name], strict=True)])
        row["returnsSeries"] = [[d, r] for d, r in zip(entries, returns[name], strict=True)]
        if name != "e_current_rule":
            row["vsCurrent"] = compare(name, "e_current_rule", True)
        if name in HEADLINE:
            row["vsSimpler"] = {o: compare(name, o, False) for o in ("c_all_at_medium", "d_half_then_runner")}
        exits[name] = row
    verdicts, checks = {}, {}
    for name in HEADLINE:
        verdicts[name], checks[name] = stats.verdict(exits[name])
    return exits, verdicts, checks


def cell_results(trades: Sequence[Trade], calendar: Sequence[str], *, reps: int = stats.REPS) -> dict:
    """Targets from the calibration trades and every number of the test trades for one cell and entry set."""
    calibration, test = split(trades)
    targets = calibrate([t.path for t in calibration])
    out: dict = {"calibrationTrades": len(calibration), "testTrades": len(test), "targets": None, "exits": {}}
    if targets is None or not test:
        why = "no room for three targets" if targets is None else "not enough data"
        return {**out, "verdicts": dict.fromkeys(HEADLINE, why)}
    out["targets"] = {"modest": targets.modest, "medium": targets.medium, "large": targets.large,
                      "modestReached80": targets.modest_reached, "calibrationHit": list(targets.hit)}
    levels = (targets.modest, targets.medium, targets.large)
    paths, wide, settled = [t.path for t in test], [t.wide for t in test], [t.settled for t in test]
    w = _window(calendar, test, reps)
    main = exit_rules(*levels)
    out["exits"], out["verdicts"], out["checks"] = _evaluate(paths, wide, main, w)
    singles = [out["exits"][n]["mean"] for n in ("all_at_modest", "c_all_at_medium", "all_at_large")]
    out["identityGap"] = out["exits"]["a_three_part"]["mean"] - statistics.fmean(singles)

    runs = {
        "targetAtCloseBid": _evaluate(paths, wide, main, w, target_fill="close"),
        "targetNextClose": _evaluate(paths, wide, main, w, target_fill="next"),
        "stopNextClose": _evaluate(paths, wide, main, w, stop_fill="next"),
        "expiryAtIntrinsic": _evaluate(settled, [t.wide_settled for t in test], main, w),
        "targetsTimes0.75": _evaluate(paths, wide, exit_rules(*(0.75 * x for x in levels)), w),
        "targetsTimes1.25": _evaluate(paths, wide, exit_rules(*(1.25 * x for x in levels)), w),
    }
    ideal = calibrate([t.path for t in calibration], "ideal")
    if ideal is not None:
        runs["idealMedium"] = _evaluate(paths, wide, exit_rules(ideal.modest, ideal.medium, ideal.large), w)
    out["sensitivity"] = {k: {"exits": {n: {x: v for x, v in row.items() if x != "returnsSeries"} for n, row in exits.items()},
                              "verdicts": verdicts, "checks": checks} for k, (exits, verdicts, checks) in runs.items()}
    if ideal is not None:
        out["sensitivity"]["idealMedium"]["medium"] = ideal.medium
    return out


def sizing(trades: dict[tuple[str, Side, Form], list[Trade]]) -> list[dict]:
    """Median debit of the last 12 months of scheduled entries, and the account that 3 units need at a 2% cap."""
    rows = []
    every = [t for (e, _s, _f), ts in trades.items() if e == "schedule" for t in ts]
    if not every:
        return rows
    last = max(t.entry for t in every)
    since = f"{int(last[:4]) - 1}{last[4:]}"
    for symbol in sorted({t.path.symbol for t in every}):
        for side in SIDES:
            for form in FORMS:
                debits = [t.path.debit for t in every if t.path.symbol == symbol and t.side == side and t.form == form
                          and t.entry > since]
                if debits:
                    one = statistics.median(debits) * 100
                    rows.append({"symbol": symbol, "side": side, "form": form, "entries": len(debits), "from": since, "to": last,
                                 "maxLossOne": one, "maxLossThree": 3 * one, "accountForThree": 3 * one / (stats.RISK_PCT / 100)})
    return rows


def run(bars: dict[str, Series], quotes: QuoteSource, *, reps: int = stats.REPS) -> dict:
    trades, counts = build_trades(bars, quotes)
    calendar = sorted({d for s in bars.values() for d in s.dates})
    cells = {f"{e}/{side}/{form}": cell_results(ts, calendar, reps=reps) for (e, side, form), ts in trades.items()}
    return {"counts": counts, "cells": cells, "sizing": sizing(trades)}
