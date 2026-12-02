"""qc-ports: external-process QuantConnect Lean parity runner tests (research only).

Base CI tests exercise:
1. The real OS subprocess boundary (`subprocess.Popen`) against a deterministic
   fake external Lean launcher script (no C#/.NET binary or network required).
2. Direct execution of the generated `QcPortsParityAlgorithm` (`qc_ports_parity_algo.py`)
   against a faithful stub `AlgorithmImports` runtime enforcing Lean's `SecurityPriceZero`
   guard, UTC timezone, `fillForward=False`, zero-buffer buying power, and order-status
   accounting.
3. Opt-in live Lean execution when `VERTEX_REQUIRE_LEAN=1` is set on a host with a
   pinned QuantConnect Lean runtime configured via `VERTEX_LEAN_CMD`.
"""
from __future__ import annotations

import ast
import csv
import hashlib
import importlib.util
import json
import math
import os
import stat
import sys
import textwrap
import types
from dataclasses import replace
from datetime import datetime
from pathlib import Path

import pytest

from backtesting.ports import ContractRejected, PortUnavailable, PublicBoundary, ResourceBudget
from nautilus_backtest.bars import InputError
from strategies.qc_ports import lean_runner, nautilus_runner
from strategies.qc_ports.book import SignalEvent, build_book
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
    import shutil
    import sys
    import time
    from pathlib import Path

    def _contracts_for(equity, cash, max_loss_pct, max_loss, cash_need):
        if not (math.isfinite(max_loss_pct) and 0 < max_loss_pct <= 2.0):
            raise ValueError("maxLossPct must be in (0, 2]")
        if equity <= 0 or cash <= 0 or max_loss <= 0:
            return 0
        contracts = math.floor(equity * (max_loss_pct / 100.0) / max_loss)
        if cash_need > 0:
            contracts = min(contracts, math.floor(cash / cash_need))
        return max(0, contracts)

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
            if behavior == "dotnet-banner":
                sys.stderr.write("Warning: .NET Runtime 8.0.12 telemetry notice\\n")
                sys.stdout.write(f"QuantConnect Lean {version}\\n")
                return 0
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

        params = cfg["parameters"]
        data_dir = Path(params.get("qc_ports_data_dir") or (Path(cfg["data-folder"]) / "custom" / "qc_ports"))
        res_dir = Path(cfg["results-destination-folder"])
        res_dir.mkdir(parents=True, exist_ok=True)
        capital = float(params["capital"])
        basis_offset = float(params.get("price_basis_offset", "0.0"))

        if behavior == "missing-results":
            return 0
        if behavior == "symlink-escape":
            outside = cfg_path.parent / "outside.txt"
            outside.write_text("escape\\n", encoding="utf-8")
            (res_dir / "meta.csv").symlink_to(outside)
            return 0
        if behavior == "symlink-dir-escape":
            outside_dir = cfg_path.parent / "outside_dir"
            outside_dir.mkdir(parents=True, exist_ok=True)
            (outside_dir / "meta.csv").write_text("key,value\\nstatus,ok\\n", encoding="utf-8")
            shutil.rmtree(res_dir)
            res_dir.symlink_to(outside_dir)
            return 0
        if behavior == "fifo-trap":
            os.mkfifo(res_dir / "meta.csv")
            return 0
        if behavior == "oversized-output":
            (res_dir / "meta.csv").write_text("x" * 4096, encoding="utf-8")
            return 0
        if behavior == "noisy-stdout":
            sys.stdout.write("y" * 4096)
            return 0
        if behavior == "bad-utf8":
            (res_dir / "meta.csv").write_bytes(b"\\xff\\xfe\\x00bad")
            return 0
        if behavior == "missing-header":
            (res_dir / "meta.csv").write_text("wrong_col,value\\nstatus,ok\\n", encoding="utf-8")
            return 0
        if behavior == "truncated-row":
            (res_dir / "meta.csv").write_text("key,value\\nstatus\\n", encoding="utf-8")
            return 0
        if behavior == "missing-meta-audit":
            (res_dir / "meta.csv").write_text(
                f"key,value\\nstatus,ok\\nengine_version,{version}\\n", encoding="utf-8"
            )
            return 0
        if behavior == "stdio-swap-attack":
            stdio = cfg_path.parent.parent / "stdio"
            stdio.mkdir(parents=True, exist_ok=True)
            os.mkfifo(stdio / "stderr.log")
            sys.stderr.write("legitimate-child-error\\n")
            return 19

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
                        quoted = float(row["close"])
                        if slot_name != "CLOCK":
                            if quoted <= 0:
                                sys.stderr.write("SecurityPriceZero\\n")
                                return 4
                            marks[row["bar_key"]] = round(quoted - basis_offset, 2)
                        else:
                            marks[row["bar_key"]] = quoted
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


