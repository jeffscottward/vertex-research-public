"""Yahoo chart daily closes of the cross-asset series (`cross-asset-prices`).

Inputs of the @figuringoutmoney cross-asset readouts (#7 #9 #10 #11 #12 #13, design
`docs/vertex-rebuild/designs/fom-cross-asset-series/plan.md`): BTC-USD, the S&P 500 index, the
PHLX housing index, the US dollar index, DBC, KWEB and the sector ETFs of the USO scan. One public
Yahoo chart request per series (no key, no IBKR). Rows go to `daily_series` with `adjClose` null:
Yahoo rescales every older adjusted close after a dividend, so a short window of adjusted closes
does not join the stored rows. Only finished sessions are kept: a row dated today (New York) or
later is dropped. Yahoo's chart close is split-adjusted: when the answer holds a split dated inside
the window, the series is read again from FULL_REFRESH_SINCE, so the upsert by date puts the whole
stored history on the scale of the new split. MOVE (ICE BofA bond volatility, Yahoo ^MOVE) and
US02Y (2-year Treasury constant maturity, keyless FRED DGS2; Yahoo has no 2-year yield history)
feed the market health board's macro tiles and backtests (card vertex-health-board-macro-tickers).
Research only: public market data, no orders.
"""

from __future__ import annotations

import asyncio
import json
from datetime import date, datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from ..context import ArgumentError, Context
from ..rows import CROSS_ASSET_IDS
from ..upstream import UpstreamError
from ..values import rounded

# Series id -> Yahoo symbol (the id must match the contract's MARKET_DAILY_SERIES_ID_PATTERN).
YAHOO_SYMBOLS: dict[str, str] = {
    "BTC-USD": "BTC-USD",
    "SPX": "^GSPC",
    "HGX": "^HGX",
    "DXY": "DX-Y.NYB",
    "MOVE": "^MOVE",
    "DBC": "DBC",
    "KWEB": "KWEB",
    "KRE": "KRE",
    "SOXX": "SOXX",
    "JETS": "JETS",
    "XLB": "XLB",
    "XLC": "XLC",
    "XLE": "XLE",
    "XLF": "XLF",
    "XLI": "XLI",
    "XLK": "XLK",
    "XLP": "XLP",
    "XLRE": "XLRE",
    "XLU": "XLU",
    "XLV": "XLV",
    "XLY": "XLY",
    "CPER": "CPER",
    "ITB": "ITB",
    "XRT": "XRT",
    "ARKK": "ARKK",
    "SPHB": "SPHB",
    "SPLV": "SPLV",
    "HYG": "HYG",
    "IEF": "IEF",
}
# Series id -> keyless FRED id (fredgraph.csv), for series without Yahoo history.
FRED_IDS: dict[str, str] = {"US02Y": "DGS2"}
FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv?id={fred_id}&cosd={start}"
CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?period1={p1}&period2={p2}&interval=1d&events=split"
HEADERS = {"User-Agent": "Mozilla/5.0"}
DEFAULT_DAYS = 10
# The backfill start and the start of a read after a split: the readouts read from 2011-12-26.
FULL_REFRESH_SINCE = date(2011, 12, 1)
# Pause between two Yahoo requests of one run (the rig also reads Yahoo in other jobs).
REQUEST_SPACING_S = 0.25
NEW_YORK = ZoneInfo("America/New_York")
DECIMALS = 6


def _zone(name: Any) -> ZoneInfo:
    if isinstance(name, str) and name:
        try:
            return ZoneInfo(name)
        except (ZoneInfoNotFoundError, ValueError):
            pass
    return NEW_YORK


def _at(values: Any, index: int) -> Any:
    return values[index] if isinstance(values, list) and index < len(values) else None


