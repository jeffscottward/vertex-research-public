"""Tests of the FlexTiger Santa checklist: rules, data parsing and the alert monitor (fakes, no network)."""
from __future__ import annotations

import json
import math
import subprocess
import sys
from datetime import date, datetime, timedelta
from pathlib import Path
import urllib.request
from urllib.error import URLError

import pytest
from strategies.santa_checklist import data, monitor, rules, study
from strategies.santa_checklist.rules import Book, Checklist, Series, Sign

NY = data.NEW_YORK


def sessions(start: date, count: int) -> list[date]:
    out: list[date] = []
    day = start
    while len(out) < count:
        if rules.is_session(day):
            out.append(day)
        day += timedelta(days=1)
    return out


def make(symbol: str, days: list[date], closes: list[float], adj: list[float] | None = None) -> Series:
    return Series(symbol, tuple(days), tuple(closes), tuple(adj or closes))


def book_of(prices: dict[str, list[float]], days: list[date]) -> Book:
    return Book.build({name: make(name, days, prices.get(name, [100.0] * len(days))) for name in rules.SYMBOLS})


class TestMath:
    def test_ema_seed_and_step(self):
        assert rules.ema([10.0, 20.0], 3) == [10.0, 15.0]

    def test_macd_of_flat_series_is_zero(self):
        line, hist = rules.macd([5.0] * 40)
        assert line[-1] == 0.0 and hist[-1] == 0.0

    def test_macd_rises_on_uptrend(self):
        line, _ = rules.macd([float(i) for i in range(1, 60)])
        assert line[-1] > line[-2] > 0


class TestCalendar:
    def test_friday_completes_week(self):
        assert rules.period_complete(date(2026, 12, 11), rules.week_key)

    def test_thursday_does_not_complete_week(self):
        assert not rules.period_complete(date(2026, 12, 10), rules.week_key)

    def test_thursday_before_good_friday_completes_week(self):
        assert rules.period_complete(date(2026, 4, 2), rules.week_key)

    def test_last_session_completes_month(self):
        assert rules.period_complete(date(2026, 11, 30), rules.month_key)
        assert not rules.period_complete(date(2026, 12, 11), rules.month_key)

    def test_weekend_is_not_session(self):
        assert not rules.is_session(date(2026, 12, 12))
        assert not rules.is_session(date(2026, 12, 25))
        assert rules.is_session(date(2026, 12, 14))


class TestPeriodic:
    def test_completed_counts_current_period_only_when_done(self):
        days = sessions(date(2026, 11, 30), 10)  # Mon 11-30 .. Fri 12-11
        s = make("QQQ", days, [float(i + 1) for i in range(10)])
        weekly = rules.Periodic.build(s, rules.week_key)
        assert weekly.last_day == (date(2026, 12, 4), date(2026, 12, 11))
        assert weekly.completed(s, date(2026, 12, 10)) == 1
        assert weekly.completed(s, date(2026, 12, 11)) == 2
        assert weekly.completed(s, date(2026, 11, 1)) == 0


def weekly_book(qqq_weekly: list[float], spy_weekly: list[float] | None = None) -> tuple[Book, date]:
    """A book whose QQQ and SPY repeat each weekly close on every session of its week."""
    days = sessions(date(2020, 1, 6), len(qqq_weekly) * 5 + 40)
    weeks: list[tuple[int, int]] = []
    for day in days:
        if rules.week_key(day) not in weeks:
            weeks.append(rules.week_key(day))
    days = [d for d in days if weeks.index(rules.week_key(d)) < len(qqq_weekly)]

    def expand(values: list[float]) -> list[float]:
        return [values[weeks.index(rules.week_key(d))] for d in days]

    prices = {"QQQ": expand(qqq_weekly), "SPY": expand(spy_weekly or qqq_weekly)}
    return book_of(prices, days), days[-1]


def falling_then(tail: list[float]) -> list[float]:
    """Flat, then a 10-point weekly fall to 100, then `tail`."""
    return [200.0] * 40 + [200.0 - 10 * i for i in range(1, 11)] + tail