def _make_fake_lean(
    tmp_path: Path,
    *,
    behavior: str = "ok",
    version: str = "2.5.0.0",
    env_dump: Path | None = None,
    name: str = "fake_lean",
) -> tuple[str, ...]:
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
    data_folder = kwargs.pop("data_folder", None)
    cmd = _make_fake_lean(tmp_path, **kwargs)
    return lean_runner.LeanConfig(
        command=cmd,
        expected_version=expected_version,
        budget=budget,
        max_output_bytes=max_output_bytes,
        data_folder=data_folder,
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


def test_unrounded_per_contract_fees_match_ledger(tmp_path):
    """Sub-cent per-contract fees are multiplied before rounding total fee, matching ledger.py."""
    book = [trade(1, [(D[0], 100.0), (D[1], 110.0), (D[2], 120.0)], entry_fee=0.655, exit_fee=0.655)]
    ledger = run_ledger(book, 100_000.0, dates=D[:3])
    engine = lean_runner.run_lean(book, 100_000.0, dates=D[:3], config=_config(tmp_path))
    comp = lean_runner.compare_results(ledger, engine)
    assert comp.passed is True, comp.reasons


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


# --------------------------------------------------------------------------- workspace & real QCAlgorithm execution

def test_export_workspace_creates_complete_lean_config_and_databases(tmp_path):
    ws = tmp_path / "ws"
    ws.mkdir()
    exported = lean_runner.export_workspace(ws, hand_book(), 100_000.0, D)
    assert exported.config_path.is_file()
    assert exported.algorithm_path.is_file()
    assert (exported.qc_ports_data_dir / "timeline.csv").is_file()
    assert (exported.qc_ports_data_dir / "schedule.csv").is_file()
    assert (exported.qc_ports_data_dir / "slots" / "CLOCK.csv").is_file()
    assert (exported.data_dir / "market-hours" / "market-hours-database.json").is_file()
    assert (exported.data_dir / "symbol-properties" / "symbol-properties-database.csv").is_file()

    tree = ast.parse(exported.algorithm_path.read_text(encoding="utf-8"))
    class_names = {node.name for node in tree.body if isinstance(node, ast.ClassDef)}
    assert {"SlotMarkData", "QcPortsFeeModel", "QcPortsParityAlgorithm"}.issubset(class_names)

    cfg_data = json.loads(exported.config_path.read_text(encoding="utf-8"))
    assert cfg_data["environment"] == "backtesting"
    assert cfg_data["live-mode"] is False
    for handler_key in (
        "setup-handler", "result-handler", "data-feed-handler",
        "real-time-handler", "history-provider", "transaction-handler",
        "map-file-provider", "factor-file-provider",
    ):
        assert handler_key in cfg_data and cfg_data[handler_key]
    assert cfg_data["environments"]["backtesting"]["live-mode"] is False
    assert cfg_data["parameters"]["qc_ports_data_dir"] == str(exported.qc_ports_data_dir)
    assert float(cfg_data["parameters"]["price_basis_offset"]) == lean_runner.PRICE_BASIS_OFFSET

    # Operator-provided data_folder_override is used without writing duplicate minimal DBs.
    ext_data = tmp_path / "operator_lean_data"
    ext_data.mkdir()
    ws2 = tmp_path / "ws2"
    ws2.mkdir()
    exp2 = lean_runner.export_workspace(ws2, hand_book(), 100_000.0, D, data_folder_override=ext_data)
    cfg2 = json.loads(exp2.config_path.read_text(encoding="utf-8"))
    assert cfg2["data-folder"] == str(ext_data)
    assert not (exp2.data_dir / "market-hours").exists()


def _build_stub_lean_runtime(data_folder: Path, parameters: dict[str, str], *, inject_reject: str | None = None):
    """Minimal faithful stub of Lean's AlgorithmImports enforcing SecurityPriceZero, UTC, and fill rules."""
    mod = types.ModuleType("AlgorithmImports")

    class TimeZones:
        Utc = "UTC"

    class Resolution:
        Minute = "Minute"

    class SubscriptionTransportMedium:
        LocalFile = "LocalFile"

    class FileFormat:
        Csv = "Csv"

    class OrderStatus:
        New = "New"
        Submitted = "Submitted"
        PartiallyFilled = "PartiallyFilled"
        Filled = "Filled"
        Canceled = "Canceled"
        Invalid = "Invalid"
        CancelPending = "CancelPending"

    class Globals:
        DataFolder = str(data_folder)

    class SubscriptionDataSource:
        def __init__(self, source, medium, fmt):
            self.Source = source
            self.Medium = medium
            self.Format = fmt

    class PythonData(dict):
        Symbol = None
        Time = None
        Value = 0.0

    class CashAmount:
        def __init__(self, amount, currency):
            self.Amount = amount
            self.Currency = currency

    class OrderFee:
        def __init__(self, value):
            self.Value = value

    class FeeModel:
        pass

    class NullSlippageModel:
        pass

    class BuyingPowerModel:
        Null = object()

    class _Symbol:
        def __init__(self, value: str):
            self.Value = value

        def __hash__(self):
            return hash(self.Value)

        def __eq__(self, other):
            return isinstance(other, _Symbol) and self.Value == other.Value

    class _Security:
        def __init__(self, symbol: _Symbol, data_cls):
            self.Symbol = symbol
            self.data_cls = data_cls
            self.Price = 0.0
            self.fee_model = None
            self.slippage_model = None
            self.buying_power_model = None

        def SetFeeModel(self, model):
            self.fee_model = model

        def SetSlippageModel(self, model):
            self.slippage_model = model

        def SetBuyingPowerModel(self, model):
            self.buying_power_model = model

    class _Cash:
        def __init__(self, amount: float):
            self.Amount = amount

    class _Portfolio:
        def __init__(self):
            self.CashBook = {"USD": _Cash(0.0)}

    class _Settings:
        FreePortfolioValuePercentage = 0.0025

    class _Order:
        def __init__(self, oid: int, sym: _Symbol, qty: int, tag: str):
            self.Id = oid
            self.Symbol = sym
            self.Quantity = qty
            self.Tag = tag
            self.Status = OrderStatus.Submitted

    class _Ticket:
        def __init__(self, order_id: int):
            self.OrderId = order_id

    class _Transactions:
        def __init__(self):
            self._orders: dict[int, _Order] = {}

        def add(self, order: _Order):
            self._orders[order.Id] = order

        def GetOrderById(self, order_id: int):
            return self._orders.get(order_id)

        def GetOrders(self):
            return list(self._orders.values())

    class _Slice(dict):
        def ContainsKey(self, key):
            return key in self

    class QCAlgorithm:
        def __init__(self):
            self.Portfolio = _Portfolio()
            self.Securities: dict[_Symbol, _Security] = {}
            self.Transactions = _Transactions()
            self.Settings = _Settings()
            self.Time = datetime(2024, 1, 1)
            self._tz = None
            self._benchmark = None
            self._add_data_calls = []
            self._next_oid = 1

        def SetTimeZone(self, tz):
            self._tz = tz

        def SetBenchmark(self, fn):
            self._benchmark = fn
        def SetStartDate(self, y, m, d):
            self._start = (y, m, d)

        def SetEndDate(self, y, m, d):
            self._end = (y, m, d)

        def SetCash(self, amount):
            self.Portfolio.CashBook["USD"].Amount = float(amount)

        def GetParameter(self, name):
            return parameters.get(name)

        def AddData(self, cls, ticker, resolution, *, timeZone=None, fillForward=True):
            self._add_data_calls.append((ticker, resolution, timeZone, fillForward))
            sym = _Symbol(ticker)
            sec = _Security(sym, cls)
            self.Securities[sym] = sec
            return sec

        def MarketOrder(self, symbol, quantity, tag=""):
            sec = self.Securities[symbol]
            oid = self._next_oid
            self._next_oid += 1
            order = _Order(oid, symbol, int(quantity), tag)
            self.Transactions.add(order)
            ticket = _Ticket(oid)
            # Enforce Lean's SecurityPriceZero guard!
            if sec.Price <= 0.0:
                order.Status = OrderStatus.Invalid
                ev = types.SimpleNamespace(
                    OrderId=oid, Status=OrderStatus.Invalid, FillQuantity=0, FillPrice=0.0,
                    OrderFee=OrderFee(CashAmount(0.0, "USD")),
                )
                self.OnOrderEvent(ev)
                return ticket
            if inject_reject == "invalid":
                order.Status = OrderStatus.Invalid
                ev = types.SimpleNamespace(
                    OrderId=oid, Status=OrderStatus.Invalid, FillQuantity=0, FillPrice=0.0,
                    OrderFee=OrderFee(CashAmount(0.0, "USD")),
                )
                self.OnOrderEvent(ev)
                return ticket
            if inject_reject == "partial":
                order.Status = OrderStatus.PartiallyFilled
                ev = types.SimpleNamespace(
                    OrderId=oid, Status=OrderStatus.PartiallyFilled, FillQuantity=1, FillPrice=sec.Price,
                    OrderFee=OrderFee(CashAmount(0.0, "USD")),
                )
                self.OnOrderEvent(ev)
                return ticket
            if inject_reject == "short-fill":
                fee = sec.fee_model.GetOrderFee(types.SimpleNamespace(Order=order))
                order.Status = OrderStatus.Filled
                ev = types.SimpleNamespace(
                    OrderId=oid, Status=OrderStatus.Filled, FillQuantity=1,
                    FillPrice=sec.Price, OrderFee=fee,
                )
                self.OnOrderEvent(ev)
                return ticket
            fee = sec.fee_model.GetOrderFee(types.SimpleNamespace(Order=order))
            fee_amt = float(fee.Value.Amount)
            self.Portfolio.CashBook["USD"].Amount = round(
                self.Portfolio.CashBook["USD"].Amount - int(quantity) * sec.Price - fee_amt, 2
            )
            order.Status = OrderStatus.Filled
            ev = types.SimpleNamespace(
                OrderId=oid, Status=OrderStatus.Filled, FillQuantity=int(quantity),
                FillPrice=sec.Price, OrderFee=fee,
            )
            self.OnOrderEvent(ev)
            return ticket

    for name, obj in (
        ("TimeZones", TimeZones), ("Resolution", Resolution),
        ("SubscriptionTransportMedium", SubscriptionTransportMedium), ("FileFormat", FileFormat),
        ("OrderStatus", OrderStatus), ("Globals", Globals),
        ("SubscriptionDataSource", SubscriptionDataSource), ("PythonData", PythonData),
        ("CashAmount", CashAmount), ("OrderFee", OrderFee), ("FeeModel", FeeModel),
        ("NullSlippageModel", NullSlippageModel), ("BuyingPowerModel", BuyingPowerModel),
        ("QCAlgorithm", QCAlgorithm), ("_Slice", _Slice),
    ):
        setattr(mod, name, obj)
    return mod


def _execute_generated_algorithm(exported: lean_runner.ExportedWorkspace, *, inject_reject: str | None = None):
    cfg = json.loads(exported.config_path.read_text(encoding="utf-8"))
    stub_mod = _build_stub_lean_runtime(Path(cfg["data-folder"]), cfg["parameters"], inject_reject=inject_reject)
    prev = sys.modules.get("AlgorithmImports")
    sys.modules["AlgorithmImports"] = stub_mod
    try:
        spec = importlib.util.spec_from_file_location("qc_ports_parity_algo_under_test", exported.algorithm_path)
        assert spec and spec.loader
        algo_mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(algo_mod)
        algo = algo_mod.QcPortsParityAlgorithm()
        algo.Initialize()

        # Verify critical Lean configuration invariants (UTC, benchmark, zero buffer, no fillForward).
        assert algo._tz == stub_mod.TimeZones.Utc
        assert callable(algo._benchmark) and algo._benchmark(datetime(2024, 1, 2)) == 1.0
        assert algo.Settings.FreePortfolioValuePercentage == 0
        for ticker, _, tz, fill_forward in algo._add_data_calls:
            assert tz == stub_mod.TimeZones.Utc
            assert fill_forward is False
            if ticker != "CLOCK":
                sec = algo.Securities[algo._slot_symbols[ticker]]
                assert isinstance(sec.slippage_model, stub_mod.NullSlippageModel)
                assert sec.buying_power_model is stub_mod.BuyingPowerModel.Null

        # Drive all local CSV bars chronologically into OnData just like Lean's FileSystemDataFeed.
        by_time: dict[datetime, list[tuple[object, object]]] = {}
        for sym, sec in algo.Securities.items():
            reader_inst = sec.data_cls()
            sub_cfg = types.SimpleNamespace(Symbol=sym)
            src = reader_inst.GetSource(sub_cfg, None, False)
            for line in Path(src.Source).read_text(encoding="utf-8").splitlines():
                bar = reader_inst.Reader(sub_cfg, line, None, False)
                if bar is not None:
                    by_time.setdefault(bar.Time, []).append((sym, bar))

        for ts in sorted(by_time):
            algo.Time = ts
            sl = stub_mod._Slice()
            for sym, bar in by_time[ts]:
                algo.Securities[sym].Price = bar.Value
                sl[sym] = bar
            algo.OnData(sl)

        algo.OnEndOfAlgorithm()
        return algo
    finally:
        if prev is None:
            sys.modules.pop("AlgorithmImports", None)
        else:
            sys.modules["AlgorithmImports"] = prev


def test_generated_qc_algorithm_executes_hand_book_with_worthless_expiry_and_parity(tmp_path):
    """Executes the generated QcPortsParityAlgorithm with SecurityPriceZero enforced (Findings #1, #3, #11)."""
    ws = tmp_path / "ws_algo"
    ws.mkdir()
    exported = lean_runner.export_workspace(ws, hand_book(), 100_000.0, D, engine_version="2.5.0.0")
    _execute_generated_algorithm(exported)

    parsed = lean_runner._parse_results(
        exported.results_dir, ws, D, 100_000.0, "2.5.0", lean_runner.DEFAULT_MAX_OUTPUT_BYTES
    )
    ledger = run_ledger(hand_book(), 100_000.0, dates=D)
    comp = lean_runner.compare_results(ledger, parsed)
    assert comp.passed is True, comp.reasons
    # Verify trade 3 expired at exact 0.00 (not 1000.00 basis offset!).
    assert parsed.trades[1]["exitPrice"] == 0.0


@pytest.mark.parametrize("inject_reject", ["invalid", "partial", "short-fill"])
def test_generated_qc_algorithm_counts_rejected_or_partial_orders_as_unfilled(tmp_path, inject_reject):
    """Invalid, PartiallyFilled, or short Filled orders must increment unfilled_orders and fail parsing."""
    ws = tmp_path / f"ws_rej_{inject_reject}"
    ws.mkdir()
    exported = lean_runner.export_workspace(ws, hand_book(), 100_000.0, D, engine_version="2.5.0.0")
    _execute_generated_algorithm(exported, inject_reject=inject_reject)

    with pytest.raises(lean_runner.LeanExecutionError, match="not fully filled"):
        lean_runner._parse_results(
            exported.results_dir, ws, D, 100_000.0, "2.5.0", lean_runner.DEFAULT_MAX_OUTPUT_BYTES
        )


def test_temporary_workspace_is_removed_after_success_and_failure(tmp_path, monkeypatch):
    created: list[Path] = []
    real_mkdtemp = lean_runner.tempfile.mkdtemp

    def track_mkdtemp(*args, **kwargs):
        path = real_mkdtemp(*args, **kwargs)
        created.append(Path(path))
        return path

    monkeypatch.setattr(lean_runner.tempfile, "mkdtemp", track_mkdtemp)
    lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=_config(tmp_path))
    assert len(created) == 2 and all(not p.exists() for p in created)

    with pytest.raises(lean_runner.LeanExecutionError):
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D,
                             config=_config(tmp_path, behavior="exit-error", name="fail_lean"))
    assert len(created) == 4 and all(not p.exists() for p in created)


