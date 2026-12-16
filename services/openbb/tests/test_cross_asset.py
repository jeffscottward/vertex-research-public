"""cross-asset-prices: Yahoo chart parsing, finished-session rule and failure isolation (no network)."""

from __future__ import annotations

import json
from datetime import date, datetime, timezone
from typing import Any

import pytest
from conftest import call, error, run

from vertex_openbb.jobs.cross_asset import CHART_URL, FRED_IDS, YAHOO_SYMBOLS, parse_chart, parse_fred, split_dates
from vertex_openbb.rows import CROSS_ASSET_IDS

TODAY = date(2026, 11, 6)


def _ts(day: date, hour: int = 14, minute: int = 30) -> int:
    return int(datetime(day.year, day.month, day.day, hour, minute, tzinfo=timezone.utc).timestamp())


def _chart(stamps: list[Any], closes: list[Any], *, zone: str | None = "America/New_York", **quote: list[Any]) -> str:
    meta: dict[str, Any] = {"symbol": "X"}
    if zone is not None:
        meta["exchangeTimezoneName"] = zone
    block = {"close": closes, **quote}
    return json.dumps({"chart": {"error": None, "result": [{"indicators": {"quote": [block]}, "meta": meta, "timestamp": stamps}]}})


def _url(symbol: str, since: date) -> str:
    def epoch(day: date) -> int:
        return int(datetime(day.year, day.month, day.day, tzinfo=timezone.utc).timestamp())

    return "http:" + CHART_URL.format(
        symbol=symbol, p1=epoch(date.fromordinal(since.toordinal() - 1)), p2=epoch(date.fromordinal(TODAY.toordinal() + 1))
    )


def test_every_series_id_has_a_yahoo_symbol() -> None:
    assert tuple(s for s in CROSS_ASSET_IDS if s not in FRED_IDS) == tuple(YAHOO_SYMBOLS)
    assert set(FRED_IDS) <= set(CROSS_ASSET_IDS)


def test_parse_keeps_finished_sessions_in_range_and_skips_bad_closes() -> None:
    days = [date(2026, 11, 2), date(2026, 11, 3), date(2026, 11, 4), date(2026, 11, 5), date(2026, 11, 6)]
    text = _chart(
        [_ts(d) for d in days] + ["bad", True],
        [10.0, float("nan"), None, 13.1234567, 14.0, 1.0, 1.0],
        open=[9.0, 9.0, 9.0, None],
        high=[11.0],
        low="not a list",
    )
    rows = parse_chart("HGX", text.replace("NaN", "null"), "2026-11-02", "2026-11-06")
    assert [(r["date"], r["close"]) for r in rows] == [("2026-11-02", 10.0), ("2026-11-05", 13.123457)]
    assert rows[0] == {
        "adjClose": None, "close": 10.0, "date": "2026-11-02", "high": 11.0, "low": None, "open": 9.0, "seriesId": "HGX",
    }
    assert rows[1]["open"] is None and rows[1]["high"] is None


def test_parse_dates_bars_in_the_exchange_zone() -> None:
    # 2026-11-03 02:00 UTC is still 2026-11-02 in New York; in UTC it is 2026-11-03.
    stamp = _ts(date(2026, 11, 3), hour=2, minute=0)
    assert parse_chart("SPX", _chart([stamp], [1.0]), "2026-11-01", "2026-11-06")[0]["date"] == "2026-11-02"
    assert parse_chart("BTC-USD", _chart([stamp], [1.0], zone="UTC"), "2026-11-01", "2026-11-06")[0]["date"] == "2026-11-03"
    # An unknown or missing zone reads as New York.
    assert parse_chart("SPX", _chart([stamp], [1.0], zone="Not/AZone"), "2026-11-01", "2026-11-06")[0]["date"] == "2026-11-02"
    assert parse_chart("SPX", _chart([stamp], [1.0], zone=None), "2026-11-01", "2026-11-06")[0]["date"] == "2026-11-02"


def test_parse_drops_a_non_positive_close_and_a_range_without_its_close() -> None:
    days = [date(2026, 11, 2), date(2026, 11, 3), date(2026, 11, 4)]
    text = _chart([_ts(d) for d in days], [0.0, 10.0, 10.0], high=[1.0, 9.0, 11.0], low=[1.0, 8.0, 12.0])
    rows = parse_chart("DXY", text, "2026-11-01", "2026-11-06")
    assert [(r["date"], r["high"], r["low"]) for r in rows] == [("2026-11-03", None, None), ("2026-11-04", None, None)]


