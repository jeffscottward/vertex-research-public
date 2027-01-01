"""Tests of research/backtests/quantconnect-compare/run.py without LEAN and without NautilusTrader."""
from __future__ import annotations

import csv
import importlib.util
import json
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace

import pytest

SCRIPT = Path(__file__).resolve().parents[3] / "research/backtests/quantconnect-compare/run.py"
LOG = """2026-11-10 16:00:00 T 931124,46.2812,931126,46.5938,1.000000,0.05;940105,100.0000,940110,90.0000,1.0,0.1
2026-11-10 16:00:00 S trades=2
2026-11-10 16:00:00 S cagr=0.02
2026-11-10 16:00:00 S sharpe=0.5
2026-11-10 16:00:00 S maxDrawdown=-0.1
2026-11-10 16:00:00 S totalReturn=0.3
"""
EQUAL = {"cagr": 0.0, "sharpe": 0.0, "maxDrawdown": 0.0}


@pytest.fixture(scope="module")
def run() -> ModuleType:
    spec = importlib.util.spec_from_file_location("quantconnect_compare_run", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_prices_survive_the_lean_zip(run: ModuleType, tmp_path: Path) -> None:
    rows = [{"date": "1993-01-29", "open": "43.9688", "high": "44.0", "low": "43.75", "close": "43.9375"},
            {"date": "2026-11-10", "open": "700.01", "high": "701", "low": "699", "close": "700.5"}]
    run.write_lean_zip(tmp_path / "a/spy.zip", rows)
    back = run.read_lean_zip(tmp_path / "a/spy.zip")
    assert [row["date"] for row in back] == ["1993-01-29", "2026-11-10"]
    assert [[float(row[f]) for f in run.FIELDS] for row in back] == [[float(row[f]) for f in run.FIELDS] for row in rows]


def test_freeze_keeps_five_columns_and_read_cuts_the_window(run: ModuleType, tmp_path: Path) -> None:
    rows = [{"date": day, "open": "1.00005", "high": "2", "low": "1", "close": "1.5", "adj_close": "9"}
            for day in ("2000-01-03", "2000-01-04", "2000-01-05")]
    first = run.write_prices(tmp_path / "p.csv", rows)
    assert first == run.write_prices(tmp_path / "q.csv", rows)
    with (tmp_path / "p.csv").open() as handle:
        assert next(csv.reader(handle)) == ["date", "open", "high", "low", "close"]
    assert [r["date"] for r in run.read_prices(tmp_path / "p.csv", "2000-01-04", "2000-01-04")] == ["2000-01-04"]


def test_lean_log(run: ModuleType) -> None:
    trades, totals = run.parse_lean_log(LOG)
    assert trades[0][:4] == ("1993-11-24", 46.2812, "1993-11-26", 46.5938)
    assert trades[1].result == pytest.approx(0.9 * 0.9995 / 1.0005 - 1)
    assert totals["cagr"] == "0.02"
    assert run.parse_lean_log(LOG, "spend")[0][1].result == pytest.approx(0.9 * 0.9995**2 - 1, abs=1e-12)


@pytest.mark.parametrize("text", ["", LOG.replace("trades=2", "trades=3"), LOG.split("\n", 1)[1]])
def test_incomplete_lean_log_is_refused(run: ModuleType, text: str) -> None:
    with pytest.raises(ValueError, match="not complete"):
        run.parse_lean_log(text)


def test_compare_lists_every_difference(run: ModuleType) -> None:
    def trade(entry: str, leave: str = "2000-02-01", result: float = 0.01):
        return run.Trade(entry, 10.0, leave, 11.0, result)

    found = run.compare_trades([trade("2000-01-01"), trade("2000-01-02"), trade("2000-01-03")],
                               [trade("2000-01-01", result=0.02), trade("2000-01-02", "2000-03-01"), trade("2000-01-04")])
    assert found["matched"] == 2
    assert (found["onlyLeft"], found["onlyRight"], found["exitDiffers"]) == (["2000-01-03"], ["2000-01-04"], ["2000-01-02"])
    assert found["resultGap"] == pytest.approx(0.01)
    assert not run.agrees(found, EQUAL)


@pytest.mark.parametrize(("trade_gap", "total_gap", "expected"), [
    (0.9e-6, 0.9e-5, True), (1.1e-6, 0.0, False), (0.0, 1.1e-5, False), (0.0, -1.1e-5, False)])
def test_limits(run: ModuleType, trade_gap: float, total_gap: float, expected: bool) -> None:
    trades = {"matched": 1, "onlyLeft": [], "onlyRight": [], "exitDiffers": [], "resultGap": trade_gap}
    assert run.agrees(trades, {**EQUAL, "sharpe": total_gap}) is expected


def test_no_trades_is_no_agreement(run: ModuleType) -> None:
    assert not run.agrees(run.compare_trades([], []), EQUAL)


def test_wrong_lean_fee_is_refused(run: ModuleType) -> None:
    with pytest.raises(ValueError, match="LEAN charged 0.10 dollars for the trade of 1993-11-24"):
        run.parse_lean_log(LOG.replace(",0.05;", ",0.10;"))


def prepare(run: ModuleType, work: Path, bad_case: str = "") -> None:
    """Equal results of both engines for every case; `bad_case` gets another exit date in LEAN."""
    _, totals = run.parse_lean_log(LOG)
    stats = {key: float(totals[key]) for key in run.TOTALS} | {"trades": 2}
    for name, case in run.CASES.items():
        trades, _ = run.parse_lean_log(LOG, case.lean_cost)
        prices = work / f"prices/{case.prices}.csv"
        prices.parent.mkdir(exist_ok=True)
        prices.write_text(case.prices)
        folder = work / "results" / name
        (folder / "lean").mkdir(parents=True)
        (folder / "vertex.json").write_text(json.dumps({"trades": trades, "stats": stats,
                                                        "pricesSha256": run.sha256(prices)}))
        (folder / "lean/TripleRsi-log.txt").write_text(LOG.replace("931126", "931129" if name == bad_case else "931126"))
        (folder / "lean/prices.sha256").write_text(run.sha256(prices))


@pytest.mark.parametrize(("bad_case", "code"), [("", 0), ("engine", 0), ("engine-same-cost", 1)])
def test_only_the_same_cost_case_decides_the_exit_code(
        run: ModuleType, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, bad_case: str, code: int) -> None:
    prepare(run, tmp_path, bad_case)
    monkeypatch.setattr(sys, "argv", ["run.py", "compare", "--work", str(tmp_path)])
    assert run.main() == code
    report = json.loads((tmp_path / "compare.json").read_text())
    assert {name for name in run.CASES if not report[name]["agrees"]} == ({bad_case} - {""})


def test_results_of_other_prices_are_refused(run: ModuleType, tmp_path: Path) -> None:
    prepare(run, tmp_path)
    (tmp_path / "prices/sample.csv").write_text("new")
    with pytest.raises(SystemExit, match="qc-sample: the results are from other prices"):
        run.compare(tmp_path)


def test_a_failed_lean_run_leaves_no_old_results(
        run: ModuleType, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    prepare(run, tmp_path)
    monkeypatch.setattr(run.subprocess, "run", lambda *_, **__: SimpleNamespace(returncode=1, stdout="", stderr="no"))
    with pytest.raises(SystemExit, match="engine: LEAN failed with exit code 1"):
        run.run_lean(tmp_path)
    assert not list(tmp_path.glob("results/*/lean/TripleRsi-log.txt"))


def test_launcher_config_stays_in_the_work_folder(run: ModuleType, tmp_path: Path) -> None:
    config = run.launcher_config(tmp_path, "engine", run.CASES["engine"])
    assert config["live-mode"] is False and config["environment"] == "backtesting"
    assert config["parameters"]["cost"] == "value"
    same_cost = run.launcher_config(tmp_path, "x", run.CASES["engine-same-cost"])
    assert same_cost["parameters"]["cost"] == "spend"
    for key in ("algorithm-location", "data-folder", "results-destination-folder", "object-store-root"):
        assert config[key].startswith(str(tmp_path))
