"""Macro valuation, consumer stress (FRED keyless) and NAAIM Exposure Index collectors.

Jobs:
- `macro-sentiment`: 7 keyless FRED CSV series for Buffett Indicator (#15: NCBEILQ027S, GDP) and
  consumer stress & unemployment (#16: UMCSENT, UNRATE, DRCCLACBS, REVOLSL, DPSACBW027SBOG).
- `naaim-exposure`: weekly public NAAIM Exposure Index HTML table from index.naaim.org (#21:
  NAAIM_EXPOSURE, NAAIM_BEARISH, NAAIM_BULLISH, NAAIM_STDDEV; 3-month public publication delay).

Research context only: nothing here places, sizes, arms or routes orders.
"""

from __future__ import annotations

from datetime import date, datetime
from html.parser import HTMLParser
from typing import Any

from ..context import ArgumentError, Context
from ..upstream import UpstreamError
from ..values import num
from .macro import point
from .series import fetch_fred_series

BUFFETT_FRED_SERIES: tuple[tuple[str, str], ...] = (
    ("NCBEILQ027S", "NCBEILQ027S"),
    ("GDP", "GDP"),
)
CONSUMER_FRED_SERIES: tuple[tuple[str, str], ...] = (
    ("UMCSENT", "UMCSENT"),
    ("UNRATE", "UNRATE"),
    ("DRCCLACBS", "DRCCLACBS"),
    ("REVOLSL", "REVOLSL"),
    ("DPSACBW027SBOG", "DPSACBW027SBOG"),
)
BUFFETT_DEFAULT_START = date(1950, 1, 1)
CONSUMER_DEFAULT_DAYS = 550

NAAIM_TABLE_URL = "https://index.naaim.org/embeddable/table"
MAX_NAAIM_HTML_BYTES = 2_000_000
_NAAIM_OPTIONAL_COLUMNS: tuple[tuple[str, str], ...] = (
    ("bearish", "NAAIM_BEARISH"),
    ("bullish", "NAAIM_BULLISH"),
    ("deviation", "NAAIM_STDDEV"),
)


def _no_symbols(ctx: Context) -> None:
    if ctx.symbols is not None:
        raise ArgumentError(f"{ctx.job} takes no --symbols")


