"""Rule tests for the second batch of @figuringoutmoney signal checks (hand-built bars and seeded random walks)."""
from __future__ import annotations

import math
import random
from datetime import date, timedelta

import pytest
from indicators import adx, ema
from strategies.fom_signals import study as base
from strategies.fom_signals_batch2 import setups as g
from strategies.fom_signals_batch2 import study

VERDICTS = {"supported", "contradicted", "mixed", "too few events"}


def weekdays(start: date, count: int) -> list[date]:
    days, day = [], start
    while len(days) < count:
        if day.weekday() < 5:
            days.append(day)
        day += timedelta(days=1)
    return days


def walk(days: list[date], seed: int, sigma: float = 0.012, drift: float = 0.0003) -> dict[date, float]:
    rng, value, out = random.Random(seed), 100.0, {}
    for day in days:
        value *= math.exp(drift + rng.gauss(0.0, sigma))
        out[day] = value
    return out


def bars_of(closes: list[float], days: list[date] | None = None, spread: float = 0.01) -> g.Ohlc:
    """Bars around each close: open at the previous close, high and low ``spread`` outside both."""
    opens = [closes[0], *closes[:-1]]
    highs = [max(o, c) * (1 + spread) for o, c in zip(opens, closes, strict=True)]
    lows = [min(o, c) * (1 - spread) for o, c in zip(opens, closes, strict=True)]
    return g.Ohlc(days or weekdays(date(2000, 1, 3), len(closes)), opens, highs, lows, list(closes))


def walk_bars(days: list[date], seed: int, drift: float = 0.0003) -> g.Ohlc:
    series = walk(days, seed, drift=drift)
    return bars_of([series[day] for day in days], days)


def manual(opens: list[float], highs: list[float], lows: list[float], closes: list[float]) -> g.Ohlc:
    return g.Ohlc(weekdays(date(2001, 1, 1), len(closes)), opens, highs, lows, closes)


class TestFiles:
    def test_load_ohlc_drops_bad_bars_and_counts_them(self, tmp_path):
        path = tmp_path / "X.ohlc.csv"
        path.write_text("date,open,high,low,close,source\n"
                        "2020-01-02,10,11,9,10.5,yahoo\n"
                        "2020-01-03,10,11,9,,yahoo\n"  # missing close
                        "2020-01-06,10,9,11,10,yahoo\n"  # high below low
                        "2020-01-07,10,11,9,12,yahoo\n"  # close above the high
                        "2020-01-08,8,11,9,10,yahoo\n"  # open below the low
                        "2020-01-09,-1,11,9,10,yahoo\n"  # not positive
                        "2020-01-10,10,12,9.5,11,ibkr\n"
                        "2020-01-13,8.999999999999998,11,9,11.000000000000002,yahoo\n")  # rounding: clamped
        bars = g.load_ohlc(path)
        assert bars.days == [date(2020, 1, 2), date(2020, 1, 10), date(2020, 1, 13)]
        assert (bars.open, bars.high, bars.low, bars.close) == (
            [10.0, 10.0, 9.0], [11.0, 12.0, 11.0], [9.0, 9.5, 9.0], [10.5, 11.0, 11.0])
        assert bars.dropped == 5

    def test_restrict_keeps_the_given_dates(self):
        bars = bars_of([1.0, 2.0, 3.0])
        kept = g.restrict(bars, {bars.days[0], bars.days[2]})
        assert kept.close == [1.0, 3.0] and kept.days == [bars.days[0], bars.days[2]]

    def test_load_weekly_skips_rows_without_a_number(self, tmp_path):
        path = tmp_path / "NAAIM.csv"
        path.write_text("date,value\n2024-01-03,98.5\n2024-01-10,\n2024-01-17,nan\n2024-01-24,-12\n")
        assert g.load_weekly(path) == {date(2024, 1, 3): 98.5, date(2024, 1, 24): -12.0}

    def test_parse_naaim_table_reads_date_and_number_and_skips_other_rows(self):
        html = ("<table><thead><tr><th>Date</th><th>NAAIM Number</th></tr></thead><tbody>"
                "<tr><td>09/16/2026</td><td class='text-end'>71.92</td><td>-50</td></tr>"
                "<tr><td>09/09/2026</td><td> 1,05.5 </td></tr>"
                "<tr><td>bad</td><td>1</td></tr><tr><td>09/02/2026</td><td>n/a</td></tr><tr><td>x</td></tr>"
                "</tbody></table><p>outside a cell</p>")
        assert g.parse_naaim_table(html) == {date(2026, 9, 16): 71.92, date(2026, 9, 9): 105.5}


