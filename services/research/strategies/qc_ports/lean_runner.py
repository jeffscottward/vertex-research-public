"""External-process QuantConnect Lean parity runner for qc-ports (research only).

Implements ADR-0002 / ADR-V13: runs the priced defined-risk option spreads of
`book.py` through an operator-supplied QuantConnect Lean installation (Apache-2.0,
C# / .NET) invoked strictly as an isolated external OS process (`shell=False`),
and returns the same `LedgerResult` contract as `ledger.py` and `nautilus_runner.py`.

NautilusTrader (`nautilus_runner.py`, ADR-V12) remains the backtest engine of
record. Lean is an optional research-only second engine for parity cross-checks
and `backtesting.ports.PublicBoundary` artifact generation. No orders leave the
process; no live broker, cloud API, or QuantConnect-licensed dataset is used.

External-process two-flag contract:
- `<cmd> --version`: exits 0 and prints the Lean version string (verified
  against `LeanConfig.expected_version`, default `2.5.0`).
- `<cmd> --config <path>`: executes Lean offline in backtesting mode against
  the ephemeral workspace and writes `meta.csv`, `equity.csv`, `trades.csv`,
  and `skipped.csv` inside `results-destination-folder`.
"""
from __future__ import annotations

import csv
import json
import math
import os
import re
import shlex
import shutil
import subprocess
import tempfile
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from backtesting.ports import Artifact, PublicBoundary, ResourceBudget, require_id
from nautilus_backtest.bars import InputError

from .book import MAX_LOSS_PCT_CAP, PricedTrade
from .calendar import is_bar_time
from .ledger import DEFAULT_CAPITAL, LedgerResult, run_ledger, timeline
from .nautilus_runner import BAR_VOLUME, PRICE_PRECISION, instrument_slots

__all__ = [
    "DEFAULT_LEAN_PIN",
    "DEFAULT_MAX_OUTPUT_BYTES",
    "ENGINE_ID",
    "ENGINE_ID_PREFIX",
    "PARITY_CONTRACT_NAME",
    "PARITY_REL_TOL",
    "ExportedWorkspace",
    "LeanConfig",
    "LeanExecutionError",
    "LeanUnavailable",
    "ParityComparison",
    "build_parity_artifact_payload",
    "check_parity",
    "compare_results",
    "default_config",
    "export_workspace",
    "require",
    "run_lean",
    "seal_parity_artifact",
]

ENGINE_ID_PREFIX = "quantconnect-lean"
DEFAULT_LEAN_PIN = "2.5.0"
ENGINE_ID = f"{ENGINE_ID_PREFIX}-{DEFAULT_LEAN_PIN}"
PARITY_REL_TOL = 1e-6
PARITY_CONTRACT_NAME = "vertex.research.engine_parity.v1"
DEFAULT_MAX_OUTPUT_BYTES = 8_000_000
VERSION_TIMEOUT_S = 10.0

_VERSION_RE = re.compile(r"\b(\d+\.\d+(?:\.\d+){0,2})\b")
_FORBIDDEN_CMD_ARGS = ("--live", "--live-mode", "live-mode", "--brokerage", "--cloud")
_INSTALL_HINT = (
    "configure an offline QuantConnect Lean launcher via VERTEX_LEAN_CMD "
    "(e.g. 'dotnet /opt/lean/QuantConnect.Lean.Launcher.dll') and pin VERTEX_LEAN_VERSION"
)


class LeanUnavailable(RuntimeError):
    """QuantConnect Lean external executable is unconfigured, missing, or not the pinned version."""


class LeanExecutionError(RuntimeError):
    """External QuantConnect Lean process failed, timed out, or returned invalid results."""


@dataclass(frozen=True)
class LeanConfig:
    """Validated external-process configuration for an offline QuantConnect Lean run."""

    command: tuple[str, ...]
    expected_version: str = DEFAULT_LEAN_PIN
    budget: ResourceBudget = ResourceBudget()
    max_output_bytes: int = DEFAULT_MAX_OUTPUT_BYTES

    def __post_init__(self) -> None:
        if not isinstance(self.command, tuple) or not self.command:
            raise ValueError("LeanConfig.command must be a non-empty tuple of argv strings")
        for arg in self.command:
            if not isinstance(arg, str) or not arg.strip():
                raise ValueError("LeanConfig.command entries must be non-empty strings")
            lowered = arg.strip().lower()
            if any(
                lowered == flag or lowered.startswith(f"{flag}=")
                for flag in _FORBIDDEN_CMD_ARGS
            ):
                raise ValueError(f"LeanConfig refuses live/broker/cloud argument: {arg}")
        if not isinstance(self.expected_version, str) or not _VERSION_RE.fullmatch(self.expected_version.strip()):
            raise ValueError("LeanConfig.expected_version must be a dotted version string (e.g. '2.5.0')")
        if not isinstance(self.budget, ResourceBudget):
            raise ValueError("LeanConfig.budget must be a ResourceBudget")
        if self.budget.network_allowed or self.budget.execution_allowed:
            raise ValueError("LeanConfig requires ResourceBudget(network_allowed=False, execution_allowed=False)")
        if type(self.max_output_bytes) is not int or not 1 <= self.max_output_bytes <= 64_000_000:
            raise ValueError("LeanConfig.max_output_bytes must be an int in 1..64_000_000")


