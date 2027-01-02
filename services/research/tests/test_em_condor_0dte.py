"""Rules of the expected-move iron condor study with made-up quotes. Needs no vendor data."""
from __future__ import annotations

import unittest

from strategies.em_condor_0dte import (
    CHECK_GRID,
    LAST_EXIT,
    MAIN_GRID,
    PRIMARY,
    PRIMARY_SPEC,
    SPECS,
    Book,
    Session,
    Spec,
    Trade,
    Variant,
    choose,
    condor_price,
    nearest_strike,
    reality_check,
    short_strikes,
    simulate,
    straddle_mid,
    summarize,
    verdict,
)

SPOT = 6000.0
# Straddle 40: short strikes 5960 and 6040, wings of 20 at 5940 and 6060.
ENTRY = {"5960P": [5.0, 5.2, SPOT, 1], "6040C": [4.0, 4.2, SPOT, 1],
         "5940P": [2.0, 2.2, SPOT, 1], "6060C": [1.0, 1.2, SPOT, 1]}


def quotes(short: float, wing: float, spot: float = SPOT) -> dict:
    """The same mid price for both short legs and for both long legs, each with a spread of 0.20."""
    half = 0.1
    return {"5960P": [short - half, short + half, spot, 1], "6040C": [short - half, short + half, spot, 1],
            "5940P": [wing - half, wing + half, spot, 1], "6060C": [wing - half, wing + half, spot, 1]}


def session(path: dict, close: float = SPOT) -> Session:
    return Session("2026-01-05", SPOT, 40.0, ENTRY, path, close)


def variant(target: float | None = 0.25, stop: float | None = None, spec: Spec = PRIMARY_SPEC) -> Variant:
    return Variant(spec, 20, target, stop)


def done(result: Trade | str) -> Trade:
    assert isinstance(result, Trade), result
    return result


class Strikes(unittest.TestCase):
    def test_rounds_to_the_nearest_listed_strike(self) -> None:
        self.assertEqual([nearest_strike(x) for x in (6002.4, 6002.5, 5997.6)], [6000, 6005, 6000])
        self.assertEqual(short_strikes(6001.0, 41.0), (5960, 6040))

    def test_straddle_uses_the_strike_nearest_to_spot(self) -> None:
        book = {"6000C": [20.0, 20.4], "6000P": [19.0, 19.4], "6005C": [1, 1], "6005P": [1, 1]}
        self.assertAlmostEqual(straddle_mid(book, 6001.0) or 0, 39.4)
        del book["6000P"]
        self.assertEqual(straddle_mid(book, 6001.0), 2)
        self.assertIsNone(straddle_mid({"6000C": [20.0, 20.4]}, 6001.0))


class Prices(unittest.TestCase):
    def test_opens_at_the_bid_of_shorts_and_the_ask_of_longs(self) -> None:
        book = Book(session({}), 600)
        self.assertAlmostEqual(condor_price(book, (5960, 6040), 20, 600, opening=True) or 0, 5 + 4 - 2.2 - 1.2 - 0.05)

    def test_closes_at_the_ask_of_shorts_and_the_bid_of_longs(self) -> None:
        book = Book(session({605: quotes(3.0, 1.0)}), 600)
        self.assertAlmostEqual(condor_price(book, (5960, 6040), 20, 605, opening=False) or 0, 2 * 3.1 - 2 * 0.9 + 0.05)

    def test_stress_zero_is_the_mid_and_two_doubles_spread_and_slippage(self) -> None:
        book = Book(session({605: quotes(3.0, 1.0)}), 600)
        prices = [condor_price(book, (5960, 6040), 20, 605, opening=False, stress=s) or 0 for s in (0, 2)]
        self.assertAlmostEqual(prices[0], 4.0)
        self.assertAlmostEqual(prices[1], 4.0 + 4 * 0.2 + 0.1)

    def test_a_close_never_costs_more_than_the_width(self) -> None:
        book = Book(session({605: quotes(30.0, 5.0)}), 600)
        self.assertEqual(condor_price(book, (5960, 6040), 20, 605, opening=False), 20)


