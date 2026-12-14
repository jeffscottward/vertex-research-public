"""Fetch the free data for the second batch of @figuringoutmoney signal checks (#11, #12, #13, #21, #31).

Usage: uv run --no-project --python 3.12 --with yfinance python research/backtests/fom-signals-batch2/fetch_data.py \
           --out <data dir> [--naaim-csv <full NAAIM history as date,value>]
Prices: IBKR history first, Yahoo fills the earlier dates (services/research/ibkr_history.merged_daily), the
same rule as the other research fetches. Daily closes: <NAME>.csv (date,close,adj_close,source). Daily OHLC
adjusted for splits and dividends: <NAME>.ohlc.csv (date,open,high,low,close,source).
NAAIM: the public table at index.naaim.org (a three-month delay, about 130 weeks; the full history since 2006
is sold to subscribers). With --naaim-csv the given file is used instead. Every file gets a SHA-256 in
manifest.json. The data is not committed: Yahoo, IBKR and NAAIM terms do not allow redistribution.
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
from strategies.fom_signals_batch2 import setups

SECTORS = ["XLB", "XLE", "XLF", "XLI", "XLK", "XLP", "XLU", "XLV", "XLY"]
CLOSES = {name: name for name in ["USO", "SPY", "SOXX", "JETS", "DBC", *SECTORS]} | {"GSPC": "^GSPC"}
OHLC = {name: name for name in ["SPY", "QQQ", "KWEB", *SECTORS]} | {"DXY": "DX-Y.NYB"}
NAAIM_URL = "https://index.naaim.org/embeddable/table"
# The last bar is 2026-12-11 (Yahoo `end` is exclusive). A fixed end keeps a later fetch comparable.
END = "2026-12-12"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def yahoo_rows(symbol: str, adjusted: bool) -> list[dict]:
    frame = yf.Ticker(symbol).history(period="max", end=END, interval="1d", auto_adjust=adjusted, actions=False)
    rows = []
    for ts, row in frame.iterrows():
        values = {key.lower(): float(row[key]) for key in ("Open", "High", "Low", "Close")}
        rows.append({"date": ts.date().isoformat(), **values,
                     "adj_close": float(row["Adj Close"]) if "Adj Close" in row else values["close"]})
    return rows


def text(value: float) -> str:
    number = float(value)
    return "" if math.isnan(number) else repr(number)


def fetch_closes(name: str, symbol: str, out: Path) -> tuple[Path, dict]:
    merged = ih.merged_daily(symbol, lambda: yahoo_rows(symbol, False), end=END, adjust="adj_close")
    path = out / f"{name}.csv"
    with path.open("w") as fh:
        fh.write("date,close,adj_close,source\n")
        for row in merged.rows:
            fh.write(f"{row['date']},{text(row['close'])},{text(row.get('adj_close', row['close']))},{row['source']}\n")
    print(f"{name}: {ih.source_note(merged)}")
    return path, merged.summary()


def fetch_ohlc(name: str, symbol: str, out: Path) -> tuple[Path, dict]:
    adjusted = not symbol.startswith("^") and "." not in symbol  # ETFs; the dollar index has no dividends
    merged = ih.merged_daily(symbol, lambda: yahoo_rows(symbol, adjusted), end=END,
                             adjust="ohlc" if adjusted else "none")
    path = out / f"{name}.ohlc.csv"
    with path.open("w") as fh:
        fh.write("date,open,high,low,close,source\n")
        for row in merged.rows:
            fh.write(f"{row['date']},{','.join(text(row[key]) for key in ('open', 'high', 'low', 'close'))},"
                     f"{row['source']}\n")
    print(f"{name} OHLC: {ih.source_note(merged)}")
    return path, merged.summary()


def fetch_naaim(out: Path, given: Path | None) -> tuple[Path, dict]:
    if given is not None:
        readings = setups.load_weekly(given.expanduser())
        source = f"file {given.name}"
    else:
        readings = setups.parse_naaim_table(ih.public_get(NAAIM_URL).decode("utf-8"))
        source = NAAIM_URL
    path = out / "NAAIM.csv"
    with path.open("w") as fh:
        fh.write("date,value\n")
        for day in sorted(readings):
            fh.write(f"{day.isoformat()},{readings[day]!r}\n")
    print(f"NAAIM: {len(readings)} weeks from {source}")
    return path, {"source": source, "rows": len(readings)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--naaim-csv", type=Path)
    args = parser.parse_args()
    out: Path = args.out.expanduser()
    out.mkdir(parents=True, exist_ok=True)
    sources = dict(fetch_closes(name, symbol, out) for name, symbol in CLOSES.items())
    sources |= dict(fetch_ohlc(name, symbol, out) for name, symbol in OHLC.items())
    sources |= dict([fetch_naaim(out, args.naaim_csv)])
    manifest = {}
    for path, summary in sources.items():
        days = [line.split(",")[0] for line in path.read_text().splitlines()[1:]]
        manifest[path.name] = {"sha256": sha256(path), "rows": len(days), "first": days[0] if days else None,
                               "last": days[-1] if days else None, "sources": summary}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")  # json-data-ignore: fetch manifest outside the repo
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