def parse_chart(series_id: str, text: str, first: str, last: str) -> list[dict[str, Any]]:
    """Yahoo v8 chart JSON -> daily_series rows dated `first <= date < last`, in date order.

    The date of a bar is its timestamp in the exchange time zone (`meta.exchangeTimezoneName`, UTC
    for BTC-USD; New York when absent). A bar without a finite close is skipped; open, high and low
    are null when not finite. A later bar on the same date replaces the earlier one.
    """
    payload = json.loads(text)
    if not isinstance(payload, dict) or not isinstance(payload.get("chart"), dict):
        raise ValueError("unexpected Yahoo chart JSON envelope")
    chart = payload["chart"]
    if chart.get("error") is not None:
        raise ValueError(f"Yahoo chart API error: {chart['error']}")
    results = chart.get("result")
    if not isinstance(results, list) or not results or not isinstance(results[0], dict):
        raise ValueError("Yahoo chart JSON missing result")
    result = results[0]
    meta = result.get("meta") if isinstance(result.get("meta"), dict) else {}
    zone = _zone(meta.get("exchangeTimezoneName"))
    stamps = result.get("timestamp")
    if stamps is None:
        return []
    if not isinstance(stamps, list):
        raise ValueError("Yahoo chart timestamp is not a list")
    indicators = result.get("indicators") if isinstance(result.get("indicators"), dict) else {}
    quotes = indicators.get("quote")
    quote_block = quotes[0] if isinstance(quotes, list) and quotes and isinstance(quotes[0], dict) else {}
    rows: dict[str, dict[str, Any]] = {}
    for index, stamp in enumerate(stamps):
        if isinstance(stamp, bool) or not isinstance(stamp, (int, float)):
            continue
        try:
            day = datetime.fromtimestamp(float(stamp), tz=timezone.utc).astimezone(zone).date().isoformat()
        except (OverflowError, OSError, ValueError):
            continue
        if day < first or day >= last:
            continue
        close = rounded(_at(quote_block.get("close"), index), DECIMALS)
        if close is None or close <= 0:
            continue
        high = rounded(_at(quote_block.get("high"), index), DECIMALS)
        low = rounded(_at(quote_block.get("low"), index), DECIMALS)
        if (high is not None and high < close) or (low is not None and low > close):
            # A range that does not hold its own close is a bad print: keep the close only.
            high = low = None
        rows[day] = {
            "adjClose": None,
            "close": close,
            "date": day,
            "high": high,
            "low": low,
            "open": rounded(_at(quote_block.get("open"), index), DECIMALS),
            "seriesId": series_id,
        }
    return [rows[day] for day in sorted(rows)]


def split_dates(text: str, first: str, last: str) -> list[str]:
    """Dates `first <= date < last` of the splits in a Yahoo chart answer (`events.splits`)."""
    payload = json.loads(text)
    chart = payload.get("chart") if isinstance(payload, dict) else None
    results = chart.get("result") if isinstance(chart, dict) else None
    result = results[0] if isinstance(results, list) and results and isinstance(results[0], dict) else {}
    events = result.get("events") if isinstance(result.get("events"), dict) else {}
    splits = events.get("splits") if isinstance(events.get("splits"), dict) else {}
    out = []
    for item in splits.values():
        stamp = item.get("date") if isinstance(item, dict) else None
        if isinstance(stamp, bool) or not isinstance(stamp, (int, float)):
            continue
        try:
            day = datetime.fromtimestamp(float(stamp), tz=timezone.utc).date().isoformat()
        except (OverflowError, OSError, ValueError):
            continue
        if first <= day < last:
            out.append(day)
    return sorted(out)


def parse_fred(series_id: str, text: str, first: str, last: str) -> list[dict[str, Any]]:
    """FRED fredgraph.csv -> daily_series rows dated `first <= date < last`; '.' (a gap) is skipped."""
    lines = text.splitlines()
    if not lines or "," not in lines[0]:
        raise ValueError(f"unexpected fredgraph.csv header: {lines[:1]!r}")
    rows = []
    for line in lines[1:]:
        day, _, raw = line.partition(",")
        if not (first <= day < last):
            continue
        try:
            close = rounded(float(raw), DECIMALS)
        except ValueError:
            continue
        if close is None or close <= 0:
            continue
        rows.append(
            {"adjClose": None, "close": close, "date": day, "high": None, "low": None, "open": None, "seriesId": series_id}
        )
    return sorted(rows, key=lambda row: row["date"])


