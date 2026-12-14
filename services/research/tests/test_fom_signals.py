"""Rule tests for the @figuringoutmoney signal checks (hand-computed fixtures and seeded random walks)."""
from __future__ import annotations

import math
import random
from datetime import date, timedelta

import pytest
from strategies.fom_signals import signals as s
from strategies.fom_signals import study

VERDICTS = {"supported", "contradicted", "mixed", "too few events"}


def weekdays(start: date, end: date) -> list[date]:
    days, day = [], start
    while day <= end:
        if day.weekday() < 5:
            days.append(day)
        day += timedelta(days=1)
    return days


def walk(start: date, end: date, seed: int, sigma: float = 0.012, drift: float = 0.0003) -> dict[date, float]:
    rng, value, out = random.Random(seed), 100.0, {}
    for day in weekdays(start, end):
        value *= math.exp(drift + rng.gauss(0.0, sigma))
        out[day] = value
    return out


def stat(n: int, mean: float, hit: float = 0.5) -> s.Stats:
    return s.Stats(n=n, mean=mean, median=mean, hit=hit)


class TestSeriesHelpers:
    def test_stats_of_an_empty_sample_is_none_and_counts_values_above_zero(self):
        assert s.stats([]) is None
        assert s.stats([0.1, -0.2, 0.4]) == s.Stats(n=3, mean=pytest.approx(0.1), median=0.1, hit=pytest.approx(2 / 3))

    def test_align_keeps_only_common_dates_oldest_first(self):
        a = {date(2024, 1, 3): 3.0, date(2024, 1, 2): 2.0, date(2024, 1, 4): 4.0}
        b = {date(2024, 1, 4): 40.0, date(2024, 1, 2): 20.0}
        assert s.align(a, b) == ([date(2024, 1, 2), date(2024, 1, 4)], [2.0, 4.0], [20.0, 40.0])

    def test_weekly_last_keeps_the_last_bar_of_each_iso_week(self):
        days = [date(2024, 1, 4), date(2024, 1, 5), date(2024, 1, 8), date(2024, 1, 9)]
        assert s.weekly_last(days, [1.0, 2.0, 3.0, 4.0]) == ([date(2024, 1, 5), date(2024, 1, 9)], [2.0, 4.0])

    def test_pct_change_and_ratio(self):
        assert s.pct_change([1.0, 2.0, 3.0], 1) == [None, 1.0, 0.5]
        assert s.ratio([2.0, 9.0], [4.0, 3.0]) == [0.5, 3.0]

    def test_realized_vol_is_zero_for_a_constant_growth_rate_and_none_before_the_window(self):
        closes = [100.0 * 1.01**t for t in range(6)]
        found = s.realized_vol(closes, 3)
        assert found[:3] == [None, None, None]
        assert found[3:] == [pytest.approx(0.0, abs=1e-9)] * 3

    def test_realized_vol_annualizes_the_sample_standard_deviation(self):
        closes = [100.0, 101.0, 100.0]
        found = s.realized_vol(closes, 2, periods=4)[2]
        returns = [math.log(1.01), math.log(100.0 / 101.0)]
        mean = sum(returns) / 2
        expected = math.sqrt(sum((r - mean) ** 2 for r in returns)) * math.sqrt(4) * 100.0
        assert found == pytest.approx(expected)

    def test_rolling_corr_is_one_for_proportional_series_and_none_for_a_flat_window(self):
        assert s.rolling_corr([1.0, 2.0, 3.0], [2.0, 4.0, 6.0], 3) == [None, None, pytest.approx(1.0)]
        assert s.rolling_corr([1.0, 1.0, 1.0], [1.0, 2.0, 3.0], 3) == [None, None, None]

    def test_crosses_need_two_values_and_report_direction(self):
        assert s.crosses([-1.0, 0.0, 1.0, None, -1.0, 0.5, -0.5], 0.0) == [(2, 1), (5, 1), (6, -1)]
        assert s.crosses([1.0, 0.0, -1.0], 0.0) == [(2, -1)]

    def test_episodes_start_runs_with_a_cooldown(self):
        flags = [True, True, False, True, False, False, True]
        assert s.episodes(flags, 1) == [0, 3, 6]
        assert s.episodes(flags, 4) == [0, 6]

    def test_forward_results_skip_starts_without_enough_bars(self):
        closes = [100.0, 110.0, 99.0, 121.0]
        assert s.forward(closes, [0, 2], 1) == [pytest.approx(0.1), pytest.approx(121.0 / 99.0 - 1.0)]
        assert s.forward(closes, [3], 1) == []
        assert s.forward_drawdown(closes, [0], 2) == [pytest.approx(-0.01)]
        assert s.forward_drawdown([100.0, 105.0, 110.0], [0], 2) == [0.0]
        vol = s.forward_vol([100.0, 101.0, 100.0, 101.0], [0], 3, 1)
        assert len(vol) == 1 and vol[0] > 0.0
        assert s.forward_vol([100.0, 101.0], [0], 3, 1) == []

    def test_anchor_needs_a_bar_at_most_seven_days_before(self):
        days = [date(2024, 1, 2), date(2024, 1, 20)]
        assert s.anchor(days, date(2024, 1, 1)) is None
        assert s.anchor(days, date(2024, 1, 5)) == 0
        assert s.anchor(days, date(2024, 1, 15)) is None
        assert s.anchor(days, date(2024, 1, 21)) == 1

    def test_calendar_return_waits_for_a_complete_window(self):
        days = [date(2024, 1, 2), date(2024, 1, 3), date(2024, 1, 30), date(2024, 2, 1)]
        closes = [100.0, 110.0, 120.0, 130.0]
        assert s.calendar_return(days, closes, date(2024, 1, 2), date(2024, 1, 31)) == pytest.approx(0.2)
        assert s.calendar_return(days, closes, date(2024, 1, 2), date(2024, 3, 1)) is None
        assert s.calendar_return([], [], date(2024, 1, 2), date(2024, 1, 3)) is None
        assert s.calendar_return(days, closes, date(2023, 12, 1), date(2024, 1, 31)) is None

    def test_santa_window_uses_the_close_before_the_last_five_december_days(self):
        days = weekdays(date(2024, 12, 20), date(2025, 1, 10))
        closes = [float(100 + t) for t in range(len(days))]
        december = [t for t, day in enumerate(days) if day.month == 12]
        january = [t for t, day in enumerate(days) if day.year == 2025]
        expected = closes[january[1]] / closes[december[-6]] - 1.0
        assert s.santa_window(days, closes, 2024) == pytest.approx(expected)
        assert s.santa_window(days[:5], closes[:5], 2024) is None
        assert s.santa_bounds(days, 2024) == (december[-6], january[1])

    def test_corrections_are_counted_by_the_year_the_fall_is_confirmed(self):
        days = [date(2020, 1, 1) + timedelta(days=70 * t) for t in range(7)]
        closes = [100.0, 120.0, 100.0, 120.0, 100.0, 120.0, 100.0]
        assert s.corrections_by_year(days, closes, 0.10) == {2020: 2, 2021: 1}

    def test_random_and_permutation_p_values(self):
        metric = lambda idx: [float(i) for i in idx]
        assert s.random_p(metric, 10, 0, 1.0, True) is None
        assert s.random_p(metric, 2, 3, 1.0, True) is None
        assert s.random_p(metric, 10, 1, 9.0, True, draws=999) == pytest.approx(0.1, abs=0.03)
        assert s.random_p(metric, 10, 1, 0.0, False, draws=999) == pytest.approx(0.1, abs=0.03)
        assert s.permutation_p([], [1.0], True) is None
        assert s.permutation_p([1.0, 2.0], [1.0], True) is None
        assert s.permutation_p([10.0], [float(v) for v in range(10)] + [10.0], True, draws=999) < 0.15

    def test_normal_approximations_and_holm(self):
        assert s.normal_tail(0.0) == pytest.approx(0.5)
        assert s.mean_p([1.0]) is None and s.mean_p([1.0, 1.0]) is None
        assert s.mean_p([1.0, 2.0, 3.0]) == pytest.approx(s.normal_tail(2.0 / (1.0 / math.sqrt(3))))
        assert s.proportion_p(0.5, 0.5, 0) is None
        assert s.proportion_p(0.5, 0.5, 100) == pytest.approx(0.5)
        assert s.holm([0.01, None, 0.04, 0.03]) == [pytest.approx(0.03), None, pytest.approx(0.06), pytest.approx(0.06)]

    def test_sampled_and_where(self):
        assert s.sampled(5, 2) == [0, 2, 4]
        assert s.where([1.0, None, -1.0], lambda value: value > 0.0) == [True, False, False]