class TestSellersTired:
    def test_met_on_three_shrinking_negative_bars(self):
        book, last = weekly_book(falling_then([100.0, 100.0, 100.0]))
        sign = rules.sign_sellers_tired(book.series["QQQ"], book.weekly["QQQ"], last)
        assert sign.met and sign.reason == "three shrinking negative weekly bars"
        assert sign.value == "-9.08 → -8.79 → -8.00 → -6.92"

    def test_not_met_while_still_falling(self):
        book, last = weekly_book(falling_then([90.0, 70.0, 40.0]))
        sign = rules.sign_sellers_tired(book.series["QQQ"], book.weekly["QQQ"], last)
        assert not sign.met and "not all shrinking" in sign.reason

    def test_not_met_when_histogram_positive(self):
        book, last = weekly_book([100.0 + i for i in range(60)])
        sign = rules.sign_sellers_tired(book.series["QQQ"], book.weekly["QQQ"], last)
        assert not sign.met and "at or above 0" in sign.reason

    def test_warm_up(self):
        book, last = weekly_book([100.0] * 20)
        sign = rules.sign_sellers_tired(book.series["QQQ"], book.weekly["QQQ"], last)
        assert not sign.met and sign.reason.startswith("warm-up") and sign.value == "none"


class TestMacdUp:
    def test_both_rising(self):
        book, last = weekly_book(falling_then([140.0, 180.0]))
        s = book.series
        sign = rules.sign_macd_up(s["QQQ"], book.weekly["QQQ"], s["SPY"], book.weekly["SPY"], last)
        assert sign.met

    def test_one_falling(self):
        book, last = weekly_book(falling_then([140.0, 180.0]), falling_then([90.0, 70.0]))
        s = book.series
        sign = rules.sign_macd_up(s["QQQ"], book.weekly["QQQ"], s["SPY"], book.weekly["SPY"], last)
        assert not sign.met and sign.reason == "not rising: SPY"

    def test_warm_up(self):
        book, last = weekly_book([100.0] * 20)
        s = book.series
        sign = rules.sign_macd_up(s["QQQ"], book.weekly["QQQ"], s["SPY"], book.weekly["SPY"], last)
        assert not sign.met and sign.reason.startswith("warm-up")


def ramp(count: int, daily: float) -> list[float]:
    return [100.0 * (1 + daily) ** i for i in range(count)]


class TestDailySigns:
    def test_lenders_met_when_credit_leads_three_sessions(self):
        days = sessions(date(2026, 1, 5), 30)
        book = book_of({"HYG": ramp(30, 0.002), "IEF": ramp(30, 0.0)}, days)
        sign = rules.sign_lenders(book.series["HYG"], book.series["IEF"], days[-3:])
        assert sign.met and sign.value.count("pt") == 3

    def test_lenders_not_met_counts_days_above(self):
        days = sessions(date(2026, 1, 5), 30)
        hyg = ramp(30, 0.0)
        hyg[-1] = 101.0
        book = book_of({"HYG": hyg, "IEF": ramp(30, 0.0)}, days)
        sign = rules.sign_lenders(book.series["HYG"], book.series["IEF"], days[-3:])
        assert not sign.met and sign.reason == "above 0 on 1 of 3 sessions"

    def test_lenders_warm_up(self):
        days = sessions(date(2026, 1, 5), 10)
        book = book_of({}, days)
        sign = rules.sign_lenders(book.series["HYG"], book.series["IEF"], days[-3:])
        assert not sign.met and sign.reason.startswith("warm-up")

    def test_spread_needs_same_day(self):
        days = sessions(date(2026, 1, 5), 30)
        a = make("HYG", days, ramp(30, 0.0))
        b = make("IEF", days[:-1], ramp(29, 0.0))
        assert rules.spread(a, b, days[-1]) is None

    def test_growth_met_and_not_met(self):
        days = sessions(date(2026, 1, 5), 30)
        up = book_of({"XLK": ramp(30, 0.003), "XLY": ramp(30, 0.003)}, days)
        down = book_of({"XLP": ramp(30, 0.003), "XLU": ramp(30, 0.003)}, days)
        assert rules.sign_growth(up.series, days[-1]).met
        sign = rules.sign_growth(down.series, days[-1])
        assert not sign.met and sign.reason == "growth trailed safety"

    def test_growth_warm_up_on_missing_member_bar(self):
        days = sessions(date(2026, 1, 5), 30)
        series = {name: make(name, days, [100.0] * 30) for name in rules.SYMBOLS}
        series["XLY"] = make("XLY", days[:-1], [100.0] * 29)
        sign = rules.sign_growth(series, days[-1])
        assert not sign.met and sign.reason.startswith("warm-up")
        series["XLY"] = make("XLY", days, [100.0] * 30)
        series["XLU"] = make("XLU", days[:-1], [100.0] * 29)
        assert rules.sign_growth(series, days[-1]).reason.startswith("warm-up")


