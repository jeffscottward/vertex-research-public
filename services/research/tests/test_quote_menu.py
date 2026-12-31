"""Tests of the quote-menu study (card vertex-backtest-menu-1230): store, leg choice, trade life cycle, causal
signals, intraday rules, and the gate adapter."""
from __future__ import annotations

from datetime import date, timedelta
import math
from pathlib import Path
import random
import sys

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from strategies.qc_ports.data import Bars  # noqa: E402
from strategies.qc_ports.options import bs_delta, bs_price  # noqa: E402
from strategies.quote_menu import events, gate, intraday, prereg, signals  # noqa: E402
from strategies.quote_menu.harness import (Entry, ExitRule, RISK_SHARE, Sessions, Trade, account_returns,  # noqa: E402
                                           max_drawdown, run_entries, run_trade)
from strategies.quote_menu.store import DuckStore, MemoryStore, dte  # noqa: E402
from strategies.quote_menu.structures import (Structure, atm_straddle, by_delta, delta_condor, move_condor,  # noqa: E402
                                              payoff_range, sigma_vertical, straddle, usable, vertical)
from strategies.stoploss_premium.options import LEG_COMMISSION, Leg  # noqa: E402
from strategies.stoploss_premium.real_quotes import OptionQuote  # noqa: E402


def quote(day: str, expiration: str, strike: float, right: str, bid: float, ask: float, *, delta: float | None = None,
          iv: float | None = 0.2) -> OptionQuote:
    return OptionQuote(day, expiration, strike, right, bid, ask, (bid + ask) / 2, iv, delta)


def weekdays(start: date, count: int) -> tuple[str, ...]:
    out: list[str] = []
    while len(out) < count:
        if start.weekday() < 5:
            out.append(start.isoformat())
        start += timedelta(days=1)
    return tuple(out)


def saturday(day: str) -> str:
    return (date.fromisoformat(day) + timedelta(days=(5 - date.fromisoformat(day).weekday()))).isoformat()


def model_chain(day: str, expiration: str, spot: float, *, volatility: float = 0.2, half: float = 0.02,
                step: float = 1.0, span: int = 40) -> list[OptionQuote]:
    years = max(dte(day, expiration), 1) / 365
    out = []
    for number in range(-span, span + 1):
        strike = round(spot) + number * step
        for right in ("call", "put"):
            mid = bs_price(right, spot, strike, years, 0.0, 0.0, volatility)
            out.append(quote(day, expiration, strike, right, max(0.0, mid - half), mid + half,
                             delta=bs_delta(right, spot, strike, years, 0.0, 0.0, volatility), iv=volatility))
    return out


DAYS = weekdays(date(2020, 1, 6), 30)
EXPIRY = "2020-02-07"


def two_leg_store(values: dict[int, tuple[float, float]], half: float = 0.05) -> MemoryStore:
    """Session number -> mids of the 100 call and the 105 call."""
    rows = []
    for number, (near, far) in values.items():
        rows += [("SPY", quote(DAYS[number], EXPIRY, 100.0, "call", near - half, near + half, delta=0.5)),
                 ("SPY", quote(DAYS[number], EXPIRY, 105.0, "call", far - half, far + half, delta=0.25))]
    return MemoryStore(rows)


def open_spread(store: MemoryStore, number: int = 0) -> Structure:
    built = vertical("call", 0.5, 0.25, (30, 20, 40))(store, "SPY", DAYS[number], 100.0)
    assert built is not None
    return built


def flat(level: float = 100.0) -> Sessions:
    return Sessions(DAYS, (level,) * len(DAYS))


# ------------------------------------------------------------------ store and leg choice

def test_memory_store_filters_by_days_to_expiry():
    store = MemoryStore([("SPY", quote(DAYS[0], EXPIRY, 100, "call", 1, 1.1)),
                         ("SPY", quote(DAYS[0], "2020-03-20", 100, "call", 2, 2.1))])
    assert store.expirations("SPY", DAYS[0], 0, 40) == [EXPIRY]
    assert len(store.chain("SPY", DAYS[0], 0, 100)) == 2
    assert store.chain("QQQ", DAYS[0], 0, 100) == []