def test_parse_keeps_the_last_bar_of_a_date() -> None:
    day = date(2026, 11, 4)
    rows = parse_chart("DXY", _chart([_ts(day, 5), _ts(day, 20)], [1.0, 2.0]), "2026-11-01", "2026-11-06")
    assert [(r["date"], r["close"]) for r in rows] == [("2026-11-04", 2.0)]


def test_parse_skips_an_out_of_range_timestamp() -> None:
    assert parse_chart("DXY", _chart([10**20], [1.0]), "1970-01-01", "2026-11-06") == []


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("[]", "envelope"),
        (json.dumps({"chart": {"error": {"code": "Not Found"}}}), "API error"),
        (json.dumps({"chart": {"error": None, "result": []}}), "missing result"),
        (json.dumps({"chart": {"error": None, "result": [{"timestamp": 5}]}}), "not a list"),
    ],
)
def test_parse_rejects_a_bad_payload(text: str, message: str) -> None:
    with pytest.raises(ValueError, match=message):
        parse_chart("DBC", text, "2026-11-01", "2026-11-06")


def test_parse_without_timestamps_gives_no_rows() -> None:
    text = json.dumps({"chart": {"error": None, "result": [{"meta": "x", "indicators": "y"}]}})
    assert parse_chart("DBC", text, "2026-11-01", "2026-11-06") == []