class TestInstFlowProxy:
    def monthly_book(self, closes: list[float]) -> tuple[Book, date]:
        days: list[date] = []
        prices: list[float] = []
        year, month = 2020, 1
        for close in closes:
            for day in sessions(date(year, month, 1), 25):
                if day.month == month:
                    days.append(day)
                    prices.append(close)
            year, month = (year + 1, 1) if month == 12 else (year, month + 1)
        return book_of({"QQQ": prices, "SPY": prices}, days), days[-1]

    def test_green_and_red(self):
        book, last = self.monthly_book([100.0 + i * i for i in range(40)])
        green = rules.sign_instflow_proxy("S5", book.series["QQQ"], book.monthly["QQQ"], last)
        assert green.met and green.proxy and "PROXY" in green.name
        book, last = self.monthly_book([2000.0 - i * i for i in range(40)])
        red = rules.sign_instflow_proxy("S6", book.series["SPY"], book.monthly["SPY"], last)
        assert not red.met and "at or below 0" in red.reason

    def test_warm_up(self):
        book, last = self.monthly_book([100.0] * 10)
        sign = rules.sign_instflow_proxy("S5", book.series["QQQ"], book.monthly["QQQ"], last)
        assert not sign.met and sign.reason.startswith("warm-up") and sign.proxy


class TestBookAndAlerts:
    def test_book_requires_all_symbols(self):
        with pytest.raises(ValueError, match="missing series"):
            Book.build({"QQQ": make("QQQ", [date(2026, 1, 5)], [1.0])})

    def test_evaluate_has_six_definite_signs(self):
        days = sessions(date(2026, 1, 5), 5)
        checklist = book_of({}, days).evaluate(days[-1])
        assert [s.id for s in checklist.signs] == ["S1", "S2", "S3", "S4", "S5", "S6"]
        assert all(isinstance(s.met, bool) and s.reason and s.value for s in checklist.signs)

    def test_point_in_time(self):
        """H2: an evaluation on day d equals one on data cut at d, across week and month ends, with a gap."""
        days = sessions(date(2018, 1, 2), 1300)
        prices = {name: [100.0 + 10 * math.sin(i / (7 + k)) + i * 0.01 for i in range(len(days))]
                  for k, name in enumerate(rules.SYMBOLS)}
        series = {name: make(name, days, values) for name, values in prices.items()}
        series["HYG"] = make("HYG", days[:1250] + days[1251:], prices["HYG"][:1250] + prices["HYG"][1251:])
        full = Book.build(series)
        for day in days[1200::7]:
            cut = Book.build({name: rules.trim(s, day) for name, s in series.items()})
            assert full.evaluate(day) == cut.evaluate(day)

    def test_evaluate_before_first_session(self):
        days = sessions(date(2026, 1, 5), 5)
        checklist = book_of({}, days).evaluate(date(2025, 1, 1))
        assert checklist.met == 0

    @staticmethod
    def checklist(day: date, flags: list[bool]) -> Checklist:
        return Checklist(day, tuple(Sign(f"S{i + 1}", f"sign {i + 1}", met, "v", "t", "r", day)
                                    for i, met in enumerate(flags)))

    def test_count_crossing(self):
        d = date(2026, 12, 14)
        three = self.checklist(d, [True, True, True, False, False, False])
        four = self.checklist(d, [True, True, True, True, False, False])
        other = self.checklist(d, [True, True, False, True, False, False])
        assert rules.count_crossing(three, four) == "count-reached"
        assert rules.count_crossing(four, three) == "count-dropped"
        assert rules.count_crossing(three, other) is None
        assert four.count_reached and not three.count_reached
        assert [new.id for _, new in rules.flips(three, other)] == ["S3", "S4"]

    def test_funding_stress(self):
        state, text = rules.funding_stress([(date(2026, 11, 27), 23.15), (date(2026, 11, 30), 41.668)])
        assert state == "ON" and "41.7 bn on 2026-11-30" in text
        state, text = rules.funding_stress([(date(2026, 12, 11), 0.001)])
        assert state == "OFF" and text.startswith("OFF")
        assert rules.funding_stress([])[0] == "UNAVAILABLE"
        assert rules.funding_stress(None)[0] == "UNAVAILABLE"

    def test_common_end_and_trim(self):
        days = sessions(date(2026, 1, 5), 5)
        long, short = make("QQQ", days, [1.0] * 5), make("XLY", days[:-1], [1.0] * 4)
        assert rules.common_end({"QQQ": long, "XLY": short}) == days[-2]
        assert rules.trim(long, days[-2]).dates == tuple(days[:-1])