@dataclass(frozen=True)
class ExportedWorkspace:
    """Paths written into an isolated temporary Lean backtest workspace."""

    root: Path
    data_dir: Path
    results_dir: Path
    algorithm_path: Path
    config_path: Path
    slot_files: tuple[Path, ...]
    input_bytes: int


@dataclass(frozen=True)
class ParityComparison:
    """Structured parity comparison between a reference LedgerResult and a candidate engine result."""

    reference_engine: str
    candidate_engine: str
    tolerance: float
    max_equity_rel_gap: float
    max_pnl_rel_gap: float
    dates_match: bool
    positions_match: bool
    trades_match: bool
    skipped_match: bool
    passed: bool
    reasons: tuple[str, ...]


def default_config() -> LeanConfig:
    """Build LeanConfig from environment variables (`VERTEX_LEAN_CMD`, `VERTEX_LEAN_VERSION`)."""
    raw_cmd = os.environ.get("VERTEX_LEAN_CMD", "").strip()
    expected = os.environ.get("VERTEX_LEAN_VERSION", DEFAULT_LEAN_PIN).strip() or DEFAULT_LEAN_PIN
    if raw_cmd:
        parts = tuple(shlex.split(raw_cmd))
        if not parts:
            raise LeanUnavailable(f"VERTEX_LEAN_CMD is empty; {_INSTALL_HINT}")
        return LeanConfig(command=parts, expected_version=expected)
    found = shutil.which("lean-launcher") or shutil.which("QuantConnect.Lean.Launcher")
    if found:
        return LeanConfig(command=(found,), expected_version=expected)
    raise LeanUnavailable(f"VERTEX_LEAN_CMD is not set and no offline Lean launcher was found on PATH; {_INSTALL_HINT}")


def _scrubbed_env(workspace: Path) -> dict[str, str]:
    """Minimal allowlisted environment for the external Lean process (no secrets or broker keys)."""
    home = workspace / "home"
    tmp = workspace / "tmp"
    home.mkdir(parents=True, exist_ok=True)
    tmp.mkdir(parents=True, exist_ok=True)
    env: dict[str, str] = {
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "TZ": "UTC",
        "HOME": str(home),
        "TMPDIR": str(tmp),
        "DOTNET_CLI_HOME": str(home),
        "DOTNET_CLI_TELEMETRY_OPTOUT": "1",
        "DOTNET_NOLOGO": "1",
        "VERTEX_LEAN_WORKSPACE": str(workspace),
        "VERTEX_LEAN_RESULTS_DIR": str(workspace / "results"),
    }
    path_val = os.environ.get("PATH")
    if path_val:
        env["PATH"] = path_val
    return env


def _resolve_executable(executable: str) -> str:
    if os.path.sep in executable or (os.path.altsep and os.path.altsep in executable):
        candidate = Path(executable)
        if not candidate.is_file() or not os.access(candidate, os.X_OK):
            raise LeanUnavailable(f"Lean executable not found or not executable: {executable}")
        return str(candidate)
    found = shutil.which(executable)
    if not found:
        raise LeanUnavailable(f"Lean executable not found on PATH: {executable}")
    return found


def _version_matches(actual: str, expected: str) -> bool:
    return actual == expected or actual.startswith(f"{expected}.")


def _extract_version(text: str) -> str | None:
    match = _VERSION_RE.search(text)
    return match.group(1) if match else None


def require(config: LeanConfig | None = None) -> str:
    """Verify the external Lean executable is available and matches the pinned version.

    Returns the verified version string (e.g. ``"2.5.0.0"``) or raises `LeanUnavailable`.
    """
    cfg = config if config is not None else default_config()
    resolved = _resolve_executable(cfg.command[0])
    argv = [resolved, *cfg.command[1:], "--version"]
    probe_dir = Path(tempfile.mkdtemp(prefix="vertex-lean-probe-"))
    try:
        try:
            proc = subprocess.run(
                argv,
                cwd=str(probe_dir),
                env=_scrubbed_env(probe_dir),
                capture_output=True,
                text=True,
                timeout=min(VERSION_TIMEOUT_S, cfg.budget.maximum_wall_ms / 1000.0),
                check=False,
                shell=False,
            )
        except OSError as exc:
            raise LeanUnavailable(f"Failed to start Lean executable {resolved}: {exc}") from exc
        except subprocess.TimeoutExpired as exc:
            raise LeanUnavailable(f"Lean version probe timed out after {exc.timeout}s") from exc
    finally:
        shutil.rmtree(probe_dir, ignore_errors=True)
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip()[:240]
        raise LeanUnavailable(f"Lean version check failed (exit {proc.returncode}): {detail}")
    combined = f"{proc.stdout}\n{proc.stderr}"
    found = _extract_version(combined)
    if found is None:
        raise LeanUnavailable(f"Lean version check returned no recognizable version: {combined.strip()[:160]}")
    if not _version_matches(found, cfg.expected_version):
        raise LeanUnavailable(
            f"QuantConnect Lean {found} found, {cfg.expected_version} is pinned; {_INSTALL_HINT}"
        )
    return found


def _lean_timestamp(bar_key: str) -> str:
    """Convert a qc-ports bar key ('YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM') to Lean CSV time ('YYYYMMDD HH:MM')."""
    if is_bar_time(bar_key):
        dt = datetime.fromisoformat(bar_key)
        return dt.strftime("%Y%m%d %H:%M")
    dt = datetime.fromisoformat(bar_key)
    return dt.strftime("%Y%m%d 16:00")


