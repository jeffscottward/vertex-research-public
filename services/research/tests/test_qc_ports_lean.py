"""qc-ports: external-process QuantConnect Lean parity runner tests (research only).

Base CI tests exercise the real OS subprocess boundary (`subprocess.run`) against a
deterministic fake external Lean launcher script (no C#/.NET binary or network required).
When `VERTEX_REQUIRE_LEAN=1` is set on a host with a pinned QuantConnect Lean runtime
configured via `VERTEX_LEAN_CMD`, the opt-in live parity test runs against it directly.
"""
from __future__ import annotations

import ast
import csv
import hashlib
import json
import os
import stat
import sys
import textwrap
from dataclasses import replace
from pathlib import Path

import pytest

from backtesting.ports import ContractRejected, PortUnavailable, PublicBoundary, ResourceBudget
from nautilus_backtest.bars import InputError
from strategies.qc_ports import lean_runner, nautilus_runner
from strategies.qc_ports.book import PricedTrade, SignalEvent, build_book
from strategies.qc_ports.ledger import LedgerResult, run_ledger
from tests.qc_ports_synthetic import market
from tests.test_qc_ports_ledger import D, hand_book, trade

REL_TOL = 1e-6

pytestmark = pytest.mark.filterwarnings("ignore:The 'generic' unit for NumPy timedelta:DeprecationWarning")


# --------------------------------------------------------------------------- fake external Lean process

