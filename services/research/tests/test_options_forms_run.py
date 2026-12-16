"""research/backtests/options-forms/run.py: measured quotes across Core 7 + proxy symbols
and per-name size-skip reporting (synthetic inputs only; no network, no database, no Nautilus)."""
from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from strategies.qc_ports import forms as fm
from strategies.qc_ports import ideas as qi
from strategies.qc_ports import options as om
from strategies.qc_ports.book import PricedTrade
from strategies.qc_ports.data import Bars
from strategies.qc_ports.ledger import run_ledger
from tests.qc_ports_synthetic import trading_days

ROOT = Path(__file__).resolve().parents[3]
RUN_SCRIPT = ROOT / "research" / "backtests" / "options-forms" / "run.py"
INTRADAY_SCRIPT = ROOT / "research" / "backtests" / "options-forms" / "run_intraday.py"


@pytest.fixture(scope="module")
def forms_run():
    """Load options-forms/run.py while isolating sys.path and top-level script modules."""
    isolated = ("options_forms_run_mod", "funded_pie", "sensitivity", "universe", "run")
    saved_path = list(sys.path)
    saved_modules = {name: sys.modules.pop(name, None) for name in isolated}
    try:
        spec = importlib.util.spec_from_file_location("options_forms_run_mod", RUN_SCRIPT)
        assert spec is not None and spec.loader is not None
        module = importlib.util.module_from_spec(spec)
        sys.modules["options_forms_run_mod"] = module
        spec.loader.exec_module(module)
        yield module
    finally:
        sys.path[:] = saved_path
        for name, mod in saved_modules.items():
            sys.modules.pop(name, None)
            if mod is not None:
                sys.modules[name] = mod


def _write_json(path: Path, payload: object) -> Path:
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def _trade(trade_id: int, symbol: str, entry: str, exit_: str, *, max_loss: float, entry_price: float,
           max_loss_pct: float = 0.5) -> PricedTrade:
    return PricedTrade(
        trade_id=trade_id,
        symbol=symbol,
        structure="callDebitVertical",
        expiry=exit_,
        long_strike=100.0,
        short_strike=110.0,
        width=10.0,
        entry_date=entry,
        exit_date=exit_,
        entry_index=0,
        exit_index=1,
        premium=entry_price / 100.0,
        entry_price=entry_price,
        exit_price=entry_price * 0.5,
        entry_fee=2.0,
        exit_fee=2.0,
        max_loss=max_loss,
        max_loss_pct=max_loss_pct,
        exit_reason="expiry",
        marks=((entry, entry_price), (exit_, entry_price * 0.5)),
    )


def _bars(symbol: str, dates: tuple[str, ...], start_price: float = 100.0, step: float = 0.05) -> Bars:
    closes = tuple(round((start_price + step * i) * (1.01 if i % 2 == 0 else 0.99), 4) for i in range(len(dates)))
    return Bars(symbol, dates, closes, closes, closes, closes, closes)


# --------------------------------------------------------------------------- measured quotes