def _lean_algorithm_source() -> str:
    """Generate the self-contained offline Lean Python QCAlgorithm for qc-ports parity runs."""
    return '''"""Auto-generated offline QuantConnect Lean QCAlgorithm for Vertex qc-ports parity."""
from __future__ import annotations

import csv
import math
from datetime import datetime
from pathlib import Path

from AlgorithmImports import *  # noqa: F403


def _contracts_for(equity: float, cash: float, max_loss_pct: float, max_loss: float, cash_need: float) -> int:
    if max_loss_pct > 2.0:
        raise ValueError("maxLossPct above 2 is refused")
    if equity <= 0 or cash <= 0 or max_loss <= 0 or cash_need <= 0:
        return 0
    by_risk = math.floor(equity * (max_loss_pct / 100.0) / max_loss)
    by_cash = math.floor(cash / cash_need)
    return max(0, min(by_risk, by_cash))


class SlotMarkData(PythonData):  # noqa: F405
    """Local CSV custom data for one non-overlapping qc-ports spread instrument slot (or CLOCK)."""

    def GetSource(self, config, date, isLiveMode):
        data_root = Path(Globals.DataFolder) / "custom" / "qc_ports" / "slots"  # noqa: F405
        source = str(data_root / f"{config.Symbol.Value}.csv")
        return SubscriptionDataSource(  # noqa: F405
            source, SubscriptionTransportMedium.LocalFile, FileFormat.Csv  # noqa: F405
        )

    def Reader(self, config, line, date, isLiveMode):
        if not line or line.startswith("time,"):
            return None
        parts = line.strip().split(",")
        if len(parts) < 7:
            return None
        bar = SlotMarkData()
        bar.Symbol = config.Symbol
        bar.Time = datetime.strptime(parts[0], "%Y%m%d %H:%M")
        bar.Value = float(parts[4])
        bar["bar_key"] = parts[6]
        return bar


class QcPortsFeeModel(FeeModel):  # noqa: F405
    """Per-contract USD fee model matching Vertex qc-ports book.py costs."""

    def __init__(self, fee_lookup):
        super().__init__()
        self._fee_lookup = fee_lookup

    def GetOrderFee(self, parameters):
        qty = abs(float(parameters.Order.Quantity))
        per_contract = float(self._fee_lookup.get(parameters.Order.Tag, 0.0))
        return OrderFee(CashAmount(round(qty * per_contract, 2), "USD"))  # noqa: F405


class QcPortsParityAlgorithm(QCAlgorithm):  # noqa: F405
    """Replays Vertex qc-ports priced spread marks in Lean and writes CSV parity outputs."""

    def Initialize(self):
        self._data_dir = Path(Globals.DataFolder) / "custom" / "qc_ports"  # noqa: F405
        self._results_dir = Path(self.GetParameter("results_dir"))
        self._results_dir.mkdir(parents=True, exist_ok=True)
        self._capital = float(self.GetParameter("capital"))
        self._version = str(self.GetParameter("engine_version") or "2.5.0")

        with (self._data_dir / "timeline.csv").open("r", encoding="utf-8", newline="") as handle:
            rows = list(csv.DictReader(handle))
        self._timeline = [row["bar_key"] for row in rows]
        self._lean_to_key = {row["lean_time"]: row["bar_key"] for row in rows}

        first_dt = datetime.strptime(rows[0]["lean_time"], "%Y%m%d %H:%M")
        last_dt = datetime.strptime(rows[-1]["lean_time"], "%Y%m%d %H:%M")
        self.SetStartDate(first_dt.year, first_dt.month, first_dt.day)
        self.SetEndDate(last_dt.year, last_dt.month, last_dt.day)
        self.SetCash(self._capital)

        self._schedule = []
        slots = set()
        with (self._data_dir / "schedule.csv").open("r", encoding="utf-8", newline="") as handle:
            for row in csv.DictReader(handle):
                item = {
                    "trade_id": int(row["trade_id"]),
                    "slot": row["slot"],
                    "symbol": row["symbol"],
                    "structure": row["structure"],
                    "expiry": row["expiry"],
                    "far_expiry": row["far_expiry"] or "",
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
                }
                self._schedule.append(item)
                slots.add(item["slot"])

        self._entering = {}
        self._exiting = {}
        for item in sorted(self._schedule, key=lambda t: t["trade_id"]):
            self._entering.setdefault(item["entry_date"], []).append(item)
            self._exiting.setdefault(item["exit_date"], []).append(item)

        self._fee_by_tag = {}
        self._trade_by_tag = {}
        self._slot_symbols = {}
        clock_sec = self.AddData(SlotMarkData, "CLOCK", Resolution.Minute)  # noqa: F405
        self._clock_symbol = clock_sec.Symbol
        for slot in sorted(slots):
            security = self.AddData(SlotMarkData, slot, Resolution.Minute)  # noqa: F405
            security.SetFeeModel(QcPortsFeeModel(self._fee_by_tag))
            self._slot_symbols[slot] = security.Symbol

        self._open = {}
        self._last_mark = {}
        self._equity_rows = []
        self._trade_rows = []
        self._skipped_rows = []
        self._unfilled = 0

    def _cash(self) -> float:
        return float(self.Portfolio.CashBook["USD"].Amount)

    def _refresh_marks(self, data) -> None:
        for tid, info in self._open.items():
            sym = self._slot_symbols[info["trade"]["slot"]]
            if data.ContainsKey(sym) and data[sym] is not None:
                self._last_mark[tid] = float(data[sym].Value)

    def _held_value(self) -> float:
        return sum(info["contracts"] * self._last_mark[tid] for tid, info in self._open.items())

    def OnData(self, data):
        self._refresh_marks(data)
        if not data.ContainsKey(self._clock_symbol):
            return
        stamp = self.Time.strftime("%Y%m%d %H:%M")
        day = self._lean_to_key.get(stamp)
        if day is None:
            return
        for item in self._exiting.get(day, ()):
            tid = item["trade_id"]
            if tid in self._open:
                tag = f"exit:{tid}"
                self._fee_by_tag[tag] = item["exit_fee"]
                self._trade_by_tag[tag] = ("exit", item)
                self.MarketOrder(self._slot_symbols[item["slot"]], -self._open[tid]["contracts"], tag=tag)
        cash = round(self._cash(), 2)
        sizing = round(cash + self._held_value(), 2)
        for item in self._entering.get(day, ()):
            contracts = _contracts_for(
                sizing, cash, item["max_loss_pct"], item["max_loss"], item["entry_price"] + item["entry_fee"]
            )
            if contracts == 0:
                self._skipped_rows.append({
                    "id": item["trade_id"],
                    "symbol": item["symbol"],
                    "entryDate": day,
                    "reason": "size",
                })
                continue
            cash = round(cash - contracts * item["entry_price"] - round(contracts * item["entry_fee"], 2), 2)
            tag = f"entry:{item['trade_id']}"
            self._fee_by_tag[tag] = item["entry_fee"]
            self._trade_by_tag[tag] = ("entry", item)
            self.MarketOrder(self._slot_symbols[item["slot"]], contracts, tag=tag)
        self._equity_rows.append({
            "bar_key": day,
            "equity": self._cash() + self._held_value(),
            "open_positions": len(self._open),
        })

    def OnOrderEvent(self, orderEvent):
        if orderEvent.Status != OrderStatus.Filled:  # noqa: F405
            return
        order = self.Transactions.GetOrderById(orderEvent.OrderId)
        action, item = self._trade_by_tag[order.Tag]
        qty = abs(int(orderEvent.FillQuantity))
        px = float(orderEvent.FillPrice)
        fee = float(orderEvent.OrderFee.Value.Amount)
        if action == "entry":
            self._open[item["trade_id"]] = {"trade": item, "contracts": qty, "price": px, "fee": fee}
            self._last_mark[item["trade_id"]] = px
            return
        entry = self._open.pop(item["trade_id"])
        if qty != entry["contracts"]:
            self._unfilled += 1
            return
        pnl = round(qty * (px - entry["price"]) - entry["fee"] - fee, 2)
        self._trade_rows.append({
            "id": item["trade_id"],
            "symbol": item["symbol"],
            "structure": item["structure"],
            "expiry": item["expiry"],
            "farExpiry": item["far_expiry"],
            "longStrike": item["long_strike"],
            "shortStrike": item["short_strike"],
            "entryDate": item["entry_date"],
            "exitDate": item["exit_date"],
            "contracts": qty,
            "entryPrice": entry["price"],
            "exitPrice": px,
            "entryFee": entry["fee"],
            "exitFee": fee,
            "pnl": pnl,
            "returnOnRisk": pnl / (qty * item["max_loss"]),
            "exitReason": item["exit_reason"],
        })

    def OnEndOfAlgorithm(self):
        with (self._results_dir / "meta.csv").open("w", encoding="utf-8", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=["key", "value"])
            writer.writeheader()
            for key, value in (
                ("status", "ok"),
                ("engine_version", self._version),
                ("capital", repr(self._capital)),
                ("open_remaining", str(len(self._open))),
                ("unfilled_orders", str(self._unfilled)),
            ):
                writer.writerow({"key": key, "value": value})

        with (self._results_dir / "equity.csv").open("w", encoding="utf-8", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=["bar_key", "equity", "open_positions"])
            writer.writeheader()
            writer.writerows(self._equity_rows)

        trade_fields = [
            "id", "symbol", "structure", "expiry", "farExpiry", "longStrike", "shortStrike",
            "entryDate", "exitDate", "contracts", "entryPrice", "exitPrice", "entryFee",
            "exitFee", "pnl", "returnOnRisk", "exitReason",
        ]
        with (self._results_dir / "trades.csv").open("w", encoding="utf-8", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=trade_fields)
            writer.writeheader()
            writer.writerows(self._trade_rows)

        with (self._results_dir / "skipped.csv").open("w", encoding="utf-8", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=["id", "symbol", "entryDate", "reason"])
            writer.writeheader()
            writer.writerows(self._skipped_rows)
'''


