"""Public data for the Santa checklist: Yahoo daily bars and FRED RPONTTLD (research only).

Standard library only. `parse_*` are pure; `fetch_*` do one HTTPS GET each with a timeout. The
response bodies are third-party data: they are parsed as numbers and never run or followed.
"""
from __future__ import annotations

import csv
import io
import json
import urllib.parse
import urllib.request
from collections.abc import Callable
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

from .rules import Series

NEW_YORK = ZoneInfo("America/New_York")
SESSION_FINAL_MINUTE = 16 * 60 + 15
YAHOO_CHART = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?{query}"
FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv?id={series}&cosd={start}"
TIMEOUT_SECONDS = 30
_BROWSER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) vertex-research"
# FRED does not answer every client: the default python-requests agent gets the file.
_FRED_AGENT = "python-requests/2.32"

Get = Callable[[str, str], bytes]


class _HttpsRedirects(urllib.request.HTTPRedirectHandler):
    """Follow a redirect only to another https URL."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not newurl.startswith("https://"):
            raise ValueError("a redirect left https")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


# No proxy from the environment: the request goes to the named public server only.
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), _HttpsRedirects())


def http_get(url: str, agent: str) -> bytes:
    if not url.startswith("https://"):
        raise ValueError("only https URLs are fetched")
    request = urllib.request.Request(url, headers={"User-Agent": agent})
    with _OPENER.open(request, timeout=TIMEOUT_SECONDS) as response:
        return response.read()


def yahoo_url(symbol: str, now: datetime) -> str:
    query = urllib.parse.urlencode({
        "period1": 0, "period2": int(now.timestamp()), "interval": "1d",
        "includeAdjustedClose": "true", "events": "div,split",
    })
    return YAHOO_CHART.format(symbol=urllib.parse.quote(symbol), query=query)


def _positive(value: object) -> float | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0:
        return float(value)
    return None


def parse_yahoo(symbol: str, body: bytes) -> Series:
    """Daily bars from a Yahoo chart document. Rows without a positive close are dropped (G3)."""
    document = json.loads(body)
    results = document.get("chart", {}).get("result") or []
    if not results:
        raise ValueError(f"Yahoo returned no chart for {symbol}")
    result = results[0]
    stamps = result.get("timestamp") or []
    offset = int(result.get("meta", {}).get("gmtoffset", 0))
    indicators = result.get("indicators", {})
    closes = (indicators.get("quote") or [{}])[0].get("close") or []
    adjusted = (indicators.get("adjclose") or [{}])[0].get("adjclose") or closes
    rows: dict[date, tuple[float, float]] = {}
    for index, stamp in enumerate(stamps):
        close = _positive(closes[index] if index < len(closes) else None)
        if close is None:
            continue
        adj = _positive(adjusted[index] if index < len(adjusted) else None) or close
        day = datetime.fromtimestamp(int(stamp) + offset, tz=timezone.utc).date()
        rows[day] = (close, adj)
    if not rows:
        raise ValueError(f"Yahoo returned no bars for {symbol}")
    days = sorted(rows)
    return Series(symbol, tuple(days), tuple(rows[d][0] for d in days), tuple(rows[d][1] for d in days))


def completed(series: Series, now: datetime) -> Series:
    """Drop bars that are not complete sessions at `now` (G4): today's bar before 16:15 New York."""
    local = now.astimezone(NEW_YORK)
    today = local.date()
    final = local.hour * 60 + local.minute >= SESSION_FINAL_MINUTE
    keep = [i for i, day in enumerate(series.dates) if day < today or (day == today and final)]
    return Series(series.symbol, tuple(series.dates[i] for i in keep), tuple(series.close[i] for i in keep),
                  tuple(series.adj[i] for i in keep))


def parse_fred(body: bytes) -> list[tuple[date, float]]:
    """(date, value) rows of a FRED graph CSV; blank values (".") are skipped."""
    reader = csv.reader(io.StringIO(body.decode("utf-8")))
    next(reader, None)
    rows: list[tuple[date, float]] = []
    for row in reader:
        if len(row) < 2:
            continue
        try:
            rows.append((date.fromisoformat(row[0]), float(row[1])))
        except ValueError:
            continue
    return rows


def fetch_series(symbols: tuple[str, ...], now: datetime, get: Get = http_get) -> dict[str, Series]:
    return {symbol: completed(parse_yahoo(symbol, get(yahoo_url(symbol, now), _BROWSER_AGENT)), now)
            for symbol in symbols}


def fetch_fred(series: str, start: str, get: Get = http_get) -> list[tuple[date, float]]:
    return parse_fred(get(FRED_CSV.format(series=series, start=start), _FRED_AGENT))
