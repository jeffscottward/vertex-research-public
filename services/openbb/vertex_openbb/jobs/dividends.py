"""Yahoo Finance v8 chart events job for historical dividends and stock splits (`yahoo-dividends`)."""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote

from ..context import Context
from ..upstream import UpstreamError
from ..values import rounded

YAHOO_EVENTS_URL = (
    "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
    "?period1={p1}&period2={p2}&interval=1d&events=div,splits"
)
YAHOO_HEADERS = {"User-Agent": "Mozilla/5.0"}
_CURRENCY = re.compile(r"^[A-Z]{3}$", re.ASCII)


def _unix_to_iso_date(ts: Any) -> str | None:
    if isinstance(ts, bool) or not isinstance(ts, (int, float)):
        return None
    try:
        return datetime.fromtimestamp(float(ts), tz=timezone.utc).date().isoformat()
    except (OverflowError, OSError, ValueError):
        return None


def parse_yahoo_events(symbol: str, text: str, first: str) -> list[dict[str, Any]]:
    """Parse Yahoo Finance v8 chart JSON into corporate_actions rows (dividends and splits)."""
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
    raw_currency = str(meta.get("currency") or "").strip().upper()
    currency = raw_currency if _CURRENCY.fullmatch(raw_currency) else None

    events = result.get("events")
    if not isinstance(events, dict):
        return []

    rows: list[dict[str, Any]] = []
    dividends = events.get("dividends")
    if isinstance(dividends, dict):
        for item in dividends.values():
            if not isinstance(item, dict):
                continue
            ex_date = _unix_to_iso_date(item.get("date"))
            amount = rounded(item.get("amount"), 6)
            if ex_date is None or ex_date < first or amount is None or amount <= 0:
                continue
            rows.append(
                {
                    "actionType": "dividend",
                    "amount": amount,
                    "currency": currency,
                    "exDate": ex_date,
                    "source": "yahoo",
                    "splitDenominator": None,
                    "splitNumerator": None,
                    "symbol": symbol,
                }
            )

    splits = events.get("splits")
    if isinstance(splits, dict):
        for item in splits.values():
            if not isinstance(item, dict):
                continue
            ex_date = _unix_to_iso_date(item.get("date"))
            num_val = rounded(item.get("numerator"), 6)
            den_val = rounded(item.get("denominator"), 6)
            if (
                ex_date is None
                or ex_date < first
                or num_val is None
                or den_val is None
                or num_val <= 0
                or den_val <= 0
            ):
                continue
            ratio = rounded(num_val / den_val, 6)
            if ratio is None or ratio <= 0:
                continue
            rows.append(
                {
                    "actionType": "split",
                    "amount": ratio,
                    "currency": currency,
                    "exDate": ex_date,
                    "source": "yahoo",
                    "splitDenominator": den_val,
                    "splitNumerator": num_val,
                    "symbol": symbol,
                }
            )
    return rows


async def yahoo_dividends(ctx: Context) -> dict[str, list[dict[str, Any]]]:
    """Yahoo Finance v8 dividends and stock splits -> corporate_actions."""
    start = ctx.start(10 * 365)
    first = start.isoformat()
    p1 = int(datetime(start.year, start.month, start.day, tzinfo=timezone.utc).timestamp())
    p2 = int(datetime(ctx.today.year, ctx.today.month, ctx.today.day, 23, 59, 59, tzinfo=timezone.utc).timestamp())
    symbols = ctx.symbols if ctx.symbols is not None else ctx.core_and_stocks
    rows = ctx.table("corporate_actions")

    for sym in symbols:
        url = YAHOO_EVENTS_URL.format(symbol=quote(sym, safe=""), p1=p1, p2=p2)
        try:
            text = await ctx.up.http_text(url, headers=YAHOO_HEADERS)
            if text is None:
                ctx.failed(f"yahoo dividends {sym}", UpstreamError("not_found", f"HTTP 404 for {sym}"))
                continue
            ctx.take(
                f"yahoo dividends {sym}",
                [text],
                lambda t=text, s=sym: parse_yahoo_events(s, t, first),
                rows,
                expect_rows=False,
            )
        except UpstreamError as exc:
            ctx.failed(f"yahoo dividends {sym}", exc)

    return {"corporate_actions": rows}