# --------------------------------------------------------------------------- security & isolation

def test_child_environment_is_scrubbed_and_sets_memory_limit(tmp_path, monkeypatch):
    env_dump = tmp_path / "child_env.json"
    monkeypatch.setenv("IBKR_PASSWORD", "super-secret-ibkr")
    monkeypatch.setenv("DATABASE_URL", "postgres://secret@host/db")
    monkeypatch.setenv("QUANTCONNECT_API_TOKEN", "qc-secret-token")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-secret")

    budget = ResourceBudget(maximum_memory_bytes=256_000_000)
    cfg = _config(tmp_path, env_dump=env_dump, budget=budget)
    lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg)
    child_env = json.loads(env_dump.read_text(encoding="utf-8"))
    for secret_key in ("IBKR_PASSWORD", "DATABASE_URL", "QUANTCONNECT_API_TOKEN", "OPENAI_API_KEY"):
        assert secret_key not in child_env
    assert child_env["DOTNET_CLI_TELEMETRY_OPTOUT"] == "1"
    assert child_env["DOTNET_NOLOGO"] == "1"
    assert child_env["DOTNET_GCHeapHardLimit"] == f"{256_000_000:x}"
    assert child_env["TZ"] == "UTC"
    assert "vertex-lean-parity-" in child_env["HOME"]
    assert child_env["DOTNET_CLI_HOME"] == child_env["HOME"]