def _validate_inputs(
    trades: Sequence[PricedTrade],
    capital: float,
    dates: Iterable[str] | None,
    budget: ResourceBudget,
) -> tuple[tuple[str, ...], list[PricedTrade]]:
    if not capital > 0 or not math.isfinite(capital):
        raise ValueError("capital must be above 0")
    days = timeline(trades, dates)
    if not days:
        raise InputError("Nothing to run: no dates")
    ordered = sorted(trades, key=lambda item: item.trade_id)
    total_marks = 0
    for trade in ordered:
        if not trade.marks or trade.marks[0][0] != trade.entry_date:
            raise ValueError(f"qc-ports lean: trade {trade.trade_id} has no mark on its entry day")
        if trade.max_loss_pct > MAX_LOSS_PCT_CAP:
            raise ValueError(f"qc-ports lean: maxLossPct above {MAX_LOSS_PCT_CAP:g} is refused")
        if not (trade.max_loss > 0 and math.isfinite(trade.max_loss)):
            raise ValueError(f"qc-ports lean: trade {trade.trade_id} has invalid max_loss")
        total_marks += len(trade.marks)
    if len(days) + total_marks > budget.maximum_events:
        raise ValueError(
            f"qc-ports lean: event budget exceeded ({len(days) + total_marks} > {budget.maximum_events})"
        )
    return days, ordered


