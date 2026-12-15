"""Fetch the 5-minute ES, NQ and ZN futures bars of the residual reversion study (research only, read-only).

Source: the Vertex read-only IBKR history service (``GET {VERTEX_HISTORY_URL}/bars``, schema
vertex-history-bars-v2), secType=FUT with a fixed contract month per symbol and week, TRADES bars, all hours
(useRTH=0). One request per symbol and week (duration ``1 W``, endDateTime = the Saturday 00:00 UTC after the
week). The service paces IBKR requests; a 429 answer is waited out. No orders, no account data.

Contracts (the front month by volume):
- ES and NQ: December 2026 (ESZ6, NQZ6) from 2026-09-14 (after the September roll) until the CME roll date,
  Thursday 2026-12-10; March 2027 (ESH7, NQH7) from the session that opens 2026-12-09 18:00 New York time.
- ZN: December 2026 (ZNZ6) for weeks that end on or before 2026-11-21, March 2027 (ZNH7) from the week of
  2026-11-23 (the Treasury roll precedes first notice day 2026-11-30).

Output: one CSV per symbol in ``--out`` (default ~/Documents/reports/web/vertex-residual-reversion/data), outside
the repository: ``t,contract,open,high,low,close,volume`` with ``t`` = bar start, epoch seconds UTC.

Usage: set VERTEX_HISTORY_URL and VERTEX_DEPLOY_STATUS_TOKEN (for example from ~/.config/vertex/research-lenses.env),
then ``python3 research/backtests/residual-reversion/fetch_data.py``.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import os
import sys
import time
import urllib.parse
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "services" / "research"))

import ibkr_history  # noqa: E402

DEFAULT_OUT = Path.home() / "Documents" / "reports" / "web" / "vertex-residual-reversion" / "data"
FIRST_WEEK = date(2026, 9, 14)  # Monday
LAST_WEEK = date(2026, 12, 7)  # Monday of the test week
ZN_ROLL_WEEK = date(2026, 11, 23)  # first week on ZNH7
# ES/NQ roll: the session that opens Wednesday 2026-12-09 18:00 New York (23:00 UTC) trades ESH7/NQH7.
INDEX_ROLL_T = 1_796_857_200
EXCHANGE = {"ES": "CME", "NQ": "CME", "ZN": "CBOT"}
PACED_RETRIES = 8


def segments(symbol: str, monday: date) -> list[tuple[str, int, int]]:
    """(contract month, first bar start, end bar start exclusive) per request for one symbol and week."""
    whole = (0, 2**62)
    if symbol == "ZN":
        return [("202703" if monday >= ZN_ROLL_WEEK else "202612", *whole)]
    if monday == LAST_WEEK:
        return [("202612", 0, INDEX_ROLL_T), ("202703", INDEX_ROLL_T, 2**62)]
    return [("202612", *whole)]


def weeks(first: date = FIRST_WEEK, last: date = LAST_WEEK) -> list[date]:
    out, day = [], first
    while day <= last:
        out.append(day)
        day += timedelta(days=7)
    return out


def bars_url(base: str, symbol: str, monday: date, month: str) -> str:
    end = monday + timedelta(days=5)  # Saturday 00:00 UTC
    params = {"symbol": symbol, "secType": "FUT", "exchange": EXCHANGE[symbol], "currency": "USD",
              "contractMonth": month, "barSize": "5 mins", "duration": "1 W",
              "whatToShow": "TRADES", "useRTH": "0", "endDateTime": f"{end:%Y%m%d}-00:00:00"}
    return f"{base.rstrip('/')}/bars?{urllib.parse.urlencode(params)}"


def fetch_week(base: str, token: str, symbol: str, monday: date, month: str) -> list[dict]:
    url = bars_url(base, symbol, monday, month)
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    for _ in range(PACED_RETRIES):
        response = ibkr_history.urllib_transport(url, headers, 90.0, 8 * 1024 * 1024)
        if response.status == 200:
            document = json.loads(response.body.decode("utf-8"))
            if document.get("schema") != ibkr_history.SCHEMA:
                raise ibkr_history.IbkrHistoryError("UPSTREAM_ERROR", "unexpected schema")
            return parse_bars(document, symbol)
        error = ibkr_history._failure(response)
        if error.code != "PACED":
            raise error
        time.sleep(min(error.retry_after or 25.0, 660.0))
    raise ibkr_history.IbkrHistoryError("PACED", "pacing retries exhausted")


def _finite(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def parse_bars(document: dict, symbol: str) -> list[dict]:
    """Rows of one bars answer. The contract's localSymbol must name the symbol (for example ESZ6): the same-contract
    rules of the study depend on it. Every bar needs an integer time and finite prices."""
    bad = ibkr_history.IbkrHistoryError("UPSTREAM_ERROR", "History response failed validation")
    local = (document.get("contract") or {}).get("localSymbol")
    if not isinstance(local, str) or not local.startswith(symbol) or len(local) <= len(symbol):
        raise bad
    rows = []
    for b in document.get("bars") or []:
        if not isinstance(b.get("t"), int) or not all(_finite(b.get(k)) for k in ("o", "h", "l", "c")):
            raise bad
        rows.append({"t": b["t"], "contract": local, "open": b["o"], "high": b["h"], "low": b["l"], "close": b["c"],
                     "volume": b.get("v")})
    return rows


def outside_repository(path: Path) -> Path:
    resolved, top = path.expanduser().resolve(), ROOT.resolve()
    if resolved == top or top in resolved.parents:
        raise SystemExit(f"refusing a folder inside the repository: {resolved}")
    return resolved


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args(argv)
    base, token = os.environ.get(ibkr_history.URL_ENV, ""), os.environ.get(ibkr_history.TOKEN_ENV, "")
    if not base.strip() or not token.strip():
        print("set VERTEX_HISTORY_URL and VERTEX_DEPLOY_STATUS_TOKEN", file=sys.stderr)
        return 2
    if urllib.parse.urlsplit(base.strip()).scheme not in ("http", "https"):
        print("VERTEX_HISTORY_URL must be an http(s) URL", file=sys.stderr)
        return 2
    args.out = outside_repository(args.out)
    args.out.mkdir(parents=True, exist_ok=True)
    for symbol in ("ES", "NQ", "ZN"):
        rows: dict[int, dict] = {}
        for monday in weeks():
            for month, first, end in segments(symbol, monday):
                got = [r for r in fetch_week(base, token, symbol, monday, month) if first <= r["t"] < end]
                print(f"{symbol} {month} week {monday}: {len(got)} bars", flush=True)
                for row in got:
                    rows[row["t"]] = row
        path = args.out / f"{symbol}_5min.csv"
        with path.open("w", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=["t", "contract", "open", "high", "low", "close", "volume"])
            writer.writeheader()
            writer.writerows(rows[t] for t in sorted(rows))
        print(f"{symbol}: {len(rows)} bars -> {path}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
