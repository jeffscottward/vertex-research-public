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
import errno
import io
import json
import math
import os
import re
import resource
import shlex
import shutil
import signal
import stat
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
    "PRICE_BASIS_OFFSET",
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
# Constant positive quote offset so worthless 0.00 expirations never trigger
# Lean's SecurityPriceZero order rejection; reversed identically in cash/PnL.
PRICE_BASIS_OFFSET = 1000.0

_VERSION_RE = re.compile(r"\b(\d+\.\d+(?:\.\d+){0,2})\b")
_FORBIDDEN_EXACT = frozenset({
    "-c",
    "--config",
    "--environment",
    "--live",
    "--live-mode",
    "live-mode",
    "--brokerage",
    "--brokerage-handler",
    "--live-mode-brokerage",
    "--transaction-handler",
    "--data-queue-handler",
    "--api-access-token",
    "--job-user-id",
    "--cloud",
    "--data-folder",
    "--results-destination-folder",
})
_FORBIDDEN_SUBSTRINGS = ("--live", "live-mode", "brokerage", "--cloud")
_INSTALL_HINT = (
    "configure an offline QuantConnect Lean launcher via VERTEX_LEAN_CMD "
    "(e.g. 'dotnet /opt/lean/QuantConnect.Lean.Launcher.dll') and pin VERTEX_LEAN_VERSION"
)

_META_HEADERS = ("key", "value")
_EQUITY_HEADERS = ("bar_key", "equity", "open_positions")
_TRADE_HEADERS = (
    "id", "symbol", "structure", "expiry", "farExpiry", "longStrike", "shortStrike",
    "entryDate", "exitDate", "contracts", "entryPrice", "exitPrice", "entryFee",
    "exitFee", "pnl", "returnOnRisk", "exitReason",
)
_SKIPPED_HEADERS = ("id", "symbol", "entryDate", "reason")


class LeanUnavailable(RuntimeError):
    """QuantConnect Lean external executable is unconfigured, missing, or not the pinned version."""


class LeanExecutionError(RuntimeError):
    """External QuantConnect Lean process failed, timed out, or returned invalid results."""


def _is_forbidden_arg(arg: str) -> bool:
    lowered = arg.strip().lower()
    flag = re.split(r"[=:]", lowered, maxsplit=1)[0]
    if flag in _FORBIDDEN_EXACT or lowered in _FORBIDDEN_EXACT:
        return True
    if lowered.startswith("-c") and len(lowered) > 2 and not lowered.startswith("--"):
        return True
    return any(token in flag for token in _FORBIDDEN_SUBSTRINGS)

@dataclass(frozen=True)
class LeanConfig:
    """Validated external-process configuration for an offline QuantConnect Lean run."""

    command: tuple[str, ...]
    expected_version: str = DEFAULT_LEAN_PIN
    budget: ResourceBudget = ResourceBudget()
    max_output_bytes: int = DEFAULT_MAX_OUTPUT_BYTES
    data_folder: Path | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.command, tuple) or not self.command:
            raise ValueError("LeanConfig.command must be a non-empty tuple of argv strings")
        for arg in self.command:
            if not isinstance(arg, str) or not arg.strip():
                raise ValueError("LeanConfig.command entries must be non-empty strings")
            if _is_forbidden_arg(arg):
                raise ValueError(f"LeanConfig refuses live/broker/cloud/config-override argument: {arg}")
        if (
            not isinstance(self.expected_version, str)
            or self.expected_version != self.expected_version.strip()
            or not _VERSION_RE.fullmatch(self.expected_version)
        ):
            raise ValueError("LeanConfig.expected_version must be a trimmed dotted version string (e.g. '2.5.0')")
        if not isinstance(self.budget, ResourceBudget):
            raise ValueError("LeanConfig.budget must be a ResourceBudget")
        if self.budget.network_allowed or self.budget.execution_allowed:
            raise ValueError("LeanConfig requires ResourceBudget(network_allowed=False, execution_allowed=False)")
        if type(self.max_output_bytes) is not int or not 1 <= self.max_output_bytes <= 64_000_000:
            raise ValueError("LeanConfig.max_output_bytes must be an int in 1..64_000_000")
        if self.data_folder is not None and not isinstance(self.data_folder, Path):
            raise ValueError("LeanConfig.data_folder must be a Path or None")


@dataclass(frozen=True)
class ExportedWorkspace:
    """Paths written into an isolated temporary Lean backtest workspace."""

    root: Path
    data_dir: Path
    qc_ports_data_dir: Path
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
    """Build LeanConfig from environment variables (`VERTEX_LEAN_CMD`, `VERTEX_LEAN_VERSION`,
    and optional `VERTEX_LEAN_DATA_FOLDER`)."""
    raw_cmd = os.environ.get("VERTEX_LEAN_CMD", "").strip()
    expected = os.environ.get("VERTEX_LEAN_VERSION", DEFAULT_LEAN_PIN).strip() or DEFAULT_LEAN_PIN
    raw_data = os.environ.get("VERTEX_LEAN_DATA_FOLDER", "").strip()
    data_folder = Path(raw_data) if raw_data else None
    if raw_cmd:
        try:
            parts = tuple(shlex.split(raw_cmd))
        except ValueError as exc:
            raise LeanUnavailable(f"Malformed VERTEX_LEAN_CMD quoting: {exc}; {_INSTALL_HINT}") from exc
        if not parts:
            raise LeanUnavailable(f"VERTEX_LEAN_CMD is empty; {_INSTALL_HINT}")
        return LeanConfig(command=parts, expected_version=expected, data_folder=data_folder)
    found = shutil.which("lean-launcher") or shutil.which("QuantConnect.Lean.Launcher")
    if found:
        return LeanConfig(command=(found,), expected_version=expected, data_folder=data_folder)
    raise LeanUnavailable(
        f"VERTEX_LEAN_CMD is not set and no offline Lean launcher was found on PATH; {_INSTALL_HINT}"
    )