_FAKE_LEAN_SCRIPT = textwrap.dedent(
    """\
    import csv
    import json
    import math
    import os
    import sys
    import time
    from pathlib import Path

    def _contracts_for(equity, cash, max_loss_pct, max_loss, cash_need):
        if max_loss_pct > 2.0:
            raise ValueError("maxLossPct above 2")
        if equity <= 0 or cash <= 0 or max_loss <= 0 or cash_need <= 0:
            return 0
        by_risk = math.floor(equity * (max_loss_pct / 100.0) / max_loss)
        by_cash = math.floor(cash / cash_need)
        return max(0, min(by_risk, by_cash))

    def main(argv):
        behavior = os.environ.get("FAKE_LEAN_BEHAVIOR", "ok")
        version = os.environ.get("FAKE_LEAN_VERSION", "2.5.0.0")
        env_dump = os.environ.get("FAKE_LEAN_ENV_DUMP")
        if env_dump:
            Path(env_dump).write_text(json.dumps(dict(os.environ)), encoding="utf-8")

        if "--version" in argv:
            if behavior == "version-fail":
                sys.stderr.write("launcher error\\n")
                return 2
            sys.stdout.write(f"QuantConnect Lean {version}\\n")
            return 0

        if "--config" not in argv:
            sys.stderr.write("missing --config\\n")
            return 2

        cfg_path = Path(argv[argv.index("--config") + 1])
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        if cfg.get("environment") != "backtesting" or cfg.get("live-mode") is not False:
            sys.stderr.write("refused non-backtesting config\\n")
            return 3

        if behavior == "exit-error":
            sys.stderr.write("simulated lean crash\\n")
            return 17
        if behavior == "timeout":
            time.sleep(5)
            return 0

        data_dir = Path(cfg["data-folder"]) / "custom" / "qc_ports"
        res_dir = Path(cfg["results-destination-folder"])
        res_dir.mkdir(parents=True, exist_ok=True)
        capital = float(cfg["parameters"]["capital"])

        if behavior == "missing-results":
            return 0
        if behavior == "symlink-escape":
            outside = cfg_path.parent / "outside.txt"
            outside.write_text("escape\\n", encoding="utf-8")
            (res_dir / "meta.csv").symlink_to(outside)
            return 0
        if behavior == "oversized-output":
            (res_dir / "meta.csv").write_text("x" * 4096, encoding="utf-8")
            return 0
        if behavior == "noisy-stdout":
            sys.stdout.write("y" * 4096)
            return 0

        with (data_dir / "timeline.csv").open("r", encoding="utf-8", newline="") as f:
            days = [row["bar_key"] for row in csv.DictReader(f)]

        schedule = []
        with (data_dir / "schedule.csv").open("r", encoding="utf-8", newline="") as f:
            for row in csv.DictReader(f):
                schedule.append({
                    "trade_id": int(row["trade_id"]),
                    "slot": row["slot"],
                    "symbol": row["symbol"],
                    "structure": row["structure"],
                    "expiry": row["expiry"],
                    "far_expiry": row["far_expiry"] or None,
                    "long_strike": float(row["long_strike"]),
                    "short_strike": float(row["short_strike"]),
                    "width": float(row["width"]),
                    "entry_date": row["entry_date"],
                    "exit_date": row["exit_date"],
                    "entry_price": float(row["entry_price"]),
                    "exit_price": float(row["exit_price"]),
                    "entry_fee": float(row["entry_fee"]),
                    "exit_fee": float(row["exit_fee"]),
                    "max_loss": float(row["max_loss"]),
                    "max_loss_pct": float(row["max_loss_pct"]),
                    "exit_reason": row["exit_reason"],
                })

        slot_marks = {}
        slots_dir = data_dir / "slots"
        if slots_dir.exists():
            for csv_file in sorted(slots_dir.glob("*.csv")):
                slot_name = csv_file.stem
                marks = {}
                with csv_file.open("r", encoding="utf-8", newline="") as f:
                    for row in csv.DictReader(f):
                        marks[row["bar_key"]] = float(row["close"])
                slot_marks[slot_name] = marks

        entering = {}
        for item in sorted(schedule, key=lambda t: t["trade_id"]):
            entering.setdefault(item["entry_date"], []).append(item)

        cash = round(capital, 2)
        held = {}
        last_mark = {}
        equity_rows = []
        trade_rows = []
        skipped_rows = []

        def value_open(day):
            total = 0.0
            for tid, (t, contracts, _) in held.items():
                slot_map = slot_marks.get(t["slot"], {})
                if day in slot_map:
                    last_mark[tid] = slot_map[day]
                total += contracts * last_mark[tid]
            return total

        for day in days:
            for tid in [k for k, (t, _, _) in held.items() if t["exit_date"] == day]:
                t, contracts, entry_fee = held.pop(tid)
                exit_px = slot_marks[t["slot"]][day]
                exit_fee = round(contracts * t["exit_fee"], 2)
                cash = round(cash + contracts * exit_px - exit_fee, 2)
                pnl = round(contracts * (exit_px - t["entry_price"]) - entry_fee - exit_fee, 2)
                ror = pnl / (contracts * t["max_loss"])
                trade_rows.append({
                    "id": t["trade_id"],
                    "symbol": t["symbol"],
                    "structure": t["structure"],
                    "expiry": t["expiry"],
                    "farExpiry": t["far_expiry"] or "",
                    "longStrike": t["long_strike"],
                    "shortStrike": t["short_strike"],
                    "entryDate": t["entry_date"],
                    "exitDate": t["exit_date"],
                    "contracts": contracts,
                    "entryPrice": t["entry_price"],
                    "exitPrice": exit_px,
                    "entryFee": entry_fee,
                    "exitFee": exit_fee,
                    "pnl": pnl,
                    "returnOnRisk": ror,
                    "exitReason": t["exit_reason"],
                })
            sizing = round(cash + value_open(day), 2)
            for t in entering.get(day, ()):
                entry_px = slot_marks[t["slot"]][day]
                contracts = _contracts_for(sizing, cash, t["max_loss_pct"], t["max_loss"],
                                           entry_px + t["entry_fee"])
                if contracts == 0:
                    skipped_rows.append({
                        "id": t["trade_id"],
                        "symbol": t["symbol"],
                        "entryDate": day,
                        "reason": "size",
                    })
                    continue
                entry_fee = round(contracts * t["entry_fee"], 2)
                cash = round(cash - contracts * entry_px - entry_fee, 2)
                held[t["trade_id"]] = (t, contracts, entry_fee)
                last_mark[t["trade_id"]] = entry_px
            eq = cash + value_open(day)
            if behavior == "drift":
                eq = eq * 1.01
            equity_rows.append({"bar_key": day, "equity": eq, "open_positions": len(held)})

        if behavior == "missing-day" and equity_rows:
            equity_rows.pop()
        if behavior == "nan-equity" and equity_rows:
            equity_rows[0]["equity"] = "nan"

        open_remaining = 1 if behavior == "open-remaining" else len(held)
        unfilled = 2 if behavior == "unfilled-orders" else 0
        status = "error" if behavior == "status-error" else "ok"

        with (res_dir / "meta.csv").open("w", encoding="utf-8", newline="") as f:
            w = csv.DictWriter(f, fieldnames=["key", "value"])
            w.writeheader()
            for k, v in (
                ("status", status),
                ("engine_version", version),
                ("capital", repr(capital)),
                ("open_remaining", str(open_remaining)),
                ("unfilled_orders", str(unfilled)),
            ):
                w.writerow({"key": k, "value": v})

        with (res_dir / "equity.csv").open("w", encoding="utf-8", newline="") as f:
            w = csv.DictWriter(f, fieldnames=["bar_key", "equity", "open_positions"])
            w.writeheader()
            w.writerows(equity_rows)

        trade_fields = [
            "id", "symbol", "structure", "expiry", "farExpiry", "longStrike", "shortStrike",
            "entryDate", "exitDate", "contracts", "entryPrice", "exitPrice", "entryFee",
            "exitFee", "pnl", "returnOnRisk", "exitReason",
        ]
        with (res_dir / "trades.csv").open("w", encoding="utf-8", newline="") as f:
            w = csv.DictWriter(f, fieldnames=trade_fields)
            w.writeheader()
            w.writerows(trade_rows)

        with (res_dir / "skipped.csv").open("w", encoding="utf-8", newline="") as f:
            w = csv.DictWriter(f, fieldnames=["id", "symbol", "entryDate", "reason"])
            w.writeheader()
            w.writerows(skipped_rows)

        return 0

    if __name__ == "__main__":
        raise SystemExit(main(sys.argv[1:]))
    """
)