def yahoo_body(days: list[date], closes: list[float | None]) -> bytes:
    stamps = [int(datetime(d.year, d.month, d.day, 14, 30, tzinfo=NY).timestamp()) for d in days]
    return json.dumps({"chart": {"result": [{
        "meta": {"gmtoffset": -18000}, "timestamp": stamps,
        "indicators": {"quote": [{"close": closes}], "adjclose": [{"adjclose": closes}]},
    }]}}).encode()


class TestData:
    def test_parse_yahoo_drops_bad_rows(self):
        days = [date(2026, 12, 10), date(2026, 12, 11), date(2026, 12, 14)]
        s = data.parse_yahoo("QQQ", yahoo_body(days, [1.0, None, 3.0]))
        assert s.dates == (date(2026, 12, 10), date(2026, 12, 14)) and s.close == (1.0, 3.0)

    def test_parse_yahoo_without_adjclose_and_errors(self):
        body = json.dumps({"chart": {"result": [{"timestamp": [1797258600],
                                                  "indicators": {"quote": [{"close": [5.0]}]}}]}}).encode()
        assert data.parse_yahoo("X", body).adj == (5.0,)
        with pytest.raises(ValueError, match="no chart"):
            data.parse_yahoo("X", b'{"chart": {"result": null}}')
        with pytest.raises(ValueError, match="no bars"):
            data.parse_yahoo("X", yahoo_body([date(2026, 12, 11)], [0.0]))

    def test_completed_drops_forming_bar(self):
        s = make("QQQ", [date(2026, 12, 11), date(2026, 12, 14)], [1.0, 2.0])
        early = data.completed(s, datetime(2026, 12, 14, 11, 0, tzinfo=NY))
        late = data.completed(s, datetime(2026, 12, 14, 16, 15, tzinfo=NY))
        assert early.dates == (date(2026, 12, 11),) and late.dates == s.dates

    def test_parse_fred(self):
        rows = data.parse_fred(b"observation_date,RPONTTLD\n2026-11-30,41.668\n2026-12-01,.\nbad\n")
        assert rows == [(date(2026, 11, 30), 41.668)]

    def test_urls_and_https_only(self):
        url = data.yahoo_url("^GSPC", datetime(2026, 12, 14, tzinfo=NY))
        assert url.startswith("https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?period1=0")
        with pytest.raises(ValueError, match="https"):
            data.http_get("http://example.test/", "agent")


def fake_get(days: list[date]):
    body = {name: yahoo_body(days, [100.0 + i for i in range(len(days))]) for name in rules.SYMBOLS}

    def get(url: str, agent: str) -> bytes:
        if "fredgraph" in url:
            return b"observation_date,RPONTTLD\n2026-12-11,0.001\n"
        symbol = url.split("/chart/")[1].split("?")[0]
        return body[symbol]

    return get


class FakePost:
    def __init__(self, status: int = 200, reply: bytes = b'{"ok": true, "id": "123"}', error: bool = False):
        self.status, self.reply, self.error = status, reply, error
        self.calls: list[tuple[str, dict]] = []

    def __call__(self, url: str, body: bytes) -> tuple[int, bytes]:
        self.calls.append((url, json.loads(body)))
        if self.error:
            raise URLError("connection refused")
        return self.status, self.reply


FRIDAY_LATE = datetime(2026, 12, 11, 17, 0, tzinfo=NY)