def test_a_split_in_the_window_reads_the_series_again(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("vertex_openbb.jobs.cross_asset.REQUEST_SPACING_S", 0.0)
    since = date(2026, 11, 2)
    split_day = _ts(date(2026, 11, 3))
    window = json.loads(_chart([_ts(date(2026, 11, 3))], [10.0]))
    window["chart"]["result"][0]["events"] = {"splits": {"a": {"date": split_day}, "b": {"date": "x"}, "c": 5}}
    full_url = "http:" + CHART_URL.format(
        symbol="SOXX",
        p1=int(datetime(2011, 11, 30, tzinfo=timezone.utc).timestamp()),
        p2=int(datetime(2026, 11, 7, tzinfo=timezone.utc).timestamp()),
    )
    full = _chart([_ts(date(2011, 12, 1)), _ts(date(2026, 11, 3))], [3.0, 10.0])
    calls = [call(_url("SOXX", since), json.dumps(window)), call(full_url, full)]
    result = run(["cross-asset-prices", "--since", since.isoformat(), "--symbols", "SOXX"], calls, today=TODAY)
    assert result.code == 0, result.stderr
    assert [r["date"] for r in result.table("daily_series")] == ["2011-12-01", "2026-11-03"]
    assert "yahoo chart SOXX: split on 2026-11-03; read again since 2011-12-01" in result.document["info"]
    # A failed second read marks the series failed.
    failed = run(
        ["cross-asset-prices", "--since", since.isoformat(), "--symbols", "SOXX"],
        [call(_url("SOXX", since), json.dumps(window)), error(full_url)],
        today=TODAY,
    )
    assert failed.code == 3
    assert "yahoo chart SOXX: boom" in failed.stderr


def test_split_dates_ignores_bad_payloads() -> None:
    assert split_dates("[]", "2026-01-01", "2026-12-31") == []
    assert split_dates(json.dumps({"chart": []}), "2026-01-01", "2026-12-31") == []
    assert split_dates(json.dumps({"chart": {"result": [{"events": []}]}}), "2026-01-01", "2026-12-31") == []
    huge = {"chart": {"result": [{"events": {"splits": {"a": {"date": 1e300}}}}]}}
    assert split_dates(json.dumps(huge), "2026-01-01", "2026-12-31") == []


def test_one_failed_series_keeps_the_others(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("vertex_openbb.jobs.cross_asset.REQUEST_SPACING_S", 0.0)
    since = date(2026, 11, 2)
    ok_text = _chart([_ts(date(2026, 11, 3))], [50.0])
    calls = [
        error(_url("DBC", since), kind="error", message="timeout"),
        call(_url("KWEB", since), ok_text),
        call(_url("SOXX", since), None),
        call(_url("JETS", since), "{broken"),
        call(_url("XLE", since), _chart([_ts(date(2026, 11, 6))], [1.0])),
    ]
    result = run(["cross-asset-prices", "--since", since.isoformat(), "--symbols", "DBC,KWEB,SOXX,JETS,XLE"], calls, today=TODAY)
    assert result.code == 0, result.stderr
    assert [(r["seriesId"], r["date"]) for r in result.table("daily_series")] == [("KWEB", "2026-11-03")]
    warnings = " | ".join(result.document["warnings"])
    assert "yahoo chart DBC: timeout" in warnings
    assert "yahoo chart SOXX: HTTP 404 for SOXX" in warnings
    assert "yahoo chart JETS: could not read the upstream payload" in warnings
    assert "yahoo chart XLE: no finished session since 2026-11-02" in warnings
    assert "KWEB: no finished" not in warnings


def test_parse_fred_keeps_finished_observations_and_skips_gaps() -> None:
    text = "observation_date,DGS2\n2026-11-02,3.55\n2026-11-03,.\n2026-11-04,3.6\n2026-11-05,nan\n2026-11-06,3.7\n"
    rows = parse_fred("US02Y", text, "2026-11-03", "2026-11-06")
    assert rows == [
        {"adjClose": None, "close": 3.6, "date": "2026-11-04", "high": None, "low": None, "open": None, "seriesId": "US02Y"}
    ]
    with pytest.raises(ValueError, match="fredgraph.csv header"):
        parse_fred("US02Y", "", "2026-11-03", "2026-11-06")


def test_us02y_reads_keyless_fred_and_move_reads_yahoo(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("vertex_openbb.jobs.cross_asset.REQUEST_SPACING_S", 0.0)
    since = date(2026, 11, 2)
    fred_url = "http:https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS2&cosd=2026-11-02"
    calls = [
        call(_url("%5EMOVE", since), _chart([_ts(date(2026, 11, 3))], [92.5])),
        call(fred_url, "observation_date,DGS2\n2026-11-03,3.58\n2026-11-06,3.6\n"),
    ]
    result = run(["cross-asset-prices", "--since", since.isoformat(), "--symbols", "MOVE,US02Y"], calls, today=TODAY)
    assert result.code == 0, result.stderr
    assert [(r["seriesId"], r["date"], r["close"]) for r in result.table("daily_series")] == [
        ("MOVE", "2026-11-03", 92.5),
        ("US02Y", "2026-11-03", 3.58),
    ]
    missing = run(["cross-asset-prices", "--since", since.isoformat(), "--symbols", "US02Y"], [call(fred_url, None)], today=TODAY)
    assert "fred DGS2: fredgraph.csv answered 404" in missing.stderr + missing.stdout
    failed = run(["cross-asset-prices", "--since", since.isoformat(), "--symbols", "US02Y"], [error(fred_url, kind="error", message="timeout")], today=TODAY)
    assert "fred DGS2: timeout" in failed.stderr + failed.stdout
    empty = run(["cross-asset-prices", "--since", since.isoformat(), "--symbols", "US02Y"], [call(fred_url, "observation_date,DGS2\n")], today=TODAY)
    assert "fred DGS2: no observation since 2026-11-02" in " | ".join(empty.document["warnings"])


def test_kre_reads_yahoo_chart_daily_bars(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("vertex_openbb.jobs.cross_asset.REQUEST_SPACING_S", 0.0)
    since = date(2026, 11, 2)
    calls = [
        call(
            _url("KRE", since),
            _chart([_ts(date(2026, 11, 2)), _ts(date(2026, 11, 5))], [58.2, 60.45]),
        )
    ]
    result = run(["cross-asset-prices", "--since", since.isoformat(), "--symbols", "KRE"], calls, today=TODAY)
    assert result.code == 0, result.stderr
    assert [(r["seriesId"], r["date"], r["close"]) for r in result.table("daily_series")] == [
        ("KRE", "2026-11-02", 58.2),
        ("KRE", "2026-11-05", 60.45),
    ]


def test_symbols_must_be_cross_asset_ids() -> None:
    result = run(["cross-asset-prices", "--symbols", "SPY"], [], today=TODAY)
    assert result.code == 2
    assert "cross-asset series ids, not SPY" in result.stderr