@pytest.mark.parametrize("bad_cmd", [
    (),
    ("",),
    ("lean", "--live"),
    ("lean", "--live-mode"),
    ("lean", "live-mode=true"),
    ("lean", "--live-mode-brokerage=InteractiveBrokers"),
    ("lean", "--brokerage-handler=InteractiveBrokers"),
    ("lean", "--environment", "live"),
    ("lean", "--config", "/tmp/evil.json"),
    ("lean", "-c", "/tmp/evil.json"),
    ("lean", "--api-access-token=abc"),
    ("lean", "--job-user-id=123"),
    ("lean", "--transaction-handler=Live"),
    ("lean", "--data-queue-handler=Live"),
    ("dotnet", "Lean.dll", "--live=true"),
    ("lean", "--config:/tmp/evil.json"),
    ("lean", "--environment:live"),
    ("lean", "--api-access-token:tok"),
    ("lean", "-c/tmp/evil.json"),
])
def test_config_refuses_empty_live_broker_or_override_commands(bad_cmd):
    with pytest.raises(ValueError):
        lean_runner.LeanConfig(command=bad_cmd)


def test_config_refuses_whitespace_in_expected_version():
    with pytest.raises(ValueError, match="expected_version"):
        lean_runner.LeanConfig(command=("lean",), expected_version=" 2.5.0 ")