class MissingQuotes(unittest.TestCase):
    def test_keeps_the_last_quote_for_ten_minutes(self) -> None:
        stale = {k: v for k, v in quotes(3.0, 1.0).items() if k != "6040C"}
        book = Book(session({605: stale, 610: stale, 615: stale}), 600)
        self.assertEqual(book.leg(6040, "C", 610, is_long=False), (4.0, 4.2))
        self.assertIsNone(book.leg(6040, "C", 615, is_long=False))

    def test_an_old_long_leg_counts_as_worthless(self) -> None:
        stale = {k: v for k, v in quotes(3.0, 1.0).items() if k != "6060C"}
        book = Book(session({605: stale, 610: stale, 615: stale}), 600)
        self.assertEqual(book.leg(6060, "C", 615, is_long=True), (0.0, 0.0))

    def test_an_in_the_money_leg_comes_from_the_other_option(self) -> None:
        now = {"6040P": [0.9, 1.1, 6050.0, 1]}
        bid, ask = Book(session({605: now}), 600).leg(6040, "C", 605, is_long=False) or (0, 0)
        self.assertAlmostEqual((bid + ask) / 2, 11.0)
        self.assertAlmostEqual(ask - bid, 0.2)

    def test_an_old_in_the_money_quote_does_not_break_a_spread(self) -> None:
        """Both puts are 200 points in the money after a fast fall, so the condor costs its full width."""
        now = {"5960P": [185.0, 187.0, 5774.0, 110], "5960C": [0.0, 0.1, 5760.0, 2], "5940C": [0.0, 0.1, 5760.0, 1],
               "6040C": [0.0, 0.1, 5760.0, 3], "6060C": [0.0, 0.1, 5760.0, 3]}
        book = Book(session({605: now}), 600)
        self.assertEqual(condor_price(book, (5960, 6040), 20, 605, opening=False), 20)
        del now["5960C"]  # nobody trades the worthless call: the old quote moves with SPX
        bid, ask = book.leg(5960, "P", 605, is_long=False) or (0, 0)
        self.assertEqual((bid, ask), (199.0, 201.0))
        now["5960P"] = [199.5, 200.5, 5760.5, 4]
        self.assertEqual(book.leg(5960, "P", 605, is_long=False), (199.5, 200.5))

    def test_an_in_the_money_leg_without_its_partner_keeps_the_last_quote(self) -> None:
        book = Book(session({605: {"5960P": [1.0, 1.1, 6050.0, 1]}}), 600)
        self.assertEqual(book.leg(6040, "C", 605, is_long=False), (54.0, 54.2))  # SPX rose 50 points

    def test_a_missing_wing_at_the_entry_is_never_bought_at_an_invented_price(self) -> None:
        entry = {k: v for k, v in ENTRY.items() if k != "5940P"}
        day = Session("2026-01-05", SPOT, 40.0, entry, {LAST_EXIT: quotes(2.0, 1.0)}, SPOT)
        self.assertEqual(simulate(day, variant()), "no quote for a leg at the entry")

    def test_the_entry_quotes_win_over_a_path_mark_at_the_same_minute(self) -> None:
        book = Book(session({600: quotes(9.0, 1.0)}), 600)
        self.assertEqual(book.leg(5960, "P", 600, is_long=False), (5.0, 5.2))

    def test_an_old_quote_never_creates_a_profit(self) -> None:
        cheap = quotes(2.0, 1.0)
        short_gone = {k: v for k, v in cheap.items() if k != "6040C"}
        wing_gone = {k: v for k, v in quotes(2.5, 1.0).items() if k != "6060C"}
        path = {605: quotes(4.0, 1.0), 610: short_gone, 615: wing_gone, 620: quotes(2.5, 1.0)}
        self.assertEqual(done(simulate(session(path), variant())).minute, 620)

    def test_a_mark_without_any_quote_is_unusable(self) -> None:
        self.assertIsNone(Book(session({}), 600).leg(6060, "C", 700, is_long=True))


class Exits(unittest.TestCase):
    """The credit is 5.55, so a 25% profit has a limit of 4.15 after rounding down to a tick."""

    def test_the_profit_order_fills_at_its_limit_and_never_better(self) -> None:
        trade = done(simulate(session({605: quotes(4.0, 1.0), 610: quotes(1.0, 0.5)}), variant()))
        self.assertEqual((trade.reason, trade.minute), ("target", 610))
        self.assertAlmostEqual(trade.debit, 4.15)
        self.assertAlmostEqual(trade.pnl, (5.55 - 4.15) * 100 - 12.80)
        self.assertAlmostEqual(trade.max_loss, (20 - 5.55) * 100 + 12.80)

    def test_a_profit_at_the_price_of_the_mark_can_be_better_than_the_limit(self) -> None:
        trade = done(simulate(session({605: quotes(1.0, 0.5)}), variant(), at_mark=True))
        self.assertAlmostEqual(trade.debit, 2 * 1.1 - 2 * 0.4 + 0.05)

    def test_the_loss_exit_fills_at_the_price_of_the_mark(self) -> None:
        path = {605: quotes(6.0, 1.0), 610: quotes(9.0, 1.0), LAST_EXIT: quotes(2.0, 1.0)}
        trade = done(simulate(session(path), variant(stop=2.0)))
        self.assertEqual((trade.reason, trade.minute), ("stop", 610))
        self.assertAlmostEqual(trade.debit, 2 * 9.1 - 2 * 0.9 + 0.05)

    def test_without_a_loss_rule_the_same_day_can_recover(self) -> None:
        path = {610: quotes(9.0, 1.0), LAST_EXIT: quotes(2.0, 1.0)}
        self.assertEqual(done(simulate(session(path), variant())).reason, "target")

    def test_a_late_stop_fills_at_the_next_mark(self) -> None:
        path = {610: quotes(9.0, 1.0), 615: quotes(10.0, 1.0)}
        trade = done(simulate(session(path), variant(stop=2.0), stop_delay=1))
        self.assertEqual((trade.reason, trade.minute), ("stop", 615))

    def test_the_time_exit_closes_at_1545(self) -> None:
        trade = done(simulate(session({LAST_EXIT: quotes(4.0, 1.0)}), variant(target=None)))
        self.assertEqual((trade.reason, trade.minute), ("time", 945))

    def test_settlement_pays_the_distance_past_the_short_strike(self) -> None:
        path = {LAST_EXIT: quotes(4.0, 1.0)}
        trade = done(simulate(session(path, close=6047.0), variant(target=None), settle=True))
        self.assertEqual((trade.reason, trade.debit), ("settled", 7.0))
        self.assertAlmostEqual(trade.pnl, (5.55 - 7) * 100 - 6.40)
        self.assertEqual(done(simulate(session(path, close=5900.0), variant(target=None), settle=True)).debit, 20.0)

    def test_a_position_without_a_price_at_1545_goes_to_the_settlement(self) -> None:
        trade = done(simulate(session({610: quotes(4.5, 1.0)}, close=5950.0), variant()))
        self.assertEqual((trade.reason, trade.debit), ("settled", 10.0))

    def test_higher_costs_lower_the_result(self) -> None:
        day = session({LAST_EXIT: quotes(4.0, 1.0)})
        results = [done(simulate(day, variant(target=None), stress=s)).pnl for s in (0, 1, 1.5, 2)]
        self.assertEqual(results, sorted(results, reverse=True))

    def test_names_the_reason_for_a_day_without_a_trade(self) -> None:
        empty = Session("2026-01-05", SPOT, 40.0, {}, {}, SPOT)
        self.assertEqual(simulate(empty, variant()), "no quote for a leg at the entry")
        flat = {name: [0.1, 0.2, SPOT, 1] for name in ENTRY}
        self.assertEqual(simulate(Session("2026-01-05", SPOT, 40.0, flat, {}, SPOT), variant()), "no credit")