def export_workspace(
    workspace: Path,
    trades: Sequence[PricedTrade],
    capital: float,
    dates: Iterable[str] | None = None,
    *,
    budget: ResourceBudget = ResourceBudget(),
    engine_version: str = DEFAULT_LEAN_PIN,
) -> ExportedWorkspace:
    """Export priced spread trades into an isolated Lean-format workspace directory."""
    days, ordered = _validate_inputs(trades, capital, dates, budget)
    data_dir = workspace / "data"
    custom_dir = data_dir / "custom" / "qc_ports"
    slots_dir = custom_dir / "slots"
    algo_dir = workspace / "algorithm"
    cfg_dir = workspace / "config"
    results_dir = workspace / "results"
    for directory in (slots_dir, algo_dir, cfg_dir, results_dir):
        directory.mkdir(parents=True, exist_ok=True)

    timeline_path = custom_dir / "timeline.csv"
    with timeline_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=["bar_key", "lean_time"])
        writer.writeheader()
        for day in days:
            writer.writerow({"bar_key": day, "lean_time": _lean_timestamp(day)})

    slot_of = instrument_slots(ordered)
    schedule_path = custom_dir / "schedule.csv"
    schedule_fields = [
        "trade_id", "slot", "symbol", "structure", "expiry", "far_expiry",
        "long_strike", "short_strike", "width", "entry_date", "exit_date",
        "entry_price", "exit_price", "entry_fee", "exit_fee",
        "max_loss", "max_loss_pct", "exit_reason",
    ]
    slot_rows: dict[str, list[tuple[str, str, float]]] = {}
    with schedule_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=schedule_fields)
        writer.writeheader()
        for trade in ordered:
            slot_name = f"S{slot_of[trade.trade_id] + 1}"
            writer.writerow({
                "trade_id": trade.trade_id,
                "slot": slot_name,
                "symbol": trade.symbol,
                "structure": trade.structure,
                "expiry": trade.expiry,
                "far_expiry": trade.far_expiry or "",
                "long_strike": trade.long_strike,
                "short_strike": trade.short_strike,
                "width": trade.width,
                "entry_date": trade.entry_date,
                "exit_date": trade.exit_date,
                "entry_price": round(trade.entry_price, PRICE_PRECISION),
                "exit_price": round(trade.exit_price, PRICE_PRECISION),
                "entry_fee": round(trade.entry_fee, PRICE_PRECISION),
                "exit_fee": round(trade.exit_fee, PRICE_PRECISION),
                "max_loss": trade.max_loss,
                "max_loss_pct": trade.max_loss_pct,
                "exit_reason": trade.exit_reason,
            })
            rows = slot_rows.setdefault(slot_name, [])
            for day, mark in trade.marks:
                rows.append((day, _lean_timestamp(day), round(mark, PRICE_PRECISION)))

    clock_path = slots_dir / "CLOCK.csv"
    with clock_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=["time", "open", "high", "low", "close", "volume", "bar_key"])
        writer.writeheader()
        for day in days:
            writer.writerow({
                "time": _lean_timestamp(day),
                "open": "1.00",
                "high": "1.00",
                "low": "1.00",
                "close": "1.00",
                "volume": BAR_VOLUME,
                "bar_key": day,
            })

    slot_files: list[Path] = [clock_path]
    for slot_name in sorted(slot_rows):
        slot_path = slots_dir / f"{slot_name}.csv"
        with slot_path.open("w", encoding="utf-8", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=["time", "open", "high", "low", "close", "volume", "bar_key"])
            writer.writeheader()
            for day, lean_time, mark in sorted(slot_rows[slot_name], key=lambda item: item[0]):
                px = f"{mark:.{PRICE_PRECISION}f}"
                writer.writerow({
                    "time": lean_time,
                    "open": px,
                    "high": px,
                    "low": px,
                    "close": px,
                    "volume": BAR_VOLUME,
                    "bar_key": day,
                })
        slot_files.append(slot_path)

    algorithm_path = algo_dir / "qc_ports_parity_algo.py"
    algorithm_path.write_text(_lean_algorithm_source(), encoding="utf-8")

    # Ephemeral QuantConnect Lean launcher configuration (deleted with temp workspace).
    config_path = cfg_dir / "lean-launcher.json"  # json-data-ignore: ephemeral Lean launcher config in temp workspace, not app data
    launcher_config = {
        "environment": "backtesting",
        "live-mode": False,
        "algorithm-type-name": "QcPortsParityAlgorithm",
        "algorithm-language": "Python",
        "algorithm-location": str(algorithm_path),
        "data-folder": str(data_dir),
        "results-destination-folder": str(results_dir),
        "log-handler": "ConsoleLogHandler",
        "messaging-handler": "QuantConnect.Messaging.Messaging",
        "job-queue-handler": "QuantConnect.Queues.JobQueue",
        "api-handler": "QuantConnect.Api.Api",
        "data-provider": "QuantConnect.Lean.Engine.DataFeeds.DefaultDataProvider",
        "parameters": {
            "capital": repr(float(capital)),
            "results_dir": str(results_dir),
            "engine_version": engine_version,
        },
    }
    config_path.write_text(json.dumps(launcher_config, indent=2, sort_keys=True), encoding="utf-8")

    written = [timeline_path, schedule_path, algorithm_path, config_path, *slot_files]
    total_bytes = sum(path.stat().st_size for path in written)
    if total_bytes > budget.maximum_input_bytes:
        raise ValueError(
            f"qc-ports lean: input byte budget exceeded ({total_bytes} > {budget.maximum_input_bytes})"
        )
    return ExportedWorkspace(
        root=workspace,
        data_dir=data_dir,
        results_dir=results_dir,
        algorithm_path=algorithm_path,
        config_path=config_path,
        slot_files=tuple(slot_files),
        input_bytes=total_bytes,
    )


