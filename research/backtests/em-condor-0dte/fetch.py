"""Downloads real SPX 0DTE bid and ask prices for the expected-move iron condor study. Research only.

Source: the QuantData option tape (`order-flow/unconsolidated`). Each row is one trade with the best bid and the
best ask at that moment. History starts on 2025-01-02. The script keeps, for each contract, the last quote before
each five-minute mark. It writes one compressed file per session to --out, outside the repository, because the
market data are licensed and must not be published.

Run (rig): python research/backtests/em-condor-0dte/fetch.py --env <file with QUANTDATA_API_KEY> \
    --out ~/.local/share/vertex/0dte-em-condor/days
A second run continues where the first one stopped. The script never prints the key.
"""
from __future__ import annotations

import argparse
import gzip
import json
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "services" / "research"))

from strategies.em_condor_0dte import (  # noqa: E402
    GRID_MINUTES,
    LAST_EXIT,
    SPECS,
    WIDTHS,
    nearest_strike,
    short_strikes,
    straddle_mid,
)

NEW_YORK = ZoneInfo("America/New_York")
BASE = "https://api.quantdata.us"
TAPE = "/v1/options/tool/order-flow/unconsolidated"
BARS = "/v1/equities/tool/stock-price-over-time"
FIELDS = ["tradeTime", "strikePrice", "contractType", "bidPrice", "askPrice", "stockPrice"]
PATH_WINDOW_S = 8  # first look: quotes of the last 8 s before each five-minute mark
SLOW_WINDOW_S = 45  # second look, for a strike found at fewer than half of the marks
ENTRY_WINDOW_S = 60
WIDE_WINDOW_S = 300  # second look for a leg without a trade in the normal window
WINDOWS_PER_QUERY = 24
CALLS_PER_MINUTE = 220  # the account allows 240; the header X-RateLimit-Remaining counts the 20-per-second cap


def load_key(path: Path) -> str:
    for line in path.read_text().splitlines():
        if line.startswith("QUANTDATA_API_KEY="):
            return line.split("=", 1)[1].strip().strip("\"'")
    raise SystemExit("QUANTDATA_API_KEY is not in the --env file")


class Client:
    """One shared request budget for all worker threads."""

    def __init__(self, key: str) -> None:
        self._key = key
        self._lock = threading.Lock()
        self._next = 0.0
        self.calls = 0

    def _wait(self) -> None:
        with self._lock:
            start = max(time.monotonic(), self._next)
            self._next = start + 60 / CALLS_PER_MINUTE
            self.calls += 1
        time.sleep(max(0.0, start - time.monotonic()))

    def _pause(self, seconds: float) -> None:
        with self._lock:
            self._next = max(self._next, time.monotonic() + seconds)

    def post(self, path: str, body: dict) -> dict:
        for attempt in range(6):
            self._wait()
            request = urllib.request.Request(
                BASE + path, data=json.dumps(body).encode(), method="POST",
                headers={"Authorization": f"Bearer {self._key}", "Content-Type": "application/json",
                         "User-Agent": "vertex-research/1.0"})
            try:
                with urllib.request.urlopen(request, timeout=40) as response:
                    return json.loads(response.read())
            except urllib.error.HTTPError as error:
                if error.code == 422:  # no data for these inputs
                    return {"data": []}
                if error.code == 429:
                    self._pause(float(error.headers.get("Retry-After") or 20) + 0.5)
                elif error.code >= 500:
                    time.sleep(3 * (attempt + 1))
                else:
                    raise
            except (urllib.error.URLError, TimeoutError, ConnectionError):
                time.sleep(3 * (attempt + 1))
        raise RuntimeError(f"no answer after 6 tries: {path}")


def at(day: str, minute: float) -> datetime:
    return datetime.combine(date.fromisoformat(day), datetime.min.time(), NEW_YORK) + timedelta(minutes=minute)


def iso(day: str, minute: float) -> str:
    return at(day, minute).astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def millis(day: str, minute: float) -> int:
    return int(at(day, minute).timestamp() * 1000)


def quotes(client: Client, day: str, strikes: list[int], marks: list[int], window_s: int) -> dict[int, dict]:
    """{mark: {"5600P": [bid, ask, spot, age in seconds]}}: the last quote in the window before each mark."""
    out: dict[int, dict] = {mark: {} for mark in marks}
    for i in range(0, len(marks), WINDOWS_PER_QUERY):
        part = marks[i:i + WINDOWS_PER_QUERY]
        ends = [(mark, millis(day, mark)) for mark in part]
        windows = [{"conjunction": "AND", "filters": [
            {"field": "TRADE_TIME", "operation": ">=", "value": end - window_s * 1000},
            {"field": "TRADE_TIME", "operation": "<", "value": end}]} for _, end in ends]
        body = {"filter": {"ticker": "SPX", "expirationDate": day, "strikePrice": strikes},
                "timeRange": {"startTime": iso(day, part[0] - window_s / 60), "endTime": iso(day, part[-1])},
                "filterExpression": {"conjunction": "OR", "filters": windows} if len(windows) > 1 else windows[0],
                "size": 1000, "includes": FIELDS, "sort": {"field": "TRADE_TIME", "direction": "DESCENDING"}}
        while True:
            answer = client.post(TAPE, body)
            for row in answer.get("data") or []:
                bid, ask, when = row.get("bidPrice"), row.get("askPrice"), row["tradeTime"]
                if bid is None or ask is None or ask <= 0 or bid < 0 or ask < bid:
                    continue
                mark, end = next((m, e) for m, e in ends if e - window_s * 1000 <= when < e)
                name = f"{row['strikePrice']:g}{row['contractType'][0]}"
                old = out[mark].get(name)
                age = (end - when) / 1000
                if old is None or age < old[3]:
                    out[mark][name] = [bid, ask, row.get("stockPrice"), age]
            if not answer.get("nextSearchAfter"):
                break
            body["searchAfter"] = answer["nextSearchAfter"]
    return out