def _make_fake_lean(tmp_path: Path, *, behavior: str = "ok", version: str = "2.5.0.0",
                    env_dump: Path | None = None, name: str = "fake_lean") -> tuple[str, ...]:
    """Create a real executable wrapper script that invokes the fake Lean engine as a subprocess."""
    script = tmp_path / f"{name}.py"
    script.write_text(_FAKE_LEAN_SCRIPT, encoding="utf-8")
    wrapper = tmp_path / f"{name}.sh"
    env_lines = [
        f'export FAKE_LEAN_BEHAVIOR="{behavior}"',
        f'export FAKE_LEAN_VERSION="{version}"',
    ]
    if env_dump is not None:
        env_lines.append(f'export FAKE_LEAN_ENV_DUMP="{env_dump}"')
    wrapper.write_text(
        "#!/bin/sh\n" + "\n".join(env_lines) + f'\nexec "{sys.executable}" "{script}" "$@"\n',
        encoding="utf-8",
    )
    wrapper.chmod(wrapper.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return (str(wrapper),)


def _config(tmp_path: Path, **kwargs) -> lean_runner.LeanConfig:
    budget = kwargs.pop("budget", ResourceBudget())
    max_output_bytes = kwargs.pop("max_output_bytes", lean_runner.DEFAULT_MAX_OUTPUT_BYTES)
    expected_version = kwargs.pop("expected_version", lean_runner.DEFAULT_LEAN_PIN)
    cmd = _make_fake_lean(tmp_path, **kwargs)
    return lean_runner.LeanConfig(
        command=cmd,
        expected_version=expected_version,
        budget=budget,
        max_output_bytes=max_output_bytes,
    )


def _walk(seed: int, size: int, start: float) -> list[float]:
    import random

    rng = random.Random(seed)
    closes = [start]
    for _ in range(size - 1):
        closes.append(round(closes[-1] * (1 + rng.uniform(-0.025, 0.028)), 4))
    return closes


# --------------------------------------------------------------------------- parity tests

def test_hand_book_matches_ledger_and_hand_values(tmp_path):
    cfg = _config(tmp_path)
    ledger = run_ledger(hand_book(), 100_000.0, dates=D)
    engine = lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg)
    assert engine.engine == "quantconnect-lean-2.5.0.0"
    comp = lean_runner.compare_results(ledger, engine)
    assert comp.passed is True
    assert comp.max_equity_rel_gap <= REL_TOL
    assert comp.max_pnl_rel_gap <= REL_TOL
    assert comp.dates_match and comp.positions_match and comp.trades_match and comp.skipped_match
    assert engine.equity == pytest.approx(
        (99_962.0, 100_912.0, 101_766.0, 100_989.12, 99_819.12, 99_819.12), rel=0, abs=1e-6)
    assert [(t["id"], t["contracts"]) for t in engine.trades] == [(1, 19), (3, 39)]


