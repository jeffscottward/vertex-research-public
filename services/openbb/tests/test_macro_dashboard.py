"""Unit tests for macro-dashboard-fred keyless FRED job and cross-asset ETF parity."""

from __future__ import annotations

from datetime import date

import pytest
from conftest import call, error, replay_fixture, run

from vertex_openbb import cli, rows as row_rules
from vertex_openbb.jobs import cross_asset, macro, macro_dashboard
from vertex_openbb.jobs.series import FRED_CSV

NEW_MACRO_ETFS = ("CPER", "ITB", "XRT", "ARKK", "SPHB", "SPLV", "HYG", "IEF")


def test_macro_dashboard_series_catalog_is_complete_unique_and_registered() -> None:
    series_ids = [sid for sid, _ in macro_dashboard.MACRO_DASHBOARD_FRED_SERIES]
    assert len(series_ids) == 55
    assert len(set(series_ids)) == 55
    for series_id, fred_id in macro_dashboard.MACRO_DASHBOARD_FRED_SERIES:
        assert series_id == fred_id
        assert series_id in macro.SERIES, f"{series_id} missing from macro.SERIES"
        source, name, unit, frequency = macro.SERIES[series_id]
        assert source == "fred"
        assert name and unit
        assert frequency in ("daily", "weekly", "monthly", "quarterly")


def test_macro_dashboard_registered_in_cli_and_cross_asset_etfs_present() -> None:
    assert "macro-dashboard-fred" in cli.JOBS
    assert cli.JOB_TABLES["macro-dashboard-fred"] == ("macro_points",)
    for etf in NEW_MACRO_ETFS:
        assert etf in row_rules.CROSS_ASSET_IDS
        assert cross_asset.YAHOO_SYMBOLS[etf] == etf


def test_macro_dashboard_fred_replay_and_isolates_partial_failures(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(macro_dashboard, "REQUEST_SPACING_S", 0.0)
    replayed = replay_fixture("macro-dashboard-fred")
    assert replayed.code == cli.EXIT_OK
    assert len(replayed.table("macro_points")) == 110

    since = "2026-01-01"
    calls = []
    for idx, (_series_id, fred_id) in enumerate(macro_dashboard.MACRO_DASHBOARD_FRED_SERIES):
        key = f"http:{FRED_CSV.format(fred_id=fred_id, start=since)}"
        if idx == 0:
            calls.append(call(key, None))  # simulated 404
        elif idx == 1:
            calls.append(error(key, "error", "read timed out"))
        else:
            calls.append(
                call(
                    key,
                    f"observation_date,{fred_id}\n2026-01-01,100.5\n2026-02-01,.\n2026-03-01,102.25\n",
                )
            )

    result = run(["macro-dashboard-fred", "--since", since], calls, today=date(2026, 4, 1))
    assert result.code == cli.EXIT_OK
    assert len(result.table("macro_points")) == 106
    assert len(result.document["warnings"]) == 2
    assert any("404" in w for w in result.document["warnings"])
    assert any("timed out" in w for w in result.document["warnings"])


def test_macro_dashboard_fred_rejects_symbols() -> None:
    result = run(["macro-dashboard-fred", "--symbols", "SPY"], [], today=date(2026, 4, 1))
    assert result.code == cli.EXIT_ARGS
    assert "takes no --symbols" in result.stderr