class TestBarRules:
    def test_support_line_runs_under_every_value_and_touches_the_lowest(self):
        values = [1.0, 3.0, 2.0, 4.0, 3.5]
        intercept, slope = g.support_line(values)
        gaps = [value - (intercept + slope * x) for x, value in enumerate(values)]
        assert slope == pytest.approx(0.6) and min(gaps) == pytest.approx(0.0) and all(gap >= -1e-12 for gap in gaps)

    def test_support_breaks_need_a_rising_line_and_a_close_below_it(self):
        rising = [float(x) for x in range(10)]
        assert g.support_breaks([*rising, 5.0], 10)[-1] is True
        assert g.support_breaks([*rising, 10.0], 10)[-1] is False
        assert g.support_breaks([*reversed(rising), -5.0], 10)[-1] is False  # falling line
        assert g.support_breaks(rising, 10) == [False] * 10

    def test_reversal_lows_need_a_fresh_low_and_an_up_close(self):
        bars = manual(opens=[10, 10, 10, 9.0, 9.0], highs=[11, 11, 11, 10, 10], lows=[9.5, 9.5, 9.5, 8.0, 8.5],
                      closes=[10, 10, 9.2, 9.5, 8.9])
        assert g.reversal_lows(bars, 3) == [False, False, False, True, False]  # last bar: no fresh low, down close

    def test_stalls_after_stretch_need_a_close_above_the_average_then_a_lower_close(self):
        assert g.stalls_after_stretch([1.0, 1.0, 2.0, 1.5, 1.6], 2) == [False, False, False, True, False]

    def test_holy_grail_setup_needs_a_strong_rising_trend_and_a_touch_of_the_ema(self):
        bars = walk_bars(weekdays(date(2000, 1, 3), 1500), 11, drift=0.001)
        lines = adx(bars.high, bars.low, bars.close, g.ADX_PERIOD)
        average = ema(bars.close, g.EMA_PERIOD)
        found = g.holy_grail_setups(bars)
        assert len(found) == 28
        for t in found:
            p = t - 1
            assert lines.adx[p] > g.ADX_LEVEL and lines.adx[p] > lines.adx[p - g.ADX_RISE_BARS]
            assert lines.plus_di[p] > lines.minus_di[p] and bars.close[p] > average[p] and bars.low[t] <= average[t]
        steady = bars_of([100 * 1.01 ** t for t in range(60)], spread=0.002)
        assert g.holy_grail_setups(steady) == []  # ADX is flat at its top, not rising, and no pullback
        assert g.holy_grail_setups(bars_of([100.0 + (t % 2) for t in range(60)])) == []


def trade_bars(after_highs: list[float], after_lows: list[float], after_opens: list[float] | None = None,
               after_closes: list[float] | None = None) -> g.Ohlc:
    """A setup at index SWING_BARS (high 10, low 9) after bars with highs up to 12, then the given bars."""
    n0 = g.SWING_BARS
    opens = [10.0] * n0 + [9.5] + (after_opens or [h - 0.1 for h in after_highs])
    highs = [11.0] * (n0 - 1) + [12.0] + [10.0] + after_highs
    lows = [9.5] * n0 + [9.0] + after_lows
    closes = [10.0] * n0 + [9.5] + (after_closes or [(h + low) / 2 for h, low in zip(after_highs, after_lows,
                                                                                     strict=True)])
    opens = [min(max(o, low), h) for o, h, low in zip(opens, highs, lows, strict=True)]
    return manual(opens, highs, lows, closes)