def test_duck_store_matches_memory_store(tmp_path):
    duckdb = pytest.importorskip("duckdb")
    archive = tmp_path / "archive" / "spy"
    archive.mkdir(parents=True)
    rows = [q for day in DAYS[:3] for q in model_chain(day, EXPIRY, 100.0, span=5)]
    con = duckdb.connect()
    con.execute("CREATE TABLE t(date VARCHAR, expiration VARCHAR, strike DOUBLE, type VARCHAR, bid DOUBLE, ask DOUBLE, "
                "mark DOUBLE, implied_volatility DOUBLE, delta DOUBLE, volume BIGINT, open_interest BIGINT)")
    values = [(q.day, q.expiration, q.strike, q.right, q.bid, q.ask, q.mark, q.iv, q.delta, 1, 1) for q in rows]
    values.append((DAYS[0], EXPIRY, 150.0, "call", 2.0, 1.0, 1.5, 0.2, 0.1, 1, 1))  # crossed
    con.executemany("INSERT INTO t VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", values)
    con.execute(f"COPY t TO '{archive / 'options_2020.parquet'}' (FORMAT parquet)")
    DuckStore.build(tmp_path / "archive", tmp_path / "quotes.duckdb", ("SPY",))
    store, memory = DuckStore(tmp_path / "quotes.duckdb"), MemoryStore(("SPY", q) for q in rows)
    key = lambda q: (q.expiration, q.right, q.strike, q.bid, q.ask, q.delta)  # noqa: E731
    assert sorted(map(key, store.chain("SPY", DAYS[0], 20, 40))) == sorted(map(key, memory.chain("SPY", DAYS[0], 20, 40)))
    assert store.rejected == {"crossed": 1}
    assert store.expirations("SPY", DAYS[1], 20, 40) == [EXPIRY]
    wanted = [(100.0, "call"), (102.0, "put")]
    one, two = (s.history("SPY", EXPIRY, wanted, DAYS[0], DAYS[2]) for s in (store, memory))
    assert {d: {k: q.bid for k, q in r.items()} for d, r in one.items()} == \
        {d: {k: q.bid for k, q in r.items()} for d, r in two.items()}
    with pytest.raises(ValueError):
        store.chain("AAPL", DAYS[0], 0, 1)
    store.close()


def test_usable_refuses_no_bid_and_wide_quotes_except_a_cheap_wing():
    assert not usable(quote(DAYS[0], EXPIRY, 100, "put", 0.0, 0.05))
    assert usable(quote(DAYS[0], EXPIRY, 100, "put", 0.0, 0.05), wing=True)
    assert not usable(quote(DAYS[0], EXPIRY, 100, "put", 0.0, 1.0), wing=True)
    assert not usable(quote(DAYS[0], EXPIRY, 100, "put", 1.0, 1.8))


def test_by_delta_uses_absolute_delta_and_a_limit():
    chain = model_chain(DAYS[0], EXPIRY, 100.0)
    put = by_delta(chain, "put", 0.25)
    assert put is not None and put.delta is not None and abs(-put.delta - 0.25) < 0.05
    assert by_delta([q for q in chain if q.strike > 110], "put", 0.25) is None


def test_payoff_range_refuses_naked_shorts():
    assert payoff_range((Leg("call", 100, 1), Leg("call", 105, -1))) == (0.0, 5.0)
    assert payoff_range((Leg("put", 90, 1), Leg("put", 95, -1), Leg("call", 105, -1), Leg("call", 110, 1))) == (-5.0, 0.0)
    assert payoff_range((Leg("call", 100, 1), Leg("put", 100, 1)))[1] == math.inf
    for legs in ((Leg("call", 100, -1),), (Leg("put", 100, -1),)):
        with pytest.raises(ValueError):
            payoff_range(legs)


def test_vertical_builds_debit_and_credit_and_uses_the_next_expiry():
    near, far = "2020-02-07", "2020-02-21"
    rows = [("SPY", q) for q in model_chain(DAYS[0], far, 100.0)]
    rows += [("SPY", quote(DAYS[0], near, 100, "call", 1, 1.1, delta=0.5))]  # one leg only: not enough
    store = MemoryStore(rows)
    debit = vertical("call", 0.5, 0.25, (32, 20, 60))(store, "SPY", DAYS[0], 100.0)
    credit = vertical("put", 0.25, 0.10, (45, 20, 60), credit=True)(store, "SPY", DAYS[0], 100.0)
    assert debit is not None and debit.expiration == far and debit.mid > 0
    assert credit is not None and credit.mid < 0
    assert [leg.qty for leg in credit.legs] == [-1, 1] and credit.legs[1].strike < credit.legs[0].strike