def test_resource_budget_event_and_byte_limits_refused_before_spawn(tmp_path):
    cfg_small_events = _config(tmp_path, budget=ResourceBudget(maximum_events=2))
    with pytest.raises(ValueError, match="event budget"):
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg_small_events)

    cfg_small_bytes = _config(tmp_path, budget=ResourceBudget(maximum_input_bytes=64))
    with pytest.raises(ValueError, match="input byte budget"):
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg_small_bytes)


def test_process_timeout_raises_and_kills_process_group(tmp_path):
    cfg = _config(tmp_path, behavior="timeout", budget=ResourceBudget(maximum_wall_ms=300))
    with pytest.raises(lean_runner.LeanExecutionError, match="timed out"):
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg)


def test_symlink_file_symlink_dir_fifo_and_oversized_output_refused(tmp_path):
    cfg_sym = _config(tmp_path, behavior="symlink-escape", name="sym_lean")
    with pytest.raises(lean_runner.LeanExecutionError, match="symlink"):
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg_sym)

    cfg_dir_sym = _config(tmp_path, behavior="symlink-dir-escape", name="symdir_lean")
    with pytest.raises(lean_runner.LeanExecutionError, match="symlink results directory"):
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg_dir_sym)

    cfg_fifo = _config(tmp_path, behavior="fifo-trap", name="fifo_lean")
    with pytest.raises(lean_runner.LeanExecutionError, match="regular file"):
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg_fifo)

    cfg_big = _config(tmp_path, behavior="oversized-output", max_output_bytes=512, name="big_lean")
    with pytest.raises(lean_runner.LeanExecutionError, match="byte limit"):
        lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg_big)