def test_load_measured_quotes_reads_calibration_and_snapshot_with_later_override(forms_run, tmp_path: Path) -> None:
    cal_path = _write_json(tmp_path / "cal.json", {
        "schema": 1,
        "ready": True,
        "daysMin": 20,
        "minDays": 20,
        "proposed": {
            "halfSpread": {"SPY": 0.004, "XLK": 0.009},
            "callSlope": {"SPY": -0.08, "XLK": -0.06},
            "putSlope": {"SPY": -0.26, "XLK": -0.22},
        },
    })
    snap_path = _write_json(tmp_path / "snap.json", {
        "schema": 2,
        "day": "2026-12-03",
        "fetchedAt": "2026-12-03T19:30:00+00:00",
        "source": "fake",
        "errors": {"BK": "no chain"},
        "symbols": {
            "XLK": [{"halfSpreadPct": {"atmCall": 0.7, "otmCall": 0.9}, "callSlope": -0.05, "putSlope": -0.20}],
            "AAPL": [{"halfSpreadPct": {"atmCall": 0.5}, "callSlope": -0.04, "putSlope": -0.19}],
            "THIN": [{"halfSpreadPct": {"atmCall": 1.2}, "callSlope": None, "putSlope": -0.18}],
            "BK": [],
        },
    })

    loaded = forms_run.load_measured_quotes([cal_path, snap_path])
    assert loaded["halfSpread"] == {
        "SPY": pytest.approx(0.004),
        "XLK": pytest.approx(0.008),  # overridden by later snapshot file
        "AAPL": pytest.approx(0.005),
    }
    assert loaded["callSlope"]["XLK"] == pytest.approx(-0.05)
    assert loaded["putSlope"]["AAPL"] == pytest.approx(-0.19)
    assert loaded["sources"][0]["kind"] == "calibration" and loaded["sources"][0]["ready"] is True
    assert loaded["sources"][1]["kind"] == "snapshot"
    assert loaded["sources"][1]["missingInFile"] == ["BK", "THIN"]


def test_load_measured_quotes_rejects_malformed_or_silently_empty_files(forms_run, tmp_path: Path) -> None:
    silent_empty = _write_json(tmp_path / "empty.json", {
        "schema": 2,
        "symbols": {"SPY": []},
    })
    with pytest.raises(ValueError, match="no usable quotes for SPY"):
        forms_run.load_measured_quotes([silent_empty])

    mismatched = _write_json(tmp_path / "mismatch.json", {
        "proposed": {"halfSpread": {"SPY": 0.01}, "callSlope": {"SPY": -0.1, "QQQ": -0.1}, "putSlope": {"SPY": -0.2}},
    })
    with pytest.raises(ValueError, match="mismatched symbol sets"):
        forms_run.load_measured_quotes([mismatched])

    negative = _write_json(tmp_path / "neg.json", {
        "proposed": {"halfSpread": {"SPY": -0.01}, "callSlope": {"SPY": -0.1}, "putSlope": {"SPY": -0.2}},
    })
    with pytest.raises(ValueError, match="must not be negative"):
        forms_run.load_measured_quotes([negative])

    bad_snap_spread = _write_json(tmp_path / "bad_snap.json", {
        "schema": 2,
        "symbols": {"SPY": [{"halfSpreadPct": {"atmCall": -0.5, "otmCall": 1.0}, "callSlope": -0.1, "putSlope": -0.2}]},
    })
    with pytest.raises(ValueError, match="must not be negative"):
        forms_run.load_measured_quotes([bad_snap_spread])

    non_object = _write_json(tmp_path / "list.json", ["not", "an", "object"])
    with pytest.raises(ValueError, match="expected JSON object"):
        forms_run.load_measured_quotes([non_object])

    unknown = _write_json(tmp_path / "unknown.json", {"hello": "world"})
    with pytest.raises(ValueError, match="Unrecognized chain file format"):
        forms_run.load_measured_quotes([unknown])