class TestMonitor:
    def days(self) -> list[date]:
        return sessions(date(2026, 11, 2), 30)

    def run(self, argv: list[str], now: datetime = FRIDAY_LATE, post: FakePost | None = None,
            get=None) -> tuple[int, list[str], FakePost]:
        lines: list[str] = []
        fake = post or FakePost()
        days = [d for d in self.days() if d <= now.date()]
        code = monitor.run(argv, now=now, get=get or fake_get(days), post=fake, out=lines.append)
        return code, lines, fake

    def test_week_end_digest_is_sent_with_send(self):
        code, lines, post = self.run(["--send", "--format", "json"])
        report = json.loads(lines[0])
        assert code == 0 and report["alert"] == "digest" and report["delivery"] == "HTTP 200 ok id=123"
        assert len(report["signs"]) == 6 and {s["state"] for s in report["signs"]} <= {"MET", "NOT MET"}
        assert report["countVerdict"] == "FAIL" and report["flippedThisWeek"] == []
        url, body = post.calls[0]
        assert url == monitor.DEFAULT_POST_URL and body["channel"] == "trading-alerts" and body["urgent"] is False
        assert body["text"].splitlines()[1] == monitor.DISCLAIMER

    def test_print_only_without_send(self):
        code, lines, post = self.run([])
        assert code == 0 and not post.calls and lines[0].endswith("pass --send to post digest)")

    def test_midweek_without_crossing_sends_nothing(self):
        code, lines, post = self.run(["--send"], now=datetime(2026, 12, 10, 17, 0, tzinfo=NY))
        assert code == 0 and not post.calls and "no count crossing" in lines[0]

    def test_late_run_does_not_send(self):
        code, lines, post = self.run(["--send"], now=datetime(2026, 12, 12, 9, 0, tzinfo=NY))
        assert code == 0 and not post.calls and "late run" in lines[0]

    def test_test_alert(self):
        code, _, post = self.run(["--test-alert"], now=datetime(2026, 12, 12, 9, 0, tzinfo=NY))
        assert code == 0 and post.calls[0][1]["text"].startswith("**🧪 TEST ONLY")

    def test_incomplete_data_on_send_run_exits_1(self):
        days = [d for d in self.days() if d <= FRIDAY_LATE.date()]
        get = fake_get(days)

        def lagging(url: str, agent: str) -> bytes:
            if "/chart/XLY?" in url:
                return yahoo_body(days[:-1], [100.0] * (len(days) - 1))
            return get(url, agent)

        code, lines, post = self.run(["--send"], get=lagging)
        assert code == 1 and not post.calls and "XLY have no bar for 2026-12-11" in lines[0]
        code, lines, _ = self.run([], get=lagging)
        assert code == 0 and "Session 2026-12-10" in lines[0]

    def test_fred_failure_does_not_block(self):
        get = fake_get(self.days())

        def no_fred(url: str, agent: str) -> bytes:
            if "fredgraph" in url:
                raise URLError("fred down")
            return get(url, agent)

        code, lines, post = self.run(["--send"], get=no_fred)
        assert code == 0 and post.calls and "UNAVAILABLE" in lines[0]

    def test_failed_delivery_exits_1(self):
        assert self.run(["--send"], post=FakePost(status=500, reply=b"oops"))[0] == 1
        code, lines, _ = self.run(["--send"], post=FakePost(error=True))
        assert code == 1 and "error:" in lines[0]

    def test_fetch_failure_exits_1(self):
        def broken(url: str, agent: str) -> bytes:
            raise URLError("offline")

        code, lines, _ = self.run([], get=broken)
        assert code == 1 and "data fetch failed" in lines[0]

    def test_bad_arguments_exit_2(self):
        assert self.run(["--post-url", "https://example.test/post"])[0] == 2
        assert self.run(["--format", "xml"])[0] == 2

    def test_too_few_sessions(self):
        code, lines, _ = self.run([], get=fake_get([date(2026, 12, 11)]))
        assert code == 1 and "fewer than two" in lines[0]

    def test_count_alerts_are_neutral_and_carry_the_verdict(self):
        d = date(2026, 12, 14)
        before = TestBookAndAlerts.checklist(d, [True, True, True, False, False, False])
        after = TestBookAndAlerts.checklist(d, [True, True, True, True, False, False])
        assert monitor.decide(before, after) == "count-reached"
        assert monitor.decide(after, before) == "count-dropped"
        text = monitor.compose("count-reached", before, after, ["S4 to MET"], "OFF")
        assert text.startswith("**📋 RESEARCH, study FAIL") and "entry" not in text.lower()
        assert "Flipped this week: S4 to MET." in text

    def test_worst_case_message_fits(self):
        d = date(2026, 12, 14)
        long = "x" * 40
        signs = tuple(Sign(f"S{i}", "InstFlow green arrow on QQQ (PROXY)", True,
                           "-14.19 → -13.54 → -12.26 → -11.75", "QQQ and SPY weekly MACD up vs prior week",
                           "credit led Treasuries on all 3 sessions", d)
                      for i in range(1, 7))
        checklist = Checklist(d, signs)
        flipped = [f"S{i} to NOT MET" for i in range(1, 7)]
        text = monitor.compose("count-dropped", checklist, checklist, flipped, "UNAVAILABLE: " + long)
        assert len(text) < monitor.MESSAGE_LIMIT

    def test_previous_week_end(self):
        axis = sessions(date(2026, 11, 30), 10)
        assert monitor.previous_week_end(axis, date(2026, 12, 9)) == date(2026, 12, 4)
        assert monitor.previous_week_end(axis, date(2026, 12, 2)) is None

    def test_loopback_only(self):
        assert monitor.loopback_url("http://localhost:47821/post")
        with pytest.raises(ValueError):
            monitor.loopback_url("http://10.0.0.1/post")

    def test_openers_ignore_proxies_and_refuse_bad_redirects(self, monkeypatch):
        monkeypatch.setenv("http_proxy", "http://proxy.test:3128")
        monkeypatch.setenv("https_proxy", "http://proxy.test:3128")
        default = urllib.request.build_opener()
        assert any(type(h) is urllib.request.ProxyHandler for h in default.handlers)  # env proxies by default
        for opener in (monitor._POST_OPENER, data._OPENER):
            assert not any(type(h) is urllib.request.ProxyHandler for h in opener.handlers)
        with pytest.raises(ValueError, match="redirect"):
            monitor._NoRedirects().redirect_request(None, None, 302, "", {}, "http://example.test/")
        with pytest.raises(ValueError, match="left https"):
            data._HttpsRedirects().redirect_request(None, None, 302, "", {}, "http://example.test/")
        request = urllib.request.Request("https://a.test/")
        assert data._HttpsRedirects().redirect_request(request, None, 302, "", {}, "https://b.test/") is not None

    def test_redirect_on_post_exits_1(self):
        def redirecting(url: str, body: bytes) -> tuple[int, bytes]:
            raise ValueError("the post route answered with a redirect")

        code, lines, _ = self.run(["--send"], post=redirecting)  # type: ignore[arg-type]
        assert code == 1 and "redirect" in lines[0]