class TestVerdicts:
    def test_both_band_and_bimodal(self):
        assert [study.both(True, True), study.both(False, False), study.both(True, False)] == \
            ["supported", "contradicted", "mixed"]
        assert [study.band_verdict(0.8), study.band_verdict(0.6), study.band_verdict(0.68)] == \
            ["supported", "contradicted", "mixed"]
        assert study._bimodal([0.3, -0.1, 0.1], 2) == "too few events"
        assert study._bimodal([0.3, -0.1, 0.1], 3) == "mixed"
        assert study._bimodal([0.1, 0.2, 0.05], 3) == "contradicted"

    def test_warning_needs_lower_returns_and_deeper_drawdowns(self):
        assert study.warning_verdict(None, stat(9, 0.1), stat(9, -0.1), stat(9, -0.1)) == "too few events"
        assert study.warning_verdict(stat(4, 0.0), stat(9, 0.1), stat(4, -0.2), stat(9, -0.1)) == "too few events"
        assert study.warning_verdict(stat(5, 0.0), stat(9, 0.1), stat(5, -0.2), stat(9, -0.1)) == "supported"
        assert study.warning_verdict(stat(5, 0.2), stat(9, 0.1), stat(5, -0.05), stat(9, -0.1)) == "contradicted"

    def test_bounce_and_cross(self):
        assert study.bounce_verdict(stat(4, 0.2, 0.9), stat(9, 0.1)) == "too few events"
        assert study.bounce_verdict(stat(5, 0.2, 0.9), stat(9, 0.1)) == "supported"
        assert study.bounce_verdict(stat(5, 0.0, 0.1), stat(9, 0.1)) == "contradicted"
        assert study.cross_verdict(stat(5, 0.2), stat(4, 0.1), stat(9, 0.1)) == "too few events"
        assert study.cross_verdict(stat(5, 0.2), stat(5, 0.1), stat(9, 0.3)) == "mixed"
        assert study.cross_verdict(None, stat(5, 0.1), stat(9, 0.3)) == "too few events"