def test_measured_core7_and_proxy_models_do_not_collide_and_restore_state(forms_run) -> None:
    measured = {
        "sources": [
            {"path": "extra.json", "kind": "snapshot", "fetchedAt": "2026-12-01T19:00:00Z", "symbols": ["XLK", "TLT", "AAPL"]},
            {"path": "core7.json", "kind": "calibration", "ready": True, "symbols": ["SPY"]},
        ],
        "halfSpread": {"SPY": 0.003, "XLK": 0.009, "TLT": 0.011, "AAPL": 0.005},
        "callSlope": {"SPY": -0.07, "XLK": -0.05, "TLT": 0.02, "AAPL": -0.04},
        "putSlope": {"SPY": -0.25, "XLK": -0.21, "TLT": -0.03, "AAPL": -0.18},
    }
    saved_spy_spread = om.HALF_SPREAD_PCT["SPY"]
    saved_spy_skew = om.SKEW["SPY"]
    saved_min = om.MIN_HALF_SPREAD

    models, measured_extra, assumed_extra = forms_run.build_proxy_models(
        ("XLK", "TLT", "EFA", "AAPL"),
        stocks={"AAPL": SimpleNamespace()},
        cost_scale=1.0,
        measured=measured,
    )
    assert measured_extra == ["AAPL", "TLT", "XLK"]
    assert assumed_extra == ["EFA"]
    assert models["XLK"] == fm.ProxyModel(0.009, -0.21, call_skew=-0.05)
    assert models["EFA"] == fm.LIQUID_EQUITY

    with forms_run.applied_core7_model(measured, 1.0) as core7_doc:
        assert core7_doc is not None
        assert set(core7_doc["halfSpread"]) == {"SPY"}
        assert core7_doc["source"] == "calibration"
        assert [src["path"] for src in core7_doc["sources"]] == ["core7.json"]
        assert "XLK" not in om.HALF_SPREAD_PCT and "XLK" not in om.SKEW
        # Entering proxy_symbols must succeed without colliding with Core 7 measured state.
        with fm.proxy_symbols(models, {"XLK": 0.008, "TLT": 0.03, "EFA": 0.02, "AAPL": 0.005}):
            assert om.HALF_SPREAD_PCT["SPY"] == pytest.approx(0.003)
            assert om.HALF_SPREAD_PCT["XLK"] == pytest.approx(0.009)
            assert om.HALF_SPREAD_PCT["EFA"] == pytest.approx(fm.LIQUID_EQUITY.half_spread_pct)
            # Separate call/put wing slopes apply to both Core 7 and measured proxy symbols.
            assert om.smile_iv(0.2, 100, 110, 0.25, om.SKEW["SPY"]) == pytest.approx(
                om.smile_iv(0.2, 100, 110, 0.25, -0.07)
            )
            assert om.smile_iv(0.2, 100, 90, 0.25, om.SKEW["XLK"]) == pytest.approx(
                om.smile_iv(0.2, 100, 90, 0.25, -0.21)
            )
            assert om.smile_iv(0.2, 100, 110, 0.25, om.SKEW["XLK"]) == pytest.approx(
                om.smile_iv(0.2, 100, 110, 0.25, -0.05)
            )

    # Global options.py state is fully restored (including WingSlope call and put wings).
    assert om.HALF_SPREAD_PCT["SPY"] == saved_spy_spread
    assert om.SKEW["SPY"] == saved_spy_skew
    assert isinstance(om.SKEW["SPY"], om.WingSlope)
    assert om.SKEW["SPY"].call == saved_spy_skew.call
    assert om.MIN_HALF_SPREAD == saved_min
    assert "XLK" not in om.HALF_SPREAD_PCT


def test_applied_core7_model_handles_proxy_only_cost_scale_zero_and_exceptions(forms_run) -> None:
    proxy_only = {
        "sources": [{"path": "etfs.json", "kind": "calibration", "symbols": ["XLK"]}],
        "halfSpread": {"XLK": 0.009},
        "callSlope": {"XLK": -0.05},
        "putSlope": {"XLK": -0.21},
    }
    saved_spy = om.HALF_SPREAD_PCT["SPY"]
    saved_min = om.MIN_HALF_SPREAD
    with pytest.raises(RuntimeError, match="boom"):
        with forms_run.applied_core7_model(proxy_only, 0.0) as core7_doc:
            assert core7_doc is None
            assert om.HALF_SPREAD_PCT["SPY"] == 0.0
            assert om.MIN_HALF_SPREAD == 0.0
            raise RuntimeError("boom")
    assert om.HALF_SPREAD_PCT["SPY"] == saved_spy
    assert om.MIN_HALF_SPREAD == saved_min


def test_quote_source_classification(forms_run) -> None:
    measured = {"SPY", "XLK"}
    assert forms_run.quote_source(("SPY", "XLK"), measured) == "measured"
    assert forms_run.quote_source(("SPY", "EFA"), measured) == "mixed"
    assert forms_run.quote_source(("EFA", "TLT"), measured) == "assumed"