def test_sigma_vertical_width_and_condors():
    store = MemoryStore(("SPY", q) for q in model_chain(DAYS[0], EXPIRY, 100.0, step=0.5))
    spread = sigma_vertical("call", 0.5, 1.0, (30, 20, 40))(store, "SPY", DAYS[0], 100.0)
    assert spread is not None
    sigma = 0.2 * 100 * math.sqrt(dte(DAYS[0], EXPIRY) / 365)
    assert abs(spread.legs[1].strike - spread.legs[0].strike - sigma) <= 0.5
    condor = delta_condor(0.16, 0.5, (30, 20, 40))(store, "SPY", DAYS[0], 100.0)
    assert condor is not None and condor.mid < 0
    low, put, call, high = condor.legs
    assert low.strike < put.strike < 100 < call.strike < high.strike
    pair = atm_straddle(store.chain("SPY", DAYS[0], 20, 40), 100.0)
    assert pair is not None
    move = pair[0].mid + pair[1].mid
    built = move_condor(EXPIRY, 1.0, 0.02)(store, "SPY", DAYS[0], 100.0)
    assert built is not None and built.legs[1].strike <= 100 - move and built.legs[2].strike >= 100 + move
    assert move_condor(EXPIRY, 2.0, 0.02, 0.05)(store, "SPY", DAYS[0], 100.0) is None  # credit under 5% of the wing
    long = straddle(EXPIRY)(store, "SPY", DAYS[0], 100.0)
    assert long is not None and long.mid == pytest.approx(move)


# ------------------------------------------------------------------ trade life cycle

def test_profit_target_fills_at_quotes_and_pays_every_cost():
    store = two_leg_store({0: (3.0, 1.0), 1: (3.2, 1.1), 2: (5.6, 1.5)})
    trade = run_trade(store, flat(), "SPY", 0, 0, open_spread(store), ExitRule(profit_share=0.5))
    assert trade is not None and (trade.exit_day, trade.reason) == (DAYS[2], "profit")
    assert trade.gross == pytest.approx(4.1 - 2.0)
    assert trade.spread_cost == pytest.approx(4 * 0.05)
    assert trade.commission == pytest.approx(4 * LEG_COMMISSION)
    assert trade.net(2.0) == pytest.approx(trade.gross - 2 * (0.2 + 4 * LEG_COMMISSION))
    assert trade.max_loss == pytest.approx(2.0 + 0.1 + 4 * LEG_COMMISSION)
    # The target needs the result after costs: 1.5 at mid is not enough here.
    store = two_leg_store({0: (3.0, 1.0), 1: (4.6, 1.1)})
    late = run_trade(store, flat(), "SPY", 0, 0, open_spread(store), ExitRule(profit_share=0.5))
    assert late is not None and late.reason == "expiry"


def test_owner_rule_closes_a_loser_three_sessions_before_expiry_and_keeps_a_winner():
    settle = DAYS.index(EXPIRY)
    losing = two_leg_store({n: (2.0, 0.8) if n else (3.0, 1.0) for n in range(settle + 1)})
    trade = run_trade(losing, flat(90), "SPY", 0, 0, open_spread(losing), ExitRule())
    assert trade is not None and (trade.exit_day, trade.reason) == (DAYS[settle - 3], "owner")
    winning = two_leg_store({n: (4.5, 1.0) if n else (3.0, 1.0) for n in range(settle + 1)})
    trade = run_trade(winning, flat(104), "SPY", 0, 0, open_spread(winning), ExitRule())
    assert trade is not None and (trade.exit_day, trade.reason) == (EXPIRY, "expiry")
    assert trade.exit_mid == 4.0
    # Only the leg in the money pays a closing cost.
    assert trade.spread_cost == pytest.approx(3 * 0.05) and trade.commission == pytest.approx(3 * LEG_COMMISSION)


def test_expiry_out_of_the_money_loses_no_more_than_the_maximum_loss():
    store = two_leg_store({0: (3.0, 1.0)})
    trade = run_trade(store, flat(90), "SPY", 0, 0, open_spread(store), ExitRule(owner_rule=False))
    assert trade is not None and trade.exit_mid == 0.0
    assert -trade.max_loss < trade.net() < 0 and trade.result() >= -RISK_SHARE


def test_an_exit_without_quotes_waits_for_the_next_quoted_session():
    store = two_leg_store({0: (3.0, 1.0), 1: (3.0, 1.0), 4: (2.0, 1.0)})
    trade = run_trade(store, flat(), "SPY", 0, 0, open_spread(store), ExitRule(), exits={2})
    assert trade is not None and (trade.exit_day, trade.reason) == (DAYS[4], "signal")
    assert trade.exit_mid == pytest.approx(1.0)


def test_fills_are_at_bid_and_ask_even_without_a_bid():
    mark = OptionQuote(DAYS[1], EXPIRY, 105.0, "call", 0.0, 0.5, 0.01, 0.2, 0.25)
    rows = [("SPY", quote(DAYS[0], EXPIRY, 100.0, "call", 2.95, 3.05, delta=0.5)),
            ("SPY", quote(DAYS[0], EXPIRY, 105.0, "call", 0.95, 1.05, delta=0.25)),
            ("SPY", quote(DAYS[1], EXPIRY, 100.0, "call", 1.9, 2.0)), ("SPY", mark)]
    store = MemoryStore(rows)
    trade = run_trade(store, flat(), "SPY", 0, 0, open_spread(store), ExitRule(max_sessions=1))
    assert trade is not None
    assert trade.net() == pytest.approx((1.9 - 0.5) - (3.05 - 0.95) - 4 * LEG_COMMISSION)