class Registration(unittest.TestCase):
    def test_the_grids_have_the_registered_size(self) -> None:
        self.assertEqual((len(set(MAIN_GRID)), len(set(CHECK_GRID))), (32, 96))
        self.assertIn(PRIMARY, MAIN_GRID)
        self.assertEqual([(s.entry, s.multiple) for s in SPECS], [(600, 1.0), (600, 1.25), (585, 1.0), (720, 1.0)])

    def test_the_best_average_wins_and_a_tie_goes_to_the_smaller_width(self) -> None:
        wide, narrow, other = (Variant(PRIMARY_SPEC, w, 0.25, None) for w in (50, 20, 30))
        self.assertEqual(choose({wide: 5.0, narrow: 5.0, other: 1.0}), narrow)
        self.assertEqual(choose({wide: 6.0, narrow: 5.0, other: 1.0}), wide)

    def test_all_conditions_must_hold_for_the_same_variant(self) -> None:
        good = {"mean": 20.0, "ci_lower": 2.0, "p": 0.01, "stressed": 5.0, "max_loss": 1900.0}
        bad = {"mean": -5.0, "ci_lower": -40.0, "p": 0.9, "stressed": -20.0, "max_loss": 1900.0}
        self.assertEqual(verdict([bad, good]), "works")
        for change in ({"ci_lower": -1.0}, {"p": 0.05}, {"stressed": 0.0}, {"max_loss": 2001.0}):
            self.assertEqual(verdict([bad, good | change]), "not proven")
        self.assertEqual(verdict([bad, bad]), "does not work")


class Statistics(unittest.TestCase):
    def test_summary_and_drawdown(self) -> None:
        trades = [Trade(f"2026-01-0{i}", 5, 4, pnl, 1500, "target", 610) for i, pnl in enumerate((50, -200, 30, 40), 1)]
        result = summarize(trades)
        self.assertEqual((result["n"], result["win_rate"], result["net"]), (4, 0.75, -80))
        self.assertEqual((result["avg_win"], result["avg_loss"]), (40, -200))
        self.assertEqual((result["worst"], result["worst_day"], result["drawdown"]), (-200, "2026-01-02", 200))
        self.assertEqual(summarize([]), {"n": 0})

    def test_the_corrected_p_value_finds_a_real_edge_and_not_a_lucky_one(self) -> None:
        noise = {f"n{k}": [((i * (37 + k * 11)) % 101) - 50.0 for i in range(200)] for k in range(20)}
        edge = [20 + ((i * 53) % 101) - 50.0 for i in range(200)]
        result = reality_check(noise | {"edge": edge}, draws=400)
        self.assertLess(result["edge"], 0.01)
        self.assertTrue(all(result[n] > 0.05 for n in noise))
        self.assertLessEqual(reality_check({"edge": edge}, draws=400)["edge"], result["edge"])

    def test_the_corrected_p_value_needs_the_same_days(self) -> None:
        with self.assertRaises(ValueError):
            reality_check({"a": [1.0] * 20, "b": [1.0] * 19})


if __name__ == "__main__":
    unittest.main()
