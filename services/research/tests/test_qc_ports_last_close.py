"""fill_last_close of research/backtests/qc-ports/fetch_data.py: an empty Yahoo close of the last session."""
from __future__ import annotations

import contextlib
import importlib.util
import io
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest import mock
from zoneinfo import ZoneInfo

SOURCE = Path(__file__).resolve().parents[3] / "research" / "backtests" / "qc-ports" / "fetch_data.py"
SPEC = importlib.util.spec_from_file_location("qc_ports_fetch_data", SOURCE)
fetch_data = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(fetch_data)

NAN = float("nan")
TODAY = "2026-12-23"


def bar(day: str, close: float, **prices: float) -> dict:
    return {"date": day, "open": 1.0, "high": 1.0, "low": 1.0, "close": close, "adj_close": close, **prices}


def quote(day: str, clock: str, price: float, zone: str = "America/New_York") -> dict:
    stamp = datetime.fromisoformat(f"{day}T{clock}").replace(tzinfo=ZoneInfo(zone)).timestamp()
    return {"regularMarketTime": int(stamp), "regularMarketPrice": price, "exchangeTimezoneName": zone}


def cboe_must_not_run() -> list[dict]:
    raise AssertionError("cboe was read")


class FillLastCloseTest(unittest.TestCase):
    def fill(self, raw, meta, end=TODAY, today=TODAY, cboe=None):
        return fetch_data.fill_last_close(raw, meta, end, today, cboe)

    def test_empty_close_comes_from_the_quote_metadata(self):
        raw = [bar("2026-12-21", 731.48), bar("2026-12-22", NAN, open=730.0, high=732.0, low=NAN)]
        rows, note = self.fill(raw, quote("2026-12-22", "16:00", 728.7), cboe=cboe_must_not_run)
        self.assertEqual(rows[-1], {"date": "2026-12-22", "open": 728.7, "high": 728.7, "low": 728.7,
                                    "close": 728.7, "adj_close": 728.7})
        self.assertEqual(note, {"dates": ["2026-12-22"], "source": "yahoo quote metadata"})

    def test_missing_row_is_filled_too(self):
        rows, _ = self.fill([bar("2026-12-21", 5.01)], quote("2026-12-22", "13:59", 5.011, "America/Chicago"))
        self.assertEqual([row["date"] for row in rows], ["2026-12-21", "2026-12-22"])

    def test_index_already_trading_today_uses_cboe(self):
        raw = [bar("2026-12-21", 17.0), bar("2026-12-22", NAN)]
        cboe = lambda: [bar("2026-12-21", 17.01), bar("2026-12-22", 17.35), bar(TODAY, 17.2)]  # noqa: E731
        rows, note = self.fill(raw, quote(TODAY, "07:03", 17.23), cboe=cboe)
        self.assertEqual([(row["date"], row["close"]) for row in rows], [("2026-12-21", 17.0), ("2026-12-22", 17.35)])
        self.assertEqual(note, {"dates": ["2026-12-22"], "source": "cboe"})

    def test_a_session_in_progress_is_never_filled(self):
        raw = [bar("2026-12-22", 728.7)]
        for end in (TODAY, "2026-12-24"):
            rows, note = self.fill(raw, quote(TODAY, "12:00", 730.0), end=end)
            self.assertEqual((rows, note), (raw, None))

    def test_open_session_takes_the_previous_close(self):
        """USO and TNX as Yahoo served them on 2026-12-23 at 10:13 New York.

        The prices of the empty USO bar are those of the session in progress and must not be written."""
        for close, opened, high, low, previous in ((137.94, 137.45, 137.58, 136.5, 142.59),
                                                   (5.01, 5.022, 5.032, 5.011000156, 5.011)):
            raw = [bar("2026-12-21", close), bar("2026-12-22", NAN, open=opened, high=high, low=low)]
            rows, note = self.fill(raw, {**quote(TODAY, "10:13", high), "previousClose": previous})
            self.assertEqual(rows[1:], [{"date": "2026-12-22", "open": previous, "high": previous, "low": previous,
                                         "close": previous, "adj_close": previous}])
            self.assertEqual(note, {"dates": ["2026-12-22"], "source": "yahoo previous close"})

    def test_an_uncertain_previous_close_is_refused(self):
        cases = {
            "equal to the last usable close": (731.48, TODAY),
            "not a number": (NAN, TODAY),
            "missing": (None, TODAY),
            "a session is absent in between": (728.7, "2026-12-24"),
        }
        raw = [bar("2026-12-21", 731.48), bar("2026-12-22", NAN)]
        for name, (previous, today) in cases.items():
            with self.subTest(name):
                meta = {**quote(today, "10:13", 730.0), "previousClose": previous}
                self.assertEqual(self.fill(raw, meta, end=today, today=today), (raw[:1], None))

    def test_an_evening_previous_close_is_refused(self):
        """After the 18:00 reopen previousClose can already be the settlement of today."""
        raw = [bar("2026-12-21", 3635.9), bar("2026-12-22", NAN)]
        for clock, days in (("17:59", 2), ("18:00", 1)):
            rows, _ = self.fill(raw, {**quote(TODAY, clock, 3595.1), "previousClose": 3607.3})
            self.assertEqual(len(rows), days, clock)

    def test_two_empty_days(self):
        raw = [bar("2026-12-18", 17.39), bar("2026-12-21", NAN), bar("2026-12-22", NAN)]
        meta = {**quote(TODAY, "10:13", 17.2), "previousClose": 17.35}
        for case in (meta, quote("2026-12-22", "16:00", 17.35)):
            self.assertEqual(self.fill(raw, case), (raw[:1], None))
        rows, note = self.fill(raw, meta, cboe=lambda: [bar("2026-12-21", 17.0), bar("2026-12-22", 17.35)])
        self.assertEqual([row["close"] for row in rows], [17.39, 17.0, 17.35])
        self.assertEqual(note, {"dates": ["2026-12-21", "2026-12-22"], "source": "cboe"})

    def test_adj_close_keeps_the_dividend_factor_of_the_series(self):
        """An ex-date after the filled day scales it like the row before; an ex-date on the filled day does not."""
        for dividend, adjusted in ((0.0, 99.0), (1.0, 100.0)):
            raw = [bar("2026-12-21", 200.0, adj_close=198.0), bar("2026-12-22", NAN, dividend=dividend)]
            rows, _ = self.fill(raw, quote("2026-12-22", "16:00", 100.0))
            self.assertEqual((rows[-1]["close"], rows[-1]["adj_close"]), (100.0, adjusted))

    def test_no_end_fills_nothing(self):
        raw = [bar("2026-12-21", 731.48), bar("2026-12-22", NAN)]
        self.assertEqual(self.fill(raw, quote("2026-12-22", "16:00", 728.7), end=None), (raw[:1], None))

    def test_a_past_end_ignores_the_previous_close(self):
        raw = [bar("2026-12-16", 731.0), bar("2026-12-17", NAN, low=700.0, high=740.0)]
        meta = {**quote(TODAY, "10:13", 730.0), "previousClose": 728.7}
        self.assertEqual(self.fill(raw, meta, end="2026-12-18"), (raw[:1], None))

    def test_an_evening_quote_belongs_to_the_next_session(self):
        raw = [bar("2026-12-21", 6800.0), bar("2026-12-22", NAN)]
        for clock in ("18:00", "23:59"):
            self.assertEqual(self.fill(raw, quote("2026-12-22", clock, 6810.0)), (raw[:1], None))
        rows, _ = self.fill(raw, quote("2026-12-22", "16:59", 6805.0))
        self.assertEqual(rows[-1]["close"], 6805.0)

    def test_the_note_is_recorded_only_for_a_kept_yahoo_row(self):
        note = {"dates": ["2026-12-22"], "source": "yahoo quote metadata"}
        for source, expected in (("yahoo", {"last_close_filled": note}), ("ibkr", {})):
            merged = fetch_data.ih.Merged([{**bar("2026-12-22", 728.7), "source": source}])
            with contextlib.redirect_stderr(io.StringIO()):
                fetch_data._note_fill("SPY", merged, {"last_close_filled": note})
            self.assertEqual(merged.summary()["notes"], expected)

    def test_a_past_end_stays_before_that_end(self):
        raw = [bar("2026-12-17", 719.14)]
        self.assertEqual(self.fill(raw, quote("2026-12-22", "16:00", 728.7), end="2026-12-18"), (raw, None))

    def test_a_complete_series_does_not_change(self):
        raw = [bar("2026-12-21", 731.48), bar("2026-12-22", 728.7)]
        self.assertEqual(self.fill(raw, quote("2026-12-22", "16:00", 999.0), cboe=cboe_must_not_run), (raw, None))

    def test_no_value_anywhere_leaves_the_day_out(self):
        raw = [bar("2026-12-21", 731.48), bar("2026-12-22", NAN)]
        self.assertEqual(self.fill(raw, {}, cboe=list), (raw[:1], None))

    def test_futures_are_never_filled(self):
        """Yahoo can quote another futures contract than the one of its bars."""
        class Frame:
            def iterrows(self):
                for day, close in (("2026-12-21", 41.925), ("2026-12-22", NAN)):
                    yield datetime.fromisoformat(day), dict.fromkeys(fetch_data.BAR_COLUMNS, close)

        meta = quote("2026-12-22", "16:59", 41.345)
        ticker = SimpleNamespace(history=lambda **_: Frame(), history_metadata=meta)
        for symbol, days in (("SI=F", 1), ("SLV", 2)):
            notes: dict = {}
            rows = fetch_data._yahoo_rows(SimpleNamespace(Ticker=lambda _: ticker), symbol, TODAY, notes)
            self.assertEqual((len(rows), bool(notes)), (days, days == 2), symbol)

    def test_failed_extra_reads_keep_the_yahoo_rows(self):
        class Frame:
            def iterrows(self):
                for day, close in (("2026-12-21", 17.0), ("2026-12-22", NAN)):
                    yield datetime.fromisoformat(day), dict.fromkeys(fetch_data.BAR_COLUMNS, close)

        class Ticker:
            def __init__(self, symbol):
                pass

            def history(self, **_):
                return Frame()

            @property
            def history_metadata(self):
                raise RuntimeError("no metadata")

        def refuse(url):
            raise OSError("cboe is down")

        notes: dict = {}
        with mock.patch.object(fetch_data, "_get", refuse), contextlib.redirect_stderr(io.StringIO()) as log:
            rows = fetch_data._yahoo_rows(SimpleNamespace(Ticker=Ticker), "^VIX", TODAY, notes, "VIX")
        self.assertEqual([row["date"] for row in rows], ["2026-12-21"])
        self.assertEqual(notes, {})
        self.assertIn("no metadata", log.getvalue())
        self.assertIn("cboe is down", log.getvalue())


if __name__ == "__main__":
    unittest.main()