def test_an_exit_refuses_stub_quotes_and_prices_under_the_lowest_payoff():
    rows = [("SPY", quote(DAYS[0], EXPIRY, 100.0, "call", 2.95, 3.05, delta=0.5)),
            ("SPY", quote(DAYS[0], EXPIRY, 105.0, "call", 0.95, 1.05, delta=0.25)),
            ("SPY", quote(DAYS[1], EXPIRY, 100.0, "call", 1.0, 1.1)),
            ("SPY", quote(DAYS[1], EXPIRY, 105.0, "call", 0.07, 2.47)),
            ("SPY", quote(DAYS[2], EXPIRY, 100.0, "call", 0.2, 0.3)),
            ("SPY", quote(DAYS[2], EXPIRY, 105.0, "call", 0.2, 0.3)),
            ("SPY", quote(DAYS[3], EXPIRY, 100.0, "call", 0.4, 0.5)),
            ("SPY", quote(DAYS[3], EXPIRY, 105.0, "call", 0.1, 0.2))]
    store = MemoryStore(rows)
    trade = run_trade(store, flat(), "SPY", 0, 0, open_spread(store), ExitRule(max_sessions=1))
    assert trade is not None and trade.exit_day == DAYS[3] and trade.net() > -trade.max_loss


def test_time_exits_and_data_end():
    store = two_leg_store({n: (3.0, 1.0) for n in range(20)})
    by_days = run_trade(store, flat(), "SPY", 0, 0, open_spread(store), ExitRule(min_dte=21))
    assert by_days is not None and dte(by_days.exit_day, EXPIRY) <= 21 < dte(DAYS[DAYS.index(by_days.exit_day) - 1], EXPIRY)
    by_count = run_trade(store, flat(), "SPY", 0, 0, open_spread(store), ExitRule(max_sessions=3))
    assert by_count is not None and by_count.exit_day == DAYS[3]
    short = Sessions(DAYS[:5], (100.0,) * 5)
    assert run_trade(store, short, "SPY", 0, 0, open_spread(store), ExitRule()) is None
    assert run_trade(store, short, "SPY", 0, 0, open_spread(store), ExitRule(max_sessions=2)) is not None


def test_one_position_per_symbol_and_monthly_replacement():
    store = two_leg_store({n: (3.0, 1.0) for n in range(20)})
    build = vertical("call", 0.5, 0.25, (30, 0, 40))
    entries = [Entry(n, n, build) for n in range(1, 8)]
    trades, skips = run_entries(store, flat(), "SPY", entries, ExitRule(max_sessions=2))
    assert [t.entry_day for t in trades] == [DAYS[1], DAYS[4], DAYS[7]] and skips.in_position == 4
    rolled, _ = run_entries(store, flat(), "SPY", entries, ExitRule(max_sessions=2), roll=True)
    assert [t.entry_day for t in rolled] == [DAYS[1], DAYS[3], DAYS[5], DAYS[7]]
    loose, _ = run_entries(store, flat(), "SPY", entries, ExitRule(max_sessions=2), busy=False)
    assert len(loose) == 7


@pytest.mark.parametrize("cost", [1.0, 2.0])
def test_daily_returns_add_up_to_the_trade_results(cost):
    store = two_leg_store({n: (3.0 + n / 10, 1.0) for n in range(20)})
    build = vertical("call", 0.5, 0.25, (30, 0, 40))
    trades, _ = run_entries(store, flat(), "SPY", [Entry(1, 1, build), Entry(8, 8, build)], ExitRule(max_sessions=4))
    returns = account_returns(trades, DAYS, cost)
    assert sum(returns) == pytest.approx(sum(t.result(cost) for t in trades))
    assert max_drawdown([0.1, -0.5, 0.2]) == pytest.approx(-0.5)


# ------------------------------------------------------------------ signals

def frame(count: int = 900, seed: int = 3) -> signals.Frame:
    rng = random.Random(seed)
    dates = weekdays(date(2015, 1, 5), count)
    closes, vix = [100.0], [16.0]
    for _ in range(count - 1):
        vix.append(min(60.0, max(10.0, vix[-1] * math.exp(rng.gauss(0, 0.08) - 0.05 * math.log(vix[-1] / 17)))))
        closes.append(closes[-1] * math.exp(rng.gauss(0.0004, vix[-1] / 1600)))
    opens = [closes[0], *closes[:-1]]
    highs = [max(a, b) * (1 + abs(rng.gauss(0, 0.004))) for a, b in zip(opens, closes)]
    lows = [min(a, b) * (1 - abs(rng.gauss(0, 0.004))) for a, b in zip(opens, closes)]
    vix3m = tuple(18 + (value - 18) * 0.6 for value in vix)
    bars = Bars("SPY", dates, tuple(opens), tuple(highs), tuple(lows), tuple(closes), tuple(closes))
    return signals.Frame(bars, tuple(vix), vix3m, tuple(vix), "VIX")