@pytest.mark.parametrize("structure,extra", [
    ("callDebitVertical", {"profitTakePct": 50, "exitDte": 7}),
    ("putDebitVertical", {"profitTakePct": 40, "exitDte": 5}),
    ("putCreditVertical", {"profitTakePct": 50, "exitDte": 7}),
    ("callCreditVertical", {"profitTakePct": 50}),
])
def test_synthetic_vertical_books_match_ledger(tmp_path, structure, extra):
    markets = {
        "SPY": market(_walk(11, 220, 400.0), symbol="SPY", ivs=[18.0 + (i % 7) for i in range(220)]),
        "QQQ": market(_walk(29, 220, 320.0), symbol="QQQ", ivs=[22.0 + (i % 9) for i in range(220)], rate=0.045),
    }
    events = [SignalEvent("SPY", i, i + 25 if i + 25 < 219 else None) for i in range(5, 190, 20)]
    events += [SignalEvent("QQQ", i, None) for i in range(12, 190, 25)]
    options = {"structure": structure, "dte": {"target": 45, "min": 30}, "widthSigma": 0.5,
               "maxLossPct": 2, **extra}
    book = build_book(events, options, markets)
    assert len(book.trades) >= 10
    ledger = run_ledger(book.trades, dates=markets["SPY"].dates)
    engine = lean_runner.run_lean(book.trades, dates=markets["SPY"].dates, config=_config(tmp_path))
    comp = lean_runner.compare_results(ledger, engine)
    assert comp.passed is True, comp.reasons


@pytest.mark.parametrize("structure", ["callCalendar", "putCalendar"])
def test_synthetic_calendar_books_preserve_far_expiry_and_match(tmp_path, structure):
    size = 220
    spy = market(_walk(37, size, 420.0), rate=0.03, ivs=[18.0 + (i % 7) for i in range(size)])
    spy = replace(spy, iv_term=(
        ("VIX3M", tuple(24.0 + (i % 7) for i in range(size))),
        ("VIX6M", tuple(25.0 + (i % 5) for i in range(size))),
    ))
    events = [SignalEvent("SPY", i, i + 20 if i + 20 < size - 1 else None) for i in range(5, 180, 20)]
    options = {"structure": structure, "dte": {"target": 30, "min": 21},
               "farDte": {"target": 60, "min": 45}, "profitTakePct": 25,
               "exitDte": 5, "maxLossPct": 2}
    book = build_book(events, options, {"SPY": spy})
    assert len(book.trades) >= 5
    ledger = run_ledger(book.trades, dates=spy.dates)
    engine = lean_runner.run_lean(book.trades, dates=spy.dates, config=_config(tmp_path))
    comp = lean_runner.compare_results(ledger, engine)
    assert comp.passed is True, comp.reasons
    assert all("farExpiry" in rec for rec in engine.trades)


def test_intraday_bar_times_match_ledger(tmp_path):
    from strategies.qc_ports.calendar import is_bar_time
    from tests.qc_ports_synthetic import intraday_market

    markets = {"SPY": intraday_market(_walk(43, 120, 400.0), 15, symbol="SPY", iv=20.0)}
    assert all(is_bar_time(k) for k in markets["SPY"].dates)
    events = [SignalEvent("SPY", i, i + 7 if i + 7 < 119 else None) for i in range(2, 100, 9)]
    options = {"structure": "callDebitVertical", "dte": {"target": 45, "min": 30},
               "widthSigma": 0.5, "profitTakePct": 50, "exitDte": 7, "maxLossPct": 2}
    book = build_book(events, options, markets)
    assert len(book.trades) >= 4
    ledger = run_ledger(book.trades, dates=markets["SPY"].dates)
    engine = lean_runner.run_lean(book.trades, dates=markets["SPY"].dates, config=_config(tmp_path))
    comp = lean_runner.compare_results(ledger, engine)
    assert comp.passed is True, comp.reasons