def _scrubbed_env(workspace: Path, budget: ResourceBudget) -> dict[str, str]:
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
        "DOTNET_GCHeapHardLimit": f"{budget.maximum_memory_bytes:x}",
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


def _extract_lean_version(stdout: str, stderr: str, expected: str) -> str | None:
    """Extract the Lean version string, preferring stdout lines mentioning Lean over .NET banners."""
    candidates: list[tuple[int, str]] = []
    for stream_rank, text in ((0, stdout), (1, stderr)):
        for line in text.splitlines():
            mentions_lean = 0 if "lean" in line.lower() else 1
            for match in _VERSION_RE.finditer(line):
                ver = match.group(1)
                matches_pin = 0 if _version_matches(ver, expected) else 1
                candidates.append((stream_rank * 4 + mentions_lean * 2 + matches_pin, ver))
    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0])
    return candidates[0][1]


def _make_preexec_limits(budget: ResourceBudget, max_output_bytes: int):
    cpu_seconds = max(1, math.ceil(budget.maximum_cpu_ms / 1000.0))
    fsize_limit = max(65_536, max_output_bytes + 65_536)

    def _apply() -> None:
        os.setsid()
        try:
            soft_cpu, hard_cpu = resource.getrlimit(resource.RLIMIT_CPU)
            target_cpu = cpu_seconds if hard_cpu == resource.RLIM_INFINITY else min(cpu_seconds, hard_cpu)
            if soft_cpu == resource.RLIM_INFINITY or target_cpu < soft_cpu:
                resource.setrlimit(resource.RLIMIT_CPU, (target_cpu, target_cpu))
        except (OSError, ValueError):
            pass
        try:
            soft_fs, hard_fs = resource.getrlimit(resource.RLIMIT_FSIZE)
            target_fs = fsize_limit if hard_fs == resource.RLIM_INFINITY else min(fsize_limit, hard_fs)
            if soft_fs == resource.RLIM_INFINITY or target_fs < soft_fs:
                resource.setrlimit(resource.RLIMIT_FSIZE, (target_fs, target_fs))
        except (OSError, ValueError):
            pass

    return _apply


def _kill_process_group(proc: subprocess.Popen[Any]) -> None:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    except OSError:
        try:
            proc.kill()
        except OSError:
            pass
    try:
        proc.wait(timeout=5.0)
    except subprocess.TimeoutExpired:
        pass


def _run_isolated(
    argv: list[str],
    *,
    workspace: Path,
    budget: ResourceBudget,
    timeout_s: float,
    max_output_bytes: int,
    error_cls: type[RuntimeError],
    label: str,
) -> tuple[int, str, str, int]:
    """Run an external process in its own session with anonymous stdio FDs and killpg cleanup."""
    with tempfile.TemporaryFile(mode="w+b") as out_fh, tempfile.TemporaryFile(mode="w+b") as err_fh:
        try:
            proc = subprocess.Popen(
                argv,
                cwd=str(workspace),
                env=_scrubbed_env(workspace, budget),
                stdin=subprocess.DEVNULL,
                stdout=out_fh,
                stderr=err_fh,
                shell=False,
                preexec_fn=_make_preexec_limits(budget, max_output_bytes),
            )
        except OSError as exc:
            raise error_cls(f"{label}: failed to start {argv[0]}: {exc}") from exc
        try:
            returncode = proc.wait(timeout=timeout_s)
        except subprocess.TimeoutExpired as exc:
            _kill_process_group(proc)
            raise error_cls(f"{label}: timed out after {timeout_s:g}s") from exc
        except BaseException:
            _kill_process_group(proc)
            raise

        out_size = os.fstat(out_fh.fileno()).st_size
        err_size = os.fstat(err_fh.fileno()).st_size
        total_stdio = out_size + err_size
        if total_stdio > max_output_bytes:
            raise error_cls(f"{label}: stdout/stderr exceeds byte limit ({total_stdio} > {max_output_bytes})")
        out_fh.seek(0)
        err_fh.seek(0)
        out_bytes = out_fh.read(max_output_bytes + 1)
        err_bytes = err_fh.read(max_output_bytes + 1)
        total_read = len(out_bytes) + len(err_bytes)
        if total_read > max_output_bytes:
            raise error_cls(f"{label}: stdout/stderr exceeds byte limit ({total_read} > {max_output_bytes})")
        stdout_text = out_bytes.decode("utf-8", errors="replace")
        stderr_text = err_bytes.decode("utf-8", errors="replace")
        return returncode, stdout_text, stderr_text, total_read