def shortened(full: signals.Frame, size: int) -> signals.Frame:
    bars = Bars("SPY", *(getattr(full.bars, name)[:size] for name in ("dates", "open", "high", "low", "close", "adj_close")))
    return signals.Frame(bars, full.vix[:size], full.vix3m[:size], full.iv_index[:size], "VIX")


def market(one: signals.Frame) -> signals.Market:
    rng = random.Random(5)
    breadth = {day: rng.random() for day in one.bars.dates}
    return signals.Market({"SPY": one}, breadth, {"SPY": "2015-01-01"})


PRICE_ARMS = [arm for arm in prereg.arms() if arm.test in (1, 2, 3, 4, 5, 10) or arm.name == "6"]


@pytest.mark.parametrize("arm", PRICE_ARMS, ids=lambda arm: arm.key)
def test_signals_never_change_when_later_data_arrives(arm):
    full = frame()
    store = MemoryStore([])
    whole = arm.rule(market(full), store, "SPY")
    for size in (520, 700):
        part = arm.rule(market(shortened(full, size)), store, "SPY")
        cut = size - 1
        assert [(e.signal, e.entry, e.label) for e in part.entries if e.signal < cut] == \
            [(e.signal, e.entry, e.label) for e in whole.entries if e.signal < cut]
        assert {t for t in part.exits if t <= cut} == {t for t in whole.exits if t <= cut}
        assert [sorted(t for t in e.exits if t <= cut) for e in part.entries if e.signal < cut] == \
            [sorted(t for t in e.exits if t <= cut) for e in whole.entries if e.signal < cut]


def test_price_rules_trade_one_session_after_the_signal():
    data = market(frame())
    seen = 0
    for arm in PRICE_ARMS:
        plan = arm.rule(data, MemoryStore([]), "SPY")
        seen += len(plan.entries)
        delay = 0 if arm.diagnostic else 1
        assert all(e.entry - e.signal == delay for e in plan.entries), arm.key
    assert seen > 500


def test_moving_average_exits_mark_the_cross_only_and_the_baseline_has_the_same_stop():
    data = market(frame())
    plan = prereg_rule("10l")(data, MemoryStore([]), "SPY")
    assert plan.exits and not any(t + 1 in plan.exits for t in plan.exits)
    assert all(e.exits == plan.baseline_own.get(e.signal, frozenset()) for e in plan.entries)
    other = prereg_rule("10k")(data, MemoryStore([]), "SPY")
    assert len(other.baseline_own) > len(other.entries) > 0


def prereg_rule(name: str) -> signals.Rule:
    return next(arm.rule for arm in prereg.arms() if arm.name == name and not arm.variant)


def test_cheap_volatility_rearms_on_the_ratio():
    closes = [100.0 + (n % 2) for n in range(260)] + [80.0 + 3 * (n % 2) for n in range(60)]
    size = len(closes)
    low = simple_frame(closes, [1.0] * size, [20.0] * size)
    entries = signals.cheap_volatility(0.65, 0.10, prereg.LEAPS_CALL)(signals.Market({"SPY": low}), MemoryStore([]), "SPY").entries
    assert len(entries) == 1


def simple_frame(closes: list[float], vix: list[float], vix3m: list[float]) -> signals.Frame:
    dates = weekdays(date(2019, 1, 7), len(closes))
    values = tuple(closes)
    return signals.Frame(Bars("SPY", dates, values, values, values, values, values), tuple(vix), tuple(vix3m), tuple(vix), "VIX")


def test_ratio_recovery_events():
    vix = [15, 21, 22, 19.5, 19, 21, 18, 15]
    one = simple_frame([100.0] * 8, vix, [20.0] * 8)
    build = prereg.CALL_45
    def found(rule):
        return [e.signal for e in rule(signals.Market({"SPY": one}), MemoryStore([]), "SPY").entries]
    assert found(signals.ratio_recovery(1.0, 1, build)) == [3, 6]
    assert found(signals.ratio_recovery(1.0, 2, build)) == [3]
    assert found(signals.ratio_recovery(0.95, 1, build)) == [6]
    plan = signals.ratio_recovery(1.0, 1, build)(signals.Market({"SPY": one}), MemoryStore([]), "SPY")
    assert plan.exits == {2, 3, 6}