# --------------------------------------------------------------------------- require() & env config

def test_require_missing_malformed_or_wrong_version_raises_lean_unavailable(tmp_path, monkeypatch):
    monkeypatch.delenv("VERTEX_LEAN_CMD", raising=False)
    monkeypatch.setattr(lean_runner.shutil, "which", lambda _name: None)
    with pytest.raises(lean_runner.LeanUnavailable, match="VERTEX_LEAN_CMD"):
        lean_runner.require()

    monkeypatch.setenv("VERTEX_LEAN_CMD", "dotnet '/unterminated")
    with pytest.raises(lean_runner.LeanUnavailable, match="Malformed"):
        lean_runner.default_config()
    monkeypatch.delenv("VERTEX_LEAN_CMD", raising=False)

    missing_cfg = lean_runner.LeanConfig(command=(str(tmp_path / "does-not-exist"),))
    with pytest.raises(lean_runner.LeanUnavailable, match="not found|not executable"):
        lean_runner.require(missing_cfg)

    wrong_ver = _config(tmp_path, version="2.4.9.0", expected_version="2.5.0", name="old_lean")
    with pytest.raises(lean_runner.LeanUnavailable, match="2.5.0"):
        lean_runner.require(wrong_ver)

    ver_fail = _config(tmp_path, behavior="version-fail", name="badver_lean")
    with pytest.raises(lean_runner.LeanUnavailable, match="version check failed"):
        lean_runner.require(ver_fail)