def test_three_way_parity_with_nautilus_when_installed(tmp_path):
    """When nautilus-trader 1.227.0 is installed, verify Ledger == Nautilus == Lean."""
    if os.environ.get("VERTEX_REQUIRE_NAUTILUS") == "1":
        nautilus_runner.require()
    else:
        try:
            nautilus_runner.require()
        except nautilus_runner.NautilusUnavailable:
            pytest.skip("nautilus-trader 1.227.0 not installed")
    report = lean_runner.check_parity(
        hand_book(), dates=D, config=_config(tmp_path), include_nautilus=True)
    assert report["passed"] is True
    assert report["leanVsLedger"].passed is True
    assert report["leanVsNautilus"].passed is True
    assert report["nautilus"].engine == nautilus_runner.ENGINE_ID
    assert report["lean"].engine == "quantconnect-lean-2.5.0.0"

# --------------------------------------------------------------------------- workspace & generated algorithm

def test_export_workspace_creates_valid_lean_files_and_algorithm(tmp_path):
    ws = tmp_path / "ws"
    ws.mkdir()
    exported = lean_runner.export_workspace(ws, hand_book(), 100_000.0, D)
    assert exported.config_path.is_file()
    assert exported.algorithm_path.is_file()
    assert (exported.data_dir / "custom" / "qc_ports" / "timeline.csv").is_file()
    assert (exported.data_dir / "custom" / "qc_ports" / "schedule.csv").is_file()
    slot_files = sorted((exported.data_dir / "custom" / "qc_ports" / "slots").glob("*.csv"))
    assert len(slot_files) >= 1

    # Generated Lean QCAlgorithm must be valid Python with the expected classes.
    tree = ast.parse(exported.algorithm_path.read_text(encoding="utf-8"))
    class_names = {node.name for node in tree.body if isinstance(node, ast.ClassDef)}
    assert {"SlotMarkData", "QcPortsFeeModel", "QcPortsParityAlgorithm"}.issubset(class_names)

    cfg_data = json.loads(exported.config_path.read_text(encoding="utf-8"))
    assert cfg_data["environment"] == "backtesting"
    assert cfg_data["live-mode"] is False
    assert cfg_data["algorithm-language"] == "Python"
    assert cfg_data["algorithm-type-name"] == "QcPortsParityAlgorithm"
    assert cfg_data["data-folder"] == str(exported.data_dir)
    assert cfg_data["results-destination-folder"] == str(exported.results_dir)


def test_temporary_workspace_is_removed_after_success_and_failure(tmp_path, monkeypatch):
    created: list[Path] = []
    real_mkdtemp = lean_runner.tempfile.mkdtemp

    def track_mkdtemp(*args, **kwargs):
        path = real_mkdtemp(*args, **kwargs)
        created.append(Path(path))
        return path

    monkeypatch.setattr(lean_runner.tempfile, "mkdtemp", track_mkdtemp)
    lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=_config(tmp_path))
    # One probe dir for require() + one run workspace; both must be cleaned up.
    assert len(created) == 2 and all(not p.exists() for p in created)

    with pytest.raises(lean_runner.LeanExecutionError):
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D,
                             config=_config(tmp_path, behavior="exit-error", name="fail_lean"))
    assert len(created) == 4 and all(not p.exists() for p in created)


# --------------------------------------------------------------------------- security & isolation

def test_child_environment_is_scrubbed_of_secrets(tmp_path, monkeypatch):
    env_dump = tmp_path / "child_env.json"
    monkeypatch.setenv("IBKR_PASSWORD", "super-secret-ibkr")
    monkeypatch.setenv("DATABASE_URL", "postgres://secret@host/db")
    monkeypatch.setenv("QUANTCONNECT_API_TOKEN", "qc-secret-token")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-secret")

    cfg = _config(tmp_path, env_dump=env_dump)
    lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg)
    child_env = json.loads(env_dump.read_text(encoding="utf-8"))
    for secret_key in ("IBKR_PASSWORD", "DATABASE_URL", "QUANTCONNECT_API_TOKEN", "OPENAI_API_KEY"):
        assert secret_key not in child_env
    assert child_env["DOTNET_CLI_TELEMETRY_OPTOUT"] == "1"
    assert child_env["DOTNET_NOLOGO"] == "1"
    assert child_env["TZ"] == "UTC"
    assert "vertex-lean-parity-" in child_env["HOME"]
    assert child_env["DOTNET_CLI_HOME"] == child_env["HOME"]