def test_washout_rearms_only_above_the_level():
    one = simple_frame([100.0] * 8, [15.0] * 8, [20.0] * 8)
    shares = [0.5, 0.08, 0.12, 0.07, 0.35, 0.09, None, 0.2]
    data = signals.Market({"SPY": one}, dict(zip(one.bars.dates, shares)))
    def found(rule):
        return [e.signal for e in rule(data, MemoryStore([]), "SPY").entries]
    assert found(signals.washout(0.10, prereg.CALL_45)) == [1, 5]
    assert found(signals.washout(0.10, prereg.CALL_45, confirm=True)) == [2, 7]


def test_strongest_picks_one_index_a_month():
    up, down = frame(seed=1), frame(seed=2)
    data = signals.Market({"SPY": up, "QQQ": down}, quotes_from={"QQQ": "2017-01-01"})
    rule = signals.strongest(126, prereg.CALL_60)
    picks = {name: {e.signal for e in rule(data, MemoryStore([]), name).entries} for name in ("SPY", "QQQ")}
    assert not picks["SPY"] & picks["QQQ"] and picks["SPY"] | picks["QQQ"]
    assert all(up.bars.dates[t] >= "2017-01-01" for t in picks["QQQ"])


def test_event_lists_and_windows():
    assert len(events.FED_DECISION_DAYS) == 143 and len(events.CPI_RELEASE_DAYS) == 215
    assert list(events.event_days()) == sorted(set(events.event_days()))
    dates = tuple(d for d in weekdays(date(2015, 1, 5), 900))
    size = len(dates)
    one = signals.Frame(Bars("SPY", dates, *((100.0,) * size,) * 5), (15.0,) * size, (20.0,) * size, (15.0,) * size, "VIX")
    data = signals.Market({"SPY": one}, quotes_from={"SPY": "2015-01-01"})
    real = {one.sessions.first_on_or_after(day) for day in events.event_days()}
    condor = signals.around_events("condor")(data, MemoryStore([]), "SPY").entries
    assert condor and all(e.exits == {e.entry + 1} and e.entry + 1 in real for e in condor)
    long = signals.around_events("straddle", before=5)(data, MemoryStore([]), "SPY").entries
    assert long and all(e.exits == {e.entry + 4} and e.entry + 5 in real for e in long)
    for extra in ({"control": True}, {"shift": 7}):
        for kind, lead in (("condor", 1), ("straddle", 5)):
            for e in signals.around_events(kind, **extra)(data, MemoryStore([]), "SPY").entries:
                assert not real & set(range(e.entry, e.entry + lead + 2))


def test_next_day_condor_uses_yesterdays_volatility():
    dates = weekdays(date(2015, 2, 2), 12)
    closes = [100, 100.2, 99.9, 100.1, 100, 100.2, 100.1, 100.0, 100.1, 100.2, 100.1, 100.0]
    size = len(dates)
    values = tuple(map(float, closes))
    one = signals.Frame(Bars("SPY", dates, values, values, values, values, values), (15.0,) * size, (20.0,) * size,
                        (15.0,) * size, "VIX")
    rows = []
    for number, day in enumerate(dates[:-1]):
        rich = 0.4 if number == 7 else 0.01
        week = (date.fromisoformat(day) + timedelta(days=7)).isoformat()
        rows += [("SPY", q) for q in model_chain(day, week, closes[number], volatility=rich, half=0.0, span=2)]
        rows += [("SPY", q) for q in model_chain(day, dates[number + 1], closes[number], half=0.005, step=0.5)]
    data = signals.Market({"SPY": one}, quotes_from={"SPY": "2015-01-01"})
    found = signals.next_day_condor(1.5, 1.0, 0.01)(data, MemoryStore(rows), "SPY").entries
    assert [(e.signal, e.entry) for e in found] == [(7, 8)]
    # The same expiry with the Saturday date of the years before 2015: 2015-02-12 is a Thursday.
    assert date.fromisoformat(dates[8]).weekday() == 3
    moved = [(s, OptionQuote(q.day, saturday(q.expiration), q.strike, q.right, q.bid, q.ask, q.mark, q.iv, q.delta))
             if q.expiration == dates[9] and q.day == dates[8] else (s, q) for s, q in rows]
    again = signals.next_day_condor(1.5, 1.0, 0.01)(data, MemoryStore(moved), "SPY").entries
    assert [(e.signal, e.entry) for e in again] == [(7, 8)]
    built = again[0].build(MemoryStore(moved), "SPY", dates[8], closes[8])
    assert built is not None and built.expiration == "2015-02-14"


# ------------------------------------------------------------------ intraday rules