def path_quotes(client: Client, day: str, strikes: list[int], marks: list[int], spot: dict[int, list]) -> dict:
    """Quotes at each mark. A strike that trades rarely gets a longer window, because it adds few rows."""
    found = quotes(client, day, strikes, marks, PATH_WINDOW_S)

    def seen(strike: int) -> int:
        return sum(f"{strike}{'P' if strike < spot.get(m - 1, [0] * 4)[3] else 'C'}" in found[m] for m in marks)

    slow = [k for k in strikes if seen(k) < len(marks) / 2]
    if slow:
        late = quotes(client, day, slow, marks, SLOW_WINDOW_S)
        found = {m: late[m] | found[m] for m in marks}
    return found


def fetch_day(client: Client, day: str) -> dict:
    """All data of one session. `reason` is set when the session cannot be used."""
    bars = client.post(BARS, {"filter": {"ticker": "SPX"}, "aggregationPeriod": "1m",
                              "timeRange": {"startTime": iso(day, 570), "endTime": iso(day, 962)}}).get("data") or {}
    start = millis(day, 0)
    spot = {(int(k) - start) // 60_000: [v["openPrice"], v["highPrice"], v["lowPrice"], v["closePrice"]]
            for k, v in bars.items()}
    doc: dict = {"day": day, "spot": spot, "entries": {}, "path": {}}
    if not spot:
        return doc | {"reason": "no SPX bars"}
    if max(spot) < 955:
        return doc | {"reason": "no SPX bars after 15:55"}
    needed: dict[int, set[int]] = {}
    for entry in sorted({spec.entry for spec in SPECS}):
        last = spot.get(entry - 1)
        if last is None:
            doc["entries"][entry] = {"reason": "no SPX bar before the entry"}
            continue
        center = nearest_strike(last[3])
        near = quotes(client, day, [center + k for k in (-10, -5, 0, 5, 10)], [entry], ENTRY_WINDOW_S)[entry]
        atm = straddle_mid(near, last[3])
        if atm is None:
            doc["entries"][entry] = {"reason": "no at-the-money straddle quote"}
            continue
        legs: set[int] = set()
        for spec in SPECS:
            if spec.entry == entry:
                put, call = short_strikes(last[3], atm * spec.multiple)
                legs |= {put, call} | {put - w for w in WIDTHS} | {call + w for w in WIDTHS}
        found = quotes(client, day, sorted(legs), [entry], ENTRY_WINDOW_S)[entry]
        if any(f"{k}{'P' if k < last[3] else 'C'}" not in found for k in legs):
            found = quotes(client, day, sorted(legs), [entry], WIDE_WINDOW_S)[entry] | found
        doc["entries"][entry] = {"spot": last[3], "straddle": atm, "quotes": near | found}
        needed[entry] = legs
    marks = [m for m in range(min(needed, default=LAST_EXIT) + GRID_MINUTES, LAST_EXIT + 1, GRID_MINUTES)]
    for group in sorted({tuple(e for e in needed if e < m) for m in marks}):
        part = [m for m in marks if tuple(e for e in needed if e < m) == group]
        strikes = sorted(set().union(*(needed[e] for e in group)))
        for i in range(0, len(part), WINDOWS_PER_QUERY):
            doc["path"] |= path_quotes(client, day, strikes, part[i:i + WINDOWS_PER_QUERY], doc["spot"])
    if needed:
        strikes = sorted(set().union(*needed.values()))
        wide = quotes(client, day, strikes, [LAST_EXIT], WIDE_WINDOW_S)[LAST_EXIT]
        doc["path"][LAST_EXIT] = wide | doc["path"].get(LAST_EXIT, {})
    return doc


def fetch_vix(client: Client, first: date, last: date) -> dict[str, float]:
    """Daily VIX closes. The API answers at most about six months at once."""
    closes: dict[str, float] = {}
    start = first - timedelta(days=10)
    while start <= last:
        end = min(start + timedelta(days=150), last)
        rows = client.post(BARS, {"filter": {"ticker": "VIX"}, "aggregationPeriod": "1d", "timeRange": {
            "startTime": iso(str(start), 0), "endTime": iso(str(end), 1439)}}).get("data") or {}
        for stamp, row in rows.items():
            closes[str(datetime.fromtimestamp(int(stamp) / 1000, UTC).date())] = row["closePrice"]
        start = end + timedelta(days=1)
    return closes


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--env", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--first", default="2025-01-02")
    parser.add_argument("--last", default="2026-12-31")
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    client = Client(load_key(args.env))
    first, last = date.fromisoformat(args.first), date.fromisoformat(args.last)
    (args.out / "vix.json").write_text(json.dumps(fetch_vix(client, first, last)))
    days = [str(first + timedelta(days=i)) for i in range((last - first).days + 1)]
    todo = [d for d in days if date.fromisoformat(d).weekday() < 5 and not (args.out / f"{d}.json.gz").exists()]
    began = time.monotonic()

    def run(day: str) -> str:
        doc = fetch_day(client, day)
        part = args.out / f"{day}.part"
        with gzip.open(part, "wt") as handle:
            json.dump(doc, handle)
        part.rename(args.out / f"{day}.json.gz")
        return day

    with ThreadPoolExecutor(args.workers) as pool:
        for n, day in enumerate(pool.map(run, todo), 1):
            if n % 10 == 0 or n == len(todo):
                print(f"{n}/{len(todo)} {day} calls={client.calls} min={(time.monotonic() - began) / 60:.1f}", flush=True)


if __name__ == "__main__":
    main()
