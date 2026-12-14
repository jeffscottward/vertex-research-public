"""Fetch the public daily data for the @figuringoutmoney signal checks.

Usage: uv run --with yfinance python research/backtests/fom-signals/fetch_data.py --out <data dir>
IBKR history first, Yahoo fills the earlier dates (services/research/ibkr_history.merged_daily), the
same rule as the other research fetches. Every file gets a SHA-256 in manifest.json.
The data is not committed: Yahoo and IBKR terms do not allow redistribution.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from pathlib import Path

import yfinance as yf

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "services" / "research"))
import ibkr_history as ih

# file name -> Yahoo symbol
SYMBOLS = {
    "GSPC": "^GSPC", "NDX": "^NDX", "SPY": "SPY", "QQQ": "QQQ", "XLP": "XLP",
    "VIX": "^VIX", "VIX3M": "^VIX3M", "VXN": "^VXN", "HGX": "^HGX",
    "BTC": "BTC-USD", "GOLD": "GC=F",
}
# The last bar is 2026-12-11 (Yahoo `end` is exclusive). A fixed end keeps a later fetch comparable.
END = "2026-12-12"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def yahoo_rows(symbol: str) -> list[dict]:
    frame = yf.Ticker(symbol).history(period="max", end=END, interval="1d", auto_adjust=False, actions=False)
    return [{"date": ts.date().isoformat(), "close": float(row["Close"]), "adj_close": float(row["Adj Close"])}
            for ts, row in frame.iterrows()]


def fetch_prices(name: str, symbol: str, out: Path) -> tuple[Path, dict]:
    merged = ih.merged_daily(symbol, lambda: yahoo_rows(symbol), end=END, adjust="adj_close")
    path = out / f"{name}.csv"
    with path.open("w") as fh:
        fh.write("date,close,adj_close,source\n")
        for row in merged.rows:
            close, adjusted = ("" if math.isnan(value) else repr(value)
                               for value in (float(row["close"]), float(row.get("adj_close", row["close"]))))
            fh.write(f"{row['date']},{close},{adjusted},{row['source']}\n")
    print(f"{name}: {ih.source_note(merged)}")
    return path, merged.summary()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    out: Path = args.out.expanduser()
    out.mkdir(parents=True, exist_ok=True)
    sources = dict(fetch_prices(name, symbol, out) for name, symbol in SYMBOLS.items())
    manifest = {}
    for path, summary in sources.items():
        days = [line.split(",")[0] for line in path.read_text().splitlines()[1:]]
        manifest[path.name] = {"sha256": sha256(path), "rows": len(days), "first": days[0], "last": days[-1],
                               "sources": summary}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")  # json-data-ignore: fetch manifest outside the repo
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