class TestImportGuard:
    def test_monitor_loads_no_live_order_module(self):
        code = ("import sys, strategies.santa_checklist.monitor; "
                "bad=[m for m in sys.modules if any(w in m.lower() for w in "
                "('ibkr', 'ib_insync', 'ibapi', 'broker', 'order_bridge', 'execution', 'golive', 'arming'))]; "
                "print(','.join(bad))")
        result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True,
                                cwd=Path(__file__).resolve().parents[1])
        assert result.stdout.strip() == ""


class TestStudy:
    def test_binomial_tail(self):
        assert study.binomial_tail(8, 8, 0.5) == pytest.approx(1 / 256)
        assert study.binomial_tail(0, 5, 0.3) == pytest.approx(1.0)

    def test_onsets_respect_gap(self):
        flags = [False, True, False, True] + [False] * 70 + [True]
        assert study.onsets(flags, gap=63) == [1, 74]

    def test_crossings_per_year(self):
        assert study.crossings_per_year([False, True, False, True], sessions_per_year=4) == 3.0
        assert study.crossings_per_year([]) == 0.0

    def test_outcome_window(self):
        close = [100.0, 90.0, 110.0]
        assert study.outcome(close, 0, horizon=3) is None
        assert study.outcome(close, 0, horizon=2) == (pytest.approx(0.1), pytest.approx(-0.1))
        assert study.outcome([100.0, 101.0, 102.0], 0, horizon=1) == (pytest.approx(0.01), 0.0)

    def test_verdicts(self):
        assert study.verdict([0.1] * 7, [True] * 7, 0.5, 0.0).verdict == "INCONCLUSIVE"
        low_power = study.verdict([0.1] * 9, [True] * 9, 0.73, 0.0)
        assert low_power.verdict == "INCONCLUSIVE" and low_power.p > 0.05
        passed = study.verdict([0.1] * 12, [True] * 6 + [False] * 6, 0.5, 0.0)
        assert passed.verdict == "PASS" and passed.halves == ((6, 6), (6, 6))
        failed = study.verdict([0.1] * 6 + [-0.1] * 6, [True] * 12, 0.5, 0.0)
        assert failed.verdict == "FAIL"
        bad_half = study.verdict([0.1] * 10 + [-0.1] * 2, [True] * 10 + [False] * 2, 0.5, 0.0)
        assert bad_half.verdict == "PASS"  # a half with 2 episodes is ignored
        weak_half = study.verdict([0.1] * 10 + [-0.1] * 3, [True] * 10 + [False] * 3, 0.5, 0.0)
        assert weak_half.verdict == "FAIL"
        assert study.verdict([], [], 0.5, 0.0).verdict == "INCONCLUSIVE"