async def _fred_rows(ctx: Context, series_id: str, first: str, last: str, rows: list[dict[str, Any]]) -> None:
    fred_id = FRED_IDS[series_id]
    source = f"fred {fred_id}"
    try:
        text = await ctx.up.http_text(FRED_CSV.format(fred_id=fred_id, start=first))
    except UpstreamError as exc:
        ctx.failed(source, exc)
        return
    if text is None:
        ctx.failed(source, UpstreamError("not_found", "fredgraph.csv answered 404"))
        return
    failed_before = ctx.sources_failed
    out = ctx.take(source, [text], lambda t=text: parse_fred(series_id, t, first, last), rows, expect_rows=False)
    if not out and ctx.sources_failed == failed_before:
        ctx.warn(f"{source}: no observation since {first}")


def _epoch(day: date) -> int:
    return int(datetime(day.year, day.month, day.day, tzinfo=timezone.utc).timestamp())


async def _chart_text(ctx: Context, source: str, series_id: str, start: date, p2: int) -> str | None:
    """One Yahoo chart answer from one day before `start`; None (and the series failed) on an error."""
    p1 = _epoch(start - timedelta(days=1))
    url = CHART_URL.format(symbol=quote(YAHOO_SYMBOLS[series_id], safe=""), p1=p1, p2=p2)
    try:
        text = await ctx.up.http_text(url, headers=HEADERS)
    except UpstreamError as exc:
        ctx.failed(source, exc)
        return None
    if text is None:
        ctx.failed(source, UpstreamError("not_found", f"HTTP 404 for {YAHOO_SYMBOLS[series_id]}"))
    return text


async def cross_asset_prices(ctx: Context) -> dict[str, list[dict[str, Any]]]:
    """Yahoo chart daily rows of the cross-asset series -> daily_series."""
    ids = ctx.symbol_list(CROSS_ASSET_IDS)
    unknown = [s for s in ids if s not in YAHOO_SYMBOLS and s not in FRED_IDS]
    if unknown:
        raise ArgumentError(f"--symbols for cross-asset-prices must be cross-asset series ids, not {', '.join(unknown)}")
    start = ctx.start(DEFAULT_DAYS)
    first = start.isoformat()
    # Finished sessions only: the New York date of the run is excluded (ctx.today is New York).
    last = ctx.today.isoformat()
    # One day of margin on both sides: the bar date is read in the exchange time zone.
    p2 = _epoch(ctx.today + timedelta(days=1))
    rows = ctx.table("daily_series")
    for position, series_id in enumerate(ids):
        if position:
            await asyncio.sleep(REQUEST_SPACING_S)
        if series_id in FRED_IDS:
            await _fred_rows(ctx, series_id, first, last, rows)
            continue
        source = f"yahoo chart {series_id}"
        text = await _chart_text(ctx, source, series_id, start, p2)
        if text is None:
            continue
        window_first = first
        try:
            splits = split_dates(text, first, last)
        except ValueError:
            splits = []
        if splits and start > FULL_REFRESH_SINCE:
            # A split rescales every older close: read the series again from the backfill start.
            ctx.info(f"{source}: split on {splits[-1]}; read again since {FULL_REFRESH_SINCE.isoformat()}")
            await asyncio.sleep(REQUEST_SPACING_S)
            text = await _chart_text(ctx, source, series_id, FULL_REFRESH_SINCE, p2)
            if text is None:
                continue
            window_first = FULL_REFRESH_SINCE.isoformat()
        failed_before = ctx.sources_failed
        out = ctx.take(
            source, [text], lambda t=text, s=series_id, f=window_first: parse_chart(s, t, f, last), rows, expect_rows=False
        )
        if not out and ctx.sources_failed == failed_before:
            ctx.warn(f"{source}: no finished session since {first}")
    return {"daily_series": rows}
