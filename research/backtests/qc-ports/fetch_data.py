"""Fetch the public data for the QuantConnect-idea ports (docs/specs/strategies/qc-*.md).

Research only. Network reads of free public data; writes local CSV files; places no orders.
Run (rig):
  uv run --no-project --python 3.12 --with yfinance==0.2.66 --with xlrd==2.0.2 \
      python research/backtests/qc-ports/fetch_data.py --out ~/Documents/reports/vertex-qc-ports/data

Source: IBKR first, Yahoo fills gaps (services/research/ibkr_history.py). With VERTEX_HISTORY_URL and
VERTEX_DEPLOY_STATUS_TOKEN set: ETFs from IBKR TRADES joined with ADJUSTED_LAST (adj_close, about 30
years back), futures from IBKR CONTFUT (latest window; adj_close = close), indices from IBKR IND bars
(CBOE; IRX and TNX in percent). Yahoo (auto_adjust=False) fills the dates before IBKR's first date
(ETF adj_close rescaled to IBKR's on the seam date) and everything when IBKR fails or is not configured.
Index fallbacks after Yahoo: the CBOE public history CSV (volatility indices), then the US Treasury par
yield (IRX 3-month, TNX 10-year) only when nothing else reaches the start.

Late Yahoo close: before the open Yahoo sometimes serves the last session's daily bar with an empty close (seen
2026-12-16 and 2026-12-23), while its quote metadata already holds that close. ``fill_last_close`` takes it from
there, else from the CBOE CSV or the quote's previousClose (the symbol already trades today), for completed
sessions only and never for futures. Open, high and low then repeat the close. SOURCES.json notes the fill as
``last_close_filled``.

Output (not committed: the IBKR, Yahoo, CBOE and Shiller terms do not allow redistribution):
- <SYMBOL>.csv, header `date,open,high,low,close,adj_close`: daily bars for the Core 7 ETF twins
  (SPY QQQ DIA IWM GLD SLV USO) and futures (ES=F NQ=F YM=F RTY=F GC=F SI=F CL=F).
  `close` is split-adjusted and not dividend-adjusted (the price options strike against);
  `adj_close` also adjusts dividends (total return).
- <INDEX>.csv, header `date,close`: implied-volatility and rate indices VIX VIX3M VXN VXD GVZ OVX IRX
  TNX (Yahoo fallback) and RVX VXSLV (no Yahoo history: IBKR, then the CBOE CSV).
  The headers stay exact (scripts/market-series/import.ts refuses other columns), so the per-row source
  is recorded in SOURCES.json instead: rows per source, failed sources and seams of every file.
- SHILLER.csv, header `month,price,earnings`: Robert Shiller's monthly S&P composite price and trailing
  12-month earnings (shillerdata.com ie_data.xls).
- SHA256SUMS of every file.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
import urllib.request
from collections.abc import Callable, Mapping, Sequence
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "services" / "research"))
import ibkr_history as ih  # noqa: E402
import shiller  # noqa: E402

ETFS = ("SPY", "QQQ", "DIA", "IWM", "GLD", "SLV", "USO")
FUTURES = ("ES=F", "NQ=F", "YM=F", "RTY=F", "GC=F", "SI=F", "CL=F")
YAHOO_INDICES = {"VIX": "^VIX", "VIX3M": "^VIX3M", "VXN": "^VXN", "VXD": "^VXD", "GVZ": "^GVZ",
                 "OVX": "^OVX", "IRX": "^IRX", "TNX": "^TNX"}
# Optional IV term indices (Yahoo-only fallback). Fetched non-fatally after core indices so a
# Yahoo outage never aborts the core qc-ports / funded-lower-bar-pie refresh; calendar sleeves
# fail closed in golive/generator.py when missing or stale.
OPTIONAL_TERM_INDICES = {"VIX6M": "^VIX6M"}
CBOE_INDICES = ("RVX", "VXSLV")
CBOE_URL = ih.CBOE_URL  # read by ih.cboe_daily
SHILLER_PAGE = shiller.PAGE_URL
START = "1990-01-01"
BAR_FIELDS = ("open", "high", "low", "close", "adj_close")
BAR_COLUMNS = ("Open", "High", "Low", "Close", "Adj Close")
NEW_YORK = ZoneInfo("America/New_York")
# Futures reopen at 18:00 New York and VIX at 20:15: a later quote belongs to the next session, in progress.
EVENING_SESSION_HOUR = 18
AGENT = {"User-Agent": "Mozilla/5.0 (vertex-research; public data)"}


def _get(url: str) -> bytes:
    request = urllib.request.Request(url, headers=AGENT)
    with urllib.request.urlopen(request, timeout=60) as response:  # noqa: S310 - fixed public https URLs
        return response.read()


def _usable(value: float) -> bool:
    return value == value and value > 0  # not NaN, not zero


def _last_trade(meta: Mapping) -> tuple[datetime, float] | None:
    """New York time and price of the last regular trade in the quote metadata."""
    stamp, price = meta.get("regularMarketTime"), meta.get("regularMarketPrice")
    if stamp is None or price is None or not _usable(float(price)):
        return None
    return datetime.fromtimestamp(int(stamp), NEW_YORK), float(price)


def _previous_close(meta: Mapping, last_close: float, empty_day: str, today: str) -> float | None:
    """The quote's previousClose, when it is certain to be the close of ``empty_day``.

    The quote must be of ``today`` and ``empty_day`` the weekday before it. The value must differ from the last
    usable close: an equal one may be a day old. The empty bar's range is no check: it can be the live bar of today."""
    trade, value = _last_trade(meta), meta.get("previousClose")
    if trade is None or value is None or trade[0].strftime("%Y-%m-%d") != today:
        return None
    if trade[0].hour >= EVENING_SESSION_HOUR:
        return None  # the next session trades: previousClose can already be the close of today
    day = date.fromisoformat(today)
    before = day - timedelta(days=3 if day.weekday() == 0 else 1)
    if empty_day != before.isoformat() or not _usable(float(value)):
        return None
    return None if math.isclose(float(value), last_close, rel_tol=1e-5) else float(value)