def session(closes: list[float], *, first: float | None = None, spread: float = 0.02) -> intraday.Day:
    values = closes + [closes[-1]] * (intraday.FULL_DAY_BARS - len(closes))
    opens = [first if first is not None else values[0], *values[:-1]]
    highs = [max(a, b) + spread for a, b in zip(opens, values)]
    lows = [min(a, b) - spread for a, b in zip(opens, values)]
    return intraday.Day("2020-03-02", tuple(opens), tuple(highs), tuple(lows), tuple(values), (1000.0,) * len(values))


def test_gap_rules():
    assert intraday.gap_down_buy(session([98.5]), 100.0) == intraday.Move(1, 1, intraday.LAST_BAR)
    assert intraday.gap_down_buy(session([97.0]), 100.0) is None
    day = session([99.0, 99.1, 99.0, 99.0, 99.4, 99.6, 100.1])
    assert intraday.gap_range_break(day, 100.0) == intraday.Move(1, 5, 7)  # target reached in bar 6
    stopped = session([99.0, 99.1, 99.0, 99.0, 99.4, 99.3, 98.8])
    assert intraday.gap_range_break(stopped, 100.0) == intraday.Move(1, 5, 7)
    assert intraday.gap_range_break(session([100.1]), 100.0) is None


def test_range_width_pullback_and_last_half_hour():
    path = [100.0, 100.2, 100.1, 100.0, 100.1, 100.1, 100.4, 100.7, 100.8, 100.7, 100.3, 100.2, 100.1, 100.0, 99.9]
    move = intraday.range_width_pullback(session(path), 100.0)
    assert move is not None and move.side == 1 and path[move.entry - 1] <= 100.3
    assert intraday.range_width_pullback(session([100.0] * 10), 100.0) is None
    up = intraday.last_half_hour(session([101.0]), 100.0)
    assert up == intraday.Move(1, 72, 77)
    down = intraday.last_half_hour(session([99.0]), 100.0)
    assert down is not None and down.side == -1


def test_model_prices_and_controls():
    price = bs_price("call", 100, 101, 0.01, 0.0, 0.0, 0.3)
    assert intraday.implied_volatility("call", 100, 101, 0.01, price) == pytest.approx(0.3, abs=1e-4)
    assert intraday.implied_volatility("call", 100, 90, 0.01, 1.0) is None
    model = intraday.Model((1.0, 1.0, 1.0), (0.01, 0.01, 0.01))
    day = session([400.0, 404.0], first=400.0)
    trade = intraday.model_trade("SPY", day, intraday.Move(1, 1, 70), 0.2, model, 0.005)
    assert trade is not None and trade.exit_mid == pytest.approx(2.0, abs=0.1) and trade.net() > 0
    assert trade.max_loss == pytest.approx(trade.entry_mid + 0.02 + 4 * LEG_COMMISSION)
    days = [intraday.Day(f"2020-03-{n:02d}", *(getattr(session([98.5]), k) for k in ("open", "high", "low", "close", "volume")))
            for n in range(2, 7)]
    previous = {d.date: 100.0 if d.date == "2020-03-04" else 98.5 for d in days}
    trades, controls = intraday.run_rule("SPY", days, previous, {d.date: 0.2 for d in days}, model, intraday.gap_down_buy, 0.01)
    assert len(trades) == 1 and controls[0] == pytest.approx(trades[0].result())


# ------------------------------------------------------------------ gate adapter

def made(day: str, net: float, *, symbol: str = "SPY", label: str = "base") -> Trade:
    return Trade(symbol, day, day, day, day, label, "time", 1.0, 1.0 + net + 0.1, 1.0, 2.0, 0.05, 0.05, 2, 2, ())


def test_same_day_trades_are_one_observation():
    trades = [made("2020-01-06", 0.5), made("2020-01-06", 0.1, symbol="QQQ"), made("2020-01-07", -0.2)]
    assert gate.clustered(trades) == pytest.approx({"2020-01-06": 0.006, "2020-01-07": -0.002})


def test_baseline_gap_uses_symbol_label_and_year():
    trades = [made("2020-01-06", 0.5), made("2021-01-06", 0.5)]
    baseline = [made("2020-02-06", 0.2), made("2020-03-06", 0.4), made("2020-03-06", 9, label="other")]
    assert gate.baseline_gaps(trades, baseline) == pytest.approx([0.002, 0.002])


def test_control_pairing_and_p_value():
    rows = gate.paired_control([made("2020-01-06", 0.5)], [made("2020-02-01", 0.1), made("2021-01-01", 5)])
    assert rows[0].control_return_value == pytest.approx(0.001)
    assert gate.paired_control([made("2020-01-06", 0.5)], [])[0].control_return_value is None
    good = gate.one_sided_p([0.01, 0.012, 0.009, 0.011] * 5, "x")
    bad = gate.one_sided_p([-0.01, -0.012, -0.009, -0.011] * 5, "x")
    assert good is not None and bad is not None and good < 0.01 and bad > 0.99
    assert gate.one_sided_p([0.1], "x") is None