@pytest.mark.parametrize("bad_cmd", [
    (),
    ("",),
    ("lean", "--live"),
    ("lean", "--live-mode"),
    ("lean", "live-mode=true"),
    ("dotnet", "Lean.dll", "--live=true"),
])
def test_config_refuses_empty_or_live_commands(bad_cmd):
    with pytest.raises(ValueError):
        lean_runner.LeanConfig(command=bad_cmd)


def test_resource_budget_event_and_byte_limits_refused_before_spawn(tmp_path):
    cfg_small_events = _config(tmp_path, budget=ResourceBudget(maximum_events=2))
    with pytest.raises(ValueError, match="event budget"):
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg_small_events)

    cfg_small_bytes = _config(tmp_path, budget=ResourceBudget(maximum_input_bytes=64))
    with pytest.raises(ValueError, match="input byte budget"):
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg_small_bytes)


def test_process_timeout_raises_lean_execution_error(tmp_path):
    cfg = _config(tmp_path, behavior="timeout", budget=ResourceBudget(maximum_wall_ms=300))
    with pytest.raises(lean_runner.LeanExecutionError, match="timed out"):
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg)


def test_symlink_escape_and_oversized_output_refused(tmp_path):
    cfg_sym = _config(tmp_path, behavior="symlink-escape", name="sym_lean")
    with pytest.raises(lean_runner.LeanExecutionError, match="symlink"):
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg_sym)

    cfg_big = _config(tmp_path, behavior="oversized-output", max_output_bytes=512, name="big_lean")
    with pytest.raises(lean_runner.LeanExecutionError, match="byte limit"):
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg_big)


# --------------------------------------------------------------------------- require() & env config

def test_require_missing_or_wrong_version_raises_lean_unavailable(tmp_path, monkeypatch):
    monkeypatch.delenv("VERTEX_LEAN_CMD", raising=False)
    monkeypatch.setattr(lean_runner.shutil, "which", lambda _name: None)
    with pytest.raises(lean_runner.LeanUnavailable, match="VERTEX_LEAN_CMD"):
        lean_runner.require()

    missing_cfg = lean_runner.LeanConfig(command=(str(tmp_path / "does-not-exist"),))
    with pytest.raises(lean_runner.LeanUnavailable, match="not found|not executable"):
        lean_runner.require(missing_cfg)

    wrong_ver = _config(tmp_path, version="2.4.9.0", expected_version="2.5.0", name="old_lean")
    with pytest.raises(lean_runner.LeanUnavailable, match="2.5.0"):
        lean_runner.require(wrong_ver)

    ver_fail = _config(tmp_path, behavior="version-fail", name="badver_lean")
    with pytest.raises(lean_runner.LeanUnavailable, match="version check failed"):
        lean_runner.require(ver_fail)


def test_default_config_reads_env_and_require_succeeds(tmp_path, monkeypatch):
    cmd = _make_fake_lean(tmp_path, version="2.5.0.16500")
    monkeypatch.setenv("VERTEX_LEAN_CMD", cmd[0])
    monkeypatch.setenv("VERTEX_LEAN_VERSION", "2.5.0")
    cfg = lean_runner.default_config()
    assert cfg.command == cmd
    assert cfg.expected_version == "2.5.0"
    assert lean_runner.require(cfg) == "2.5.0.16500"


# --------------------------------------------------------------------------- input vs engine errors

def test_input_and_validation_errors_match_nautilus_contract(tmp_path):
    cfg = _config(tmp_path)
    with pytest.raises(ValueError, match="capital"):
        lean_runner.run_lean(hand_book(), 0.0, dates=D, config=cfg)
    with pytest.raises(InputError, match="Nothing to run: no dates"):
        lean_runner.run_lean([], 100_000.0, dates=[], config=cfg)

    bad_entry = replace(hand_book()[0], marks=((D[1], 150.0), (D[2], 200.0)))
    with pytest.raises(ValueError, match="no mark on its entry day"):
        lean_runner.run_lean([bad_entry], 100_000.0, dates=D, config=cfg)

    over_cap = trade(1, [(D[0], 10.0), (D[1], 12.0)], entry_fee=1.0, exit_fee=1.0, max_loss_pct=2.5)
    with pytest.raises(ValueError, match="2"):
        lean_runner.run_lean([over_cap], 100_000.0, dates=D, config=cfg)