def _read_bounded_csv(path: Path, root: Path, max_bytes: int) -> list[dict[str, str]]:
    if not path.exists() and not path.is_symlink():
        raise LeanExecutionError(f"qc-ports lean: missing result file {path.name}")
    if path.is_symlink():
        raise LeanExecutionError(f"qc-ports lean: refused symlink result file {path.name}")
    resolved = path.resolve()
    root_resolved = root.resolve()
    if root_resolved not in resolved.parents:
        raise LeanExecutionError(f"qc-ports lean: result file escapes workspace: {path.name}")
    size = path.stat().st_size
    if size > max_bytes:
        raise LeanExecutionError(f"qc-ports lean: result file {path.name} exceeds byte limit ({size} > {max_bytes})")
    with path.open("r", encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle))


def _parse_finite(raw: str, field: str) -> float:
    try:
        value = float(raw)
    except (TypeError, ValueError) as exc:
        raise LeanExecutionError(f"qc-ports lean: invalid numeric {field}: {raw!r}") from exc
    if not math.isfinite(value):
        raise LeanExecutionError(f"qc-ports lean: non-finite {field}: {raw!r}")
    return value


def _parse_int(raw: str, field: str) -> int:
    try:
        return int(raw)
    except (TypeError, ValueError) as exc:
        raise LeanExecutionError(f"qc-ports lean: invalid integer {field}: {raw!r}") from exc


def _parse_results(
    results_dir: Path,
    expected_days: tuple[str, ...],
    capital: float,
    expected_version: str,
    max_output_bytes: int,
) -> LedgerResult:
    meta_rows = _read_bounded_csv(results_dir / "meta.csv", results_dir, max_output_bytes)
    meta = {row["key"]: row["value"] for row in meta_rows if "key" in row and "value" in row}
    if meta.get("status") != "ok":
        raise LeanExecutionError(f"qc-ports lean: bad run status {meta.get('status')!r}")
    unfilled = _parse_int(meta.get("unfilled_orders", "0"), "unfilled_orders")
    if unfilled != 0:
        raise LeanExecutionError(f"qc-ports lean: {unfilled} orders not fully filled")
    open_remaining = _parse_int(meta.get("open_remaining", "0"), "open_remaining")
    if open_remaining != 0:
        raise LeanExecutionError(f"qc-ports lean: {open_remaining} trades open after the last run day")
    reported_version = meta.get("engine_version", "").strip()
    if not reported_version or not _version_matches(reported_version, expected_version):
        raise LeanExecutionError(
            f"qc-ports lean: result version {reported_version!r} does not match pinned {expected_version!r}"
        )

    equity_rows = _read_bounded_csv(results_dir / "equity.csv", results_dir, max_output_bytes)
    if len(equity_rows) != len(expected_days):
        raise LeanExecutionError(f"qc-ports lean: marked {len(equity_rows)} of {len(expected_days)} days")
    dates: list[str] = []
    equity: list[float] = []
    positions: list[int] = []
    for row in equity_rows:
        dates.append(row["bar_key"])
        equity.append(_parse_finite(row["equity"], "equity"))
        count = _parse_int(row["open_positions"], "open_positions")
        if count < 0:
            raise LeanExecutionError(f"qc-ports lean: negative open_positions {count}")
        positions.append(count)
    if tuple(dates) != expected_days:
        raise LeanExecutionError("qc-ports lean: returned dates do not match run timeline")

    trade_rows = _read_bounded_csv(results_dir / "trades.csv", results_dir, max_output_bytes)
    records: list[dict[str, Any]] = []
    for row in trade_rows:
        record: dict[str, Any] = {
            "id": _parse_int(row["id"], "id"),
            "symbol": row["symbol"],
            "structure": row["structure"],
            "expiry": row["expiry"],
            "longStrike": _parse_finite(row["longStrike"], "longStrike"),
            "shortStrike": _parse_finite(row["shortStrike"], "shortStrike"),
            "entryDate": row["entryDate"],
            "exitDate": row["exitDate"],
            "contracts": _parse_int(row["contracts"], "contracts"),
            "entryPrice": _parse_finite(row["entryPrice"], "entryPrice"),
            "exitPrice": _parse_finite(row["exitPrice"], "exitPrice"),
            "entryFee": _parse_finite(row["entryFee"], "entryFee"),
            "exitFee": _parse_finite(row["exitFee"], "exitFee"),
            "pnl": _parse_finite(row["pnl"], "pnl"),
            "returnOnRisk": _parse_finite(row["returnOnRisk"], "returnOnRisk"),
            "exitReason": row["exitReason"],
        }
        far = row.get("farExpiry", "").strip()
        if far:
            record["farExpiry"] = far
        records.append(record)
    records.sort(key=lambda item: (item["exitDate"], item["id"]))

    skipped_rows = _read_bounded_csv(results_dir / "skipped.csv", results_dir, max_output_bytes)
    skipped = tuple(
        {
            "id": _parse_int(row["id"], "id"),
            "symbol": row["symbol"],
            "entryDate": row["entryDate"],
            "reason": row["reason"],
        }
        for row in skipped_rows
    )

    return LedgerResult(
        expected_days,
        tuple(equity),
        tuple(positions),
        tuple(records),
        skipped,
        capital=float(capital),
        engine=f"{ENGINE_ID_PREFIX}-{reported_version}",
    )


