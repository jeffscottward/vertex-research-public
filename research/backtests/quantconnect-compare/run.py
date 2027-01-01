#!/usr/bin/env python3
"""The same Triple RSI backtest in Vertex (NautilusTrader) and in QuantConnect's engine LEAN. Research only, offline.

    run.py freeze  --source SPY.csv --work DIR            write DIR/prices/frozen.csv and print its SHA-256
    run.py vertex  --work DIR [--sealed]                  the Vertex runs (needs NautilusTrader)
    run.py lean    --work DIR                             the LEAN runs in the lean-offline container (needs podman)
    run.py compare --work DIR                             tables and DIR/compare.json; exit 1 when `engine-same-cost` is outside the limits

`freeze` also needs --lean-data, the `Data` folder of the LEAN source (market hours and QuantConnect's sample SPY file).
Keep DIR outside the repository: the terms of the price source do not allow sharing.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, NamedTuple

HERE = Path(__file__).resolve().parent
FIELDS = ("open", "high", "low", "close")
TICK = 10_000
COST_BPS = 5
TRADE_LIMIT = 1e-6  # largest allowed difference of one trade result; set before the first comparison
TOTAL_LIMIT = 1e-5  # the same for yearly return, Sharpe ratio and largest loss
FEE_LIMIT = 0.01  # dollars; the log rounds the cost of a trade to cents
TOTALS = ("cagr", "sharpe", "maxDrawdown", "totalReturn")


class Case(NamedTuple):
    prices: str  # file in DIR/prices
    first: str
    last: str
    lean_mode: str  # `prices` parameter of the LEAN algorithm
    lean_cost: str = "value"  # `cost` parameter of the LEAN algorithm


CASES = {
    "engine": Case("frozen", "1993-01-29", "2026-11-10", "file"),
    "engine-same-cost": Case("frozen", "1993-01-29", "2026-11-10", "file", "spend"),
    "usual-order": Case("frozen", "1998-01-02", "2026-11-10", "equity"),
    "qc-sample": Case("sample", "1998-01-02", "2021-03-31", "equity"),
    "frozen-window": Case("frozen", "1998-01-02", "2021-03-31", "equity"),
}


class Trade(NamedTuple):
    entry: str
    entry_price: float
    exit: str
    exit_price: float
    result: float


def write_prices(path: Path, rows: list[dict[str, str]]) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow(("date", *FIELDS))
        writer.writerows((row["date"], *(f"{float(row[field]):.4f}" for field in FIELDS)) for row in rows)
    return sha256(path)


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_prices(path: Path, first: str = "", last: str = "9999") -> list[dict[str, str]]:
    with path.open(newline="") as handle:
        return [row for row in csv.DictReader(handle) if first <= row["date"] <= last]


def read_lean_zip(path: Path) -> list[dict[str, str]]:
    """A LEAN daily stock file: `yyyymmdd 00:00,open,high,low,close,volume`, prices in 0.0001 dollar."""
    with zipfile.ZipFile(path) as archive:
        lines = archive.read("spy.csv").decode().split()
    # `split()` also splits at the space inside the time, so the lines come in pairs.
    rows = []
    for day, rest in zip(lines[::2], lines[1::2], strict=True):
        prices = rest.split(",")[1:5]
        rows.append({"date": f"{day[:4]}-{day[4:6]}-{day[6:8]}",
                     **{field: str(int(price) / TICK) for field, price in zip(FIELDS, prices, strict=True)}})
    return rows


def write_lean_zip(path: Path, rows: list[dict[str, str]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = "".join(f"{row['date'].replace('-', '')} 00:00,"
                   + ",".join(str(round(float(row[field]) * TICK)) for field in FIELDS) + ",1000000\n" for row in rows)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("spy.csv", text)


def freeze(source: Path, lean_data: Path, work: Path) -> None:
    sample = lean_data / "equity/usa"
    print("frozen", write_prices(work / "prices/frozen.csv", read_prices(source)))
    print("sample", write_prices(work / "prices/sample.csv", read_lean_zip(sample / "daily/spy.zip")))
    for name in ("frozen", "sample"):
        data = work / "lean-data" / name
        for folder in ("market-hours", "symbol-properties", "alternative/interest-rate"):
            shutil.copytree(lean_data / folder, data / folder, dirs_exist_ok=True)
        stock = data / "equity/usa"
        for folder in ("map_files", "factor_files", "daily"):
            (stock / folder).mkdir(parents=True, exist_ok=True)
        if name == "sample":
            for file in ("map_files/spy.csv", "factor_files/spy.csv", "daily/spy.zip"):
                shutil.copy(sample / file, stock / file)
        else:
            (stock / "map_files/spy.csv").write_text("19930129,spy,P\n20501231,spy,P\n")
            write_lean_zip(stock / "daily/spy.zip", read_prices(work / "prices/frozen.csv"))


def vertex_trades(result: dict[str, Any], days: list[str]) -> list[Trade]:
    return [Trade(days[t["entryIndex"]], t["entryPrice"], days[t["exitIndex"]], t["exitPrice"], t["netReturn"])
            for t in result["trades"]]


def run_vertex(work: Path, sealed: bool) -> None:
    sys.path.insert(0, str(HERE.parents[2] / "services/research"))
    from nautilus_backtest.engine import run_spec
    from nautilus_backtest.signals import Bars
    from strategies.triple_rsi.dsl import definition

    for name, case in CASES.items():
        rows = read_prices(work / f"prices/{case.prices}.csv", case.first, case.last)
        days = [row["date"] for row in rows]
        columns = {field[0]: [float(row[field]) for row in rows] for field in FIELDS}
        columns["t"] = [datetime.fromisoformat(day).replace(tzinfo=UTC).timestamp() * 1000 for day in days]
        bars = Bars.from_columns(columns)
        spec = {"rule": {"kind": "dsl", "definition": definition()}, "costBps": COST_BPS}
        result = run_spec(bars, spec).to_json()
        out = {"trades": vertex_trades(result, days), "stats": result["stats"],
               "pricesSha256": sha256(work / f"prices/{case.prices}.csv")}
        if sealed and name == "engine":
            checked = run_spec(bars, {**spec, "dataAccess": "sealed"}).to_json()
            out["sealedEqual"] = checked["trades"] == result["trades"] and checked["equity"] == result["equity"]
            out["seal"] = checked["seal"]
        path = work / f"results/{name}/vertex.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(out, indent=1))
        print(name, len(out["trades"]), "trades", "sealed equal:" if "seal" in out else "", out.get("sealedEqual", ""))


def launcher_config(work: Path, name: str, case: Case) -> dict[str, Any]:
    engine = "QuantConnect.Lean.Engine."
    handlers = {
        "live-mode": False,
        "setup-handler": engine + "Setup.BacktestingSetupHandler",
        "result-handler": engine + "Results.BacktestingResultHandler",
        "data-feed-handler": engine + "DataFeeds.FileSystemDataFeed",
        "real-time-handler": engine + "RealTime.BacktestingRealTimeHandler",
        "history-provider": engine + "HistoricalData.SubscriptionDataReaderHistoryProvider",
        "transaction-handler": engine + "TransactionHandlers.BacktestingTransactionHandler",
    }
    return {
        "environment": "backtesting", **handlers, "environments": {"backtesting": handlers},
        "algorithm-type-name": "TripleRsi", "algorithm-language": "Python",
        "algorithm-location": str(work / "algorithm/triple_rsi_algorithm.py"),
        "data-folder": str(work / "lean-data" / case.prices),
        "results-destination-folder": str(work / "results" / name / "lean"),
        "log-handler": "ConsoleLogHandler", "messaging-handler": "QuantConnect.Messaging.Messaging",
        "job-queue-handler": "QuantConnect.Queues.JobQueue", "api-handler": "QuantConnect.Api.Api",
        "map-file-provider": "QuantConnect.Data.Auxiliary.LocalDiskMapFileProvider",
        "factor-file-provider": "QuantConnect.Data.Auxiliary.LocalDiskFactorFileProvider",
        "data-provider": engine + "DataFeeds.DefaultDataProvider",
        "object-store": engine + "Storage.LocalObjectStore", "object-store-root": str(work / "store"),
        "parameters": {"prices": case.lean_mode, "cost": case.lean_cost, "first": case.first, "last": case.last,
                       "csv": str(work / f"prices/{case.prices}.csv")},
    }


def run_lean(work: Path) -> None:
    (work / "algorithm").mkdir(parents=True, exist_ok=True)
    shutil.copy(HERE / "triple_rsi_algorithm.py", work / "algorithm")
    for name in CASES:  # an old log must not pass as the result of a failed run
        shutil.rmtree(work / "results" / name / "lean", ignore_errors=True)
    for name, case in CASES.items():
        out = work / "results" / name / "lean"
        out.mkdir(parents=True)
        config = out.parent / "launcher.json"
        config.write_text(json.dumps(launcher_config(work, name, case), indent=1))
        done = subprocess.run([str(HERE / "lean-offline"), "--config", str(config)], text=True, capture_output=True,
                              env={**os.environ, "VERTEX_LEAN_WORKSPACE": str(work)}, check=False)
        (out / "console.txt").write_text(done.stdout + done.stderr)
        log = out / "TripleRsi-log.txt"
        if done.returncode != 0 or not log.exists():
            raise SystemExit(f"{name}: LEAN failed with exit code {done.returncode}; see {out / 'console.txt'}")
        (out / "prices.sha256").write_text(sha256(work / f"prices/{case.prices}.csv"))
        print(name, len(parse_lean_log(log.read_text(), case.lean_cost)[0]), "trades")


def parse_lean_log(text: str, cost_mode: str = "value") -> tuple[list[Trade], dict[str, str]]:
    trades: list[Trade] = []
    totals: dict[str, str] = {}
    for line in text.splitlines():
        match = re.match(r"\S+ \S+ ([TS]) (.+)$", line)
        if match is None:
            continue
        if match[1] == "S":
            key, value = match[2].split("=", 1)
            totals[key] = value
            continue
        for item in match[2].split(";"):
            bought, paid, sold, received, quantity, fees = item.split(",")
            entry, leave = (datetime.strptime(day, "%y%m%d").date().isoformat() for day in (bought, sold))
            cost = COST_BPS / 10_000
            buy_rate = cost / (1 - cost) if cost_mode == "spend" else cost
            expected = float(quantity) * (float(paid) * buy_rate + float(received) * cost)
            if abs(float(fees) - expected) > FEE_LIMIT:
                raise ValueError(f"LEAN charged {fees} dollars for the trade of {entry}, expected {expected:.2f}")
            result = float(received) * (1 - cost) / (float(paid) * (1 + buy_rate)) - 1
            trades.append(Trade(entry, float(paid), leave, float(received), result))
    if "trades" not in totals or int(totals["trades"]) != len(trades):
        raise ValueError("The LEAN log is not complete")
    return trades, totals


def compare_trades(left: list[Trade], right: list[Trade]) -> dict[str, Any]:
    mine, other = {t.entry: t for t in left}, {t.entry: t for t in right}
    both = sorted(mine.keys() & other.keys())
    return {
        "matched": len(both),
        "onlyLeft": sorted(mine.keys() - other.keys()),
        "onlyRight": sorted(other.keys() - mine.keys()),
        "exitDiffers": [day for day in both if mine[day].exit != other[day].exit],
        "priceGap": max((max(abs(mine[d].entry_price - other[d].entry_price),
                             abs(mine[d].exit_price - other[d].exit_price)) for d in both), default=0.0),
        "resultGap": max((abs(mine[d].result - other[d].result) for d in both), default=0.0),
    }


def agrees(trades: dict[str, Any], gaps: dict[str, float]) -> bool:
    return (trades["matched"] > 0 and not trades["onlyLeft"] and not trades["onlyRight"] and not trades["exitDiffers"]
            and trades["resultGap"] <= TRADE_LIMIT
            and all(abs(gaps[key]) <= TOTAL_LIMIT for key in ("cagr", "sharpe", "maxDrawdown")))


def compare(work: Path) -> bool:
    report: dict[str, Any] = {}
    vertex: dict[str, list[Trade]] = {}
    for name, case in CASES.items():
        stored = json.loads((work / f"results/{name}/vertex.json").read_text())
        prices = sha256(work / f"prices/{case.prices}.csv")
        if {stored["pricesSha256"], (work / f"results/{name}/lean/prices.sha256").read_text()} != {prices}:
            raise SystemExit(f"{name}: the results are from other prices; run vertex and lean again")
        vertex[name] = [Trade(*trade) for trade in stored["trades"]]
        lean, totals = parse_lean_log((work / f"results/{name}/lean/TripleRsi-log.txt").read_text(), case.lean_cost)
        trades = compare_trades(vertex[name], lean)
        gaps = {key: float(totals[key]) - stored["stats"][key] for key in TOTALS}
        report[name] = {"vertex": {key: stored["stats"][key] for key in (*TOTALS, "trades")}, "lean": totals,
                        "trades": trades, "gaps": gaps, "agrees": agrees(trades, gaps)}
        print(f"{name}: {trades['matched']} equal entries, only Vertex {trades['onlyLeft']}, only LEAN "
              f"{trades['onlyRight']}, other exit {trades['exitDiffers']}, largest result gap {trades['resultGap']:.1e}")
        for key in TOTALS:
            print(f"  {key:12} Vertex {stored['stats'][key]:+.6f}  LEAN {float(totals[key]):+.6f}  gap {gaps[key]:+.1e}")
    report["data"] = compare_trades(vertex["frozen-window"], vertex["qc-sample"])
    print("data (Vertex on frozen prices against Vertex on QuantConnect's sample):", json.dumps(report["data"]))
    (work / "compare.json").write_text(json.dumps(report, indent=1))
    for name in ("engine", "engine-same-cost"):
        print(f"within the limits, {name}: {report[name]['agrees']}")
    return bool(report["engine-same-cost"]["agrees"])


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("step", choices=("freeze", "vertex", "lean", "compare"))
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--source", type=Path)
    parser.add_argument("--lean-data", type=Path)
    parser.add_argument("--sealed", action="store_true", help="repeat the 1993 run without access to later days")
    args = parser.parse_args()
    work = args.work.resolve()
    if args.step == "freeze":
        if args.source is None or args.lean_data is None:
            parser.error("freeze needs --source and --lean-data")
        freeze(args.source, args.lean_data, work)
    elif args.step == "vertex":
        run_vertex(work, args.sealed)
    elif args.step == "lean":
        run_lean(work)
    else:
        return 0 if compare(work) else 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