def test_require_ignores_dotnet_stderr_banner_version(tmp_path):
    cfg = _config(tmp_path, behavior="dotnet-banner", version="2.5.0.16500", expected_version="2.5.0")
    assert lean_runner.require(cfg) == "2.5.0.16500"


def test_default_config_reads_env_and_require_succeeds(tmp_path, monkeypatch):
    cmd = _make_fake_lean(tmp_path, version="2.5.0.16500")
    monkeypatch.setenv("VERTEX_LEAN_CMD", cmd[0])
    monkeypatch.setenv("VERTEX_LEAN_VERSION", "2.5.0")
    monkeypatch.setenv("VERTEX_LEAN_DATA_FOLDER", str(tmp_path))
    cfg = lean_runner.default_config()
    assert cfg.command == cmd
    assert cfg.expected_version == "2.5.0"
    assert cfg.data_folder == tmp_path
    assert lean_runner.require(cfg) == "2.5.0.16500"


# --------------------------------------------------------------------------- input vs engine errors

def test_input_and_validation_errors_match_nautilus_contract(tmp_path, monkeypatch):
    # Even when Lean is unconfigured, empty dates raises InputError first (matching nautilus_runner.py).
    monkeypatch.delenv("VERTEX_LEAN_CMD", raising=False)
    monkeypatch.setattr(lean_runner.shutil, "which", lambda _name: None)
    with pytest.raises(InputError, match="Nothing to run: no dates"):
        lean_runner.run_lean([], 100_000.0, dates=[])

    cfg = _config(tmp_path)
    with pytest.raises(ValueError, match="capital"):
        lean_runner.run_lean(hand_book(), 0.0, dates=D, config=cfg)

    bad_entry = replace(hand_book()[0], marks=((D[1], 150.0), (D[2], 200.0)))
    with pytest.raises(ValueError, match="no mark on its entry day"):
        lean_runner.run_lean([bad_entry], 100_000.0, dates=D, config=cfg)

    for bad_pct in (2.5, 0.0, -1.0, float("nan")):
        bad_trade = trade(1, [(D[0], 10.0), (D[1], 12.0)], entry_fee=1.0, exit_fee=1.0, max_loss_pct=bad_pct)
        with pytest.raises(ValueError, match="maxLossPct"):
            lean_runner.run_lean([bad_trade], 100_000.0, dates=D, config=cfg)


