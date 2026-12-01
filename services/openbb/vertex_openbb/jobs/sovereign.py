"""Sovereign bond yields (ECB SDMX + FRED keyless) and global macro heatmap (World Bank + FRED)."""

from __future__ import annotations

import csv
import io
import json
from typing import Any

from ..context import ArgumentError, Context
from ..upstream import UpstreamError
from ..values import iso_date, rounded
from .macro import point
from .series import FRED_CSV, parse_fred_csv

# Euro-area AAA sovereign spot yield curve (ECB Data Portal SDMX CSV, daily, percent).
ECB_YC_URL = (
    "https://data-api.ecb.europa.eu/service/data/YC/"
    "B.U2.EUR.4F.G_N_A.SV_C_YM.SR_{tenor}?startPeriod={start}&format=csvdata"
)
ECB_TENORS: tuple[tuple[str, str], ...] = (
    ("EUR_AAA_3M", "3M"),
    ("EUR_AAA_1Y", "1Y"),
    ("EUR_AAA_2Y", "2Y"),
    ("EUR_AAA_5Y", "5Y"),
    ("EUR_AAA_10Y", "10Y"),
    ("EUR_AAA_20Y", "20Y"),
    ("EUR_AAA_30Y", "30Y"),
)

# 16 major sovereign 10-year government bond yields (OECD MEI via FRED keyless CSV, monthly, %).
SOVEREIGN_10Y_FRED: tuple[tuple[str, str], ...] = (
    ("SOV10Y_USA", "IRLTLT01USM156N"),
    ("SOV10Y_DEU", "IRLTLT01DEM156N"),
    ("SOV10Y_GBR", "IRLTLT01GBM156N"),
    ("SOV10Y_JPN", "IRLTLT01JPM156N"),
    ("SOV10Y_FRA", "IRLTLT01FRM156N"),
    ("SOV10Y_ITA", "IRLTLT01ITM156N"),
    ("SOV10Y_CAN", "IRLTLT01CAM156N"),
    ("SOV10Y_AUS", "IRLTLT01AUM156N"),
    ("SOV10Y_CHE", "IRLTLT01CHM156N"),
    ("SOV10Y_ESP", "IRLTLT01ESM156N"),
    ("SOV10Y_NLD", "IRLTLT01NLM156N"),
    ("SOV10Y_KOR", "IRLTLT01KRM156N"),
    ("SOV10Y_SWE", "IRLTLT01SEM156N"),
    ("SOV10Y_NOR", "IRLTLT01NOM156N"),
    ("SOV10Y_NZL", "IRLTLT01NZM156N"),
    ("SOV10Y_MEX", "IRLTLT01MXM156N"),
)

# Global macro heatmap economies (ISO3) and World Bank v2 indicators (annual, percent).
WB_COUNTRIES: tuple[str, ...] = (
    "USA", "CHN", "DEU", "JPN", "GBR", "FRA", "IND", "ITA",
    "CAN", "BRA", "AUS", "KOR", "ESP", "MEX", "CHE",
)
WB_INDICATORS: tuple[tuple[str, str], ...] = (
    ("WB_GDP_GROWTH", "NY.GDP.MKTP.KD.ZG"),
    ("WB_CPI_YOY", "FP.CPI.TOTL.ZG"),
    ("WB_UNEMP", "SL.UEM.TOTL.ZS"),
    ("WB_CA_GDP", "BN.CAB.XOKA.GD.ZS"),
)
WB_URL = (
    "https://api.worldbank.org/v2/country/{countries}/indicator/{indicator}"
    "?date={y0}:{y1}&format=json&per_page=1000"
)

# G10 + KR 3-month interbank/short-term rates (FRED keyless CSV, monthly, percent).
SHORT_3M_FRED: tuple[tuple[str, str], ...] = (
    ("SHORT3M_USA", "IR3TIB01USM156N"),
    ("SHORT3M_EUR", "IR3TIB01EZM156N"),
    ("SHORT3M_GBR", "IR3TIB01GBM156N"),
    ("SHORT3M_JPN", "IR3TIB01JPM156N"),
    ("SHORT3M_CAN", "IR3TIB01CAM156N"),
    ("SHORT3M_AUS", "IR3TIB01AUM156N"),
    ("SHORT3M_CHE", "IR3TIB01CHM156N"),
    ("SHORT3M_KOR", "IR3TIB01KRM156N"),
)


def parse_ecb_csv(series_id: str, text: str, first: str) -> list[dict[str, Any]]:
    """Parse ECB SDMX csvdata response using TIME_PERIOD and OBS_VALUE columns."""
    if not text.strip():
        return []
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames or "TIME_PERIOD" not in reader.fieldnames or "OBS_VALUE" not in reader.fieldnames:
        raise ValueError("ECB CSV missing TIME_PERIOD or OBS_VALUE columns")
    rows = []
    for record in reader:
        day = iso_date(record.get("TIME_PERIOD"))
        value = rounded(record.get("OBS_VALUE"))
        if day is not None and value is not None and day >= first:
            rows.append(point(series_id, day, value))
    return rows