def require(config: LeanConfig | None = None) -> str:
    """Verify the external Lean executable is available and matches the pinned version.

    Returns the verified version string (e.g. ``"2.5.0.0"``) or raises `LeanUnavailable`.
    """
    cfg = config if config is not None else default_config()
    resolved = _resolve_executable(cfg.command[0])
    argv = [resolved, *cfg.command[1:], "--version"]
    probe_dir = Path(tempfile.mkdtemp(prefix="vertex-lean-probe-"))
    try:
        returncode, stdout, stderr, _ = _run_isolated(
            argv,
            workspace=probe_dir,
            budget=cfg.budget,
            timeout_s=min(VERSION_TIMEOUT_S, cfg.budget.maximum_wall_ms / 1000.0),
            max_output_bytes=min(cfg.max_output_bytes, 65_536),
            error_cls=LeanUnavailable,
            label="Lean version probe",
        )
    finally:
        shutil.rmtree(probe_dir, ignore_errors=True)
    if returncode != 0:
        detail = (stderr or stdout or "").strip()[:240]
        raise LeanUnavailable(f"Lean version check failed (exit {returncode}): {detail}")
    found = _extract_lean_version(stdout, stderr, cfg.expected_version)
    if found is None:
        combined = f"{stdout}\n{stderr}".strip()[:160]
        raise LeanUnavailable(f"Lean version check returned no recognizable version: {combined}")
    if not _version_matches(found, cfg.expected_version):
        raise LeanUnavailable(
            f"QuantConnect Lean {found} found, {cfg.expected_version} is pinned; {_INSTALL_HINT}"
        )
    return found


def _lean_timestamp(bar_key: str) -> str:
    """Convert a qc-ports bar key ('YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM') to Lean CSV time ('YYYYMMDD HH:MM')."""
    dt = datetime.fromisoformat(bar_key)
    if is_bar_time(bar_key):
        return dt.strftime("%Y%m%d %H:%M")
    return dt.strftime("%Y%m%d 16:00")