def fill_last_close(raw: Sequence[Mapping], meta: Mapping, end: str | None, today: str,
                    cboe: Callable[[], Sequence[Mapping]] | None = None) -> tuple[list[dict], dict | None]:
    """The usable rows of ``raw``, plus the last completed session when Yahoo left its close empty.

    The close comes from the quote metadata when the last regular trade was on that session. When the symbol
    already trades today it comes from ``cboe``, else from the quote's previousClose. Only a day after the last
    usable row, before ``end`` and before ``today`` (New York) is filled: a bar in progress is never used. The
    quote knows one session only: with an older empty bar it fills nothing, so the series ends early and the golive
    generator refuses it (it cannot see a day that every ETF lost). Returns the rows and a note, or None when
    nothing was filled."""
    rows = [dict(row) for row in raw if _usable(row["close"])]
    if end is None or not rows:
        return rows, None
    last, before = rows[-1]["date"], min(end, today)
    empty = {row["date"]: row for row in raw if last < row["date"] < before}

    def filled(day: str, close: float, source: str) -> tuple[list[dict], dict]:
        bar = empty.get(day, {})
        # Never the open, high and low of the empty bar: in the session Yahoo puts today's live bar there
        # (2026-12-23). They repeat the close, as with_pending_days of golive/generator.py does.
        prices = dict.fromkeys(("open", "high", "low"), close)
        # Yahoo scales every row before an ex-dividend date: the last usable row carries that factor, except when
        # the filled day is the ex-date itself.
        factor = 1.0 if bar.get("dividend", 0.0) > 0 else rows[-1]["adj_close"] / rows[-1]["close"]
        return [*rows, {"date": day, **prices, "close": close, "adj_close": close * factor}], \
            {"dates": [day], "source": source}

    trade = _last_trade(meta)
    if trade is not None:
        day = trade[0].strftime("%Y-%m-%d")
        older_hole = any(hole < day for hole in empty)
        if last < day < before and trade[0].hour < EVENING_SESSION_HOUR and not older_hole:
            return filled(day, trade[1], "yahoo quote metadata")
    if not empty:
        return rows, None
    found = [] if cboe is None else [dict(row) for row in cboe() if row["date"] in empty and _usable(row["close"])]
    if found:
        return rows + found, {"dates": [row["date"] for row in found], "source": "cboe"}
    if len(empty) > 1:
        return rows, None  # an older hole: previousClose cannot be checked against the session before it
    day = max(empty)
    close = _previous_close(meta, rows[-1]["close"], day, today)
    return (rows, None) if close is None else filled(day, close, "yahoo previous close")


def _optional(what: str, read: Callable):
    """``read()``, or None with a message: a failed extra read must not cost the Yahoo rows already fetched."""
    try:
        return read()
    except Exception as error:  # noqa: BLE001 - the series then ends on the last usable row
        print(f"{what}: not read ({error})", file=sys.stderr)
        return None


def _yahoo_rows(yf, symbol: str, end: str | None, notes: dict, cboe_name: str | None = None) -> list[dict]:
    ticker = yf.Ticker(symbol)
    frame = ticker.history(start=START, end=end, interval="1d", auto_adjust=False, keepna=True)  # with empty bars
    raw = [{"date": stamp.strftime("%Y-%m-%d"),
            **{key: float(row[col]) for key, col in zip(BAR_FIELDS, BAR_COLUMNS, strict=True)},
            "dividend": float(row.get("Dividends", 0.0))}
           for stamp, row in frame.iterrows()]
    if symbol.endswith("=F"):
        end = None  # no fill: the quote can be of another contract than the bars (SI=F on 2026-12-23)
    today = datetime.now(NEW_YORK).strftime("%Y-%m-%d")
    meta = {} if end is None else _optional(f"{symbol} quote metadata", lambda: ticker.history_metadata) or {}
    cboe = None if cboe_name is None else lambda: _optional(
        f"{symbol} CBOE close", lambda: ih.cboe_daily(cboe_name, fetch=_get)) or []
    rows, note = fill_last_close(raw, meta, end, today, cboe)
    if note is not None:
        notes["last_close_filled"] = note
    return rows


