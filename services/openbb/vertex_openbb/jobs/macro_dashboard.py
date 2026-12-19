"""Keyless FRED CSV ingestion for the 5-pillar Economic Dashboard and 4-cohort Sentiment (`macro-dashboard-fred`).

Fetches 55 net-new, non-duplicate public FRED series (Growth, Inflation, Labor, Housing,
Liquidity/Fiscal, and Sentiment) via keyless `fredgraph.csv` with polite inter-request pacing.
Series already collected by `fred-keyless`, `fed-rates`, `fed-regime`, `treasury-tga`, or
`macro-sentiment` (`UMCSENT`, `UST10Y`, `T10Y3M`, `DTWEXBGS`, `ICSA`, `UNRATE`, `HY_OAS`,
`WALCL`, `TGA`, `RRP`, `NFCI`, `ANFCI`, `STLFSI4`, `EFFR`, `GDP`, `REVOLSL`) are reused rather
than duplicated. Research context only: public macro data, no orders.
"""

from __future__ import annotations

import asyncio
from typing import Any

from ..context import ArgumentError, Context
from ..upstream import UpstreamError
from .series import FRED_CSV, parse_fred_csv

DEFAULT_DAYS = 400
REQUEST_SPACING_S = 0.05

# 55 net-new keyless FRED series (series_id, fred_id). Every ID is registered in macro.SERIES.
MACRO_DASHBOARD_FRED_SERIES: tuple[tuple[str, str], ...] = (
    # Growth (14)
    ("GACDISA066MSFRBNY", "GACDISA066MSFRBNY"),
    ("GACDFSA066MSFRBPHI", "GACDFSA066MSFRBPHI"),
    ("NEWORDER", "NEWORDER"),
    ("DGORDER", "DGORDER"),
    ("WEI", "WEI"),
    ("RSAFS", "RSAFS"),
    ("RSXFS", "RSXFS"),
    ("A191RL1Q225SBEA", "A191RL1Q225SBEA"),
    ("PCEC96", "PCEC96"),
    ("PCEDGC96", "PCEDGC96"),
    ("W875RX1", "W875RX1"),
    ("INDPRO", "INDPRO"),
    ("TCU", "TCU"),
    ("CFNAIMA3", "CFNAIMA3"),
    # Inflation (12)
    ("MICH", "MICH"),
    ("IR", "IR"),
    ("PPIFIS", "PPIFIS"),
    ("PPIFES", "PPIFES"),
    ("CPIAUCSL", "CPIAUCSL"),
    ("CPILFESL", "CPILFESL"),
    ("PCEPI", "PCEPI"),
    ("PCEPILFE", "PCEPILFE"),
    ("CUSR0000SAH1", "CUSR0000SAH1"),
    ("CUSR0000SASLE", "CUSR0000SASLE"),
    ("T5YIE", "T5YIE"),
    ("GASREGW", "GASREGW"),
    # Labor (10)
    ("CCSA", "CCSA"),
    ("USPRIV", "USPRIV"),
    ("TEMPHELPS", "TEMPHELPS"),
    ("AWHAETP", "AWHAETP"),
    ("JTSQUR", "JTSQUR"),
    ("JTSJOL", "JTSJOL"),
    ("PAYEMS", "PAYEMS"),
    ("LNS12300060", "LNS12300060"),
    ("CES0500000003", "CES0500000003"),
    ("SAHMREALTIME", "SAHMREALTIME"),
    # Housing (9)
    ("PERMIT", "PERMIT"),
    ("HOUST", "HOUST"),
    ("HSN1F", "HSN1F"),
    ("EXHOSLUSM495S", "EXHOSLUSM495S"),
    ("MSACSR", "MSACSR"),
    ("ACTLISCOUUS", "ACTLISCOUUS"),
    ("CSUSHPINSA", "CSUSHPINSA"),
    ("HPIPONM226S", "HPIPONM226S"),
    ("MORTGAGE30US", "MORTGAGE30US"),
    # Liquidity & Fiscal (7)
    ("WRESBAL", "WRESBAL"),
    ("M2SL", "M2SL"),
    ("TOTLL", "TOTLL"),
    ("BUSLOANS", "BUSLOANS"),
    ("TOTALSL", "TOTALSL"),
    ("MTSO133FMS", "MTSO133FMS"),
    ("MTSDS133FMS", "MTSDS133FMS"),
    # Sentiment cohorts (3)
    ("PSAVERT", "PSAVERT"),
    ("WFRBST01134", "WFRBST01134"),
    ("WRMFNS", "WRMFNS"),
)


def _no_symbols(ctx: Context) -> None:
    if ctx.symbols is not None:
        raise ArgumentError(f"{ctx.job} takes no --symbols")


async def macro_dashboard_fred(ctx: Context) -> dict[str, list[dict[str, Any]]]:
    """Fetch 55 keyless FRED CSV series for Vertex's Economic Dashboard (`macro-dashboard-fred`)."""
    _no_symbols(ctx)
    start = ctx.start(DEFAULT_DAYS)
    first = start.isoformat()
    rows = ctx.table("macro_points")

    for index, (series_id, fred_id) in enumerate(MACRO_DASHBOARD_FRED_SERIES):
        if index > 0 and REQUEST_SPACING_S > 0:
            await asyncio.sleep(REQUEST_SPACING_S)
        url = FRED_CSV.format(fred_id=fred_id, start=first)
        source = f"fred {series_id}"
        try:
            text = await ctx.up.http_text(url)
        except UpstreamError as exc:
            ctx.failed(source, exc)
            continue
        if text is None:
            ctx.failed(source, UpstreamError("not_found", f"fredgraph.csv answered 404 for {fred_id}"))
            continue
        ctx.take(source, text, lambda sid=series_id, body=text: parse_fred_csv(sid, body, first), rows)

    return {"macro_points": rows}