class TestBuyStopTrade:
    t = g.SWING_BARS
    hold = g.HOLD_BARS

    def test_no_fill_within_the_fill_bars(self):
        bars = trade_bars([9.9] * (self.hold + 5), [9.5] * (self.hold + 5))
        assert g.buy_stop_trade(bars, self.t) is None

    def test_target_exit_at_the_prior_swing_high(self):
        highs = [10.5, 11.0, 12.5] + [11.0] * self.hold
        bars = trade_bars(highs, [9.6] * len(highs))
        trade = g.buy_stop_trade(bars, self.t)
        assert trade is not None and trade.reason == "target" and trade.entry == pytest.approx(10.4)
        assert trade.exit == pytest.approx(12.4) and trade.exit_bar == self.t + 3  # open above the target

    def test_stop_on_the_entry_bar_and_gap_through_the_stop(self):
        highs = [10.5] + [10.2] * (self.hold + 2)
        entry_stop = trade_bars(highs, [8.5] + [9.6] * (self.hold + 2))
        trade = g.buy_stop_trade(entry_stop, self.t)
        assert trade is not None and (trade.reason, trade.exit, trade.exit_bar) == ("stop", 9.0, self.t + 1)
        gap = trade_bars(highs, [9.6, 8.0] + [9.6] * (self.hold + 1), after_opens=[10.4, 8.5] + [10.0] * (self.hold + 1))
        trade = g.buy_stop_trade(gap, self.t)
        assert trade is not None and trade.reason == "stop" and trade.exit == pytest.approx(8.5)
        assert trade.ret == pytest.approx(8.5 / 10.4 - 1.0)

    def test_time_exit_without_a_target_above_the_entry(self):
        highs = [12.5] + [12.6] * (self.hold + 1)
        bars = trade_bars(highs, [9.6] * len(highs), after_opens=[12.1] * len(highs),
                          after_closes=[12.2] * len(highs))
        trade = g.buy_stop_trade(bars, self.t)
        assert trade is not None and trade.reason == "time" and trade.entry == pytest.approx(12.1)
        assert trade.exit_bar == self.t + 1 + self.hold and trade.exit == pytest.approx(12.2)

    def test_incomplete_window_is_skipped(self):
        bars = trade_bars([10.5] * 5, [9.6] * 5)
        assert g.buy_stop_trade(bars, self.t) is None

    def test_setup_without_a_swing_history_uses_no_target(self):
        highs = [11.0] + [11.5] * (self.hold + 3)
        bars = manual([10.0] * len(highs), highs, [9.5] + [10.0] * (len(highs) - 1), [10.5] * len(highs))
        trade = g.buy_stop_trade(bars, 0)
        assert trade is not None and trade.reason == "time"


def oil_case(oil_after: float) -> tuple[dict[date, float], dict[date, float], dict[date, float]]:
    """USO up 1 a day for 20 days, then a straight line to ``oil_after`` 21 days later; the ETF is
    150 - USO / 2 (correlation -1, one scan hit at index 19); SPY is flat."""
    days = weekdays(date(2010, 1, 4), 60)
    path = [100.0 + i for i in range(20)] + [119.0 + (oil_after - 119.0) * k / 21 for k in range(1, 41)]
    uso = dict(zip(days, path, strict=True))
    return uso, {day: 150.0 - value / 2 for day, value in uso.items()}, dict.fromkeys(days, 100.0)