def _note_fill(name: str, merged: ih.Merged, notes: Mapping) -> None:
    """Record the fill in the file's summary, only when the merge kept the filled Yahoo row (not an IBKR one)."""
    note = notes.get("last_close_filled")
    if note is not None and merged.rows[-1]["date"] == note["dates"][-1] and merged.rows[-1]["source"] == "yahoo":
        merged.notes["last_close_filled"] = note
        days = ", ".join(note["dates"])
        print(f"{name}: Yahoo left the close of {days} empty; taken from {note['source']}", file=sys.stderr)


def _bars(yf, symbol: str, end: str | None) -> tuple[list[str], dict]:
    notes: dict = {}

    def yahoo() -> list[dict]:
        return _yahoo_rows(yf, symbol, end, notes)

    merged = ih.merged_daily(symbol, yahoo, start=START, end=end,
                             adjust="none" if symbol.endswith("=F") else "adj_close")
    if not merged.rows:
        raise SystemExit(f"no data for {symbol}")
    rows = ["date,open,high,low,close,adj_close"]
    for row in merged.rows:
        values = [row.get(key, row["close"]) for key in BAR_FIELDS]
        if all(value == value and value > 0 for value in values):  # skip NaN and zero rows
            rows.append(row["date"] + "," + ",".join(f"{float(value):.6f}" for value in values))
    _note_fill(symbol, merged, notes)
    return rows, merged.summary()


def _index(yf, name: str, end: str | None) -> tuple[list[str], dict]:
    yahoo_symbol = YAHOO_INDICES.get(name) or OPTIONAL_TERM_INDICES.get(name)
    notes: dict = {}

    def yahoo() -> list[dict]:
        rows = _yahoo_rows(yf, yahoo_symbol, end, notes, name if name in ih.CBOE_CSV else None)
        return [{"date": row["date"], "close": row["close"]} for row in rows]

    merged = ih.index_daily(f"^{name}", yahoo if yahoo_symbol is not None else None, start=START, end=end, fetch=_get)
    if not merged.rows:
        raise SystemExit(f"no data for {name}")
    rows = ["date,close"]
    rows += [f"{row['date']},{float(row['close']):.6f}" for row in merged.rows
             if row["close"] == row["close"] and row["close"] > 0]
    _note_fill(name, merged, notes)
    return rows, merged.summary()


def _shiller() -> list[str]:
    try:
        url = shiller.workbook_url(_get(SHILLER_PAGE).decode("utf-8", "ignore"))
    except ValueError as error:
        raise SystemExit(str(error)) from None
    rows = ["month,price,earnings"]
    rows += [f"{month},{price:.4f},{earnings:.4f}" for month, price, earnings in shiller.monthly_rows(_get(url))]
    return rows


def main() -> None:
    import yfinance as yf

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--end", default=None, help="exclusive end date YYYY-MM-DD (default: today)")
    args = parser.parse_args()
    out: Path = args.out.expanduser()
    out.mkdir(parents=True, exist_ok=True)
    files: dict[str, list[str]] = {}
    sources: dict[str, dict] = {}
    for symbol in ETFS + FUTURES:
        files[symbol], sources[f"{symbol}.csv"] = _bars(yf, symbol, args.end)
    for name in (*YAHOO_INDICES, *CBOE_INDICES):
        files[name], sources[f"{name}.csv"] = _index(yf, name, args.end)
    for name in OPTIONAL_TERM_INDICES:
        try:
            files[name], sources[f"{name}.csv"] = _index(yf, name, args.end)
        except (Exception, SystemExit) as error:  # noqa: BLE001 - optional term index must not abort core refresh
            print(f"{name}: optional term fetch skipped ({error})", file=sys.stderr)
    files["SHILLER"] = _shiller()
    sums: list[str] = []
    for name, rows in files.items():
        path = out / f"{name}.csv"
        path.write_text("\n".join(rows) + "\n", encoding="utf-8")
        sums.append(f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}")
        print(f"{name}: {len(rows) - 1} rows {rows[1].split(',')[0]} .. {rows[-1].split(',')[0]}")
    path = out / "SOURCES.json"
    # No sort_keys: files in fetch order, rows newest source first (read in that order by labels).
    path.write_text(json.dumps(sources, indent=1) + "\n", encoding="utf-8")
    sums.append(f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}")
    (out / "SHA256SUMS").write_text("\n".join(sums) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
