"""Unit tests for macro-sentiment (FRED) and naaim-exposure (index.naaim.org) jobs."""

from __future__ import annotations

from datetime import date

import pytest
from conftest import call, error, replay_fixture, run

from vertex_openbb import cli
from vertex_openbb.jobs.macro_sentiment import (
    BUFFETT_FRED_SERIES,
    CONSUMER_FRED_SERIES,
    MAX_NAAIM_HTML_BYTES,
    NAAIM_TABLE_URL,
    parse_naaim_table,
)
from vertex_openbb.jobs.series import FRED_CSV

NAAIM_HTML = (
    "<html><body><table class='table-naaim'>"
    "<thead><tr><th>Date</th><th>NAAIM Number</th><th>Bearish</th>"
    "<th>Quarter 1</th><th>Quarter 2</th><th>Quarter 3</th><th>Bullish</th><th>Deviation</th></tr></thead>"
    "<tbody>"
    "<tr><td>09/16/2026</td><td>71.92</td><td>-50</td><td>50</td><td>83</td><td>100</td><td>200</td><td>53.76</td></tr>"
    "<tr><td>09/09/2026</td><td>82.15%</td><td>0</td><td>60</td><td>85</td><td>100</td><td>200</td><td>44.10</td></tr>"
    "<tr><td>bad-date</td><td>99.0</td><td>0</td><td>0</td><td>0</td><td>0</td><td>0</td><td>0</td></tr>"
    "<tr><td>09/02/2026</td><td>N/A</td><td>0</td><td>0</td><td>0</td><td>0</td><td>0</td><td>0</td></tr>"
    "</tbody></table></body></html>"
)


def test_parse_naaim_table_parses_valid_rows_and_percent_suffix() -> None:
    rows, warnings = parse_naaim_table(NAAIM_HTML)
    assert warnings == []
    assert len(rows) == 8
    by_pair = {(r["seriesId"], r["date"]): r["value"] for r in rows}
    assert by_pair[("NAAIM_EXPOSURE", "2026-09-16")] == 71.92
    assert by_pair[("NAAIM_BEARISH", "2026-09-16")] == -50.0
    assert by_pair[("NAAIM_BULLISH", "2026-09-16")] == 200.0
    assert by_pair[("NAAIM_STDDEV", "2026-09-16")] == 53.76
    assert by_pair[("NAAIM_EXPOSURE", "2026-09-09")] == 82.15


def test_parse_naaim_table_reordered_columns_without_tbody_and_dedup() -> None:
    html = (
        "<table>"
        "<tr><th>Deviation</th><th>NAAIM Number</th><th>Date</th></tr>"
        "<tr><td>40.0</td><td>60.0</td><td>09/16/2026</td></tr>"
        "<tr><td>45.5</td><td>65.5</td><td>2026-09-16</td></tr>"
        "</table>"
    )
    rows, warnings = parse_naaim_table(html)
    assert len(warnings) == 2
    assert any("bearish" in w for w in warnings)
    assert any("bullish" in w for w in warnings)
    by_pair = {(r["seriesId"], r["date"]): r["value"] for r in rows}
    assert by_pair == {
        ("NAAIM_EXPOSURE", "2026-09-16"): 65.5,
        ("NAAIM_STDDEV", "2026-09-16"): 45.5,
    }


def test_parse_naaim_table_filters_after_validation() -> None:
    rows, warnings = parse_naaim_table(NAAIM_HTML, first="2026-12-01")
    assert rows == []
    assert warnings == []


def test_parse_naaim_table_rejects_oversized_or_broken_html() -> None:
    with pytest.raises(ValueError, match="exceeds"):
        parse_naaim_table("x" * (MAX_NAAIM_HTML_BYTES + 1))
    with pytest.raises(ValueError, match="missing table"):
        parse_naaim_table("<html><body><table><tr><th>Foo</th><th>Bar</th></tr></table></body></html>")
    with pytest.raises(ValueError, match="no valid"):
        parse_naaim_table("<table><tr><th>Date</th><th>NAAIM Number</th></tr><tr><td>bad</td><td>bad</td></tr></table>")