# --------------------------------------------------------------------------- per-name size skips

def test_size_skips_by_symbol_and_markdown_report_high_priced_and_shrinking_skips(forms_run) -> None:
    # Capital = 10_000, maxLossPct = 0.5% -> initial per-trade budget is $50.
    # EXPENSIVE costs $200 -> skipped both times (100%).
    # CHEAP costs $40 -> booked both times (0%).
    # MID costs $49.9 -> booked on day 1 ($50 budget), then after day-1 losses equity shrinks to
    # $9,947.05 (0.5% = $49.74 < $49.90) so day 3 skips (50%).
    priced = [
        _trade(1, "EXPENSIVE", "2026-01-02", "2026-01-05", max_loss=200.0, entry_price=200.0),
        _trade(2, "CHEAP", "2026-01-02", "2026-01-05", max_loss=40.0, entry_price=40.0),
        _trade(3, "MID", "2026-01-02", "2026-01-05", max_loss=49.9, entry_price=49.9),
        _trade(4, "EXPENSIVE", "2026-01-06", "2026-01-07", max_loss=200.0, entry_price=200.0),
        _trade(5, "CHEAP", "2026-01-06", "2026-01-07", max_loss=40.0, entry_price=40.0),
        _trade(6, "MID", "2026-01-06", "2026-01-07", max_loss=49.9, entry_price=49.9),
    ]
    result = run_ledger(priced, capital=10_000.0, dates=["2026-01-02", "2026-01-05", "2026-01-06", "2026-01-07"])
    by_sym = forms_run.size_skips_by_symbol(priced, result)

    assert by_sym == {
        "CHEAP": {"priced": 2, "booked": 2, "skipped": 0, "skipRate": 0.0},
        "EXPENSIVE": {"priced": 2, "booked": 0, "skipped": 2, "skipRate": 1.0},
        "MID": {"priced": 2, "booked": 1, "skipped": 1, "skipRate": 0.5},
    }

    all_skipped_row = {
        "key": "leaders/all-skipped",
        "duplicateOf": None,
        "symbols": ["EXPENSIVE"],
        "iv": "proxy",
        "quoteSource": "measured",
        "pricedTrades": 2,
        "sizeSkips": 2,
        "sizeSkipRate": 1.0,
        "skipsBySymbol": {"EXPENSIVE": {"priced": 2, "booked": 0, "skipped": 2, "skipRate": 1.0}},
        "baselineSharpe": None,
        "checks": [],
        "passesLowerBar": False,
        "stats": {"sharpe": None, "trades": 0},
    }
    rows = [all_skipped_row, {
        "key": "base/leaders",
        "duplicateOf": None,
        "symbols": ["CHEAP", "EXPENSIVE", "MID"],
        "iv": "proxy",
        "quoteSource": "measured",
        "pricedTrades": len(priced),
        "sizeSkips": len(result.skipped),
        "sizeSkipRate": len(result.skipped) / len(priced),
        "skipsBySymbol": by_sym,
        "baselineSharpe": None,
        "checks": [{"pass": True}],
        "passesLowerBar": False,
        "stats": {
            "sharpe": -0.20,
            "oosSharpe": -0.21,
            "deflatedSharpe": 0.0,
            "monteCarlo": {"probabilityOfProfit": 0.0},
            "maxDrawdown": -0.961,
            "cagr": -0.075,
            "trades": len(result.trades),
        },
    }]
    md = forms_run.markdown(rows)
    assert "| `base/leaders` | 3 symbols, proxy IV | measured | -0.20 |" in md
    assert "| 3 | 50.0% |" in md
    assert "| `leaders/all-skipped` | 1 symbols, proxy IV | measured | no trade | | | | | | 0 | 100.0% |" in md
    assert "## Size skips by symbol" in md
    assert "### `base/leaders` (3 of 6 priced skipped, 50.0%)" in md
    assert "| EXPENSIVE | 2 | 0 | 2 | 100.0% |" in md
    assert "| MID | 2 | 1 | 1 | 50.0% |" in md
    assert "| CHEAP |" not in md  # zero skips omitted from the skipped-symbols breakdown
    assert md.index("| EXPENSIVE |") < md.index("| MID |")