class TestFinalize:
    def claim(self, verdict: str, events: int, p: float | None) -> study.Claim:
        return study.Claim(key="k", signal=1, title="T", claim="C", test="X", rule="R", rows=(), verdict=verdict,
                           span="s", events=events, p_value=p)

    def test_grades_after_holm(self):
        claims = study.finalize([self.claim("supported", 30, 0.001), self.claim("supported", 10, 0.001),
                                 self.claim("supported", 30, 0.2), self.claim("mixed", 30, 0.001),
                                 self.claim("mixed", 3, None)])
        assert [c.grade for c in claims] == ["strong", "weak", "weak", "not supported", "descriptive"]
        assert claims[0].p_holm == pytest.approx(0.004) and claims[4].p_holm is None
        assert study.p_text(None) == "no test" and study.p_text(0.0123) == "0.012"

    def test_forward_and_vol_p_need_events(self):
        closes = [100.0 + t for t in range(50)]
        assert study.forward_p(closes, [49], 5, True) is None
        assert study.vol_p(closes, [49], 5, 52) is None
        assert 0.0 < study.forward_p(closes, [0, 10], 5, False) <= 1.0
        assert 0.0 < study.vol_p(closes, [0, 10], 5, 52) <= 1.0


class TestFormatting:
    def test_text_helpers(self):
        assert study.pct(None) == "no value" and study.pct(0.0123) == "+1.23%"
        assert study.share(0.5) == "50.0%"
        assert study.describe("x", None) == ("x", "0 events")
        assert study.describe_vol("v", None) == ("v", "0 events")
        assert study.describe_vol("v", stat(2, 18.0)) == ("v", "n=2, mean 18.0%, median 18.0% (annualized)")
        assert study.span([]) == "no data"

    def test_load_closes_reads_close_or_adjusted_close(self, tmp_path):
        path = tmp_path / "X.csv"
        path.write_text("date,close,adj_close,source\n2024-01-02,10.0,9.5,yahoo\n2024-01-03,,9.6,yahoo\n")
        assert study.load_closes(path, adjusted=False) == {date(2024, 1, 2): 10.0}
        assert study.load_closes(path, adjusted=True) == {date(2024, 1, 2): 9.5}