def test_macro_sentiment_fixture_replay_and_partial_failure() -> None:
    replayed = replay_fixture("macro-sentiment")
    assert replayed.code == 0
    rows = replayed.table("macro_points")
    ids = {r["seriesId"] for r in rows}
    assert ids == {s for s, _ in BUFFETT_FRED_SERIES + CONSUMER_FRED_SERIES}

    # Partial failure: NCBEILQ027S fails with 404 (None), GDP still emits rows.
    calls = [
        call(f"http:{FRED_CSV.format(fred_id='NCBEILQ027S', start='1950-01-01')}", None),
        call(f"http:{FRED_CSV.format(fred_id='GDP', start='1950-01-01')}", "observation_date,GDP\n2026-07-01,33056.203\n"),
    ]
    for _, fred_id in CONSUMER_FRED_SERIES:
        calls.append(error(f"http:{FRED_CSV.format(fred_id=fred_id, start='2025-06-15')}", "error", "timeout"))
    result = run(["macro-sentiment"], calls, today=date(2026, 12, 17))
    assert result.code == 0
    assert [r["seriesId"] for r in result.table("macro_points")] == ["GDP"]
    assert any("NCBEILQ027S" in w for w in result.document["warnings"])


def test_naaim_exposure_replay_warnings_and_errors() -> None:
    replayed = replay_fixture("naaim-exposure")
    assert replayed.code == 0
    rows = replayed.table("macro_points")
    assert {r["seriesId"] for r in rows} == {"NAAIM_EXPOSURE", "NAAIM_BEARISH", "NAAIM_BULLISH", "NAAIM_STDDEV"}
    # 06/24/2026 filtered out by --since 2026-07-01
    assert min(r["date"] for r in rows) == "2026-08-19"

    # Recent --since inside 90d public delay succeeds with warning and 0 rows.
    recent = run(["naaim-exposure", "--since", "2026-12-01"], [call(f"http:{NAAIM_TABLE_URL}", NAAIM_HTML)], today=date(2026, 12, 17))
    assert recent.code == 0
    assert recent.table("macro_points") == []
    assert any("90-day delay" in w for w in recent.document["warnings"])

    # HTTP 404 fails the job (exit 3) so overdue alerts fire.
    not_found = run(["naaim-exposure"], [call(f"http:{NAAIM_TABLE_URL}", None)], today=date(2026, 12, 17))
    assert not_found.code == cli.EXIT_UPSTREAM

    # Schema drift fails the job (exit 3).
    drifted = run(["naaim-exposure"], [call(f"http:{NAAIM_TABLE_URL}", "<html><body>moved</body></html>")], today=date(2026, 12, 17))
    assert drifted.code == cli.EXIT_UPSTREAM


def test_macro_sentiment_and_naaim_reject_symbols_and_until() -> None:
    for job in ("macro-sentiment", "naaim-exposure"):
        assert run([job, "--symbols", "SPY"], [], today=date(2026, 12, 17)).code == cli.EXIT_ARGS
        assert run([job, "--until", "2026-12-10"], [], today=date(2026, 12, 17)).code == cli.EXIT_ARGS


def test_http_text_streaming_enforces_max_bytes(monkeypatch: pytest.MonkeyPatch) -> None:
    import requests
    from vertex_openbb.upstream import UpstreamError, _get_text

    closed = {"called": False}

    class FakeResponse:
        status_code = 200

        def iter_content(self, chunk_size: int = 65_536):
            yield b"a" * 60
            yield b"b" * 60

        def close(self) -> None:
            closed["called"] = True

    monkeypatch.setattr(requests, "get", lambda *a, **kw: FakeResponse())
    with pytest.raises(UpstreamError, match="exceeded 100 bytes"):
        _get_text("https://index.naaim.org/embeddable/table", {}, max_bytes=100)
    assert closed["called"] is True

    # Under limit succeeds and closes stream.
    closed["called"] = False
    text = _get_text("https://index.naaim.org/embeddable/table", {}, max_bytes=200)
    assert text == ("a" * 60) + ("b" * 60)
    assert closed["called"] is True
