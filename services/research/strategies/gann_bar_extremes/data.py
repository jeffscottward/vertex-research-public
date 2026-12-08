"""Historical market data loading and bar hygiene for Core 7 canonical markets.

Canonical Core 7 markets mirror `packages/shared/src/universes/index.ts`:
- `ES=F` / `SPY` (S&P 500)
- `NQ=F` / `QQQ` (Nasdaq-100)
- `YM=F` / `DIA` (Dow 30)
- `RTY=F` / `IWM` (Russell 2000)
- `GC=F` / `GLD` (Gold)
- `SI=F` / `SLV` (Silver)
- `CL=F` / `USO` (WTI crude oil)
"""

from __future__ import annotations

import datetime
import json
import math
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Literal

from .engine import Bar


@dataclass(frozen=True)
class Core7Market:
    """One canonical Core 7 market pairing a research future with its options-tradable ETF twin."""

    root: str
    future: str
    etf: str
    market: str
    vol_index: str | None
    option_half_spread_usd: float


CORE7_MARKETS: tuple[Core7Market, ...] = (
    Core7Market("ES", "ES=F", "SPY", "S&P 500", "^VIX", 0.03),
    Core7Market("NQ", "NQ=F", "QQQ", "Nasdaq-100", "^VXN", 0.03),
    Core7Market("YM", "YM=F", "DIA", "Dow 30", "^VIX", 0.05),
    Core7Market("RTY", "RTY=F", "IWM", "Russell 2000", "^VIX", 0.03),
    Core7Market("GC", "GC=F", "GLD", "Gold", "^GVZ", 0.05),
    Core7Market("SI", "SI=F", "SLV", "Silver", None, 0.04),
    Core7Market("CL", "CL=F", "USO", "WTI crude oil", "^OVX", 0.06),
)


@dataclass(frozen=True)
class SeriesCoverage:
    """Data hygiene and coverage summary for one fetched symbol/timeframe."""

    symbol: str
    timeframe: str
    raw_rows: int
    valid_rows: int
    dropped_rows: int
    first_date: str
    last_date: str


def sanitize_bars(raw_bars: list[Bar]) -> tuple[list[Bar], int]:
    """Validate OHLC integrity, deduplicate timestamps, and sort strictly ascending."""
    by_ts: dict[int, Bar] = {}
    dropped = 0
    for bar in raw_bars:
        if not all(
            math.isfinite(v) for v in (bar.open, bar.high, bar.low, bar.close, bar.volume)
        ):
            dropped += 1
            continue
        if not (bar.open > 0.0 and bar.high > 0.0 and bar.low > 0.0 and bar.close > 0.0):
            dropped += 1
            continue
        if bar.high < bar.low:
            dropped += 1
            continue
        hi = max(bar.high, bar.open, bar.close)
        lo = min(bar.low, bar.open, bar.close)
        vol = bar.volume if bar.volume >= 0.0 else 0.0
        by_ts[bar.timestamp] = Bar(
            timestamp=bar.timestamp,
            date=bar.date,
            open=bar.open,
            high=hi,
            low=lo,
            close=bar.close,
            volume=vol,
        )
    ordered = [by_ts[ts] for ts in sorted(by_ts)]
    dropped += max(0, len(raw_bars) - dropped - len(ordered))
    return ordered, dropped


def fetch_yahoo_bars(
    symbol: str,
    *,
    interval: Literal["1d", "60m"] = "1d",
    period1: int = 631152000,
    period2: int = 1800000000,
    timeout: int = 20,
) -> tuple[list[Bar], SeriesCoverage]:
    """Fetch historical OHLCV bars from Yahoo Finance chart API and sanitize them.

    Note: for `1d`, explicit `period1`/`period2` prevents Yahoo from coarsening `range=max`
    to monthly candles. For `60m`, `range=730d` returns Yahoo's maximum 2-year hourly history.
    """
    encoded = urllib.parse.quote(symbol, safe="")
    if interval == "1d":
        url = (
            f"https://query1.finance.yahoo.com/v8/finance/chart/{encoded}"
            f"?period1={period1}&period2={period2}&interval=1d&includeAdjustedClose=true"
        )
    else:
        url = (
            f"https://query1.finance.yahoo.com/v8/finance/chart/{encoded}"
            f"?range=730d&interval=60m&includeAdjustedClose=true"
        )

    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        payload = json.loads(resp.read().decode("utf-8"))

    result = payload["chart"]["result"][0]
    timestamps = result.get("timestamp") or []
    quote = result["indicators"]["quote"][0]
    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    volumes = quote.get("volume") or []

    raw_bars: list[Bar] = []
    skipped_none = 0
    fmt = "%Y-%m-%d" if interval == "1d" else "%Y-%m-%d %H:%M"
    for i, ts in enumerate(timestamps):
        o = opens[i] if i < len(opens) else None
        h = highs[i] if i < len(highs) else None
        l = lows[i] if i < len(lows) else None
        c = closes[i] if i < len(closes) else None
        v = volumes[i] if i < len(volumes) else 0.0
        if o is None or h is None or l is None or c is None:
            skipped_none += 1
            continue
        dt = datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).strftime(fmt)
        raw_bars.append(
            Bar(
                timestamp=int(ts),
                date=dt,
                open=float(o),
                high=float(h),
                low=float(l),
                close=float(c),
                volume=float(v or 0.0),
            )
        )

    clean, dropped_invalid = sanitize_bars(raw_bars)
    cov = SeriesCoverage(
        symbol=symbol,
        timeframe=interval,
        raw_rows=len(timestamps),
        valid_rows=len(clean),
        dropped_rows=skipped_none + dropped_invalid,
        first_date=clean[0].date if clean else "",
        last_date=clean[-1].date if clean else "",
    )
    return clean, cov


def fetch_daily_close_map(symbol: str) -> dict[str, float]:
    """Fetch a `YYYY-MM-DD -> close` lookup map for vol indices (`^VIX`, `^IRX`, etc.)."""
    bars, _ = fetch_yahoo_bars(symbol, interval="1d")
    return {bar.date: bar.close for bar in bars}