def weekly_daily(values: list[float]) -> dict[date, float]:
    """A daily series that holds each weekly value for the five weekdays of its week."""
    days = weekdays(date(2007, 1, 1), 5 * len(values))
    return {day: values[i // 5] for i, day in enumerate(days)}


class TestClaims:
    days = weekdays(date(2006, 1, 2), 3200)

    def test_oil_scan_splits_hits_by_the_oil_move_and_measures_etf_minus_spy(self):
        uso, etf, spy = oil_case(oil_after=98.0)
        claim = study.oil_inverse_scan(uso, spy, {"INV": etf})
        assert claim.events == 1 and claim.verdict == "too few events"
        rows = dict(claim.rows)
        assert rows["scan hits per ETF"] == "INV 1"
        assert rows["scan hit, USO fell: ETF minus SPY, 21 days"].startswith(f"n=1, mean {101.0 / 90.5 - 1:+.2%}")
        assert rows["scan hit, USO rose: ETF minus SPY, 21 days"] == "0 events"
        uso, etf, spy = oil_case(oil_after=140.0)
        rows = dict(study.oil_inverse_scan(uso, spy, {"INV": etf}).rows)
        assert rows["scan hit, USO fell: ETF minus SPY, 21 days"] == "0 events"
        assert rows["scan hit, USO rose: ETF minus SPY, 21 days"].startswith(f"n=1, mean {80.0 / 90.5 - 1:+.2%}")

    def test_commodity_break_measures_dbc_over_the_index_after_a_known_break(self):
        weeks = 163
        # a convex rise (every week above the line of the weeks before it), then a 10% drop at week 110
        equities = [100.0 * math.exp(0.01 * w + 1e-5 * w * w) * (0.9 if w >= 110 else 1.0) for w in range(weeks)]
        claim = study.spx_commodity_break(weekly_daily(equities), weekly_daily([100.0] * weeks))
        rows = dict(claim.rows)
        # only the break at week 110 has 52 later weeks; DBC / S&P 500 falls as the index keeps rising
        expected = equities[110] / equities[162] - 1
        assert rows["break, DBC / S&P 500 next 52 weeks"].startswith(f"n=1, mean {expected:+.2%}")
        assert claim.events >= 1

    def test_one_trade_at_a_time_skips_setups_inside_an_open_trade(self):
        highs = [10.5, 11.0, 12.5] + [11.0] * g.HOLD_BARS
        bars = trade_bars(highs, [9.6] * len(highs))
        t = g.SWING_BARS
        taken, filled = study._one_at_a_time(bars, [t, t + 1, t + 3, t + 4])
        assert taken == [t, t + 4] and [trade.setup for trade in filled] == [t]

    def test_oil_scan_counts_hits_and_returns_a_verdict(self):
        uso = walk(self.days, 1)
        inverse = {day: 10_000.0 / value for day, value in uso.items()}  # perfectly inverse to USO
        groups = {"INV": inverse, "RND": walk(self.days, 2), "EMPTY": {}}
        claim = study.oil_inverse_scan(uso, walk(self.days, 3), groups)
        assert claim.signal == 11 and claim.verdict in VERDICTS and claim.events > 0
        assert claim.rows[0] == ("scan hits per ETF", claim.rows[0][1]) and "EMPTY 0" in claim.rows[0][1]
        assert claim.p_value is not None and claim.span.startswith(self.days[0].isoformat())
        empty = study.oil_inverse_scan(uso, walk(self.days, 3), {"EMPTY": {}})
        assert (empty.verdict, empty.span, empty.p_value) == ("too few events", "no data", None)
        assert "no value" in empty.rows[-1][1]

    def test_kweb_reversal_compares_the_signal_with_the_reversal_alone(self):
        claim = study.kweb_dollar_reversal(walk_bars(self.days, 4), walk_bars(self.days, 5))
        assert claim.signal == 12 and claim.verdict in VERDICTS
        assert any(label.startswith("reversal without the dollar test") for label, _ in claim.rows)
        assert len(claim.rows) == 10

    def test_commodity_break_runs_and_reports_the_2021_case(self):
        days = weekdays(date(2006, 2, 6), 5200)
        claim = study.spx_commodity_break(walk(days, 6, drift=0.0006), walk(days, 7, drift=-0.0002))
        assert claim.signal == 13 and claim.verdict in VERDICTS and claim.rows[-1][0].startswith("2012-2021")

    def test_2021_case_reports_no_data_or_no_break(self):
        week_days = [date(2010, 1, 1) + timedelta(weeks=w) for w in range(20)]
        assert study._case_2021(week_days, [0.0] * 20, [1.0] * 20) == ("2012-2021 support line", "no data")
        week_days = [date(2012, 1, 6) + timedelta(weeks=w) for w in range(600)]
        logs = [0.001 * w for w in range(600)]
        assert study._case_2021(week_days, logs, [1.0] * 600)[1] == "not broken"
        logs[-1] = -1.0
        label, text = study._case_2021(week_days, logs, [1.0] * 600)
        assert label.endswith("first weekly close below it") and "no value" in text

    def test_naaim_bands_use_the_first_trading_day_after_the_survey(self):
        spy = walk(self.days, 8)
        weeks = [date(2010, 1, 6) + timedelta(weeks=w) for w in range(300)]
        naaim = {week: 110.0 if w % 40 < 3 else (40.0 if w % 40 in (20, 21) else 75.0) for w, week in enumerate(weeks)}
        high, low = study.naaim_bands(naaim, spy)
        assert (high.signal, low.signal) == (21, 21) and high.events == 8 and low.events == 7
        assert high.verdict in VERDICTS and low.verdict in VERDICTS
        assert study._naaim_starts({date(2030, 1, 2): 120.0}, self.days, lambda v: v > 100) == []
        assert study._naaim_starts(naaim, self.days, lambda v: v > 100)[0] == self.days.index(date(2010, 1, 7))

    def test_naaim_without_data(self):
        high, low = study.naaim_bands({}, walk(self.days, 8))
        assert high.verdict == low.verdict == "too few events" and high.rows[2] == ("latest reading", "no data")

    def test_holy_grail_pools_etfs_and_tests_against_the_same_trade(self):
        etfs = {"UP": walk_bars(self.days, 9, drift=0.001), "RND": walk_bars(self.days, 10)}
        claim = study.holy_grail(etfs)
        assert claim.signal == 31 and claim.verdict in VERDICTS and claim.events > 0 and claim.p_value is not None
        assert claim.rows[0][1].startswith("RND ")
        empty = study.holy_grail({})
        assert (empty.events, empty.p_value, empty.span, empty.verdict) == (0, None, "no data", "too few events")

    def test_a_run_finalizes_and_renders(self):
        claims = [study.kweb_dollar_reversal(walk_bars(self.days, 4), walk_bars(self.days, 5)),
                  *study.naaim_bands({}, walk(self.days, 8))]
        text = base.render(base.finalize(claims))
        assert text.count("### #") == 3 and "| 12 |" in text
