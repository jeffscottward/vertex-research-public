#!/usr/bin/env python3
"""Download end-of-day option chains from the public DoltHub database post-no-preference/options.

One CSV per symbol and day: <out>/<day>/<symbol>.csv (expiration,strike,call_put,bid,ask).
A day without rows (holiday, or no data) is stored as a file with only the header, so a rerun
asks only for what is missing. Free public data; standard library only; no key.

    python3 research/backtests/option-model-gap/fetch_dolthub.py --out <dir> \
        --range 2025-04-08:2025-05-06 --range 2026-10-14:2026-11-10
"""

from __future__ import annotations

import argparse
import csv
import json
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path

API = "https://www.dolthub.com/api/v1alpha1/post-no-preference/{database}/master?q="
SYMBOLS = ("SPY", "AAPL", "TSLA", "KO", "XOM", "GME", "F", "NVDA")
COLUMNS = ("expiration", "strike", "call_put", "bid", "ask")
ATTEMPTS = 4


def weekdays(span: str) -> list[str]:
    first, last = (date.fromisoformat(part) for part in span.split(":"))
    days = (first + timedelta(days=step) for step in range((last - first).days + 1))
    return [day.isoformat() for day in days if day.weekday() < 5]


def query(database: str, sql: str) -> list[dict[str, str]]:
    url = API.format(database=database) + urllib.parse.quote(sql)
    with urllib.request.urlopen(url, timeout=120) as reply:
        body = json.load(reply)
    # A timeout answers "Error" with the rows read so far: never store a partial day.
    if body["query_execution_status"] != "Success":
        raise RuntimeError(body["query_execution_message"])
    return body["rows"]


def write_csv(target: Path, columns: tuple[str, ...], rows: list[dict[str, str]]) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_suffix(".part")
    with partial.open("w", newline="") as handle:
        writer = csv.DictWriter(handle, columns, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)
    partial.replace(target)


def fetch(out: Path, symbol: str, day: str) -> str:
    target = out / day / f"{symbol}.csv"
    if target.exists():
        return "kept"
    sql = f"select {','.join(COLUMNS)} from option_chain where date='{day}' and act_symbol='{symbol}'"
    for attempt in range(ATTEMPTS):
        try:
            rows = query("options", sql)
            break
        except (OSError, RuntimeError, ValueError) as error:
            if attempt == ATTEMPTS - 1:
                return f"failed {day} {symbol}: {error}"
            time.sleep(10 * (attempt + 1))
    write_csv(target, COLUMNS, rows)
    return f"{len(rows)} rows {day} {symbol}"


def fetch_earnings(target: Path, symbols: list[str], first: str) -> int:
    def ask(start: int) -> list[dict[str, str]]:
        names = ",".join(f"'{symbol}'" for symbol in symbols[start : start + 20])
        sql = f"select act_symbol,date from earnings_calendar where act_symbol in ({names}) and date>='{first}'"
        return query("earnings", sql)

    # An answer has at most 1000 rows: ask for 20 symbols at a time.
    with ThreadPoolExecutor(6) as pool:
        rows = [row for part in pool.map(ask, range(0, len(symbols), 20)) for row in part]
    write_csv(target, ("act_symbol", "date"), rows)
    return len(rows)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--range", action="append", default=[], help="first:last, ISO days")
    parser.add_argument("--earnings", help="comma-separated symbols: write their earnings dates to <out>.earnings.csv")
    parser.add_argument("--workers", type=int, default=8)
    args = parser.parse_args()
    jobs = [(symbol, day) for span in args.range for day in weekdays(span) for symbol in SYMBOLS]
    if args.earnings:
        target = args.out.with_name(f"{args.out.name}.earnings.csv")
        print(fetch_earnings(target, args.earnings.split(","), "2025-01-01"), "earnings dates", flush=True)
    with ThreadPoolExecutor(args.workers) as pool:
        for line in pool.map(lambda job: fetch(args.out, *job), jobs):
            print(line, flush=True)


if __name__ == "__main__":
    main()