def run_lean(
    trades: Sequence[PricedTrade],
    capital: float = DEFAULT_CAPITAL,
    dates: Iterable[str] | None = None,
    *,
    config: LeanConfig | None = None,
) -> LedgerResult:
    """Same contract as `ledger.run_ledger` and `nautilus_runner.run_nautilus`, run in external Lean."""
    cfg = config if config is not None else default_config()
    days, _ = _validate_inputs(trades, capital, dates, cfg.budget)
    verified_version = require(cfg)
    resolved = _resolve_executable(cfg.command[0])

    workspace = Path(tempfile.mkdtemp(prefix="vertex-lean-parity-"))
    try:
        exported = export_workspace(
            workspace,
            trades,
            capital,
            days,
            budget=cfg.budget,
            engine_version=verified_version,
        )
        argv = [resolved, *cfg.command[1:], "--config", str(exported.config_path)]
        timeout_s = cfg.budget.maximum_wall_ms / 1000.0
        try:
            proc = subprocess.run(
                argv,
                cwd=str(workspace),
                env=_scrubbed_env(workspace),
                capture_output=True,
                text=True,
                timeout=timeout_s,
                check=False,
                shell=False,
            )
        except OSError as exc:
            raise LeanExecutionError(f"qc-ports lean: failed to spawn {resolved}: {exc}") from exc
        except subprocess.TimeoutExpired as exc:
            raise LeanExecutionError(f"qc-ports lean: external process timed out after {timeout_s:g}s") from exc

        stdio_bytes = len(proc.stdout.encode("utf-8")) + len(proc.stderr.encode("utf-8"))
        if stdio_bytes > cfg.max_output_bytes:
            raise LeanExecutionError(
                f"qc-ports lean: stdout/stderr exceeds byte limit ({stdio_bytes} > {cfg.max_output_bytes})"
            )
        if proc.returncode != 0:
            stderr = (proc.stderr or proc.stdout or "").strip()[:400]
            raise LeanExecutionError(f"qc-ports lean: external process exited with code {proc.returncode}: {stderr}")

        return _parse_results(
            exported.results_dir,
            days,
            capital,
            cfg.expected_version,
            cfg.max_output_bytes,
        )
    finally:
        shutil.rmtree(workspace, ignore_errors=True)


def _rel_gap(left: float, right: float) -> float:
    return 0.0 if left == right else abs(left - right) / max(abs(left), abs(right), 1e-12)


def compare_results(
    reference: LedgerResult,
    candidate: LedgerResult,
    *,
    rel_tol: float = PARITY_REL_TOL,
) -> ParityComparison:
    """Compare two LedgerResults using the qc-ports parity contract (`1e-6` relative tolerance)."""
    reasons: list[str] = []
    if _rel_gap(float(reference.capital), float(candidate.capital)) > rel_tol:
        reasons.append(f"capital differs ({reference.capital} vs {candidate.capital})")

    dates_match = reference.dates == candidate.dates
    if not dates_match:
        reasons.append(f"dates differ ({len(reference.dates)} vs {len(candidate.dates)})")

    positions_match = reference.open_positions == candidate.open_positions
    if not positions_match:
        reasons.append("open_positions differ")

    skipped_match = reference.skipped == candidate.skipped
    if not skipped_match:
        reasons.append(f"skipped differ ({len(reference.skipped)} vs {len(candidate.skipped)})")

    if len(reference.equity) == len(candidate.equity):
        max_eq_gap = max((_rel_gap(a, b) for a, b in zip(reference.equity, candidate.equity, strict=True)), default=0.0)
    else:
        max_eq_gap = float("inf")
        reasons.append(f"equity length differs ({len(reference.equity)} vs {len(candidate.equity)})")
    if max_eq_gap > rel_tol:
        reasons.append(f"equity max relative gap {max_eq_gap:.3g} exceeds {rel_tol:.3g}")

    trades_match = len(reference.trades) == len(candidate.trades)
    max_pnl_gap = 0.0
    if not trades_match:
        reasons.append(f"trade count differs ({len(reference.trades)} vs {len(candidate.trades)})")
    else:
        for want, got in zip(reference.trades, candidate.trades, strict=True):
            want_exact = {k: v for k, v in want.items() if k not in ("pnl", "returnOnRisk")}
            got_exact = {k: v for k, v in got.items() if k not in ("pnl", "returnOnRisk")}
            if want_exact != got_exact:
                trades_match = False
                reasons.append(f"trade {want.get('id')} fields differ")
                break
            pnl_gap = _rel_gap(float(want["pnl"]), float(got["pnl"]))
            ror_gap = _rel_gap(float(want["returnOnRisk"]), float(got["returnOnRisk"]))
            max_pnl_gap = max(max_pnl_gap, pnl_gap)
            if pnl_gap > rel_tol or ror_gap > rel_tol:
                trades_match = False
                reasons.append(f"trade {want.get('id')} pnl/ror gap ({pnl_gap:.3g}/{ror_gap:.3g}) exceeds {rel_tol:.3g}")
                break

    passed = (
        not reasons
        and dates_match
        and positions_match
        and skipped_match
        and trades_match
        and max_eq_gap <= rel_tol
    )
    return ParityComparison(
        reference_engine=reference.engine,
        candidate_engine=candidate.engine,
        tolerance=rel_tol,
        max_equity_rel_gap=max_eq_gap,
        max_pnl_rel_gap=max_pnl_gap,
        dates_match=dates_match,
        positions_match=positions_match,
        trades_match=trades_match,
        skipped_match=skipped_match,
        passed=passed,
        reasons=tuple(reasons),
    )