# --------------------------------------------------------------------------- end-to-end main()

def test_cli_require_measured_refuses_missing_chain_flag(forms_run, monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setattr(sys, "argv", [
        "run.py", "--data", str(tmp_path), "--out", str(tmp_path / "out.json"),
        "--capital", "100000", "--require-measured",
    ])
    with pytest.raises(SystemExit, match="--require-measured needs at least one --chain file"):
        forms_run.main()


def test_main_end_to_end_measured_quotes_and_per_name_skips(forms_run, monkeypatch, tmp_path: Path) -> None:
    dates = tuple(trading_days("2025-01-02", 260))
    core_bars = {sym: _bars(sym, dates, start_price=100.0) for sym in qi.CORE7}
    series = {
        idx: dict.fromkeys(dates, 20.0)
        for idx in ("VIX", "VIX3M", "VXN", "VXD", "RVX", "GVZ", "OVX", "VXSLV")
    }
    series["IRX"] = dict.fromkeys(dates, 4.0)
    dataset = SimpleNamespace(calendar=dates, bars=core_bars, series=series)
    fake_data = SimpleNamespace(dataset=dataset, manifest="sha-test", facts={})

    # Two leader stocks: CHEAP fits 0.5% of $10,000 ($50 budget); EXPENSIVE ($1,200/sh) skips by size.
    stock_bars = {
        "CHEAP": _bars("CHEAP", dates, start_price=30.0, step=0.02),
        "EXPENSIVE": _bars("EXPENSIVE", dates, start_price=1200.0, step=0.5),
    }
    forms_tuple = (
        fm.Form("base/leaders", "base/leaders", "Always on (2 symbols)", "baseline", ("CHEAP", "EXPENSIVE"),
                fm.always_on, None, "Always on.", {1: ({**qi.MONTHLY_CALL, "maxLossPct": 0.5},)}),
    )

    # Full calibration file covering Core 7 + CHEAP + EXPENSIVE.
    all_syms = (*qi.CORE7, "CHEAP", "EXPENSIVE")
    cal_path = _write_json(tmp_path / "cal.json", {
        "schema": 1,
        "ready": True,
        "daysMin": 20,
        "minDays": 20,
        "proposed": {
            "halfSpread": {sym: 0.006 for sym in all_syms},
            "callSlope": {sym: -0.05 for sym in all_syms},
            "putSlope": {sym: -0.20 for sym in all_syms},
        },
    })
    partial_cal_path = _write_json(tmp_path / "partial.json", {
        "schema": 1,
        "ready": True,
        "daysMin": 20,
        "minDays": 20,
        "proposed": {
            "halfSpread": {sym: 0.006 for sym in qi.CORE7},
            "callSlope": {sym: -0.05 for sym in qi.CORE7},
            "putSlope": {sym: -0.20 for sym in qi.CORE7},
        },
    })

    monkeypatch.setattr(forms_run.universe, "SP100", ["CHEAP", "EXPENSIVE"])
    monkeypatch.setattr(forms_run.study, "load_study_data", lambda _root: fake_data)
    monkeypatch.setattr(forms_run.study, "provenance", lambda *_args, **_kw: {"engine": "nautilus-fake"})
    monkeypatch.setattr(forms_run, "load_extra", lambda _root, syms, **_kw: {s: stock_bars[s] for s in syms if s in stock_bars})
    monkeypatch.setattr(forms_run, "load_splits", lambda _root, _sym: {})
    monkeypatch.setattr(forms_run.fl, "study_forms", lambda _leaders: forms_tuple)
    monkeypatch.setattr(forms_run, "prior_trials", lambda *_args, **_kw: {"family:a": 0.01, "family:b": 0.02})
    monkeypatch.setattr(
        forms_run.base,
        "nautilus_run",
        lambda trades, capital, run_dates: (run_ledger(trades, capital, dates=run_dates), 0.0, "fake-ledger"),
    )

    # 1. --require-measured fails cleanly when non-Core-7 symbols are missing.
    out_json = tmp_path / "results.json"
    monkeypatch.setattr(sys, "argv", [
        "run.py", "--data", str(tmp_path), "--out", str(out_json),
        "--capital", "10000", "--chain", str(partial_cal_path), "--require-measured",
    ])
    with pytest.raises(SystemExit, match="Missing measured quotes for 2 symbol"):
        forms_run.main()

    # 2. Full measured run succeeds, writes JSON + Markdown, and reports skipsBySymbol accurately.
    monkeypatch.setattr(sys, "argv", [
        "run.py", "--data", str(tmp_path), "--out", str(out_json),
        "--capital", "50000", "--chain", str(cal_path), "--require-measured",
    ])
    forms_run.main()

    doc = json.loads(out_json.read_text(encoding="utf-8"))
    md = out_json.with_suffix(".md").read_text(encoding="utf-8")
    assert doc["engine"] == "fake-ledger"
    assert doc["measuredCore7"] is not None and set(doc["measuredCore7"]["halfSpread"]) == set(qi.CORE7)
    assert doc["measuredQuotes"]["requireMeasured"] is True
    assert doc["measuredQuotes"]["assumedSymbols"] == []
    assert doc["proxy"]["measuredSymbols"] == ["CHEAP", "EXPENSIVE"]
    assert doc["proxy"]["models"]["CHEAP"]["measured"] is True
    assert doc["proxy"]["models"]["CHEAP"]["callSkew"] == pytest.approx(-0.05)

    baseline = doc["baselines"][0]
    assert baseline["key"] == "base/leaders"
    assert baseline["quoteSource"] == "measured"
    assert baseline["sizeSkips"] > 0
    assert baseline["skipsBySymbol"]["EXPENSIVE"]["skipped"] == baseline["skipsBySymbol"]["EXPENSIVE"]["priced"]
    assert baseline["skipsBySymbol"]["EXPENSIVE"]["skipRate"] == pytest.approx(1.0)
    assert baseline["skipsBySymbol"]["CHEAP"]["booked"] > 0
    assert "## Size skips by symbol" in md
    assert "| EXPENSIVE |" in md

    # 3. run_intraday.prior_trials accepts this measured daily result with has_measured_core7=True and refuses False.
    isolated = ("options_forms_intraday_mod", "options_forms_daily", "funded_pie", "sensitivity", "universe", "run")
    saved_path = list(sys.path)
    saved_modules = {name: sys.modules.pop(name, None) for name in isolated}
    try:
        spec = importlib.util.spec_from_file_location("options_forms_intraday_mod", INTRADAY_SCRIPT)
        assert spec is not None and spec.loader is not None
        intraday = importlib.util.module_from_spec(spec)
        sys.modules["options_forms_intraday_mod"] = intraday
        spec.loader.exec_module(intraday)
        assert forms_run.returns_sidecar_path(out_json).is_file()
        loaded_prior = intraday.prior_trials(out_json, 1.0, True)
        assert loaded_prior["count"] == doc["trials"]["count"]
        assert loaded_prior["effectiveTrials"] == doc["trials"]["effectiveTrials"]
        with pytest.raises(SystemExit, match="another option model"):
            intraday.prior_trials(out_json, 1.0, False)
    finally:
        sys.path[:] = saved_path
        for name, mod in saved_modules.items():
            sys.modules.pop(name, None)
            if mod is not None:
                sys.modules[name] = mod


def test_load_measured_quotes_and_build_proxy_models_support_partial_wing_entries(forms_run, tmp_path: Path) -> None:
    cal = tmp_path / "cal-partial.json"
    cal.write_text(json.dumps({
        "schema": 1, "ready": False, "daysMin": 0, "minDays": 20,
        "proposed": {
            "halfSpread": {"XLK": 0.095},
            "callSlope": {"XLK": -0.176},
            "putSlope": {"XLK": -0.177},
        },
        "partial": {
            "DBC": {"halfSpreadDays": 3, "halfSpread": 0.2216, "callSlopeDays": 2, "callSlope": -0.249, "putSlopeDays": 0, "putSlope": None},
            "CORN": {"halfSpreadDays": 3, "halfSpread": 0.5269, "callSlopeDays": 0, "callSlope": None, "putSlopeDays": 0, "putSlope": None},
            "F": {"halfSpreadDays": 3, "halfSpread": 0.0612, "callSlopeDays": 2, "callSlope": -0.029, "putSlopeDays": 1, "putSlope": -0.056},
            # Duplicate already in proposed must not overwrite proposed.
            "XLK": {"halfSpreadDays": 1, "halfSpread": 0.99, "callSlopeDays": 0, "callSlope": None, "putSlopeDays": 0, "putSlope": None},
        },
    }), encoding="utf-8")

    loaded = forms_run.load_measured_quotes([cal])
    assert loaded["halfSpread"] == {"CORN": 0.5269, "DBC": 0.2216, "F": 0.0612, "XLK": 0.095}
    assert loaded["callSlope"]["DBC"] == pytest.approx(-0.249)
    assert loaded["putSlope"]["DBC"] is None
    assert loaded["callSlope"]["CORN"] is None and loaded["putSlope"]["CORN"] is None
    assert loaded["callSlope"]["F"] == pytest.approx(-0.029) and loaded["putSlope"]["F"] == pytest.approx(-0.056)
    assert loaded["sources"][0]["partialSymbols"] == ["CORN", "DBC", "F"]

    # Later file with complete proposed overrides earlier partial entry cleanly.
    override = tmp_path / "override.json"
    override.write_text(json.dumps({
        "schema": 1, "ready": True, "daysMin": 20, "minDays": 20,
        "proposed": {"halfSpread": {"DBC": 0.18}, "callSlope": {"DBC": -0.20}, "putSlope": {"DBC": -0.10}},
    }), encoding="utf-8")
    merged = forms_run.load_measured_quotes([cal, override])
    assert merged["halfSpread"]["DBC"] == pytest.approx(0.18)
    assert merged["putSlope"]["DBC"] == pytest.approx(-0.10)

    # Reversed order: a later partial entry must NOT downgrade an earlier complete proposed entry.
    preserved = forms_run.load_measured_quotes([override, cal])
    assert preserved["halfSpread"]["DBC"] == pytest.approx(0.18)
    assert preserved["callSlope"]["DBC"] == pytest.approx(-0.20)
    assert preserved["putSlope"]["DBC"] == pytest.approx(-0.10)
    assert "DBC" not in preserved["sources"][1].get("partialSymbols", [])
    assert preserved["sources"][1]["partialSymbols"] == ["CORN", "F"]

    # Proxy models use measured half-spread + measured wing slope + baseline fallback for unmeasured wings.
    models, measured_syms, assumed_syms = forms_run.build_proxy_models(
        ("XLK", "DBC", "CORN", "F", "FXE"),
        {"F": []},
        cost_scale=1.0,
        measured=loaded,
    )
    assert measured_syms == ["CORN", "DBC", "F", "XLK"]
    assert assumed_syms == ["FXE"]
    assert models["DBC"].half_spread_pct == pytest.approx(0.2216)
    assert models["DBC"].call_skew == pytest.approx(-0.249)
    assert models["DBC"].skew == pytest.approx(fm.PROXY_MODELS["DBC"].skew)
    assert models["CORN"].half_spread_pct == pytest.approx(0.5269)
    assert models["CORN"].skew == pytest.approx(fm.PROXY_MODELS["CORN"].skew)
    assert models["CORN"].call_skew == pytest.approx(fm.PROXY_MODELS["CORN"].skew)
    assert models["F"].half_spread_pct == pytest.approx(0.0612)
    assert models["F"].skew == pytest.approx(-0.056)
    assert models["F"].call_skew == pytest.approx(-0.029)

    # Bad partial halfSpread is rejected.
    bad = tmp_path / "bad-partial.json"
    bad.write_text(json.dumps({
        "proposed": {"halfSpread": {}, "callSlope": {}, "putSlope": {}},
        "partial": {"DBC": {"halfSpread": -0.1, "callSlope": None, "putSlope": None}},
    }), encoding="utf-8")
    with pytest.raises(ValueError, match="must not be negative"):
        forms_run.load_measured_quotes([bad])


def test_intraday_load_prior_returns_sidecar_and_missing(tmp_path: Path) -> None:
    import gzip

    isolated = ("options_forms_intraday_mod", "options_forms_daily", "funded_pie", "sensitivity", "universe", "run")
    saved_path = list(sys.path)
    saved_modules = {name: sys.modules.pop(name, None) for name in isolated}
    try:
        spec = importlib.util.spec_from_file_location("options_forms_intraday_mod", INTRADAY_SCRIPT)
        assert spec is not None and spec.loader is not None
        intraday = importlib.util.module_from_spec(spec)
        sys.modules["options_forms_intraday_mod"] = intraday
        spec.loader.exec_module(intraday)

        prior = tmp_path / "results.json"
        prior.write_text(json.dumps({
            "costScale": 1.0, "measuredCore7": None,
            "trials": {"count": 10, "dailySharpeVariance": 0.001, "dailySharpes": None, "effectiveTrials": 4.5},
        }), encoding="utf-8")
        assert intraday.load_prior_returns(prior, None) is None
        sidecar = intraday.daily.returns_sidecar_path(prior)
        payload = {"family:S0": {"2024-01-02": 0.01, "2024-01-03": -0.005}}
        with gzip.open(sidecar, "wt", encoding="utf-8") as handle:
            json.dump(payload, handle)
        assert intraday.load_prior_returns(prior, None) == payload
        with pytest.raises(SystemExit, match="Missing --prior-returns"):
            intraday.load_prior_returns(prior, tmp_path / "missing.json.gz")
        # Plain uncompressed JSON file and non-dict payload rejection.
        plain = tmp_path / "plain.json"
        plain.write_text(json.dumps(payload), encoding="utf-8")
        assert intraday.load_prior_returns(prior, plain) == payload
        bad_json = tmp_path / "bad.json"
        bad_json.write_text(json.dumps([1, 2, 3]), encoding="utf-8")
        with pytest.raises(SystemExit, match="Invalid prior returns payload"):
            intraday.load_prior_returns(prior, bad_json)
        # resolve_effective_trials covers joint_correlations, empty prior_returns guard, additive_bound, and raw_trials.
        dates = [f"2024-01-{day:02d}" for day in range(1, 31)]
        s1 = {d: (0.01 if i % 2 == 0 else -0.005) for i, d in enumerate(dates)}
        s2 = {d: (0.02 if i % 3 == 0 else -0.01) for i, d in enumerate(dates)}
        n_eff_j, src_j, est_j = intraday.resolve_effective_trials({"prior:a": s1}, {"form:b": s2}, 4.5, 10)
        assert src_j == "joint_correlations" and est_j is not None and n_eff_j is not None
        # Empty prior_returns dict falls back to additive_bound rather than extrapolating intraday-only streams.
        n_eff_a, src_a, est_a = intraday.resolve_effective_trials({}, {"form:b": s1, "form:c": s1}, 4.5, 10)
        assert src_a == "additive_bound" and est_a is None and n_eff_a == pytest.approx(5.5)
        n_eff_r, src_r, est_r = intraday.resolve_effective_trials(None, {"form:b": s1}, None, 10)
        assert (n_eff_r, src_r, est_r) == (None, "raw_trials", None)
    finally:
        sys.path[:] = saved_path
        for name, mod in saved_modules.items():
            sys.modules.pop(name, None)
            if mod is not None:
                sys.modules[name] = mod
