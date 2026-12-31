"""Tests of the three-part profit-taking exit study (card vertex-three-tranche-exit-backtest). Synthetic data only."""
from __future__ import annotations

from dataclasses import replace
from datetime import date, timedelta
import math
from pathlib import Path as FilePath
import random
import sys

import pytest

ROOT = FilePath(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from strategies.stoploss_premium.bars import Series  # noqa: E402
from strategies.stoploss_premium.real_quotes import QuoteBook, RealUnderlying, validate_quote  # noqa: E402
from strategies.tranche_exit import rules, stats, study  # noqa: E402

T = (0.10, 0.50, 1.00)
RULES = rules.exit_rules(*T)


def days(n: int, start: date = date(2020, 1, 1)) -> tuple[str, ...]:
    out: list[str] = []
    d = start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += timedelta(days=1)
    return tuple(out)


def path(net: list[float], *, missing: tuple[int, ...] = (), start: date = date(2020, 1, 1), cut: int | None = None) -> rules.Path:
    return rules.Path("SPY", days(len(net), start), tuple(net), tuple(k not in missing for k in range(len(net))),
                      len(net) - 4 if cut is None else cut, 2.0)


def events(p: rules.Path, name: str, **fill: str) -> list[tuple[int, float, str]]:
    return [(f.k, round(f.net, 6), f.reason) for f in rules.simulate(p, RULES[name], **fill)]  # type: ignore[arg-type]


def random_path(rng: random.Random, n: int = 30) -> rules.Path:
    x, net = 0.0, [-0.02]
    for _ in range(n - 1):
        x = max(-1.0, x + rng.gauss(0, 0.25))
        net.append(x)
    return path(net, missing=tuple(k for k in range(1, n) if rng.random() < 0.1))


# --- exits ------------------------------------------------------------------------------------------

def test_each_exit_on_a_winner_that_falls_back() -> None:
    p = path([-0.02, 0.12, 0.60, 0.30, -0.05, 0.40, 1.20, 1.10, 0.90, 0.80])
    assert events(p, "a_three_part") == [(1, 0.10, "target"), (2, 0.50, "target"), (6, 1.00, "target")]
    assert events(p, "b_three_part_be") == [(1, 0.10, "target"), (2, 0.50, "target"), (4, -0.05, "breakeven")]
    assert events(p, "c_all_at_medium") == [(2, 0.50, "target")]
    assert events(p, "d_half_then_runner") == [(1, 0.10, "target"), (4, -0.05, "breakeven")]
    assert events(p, "e_current_rule") == [(9, 0.80, "end")]


def test_end_rule_sells_a_loser_once_and_holds_a_winner() -> None:
    assert events(path([0, -0.1, -0.2, -0.3, -0.4, 0.9, 0.9, 0.9]), "e_current_rule") == [(4, -0.4, "end")]
    # Not a loser at T-3: held to expiry, also when it loses after that.
    assert events(path([0, -0.1, -0.2, -0.3, 0.0, -0.9, -0.9, -1.0]), "e_current_rule") == [(7, -1.0, "end")]


def test_target_counts_at_the_t3_and_expiry_closes_and_not_at_entry() -> None:
    assert events(path([0, 0, 0, 0, 0.55, 0, 0, 0]), "c_all_at_medium") == [(4, 0.5, "target")]
    assert events(path([0, 0, 0, 0, 0, 0, 0, 0.7]), "c_all_at_medium") == [(7, 0.5, "target")]
    assert events(path([0.9, 0, 0, 0, 0, 0, 0, 0.2]), "c_all_at_medium") == [(7, 0.2, "end")]


def test_stop_waits_one_session_and_needs_a_loss_of_the_whole_gain() -> None:
    p = path([0, 0.10, 0.01, 0.0, 0.5, 0.5, 0.5, 0.5, 0.5])
    assert events(p, "d_half_then_runner")[1] == (3, 0.0, "breakeven")
    # A stop that was never armed does nothing.
    assert events(path([0, 0.05, -0.2, 0.05, 0.05, 0.05, 0.05, 0.04]), "d_half_then_runner")[1] == (7, 0.04, "end")


def test_settlement_is_not_paid_to_a_position_sold_at_t3() -> None:
    p = replace(path([0, -0.1, -0.2, -0.3, -0.4, -0.5, -0.5, -0.6]), settle=2.0)
    assert events(p, "e_current_rule") == [(4, -0.4, "end")]


def test_stop_of_the_last_part_waits_for_the_second_target_and_the_runner_has_no_target() -> None:
    p = path([0, 0.12, -0.10, 0.60, 1.50, 1.40, 1.30, 1.20])
    assert events(p, "b_three_part_be") == [(1, 0.10, "target"), (3, 0.50, "target"), (4, 1.00, "target")]
    assert events(path([0, 0.12, 0.60, 1.50, 1.40, 1.40, 1.30, 1.20]), "d_half_then_runner")[1] == (7, 1.20, "end")


def test_missing_quotes_trigger_and_fill_nothing() -> None:
    net = [0, 0.6, 0.6, 0.2, 0.2, 0.3, 0.3, 0.3]
    assert events(path(net, missing=(1, 2)), "c_all_at_medium") == [(7, 0.3, "end")]
    # T-3 without a quote: the check moves to the next quoted session.
    assert events(path([0, -0.1, -0.1, -0.1, -0.5, -0.6, 0.2, 0.2], missing=(4,)), "e_current_rule") == [(5, -0.6, "end")]
    # Expiry without a quote: settled, but it is not a target fill.
    assert events(path([0, 0, 0, 0, 0, 0, 0, 0.7], missing=(7,)), "c_all_at_medium") == [(7, 0.7, "end")]


def test_fill_variants() -> None:
    p = path([0, 0.70, 0.40, 0.2, 0.2, 0.3, 0.3, 0.3])
    assert events(p, "c_all_at_medium", target_fill="close") == [(1, 0.70, "target")]
    assert events(p, "c_all_at_medium", target_fill="next") == [(2, 0.40, "target")]
    q = path([0, 0.12, -0.10, -0.30, 0.2, 0.3, 0.3, 0.3])
    assert events(q, "d_half_then_runner")[1] == (2, -0.10, "breakeven")
    assert events(q, "d_half_then_runner", stop_fill="next")[1] == (3, -0.30, "breakeven")


def test_three_parts_equal_the_mean_of_three_single_exits_and_shares_add_up() -> None:
    rng = random.Random(3)
    for _ in range(300):
        p = random_path(rng)
        got = {n: rules.net_return(rules.simulate(p, r)) for n, r in RULES.items()}
        assert math.isclose(got["a_three_part"], (got["all_at_modest"] + got["c_all_at_medium"] + got["all_at_large"]) / 3, abs_tol=1e-12)
        for r in RULES.values():
            fills = rules.simulate(p, r)
            assert math.isclose(sum(f.share for f in fills), 1.0)
            assert all(1 <= f.k <= p.last and f.net >= -1 for f in fills)


def test_later_prices_never_change_an_earlier_fill() -> None:
    rng = random.Random(4)
    for _ in range(200):
        p = random_path(rng)
        for r in RULES.values():
            for f, part in zip(rules.simulate(p, r), r, strict=True):
                if f.k >= p.last:
                    continue
                net = [*p.net[: f.k + 1], *(rng.uniform(-1, 5) for _ in range(p.last - f.k))]
                changed = rules.Path(p.symbol, p.dates, tuple(net), p.quoted, p.cut, p.debit)
                assert rules.simulate(changed, (part,))[0] == f


# --- targets ----------------------------------------------------------------------------------------

def test_hit_rate_and_single_mean_agree_with_the_simulation() -> None:
    rng = random.Random(5)
    paths = [random_path(rng) for _ in range(200)]
    for level in (0.10, 0.50, 1.50):
        fills = [rules.simulate(p, (rules.Part(1.0, level),))[0] for p in paths]
        assert rules.hit_rate(paths, level) == sum(f.reason == "target" for f in fills) / len(fills)
        assert math.isclose(rules.single_exit_mean(paths, level), sum(f.net for f in fills) / len(fills), abs_tol=1e-12)


def ladder(peaks: list[float]) -> list[rules.Path]:
    return [path([0, x, 0, 0, 0, 0, 0, 0]) for x in peaks]


def test_hit_rate_limits_are_exact() -> None:
    """Of 40 trades, 32 reach T1 (80%), 20 reach T2 (50%) and 11 reach T3 (27.5%). One trade less moves each target."""
    assert (rules.MODEST_HIT, rules.MEDIUM_HIT, rules.LARGE_HIT) == (0.80, 0.50, 0.275)
    t = rules.calibrate(ladder([1.20] * 11 + [0.60] * 9 + [0.20] * 12 + [0.0] * 8))
    assert t is not None and (t.modest, t.medium, t.large) == (0.20, 0.60, 1.20)
    low = rules.calibrate(ladder([1.20] * 11 + [0.60] * 9 + [0.20] * 11 + [0.0] * 9))
    assert low is not None and low.modest == 0.10 and not low.modest_reached
    mid = rules.calibrate(ladder([1.20] * 11 + [0.60] * 8 + [0.40] * 13 + [0.0] * 8))
    assert mid is None  # T2 falls to 0.40, the same level as T1
    top = rules.calibrate(ladder([1.20] * 10 + [0.90] * 1 + [0.60] * 9 + [0.20] * 12 + [0.0] * 8))
    assert top is not None and top.large == 0.90


def test_targets_follow_the_hit_rates() -> None:
    # 20 trades: 16 reach 0.20, 10 reach 0.60, 6 reach 1.20.
    t = rules.calibrate(ladder([1.20] * 6 + [0.60] * 4 + [0.20] * 6 + [0.0] * 4))
    assert t is not None
    assert (t.modest, t.medium, t.large, t.modest_reached) == (0.20, 0.60, 1.20, True)
    assert t.hit == (0.8, 0.5, 0.3)
    low = rules.calibrate(ladder([1.20] * 6 + [0.60] * 4 + [0.0] * 10))
    assert low is not None and low.modest == 0.10 and not low.modest_reached


def test_no_room_for_three_targets() -> None:
    assert rules.calibrate([]) is None
    assert rules.calibrate(ladder([0.0] * 10)) is None
    assert rules.calibrate(ladder([0.60] * 10)) is None                  # all levels in one place
    assert rules.calibrate(ladder([0.65] * 6 + [0.60] * 4 + [0.20] * 10)) is None  # medium and large 5 points apart


def test_ideal_medium_target_has_the_best_mean() -> None:
    # Single-exit means: 0.6 x level up to 0.50, then 0.3 x level. The 3-point average is best at 0.45 (0.27).
    t = rules.calibrate(ladder([0.95] * 6 + [0.5] * 6 + [0.15] * 8), "ideal")
    assert t is not None
    assert (t.modest, t.medium, t.large) == (0.15, 0.45, 0.95)


# --- trades on quotes -------------------------------------------------------------------------------

def series(closes: list[float], start: date = date(2020, 1, 1)) -> Series:
    c = tuple(closes)
    return Series("SPY", days(len(c), start), c, tuple(x + 0.5 for x in c), tuple(x - 0.5 for x in c), c, c)


def test_breakout_entries_are_mirror_images_one_session_after_the_signal() -> None:
    up = [100.0] * 25 + [102.0] + [103.0] * 3 + [100.0] * 25 + [105.0] + [100.0] * 3
    down = [200 - x for x in up]
    assert study.breakout_entries(series(up), "bullish") == [26, 55]
    assert study.breakout_entries(series(down), "bearish") == [26, 55]
    assert study.breakout_entries(series(down), "bullish") == study.breakout_entries(series(up), "bearish")
    # Two crosses closer than the spacing give one entry; a signal on the last session has no entry session.
    near = [100.0] * 25 + [102.0, 100.0, 100.0, 104.0] + [100.0] * 5
    assert study.breakout_entries(series(near), "bullish") == [26]
    for gap, want in ((9, [26]), (10, [26, 36])):
        closes = [100.0] * 25 + [102.0] + [100.0] * (gap - 1) + [104.0] + [100.0] * 5
        assert study.breakout_entries(series(closes), "bullish") == want
    assert study.breakout_entries(series([100.0] * 25 + [102.0]), "bullish") == []
    # A long run above the level is one breakout, not a new one after each spacing.
    assert study.breakout_entries(series([100.0] * 25 + [102.0 + 2 * k for k in range(30)]), "bullish") == [26]


def test_breakout_entry_uses_no_later_price() -> None:
    rng = random.Random(6)
    closes = [100.0]
    for _ in range(300):
        closes.append(closes[-1] * (1 + rng.gauss(0, 0.01)))
    for side in study.SIDES:
        full = study.breakout_entries(series(closes), side)
        cut = study.breakout_entries(series(closes[:200]), side)
        assert cut == [i for i in full if i < 200]
        assert cut


EXPIRY = "2020-02-21"  # third Friday
ENTRY = "2020-01-07"


def book(right: str, strikes: dict[float, tuple[float, float, float]], drop: tuple[str, ...] = (),
         empty: tuple[str, ...] = ()) -> tuple[RealUnderlying, QuoteBook, int]:
    """Quotes of (bid, ask, delta) per strike, the same on each session."""
    s = series([100.0] * 60)
    b = QuoteBook("SPY")
    for d in s.dates:
        if d > EXPIRY or d in drop:
            continue
        for strike, (bid, ask, delta) in strikes.items():
            x, y = (0.0, 0.0) if d in empty else (bid, ask)
            q, why = validate_quote(d, EXPIRY, strike, right, x, y, delta=delta)
            assert q is not None, why
            b.add(q)
    # A later expiry that keeps quotes to the end of the data, as in the real files.
    for d in s.dates:
        if d > "2020-03-20":
            break
        q, _ = validate_quote(d, "2020-03-20", 100.0, right, 5.0, 5.1, delta=0.5 if right == "call" else -0.5)
        assert q is not None
        b.add(q)
    return RealUnderlying(s), b.finalize(), s.index()[ENTRY]


CALLS = {100.0: (3.00, 3.10, 0.50), 105.0: (1.00, 1.08, 0.30)}
PUTS = {100.0: (3.00, 3.10, -0.50), 95.0: (1.00, 1.08, -0.30), 105.0: (6.0, 6.2, -0.75)}


@pytest.mark.parametrize(("side", "quotes"), [("bullish", CALLS), ("bearish", PUTS)])
def test_debit_and_close_value_match_a_hand_calculation(side: study.Side, quotes: dict[float, tuple[float, float, float]]) -> None:
    u, b, i = book(study.RIGHT[side], quotes)
    spread = study.build_trade(u, b, i, side, "spread")
    single = study.build_trade(u, b, i, side, "long")
    assert isinstance(spread, study.Trade) and isinstance(single, study.Trade)
    assert single.path.debit == pytest.approx(3.10 + 0.0065)
    assert single.path.net[1] == pytest.approx((3.00 - 0.0065) / (3.10 + 0.0065) - 1)
    assert spread.path.debit == pytest.approx(3.10 + 0.0065 - (1.00 - 0.0065))
    close = (3.00 - 0.0065) - (1.08 + 0.0065)
    assert spread.path.net[1] == pytest.approx(close / spread.path.debit - 1)
    # Doubled spread: 3.05 +/- 0.10 and 1.04 +/- 0.08.
    assert spread.wide.debit == pytest.approx(3.15 + 0.0065 - (0.96 - 0.0065))
    assert spread.wide.net[1] == pytest.approx((2.95 - 0.0065 - 1.12 - 0.0065) / spread.wide.debit - 1)
    assert spread.path.dates[0] == ENTRY and spread.path.dates[-1] == EXPIRY
    assert spread.path.dates[spread.path.cut] == "2020-02-18"


def test_worthless_sold_leg_costs_nothing_at_expiry_and_a_better_quote_wins() -> None:
    """Fund at 103: the 100 call is worth 3, the sold 105 call expires worthless with a bid of 0."""
    s = series([100.0] * 30 + [103.0] * 30)
    b = QuoteBook("SPY")
    for d in s.dates:
        if d > EXPIRY:
            break
        for strike, (bid, ask, delta) in ({100.0: (3.20, 3.30, 0.9), 105.0: (0.0, 0.05, 0.01)} if d == EXPIRY else CALLS).items():
            x, _ = validate_quote(d, EXPIRY, strike, "call", bid, ask, delta=delta)
            assert x is not None
            b.add(x)
    t = study.build_trade(RealUnderlying(s), b.finalize(), s.index()[ENTRY], "bullish", "spread")
    assert isinstance(t, study.Trade)
    assert t.path.net[-1] == pytest.approx((3.20 - 0.0065) / t.path.debit - 1)
    assert t.wide.net[-1] == pytest.approx((3.15 - 0.0065) / t.wide.debit - 1)
    assert t.settled.settle == t.path.net[-1]  # the quote pays more than intrinsic value less commission


def test_expiry_nearest_45_days_is_chosen() -> None:
    b = QuoteBook("SPY")
    for exp in ("2020-02-21", "2020-03-20"):
        q, _ = validate_quote("2020-01-21", exp, 100.0, "call", 3.0, 3.1, delta=0.5)
        assert q is not None
        b.add(q)
    b.finalize()
    picked = study.pick_legs(b, "2020-01-21", "bullish", "long")
    assert not isinstance(picked, str) and picked[0] == "2020-02-21"  # 31 and 59 days: both 14 away, the first wins
    assert study.DTE == (30, 60, 45)


def test_put_spread_sells_the_lower_strike() -> None:
    u, b, _ = book("put", PUTS)
    picked = study.pick_legs(b, ENTRY, "bearish", "spread")
    assert picked is not None
    assert [(leg.strike, leg.qty) for leg in picked[1]] == [(100.0, 1), (95.0, -1)]


def test_missing_and_empty_quotes_are_flagged_and_never_trigger() -> None:
    for kind in ({"drop": ("2020-01-15",)}, {"empty": ("2020-01-15",)}):
        u, b, i = book("call", CALLS, **kind)  # type: ignore[arg-type]
        for form in study.FORMS:
            t = study.build_trade(u, b, i, "bullish", form)
            assert isinstance(t, study.Trade)
            k = t.path.dates.index("2020-01-15")
            assert not t.path.quoted[k] and not t.wide.quoted[k]
            assert t.path.net[k] == t.path.net[k - 1]
            assert sum(not q for q in t.path.quoted) == 1


def test_a_trade_that_cannot_be_built_gives_its_reason() -> None:
    u, b, i = book("call", CALLS, drop=days(60)[12:40])
    assert study.build_trade(u, b, i, "bullish", "long") == "quotesMissing"
    u, b, i = book("call", {100.0: (3.0, 3.1, 0.50)})
    assert study.build_trade(u, b, i, "bullish", "spread") == "noUsableDelta"
    assert study.build_trade(u, b, i - 5, "bullish", "long") == "noMonthlyExpiry"


def test_close_values_at_expiry() -> None:
    """At expiry: strikes 100/105 with the fund at 110, quotes far from the $5.00 that the spread is worth."""
    s = series([100.0] * 30 + [110.0] * 30)
    b = QuoteBook("SPY")
    u = RealUnderlying(s)
    for d in s.dates:
        if d > EXPIRY:
            break
        last = d == EXPIRY
        for strike, bid, ask, delta in ((100.0, 1.0 if last else 3.0, 11.0 if last else 3.1, 0.5), (105.0, 0.5 if last else 1.0, 5.5 if last else 1.08, 0.3)):
            q, _ = validate_quote(d, EXPIRY, strike, "call", bid, ask, delta=delta)
            assert q is not None
            b.add(q)
    b.finalize()
    i = s.index()[ENTRY]
    single, spread = (study.build_trade(u, b, i, "bullish", f) for f in study.FORMS)
    assert isinstance(single, study.Trade) and isinstance(spread, study.Trade)
    assert single.path.net[-1] == pytest.approx((1.0 - 0.0065) / single.path.debit - 1)
    assert spread.path.net[-1] == -1.0                                   # 1.00 - 5.50 is below 0
    # Doubled spread moves the bid of the bought leg to 0. That is a real bid of 0, not a missing quote worth $10.
    assert single.wide.net[-1] == -1.0 and spread.wide.net[-1] == -1.0
    # The sensitivity run settles at intrinsic value less commission when the quote pays less.
    assert single.settled.settle == pytest.approx((10.0 - 0.0065) / single.path.debit - 1)
    assert spread.settled.settle == pytest.approx((5.0 - 0.013) / spread.path.debit - 1)
    assert spread.wide_settled.settle == pytest.approx((5.0 - 0.013) / spread.wide.debit - 1)
    assert spread.settled.net == spread.path.net and spread.wide_settled.net == spread.wide.net


def test_doubled_spread_of_a_spread_position_at_expiry() -> None:
    q = {100.0: (9.90, 10.10, 0.5), 105.0: (4.95, 5.05, 0.3)}
    s = series([100.0] * 30 + [110.0] * 30)
    b = QuoteBook("SPY")
    for d in s.dates:
        if d > EXPIRY:
            break
        for strike, (bid, ask, delta) in (q if d == EXPIRY else CALLS).items():
            x, _ = validate_quote(d, EXPIRY, strike, "call", bid, ask, delta=delta)
            assert x is not None
            b.add(x)
    t = study.build_trade(RealUnderlying(s), b.finalize(), s.index()[ENTRY], "bullish", "spread")
    assert isinstance(t, study.Trade)
    assert t.path.net[-1] == pytest.approx((9.90 - 5.05 - 0.013) / t.path.debit - 1)
    assert t.wide.net[-1] == pytest.approx((9.80 - 5.10 - 0.013) / t.wide.debit - 1)


def test_wide_quotes_never_drop_a_trade() -> None:
    s = series([100.0] * 30 + [110.0] * 30)
    b = QuoteBook("SPY")
    missing = s.dates[8:14]  # 6 of 34 sessions
    for d in s.dates:
        if d > EXPIRY:
            break
        if d not in missing:
            x, _ = validate_quote(d, EXPIRY, 100.0, "call", *((1.0, 11.0) if d == EXPIRY else (3.0, 3.1)), delta=0.5)
            assert x is not None
            b.add(x)
    t = study.build_trade(RealUnderlying(s), b.finalize(), s.index()[ENTRY], "bullish", "long")
    assert isinstance(t, study.Trade) and t.wide.net[-1] == -1.0


def test_settlement_pays_open_parts_only_and_is_no_target() -> None:
    p = replace(path([0, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.30]), settle=1.20)
    assert events(p, "a_three_part") == [(7, 0.10, "target"), (7, 1.20, "end"), (7, 1.20, "end")]
    assert events(p, "e_current_rule") == [(7, 1.20, "end")]
    stopped = replace(path([0, 0.05, 0.05, 0.05, 0.05, 0.05, 0.12, -0.5]), settle=0.4)
    assert events(stopped, "d_half_then_runner")[1] == (7, 0.4, "breakeven")


def test_saturday_expiry_of_a_good_friday_month_is_monthly() -> None:
    b = QuoteBook("SPY")
    for exp in ("2014-04-19", "2014-04-25"):  # Good Friday was 2014-04-18
        q, _ = validate_quote("2014-03-10", exp, 100.0, "call", 3.0, 3.1, delta=0.5)
        assert q is not None
        b.add(q)
    assert b.finalize().select_expiry("2014-03-10", min_dte=30, max_dte=60, target_dte=45, monthly_only=True) == "2014-04-19"


# --- statistics -------------------------------------------------------------------------------------

def test_account_steps_and_drawdown() -> None:
    p = path([-0.10, 0.12, 0.60, 0.30, -0.05, 0.40, 1.20, 1.10, 0.90, 0.80])
    fills = [rules.simulate(p, RULES["b_three_part_be"])]
    steps = stats.account_steps([p], fills, p.dates)
    assert steps[0] == pytest.approx(2 * -0.10)
    assert sum(steps) == pytest.approx(2 * rules.net_return(fills[0]))
    assert steps[5:] == [0.0] * 5
    assert stats.max_drawdown([1, -3, 1, -2, 5]) == 4
    assert stats.max_drawdown([-1, -1, 3]) == 2
    assert stats.max_drawdown([1, 1]) == 0


def test_statistics_constants() -> None:
    assert (stats.LEVEL, stats.BLOCK_MONTHS, stats.REPS, stats.RISK_PCT) == (0.90, 3, 2000, 2.0)
    assert stats.interval(list(range(1, 101))) == (5, 95)
    assert stats.trade_summary([x / 100 for x in range(1, 101)])["p05"] == 0.05
    draw = stats.draw_blocks(9, 1, 1)[0]
    assert all((draw[i + 1] - draw[i]) % 9 == 1 and (draw[i + 2] - draw[i]) % 9 == 2 for i in (0, 3, 6))


def test_a_fall_inside_one_month_counts() -> None:
    cal = days(20, date(2020, 1, 1))
    steps, base = [0.0, 5.0, -4.0, 4.0] + [0.0] * 16, [0.0, 5.0, -2.0, 2.0] + [0.0] * 16
    assert stats.drawdown_ratio_interval(steps, base, cal, [[0]], ["2020-01"]) == (2.0, 2.0)


def test_drawdown_of_drawn_months_equals_the_direct_calculation() -> None:
    rng = random.Random(8)
    cal = days(260)
    months = stats.months_between(cal[0], cal[-1])
    a, b = [rng.gauss(0, 1) for _ in cal], [rng.gauss(0, 1) for _ in cal]
    for draw in stats.draw_blocks(len(months), 20, 1):
        def direct(steps: list[float], draw: list[int] = draw) -> float:
            return stats.max_drawdown([s for i in draw for d, s in zip(cal, steps, strict=True) if d[:7] == months[i]])
        lo, hi = stats.drawdown_ratio_interval(a, b, cal, [draw], months)
        assert lo == hi == pytest.approx(direct(a) / direct(b))


def test_interval_is_reproducible_and_covers_the_mean() -> None:
    rng = random.Random(9)
    cal = days(700)
    dates = [cal[i] for i in range(0, 700, 3)]
    values = [rng.gauss(0.1, 1) for _ in dates]
    months = stats.months_between(cal[0], dates[-1])
    draws = stats.draw_blocks(len(months), 500, 7)
    lo, hi = stats.mean_interval(dates, values, months, draws)
    assert lo < sum(values) / len(values) < hi
    assert (lo, hi) == stats.mean_interval(dates, values, months, stats.draw_blocks(len(months), 500, 7))
    assert stats.mean_interval(dates, [0.25] * len(dates), months, draws) == pytest.approx((0.25, 0.25))


def test_peak_open_counts_both_end_days() -> None:
    assert stats.peak_open([("2020-01-01", "2020-01-05"), ("2020-01-05", "2020-01-09"), ("2020-01-06", "2020-01-07")]) == 2


@pytest.mark.parametrize(("new", "old", "want"), [
    ((5.0, 0.0), (1.0, 2.0), True), ((2.0, 1.0), (2.0, 1.0), False), ((3.0, 1.0), (4.0, 2.0), True),
    ((-8.0, 20.0), (-5.0, 10.0), False), ((-5.0, 10.0), (-8.0, 20.0), True), ((1.0, 5.0), (-1.0, 4.0), False),
])
def test_gain_for_drawdown_of_winning_and_losing_accounts(new: tuple[float, float], old: tuple[float, float], want: bool) -> None:
    assert stats.better_for_drawdown(new, old) is want


def verdict_row(**change: object) -> dict:
    cur = {"mean": 0.05, "interval": (0.01, 0.09), "halves": [0.04, 0.06], "drawdownRatio": 1.0,
           "drawdownRatioInterval": (0.8, 1.2), "accountHalves": [((1.0, 1.0), (2.0, 1.0))] * 2}
    row: dict = {"trades": 150, "mean": 0.1, "meanDoubleSpread": 0.05, "vsCurrent": cur,
                 "vsSimpler": {"c_all_at_medium": {"mean": 0.01, "drawdownRatio": 1.1}}}
    for key, value in change.items():
        (cur if key in cur else row)[key] = value
    return row


@pytest.mark.parametrize(("change", "want"), [
    ({}, "adopt for a paper test"),
    ({"trades": 99}, "not enough data"),
    ({"trades": 100}, "adopt for a paper test"),
    ({"mean": -0.01, "interval": (0.01, 0.09)}, "adopt for a paper test"),  # `mean` here is the paired mean
    ({"meanDoubleSpread": 0.0}, "do not adopt"),
    ({"interval": (0.0, 0.09)}, "do not adopt"),
    ({"halves": [-0.01, 0.1]}, "do not adopt"),
    ({"halves": [0.04, None], "accountHalves": [((2.0, 1.0), (1.0, 1.0)), None]}, "do not adopt"),
    ({"interval": (-0.1, 0.1), "drawdownRatio": 0.90, "drawdownRatioInterval": (0.6, 0.99),
      "accountHalves": [((2.0, 1.0), (1.0, 1.0))] * 2}, "adopt for a paper test"),
    ({"interval": (-0.1, 0.1), "drawdownRatio": 0.91, "drawdownRatioInterval": (0.6, 0.99),
      "accountHalves": [((2.0, 1.0), (1.0, 1.0))] * 2}, "do not adopt"),
    ({"interval": (-0.1, 0.1), "drawdownRatio": 0.80, "drawdownRatioInterval": (0.6, 1.0),
      "accountHalves": [((2.0, 1.0), (1.0, 1.0))] * 2}, "do not adopt"),
    ({"interval": (-0.1, 0.1), "drawdownRatio": 0.80, "drawdownRatioInterval": (0.6, 0.9),
      "accountHalves": [((2.0, 1.0), (1.0, 1.0)), ((1.0, 1.0), (1.0, 1.0))]}, "do not adopt"),
    ({"vsSimpler": {"c_all_at_medium": {"mean": 0.0, "drawdownRatio": 1.0}}}, "simpler exit preferred"),
    ({"vsSimpler": {"c_all_at_medium": {"mean": -0.1, "drawdownRatio": 0.9}}}, "adopt for a paper test"),
])
def test_each_line_of_the_verdict(change: dict, want: str) -> None:
    assert stats.verdict(verdict_row(**change))[0] == want


def test_a_losing_exit_is_never_adopted() -> None:
    row = verdict_row()
    row["mean"] = 0.0
    assert stats.verdict(row)[0] == "do not adopt"


# --- whole cell -------------------------------------------------------------------------------------

def make_trades(seed: int, years: range) -> list[study.Trade]:
    rng = random.Random(seed)
    out = []
    for y in years:
        for m in range(1, 11):
            for _ in range(2):
                p = random_path(rng)
                p = rules.Path("SPY", days(len(p.net), date(y, m, 1)), p.net, p.quoted, p.cut, p.debit)
                wide = rules.Path(p.symbol, p.dates, tuple(max(-1.0, x - 0.04) for x in p.net), p.quoted, p.cut, p.debit)
                out.append(study.Trade("bullish", "long", p, wide, replace(p, settle=p.net[-1] + 0.3), replace(wide, settle=wide.net[-1] + 0.2)))
    return out


def test_cell_sets_targets_on_the_early_period_only() -> None:
    early, late = make_trades(1, range(2008, 2016)), make_trades(2, range(2017, 2024))
    cal = days(4300, date(2008, 1, 1))
    one = study.cell_results(early + late, cal, reps=50)
    two = study.cell_results(early + make_trades(99, range(2017, 2024)), cal, reps=50)
    assert one["targets"] is not None and one["targets"] == two["targets"]
    assert one["exits"]["e_current_rule"]["mean"] != two["exits"]["e_current_rule"]["mean"]
    assert one["testTrades"] == len(late) and one["calibrationTrades"] == len(early)
    assert abs(one["identityGap"]) < 1e-12
    assert set(one["verdicts"]) == {"a_three_part", "b_three_part_be"}
    row = one["exits"]["c_all_at_medium"]
    assert row["gainPoints"] == pytest.approx(stats.RISK_PCT * row["mean"] * len(late))


def test_each_sensitivity_run_does_what_its_name_says() -> None:
    late = make_trades(2, range(2017, 2024))
    got = study.cell_results(make_trades(1, range(2008, 2016)) + late, days(4300, date(2008, 1, 1)), reps=20)
    t = got["targets"]
    levels = (t["modest"], t["medium"], t["large"])

    def mean(kind: str, name: str, k: float = 1.0, **fill: str) -> float:
        rule = rules.exit_rules(*(k * x for x in levels))[name]
        return sum(rules.net_return(rules.simulate(getattr(x, kind), rule, **fill)) for x in late) / len(late)  # type: ignore[arg-type]

    want = {"targetAtCloseBid": mean("path", "a_three_part", target_fill="close"),
            "targetNextClose": mean("path", "a_three_part", target_fill="next"),
            "expiryAtIntrinsic": mean("settled", "a_three_part"),
            "targetsTimes0.75": mean("path", "a_three_part", 0.75), "targetsTimes1.25": mean("path", "a_three_part", 1.25)}
    main = got["exits"]["a_three_part"]["mean"]
    assert main == pytest.approx(mean("path", "a_three_part"))
    for run, value in want.items():
        assert got["sensitivity"][run]["exits"]["a_three_part"]["mean"] == pytest.approx(value), run
        assert abs(value - main) > 1e-6, run
    early = [x.path for x in make_trades(1, range(2008, 2016))]
    ideal = rules.calibrate(early, "ideal")
    assert ideal is not None and ideal.medium != t["medium"]
    ideal_mean = sum(rules.net_return(rules.simulate(x.path, rules.exit_rules(ideal.modest, ideal.medium, ideal.large)["c_all_at_medium"])) for x in late) / len(late)
    assert got["sensitivity"]["idealMedium"]["exits"]["c_all_at_medium"]["mean"] == pytest.approx(ideal_mean)
    d = got["sensitivity"]["stopNextClose"]["exits"]["d_half_then_runner"]["mean"]
    assert d == pytest.approx(mean("path", "d_half_then_runner", stop_fill="next")) != got["exits"]["d_half_then_runner"]["mean"]
    assert got["exits"]["a_three_part"]["meanDoubleSpread"] == pytest.approx(mean("wide", "a_three_part"))
    assert got["sensitivity"]["expiryAtIntrinsic"]["exits"]["e_current_rule"]["meanDoubleSpread"] == pytest.approx(mean("wide_settled", "e_current_rule"))


def test_halves_and_open_trades_of_a_cell() -> None:
    """(c) sells at T2 = +50% on day 1 in the first half and never sells early in the second half."""
    def trade(d: date, net: list[float]) -> study.Trade:
        p = path(net, start=d)
        return study.Trade("bullish", "long", p, p, p, p)

    def month(y: int, m: int) -> date:
        return date(y, m, 1)
    early = [trade(month(y, m), [0, x, 0, 0, 0, 0, 0, 0.0]) for y in range(2009, 2013) for m, x in
             zip(range(1, 11), [1.0] * 3 + [0.5] * 2 + [0.2] * 3 + [0.0] * 2, strict=True)]
    first = [trade(date(2021, 6, 28 + k), [0, 0.6, 0, 0, 0, 0, 0, 0.1]) for k in range(3)]
    second = [trade(month(2022, m), [0, 0, 0, 0, 0, 0, 0, 0.2]) for m in range(1, 5)]
    got = study.cell_results(early + first + second, days(4300, date(2008, 1, 1)), reps=10)
    assert got["targets"]["medium"] == 0.5
    row = got["exits"]["c_all_at_medium"]
    assert row["vsCurrent"]["halves"] == pytest.approx([0.4, 0.0])
    (gain, _), (base, _) = row["vsCurrent"]["accountHalves"][0]
    assert (gain, base) == pytest.approx((2 * 0.5 * 3, 2 * 0.1 * 3))
    assert row["peakOpenTrades"] == 2 and got["exits"]["e_current_rule"]["peakOpenTrades"] == 3


def test_account_size_for_three_contracts() -> None:
    def trade(d: date, debit: float) -> study.Trade:
        p = replace(path([0.0] * 8, start=d), debit=debit)
        return study.Trade("bullish", "long", p, p, p, p)
    old, new = trade(date(2023, 1, 2), 50.0), [trade(date(2025, m, 3), x) for m, x in ((2, 4.0), (3, 5.0), (4, 9.0))]
    (row,) = study.sizing({("schedule", "bullish", "long"): [old, *new], ("breakout", "bullish", "long"): [old]})
    assert (row["entries"], row["maxLossOne"], row["maxLossThree"], row["accountForThree"]) == (3, 500.0, 1500.0, 75000.0)


def test_build_trades_counts_drops_by_year_and_reason() -> None:
    s = series([100.0] * 25 + [102.0] + [100.0] * 34)
    empty = QuoteBook("SPY").finalize()
    trades, counts = study.build_trades({"SPY": s}, lambda _symbol, _right, wanted: [(wanted, empty)])
    assert not any(trades.values())
    assert counts["attempted"] == counts["noQuotesOnEntryDay"] == counts["droppedByYear"]["2020"]["noQuotesOnEntryDay"] > 0


def test_a_cell_without_test_trades_has_not_enough_data() -> None:
    cal = days(3000, date(2008, 1, 1))
    assert set(study.cell_results(make_trades(1, range(2008, 2016)), cal, reps=5)["verdicts"].values()) == {"not enough data"}
    assert set(study.cell_results([], cal, reps=5)["verdicts"].values()) == {"no room for three targets"}


def test_trades_over_the_period_change_are_in_neither_period() -> None:
    def at(d: date) -> study.Trade:
        p = path([0.0] * 30, start=d)
        return study.Trade("bullish", "long", p, p, p, p)
    before, across, after = at(date(2016, 10, 3)), at(date(2016, 12, 20)), at(date(2017, 1, 2))
    assert study.split([before, across, after]) == ([before], [after])