def check_parity(
    trades: Sequence[PricedTrade],
    *,
    capital: float = DEFAULT_CAPITAL,
    dates: Iterable[str] | None = None,
    config: LeanConfig | None = None,
    include_nautilus: bool = False,
    rel_tol: float = PARITY_REL_TOL,
) -> dict[str, Any]:
    """Run Ledger + Lean (and optionally Nautilus) parity verification over the same priced trades."""
    ledger = run_ledger(trades, capital, dates=dates)
    lean = run_lean(trades, capital, dates=dates, config=config)
    lean_vs_ledger = compare_results(ledger, lean, rel_tol=rel_tol)
    report: dict[str, Any] = {
        "ledger": ledger,
        "lean": lean,
        "leanVsLedger": lean_vs_ledger,
        "passed": lean_vs_ledger.passed,
    }
    if include_nautilus:
        from .nautilus_runner import run_nautilus

        nautilus = run_nautilus(trades, capital, dates=dates)
        lean_vs_nautilus = compare_results(nautilus, lean, rel_tol=rel_tol)
        report["nautilus"] = nautilus
        report["leanVsNautilus"] = lean_vs_nautilus
        report["passed"] = lean_vs_ledger.passed and lean_vs_nautilus.passed
    return report


def build_parity_artifact_payload(
    comparison: ParityComparison,
    reference: LedgerResult,
    candidate: LedgerResult,
    *,
    run_id: str,
    budget: ResourceBudget = ResourceBudget(),
) -> dict[str, Any]:
    """Build a deterministic, research-only parity evidence payload for `PublicBoundary` sealing."""
    require_id(run_id)
    if budget.network_allowed or budget.execution_allowed:
        raise ValueError("parity artifact requires ResourceBudget(network_allowed=False, execution_allowed=False)")
    return {
        "schemaVersion": "1.0.0",
        "runId": run_id,
        "researchOnly": True,
        "executionAuthority": False,
        "referenceEngine": comparison.reference_engine,
        "candidateEngine": comparison.candidate_engine,
        "tolerance": comparison.tolerance,
        "passed": comparison.passed,
        "datesMatch": comparison.dates_match,
        "positionsMatch": comparison.positions_match,
        "tradesMatch": comparison.trades_match,
        "skippedMatch": comparison.skipped_match,
        "maxEquityRelGap": comparison.max_equity_rel_gap,
        "maxPnlRelGap": comparison.max_pnl_rel_gap,
        "reasons": list(comparison.reasons),
        "summary": {
            "days": len(reference.dates),
            "capital": float(reference.capital),
            "referenceTrades": len(reference.trades),
            "candidateTrades": len(candidate.trades),
            "referenceFinalEquity": float(reference.equity[-1]) if reference.equity else float(reference.capital),
            "candidateFinalEquity": float(candidate.equity[-1]) if candidate.equity else float(candidate.capital),
        },
        "resourceBudget": {
            "maximumInputBytes": budget.maximum_input_bytes,
            "maximumEvents": budget.maximum_events,
            "maximumMemoryBytes": budget.maximum_memory_bytes,
            "maximumCpuMs": budget.maximum_cpu_ms,
            "maximumWallMs": budget.maximum_wall_ms,
            "networkAllowed": False,
            "executionAllowed": False,
        },
    }


def seal_parity_artifact(
    boundary: PublicBoundary,
    comparison: ParityComparison,
    reference: LedgerResult,
    candidate: LedgerResult,
    *,
    run_id: str,
    budget: ResourceBudget = ResourceBudget(),
    contract_name: str = PARITY_CONTRACT_NAME,
    validate_public: bool = False,
) -> Artifact:
    """Seal an engine-parity report through `backtesting.ports.PublicBoundary`."""
    payload = build_parity_artifact_payload(comparison, reference, candidate, run_id=run_id, budget=budget)
    if validate_public:
        return boundary.public(contract_name, payload)
    return boundary.internal(contract_name, payload)