@pytest.mark.parametrize("behavior,pattern", [
    ("exit-error", "exited with code 17"),
    ("missing-results", "missing result file"),
    ("status-error", "status"),
    ("open-remaining", "open after"),
    ("unfilled-orders", "not fully filled"),
    ("missing-day", "marked"),
    ("nan-equity", "finite"),
])
def test_engine_faults_raise_lean_execution_error_not_input_error(tmp_path, behavior, pattern):
    cfg = _config(tmp_path, behavior=behavior, name=f"fault_{behavior}")
    with pytest.raises(lean_runner.LeanExecutionError, match=pattern) as exc_info:
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg)
    assert not isinstance(exc_info.value, InputError)


# --------------------------------------------------------------------------- PublicBoundary & parity

class _CanonicalCodec:
    def encode(self, value) -> bytes:
        return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")

    def digest(self, value) -> str:
        return hashlib.sha256(self.encode(value)).hexdigest()

class _AcceptValidator:
    def validate(self, contract_name: str, payload, schema_version: str = "1.0.0") -> bool:
        return contract_name == "vertex.research.engine_parity.v1" and schema_version == "1.0.0"


class _RejectValidator:
    def validate(self, contract_name: str, payload, schema_version: str = "1.0.0") -> bool:
        return False

def test_compare_results_detects_drift_and_trade_mismatch(tmp_path):
    ledger = run_ledger(hand_book(), 100_000.0, dates=D)
    drifted = lean_runner.run_lean(hand_book(), 100_000.0, dates=D,
                                   config=_config(tmp_path, behavior="drift"))
    comp = lean_runner.compare_results(ledger, drifted)
    assert comp.passed is False
    assert comp.max_equity_rel_gap > REL_TOL
    assert any("equity" in r for r in comp.reasons)

    mutated = LedgerResult(
        ledger.dates, ledger.equity, (0,) * len(ledger.dates), ledger.trades[:-1],
        ledger.skipped, capital=ledger.capital, engine="quantconnect-lean-2.5.0.0")
    comp2 = lean_runner.compare_results(ledger, mutated)
    assert comp2.passed is False
    assert comp2.positions_match is False
    assert comp2.trades_match is False


def test_seal_parity_artifact_with_public_boundary(tmp_path):
    cfg = _config(tmp_path)
    ledger = run_ledger(hand_book(), 100_000.0, dates=D)
    engine = lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg)
    comp = lean_runner.compare_results(ledger, engine)

    # Missing codec fails closed.
    empty_boundary = PublicBoundary(validator=None, codec=None)
    with pytest.raises(PortUnavailable):
        lean_runner.seal_parity_artifact(empty_boundary, comp, ledger, engine, run_id="parity-001")

    # Internal sealing with codec only succeeds and verifies SHA-256.
    internal_boundary = PublicBoundary(validator=None, codec=_CanonicalCodec())
    artifact = lean_runner.seal_parity_artifact(
        internal_boundary, comp, ledger, engine, run_id="parity-001", budget=cfg.budget)
    assert artifact.contract_name == "vertex.research.engine_parity.v1"
    decoded = artifact.decode()
    assert decoded["researchOnly"] is True
    assert decoded["executionAuthority"] is False
    assert decoded["passed"] is True
    assert decoded["referenceEngine"] == "qc-ports-ledger"
    assert decoded["candidateEngine"] == "quantconnect-lean-2.5.0.0"
    assert decoded["resourceBudget"]["networkAllowed"] is False
    assert decoded["resourceBudget"]["executionAllowed"] is False

    # Public sealing requires validator and honors rejection.
    with pytest.raises(PortUnavailable):
        lean_runner.seal_parity_artifact(
            internal_boundary, comp, ledger, engine, run_id="parity-001", validate_public=True)

    rejecting = PublicBoundary(validator=_RejectValidator(), codec=_CanonicalCodec())
    with pytest.raises(ContractRejected):
        lean_runner.seal_parity_artifact(
            rejecting, comp, ledger, engine, run_id="parity-001", validate_public=True)

    accepting = PublicBoundary(validator=_AcceptValidator(), codec=_CanonicalCodec())
    pub_artifact = lean_runner.seal_parity_artifact(
        accepting, comp, ledger, engine, run_id="parity-001", validate_public=True)
    assert pub_artifact.digest == artifact.digest