class TestClaims:
    def test_rule_of_16_counts_days_inside_the_band(self):
        days = weekdays(date(2024, 1, 1), date(2024, 1, 10))
        spx = {day: 100.0 * (1.001 if t % 2 else 1.0) for t, day in enumerate(days)}
        vix = {day: 16.0 for day in days}
        claim = study.rule_of_16(spx, vix)
        assert claim.verdict == "supported" and claim.rows[1] == ("inside VIX / 16", "100.0%")
        assert study.rule_of_16({}, {}).verdict == "too few events"

    def test_volatility_and_ratio_claims_run_on_random_walks(self):
        start, end = date(2000, 1, 3), date(2012, 12, 31)
        qqq, vxn = walk(start, end, 1, sigma=0.02), {day: 8.0 + (t % 50) for t, day in enumerate(weekdays(start, end))}
        claims = [
            study.iv_hv_discount(qqq, vxn),
            study.term_inversion(walk(start, end, 2), walk(start, end, 3, drift=0.0), walk(start, end, 4, drift=0.0)),
            study.btc_gold_roc(walk(start, end, 5, sigma=0.04), walk(start, end, 6)),
            study.toothpaste(walk(start, end, 7), walk(start, end, 8)),
            study.thirty_week(walk(start, end, 9)),
        ]
        assert [claim.signal for claim in claims] == [5, 6, 7, 8, 28]
        assert all(claim.verdict in VERDICTS and claim.rows for claim in claims)

    def test_housing_correlation_measures_crosses_below_zero(self):
        days = weekdays(date(2000, 1, 3), date(2015, 12, 31))
        spx = {day: 100.0 + 10.0 * math.sin(t / 20.0) for t, day in enumerate(days)}
        hgx = {day: 100.0 + 10.0 * math.sin(t / 20.0 + t / 400.0) for t, day in enumerate(days)}
        claim = study.housing_correlation(spx, hgx, date(2007, 1, 1))
        assert claim.verdict in VERDICTS - {"too few events"}
        short = {day: value for day, value in spx.items() if day.year == 2000}
        assert study.housing_correlation(short, hgx, date(2007, 1, 1)).verdict == "too few events"

    def test_calendar_claims(self):
        spx = walk(date(1950, 1, 2), date(2026, 12, 11), 11, sigma=0.015, drift=0.0002)
        santa = study.santa_rally(spx, 2025)
        warning = study.santa_warning(spx, 2025)
        midterm = study.post_midterm(spx, 1950, 2026)
        assert santa.verdict in VERDICTS - {"too few events"} and midterm.verdict in VERDICTS
        assert warning.verdict in VERDICTS - {"too few events"} and warning.p_value is not None
        assert midterm.rows[2][0] == "2026 window so far (to 2026-12-11)"
        assert study.post_midterm(spx, 1950, 2027).rows[2][0].startswith("2026 window")
        short = {day: value for day, value in spx.items() if day.year < 1972}
        assert study.santa_rally(short, 1971).verdict == "too few events"
        assert study.santa_warning(short, 1971).verdict == "too few events"

    def test_three_corrections_lists_years_or_none(self):
        wild = walk(date(1985, 1, 2), date(2026, 12, 11), 12, sigma=0.03, drift=0.0)
        claim = study.three_corrections(wild)
        assert claim.verdict in VERDICTS and claim.rows[0][0] != "years found"
        calm = {day: 100.0 + t * 0.01 for t, day in enumerate(weekdays(date(2020, 1, 1), date(2021, 1, 1)))}
        assert study.three_corrections(calm).rows == (("years found", "none"),)

    def test_render_writes_a_summary_and_one_section_per_claim(self):
        claim = study.Claim(key="k", signal=1, title="T", claim="C", test="X", rule="R", rows=(("a", "b"),),
                            verdict="mixed", span="s")
        text = study.render([claim])
        assert text.startswith("| # | Signal | Direction | Events | p (random) | p (Holm) | Evidence | Data span |")
        assert "| 1 | T | mixed | 0 | no test | no test |  | s |" in text and "### #1 T" in text and "| a | b |" in text