def _lean_algorithm_source() -> str:
    """Generate the self-contained offline Lean Python QCAlgorithm for qc-ports parity runs."""
    return f'''"""Auto-generated offline QuantConnect Lean QCAlgorithm for Vertex qc-ports parity."""
from __future__ import annotations

import csv
import math
from datetime import datetime
from pathlib import Path

from AlgorithmImports import *  # noqa: F403

PRICE_BASIS_OFFSET = {PRICE_BASIS_OFFSET!r}


def _contracts_for(equity: float, cash: float, max_loss_pct: float, max_loss: float, cash_need: float) -> int:
    if not (math.isfinite(max_loss_pct) and 0 < max_loss_pct <= 2.0):
        raise ValueError("maxLossPct must be in (0, 2]")
    if not (math.isfinite(equity) and math.isfinite(cash) and math.isfinite(max_loss) and math.isfinite(cash_need)):
        return 0
    if equity <= 0 or cash <= 0 or max_loss <= 0:
        return 0
    contracts = math.floor(equity * (max_loss_pct / 100.0) / max_loss)
    if cash_need > 0:
        contracts = min(contracts, math.floor(cash / cash_need))
    return max(0, contracts)


class SlotMarkData(PythonData):  # noqa: F405
    """Local CSV custom data for one non-overlapping qc-ports spread slot (or CLOCK)."""

    DATA_DIR: Path | None = None

    def GetSource(self, config, date, isLiveMode):
        base = SlotMarkData.DATA_DIR or (Path(Globals.DataFolder) / "custom" / "qc_ports")  # noqa: F405
        source = str(base / "slots" / f"{{config.Symbol.Value}}.csv")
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
        self.SetTimeZone(TimeZones.Utc)  # noqa: F405
        self.SetBenchmark(lambda _time: 1.0)
        self.Settings.FreePortfolioValuePercentage = 0

        data_param = self.GetParameter("qc_ports_data_dir")
        self._data_dir = Path(data_param) if data_param else (Path(Globals.DataFolder) / "custom" / "qc_ports")  # noqa: F405
        SlotMarkData.DATA_DIR = self._data_dir
        self._results_dir = Path(self.GetParameter("results_dir"))
        self._results_dir.mkdir(parents=True, exist_ok=True)
        self._capital = float(self.GetParameter("capital"))
        self._version = str(self.GetParameter("engine_version") or "2.5.0")

        with (self._data_dir / "timeline.csv").open("r", encoding="utf-8", newline="") as handle:
            rows = list(csv.DictReader(handle))
        self._timeline = [row["bar_key"] for row in rows]
        self._lean_to_key = {{row["lean_time"]: row["bar_key"] for row in rows}}

        first_dt = datetime.strptime(rows[0]["lean_time"], "%Y%m%d %H:%M")
        last_dt = datetime.strptime(rows[-1]["lean_time"], "%Y%m%d %H:%M")
        self.SetStartDate(first_dt.year, first_dt.month, first_dt.day)
        self.SetEndDate(last_dt.year, last_dt.month, last_dt.day)
        self.SetCash(self._capital)

        self._schedule = []
        slots = set()
        with (self._data_dir / "schedule.csv").open("r", encoding="utf-8", newline="") as handle:
            for row in csv.DictReader(handle):
                item = {{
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
                }}
                self._schedule.append(item)
                slots.add(item["slot"])

        self._entering = {{}}
        self._exiting = {{}}
        for item in sorted(self._schedule, key=lambda t: t["trade_id"]):
            self._entering.setdefault(item["entry_date"], []).append(item)
            self._exiting.setdefault(item["exit_date"], []).append(item)

        self._fee_by_tag = {{}}
        self._trade_by_tag = {{}}
        self._expected_orders = {{}}
        self._filled_orders = {{}}
        self._slot_symbols = {{}}

        clock_sec = self.AddData(
            SlotMarkData, "CLOCK", Resolution.Minute, timeZone=TimeZones.Utc, fillForward=False  # noqa: F405
        )
        self._clock_symbol = clock_sec.Symbol
        for slot in sorted(slots):
            security = self.AddData(
                SlotMarkData, slot, Resolution.Minute, timeZone=TimeZones.Utc, fillForward=False  # noqa: F405
            )
            security.SetFeeModel(QcPortsFeeModel(self._fee_by_tag))
            security.SetSlippageModel(NullSlippageModel())  # noqa: F405
            security.SetBuyingPowerModel(BuyingPowerModel.Null)  # noqa: F405
            self._slot_symbols[slot] = security.Symbol

        self._open = {{}}
        self._last_mark = {{}}
        self._equity_rows = []
        self._trade_rows = []
        self._skipped_rows = []
        self._unfilled = 0

    def _open_contracts(self) -> int:
        return sum(info["contracts"] for info in self._open.values())

    def _cash(self) -> float:
        # Reverse the constant positive PRICE_BASIS_OFFSET held on open contracts.
        return float(self.Portfolio.CashBook["USD"].Amount) + self._open_contracts() * PRICE_BASIS_OFFSET

    def _refresh_marks(self, data) -> None:
        for tid, info in self._open.items():
            sym = self._slot_symbols[info["trade"]["slot"]]
            if data.ContainsKey(sym) and data[sym] is not None:
                self._last_mark[tid] = round(float(data[sym].Value) - PRICE_BASIS_OFFSET, 2)

    def _held_value(self) -> float:
        return sum(info["contracts"] * self._last_mark[tid] for tid, info in self._open.items())

    def _submit(self, action: str, item: dict, signed_qty: int, fee_per_contract: float) -> None:
        tag = f"{{action}}:{{item['trade_id']}}"
        expected_qty = abs(int(signed_qty))
        self._fee_by_tag[tag] = fee_per_contract
        self._trade_by_tag[tag] = (action, item, expected_qty)
        ticket = self.MarketOrder(self._slot_symbols[item["slot"]], signed_qty, tag=tag)
        self._expected_orders[ticket.OrderId] = (action, item, expected_qty)
    def OnData(self, data):
        self._refresh_marks(data)
        if not data.ContainsKey(self._clock_symbol):
            return
        clock_bar = data[self._clock_symbol]
        day = clock_bar["bar_key"] if clock_bar is not None else None
        if not day:
            day = self._lean_to_key.get(self.Time.strftime("%Y%m%d %H:%M"))
        if day is None:
            return
        for item in self._exiting.get(day, ()):
            tid = item["trade_id"]
            if tid in self._open:
                self._submit("exit", item, -self._open[tid]["contracts"], item["exit_fee"])
        cash = round(self._cash(), 2)
        sizing = round(cash + self._held_value(), 2)
        for item in self._entering.get(day, ()):
            contracts = _contracts_for(
                sizing, cash, item["max_loss_pct"], item["max_loss"], item["entry_price"] + item["entry_fee"]
            )
            if contracts == 0:
                self._skipped_rows.append({{
                    "id": item["trade_id"],
                    "symbol": item["symbol"],
                    "entryDate": day,
                    "reason": "size",
                }})
                continue
            cash = round(cash - contracts * item["entry_price"] - round(contracts * item["entry_fee"], 2), 2)
            self._submit("entry", item, contracts, item["entry_fee"])
        self._equity_rows.append({{
            "bar_key": day,
            "equity": self._cash() + self._held_value(),
            "open_positions": len(self._open),
        }})

    def OnOrderEvent(self, orderEvent):
        status = orderEvent.Status
        if status in (
            OrderStatus.Invalid, OrderStatus.Canceled, OrderStatus.CancelPending, OrderStatus.PartiallyFilled  # noqa: F405
        ):
            self._unfilled += 1
            return
        if status != OrderStatus.Filled:  # noqa: F405
            return
        order = self.Transactions.GetOrderById(orderEvent.OrderId)
        if order is None or order.Tag not in self._trade_by_tag:
            self._unfilled += 1
            return
        if orderEvent.OrderId in self._filled_orders:
            self._unfilled += 1
            return
        action, item, expected_qty = self._trade_by_tag[order.Tag]
        qty = abs(int(orderEvent.FillQuantity))
        self._filled_orders[orderEvent.OrderId] = qty
        if qty != expected_qty:
            self._unfilled += 1
            return
        px = round(float(orderEvent.FillPrice) - PRICE_BASIS_OFFSET, 2)
        fee = float(orderEvent.OrderFee.Value.Amount)
        if action == "entry":
            self._open[item["trade_id"]] = {{"trade": item, "contracts": qty, "price": px, "fee": fee}}
            self._last_mark[item["trade_id"]] = px
            return
        entry = self._open.pop(item["trade_id"])
        if qty != entry["contracts"]:
            self._unfilled += 1
            return
        pnl = round(qty * (px - entry["price"]) - entry["fee"] - fee, 2)
        self._trade_rows.append({{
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
        }})

    def OnEndOfAlgorithm(self):
        for order_id, (_, _, expected_qty) in self._expected_orders.items():
            filled_qty = self._filled_orders.get(order_id)
            if filled_qty != expected_qty:
                self._unfilled += 1
            else:
                order = self.Transactions.GetOrderById(order_id)
                if order is None or order.Status != OrderStatus.Filled:  # noqa: F405
                    self._unfilled += 1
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
                writer.writerow({{"key": key, "value": value}})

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
    budget: ResourceBudget | None = None,
) -> tuple[tuple[str, ...], list[PricedTrade]]:
    if not (isinstance(capital, (int, float)) and not isinstance(capital, bool) and math.isfinite(capital) and capital > 0):
        raise ValueError("capital must be above 0")
    days = timeline(trades, dates)
    if not days:
        raise InputError("Nothing to run: no dates")
    ordered = sorted(trades, key=lambda item: item.trade_id)
    total_marks = 0
    for trade in ordered:
        if not trade.marks or trade.marks[0][0] != trade.entry_date:
            raise ValueError(f"qc-ports lean: trade {trade.trade_id} has no mark on its entry day")
        if not (math.isfinite(trade.max_loss_pct) and 0 < trade.max_loss_pct <= MAX_LOSS_PCT_CAP):
            raise ValueError(f"qc-ports lean: maxLossPct must be in (0, {MAX_LOSS_PCT_CAP:g}]")
        for field_name, val in (
            ("entry_price", trade.entry_price),
            ("exit_price", trade.exit_price),
            ("entry_fee", trade.entry_fee),
            ("exit_fee", trade.exit_fee),
            ("max_loss", trade.max_loss),
        ):
            if not math.isfinite(val):
                raise ValueError(f"qc-ports lean: trade {trade.trade_id} has non-finite {field_name}")
        if trade.max_loss <= 0:
            raise ValueError(f"qc-ports lean: trade {trade.trade_id} has invalid max_loss")
        for _, mark in trade.marks:
            if not math.isfinite(mark):
                raise ValueError(f"qc-ports lean: trade {trade.trade_id} has non-finite mark")
        total_marks += len(trade.marks)
    if budget is not None and len(days) + total_marks > budget.maximum_events:
        raise ValueError(
            f"qc-ports lean: event budget exceeded ({len(days) + total_marks} > {budget.maximum_events})"
        )
    return days, ordered


def _write_minimal_lean_databases(data_dir: Path) -> list[Path]:
    """Write minimal offline market-hours and symbol-properties files so Lean boots without QC data."""
    mh_dir = data_dir / "market-hours"
    sp_dir = data_dir / "symbol-properties"
    mh_dir.mkdir(parents=True, exist_ok=True)
    sp_dir.mkdir(parents=True, exist_ok=True)

    # Ephemeral minimal Lean market-hours database (deleted with temp workspace).
    mh_path = mh_dir / "market-hours-database.json"  # json-data-ignore: ephemeral Lean market-hours db in temp workspace
    mh_payload = {
        "entries": {
            "Base-usa-[*]": {
                "dataTimeZone": "UTC",
                "exchangeTimeZone": "UTC",
                "sunday": [{"start": "00:00:00", "end": "1.00:00:00", "state": "market"}],
                "monday": [{"start": "00:00:00", "end": "1.00:00:00", "state": "market"}],
                "tuesday": [{"start": "00:00:00", "end": "1.00:00:00", "state": "market"}],
                "wednesday": [{"start": "00:00:00", "end": "1.00:00:00", "state": "market"}],
                "thursday": [{"start": "00:00:00", "end": "1.00:00:00", "state": "market"}],
                "friday": [{"start": "00:00:00", "end": "1.00:00:00", "state": "market"}],
                "saturday": [{"start": "00:00:00", "end": "1.00:00:00", "state": "market"}],
                "holidays": [],
                "earlyCloses": {},
                "lateOpens": {},
            }
        }
    }
    mh_path.write_text(json.dumps(mh_payload, indent=2, sort_keys=True), encoding="utf-8")

    sp_path = sp_dir / "symbol-properties-database.csv"
    sp_path.write_text(
        "# market,symbol,type,description,quote_currency,contract_multiplier,minimum_price_variation,lot_size\n"
        "usa,*,base,Vertex qc-ports custom spread slot,USD,1,0.01,1\n",
        encoding="utf-8",
    )
    return [mh_path, sp_path]


def _write_workspace_files(
    workspace: Path,
    days: tuple[str, ...],
    ordered: list[PricedTrade],
    capital: float,
    budget: ResourceBudget,
    engine_version: str,
    data_folder_override: Path | None,
) -> ExportedWorkspace:
    data_dir = workspace / "data"
    custom_dir = data_dir / "custom" / "qc_ports"
    slots_dir = custom_dir / "slots"
    algo_dir = workspace / "algorithm"
    cfg_dir = workspace / "config"
    results_dir = workspace / "results"
    for directory in (slots_dir, algo_dir, cfg_dir, results_dir):
        directory.mkdir(parents=True, exist_ok=True)

    ref_db_files = _write_minimal_lean_databases(data_dir) if data_folder_override is None else []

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
                "entry_fee": repr(float(trade.entry_fee)),
                "exit_fee": repr(float(trade.exit_fee)),
                "max_loss": repr(float(trade.max_loss)),
                "max_loss_pct": repr(float(trade.max_loss_pct)),
                "exit_reason": trade.exit_reason,
            })
            rows = slot_rows.setdefault(slot_name, [])
            for day, mark in trade.marks:
                rows.append((day, _lean_timestamp(day), round(mark, PRICE_PRECISION) + PRICE_BASIS_OFFSET))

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
            for day, lean_time, quoted in sorted(slot_rows[slot_name], key=lambda item: item[0]):
                px = f"{quoted:.{PRICE_PRECISION}f}"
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

    lean_data_folder = str(data_folder_override if data_folder_override is not None else data_dir)
    backtesting_env = {
        "live-mode": False,
        "setup-handler": "QuantConnect.Lean.Engine.Setup.BacktestingSetupHandler",
        "result-handler": "QuantConnect.Lean.Engine.Results.BacktestingResultHandler",
        "data-feed-handler": "QuantConnect.Lean.Engine.DataFeeds.FileSystemDataFeed",
        "real-time-handler": "QuantConnect.Lean.Engine.RealTime.BacktestingRealTimeHandler",
        "history-provider": "QuantConnect.Lean.Engine.HistoricalData.SubscriptionDataReaderHistoryProvider",
        "transaction-handler": "QuantConnect.Lean.Engine.TransactionHandlers.BacktestingTransactionHandler",
    }
    # Ephemeral QuantConnect Lean launcher configuration (deleted with temp workspace).
    config_path = cfg_dir / "lean-launcher.json"  # json-data-ignore: ephemeral Lean launcher config in temp workspace
    launcher_config = {
        "environment": "backtesting",
        **backtesting_env,
        "environments": {"backtesting": backtesting_env},
        "algorithm-type-name": "QcPortsParityAlgorithm",
        "algorithm-language": "Python",
        "algorithm-location": str(algorithm_path),
        "data-folder": lean_data_folder,
        "results-destination-folder": str(results_dir),
        "log-handler": "ConsoleLogHandler",
        "messaging-handler": "QuantConnect.Messaging.Messaging",
        "job-queue-handler": "QuantConnect.Queues.JobQueue",
        "api-handler": "QuantConnect.Api.Api",
        "map-file-provider": "QuantConnect.Data.Auxiliary.LocalDiskMapFileProvider",
        "factor-file-provider": "QuantConnect.Data.Auxiliary.LocalDiskFactorFileProvider",
        "data-provider": "QuantConnect.Lean.Engine.DataFeeds.DefaultDataProvider",
        "parameters": {
            "capital": repr(float(capital)),
            "qc_ports_data_dir": str(custom_dir),
            "results_dir": str(results_dir),
            "engine_version": engine_version,
            "price_basis_offset": repr(PRICE_BASIS_OFFSET),
        },
    }
    config_path.write_text(json.dumps(launcher_config, indent=2, sort_keys=True), encoding="utf-8")

    written = [timeline_path, schedule_path, algorithm_path, config_path, *slot_files, *ref_db_files]
    total_bytes = sum(path.stat().st_size for path in written)
    if total_bytes > budget.maximum_input_bytes:
        raise ValueError(
            f"qc-ports lean: input byte budget exceeded ({total_bytes} > {budget.maximum_input_bytes})"
        )
    return ExportedWorkspace(
        root=workspace,
        data_dir=data_dir,
        qc_ports_data_dir=custom_dir,
        results_dir=results_dir,
        algorithm_path=algorithm_path,
        config_path=config_path,
        slot_files=tuple(slot_files),
        input_bytes=total_bytes,
    )


def export_workspace(
    workspace: Path,
    trades: Sequence[PricedTrade],
    capital: float,
    dates: Iterable[str] | None = None,
    *,
    budget: ResourceBudget = ResourceBudget(),
    engine_version: str = DEFAULT_LEAN_PIN,
    data_folder_override: Path | None = None,
) -> ExportedWorkspace:
    """Export priced spread trades into an isolated Lean-format workspace directory."""
    days, ordered = _validate_inputs(trades, capital, dates, budget)
    return _write_workspace_files(
        workspace, days, ordered, capital, budget, engine_version, data_folder_override
    )


def _read_bounded_csv(
    path: Path,
    workspace_root: Path,
    required_headers: tuple[str, ...],
    remaining_bytes: int,
) -> tuple[list[dict[str, str]], int]:
    """Safely open a regular result CSV inside workspace_root without following symlinks or blocking."""
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    try:
        fd = os.open(path, flags)
    except FileNotFoundError as exc:
        raise LeanExecutionError(f"qc-ports lean: missing result file {path.name}") from exc
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            raise LeanExecutionError(f"qc-ports lean: refused symlink result file {path.name}") from exc
        raise LeanExecutionError(f"qc-ports lean: cannot open result file {path.name}: {exc}") from exc

    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise LeanExecutionError(f"qc-ports lean: result file {path.name} is not a regular file")
        resolved = path.resolve()
        root_resolved = workspace_root.resolve()
        if not resolved.is_relative_to(root_resolved):
            raise LeanExecutionError(f"qc-ports lean: result file escapes workspace: {path.name}")
        if st.st_size > remaining_bytes:
            raise LeanExecutionError(
                f"qc-ports lean: result file {path.name} exceeds byte limit ({st.st_size} > {remaining_bytes})"
            )
        with os.fdopen(fd, "rb", closefd=True) as handle:
            fd = -1
            raw = handle.read(remaining_bytes + 1)
    finally:
        if fd >= 0:
            os.close(fd)

    if len(raw) > remaining_bytes:
        raise LeanExecutionError(
            f"qc-ports lean: result file {path.name} exceeds byte limit ({len(raw)} > {remaining_bytes})"
        )
    try:
        text = raw.decode("utf-8")
        reader = csv.DictReader(io.StringIO(text, newline=""))
        headers = reader.fieldnames or []
        missing = [col for col in required_headers if col not in headers]
        if missing:
            raise LeanExecutionError(f"qc-ports lean: {path.name} missing required columns: {', '.join(missing)}")
        rows = list(reader)
    except (UnicodeDecodeError, csv.Error) as exc:
        raise LeanExecutionError(f"qc-ports lean: malformed CSV in {path.name}: {exc}") from exc
    return rows, len(raw)


def _require_cell(row: dict[str, str | None], field: str, filename: str) -> str:
    value = row.get(field)
    if value is None:
        raise LeanExecutionError(f"qc-ports lean: truncated row missing {field} in {filename}")
    return value


def _parse_finite(raw: str | None, field: str) -> float:
    try:
        value = float(raw)  # type: ignore[arg-type]
    except (TypeError, ValueError) as exc:
        raise LeanExecutionError(f"qc-ports lean: invalid numeric {field}: {raw!r}") from exc
    if not math.isfinite(value):
        raise LeanExecutionError(f"qc-ports lean: non-finite {field}: {raw!r}")
    return value


def _parse_int(raw: str | None, field: str) -> int:
    try:
        return int(raw)  # type: ignore[arg-type]
    except (TypeError, ValueError) as exc:
        raise LeanExecutionError(f"qc-ports lean: invalid integer {field}: {raw!r}") from exc


def _parse_results(
    results_dir: Path,
    workspace_root: Path,
    expected_days: tuple[str, ...],
    capital: float,
    expected_version: str,
    remaining_bytes: int,
) -> LedgerResult:
    if results_dir.is_symlink():
        raise LeanExecutionError("qc-ports lean: refused symlink results directory")
    if not results_dir.is_dir() or not results_dir.resolve().is_relative_to(workspace_root.resolve()):
        raise LeanExecutionError("qc-ports lean: results directory missing or escapes workspace")

    meta_rows, used = _read_bounded_csv(results_dir / "meta.csv", workspace_root, _META_HEADERS, remaining_bytes)
    remaining_bytes -= used
    meta = {
        _require_cell(row, "key", "meta.csv"): _require_cell(row, "value", "meta.csv")
        for row in meta_rows
    }
    if meta.get("status") != "ok":
        raise LeanExecutionError(f"qc-ports lean: bad run status {meta.get('status')!r}")
    unfilled = _parse_int(meta.get("unfilled_orders"), "unfilled_orders")
    if unfilled != 0:
        raise LeanExecutionError(f"qc-ports lean: {unfilled} orders not fully filled")
    open_remaining = _parse_int(meta.get("open_remaining"), "open_remaining")
    if open_remaining != 0:
        raise LeanExecutionError(f"qc-ports lean: {open_remaining} trades open after the last run day")
    reported_version = meta.get("engine_version", "").strip()
    if not reported_version or not _version_matches(reported_version, expected_version):
        raise LeanExecutionError(
            f"qc-ports lean: result version {reported_version!r} does not match pinned {expected_version!r}"
        )

    equity_rows, used = _read_bounded_csv(
        results_dir / "equity.csv", workspace_root, _EQUITY_HEADERS, remaining_bytes
    )
    remaining_bytes -= used
    if len(equity_rows) != len(expected_days):
        raise LeanExecutionError(f"qc-ports lean: marked {len(equity_rows)} of {len(expected_days)} days")
    dates: list[str] = []
    equity: list[float] = []
    positions: list[int] = []
    for row in equity_rows:
        dates.append(_require_cell(row, "bar_key", "equity.csv"))
        equity.append(_parse_finite(_require_cell(row, "equity", "equity.csv"), "equity"))
        count = _parse_int(_require_cell(row, "open_positions", "equity.csv"), "open_positions")
        if count < 0:
            raise LeanExecutionError(f"qc-ports lean: negative open_positions {count}")
        positions.append(count)
    if tuple(dates) != expected_days:
        raise LeanExecutionError("qc-ports lean: returned dates do not match run timeline")

    trade_rows, used = _read_bounded_csv(
        results_dir / "trades.csv", workspace_root, _TRADE_HEADERS, remaining_bytes
    )
    remaining_bytes -= used
    records: list[dict[str, Any]] = []
    for row in trade_rows:
        record: dict[str, Any] = {
            "id": _parse_int(_require_cell(row, "id", "trades.csv"), "id"),
            "symbol": _require_cell(row, "symbol", "trades.csv"),
            "structure": _require_cell(row, "structure", "trades.csv"),
            "expiry": _require_cell(row, "expiry", "trades.csv"),
            "longStrike": _parse_finite(_require_cell(row, "longStrike", "trades.csv"), "longStrike"),
            "shortStrike": _parse_finite(_require_cell(row, "shortStrike", "trades.csv"), "shortStrike"),
            "entryDate": _require_cell(row, "entryDate", "trades.csv"),
            "exitDate": _require_cell(row, "exitDate", "trades.csv"),
            "contracts": _parse_int(_require_cell(row, "contracts", "trades.csv"), "contracts"),
            "entryPrice": _parse_finite(_require_cell(row, "entryPrice", "trades.csv"), "entryPrice"),
            "exitPrice": _parse_finite(_require_cell(row, "exitPrice", "trades.csv"), "exitPrice"),
            "entryFee": _parse_finite(_require_cell(row, "entryFee", "trades.csv"), "entryFee"),
            "exitFee": _parse_finite(_require_cell(row, "exitFee", "trades.csv"), "exitFee"),
            "pnl": _parse_finite(_require_cell(row, "pnl", "trades.csv"), "pnl"),
            "returnOnRisk": _parse_finite(_require_cell(row, "returnOnRisk", "trades.csv"), "returnOnRisk"),
            "exitReason": _require_cell(row, "exitReason", "trades.csv"),
        }
        far = (row.get("farExpiry") or "").strip()
        if far:
            record["farExpiry"] = far
        records.append(record)
    records.sort(key=lambda item: (item["exitDate"], item["id"]))

    skipped_rows, _ = _read_bounded_csv(
        results_dir / "skipped.csv", workspace_root, _SKIPPED_HEADERS, remaining_bytes
    )
    skipped = tuple(
        {
            "id": _parse_int(_require_cell(row, "id", "skipped.csv"), "id"),
            "symbol": _require_cell(row, "symbol", "skipped.csv"),
            "entryDate": _require_cell(row, "entryDate", "skipped.csv"),
            "reason": _require_cell(row, "reason", "skipped.csv"),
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
    # Validate capital/dates before config/require so InputError matches nautilus_runner.py order.
    days, ordered = _validate_inputs(trades, capital, dates, config.budget if config is not None else None)
    cfg = config if config is not None else default_config()
    if config is None:
        total_events = len(days) + sum(len(t.marks) for t in ordered)
        if total_events > cfg.budget.maximum_events:
            raise ValueError(
                f"qc-ports lean: event budget exceeded ({total_events} > {cfg.budget.maximum_events})"
            )
    verified_version = require(cfg)
    resolved = _resolve_executable(cfg.command[0])

    workspace = Path(tempfile.mkdtemp(prefix="vertex-lean-parity-"))
    try:
        exported = _write_workspace_files(
            workspace,
            days,
            ordered,
            capital,
            cfg.budget,
            verified_version,
            cfg.data_folder,
        )
        argv = [resolved, *cfg.command[1:], "--config", str(exported.config_path)]
        timeout_s = cfg.budget.maximum_wall_ms / 1000.0
        returncode, stdout, stderr, stdio_bytes = _run_isolated(
            argv,
            workspace=workspace,
            budget=cfg.budget,
            timeout_s=timeout_s,
            max_output_bytes=cfg.max_output_bytes,
            error_cls=LeanExecutionError,
            label="qc-ports lean",
        )
        if returncode != 0:
            detail = (stderr or stdout or "").strip()[:400]
            raise LeanExecutionError(f"qc-ports lean: external process exited with code {returncode}: {detail}")

        remaining = cfg.max_output_bytes - stdio_bytes
        return _parse_results(
            exported.results_dir,
            workspace,
            days,
            capital,
            cfg.expected_version,
            remaining,
        )
    finally:
        shutil.rmtree(workspace, ignore_errors=True)


def _rel_gap(left: float, right: float) -> float:
    if not (math.isfinite(left) and math.isfinite(right)):
        return float("inf")
    return 0.0 if left == right else abs(left - right) / max(abs(left), abs(right), 1e-12)


def _max_gap(gaps: Iterable[float]) -> float:
    worst = 0.0
    for gap in gaps:
        if not math.isfinite(gap):
            return float("inf")
        if gap > worst:
            worst = gap
    return worst


def compare_results(
    reference: LedgerResult,
    candidate: LedgerResult,
    *,
    rel_tol: float = PARITY_REL_TOL,
) -> ParityComparison:
    """Compare two LedgerResults using the qc-ports parity contract (`1e-6` relative tolerance)."""
    if not (isinstance(rel_tol, (int, float)) and not isinstance(rel_tol, bool) and math.isfinite(rel_tol) and rel_tol >= 0):
        raise ValueError("rel_tol must be a non-negative finite number")
    reasons: list[str] = []
    cap_gap = _rel_gap(float(reference.capital), float(candidate.capital))
    if not math.isfinite(cap_gap) or cap_gap > rel_tol:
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
        max_eq_gap = _max_gap(_rel_gap(a, b) for a, b in zip(reference.equity, candidate.equity, strict=True))
    else:
        max_eq_gap = float("inf")
        reasons.append(f"equity length differs ({len(reference.equity)} vs {len(candidate.equity)})")
    if not math.isfinite(max_eq_gap) or max_eq_gap > rel_tol:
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
            max_pnl_gap = _max_gap((max_pnl_gap, pnl_gap))
            if not math.isfinite(pnl_gap) or not math.isfinite(ror_gap) or pnl_gap > rel_tol or ror_gap > rel_tol:
                trades_match = False
                reasons.append(
                    f"trade {want.get('id')} pnl/ror gap ({pnl_gap:.3g}/{ror_gap:.3g}) exceeds {rel_tol:.3g}"
                )
                break

    passed = (
        not reasons
        and dates_match
        and positions_match
        and skipped_match
        and trades_match
        and math.isfinite(max_eq_gap)
        and max_eq_gap <= rel_tol
    )
    return ParityComparison(
        reference_engine=reference.engine,
        candidate_engine=candidate.engine,
        tolerance=float(rel_tol),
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


def _finite_or_none(value: float) -> float | None:
    return float(value) if math.isfinite(value) else None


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
    ref_final = float(reference.equity[-1]) if reference.equity else float(reference.capital)
    cand_final = float(candidate.equity[-1]) if candidate.equity else float(candidate.capital)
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
        "maxEquityRelGap": _finite_or_none(comparison.max_equity_rel_gap),
        "maxPnlRelGap": _finite_or_none(comparison.max_pnl_rel_gap),
        "reasons": list(comparison.reasons),
        "summary": {
            "days": len(reference.dates),
            "capital": _finite_or_none(float(reference.capital)),
            "referenceTrades": len(reference.trades),
            "candidateTrades": len(candidate.trades),
            "referenceFinalEquity": _finite_or_none(ref_final),
            "candidateFinalEquity": _finite_or_none(cand_final),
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