def parse_worldbank_json(prefix: str, text: str, first_year: int) -> list[dict[str, Any]]:
    """Parse World Bank API v2 JSON response into annual macro_points rows (YYYY-12-31)."""
    payload = json.loads(text)
    if not isinstance(payload, list) or not payload or not isinstance(payload[0], dict):
        raise ValueError("unexpected World Bank JSON envelope")
    if "message" in payload[0]:
        raise ValueError(f"World Bank API error: {payload[0]['message']}")
    if len(payload) < 2:
        raise ValueError("World Bank JSON missing data array")
    if payload[1] is None and payload[0].get("total") == 0:
        return []
    if not isinstance(payload[1], list):
        raise ValueError("unexpected World Bank data array")
    allowed = frozenset(WB_COUNTRIES)
    rows = []
    for item in payload[1]:
        if not isinstance(item, dict):
            continue
        iso3 = str(item.get("countryiso3code") or "").strip().upper()
        year_text = str(item.get("date") or "").strip()
        value = rounded(item.get("value"), 4)
        if iso3 not in allowed or not year_text.isdigit() or len(year_text) != 4 or value is None:
            continue
        year = int(year_text)
        if year < first_year:
            continue
        rows.append(point(f"{prefix}_{iso3}", f"{year:04d}-12-31", value))
    return rows


async def sovereign_yields(ctx: Context) -> dict[str, list[dict[str, Any]]]:
    """ECB daily Euro-area AAA yield curve + FRED keyless 16 sovereign 10Y yields -> macro_points."""
    if ctx.symbols is not None:
        raise ArgumentError("sovereign-yields takes no --symbols")
    start = ctx.start(365)
    first = start.isoformat()
    rows = ctx.table("macro_points")

    for series_id, tenor in ECB_TENORS:
        url = ECB_YC_URL.format(tenor=tenor, start=first)
        try:
            text = await ctx.up.http_text(url)
            if text is None:
                ctx.failed(f"ecb {series_id}", UpstreamError("not_found", f"HTTP 404 for {series_id}"))
                continue
            ctx.take(f"ecb {series_id}", [text], lambda t=text, s=series_id: parse_ecb_csv(s, t, first), rows, expect_rows=False)
        except UpstreamError as exc:
            ctx.failed(f"ecb {series_id}", exc)

    for series_id, fred_id in SOVEREIGN_10Y_FRED:
        url = FRED_CSV.format(fred_id=fred_id, start=first)
        try:
            text = await ctx.up.http_text(url)
            if text is None:
                ctx.failed(f"fred {fred_id}", UpstreamError("not_found", f"HTTP 404 for {fred_id}"))
                continue
            ctx.take(f"fred {fred_id}", [text], lambda t=text, s=series_id: parse_fred_csv(s, t, first), rows, expect_rows=False)
        except UpstreamError as exc:
            ctx.failed(f"fred {fred_id}", exc)

    return {"macro_points": rows}


async def global_macro(ctx: Context) -> dict[str, list[dict[str, Any]]]:
    """World Bank v2 macro heatmap (15 economies x 4 indicators) + FRED keyless 3M short rates -> macro_points."""
    if ctx.symbols is not None:
        raise ArgumentError("global-macro takes no --symbols")
    start = ctx.start(5 * 365)
    first = start.isoformat()
    first_year = start.year
    end_year = ctx.today.year
    rows = ctx.table("macro_points")
    countries_param = ";".join(WB_COUNTRIES)

    for prefix, indicator in WB_INDICATORS:
        url = WB_URL.format(countries=countries_param, indicator=indicator, y0=first_year, y1=end_year)
        try:
            text = await ctx.up.http_text(url)
            if text is None:
                ctx.failed(f"worldbank {indicator}", UpstreamError("not_found", f"HTTP 404 for {indicator}"))
                continue
            ctx.take(
                f"worldbank {indicator}",
                [text],
                lambda t=text, p=prefix: parse_worldbank_json(p, t, first_year),
                rows,
                expect_rows=False,
            )
        except UpstreamError as exc:
            ctx.failed(f"worldbank {indicator}", exc)

    for series_id, fred_id in SHORT_3M_FRED:
        url = FRED_CSV.format(fred_id=fred_id, start=first)
        try:
            text = await ctx.up.http_text(url)
            if text is None:
                ctx.failed(f"fred {fred_id}", UpstreamError("not_found", f"HTTP 404 for {fred_id}"))
                continue
            ctx.take(f"fred {fred_id}", [text], lambda t=text, s=series_id: parse_fred_csv(s, t, first), rows, expect_rows=False)
        except UpstreamError as exc:
            ctx.failed(f"fred {fred_id}", exc)

    return {"macro_points": rows}