class _TableParser(HTMLParser):
    """Collect rows of each HTML <table> without requiring <tbody>."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.tables: list[list[list[str]]] = []
        self._table_depth = 0
        self._current_table: list[list[str]] | None = None
        self._current_row: list[str] | None = None
        self._cell_parts: list[str] | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        lower = tag.lower()
        if lower == "table":
            self._table_depth += 1
            if self._table_depth == 1:
                self._current_table = []
        elif self._table_depth == 1:
            if lower == "tr":
                self._current_row = []
            elif lower in ("th", "td") and self._current_row is not None:
                self._cell_parts = []

    def handle_endtag(self, tag: str) -> None:
        lower = tag.lower()
        if lower == "table" and self._table_depth > 0:
            if self._table_depth == 1 and self._current_table is not None:
                self.tables.append(self._current_table)
                self._current_table = None
                self._current_row = None
                self._cell_parts = None
            self._table_depth -= 1
        elif self._table_depth == 1:
            if lower in ("th", "td") and self._cell_parts is not None and self._current_row is not None:
                self._current_row.append(" ".join("".join(self._cell_parts).split()))
                self._cell_parts = None
            elif lower == "tr" and self._current_row is not None and self._current_table is not None:
                if self._current_row:
                    self._current_table.append(self._current_row)
                self._current_row = None

    def handle_data(self, data: str) -> None:
        if self._cell_parts is not None:
            self._cell_parts.append(data)


def _parse_naaim_date(raw: str) -> str | None:
    text = raw.strip()
    if not text:
        return None
    for fmt in ("%m/%d/%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(text, fmt).date().isoformat()
        except ValueError:
            continue
    return None


def _parse_naaim_number(raw: str) -> float | None:
    text = raw.strip()
    if text.endswith("%"):
        text = text[:-1].strip()
    return num(text)


def parse_naaim_table(html: str, first: str | None = None) -> tuple[list[dict[str, Any]], list[str]]:
    """Parse index.naaim.org/embeddable/table HTML into macro_points rows plus schema-drift warnings.

    Validates table presence, required headers (`Date`, `NAAIM Number`), and at least one parsed
    exposure row before applying the optional `first` (`YYYY-MM-DD`) cutoff. Duplicate dates resolve
    last-row-wins. Raises ValueError on oversized payloads or missing/broken table structure.
    """
    if len(html.encode("utf-8")) > MAX_NAAIM_HTML_BYTES:
        raise ValueError(f"naaim html exceeds {MAX_NAAIM_HTML_BYTES} bytes")
    parser = _TableParser()
    parser.feed(html)
    parser.close()

    header_map: dict[str, int] | None = None
    data_rows: list[list[str]] = []
    for table in parser.tables:
        for idx, row in enumerate(table):
            lowered = {cell.strip().lower(): col for col, cell in enumerate(row)}
            if "date" in lowered and "naaim number" in lowered:
                header_map = lowered
                data_rows = table[idx + 1 :]
                break
        if header_map is not None:
            break

    if header_map is None:
        raise ValueError("naaim html missing table with Date and NAAIM Number headers")

    warnings: list[str] = []
    optional_indices: list[tuple[str, int]] = []
    for header_name, series_id in _NAAIM_OPTIONAL_COLUMNS:
        col_idx = header_map.get(header_name)
        if col_idx is None:
            warnings.append(f"naaim table missing optional column '{header_name}' ({series_id})")
        else:
            optional_indices.append((series_id, col_idx))

    date_idx = header_map["date"]
    exposure_idx = header_map["naaim number"]
    by_date: dict[str, list[dict[str, Any]]] = {}
    parsed_exposure_count = 0

    for cells in data_rows:
        if len(cells) <= max(date_idx, exposure_idx):
            continue
        day = _parse_naaim_date(cells[date_idx])
        exposure = _parse_naaim_number(cells[exposure_idx])
        if day is None or exposure is None:
            continue
        parsed_exposure_count += 1
        day_rows = [point("NAAIM_EXPOSURE", day, exposure)]
        for series_id, col_idx in optional_indices:
            if col_idx < len(cells):
                val = _parse_naaim_number(cells[col_idx])
                if val is not None:
                    day_rows.append(point(series_id, day, val))
        by_date[day] = day_rows

    if parsed_exposure_count == 0:
        raise ValueError("naaim table contained no valid (Date, NAAIM Number) rows")

    out: list[dict[str, Any]] = []
    for day in sorted(by_date):
        if first is None or day >= first:
            out.extend(by_date[day])
    return out, warnings


async def macro_sentiment(ctx: Context) -> dict[str, list[dict[str, Any]]]:
    """Keyless FRED Buffett Indicator (Z.1 + GDP) and consumer-stress/unemployment series."""
    _no_symbols(ctx)
    rows = ctx.table("macro_points")
    buffett_start = ctx.since if ctx.since is not None else BUFFETT_DEFAULT_START
    consumer_start = ctx.start(CONSUMER_DEFAULT_DAYS)
    await fetch_fred_series(ctx, BUFFETT_FRED_SERIES, buffett_start, rows)
    await fetch_fred_series(ctx, CONSUMER_FRED_SERIES, consumer_start, rows)
    return {"macro_points": rows}


async def naaim_exposure(ctx: Context) -> dict[str, list[dict[str, Any]]]:
    """Weekly NAAIM Exposure Index from index.naaim.org public table (3-month public delay)."""
    _no_symbols(ctx)
    rows = ctx.table("macro_points")
    first = ctx.since.isoformat() if ctx.since is not None else None
    try:
        html = await ctx.up.http_text(NAAIM_TABLE_URL, max_bytes=MAX_NAAIM_HTML_BYTES)
    except UpstreamError as exc:
        ctx.failed("naaim table", exc)
        return {"macro_points": rows}
    if html is None:
        ctx.failed("naaim table", UpstreamError("not_found", "naaim embeddable table answered 404"))
        return {"macro_points": rows}
    try:
        parsed, warnings = parse_naaim_table(html, first)
    except ValueError as exc:
        ctx.failed("naaim table", UpstreamError("error", str(exc)))
        return {"macro_points": rows}
    ctx.ok()
    for warning in warnings:
        ctx.warn(warning)
    if not parsed and first is not None:
        ctx.warn(f"naaim table: no rows on or after {first} (public data has ~90-day delay)")
    rows.extend(parsed)
    return {"macro_points": rows}
