"""Run the three-part profit-taking exit study (card vertex-three-tranche-exit-backtest). Research only: no order path.

    uv run --no-project --python 3.12 --with yfinance --with duckdb --with pydantic==2.13.4 python \\
        research/backtests/three-tranche-exit/run.py --fetch --data ~/.cache/vertex-exit-study --out ~/.cache/vertex-exit-study/results

Both folders must be outside the repository: vendor data and results are never committed.
"""
from __future__ import annotations

import argparse
from collections.abc import Iterator, Sequence
from datetime import UTC, datetime
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "services" / "research"))

from strategies.stoploss_premium.bars import load_bars  # noqa: E402
from strategies.stoploss_premium.real_quotes import QuoteBook, load_quotes_parquet_dir  # noqa: E402
from strategies.tranche_exit import study  # noqa: E402

SYMBOLS = ("SPY", "QQQ", "IWM")


def fetch(data: Path) -> None:
    """Download the public quote files and the daily bars with the fetcher of the earlier exit study."""
    spec = importlib.util.spec_from_file_location("fetch_data", ROOT / "research/backtests/stoploss-alt-exit/fetch_data.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod.fetch_real_options(data)
    mod.fetch_yahoo_bars(data, list(SYMBOLS), "1998-01-01")


def quote_source(data: Path):
    def load(symbol: str, right: str, days: Sequence[str]) -> Iterator[tuple[Sequence[str], QuoteBook]]:
        # One year of entries at a time keeps the memory small. A contract keeps its quotes to expiry.
        for year in sorted({d[:4] for d in days}):
            chunk = [d for d in days if d[:4] == year]
            book = load_quotes_parquet_dir(data / "real-options" / symbol.lower(), symbol, entry_dates=chunk, right=right,
                                           min_dte_filter=study.DTE[0], max_dte_filter=study.DTE[1])
            print(f"{datetime.now(UTC):%H:%M:%SZ} {symbol} {right} {year}: {book.stats['loaded']} quotes", file=sys.stderr, flush=True)
            yield chunk, book
    return load


def sha256(path: Path) -> str:
    with path.open("rb") as fh:
        return hashlib.file_digest(fh, "sha256").hexdigest()


def git(*args: str) -> str:
    return subprocess.run(["git", "-C", str(ROOT), *args], capture_output=True, text=True, check=True).stdout.strip()


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--fetch", action="store_true", help="download missing input files first")
    ap.add_argument("--counts-only", action="store_true", help="print the number of trades per cell, without any return")
    args = ap.parse_args(argv)
    data, out = args.data.expanduser().resolve(), args.out.expanduser().resolve()
    if any(p == ROOT or ROOT in p.parents for p in (data, out)):
        ap.error("--data and --out must be outside the repository")
    if args.fetch:
        fetch(data)
    bars = {s: load_bars(data / "bars" / f"{s}.csv") for s in SYMBOLS}
    if args.counts_only:
        trades, counts = study.build_trades(bars, quote_source(data))
        print(json.dumps({"counts": counts, "cells": {"/".join(k): [len(x) for x in study.split(v)] for k, v in trades.items()}}, indent=1))
        return 0
    result = study.run(bars, quote_source(data))
    files = sorted([*(data / "bars").glob("*.csv"), *(data / "real-options").rglob("options_*.parquet")])
    result["meta"] = {
        "generatedAt": datetime.now(UTC).isoformat(), "commit": git("rev-parse", "HEAD"),
        "dirty": bool(git("status", "--porcelain", "--", "services/research/strategies", "research/backtests/three-tranche-exit/run.py")),
        "inputs": {str(f.relative_to(data)): sha256(f) for f in files if f.stem in SYMBOLS or f.suffix == ".parquet"},
    }
    out.mkdir(parents=True, exist_ok=True)
    (out / "results.json").write_text(json.dumps(result, indent=1), encoding="utf-8")
    print(out / "results.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