# --------------------------------------------------------------------------- CLI smoke --lean

def test_cli_smoke_supports_lean_flag(tmp_path, monkeypatch):
    from strategies.qc_ports import __main__ as cli

    spy = market(_walk(19, 120, 400.0), symbol="SPY", iv=20.0)
    monkeypatch.setattr(cli, "load_market", lambda _sym, _root=None: spy)

    plain = cli.smoke("SPY", spy.dates[0], nautilus=False)
    assert "leanEngine" not in plain and "leanPassed" not in plain

    cmd = _make_fake_lean(tmp_path)
    monkeypatch.setenv("VERTEX_LEAN_CMD", cmd[0])
    with_lean = cli.smoke("SPY", spy.dates[0], nautilus=False, lean=True)
    assert with_lean["leanEngine"] == "quantconnect-lean-2.5.0.0"
    assert with_lean["leanPassed"] is True
    assert with_lean["leanTradesMatch"] is True
    assert with_lean["leanMaxRelGap"] <= REL_TOL



def test_zero_trade_run_uses_clock_and_matches_ledger(tmp_path):
    ws = tmp_path / "ws_zero"
    ws.mkdir()
    exported = lean_runner.export_workspace(ws, [], 50_000.0, D)
    assert (exported.data_dir / "custom" / "qc_ports" / "slots" / "CLOCK.csv").is_file()

    cfg = _config(tmp_path)
    ledger = run_ledger([], 50_000.0, dates=D)
    engine = lean_runner.run_lean([], 50_000.0, dates=D, config=cfg)
    comp = lean_runner.compare_results(ledger, engine)
    assert comp.passed is True
    assert engine.equity == (50_000.0,) * len(D)
    assert engine.open_positions == (0,) * len(D)
    assert engine.trades == ()


def test_oversized_stdio_and_capital_mismatch_rejected(tmp_path):
    cfg_noisy = _config(tmp_path, behavior="noisy-stdout", max_output_bytes=512, name="noisy_lean")
    with pytest.raises(lean_runner.LeanExecutionError, match="stdout/stderr exceeds byte limit"):
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg_noisy)

    ref = run_ledger([], 100_000.0, dates=D)
    other = LedgerResult(ref.dates, ref.equity, ref.open_positions, (), (), capital=50_000.0,
                         engine="quantconnect-lean-2.5.0.0")
    comp = lean_runner.compare_results(ref, other)
    assert comp.passed is False
    assert any("capital" in reason for reason in comp.reasons)


def test_cli_main_smoke_with_lean_prints_json(tmp_path, monkeypatch, capsys):
    from strategies.qc_ports import __main__ as cli

    spy = market(_walk(23, 120, 400.0), symbol="SPY", iv=20.0)
    monkeypatch.setattr(cli, "load_market", lambda _sym, _root=None: spy)
    cmd = _make_fake_lean(tmp_path)
    monkeypatch.setenv("VERTEX_LEAN_CMD", cmd[0])

    rc = cli.main(["smoke", "--symbol", "SPY", "--start", spy.dates[0], "--lean"])
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["leanEngine"] == "quantconnect-lean-2.5.0.0"
    assert out["leanPassed"] is True

# --------------------------------------------------------------------------- opt-in live Lean check

@pytest.mark.skipif(os.environ.get("VERTEX_REQUIRE_LEAN") != "1",
                    reason="set VERTEX_REQUIRE_LEAN=1 with VERTEX_LEAN_CMD to test a live Lean runtime")
def test_live_lean_hand_book_parity():
    lean_runner.require()
    ledger = run_ledger(hand_book(), 100_000.0, dates=D)
    engine = lean_runner.run_lean(hand_book(), 100_000.0, dates=D)
    comp = lean_runner.compare_results(ledger, engine)
    assert comp.passed is True, comp.reasons