def context(**changes) -> gate.Context:
    values = {"dates": weekdays(date(2013, 1, 7), 1700), "holdout": "2016-01-01", "last_day": "2019-08-09",
              "family_trials": 5, "study_trials": 120.0, "sharpe_variance": 1e-4, "neighbour_share": 1.0,
              "cells": {}, "q_value": 0.01}
    return gate.Context(**{**values, **changes})


def test_score_and_verdicts():
    dates = context().dates
    cells = {day: "a" if n % 2 else "b" for n, day in enumerate(dates)}
    good = [made(day, 0.4 if n % 3 else -0.2) for n, day in enumerate(dates[::5])]
    found = gate.score(prereg.SWING, "good", good, context(cells=cells), baseline=[made(d, 0.0) for d in dates[::7]])
    assert found.held_back_net > 0 and found.baseline_interval is not None and found.baseline_interval.low > 0
    assert found.in_sample_net + found.held_back_net == pytest.approx(found.net)
    assert found.failed == () and found.report.status == "pass"
    assert gate.verdict(prereg.SWING, found, 0.01, needs_baseline=True) == "Pass"
    assert gate.verdict(prereg.SWING, found, 0.20, needs_baseline=True) == "Inconclusive"
    bare = gate.score(prereg.SWING, "good", good, context(cells=cells))
    assert gate.verdict(prereg.SWING, bare, 0.01, needs_baseline=True) == "Inconclusive"
    bad = gate.score(prereg.SWING, "bad", [made(day, -0.3) for day in dates[::5]], context(cells=cells))
    assert gate.verdict(prereg.SWING, bad, 0.9, needs_baseline=True) == "Fail"
    few = gate.score(prereg.SWING, "few", good[:20], context(cells=cells))
    assert gate.verdict(prereg.SWING, few, 0.01, needs_baseline=True) == "Inconclusive: too few trades"


def test_daily_and_event_families_miss_evidence_that_this_data_lacks():
    dates = context().dates
    good = [made(day, 0.4 if n % 3 else -0.2) for n, day in enumerate(dates[::4])]
    control = [made(day, 0.0) for day in dates[::3]]
    streams = (tuple(account_returns(good, dates)), tuple(account_returns(good[::2], dates)))
    daily = gate.score(prereg.DAILY, "d", good, context(variant_returns=streams), control=control)
    assert {"pinAudit", "intradayQuoteFreshness"} <= set(daily.failed) and "matchedControl" not in daily.failed
    cells = {day: "one" for day in dates}
    event = gate.score(prereg.EVENT, "e", good, context(placebo_passed=True, cells=cells), control=control)
    assert set(event.failed) == {"eventWidening"}


def test_folds_regimes_alpha_and_summary():
    trades = [made("2019-02-01", 0.1), made("2021-02-01", -0.1), made("2024-02-01", 0.2)]
    assert gate.folds(trades, "2019-01-01", "2025-12-31") == 1 + 1
    days = [f"2020-01-{n:02d}" for n in range(1, 13)]
    count, split, table = gate.regimes([made(d, 0.1) for d in days], {d: "x" if n < 6 else "y" for n, d in enumerate(days)})
    assert (count, split) == (2, True) and table["x"][0] == 6
    assert gate.regression_alpha([0.001 + 2 * x for x in (0.01, -0.02, 0.03)], [0.01, -0.02, 0.03]) == pytest.approx(0.252)
    assert gate.regression_alpha([0.1, 0.1, 0.1], [0.0, 0.0, 0.0]) is None
    assert gate.test_verdict(["Fail", "Pass"]) == "Pass"
    assert gate.test_verdict(["Fail", "Inconclusive"]) == "Inconclusive"
    assert gate.test_verdict(["Fail", "Fail"]) == "Fail"


def test_registered_arms():
    arms = prereg.arms()
    primary = [arm.name for arm in arms if not arm.variant]
    assert primary == ["1", "2", "3", "4", "5a", "5b", "6", "7", "8a", "8b", *(f"10{c}" for c in "abcdefghijkl")]
    assert len({arm.key for arm in arms}) == len(arms)
    for test in (6, 7, 8):  # the gate allows at most 5 trials in these families
        assert sum(arm.test == test for arm in arms) == 5
    text = (ROOT.parents[1] / "research/backtests/quote-menu/preregistration.md").read_text(encoding="utf-8")
    assert all(f"| {name} " in text for name in primary if name.startswith("10"))
    assert "115 earlier option-form trials" in text and prereg.PRIOR_TRIALS == 115