@pytest.mark.parametrize("behavior,pattern", [
    ("exit-error", "exited with code 17"),
    ("missing-results", "missing result file"),
    ("status-error", "status"),
    ("open-remaining", "open after"),
    ("unfilled-orders", "not fully filled"),
    ("missing-day", "marked"),
    ("nan-equity", "finite"),
    ("bad-utf8", "malformed CSV"),
    ("missing-header", "missing required columns"),
    ("truncated-row", "truncated row"),
    ("missing-meta-audit", "invalid integer unfilled_orders"),
    ("stdio-swap-attack", "legitimate-child-error"),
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


def test_compare_results_detects_drift_nan_and_seals_length_mismatch(tmp_path):
    ledger = run_ledger(hand_book(), 100_000.0, dates=D)
    drifted = lean_runner.run_lean(hand_book(), 100_000.0, dates=D,
                                   config=_config(tmp_path, behavior="drift"))
    comp = lean_runner.compare_results(ledger, drifted)
    assert comp.passed is False
    assert comp.max_equity_rel_gap > REL_TOL
    assert any("equity" in r for r in comp.reasons)

    # NaN in equity[1] must NEVER pass (Finding #6).
    nan_eq = LedgerResult(
        ledger.dates, (ledger.equity[0], float("nan"), *ledger.equity[2:]),
        ledger.open_positions, ledger.trades, ledger.skipped,
        capital=ledger.capital, engine="quantconnect-lean-2.5.0.0",
    )
    comp_nan = lean_runner.compare_results(ledger, nan_eq)
    assert comp_nan.passed is False
    assert not math.isfinite(comp_nan.max_equity_rel_gap)

    # Length mismatch yields inf gap, which must still seal cleanly as None in PublicBoundary!
    short = LedgerResult(
        ledger.dates[:-1], ledger.equity[:-1], ledger.open_positions[:-1],
        ledger.trades[:-1], ledger.skipped, capital=ledger.capital,
        engine="quantconnect-lean-2.5.0.0",
    )
    comp_short = lean_runner.compare_results(ledger, short)
    assert comp_short.passed is False
    boundary = PublicBoundary(validator=None, codec=_CanonicalCodec())
    failed_artifact = lean_runner.seal_parity_artifact(
        boundary, comp_short, ledger, short, run_id="parity-fail-001"
    )
    decoded = failed_artifact.decode()
    assert decoded["passed"] is False
    assert decoded["maxEquityRelGap"] is None


def test_seal_parity_artifact_with_public_boundary(tmp_path):
    cfg = _config(tmp_path)
    ledger = run_ledger(hand_book(), 100_000.0, dates=D)
    engine = lean_runner.run_lean(hand_book(), 100_000.0, dates=D, config=cfg)
    comp = lean_runner.compare_results(ledger, engine)

    empty_boundary = PublicBoundary(validator=None, codec=None)
    with pytest.raises(PortUnavailable):
        lean_runner.seal_parity_artifact(empty_boundary, comp, ledger, engine, run_id="parity-001")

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


# --------------------------------------------------------------------------- CLI smoke --lean & edge cases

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
    assert (exported.qc_ports_data_dir / "slots" / "CLOCK.csv").is_file()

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
